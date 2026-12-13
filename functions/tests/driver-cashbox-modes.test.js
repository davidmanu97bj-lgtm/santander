'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomInt} = require('node:crypto');
const memoryDb = require('./memory-firestore');
const {driverCashbox,adminDriverCashbox} = require('../driver-cashbox');
const {driverBillingMode} = require('../driver-billing-mode');
const {buildInvoice,isSimulatedFiscalSource} = require('../arca-invoice');
const {isCashboxService,isRentalCashboxService,isCashboxExpense,serviceCaption} = require('../telegram-cashbox');

const uid='conductor';
const now=Date.parse('2026-12-13T01:15:00Z'); // 12 de diciembre en Argentina.
const customer={name:'Receptor de prueba',address:'Av. Argentina 123',documentNumber:'30500010912',vatCondition:'registered'};
const rental={mode:'rental',version:1,updatedAtMs:Date.parse('2026-12-01T13:00:00Z'),customer};
const trialUid='explora_trial_'+'a1'.repeat(16);
const trial={...rental,nonFiscalTrial:true,customer:null,driverUid:trialUid,driverProfileId:trialUid};
const trip={action:'service',billingMode:'rental',billingModeVersion:1,amount:25000.25,earnedDay:'2026-12-11'};
const mapped={action:'service',amount:12000,origin:{source:'catalog',id:'place-0'},destination:{source:'catalog',id:'place-1'}};
const next=(box,operationId,data)=>({cycleId:box.cycleId,revision:box.revision,operationId,...data});
const errorCode = code => error => error.code===code;

function account(mode) {
  const db=memoryDb();
  const closePin=String(randomInt(10000)).padStart(4,'0');
  const setup=(id,setting)=>{
    db.data.set('choferes/'+id,{uid:id,nombre:'Chofer de prueba',active:true});
    if(setting)db.data.set('driver_billing_modes/'+id,setting);
  };
  setup(uid,mode);
  const isEligibleDriver=async (_id,profile)=>profile.active!==false;
  const call=(data,id=uid,at=now)=>driverCashbox({db,now:at,closePin,isEligibleDriver,request:{data,auth:{uid:id}},
    getRemittanceProofs:async()=>({transfer:{path:'archive/transfer',generation:'2',contentType:'image/png',
      size:100,md5Hash:Buffer.alloc(16).toString('base64')}})});
  const admin=data=>adminDriverCashbox({db,now,isEligibleDriver,request:{data,auth:{uid:'admin'}},assertAdmin:async()=> 'admin'});
  const rows=collection=>[...db.data].filter(([key])=>key.startsWith(collection+'/')).map(([,row])=>row);
  return {db,setup,call,admin,rows,closePin};
}

test('la prueba real permite ingresos, gastos y rendición con aviso sin facturas ni acumulación mensual',async()=>{
  const {db,setup,call,admin,rows}=account();
  setup(trialUid,trial);
  const first=await call({action:'get'},trialUid);
  assert.equal(first.nonFiscalTrial,true);
  assert.equal(first.billingMode,'rental');
  assert.equal(first.billingModeVersion,1);
  assert.deepEqual(await admin({action:'load',driverUid:trialUid}),first);
  const service=next(first,'servicio',{...trip,amount:40000,internalDestination:{source:'custom',id:'uber'}});
  const adminData={driverUid:trialUid,method:'digital',holder:'explora',detail:'Prueba'};
  const income=next(first,'ingreso',{...adminData,action:'income',amount:10000});
  await Promise.all([call(service,trialUid),call(service,trialUid),admin(income),admin(income)]);
  await admin(next(first,'gasto-admin',{...adminData,action:'expense',category:'lavadero',amount:1000,withoutReceipt:true}));
  const paid=await call(next(first,'nafta',{action:'expense',category:'combustible',amount:3000}),trialUid);
  assert.equal(paid.revenue,50000);
  assert.equal(paid.expenses,4000);
  assert.equal(paid.toDavid,14000);
  assert.equal(paid.nonFiscalTrial,true);
  assert.equal(rows('billing_records').length,2);
  for (const row of rows('billing_records')) {
    assert.equal(row.isTest,true);
    assert.equal(row.nonFiscalTrial,true);
    assert.equal(row.billingMode,'rental');
    assert.equal(buildInvoice(row,{}),null);
    for (const key of ['invoiceRequest','rentalMonth','customer']) assert.equal(key in row,false);
  }
  assert.equal(rows('billing_records').filter(isRentalCashboxService).length,1);
  assert.equal(rows('driver_cashbox_operations').filter(isCashboxExpense).length,2);
  assert.equal(rows('gastos')[0].nonFiscalTrial,true);
  const remit=next(paid,'pago',{action:'remit',depositCents:0,transferCents:1400000});
  await assert.rejects(call({...remit,transferCents:1300000},trialUid),errorCode('failed-precondition'));
  const fresh=await call(remit,trialUid);
  assert.deepEqual(await call(remit,trialUid),fresh);
  assert.deepEqual(await call(service,trialUid),fresh);
  assert.equal(fresh.nonFiscalTrial,true);
  assert.equal(fresh.toDavid,0);
  assert.equal(fresh.revenue,0);
  assert.equal(db.data.get('driver_cashboxes/'+trialUid).nonFiscalTrial,true);
  const [closure]=rows('driver_cashbox_closures');
  assert.equal(closure.nonFiscalTrial,true);
  assert.equal(closure.reviewStatus,'pending');
  assert.equal(closure.remitted,14000);
  assert.equal(isSimulatedFiscalSource(closure),false);
  assert.equal(rows('driver_remittances')[0].proofs.transfer.path,'archive/transfer');
  assert.equal(rows('driver_remittance_proofs').length,1);
  const offline=next(fresh,'pendiente',{...trip,earnedDay:'2026-12-31'});
  const january=Date.parse('2027-01-01T03:00:01Z');
  const synced=await call(offline,trialUid,january);
  assert.equal(synced.revenue,trip.amount);
  assert.deepEqual(await call(offline,trialUid,january),synced);
  for (const name of ['driver_billing_cuits','driver_rental_months','driver_rental_invoices','arca_invoices']) {
    assert.equal(rows(name).length,0);
  }
});

