'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomInt,createHash} = require('node:crypto');
const memoryDb = require('./memory-firestore');
const {driverCashbox} = require('../driver-cashbox');

const now = Date.parse('2026-12-05T01:00:00Z'); // Still Friday in Argentina.
const origin = {id:'iguazu', label:'Puerto Iguazú', coordinates:[-54.57,-25.60], country:'AR', source:'google'};
const destination = {id:'foz', label:'Foz', coordinates:[-54.58,-25.55], country:'BR', source:'google'};
const trip = {action:'service', amount:100, origin, destination, distanceKm:18.4};
const uid = 'chofer-1';
const errorCode = code => error => error.code === code;
function setup() {
  const db = memoryDb();
  const closePin = String(randomInt(10000)).padStart(4,'0');
  db.data.set('choferes/'+uid, {uid, nombre:'Raúl', activo:true, role:'driver'});
  const call = (data, auth={uid}, options={}) => driverCashbox({db, now, closePin, ...options, request:{auth,data},
    isEligibleDriver:(id,p) => id !== 'admin' && p.active !== false && p.activo !== false && p.role !== 'admin'});
  const rows = collection => [...db.data.entries()].filter(([key]) => key.startsWith(collection+'/')).map(([,value]) => value);
  const next = (box,operationId,fields) => ({cycleId:box.cycleId, revision:box.revision, operationId,
    ...(fields.action === 'close' ? {pin:closePin} : {}), ...fields});
  return {db, call, rows, next, closePin};
}

test('el recorrido del catálogo conserva los kilómetros de la app anterior al registrar y facturar', async()=>{
  const {call,next,rows}=setup();
  const box=await call({action:'get'});
  const airport={id:'place-0',source:'catalog'}, terminal={id:'place-1',source:'catalog'};
  await call(next(box,'catalog-route',{...trip,origin:airport,destination:terminal,distanceKm:999}));
  const [record]=rows('billing_records');
  assert.equal(record.distanceSource,'catalog');
  assert.equal(record.distanceKm,20.2);
  assert.equal(record.invoiceRequest.distanceKm,20.2);
  assert.equal(record.invoiceRequest.scope,'national');
  assert.equal(record.remisNumber,undefined);
  await assert.rejects(call(next(box,'unknown-place',{...trip,origin:{...airport,id:'inexistente'}})),errorCode('invalid-argument'));
  await call(next(box,'mixed',{...trip,origin:airport}));
  const mixed=rows('billing_records').find(r=>r.distanceSource==='google');
  assert.equal(mixed.distanceKm,18.4);
  assert.equal(mixed.invoiceRequest.scope,'international');
});

test('dos servicios concurrentes suman una vez cada uno y conservan el trámite fiscal', async () => {
  const {call,rows,next,db} = setup();
  const start = await call({action:'get'});
  assert.deepEqual(start, {cycleId:start.cycleId,revision:0,sequence:0,revenue:0,expenses:0,net:0,toDavid:0,serviceCount:0});
  const customer = {requested:true,name:'Pasajera',documentType:'DNI',documentNumber:'12345678',vatCondition:'consumer'};
  const first = next(start,'first',{...trip, customer, driverUid:'otro-chofer', scope:'national'});
  await Promise.all([call(first), call(first), call(next(start,'second',{...trip,amount:100.01}))]);
  const box = await call({action:'get'});
  assert.deepEqual(box, {...start, revenue:200.01,net:200.01,toDavid:100.01,revision:2,sequence:2,serviceCount:2});
  const open = db.data.get('driver_cashboxes/'+uid);
  for (const [key,value] of Object.entries(box)) assert.equal(open[key],value);
  assert.equal(open.driverName,'Raúl');
  const records = rows('billing_records');
  assert.equal(records.length,2);
  const record = records.find(r => r.amount === 100);
  assert.equal(record.driverUid,uid);
  assert.equal(record.driverName,'Raúl');
  assert.equal(record.settlementModel,'driver_net_half_v1');
  assert.equal(record.method,'driver_collected');
  assert.equal(record.type,'billing');
  assert.equal(record.moneyHolder,'driver');
  assert.equal(record.status,'completed');
  assert.equal(record.cashboxCycleId,start.cycleId);
  assert.equal(record.createdAt.toMillis(),now);
  assert.equal(record.invoiceRequest.version,'arca_c_v1');
  assert.equal(record.invoiceRequest.serviceDate,'2026-12-04');
  assert.equal(record.invoiceRequest.scope,'international');
  assert.equal(record.invoiceRequest.distanceKm,18.4);
  assert.deepEqual(record.invoiceRequest.customer,customer);
  assert.deepEqual(record.origin,origin);
  assert.deepEqual(record.destination,destination);
  assert.equal(record.weeklyPeriodId,'2026-11-28');
  assert.deepEqual(await call(first),box);
  await assert.rejects(call({...first,amount:111}),errorCode('already-exists'));
});

