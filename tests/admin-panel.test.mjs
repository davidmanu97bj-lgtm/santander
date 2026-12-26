import test from 'node:test';
import assert from 'node:assert/strict';
import {livePanelData,homePanel,answer,fleetPanel} from '../admin-panel.js';
import {reviewGroups} from '../admin-hub.js';

const driver={uid:'active',name:'Sofía <test>',vehicle:{name:'Cronos',plate:'XX000XX'},vehicle3d:{model:'cronos'},cashbox:{
  cycleId:'c2',revenue:80000,expenses:30000,toDavid:25000,serviceCount:3
}};
const state={ready:true,authorized:true,accounts:[driver,{...driver,uid:'practice',authUid:'explora_trial_'+'f'.repeat(32)}],
  cashboxClosures:[{driverUid:'active',cycleId:'c1',remitted:10000,status:'closed'},
    {driverUid:'practice',cycleId:'fake',remitted:99000,status:'closed'}]};
const report={byDriver:new Map([['active',{current:{cycleId:'c2',rate:75,fuelCents:2000000,revenueCents:8000000},
  previous:{rate:90,fuelCents:1000000,revenueCents:10000000}}]])};
const data=livePanelData(state,report,reviewGroups(state));
test('Inicio diferencia el neto previo al reparto, el saldo de liquidación y los comprobantes por verificar',()=>{
  assert.equal(data.net,50000);
  assert.equal(data.owed,25000);
  assert.equal(data.closed,10000);
  assert.equal(data.combined,35000);
  assert.equal(data.pending.length,1);
  assert.equal(data.open.length,1);
  const accepted={...state,cashboxClosures:[{...state.cashboxClosures[0],reviewStatus:'accepted'}]};
  assert.equal(livePanelData(accepted,report,reviewGroups(accepted)).combined,25000);
  const markup=homePanel(data,false,x=>x);
  assert.match(markup,/Sofía &lt;test&gt;/);
  assert.doesNotMatch(markup,/<test>|por kilómetro|service|km\b/i);
  assert.doesNotMatch(fleetPanel(data,state,null,0,x=>x).detail,/service|km\b/i);
  assert.match(answer(data,'seguro_auto',null,{rows:[{id:'active',result:{seguro_auto:'covered'}}],month:'2026-12'}),/Alcanza/);
});
test('La comparación de combustible usa la proporción de ingresos del mismo ciclo y descarta datos atrasados',()=>{
  assert.equal(data.fuelRise.fuel,25);
  assert.equal(data.fuelRise.prior,10);
  assert.equal(data.declines.length,1);
  const stale={...state,accounts:[{...driver,cashbox:{...driver.cashbox,cycleId:'c3'}}]};
  assert.equal(livePanelData(stale,report,reviewGroups(stale)).top.length,0);
  const disabled={...state,authorized:false};
  assert.equal(livePanelData(disabled,report,reviewGroups(disabled)).combined,0);
});
