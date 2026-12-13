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
  assert.equal((await remittanceProof(file('IMG_1234.JPG','image/jpg'))).type,'image/jpeg');
  assert.equal((await remittanceProof(file('captura.webp','application/octet-stream'))).type,'image/webp');
  await assert.rejects(remittanceProof(file('pago.svg','image/svg+xml')),/foto o un PDF/);
  await assert.rejects(remittanceProof({size:10485761,type:'image/jpeg'}),/10 MB/);
  await assert.rejects(remittanceProof(new File([],'pago.pdf')),/vacío/);
});

function browserGlobals(t,values) {
  for(const [key,value] of Object.entries(values)){
    const before=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(before)Object.defineProperty(globalThis,key,before);else delete globalThis[key];});
  }
}

test('convierte la foto HEIC a JPEG y permite elegir otra imagen o PDF si el navegador no la decodifica',async t=>{
  class Photo {
    naturalWidth=3024;
    naturalHeight=4032;
    async decode(){}
  }
  const canvas={
    getContext:()=>({drawImage(){}}),
    toBlob(done,type){done(new Blob(['imagen'],{type}));}
  };
  browserGlobals(t,{Image:Photo,document:{createElement:()=>canvas}});
  const converted=await remittanceProof(file('IMG_1010.HEIC',''));
  assert.equal(converted.name,'IMG_1010.jpg');
  assert.equal(converted.type,'image/jpeg');
  assert.ok(converted.size>0);
  Photo.prototype.decode=async()=>{throw Error('Formato no disponible');};
  await assert.rejects(remittanceProof(file('IMG_1011.heif','image/heif')),/captura.+PDF/);
});