test('editar gastos reemplaza el total, admite caja negativa y cierra con histórico verificable', async () => {
  const {call,rows,next,db} = setup();
  db.data.set('billing_records/legacy',{driverUid:uid,amount:9999});
  db.data.set('gastos/legacy',{driverUid:uid,amount:1000});
  const start = await call({action:'get'});
  const first = next(start,'trip',trip);
  const withTrip = await call(first);
  const expense = next(withTrip,'expense',{action:'expenses',amount:40});
  const positive = await call(expense);
  assert.equal(positive.toDavid,30);
  const negative = await call(next(positive,'edit',{action:'expenses',amount:110.01}));
  assert.equal(negative.net,-10.01);
  assert.equal(negative.toDavid,-5.01);
  const close = next(negative,'close',{action:'close'});
  const [fresh,replay] = await Promise.all([call(close),call(close)]);
  assert.notEqual(fresh.cycleId,start.cycleId);
  assert.deepEqual(fresh,{...start,cycleId:fresh.cycleId,sequence:negative.sequence+1});
  assert.deepEqual(replay,fresh);
  const [receipt] = rows('driver_cashbox_closures');
  assert.equal(receipt.revenue,100);
  assert.equal(receipt.expenses,110.01);
  assert.equal(receipt.net,-10.01);
  assert.equal(receipt.toDavid,-5.01);
  assert.equal(receipt.driverShare,-5);
  assert.equal(receipt.serviceCount,1);
  assert.equal(receipt.cycleId,start.cycleId);
  assert.equal(receipt.driverUid,uid);
  assert.equal(receipt.closedAt.toMillis(),now);
  assert.equal(rows('billing_records').length,2);
  const newBox = await call(next(fresh,'next',trip));
  for (const old of [first,expense,close]) assert.deepEqual(await call(old),newBox);
  assert.equal(rows('driver_cashbox_closures').length,1);
  assert.deepEqual(db.data.get('billing_records/legacy'),{driverUid:uid,amount:9999});
  assert.deepEqual(db.data.get('gastos/legacy'),{driverUid:uid,amount:1000});
});

test('los cierres y las ediciones caducos no pisan operaciones concurrentes ni la caja siguiente', async () => {
  const {call,rows,next} = setup();
  const start = await call({action:'get'});
  await assert.rejects(call(next(start,'empty',{action:'close'})),errorCode('failed-precondition'));
  const expense = await call(next(start,'expense',{action:'expenses',amount:20}));
  assert.equal(expense.toDavid,-10);
  await assert.rejects(call(next(start,'stale-expense',{action:'expenses',amount:0})),errorCode('aborted'));
  await assert.rejects(call(next(start,'stale-close',{action:'close'})),errorCode('aborted'));
  const race = await Promise.allSettled([
    call(next(expense,'edit-a',{action:'expenses',amount:30})),call(next(expense,'edit-b',{action:'expenses',amount:0}))
  ]);
  assert.deepEqual(race.map(result=>result.status).sort(),['fulfilled','rejected']);
  assert.equal(race.find(result=>result.status==='rejected').reason.code,'aborted');
  const last = await call({action:'get'});
  const fresh = await call(next(last,'closing',{action:'close'}));
  assert.equal(rows('driver_cashbox_closures')[0].serviceCount,0);
  for (const fields of [trip,{action:'expenses',amount:40},{action:'close'}]) {
    await assert.rejects(call(next(last,'late-'+fields.action,fields)),errorCode('aborted'));
  }
  assert.deepEqual(await call({action:'get'}),fresh);
});

