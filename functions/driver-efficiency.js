'use strict';

const {FieldPath} = require('firebase-admin/firestore');
const {localDate} = require('./arca-invoice');
const {activeExpense} = require('./monthly-expense-policy.mjs');
const {isTrialDriver} = require('./trial-driver');

const MODEL = 'driver_net_half_v1';
const PAGE_SIZE = 500;
const fullSnapshots = new WeakMap(), currentSnapshots = new WeakMap();
const cycleKey = (uid,cycleId) => JSON.stringify([uid,cycleId]);
const flags = ['nonFiscalTrial','isTest','isSimulated','createdBySimulation','verificationMode',
  'deleted','isDeleted','eliminado','deletedAt','deletedAtMs','active','activo','disabled',
  'status','estado','state','deletionStatus'];
const boxFields = ['driverUid','cycleId','openedAtMs','revenueCents','revenue','expensesCents','expenses',...flags];
const eligible = row => activeExpense(row) && typeof row.driverUid==='string' && row.driverUid.trim() &&
  (isTrialDriver(row.driverUid) || (!row.nonFiscalTrial && !row.isTest));

async function scan(tx,query,visit) {
  const ordered = query.orderBy(FieldPath.documentId());
  let page = ordered;
  for (;;) {
    const {docs} = await tx.get(page.limit(PAGE_SIZE));
    for (const doc of docs) visit(doc.data(),doc.id);
    if (docs.length<PAGE_SIZE) break;
    page = ordered.startAfter(docs.at(-1).id);
  }
}

// Open cashboxes store integer cents. Closed summaries store amounts in pesos.
function cents(box,field) {
  const value = box[field+'Cents'] ?? (Number.isFinite(box[field]) ? Math.round(box[field]*100) : null);
  return Number.isSafeInteger(value) && value>=0 ? value : null;
}

function cycle(box,cycleId) {
  const revenueCents = cents(box,'revenue');
  if (revenueCents===null || !Number.isSafeInteger(box.openedAtMs)) throw Error('Caja sin totales válidos.');
  return {cycleId,openedAtMs:box.openedAtMs,revenueCents,fuelCents:0,washCents:0};
}

async function readCosts(tx,db,pending,cold) {
  if (!pending.size) return;
  const operations = db.collection('driver_cashbox_operations');
  const read = query=>scan(tx,query.select('driverUid','cycleId','settlementModel','action','category',
    'amountCents','reviewStatus',...flags),row=>{
    if (row.action!=='expense' || row.settlementModel!==MODEL || !eligible(row) ||
        !Number.isSafeInteger(row.amountCents) || row.amountCents<=0) return;
    const target = pending.get(cycleKey(row.driverUid,row.cycleId));
    if (!target) return;
    const key = row.category==='combustible' ? 'fuelCents' : row.category==='lavadero' ? 'washCents' : null;
    if (!key) return;
    target[key] += row.amountCents;
    if (!Number.isSafeInteger(target[key])) throw Error('Total de rendimiento fuera de rango.');
  });
  // A cold history read skips trips. Mobile only requests open cycle IDs.
  // Both queries use existing single-field indexes.
  if (cold) return read(operations.where('category','in',['combustible','lavadero']));
  const ids = [...new Set([...pending.values()].map(item=>item.cycleId))];
  for (let i=0;i<ids.length;i+=30) await read(operations.where('cycleId','in',ids.slice(i,i+30)));
}

// Closing a cashbox atomically persists its summary and starts a new cycle.
// A proof review never changes amounts. Cache only aggregate values per database,
// not operations, profiles, proofs or the state of an individual admin session.
async function load(tx,db,previous,includeHistory) {
  const rows = new Map(), expenses = new Map(), pending = new Map();
  let changed = false;
  function collect(uid,box,target) {
    const amount = cents(box,'expenses');
    if (amount===0) return;
    const saved = previous?.rows.get(uid)?.current;
    // All categorized expenses are positive, so a new service alone cannot
    // change the breakdown of an unchanged gross expense total in this cycle.
    if (amount!==null && saved?.cycleId===target.cycleId && previous.expenses.get(uid)===amount) {
      target.fuelCents = saved.fuelCents;
      target.washCents = saved.washCents;
    } else pending.set(cycleKey(uid,target.cycleId),target);
  }
  await scan(tx,db.collection('driver_cashboxes').where('settlementModel','==',MODEL).select(...boxFields),(box,uid)=>{
    if (box.driverUid!==uid || !eligible(box) || !box.cycleId) return;
    const current = cycle(box,box.cycleId);
    const saved = previous?.rows.get(uid);
    if (saved?.current.cycleId!==current.cycleId) changed = true;
    rows.set(uid,{uid,trial:isTrialDriver(uid),current,history:[]});
    expenses.set(uid,cents(box,'expenses'));
    collect(uid,box,current);
  });
  if (includeHistory && !changed) {
    for (const row of rows.values()) row.history = previous.rows.get(row.uid).history;
  } else if (includeHistory) {
    const known = new Map();
    for (const row of previous?.rows.values() || []) {
      for (const item of row.history) known.set(cycleKey(row.uid,item.cycleId),item);
    }
    await scan(tx,db.collection('driver_cashbox_closures').where('status','==','closed')
      .select(...boxFields,'closedAtMs','settlementModel'),(box,id)=>{
      const row = rows.get(box.driverUid);
      if (!row || !eligible(box) || box.settlementModel!==MODEL || !Number.isSafeInteger(box.closedAtMs) ||
          (box.cycleId && box.cycleId!==id) || id===row.current.cycleId) return;
      const saved = known.get(cycleKey(row.uid,id));
      if (saved) return row.history.push(saved);
      const item = {...cycle(box,id),closedAtMs:box.closedAtMs};
      row.history.push(item);
      collect(row.uid,box,item);
    });
    for (const row of rows.values()) row.history.sort((a,b)=>b.closedAtMs-a.closedAtMs || b.cycleId.localeCompare(a.cycleId));
  }
  await readCosts(tx,db,pending,includeHistory && !previous?.rows.size);
  return {rows,expenses};
}

async function driverEfficiency(db,now,includeHistory=true) {
  // A mobile refresh must never replace the desktop's cached history.
  const snapshots = includeHistory ? fullSnapshots : currentSnapshots;
  const snapshot = await db.runTransaction(tx=>load(tx,db,snapshots.get(db),includeHistory),{readOnly:true});
  snapshots.set(db,snapshot);
  return {asOf:localDate(new Date(now)),rows:[...snapshot.rows.values()]};
}

module.exports = {driverEfficiency};