function popup(t,submit,toDavid=200000,sampleProof,correction) {
  class Element {
    children=new Map();
    value='';
    hidden=false;
    clicks=0;
    click(){
      assert.ok(!this.hidden && !this.disabled,'El control debe estar visible y habilitado');
      this.clicks++;
      this.onclick?.();
    }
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
  browserGlobals(t,{window:{},document:{createElement:()=>new Element()}});
  const root=new Element();
  let closures=0;
  const handle=openRemittance({root,submit,name:'Gisela',snapshot:{toDavid},sampleProof,correction,onClose:()=>closures++});
  const get=s=>root.dialog.querySelector(s);
  const row=key=>{
    const section=get(`[data-method="${key}"]`),field=s=>section.querySelector(s);
    const amount=field('.money-input');
    const picker=source=>field(`[data-picker="${source}"]`);
    return {
      section,picker,entry:field('[data-amount]'),proof:field('.remit-proof'),receipt:field('[data-receipt]'),
      amount,fill:field('[data-fill]').onclick,
      remove(){assert.ok(!section.hidden && !this.proof.hidden && !this.receipt.hidden);field('[data-remove]').click();},
      choose(){field('[data-attach]').click();},
      change(){assert.ok(!section.hidden && !this.proof.hidden && !this.receipt.hidden);field('[data-change]').click();},
      open(source){assert.ok(!section.hidden && !this.proof.hidden);field(`[data-source="${source}"]`).click();},
      type(value){
        assert.ok(!section.hidden && !this.entry.hidden && !amount.disabled && !amount.readOnly);
        amount.value=value;
        amount.oninput({});
      },
      attach(proof,source=proof?.type==='application/pdf'?'pdf':'gallery'){
        const input=picker(source);
        assert.ok(!section.hidden && !field('[data-sources]').hidden && !input.disabled);
        this.open(source);
        input.files=proof?[proof]:[];
        input.value=proof?.name||'';
        return input.onchange();
      }
    };
  };
  return {deposit:row('deposit'),transfer:row('transfer'),get,handle,html:root.dialog.innerHTML,
    aliasOnly:()=>get('[data-alias-only]').click(),back:()=>get('[data-back]').click(),
    escape(){
      let prevented=false;
      root.dialog.oncancel({preventDefault(){prevented=true;}});
      if(!prevented)root.dialog.close();
    },
    next:()=>get('[data-next]').click(),review:get('[data-review]'),
    send:get('button[type="submit"]'),submit:()=>get('form').onsubmit({preventDefault(){}}),
    closed:()=>closures};
}

// A hidden step must not be able to submit a payment, even via the keyboard.
function checkStep(ui,expected){
  const depositVisible=!ui.deposit.section.hidden;
  assert.deepEqual({
    deposit:depositVisible && !ui.deposit.proof.hidden,
    amount:depositVisible && !ui.deposit.entry.hidden,
    transfer:!ui.transfer.section.hidden,
    review:!ui.review.hidden
  },{deposit:expected==='deposit',amount:expected==='amount',transfer:expected==='transfer',review:expected==='review'});
  assert.ok(ui.get('[data-step]').textContent);
  assert.equal(ui.send.hidden,expected!=='review');
  assert.equal(ui.send.disabled,expected!=='review');
  assert.equal(ui.get('[data-back]').hidden,expected==='deposit');
}

function checkReview(ui,deposit,transfer,total){
  checkStep(ui,'review');
  assert.match(ui.send.textContent,/Confirmar y cerrar caja/);
  assert.equal(ui.get('[data-review-deposit]').hidden,deposit==='$0');
  assert.equal(ui.get('[data-review-transfer]').hidden,transfer==='$0');
  assert.equal(ui.get('[data-summary-deposit]').textContent,deposit);
  assert.equal(ui.get('[data-summary-transfer]').textContent,transfer);
  assert.equal(ui.get('[data-summary-total]').textContent,total);
}

test('en la práctica se adjunta primero el comprobante de ejemplo sin abrir fotos',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data),200000,()=>new File(['Ejemplo'],'Comprobante de prueba'));
  assert.equal(ui.get('#cbRemittanceTitle').textContent,'Rendición de prueba');
  assert.ok(ui.deposit.entry.hidden);
  assert.ok(ui.transfer.section.hidden);
  await ui.deposit.choose();
  assert.equal(ui.deposit.entry.hidden,false);
  assert.ok(ui.transfer.section.hidden);
  ui.deposit.type('150000');
  checkStep(ui,'amount');
  ui.next();
  checkStep(ui,'transfer');
  assert.equal(ui.transfer.amount.value,'50.000');
  assert.ok(ui.send.disabled);
  await ui.submit();
  assert.equal(requests.length,0);
  ui.back();
  ui.back();
  ui.deposit.remove();
  assert.ok(ui.deposit.entry.hidden);
  assert.ok(ui.transfer.section.hidden);
  assert.ok(ui.send.disabled);
  await ui.deposit.choose();
  ui.deposit.fill();
  checkStep(ui,'amount');
  ui.next();
  checkReview(ui,'$200.000','$0','$200.000');
  await ui.submit();
  assert.equal(requests[0].depositFile.name,'Comprobante de prueba');
  assert.equal(requests[0].depositCents,20000000);
});

test('ambos comprobantes ofrecen cámara trasera, galería sin captura y selector de PDF',async t=>{
  const ui=popup(t,()=>assert.fail('No se debe enviar'));
  const inputs=ui.html.match(/<input\b[^>]*>/g);
  for(const source of ['camera','gallery','pdf']){
    const fields=inputs.filter(tag=>tag.includes(`data-picker="${source}"`));
    assert.equal(fields.length,2);
    for(const tag of fields){
      assert.match(tag,/type="file"/);
      if(source==='camera')assert.match(tag,/capture="environment"/);
      else assert.doesNotMatch(tag,/\bcapture\b/);
      if(source==='pdf')assert.match(tag,/accept="[^"]*application\/pdf/);
      else assert.match(tag,/accept="[^"]*image\//);
    }
  }
  for(const row of [ui.deposit,ui.transfer]){
    for(const source of ['camera','gallery','pdf']){
      row.open(source);
      assert.equal(row.picker(source).clicks,1);
    }
    if(row===ui.deposit){
      await row.attach(file(),'camera');
      assert.equal(row.picker('camera').value,'');
      row.type('50000');
      ui.next();
    }
  }
});

