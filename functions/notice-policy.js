'use strict';
const {selectableCashboxMonthlyExpenses}=require('./monthly-expense-policy.mjs');

const days={seguro_auto:2,licencia:8,patente:15,canon:24};
const labels={seguro_auto:'Seguro del auto',licencia:'Licencia',patente:'Patente',canon:'Canon'};
const articles={seguro_auto:'el seguro del auto',licencia:'la licencia',patente:'la patente',canon:'el canon'};
const hour=3600000;
const initial={
  live:false,ai:true,threshold:55,tone:'cercano',
  charges:Object.keys(days).map(id=>({id,label:labels[id],day:days[id],
    amount:selectableCashboxMonthlyExpenses.find(x=>x.category===id).amount}))
};
const whole=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function settings(input) {
  if(!input||!['cercano','directo'].includes(input.tone)||typeof input.live!=='boolean'||
    !whole(input.threshold,1,99)||!Array.isArray(input.charges)||input.charges.length!==4)return null;
  // Carry forward prices and the master switch. Retired calendar switches never schedule a reminder.
  const charges=[];
  for(const rule of initial.charges){
    const item=input.charges.find(x=>x?.id===rule.id);
    if(!item||!whole(item.amount,1,999999999))return null;
    charges.push({...rule,amount:item.amount});
  }
  const {live,threshold,tone}=input;
  return {live,ai:true,threshold,tone,charges};
}

const dateFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Buenos_Aires',year:'numeric',month:'2-digit',day:'2-digit'});
function calendar(ms) {
  const date=dateFormat.format(ms);
  const [year,month,day]=date.split('-').map(Number);
  const weekday=new Date(date+'T12:00:00Z').getUTCDay();
  const week=new Date(Date.parse(date+'T12:00:00Z')-((weekday+1)%7)*86400000).toISOString().slice(0,10);
  return {date,week,weekday,month:date.slice(0,7),day,last:day===new Date(Date.UTC(year,month,0)).getUTCDate()};
}