test('la prueba rechaza configuraciones incompletas, comandos fiscales y versiones viejas incluso con caja en caché',async()=>{
  const {db,setup,call,admin,rows}=account();
  setup(trialUid);
  await assert.rejects(call({action:'get'},trialUid),errorCode('failed-precondition'));
  setup(trialUid,trial);
  const box=await call({action:'get'},trialUid);
  const pay=next(box,'viaje',trip);
  await assert.rejects(call(next(box,'fiscal',mapped),trialUid),errorCode('failed-precondition'));
  await assert.rejects(call({...pay,invoiceRequest:{version:'arca_c_v1'}},trialUid),errorCode('invalid-argument'));
  await assert.rejects(call({...pay,billingModeVersion:2},trialUid),errorCode('failed-precondition'));
  await assert.rejects(call({...pay,earnedDay:'2026-12-13'},trialUid),errorCode('failed-precondition'));
  await assert.rejects(call({...pay,earnedDay:'2026-11-30'},trialUid),errorCode('failed-precondition'));
  for (const bad of [null,{nonFiscalTrial:false},{mode:'service'},{driverUid:uid},{driverProfileId:uid},{version:2},
    {customer},{updatedAtMs:undefined}]) {
    if (bad) db.data.set('driver_billing_modes/'+trialUid,{...trial,...bad});
    else db.data.delete('driver_billing_modes/'+trialUid);
    await assert.rejects(call({action:'get'},trialUid),errorCode('failed-precondition'));
    await assert.rejects(call(pay,trialUid),errorCode('failed-precondition'));
    await assert.rejects(admin(next(box,'ingreso',{action:'income',driverUid:trialUid,method:'cash',
      holder:'driver',amount:100,detail:'Prueba'})),errorCode('failed-precondition'));
  }
  setup(trialUid,trial);
  db.data.get('driver_cashboxes/'+trialUid).billingMode='service';
  await assert.rejects(call(pay,trialUid),errorCode('permission-denied'));
  assert.equal(rows('driver_cashbox_operations').length,0);
  assert.equal(rows('billing_records').length,0);
  assert.equal(rows('driver_rental_months').length,0);
});

test('el nombre, el perfil y los parámetros de cliente no convierten un chofer fiscal en cuenta de prueba',async()=>{
  const {db,call,rows,setup}=account();
  db.data.get('choferes/'+uid).nonFiscalTrial=true;
  const box=await call({action:'get'});
  assert.equal('nonFiscalTrial' in box,false);
  await call(next(box,'fiscal',{...mapped,nonFiscalTrial:true,isTest:true,driverUid:trialUid}));
  const [payment]=rows('billing_records');
  assert.equal(payment.invoiceRequest.version,'arca_c_v1');
  assert.equal('nonFiscalTrial' in payment,false);
  assert.equal('isTest' in payment,false);
  setup('normal',rental);
  const fiscal=await call({action:'get'},'normal');
  await call(next(fiscal,'renta',{...trip,nonFiscalTrial:true,isTest:true}),'normal');
  assert.equal(rows('driver_rental_months')[0].grossCents,2500025);
  setup('incorrecta',{...trial,driverUid:'incorrecta',driverProfileId:'incorrecta'});
  await assert.rejects(call({action:'get'},'incorrecta'),errorCode('failed-precondition'));
});