test('el pago combinado muestra un paso por vez y solo permite cerrar después del resumen',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data));
  const first=file(),second=file('transferencia.pdf','application/pdf');
  checkStep(ui,'deposit');
  await ui.submit();
  await ui.deposit.attach(file('pago.svg','image/svg+xml'));
  checkStep(ui,'deposit');
  await ui.deposit.attach(first,'camera');
  checkStep(ui,'amount');
  ui.deposit.type('130000');
  assert.equal(ui.deposit.amount.value,'130.000');
  checkStep(ui,'amount');
  await ui.submit();
  assert.equal(requests.length,0);
  ui.next();
  checkStep(ui,'transfer');
  assert.equal(ui.transfer.amount.readOnly,true);
  assert.equal(ui.transfer.fill,undefined);
  assert.equal(ui.transfer.amount.value,'70.000');
  assert.ok(ui.transfer.receipt.hidden);
  await ui.submit();
  assert.equal(requests.length,0);
  await ui.transfer.attach(second);
  checkReview(ui,'$130.000','$70.000','$200.000');
  assert.equal(requests.length,0);
  ui.back();
  checkStep(ui,'transfer');
  assert.equal(ui.transfer.receipt.hidden,false);
  ui.transfer.remove();
  assert.ok(ui.transfer.receipt.hidden);
  assert.ok(ui.send.disabled);
  await ui.transfer.attach(second);
  checkReview(ui,'$130.000','$70.000','$200.000');
  ui.transfer.amount.value='1.000';
  await Promise.all([ui.submit(),ui.submit()]);
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0],{depositCents:13000000,transferCents:7000000,depositFile:first,
    transferFile:second,operationId:requests[0].operationId});
  ui.handle.close();
  assert.equal(ui.closed(),1);
});

test('Enter avanza sin enviar y Escape retrocede sin cerrar ni perder el importe',async t=>{
  const ui=popup(t,()=>assert.fail('No se debe enviar al usar el teclado'));
  await ui.deposit.attach(file());
  ui.deposit.type('130000');
  let prevented=false;
  ui.deposit.amount.onkeydown({key:'Enter',preventDefault(){prevented=true;}});
  assert.ok(prevented);
  checkStep(ui,'transfer');
  await ui.transfer.attach(file('alias.png','image/png'));
  checkStep(ui,'review');
  ui.escape();
  checkStep(ui,'transfer');
  assert.equal(ui.transfer.receipt.hidden,false);
  ui.escape();
  checkStep(ui,'amount');
  assert.equal(ui.deposit.amount.value,'130.000');
  ui.escape();
  checkStep(ui,'deposit');
  assert.equal(ui.closed(),0);
  ui.escape();
  assert.equal(ui.closed(),1);
});

test('no muestra transferencia con importes inválidos ni cuando el depósito cubre el total',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data),7500.09);
  const deposit=file();
  await ui.deposit.attach(deposit);
  for(const amount of ['','0','0,00','-25','1,001','250,','7500,10']){
    ui.deposit.type(amount);
    assert.ok(ui.transfer.section.hidden,amount);
    assert.ok(ui.send.disabled,amount);
    assert.ok(ui.get('[data-next]').hidden || ui.get('[data-next]').disabled,amount);
    await ui.submit();
  }
  assert.equal(requests.length,0);
  ui.deposit.type('7500,08');
  checkStep(ui,'amount');
  ui.next();
  checkStep(ui,'transfer');
  assert.equal(ui.transfer.amount.value,'0,01');
  assert.equal(ui.send.disabled,true);
  await ui.submit();
  assert.equal(requests.length,0);
  await ui.transfer.attach(file('alias.jpg'));
  checkReview(ui,'$7.500,08','$0,01','$7.500,09');
  ui.back();
  ui.back();
  checkStep(ui,'amount');
  ui.deposit.fill();
  ui.next();
  checkReview(ui,'$7.500,09','$0','$7.500,09');
  ui.back();
  checkStep(ui,'amount');
  ui.next();
  checkStep(ui,'review');
  await ui.submit();
  assert.equal(requests[0].depositFile,deposit);
  assert.equal(requests[0].depositCents,750009);
  assert.equal(requests[0].transferCents,0);
  assert.equal(requests[0].transferFile,null);
});

