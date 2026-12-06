'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {renderCashboxStatementPdf} = require('../cashbox-statement-pdf');

const atMs = Date.parse('2026-12-15T19:30:00Z');
const statement = {
  id:'extracto-de-prueba',label:'06/12/2026 al 15/12/2026',startDate:'2026-12-06',endDate:'2026-12-15',
  firstMovementAtMs:atMs,cutoffAtMs:atMs+3600000,scopeNote:'Incluye los servicios con medio de cobro informado.',
  gross:85000.50,expenses:10000,expensesByCategory:{fuel:9000,wash:1000},net:75000.50,
  driverShare:37500.25,expenseReimbursement:10000,totalToDriver:47500.25,payoutStatus:'pending',serviceCount:2,expenseCount:2
};
const trip = {
  id:'test-trip',kind:'service',createdAtMs:atMs,amount:55000.50,destination:'Hotel Saint George',
  distanceKm:19.8,collectionChannel:'qr_card'
};

test('el extracto descargable incluye el resumen y consume los movimientos en orden de lectura',async()=>{
  let batches=0;
  async function* movements(){
    batches++;yield [trip,{...trip,amount:30000,collectionChannel:'cash'}];
    batches++;yield [{kind:'expense',createdAtMs:atMs,amount:9000,category:'fuel'},{kind:'expense',createdAtMs:atMs,amount:1000,category:'wash'}];
  }
  const pdf=await renderCashboxStatementPdf({statement:Object.freeze(statement),driverName:'Chofer de prueba',pages:movements()});
  assert.ok(Buffer.isBuffer(pdf));
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  assert.match(pdf.subarray(-30).toString(),/%%EOF/);
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g)||[]).length,1);
  assert.equal(batches,2);
});

test('el PDF pagina destinos largos y propaga una lectura fallida sin entregar un extracto parcial',async()=>{
  const rows=Array.from({length:75},(_,i)=>({...trip,id:'viaje-'+i,destination:('Alojamiento '+i+' en Puerto Iguazú y alrededores ').repeat(7)}));
  const pdf=await renderCashboxStatementPdf({statement,driverName:'Chofer de prueba',pages:[rows]});
  assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g)||[]).length>2);
  async function* interrupted() {
    yield [trip];
    throw Error('Interrumpido');
  }
  await assert.rejects(renderCashboxStatementPdf({statement,driverName:'Chofer de prueba',pages:interrupted()}),/Interrumpido/);
});
