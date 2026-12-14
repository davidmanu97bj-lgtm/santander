import {escapeUi as esc} from './explora-ui.js?v=20261204-caja-chofer';
import {openCashboxBalance} from './cashbox-balance.js?v=20261213-saldo';
import {gauge,ratio,percent,compactIndicator} from './cashbox-efficiency.js?v=20261214-tablero';
import {modelOf,displayCar} from './fleet.js?v=20261214-tablero';

const price=new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});
const pesos=value=>'$'+price.format(value);
const dates=new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const methods={deposit:'Depósito Santander',transfer:'Transferencia por alias'};
const icon=path=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="'+path+'"/></svg>';
const check=icon('M4 12l5 5L20 6'),cross=icon('M6 6l12 12M6 18L18 6');
const paper=icon('M6 2h8l5 5v15H5V2h1m8 0v6h5M9 12h6m-6 4h4');
const next=icon('M9 5l7 7-7 7');
const pending=row=>!row.reviewStatus||row.reviewStatus==='pending';
const cycle=row=>row.cycleId||row.id;
const when=row=>Number.isFinite(row.closedAtMs)?dates.format(row.closedAtMs):'';
const statusText=row=>row.reviewStatus==='accepted'?'Aceptado':row.reviewStatus==='rejected'?'Rechazado · Esperando corrección':row.correctedAtMs?'Corregido':'Por revisar';
const initials=name=>String(name||'').trim().split(/\s+/).slice(0,2).map(part=>part[0]).join('').toUpperCase();

export function assignedVehicle(profile,vehicles=[]){
  const id=profile.vehicleId||profile.vehiculoId||profile.assignedVehicleId;
  if(!id&&profile.vehicleModelKey===null&&profile.patente===null)return {name:'',plate:''};
  const plate=String(profile.patente||profile.vehiclePlate||profile.plate||profile.dominio||profile.autoPatente||'').trim().toUpperCase();
  const record=(id?vehicles.find(v=>v.id===id):vehicles.find(v=>(profile.id && v.currentDriverDocumentId===profile.id) ||
    (v.currentDriverUid && [profile.id,profile.authUid,profile.uid].includes(v.currentDriverUid))))||{};
  const tag=String(record.patente||record.plate||plate).trim().toUpperCase();
  const title=record.nombre||record.name||[record.marca||record.brand,record.modelo||record.model].filter(Boolean).join(' ')||
    profile.vehicleDisplayName||profile.vehicleName||profile.vehiculoNombre||profile.autoNombre||profile.modelo||profile.vehicleModel||profile.autoModelo;
  // Older profiles and vehicles stored the year in the display name.
  const model=modelOf(record.vehicleModelKey||profile.vehicleModelKey)||
    (title && modelOf(displayCar({vehicleDisplayName:title}).model));
  if(model && (record.vehicleModelKey||profile.vehicleModelKey||/\b(?:19|20)\d{2}\b/.test(title)))
    return {name:model.name,plate:tag};
  const name=String(title||(/^AB\s*893\s*QO$/.test(tag)?'Cruze':''))
    .replace(/(?:[-–—·,|/]\s*)?(?:\(\s*)?\b(?:19|20)\d{2}\b(?:\s*\))?/g,' ')
    .replace(/^\s*[-–—·,|/]/,'').replace(/\s+/g,' ').trim();
  return {name,plate:tag};
}

// The server assigns this reserved UID when creating a trial account.
// Display the distinction even before the driver's first cashbox exists.
const trialUid=uid=>/^explora_trial_[a-f0-9]{32}$/.test(uid);
export function trialBadge(uid){
  return trialUid(uid)
    ? '<small class="admin-trial-badge">Prueba · Sin facturas</small>' : '';
}

