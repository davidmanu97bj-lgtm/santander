'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomInt,createHash} = require('node:crypto');
const memoryDb = require('./memory-firestore');
const {driverCashbox,adminDriverCashbox} = require('../driver-cashbox');
const {HttpsError} = require('firebase-functions/v2/https');
const {cashboxMonthlyExpenses,selectableCashboxMonthlyExpenses} = require('../monthly-expense-policy.mjs');

const now = Date.parse('2026-12-05T01:00:00Z'); // Still Friday in Argentina.
const origin = {id:'iguazu', label:'Puerto Iguazú', coordinates:[-54.57,-25.60], country:'AR', source:'google'};
const destination = {id:'foz', label:'Foz', coordinates:[-54.58,-25.55], country:'BR', source:'google'};
const trip = {action:'service', amount:100, origin, destination, distanceKm:18.4};
const uid = 'chofer-1';
const errorCode = code => error => error.code === code;
const pin = value => String(value%10000).padStart(4,'0');
const fixedExpenses = {
  canon:300000, seguro_auto:50000, patente:70000, licencia:70000, seguro_vida:17000, monotributo:45000
};
const monthly = (category,expenseMonth='2026-12')=>({action:'expense',category,expenseMonth,amount:fixedExpenses[category]});
const adminMonthly = (category,driverUid=uid)=>({...monthly(category),driverUid,holder:'explora',method:'digital',
  detail:'Pago mensual de Administración',withoutReceipt:true});
function setup() {
  const db = memoryDb();
  const closePin = pin(randomInt(10000));
  const expensePin = pin(Number(closePin)+1);
  db.data.set('choferes/'+uid, {uid, nombre:'Raúl', activo:true, role:'driver'});
  const isEligibleDriver = (id,p) => id !== 'admin' && p.active !== false && p.activo !== false && p.role !== 'admin';
  const call = (data, auth={uid}, options={}) => driverCashbox({db, now, closePin, ...options, request:{auth,data},
    isEligibleDriver});
  const assertAdmin = ({auth}) => {
    if (auth?.uid !== 'admin') throw new HttpsError('permission-denied','Admin requerido.');
    return auth.uid;
  };
  const admin = (data, auth={uid:'admin'}, options={}) => adminDriverCashbox({db,now,expensePin,assertAdmin,isEligibleDriver,
    request:{auth,data},getProof:async()=>null,...options});
  const rows = collection => [...db.data.entries()].filter(([key]) => key.startsWith(collection+'/')).map(([,value]) => value);
  const next = (box,operationId,fields) => ({cycleId:box.cycleId, revision:box.revision, operationId,
    ...(fields.action === 'close' ? {pin:closePin} : fields.expenseMonth && fields.driverUid ? {pin:expensePin} : {}), ...fields});
  const settle = async (box,id,auth,options) => {
    const close = next(box,id,{action:'close'});
    if (box.toDavid<=0) return call(close,auth,options);
    await assert.rejects(call(close,auth,options),e=>e.details?.reason==='cashbox-remittance-required');
    const transferCents=Math.round(box.toDavid*100);
    return call(next(box,id,{action:'remit',transferCents,depositCents:0}),auth,{...options,
      getRemittanceProofs:async()=>({transfer:{path:'archive/'+id,generation:'1',size:100,
        contentType:'image/jpeg',md5Hash:Buffer.alloc(16).toString('base64')}})});
  };
  return {db, call, admin, rows, next, closePin, expensePin,settle};
}

