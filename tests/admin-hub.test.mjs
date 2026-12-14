import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {reviewGroups,reviewItem,openTotals} from '../admin-hub.js';
import {renderDriverCards} from '../admin-workspace.js';

const accounts=[{name:'Chofer',uid:'one'},{name:'Chofer',uid:'two'}];
const snapshot=rows=>({authorized:true,ready:true,accounts,cashboxClosures:rows});
const closed=(id,changes={})=>({driverUid:'one',cycleId:id,status:'closed',remitted:300,closedAtMs:10,...changes});

test('The inbox requires a complete authorized snapshot and a known owner',()=>{
  const data=snapshot([closed('valid')]);
  for(const flag of ['authorized','ready']){
    assert.deepEqual(reviewGroups({...data,[flag]:false}),{pending:[],rejected:[],accepted:[]});
  }
  const rows=[closed('missing',{driverUid:'unknown'}),closed(''),closed('zero',{remitted:0}),
    closed('invalid',{remitted:NaN}),closed('credit',{remitted:-1}),closed('open',{status:'open'}),
    closed('unknown',{reviewStatus:'toString'}),closed('ok')];
  assert.deepEqual(reviewGroups(snapshot(rows)).pending.map(entry=>entry.id),['ok']);
});

test('Closures stay with their owners even with repeated names and cycle IDs',()=>{
  const rows=[closed('same'),closed('same'),closed('same',{driverUid:'two',reviewStatus:'accepted'}),
    closed('corrected',{reviewStatus:'pending',correctedAtMs:99}),closed('waiting',{reviewStatus:'rejected'}),
    closed('recent',{closedAtMs:52}),closed('',{id:'fallback',closedAtMs:6})];
  const before=structuredClone(rows);
  const {pending,rejected,accepted}=reviewGroups(snapshot(rows));
  assert.deepEqual(pending.map(entry=>entry.id),['corrected','recent','same','fallback']);
  assert.deepEqual(rejected.map(entry=>entry.id),['waiting']);
  assert.deepEqual(accepted.map(entry=>entry.driver.uid),['two']);
  assert.match(reviewItem(pending[0],true),/Corregido/);
  assert.match(reviewItem(accepted[0]),/Ver cierre/);
  assert.deepEqual(rows,before);
});

test('The summary uses the recorded amount due per open box, excluding trial and negative balances',()=>{
  const driver=(uid,revenue,expenses,toDavid)=>({uid,cashbox:{revenue,expenses,toDavid}});
  const team=[driver('one',10.1,1.1,3.14),driver('two',20.2,1.2,4.1),
    driver('negative',1,5,100),driver('inactive',0,0,0),{uid:'none'},
    {...driver('practice',500,60,220),authUid:'explora_trial_'+'a'.repeat(32)}];
  assert.deepEqual(openTotals(team),{revenue:31.3,expenses:7.3,toRender:7.24,count:3});
  assert.equal(openTotals([driver('credit',55,10,-5)]).toRender,0);
});

test('Review controls escape names, owners and IDs and show both remittance methods in pesos',()=>{
  const data={driver:{name:'<script>bad</script>',uid:'id" unsafe="a'},id:'cycle" unsafe="b',
    row:closed('mixed',{depositCents:10000,transferCents:20000}),status:'pending'};
  for(const short of [true,false]){
    const html=reviewItem(data,short);
    assert.doesNotMatch(html,/<script>|" unsafe="/);
    assert.match(html,/&lt;script&gt;/);
    assert.match(html,/data-owner=/);
    assert.match(html,/data-hub-cycle=/);
  }
  const html=reviewItem(data);
  assert.match(html,/Depósito <b>\$100/);
  assert.match(html,/Transferencia <b>\$200/);
  assert.match(html,/2 comprobantes/);
});

test('Empty legacy balances are omitted while outstanding amounts remain available',()=>{
  const driver={uid:'one',name:'Chofer',cashbox:{revenue:10,expenses:4,toDavid:3}};
  assert.doesNotMatch(renderDriverCards([driver]),/Cuenta anterior/);
  assert.match(renderDriverCards([{...driver,balance:10}]),/Cuenta anterior · Chofer debe/);
  assert.match(renderDriverCards([{...driver,balance:-10}]),/Cuenta anterior · Explora debe/);
});

test('A closure feed error refreshes the current desktop or mobile panel, never a later session',()=>{
  const app=readFileSync(new URL('../app.js',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const start=app.indexOf('function subscribeAdminDashboard()');
  const code=app.slice(start,app.indexOf('\n}',start)+2);
  for(const compact of [false,true]){
    let fail,updates=0,refreshes=0;
    const ctx={db:{},ROOT_COLLECTIONS:{},authGeneration:1,adminUnsubscribers:[],
      dashboardLoad:{compact,update(key,cache,error){
        assert.equal(key,'driver_cashbox_closures');
        assert.equal(error,true);
        updates++;
      }},
      isAdminProfile:()=>true,unsubscribeAdminDashboard(){},collection:(_,name)=>name,
      onSnapshot(name,options,next,onError){if(name==='driver_cashbox_closures')fail=onError;return ()=>{};},
      scheduleDashboardRender:job=>job(),renderAdminDashboardUpdates(){refreshes++;},
      console:{error(){}},$:()=>null};
    for(const type of ['Payment','Expense','Uber','Closure','Debt','DebtPayment','Advance'])ctx['normalize'+type+'Record']=()=>{};
    vm.runInNewContext(code+'\nsubscribeAdminDashboard()',ctx);
    fail(new Error('disconnected'));
    assert.equal(refreshes,1);
    ctx.authGeneration++;
    fail(new Error('stale session'));
    assert.equal(updates,1);
    assert.equal(refreshes,1);
  }
});
