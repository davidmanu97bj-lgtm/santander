'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const memoryDb = require('./memory-firestore');
const statements = require('../cashbox-statements');

const local = date => Date.parse(date+'-03:00');
const trip = {action:'service',amountCents:10001,collectionChannel:'cash',distanceKm:20.2,
  destination:{label:'Terminal de Ómnibus'}};
const fuel = {action:'expense',amountCents:2000,category:'fuel'};

function setup() {
  const db = memoryDb();
  let sequence = 0;
  async function move(date,command,before,after,uid='chofer') {
    const now = local(date);
    await db.runTransaction(async tx => {
      const prepared = await statements.prepareMovement(tx,db,uid,now,command);
      const receipt = {driverUid:uid,createdAtMs:now,amountCents:command.amountCents,action:command.action,
        ...(command.action === 'expense' ? {category:command.category} :
          {collectionChannel:command.collectionChannel,distanceKm:command.distanceKm,destination:command.destination.label})};
      statements.recordMovement(tx,prepared,receipt,++sequence,command,before,after);
      tx.create(db.collection('driver_cashbox_operations').doc(randomUUID()),receipt);
    });
  }
  const close = (date,uid='chofer') => db.runTransaction(async tx => {
    const now = local(date);
    const pending = await statements.prepareMovement(tx,db,uid,now,{action:'close'});
    return statements.publish(tx,pending,now,++sequence,'Nombre');
  });
  const read = (data,uid='chofer') => db.runTransaction(tx => statements.read(tx,db,uid,statements.normalizeRequest(data)));
  return {db,move,close,read};
}

test('los cortes 5, 15 y 25 usan el día argentino y atraviesan febrero y el cambio de año', () => {
  for (const [time,expected] of [
    ['2028-02-29T03:00:00Z','2028-02-25'], ['2027-02-28T03:00:00Z','2027-02-25'],
    ['2026-04-30T03:00:00Z','2026-04-25'], ['2026-12-31T12:00:00Z','2026-12-25'],
    ['2027-01-01T12:00:00Z','2026-12-25'], ['2027-01-05T02:59:59Z','2026-12-25'],
    ['2027-01-05T03:00:00Z','2027-01-05'], ['2027-01-15T03:00:00Z','2027-01-15'],
    ['2027-01-24T23:59:59Z','2027-01-15'], ['2027-01-25T03:00:00Z','2027-01-25'],
    ['2027-01-26T03:00:00Z','2027-01-25']
  ]) assert.equal(statements.eligibleThrough(Date.parse(time)),expected,time);
});

test('repetir cierres en el corte conserva la revisión anterior y publica sólo las novedades', async () => {
  const {move,close,read} = setup();
  await move('2026-12-14T12:00:00',trip,null,{driverShare:50});
  assert.deepEqual(await close('2026-12-14T18:00:00'),[]);
  const [first] = await close('2026-12-15T10:00:00');
  await move('2026-12-15T12:00:00',fuel,null,{driverShare:-10});
  const original = await read({action:'statement',statementId:first});
  assert.equal(original.rows.length,1);
  assert.equal(original.statement.gross,100.01);
  assert.equal(original.statement.expenses,0);
  const [second] = await close('2026-12-15T13:00:00');
  assert.ok(second && second !== first);
  const current = await read({action:'statement',statementId:second});
  assert.deepEqual(current.rows.map(row=>row.kind),['service','expense']);
  assert.equal(current.rows[0].destination,'Terminal de Ómnibus');
  assert.equal(current.rows[1].category,'fuel');
  assert.equal(current.statement.driverShare,40);
  assert.equal(current.statement.totalToDriver,60);
  assert.deepEqual(current.statement.expensesByCategory,{fuel:20,wash:0});
  assert.equal(current.statement.payoutStatus,'pending');
  assert.deepEqual(await read({action:'statement',statementId:first}),original);
  assert.deepEqual((await read({action:'statements'})).statements.map(s=>s.id),[second]);
  assert.deepEqual(await close('2026-12-16T10:00:00'),[]);
  assert.deepEqual(await read({action:'statements'},'otro'),{statements:[],nextCursor:null});
  await assert.rejects(read({action:'statement',statementId:second},'otro'),{code:'not-found'});
});

