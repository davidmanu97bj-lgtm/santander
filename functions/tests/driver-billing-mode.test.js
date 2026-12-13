'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const memoryFirestore=require('./memory-firestore');
const {driverBillingMode,prepareRentalPayment,readDriverBillingMode,closeDriverRentalMonths}=require('../driver-billing-mode');
const {enqueueRentalInvoice}=require('../arca-worker');
const {driverCashbox,adminDriverCashbox}=require('../driver-cashbox');
const {DOMESTIC_EXEMPT_POLICY}=require('../arca-policy');

const DEC=Date.parse('2026-12-12T15:00:00Z'), JAN=Date.parse('2027-01-01T03:00:00Z');
const driverUid='profile-01',uid='auth-01';
const rental={action:'set',mode:'rental',name:'Chofer de prueba',address:'Calle de Prueba 100',
  cuit:'20-12345678-6',vatCondition:'monotributo',version:0};
const code=value=>error=>error.code===value;

function fixture() {
  const db=memoryFirestore();
  // Add only the public query.get() convenience to the existing emulator.
  const collection=db.collection;
  db.collection=name=>{
    const c=collection(name);
    return {...c,where:(...args)=>{
      const q=c.where(...args);
      return {...q,get:()=>db.runTransaction(tx=>tx.get(q))};
    }};
  };
  const config={environment:'homologation',regime:'general',enabled:true,exclusivePointOfSale:true,
    invoiceType:6,taxPolicy:DOMESTIC_EXEMPT_POLICY,domesticTaxiExemptionVerified:true,
    approvedDriverUids:[uid,'auth-02'],pointEmissionType:'CAE - Ri Iva',invoiceAEnabled:true,
    activeFrom:'2026-07-01T00:00:00-03:00',pointOfSale:24,cuit:'30500010912',legalName:'Emisor de prueba',
    address:'Domicilio 100',grossIncomeId:'123456',activityStart:'2026-06-01'};
  db.data.set('arca_settings/current',config);
  db.data.set('choferes/'+driverUid,{authUid:uid,uid,active:true});
  db.data.set('driver_cashboxes/'+uid,{driverUid:uid,driverProfileId:driverUid,revision:10,sequence:28,revenueCents:9000});
  const invoke=(data,now=DEC,actor='admin')=>driverBillingMode({db,request:{auth:{uid:actor},data:{driverUid,...data}},now,
    assertAdmin:r=>{
      if (r.auth.uid!=='admin') throw Object.assign(new Error(),{code:'permission-denied'});
      return r.auth.uid;
    },isEligibleDriver:(id,p)=>p.active!==false && p.role!=='admin'});
  const add=(amountCents,now=DEC,earnedDay)=>db.runTransaction(async tx=>{
    const mode=await readDriverBillingMode({db,tx,uid});
    const apply=await prepareRentalPayment({db,tx,uid,mode,amountCents,now,earnedDay});
    apply();
  });
  const rows=collection=>[...db.data].filter(([name])=>name.startsWith(collection+'/')).map(([,v])=>v);
  const close=(now=JAN,enqueue)=>closeDriverRentalMonths({db,now,enqueue});
  return {db,config,invoke,add,rows,close};
}

function operation(db,key,amountCents,createdAtMs=DEC,extra={}) {
  db.data.set('driver_cashbox_operations/'+key,{
    driverUid:uid,action:'expense',settlementModel:'driver_net_half_v1',createdAtMs,amountCents,...extra
  });
}

test('la modalidad de prueba es privada, inmutable y nunca se transforma en alquiler fiscal',async()=>{
  const {db,invoke,rows}=fixture();
  const id='explora_trial_'+'b'.repeat(32);
  const mode={mode:'rental',version:1,driverUid:id,driverProfileId:id,nonFiscalTrial:true,customer:null,updatedAtMs:DEC};
  db.data.set('choferes/'+id,{uid:id,authUid:id,active:true});
  await assert.rejects(invoke({action:'get',driverUid:id}),code('failed-precondition'));
  db.data.set('driver_billing_modes/'+id,mode);
  const result=await invoke({action:'get',driverUid:id});
  assert.equal(result.nonFiscalTrial,true);
  assert.equal(result.mode,'rental');
  assert.equal(result.rentalEnabled,false);
  assert.equal(result.cuit,'');
  assert.equal(result.lastRental,null);
  for (const requested of ['rental','service']) {
    await assert.rejects(invoke({...rental,driverUid:id,mode:requested,version:1}),code('failed-precondition'));
  }
  assert.deepEqual(db.data.get('driver_billing_modes/'+id),mode);
  assert.equal(rows('admin_audit').length,0);
  const apply=change=>db.runTransaction(async tx=>{
    const commit=await prepareRentalPayment({db,tx,uid:id,mode:{...mode,...change},amountCents:10000,now:DEC});
    commit();
  });
  await apply({});
  await assert.rejects(apply({customer:{documentNumber:'20123456786'}}),code('failed-precondition'));
  assert.equal(rows('driver_billing_cuits').length,0);
  assert.equal(rows('driver_rental_months').length,0);
});

