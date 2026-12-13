import {escapeUi as esc} from './explora-ui.js?v=20261204-caja-chofer';
import {openCashboxBalance} from './cashbox-balance.js?v=20261213-saldo';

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
  const plate=String(profile.patente||profile.vehiclePlate||profile.plate||profile.dominio||profile.autoPatente||'').trim().toUpperCase();
  const record=(id?vehicles.find(v=>v.id===id):vehicles.find(v=>(profile.id && v.currentDriverDocumentId===profile.id) ||
    (v.currentDriverUid && [profile.id,profile.authUid,profile.uid].includes(v.currentDriverUid))))||{};
  const tag=String(record.patente||record.plate||plate).trim().toUpperCase();
  const title=record.nombre||record.name||[record.marca||record.brand,record.modelo||record.model].filter(Boolean).join(' ')||
    profile.vehicleDisplayName||profile.vehicleName||profile.vehiculoNombre||profile.autoNombre||profile.modelo||profile.vehicleModel||profile.autoModelo;
  return {name:String(title||(/^AB\s*893\s*QO$/.test(tag)?'Cruze':'')).trim(),plate:tag};
}

// The server assigns this reserved UID when creating a trial account.
// Display the distinction even before the driver's first cashbox exists.
export function trialBadge(uid){
  return /^explora_trial_[a-f0-9]{32}$/.test(uid)
    ? '<small class="admin-trial-badge">Prueba · Sin facturas</small>' : '';
}

function identity(driver){
  const {name,plate}=driver.vehicle||{};
  return `<div class="mc-identity">
    <span class="mc-avatar" aria-hidden="true">${esc(initials(driver.name))}</span>
    <div><h2>${esc(driver.name)}</h2>${trialBadge(driver.uid)}<div class="mc-car">${esc(name||(!plate?'Sin vehículo asignado':''))}
      ${plate?`<b>${esc(plate)}</b>`:''}</div></div>
  </div>`;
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
export function renderMobileDrivers(state){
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
      ${identity(driver)}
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
  const modal=document.createElement('dialog');
  modal.className='mc-dialog';
  modal.setAttribute('aria-label','Cierre de '+driver.name);
  modal.innerHTML=`<header><strong>Cierre de caja</strong><button type="button" data-dismiss aria-label="Cerrar revisión">${cross}</button></header>
    <div class="mc-scroll">
      ${identity(driver)}
      <div class="mc-meta"><span class="${esc(closure.reviewStatus||'pending')}">${statusText(closure)}</span><time>${when(closure)}</time></div>
      <div class="mc-total"><span>Total rendido</span><strong>${pesos(closure.remitted)}</strong></div>
      <div class="mc-files"></div>
      <p role="status"></p>
      <button data-retry type="button" hidden>Volver a intentar</button>
    </div>
    ${pending(closure)&&closure.remitted>0?actions(closure,decision):''}`;
  const find=selector=>modal.querySelector(selector),note=find('[role=status]'),host=find('.mc-files'),retry=find('[data-retry]');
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
    note.textContent=message;
    retry.hidden=false;
  }
  async function load(){
    if(!active())return close();
    release();enable(false);
    retry.hidden=true;
    if(!closure.remitted){note.textContent='Cierre sin saldo para rendir.';return;}
    note.textContent='Buscando comprobantes…';
    const ticket=generation;
    const live=()=>ticket===generation&&active();
    try{
      const data=await call({action:'list',driverUid:driver.uid,cycleId});
      if(!live())return;
      const files=reviewFiles(closure,data.items);
      host.innerHTML=files.map(file=>`<section><div><strong>${file.label}</strong><b>${pesos(file.amount/100)}</b></div>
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
        const media=document.createElement(pdf?'iframe':'img');
        media.setAttribute(pdf?'title':'alt','Comprobante de '+file.label);
        media.onerror=()=>{if(live()){failed=true;error('No se pudo mostrar un comprobante.');}};
        media.src=url;
        if(pdf)places[index].append(media,link);
        else{link.prepend(media);places[index].append(link);}
      }));
      if(!live()||failed)return;
      note.textContent=pending(closure)?'Al rechazar, el chofer podrá corregir los comprobantes sin volver a pagar.':'';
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
