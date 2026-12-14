import test from 'node:test';
import assert from 'node:assert/strict';
import {driverEfficiencies,renderMobileDrivers,openDriverEfficiency} from '../admin-cashbox-mobile.js';
import {mountAdminWorkspace,renderDriverCards} from '../admin-workspace.js';

const profile={uid:'perfil',authUid:'auth',name:'Luz',vehicle:{name:'Auto',plate:'DEMO01'},cashbox:{cycleId:'open-auth'}};
const trial='explora_trial_'+'1a'.repeat(16);
const period=(revenueCents,fuelCents,washCents)=>({revenueCents,fuelCents,washCents});
const opening=Date.parse('2026-12-31T20:00:00-03:00');
const data=(uid,current,previous)=>({uid,current:{cycleId:'open-'+uid,openedAtMs:opening,...current},
  history:previous?[{cycleId:'prior-'+uid,openedAtMs:opening-86400000,closedAtMs:opening,...previous},
    {cycleId:'older-'+uid,openedAtMs:opening-172800000,closedAtMs:opening-86400000,...period(1000,900,0)}]:[]});
const accounts=[profile,{uid:'b',name:'Luz'},{uid:'c',name:'Ana'},{uid:'none',name:'Cero'},
  {uid:'test',name:'Prueba'},{uid:trial,name:'Otra prueba'}].map(driver=>
    ({...driver,cashbox:{cycleId:'open-'+(driver.authUid||driver.uid)}}));
const response=()=>({asOf:'2027-01-01',rows:[
  data('auth',period(10000000,1520000,300000),period(10000,1800,800)),
  data('b',period(30000,9000,3000)),data('c',period(10000,1000,1000)),
  data('none',period(0,100,200)),data('inactive',period(99900000,0,0)),
  data(trial,period(500000,0,0)),{...data('test',period(700000,0,0)),trial:true}
]});

test('Rendimiento personal y de otros choferes activos ponderado por ingreso, sin pruebas ni ingresos nulos',()=>{
  const input=response(),original=structuredClone(input);
  const report=driverEfficiencies(accounts,input);
  const item=report.byDriver.get('perfil');
  assert.equal(item.current.rate,81.8);
  assert.equal(item.previous.rate,74);
  assert.equal(item.peerCount,2);
  assert.equal(item.peerRate,65);
  assert.equal(report.byDriver.get('none').current.rate,null);
  assert.equal(report.byDriver.get('none').peerCount,3);
  for(const uid of [trial,'test']){
    assert.equal(report.byDriver.get(uid).current.rate,100);
    assert.equal(report.byDriver.get(uid).trial,true);
    assert.equal(report.byDriver.get(uid).peerRate,undefined);
  }
  assert.equal(report.byDriver.has('inactive'),false);
  assert.equal(report.byDriver.has('auth'),false);
  assert.deepEqual(input,original);
});

test('Cada tarjeta tiene el indicador junto al auto o sin patente, solo si hay acceso',()=>{
  const input=response();
  Object.assign(input.rows[1].current,period(10000,11000,2000));
  const report=driverEfficiencies(accounts,input);
  const state={authorized:true,ready:true,accounts};
  const desktop=renderDriverCards(accounts,{report}),mobile=renderMobileDrivers(state,report);
  for(const html of [mobile,desktop]){
    assert.equal(html.match(/class="mc-efficiency"/g)?.length,accounts.length);
    assert.match(html,/DEMO01<\/b>[^]*?<\/svg>81,8%/);
    assert.match(html,/<\/svg>-30%/);
    assert.match(html,/<\/svg>—/);
    assert.doesNotMatch(html,/NaN|Infinity|inactive/);
  }
  assert.equal(desktop.match(/data-admin-efficiency=/g)?.length,accounts.length);
  assert.match(desktop,/DEMO01<\/b><button[^>]*data-admin-efficiency="perfil"/);
  assert.doesNotMatch(mobile,/data-admin-efficiency|Último cierre|Otros choferes|74%/);
  assert.match(mobile,/DEMO01<\/b><span class="mc-efficiency"/);
  assert.doesNotMatch(renderMobileDrivers({...state,authorized:false},report),/DEMO01|81,8%/);
  assert.doesNotMatch(renderMobileDrivers({...state,ready:false},report),/DEMO01|81,8%/);
  assert.doesNotMatch(renderDriverCards(accounts,{report,ready:false}),/DEMO01|81,8%/);
});