test('el cierre atrasado de un ciclo largo publica cada decena por separado y conserva el centavo de la caja', async () => {
  const {move,close,read} = setup();
  const oneCent = {...trip,amountCents:1};
  await move('2026-12-15T09:00:00',oneCent,null,{driverShare:0});
  await move('2026-12-25T23:59:59',oneCent,{driverShare:0},{driverShare:0.01});
  await move('2026-12-26T00:00:00',oneCent,{driverShare:0.01},{driverShare:0.01});
  await move('2027-01-05T10:00:00',{...trip,collectionChannel:undefined},null,null);
  const ids = await close('2027-01-07T09:00:00');
  assert.equal(ids.length,3);
  const {statements:periods} = await read({action:'statements'});
  assert.deepEqual(periods.map(p=>p.id),ids);
  assert.deepEqual(periods.map(p=>p.serviceCount),[1,1,1]);
  assert.deepEqual(periods.map(p=>p.driverShare),[0,0.01,0]);
  assert.deepEqual(periods.map(p=>[p.startDate,p.endDate]),[
    ['2026-12-26','2027-01-05'],['2026-12-16','2026-12-25'],['2026-12-06','2026-12-15']
  ]);
  assert.equal(periods[0].label,'26/12/2026 al 05/01/2027');
  assert.ok(periods.every(period=>period.gross === 0.01 && period.scopeNote));
});

test('pagina filas inmutables aunque tengan el mismo milisegundo y aparezca una versión posterior', async () => {
  const {move,close,read} = setup();
  for (let i=0;i<125;i++) await move('2026-12-05T08:00:00',trip,null,{driverShare:50});
  const [statementId] = await close('2026-12-05T09:00:00');
  const first = await read({action:'statement',statementId});
  assert.ok(first.nextCursor);
  await move('2026-12-05T10:00:00',trip,null,{driverShare:50});
  await close('2026-12-05T11:00:00');
  const rows = [...first.rows];
  let cursor = first.nextCursor;
  while (cursor) {
    const next = await read({action:'statement',statementId,cursor});
    rows.push(...next.rows);
    cursor = next.nextCursor;
  }
  assert.equal(rows.length,125);
  assert.equal(new Set(rows.map(row=>row.id)).size,125);
  assert.equal(rows.reduce((sum,row)=>sum+Math.round(row.amount*100),0),125*10001);
});

test('la descarga PDF usa la revisión autorizada y excluye las de otros choferes', async () => {
  const {db,move,close,read} = setup();
  await move('2026-12-05T07:00:00',trip,null,{driverShare:50});
  const [statementId] = await close('2026-12-05T12:00:00');
  const command = {action:'statementPdf',statementId};
  await assert.rejects(read(command,'otro'),{code:'not-found'});
  const {statement} = await read(command);
  const file = await statements.pdf(db,'chofer',statement);
  assert.equal(file.filename,'Explora-extracto-'+statementId+'.pdf');
  const bytes = Buffer.from(file.base64,'base64');
  assert.ok(bytes.length > 1000);
  assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
});

test('ordena por hora las operaciones concurrentes y respeta el corte ante una confirmación demorada', async () => {
  const {move,close,read} = setup();
  const earlier = '2026-12-15T08:00:00', later = '2026-12-15T09:00:00';
  await move(later,trip,null,{driverShare:50});
  await move(earlier,trip,null,{driverShare:50});
  const [statementId] = await close('2026-12-15T10:00:00');
  await move('2026-12-15T08:30:00',trip,null,{driverShare:50});
  const {rows} = await read({action:'statement',statementId});
  assert.deepEqual(rows.map(row=>row.createdAtMs),[local(earlier),local(later)]);
});
