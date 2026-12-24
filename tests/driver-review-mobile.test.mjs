import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {assignedVehicle,renderMobileDrivers,reviewFiles,openClosureReview} from '../admin-cashbox-mobile.js';
import {createClosureAlerts} from '../closure-alerts.js';

const driver={uid:'perfil-a',name:'Gisella',vehicle:{name:'Cruze',plate:'AB893QO'},cashbox:{revenue:4000,expenses:1000,toDavid:1500}};
const closure={
  driverUid:driver.uid,cycleId:'ciclo-a',status:'closed',closedAtMs:1800000000000,
  remitted:200000,depositCents:5000000,transferCents:15000000,reviewVersion:3,reviewStatus:'pending'
};
const payment={
  id:'a'.repeat(64),cycleId:closure.cycleId,status:'submitted',closed:true,
  depositCents:closure.depositCents,transferCents:closure.transferCents,reviewVersion:3,reviewStatus:'pending'
};
const state={authorized:true,ready:true,accounts:[driver],cashboxClosures:[closure]};

test('El administrador móvil reconoce el chofer de prueba y puede revisar su propio cierre',()=>{
  const uid='explora_trial_'+'0f'.repeat(16);
  const trial={uid,name:'Prueba David'};
  const pending={...closure,driverUid:uid,cycleId:'ciclo-prueba'};
  const html=renderMobileDrivers({...state,accounts:[driver,trial],cashboxClosures:[pending]});
  assert.equal(html.match(/Prueba · Sin facturas/g)?.length,1);
  assert.match(html,/Prueba David<\/h2>.*Prueba · Sin facturas/);
  assert.match(html,/data-review-cycle="ciclo-prueba" data-decision="accepted"/);
  assert.match(html,/data-review-cycle="ciclo-prueba" data-decision="rejected"/);
});

test('Un aviso espera su cierre incluso cuando existe otro del mismo chofer y se abre una sola vez',async t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{value:{matchMedia:()=>({matches:false})},configurable:true});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'window',previous);else delete globalThis.window;});
  const opened=[],classes=new Set();
  const last={click(){this.onclick();}},note={classList:{add:v=>classes.add(v),contains:v=>classes.has(v),remove:v=>classes.delete(v)}};
  const root={querySelector:key=>key==='.ca-last'?last:key==='small'?note:{},replaceChildren(){}};
  const alerts=createClosureAlerts({root,active:()=>true,open:(uid,id)=>{opened.push([uid,id]);return true;}});
  const other={...closure,cycleId:'ciclo-b',closedAtMs:closure.closedAtMs+1};
  alerts.update({cashboxClosures:[other]},closure.cycleId);
  assert.equal(last.hidden,true);
  assert.equal(opened.length,0);
  alerts.update({cashboxClosures:[other,closure]});
  await Promise.resolve();
  alerts.update({cashboxClosures:[other,closure]});
  assert.deepEqual(opened,[[driver.uid,'ciclo-a']]);
  alerts.dispose();
});