function amounts(period){
  const {revenueCents,fuelCents,washCents}=period||{};
  if(![revenueCents,fuelCents,washCents].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
  const cost=fuelCents+washCents;
  return {cycleId:period.cycleId,openedAtMs:period.openedAtMs,closedAtMs:period.closedAtMs,
    revenueCents,fuelCents,washCents,cost,rate:ratio(revenueCents,cost)};
}

// Only active accounts contribute. Pool their amounts, not their percentages.
export function driverEfficiencies(accounts,{asOf,rows}){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(asOf)||!Number.isFinite(Date.parse(asOf))||!Array.isArray(rows))throw Error('Informe incompleto');
  const reports=new Map(rows.map(row=>[row.uid,row]));
  const byDriver=new Map(),seen=new Set();
  const zero={revenueCents:0,fuelCents:0,washCents:0};
  let income=0,cost=0,count=0;
  for(const driver of accounts){
    const uid=driver.authUid||driver.uid;
    if(!driver.uid||seen.has(uid))continue;
    const row=reports.get(uid)??{};
    seen.add(uid);
    const trial=Boolean(row.trial||trialUid(uid)||trialUid(driver.uid));
    // A closure can arrive while the report is in flight. Never reuse that
    // cycle's data on the new card or in the rest of the team's comparison.
    const id=driver.cashbox?.cycleId;
    const current=amounts(id&&row.current?.cycleId===id?row.current:{...zero,cycleId:id,openedAtMs:driver.cashbox?.openedAtMs});
    const previous=amounts(row.history?.find(item=>item.cycleId&&item.cycleId!==id));
    if(!trial&&current?.revenueCents){
      income+=current.revenueCents;
      cost+=current.cost;
      count++;
    }
    byDriver.set(driver.uid,{trial,current,previous});
  }
  for(const entry of byDriver.values()){
    if(entry.trial)continue;
    const own=entry.current?.revenueCents?entry.current:null;
    entry.peerCount=count-(own?1:0);
    entry.peerRate=ratio(income-(own?.revenueCents||0),cost-(own?.cost||0));
  }
  return {asOf,byDriver};
}

function efficiencyIndicator(driver,report,compact){
  const active=report.byDriver?.get(driver.uid)?.current;
  const rate=active?.cycleId===driver.cashbox?.cycleId?active?.rate:null;
  if(compact)return compactIndicator(rate,report);
  const value=report.error?'Reintentar':percent(rate);
  const label=report.loading?'Calculando rendimiento':report.error?'Volver a consultar el rendimiento':'Ver rendimiento';
  return `<button type="button" class="mc-efficiency" data-admin-efficiency="${esc(driver.uid)}"
    ${report.loading?'disabled':report.error?'':'aria-haspopup="dialog"'} title="${label} · Caja abierta"
    aria-label="${label} de ${esc(driver.name)}${rate==null?'':', '+value}, caja abierta">
    <span>${gauge}${value}</span></button>`;
}

export function driverVehicle(driver,report,compact=false){
  const {name,plate}=driver.vehicle||{};
  return `<div class="mc-car">${esc(name||(!plate?'Sin vehículo asignado':''))}
    <span class="mc-tags">${plate?`<b>${esc(plate)}</b>`:''}${report?efficiencyIndicator(driver,report,compact):''}</span></div>`;
}
function identity(driver,report){
  return `<div class="mc-identity">
    <span class="mc-avatar" aria-hidden="true">${esc(initials(driver.name))}</span>
    <div><h2>${esc(driver.name)}</h2>${trialBadge(driver.authUid||driver.uid)}${driverVehicle(driver,report,true)}</div>
  </div>`;
}

