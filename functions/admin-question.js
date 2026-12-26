'use strict';
const {MODEL}=require('./notice-writer');
const allowed=new Set([
  'a','abiertas','abierto','actividad','activos','alcanza','alto','aumento',
  'auto','autos','aviso','avisos','bajo','beneficio','caja','cajas',
  'cannon','canon','cantidad','cargar','cerro','chofer','choferes','cierre',
  'cierres','cobrar','cobro','cobros','combustible','como','compara','comparar',
  'comprobar','concesion','confirmar','consumo','corresponde','costo','cual','cuanta',
  'cuanto','cuantos','cubre','de','debe','deben','debenme','deja',
  'del','depositar','depositos','deuda','dinero','el','equipo','facturacion',
  'falta','ganan','ganancia','gasoil','gasolina','gasto','gastos','habilitacion',
  'hay','ingreso','ingresos','la','lavado','lavados','le','licencia',
  'mas','me','mejor','menos','mi','mio','nafta','neto',
  'olvidado','paga','pagar','pago','para','parte','patente','pendiente',
  'pendientes','peor','plata','por','queda','quedo','quien','quienes',
  'recaudacion','recaudado','recibir','rendiciones','rendimiento','rendir','resta','revisar',
  'rinde','rinden','rindio','saldo','se','seguro','seguros','servicio',
  'servicios','sin','subio','tengo','tiene','total','totales','trabajando',
  'transferencias','vehiculo'
]);
const intents=['balance','closures','ranking','low','fuel','net','income','expenses','seguro_auto','licencia','patente','canon','active','unknown'];
// The model only selects an intent. Never send a free-form question, identity,
// financial amount, profile or movement. The client calculates all totals.
async function interpret(words,key,request=fetch){
  const clean=Array.isArray(words)?words.slice(0,40).filter(w=>typeof w==='string'&&allowed.has(w)):[];
  if(!key||!clean.length)return {intent:null};
  try{
    const response=await request('https://api.openai.com/v1/responses',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},signal:AbortSignal.timeout(6500),
      body:JSON.stringify({model:MODEL,store:false,reasoning:{effort:'none'},max_output_tokens:40,
        instructions:'Clasificá las palabras de una consulta del administrador. Devolvé una sola etiqueta exacta. balance = cuánto me falta recibir, closures = cierres o rendiciones, ranking = mejor rendimiento, low = bajas o revisar cobros, fuel = combustible, net = ganancia neta, income = recaudación, expenses = gastos, active = choferes con actividad. Para cubrir gastos mensuales usá seguro_auto, licencia, patente o canon. Para otros temas unknown.',
        input:clean.join(' ')})});
    if(!response.ok)return {intent:null};
    const data=await response.json();
    const result=data.output?.flatMap(x=>x.type==='message'?x.content:[]).find(x=>x?.type==='output_text')?.text?.trim();
    return {intent:data.status==='completed'&&intents.includes(result)?result:null};
  } catch{return {intent:null};}
}
module.exports={interpret};
