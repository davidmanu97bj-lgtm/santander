'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const memoryDb = require('./memory-firestore');
const {driverCashbox,adminDriverCashbox} = require('../driver-cashbox');

const now = Date.parse('2027-01-15T02:59:59.999Z');
const uid = 'auth-a';
const zero = {revenueCents:0,fuelCents:0,washCents:0};
const model = 'driver_net_half_v1';
const read = (db,extra={}) => adminDriverCashbox({db,now,assertAdmin:async()=>'admin',
  request:{auth:{uid:'admin'},data:{action:'performance'}},...extra});
const mobile = db => read(db,{request:{auth:{uid:'admin'},data:{action:'performance',includeHistory:false}}});

function open(db,changes={}) {
  const box = {driverUid:uid,settlementModel:model,cycleId:'open',openedAtMs:now,
    expensesCents:100,revenueCents:12000,...changes};
  db.data.set('driver_cashboxes/'+box.driverUid,box);
  return box;
}

function close(db,cycleId,closedAtMs,changes={}) {
  const box = {driverUid:uid,settlementModel:model,cycleId,openedAtMs:closedAtMs-10,closedAtMs,
    status:'closed',revenue:102.13,expenses:4.05,...changes};
  db.data.set('driver_cashbox_closures/'+cycleId,box);
  return box;
}

function add(db,changes={}) {
  db.data.set('driver_cashbox_operations/'+db.data.size,{
    driverUid:uid,settlementModel:model,cycleId:'open',createdAtMs:now,amountCents:100,
    action:'expense',category:'combustible',...changes
  });
}

test('solo Administración consulta rendimiento y no acepta períodos ni choferes indicados por el cliente',async()=>{
  const db = {collection:()=>assert.fail('No debe consultar la base')};
  await assert.rejects(read(db,{assertAdmin:async()=>{throw Error('Acceso denegado');}}),/Acceso denegado/);
  for (const extra of [{driverUid:uid},{includeHistory:true},{includeHistory:'false'},{includeHistory:false,cycleId:'other'}])
    await assert.rejects(read(db,{request:{data:{action:'performance',...extra}}}),{code:'invalid-argument'});
  await assert.rejects(driverCashbox({db,now,isEligibleDriver:()=>true,request:{auth:{uid},data:{action:'performance'}}}),
    {code:'invalid-argument'});
  assert.deepEqual(await read(memoryDb()),{asOf:'2027-01-14',rows:[]});
});

test('cerrar sin abrir el panel conserva el porcentaje y deja la caja nueva en cero',async()=>{
  const db = memoryDb();
  db.data.set('choferes/perfil',{authUid:uid,active:true});
  const driver = data=>driverCashbox({db,now,isEligibleDriver:()=>true,request:{auth:{uid},data},
    getRemittanceProofs:async()=>({transfer:{path:'archive/example',generation:'1',size:100,
      contentType:'image/jpeg',md5Hash:Buffer.alloc(16).toString('base64')}})});
  const start = await driver({action:'get'});
  const operation = (box,operationId,action)=>({cycleId:box.cycleId,revision:box.revision,operationId,action});
  const admin = (action,amount)=>adminDriverCashbox({db,now,assertAdmin:async()=>'admin',isEligibleDriver:()=>true,
    request:{auth:{uid:'admin'},data:{...operation(start,'admin-'+action,action),driverUid:'perfil',amount,
      holder:'explora',method:'cash',detail:'Ejemplo',...(action==='expense'?{category:'lavadero',withoutReceipt:true}:{})}}});
  const service = {...operation(start,'servicio','service'),amount:40000,
    origin:{source:'catalog',id:'place-0'},destination:{source:'catalog',id:'place-1'}};
  await driver(service);
  await driver(service);
  await admin('income',10000);
  await admin('expense',1000);
  const paid = await driver({...operation(start,'nafta','expense'),category:'combustible',amount:3000});
  const fresh = await driver({...operation(paid,'pago','remit'),transferCents:1400000,depositCents:0});
  assert.notEqual(fresh.cycleId,start.cycleId);
  const current = {...zero,cycleId:fresh.cycleId,openedAtMs:now};
  const history = [{cycleId:start.cycleId,openedAtMs:now,closedAtMs:now,
    revenueCents:5000000,fuelCents:300000,washCents:100000}];
  assert.deepEqual(await read(db),{asOf:'2027-01-14',rows:[{uid,trial:false,current,history}]});
  await driver({...operation(fresh,'nafta2','expense'),category:'combustible',amount:0.01});
  const before = JSON.stringify([...db.data]);
  assert.deepEqual(await read(db),{asOf:'2027-01-14',rows:[{uid,trial:false,current:{...current,fuelCents:1},history}]});
  assert.equal(JSON.stringify([...db.data]),before);
});

