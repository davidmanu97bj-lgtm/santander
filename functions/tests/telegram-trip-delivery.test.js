'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const memoryDb=require('./memory-firestore');
const {deliverTripNotification}=require('../telegram-trip-delivery');
const compact=require('../telegram-compact');
const invoice={status:'authorized',environment:'production',number:123,issuer:{pointOfSale:2}};
function setup() {
  const db=memoryDb(),calls=[],ref=db.collection('notifications').doc('billing_a');
  const api=async(method,payload,options)=>{calls.push({method,payload,options});return {message_id:42};};
  let pdfCalls=0;
  const options={db,ref,paymentId:'a',caption:'Chofer: Ana\nSalida: Terminal\nLlegada: Hotel\nValor: $ 105.000',
    photo:'https://example.test/proof.jpg',chatId:'-100',api,now:()=>1000,
    invoicePdf:async()=>{pdfCalls++;return Buffer.from('%PDF-test');}};
  return {db,ref,calls,options,run:changes=>deliverTripNotification({...options,...changes}),get pdfCalls(){return pdfCalls;}};
}
function content(call) {return call.options?.multipart ? JSON.parse(call.payload.get('rich_message')) : call.payload.rich_message;}
test('el PDF está al final del mismo mensaje, con nombre corto; los nombres del chofer son texto literal',()=>{
  const rich=compact.richMessage('💵 Cobro\n👤 <b>Juan & Ana</b>\n\nChofer debe: $ 105.000',{photo:'photo',document:'file'});
  assert.equal(rich.blocks.at(-1).type,'document');assert.equal(rich.blocks.at(-2).type,'photo');
  assert.ok(rich.blocks[0].text.includes('👤 <b>Juan & Ana</b>'));
  assert.equal(compact.invoiceFilename(invoice),'FC-2-123.pdf');
  assert.equal(compact.invoiceFilename({...invoice,environment:'homologation'}),'PRUEBA-FC-2-123.pdf');
});
test('el cobro avisa pendiente y al autorizar ARCA se adjunta el PDF editando el mismo mensaje una sola vez',async()=>{
  const ctx=setup();await ctx.run();
  assert.equal(ctx.calls[0].method,'sendRichMessage');assert.equal(content(ctx.calls[0]).blocks.some(block=>block.type==='photo'),false);assert.match(JSON.stringify(content(ctx.calls[0])),/Factura AFIP: pendiente/);
  // El aviso pendiente de la versión anterior puede conservar un saldo y una foto.
  Object.assign(ctx.db.data.get(ctx.ref.path), {
    captionVersion:1, caption:'Total con caja: $ 105.000', photoUrl:'https://example.test/old.jpg'
  });
  ctx.db.data.set('arca_invoices/a',invoice);
  await ctx.run();await ctx.run();
  assert.equal(ctx.calls.length,2);assert.equal(ctx.pdfCalls,1);
  const call=ctx.calls[1];assert.equal(call.method,'editMessageText');assert.equal(call.payload.get('message_id'),'42');
  assert.equal(call.payload.get('invoice').name,'FC-2-123.pdf');
  assert.equal(content(call).blocks.at(-1).type,'document');
  assert.match(JSON.stringify(content(call)),/105\.000/);
  assert.match(JSON.stringify(content(call)),/Factura AFIP: autorizada/);
  assert.doesNotMatch(JSON.stringify(content(call)),/pendiente|Total con caja|old\.jpg/);
});
test('ARCA autorizada antes del aviso: un solo envío con PDF; no emite ni reemite facturas',async()=>{
  const ctx=setup();ctx.db.data.set('arca_invoices/a',invoice);
  await ctx.run();await ctx.run();assert.equal(ctx.calls.length,1);assert.equal(ctx.calls[0].method,'sendRichMessage');
  assert.equal(content(ctx.calls[0]).blocks.at(-1).type,'document');assert.deepEqual(ctx.db.data.get('arca_invoices/a'),invoice);
});
test('eventos concurrentes conservan un aviso y la autorización reintenta al liberarse el envío',async()=>{
  const ctx=setup();let release,started;
  const startedPromise=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve);
  const first=ctx.run({api:async(...args)=>{started();await gate;return ctx.options.api(...args);}});
  await startedPromise;ctx.db.data.set('arca_invoices/a',invoice);
  await assert.rejects(ctx.run(),/TELEGRAM_NOTIFICATION_BUSY/);
  release();await first;await ctx.run();
  assert.equal(ctx.calls.length,2);assert.equal(ctx.calls[1].method,'editMessageText');
});
test('fallo al generar PDF conserva el aviso y el reintento añade el adjunto sin otro mensaje',async()=>{
  const ctx=setup();ctx.db.data.set('arca_invoices/a',invoice);
  await assert.rejects(ctx.run({invoicePdf:async()=>{throw Error('PDF failed');}}),/PDF failed/);
  assert.equal(ctx.db.data.get(ctx.ref.path).telegramMessageId,42);
  await ctx.run();assert.equal(ctx.calls.length,2);assert.equal(ctx.calls[1].method,'editMessageText');
  assert.equal(ctx.db.data.get(ctx.ref.path).invoiceAttached,true);
});
test('los fallos de red no generan un segundo envío inmediato',async()=>{
  const other=setup();let failures=0;
  await assert.rejects(other.run({api:async()=>{failures++;throw Error('network');}}),/network/);
  assert.equal(failures,1);assert.equal(other.db.data.get(other.ref.path).status,'error');
});
test('comprobantes sin autorización y homologación no se presentan como facturas de producción',async()=>{
  for(const row of [{...invoice,status:'review'},{...invoice,status:'rejected'},{...invoice,environment:'homologation'}]) {
    const ctx=setup();ctx.db.data.set('arca_invoices/a',row);await ctx.run();
    assert.equal(ctx.pdfCalls,0);assert.equal(content(ctx.calls[0]).blocks.some(block=>block.type==='document'),false);
  }
  const ctx=setup();ctx.db.data.set(ctx.ref.path,{status:'sent',telegramMessageId:7});
  ctx.db.data.set('arca_invoices/a',invoice);await ctx.run();assert.equal(ctx.calls.length,0);
  ctx.db.data.set(ctx.ref.path,{status:'processing',updatedAtMs:900});
  await assert.rejects(ctx.run(),/TELEGRAM_NOTIFICATION_BUSY/);assert.equal(ctx.calls.length,0);
});