function firstName(raw) {
  const word=String(raw||'').trim().split(/\s+/).find(s=>/^\p{L}[\p{L}'’-]{0,29}$/u.test(s));
  if(!word||/^(chofer|conductor|prueba|driver|explora)$/i.test(word))return '';
  return word.slice(0,1).toUpperCase()+word.slice(1).toLowerCase();
}

// Fund obligations from the entire net, before settlement shares. Money already
// remitted is no longer available, even if it belonged to the current cycle.
function usable(box) {
  const incoming=box.revenueCents;
  const outgoing=box.expensesCents??0;
  const sent=box.remittedCents??0;
  if(![incoming,outgoing,sent].every(n=>Number.isSafeInteger(n)&&n>=0))return 0;
  return Math.max(0,incoming-outgoing-sent);
}

// Mirror the open-cashbox summary. Keep figures and profiles inside Firebase.
function financialState(box) {
  const gross=box.revenueCents??0,spent=box.expensesCents??0;
  const valid=[gross,spent,box.remittedCents??0]
    .every(n=>Number.isSafeInteger(n)&&n>=0);
  const moving=gross>0||spent>0;
  if(!valid||!moving)return {net:'empty',available:0};
  const net=gross-spent;
  return {net:net>0?'positive':net<0?'negative':'even',available:usable(box)};
}

// Summaries are visible only to the owner. Never infer a missing payment from a low ratio.
function why(e){
  if(!e)return 'Sin recordatorios pendientes por ahora.';
  if(e.kind==='ready')return 'Sigue pendiente y la caja ya alcanza, descontando gastos y rendiciones.';
  if(e.kind==='pending')return e.charge==='canon'?'Es momento de separar para el canon.':'Sigue pendiente. Solo corresponde un recordatorio.';
  if(e.kind==='limit')return 'Último día del mes y el canon sigue pendiente.';
  if(e.kind==='review')return 'El rendimiento está bajo. Puede haber algún cobro sin cargar.';
  if(e.kind==='manual')return 'Mensaje escrito por administración.';
  return 'Se registraron varios cobros juntos. Es un recordatorio, no una falta.';
}

function recently(row,now,span){
  const time=Number.isFinite(row.createdAt)?row.createdAt:Date.parse(row.date+'T12:00:00-03:00');
  return Number.isFinite(time)&&now-time<span;
}
function recentBatch(operations,box,now){
  // Sync time alone cannot prove late entry. Only use distinct recent services as a gentle cue.
  const times=operations.filter(x=>x.action==='service'&&x.cycleId===box.cycleId&&
    Number.isSafeInteger(x.createdAtMs)&&now>=x.createdAtMs&&now-x.createdAtMs<=24*hour)
    .map(x=>x.createdAtMs).sort((a,b)=>b-a);
  return times.some((t,i)=>i>=2&&times[i-2]-t<=10*60000&&times[i-2]-t>=60000);
}
function canReview(history,now,box){
  return !history.some(r=>r.kind==='review'&&(r.cycleId===box.cycleId||recently(r,now,7*24*hour)));
}
function canRemind(history,now){
  return !history.some(r=>['payment','review'].includes(r.kind)&&recently(r,now,14*24*hour));
}

function needsActivity({history,box,now},selected){
  if(!box.cycleId||box.serviceCount<3||!(box.revenueCents>0))return false;
  if(selected&&selected.kind!=='pending')return false;
  // Skip the ledger read while routine notices are paused, unless a still-unread
  // notice must be rechecked before the driver can open it from the inbox.
  const current=r=>r.cycleId===box.cycleId&&!r.acceptedAt&&recently(r,now,7*24*hour);
  if(history.some(r=>recently(r,now,48*hour)&&r.kind!=='close')&&
    !history.some(r=>current(r)&&['payment','review'].includes(r.kind)))return false;
  return (box.expensesCents>0&&(canReview(history,now,box)||history.some(r=>r.kind==='review'&&current(r))))||
    (!selected&&(canRemind(history,now)||history.some(r=>r.kind==='payment'&&current(r))));
}

// Reserve each unpaid concept only once, in order. For planning, admin can
// also see upcoming concepts without changing when the notices are shown.
function allocation(config,box,paid,through=31){
  let free=financialState(box).available;
  return config.charges.filter(c=>c.day<=through).sort((a,b)=>a.day-b.day).map(c=>{
    const settled=Boolean(paid[c.id]);
    const ready=!settled&&free>=c.amount*100;
    if(!settled)free=Math.max(0,free-c.amount*100);
    return {charge:c,settled,ready};
  });
}
function choose({now,config,box={},paid={},expenses=[],history=[],manual=[],name}) {
  if(!name)return null;
  const t=calendar(now);
  const accepted=new Set(history.filter(r=>r.acceptedAt).map(r=>r.id));
  const unseen=event=>!accepted.has(event.id);
  const canon=config.charges.find(i=>i.id==='canon');
  const urgent={id:'limit-'+t.month,kind:'limit',title:'Último día para el canon',date:t.date};
  if(t.last&&canon&&!paid.canon&&unseen(urgent))return urgent;
  const direct=manual.find(m=>m.start<=t.date&&m.end>=t.date&&unseen(m));
  if(direct)return {id:direct.id,kind:'manual',title:'Mensaje de administración',body:direct.body,date:t.date};
  // Do not stack reminders when the last-day warning or a personal message just appeared.
  const recent=history.filter(r=>r.kind!=='close'&&recently(r,now,48*hour));
  const allowed=e=>unseen(e)&&(!recent.length||recent.some(r=>r.id===e.id));
  const state=financialState(box);
  let first=null;
  for(const {charge:c,ready,settled} of allocation(config,box,paid,t.day)) {
    if(settled||(c.id==='canon'&&t.last))continue;
    const kind=ready?'ready':'pending';
    const e={id:[kind,c.id,t.month].join('-'),kind,charge:c.id,title:c.label,date:t.date,net:state.net,covered:ready};
    const coveredBefore=history.some(r=>r.id==='ready-'+c.id+'-'+t.month);
    if(allowed(e)&&(ready||!coveredBefore)) {
      if(c.day===t.day)return e;
      if(!first||(!history.some(r=>r.id===e.id)&&history.some(r=>r.id===first.id)))first=e;
    }
  }
  if(first?.kind==='ready')return first;
  const check={id:'review-'+t.week,kind:'review',title:'Revisar cobros',date:t.date,net:state.net,cycleId:box.cycleId};
  const sameCheck=history.some(r=>r.id===check.id&&r.cycleId===box.cycleId);
  if((sameCheck||canReview(history,now,box))&&allowed(check)&&box.cycleId&&box.serviceCount>=3&&box.revenueCents>0&&box.expensesCents>0) {
    let total=0,cost=0;
    for(const e of expenses) {
      if(e.action!=='expense'||e.cycleId!==box.cycleId||!Number.isSafeInteger(e.amountCents)||e.amountCents<=0)continue;
      total+=e.amountCents;
      if(['combustible','lavadero'].includes(e.category))cost+=e.amountCents;
    }
    if(total===box.expensesCents && Math.round((box.revenueCents-cost)*1000/box.revenueCents)<config.threshold*10)return check;
  }
  if(first)return first;
  const log={id:'payment-'+t.week,kind:'payment',title:'Registro de cobros',date:t.date,net:state.net,cycleId:box.cycleId};
  const sameLog=history.some(r=>r.id===log.id&&r.cycleId===box.cycleId);
  if(allowed(log)&&(sameLog||canRemind(history,now))&&box.serviceCount>=3&&box.revenueCents>0&&box.cycleId&&recentBatch(expenses,box,now))return log;
  return null;
}

function variants(e) {
  const what=articles[e.charge];
  switch(e.kind) {
    case 'ready':return [
      '{nombre}, ya te alcanza para pagar '+what+'. Si podés, aprovechá así te queda resuelto.',
      'Cuando puedas, {nombre}, ya te da para pagar '+what+'. Así te queda resuelto.',
      '{nombre}, con lo que hay en caja ya podés pagar '+what+'. Así te queda una cosa menos pendiente.'
    ];
    case 'pending':return e.charge==='canon'?[
      '{nombre}, acordate de ir separando para el canon así llegamos tranquilos a fin de mes.',
      'Cuando puedas, {nombre}, andá juntando para el canon de este mes.'
    ]:[
      '{nombre}, cuando puedas fijate si ya pagaste '+what+'. Todavía figura pendiente este mes.',
      'Te queda pendiente '+what+' de este mes, {nombre}. Acordate cuando puedas.'
    ];
    case 'limit':return [
      '{nombre}, hoy es el último día para pagar el canon. Los números sin pagar quedan fuera hasta que se abone.'
    ];
    case 'payment':return [
      '{nombre}, acordate de registrar el cobro apenas te paga el pasajero, así después no se te mezclan los cobros.',
      'Apenas te pague el pasajero, {nombre}, cargá el cobro así no te queda todo para el final del día.'
    ];
    case 'review':return [
      '{nombre}, cuando tengas un rato, fijate si quedó algún cobro sin cargar. El rendimiento viene un poco bajo.',
      '¿Podés revisar si te quedó algún cobro por cargar, {nombre}? El rendimiento viene un poquito bajo.'
    ];
    default:return [e.body];
  }
}
function localText(e,history) {
  const pool=variants(e);
  const recent=history.filter(h=>h.kind===e.kind&&h.charge===(e.charge||''));
  return pool.find(v=>!recent.some(r=>r.template===v))||pool[recent.length%pool.length];
}

const forbidden=/[\p{N}\p{Sc}%‰]|(?:\b(?:pesos?|d[oó]lares?|por ciento|mil|mill[oó]n|ars|usd|https?|www|alias\s*[:=])\b)/iu;
function manualText(text) {
  if(typeof text!=='string'||!text.trim()||text.length>380||forbidden.test(text)||/[<>]/.test(text))return '';
  const body=text.trim();
  if(!body.includes('{nombre}'))return '{nombre}, '+body;
  return body.split('{nombre}').length===2?body:'';
}
module.exports={allocation,needsActivity,financialState,why,initial,settings,calendar,firstName,usable,choose,variants,localText,manualText,forbidden,articles};
