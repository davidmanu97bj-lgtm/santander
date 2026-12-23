'use strict';
const {variants,localText,forbidden,articles}=require('./notice-policy');
const MODEL='gpt-6-luna';
const guidances={
  ready:'Incluí literalmente «ya te alcanza para pagar» y el asunto del gasto. Sugerí aprovechar para pagarlo pronto con un tono amable. No exijas el pago ni inventes un vencimiento.',
  pending:'Mencioná el asunto y la palabra «pendiente». Recordá pagarlo este mes sin hablar de si alcanza ni sugerir que separe dinero.',
  payment:'Pedí cargar el cobro apenas paga el pasajero. Mencioná solo el momento correcto y que así se evitan confusiones.',
  review:'El rendimiento es bajo. Pedí revisar por si quedó algún cobro sin cargar. No des por hecho un olvido.',
  close:'Mencioná hoy, el cierre de caja, revisar cobros pendientes y la opción «si queda saldo, depositá o transferí por alias».'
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
  if(e.kind==='close'&&e.closing!=='remit')delete state.resultado;
  if(e.kind==='close')state.cierre={remit:'Tiene saldo para rendir',clear:'Solo revisar cobros y cerrar',
    check:'Hay que revisar la caja antes del cierre'}[e.closing];
  if(e.kind==='review')state.rendimiento='Bajo al comparar los ingresos con combustible y lavadero. Es posible que falte un cobro, no es seguro.';
  return state;
}

const coveragePhrases=['ya te alcanza para pagar','con lo que hay en caja ya podés pagar','ya tenés para pagar','ya te da para pagar'];
const hasCoverage=text=>coveragePhrases.some(s=>text.toLowerCase().includes(s));
function goal(e,previous){
  if(e.kind==='ready'){
    const seen=previous.filter(r=>r.kind==='ready').slice(0,3);
    const offset=Math.max(0,['seguro_auto','licencia','canon','patente'].indexOf(e.charge));
    const options=coveragePhrases.slice(offset).concat(coveragePhrases.slice(0,offset));
    const phrase=options.find(p=>!seen.some(h=>h.template?.toLowerCase().includes(p)))||options[0];
    return guidances.ready.replace('ya te alcanza para pagar',phrase);
  }
  if(e.kind==='close'&&e.closing==='check')return 'Incluí «hoy», «caja» y «cobros». Sugerí revisar antes del cierre. No pidas cerrar, pagar, depositar ni transferir.';
  if(e.kind==='close'&&e.closing==='clear')return 'Pedí revisar los cobros pendientes y cerrar caja hoy. Incluí «hoy», «cobros» y «caja». Omití toda referencia al saldo, a gastos o a rendir dinero.';
  return e.charge==='canon'&&e.kind==='pending'?'Sugerí ir separando para el canon a fin de mes.':guidances[e.kind];
}
function requestBody(e,tone,previous) {
  // Only a closed list of situations and previously validated anonymous copy.
  const avoid=previous.filter(r=>r.kind===e.kind && r.kind!=='manual' && r.template).slice(0,2).map(r=>r.template);
  return {model:MODEL,store:false,reasoning:{effort:'none'},max_output_tokens:135,
    instructions:[
      'Redactá un solo aviso corto de EXPLORA para un chofer de Puerto Iguazú. Voseo argentino, amable y cotidiano. Variá el inicio y el cierre. Usá una sola expresión de cortesía como máximo.',
      tone==='directo'?'Andá directo al pedido en una o dos frases.':'Usá un tono cercano, natural, sin muletillas ni fórmulas repetidas.',
      'Dirigite al chofer por su nombre solo una vez, escribiendo literalmente «{nombre},» al comienzo o entre comas. Respondé solo con el mensaje, sin comillas.',
      'Respetá el motivo y el objeto indicado. No agregues hechos, nombres, fechas, importes, porcentajes, números, amenazas, culpas, promesas, chistes, firma ni emojis.',
      'El resumen interno determina el motivo. Cumplí todas las instrucciones del motivo, incluidas las palabras obligatorias. No compartas los cálculos. Un cobro se registra cuando el pasajero paga, nunca al subir. Evitá repetir avisos anteriores. No uses punto y coma.'
    ].join(' '),
    input:JSON.stringify({resumenInterno:contextForAI(e),motivo:goal(e,previous),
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
    case 'pending':return !hasCoverage(text)&&!money.test(text)&&!/no hay|no te da|falta plata|dinero|fondos|hoy es|sin saldo/i.test(text)&&
      (e.charge==='canon'?/separ|junt|guard/i.test(text):/paga|pagá|pendiente|abon/i.test(text));
    case 'ready':return hasCoverage(text)&&!/no (?:te |se )?(?:da|alcanza|podés)|falta (?:plata|dinero)|no pag|si ya (?:te|tenés)|no sé si|quizás|todavía no/i.test(text);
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
    if(data.status!=='completed'||!acceptable(draft,event,history)){
      if(data.status==='completed'&&typeof draft==='string'&&event.kind==='ready'&&!hasCoverage(draft)&&!forbidden.test(draft))return fallback('coverage');
      return fallback('invalid');
    }
    return {template:draft,source:'ai',reason:''};
  } catch {return fallback('unavailable');}
}
module.exports={writeNotice,acceptable,requestBody,MODEL};