test('la caja pertenece al chofer autenticado activo y cada chofer puede usar la misma clave', async () => {
  const {db,call,rows,next} = setup();
  const start = await call({action:'get'});
  const add = next(start,'same-id',trip);
  const current = await call(add);
  await assert.rejects(call({action:'get'},null),errorCode('unauthenticated'));
  for (const auth of [{uid:'missing'},{uid,token:{admin:true}}]) {
    await assert.rejects(call({action:'get'},auth),errorCode('permission-denied'));
  }
  db.data.set('choferes/admin',{role:'admin'});
  await assert.rejects(call({action:'get'},{uid:'admin'}),errorCode('permission-denied'));
  db.data.set('choferes/second',{role:'driver'});
  const other = {uid:'second'};
  const second = await call({action:'get',driverUid:uid},other);
  await assert.rejects(call(add,other),errorCode('aborted'));
  assert.equal((await call(next(second,'same-id',trip),other)).revenue,100);
  assert.deepEqual(await call({action:'get'}),current);
  db.data.set('choferes/'+uid,{activo:false});
  await assert.rejects(call(add),errorCode('permission-denied'));
  assert.equal(rows('billing_records').length,2);
});

test('los insumos inválidos no generan cargos ni recibos de operación', async () => {
  const {call,next,rows} = setup();
  const start = await call({action:'get'});
  for (const changes of [{amount:0},{amount:-1},{amount:0.111},{amount:'20'},{amount:100000001},{amount:10000000},
    {origin:{...origin,source:'manual'}},{destination:origin},{origin:{...origin,coordinates:[-540,91]}},
    {distanceKm:0},{distanceKm:20001},{distanceKm:'18'},{operationId:'invalid/path'},{revision:-1},
    {customer:{requested:true,name:'X'}},{customer:{requested:'true',name:'X'}},
    {amount:{toString:'invalid'}},{action:'expenses',amount:-5}]) {
    await assert.rejects(call(next(start,'bad',{...trip,...changes})),errorCode('invalid-argument'));
  }
  assert.deepEqual(await call({action:'get'}),start);
  assert.equal(rows('billing_records').length,0);
  assert.equal(rows('driver_cashbox_operations').length,0);
});

test('el PIN se verifica sólo en el servidor y nunca se guarda, ni se incluye en la huella de cierre', async () => {
  const {db,call,next,rows,closePin} = setup();
  const box = await call(next(await call({action:'get'}),'sale',trip));
  const close = next(box,'close',{action:'close'});
  const wrong = String((Number(closePin)+1)%10000).padStart(4,'0');
  for (const pin of [undefined,wrong,Number(closePin)]) {
    await assert.rejects(call({...close,pin}),error=>error.code==='invalid-argument' && /^PIN incorrecto/.test(error.message));
  }
  for (const secret of [undefined,'','invalid']) {
    await assert.rejects(call(close,{uid},{closePin:secret}),errorCode('failed-precondition'));
  }
  assert.deepEqual(await call({action:'get'}),box);
  assert.equal(rows('driver_cashbox_closures').length,0);
  assert.equal(rows('driver_cashbox_operations').length,1);
  const fresh = await call(close);
  assert.deepEqual(await call({...close,pin:undefined}),fresh);
  const receipt = rows('driver_cashbox_operations').find(row=>row.action==='close');
  const identity = {action:'close',cycleId:close.cycleId,revision:close.revision,operationId:close.operationId};
  assert.equal(receipt.fingerprint,createHash('sha256').update(JSON.stringify(identity)).digest('hex'));
  function inspect(value) {
    if (!value || typeof value!=='object') {
      assert.ok(value!==closePin && value!==wrong,'A credential was persisted'); return;
    }
    for (const [key,item] of Object.entries(value)) {
      assert.ok(!key.toLowerCase().includes('pin'),'A PIN field was persisted');
      inspect(item);
    }
  }
  for (const record of db.data.values()) inspect(record);
});

