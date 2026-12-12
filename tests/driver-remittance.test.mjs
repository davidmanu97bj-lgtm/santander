import test from 'node:test';
import assert from 'node:assert/strict';
import {openRemittance,remittanceCents,remittanceProof} from '../driver-remittance.js';

const file=(name='foto.jpg',type='image/jpeg')=>new File(['comprobante'],name,{type});
test('rendición en centavos con separadores argentinos y sin redondeos silenciosos',()=>{
  assert.equal(remittanceCents(''),0);
  assert.equal(remittanceCents('130.000,09'),13000009);
  assert.equal(remittanceCents('0,1'),10);
  assert.equal(remittanceCents('70000'),7000000);
  for(const invalid of ['-1','100,','1,009','7e5','13.00','1.2.000','9007199254740992'])
    assert.equal(remittanceCents(invalid),null);
});

test('valida el tipo, el peso y los archivos sin formato declarado por iOS',async()=>{
  const pdf=file('banco.pdf','application/pdf');
  assert.equal(await remittanceProof(pdf),pdf);
  assert.equal((await remittanceProof(file('banco.PDF',''))).type,'application/pdf');
  await assert.rejects(remittanceProof(file('pago.svg','image/svg+xml')),/foto o un PDF/);
  await assert.rejects(remittanceProof({size:10485761,type:'image/jpeg'}),/10 MB/);
  await assert.rejects(remittanceProof(new File([],'pago.pdf')),/vacío/);
});

function popup(t,submit,toDavid=200000,sampleProof,correction) {
  class Element {
    children=new Map();
    value='';
    classList={toggle(){}};
    attrs=new Map();
    setAttribute(key,value){this.attrs.set(key,value);}
    getAttribute(key){return this.attrs.get(key);}
    setSelectionRange(){}
    scrollIntoView(){}
    focus(){}
    showModal(){this.open=true;}
    close(){this.open=false;this.onclose();}
    remove(){this.removed=true;}
    append(child){this.dialog=child;}
    querySelector(key){
      if(!this.children.has(key))this.children.set(key,new Element());
      return this.children.get(key);
    }
  }
  for(const [key,value] of Object.entries({window:{},document:{createElement:()=>new Element()}})){
    const before=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(before)Object.defineProperty(globalThis,key,before);else delete globalThis[key];});
  }
  const root=new Element();
  let closures=0;
  const handle=openRemittance({root,submit,name:'Gisela',snapshot:{toDavid},sampleProof,correction,onClose:()=>closures++});
  const get=s=>root.dialog.querySelector(s);
  const row=key=>{
    const field=s=>get(`[data-method="${key}"]`).querySelector(s);
    const amount=field('.money-input'),picker=field('[type="file"]');
    return {
      amount,fill:field('[data-fill]').onclick,remove:field('[data-remove]').onclick,
      choose:field('[data-attach]').onclick,
      needsProof:()=>field('[data-attach]').getAttribute('aria-invalid'),
      type(value){amount.value=value;amount.oninput({});},
      attach(proof){picker.files=[proof];return picker.onchange();}
    };
  };
  return {deposit:row('deposit'),transfer:row('transfer'),get,handle,
    send:get('button[type="submit"]'),submit:()=>get('form').onsubmit({preventDefault(){}}),
    closed:()=>closures};
}

test('en la prueba se rinde con un comprobante de ejemplo sin acceder a las fotos',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data),200000,()=>new File(['Ejemplo'],'Comprobante de prueba'));
  assert.equal(ui.get('#cbRemittanceTitle').textContent,'Rendición de prueba');
  ui.deposit.type('150000');
  assert.equal(ui.deposit.needsProof(),'true');
  assert.equal(ui.transfer.amount.value,'50.000');
  assert.equal(ui.transfer.needsProof(),'true');
  ui.deposit.choose();
  assert.equal(ui.deposit.needsProof(),'false');
  assert.ok(ui.send.disabled);
  await ui.submit();
  assert.equal(requests.length,0);
  ui.deposit.remove();
  ui.deposit.fill();
  assert.equal(ui.transfer.amount.value,'0');
  assert.equal(ui.transfer.needsProof(),'false');
  assert.ok(ui.send.disabled);
  ui.deposit.choose();
  assert.equal(ui.send.disabled,false);
  await ui.submit();
  assert.equal(requests[0].depositFile.name,'Comprobante de prueba');
  assert.equal(requests[0].depositCents,20000000);
});