const hash = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function seedLegacyExpense(db,input) {
  const {action,cycleId,revision,operationId,amount,category,expenseMonth} = input;
  const path = 'driver_cashboxes/'+uid;
  const box = db.data.get(path);
  const amountCents = Math.round(amount*100);
  const monthlyFields = expenseMonth ? {category,expenseMonth} : {};
  const command = {action,cycleId,revision,operationId,amountCents,...monthlyFields};
  db.data.set('driver_cashbox_operations/'+hash([uid,operationId]),{
    ...command,driverUid:uid,fingerprint:hash(command),settlementModel:box.settlementModel,createdAtMs:now
  });
  const expensesCents = action==='expenses' ? amountCents : box.expensesCents+amountCents;
  db.data.set(path,{...box,expensesCents,revision:revision+1,sequence:box.sequence+1,
    ...(expenseMonth ? {expenseMonth,monthlyExpenses:{[category]:amount}} : {})});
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
  assert.deepEqual(start, {cycleId:start.cycleId,revision:0,sequence:0,revenue:0,expenses:0,net:0,toDavid:0,
    driverShare:0,davidShare:0,serviceCount:0,billingMode:'service',billingModeVersion:0,remitted:0});
  const customer = {requested:true,name:'Pasajera',documentType:'DNI',documentNumber:'12345678',vatCondition:'consumer'};
  const first = next(start,'first',{...trip, customer, driverUid:'otro-chofer', scope:'national'});
  await Promise.all([call(first), call(first), call(next(start,'second',{...trip,amount:100.01}))]);
  const box = await call({action:'get'});
  assert.deepEqual(box, {...start,revenue:200.01,net:200.01,toDavid:100.01,driverShare:100,davidShare:100.01,
    revision:2,sequence:2,serviceCount:2});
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

test('sumar gastos admite caja negativa y guarda un cierre con histórico verificable', async () => {
  const {call,rows,next,db} = setup();
  db.data.set('billing_records/legacy',{driverUid:uid,amount:9999});
  db.data.set('gastos/legacy',{driverUid:uid,amount:1000});
  const start = await call({action:'get'});
  const first = next(start,'trip',trip);
  const withTrip = await call(first);
  const expense = next(withTrip,'expense',{action:'expense',category:'otro',amount:40});
  const positive = await call(expense);
  assert.equal(positive.toDavid,30);
  assert.equal(positive.driverShare,30);
  const negative = await call(next(positive,'nafta',{action:'expense',category:'combustible',amount:70.01}));
  assert.equal(negative.net,-10.01);
  assert.equal(negative.toDavid,-5.01);
  assert.equal(negative.driverShare,-5);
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

test('tu parte en Caja coincide al centavo con el cierre para netos pares, impares y cero', async () => {
  for (const [expense,net,driverShare] of [
    [99.98,0.02,0.01],[99.99,0.01,0],[100,0,0],[100.01,-0.01,0],[100.02,-0.02,-0.01]
  ]) {
    const {call,rows,next,settle} = setup();
    const start = await call({action:'get'});
    const charged = await call(next(start,'charge',trip));
    const box = await call(next(charged,'expense',{action:'expense',category:'otro',amount:expense}));
    assert.equal(box.net,net);
    assert.equal(box.driverShare,driverShare);
    const reopened = await settle(box,'close');
    assert.equal(rows('driver_cashbox_closures')[0].driverShare,driverShare);
    assert.equal(reopened.driverShare,0);
  }
});

test('un cierre caduco no pisa gastos concurrentes y la caja cerrada no admite nuevos gastos', async () => {
  const {call,rows,next} = setup();
  const start = await call({action:'get'});
  await assert.rejects(call(next(start,'empty',{action:'close'})),errorCode('failed-precondition'));
  const expense = await call(next(start,'expense',{action:'expense',category:'otro',amount:20}));
  assert.equal(expense.toDavid,-10);
  await assert.rejects(call(next(start,'stale-close',{action:'close'})),errorCode('aborted'));
  const fresh = await call(next(expense,'closing',{action:'close'}));
  assert.equal(rows('driver_cashbox_closures')[0].serviceCount,0);
  for (const fields of [trip,{action:'expense',category:'otro',amount:40},{action:'close'}]) {
    await assert.rejects(call(next(expense,'late-'+fields.action,fields)),errorCode('aborted'));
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
  const box = await call(next(await call({action:'get'}),'expense',{action:'expense',category:'otro',amount:100}));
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
  const expense = await call(next(await call({action:'get'}),'expense',{action:'expense',category:'otro',amount:200}));
  const box = await call(next(expense,'sale',trip));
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
  const separate = await call(next(await call({action:'get'},other),'expense',{action:'expense',category:'otro',amount:10}),other);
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
  const former = next(start,'gasto-previo',{action:'expenses',amount:20});
  seedLegacyExpense(db,former);
  const legacy = await call(former);
  assert.equal(legacy.expenses,20);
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
  await assert.rejects(call(next(box,'legacy-update',{action:'expenses',amount:50})),errorCode('failed-precondition'));
  assert.deepEqual(await call(former),box);
  await assert.rejects(call({...former,amount:30}),errorCode('already-exists'));
  assert.equal(rows('driver_cashbox_operations').filter(row=>row.action==='expenses').length,1);
});

test('cada concepto mensual del chofer se cobra una vez, incluso al cambiar el ciclo o el dispositivo', async () => {
  const {call,rows,next,db} = setup();
  const start = await call({action:'get'});
  const month = '2026-12';
  const canon = next(start,'canon-1',monthly('canon'));
  const duplicated = error=>error.code==='already-exists' && error.details?.reason==='monthly-expense-already-paid';
  const payment = await Promise.allSettled([call(canon),call(next(start,'canon-2',monthly('canon')))]);
  assert.equal(payment.filter(item=>item.status==='fulfilled').length,1);
  assert.ok(duplicated(payment.find(item=>item.status==='rejected').reason));
  const all = ['canon','patente','seguro_auto','licencia','seguro_vida','monotributo'];
  await Promise.all(all.slice(1).map(category=>call(next(start,category,monthly(category)))));
  const box = await call({action:'get'});
  assert.deepEqual(box.monthlyExpenses,fixedExpenses);
  assert.equal(box.expenseMonth,month);
  assert.equal(box.expenses,552000);
  assert.deepEqual(await call({...canon,pin:undefined}),box);
  const fresh = await call(next(box,'close-monthly',{action:'close'}));
  assert.deepEqual(fresh.monthlyExpenses,box.monthlyExpenses);
  assert.equal(fresh.expenses,0);
  for (const category of all) await assert.rejects(call(next(fresh,'again-'+category,monthly(category))),duplicated);
  assert.equal(rows('driver_cashbox_operations').filter(row=>row.action==='expense').length,6);
  assert.equal(rows('driver_cashbox_closures')[0].expenses,552000);
  assert.equal(rows('gastos').length,0);

  const other = {uid:'second'};
  db.data.set('choferes/second',{role:'driver'});
  const otherBox = await call({action:'get'},other);
  assert.equal((await call(next(otherBox,'canon-1',monthly('canon')),other)).expenses,300000);
});

test('el chofer carga el importe que pagó sin PIN y su reintento no lo duplica', async () => {
  const {call,rows,next,expensePin} = setup();
  const start = await call({action:'get'});
  const payment = next(start,'driver-pay',{...monthly('canon'),amount:73419.89});
  assert.ok(!Object.hasOwn(payment,'pin'));
  for (const amount of [0,-2,3.001,'123',100000001]) {
    await assert.rejects(call({...payment,amount}),errorCode('invalid-argument'));
  }
  await assert.rejects(call({...payment,amount:undefined,pin:expensePin}),error=>error.code==='invalid-argument' &&
    /Ingresá el importe/.test(error.message));
  assert.deepEqual(await call({action:'get'}),start);
  const saved = await call(payment);
  assert.equal(saved.expenses,73419.89);
  assert.deepEqual(saved.monthlyExpenses,{canon:73419.89});
  assert.deepEqual(await call({...payment,pin:expensePin,driverProfileId:'otro-chofer'}),saved);
  const [receipt] = rows('driver_cashbox_operations');
  assert.equal(receipt.amountCents,7341989);
  assert.ok(!Object.hasOwn(receipt,'pin'));
  assert.equal(rows('driver_cashbox_expense_attempts').length,0);
  await assert.rejects(call({...payment,operationId:'second-payment',amount:2}),error=>error.details?.reason==='monthly-expense-already-paid');
});

test('Administración conserva el catálogo fijo y verifica su PIN sólo en el servidor', async () => {
  assert.deepEqual(selectableCashboxMonthlyExpenses,[
    {category:'canon',label:'Cannon',amount:300000},
    {category:'seguro_auto',label:'Seguro',amount:50000},
    {category:'patente',label:'Patente',amount:70000},
    {category:'licencia',label:'Habilitación',amount:70000}
  ]);
  assert.deepEqual(cashboxMonthlyExpenses,[
    ...selectableCashboxMonthlyExpenses,
    {category:'seguro_vida',label:'Vida',amount:17000},
    {category:'monotributo',label:'Monotributo',amount:45000}
  ]);
  const {db,call,admin,rows,next,expensePin,closePin} = setup();
  const start = await call({action:'get'});
  const payment = next(start,'canon-pay',adminMonthly('canon'));
  const {pin:inputPin,amount} = payment;
  assert.equal(inputPin,expensePin);
  await assert.rejects(admin({...payment,amount:amount-1}),error=>error.code==='invalid-argument' &&
    error.details?.reason==='cashbox-expense-amount-mismatch');
  for (const wrong of [undefined,closePin,Number(expensePin),'abc']) {
    await assert.rejects(admin({...payment,pin:wrong}),error=>error.code==='invalid-argument' &&
      error.details?.reason==='cashbox-expense-pin');
  }
  await assert.rejects(admin(payment,undefined,{expensePin:undefined}),error=>error.code==='failed-precondition' &&
    error.details?.reason==='cashbox-expense-pin');
  assert.equal(rows('driver_cashbox_operations').length,0);
  assert.equal(rows('admin_audit').length,0);
  assert.deepEqual(await call({action:'get'}),start);

  const box = await admin(payment);
  assert.equal(box.expenses,amount);
  const [receipt] = rows('driver_cashbox_operations');
  assert.equal(receipt.amountCents,30000000);
  const expenseFields = JSON.stringify([...db.data.entries()].filter(([key])=>key.startsWith('driver_cashbox_') || key.startsWith('admin_audit/')));
  assert.ok(!expenseFields.includes(`"${expensePin}"`));
  assert.ok(!expenseFields.includes('"pin"'));
  assert.deepEqual(await admin({...payment,pin:undefined},undefined,{expensePin:undefined}),box);
  assert.equal(rows('driver_cashbox_operations').length,1);
});

test('una operación mensual anterior conserva su importe original y su reintento sin PIN', async () => {
  const {db,call,next,rows} = setup();
  const start = await call({action:'get'});
  const oldPayment = next(start,'old-insurance',{...monthly('seguro_auto'),amount:99.75,pin:undefined});
  seedLegacyExpense(db,oldPayment);
  const replay = await call(oldPayment);
  assert.equal(replay.expenses,99.75);
  assert.deepEqual(replay.monthlyExpenses,{seguro_auto:99.75});
  await assert.rejects(call(next(replay,'duplicate',monthly('seguro_auto'))),error=>error.code==='already-exists' &&
    error.details?.reason==='monthly-expense-already-paid');
  const reopened = await call(next(replay,'close',{action:'close'}));
  assert.deepEqual(await call(oldPayment),reopened);
  assert.equal(rows('driver_cashbox_closures')[0].expenses,99.75);
});

test('el límite del PIN de Administración no bloquea cargas del chofer ni sus cierres', async () => {
  const {db,call,admin,rows,next,expensePin,closePin} = setup();
  const start = await call({action:'get'});
  const wrong = closePin;
  assert.notEqual(wrong,expensePin);
  const attempts = await Promise.allSettled(Array.from({length:9},(_,index)=>
    admin(next(start,'monthly-'+index,{...adminMonthly('seguro_auto'),pin:wrong}))));
  const limited = error=>error.code==='resource-exhausted' && error.details?.reason==='cashbox-expense-pin' &&
    error.details.retryAfterMs>0;
  assert.equal(attempts.filter(item=>item.reason?.code==='invalid-argument').length,4);
  assert.equal(attempts.filter(item=>item.reason && limited(item.reason)).length,5);
  await assert.rejects(admin(next(start,'blocked',adminMonthly('seguro_vida'))),limited);
  assert.equal(rows('driver_cashbox_operations').length,0);

  const manual = await call(next(start,'seguro-vida',{...monthly('seguro_vida'),amount:16.25}));
  assert.equal(manual.expenses,16.25);
  const fresh = await call(next(manual,'close',{action:'close'}));
  await assert.rejects(admin(next(fresh,'after-close',adminMonthly('seguro_auto'))),limited);
  const other = {uid:'other'};
  db.data.set('choferes/other',{role:'driver'});
  const otherBox = await call({action:'get'},other);
  assert.equal((await admin(next(otherBox,'s-other',adminMonthly('seguro_auto',other.uid)))).expenses,50000);
  const retryAt = now+15*60*1000;
  assert.equal((await admin(next(fresh,'try-again',adminMonthly('seguro_auto')),undefined,{now:retryAt})).expenses,50000);
});

test('el mes de gastos sigue la medianoche argentina y un reintento no cambia de período', async () => {
  const {call,rows,next} = setup();
  const before = {now:Date.parse('2027-01-01T02:59:59.999Z')};
  const after = {now:before.now+1};
  const auth = {uid};
  const start = await call({action:'get'},auth,before);
  const beforeMonth = next(start,'seguro-dic',monthly('seguro_auto'));
  const paid = await call(beforeMonth,auth,before);
  assert.equal(paid.expenseMonth,'2026-12');
  assert.deepEqual(await call({action:'expense-status'},auth,after),{expenseMonth:'2027-01',monthlyExpenses:{}});
  const late = next(paid,'seguro-caduco',monthly('seguro_auto'));
  await assert.rejects(call(late,auth,after),error=>error.code==='failed-precondition' &&
    error.details?.reason==='cashbox-expense-month-changed' && error.details.expenseMonth==='2027-01');
  const january = await call(next(paid,'seguro-ene',monthly('seguro_auto','2027-01')),auth,after);
  assert.equal(january.expenses,100000);
  assert.deepEqual(january.monthlyExpenses,{seguro_auto:50000});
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
  await assert.rejects(call(next(box,'canon',monthly('canon')),auth),
    error=>error.code==='already-exists' && error.details.category==='canon');
  const paid = await call(next(box,'patente',monthly('patente')),auth);
  assert.deepEqual(paid.monthlyExpenses,{patente:70000});
  assert.deepEqual(await call({action:'expense-status'},auth),{expenseMonth:month,monthlyExpenses:{canon:130,patente:70000}});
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
    await assert.rejects(call(next(box,'canon-caja',monthly('canon'))),
      error=>error.code==='already-exists' && error.details.category==='canon',alias);
    const allowed = await call(next(box,'patente-caja',monthly('patente')));
    assert.equal(allowed.expenses,70000,alias);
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
    const driver = () => call(next(box,'driver',monthly('canon')));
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
    assert.equal(current.expenses,adminFirst?0:300000);
    if (!adminFirst) {
      const guard = db.data.get(guardRef.path);
      assert.match(guard.expenseId,/^driver_cashbox_operations\/[a-f0-9]+$/);
      assert.equal(db.data.get(guard.expenseId).operationId,'driver');
    }
    assert.deepEqual(await call({action:'expense-status'}),{expenseMonth:month,
      monthlyExpenses:{canon:adminFirst?30:300000}});
  }
});

test('una Caja suma importes completos de ambos roles y concilia quién los tiene sin duplicar la cuenta anterior', async () => {
  const {db,call,admin,rows,next,settle} = setup();
  db.data.set('choferes/profile',{authUid:'auth-driver',active:true,role:'driver',nombre:'Chofer prueba'});
  const auth = {uid:'auth-driver'};
  await assert.rejects(admin({action:'load',driverUid:'profile'},auth),errorCode('permission-denied'));
  const start = await admin({action:'load',driverUid:'profile'});
  assert.equal(db.data.has('driver_cashboxes/auth-driver'),true);
  assert.equal(db.data.has('driver_cashboxes/profile'),false);
  const charge = await call(next(start,'service',trip),auth);
  await call(next(charge,'driver-expense',{action:'expense',category:'otro',amount:20}),auth);
  const income = next(start,'income',{driverUid:'profile',action:'income',amount:45.01,
    method:'digital',holder:'explora',detail:'Ingreso de Administración'});
  const expense = next(start,'expense',{driverUid:'profile',action:'expense',category:'lavadero',amount:55,
    method:'digital',holder:'explora',detail:'Lavado',proofPath:'gastos/profile/expense/imagen.png',proofUrl:'https://arbitrary.invalid'});
  let checks = 0;
  const getProof = async path=>{
    checks++;
    assert.equal(path,expense.proofPath);
    return {url:'https://storage.test/proof',mimeType:'image/png'};
  };
  await Promise.all([admin(income),admin({...income,revision:1}),admin(expense,undefined,{getProof}),
    admin({...expense,revision:2},undefined,{getProof})]);
  assert.equal(checks,1);
  assert.deepEqual(await admin({action:'load',driverUid:'profile'}),await call({action:'get'},auth));
  const mixed = await call({action:'get'},auth);
  assert.equal(mixed.revenue,145.01);
  assert.equal(mixed.expenses,75);
  assert.equal(mixed.net,70.01);
  assert.equal(mixed.driverShare,35);
  assert.equal(mixed.davidShare,35.01);
  assert.equal(mixed.toDavid,45);

  const storedIncome = rows('billing_records').find(row=>row.source==='admin_cashbox');
  assert.equal(storedIncome.moneyHolder,'explora');
  assert.equal(storedIncome.type,'cashbox_income');
  assert.equal(storedIncome.excludeFromBillingGross,true);
  assert.equal(storedIncome.suppressTelegram,true);
  assert.equal(storedIncome.invoiceRequest,undefined);
  assert.equal(storedIncome.cashboxCycleId,start.cycleId);
  const [storedExpense] = rows('gastos');
  assert.equal(storedExpense.payerRole,'explora');
  assert.equal(storedExpense.autoApplyToBilling,false);
  assert.equal(storedExpense.proofUrl,'https://storage.test/proof');
  assert.equal(storedExpense.cashboxCycleId,start.cycleId);

  const {calculateOpenBillingBalance,calculateTeamRealtimeSettlementBalance} = require('../telegram-billing-balance');
  assert.deepEqual(calculateOpenBillingBalance({records:[storedIncome],expenses:[storedExpense]}),calculateOpenBillingBalance({}));
  assert.deepEqual(calculateTeamRealtimeSettlementBalance({records:[storedIncome],expenses:[storedExpense]}),
    calculateTeamRealtimeSettlementBalance({}));
  const {quoteFromInput} = require('../period-closure');
  const legacyInput = {records:[],expenses:[],closures:[],uberWeeks:[],debts:[]};
  assert.deepEqual(quoteFromInput(auth.uid,{...legacyInput,records:[{...storedIncome,id:'admin-income'}],
    expenses:[{...storedExpense,id:'admin-expense'}]}),quoteFromInput(auth.uid,legacyInput));

  const closed = await settle(mixed,'close',auth);
  assert.notEqual(closed.cycleId,mixed.cycleId);
  const [snapshot] = rows('driver_cashbox_closures');
  assert.equal(snapshot.driverShare,mixed.driverShare);
  assert.equal(snapshot.davidShare,mixed.davidShare);
  assert.equal(snapshot.remitted,mixed.toDavid);
  assert.equal(snapshot.toDavid,0);
  assert.deepEqual(await admin(income),closed);
  await assert.rejects(admin({...expense,operationId:'late',withoutReceipt:true,proofPath:undefined}),errorCode('aborted'));
  assert.equal(rows('driver_cashbox_closures').length,1);
});

test('un ingreso administrativo alcanza para cerrar y su titular puede ser el chofer', async () => {
  const {settle,admin,rows,next} = setup();
  const box = await admin({action:'load',driverUid:uid});
  const income = next(box,'income-only',{driverUid:uid,action:'income',amount:40,method:'digital',holder:'driver',detail:'Cobró el chofer'});
  const saved = await admin(income);
  assert.equal(saved.serviceCount,0);
  assert.equal(saved.toDavid,20);
  const close = await settle(saved,'close-income-only');
  assert.equal(close.revenue,0);
  assert.equal(rows('driver_cashbox_closures')[0].revenue,40);
});

test('Admin y chofer comparten pagos mensuales, PIN, ciclo, idempotencia y ámbito de origen', async () => {
  const {admin,call,db,rows,next,expensePin} = setup();
  const box = await call({action:'get'});
  const fields = {driverUid:uid,holder:'explora',method:'cash',detail:'Canon mensual',withoutReceipt:true};
  const monthlyAdmin = next(box,'canon-admin',{...monthly('canon'),...fields,category:'canon_compartido'});
  await assert.rejects(admin({...monthlyAdmin,pin:undefined}),error=>error.details?.reason==='cashbox-expense-pin');
  const correct = await admin({...monthlyAdmin,pin:expensePin});
  assert.equal(correct.expenses,300000);
  assert.equal(correct.driverShare,-150000);
  assert.equal(correct.toDavid,150000);
  assert.equal(rows('gastos')[0].receiptWaived,true);
  assert.equal(rows('gastos')[0].expenseType,'canon_compartido');
  assert.equal(rows('gastos')[0].expensePaymentMethod,'cash');
  assert.deepEqual(await admin({...monthlyAdmin,pin:undefined}),correct);
  await assert.rejects(call(next(correct,'canon-driver',monthly('canon'))),error=>error.details?.reason==='monthly-expense-already-paid');

  const legacy = {driverUid:uid,amount:35,payerRole:'explora',expensePaymentMethod:'digital',registeredByAdmin:true,
    createdByRole:'admin',status:'active',createdAtMs:now,autoApplyToBilling:true};
  db.data.set('gastos/legacy-operation',legacy);
  const sameSource = next(correct,'legacy-operation',{...fields,action:'expense',category:'otro',amount:35});
  await assert.rejects(admin(sameSource),errorCode('already-exists'));
  await assert.rejects(admin({...sameSource,operationId:'loan',category:'prestamo'}),errorCode('invalid-argument'));
  await assert.rejects(admin({...sameSource,operationId:'proof',withoutReceipt:false,
    proofPath:'gastos/other-driver/proof/document.pdf'}),errorCode('invalid-argument'));
  assert.deepEqual(await admin({action:'load',driverUid:uid}),correct);
  assert.deepEqual(db.data.get('gastos/legacy-operation'),legacy);
});

test('Movimientos muestra los asientos del ciclo abierto del chofer y de Administración sin datos fiscales', async () => {
  const {db,call,admin,next,settle} = setup();
  const start = await call({action:'get'});
  const customer = {requested:true,name:'Pasajero privado',documentType:'DNI',documentNumber:'26468089',vatCondition:'consumer'};
  const service = next(start,'history-trip',{...trip,customer});
  const received = await call(service);
  assert.deepEqual(await call(service),received);
  const fueled = await call(next(received,'history-fuel',{action:'expense',category:'combustible',amount:12.25}),undefined,{now:now+100});
  const bank = next(fueled,'history-income',{driverUid:uid,action:'income',amount:35.81,
    detail:'Cobro de Administración',method:'digital',holder:'explora'});
  const withIncome = await admin(bank,undefined,{now:now+200});
  const shop = next(withIncome,'history-expense',{driverUid:uid,action:'expense',amount:19.70,category:'lavadero',
    detail:'Lavado de la unidad',method:'cash',holder:'explora',withoutReceipt:true});
  const withExpense = await admin(shop,undefined,{now:now+300});
  const history = await call({action:'history'});
  assert.equal(history.cycleId,start.cycleId);
  assert.deepEqual(history.items.map(({kind,description,amount})=>[kind,description,amount]),[
    ['expense','Lavado de la unidad',-19.70],
    ['income','Cobro de Administración',35.81],
    ['expense','Nafta',-12.25],
    ['income','Puerto Iguazú → Foz',100]
  ]);
  assert.equal(history.items.at(-1).destination,'Foz');
  assert.equal(history.items.at(-1).createdAtMs,now);
  assert.equal(history.nextCursor,null);
  assert.doesNotMatch(JSON.stringify(history),/Pasajero privado|26468089|proofUrl|actorUid|fingerprint|clientOperationId/);

  const id = history.items.at(-1).id;
  const legacyTrip = db.data.get('driver_cashbox_operations/'+id);
  db.data.set('billing_records/foreign-payment',{driverUid:'otro',cashboxCycleId:legacyTrip.cycleId,
    settlementModel:'driver_net_half_v1',destination:{label:'Destino no autorizado'}});
  db.data.set('driver_cashbox_operations/'+id,{...legacyTrip,paymentId:'foreign-payment'});
  const redacted = (await call({action:'history'})).items.at(-1);
  assert.equal(redacted.description,'Viaje cobrado');
  assert.ok(!Object.hasOwn(redacted,'destination'));

  // The last old expense, the close, and the new expense all share a timestamp.
  const reopened = await settle(withExpense,'history-close',undefined,{now:now+300});
  assert.deepEqual(await call({action:'history'}),{cycleId:reopened.cycleId,items:[],nextCursor:null});
  await call(next(reopened,'history-licencia',{...monthly('licencia'),amount:27.58}),undefined,{now:now+300});
  const fresh = await call({action:'history',cycleId:start.cycleId});
  assert.deepEqual(fresh.items.map(row=>[row.description,row.amount]),[['Habilitación',-27.58]]);
  assert.equal(fresh.cycleId,reopened.cycleId);
  assert.ok(db.data.has('driver_cashbox_closures/'+start.cycleId));
  assert.ok(db.data.has('driver_cashbox_operations/'+id));
});

test('Movimientos consulta por chofer bajo demanda y pagina empates sin repetir recibos', async () => {
  const {db,call,next,settle} = setup();
  const reads = [];
  const runTransaction = db.runTransaction;
  db.runTransaction = fn=>runTransaction(tx=>fn({...tx,get:ref=>{
    if (ref.collection==='driver_cashbox_operations') reads.push(ref);
    return tx.get(ref);
  }}));
  assert.deepEqual(await call({action:'history'}),{cycleId:null,items:[],nextCursor:null});
  assert.ok(!db.data.has('driver_cashboxes/'+uid));
  const box = await call({action:'get'});
  const historical = {driverUid:uid,cycleId:box.cycleId,settlementModel:'driver_net_half_v1',action:'expense',
    amountCents:7500,category:'otro'};
  for (let index=1;index<=55;index++) {
    const id = 'same-time-'+String(index).padStart(2,'0');
    db.data.set('driver_cashbox_operations/'+id,{...historical,createdAtMs:now});
  }
  db.data.set('driver_cashbox_operations/foreign',{...historical,driverUid:'otro',createdAtMs:now+1});
  db.data.set('driver_cashbox_operations/old-cycle',{...historical,cycleId:'closed',createdAtMs:now+1});
  db.data.set('driver_cashbox_operations/legacy-setter',{...historical,action:'expenses',
    amountCents:1100,previousExpensesCents:1800,createdAtMs:now-12});
  db.data.set('driver_cashbox_operations/legacy-increase',{...historical,action:'expenses',
    amountCents:1500,previousExpensesCents:1100,createdAtMs:now-11});
  db.data.set('driver_cashbox_operations/legacy-no-change',{...historical,action:'expenses',
    amountCents:1700,previousExpensesCents:1700,createdAtMs:now-10});
  db.data.set('driver_cashbox_operations/legacy-incomplete',{...historical,action:'expenses',createdAtMs:now-9});
  assert.equal(reads.length,0);
  await assert.rejects(call({action:'history'},null),errorCode('unauthenticated'));
  await assert.rejects(call({action:'history'},{uid,token:{admin:true}}),errorCode('permission-denied'));
  await assert.rejects(call({action:'history',cursor:'bad-cursor'}),errorCode('invalid-argument'));
  assert.equal(reads.length,0);

  const first = await call({action:'history',driverUid:'otro'});
  assert.equal(first.items.length,25);
  const second = await call({action:'history',cursor:first.nextCursor});
  assert.equal(second.items.length,25);
  const third = await call({action:'history',cursor:second.nextCursor});
  assert.equal(third.nextCursor,null);
  const all = [...first.items,...second.items,...third.items];
  assert.deepEqual(all.map(entry=>entry.id),[
    ...Array.from({length:55},(_,index)=>'same-time-'+String(55-index).padStart(2,'0')),
    'legacy-increase','legacy-setter'
  ]);
  assert.deepEqual(third.items.slice(-2).map(movement=>[movement.kind,movement.amount]),[['adjustment',-4],['adjustment',7]]);
  assert.equal(reads.length,3);
  for (const read of reads) {
    assert.equal(read.count,26);
    assert.deepEqual(read.filters,[
      {field:'driverUid',operator:'==',value:uid},{field:'cycleId',operator:'==',value:box.cycleId}
    ]);
  }
  const legacyCursor = Buffer.from(JSON.stringify([now,first.items.at(-1).id])).toString('base64url');
  assert.deepEqual(await call({action:'history',cursor:legacyCursor}),{...first,reset:true});
  const funded = await call(next(box,'new-income',trip));
  const reopened = await settle(funded,'close-with-cursor');
  await call(next(reopened,'new-trip',trip));
  const current = await call({action:'history'});
  assert.equal(current.cycleId,reopened.cycleId);
  assert.equal(current.items.length,1);
  assert.deepEqual(await call({action:'history',cursor:first.nextCursor}),{...current,reset:true});

  db.data.set('choferes/'+uid,{activo:false,uid});
  await assert.rejects(call({action:'history'}),errorCode('permission-denied'));
});

test('al cerrar al mismo tiempo que un servicio queda guardado exactamente lo que vio el chofer', async () => {
  for (const closeFirst of [false,true]) {
    const {call,rows,next} = setup();
    const start = await call({action:'get'});
    const charged = await call(next(start,'first',trip));
    const box = await call(next(charged,'balanced',{action:'expense',category:'otro',amount:100}));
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