test('el bloqueo de cierre es atómico, temporal e independiente de los servicios y de otros choferes', async () => {
  const {db,call,next,rows,closePin} = setup();
  const box = await call(next(await call({action:'get'}),'sale',trip));
  const close = next(box,'closing',{action:'close'});
  const wrong = String((Number(closePin)+1)%10000).padStart(4,'0');
  const attempts = await Promise.allSettled(Array.from({length:9},(_,index)=>
    call({...close,pin:wrong,operationId:'attempt-'+index})));
  assert.equal(attempts.filter(attempt=>attempt.reason?.code==='invalid-argument').length,4);
  assert.equal(attempts.filter(attempt=>attempt.reason?.code==='resource-exhausted').length,5);
  const limited = error=>error.code==='resource-exhausted' && error.details.retryAfterMs>0;
  await assert.rejects(call(close),limited);
  assert.equal(rows('driver_cashbox_closures').length,0);
  const active = await call(next(box,'while-blocked',trip));
  assert.equal(active.revenue,200);
  const other = {uid:'second'};
  db.data.set('choferes/second',{role:'driver'});
  const separate = await call(next(await call({action:'get'},other),'expense',{action:'expenses',amount:10}),other);
  assert.equal((await call(next(separate,'closing',{action:'close'}),other)).expenses,0);
  const retryAt = now+15*60*1000;
  const updatedClose = next(active,'closing',{action:'close'});
  await assert.rejects(call(updatedClose,{uid},{now:retryAt-1}),limited);
  assert.equal((await call(updatedClose,{uid},{now:retryAt})).revenue,0);
  assert.equal(rows('driver_cashbox_closures').length,2);
});

test('conserva el chofer histórico con ID de perfil distinto y respeta la autorización asíncrona', async () => {
  const {db,call} = setup();
  db.data.set('choferes/legacy-profile',{authUid:'old-driver',activo:true,nombre:'Antiguo'});
  const box = await call({action:'get'},{uid:'old-driver'});
  assert.equal(box.revenue,0);
  assert.equal(db.data.has('driver_cashboxes/legacy-profile'),false);
  await assert.rejects(driverCashbox({db,request:{auth:{uid},data:{action:'get'}},isEligibleDriver:async()=>false}),errorCode('permission-denied'));
});

test('al cerrar al mismo tiempo que un servicio queda guardado exactamente lo que vio el chofer', async () => {
  for (const closeFirst of [false,true]) {
    const {call,rows,next} = setup();
    const start = await call({action:'get'});
    const box = await call(next(start,'first',trip));
    const close = next(box,'closing',{action:'close'}), service = next(box,'last',trip);
    const race = await Promise.allSettled((closeFirst ? [close,service] : [service,close]).map(input=>call(input)));
    assert.equal(race[0].status,'fulfilled');
    assert.equal(race[1].reason.code,'aborted');
    const saved = rows('driver_cashbox_closures');
    assert.equal(saved.length,closeFirst ? 1 : 0);
    if (closeFirst) assert.equal(saved[0].revenue,100);
    assert.equal((await call({action:'get'})).revenue,closeFirst ? 0 : 200);
  }
});

test('el alcance fiscal se deriva de ambos países y deja en revisión un trayecto incierto', async () => {
  const {call,rows,next} = setup();
  const start = await call({action:'get'});
  for (const [id,from,to,expected] of [['ar','ARG','AR','national'],['br','BR','BR','unknown'],['missing','AR','','unknown']]) {
    await call(next(start,id,{...trip,origin:{...origin,country:from},destination:{...destination,country:to},scope:'international'}));
    assert.equal(rows('billing_records').find(row=>row.idempotencyKey===id).invoiceRequest.scope,expected);
  }
});

