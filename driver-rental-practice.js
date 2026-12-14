import {validDay} from './calendar-core.js';
import {monthlyChargeMonth,selectableCashboxMonthlyExpenses} from './functions/monthly-expense-policy.mjs?v=20261211-mensuales';
import {normalizeRentalDestination} from './functions/rental-destination-policy.mjs?v=20261213-destino';
import {projectedCashbox} from './driver-cashbox-offline.js?v=20261214-tablero';

// This adapter never accesses a Firebase account. Only persist practice totals,
// movement labels and operation keys, never full requests, files or PINs.
const practiceKey='explora:practice:rental:v1';
const monthly=new Map(selectableCashboxMonthlyExpenses.map(item=>[item.category,item.label]));
const daily=new Map([['lavadero','Lavadero'],['combustible','Nafta'],['otro','Otro']]);
const reject=(message,code='invalid-argument')=>{ throw Object.assign(Error(message),{code}); };

function emptyCycle(sequence,expenseMonth,monthlyExpenses={}) {
  return {cycleId:crypto.randomUUID(),sequence,revision:0,billingMode:'rental',billingModeVersion:1,
    revenue:0,expenses:0,fuelCents:0,washCents:0,net:0,driverShare:0,davidShare:0,toDavid:0,remitted:0,serviceCount:0,
    expenseMonth,monthlyExpenses};
}

function addMovement(data,op,createdAtMs,destination) {
  const {category,amount,operationId:id}=op;
  const service=op.action==='service';
  if (!(amount>0 && amount<=100000000 && Math.round(amount*100)/100===amount))
    reject('Ingresá un importe válido en pesos.');
  if (service) {
    if (op.billingMode!=='rental' || op.billingModeVersion!==1 || !validDay(op.earnedDay) ||
        ['origin','destination','distanceKm','customer','invoiceRequest','remisNumber','viajePrivado'].some(k=>op[k]!=null))
      reject('El alquiler solo admite el importe y el destino interno.');
  } else if (monthly.has(category)) {
    if (op.expenseMonth!==data.box.expenseMonth) reject('Actualizá el mes del gasto.','failed-precondition');
    if (data.box.monthlyExpenses[category]) reject('Ya pagaste ese gasto este mes.','already-exists');
    data.box.monthlyExpenses[category]=amount;
  } else if (!daily.has(category)) reject('Elegí un gasto válido.');
  data.box=projectedCashbox(data.box,[{op}]);
  data.items.unshift({id,createdAtMs,...(service ?
    {kind:'income',description:destination?.label || 'Viaje cobrado',amount,
      ...(destination ? {destination:destination.label} : {}),
      ...(destination?.country ? {destinationCountry:destination.country} : {})} :
    {kind:'expense',category,description:monthly.get(category)||daily.get(category),amount:-amount})});
}

function emptyPractice(time) {
  return {uid:'practice:'+crypto.randomUUID(),box:emptyCycle(0,monthlyChargeMonth(time)),items:[],operations:{}};
}

function untouchedExamples({box,items,operations}) {
  return box.revision===6 && box.revenue===500000 && box.expenses===100000 &&
    !Object.keys(operations).length && items.length===6 &&
    items.every((item,i)=>item.id==='example-'+(5-i));
}

function restorePracticeCosts({box,items}) {
  if (box.fuelCents!=null && box.washCents!=null) return false;
  let total=0,fuelCents=0,washCents=0;
  for (const {kind,category,amount} of items) {
    if (kind!=='expense') continue;
    const cents=Math.round(-amount*100);
    if (!category || !Number.isSafeInteger(cents) || cents<0) return false;
    total+=cents;
    if (category==='combustible') fuelCents+=cents;
    if (category==='lavadero') washCents+=cents;
  }
  if (total!==Math.round(box.expenses*100)) return false;
  // Advance only the snapshot sequence so existing drafts and receipts stay valid.
  Object.assign(box,{fuelCents,washCents,sequence:box.sequence+1});
  return true;
}

function remit(box,op) {
  const {depositCents,transferCents}=op;
  const amount=depositCents+transferCents;
  if (![depositCents,transferCents,amount].every(value=>Number.isSafeInteger(value) && value>=0) || !amount)
    reject('Revisá los importes de la rendición.');
  if ((depositCents ? !op.depositFile?.size : op.depositFile) ||
      (transferCents ? !op.transferFile?.size : op.transferFile))
    reject('Adjuntá un comprobante de prueba por cada medio utilizado.');
  const due=Math.round(box.toDavid*100);
  if (amount>due) reject('La rendición supera el saldo pendiente.','failed-precondition');
  if (amount<due) reject('Tenés que rendir el saldo completo. Actualizá la caja.','failed-precondition');
  return true;
}