test('la modalidad vigente impide omitir el mapa en un servicio y crear una factura individual en alquiler',async()=>{
  const {call,rows,setup}=account(rental);
  setup('normal');
  const first=await call({action:'get'});
  assert.equal(first.billingMode,'rental');
  assert.equal(first.billingModeVersion,1);
  assert.equal('customer' in first,false);
  const oldClient=next(first,'anterior',mapped);
  await assert.rejects(call(oldClient),errorCode('failed-precondition'));
  const other=await call({action:'get'},'normal');
  assert.equal(other.billingMode,'service');
  await assert.rejects(call(next(other,'sin-factura',trip),'normal'),errorCode('failed-precondition'));
  for(const invalid of [{customer},{origin:mapped.origin},{distanceKm:10},{earnedDay:'2026-02-31'},{earnedDay:null},
    {invoiceRequest:{}},{billingMode:'desconocido'},{billingModeVersion:null},{billingModeVersion:0},{amount:0},{amount:0.001}]) {
    await assert.rejects(call(next(first,'invalido',{...trip,...invalid})),errorCode('invalid-argument'));
  }
  assert.equal(rows('driver_cashbox_operations').length,0);
  assert.equal(rows('billing_records').length,0);
  const ordinary=next(other,'factura',mapped);
  await call(ordinary,'normal');
  await call({...ordinary,billingMode:'service'},'normal');
  const [payment]=rows('billing_records');
  assert.equal(rows('billing_records').length,1);
  assert.equal(payment.invoiceRequest.version,'arca_c_v1');
  assert.equal(payment.invoiceRequest.distanceKm,20.2);
  assert.equal(isCashboxService(payment),true);
  assert.equal(isRentalCashboxService(payment),false);
  assert.equal(rows('driver_rental_months').length,0);
});

test('alquiler acumula solo ingresos de chofer y administración, aunque se cierre la caja o se repita un envío',async()=>{
  const {db,call,admin,rows,closePin}=account(rental);
  const box=await call({action:'get'});
  const charge=next(box,'rental-driver',trip);
  const income=next(box,'rental-admin',{action:'income',driverUid:uid,method:'digital',holder:'explora',amount:12000,detail:'Viaje agencia'});
  await Promise.all([call(charge),admin(income),call(charge),admin(income)]);
  const paid=await call(next(box,'combustible',{action:'expense',category:'combustible',amount:2000}));
  assert.equal(paid.revenue,37000.25);
  assert.equal(paid.expenses,2000);
  assert.equal(paid.driverShare,17500.12);
  assert.equal(paid.billingMode,'rental');
  const records=rows('billing_records');
  assert.equal(records.length,2);
  const payment=records.find(r=>r.source==='driver_cashbox');
  assert.equal(payment.dayKey,trip.earnedDay);
  for (const row of records) {
    assert.equal(row.billingMode,'rental');
    assert.equal(row.rentalMonth,'2026-12');
    assert.equal(buildInvoice(row,{}),null);
    for (const key of ['invoiceRequest','origin','destination','distanceKm','customer']) assert.equal(key in row,false);
  }
  await assert.rejects(call(next(paid,'cierre',{action:'close',pin:closePin})),errorCode('failed-precondition'));
  const fresh=await call(next(paid,'rendido',{action:'remit',depositCents:0,transferCents:Math.round(paid.toDavid*100)}));
  assert.equal(fresh.billingMode,'rental');
  assert.equal(fresh.billingModeVersion,1);
  assert.equal(fresh.revenue,0);
  assert.ok(fresh.sequence>paid.sequence);
  assert.deepEqual(await call(charge),fresh);
  assert.deepEqual(await admin(income),fresh);
  assert.equal(db.data.get('driver_cashboxes/'+uid).billingMode,'rental');
  for(const collection of ['driver_cashboxes','driver_cashbox_operations','driver_cashbox_closures','billing_records']){
    assert.equal(JSON.stringify(rows(collection)).includes(customer.documentNumber),false);
  }
  await call(next(fresh,'otro-viaje',{...trip,amount:5000}));
  assert.equal(rows('driver_rental_months').length,1);
  assert.equal(rows('driver_rental_months')[0].grossCents,4200025);
});