test('La campana solo activa servicios y gastos en el iPhone y permite quitar registros anteriores',async t=>{
  const provide=(key,value)=>{
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else delete globalThis[key];});
  };
  const calls=[];
  const notification={permission:'granted',requestPermission:async()=>{calls.push('permission');return 'granted';}};
  const subscription={endpoint:'test',toJSON:()=>({endpoint:'test'}),unsubscribe:async()=>calls.push('removed')};
  let previous=null;
  const pushManager={getSubscription:async()=>previous,subscribe:async()=>subscription};
  const appURL=new URL('../app.js',import.meta.url);
  const path=readFileSync(appURL,'utf8').match(/const workerURL = new URL\("([^"]+)"/)?.[1];
  assert.ok(path);
  const workerUrl=new URL(path,appURL).href;
  const registration={pushManager,active:{scriptURL:workerUrl+'-viejo',state:'activated'}};
  const browser={userAgent:'Desktop',serviceWorker:{ready:Promise.resolve(registration)}};
  provide('navigator',browser);
  provide('Notification',notification);
  provide('window',{matchMedia:()=>({matches:true}),PushManager:{},Notification:notification});
  const mount=async(conflict=false)=>{
    const button={setAttribute(){}},note={},probe={};
    const root={querySelector:key=>key==='small'?note:key==='button'?button:key==='.ca-test'?probe:{},replaceChildren(){}};
    const alerts=createClosureAlerts({root,active:()=>true,workerURL:workerUrl,call:async input=>{
      calls.push(input);
      if(conflict && input.action==='subscribe')throw {code:'functions/already-exists',details:{conflict:'id-anterior'}};
      if(input.action==='key')return {publicKey:'AQID'};
      if(input.action==='test')return {status:probe.result||'accepted'};
    }});
    await new Promise(resolve=>setImmediate(resolve));
    return {alerts,button,note,probe};
  };
  const pc=await mount();
  assert.equal(pc.button.hidden,true);
  await pc.button.onclick();
  assert.deepEqual(calls,[]);
  pc.alerts.dispose();
  previous=subscription;
  const oldPc=await mount();
  assert.deepEqual(calls,[]);
  assert.equal(oldPc.button.hidden,false);
  assert.equal(oldPc.probe.hidden,true);
  await oldPc.probe.onclick();
  await oldPc.button.onclick();
  assert.deepEqual(calls,[{action:'unsubscribe',endpoint:'test'},'removed']);
  assert.equal(oldPc.button.hidden,true);
  oldPc.alerts.dispose();
  calls.length=0;
  browser.userAgent='iPhone';
  const phone=await mount();
  assert.deepEqual(calls,[],'La versión anterior interpreta cualquier aviso como cierre');
  registration.active={scriptURL:workerUrl,state:'activated'};
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.deepEqual(calls,[{action:'subscribe',deviceType:'mobile',subscription:{endpoint:'test'}}]);
  assert.match(phone.note.textContent,/nuevos servicios y gastos solo en este iPhone/);
  assert.doesNotMatch(phone.note.textContent,/cierres/);
  assert.equal(phone.button.textContent,'Desactivar avisos');
  assert.equal(phone.probe.hidden,false);
  await phone.probe.onclick();
  assert.deepEqual(calls.at(-1),{action:'test',endpoint:'test'});
  assert.match(phone.note.textContent,/Apple aceptó/);
  phone.probe.result='gone';
  await phone.probe.onclick();
  assert.equal(calls.at(-1),'removed');
  assert.equal(phone.probe.hidden,true);
  assert.equal(phone.button.textContent,'Activar avisos');
  phone.alerts.dispose();
  calls.length=0;
  browser.userAgent='Android';
  previous=null;
  const android=await mount();
  assert.equal(android.button.hidden,true);
  assert.deepEqual(calls,[]);
  await android.button.onclick();
  assert.deepEqual(calls,[]);
  android.alerts.dispose();
  browser.userAgent='iPhone';
  notification.permission='denied';
  const denied=await mount();
  assert.equal(denied.probe.hidden,true);
  assert.match(denied.note.textContent,/Ajustes/);
  assert.deepEqual(calls,[]);
  denied.alerts.dispose();
  notification.permission='granted';
  const newPhone=await mount();
  await newPhone.button.onclick();
  assert.deepEqual(calls,['permission',{action:'key'},{action:'subscribe',deviceType:'mobile',subscription:{endpoint:'test'}}]);
  newPhone.alerts.dispose();
  calls.length=0;
  previous=subscription;
  const reinstall=await mount(true);
  assert.equal(reinstall.button.textContent,'Usar este iPhone');
  assert.equal(reinstall.probe.hidden,true);
  window.confirm=()=>false;
  await reinstall.button.onclick();
  assert.deepEqual(calls.map(x=>x.action),['subscribe']);
  window.confirm=()=>true;
  await reinstall.button.onclick();
  assert.deepEqual(calls.at(-1),{action:'replace',deviceType:'mobile',subscription:{endpoint:'test'},conflict:'id-anterior'});
  assert.equal(reinstall.probe.hidden,false);
  assert.equal(reinstall.button.textContent,'Desactivar avisos');
  reinstall.alerts.dispose();
});

test('El auto se identifica por asignación o perfil, sin compartir la patente con otros choferes',()=>{
  const vehicles=[
    {id:'otro',currentDriverDocumentId:'b',patente:'OTRO',nombre:'Sedán'},
    {id:'auto-a',currentDriverUid:'auth-a',plate:' ab893qo ',marca:'Chevrolet',modelo:'Cruze'}
  ];
  const expected={name:'Chevrolet Cruze',plate:'AB893QO'};
  assert.deepEqual(assignedVehicle({id:'a',authUid:'auth-a'},vehicles),expected);
  assert.deepEqual(assignedVehicle({id:'a',vehiculoId:'auto-a',patente:'ANTERIOR'},vehicles),expected);
  assert.deepEqual(assignedVehicle({id:'b'},vehicles),{name:'Sedán',plate:'OTRO'});
  assert.deepEqual(assignedVehicle({id:'sin-auto'},vehicles),{name:'',plate:''});
  assert.deepEqual(assignedVehicle({uid:'sin-auto'},vehicles),{name:'',plate:''});
  assert.deepEqual(assignedVehicle({id:'a',vehiclePlate:'ab893qo'}),driver.vehicle);
});

