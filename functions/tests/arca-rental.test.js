'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {inflateSync}=require('node:zlib');
const {enqueueRentalInvoice,rentalReadiness,rentalIssuerReadiness,processInvoice,seriesKey}=require('../arca-worker');
const {RENTAL_SOURCE,rentalInvoice}=require('../arca-rental');
const {rentalSettlement}=require('../rental-settlement');
const {DOMESTIC_EXEMPT_POLICY}=require('../arca-policy');
const {buildInvoice}=require('../arca-invoice');
const {tags}=require('../arca-client');
const {invoicePdf,qrUrl}=require('../arca-pdf');
const NOW=Date.parse('2027-01-01T03:05:00Z'), uid='driver-test', id='rental_202612_driver_test';
const config={enabled:true,environment:'homologation',regime:'general',invoiceType:6,invoiceAEnabled:true,
  approvedDriverUids:[uid],taxPolicy:DOMESTIC_EXEMPT_POLICY,domesticTaxiExemptionVerified:true,exclusivePointOfSale:true,
  pointEmissionType:'CAE - Ri Iva',pointOfSale:3,cuit:'20123456786',legalName:'EMISOR DE PRUEBA',
  address:'Domicilio de prueba',grossIncomeId:'Dato de prueba',activityStart:'2024-01-01',activeFrom:'2026-01-01T00:00:00-03:00'};