test('Una cuenta sin movimientos queda en cero y permite comparar al resto sin contar pruebas',t=>{
  const {mount}=fixture(t);
  const report=driverEfficiencies(accounts,{asOf:'2027-01-01',rows:[
    data('b',period(30000,9000,3000)),data('c',period(10000,1000,1000)),
    {...data('test',period(700000,0,0)),trial:true}
  ]});
  const item=report.byDriver.get('perfil');
  assert.equal(item.current.revenueCents,0);
  assert.equal(item.current.fuelCents,0);
  assert.equal(item.current.washCents,0);
  assert.equal(item.current.rate,null);
  assert.equal(item.previous,null);
  assert.equal(item.peerCount,2);
  assert.equal(item.peerRate,65);
  assert.equal(report.byDriver.get('b').peerCount,1);
  assert.equal(report.byDriver.get(trial).trial,true);
  assert.equal(report.byDriver.get(trial).peerRate,undefined);
  openDriverEfficiency({driver:profile,report,current:()=>true,mount});
  assert.match(mount.children[0].innerHTML,/Sin ingresos[^]*?Último cierre[^]*?<dd>—<\/dd>[^]*?Otros choferes[^]*?65%/);
});

function fixture(t){
  const previous=globalThis.document;
  t.after(()=>{if(previous)globalThis.document=previous;else delete globalThis.document;});
  const nodes=new Map();
  function element(){
    return {dataset:{},innerHTML:'',value:'',listeners:{},children:[],classList:{toggle(){}},
      addEventListener(event,fn){this.listeners[event]=fn;},querySelector(){return this.button??={};},
      append(node){this.children.push(node);},contains(){return false;},
      setAttribute(){},removeAttribute(){},focus(){},scrollIntoView(){},showModal(){this.open=true;},close(){this.open=false;},remove(){this.removed=true;}};
  }
  const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  const panels=['overview','efficiency'].map(adminPanel=>({...element(),dataset:{adminPanel}}));
  globalThis.document={getElementById:get,createElement:element,querySelectorAll:s=>s==='[data-admin-panel]'?panels:[]};
  const list=get('adminDriverList'),mount=get('adminDashboard');
  const click=uid=>list.listeners.click({target:{closest:()=>({dataset:{adminEfficiency:uid}})}});
  const state={authorized:true,ready:true,compact:true,accounts:[{...profile,cashbox:{cycleId:'open-auth',sequence:1,toDavid:100}}]};
  return {state,list,mount,click,panels};
}

test('Detalle de escritorio distingue la caja actual, el último cierre, gastos y casos sin comparación',t=>{
  const {mount}=fixture(t);
  const report=driverEfficiencies(accounts,response());
  const show=(driver,allowed=true)=>openDriverEfficiency({driver,report,current:()=>allowed,mount});
  assert.equal(show(profile,false),null);
  const dialog=show(profile);
  const html=mount.children[0].innerHTML;
  assert.match(html,/Caja abierta[^]*?31\/12[^]*?20:00/);
  assert.match(html,/Ingresos[^]*?\$100\.000[^]*?Combustible[^]*?\$15\.200[^]*?Lavados[^]*?\$3\.000[^]*?\$81\.800/);
  assert.match(html,/Último cierre[^]*?74%[^]*?Otros choferes[^]*?2 choferes[^]*?65%/);
  assert.doesNotMatch(html,/data-review-cycle|data-admin-efficiency|data-decision|Otra prueba|30 días|10%/);
  dialog.close();
  assert.equal(dialog.current(),false);
  show(accounts[3]);
  assert.match(mount.children[1].innerHTML,/Sin ingresos/);
  show(accounts[4]);
  assert.doesNotMatch(mount.children[2].innerHTML,/Otros choferes/);
  const one=driverEfficiencies([profile],response());
  assert.equal(one.byDriver.get('perfil').peerRate,null);
});

const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('Un cierre borra inmediatamente el porcentaje y descarta los resultados del ciclo anterior',async t=>{
  const {state,list,mount,click}=fixture(t);
  state.compact=false;
  const waiting=[];
  const workspace=mountAdminWorkspace({getState:()=>state,loadEfficiency:()=>new Promise(resolve=>waiting.push(resolve))});
  workspace.refresh();
  waiting[0](response());
  await tick();
  click('perfil');
  assert.equal(mount.children[0].open,true);
  const driver=state.accounts[0];
  driver.cashbox={cycleId:'new',sequence:2,revenue:0};
  workspace.refresh();
  assert.equal(waiting.length,2);
  assert.equal(mount.children[0].open,false);
  assert.doesNotMatch(list.innerHTML,/81,8%/);
  assert.match(list.innerHTML,/<\/svg>—/);
  const stale=driverEfficiencies([driver,...accounts.slice(1)],response());
  assert.equal(stale.byDriver.get('perfil').current.rate,null);
  assert.equal(stale.byDriver.get('b').peerCount,1);
  driver.cashbox={cycleId:'new',sequence:3,revenue:100};
  workspace.refresh();
  assert.equal(waiting.length,3);
  const input=response();
  input.rows[0].current={cycleId:'new',openedAtMs:opening+1000,...period(10000,500,0)};
  waiting[2](input);
  await tick();
  waiting[1](response());
  await tick();
  assert.match(list.innerHTML,/95%/);
  assert.doesNotMatch(list.innerHTML,/81,8%/);
  workspace.reset();
});