function efficiencyDetails(driver,report){
  const entry=report.byDriver.get(driver.uid);
  if(!entry?.current||entry.current.cycleId!==driver.cashbox?.cycleId)return '<p>Sin datos de rendimiento para esta caja.</p>';
  const {trial,current,previous,peerCount,peerRate}=entry;
  const {rate,revenueCents,fuelCents,washCents,cost}=current;
  const row=(label,value,detail='')=>`<div><dt>${label}${detail?`<small>${detail}</small>`:''}</dt><dd>${value}</dd></div>`;
  const money=cents=>pesos(cents/100);
  return `<div class="mc-rate">
    <div>Caja abierta${current.openedAtMs?`<small>Desde el ${dates.format(current.openedAtMs)}</small>`:''}</div>
    <strong>${percent(rate)}</strong>
  </div>
  <p>${rate==null?'Sin ingresos en esta caja. El porcentaje se calcula desde el primer ingreso.':'Porcentaje de los ingresos de esta caja que queda después de pagar solo combustible y lavados.'}</p>
  <dl class="mc-breakdown">
    ${row('Ingresos',money(revenueCents))}
    ${row('Combustible',money(fuelCents))}
    ${row('Lavados',money(washCents))}
    ${row('Después de esos gastos',money(revenueCents-cost))}
  </dl>
  <h3>Comparación</h3>
  <dl class="mc-breakdown">
    ${row('Último cierre',percent(previous?.rate),previous?when(previous):'Sin cierres anteriores')}
    ${trial?'':row('Otros choferes',percent(peerRate),peerCount?
      'Cajas abiertas · '+peerCount+(peerCount===1?' chofer':' choferes'):'Sin otros choferes con ingresos')}
  </dl>
  ${trial?'<p>Esta cuenta de prueba queda fuera de la comparación con el equipo.</p>':
    peerCount?'<p>El porcentaje del resto se calcula sobre los ingresos, el combustible y los lavados de sus cajas abiertas.</p>':''}`;
}

export function openDriverEfficiency({driver,report,current,mount}){
  if(!current()||!report?.byDriver)return null;
  const modal=document.createElement('dialog');
  modal.className='mc-dialog mc-performance';
  modal.setAttribute('aria-label','Rendimiento de '+driver.name);
  modal.innerHTML=`<header><strong>Rendimiento</strong><button type="button" aria-label="Cerrar rendimiento">${cross}</button></header>
    <div class="mc-scroll">${identity(driver)}${efficiencyDetails(driver,report)}</div>`;
  function close(){
    if(modal.open)modal.close();
    modal.remove();
  }
  modal.querySelector('button').onclick=close;
  modal.onclose=close;
  mount.append(modal);
  modal.showModal();
  return {close,current:()=>modal.open&&current()};
}
function actions(row,choice=''){
  const id=esc(cycle(row));
  return `<div class="mc-actions">
    <button type="button" data-review-cycle="${id}" data-decision="rejected">${cross}${choice==='rejected'?'Confirmar rechazo':'Rechazar'}</button>
    <button type="button" data-review-cycle="${id}" data-decision="accepted">${check}${choice==='accepted'?'Confirmar':'Aceptar'}</button>
  </div>`;
}
function closureMarkup(row){
  const id=esc(cycle(row)),canReview=pending(row);
  const count=Number(row.depositCents>0)+Number(row.transferCents>0);
  return `<div class="mc-closure">
    <div class="mc-meta"><span class="${esc(row.reviewStatus||'pending')}">${statusText(row)}</span><time>${when(row)}</time></div>
    ${row.reviewStatus==='accepted'?'':`<div class="mc-total"><span>Total rendido</span><strong>${pesos(row.remitted)}</strong></div>`}
    <button type="button" class="mc-proofs" data-review-cycle="${id}" aria-haspopup="dialog">${paper}
      <span>${count===2?'2 comprobantes':count===1?'1 comprobante':'Ver comprobantes'}</span>${next}</button>
    ${canReview?actions(row):''}
  </div>`;
}
export function renderMobileDrivers(state,report){
  if(!state.authorized||!state.ready)return '<div class="admin-driver-empty">Buscando cajas…</div>';
  const groups=new Map();
  for(const row of state.cashboxClosures||[]){
    if(!row.driverUid||!cycle(row)||row.status!=='closed'||!Number.isFinite(row.remitted)||row.remitted<=0)continue;
    if(!groups.has(row.driverUid))groups.set(row.driverUid,[]);
    groups.get(row.driverUid).push(row);
  }
  return state.accounts.filter(d=>d.uid).map(driver=>{
    const rows=(groups.get(driver.uid)||[]).sort((a,b)=>b.closedAtMs-a.closedAtMs);
    const active=rows.filter(row=>pending(row)||row.reviewStatus==='rejected');
    const latest=active.length?active:rows.slice(0,1);
    const {amountDue:due}=openCashboxBalance(driver.cashbox);
    return {driver,latest,due,priority:active.some(pending)?0:active.length?1:2};
  }).sort((a,b)=>a.priority-b.priority||a.driver.name.localeCompare(b.driver.name,'es')).map(({driver,latest,due})=>
    `<article class="mc-card" aria-label="Caja de ${esc(driver.name)}">
      ${identity(driver,report)}
      <div class="mc-total mc-open"><span>Total a rendir</span><strong>${pesos(due)}</strong></div>
      ${latest.map(closureMarkup).join('')}
    </article>`).join('')||'<p class="admin-driver-empty">No hay choferes activos.</p>';
}