const customer={name:'CHOFER DE PRUEBA',documentType:'CUIT',documentNumber:'20-98765432-6',address:'Domicilio fiscal de prueba',vatCondition:'monotributo'};
const rental={driverUid:uid,month:'2026-12',startDate:'2026-12-05',endDate:'2026-12-31',grossCents:24200000,amountCents:12100000,customer,createdAt:{toMillis:()=>NOW}};
function netRental(expenseCents=120000000) {
  const grossCents=400000000;
  return {...rental,grossCents,...rentalSettlement(grossCents,expenseCents)};
}
const jobPath='arca_invoices/'+id, sourcePath=RENTAL_SOURCE+'/'+id;
function memoryDb(source=rental) {
  const data=new Map([[sourcePath,source]]);
  const ref=(c,key)=>({id:key,path:c+'/'+key});
  let last=Promise.resolve();
  const runTransaction=fn=>{
    const result=last.then(()=>fn({
      get:async r=>({exists:data.has(r.path),data:()=>data.get(r.path)}),
      create:(r,d)=>{assert.ok(!data.has(r.path));data.set(r.path,d);},
      set:(r,d)=>data.set(r.path,d),update:(r,d)=>data.set(r.path,{...data.get(r.path),...d})
    }));
    last=result.catch(()=>{});return result;
  };
  return {data,collection:c=>({doc:key=>ref(c,key)}),runTransaction};
}
function api(lost=false) {
  let calls=0,record;
  return {
    get sends(){return calls;},
    points:async()=>[{Nro:3,Bloqueado:'N',FchBaja:'NULL',EmisionTipo:'CAE - Ri Iva'}],
    last:async()=>8,
    consult:async()=>record,
    authorize:async(p,d,t)=>{
      calls++;
      record={...d,Resultado:'A',EmisionTipo:'CAE',PtoVta:p,CbteTipo:t,CodAutorizacion:'12345678901234',FchVto:'20270111'};
      if (lost) throw new Error('Respuesta no recibida');
      return {header:{Resultado:'A',PtoVta:p,CbteTipo:t,CantReg:1},
        detail:{Resultado:'A',CbteDesde:d.CbteDesde,CbteHasta:d.CbteHasta,CAE:'12345678901234',CAEFchVto:'20270111'}};
    }
  };
}
function pdfText(pdf) {
  const parts=[];
  for(const match of pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)){
    let text;try{text=inflateSync(Buffer.from(match[1],'latin1')).toString('latin1');}catch{continue;}
    for(const hex of text.matchAll(/<([0-9a-f]+)>/gi))parts.push(Buffer.from(hex[1],'hex').toString('latin1'));
  }
  return parts.join('');
}
test('alquiler gravado con IVA incluido, período local y tipo según receptor',()=>{
  assert.deepEqual(rentalIssuerReadiness(config,uid,NOW),{ready:true,issues:[]});
  assert.deepEqual(rentalReadiness(config,uid,customer,NOW),{ready:true,issues:[]});
  for (const [vatCondition,type,vat] of [['monotributo',1,6],['registered',1,1],['exempt',6,4]]) {
    const job=rentalInvoice({...rental,customer:{...customer,vatCondition}},config,NOW,true);
    assert.deepEqual(job.issues,[]);
    assert.equal(job.invoiceType,type);
    const d=job.detail;
    assert.equal(d.CondicionIVAReceptorId,vat);
    assert.equal(d.DocTipo,80);assert.equal(d.DocNro,'20987654326');
    assert.equal(d.ImpNeto,100000);assert.equal(d.ImpTotal,121000);
    assert.equal(d.ImpIVA,21000);assert.equal(d.ImpOpEx,0);
    assert.equal(d.FchServDesde,'20261205');assert.equal(d.FchServHasta,'20261231');assert.equal(d.CbteFch,'20270101');
    assert.ok(tags(d).includes('<Iva><AlicIva><Id>5</Id><BaseImp>100000</BaseImp><Importe>21000</Importe></AlicIva></Iva>'));
    assert.equal(buildInvoice({...rental,invoiceRequest:{version:'rental'}},config),null);
  }
  const d=rentalInvoice({...rental,grossCents:20003,amountCents:10002},config,NOW,true).detail;
  assert.equal(d.ImpTotal,100.02);
  assert.equal(Math.round(d.ImpNeto*100)+Math.round(d.ImpIVA*100),10002);
});
test('no factura sin activación, CUIT, domicilio, autorización de A o régimen adecuado',()=>{
  for (const change of [{enabled:false},{regime:'iva_exento'},{regime:'monotributo'},{approvedDriverUids:[]},
    {pointOfSale:0},{activeFrom:'2027-02-01T00:00:00Z'},{environment:'production'},{invoiceAEnabled:false}]) {
    assert.equal(rentalReadiness({...config,...change},uid,customer,NOW).ready,false);
  }
  for (const change of [{documentNumber:'20123456786'},{documentNumber:'00000000000'},{documentNumber:'20987654321'},
    {vatCondition:'consumer'},{name:''},{address:''}]) assert.equal(rentalReadiness(config,uid,{...customer,...change},NOW).ready,false);
  assert.equal(rentalReadiness(config,uid,null,NOW).ready,false);
  for(const change of [{amountCents:12100001},{grossCents:0},{endDate:'2027-01-01'},{isSimulated:true},{deleted:true}])
    assert.throws(()=>rentalInvoice({...rental,...change},config,NOW,true));
  assert.throws(()=>rentalInvoice(rental,config,Date.parse('2027-01-01T02:59:00Z'),true));
  assert.ok(rentalInvoice(rental,config,NOW+12*86400000,true).issues.includes('rental_period_requires_review'));
});
test('una sola factura por cierre, sin segundo ingreso y con PDF y QR de alquiler',async()=>{
  const db=memoryDb(), client=api();
  const create=()=>enqueueRentalInvoice(db,id,config,NOW);
  const list=await Promise.all([create(),create()]);
  assert.deepEqual(list,[{status:'queued'},{status:'queued'}]);assert.equal(db.data.size,2);
  assert.equal(db.data.has('billing_records/'+id),false);
  const run=()=>processInvoice({db,id,config,client,now:()=>NOW});
  await run();await run();
  assert.equal(client.sends,1);
  assert.deepEqual(await create(),{status:'authorized'});
  const job=db.data.get(jobPath);
  const qr=JSON.parse(Buffer.from(new URL(qrUrl(job)).searchParams.get('p'),'base64'));
  assert.equal(qr.tipoCmp,1);assert.equal(qr.importe,121000);assert.equal(qr.nroDocRec,20987654326);
  const text=pdfText(await invoicePdf(job));
  assert.match(text,/ALQUILER/);assert.match(text,/IVA 21 %/);assert.match(text,/27.618/);
  assert.match(text,/121.000,00/);assert.doesNotMatch(text,/Traslado|Importe exento|Efectivo|Digital/);
});
test('alquiler mensual sobre el neto con gastos confirmados, IVA incluido, PDF y QR',async()=>{
  const db=memoryDb(netRental()),client=api(true);
  assert.deepEqual(await enqueueRentalInvoice(db,id,config,NOW),{status:'queued'});
  const job=db.data.get(jobPath);
  assert.equal(job.calculationVersion,'monthly_net_half_v1');
  assert.equal(job.grossCents,400000000);
  assert.equal(job.expenseCents,120000000);
  assert.equal(job.netCents,280000000);
  assert.equal(job.detail.ImpTotal,1400000);
  assert.equal(job.detail.ImpNeto,1157024.79);
  assert.equal(job.detail.ImpIVA,242975.21);
  assert.deepEqual(job.detail.Iva.AlicIva,{Id:5,BaseImp:1157024.79,Importe:242975.21});
  const run=()=>processInvoice({db,id,config,client,now:()=>NOW});
  await run();
  assert.equal(db.data.get(jobPath).status,'uncertain');
  await run();
  const authorized=db.data.get(jobPath);
  assert.equal(authorized.status,'authorized');
  assert.equal(client.sends,1);
  assert.deepEqual(await enqueueRentalInvoice(db,id,config,NOW),{status:'authorized'});
  assert.equal(db.data.has('billing_records/'+id),false);
  const qr=JSON.parse(Buffer.from(new URL(qrUrl(authorized)).searchParams.get('p'),'base64'));
  assert.equal(qr.tipoCmp,1);
  assert.equal(qr.importe,1400000);
  const text=pdfText(await invoicePdf(authorized));
  assert.match(text,/50 % del resultado mensual positivo\s*después de gastos/);
  assert.match(text,/1\.157\.024,79/);
  assert.match(text,/IVA 21 % ARS 242\.975,21/);
  assert.match(text,/TOTAL ARS 1\.400\.000,00/);
  assert.doesNotMatch(text,/bruta|2\.000\.000,00/);
});
test('un centavo de diferencia en gastos invalida la autorización aunque el canon redondeado coincida',async()=>{
  const original=netRental(),changed=netRental(original.expenseCents+1);
  assert.equal(changed.amountCents,original.amountCents);
  const db=memoryDb(original),client=api();
  await enqueueRentalInvoice(db,id,config,NOW);
  const job=db.data.get(jobPath);
  const revised=rentalInvoice(changed,config,NOW,true);
  assert.deepEqual(revised.detail,job.detail);
  assert.notEqual(revised.sourceHash,job.sourceHash);
  db.data.set(sourcePath,changed);
  await processInvoice({db,id,config,client,now:()=>NOW});
  assert.equal(client.sends,0);
  assert.equal(db.data.has('arca_series/'+seriesKey(config,1)),false);
});
test('no se encolan facturas sin saldo positivo o con cálculos incompatibles con la base neta',async()=>{
  const source=netRental();
  for (const invalid of [netRental(400000000),netRental(400000001),
    {...source,amountCents:source.grossCents/2},{...source,netCents:source.netCents+1},
    {...source,calculationVersion:'desconocida'},{...source,expenseCents:undefined},
    {...source,expenseCents:-1},{...source,expenseCents:0.5},{...rental,expenseCents:0}]) {
    const db=memoryDb(invalid);
    await assert.rejects(enqueueRentalInvoice(db,id,config,NOW),/ARCA_RENTAL_AMOUNT_INVALID/);
    assert.equal(db.data.has(jobPath),false);
  }
});
test('el alquiler histórico sin versión mantiene el importe, la descripción y la huella original',()=>{
  const job=rentalInvoice(rental,config,NOW,true);
  assert.equal(job.detail.ImpTotal,121000);
  assert.equal(job.description,'Alquiler de vehículo sin chofer. Período 2026-12. Canon variable del 50 % de la recaudación bruta mensual.');
  assert.equal(job.sourceHash,'b1fdad5b2f1a05c6c01ecb7ca506653230d735f25adaf7d35c8436f2ff0b193a');
  for (const key of ['calculationVersion','expenseCents','netCents']) assert.equal(Object.hasOwn(job,key),false);
});
test('respuesta ambigua conserva número, consulta el CAE y no repite la emisión',async()=>{
  const db=memoryDb(),client=api(true);
  await enqueueRentalInvoice(db,id,config,NOW);
  const run=()=>processInvoice({db,id,config,client,now:()=>NOW});
  await run();assert.equal(db.data.get(jobPath).status,'uncertain');
  assert.equal(db.data.get('arca_series/'+seriesKey(config,1)).activeId,id);
  await run();assert.equal(db.data.get(jobPath).status,'authorized');assert.equal(client.sends,1);
});
test('el worker contrasta el origen fiscal y la factura congelada antes de llamar a ARCA',async()=>{
  for (const mutate of [
    db=>db.data.delete(sourcePath),
    db=>db.data.set(sourcePath,{...rental,customer:{...customer,address:'Dato cambiado'}}),
    db=>db.data.get(jobPath).detail.ImpTotal++,
    db=>db.data.get(jobPath).detail.Iva.AlicIva.Id=4,
    db=>db.data.get(jobPath).customer.name='Otro',
    db=>db.data.get(jobPath).taxPolicy=DOMESTIC_EXEMPT_POLICY]) {
    const db=memoryDb(),client=api();
    await enqueueRentalInvoice(db,id,config,NOW);mutate(db);
    await processInvoice({db,id,config,client,now:()=>NOW});assert.equal(client.sends,0);
  }
});