test('Histórico de escritorio recibe el informe, reintenta errores, sigue cierres y se oculta al pasar a móvil',async t=>{
  const {state,list,panels,mount,click}=fixture(t);
  state.compact=false;
  let calls=0,retry,rendered,latest,errors=0;
  const historyView={reset(){latest=null;},render(s){rendered=s;},update(data,s){latest={data,s};},
    error(){errors++;},bindRetry(fn){retry=fn;}};
  const workspace=mountAdminWorkspace({getState:()=>state,historyView,loadEfficiency:async()=>{
    if(++calls===1)throw Error('Red');
    return response();
  }});
  workspace.refresh();
  await tick();
  assert.equal(errors,1);
  assert.equal(workspace.openDriverView('efficiency'),true);
  assert.equal(rendered,state);
  assert.equal(panels[1].hidden,false);
  retry();
  await tick();
  assert.deepEqual(latest.data,response());
  assert.equal(latest.s,state);
  state.accounts[0].cashbox={cycleId:'new',sequence:2};
  workspace.refresh();
  assert.equal(calls,3);
  assert.equal(latest.s,state);
  await tick();
  state.compact=true;
  workspace.refresh();
  await tick();
  assert.equal(panels[1].hidden,true);
  assert.equal(panels[0].hidden,false);
  assert.equal(latest,null);
  assert.equal(workspace.openDriverView('efficiency'),false);
  assert.doesNotMatch(list.innerHTML,/81,8%|data-admin-efficiency/);
  click('perfil');
  assert.equal(mount.children.length,0);
  retry();
  assert.equal(calls,4);
  state.compact=false;
  state.accounts=[];
  workspace.refresh();
  assert.deepEqual(latest.data.rows,[]);
  assert.equal(calls,4);
  workspace.reset();
});

test('Una consulta por equipo, actualizaciones agrupadas, corte a medianoche argentina y cierre de sesión',async t=>{
  const {state,list,mount,click}=fixture(t);
  state.compact=false;
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2027-01-02T02:58:59Z')});
  let calls=0;
  const workspace=mountAdminWorkspace({getState:()=>state,loadEfficiency:async()=>{calls++;return response();}});
  workspace.refresh();
  assert.match(list.innerHTML,/Total a rendir/);
  await tick();
  assert.match(list.innerHTML,/81,8%/);
  workspace.refresh();
  for(const sequence of [2,3,4]){
    state.accounts[0].cashbox.sequence=sequence;
    workspace.refresh();
  }
  t.mock.timers.tick(59999);
  assert.equal(calls,1);
  assert.match(list.innerHTML,/81,8%/);
  t.mock.timers.tick(1);
  assert.equal(calls,2);
  await tick();
  t.mock.timers.tick(1000);
  workspace.refresh();
  assert.equal(calls,3);
  await tick();
  click('perfil');
  const modal=mount.children[0];
  assert.equal(modal.open,true);
  workspace.reset();
  assert.equal(modal.open,false);
  assert.equal(list.innerHTML,'');
});

test('Al fallar el informe se puede reintentar sin bloquear la caja ni reutilizar datos de una sesión anterior',async t=>{
  const {state,list,click}=fixture(t);
  state.compact=false;
  let calls=0,finish;
  const workspace=mountAdminWorkspace({getState:()=>state,loadEfficiency:async()=>{
    calls++;
    if(calls===1)return new Promise(resolve=>{finish=resolve;});
    if(calls===2)throw Error('Red');
    return response();
  }});
  state.authorized=false;
  workspace.refresh();
  assert.equal(calls,0);
  state.authorized=true;
  workspace.refresh();
  workspace.reset();
  workspace.refresh();
  finish(response());
  await tick();
  assert.match(list.innerHTML,/Reintentar/);
  assert.match(list.innerHTML,/Total a rendir/);
  assert.doesNotMatch(list.innerHTML,/81,8%/);
  click('perfil');
  await tick();
  assert.equal(calls,3);
  assert.match(list.innerHTML,/81,8%/);
  workspace.reset();
});