test('el calendario ignora incluso un mes de prueba importado con datos fiscales de apariencia válida',async()=>{
  const {db,invoke,add,close,rows}=fixture();
  await invoke(rental);
  await add(10000);
  const [month]=rows('driver_rental_months');
  const id='explora_trial_'+'c'.repeat(32);
  const key=createHash('sha256').update(JSON.stringify([id,month.month])).digest('hex');
  db.data.set('driver_rental_months/'+key,{...month,driverUid:id});
  const result=await close();
  assert.equal(result.handled,1);
  assert.deepEqual(rows('driver_rental_invoices').map(row=>row.driverUid),[uid]);
  assert.deepEqual(rows('arca_invoices').map(row=>row.driverUid),[uid]);
  assert.equal((await close()).handled,0);
});

test('la factura descuenta gastos de las dos cajas del mes, sin duplicar una rendición ni gastos de Administración',async()=>{
  const {db,invoke,rows,close}=fixture();
  db.data.delete('driver_cashboxes/'+uid);
  await invoke(rental);
  const call=(data,now=DEC+1000)=>driverCashbox({db,now,isEligibleDriver:()=>true,request:{data,auth:{uid}},
    getRemittanceProofs:async()=>({transfer:{path:'archive/transfer',generation:'2',contentType:'image/png',
      size:100,md5Hash:Buffer.alloc(16).toString('base64')}})});
  const admin=data=>adminDriverCashbox({db,now:DEC+2000,isEligibleDriver:()=>true,assertAdmin:async()=>'admin',
    request:{data:{driverUid,method:'cash',holder:'explora',...data},auth:{uid:'admin'}}});
  const next=(box,operationId,data)=>({cycleId:box.cycleId,revision:box.revision,operationId,...data});
  const box=await call({action:'get'});
  const gas=next(box,'nafta',{action:'expense',category:'combustible',amount:80000});
  const afterGas=await call(gas);
  await call(gas);
  const paid=await call(next(afterGas,'viaje',{action:'service',amount:400000,billingMode:'rental',
    billingModeVersion:1,earnedDay:'2026-12-12'}));
  assert.equal(paid.toDavid,160000);
  const reset=await call(next(paid,'rendir',{action:'remit',depositCents:0,transferCents:16000000}));
  assert.equal(reset.revenue,0);
  await admin(next(reset,'lavado',{action:'expense',category:'lavadero',amount:20000,detail:'Lavado',withoutReceipt:true}));
  await admin(next(reset,'ingreso',{action:'income',amount:100000,detail:'Agencia'}));
  assert.equal(rows('gastos').length,1);
  await close(JAN-1);
  assert.equal(rows('arca_invoices').length,0);
  await Promise.all([close(),close()]);
  const [source]=rows('driver_rental_invoices');
  assert.equal(source.grossCents,50000000);
  assert.equal(source.expenseCents,10000000);
  assert.equal(source.netCents,40000000);
  assert.equal(source.amountCents,20000000);
  assert.equal(rows('arca_invoices').length,1);
  assert.equal(rows('arca_invoices')[0].detail.ImpTotal,200000);
  assert.equal((await invoke({action:'get'},JAN)).lastRental.expenseCents,10000000);
});

