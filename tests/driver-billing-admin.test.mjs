import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderDriverCards} from '../admin-workspace.js';
import {billingChange,lastRentalMessage,openDriverBilling} from '../driver-billing-admin.js';

const fiscal={mode:'rental',name:'Chofer de prueba',address:'Domicilio ficticio 123',cuit:'20123456786',vatCondition:'monotributo'};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('Facturación se vincula al identificador de cada perfil sin incluir sus datos fiscales',()=>{
  const rows=['perfil-1','perfil-2'].map(uid=>({uid,name:'Chofer',customer:fiscal}));
  const html=renderDriverCards(rows);
  assert.match(html,/data-admin-billing="perfil-1"/);
  assert.match(html,/data-admin-billing="perfil-2"/);
  assert.doesNotMatch(html,/Domicilio ficticio|20123456786/);
  assert.doesNotMatch(renderDriverCards(rows,{ready:false}),/data-admin-billing/);
});

test('Prueba conserva las rendiciones y solo reemplaza el configurador fiscal del UID reservado',()=>{
  const uid='explora_trial_'+'a123'.repeat(8);
  const account={uid,name:'Prueba David'};
  const html=renderDriverCards([account]);
  assert.match(html,/Prueba · Sin facturas/);
  assert.doesNotMatch(html,/data-admin-billing|Configurar facturación/);
  assert.ok(html.includes('data-admin-remittances="'+uid+'"'));
  for(const other of ['chofer',uid.slice(1),uid+'a',uid.slice(0,-1)+'z']){
    const regular=renderDriverCards([{...account,uid:other}]);
    assert.match(regular,/data-admin-billing/);
    assert.doesNotMatch(regular,/Prueba · Sin facturas/);
  }
});

test('Alta de alquiler valida el CUIT y datos fiscales. El modo con mapa envía solo la modalidad',()=>{
  const change=billingChange('perfil-1',2,{...fiscal,cuit:'20-12345678-6'});
  assert.deepEqual(change,{action:'set',driverUid:'perfil-1',version:2,...fiscal});
  for(const invalid of [{cuit:'20123456787'},{cuit:'20123A456786'},{name:''},{address:' '},{vatCondition:'consumer'},{mode:'other'}]){
    assert.throws(()=>billingChange('perfil-1',2,{...fiscal,...invalid}));
  }
  assert.throws(()=>billingChange('perfil-1',undefined,fiscal));
  assert.deepEqual(billingChange('perfil-1',2,{...fiscal,mode:'service'}),{
    action:'set',driverUid:'perfil-1',version:2,mode:'service'
  });
  const status=lastRentalMessage({month:'2026-11',grossCents:8000000,amountCents:4000000,status:'review'});
  assert.match(status,/11\/2026.*Requiere revisión.*80\.000.*40\.000/);
  assert.doesNotMatch(status,/Gastos|Neto/);
  assert.equal(lastRentalMessage(null),'');
});

test('El resumen distingue el neto del importe facturado y conserva los centavos del servidor',()=>{
  const row={month:'2026-12',grossCents:50000001,expenseCents:10000000,amountCents:20000001,status:'authorized'};
  const lines=lastRentalMessage(row).split('\n');
  assert.equal(lines[0],'12/2026 · Factura autorizada');
  assert.match(lines[1],/^Bruto .*500\.000,01$/);
  assert.match(lines[2],/^Gastos .*100\.000,00$/);
  assert.match(lines[3],/^Neto .*400\.000,01$/);
  assert.match(lines[4],/^Alquiler .*200\.000,01$/);
  assert.match(lastRentalMessage({...row,expenseCents:0,amountCents:25000001}),/Gastos .*0,00/);
});

