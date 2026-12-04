'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {buildMonthlyReport,monthlyPdf,loadMonthlyReport}=require('../monthly-report');
const memory=require('./memory-firestore');
const now=Date.parse('2026-10-02T12:00:00Z'),date=Date.parse('2026-09-20T12:00:00Z');
const charge=(id,method,value)=>({id,driverUid:'javier',type:method==='cash'?'billing':'payment',method,amount:value,status:'completed',createdAtMs:date,invoiceRequest:{serviceDate:'2026-09-20',origin:'Aeropuerto',destination:'Hotel'}});
test('40% bruto: gastos, deudas, caja y cierres no cambian la base; contrapartidas no duplican el pago',()=>{
  const report=buildMonthlyReport({uid:'javier',month:'2026-09',now,input:{cobros:[charge('cash','cash',600000),charge('digital','digital',400000),{id:'adjustment',amount:100000,type:'settlement_adjustment',createdAtMs:date,closureId:'closure'}],gastos:[{id:'expense',amount:200000,createdAtMs:date}],deudas:[{id:'debt',amount:50000,createdAtMs:date}],cierres:[{id:'closure',status:'completed',settlementAmount:100000,paymentDirection:'explora_to_driver',createdAtMs:date}]}});
  assert.equal(report.totals.gross,1000000);assert.equal(report.totals.participation,400000);assert.equal(report.closedMonth,true);
  assert.equal(report.rows.find(r=>r.id==='adjustment').includedInClosure,true);assert.equal(report.rows.length,6);
  assert.equal(report.recipient.cuit,'20-40411688-7');assert.match(report.invoiceDetail,/40% sobre la facturación bruta/i);
});
test('imputa por servicio, excluye anulados/pendientes y no oculta registros sin fecha',()=>{
  const report=buildMonthlyReport({uid:'javier',month:'2026-09',now,input:{cobros:[{...charge('late','digital',100000),createdAtMs:now},{...charge('old','cash',70000),invoiceRequest:{serviceDate:'2026-08-31'}},{...charge('void','cash',90000),deleted:true},{...charge('pending','cash',1000),status:'pending'},{id:'missing',amount:20}]}});
  assert.equal(report.totals.gross,100000);assert.equal(report.totals.participation,40000);assert.equal(report.issues.length,2);assert.ok(report.rows.find(r=>r.id==='late'));
});
test('deduplica alias del chofer y nunca incorpora los cobros de otro',async()=>{
  const db=memory();db.data.set('billing_records/a',{...charge('a','cash',100),uid:'javier'});db.data.set('billing_records/b',{...charge('b','cash',900),driverUid:'otro'});
  const r=await loadMonthlyReport(db,'javier','2026-09',now);assert.equal(r.totals.gross,100);assert.equal(r.rows.length,1);
});
test('revisión estable por contenido; resumen de 40 viajes en una página sin modificar importes',async()=>{
  const input={cobros:Array.from({length:40},(_,i)=>charge('viaje-'+i,'cash',1000))};
  const r=buildMonthlyReport({uid:'javier',month:'2026-09',now,input});
  assert.equal(r.revision,buildMonthlyReport({uid:'javier',month:'2026-09',now:now+1000,input}).revision);
  const before=JSON.stringify(r);
  const pdf=await monthlyPdf(r);assert.equal(pdf.subarray(0,4).toString(),'%PDF');
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g)||[]).length,1);
  assert.equal(JSON.stringify(r),before);
  input.cobros[0].amount=2000;assert.notEqual(r.revision,buildMonthlyReport({uid:'javier',month:'2026-09',now,input}).revision);
});

test('el resumen conserva todas las observaciones aunque requiera páginas adicionales',async()=>{
  const r=buildMonthlyReport({uid:'javier',month:'2026-09',now,input:{}});
  r.issues=Array.from({length:50},(_,i)=>`Revisar movimiento ${i+1}: pendiente de validación antes de emitir la factura.`);
  const before=JSON.stringify(r);
  const pdf=await monthlyPdf(r);
  assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g)||[]).length>1);
  assert.equal(JSON.stringify(r),before);
});
test('caja del chofer: cada viaje suma al bruto y a la factura mensual del 40% una sola vez',()=>{
  const service={...charge('chofer','driver_collected',90000),settlementModel:'driver_net_half_v1',source:'driver_cashbox'};
  const report=buildMonthlyReport({uid:'javier',month:'2026-09',now,input:{cobros:[service,charge('efectivo','cash',10000)]}});
  assert.equal(report.totals.gross,100000);
  assert.equal(report.totals.driverCollected,90000);
  assert.equal(report.totals.cash,10000);
  assert.equal(report.totals.digital,0);
  assert.equal(report.totals.participation,40000);
  assert.equal(report.rows.find(r=>r.id==='chofer').cashbox,0);
  assert.notEqual(report.fiscalComplete,false);
  assert.deepEqual(report.issues,[]);
  const soloCaja=buildMonthlyReport({uid:'javier',month:'2026-09',now,input:{cobros:[service],gastos:[{id:'gasto',amount:30000,createdAtMs:date}]}});
  assert.equal(soloCaja.totals.participation,36000);
  assert.match(soloCaja.invoiceDetail,/40% sobre la facturación bruta/);
});
test('el resumen administrativo incluye la caja de un perfil con UID distinto; la consulta personal conserva el límite de su UID',async()=>{
  const db=memory(),owner='auth-javier';
  db.data.set('choferes/perfil',{authUid:owner,displayName:'Javier'});
  db.data.set('billing_records/servicio',{...charge('servicio','driver_collected',8000),driverUid:owner,settlementModel:'driver_net_half_v1'});
  const admin=await loadMonthlyReport(db,'perfil','2026-09',now,{adminDriverProfile:true});
  assert.equal(admin.totals.driverCollected,8000);
  assert.equal((await loadMonthlyReport(db,'perfil','2026-09',now)).totals.gross,0);
  assert.equal((await loadMonthlyReport(db,owner,'2026-09',now)).totals.driverCollected,8000);
});