test('sin resultado positivo el mes termina sin crear facturas ni encolar reintentos',async()=>{
  for (const expense of [10000,12000]) {
    const {db,invoke,add,close,rows}=fixture();
    await invoke(rental);await add(10000);
    operation(db,'gasto',expense);
    await close();await close();
    const [month]=rows('driver_rental_months');
    assert.equal(month.frozen,true);
    assert.equal(month.pending,false);
    assert.equal(month.netCents,10000-expense);
    assert.equal(month.amountCents,0);
    assert.equal(rows('driver_rental_invoices').length,0);
    assert.equal(rows('arca_invoices').length,0);
    assert.equal((await invoke({action:'get'},JAN)).lastRental.status,'no_invoice');
    await add(4000,JAN);
    await close(Date.parse('2027-02-01T03:00:00Z'));
    assert.equal(rows('driver_rental_invoices')[0].amountCents,2000);
  }
});

test('solo gastos vigentes del chofer durante los intervalos en alquiler, hasta las 23:59:59 de Argentina',async()=>{
  const {db,invoke,add,close,rows}=fixture();
  await invoke(rental); await add(30000);
  await invoke({action:'set',mode:'service',version:1},DEC+1000);
  await invoke({...rental,version:2},DEC+3000);
  operation(db,'antes',2000,DEC-1);
  operation(db,'activo',2001,DEC+10);
  operation(db,'no-alquiler',2000,DEC+2000);
  operation(db,'seguro',3000,JAN-1,{expenseMonth:'2026-12'});
  operation(db,'enero',5000,JAN);
  operation(db,'otro',9000,DEC,{driverUid:'auth-02'});
  operation(db,'rechazado',2000,DEC,{status:'rejected'});
  operation(db,'anulado',2000,DEC,{deleted:true});
  operation(db,'simulado',2000,DEC,{isSimulated:true});
  operation(db,'corregir',2000,DEC,{action:'correctProof'});
  operation(db,'cerrar',2000,DEC,{action:'close'});
  await close();
  assert.equal(rows('driver_rental_invoices')[0].expenseCents,5001);
  assert.equal(rows('driver_rental_invoices')[0].amountCents,12500);
});

test('una demora del emisor reutiliza el neto congelado y un gasto inválido nunca se factura por el bruto',async()=>{
  const {db,invoke,add,close,rows}=fixture();
  await invoke(rental); await add(30000);
  operation(db,'gasto',-1);
  await assert.rejects(close(),/reintentar/);
  assert.equal(rows('driver_rental_invoices').length,0);
  operation(db,'gasto',5000);
  await assert.rejects(close(JAN,async()=>{throw Error('offline');}),/reintentar/);
  assert.equal(rows('driver_rental_invoices')[0].amountCents,12500);
  operation(db,'gasto',6000);
  await close();
  assert.equal(rows('arca_invoices')[0].detail.ImpTotal,125);
  assert.equal(rows('driver_rental_invoices').length,1);
});

test('solo Administración configura el perfil correcto, con versión, CUIT válido y emisor listo',async()=>{
  const {db,config,invoke,rows}=fixture();
  const initial=await invoke({action:'get'});
  assert.equal(initial.mode,'service');
  assert.equal(initial.version,0);
  assert.equal(initial.rentalEnabled,true);
  await assert.rejects(invoke(rental,DEC,uid),code('permission-denied'));
  await assert.rejects(invoke({...rental,cuit:'20123456787'}),code('invalid-argument'));
  await assert.rejects(invoke({...rental,cuit:config.cuit}),code('failed-precondition'));
  await assert.rejects(invoke({...rental,address:''}),code('invalid-argument'));
  await assert.rejects(invoke({...rental,vatCondition:'consumer'}),code('invalid-argument'));
  config.regime='iva_exento';
  const disabled=await invoke({action:'get'});
  assert.equal(disabled.rentalEnabled,false);
  assert.ok(disabled.rentalRequirement);
  await assert.rejects(invoke(rental),code('failed-precondition'));
  config.regime='general';
  config.invoiceAEnabled=false;
  await assert.rejects(invoke(rental),code('failed-precondition'));
  config.invoiceAEnabled=true;
  assert.equal(rows('driver_billing_modes').length,0);
  const saved=await invoke(rental);
  assert.equal(saved.mode,'rental');
  assert.equal(saved.version,1);
  assert.equal(saved.cuit,'20123456786');
  assert.equal(saved.driverUid,driverUid);
  const box=db.data.get('driver_cashboxes/'+uid);
  assert.equal(box.billingMode,'rental');
  assert.equal(box.sequence,29);
  assert.equal(box.revision,11);
  assert.equal(box.revenueCents,9000);
  assert.ok(!JSON.stringify(box).includes(saved.cuit));
  await assert.rejects(invoke({...rental,mode:'service'}),code('aborted'));
  assert.equal(rows('admin_audit').length,1);
});