test('transferir todo exige elegir alias y adjuntar solo el comprobante de la transferencia',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data),7500.09);
  ui.aliasOnly();
  assert.ok(ui.deposit.section.hidden);
  assert.equal(ui.transfer.section.hidden,false);
  assert.equal(ui.transfer.amount.value,'7.500,09');
  assert.ok(ui.send.disabled);
  await ui.submit();
  assert.equal(requests.length,0);
  await ui.transfer.attach(file());
  checkReview(ui,'$0','$7.500,09','$7.500,09');
  ui.back();
  checkStep(ui,'transfer');
  ui.transfer.remove();
  ui.back();
  checkStep(ui,'deposit');
  assert.equal(ui.deposit.section.hidden,false);
  assert.ok(ui.deposit.entry.hidden);
  assert.ok(ui.transfer.section.hidden);
  ui.aliasOnly();
  assert.ok(ui.send.disabled);
  const proof=file('transferencia.png','image/png');
  await ui.transfer.attach(proof);
  ui.transfer.amount.value='7500,08';
  await ui.submit();
  assert.equal(requests[0].transferCents,750009);
  assert.equal(requests[0].transferFile,proof);
  assert.equal(requests[0].depositFile,null);
  assert.equal(requests[0].depositCents,0);
});

test('un archivo rechazado al iniciar el depósito no bloquea la alternativa de transferir todo',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data));
  await ui.deposit.attach(file('archivo.svg','image/svg+xml'));
  assert.ok(ui.deposit.entry.hidden);
  ui.aliasOnly();
  const proof=file('alias.pdf','application/pdf');
  await ui.transfer.attach(proof);
  assert.equal(ui.send.disabled,false);
  await ui.submit();
  assert.equal(requests[0].transferFile,proof);
  assert.equal(requests[0].depositFile,null);
  assert.equal(requests[0].transferCents,20000000);
});

test('cancelar o seleccionar un archivo inválido al cambiar la foto conserva los dos comprobantes',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data));
  const first=file(),second=file('alias.jpg');
  await ui.deposit.attach(first);
  ui.deposit.type('130000');
  ui.next();
  await ui.transfer.attach(second);
  ui.back();
  ui.back();
  ui.back();
  checkStep(ui,'deposit');
  ui.deposit.change();
  await ui.deposit.attach(null);
  assert.equal(ui.deposit.receipt.hidden,false);
  assert.equal(ui.transfer.receipt.hidden,false);
  await ui.deposit.attach(file('otro.svg','image/svg+xml'));
  assert.equal(ui.deposit.receipt.hidden,false);
  assert.equal(ui.transfer.receipt.hidden,false);
  assert.equal(ui.deposit.amount.value,'130.000');
  assert.equal(ui.transfer.amount.value,'70.000');
  assert.ok(ui.send.disabled);
  await ui.submit();
  assert.equal(requests.length,0);
  ui.deposit.change(); // Cancelar el reemplazo y conservar la foto original.
  ui.next();
  checkStep(ui,'amount');
  assert.equal(ui.deposit.amount.value,'130.000');
  ui.next();
  checkStep(ui,'transfer');
  assert.equal(ui.transfer.receipt.hidden,false);
  ui.next();
  checkReview(ui,'$130.000','$70.000','$200.000');
  await ui.submit();
  assert.equal(requests[0].depositFile,first);
  assert.equal(requests[0].transferFile,second);
});

