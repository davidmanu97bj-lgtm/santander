'use strict';
const {variants,localText,forbidden,articles}=require('./notice-policy');
const MODEL='gpt-6-luna';
const guidances={
  ready:'Decí explícitamente que ya le alcanza para pagar este concepto. Sugerí pagarlo pronto, sin exigirlo ni afirmar que vence hoy.',
  pending:'El gasto sigue pendiente. Recordá pagarlo este mes, sin suponer que hay dinero ni que falta.',
  payment:'Registrar el cobro apenas paga o abona el pasajero. Evitar dejarlo para el final del día.',
  review:'El rendimiento es bajo. Pedí revisar por si quedó algún cobro sin cargar. No des por hecho un olvido.',
  close:'Hoy se cierra caja. Revisar cobros pendientes y, si hay saldo a rendir, depositar o transferir por alias.'
};
// Only derived categories can leave the server, never the ledger or exact figures.
function contextForAI(e){
  const net={empty:'Sin movimientos',positive:'Los ingresos cubren los gastos',even:'Ingresos y gastos iguales',
    negative:'Los gastos superan los ingresos'}[e.net];
  if(!net)return undefined;
  const state={resultado:net};
  if(typeof e.covered==='boolean'){
    state.gasto='Pendiente este mes';
    state.disponible=e.covered?'Alcanza después de gastos, rendiciones y otras reservas':'Todavía no se recomienda pagar con la caja';
  }
  if(e.kind==='close')state.cierre={remit:'Tiene saldo para rendir',clear:'Puede cerrar sin rendir dinero',
    check:'Hay que revisar la caja antes del cierre'}[e.closing];
  if(e.kind==='review')state.rendimiento='Bajo al comparar los ingresos con combustible y lavadero. Es posible que falte un cobro, no es seguro.';
  return state;
}