test('Operaciones sólo cruza una salida IGR con el número que eligió el chofer para ese servicio', async () => {
  const {REMIS_NUMBERS,paymentFitsExit,classifyRecordedCharge} = await import('../../ops-salidas.js');
  const {isIgrDeparture,remisNumbers} = require('../driver-cashbox-airport');
  assert.deepEqual(remisNumbers,[...REMIS_NUMBERS]);
  const airport = {...origin,id:'IGR',label:'Aeropuerto Internacional Cataratas del Iguazú · Puerto Iguazú',coordinates:[-54.4734,-25.7373]};
  assert.equal(isIgrDeparture(airport),true);
  assert.equal(isIgrDeparture({...airport,coordinates:[-54.48,-25.59],country:'BR'}),false);
  assert.equal(isIgrDeparture({...airport,label:'Hotel Aeropuerto IGR'}),false);
  const {db,call,rows,next} = setup();
  db.data.set('choferes/'+uid,{uid,activo:true,remisNumber:57});
  const start = await call({action:'get'});
  const fromAirport = {...trip,origin:airport,destination:origin};
  const selection = next(start,'number',{...fromAirport,remisNumber:134});
  await call(selection);
  const recorded = {...rows('billing_records')[0],id:'record'};
  const exit = {active:true,disposition:'own',remisNumber:134,markedAtMs:now-1000};
  assert.equal(paymentFitsExit(recorded,exit),true);
  assert.equal(paymentFitsExit(recorded,{...exit,remisNumber:57}),false);
  await assert.rejects(call({...selection,remisNumber:57}),errorCode('already-exists'));
  await call(next(start,'private',{...fromAirport,viajePrivado:true}));
  await call(next(start,'unspecified',fromAirport));
  await call(next(start,'arrives',{...trip,destination:airport}));
  for (const row of rows('billing_records').slice(1)) {
    assert.equal(paymentFitsExit({...row,id:'other'},exit),false);
    assert.equal(classifyRecordedCharge(row).kind,row.idempotencyKey==='private'?'private':'unclassified');
  }
  for (const fields of [{...trip,destination:airport,remisNumber:134},{...fromAirport,remisNumber:999},
    {...fromAirport,remisNumber:57,viajePrivado:true},{...fromAirport,remisNumber:'57'}]) {
    await assert.rejects(call(next(start,'bad-remis',fields)),errorCode('invalid-argument'));
  }
});

const modernTrip = {
  action:'service', collectionChannel:'qr_card', destination:{source:'catalog',id:'place-1'}, amount:100
};

test('los tres medios ingresan a Explora por el bruto exento y derivan el recorrido en el servidor', async () => {
  const {call,rows,next,db} = setup();
  const {enqueueInvoice} = require('../arca-worker');
  const fiscalConfig={enabled:true,environment:'homologation',regime:'general',invoiceType:6,
    driverCashboxTaxTreatment:'exempt_passenger_transport',taxPolicy:'domestic_taxi_exempt_up_to_100km_v1',
    approvedDriverUids:[uid],domesticTaxiExemptionVerified:true,exclusivePointOfSale:true,
    pointOfSale:3,cuit:'20123456786',legalName:'Prueba',address:'Oficina',grossIncomeId:'Prueba',
    activityStart:'2024-01-01',activeFrom:'2026-10-01T00:00:00-03:00'};
  const box = await call({action:'get'});
  for (const collectionChannel of ['qr_card','alias','cash']) {
    const command = next(box,collectionChannel,{...modernTrip,collectionChannel,origin:destination,distanceKm:999});
    await Promise.all([call(command),call(command)]);
    const record = rows('billing_records').find(row=>row.collectionChannel===collectionChannel);
    assert.ok(record,'Falta el cobro de '+collectionChannel);
    assert.equal(record.method,'driver_collected');
    assert.equal(record.paymentMethod,'driver_collected');
    assert.equal(record.moneyHolder,collectionChannel==='cash'?'driver':'explora');
    assert.equal(record.invoiceRequest.paymentChannel,'driver_collected');
    assert.equal(record.invoiceRequest.scope,'national');
    assert.equal(record.settlementModel,'driver_net_half_v1');
    assert.equal(record.origin.id,'place-0');
    assert.equal(record.destination.id,'place-1');
    assert.equal(record.distanceKm,20.2);
    assert.equal(record.invoiceRequest.distanceKm,20.2);
    assert.equal(record.amount,100);
    const {paymentId}=rows('driver_cashbox_operations').find(row=>row.operationId===collectionChannel);
    await Promise.all([enqueueInvoice(db,paymentId,fiscalConfig,now),enqueueInvoice(db,paymentId,fiscalConfig,now)]);
    const invoice=db.data.get('arca_invoices/'+paymentId);
    assert.equal(invoice.status,'queued');
    assert.equal(invoice.detail.ImpTotal,100);
    assert.equal(invoice.detail.ImpOpEx,100);
    assert.equal(invoice.detail.ImpIVA,0);
    await assert.rejects(call({...command,collectionChannel:collectionChannel==='cash'?'alias':'cash'}),errorCode('already-exists'));
  }
  assert.equal(rows('billing_records').length,3);
  assert.equal(rows('arca_invoices').length,3);
  assert.equal(rows('driver_cashbox_operations').length,3);
  const state=await call({action:'get'});
  assert.equal(state.officeSettlement.gross,300);
  assert.equal(state.officeSettlement.totalToDriver,150);
  assert.equal(state.officeSettlement.legacyToDavid,0);
});

