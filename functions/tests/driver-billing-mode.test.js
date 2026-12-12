'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const memoryFirestore=require('./memory-firestore');
const {driverBillingMode,prepareRentalPayment,readDriverBillingMode,closeDriverRentalMonths}=require('../driver-billing-mode');
const {enqueueRentalInvoice}=require('../arca-worker');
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
    {month:'2026-12',grossCents:2800001,amountCents:1400001,status:'queued'});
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
