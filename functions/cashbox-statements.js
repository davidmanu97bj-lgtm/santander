'use strict';
const {createHash} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const {localDate} = require('./arca-invoice');

const periods = 'driver_cashbox_statement_periods';
const versions = 'driver_cashbox_statement_versions';
const operations = 'driver_cashbox_operations';
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const statementPattern = /^(\d{4}-\d{2}-\d{2})_([1-9]\d{0,15})$/;
const listSize = 24;
const rowPageSize = 100;
const scopeNote = 'Incluye los servicios con medio de cobro informado y los gastos de combustible y lavadero de la modalidad actual. Los movimientos de la modalidad anterior se conservan en el historial y se liquidan por separado.';
const ownerKey = uid => createHash('sha256').update(uid).digest('hex');
const orderKey = (ms,sequence) => String(ms).padStart(16,'0')+'.'+String(sequence).padStart(16,'0');
const amount = cents => cents/100;
const invalid = () => {throw new HttpsError('invalid-argument','La referencia del extracto no es válida.');};

function periodAt(now) {
  const date = localDate(new Date(now));
  const [year,month,day] = date.split('-').map(Number);
  const dateFor = (n,offset=0) => new Date(Date.UTC(year,month-1+offset,n)).toISOString().slice(0,10);
  if (day <= 5) return {date,startDate:dateFor(26,-1),endDate:dateFor(5)};
  if (day <= 15) return {date,startDate:dateFor(6),endDate:dateFor(15)};
  if (day <= 25) return {date,startDate:dateFor(16),endDate:dateFor(25)};
  return {date,startDate:dateFor(26),endDate:dateFor(5,1)};
}

function eligibleThrough(now) {
  const {date,startDate,endDate} = periodAt(now);
  if (date === endDate) return endDate;
  const previous = new Date(startDate+'T12:00:00Z');
  previous.setUTCDate(previous.getUTCDate()-1);
  return previous.toISOString().slice(0,10);
}

function normalizeRequest(data) {
  const {action,statementId,cursor} = data;
  if (action === 'statements') {
    if (cursor != null && (typeof cursor !== 'string' || !datePattern.test(cursor))) invalid();
  } else {
    if (!['statement','statementPdf'].includes(action) || typeof statementId !== 'string' ||
        !statementPattern.test(statementId)) invalid();
    if (cursor != null && (action !== 'statement' || typeof cursor !== 'string' || !/^\d{16}\.\d{16}$/.test(cursor))) invalid();
  }
  return {action,...(action !== 'statements' && {statementId}),...(cursor != null && {cursor})};
}

async function prepareMovement(tx,db,uid,now,command) {
  if (command.action === 'close') {
    const owner = ownerKey(uid);
    const pending = db.collection(periods).orderBy('pendingPublicationKey','desc')
      .startAt(owner+'.'+eligibleThrough(now)).endAt(owner+'.');
    const {docs} = await tx.get(pending);
    return {db,uid,docs};
  }
  if (command.action !== 'expense' && !(command.action === 'service' && command.collectionChannel)) return null;
  const {startDate,endDate} = periodAt(now);
  const key = ownerKey(uid)+'.'+endDate;
  const ref = db.collection(periods).doc(key);
  const snap = await tx.get(ref);
  const state = snap.data() || {startDate,endDate,firstMovementAtMs:now,grossCents:0,fuelCents:0,washCents:0,
    driverShareCents:0,serviceCount:0,expenseCount:0};
  return {ref,key,state,now};
}

// Record only the delta of the new settlement. Its per-cycle rounding then reconciles across cuts.
function recordMovement(tx,prepared,receipt,sequence,command,before,after) {
  if (!prepared?.ref) return;
  const {ref,key,now} = prepared;
  const state = {...prepared.state};
  state.firstMovementAtMs = Math.min(state.firstMovementAtMs,now);
  state.lastMovementAtMs = Math.max(state.lastMovementAtMs || now,now);
  if (command.action === 'expense') {
    state[command.category+'Cents'] += command.amountCents;
    state.expenseCount++;
  } else {
    state.grossCents += command.amountCents;
    state.serviceCount++;
  }
  state.driverShareCents += Math.round(after.driverShare*100) - Math.round((before?.driverShare || 0)*100);
  if (![state.grossCents,state.fuelCents,state.washCents,state.driverShareCents].every(Number.isSafeInteger)) {
    throw new HttpsError('out-of-range','El total del extracto supera el importe admitido.');
  }
  tx.set(ref,{...state,pendingPublicationKey:key});
  receipt.statementSortKey = key+'.'+orderKey(now,sequence);
  receipt.statementSequence = sequence;
}