test('Solo un equipo autorizado y listo muestra nombres, saldos y cierres',()=>{
  for(const overrides of [{authorized:false},{ready:false}]){
    assert.doesNotMatch(renderMobileDrivers({...state,...overrides}),/Gisella|AB893QO|200\.000|data-review-cycle/);
  }
  const html=renderMobileDrivers({...state,accounts:[{...driver,name:'<script>',vehicle:{name:'<img>',plate:'<svg>'}}]});
  assert.doesNotMatch(html,/<script>|<img>|<svg>/);
});

test('Cada tarjeta separa saldo abierto, varios cierres del chofer e importes de otras cuentas',()=>{
  const accounts=[{uid:'sin-caja',name:'Ana',cashbox:{toDavid:-10000},balance:999999},
    {uid:'perfil-b',name:'Javier'},driver];
  const html=renderMobileDrivers({...state,accounts,cashboxClosures:[
    {...closure,cycleId:'antiguo',closedAtMs:10,reviewStatus:'rejected'},
    {...closure,cycleId:'resuelto',closedAtMs:15,reviewStatus:'accepted'},
    {...closure,cycleId:'externo',driverUid:'inactivo'},
    {...closure,cycleId:'sin-pago',remitted:0},
    {...closure,cycleId:'abierto',status:'open'},
    {...closure,cycleId:'ciclo-b',driverUid:'perfil-b',depositCents:0,remitted:150000,reviewStatus:'accepted'},
    closure
  ]});
  const cards=html.match(/<article\b[^>]*>[\s\S]*?<\/article>/g);
  assert.equal(cards.length,3);
  const [first]=cards;
  assert.match(first,/Gisella/);
  assert.match(first,/Cruze[\s\S]*AB893QO/);
  assert.match(first,/Total a rendir[\s\S]*\$1\.500/);
  assert.match(first,/Total rendido[\s\S]*\$200\.000/);
  assert.match(first,/2 comprobantes/);
  assert.match(first,/data-review-cycle="ciclo-a"[\s\S]*data-review-cycle="antiguo"/);
  assert.match(first,/Rechazado/);
  assert.equal((first.match(/data-decision=/g)||[]).length,2);
  assert.doesNotMatch(first,/ciclo-b|Javier/);
  const second=cards.find(html=>html.includes('Javier'));
  assert.match(second,/Aceptado[\s\S]*1 comprobante/);
  assert.match(second,/Total a rendir<\/span><strong>\$0<\/strong>/);
  assert.doesNotMatch(second,/150\.000|Total rendido/);
  assert.doesNotMatch(second,/ciclo-a|data-decision=/);
  assert.match(cards.find(html=>html.includes('Ana')),/Total a rendir[\s\S]*\$0/);
  assert.doesNotMatch(html,/999\.999|data-review-cycle="(?:externo|sin-pago|abierto|resuelto)"/);
});

test('La revisión conserva el saldo vivo del chofer, incluso si ya empezó otra caja',()=>{
  const card=(cashbox,reviewStatus)=>renderMobileDrivers({...state,accounts:[{...driver,cashbox}],
    cashboxClosures:reviewStatus?[{...closure,reviewStatus}]:[]});
  const empty={revenue:0,expenses:0,toDavid:0};
  const open={revenue:500000,expenses:100000,toDavid:200000};
  assert.match(card(open),/Total a rendir<\/span><strong>\$200\.000<\/strong>/);
  for(const review of ['pending','rejected','accepted']){
    const html=card(empty,review);
    assert.match(html,/Total a rendir<\/span><strong>\$0<\/strong>/);
    assert.match(html,/data-review-cycle="ciclo-a"/);
    if(review==='accepted')assert.doesNotMatch(html,/200\.000|Total rendido|data-decision/);
    else assert.match(html,/Total rendido<\/span><strong>\$200\.000/);
    const next=card({revenue:25001,expenses:0,toDavid:12500.50},review);
    assert.match(next,/Total a rendir<\/span><strong>\$12\.500,5<\/strong>/);
  }
});