test('reemplazar o quitar el depósito descarta su importe y la prueba del saldo anterior',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data));
  await ui.deposit.attach(file());
  ui.deposit.type('130000');
  ui.next();
  await ui.transfer.attach(file('alias.jpg'));
  ui.back();
  ui.back();
  ui.back();
  checkStep(ui,'deposit');
  ui.deposit.change();
  await ui.deposit.attach(file('nuevo.jpg'),'camera');
  assert.equal(ui.deposit.entry.hidden,false);
  assert.equal(ui.deposit.amount.value,'');
  assert.ok(ui.transfer.section.hidden);
  assert.ok(ui.send.disabled);
  ui.deposit.type('130000');
  ui.next();
  assert.ok(ui.transfer.receipt.hidden);
  assert.ok(ui.send.disabled);
  await ui.transfer.attach(file('alias-nuevo.jpg'));
  ui.back();
  ui.back();
  ui.back();
  ui.deposit.remove();
  assert.ok(ui.deposit.entry.hidden);
  assert.equal(ui.deposit.amount.value,'');
  assert.ok(ui.transfer.section.hidden);
  assert.ok(ui.send.disabled);
  await ui.submit();
  assert.equal(requests.length,0);
});

test('volver durante la preparación cancela el archivo incluso si el saldo no cambia',async t=>{
  const ui=popup(t,()=>assert.fail('No se debe enviar'));
  await ui.deposit.attach(file());
  ui.deposit.type('130000');
  ui.next();
  const pending=ui.transfer.attach(file('pendiente.jpg'));
  ui.back();
  await pending;
  checkStep(ui,'amount');
  assert.equal(ui.deposit.amount.value,'130.000');
  ui.next();
  checkStep(ui,'transfer');
  assert.ok(ui.transfer.receipt.hidden);
  assert.ok(ui.get('[data-next]').hidden || ui.get('[data-next]').disabled);
  await ui.submit();
});

test('al editar el depósito no se acepta una foto todavía en preparación para el saldo anterior',async t=>{
  const requests=[];
  const ui=popup(t,data=>requests.push(data));
  await ui.deposit.attach(file());
  ui.deposit.type('130000');
  ui.next();
  const pending=ui.transfer.attach(file('alias-70000.jpg'));
  ui.back();
  checkStep(ui,'amount');
  ui.deposit.type('140000');
  ui.next();
  await pending;
  checkStep(ui,'transfer');
  assert.equal(ui.transfer.amount.value,'60.000');
  assert.ok(ui.transfer.receipt.hidden);
  assert.ok(ui.send.disabled);
  await ui.submit();
  assert.equal(requests.length,0);
  const proof=file('alias-60000.jpg');
  await ui.transfer.attach(proof);
  await ui.submit();
  assert.equal(requests[0].transferFile,proof);
  assert.equal(requests[0].transferCents,6000000);
});

test('una rendición completa conserva su identificador al reintentar y lo renueva al editar',async t=>{
  const ids=[];
  const ui=popup(t,data=>{ids.push(data.operationId);throw Error('Sin conexión');},7500);
  await ui.deposit.attach(file());
  ui.deposit.type('5000');
  ui.next();
  assert.equal(ui.transfer.amount.value,'2.500');
  await ui.transfer.attach(file('alias.jpg'));
  await ui.submit();
  assert.equal(ui.get('[data-status]').textContent,'Sin conexión');
  ui.back();
  ui.next();
  await ui.submit();
  assert.ok(ids[0]);
  assert.equal(ids[0],ids[1]);
  ui.back();
  ui.back();
  ui.deposit.type('4000');
  ui.next();
  assert.equal(ui.transfer.amount.value,'3.500');
  assert.ok(ui.transfer.receipt.hidden);
  assert.ok(ui.send.disabled);
  await ui.submit();
  assert.equal(ids.length,2);
  await ui.transfer.attach(file('alias-actualizado.jpg'));
  await ui.submit();
  assert.ok(ids[2]);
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
  assert.equal(ui.transfer.section.hidden,false);
  assert.ok(ui.send.disabled);
  await ui.transfer.attach(file());
  assert.equal(ui.send.disabled,false);
  assert.equal(ui.send.textContent,'Reenviar comprobante');
  await ui.submit();
  assert.equal(requests[0].depositFile,null);
  assert.equal(requests[0].transferCents,9500);
});