const canPublish = prepared => Boolean(prepared?.docs?.length);

function publish(tx,prepared,now,sequence,driverName) {
  const {db,uid,docs} = prepared;
  return docs.map(doc => {
    const s = doc.data();
    const id = s.endDate+'_'+sequence;
    const expenses = s.fuelCents+s.washCents;
    const dateLabel = date => date.split('-').reverse().join('/');
    const statement = {
      id,label:dateLabel(s.startDate)+' al '+dateLabel(s.endDate),startDate:s.startDate,endDate:s.endDate,
      driverName,currency:'ARS',firstMovementAtMs:s.firstMovementAtMs,lastMovementAtMs:s.lastMovementAtMs,cutoffAtMs:now,scopeNote,
      serviceCount:s.serviceCount,expenseCount:s.expenseCount,gross:amount(s.grossCents),expenses:amount(expenses),
      expensesByCategory:{fuel:amount(s.fuelCents),wash:amount(s.washCents)},net:amount(s.grossCents-expenses),
      driverShare:amount(s.driverShareCents),expenseReimbursement:amount(expenses),
      totalToDriver:amount(s.driverShareCents+expenses),payoutStatus:'pending'
    };
    tx.create(db.collection(versions).doc(ownerKey(uid)+'.'+id),statement);
    tx.set(doc.ref,{pendingPublicationKey:'',publishedKey:doc.id,latest:statement},{merge:true});
    return id;
  });
}

function statementRowsQuery(db,uid,statement,cursor) {
  const [,end,through] = statementPattern.exec(statement.id);
  const prefix = ownerKey(uid)+'.'+end+'.';
  const query = db.collection(operations).orderBy('statementSortKey');
  return (cursor ? query.startAfter(prefix+cursor) : query.startAt(prefix))
    .endAt(prefix+orderKey(statement.lastMovementAtMs,through)).limit(rowPageSize+1);
}

function rowPage(snapshot,statement) {
  const throughSequence = Number(statementPattern.exec(statement.id)[2]);
  const entries = snapshot.docs.slice(0,rowPageSize);
  // A concurrent call can carry an earlier arrival time yet commit after this publication.
  const rows = entries.filter(doc=>doc.data().statementSequence <= throughSequence).map(doc=>{
    const row = doc.data();
    const fields = row.action === 'service' ? {destination:row.destination,distanceKm:row.distanceKm,
      collectionChannel:row.collectionChannel} : {category:row.category};
    return {id:doc.id,kind:row.action,createdAtMs:row.createdAtMs,amount:amount(row.amountCents),...fields};
  });
  const last = entries.at(-1)?.data();
  return {rows,nextCursor:snapshot.docs.length > rowPageSize ? orderKey(last.createdAtMs,last.statementSequence) : null};
}

async function read(tx,db,uid,command) {
  const owner = ownerKey(uid);
  if (command.action === 'statements') {
    const query = db.collection(periods).orderBy('publishedKey','desc');
    const start = command.cursor ? query.startAfter(owner+'.'+command.cursor) : query.startAt(owner+'.9999-12-31');
    const {docs} = await tx.get(start.endAt(owner+'.').limit(listSize+1));
    const statements = docs.slice(0,listSize).map(doc=>doc.data().latest);
    return {statements,nextCursor:docs.length > listSize ? statements.at(-1).endDate : null};
  }
  const snap = await tx.get(db.collection(versions).doc(owner+'.'+command.statementId));
  if (!snap.exists) throw new HttpsError('not-found','No se encontró este extracto.');
  const statement = snap.data();
  if (command.action === 'statementPdf') return {statement};
  const page = await tx.get(statementRowsQuery(db,uid,statement,command.cursor));
  return {statement,...rowPage(page,statement)};
}

async function pdf(db,uid,statement) {
  const {renderCashboxStatementPdf} = require('./cashbox-statement-pdf');
  async function* pages() {
    let cursor;
    do {
      const page = rowPage(await statementRowsQuery(db,uid,statement,cursor).get(),statement);
      yield page.rows;
      cursor = page.nextCursor;
    } while (cursor);
  }
  const buffer = await renderCashboxStatementPdf({statement,driverName:statement.driverName,pages:pages()});
  return {filename:'Explora-extracto-'+statement.id+'.pdf',base64:buffer.toString('base64')};
}

module.exports = {normalizeRequest,prepareMovement,recordMovement,canPublish,publish,read,pdf,eligibleThrough};
