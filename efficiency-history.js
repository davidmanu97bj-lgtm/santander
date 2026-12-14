import {escapeUi as esc} from './explora-ui.js?v=20261204-caja-chofer';

const zone='America/Argentina/Buenos_Aires';
const monthKey=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit'});
const monthName=new Intl.DateTimeFormat('es-AR',{timeZone:zone,year:'numeric',month:'long'});
const when=new Intl.DateTimeFormat('es-AR',{timeZone:zone,dateStyle:'short',timeStyle:'short'});
const number=new Intl.NumberFormat('es-AR',{maximumFractionDigits:1});
const pesos=new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',minimumFractionDigits:0,maximumFractionDigits:2});
const pct=n=>n==null?'—':number.format(n)+'%';
const money=n=>pesos.format(n/100);
const rate=(gross,cost)=>gross>0?100*(gross-cost)/gross:null;
const trialUid=uid=>/^explora_trial_[a-f0-9]{32}$/.test(uid);

// Group only actual closures. The current vehicle may differ from the one
// used at the time, so do not append today's license plate to old records.
export function closureHistory(accounts,rows){
  const drivers=new Map(accounts.map(d=>[d.authUid||d.uid,d]));
  const team=new Map(),individual=new Map(),history=[],seen=new Set();
  function count(map,key,revenue,cost){
    if(!map.has(key))map.set(key,{gross:0,cost:0});
    const total=map.get(key);
    total.gross+=revenue;
    total.cost+=cost;
  }
  for(const item of rows){
    const driver=drivers.get(item.uid);
    if(!driver)continue;
    const trial=Boolean(item.trial||trialUid(item.uid)||trialUid(driver.uid));
    for(const closed of item.history||[]){
      const {cycleId,revenueCents:gross,fuelCents:fuel,washCents:wash,closedAtMs:time}=closed;
      if(!cycleId||seen.has(cycleId)||!Number.isFinite(time)||time<=0||
        ![gross,fuel,wash].every(n=>Number.isSafeInteger(n)&&n>=0))continue;
      seen.add(cycleId);
      const month=monthKey.format(time),cost=fuel+wash;
      history.push({uid:driver.uid,name:driver.name,trial,month,time,gross,fuel,wash,rate:rate(gross,cost)});
      if(!trial && gross>0){
        count(team,month,gross,cost);
        count(individual,month+'/'+driver.uid,gross,cost);
      }
    }
  }
  history.sort((a,b)=>b.time-a.time);
  const prior=new Map();
  for(let i=history.length-1;i>=0;i--){
    const row=history[i];
    row.previous=prior.get(row.uid)??null;
    prior.set(row.uid,row.rate);
    const group=team.get(row.month),own=individual.get(row.month+'/'+row.uid);
    row.peers=group&&!row.trial?rate(group.gross-(own?.gross||0),group.cost-(own?.cost||0)):null;
  }
  return history;
}

export function mountEfficiencyHistory(host){
  let driver='',month='',limit=35,data,fail=false,retry,lastState,rendered;
  function reset(){
    host.replaceChildren();
    data=lastState=rendered=null;
    driver=month='';
    fail=false;
    limit=35;
  }
  function render(state){
    if(!state?.authorized||!state.ready||state.compact)return reset();
    if(rendered===state)return;
    lastState=rendered=state;
    if(fail||!data){
      host.innerHTML=fail?'<p role="status">No se pudo consultar el historial.</p><button class="admin-outline" data-retry type="button">Reintentar</button>':
        '<p role="status">Consultando las cajas cerradas…</p>';
      return;
    }
    const all=closureHistory(state.accounts,data.rows);
    const months=new Map(all.map(r=>[r.month,monthName.format(r.time)]));
    const trialIds=new Set(data.rows.filter(r=>r.trial).map(r=>r.uid));
    if(!months.has(month))month='';
    if(!state.accounts.some(d=>d.uid===driver))driver='';
    const options=state.accounts.map(d=>{
      const trial=trialIds.has(d.authUid||d.uid)||trialUid(d.authUid||d.uid);
      return `<option value="${esc(d.uid)}" ${driver===d.uid?'selected':''}>${esc(d.name)}${trial?' · Prueba':''}</option>`;
    }).join('');
    const rows=all.filter(r=>(driver?r.uid===driver:!r.trial)&&(!month||month===r.month));
    const table=rows.slice(0,limit).map(r=>`<tr>
      <td><strong>${esc(r.name)}</strong>${r.trial?'<small>Prueba</small>':''}</td>
      <td>${when.format(r.time)}</td>
      <td class="number">${money(r.gross)}</td><td class="number">${money(r.fuel)}</td><td class="number">${money(r.wash)}</td>
      <td class="number"><strong class="eh-rate">${pct(r.rate)}</strong></td>
      <td class="number">${pct(r.previous)}</td><td class="number">${pct(r.peers)}</td>
    </tr>`).join('');
    host.innerHTML=`<div class="admin-surface">
      <div class="admin-section-label"><div><h2>Cajas cerradas</h2>
      <p>Porcentaje de los ingresos que queda después de descontar combustible y lavados.</p></div>
      <span>${rows.length} ${rows.length===1?'cierre':'cierres'}</span></div>
      <div class="admin-filters">
        <label>Chofer<select data-pick="driver"><option value="">Todos los choferes</option>${options}</select></label>
        <label>Mes del cierre<select data-pick="month"><option value="">Todos los meses</option>${Array.from(months,([key,label])=>`<option value="${key}" ${key===month?'selected':''}>${label}</option>`).join('')}</select></label>
      </div>
      ${table?`<div class="admin-table-scroll" tabindex="0"><table class="admin-table" aria-label="Rendimiento de cada cierre">
        <thead><tr><th>Chofer</th><th>Cierre</th>${['Ingresos','Combustible','Lavados','Rendimiento','Cierre anterior','Otros del mes'].map(name=>`<th class="number">${name}</th>`).join('')}</tr></thead>
        <tbody>${table}</tbody></table></div>
        ${rows.length>limit?'<button type="button" class="admin-outline" data-more>Ver más cierres</button>':''}
        <p class="eh-note">El cierre anterior es del mismo chofer. Para comparar con los demás, se suman sus ingresos y gastos de las cajas cerradas ese mes con ingresos. Se excluyen las cuentas de prueba. La raya indica que faltan datos o ingresos.</p>`:
        '<p class="admin-empty-state">No hay cierres para esta selección.</p>'}
    </div>`;
  }
  function repaint(){
    rendered=null;
    if(lastState)render(lastState);
  }
  host.onchange=event=>{
    const key=event.target.dataset.pick;
    if(key==='month')month=event.target.value;
    else if(key==='driver')driver=event.target.value;
    else return;
    limit=35;
    repaint();
    host.querySelector('[data-pick="'+key+'"]')?.focus({preventScroll:true});
  };
  host.onclick=event=>{
    if(event.target.closest('[data-more]')){limit+=35;repaint();}
    if(event.target.closest('[data-retry]')){fail=false;repaint();retry?.();}
  };
  return {render,reset,bindRetry:fn=>{retry=fn;},
    error(){data=null;fail=true;repaint();},
    update(raw,state){
      if(!state.authorized||!state.ready||state.compact)return reset();
      data=raw;fail=false;rendered=null;
    }};
}