export function createRentalPractice({profile,storage=globalThis.localStorage,now=()=>Date.now()}={}) {
  // A URL can select an existing practice profile, never a Firebase UID.
  const david=profile==='david';
  const key=david ? practiceKey+':david' : practiceKey;
  const read=()=>JSON.parse(storage.getItem(key) ?? null);
  function save(data) {
    storage.setItem(key,JSON.stringify(data));
    return data;
  }
  const initial=read() || save(emptyPractice(now()));
  const {uid}=initial;
  if (untouchedExamples(initial)) {
    // Refresh cached totals without invalidating offline drafts from the same cycle.
    const {cycleId,sequence,revision}=initial.box;
    initial.box={...emptyCycle(sequence+1,monthlyChargeMonth(now())),cycleId,revision:revision+1};
    initial.items=[];
    save(initial);
  } else if (restorePracticeCosts(initial)) save(initial);
  function reset() {
    // A new UID also isolates the new session from any pending offline commands.
    if (read()?.uid===uid) save(emptyPractice(now()));
  }
  async function call(op) {
    let destination, destinationKey;
    if (op.internalDestination!=null) {
      if (op.action!=='service' || op.billingMode!=='rental') reject('El destino solo corresponde al servicio de alquiler.');
      try { destination=normalizeRentalDestination(op.internalDestination); }
      catch { reject('Elegí un destino válido o Uber.'); }
      // Retain only a digest in the replay key after the cycle's history is cleared.
      // Finish this asynchronous step before reading the current practice balance.
      const bytes=new TextEncoder().encode(JSON.stringify(destination));
      destinationKey=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
    }
    const data=read();
    if (data?.uid!==uid) reject('La prueba se reinició. Volvé a abrirla.','aborted');
    const time=now(),month=monthlyChargeMonth(time);
    const {action,cycleId,revision,operationId}=op;
    const {box}=data;
    if (box.expenseMonth!==month) {
      box.expenseMonth=month;
      box.monthlyExpenses={};
      box.sequence++;
      save(data);
    }
    if (action==='get') return box;
    if (action==='expense-status') return {expenseMonth:month,monthlyExpenses:box.monthlyExpenses};
    if (action==='history') {
      const start=op.cursor?.cycleId===box.cycleId ? data.items.findIndex(item=>item.id===op.cursor.id)+1 : 0;
      const items=data.items.slice(start,start+25);
      const nextCursor=data.items.length>start+25 ? {cycleId:box.cycleId,id:items.at(-1).id} : null;
      return {cycleId:box.cycleId,items,nextCursor,reset:Boolean(op.cursor && !start)};
    }
    if (!['service','expense','close','remit'].includes(action) || !operationId || typeof operationId!=='string' ||
        !Number.isSafeInteger(revision) || revision<0) reject('Operación de prueba inválida.');
    const fingerprint=JSON.stringify([action,cycleId,action==='remit'?null:revision,op.amount,op.category,
      op.expenseMonth,op.earnedDay,op.billingMode,op.billingModeVersion,op.depositCents,op.transferCents,
      ...(destinationKey ? [destinationKey] : [])]);
    const receipt='op:'+operationId;
    if (data.operations[receipt]===fingerprint) return box;
    if (data.operations[receipt]) reject('Ya usaste este movimiento con otros datos.','already-exists');
    if (cycleId!==box.cycleId || revision>box.revision || (action==='close' && revision!==box.revision))
      reject('La caja cambió. Revisá los importes.','aborted');
    let close=false;
    if (action==='close') {
      if (!box.revenue && !box.expenses) reject('La caja está vacía.','failed-precondition');
      if (box.toDavid>0) reject('Rendí el saldo pendiente para cerrar la caja.','failed-precondition');
      if (op.pin!=='1234') reject('El PIN de cierre para la prueba es 1234.');
      close=true;
    } else if (action==='remit') close=remit(box,op);
    else addMovement(data,op,time,destination);
    data.box.sequence++;
    data.box.revision++;
    if (close) {
      data.box=emptyCycle(data.box.sequence,month,box.monthlyExpenses);
      data.items=[];
    }
    data.operations[receipt]=fingerprint;
    return save(data).box;
  }
  return {call,reset,uid,name:david ? 'David' : 'Prueba'};
}
