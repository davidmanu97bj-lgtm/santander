import test from 'node:test';
import assert from 'node:assert/strict';
import {closureHistory,mountEfficiencyHistory} from '../efficiency-history.js';

const accounts=[{uid:'a',authUid:'auth-a',name:'Uno <A>'},{uid:'b',name:'Dos'},{uid:'c',name:'Tres'},{uid:'trial',name:'Prueba'}];
const cycle=(cycleId,at,revenueCents,fuelCents,washCents=0)=>({cycleId,closedAtMs:Date.parse(at),revenueCents,fuelCents,washCents});
const rows=[
  {uid:'auth-a',current:{cycleId:'open'},history:[
    cycle('a1','2026-12-01T02:59Z',500,225,25),cycle('a2','2026-12-01T03:00Z',1000,100,20),
    cycle('a2','2026-12-01T03:00Z',1000,100,20),cycle('a3','2026-12-02T10:00Z',0,10)]},
  {uid:'b',history:[cycle('b','2026-12-05T13:00Z',100,20)]},
  {uid:'c',history:[cycle('c','2026-12-05T13:30Z',300,15)]},
  {uid:'trial',trial:true,history:[cycle('test','2026-12-04T20:00Z',10000,5000)]},
  {uid:'not-active',history:[cycle('inactive','2026-12-01T16:00Z',10000,5000)]}
];

test('Cada cierre conserva su resultado y se compara con el anterior y con las otras cajas de su mes argentino',()=>{
  const all=closureHistory(accounts,rows);
  assert.equal(all.length,6);
  const a=all.filter(r=>r.uid==='a');
  assert.deepEqual(a.map(r=>r.month),['2026-12','2026-12','2026-11']);
  assert.deepEqual(a.map(r=>r.rate),[null,88,50]);
  assert.deepEqual(a.map(r=>r.previous),[88,50,null]);
  assert.deepEqual(a.map(r=>r.peers),[91.25,91.25,null]);
  assert.equal(all.find(r=>r.trial).peers,null);
  assert.equal(closureHistory(accounts,[{uid:'b',history:[cycle('loss','2026-12-15',100,120)]}])[0].rate,-20);
});

test('Historial solo de escritorio, filtra chofer y mes sin mezclar las cuentas de prueba ni exponer HTML',()=>{
  const host={replaceChildren(){this.innerHTML='';},querySelector(){return null;}};
  const panel=mountEfficiencyHistory(host);
  const state={ready:true,authorized:true,accounts};
  panel.update({rows},state);panel.render(state);
  assert.match(host.innerHTML,/5 cierres/);
  assert.doesNotMatch(host.innerHTML,/Uno <A>|<strong>Prueba/);
  const pick=(key,value)=>host.onchange({target:{dataset:{pick:key},value}});
  pick('driver','a');
  assert.match(host.innerHTML,/3 cierres/);
  pick('month','2026-11');
  assert.match(host.innerHTML,/1 cierre</);
  assert.match(host.innerHTML,/50%/);
  assert.doesNotMatch(host.innerHTML,/88%/);
  panel.render({...state,compact:true});
  assert.equal(host.innerHTML,'');
  panel.render({...state,authorized:false});
  assert.equal(host.innerHTML,'');
});