test('si el destino es IGR el servidor fija el Hotel El Libertador y valida el recorrido y el medio', async () => {
  const {call,rows,next} = setup();
  const box = await call({action:'get'});
  const forgedAirport = {id:'place-0',source:'catalog',label:'Otro hotel',country:'BR',coordinates:[0,0]};
  const toAirport = next(box,'return',{...modernTrip,origin:destination,destination:forgedAirport,distanceKm:21});
  await call(toAirport);
  const record = rows('billing_records')[0];
  assert.match(record.origin.label,/Hotel El Libertador/i);
  assert.equal(record.invoiceRequest.scope,'national');
  assert.equal(record.destination.id,'place-0');
  assert.equal(record.distanceKm,21);
  const toHotel=next(box,'hotel',{...modernTrip,destination:{...record.origin,label:'Inyectado',country:'PY'},distanceKm:22});
  await call(toHotel);
  assert.deepEqual(rows('billing_records')[1].destination,record.origin);
  for(const changes of [{collectionChannel:null},{collectionChannel:'digital'},{collectionChannel:undefined},
    {destination:{source:'catalog',id:'fake-hotel'}},{destination:forgedAirport,distanceKm:null},{destination:null}]) {
    await assert.rejects(call(next(box,'invalid',{...modernTrip,...changes})),errorCode('invalid-argument'));
  }
  assert.equal(rows('billing_records').length,2);
});

test('combustible y lavadero se acumulan una vez, conservan el reparto y permiten corregir el tramo heredado', async () => {
  const {call,next,rows} = setup();
  const start=await call({action:'get'});
  const oldService=await call(next(start,'old-trip',{...trip,amount:40}));
  const mixed=await call(next(oldService,'old-expense',{action:'expenses',amount:10}));
  const modern=next(mixed,'modern',{...modernTrip,amount:100.01});
  const fuel=next(mixed,'fuel',{action:'expense',category:'fuel',amount:60});
  const wash=next(mixed,'wash',{action:'expense',category:'wash',amount:10});
  await Promise.all([call(modern),call(fuel),call(fuel),call(wash)]);
  const box=await call({action:'get'});
  assert.equal(box.revenue,140.01);
  assert.equal(box.expenses,80);
  assert.deepEqual(box.officeSettlement,{gross:100.01,expenses:70,expensesByCategory:{fuel:60,wash:10},
    driverShare:15,expenseReimbursement:70,totalToDriver:85,legacyToDavid:15,payoutStatus:'pending'});
  assert.equal(box.toDavid,15);
  await assert.rejects(call({...fuel,category:'wash'}),errorCode('already-exists'));
  for(const change of [{category:'other'},{amount:0},{amount:-1}]) {
    await assert.rejects(call(next(box,'bad-expense',{action:'expense',category:'fuel',amount:1,...change})),errorCode('invalid-argument'));
  }
  await assert.rejects(call(next(box,'would-erase',{action:'expenses',amount:69.99})),errorCode('failed-precondition'));
  const edited=await call(next(box,'correction',{action:'expenses',amount:76}));
  assert.deepEqual(edited.officeSettlement,{...box.officeSettlement,legacyToDavid:17});
  const close=next(edited,'close',{action:'close'});
  const [fresh,retry]=await Promise.all([call(close),call(close)]);
  assert.deepEqual(fresh,retry);
  assert.deepEqual(await call(fuel),fresh);
  assert.deepEqual(await call(modern),fresh);
  assert.equal(fresh.officeSettlement,undefined);
  assert.equal(rows('billing_records').length,2);
  assert.equal(rows('driver_cashbox_closures').length,1);
  assert.deepEqual(rows('driver_cashbox_closures')[0].officeSettlement,edited.officeSettlement);
  assert.equal(rows('driver_cashbox_closures')[0].toDavid,17);
});