test('el ciclo y el UID mandan aunque haya varias cajas un día, un cierre antiguo o un comprobante rechazado',async()=>{
  const db = memoryDb();
  const old = Date.parse('2025-02-12T15:00:00Z');
  open(db);
  open(db,{driverUid:'b',cycleId:'other',expensesCents:0});
  close(db,'one',old,{reviewStatus:'accepted'});
  close(db,'two',now-20,{reviewStatus:'rejected'});
  close(db,'three',now,{remitted:0,revenue:0});
  close(db,'four',now-200,{driverUid:'b',reviewStatus:'pending'});
  close(db,'ignore',now,{status:'draft'});
  add(db,{cycleId:'one',amountCents:11,createdAtMs:old-1});
  add(db,{cycleId:'two',amountCents:22,category:'lavadero'});
  add(db,{cycleId:'three',amountCents:33});
  add(db,{cycleId:'four',amountCents:44,driverUid:'b'});
  add(db,{cycleId:'two',amountCents:999,driverUid:'b'});
  add(db,{cycleId:'four',amountCents:999});
  add(db,{cycleId:'missing',amountCents:999});
  add(db,{amountCents:55});
  const {rows} = await read(db);
  const a = rows.find(r=>r.uid===uid), b = rows.find(r=>r.uid==='b');
  assert.deepEqual(a.current,{cycleId:'open',openedAtMs:now,revenueCents:12000,fuelCents:55,washCents:0});
  assert.deepEqual(a.history,[
    {cycleId:'three',openedAtMs:now-10,closedAtMs:now,revenueCents:0,fuelCents:33,washCents:0},
    {cycleId:'two',openedAtMs:now-30,closedAtMs:now-20,revenueCents:10213,fuelCents:0,washCents:22},
    {cycleId:'one',openedAtMs:old-10,closedAtMs:old,revenueCents:10213,fuelCents:11,washCents:0}
  ]);
  assert.deepEqual(b.history,[{cycleId:'four',openedAtMs:now-210,closedAtMs:now-200,revenueCents:10213,fuelCents:44,washCents:0}]);
});

test('separa los UID de prueba y omite otros gastos, ajustes, simulaciones y datos inválidos',async()=>{
  const db = memoryDb(),trial = 'explora_trial_'+'ab'.repeat(16);
  open(db,{revenueCents:0});
  open(db,{driverUid:trial,cycleId:'trial',nonFiscalTrial:true,revenueCents:777,proof:'privado'});
  for (const category of ['otro','canon','seguro_auto','patente','licencia','peaje'])
    add(db,{action:'expense',category,detail:'combustible'});
  for (const action of ['expenses','remit','correctProof','close']) add(db,{action,category:'combustible'});
  for (const fields of [{status:'cancelled'},{deleted:true},{isSimulated:true},{verificationMode:'simulation'},
    {createdBySimulation:true},{disabled:true},{nonFiscalTrial:true},{isTest:true},{settlementModel:'otro'},
    {driverUid:''},{amountCents:-10},{amountCents:1.5},{amountCents:'100'}]) add(db,fields);
  add(db,{driverUid:trial,cycleId:'trial',nonFiscalTrial:true,detail:'No compartir',paymentId:'oculto'});
  add(db,{action:'expense',category:'lavadero'});
  const {rows} = await read(db);
  assert.equal(rows.length,2);
  assert.deepEqual(rows.find(r=>r.uid===uid),{uid,trial:false,history:[],
    current:{...zero,cycleId:'open',openedAtMs:now,washCents:100}});
  assert.deepEqual(rows.find(r=>r.uid===trial),{uid:trial,trial:true,history:[],
    current:{...zero,cycleId:'trial',openedAtMs:now,revenueCents:777,fuelCents:100}});
});