function goal(e){
  if(e.kind==='close'&&e.closing==='check')return 'Hoy revisar los cobros y los gastos antes del cierre. No pidas cerrar, pagar, depositar ni transferir.';
  if(e.kind==='close'&&e.closing==='clear')return 'Hoy revisar los cobros y cerrar caja. No sugieras depósito, transferencia, pago, rendición ni alias.';
  if(e.charge&&e.net)return 'Según el resumen elegí si conviene sugerir que pague pronto porque ya le alcanza, o solo recordar el pendiente sin mencionar el dinero. Para canon pendiente sin cobertura, sugerí ir separando.';
  return e.charge==='canon'&&e.kind==='pending'?'Sugerí ir separando para el canon a fin de mes.':guidances[e.kind];
}
function requestBody(e,tone,previous) {
  // Only a closed list of situations and previously validated anonymous copy.
  const avoid=previous.filter(r=>r.kind===e.kind && r.kind!=='manual' && r.template).slice(0,2).map(r=>r.template);
  return {model:MODEL,store:false,reasoning:{effort:'none'},max_output_tokens:135,
    instructions:[
      'Redactá un solo aviso corto de EXPLORA para un chofer de Puerto Iguazú. Voseo argentino, amable y cotidiano. Variá el inicio y el cierre. Usá una sola expresión de cortesía como máximo.',
      tone==='directo'?'Andá directo al pedido en una o dos frases.':'Usá un tono cercano, con expresiones como “fijate si”, “cuando puedas”, “así no se te junta”.',
      'Dirigite al chofer por su nombre solo una vez, escribiendo literalmente «{nombre},» al comienzo o entre comas. Respondé solo con el mensaje, sin comillas.',
      'Respetá el motivo y el objeto indicado. No agregues hechos, nombres, fechas, importes, porcentajes, números, amenazas, culpas, promesas, chistes, firma ni emojis.',
      'Usá el resumen interno solo para decidir qué sugerir. No describas las cuentas, los gastos ni las deducciones. Un cobro se registra cuando el pasajero paga, nunca al subir. Evitá repetir avisos anteriores. No uses punto y coma.'
    ].join(' '),
    input:JSON.stringify({resumenInterno:contextForAI(e),motivo:goal(e),
      asunto:articles[e.charge]||e.title,ejemplo:variants(e)[0],evitar:avoid})};
}
function acceptable(text,e,history) {
  if(typeof text!=='string'||text.length<26||text.length>238||text.split('{nombre}').length!==2||!/(?:^|,\s+|^¿)\{nombre\}(?:,|[.?!]|$)/u.test(text)||
    forbidden.test(text)||/[;]|(?:\b(?:superan|deducci[oó]n|restando|ganancia|p[eé]rdida|saldo negativo|super[aá]vit|d[eé]ficit)\b)/iu.test(text)||/[<>\[\]{}@*#]|(?:\b(?:sub[aeió]\w*|arrib\w*|abord\w*|olvid\w*|culpa|sanci[oó]n|multas?|bloque\w*|urgente|venc\w*|ayer|mañana|firmado|deuda|efectivo|idiota|boludo|david|alias:)\b)/iu.test(text.replace('{nombre}',''))||
    history.some(r=>r.template===text))return false;
  if(e.charge&&!text.toLowerCase().includes(articles[e.charge]))return false;
  if(e.kind!=='close'&&/deposit|depósit|transfer|alias|rendí |rendir/i.test(text))return false;
  const money=/alcanza|ya (?:te |se )?(?:da|pod[eé]s|puede)|suficiente|cubr[ií]s|cubr[ií]r|disponible/iu;
  switch(e.kind){
    case 'pending':return !money.test(text)&&!/no hay|no te da|falta plata|dinero|fondos|hoy es|sin saldo/i.test(text)&&
      (e.charge==='canon'?/separ|junt|guard/i.test(text):/paga|pagá|pendiente|abon/i.test(text));
    case 'ready':return money.test(text)&&!/no (?:te |se )?(?:da|alcanza|podés)|falta (?:plata|dinero)|no pag/i.test(text)&&/pag|abon/i.test(text);
    case 'review':return /rendimiento/i.test(text)&&/revis|fija|fijá|cheque|puede ser/i.test(text)&&/cobro|viaje|servicio/i.test(text);
    case 'payment':return /pasajero|cliente/i.test(text)&&/apenas|en cuanto|al momento|ni bien|cuando te pag/i.test(text)&&/pag[auó]|abon[aeó]/i.test(text)&&/carg|registr/i.test(text)&&!/al (?:terminar|final)|despu[eé]s de|antes de|al inicio/i.test(text);
    case 'close':{
      if(!/hoy/i.test(text)||!/caja/i.test(text)||!/cobr/i.test(text))return false;
      if(e.closing==='clear'||e.closing==='check'){
        if(/deposi|depósi|alias|transfer|pasar|mand[áa]|pag[aoá]|rend[íi]|envi[áa]|gir[áa]/i.test(text))return false;
        return e.closing==='clear'?/cerr|cierre/i.test(text):/revis|repas|fij[aá]|cheque/i.test(text)&&!/cerr[aá]|cerr[eé]/i.test(text);
      }
      return /cerr|cierre/i.test(text)&&/deposit|depósit/i.test(text)&&/alias/i.test(text)&&/si (?:hay|ten[eé]s|te |queda|qued[oó])/i.test(text);
    }
    default:return false;
  }
}
async function writeNotice({event,history=[],config,key,request=fetch}) {
  const fallback=(reason)=>({template:localText(event,history),source:'local',reason});
  if(event.kind==='manual'||event.kind==='limit')return {template:variants(event)[0],source:event.kind==='manual'?'admin':'fixed',reason:''};
  if(!config.ai)return fallback('disabled');
  if(!key)return fallback('unavailable');
  try {
    const response=await request('https://api.openai.com/v1/responses',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},signal:AbortSignal.timeout(8500),
      body:JSON.stringify(requestBody(event,config.tone,history))});
    const data=await response.json();
    if(!response.ok)return fallback(data?.error?.type==='insufficient_quota'||['insufficient_quota','credit_balance_exhausted'].includes(data?.error?.code)?'quota':'unavailable');
    const draft=data.output?.flatMap(x=>x.type==='message'?x.content:[]).find(x=>x.type==='output_text')?.text?.trim();
    if(data.status!=='completed'||!acceptable(draft,event,history))return fallback('invalid');
    return {template:draft,source:'ai',reason:''};
  } catch {return fallback('unavailable');}
}
module.exports={writeNotice,acceptable,requestBody,MODEL};