test('divide $200.000 en $150.000 por alias y $50.000 en depósito, con un comprobante por medio',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data));
  const first=file(),second=file('transferencia.pdf','application/pdf');
  assert.equal(ui.deposit.needsProof(),'false');
  assert.equal(ui.transfer.needsProof(),'true');
  assert.equal(ui.transfer.amount.readOnly,true);
  assert.equal(ui.transfer.amount.value,'200.000');
  assert.equal(ui.transfer.fill,undefined);
  ui.deposit.type('50000');
  assert.equal(ui.transfer.amount.value,'150.000');
  assert.equal(ui.deposit.needsProof(),'true');
  assert.equal(ui.transfer.needsProof(),'true');
  assert.equal(ui.send.disabled,true);
  await ui.transfer.attach(second);
  assert.equal(ui.transfer.needsProof(),'false');
  assert.equal(ui.send.disabled,true);
  assert.match(ui.get('[data-status]').textContent,/Adjuntá el comprobante de Depósito/);
  assert.equal(ui.deposit.amount.value,'50.000');
  await ui.submit();
  assert.equal(requests.length,0);
  await ui.deposit.attach(first);
  assert.equal(ui.deposit.needsProof(),'false');
  assert.equal(ui.send.disabled,false);
  ui.transfer.remove();
  assert.equal(ui.transfer.needsProof(),'true');
  assert.equal(ui.send.disabled,true);
  await ui.transfer.attach(second);
  assert.match(ui.send.textContent,/Enviar y cerrar caja/);
  ui.transfer.amount.value='1.000';
  await Promise.all([ui.submit(),ui.submit()]);
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0],{depositCents:5000000,transferCents:15000000,depositFile:first,
    transferFile:second,operationId:requests[0].operationId});
  ui.handle.close();
  assert.equal(ui.closed(),1);
});

test('un solo medio cubre todo, centavos incluidos, sin aceptar excesos ni comprobantes sueltos',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data),7500.09);
  await ui.transfer.attach(file());
  assert.equal(ui.send.disabled,false);
  ui.deposit.type('7500,10');
  assert.equal(ui.send.disabled,true);
  assert.match(ui.get('[data-status]').textContent,/supera el saldo/);
  await ui.submit();
  assert.equal(requests.length,0);
  ui.deposit.type('7500,08');
  assert.equal(ui.transfer.amount.value,'0,01');
  assert.equal(ui.send.disabled,true);
  await ui.submit();
  assert.equal(requests.length,0);
  ui.deposit.fill();
  await ui.deposit.attach(file());
  assert.equal(ui.send.disabled,true);
  ui.deposit.remove();
  ui.deposit.type('0');
  assert.equal(ui.send.disabled,false);
  ui.deposit.amount.value='7500,08';
  await ui.submit();
  assert.equal(requests.length,0);
  assert.equal(ui.send.disabled,true);
  ui.deposit.type('');
  ui.transfer.amount.value='7500,08';
  await ui.submit();
  assert.equal(requests[0].transferCents,750009);
  assert.equal(requests[0].depositFile,null);
  assert.equal(requests[0].depositCents,0);
});

test('una rendición completa conserva su identificador al reintentar y lo renueva al editar',async t=>{
  const ids=[];
  const ui=popup(t,data=>{ids.push(data.operationId);throw Error('Sin conexión');},7500);
  ui.deposit.type('5000');
  await ui.deposit.attach(file());
  assert.equal(ui.transfer.amount.value,'2.500');
  await ui.transfer.attach(file('alias.jpg'));
  await ui.submit();
  assert.equal(ui.get('[data-status]').textContent,'Sin conexión');
  await ui.submit();
  assert.ok(ids[0]);
  assert.equal(ids[0],ids[1]);
  ui.deposit.type('4000');
  assert.equal(ui.transfer.amount.value,'3.500');
  await ui.submit();
  assert.notEqual(ids[2],ids[1]);
  assert.equal(ui.closed(),0);
  ui.handle.close();
});

test('un rechazo permite reemplazar archivos con importes fijos aunque la caja actual esté en cero',async t=>{
  const requests=[];
  const correction={depositCents:5000000,transferCents:15000000,closedAtMs:Date.parse('2026-12-12T12:45:00Z')};
  const ui=popup(t,fields=>requests.push(fields),0,null,correction);
  assert.equal(ui.get('[data-balance]').textContent,'$200.000');
  assert.match(ui.get('[data-caption]').textContent,/Cierre del .*09:45/);
  assert.equal(ui.deposit.amount.readOnly,true);
  assert.equal(ui.transfer.amount.readOnly,true);
  assert.equal(ui.deposit.amount.value,'50.000');
  assert.equal(ui.transfer.amount.value,'150.000');
  assert.equal(ui.deposit.fill,undefined);
  await ui.deposit.attach(file());
  assert.equal(ui.send.disabled,true);
  await ui.submit();
  assert.equal(requests.length,0);
  await ui.transfer.attach(file('alias.pdf','application/pdf'));
  assert.equal(ui.send.textContent,'Reenviar comprobantes');
  ui.transfer.amount.value='100';
  await ui.submit();
  assert.equal(requests[0].transferCents,15000000);
  assert.equal(requests[0].depositCents,5000000);
});

test('un cierre con un solo medio requiere solo su comprobante para corregirlo',async t=>{
  const requests=[];
  const correction={depositCents:0,transferCents:9500,closedAtMs:Date.now()};
  const ui=popup(t,fields=>requests.push(fields),200000,null,correction);
  assert.equal(ui.get('[data-method="deposit"]').hidden,true);
  assert.equal(ui.get('[data-balance]').textContent,'$95');
  assert.equal(ui.transfer.needsProof(),'true');
  await ui.transfer.attach(file());
  assert.equal(ui.send.disabled,false);
  assert.equal(ui.send.textContent,'Reenviar comprobante');
  await ui.submit();
  assert.equal(requests[0].depositFile,null);
  assert.equal(requests[0].transferCents,9500);
});