test('lee todas las páginas aunque varios movimientos tengan la misma hora y no devuelve totales parciales',async()=>{
  const db = memoryDb();
  open(db,{expensesCents:100100});
  for (let i=0;i<1001;i++) add(db);
  const run = db.runTransaction;
  db.runTransaction = fn=>run(tx=>fn({get:q=>{
    if (q.cursor) throw Error('Error de lectura');
    return tx.get(q);
  }}));
  await assert.rejects(read(db),/Error de lectura/);
  db.runTransaction = run;
  const {rows} = await read(db);
  assert.equal(rows[0].current.fuelCents,100100);
});

test('al actualizar ingresos no relee el historial y tras varios cierres no pierde ningún gasto',async()=>{
  const db = memoryDb();
  const reads = [],run = db.runTransaction;
  db.runTransaction = fn=>run(tx=>fn({get:q=>{reads.push(q);return tx.get(q);}}));
  const box = open(db);
  close(db,'past',now-100);
  add(db,{cycleId:'past',amountCents:25});
  add(db);
  const first = (await read(db)).rows[0];
  assert.equal(first.current.fuelCents,100);
  assert.equal(first.history[0].fuelCents,25);
  assert.deepEqual(reads.at(-1).filters,[{field:'category',operator:'in',value:['combustible','lavadero']}]);
  reads.length=0;
  box.revenueCents += 12000;
  const next = (await read(db)).rows[0];
  assert.equal(next.current.revenueCents,24000);
  assert.equal(next.current.fuelCents,100);
  assert.deepEqual(reads.map(q=>q.collection),['driver_cashboxes']);
  reads.length=0;
  close(db,'open',now,{revenue:240,expenses:2});
  add(db,{category:'lavadero'});
  close(db,'intermediate',now+10);
  add(db,{cycleId:'intermediate',amountCents:405});
  open(db,{cycleId:'new',openedAtMs:now+10,revenueCents:0,expensesCents:0});
  const result = (await read(db,{now:now+11})).rows[0];
  assert.deepEqual(result.current,{cycleId:'new',openedAtMs:now+10,...zero});
  assert.deepEqual(result.history.map(r=>[r.cycleId,r.fuelCents,r.washCents]),
    [['intermediate',405,0],['open',100,100],['past',25,0]]);
  assert.deepEqual(reads.at(-1).filters,[{field:'cycleId',operator:'in',value:['intermediate','open']}]);
  const restart = memoryDb();
  for (const [path,data] of db.data) restart.data.set(path,data);
  assert.deepEqual((await read(restart,{now:now+11})).rows[0],result);
});

test('el móvil consulta solo ciclos abiertos y el escritorio conserva los cierres al alternar las vistas',async()=>{
  const db = memoryDb();
  const reads = [],run = db.runTransaction;
  db.runTransaction = fn=>run(tx=>fn({get:q=>{reads.push(q);return tx.get(q);}}));
  open(db);
  close(db,'old',now-100);
  add(db,{cycleId:'old',amountCents:85});
  add(db);
  const first = (await mobile(db)).rows[0];
  assert.deepEqual(first.history,[]);
  assert.equal(first.current.fuelCents,100);
  assert.deepEqual(reads.map(q=>q.collection),['driver_cashboxes','driver_cashbox_operations']);
  assert.deepEqual(reads.at(-1).filters,[{field:'cycleId',operator:'in',value:['open']}]);
  const full = (await read(db)).rows[0];
  assert.deepEqual(full.current,first.current);
  assert.equal(full.history[0].fuelCents,85);
  reads.length=0;
  assert.deepEqual((await mobile(db)).rows[0],first);
  assert.deepEqual((await read(db)).rows[0],full);
  assert.deepEqual(reads.map(q=>q.collection),['driver_cashboxes','driver_cashboxes']);
  close(db,'open',now,{revenue:120,expenses:1});
  open(db,{cycleId:'next',revenueCents:0,expensesCents:0});
  reads.length=0;
  assert.deepEqual((await mobile(db)).rows[0],{uid,trial:false,history:[],
    current:{cycleId:'next',openedAtMs:now,...zero}});
  assert.deepEqual(reads.map(q=>q.collection),['driver_cashboxes']);
  const latest = (await read(db)).rows[0];
  assert.deepEqual(latest.history.map(item=>[item.cycleId,item.fuelCents]),[['open',100],['old',85]]);
  assert.deepEqual((await mobile(db)).rows[0].history,[]);
  assert.deepEqual((await read(db)).rows[0],latest);
});