test('Alquiler sin neto positivo se muestra sin factura ni importe pendiente',()=>{
  for(const expenseCents of [5000000,8000000]){
    const status=lastRentalMessage({month:'2026-12',grossCents:5000000,expenseCents,amountCents:0,status:'no_invoice'});
    assert.match(status,/12\/2026 · Sin factura/);
    assert.match(status,expenseCents===5000000?/Neto .*0,00$/:/Neto -.*30\.000,00$/);
    assert.doesNotMatch(status,/Alquiler|Pendiente|Revisar/);
  }
});

function fixture(t,call){
  const original=globalThis.document;
  t.after(()=>{if(original)globalThis.document=original;else delete globalThis.document;});
  const elements=new Map();
  const get=selector=>{
    if(!elements.has(selector))elements.set(selector,{textContent:'',value:'',classList:{toggle(){}},hidden:true,
      remove(){this.removed=true;},setAttribute(){},showModal(){this.open=true;},close(){this.open=false;},
      focus(){},scrollIntoView(){},querySelector:get,querySelectorAll:()=>[get('who'),get('effect')]});
    return elements.get(selector);
  };
  globalThis.document={createElement:get};
  const form=get('form'),field=key=>get('input:'+key);
  form.elements={namedItem:field};
  let authorized=true;
  const controller=openDriverBilling({driver:{uid:'perfil-a',name:'Chofer de prueba'},current:()=>authorized,mount:{append(){}},call});
  return {get,form,field,controller,authorize:flag=>{authorized=flag;},
    submit:()=>form.onsubmit({preventDefault(){}}),
    fill:values=>{for(const [k,v] of Object.entries(values))field(k).value=v;form.onchange();}};
}
test('Consultar y revisar cambios nunca activa el alquiler. Solo confirmar escribe una vez',async t=>{
  const calls=[];
  const ui=fixture(t,async input=>{
    calls.push(input);
    return {driverUid:'perfil-a',mode:input.mode||'service',version:input.action==='get'?4:5};
  });
  await tick();
  assert.deepEqual(calls,[{action:'get',driverUid:'perfil-a'}]);
  assert.equal(ui.field('mode').value,'service');
  assert.equal(ui.get('.billing-recipient').disabled,true);
  ui.fill(fiscal);
  assert.equal(ui.get('.billing-recipient').disabled,false);
  ui.submit();
  for(const message of [ui.get('dialog').innerHTML,ui.get('effect').textContent]){
    assert.match(message,/mes calendario.*descuenta los gastos.*CUIT del chofer.*50 % del neto positivo.*impuestos incluidos/);
    assert.match(message,/cero o negativo, no se emite factura/);
    assert.doesNotMatch(message,/sin descontar gastos/);
  }
  assert.equal(calls.length,1);
  ui.get('[data-role="back"]').onclick();
  ui.submit();
  const save=ui.get('[data-role="save"]');
  save.onclick();save.onclick();
  await tick();
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],{...fiscal,action:'set',driverUid:'perfil-a',version:4});
  assert.match(ui.get('.billing-status').textContent,/Guardado/);
  ui.controller.close();
});
test('Una respuesta de otro chofer o un backend anterior deja las opciones inhabilitadas',async t=>{
  let count=0;
  const ui=fixture(t,async()=> (++count===1?{driverUid:'otro',version:1,...fiscal}:null));
  await tick();
  assert.equal(ui.form.hidden,true);
  assert.equal(ui.get('[data-role="retry"]').hidden,false);
  await ui.get('[data-role="retry"]').onclick();
  assert.equal(ui.form.hidden,true);
  assert.equal(ui.field('cuit').value,'');
  ui.submit();
  assert.equal(count,2);
  ui.controller.close();
});
test('Al perder autorización se descarta la lectura tardía',async t=>{
  let reply;
  const ui=fixture(t,()=>new Promise(resolve=>{reply=resolve;}));
  ui.authorize(false);
  reply({driverUid:'perfil-a',version:4,...fiscal});
  await tick();
  assert.equal(ui.get('dialog').removed,true);
  assert.equal(ui.field('cuit').value,'');
});