// A payment from an older, partially settled cycle can have several entries.
// Verify the full cycle before displaying any private attachment or accepting it.
export function reviewFiles(closure,items){
  if(!Array.isArray(items)||!items.length)throw Error('Cierre sin comprobantes');
  const files=[],ids=new Set();
  let total=0,deposit=0;
  for(const row of items){
    if(row.cycleId!==cycle(closure)||row.status!=='submitted'||!row.id||ids.has(row.id)||
       (row.reviewVersion!=null && row.reviewVersion!==(closure.reviewVersion||0))||
       (row.reviewStatus && row.reviewStatus!==(closure.reviewStatus||'pending')))throw Error('Cierre actualizado');
    ids.add(row.id);
    for(const [kind,label] of Object.entries(methods)){
      const amount=row[kind+'Cents'];
      if(!Number.isSafeInteger(amount)||amount<0)throw Error('Importe inválido');
      if(amount)files.push({remittanceId:row.id,kind,label,amount});
      if(kind==='deposit')deposit+=amount;
      total+=amount;
    }
  }
  if(!Number.isSafeInteger(total)||!files.length||total!==Math.round(closure.remitted*100))throw Error('Cierre incompleto');
  if((closure.depositCents!=null && closure.depositCents!==deposit)||
     (closure.transferCents!=null && closure.transferCents!==total-deposit))throw Error('Los medios cambiaron');
  return files;
}

