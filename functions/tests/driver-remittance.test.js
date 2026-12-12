'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomInt}=require('node:crypto');
const memoryDb=require('./memory-firestore');
const {driverCashbox,adminDriverCashbox}=require('../driver-cashbox');

const now=Date.parse('2026-12-12T13:30:00Z');
const uid='driver';
const trip={action:'service',amount:100.01,origin:{source:'catalog',id:'place-0'},destination:{source:'catalog',id:'place-1'}};
const next=(box,operationId,fields)=>({cycleId:box.cycleId,revision:box.revision,operationId,...fields});
const remit=(box,id,depositCents,transferCents)=>next(box,id,{action:'remit',depositCents,transferCents});
const proof=(id,method,file)=>({path:'archive/'+id+'/'+method,generation:'1700000000000000',contentType:'image/jpeg',
  size:1234,md5Hash:Buffer.alloc(16,file).toString('base64')});
const code=expected=>e=>e.code===expected;
const reason=expected=>e=>e.details?.reason===expected;

async function setup() {
  const db=memoryDb();
  const closePin=String(randomInt(10000)).padStart(4,'0');
  db.data.set('choferes/profile',{authUid:uid,active:true,nombre:'Chofer'});
  db.data.set('choferes/second',{uid:'second',active:true,nombre:'Otro'});
  const checks=[];
  const getRemittanceProofs=async (driverUid,command)=>{
    checks.push({driverUid,command});
    const {operationId,depositCents,transferCents}=command;
    return {
      ...(depositCents ? {deposit:proof(operationId,'deposit',1)} : {}),
      ...(transferCents ? {transfer:proof(operationId,'transfer',2)} : {})
    };
  };
  const call=(data,options={},id=uid)=>driverCashbox({db,now,closePin,getRemittanceProofs,...options,
    isEligibleDriver:async (_,profile)=>profile.active!==false,request:{data,auth:{uid:id}}});
  const rows=name=>[...db.data].filter(([key])=>key.startsWith(name+'/')).map(([,row])=>row);
  const fund=async id=>call(next(await call({action:'get'},{},id),'charge',trip),{},id);
  const box=await fund(uid);
  const close=box=>call(next(box,'pin-close',{action:'close',pin:closePin}));
  return {db,checks,call,rows,box,fund,close};
}

test('un medio solo cierra por el saldo exacto, una sola vez y sin PIN',async()=>{
  const {checks,call,rows,box,close}=await setup();
  assert.equal(box.toDavid,50.01);
  await assert.rejects(close(box),reason('cashbox-remittance-required'));
  const payment=remit(box,'deposit',5001,0);
  const [fresh,replay]=await Promise.all([call(payment,{closePin:undefined}),call(payment)]);
  assert.deepEqual(replay,fresh);
  await assert.rejects(call({...payment,depositCents:4999}),code('already-exists'));
  assert.notEqual(fresh.cycleId,box.cycleId);
  assert.equal(fresh.sequence,box.sequence+1);
  for (const key of ['serviceCount','revision','remitted','revenue','expenses','net','toDavid','driverShare','davidShare']) {
    assert.equal(fresh[key],0,key);
  }
  assert.deepEqual(await call(payment,{getRemittanceProofs:undefined}),fresh);
  assert.equal(checks.length,1);
  assert.equal(checks[0].driverUid,uid);
  const payments=rows('driver_remittances');
  assert.deepEqual(payments.map(row=>[row.depositCents,row.transferCents,row.amountCents,row.closed]),
    [[5001,0,5001,true]]);
  for (const row of payments) {
    assert.equal(row.status,'submitted');
    assert.equal(row.driverUid,uid);
    assert.equal(row.driverProfileId,'profile');
    assert.equal(row.driverName,'Chofer');
    assert.equal(row.createdAtMs,now);
    assert.equal(row.cycleId,box.cycleId);
  }
  assert.deepEqual(payments[0].proofs,{deposit:proof('deposit','deposit',1)});
  assert.equal(rows('driver_cashbox_closures').length,1);
  const [closed]=rows('driver_cashbox_closures');
  assert.equal(closed.cycleId,box.cycleId);
  assert.equal(closed.toDavid,0);
  assert.equal(closed.remitted,50.01);
  assert.equal(closed.driverProfileId,'profile');
  assert.equal(closed.depositCents,5001);
  assert.equal(closed.transferCents,0);
  assert.equal(closed.driverShare,box.driverShare);
  assert.equal(closed.revenue,box.revenue);
  assert.equal(rows('billing_records').length,1);
  assert.equal(rows('gastos').length,0);
  assert.equal(rows('driver_rental_months').length,0);
  assert.equal(rows('driver_cashbox_operations').filter(r=>r.action==='remit').length,1);
  for(const collection of ['driver_cashboxes','driver_cashbox_operations','driver_cashbox_closures']) {
    assert.doesNotMatch(JSON.stringify(rows(collection)),/archive\/|md5Hash|proofs/);
  }
});

