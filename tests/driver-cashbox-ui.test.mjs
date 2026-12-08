import assert from 'node:assert/strict';
import test from 'node:test';
import { randomInt } from 'node:crypto';
import { createCashboxSession, driverShareOf, readPesos } from '../driver-cashbox-ui.js';

const initial = {cycleId:'cycle-a',revision:0,revenue:0,expenses:0,net:0,toDavid:0,serviceCount:0};
const trip = {
  amount:20000, distanceKm:20.2,
  origin:{id:'airport',label:'Aeropuerto de Iguazú',coordinates:[-54.48,-25.73],country:'AR',source:'google'},
  destination:{id:'hotel',label:'Hotel Saint George',coordinates:[-54.57,-25.59],country:'AR',source:'google'}
};
const unavailable = () => Object.assign(new Error('sin respuesta'),{code:'functions/unavailable'});
function harness(call) {
  let pending = null, seq = 0;
  const store = {
    async read() { return pending; },
    async claim(uid, op) { return pending ||= op; },
    async release(uid, id) { if (pending?.operationId === id) pending = null; }
  };
  const create = (overrides={}) => createCashboxSession({
    uid:'chofer',call,store,newId:()=>`op-${++seq}`, ...overrides
  });
  return {create,store};
}

test('abre la consulta de caja junto con la recuperación local y habilita el borrador antes del saldo',async()=>{
  const recovery=Promise.withResolvers(), verification=Promise.withResolvers();
  const requests=[];
  const session=createCashboxSession({uid:'chofer',store:{read:()=>recovery.promise},call:input=>{
    requests.push(input);
    return verification.promise;
  }});
  const loading=session.load();
  assert.deepEqual(requests,[{action:'get'}]);
  assert.equal(session.state.draftReady,false);
  const first={...initial,sequence:1};
  const updated={...first,revision:2,sequence:2,revenue:10,net:10,toDavid:5,serviceCount:1};
  session.receive(updated);
  recovery.resolve(null);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(session.state.draftReady,true);
  assert.equal(session.state.snapshot,null);
  await session.submit('service',trip);
  assert.deepEqual(requests,[{action:'get'}]);
  verification.resolve(first);
  await loading;
  assert.deepEqual(session.state.snapshot,updated);
});

test('descarta el saldo adelantado si el servidor rechaza la apertura',async()=>{
  const verification=Promise.withResolvers();
  const session=harness(()=>verification.promise).create();
  const loading=session.load();
  session.receive({...initial,sequence:1});
  verification.reject(Object.assign(new Error('No habilitado'),{code:'functions/permission-denied'}));
  await loading;
  assert.equal(session.state.snapshot,null);
  assert.equal(session.state.feedback.kind,'error');
});

test('importes en pesos, miles y centavos sin interpretar texto inválido como cero', () => {
  for (const [text,expected] of [['20.000',20000],['50000',50000],['20.000,25',20000.25],['4,5',4.5],['4.25',4.25],['0',0]]) assert.equal(readPesos(text),expected);
  for (const invalid of ['','-2','12a','1.2.3','2,001']) assert.equal(readPesos(invalid),null);
});

test('un cobro espera confirmación, bloquea el doble toque y se recupera al recargar',async()=>{
  const done = {...initial,revision:1,revenue:20000,net:20000,toDavid:10000,serviceCount:1};
  const calls=[];let release;
  const h=harness(async input=>{
    if(input.action==='get') return initial;
    calls.push(input);
    if(calls.length===1) {await new Promise(resolve=>{release=resolve;});throw unavailable();}
    return done;
  });
  const a=h.create(); await a.load();
  const attempt=a.submit('service',trip);
  await a.submit('service',trip);
  await a.submit('close');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);assert.equal(a.state.busy,true);
  assert.equal(a.state.snapshot.revenue,0);
  release();await attempt;
  assert.equal(a.state.feedback.kind,'error');
  const restored=[];const b=h.create({onRestore:op=>restored.push(op)}); await b.load();
  assert.deepEqual(restored,[calls[0]]);assert.equal(b.state.pending.amount,20000);
  await b.submit('expenses',{amount:90});assert.equal(calls.length,1);
  await b.retry();assert.deepEqual(calls[1],calls[0]);
  assert.equal(b.state.feedback.kind,'success');assert.deepEqual(b.state.snapshot,done);
  assert.equal(await h.store.read(),null);
});

test('ante un cierre o gasto desactualizado consulta la caja y exige una nueva confirmación',async()=>{
  const updated={...initial,revision:1,revenue:40000,net:40000,toDavid:20000,serviceCount:1};
  for(const action of ['close','expenses']){
    let read=0;const mutations=[];
    const h=harness(async input=>{
      if(input.action==='get')return read++ ? updated : initial;
      mutations.push(input);
      if(mutations.length===1)throw Object.assign(new Error('cambió la caja'),{code:'functions/aborted'});
      return {...initial,cycleId:'cycle-b'};
    });
    const s=h.create();await s.load();await s.submit(action,{amount:45000});
    assert.deepEqual(s.state.snapshot,updated);assert.equal(s.state.feedback.kind,'error');
    assert.equal(s.state.pending,null);assert.equal(mutations.length,1);
    await s.submit(action,{amount:45000});
    assert.equal(mutations[1].revision,updated.revision);
    assert.notEqual(mutations[0].operationId,mutations[1].operationId);
  }
});