test('el cierre concurre con el gasto y conserva exactamente la versión aprobada incluso con neto negativo',async()=>{
  for(const expenseFirst of [true,false]) {
    const {call,next,rows}=setup();
    const start=await call({action:'get'});
    const bill=await call(next(start,'fuel',{action:'expense',category:'fuel',amount:90.01}));
    assert.equal(bill.officeSettlement.driverShare,-45);
    assert.equal(bill.officeSettlement.totalToDriver,45.01);
    const close=next(bill,'close',{action:'close'});
    const expense=next(bill,'wash',{action:'expense',category:'wash',amount:5});
    const race=await Promise.allSettled((expenseFirst?[expense,close]:[close,expense]).map(form=>call(form)));
    assert.equal(race[0].status,'fulfilled');
    assert.equal(race[1].reason.code,'aborted');
    assert.equal(rows('driver_cashbox_closures').length,expenseFirst?0:1);
    if(!expenseFirst) assert.deepEqual(rows('driver_cashbox_closures')[0].officeSettlement,bill.officeSettlement);
    assert.equal(rows('billing_records').length,0);
  }
});

test('el historial completa servicios antiguos, distingue ajustes y pagina todas las entradas de la caja propia',async()=>{
  const {call,db,next}=setup();
  const box=await call({action:'get'});
  const old=next(box,'pending-old',trip);
  const first=await call(old);
  const receiptKey=[...db.data.keys()].find(path=>path.startsWith('driver_cashbox_operations/'));
  const {paymentId,fingerprint}=db.data.get(receiptKey);
  const normalizedPlace=p=>({id:p.id,label:p.label,coordinates:p.coordinates,country:p.country,source:'google'});
  const oldCommand={action:'service',cycleId:box.cycleId,revision:0,operationId:'pending-old',amountCents:10000,
    origin:normalizedPlace(origin),destination:normalizedPlace(destination),distanceKm:18.4,customer:{}};
  assert.equal(fingerprint,createHash('sha256').update(JSON.stringify(oldCommand)).digest('hex'));
  db.data.set(receiptKey,{driverUid:uid,cycleId:box.cycleId,action:'service',createdAtMs:now,amountCents:10000,paymentId,fingerprint});
  assert.deepEqual(await call(old),first);
  const change=await call(next(first,'old-expense',{action:'expenses',amount:30}));
  await call(next(change,'adjust',{action:'expenses',amount:10}));
  await call(next(box,'modern',modernTrip));
  for(let i=0;i<110;i++) await call(next(box,'fuel-'+i,{action:'expense',category:'fuel',amount:2}));
  db.data.set('driver_cashbox_operations/foreign',{driverUid:'another',cycleId:box.cycleId,action:'expense',amountCents:999});
  let page,entries=[],pages=0;
  do {
    page=await call({action:'timeline',cycleId:box.cycleId,afterId:page?.nextAfterId});
    assert.equal(page.cycleId,box.cycleId);
    entries.push(...page.entries);
    pages++;
    assert.ok(pages<6,'El cursor no avanza');
  } while(page.nextAfterId);
  assert.ok(pages>1);
  assert.equal(page.nextAfterId,null);
  assert.equal(entries.length,114);
  assert.equal(new Set(entries.map(entry=>entry.id)).size,114);
  assert.ok(entries.every(entry=>entry.atMs===now));
  const sales=entries.filter(entry=>entry.kind==='service');
  assert.deepEqual(sales.map(row=>row.distanceKm).sort((a,b)=>a-b),[18.4,20.2]);
  assert.equal(sales.find(row=>row.destination==='Foz').collectionChannel,undefined);
  assert.match(sales.find(row=>row.collectionChannel==='qr_card').destination,/Terminal/);
  assert.equal(entries.filter(row=>row.category==='fuel'&&row.amount===2).length,110);
  assert.deepEqual(entries.filter(row=>row.kind==='expenses').map(row=>row.amount).sort((a,b)=>a-b),[-20,30]);
  const timeline={action:'timeline',cycleId:box.cycleId};
  await assert.rejects(call({...timeline,afterId:'bad/cursor'}),errorCode('invalid-argument'));
  await assert.rejects(call(timeline,null),errorCode('unauthenticated'));
  db.data.set('choferes/other',{role:'driver'});
  await assert.rejects(call(timeline,{uid:'other'}),errorCode('aborted'));
  const active=await call({action:'get'});
  const fresh=await call(next(active,'close',{action:'close'}));
  await assert.rejects(call(timeline),errorCode('aborted'));
  assert.deepEqual(await call({...timeline,cycleId:fresh.cycleId}),{cycleId:fresh.cycleId,entries:[],nextAfterId:null});
});