test('para $200.000 exige la suma exacta antes de archivar y acepta $50.000 de depósito más $150.000 por alias',async()=>{
  const {call,checks,rows,box}=await setup();
  const due=await call(next(box,'top-up',{...trip,amount:399899.99}));
  assert.equal(due.toDavid,200000);
  for (const [deposit,transfer,expected] of [
    [0,15000000,'below'],[5000000,0,'below'],[4999999,15000000,'below'],
    [0,20000001,'exceeds'],[5000001,15000000,'exceeds']
  ]) {
    await assert.rejects(call({...remit(due,'payment',deposit,transfer),amountCents:20000000,closed:true}),
      reason('remittance-amount-'+expected+'-balance'));
  }
  assert.deepEqual(await call({action:'get'}),due);
  assert.equal(checks.length,0);
  for (const name of ['driver_cashbox_closures','driver_remittances','driver_remittance_proofs'])
    assert.equal(rows(name).length,0);
  const result=await call(remit(due,'payment',5000000,15000000));
  assert.notEqual(result.cycleId,due.cycleId);
  const [closed]=rows('driver_cashbox_closures');
  assert.equal(closed.toDavid,0);
  assert.equal(closed.remitted,200000);
  assert.equal(closed.depositCents,5000000);
  assert.equal(closed.transferCents,15000000);
  assert.equal(rows('driver_remittance_proofs').length,2);
});

test('una caja con pagos históricos solo admite el saldo restante y conserva los comprobantes anteriores',async()=>{
  const {call,db,rows,box}=await setup();
  const saved=db.data.get('driver_cashboxes/'+uid);
  db.data.set('driver_cashboxes/'+uid,{...saved,remittedCents:2500,revision:saved.revision+1,sequence:saved.sequence+1});
  const legacy={driverUid:uid,driverProfileId:'profile',cycleId:box.cycleId,closed:false,
    depositCents:2500,transferCents:0,amountCents:2500,status:'submitted',proofs:{deposit:proof('old','deposit',1)}};
  db.data.set('driver_remittances/old',legacy);
  const current=await call({action:'get'});
  assert.equal(current.toDavid,25.01);
  await assert.rejects(call(remit(current,'partial',0,2500)),reason('remittance-amount-below-balance'));
  await assert.rejects(call(remit(current,'excess',0,5001)),reason('remittance-amount-exceeds-balance'));
  await call(remit(current,'balance',0,2501));
  const [closed]=rows('driver_cashbox_closures');
  assert.equal(closed.remitted,50.01);
  assert.equal(closed.toDavid,0);
  assert.equal(closed.depositCents,undefined);
  assert.equal(closed.transferCents,undefined);
  assert.deepEqual(db.data.get('driver_remittances/old'),legacy);
  assert.equal(rows('driver_remittances').length,2);
});

test('ambos comprobantes se archivan en la misma rendición y el cierre conserva los pagos mensuales',async()=>{
  const {call,rows,box}=await setup();
  const paid=await call(next(box,'fixed',{action:'expense',category:'seguro_auto',amount:20,expenseMonth:'2026-12'}));
  const request={...remit(paid,'combined',1000,3001),driverUid:'second',proofs:{deposit:{path:'falso'}}};
  const result=await call(request);
  assert.notEqual(result.cycleId,box.cycleId);
  assert.deepEqual(result.monthlyExpenses,{seguro_auto:20});
  assert.equal(result.expenses,0);
  const [record]=rows('driver_remittances');
  assert.equal(record.driverUid,uid);
  assert.deepEqual(record.proofs,{deposit:proof('combined','deposit',1),transfer:proof('combined','transfer',2)});
  assert.equal(rows('driver_remittance_proofs').length,2);
  assert.equal(rows('driver_cashbox_closures')[0].expenses,20);
});