test('otra pestaña con una operación pendiente impide registrar un cobro competidor',async()=>{
  const h=harness(async input=>input.action==='get'?initial:Promise.reject(unavailable()));
  const a=h.create(),b=h.create();await Promise.all([a.load(),b.load()]);
  await a.submit('expenses',{amount:10000});
  await b.submit('service',trip);
  assert.deepEqual(b.state.pending,a.state.pending);assert.equal(b.state.pending.action,'expenses');
  assert.equal(b.state.feedback.kind,'pending');
});

test('el PIN sólo acompaña el primer envío y una recarga verifica el cierre sin la credencial',async()=>{
  const calls=[], saved=[];
  const h=harness(async input=>{
    if (input.action==='get') return initial;
    calls.push(input);
    if(calls.length===1) throw unavailable();
    return {...initial,cycleId:'new'};
  });
  const claim=h.store.claim;
  h.store.claim=async(uid,op)=>{saved.push(structuredClone(op));return claim(uid,op);};
  const a=h.create();await a.load();
  const testPin='8765';
  await a.close(testPin);
  assert.equal(calls[0].pin,testPin);
  assert.equal(saved[0].pin,undefined);
  assert.equal(a.state.pending.pin,undefined);
  const b=h.create();await b.load();await b.retry();
  assert.equal(calls[1].operationId,calls[0].operationId);
  assert.equal(calls[1].pin,undefined);
  assert.equal(b.state.feedback.kind,'success');
});

test('un PIN rechazado o temporalmente bloqueado conserva el saldo y permite guardar gastos',async()=>{
  for(const [code,details] of [['invalid-argument',{}],['resource-exhausted',{retryAfterMs:30000}]]){
    const h=harness(async input=>{
      if(input.action==='get')return initial;
      if(input.action==='close')throw Object.assign(new Error('Revisá el PIN.'),{code:'functions/'+code,details});
      return {...initial,revision:1,expenses:200,net:-200,toDavid:-100};
    });
    const s=h.create();await s.load();await s.close('8765');
    assert.equal(s.state.feedback.kind,'error');assert.equal(s.state.pending,null);
    assert.equal(s.state.snapshot.cycleId,initial.cycleId);
    await s.submit('expenses',{amount:200});assert.equal(s.state.snapshot.expenses,200);
  }
});

test('un saldo en vivo posterior al cierre prevalece ante la respuesta tardía de un cobro anterior',async()=>{
  let resolveWrite;
  const submitted = new Promise(resolve => {resolveWrite=resolve;});
  const first = {...initial,sequence:0};
  const s=harness(input=>input.action==='get' ? first : submitted).create();
  await s.load();
  const writing=s.submit('service',trip);
  await new Promise(resolve=>setImmediate(resolve));
  const closed = {...initial,cycleId:'cycle-b',sequence:2};
  s.receive(closed);
  assert.equal(s.state.busy,true);
  assert.notEqual(s.state.feedback?.kind,'success');
  resolveWrite({...first,revision:1,sequence:1,revenue:20000,serviceCount:1});
  await writing;
  assert.equal(s.state.feedback.kind,'success');
  assert.deepEqual(s.state.snapshot,closed);
  s.receive(first);
  assert.deepEqual(s.state.snapshot,closed);
});

test('un gasto mensual conserva el importe oficial y el identificador sin persistir el PIN',async()=>{
  const month='2026-12';
  const pin=String(randomInt(1000,10000));
  const submitted=[];
  const confirmed={...initial,revision:1,expenses:300000,net:-300000,toDavid:-150000,expenseMonth:month,monthlyExpenses:{canon:300000}};
  const h=harness(async input=>{
    if(input.action==='get')return initial;
    submitted.push(input);
    if(submitted.length===1)throw unavailable();
    return confirmed;
  });
  const first=h.create();
  await first.load();
  await first.payMonthly('canon',month,pin);
  assert.equal(first.state.feedback.kind,'error');
  const resumed=h.create();
  await resumed.load();
  assert.equal(resumed.state.pending.expenseMonth,month);
  assert.equal(resumed.state.pending.pin,undefined);
  assert.equal(submitted[0].pin,pin);
  assert.equal(submitted[0].amount,300000);
  await resumed.retry();
  const {pin:unused,...original}=submitted[0];
  assert.deepEqual(original,submitted[1]);
  assert.deepEqual(resumed.state.feedback,{kind:'success',action:'expense',detail:'Gasto registrado.'});
  assert.deepEqual(resumed.state.snapshot,confirmed);
  assert.equal(await h.store.read(),null);
});

test('Tu parte respeta el saldo confirmado y calcula el residual exacto para registros históricos',()=>{
  assert.equal(driverShareOf({driverShare:15.01,net:30.01,toDavid:15.01}),15.01);
  assert.equal(driverShareOf({net:30.01,toDavid:15.01}),15);
  assert.equal(driverShareOf({net:-30.01,toDavid:-15.01}),-15);
  assert.equal(driverShareOf({net:-0.01,toDavid:-0.01}),0);
});

test('gastos y cierre conservan la versión que revisó el chofer antes de confirmar',async()=>{
  for(const action of ['expenses','close']) {
    const first={...initial,sequence:0};
    const next={...first,revision:1,sequence:1};
    let sent;
    const s=harness(async input=>{
      if(input.action==='get')return sent ? next : first;
      sent=input;throw Object.assign(new Error('caja actualizada'),{code:'functions/aborted'});
    }).create();
    await s.load();s.receive(next);
    if(action==='expenses')await s.submit(action,{amount:100},first);
    else await s.close('0110',first);
    assert.equal(sent.revision,0);
    assert.equal(s.state.feedback.kind,'error');
    assert.deepEqual(s.state.snapshot,next);
  }
});
