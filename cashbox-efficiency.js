// Both dashboards use the same gauge, precision and definition of an open cycle.
const decimal=new Intl.NumberFormat('es-AR',{maximumFractionDigits:1});
export const ratio=(income,cost)=>income>0?(income-cost)/income*100:null;
export const percent=value=>value==null?'—':decimal.format(value)+'%';
export const gauge='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M3.6 18a10 10 0 1 1 16.8 0H3.6ZM12 14l5-5M6 13H5m14 0h-1M12 6V5"/></svg>';

export function compactIndicator(rate,{loading,error}={}){
  const label=error?'Rendimiento no disponible':loading?'Calculando rendimiento':
    'Rendimiento de la caja abierta · '+(rate==null?'Sin ingresos':percent(rate));
  return '<span class="mc-efficiency" role="img" title="'+label+'" aria-label="'+label+'"><span>'+gauge+percent(rate)+'</span></span>';
}

function driverReading(snapshot){
  if(!snapshot)return {rate:null,loading:true};
  const {revenue,fuelCents,washCents}=snapshot;
  const cents=Math.round(revenue*100);
  if(cents===0)return {rate:null};
  if(![cents,fuelCents,washCents].every(n=>Number.isSafeInteger(n)&&n>=0))
    return {rate:null,error:true};
  return {rate:ratio(cents,fuelCents+washCents)};
}

export function driverIndicator(snapshot){
  const reading=driverReading(snapshot);
  return compactIndicator(reading.rate,reading);
}

export function driverHelp(snapshot){
  const reading=driverReading(snapshot);
  const {rate}=reading;
  // Match the badge's precision, including when a value rounds up to a limit.
  const shown=Math.round(rate*10)/10;
  const band=rate==null || rate===100 ? null : shown<55 ? 'low' : shown<70 ? 'normal' : 'high';
  return {meaning:driverMeaning(reading),band};
}

function driverMeaning({rate,loading,error}){
  if(loading || error)return 'Este porcentaje muestra cuánto queda de lo que cobraste.';
  if(rate==null)return 'Registrá tu primer viaje para ver el rendimiento de tu caja.';
  if(rate<0)return 'Gastaste más en nafta y lavados de lo que recaudaste.';
  if(rate===0)return 'Gastaste toda la recaudación en nafta y lavados.';
  if(rate===100)return 'El 100% indica que todavía no registraste gastos de nafta ni lavados.';
  return 'De cada $100 que cobraste, quedan $'+decimal.format(rate)+'.';
}

// The driver endpoint returns only this account's current cycle. A device
// joining mid-cycle can recover the two totals without persisting trip details.
export async function openCosts(call,cycleId,expensesCents,current){
  let fuelCents=0,washCents=0,total=0,cursor;
  const cursors=new Set();
  do{
    const page=await call(cursor?{action:'history',cursor}:{action:'history'});
    if(!current() || page.cycleId!==cycleId || page.reset || !Array.isArray(page.items))return null;
    for(const row of page.items){
      if(row.kind!=='expense')continue;
      const cents=Math.round(-100*row.amount);
      if(!Number.isSafeInteger(cents)||cents<=0)return null;
      total+=cents;
      if(row.category==='combustible')fuelCents+=cents;
      if(row.category==='lavadero')washCents+=cents;
    }
    if(total>expensesCents)return null;
    cursor=page.nextCursor;
    if(cursor && cursors.has(cursor))return null;
    if(cursor)cursors.add(cursor);
  }while(cursor && total<expensesCents && current());
  return current()&&total===expensesCents?{fuelCents,washCents}:null;
}

export function trackOpenCosts({uid,call,active,online,refresh}){
  const key='explora:current-costs:v1';
  let saved,request,attempt=0,timer;
  try{saved=JSON.parse(localStorage.getItem(key));}catch{}
  function clear(){
    clearTimeout(timer);
    request=null;
    attempt=0;
  }
  function resolve(state){
    const box=state.snapshot;
    if(!box || state.authError){clear();return box;}
    const {cycleId,expenses,fuelCents,washCents}=box;
    const gross=Math.round(expenses*100);
    if(request && (request.cycleId!==cycleId||request.gross!==gross))clear();
    if(!gross || (Number.isSafeInteger(fuelCents)&&Number.isSafeInteger(washCents))){
      clear();
      if(saved?.uid===uid){
        saved=null;
        try{localStorage.removeItem(key);}catch{}
      }
      return box;
    }
    if(saved?.uid===uid && saved.cycleId===cycleId && saved.gross===gross &&
        [saved.fuelCents,saved.washCents].every(v=>Number.isSafeInteger(v)&&v>=0) &&
        saved.fuelCents+saved.washCents<=gross)
      return {...box,fuelCents:saved.fuelCents,washCents:saved.washCents};
    if(!request && online() && state.connected && !state.syncing && !state.queued.some(item=>!item.issue)){
      const ticket=request={cycleId,gross};
      const current=()=>active() && request===ticket && !state.authError &&
        state.snapshot?.cycleId===cycleId && state.snapshot.expenses===expenses;
      openCosts(call,cycleId,gross,current).catch(()=>null).then(costs=>{
        if(!current())return;
        if(!costs){
          timer=setTimeout(()=>{if(current()){request=null;refresh();}},Math.min(60000,3000*2**attempt++));
          return;
        }
        clear();
        saved={uid,cycleId,gross,...costs};
        try{localStorage.setItem(key,JSON.stringify(saved));}catch{}
        refresh();
      });
    }
    return box;
  }
  return {resolve,dispose:clear};
}
