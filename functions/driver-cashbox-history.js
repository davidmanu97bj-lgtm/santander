'use strict';
const {FieldPath} = require('firebase-admin/firestore');
const {HttpsError} = require('firebase-functions/v2/https');
const expensePolicy = require('./expense-policy');
const {cashboxMonthlyExpenses} = require('./monthly-expense-policy.mjs');

const PAGE_SIZE = 25;
const MODEL = 'driver_net_half_v1';
const documentId = /^[A-Za-z0-9_-]{1,128}$/;
const validTimestamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
const validCents = value => Number.isSafeInteger(value) && value >= 0;
const expenseLabels = {lavadero:'Lavadero',combustible:'Nafta',otro:'Otro'};
const clean = value => typeof value === 'string' ? value.trim().slice(0,300) : '';

function cashboxExpenseLabel(category) {
  return cashboxMonthlyExpenses.find(expense=>expense.category===category)?.label ||
    (Object.hasOwn(expenseLabels,category) ? expenseLabels[category] : expensePolicy.find(category)?.label) || 'Gasto';
}

function decodeHistoryCursor(value) {
  if (value == null) return null;
  if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,400}$/.test(value)) {
    try {
      const fields = JSON.parse(Buffer.from(value,'base64url').toString('utf8'));
      if (Array.isArray(fields) && (fields.length === 2 || fields.length === 3)) {
        const [createdAtMs,id,cycleId] = fields;
        if (validTimestamp(createdAtMs) && typeof id === 'string' && documentId.test(id) &&
            (fields.length === 2 || (typeof cycleId === 'string' && documentId.test(cycleId)))) {
          return {createdAtMs,id,cycleId};
        }
      }
    } catch {
      // Invalid cursor payloads are rejected before querying any records.
    }
  }
  throw new HttpsError('invalid-argument','No se pudo identificar la página. Volvé a abrir Movimientos.');
}

function movementKind(row) {
  if (row?.settlementModel !== MODEL || !validTimestamp(row.createdAtMs)) return null;
  if (!validCents(row.amountCents)) return null;
  if (row.action === 'expenses') {
    return validCents(row.previousExpensesCents) && row.previousExpensesCents !== row.amountCents ? 'adjustment' : null;
  }
  if (!row.amountCents) return null;
  if (['service','income'].includes(row.action)) return 'income';
  return row.action === 'expense' ? 'expense' : null;
}

function sourceReference(db,row) {
  if (!['service','income','expense'].includes(row.action)) return null;
  const expected = row.action === 'expense' ? 'gastos' : 'billing_records';
  const id = row.action === 'service' ? row.paymentId : row.sourceCollection === expected && row.sourceId;
  return typeof id === 'string' && documentId.test(id) ? db.collection(expected).doc(id) : null;
}

function movementView(entry,source) {
  const {id,kind,row} = entry;
  const item = {id,kind,createdAtMs:row.createdAtMs};
  if (kind === 'adjustment') return {...item,description:'Corrección de gastos',
    amount:(row.previousExpensesCents-row.amountCents)/100};
  if (row.action === 'service') {
    const origin = clean(source?.origin?.label);
    const place = source?.billingMode === 'rental' ? source.internalDestination : source?.destination;
    const destination = clean(place?.label);
    const destinationCountry = destination && clean(place?.country);
    const description = [origin,destination].filter(Boolean).join(' → ') || 'Viaje cobrado';
    return {...item,description,amount:row.amountCents/100,...(destination ? {destination} : {}),
      ...(destinationCountry ? {destinationCountry} : {})};
  }
  if (kind === 'income') return {...item,description:clean(source?.detail) || 'Ingreso de Caja',amount:row.amountCents/100};
  const category = typeof row.category === 'string' && documentId.test(row.category) ? row.category : '';
  const label = cashboxExpenseLabel(category);
  return {...item,description:clean(source?.detail) || label,amount:-row.amountCents/100,...(category ? {category} : {})};
}

async function driverCashboxHistory(tx,db,uid,cycleId,cursor) {
  if (!cycleId) return {cycleId:null,items:[],nextCursor:null,...(cursor ? {reset:true} : {})};
  // A cursor issued before a close or by an older release cannot page this cycle.
  const reset = Boolean(cursor && cursor.cycleId !== cycleId);
  let query = db.collection('driver_cashbox_operations').where('driverUid','==',uid)
    .where('cycleId','==',cycleId)
    .orderBy('createdAtMs','desc').orderBy(FieldPath.documentId(),'desc');
  if (cursor && !reset) query = query.startAfter(cursor.createdAtMs,cursor.id);
  const snapshot = await tx.get(query.limit(PAGE_SIZE+1).select('driverUid','settlementModel','createdAtMs','action',
    'cycleId','amountCents','previousExpensesCents','category','paymentId','sourceCollection','sourceId'));
  const page = snapshot.docs.slice(0,PAGE_SIZE);
  const entries = page.flatMap(doc=>{
    const row = doc.data();
    const kind = row.driverUid===uid && row.cycleId===cycleId ? movementKind(row) : null;
    return kind ? [{id:doc.id,kind,row,ref:sourceReference(db,row)}] : [];
  });
  const refs = [...new Map(entries.filter(entry=>entry.ref).map(({ref})=>[ref.path,ref])).values()];
  const sources = refs.length ? await tx.getAll(...refs,{fieldMask:[
    'driverUid','settlementModel','cashboxCycleId','origin.label','destination.label','destination.country','detail',
    'billingMode','internalDestination.label','internalDestination.country'
  ]}) : [];
  const byPath = new Map(sources.map(source=>[source.ref.path,source.data()]));
  const items = entries.map(entry=>{
    const source = entry.ref && byPath.get(entry.ref.path);
    const linked = source && source.driverUid===uid && source.settlementModel===MODEL &&
      source.cashboxCycleId===entry.row.cycleId;
    return movementView(entry,linked ? source : null);
  });
  const last = page.at(-1);
  const nextCursor = snapshot.docs.length > PAGE_SIZE
    ? Buffer.from(JSON.stringify([last.data().createdAtMs,last.id,cycleId])).toString('base64url') : null;
  return {cycleId,items,nextCursor,...(reset ? {reset:true} : {})};
}

module.exports = {decodeHistoryCursor,driverCashboxHistory,cashboxExpenseLabel};