test('no admite perfiles deshabilitados, ambiguos, administradores ni CUIT repetido',async()=>{
  const {db,invoke}=fixture();
  const profile=db.data.get('choferes/'+driverUid);
  profile.active=false;
  await assert.rejects(invoke(rental),code('failed-precondition'));
  profile.active=true;
  db.data.set('admins/'+uid,{});
  await assert.rejects(invoke(rental),code('failed-precondition'));
  db.data.delete('admins/'+uid);
  db.data.set('choferes/other',{uid});
  await assert.rejects(invoke(rental),code('failed-precondition'));
  db.data.set('choferes/other',{uid:'auth-02'});
  await invoke(rental);
  await assert.rejects(invoke({...rental,driverUid:'other'}),code('failed-precondition'));
});

test('mes argentino vencido, bruto en centavos, factura automática única incluso con ejecución paralela',async()=>{
  const {db,invoke,add,rows,close}=fixture();
  await invoke(rental);
  await add(1000001);
  await add(1800000,JAN-1);
  await close(JAN-1);
  assert.equal(rows('arca_invoices').length,0);
  await add(40000,JAN);
  await Promise.all([close(),close()]);
  await close();
  const [source]=rows('driver_rental_invoices');
  assert.equal(rows('driver_rental_invoices').length,1);
  assert.equal(source.month,'2026-12');
  assert.equal(source.startDate,'2026-12-12');
  assert.equal(source.endDate,'2026-12-31');
  assert.equal(source.grossCents,2800001);
  assert.equal(source.amountCents,1400001);
  assert.equal(rows('billing_records').length,0);
  const [job]=rows('arca_invoices');
  assert.equal(rows('arca_invoices').length,1);
  assert.equal(job.status,'queued');
  assert.equal(job.detail.ImpTotal,14000.01);
  assert.equal(job.detail.DocNro,'20123456786');
  assert.equal(job.driverUid,uid);
  assert.deepEqual((await invoke({action:'get'},JAN)).lastRental,
    {month:'2026-12',grossCents:2800001,expenseCents:0,amountCents:1400001,status:'queued'});
  assert.equal(db.data.get('driver_cashboxes/'+uid).revenueCents,9000);
  await close(Date.parse('2027-02-01T03:00:00Z'));
  assert.equal(rows('arca_invoices').length,2);
  assert.equal(rows('driver_rental_invoices')[1].amountCents,20000);
});

test('el cambio de modalidad no reescribe al receptor ni permite enviar a otro mes',async()=>{
  const {invoke,add,rows,close,db}=fixture();
  await invoke(rental);
  await assert.rejects(add(3000,DEC,'2026-12-11'),code('failed-precondition'));
  await add(3200);
  await assert.rejects(add(4000,JAN,'2026-12-31'),code('failed-precondition'));
  await assert.rejects(invoke({...rental,name:'Persona diferente',version:1}),code('failed-precondition'));
  await invoke({action:'set',mode:'service',version:1},DEC+86400000);
  await assert.rejects(add(3800,DEC+86400001),code('failed-precondition'));
  db.data.set('choferes/other',{uid:'auth-02'});
  await assert.rejects(invoke({...rental,driverUid:'other'}),code('failed-precondition'));
  await close();
  assert.equal(rows('driver_rental_invoices')[0].endDate,'2026-12-13');
  assert.equal(rows('driver_rental_invoices')[0].grossCents,3200);
  assert.equal(rows('arca_invoices').length,1);
});

test('sin cobros no hay factura. Una respuesta perdida no duplica la factura del mes',async()=>{
  const {invoke,add,rows,close}=fixture();
  await invoke(rental);
  await close();
  assert.equal(rows('arca_invoices').length,0);
  await add(12400);
  await assert.rejects(close(JAN,async(...args)=>{await enqueueRentalInvoice(...args);throw Error('timeout');}),/reintentar/);
  assert.equal(rows('driver_rental_months')[0].frozen,true);
  assert.equal(rows('driver_rental_months')[0].pending,true);
  await assert.rejects(add(300),code('failed-precondition'));
  await close();
  assert.equal(rows('arca_invoices').length,1);
  assert.equal(rows('driver_rental_invoices').length,1);
  assert.equal(rows('driver_rental_months')[0].pending,false);
});
