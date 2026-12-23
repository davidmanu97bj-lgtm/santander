'use strict';
const {selectableCashboxMonthlyExpenses}=require('./monthly-expense-policy.mjs');

const days={seguro_auto:2,licencia:8,patente:15,canon:24};
const labels={seguro_auto:'Seguro del auto',licencia:'Licencia',patente:'Patente',canon:'Canon'};
const articles={seguro_auto:'el seguro del auto',licencia:'la licencia',patente:'la patente',canon:'el canon'};
const initial={
  live:false, ai:true, threshold:55, maxDaily:1,
  charges:Object.keys(days).map(id=>({id,label:labels[id],day:days[id],
    amount:selectableCashboxMonthlyExpenses.find(x=>x.category===id).amount,enabled:true})),
  efficiency:true, collection:true, closing:true, tone:'cercano'
};
const whole=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function settings(input) {
  if(!input || !['cercano','directo'].includes(input.tone) ||
     ['live','ai','efficiency','collection','closing'].some(k=>typeof input[k]!=='boolean') ||
     !whole(input.threshold,1,99)||!whole(input.maxDaily,1,3)||
     !Array.isArray(input.charges)||input.charges.length!==4) return null;
  const charges=[];
  for(const {id,label} of initial.charges) {
    const item=input.charges.find(x=>x?.id===id);
    if(!item||!whole(item.amount,1,999999999)||!whole(item.day,1,28)||typeof item.enabled!=='boolean')return null;
    charges.push({id,label,amount:item.amount,day:item.day,enabled:item.enabled});
  }
  const {live,ai,threshold,maxDaily,efficiency,collection,closing,tone}=input;
  return {live,ai,threshold,maxDaily,efficiency,collection,closing,tone,charges};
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

// Only funds the driver actually collected count. Do not treat the amount due
// to the owner as cash, or use a single balance to fund two recommendations.
function usable(box) {
  const incoming=box.driverRevenueCents??box.revenueCents;
  const outgoing=box.driverExpensesCents??box.expensesCents;
  const sent=box.remittedCents??0;
  if(![incoming,outgoing,sent].every(n=>Number.isSafeInteger(n)&&n>=0))return 0;
  return Math.max(0,incoming-outgoing-sent);
}

function choose({now,config,box={},paid={},expenses=[],history=[],manual=[],name}) {
  if(!name)return null;
  const t=calendar(now);
  const accepted=new Set(history.filter(r=>r.acceptedAt).map(r=>r.id));
  const unseen=event=>!accepted.has(event.id);
  const canon=config.charges.find(i=>i.id==='canon');
  const urgent={id:'limit-'+t.month,kind:'limit',title:'Último día para el canon',date:t.date};
  if(t.last&&canon.enabled&&!paid.canon&&unseen(urgent))return urgent;
  const direct=manual.find(m=>m.start<=t.date&&m.end>=t.date&&unseen(m));
  if(direct)return {id:direct.id,kind:'manual',title:'Mensaje de administración',body:direct.body,date:t.date};
  const today=history.filter(x=>x.date===t.date&&x.kind!=='manual'&&x.kind!=='limit');
  const allowed=e=>unseen(e)&&(today.length<config.maxDaily||today.some(x=>x.id===e.id));
  const close={id:'close-'+t.date,kind:'close',title:'Cierre de caja',date:t.date};
  if(t.weekday===5&&config.closing&&(box.revenueCents>0||box.expensesCents>0)&&unseen(close))return close;
  const pending=config.charges.filter(c=>c.enabled&&!paid[c.id]&&t.day>=c.day&&!(c.id==='canon'&&t.last))
    .sort((a,b)=>a.day-b.day);
  let free=usable(box),first=null;
  // Reserve older charges first, but show a new due date before an older reminder.
  for(const c of pending) {
    const ready=free>=c.amount*100;
    free=Math.max(0,free-c.amount*100);
    const kind=ready?'ready':'pending';
    const e={id:[kind,c.id,t.month].join('-'),kind,charge:c.id,title:c.label,date:t.date};
    if(allowed(e)&&!accepted.has('ready-'+c.id+'-'+t.month)) {
      if(c.day===t.day)return e;
      if(!first||(!history.some(r=>r.id===e.id)&&history.some(r=>r.id===first.id)))first=e;
    }
  }
  if(first)return first;
  const check={id:'review-'+t.week,kind:'review',title:'Revisar cobros',date:t.date};
  if(config.efficiency&&allowed(check)&&box.serviceCount>=3&&box.revenueCents>0&&box.expensesCents>0) {
    let total=0,cost=0;
    for(const e of expenses) {
      if(e.action!=='expense'||e.cycleId!==box.cycleId||!Number.isSafeInteger(e.amountCents)||e.amountCents<=0)continue;
      total+=e.amountCents;
      if(['combustible','lavadero'].includes(e.category))cost+=e.amountCents;
    }
    if(total===box.expensesCents && Math.round((box.revenueCents-cost)*1000/box.revenueCents)<config.threshold*10)return check;
  }
  const log={id:'payment-'+t.week,kind:'payment',title:'Registro de cobros',date:t.date};
  if(config.collection&&t.weekday===1&&box.serviceCount>0&&allowed(log))return log;
  return null;
}

function variants(e) {
  const what=articles[e.charge];
  switch(e.kind) {
    case 'ready':return [
      '{nombre}, ya te alcanza para pagar '+what+'. Si podés, aprovechá así te queda resuelto.',
      'Ya te da para cubrir '+what+', {nombre}. Si podés, pagalo ahora así no se te junta después.',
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
    case 'close':return [
      '{nombre}, hoy cerramos caja. Revisá si te queda algo por cobrar y, si tenés saldo a rendir, depositá o transferí por alias antes de cerrar.',
      'Hoy toca cerrar caja, {nombre}. Hacé los cobros pendientes y, si queda algo por rendir, podés depositar o pasar por alias.'
    ];
    case 'payment':return [
      '{nombre}, acordate de registrar el cobro apenas te paga el pasajero, así después no se te mezclan los cobros.',
      'Apenas te pague el pasajero, {nombre}, cargá el cobro así no te queda todo para el final del día.'
    ];
    case 'review':return [
      '{nombre}, el rendimiento viene un poco bajo. Cuando puedas, fijate si quedó algún cobro sin cargar.',
      '¿Puede ser que haya quedado algún viaje sin cargar, {nombre}? El rendimiento de la caja viene bajo.'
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
module.exports={initial,settings,calendar,firstName,usable,choose,variants,localText,manualText,forbidden,articles};