test('alquiler conserva el destino interno en movimientos sin cambiar las facturas ni Telegram',async()=>{
  const {call,rows}=account(rental);
  let box=await call({action:'get'});
  const google={source:'google',id:'ChIJ-prueba',label:'Hotel del Río',country:'BR'};
  const uber={source:'custom',id:'uber',label:'Uber'};
  const catalog={source:'catalog',id:'place-0',label:'Aeropuerto Internacional de Puerto Iguazú · Iguazú',country:'AR'};
  const destinations=[
    [{...google,label:'  Hotel  del Río ',coordinates:[-54.5,-25.6],customer},google],
    [{source:'catalog',id:'place-0',label:'Otro nombre',country:'PY'},catalog],
    [{source:'custom',id:'uber',label:'Texto ajeno'},uber]
  ];
  for (const [input,expected] of destinations) {
    const command=next(box,'destino-'+expected.id,{...trip,internalDestination:input});
    box=await call(command,uid,now+box.serviceCount);
    assert.deepEqual(await call({...command,internalDestination:expected}),box);
    await assert.rejects(call({...command,internalDestination:undefined}),errorCode('already-exists'));
    const payment=rows('billing_records').find(row=>row.clientOperationId===command.operationId);
    assert.deepEqual(payment.internalDestination,expected);
    assert.equal(payment.detail,'Servicio');
    for (const key of ['invoiceRequest','origin','destination','distanceKm','customer']) assert.equal(key in payment,false);
    assert.equal(buildInvoice(payment,{}),null);
    assert.equal(serviceCaption(payment).includes(expected.label),false);
    assert.equal(isRentalCashboxService(payment),true);
  }
  const history=await call({action:'history'});
  assert.deepEqual(history.items.map(r=>[r.description,r.destination,r.destinationCountry,r.amount]),[
    ['Uber','Uber',undefined,trip.amount],
    [catalog.label,catalog.label,'AR',trip.amount],
    [google.label,google.label,'BR',trip.amount]
  ]);
  assert.doesNotMatch(JSON.stringify(history),/ChIJ-prueba|coordinates|customer|internalDestination/);
  assert.equal(box.revenue,75000.75);
  assert.equal(rows('driver_rental_months')[0].grossCents,7500075);
  assert.doesNotMatch(JSON.stringify(rows('driver_rental_months')),/internalDestination|ChIJ-prueba|Hotel del Río|Uber/);
  assert.equal(rows('billing_records').length,3);
  assert.equal(rows('driver_cashbox_operations').length,3);
});

test('destinos de alquiler inválidos no registran ingresos y los cobros pendientes anteriores siguen funcionando',async()=>{
  const {call,rows}=account(rental);
  const box=await call({action:'get'});
  const google={source:'google',id:'ChIJ-prueba',label:'Hotel del Río',country:'AR'};
  const command=next(box,'viaje-anterior',trip);
  for (const internalDestination of ['Uber',{},false,{source:'custom',id:'otro'},{source:'catalog',id:'inexistente'},
    {...google,label:' '},{...google,label:'x'.repeat(301)},{...google,id:'x'.repeat(257)},
    {...google,id:22},{...google,country:'CA'}]){
    await assert.rejects(call({...command,internalDestination}),errorCode('invalid-argument'));
  }
  await assert.rejects(call({...command,destination:google,internalDestination:google}),errorCode('invalid-argument'));
  assert.equal(rows('billing_records').length,0);
  assert.equal(rows('driver_rental_months').length,0);
  const done=await call(command);
  assert.deepEqual(await call({...command,internalDestination:null}),done);
  await assert.rejects(call({...command,internalDestination:google}),errorCode('already-exists'));
  assert.equal('internalDestination' in rows('billing_records')[0],false);
  const [item]=(await call({action:'history'})).items;
  assert.equal(item.description,'Viaje cobrado');
  assert.equal('destination' in item,false);
  assert.equal('destinationCountry' in item,false);
});

test('el cobro pendiente requiere la versión vigente aunque se haya vuelto a seleccionar alquiler',async()=>{
  const {db,call,rows}=account(rental);
  const original=await call({action:'get'});
  const change=(mode,version)=>driverBillingMode({db,now,request:{data:{driverUid:uid,action:'set',mode,version,
    ...customer,cuit:customer.documentNumber}},assertAdmin:async()=> 'admin',isEligibleDriver:async()=>true,
    readiness:()=>({ready:true}),issuerReadiness:()=>({ready:true})});
  await change('service',1);
  await change('rental',2);
  const current=await call({action:'get'});
  assert.equal(current.billingMode,'rental');
  assert.equal(current.billingModeVersion,3);
  assert.equal(current.sequence,original.sequence+2);
  assert.equal(current.revision,original.revision+2);
  const draft=next(original,'pendiente',{...trip,earnedDay:'2026-12-12'});
  await assert.rejects(call(draft),e=>e.code==='failed-precondition' && e.details.reason==='cashbox-billing-mode-changed');
  assert.equal(rows('driver_rental_months').length,0);
  assert.equal(rows('billing_records').length,0);
  await call(next(current,'confirmado',{...trip,earnedDay:'2026-12-12',billingModeVersion:current.billingModeVersion}));
  assert.equal(rows('driver_rental_months')[0].grossCents,2500025);
});

