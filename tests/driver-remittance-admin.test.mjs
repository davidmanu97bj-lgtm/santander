import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAdminWorkspace,renderDriverCards} from '../admin-workspace.js';
import {openDriverRemittances} from '../driver-remittance-admin.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const driver={uid:'perfil-a',name:'Chofer de prueba'};
const row={id:'primera',status:'submitted',depositCents:2535000,transferCents:800050,closed:true,
  createdAtMs:Date.parse('2026-10-01T01:10:00Z'),driverName:'<script>'};

function fixture(t){
  const original=globalThis.document;
  t.after(()=>{if(original)globalThis.document=original;else delete globalThis.document;});
  const nodes=new Map();
  const get=key=>{
    if(!nodes.has(key))nodes.set(key,{
      innerHTML:'',textContent:'',classList:{toggle(){}},listeners:{},scrollTop:0,
      setAttribute(){},removeAttribute(key){delete this[key];},contains:()=>false,focus(){},scrollIntoView(){},
      querySelector:get,querySelectorAll:()=>[],append(){},replaceChildren(...children){this.children=children;},
      showModal(){this.open=true;},close(){this.open=false;},remove(){this.removed=true;},
      addEventListener(key,fn){this.listeners[key]=fn;}
    });
    return nodes.get(key);
  };
  globalThis.document={createElement:get,getElementById:get,querySelectorAll:()=>[]};
  const revoked=[];
  t.mock.method(URL,'revokeObjectURL',url=>revoked.push(url));
  return {get,revoked,open:call=>openDriverRemittances({driver,call,current:()=>true,mount:get('mount')}),
    click:(kind,index=0)=>get('.remittance-list').onclick({target:{closest:()=>({dataset:{kind,row:String(index)},focus(){}})}}),
    back:()=>get('[data-role="back"]').onclick()};
}

test('Rendiciones se carga a pedido desde el perfil activo y desde una alerta, con sesión de administrador',async t=>{
  const {get}=fixture(t),accounts=[driver,{...driver,uid:'perfil-b'}],calls=[];
  const markup=renderDriverCards(accounts);
  assert.match(markup,/data-admin-remittances="perfil-a"/);
  assert.match(markup,/data-admin-remittances="perfil-b"/);
  assert.equal((markup.match(/data-admin-billing=/g)||[]).length,2);
  assert.doesNotMatch(renderDriverCards(accounts,{ready:false}),/data-admin-remittances/);
  let authorized=true,ready=true;
  const workspace=mountAdminWorkspace({getState:()=>({accounts,authorized,ready,movements:[],closures:[]}),
    remittances:async input=>{calls.push(input);return {items:[]};}});
  workspace.refresh();
  assert.equal(await workspace.openRemittances('desconocido'),false);
  ready=false;
  assert.equal(await workspace.openRemittances('perfil-a'),false);
  ready=true;authorized=false;
  assert.equal(await workspace.openRemittances('perfil-a'),false);
  assert.deepEqual(calls,[]);
  authorized=true;
  assert.equal(await workspace.openRemittances('perfil-b'),true);
  assert.match(get('[role="status"]').textContent,/no envió/);
  get('[data-role="close"]').onclick();
  get('adminDriverList').listeners.click({target:{closest:()=>({dataset:{adminRemittances:'perfil-a'}})}});
  await tick();
  assert.deepEqual(calls,[{action:'list',driverUid:'perfil-b'},{action:'list',driverUid:'perfil-a'}]);
  assert.equal(get('dialog').open,true);
  authorized=false;
  workspace.refresh();
  assert.equal(get('dialog').open,false);
  authorized=true;
  assert.equal(await workspace.openRemittances('perfil-a'),true);
  workspace.reset();
  assert.equal(get('dialog').open,false);
});

test('El visor distingue entregas parciales y cierres, muestra hora argentina y trae solo el adjunto elegido',async t=>{
  const {get,revoked,open,click,back}=fixture(t),calls=[];
  const partial={...row,id:'segunda',closed:false,transferCents:0,createdAtMs:row.createdAtMs+86400000};
  const controller=open(async input=>{
    calls.push(input);
    if(input.action==='list')return {items:[row,partial]};
    return input.kind==='deposit'?{url:'blob:foto',contentType:'image/jpeg'}:{url:'blob:documento',contentType:'application/pdf'};
  });
  await tick();
  const html=get('.remittance-list').innerHTML;
  assert.match(html,/Rendición parcial.*Caja cerrada/s);
  assert.match(html,/30\/09\/2026, 22:10/);
  assert.match(html,/\$33\.350,5/);
  assert.doesNotMatch(html,/aprobar|rechazar|<script>|blob:/i);
  assert.equal((html.match(/data-kind="transfer"/g)||[]).length,1);
  click('transfer',0);
  assert.deepEqual(calls,[{action:'list',driverUid:driver.uid}]);
  click('deposit',0);
  await tick();
  assert.equal(get('img').src,'blob:foto');
  assert.equal(get('.remittance-toolbar a').href,'blob:foto');
  back();
  assert.equal(get('.remittance-toolbar a').href,undefined);
  click('transfer',1);
  await tick();
  assert.equal(get('iframe').src,'blob:documento');
  controller.close();
  assert.deepEqual(revoked,['blob:foto','blob:documento']);
  assert.deepEqual(calls.slice(1),[
    {driverUid:driver.uid,action:'proof',remittanceId:'segunda',kind:'deposit'},
    {driverUid:driver.uid,action:'proof',remittanceId:'primera',kind:'transfer'}
  ]);
});

test('Volver y cerrar descartan los adjuntos tardíos sin exponerlos en otro visor',async t=>{
  const {get,revoked,open,click,back}=fixture(t),pending=[];
  const controller=open(input=>input.action==='list'?{items:[row]}:new Promise(resolve=>pending.push(resolve)));
  await tick();
  click('deposit');
  back();
  click('transfer');
  pending[0]({url:'blob:tardia',contentType:'image/jpeg'});
  await tick();
  assert.equal(get('.remittance-toolbar a').href,undefined);
  controller.close();
  pending[1]({url:'blob:cerrada',contentType:'image/jpeg'});
  await tick();
  assert.deepEqual(revoked,['blob:tardia','blob:cerrada']);
  assert.equal(get('img').src,undefined);
});

test('Permite reintentar una consulta fallida y descarta enlaces externos y formatos inesperados',async t=>{
  const {get,revoked,open,click}=fixture(t);
  const responses=[null,{items:[row]},{url:'https://example.invalid/publica',contentType:'image/jpeg'},
    {url:'blob:invalido',contentType:'text/html'},{url:'blob:foto',contentType:'image/png'}];
  const controller=open(async()=>responses.shift());
  const retry=get('[data-role="retry"]');
  await tick();
  assert.equal(retry.hidden,false);
  retry.onclick();
  await tick();
  click('deposit');
  await tick();
  assert.equal(retry.hidden,false);
  retry.onclick();
  await tick();
  assert.deepEqual(revoked,['blob:invalido']);
  assert.equal(get('.remittance-toolbar a').href,undefined);
  retry.onclick();
  await tick();
  assert.equal(get('img').src,'blob:foto');
  assert.equal(retry.hidden,true);
  get('img').onerror();
  assert.equal(retry.hidden,false);
  assert.equal(get('.remittance-toolbar a').href,undefined);
  assert.deepEqual(revoked,['blob:invalido','blob:foto']);
  controller.close();
});
