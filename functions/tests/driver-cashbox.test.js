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

test('los gastos por concepto se suman una vez y conservan el total previo del ciclo', async () => {
  const {call,rows,next,db} = setup();
  const start = await call({action:'get'});
  const legacy = await call(next(start,'gasto-previo',{action:'expenses',amount:20}));
  const wash = next(legacy,'lavado',{action:'expense',category:'lavadero',amount:10});
  const fuel = next(legacy,'nafta',{action:'expense',category:'combustible',amount:21.01});
  const other = next(legacy,'otro',{action:'expense',category:'otro',amount:3.14});
  await Promise.all([call(wash),call(wash),call(fuel),call(other),
    call(next(legacy,'segundo-lavado',{action:'expense',category:'lavadero',amount:10}))]);
  const box = await call({action:'get'});
  assert.equal(box.expenses,64.15);
  assert.equal(box.toDavid,-32.08);
  const receipts = rows('driver_cashbox_operations').filter(row=>row.action==='expense');
  assert.deepEqual(receipts.map(row=>[row.category,row.amountCents]),[
    ['lavadero',1000],['combustible',2101],['otro',314],['lavadero',1000]
  ]);
  assert.equal(rows('gastos').length,0);
  await assert.rejects(call(next(box,'legacy-removal',{action:'expenses',amount:0})),errorCode('failed-precondition'));
  const modified = await call(next(box,'legacy-update',{action:'expenses',amount:50}));
  assert.equal(modified.expenses,50);
  assert.equal(db.data.get('driver_cashboxes/'+uid).categorizedExpensesCents,4415);
});

test('cada concepto mensual del chofer se cobra una vez, incluso al cambiar el ciclo o el dispositivo', async () => {
  const {call,rows,next,db} = setup();
  const start = await call({action:'get'});
  const month = '2026-12';
  const monthly = category => ({action:'expense',category,expenseMonth:month,amount:15.01});
  const canon = next(start,'canon-1',monthly('canon'));
  const duplicated = error=>error.code==='already-exists' && error.details?.reason==='monthly-expense-already-paid';
  const payment = await Promise.allSettled([call(canon),call(next(start,'canon-2',monthly('canon')))]);
  assert.equal(payment.filter(item=>item.status==='fulfilled').length,1);
  assert.ok(duplicated(payment.find(item=>item.status==='rejected').reason));
  const all = ['canon','patente','seguro_auto','licencia','seguro_vida','monotributo'];
  await Promise.all(all.slice(1).map(category=>call(next(start,category,monthly(category)))));
  const box = await call({action:'get'});
  assert.deepEqual(box.monthlyExpenses,Object.fromEntries(all.map(category=>[category,15.01])));
  assert.equal(box.expenseMonth,month);
  assert.equal(box.expenses,90.06);
  assert.deepEqual(await call(canon),box);
  const fresh = await call(next(box,'close-monthly',{action:'close'}));
  assert.deepEqual(fresh.monthlyExpenses,box.monthlyExpenses);
  assert.equal(fresh.expenses,0);
  for (const category of all) await assert.rejects(call(next(fresh,'again-'+category,monthly(category))),duplicated);
  assert.equal(rows('driver_cashbox_operations').filter(row=>row.action==='expense').length,6);
  assert.equal(rows('driver_cashbox_closures')[0].expenses,90.06);
  assert.equal(rows('gastos').length,0);

  const other = {uid:'second'};
  db.data.set('choferes/second',{role:'driver'});
  const otherBox = await call({action:'get'},other);
  assert.equal((await call(next(otherBox,'canon-1',monthly('canon')),other)).expenses,15.01);
});

test('el mes de gastos sigue la medianoche argentina y un reintento no cambia de período', async () => {
  const {call,rows,next} = setup();
  const before = {now:Date.parse('2027-01-01T02:59:59.999Z')};
  const after = {now:before.now+1};
  const auth = {uid};
  const start = await call({action:'get'},auth,before);
  const beforeMonth = next(start,'seguro-dic',{action:'expense',category:'seguro_auto',amount:12,expenseMonth:'2026-12'});
  const paid = await call(beforeMonth,auth,before);
  assert.equal(paid.expenseMonth,'2026-12');
  assert.deepEqual(await call({action:'expense-status'},auth,after),{expenseMonth:'2027-01',monthlyExpenses:{}});
  const late = next(paid,'seguro-caduco',{action:'expense',category:'seguro_auto',amount:150,expenseMonth:'2026-12'});
  await assert.rejects(call(late,auth,after),error=>error.code==='failed-precondition' &&
    error.details?.reason==='cashbox-expense-month-changed' && error.details.expenseMonth==='2027-01');
  const january = await call(next(paid,'seguro-ene',{action:'expense',category:'seguro_auto',amount:30,
    expenseMonth:'2027-01'}),auth,after);
  assert.equal(january.expenses,42);
  assert.deepEqual(january.monthlyExpenses,{seguro_auto:30});
  await assert.rejects(call(late,auth,before),errorCode('failed-precondition'));
  assert.deepEqual(await call(beforeMonth,auth,after),january);
  assert.deepEqual(rows('driver_cashbox_operations').map(row=>row.expenseMonth),['2026-12','2027-01']);
});