test('No aparece una deuda si el chofer no tiene saldo para rendir',()=>{
  for(const cashbox of [undefined,{revenue:50,expenses:110,toDavid:30},{revenue:500,expenses:10,toDavid:-15}]){
    const html=renderMobileDrivers({...state,accounts:[{...driver,cashbox,balance:800000}],cashboxClosures:[]});
    assert.match(html,/Total a rendir<\/span><strong>\$0<\/strong>/);
    assert.doesNotMatch(html,/800\.000/);
  }
});

test('Se verifica el importe exacto de los dos medios o de uno solo en centavos',()=>{
  const items=reviewFiles(closure,[payment]);
  assert.deepEqual(items.map(f=>[f.kind,f.amount]),[['deposit',5000000],['transfer',15000000]]);
  for(const kind of ['deposit','transfer']){
    const split={depositCents:0,transferCents:0,[kind+'Cents']:123456};
    const files=reviewFiles({...closure,...split,remitted:1234.56},[{...payment,...split}]);
    assert.equal(files.length,1);
    assert.equal(files[0].kind,kind);
    assert.equal(files[0].amount,123456);
  }
});

test('Se conservan comprobantes históricos parciales únicamente si completan el mismo ciclo',()=>{
  const legacy={cycleId:'anterior',remitted:200000};
  const row={cycleId:'anterior',id:'1',status:'submitted',depositCents:5000000,transferCents:0,closed:false};
  const other={...row,id:'2',closed:true,depositCents:0,transferCents:15000000};
  const files=reviewFiles(legacy,[row,other]);
  assert.deepEqual(files.map(f=>f.remittanceId),['1','2']);
  assert.throws(()=>reviewFiles(legacy,[row]));
  assert.throws(()=>reviewFiles(legacy,[row,{...other,id:'1'}]));
  assert.throws(()=>reviewFiles(legacy,[row,{...other,cycleId:'nuevo'}]));
});

test('Las versiones anteriores, totales incompletos, excesos y datos inválidos no habilitan la revisión',()=>{
  assert.throws(()=>reviewFiles(closure,[]));
  for(const bad of [{cycleId:'otro'},{status:'deleted'},{reviewVersion:2},{reviewStatus:'accepted'},
    {depositCents:4999999},{transferCents:15000001},{depositCents:-1,transferCents:20000001},
    {depositCents:15000000,transferCents:5000000},
    {depositCents:0.5},{transferCents:'15000000'},{id:''}]){
    assert.throws(()=>reviewFiles(closure,[{...payment,...bad}]),JSON.stringify(bad));
  }
});

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(t){
  const previous=globalThis.document;
  t.after(()=>{if(previous)globalThis.document=previous;else delete globalThis.document;});
  const fields=new Map(),media=[],revoked=[];
  const querySelector=selector=>{
    if(!fields.has(selector))fields.set(selector,node());
    return fields.get(selector);
  };
  const decisions=['accepted','rejected'].map(decision=>({dataset:{decision}}));
  function node(){
    return {
      children:[],setAttribute(){},querySelector,
      querySelectorAll(selector){
        if(selector==='[data-decision]')return decisions.filter(b=>this.innerHTML.includes('data-decision="'+b.dataset.decision+'"'));
        if(selector==='.mc-media')return Array.from({length:2},node);
        return [];
      },
      append(...items){this.children.push(...items);},prepend(item){this.children.unshift(item);},
      replaceChildren(){this.children=[];},showModal(){this.open=true;},close(){this.open=false;},remove(){this.removed=true;}
    };
  }
  globalThis.document={createElement(tag){
    const element=node();
    if(['iframe','img'].includes(tag))media.push(element);
    return element;
  }};
  t.mock.method(URL,'revokeObjectURL',url=>revoked.push(url));
  const mount=node();
  const calls=[];
  const open=(backend,options={})=>openClosureReview({driver,closure,current:()=>true,mount,
    call:async input=>{calls.push(input);return backend(input);},...options});
  return {open,calls,mount,revoked,media,decisions,find:querySelector};
}
function success(input){
  if(input.action==='list')return {items:[payment]};
  if(input.action==='proof')return {url:'blob:'+input.kind,contentType:input.kind==='deposit'?'image/jpeg':'application/pdf'};
  if(input.action==='review')return {cycleId:input.cycleId,reviewStatus:input.decision};
  throw Error('Acción inesperada');
}