export function openClosureReview({driver,closure,decision,call,current,mount}){
  if(!current()||driver.uid!==closure.driverUid||!cycle(closure))return null;
  const cycleId=cycle(closure),reviewVersion=closure.reviewVersion||0;
  const canReview=pending(closure)&&closure.remitted>0;
  const modal=document.createElement('dialog');
  modal.className='mc-dialog mc-review';
  modal.setAttribute('data-multiple',String(closure.depositCents>0&&closure.transferCents>0));
  modal.setAttribute('aria-label','Cierre de '+driver.name);
  modal.innerHTML=`<header>${identity(driver)}<button type="button" data-dismiss aria-label="Cerrar revisión">${cross}</button></header>
    <div class="mc-scroll" tabindex="0" role="region" aria-label="Detalle del cierre">
      <div class="mc-review-total">
        <div><strong>Cierre de caja</strong><time>${when(closure)}</time></div>
        <div class="mc-review-sum"><span>Total rendido</span><b>${pesos(closure.remitted)}</b></div>
        <div class="mc-review-state">
          <span class="${esc(closure.reviewStatus||'pending')}">${statusText(closure)}</span>
          <span data-file-count></span>
        </div>
      </div>
      <div class="mc-files" role="group" aria-label="Comprobantes"></div>
    </div>
    <footer>
      <p role="status"></p>
      <button data-retry type="button" hidden>Volver a intentar</button>
      ${canReview?actions(closure,decision):''}
    </footer>`;
  const find=selector=>modal.querySelector(selector),note=find('[role=status]'),host=find('.mc-files'),retry=find('[data-retry]');
  const count=find('[data-file-count]'),footer=find('footer');
  let disposed=false,sending=false,ready=false,generation=0;
  const urls=new Set();
  const active=()=>!disposed&&current();
  function release(){
    generation++;
    host.replaceChildren();
    for(const url of urls)URL.revokeObjectURL(url);
    urls.clear();
  }
  function close(){
    if(disposed)return;
    disposed=true;
    release();
    if(modal.open)modal.close();
    modal.remove();
  }
  function enable(value){
    ready=value;
    for(const button of modal.querySelectorAll('[data-decision]'))button.disabled=!ready||sending;
  }
  function error(message){
    enable(false);
    host.setAttribute('aria-busy','false');
    footer.hidden=false;
    note.textContent=message;
    retry.hidden=false;
  }
  async function load(){
    if(!active())return close();
    release();enable(false);
    count.textContent='';
    retry.hidden=true;
    if(!closure.remitted){note.textContent='Cierre sin saldo para rendir.';return;}
    host.setAttribute('aria-busy','true');
    note.textContent='Buscando comprobantes…';
    const ticket=generation;
    const live=()=>ticket===generation&&active();
    try{
      const data=await call({action:'list',driverUid:driver.uid,cycleId});
      if(!live())return;
      const files=reviewFiles(closure,data.items);
      modal.setAttribute('data-multiple',String(files.length>1));
      count.textContent=files.length+(files.length===1?' comprobante':' comprobantes');
      host.innerHTML=files.map(file=>`<section><div><strong>${paper}${file.label}</strong><b>${pesos(file.amount/100)}</b></div>
        <div class="mc-media"></div></section>`).join('');
      const places=host.querySelectorAll('.mc-media');
      let failed=false;
      await Promise.all(files.map(async(file,index)=>{
        const result=await call({action:'proof',driverUid:driver.uid,cycleId,remittanceId:file.remittanceId,kind:file.kind});
        const {url,contentType}=result||{};
        if(!url?.startsWith('blob:'))throw Error();
        if(!live()){URL.revokeObjectURL(url);return;}
        urls.add(url);
        const pdf=contentType==='application/pdf';
        if(!pdf&&!['image/jpeg','image/png','image/webp'].includes(contentType))throw Error();
        const link=document.createElement('a');
        link.href=url;link.target='_blank';link.rel='noopener noreferrer';
        link.textContent=pdf?'Abrir PDF completo ↗':'Ampliar foto ↗';
        link.setAttribute('aria-label',(pdf?'Abrir PDF':'Ampliar foto')+' de '+file.label+' por '+pesos(file.amount/100)+' en otra pestaña');
        const media=document.createElement(pdf?'iframe':'img');
        media.setAttribute(pdf?'title':'alt','Comprobante de '+file.label);
        media.onerror=()=>{if(live()){failed=true;error('No se pudo mostrar un comprobante.');}};
        media.src=url;
        if(pdf)places[index].append(media,link);
        else{
          link.prepend(media);
          places[index].append(link);
          // The blob may have arrived even if the photo is corrupt.
          if(media.decode)await media.decode();
        }
      }));
      if(!live()||failed)return;
      host.setAttribute('aria-busy','false');
      footer.hidden=!canReview;
      note.textContent=canReview?'Si rechazás el cierre, el chofer puede corregir los comprobantes sin volver a pagar.':'';
      enable(true);
    }catch{if(live())error('No se pudo verificar el cierre. Revisá la conexión o volvé a abrirlo.');}
  }
  async function resolve(value){
    if(!ready||sending||!active()||!pending(closure)||!['accepted','rejected'].includes(value))return;
    sending=true;
    enable(false);
    note.textContent='Guardando revisión…';
    try{
      const result=await call({action:'review',driverUid:driver.uid,cycleId,reviewVersion,decision:value});
      if(!active())return close();
      if(result?.cycleId!==cycleId||result.reviewStatus!==value)throw Error();
      close();
    }catch{
      sending=false;
      if(active())error('No se pudo confirmar la revisión. Actualizá los comprobantes antes de reintentar.');
    }
  }
  for(const button of modal.querySelectorAll('[data-decision]'))button.onclick=()=>resolve(button.dataset.decision);
  find('[data-dismiss]').onclick=close;
  modal.onclose=close;
  retry.onclick=load;
  mount.append(modal);
  modal.showModal();
  void load();
  return {close,current:active,cycleId,reviewVersion};
}