test('el cierre publica una vez el extracto de la decena terminada y conserva su referencia al reintentar',async()=>{
  const {call,next}=setup();
  const active=await call(next(await call({action:'get'}),'service',modernTrip));
  const close=next(active,'publish',{action:'close'});
  const cutoff={now:Date.parse('2026-12-12T14:00:00-03:00')};
  const [fresh,retry]=await Promise.all([call(close,{uid},cutoff),call(close,{uid},cutoff)]);
  assert.equal(fresh.emittedStatementIds?.length,1);
  assert.match(fresh.emittedStatementIds[0],/^2026-12-05_/);
  assert.deepEqual(retry.emittedStatementIds,fresh.emittedStatementIds);
  const later=await call(next(fresh,'later',modernTrip),{uid},cutoff);
  assert.equal(later.emittedStatementIds,undefined);
  const replay=await call(close,{uid},cutoff);
  assert.deepEqual(replay.emittedStatementIds,fresh.emittedStatementIds);
  assert.equal(replay.cycleId,later.cycleId);
  assert.equal(replay.serviceCount,1);
});

test('un cierre vacío con PIN emite sólo decenas pendientes y no crea una liquidación sin actividad',async()=>{
  const {call,next,rows,closePin}=setup();
  const box=await call(next(await call({action:'get'}),'early',modernTrip));
  const empty=await call(next(box,'early-close',{action:'close'}));
  assert.equal(empty.canPublishStatement,undefined);
  const beforeCutoff={now:Date.parse('2026-12-04T23:59:59-03:00')};
  assert.equal((await call({action:'get'},{uid},beforeCutoff)).canPublishStatement,undefined);
  const cutoff={now:Date.parse('2026-12-05T00:00:00-03:00')};
  const due=await call({action:'get'},{uid},cutoff);
  assert.equal(due.canPublishStatement,true);
  const close=next(due,'empty-publish',{action:'close'});
  const wrong=String((Number(closePin)+1)%10000).padStart(4,'0');
  await assert.rejects(call({...close,pin:wrong},{uid},cutoff),errorCode('invalid-argument'));
  assert.equal((await call({action:'get'},{uid},cutoff)).canPublishStatement,true);
  const [fresh,replay]=await Promise.all([call(close,{uid},cutoff),call(close,{uid},cutoff)]);
  assert.deepEqual(fresh,replay);
  assert.equal(fresh.emittedStatementIds.length,1);
  assert.equal(fresh.serviceCount,0);
  assert.equal(fresh.cycleId,empty.cycleId);
  assert.ok(fresh.sequence>empty.sequence);
  assert.equal(rows('driver_cashbox_closures').length,1);
  const after=await call({action:'get'},{uid},cutoff);
  assert.equal(after.canPublishStatement,undefined);
  await assert.rejects(call(next(after,'second-confirm',{action:'close'}),{uid},cutoff),errorCode('failed-precondition'));
  assert.equal(rows('billing_records').length,1);
});