test('La ventana nunca consulta un perfil ajeno ni una sesión vencida',t=>{
  const {open,calls,mount}=fixture(t);
  assert.equal(open(success,{driver:{uid:'perfil-b'}}),null);
  assert.equal(open(success,{current:()=>false}),null);
  assert.equal(open(success,{closure:{...closure,cycleId:''}}),null);
  assert.deepEqual(calls,[]);
  assert.deepEqual(mount.children,[]);
});

for(const [decision,label] of [['accepted','Aceptar'],['rejected','Rechazar']]){
  test(label+' requiere confirmación y envía una única solicitud con perfil, ciclo y versión',async t=>{
    const {open,calls,mount,media,revoked,decisions}=fixture(t);
    const review=open(success,{decision});
    assert.ok(decisions.every(b=>b.disabled));
    await tick();
    assert.deepEqual(calls[0],{action:'list',driverUid:driver.uid,cycleId:closure.cycleId});
    assert.ok(calls.every(input=>input.cycleId===closure.cycleId));
    assert.deepEqual(calls.slice(1).map(r=>[r.action,r.driverUid,r.remittanceId,r.kind]),
      [['proof',driver.uid,payment.id,'deposit'],['proof',driver.uid,payment.id,'transfer']]);
    assert.deepEqual(media.map(m=>m.src).sort(),['blob:deposit','blob:transfer']);
    assert.ok(decisions.every(b=>!b.disabled));
    const button=decisions.find(b=>b.dataset.decision===decision);
    await Promise.all([button.onclick(),button.onclick()]);
    assert.deepEqual(calls.slice(3),[{action:'review',decision,driverUid:driver.uid,cycleId:closure.cycleId,reviewVersion:3}]);
    assert.equal(review.current(),false);
    assert.ok(mount.children[0].removed);
    assert.deepEqual(revoked.sort(),['blob:deposit','blob:transfer']);
  });
}

test('Un cierre modificado impide pedir fotos y resolver hasta verificar la versión actual',async t=>{
  const {open,calls,find,decisions}=fixture(t);
  let stale=true;
  const dialog=open(input=>stale?{items:[{...payment,reviewVersion:2}]}:success(input));
  await tick();
  await decisions[0].onclick();
  assert.deepEqual(calls.map(c=>c.action),['list']);
  assert.ok(decisions.every(b=>b.disabled));
  const retry=find('[data-retry]');
  assert.equal(retry.hidden,false);
  stale=false;
  await retry.onclick();
  assert.ok(decisions.every(b=>!b.disabled));
  dialog.close();
});

test('Si el servidor no confirma el mismo cierre, conserva el diálogo bloqueado y permite recargar',async t=>{
  const {open,calls,find,decisions,revoked}=fixture(t);
  const dialog=open(input=>input.action==='review'?{cycleId:'otro',reviewStatus:input.decision}:success(input));
  await tick();
  await decisions[0].onclick();
  assert.ok(dialog.current());
  assert.ok(decisions.every(b=>b.disabled));
  await decisions[1].onclick();
  assert.equal(calls.filter(r=>r.action==='review').length,1);
  await find('[data-retry]').onclick();
  assert.deepEqual(revoked.sort(),['blob:deposit','blob:transfer']);
  assert.ok(decisions.every(b=>!b.disabled));
  dialog.close();
});

test('El cierre de la ventana libera también los adjuntos que llegan después',async t=>{
  const {open,media,revoked,decisions}=fixture(t);
  const delayed=Promise.withResolvers();
  const dialog=open(input=>input.kind==='transfer'?delayed.promise:success(input));
  await tick();
  assert.ok(decisions.every(b=>b.disabled));
  assert.equal(media.length,1);
  dialog.close();
  delayed.resolve({url:'blob:late',contentType:'image/png'});
  await tick();
  assert.equal(media.length,1);
  assert.deepEqual(revoked,['blob:deposit','blob:late']);
});

test('Un adjunto inválido bloquea las decisiones y nunca se muestra como foto',async t=>{
  const {open,media,revoked,decisions,find,calls}=fixture(t);
  const dialog=open(input=>input.kind==='deposit'
    ? {url:'blob:invalid',contentType:'text/html'} : success(input));
  await tick();
  assert.equal(find('[data-retry]').hidden,false);
  assert.ok(decisions.every(b=>b.disabled));
  assert.ok(media.every(item=>item.src!=='blob:invalid'));
  await decisions[0].onclick();
  assert.ok(!calls.some(input=>input.action==='review'));
  dialog.close();
  assert.deepEqual(revoked.sort(),['blob:invalid','blob:transfer']);
});