test('no se permite repetir el mismo comprobante en otro medio, ciclo o chofer',async()=>{
  const {call,rows,box,fund}=await setup();
  const duplicate=reason('remittance-proof-used');
  const same={getRemittanceProofs:async()=>({deposit:proof('d','deposit',1),transfer:proof('t','transfer',1)})};
  await assert.rejects(call(remit(box,'same',2000,3001),same),duplicate);
  assert.equal(rows('driver_remittance_proofs').length,0);
  await call(remit(box,'initial',5001,0));
  const second=await fund('second');
  await assert.rejects(call(remit(second,'reused',5001,0),{},'second'),duplicate);
  const fresh=await call(next(await call({action:'get'}),'again',trip));
  await assert.rejects(call(remit(fresh,'reuse',5001,0)),duplicate);
  await assert.rejects(call(remit(fresh,'across',0,5001),same),duplicate);
  await call(remit(fresh,'final',0,5001));
  assert.equal(rows('driver_remittance_proofs').length,2);
  assert.equal(rows('driver_remittances').length,2);
  assert.equal((await call({action:'get'})).remitted,0);
});

test('no se usan montos inválidos, pruebas del cliente, comprobantes incompletos ni ciclos ajenos',async()=>{
  const {call,rows,box,db,checks}=await setup();
  for (const [deposit,transfer] of [[0,0],[-1,1],[0,0.3],['5',0],[2,null],[Number.MAX_SAFE_INTEGER,1]]) {
    await assert.rejects(call(remit(box,'bad',deposit,transfer)),code('invalid-argument'));
  }
  const valid=remit(box,'valid',1,5000);
  await assert.rejects(call(valid,{},'second'),code('aborted'));
  await assert.rejects(call({...valid,revision:100}),code('aborted'));
  await assert.rejects(call({...valid,cycleId:'old'}),code('aborted'));
  await assert.rejects(adminDriverCashbox({db,now,assertAdmin:async()=> 'admin',
    request:{data:{...valid,driverUid:'profile'}}}),code('invalid-argument'));
  assert.equal(checks.length,0);
  const deposit=proof('valid','deposit',1),transfer=proof('valid','transfer',2);
  await assert.rejects(call({...valid,proofs:{deposit,transfer}},{getRemittanceProofs:undefined}),code('failed-precondition'));
  for (const bad of [null,{}, {deposit}, {transfer}, {deposit,transfer:{...transfer,md5Hash:'inválido'}},
    {deposit,transfer:{...transfer,generation:''}}, {deposit:{...deposit,size:0},transfer}]) {
    await assert.rejects(call(valid,{getRemittanceProofs:async()=>bad}),reason('remittance-proof-missing'));
  }
  assert.deepEqual(await call({action:'get'}),box);
  assert.equal(rows('driver_remittance_proofs').length,0);
  assert.equal(rows('driver_remittances').length,0);
  assert.equal(rows('driver_cashbox_closures').length,0);
});

test('un servicio simultáneo queda en el ciclo correcto y el saldo se vuelve a comprobar al rendir',async()=>{
  for (const remitFirst of [true,false]) {
    const {call,box,rows}=await setup();
    const payment=remit(box,'payment',5001,0);
    const income=next(box,'late',trip);
    const results=await Promise.allSettled((remitFirst?[payment,income]:[income,payment]).map(data=>call(data)));
    assert.equal(results[0].status,'fulfilled');
    const current=await call({action:'get'});
    if (remitFirst) {
      assert.equal(results[1].reason.code,'aborted');
      assert.equal(current.toDavid,0);
      assert.equal(rows('driver_cashbox_closures').length,1);
    } else {
      assert.equal(results[1].status,'rejected');
      assert.equal(results[1].reason.details.reason,'remittance-amount-below-balance');
      assert.equal(current.cycleId,box.cycleId);
      assert.equal(current.toDavid,100.01);
      assert.equal(current.remitted,0);
      assert.equal(rows('driver_remittances').length,0);
      assert.equal(rows('driver_cashbox_closures').length,0);
    }
  }
});