test('una caja anterior a la configuración mantiene el saldo y publica una sola actualización de modalidad',async()=>{
  const {db,call}=account(rental);
  const key='driver_cashboxes/'+uid;
  db.data.set(key,{cycleId:'vigente',driverUid:uid,revision:4,sequence:19,serviceCount:3,revenueCents:30000,expensesCents:5000});
  const box=await call({action:'get'});
  assert.equal(box.cycleId,'vigente');
  assert.equal(box.net,250);
  assert.equal(box.revision,4);
  assert.equal(box.sequence,20);
  assert.equal(box.billingMode,'rental');
  assert.equal(db.data.get(key).billingModeVersion,1);
  assert.deepEqual(await call({action:'get'}),box);
});

test('una respuesta perdida se recupera por la misma clave aunque haya cambiado el modo y el mes',async()=>{
  const {db,call,rows}=account(rental);
  const box=await call({action:'get'});
  const payment=next(box,'cobro',trip);
  const prior=await call(payment);
  db.data.delete('driver_billing_modes/'+uid);
  const saved=db.data.get('driver_cashboxes/'+uid);
  db.data.set('driver_cashboxes/'+uid,{...saved,billingMode:'service',sequence:saved.sequence+1,revision:saved.revision+1});
  const result=await call(payment,uid,Date.parse('2027-01-05T12:00:00Z'));
  assert.equal(result.revenue,prior.revenue);
  assert.equal(result.billingMode,'service');
  await assert.rejects(call({...payment,amount:999}),errorCode('already-exists'));
  await assert.rejects(call({...payment,operationId:'nuevo'}),errorCode('failed-precondition'));
  assert.equal(rows('billing_records').length,1);
  assert.equal(rows('driver_rental_months')[0].grossCents,2500025);
});

test('una fecha de alquiler ajena al mes abierto no se suma al mes en curso',async()=>{
  const {call,rows}=account(rental);
  const box=await call({action:'get'});
  for(const earnedDay of ['2026-11-30','2026-12-13','2027-01-01']){
    await assert.rejects(call(next(box,'fuera',{...trip,earnedDay})),errorCode('failed-precondition'));
  }
  assert.equal(rows('billing_records').length,0);
  assert.equal(rows('driver_rental_months').length,0);
  assert.equal((await call({action:'get'})).revenue,0);
});

test('el cierre mensual permite recuperar recibos existentes pero bloquea cobros nuevos del mismo mes',async()=>{
  const {db,call,rows}=account(rental);
  const payment=next(await call({action:'get'}),'original',trip);
  const snapshot=await call(payment);
  const [key,month]=[...db.data].find(([path])=>path.startsWith('driver_rental_months/'));
  db.data.set(key,{...month,frozen:true});
  assert.deepEqual(await call(payment),snapshot);
  await assert.rejects(call({...payment,operationId:'nuevo'}),errorCode('failed-precondition'));
  assert.equal(rows('billing_records').length,1);
  assert.deepEqual(await call({action:'get'}),snapshot);
  assert.equal(rows('driver_rental_months')[0].grossCents,2500025);
});

test('Telegram solo recibe el servicio de alquiler sin factura de viaje ni datos del CUIT',async()=>{
  const {call,rows}=account(rental);
  await call(next(await call({action:'get'}),'telegram',trip));
  const [payment]=rows('billing_records');
  assert.equal(isCashboxService(payment),false);
  assert.equal(isRentalCashboxService(payment),true);
  assert.equal(serviceCaption(payment).replace(/\u00a0/g,' '),'Chofer: Chofer de prueba\nServicio · Alquiler mensual\nValor: $ 25.000,25');
  for (const extra of [{isSimulated:true},{suppressTelegram:true},{amount:0},{deleted:true},{source:'admin_cashbox'},
    {status:'canceled'},{invoiceRequest:{version:'arca_c_v1'}}]) {
    assert.equal(isRentalCashboxService({...payment,...extra}),false);
    assert.equal(isCashboxService({...payment,...extra}),false);
  }
});