test('detecta Canon/Patente digitales históricas por ID de perfil y respeta sus anulaciones', async () => {
  const {db,call,rows,next} = setup();
  const auth = {uid:'auth-legacy'};
  const month = '2026-12';
  db.data.set('choferes/profile-legacy',{authUid:auth.uid,role:'driver'});
  const canon = {driverUid:'profile-legacy',expenseType:'canon_compartido',expensePaymentMethod:'digital',
    status:'active',amount:130,createdAtMs:now};
  db.data.set('gastos/old-canon',canon);
  db.data.set('gastos/old-patente',{...canon,driverUid:auth.uid,expenseType:'patente_chofer',
    expenseMonth:month,status:'cancelled',amount:5});
  const box = await call({action:'get'},auth);
  const status = await call({action:'expense-status'},auth);
  assert.deepEqual(status,{expenseMonth:month,monthlyExpenses:{canon:130}});
  assert.equal((await call({action:'get'},auth)).expenses,0);
  await assert.rejects(call(next(box,'canon',{action:'expense',category:'canon',amount:12,expenseMonth:month}),auth),
    error=>error.code==='already-exists' && error.details.category==='canon');
  const paid = await call(next(box,'patente',{action:'expense',category:'patente',amount:70,expenseMonth:month}),auth);
  assert.deepEqual(paid.monthlyExpenses,{patente:70});
  assert.deepEqual(await call({action:'expense-status'},auth),{expenseMonth:month,monthlyExpenses:{canon:130,patente:70}});
  assert.equal(rows('gastos').length,2);
  assert.equal(db.data.get('admin_audit/monthly_profile-legacy_2026-12_patente').cashboxExpense,true);
});

test('reconoce los identificadores históricos y respeta el propietario explícito de otro chofer', async () => {
  const month = '2026-12';
  for (const alias of ['choferUid','driverId','choferId','uid','ownerUid','operatorUid']) {
    const {db,call,next} = setup();
    const legacy = {expensePaymentMethod:'digital',status:'active',amount:80,createdAtMs:now};
    db.data.set('gastos/legacy-canon',{...legacy,[alias]:uid,tipo:'canon_compartido'});
    db.data.set('gastos/otro-chofer',{...legacy,driverUid:'different',[alias]:uid,category:'patente'});
    const box = await call({action:'get'});
    assert.deepEqual(await call({action:'expense-status'}),{expenseMonth:month,monthlyExpenses:{canon:80}},alias);
    await assert.rejects(call(next(box,'canon-caja',{action:'expense',category:'canon',amount:20,expenseMonth:month})),
      error=>error.code==='already-exists' && error.details.category==='canon',alias);
    const allowed = await call(next(box,'patente-caja',{action:'expense',category:'patente',amount:20,expenseMonth:month}));
    assert.equal(allowed.expenses,20,alias);
  }
});

test('una carrera Admin/Caja sólo permite un gasto de Canon cualquiera sea el orden', async () => {
  const {commitMonthlyExpense,monthlyChargeId} = await import('../../admin-monthly-charges.js');
  const month = '2026-12';
  for (const adminFirst of [false,true]) {
    const {db,call,rows,next} = setup();
    const box = await call({action:'get'});
    const guardRef = db.collection('admin_audit').doc(monthlyChargeId(uid,month,'canon'));
    const expense = id=>db.collection('gastos').doc(id);
    const admin = () => db.runTransaction(tx=>commitMonthlyExpense({tx,guardRef,expenseRef:expense('admin'),
      expenseRefById:expense,operationId:'admin',fingerprint:'admin-fingerprint',guardData:{driverUid:uid,expenseMonth:month,concept:'canon'},
      payload:{idempotencyKey:'admin',submissionFingerprint:'admin-fingerprint',driverUid:uid,expenseType:'canon',
        expensePaymentMethod:'digital',expenseMonth:month,status:'active',amount:30}}));
    const driver = () => call(next(box,'driver',{action:'expense',category:'canon',amount:20,expenseMonth:month}));
    let queued;
    const firstQueued = new Promise(resolve=>{queued=resolve;});
    const runTransaction = db.runTransaction;
    db.runTransaction = fn=>{
      const result = runTransaction(fn);
      queued();
      return result;
    };
    const [first,second] = adminFirst ? [admin,driver] : [driver,admin];
    const firstSave = first();
    await firstQueued;
    const result = await Promise.allSettled([firstSave,second()]);
    assert.equal(result[0].status,'fulfilled');
    assert.equal(result[1].reason.code,adminFirst?'already-exists':'monthly-charge-exists');
    const current = await call({action:'get'});
    assert.equal(rows('gastos').length,adminFirst?1:0);
    assert.equal(current.expenses,adminFirst?0:20);
    if (!adminFirst) {
      const guard = db.data.get(guardRef.path);
      assert.match(guard.expenseId,/^driver_cashbox_operations\/[a-f0-9]+$/);
      assert.equal(db.data.get(guard.expenseId).operationId,'driver');
    }
    assert.deepEqual(await call({action:'expense-status'}),{expenseMonth:month,
      monthlyExpenses:{canon:adminFirst?30:20}});
  }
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
