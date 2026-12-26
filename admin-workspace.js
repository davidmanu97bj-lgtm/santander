import {escapeUi as esc,exploraIcon,receiptCycle,currentCycleReceipts} from './explora-ui.js?v=20261204-caja-chofer';
import {openCashboxBalance} from './cashbox-balance.js?v=20261213-saldo';
import {renderMobileDrivers,openClosureReview,trialBadge,driverVehicle,driverEfficiencies,openDriverEfficiency} from './admin-cashbox-mobile.js?v=20261214-panel';
import {mountAdminHub} from './admin-hub.js?v=20261225-panel-ia';

const moneyFormat=new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',maximumFractionDigits:2});
const dateFormat=new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',day:'2-digit',month:'2-digit',year:'2-digit'});
const localDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Buenos_Aires',year:'numeric',month:'2-digit',day:'2-digit'});
const monthFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Buenos_Aires',year:'numeric',month:'2-digit'});
const waiverDateFormat=new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const money=n=>moneyFormat.format(Number(n)||0);
const date=ms=>ms?dateFormat.format(new Date(ms)):'Sin fecha';
const monthOf=ms=>ms?monthFormat.format(new Date(ms)):'';
const safeUrl=value=>/^https?:\/\//i.test(value||'')?esc(value):'';
const empty=message=>`<div class="admin-empty-state">${esc(message)}</div>`;
const normalize=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const actions=[
  ['income','Cargar ingreso','cash'],['digital','Cargar gasto','expense'],
  ['movements','Movimientos','management'],['closures','Historial de caja','wallet'],
  ['receipts','Comprobantes','upload'],['accountant','Contadora','expense'],
  ['invoices','Facturas ARCA','expense'],
  ['debt','Registrar deuda','debt']
];
const scopedViews=new Set(['movements','closures','receipts','accountant']);
const cashboxTotals=[
  ['Ingresos brutos','revenue'],['Gastos','expenses'],['Neto','net'],['Parte del chofer','driverShare']
];

export function filterAdminRows(rows,{month,type='all',search='',driverUid=null}={}){
  const query=normalize(search);
  return rows.filter(r=>(driverUid===null||r.driverUid===driverUid)&&(!month||monthOf(r.time)===month)&&(type==='all'||r.kind===type)&&(!query||normalize(`${r.driver} ${r.detail}`).includes(query))).sort((a,b)=>b.time-a.time);
}

export function renderDriverCards(accounts,{ready=true,report}={}){
  if(!ready)return empty('Consultando los saldos del equipo…');
  const drivers=accounts.filter(d=>d.uid).slice().sort((a,b)=>String(a.name).localeCompare(String(b.name),'es',{sensitivity:'base'}));
  if(!drivers.length)return empty('No hay choferes activos. Podés agregarlos en Gestión de choferes.');
  return drivers.map(d=>{
    const balance=Number(d.balance)||0,state=balance>0.5?'driver-owes':balance<-.5?'explora-owes':'balanced';
    const label=balance>0.5?'Chofer debe':balance<-.5?'Explora debe':'Al día';
    return `<article class="admin-driver-card ${state}" data-admin-driver="${esc(d.uid)}" aria-label="Cuenta de ${esc(d.name)}">
      <div class="admin-driver-identity"><h2>${esc(d.name)}</h2>
        ${report?driverVehicle(d,report):''}
        <div class="admin-driver-links">
        ${trialBadge(d.authUid||d.uid) || `<button type="button" class="admin-billing-open" data-admin-billing="${esc(d.uid)}" aria-haspopup="dialog" aria-label="Configurar facturación de ${esc(d.name)}">
          Facturación<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>
        </button>`}
        <button type="button" class="admin-remittances-open" data-admin-remittances="${esc(d.uid)}" aria-haspopup="dialog" aria-label="Ver rendiciones de ${esc(d.name)}">
          Rendiciones<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg>
        </button></div>
        ${d.cashbox&&state==='balanced'?'':`<div class="admin-driver-card-balance"><span>${d.cashbox?'Cuenta anterior · ':''}${label}</span><strong>${money(Math.abs(balance))}</strong></div>`}</div>
      <div class="admin-driver-summary">
      <div class="admin-cashbox-card" aria-label="Caja 50/50 abierta">
        <div class="admin-cashbox-heading"><strong>Caja 50/50 abierta</strong>
          <span>Total a rendir <b data-admin-cashbox-total="toDavid">${money(openCashboxBalance(d.cashbox).amountDue)}</b></span>
        </div>
        ${d.cashbox?`<dl>${cashboxTotals.map(([title,key])=>`<div><dt>${title}</dt><dd data-admin-cashbox-total="${key}">${money(d.cashbox[key])}</dd></div>`).join('')}</dl>`:''}
      </div>
      <div class="admin-driver-actions" role="group" aria-label="Acciones de ${esc(d.name)}">${actions.map(([action,label,icon])=>{
        const missing=action==='digital'?d.monthlyCharges?.missing:undefined;
        const note=missing?(missing.length?'Falta: '+missing.map(c=>c==='canon'?'Canon':'Patente').join(' + '):'Canon y patente cargados'):'';
        return `<button type="button" class="admin-driver-action action-${action}${missing?.length?' monthly-missing':''}" data-admin-driver-action="${action}" data-driver-uid="${esc(d.uid)}" aria-label="${esc(label)} · ${esc(d.name)}${note?' · '+esc(note):''}"><span class="admin-driver-action-icon">${exploraIcon(icon)}</span><span>${label}</span>${note?`<small class="admin-monthly-note">${esc(note)}</small>`:''}</button>`;
      }).join('')}</div></div>
    </article>`;
  }).join('');
}

export function adminProofMarkup(row){
  const url=safeUrl(row.proof);
  if(url)return `<a href="${url}" target="_blank" rel="noopener">Ver comprobante ↗</a>`;
  if(row.receiptStatus==='waived_by_admin'&&row.receiptWaivedByUid){
    const at=Number(row.receiptWaivedAtMs),valid=at>0&&Number.isFinite(new Date(at).getTime());
    const when=valid?waiverDateFormat.format(new Date(at)):'';
    return `<span class="admin-badge no-proof">Sin comprobante · administración</span>${when?`<small class="admin-waiver-date">Registrado ${esc(when)}</small>`:''}`;
  }
  return '<span class="admin-muted">Sin adjunto</span>';
}

export function mountAdminWorkspace({getState,consult,loadDocuments,loadEfficiency,historyView,openDebt,openDigital,driverBillingMode,remittances,onDriverAction=()=>{}}){
  const $=id=>document.getElementById(id);
  let view='overview',selectedDriverUid=null,count=50,documentSequence=0,loadedDocumentKey='',documents=null,refreshTimer=null,renderedDriverMarkup='',renderedDriverDOM='';
  const titles={overview:['Tu equipo','Cada acción se aplica al chofer de su tarjeta.'],operations:['Operaciones','Salidas del aeropuerto, control de Uber y calendario.'],movements:['Movimientos','Cobros, gastos, deudas y pagos del chofer seleccionado.'],closures:['Historial de caja','Cierres, pagos y ajustes del chofer seleccionado.'],receipts:['Comprobantes','Los respaldos de los movimientos y cierres del chofer seleccionado.'],accountant:['Contadora','Resumen mensual y factura del chofer seleccionado.']};
  titles.efficiency=['Rendimiento','Ingresos, combustible y lavados de cada caja cerrada.'];
  const now=new Date();
  const months=Array.from({length:36},(_,i)=>{const d=new Date(now.getFullYear(),now.getMonth()-i,15);return {value:monthOf(d.getTime()),label:new Intl.DateTimeFormat('es-AR',{month:'long',year:'numeric'}).format(d)};});
  for(const id of ['adminActivityMonth','adminDocumentsMonth','adminReceiptsMonth'])$(id).innerHTML=months.map(m=>`<option value="${m.value}">${esc(m.label)}</option>`).join('');
  $('adminReceiptsMonth').innerHTML='<option value="">Todos los meses</option>'+$('adminReceiptsMonth').innerHTML;
  function selectedDriver(state=getState()){return state.accounts.find(d=>d.uid===selectedDriverUid);}
  let driverDialog=null,dialogSequence=0;
  function dismissDialog(){
    dialogSequence++;
    driverDialog?.close();
    driverDialog=null;
  }
  // One report per team. Group changes during the minute after a read.
  let efficiency=null;
  function resetEfficiency(){
    clearTimeout(efficiency?.timer);
    efficiency=null;
    historyView?.reset();
  }
  // A new cashbox or the first income needs an immediate update, even while
  // an older report is still loading. Only subsequent entries can be grouped.
  const teamKey=state=>JSON.stringify([state.compact,state.accounts.map(d=>[d.uid,d.authUid])]);
  function efficiencyScope(state,team=teamKey(state)){
    return JSON.stringify([localDay.format(Date.now()),team,state.accounts.map(({cashbox:b})=>[
      b?.cycleId,(b?.revenueCents??b?.revenue)>0
    ])]);
  }
  function updateEfficiency(state,retry=false){
    if(!loadEfficiency)return;
    if(!state.authorized||!state.ready)return resetEfficiency();
    if(!state.accounts.length){
      resetEfficiency();
      if(!state.compact)historyView?.update({asOf:localDay.format(Date.now()),rows:[]},state);
      return;
    }
    if(view!=='overview'&&view!=='efficiency'&&!state.compact)return;
    const team=teamKey(state),scope=efficiencyScope(state,team);
    if(efficiency?.scope!==scope){
      // A closure invalidates the open rate but not the user's history filters.
      if(efficiency?.team===team)clearTimeout(efficiency.timer);
      else resetEfficiency();
      efficiency={team,scope,report:{loading:true},next:0};
    }
    const request=efficiency;
    const sequence=JSON.stringify(state.accounts.map(({cashbox:b})=>b?.sequence??b?.revision));
    if(request.busy||(!retry&&sequence===request.sequence))return;
    const wait=request.next-Date.now();
    if(!retry&&wait>0){
      if(!request.timer){
        request.timer=setTimeout(()=>{request.timer=null;if(request===efficiency)refresh();},wait);
        request.timer.unref?.();
      }
      return;
    }
    clearTimeout(request.timer);
    request.timer=null;
    request.busy=true;
    request.sequence=sequence;
    if(retry){
      request.report={loading:true};
      historyView?.reset();
    }
    async function load(){
      let report,data;
      try{
        data=await loadEfficiency();
        if(request!==efficiency)return;
        report=driverEfficiencies(state.accounts,data);
      }catch{
        report={error:true};
      }
      if(request!==efficiency)return;
      const latest=getState();
      if(!latest.authorized||!latest.ready||scope!==efficiencyScope(latest)){
        resetEfficiency();
        refresh();
        return;
      }
      request.report=report;
      request.busy=false;
      request.next=Date.now()+60000;
      if(!latest.compact&&historyView){
        if(report.error)historyView.error();
        else historyView.update(data,latest);
      }
      refresh();
    }
    void load();
  }
  historyView?.bindRetry?.(()=>{
    const state=getState();
    if(!state.authorized||!state.ready||state.compact||view!=='efficiency'||efficiency?.busy)return;
    updateEfficiency(state,true);
    historyView.render(state);
  });
  function showEfficiency(state,uid){
    const driver=state.accounts.find(d=>d.uid===uid);
    if(!driver||!efficiency||state.compact||view!=='overview'||efficiency.scope!==efficiencyScope(state))return;
    const snapshot=efficiency;
    if(snapshot.report.error){
      updateEfficiency(state,true);
      renderCards(state);
      return;
    }
    dismissDialog();
    const ticket=dialogSequence;
    const current=()=>{
      const latest=getState();
      return ticket===dialogSequence&&snapshot===efficiency&&view==='overview'&&!latest.compact&&latest.authorized&&latest.ready&&
        latest.accounts.some(d=>d.uid===uid&&d.authUid===driver.authUid);
    };
    driverDialog=openDriverEfficiency({driver,report:snapshot.report,current,mount:$('adminDashboard')});
  }
  async function openDriverDialog(driver,isHistory,button){
    dismissDialog();
    const ticket=dialogSequence;
    const current=()=>{
      if(ticket!==dialogSequence || view!=='overview')return false;
      const state=getState();
      return state.authorized && state.ready && state.accounts.some(d=>d.uid===driver.uid);
    };
    if(button)button.disabled=true;
    try{
      const open=isHistory
        ? (await import('./driver-remittance-admin.js?v=20261212-integral')).openDriverRemittances
        : (await import('./driver-billing-admin.js?v=20261213-destino')).openDriverBilling;
      if(!current())return false;
      driverDialog=open({driver,call:isHistory?remittances:driverBillingMode,current,mount:$('adminDashboard'),
        review:cycleId=>openReview(driver.uid,cycleId)});
      return true;
    }catch{
      if(current())$('adminQuickStatus').textContent='No se pudo abrir '+(isHistory?'Rendiciones':'Facturación')+'. Comprobá la conexión y volvé a intentarlo.';
      return false;
    }finally{
      if(button)button.disabled=false;
    }
  }
  async function openRemittances(driverUid){
    const state=getState();
    if(!driverUid||!state.authorized||!state.ready)return false;
    const driver=state.accounts.find(d=>d.uid===driverUid);
    if(!driver || (view!=='overview' && !setView('overview')))return false;
    return openDriverDialog(driver,true);
  }
  function openReview(driverUid,cycleId,decision=''){
    const state=getState();
    if(!driverUid||!cycleId||!state.authorized||!state.ready)return false;
    const select=s=>s.cashboxClosures?.find(r=>r.driverUid===driverUid&&(r.cycleId||r.id)===cycleId);
    const driver=state.accounts.find(d=>d.uid===driverUid),closure=select(state);
    if(!driver||!closure||closure.status!=='closed')return false;
    if(view!=='overview'&&!setView('overview'))return false;
    dismissDialog();
    const ticket=dialogSequence;
    const current=()=>{
      const latest=getState(),row=select(latest);
      return ticket===dialogSequence && view==='overview' && latest.authorized && latest.ready &&
        latest.accounts.some(d=>d.uid===driverUid) && row?.status==='closed' &&
        (row.reviewVersion||0)===(closure.reviewVersion||0) &&
        (row.reviewStatus||'pending')===(closure.reviewStatus||'pending');
    };
    driverDialog=openClosureReview({driver,closure,decision,call:remittances,current,mount:$('adminDashboard')});
    return Boolean(driverDialog);
  }
  const documentKey=()=>`${$('adminDocumentsMonth').value}|${selectedDriverUid||''}`;
  function setView(next,uid=null){
    const state=getState();if(!state.authorized||!titles[next])return false;
    if(next==='efficiency'&&(state.compact||!historyView))return false;
    if(scopedViews.has(next)&&(!uid||!state.accounts.some(d=>d.uid===uid)))return false;
    const changed=view!==next||selectedDriverUid!==uid;
    view=next;selectedDriverUid=scopedViews.has(next)?uid:null;count=50;
    if(changed)$('adminReceiptsScope').value='current';
    if(changed){documentSequence++;clearTimeout(refreshTimer);$('adminActivitySearch').value='';$('adminActivityType').value='all';$('adminRefreshDocuments').disabled=false;$('adminDocumentsStatus').textContent='';}
    document.querySelectorAll('[data-admin-view]').forEach(b=>{if(b.dataset.adminView===view)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
    document.querySelectorAll('[data-admin-panel]').forEach(p=>p.hidden=p.dataset.adminPanel!==view);
    $('adminBackToDrivers').hidden=view==='overview';
    refresh();
    if(view==='accountant'){if(loadedDocumentKey!==documentKey())refreshDocuments();else renderDocuments();}
    if(changed){$('adminWorkspaceTitle').focus({preventScroll:true});$('adminDashboard').scrollIntoView({block:'start',behavior:'auto'});}
    return true;
  }
  document.querySelectorAll('[data-admin-view]').forEach(button=>button.addEventListener('click',()=>setView(button.dataset.adminView)));
  const hubRoot=document.querySelector?.('#adminHub');
  const hub=hubRoot?mountAdminHub({root:hubRoot,getState,consult,openReview,renderDriverCards,
    overview:()=>setView('overview')}):null;
  $('adminBackToDrivers').onclick=()=>setView('overview');
  $('adminDriverList').addEventListener('click',event=>{
    const button=event.target.closest('[data-admin-driver-action],[data-admin-billing],[data-admin-remittances],[data-review-cycle],[data-admin-efficiency]');
    const state=getState();if(!button||!state.authorized||!state.ready)return;
    if(button.dataset.adminEfficiency){
      if(!button.disabled)showEfficiency(state,button.dataset.adminEfficiency);
      return;
    }
    if(button.dataset.reviewCycle){
      const cycleId=button.dataset.reviewCycle;
      const row=state.cashboxClosures?.find(r=>(r.cycleId||r.id)===cycleId);
      if(row)openReview(row.driverUid,cycleId,button.dataset.decision);
      return;
    }
    const profileId=button.dataset.adminRemittances||button.dataset.adminBilling;
    if(profileId){
      const driver=state.accounts.find(d=>d.uid===profileId);
      if(driver && !button.disabled)void openDriverDialog(driver,Boolean(button.dataset.adminRemittances),button);
      return;
    }
    const uid=button.dataset.driverUid,action=button.dataset.adminDriverAction;
    if(!state.accounts.some(d=>d.uid===uid))return;
    if(scopedViews.has(action))setView(action,uid);
    else if(actions.some(([key])=>key===action))onDriverAction(action,uid);
  });
  $('adminGroupDebtBtn').addEventListener('click',()=>{if(getState().authorized&&getState().ready)openDebt(true);});
  $('adminDigitalExpenseBtn').addEventListener('click',openDigital);
  for(const id of ['adminActivityMonth','adminActivityType','adminActivitySearch'])$(id).addEventListener(id==='adminActivitySearch'?'input':'change',()=>{count=50;renderActivity(getState());});
  $('adminReceiptsMonth').onchange=()=>{count=50;renderReceipts(getState());};
  $('adminReceiptsScope').onchange=()=>{count=50;renderReceipts(getState());};
  $('adminMoreActivity').onclick=()=>{count+=50;renderActivity(getState());};
  for(const [id,panel,render] of [['adminReceiptsTable','receipts',renderReceipts],['adminClosuresTable','closures',renderClosures]]){
    $(id).addEventListener('click',event=>{
      if(!event.target.closest('[data-admin-more-records]')||view!==panel)return;
      const state=getState();if(!state.authorized||!state.ready)return;
      count+=50;render(state);
    });
  }
  const moreRecords=(rows,label)=>rows.length>count?`<button type="button" class="admin-outline" data-admin-more-records>Ver más ${label} · ${Math.min(count,rows.length)} de ${rows.length}</button>`:'';
  function renderActivity(state){
    if(!state.authorized)return;
    if(!state.ready){$('adminActivityTable').innerHTML=empty('Sincronizando movimientos…');$('adminMoreActivity').hidden=true;return;}
    const rows=filterAdminRows(state.movements,{driverUid:selectedDriverUid||'',month:$('adminActivityMonth').value,type:$('adminActivityType').value,search:$('adminActivitySearch').value});
    $('adminActivityTable').innerHTML=rows.length?`<table class="admin-table"><thead><tr><th>Fecha</th><th>Detalle</th><th>Método</th><th class="number">Monto</th><th>Comprobante</th></tr></thead><tbody>${rows.slice(0,count).map(r=>`<tr><td>${date(r.time)}</td><td>${esc(r.detail)}<small>${esc(r.label)}</small>${r.chargeClassification?`<span class="admin-charge-classification">${esc(r.chargeClassification.label)}</span>`:''}</td><td>${esc(r.method)}</td><td class="number ${['cash','digital','driver_collected'].includes(r.kind)?'income':'outgoing'}">${money(r.amount)}</td><td>${adminProofMarkup(r)}</td></tr>`).join('')}</tbody></table>`:empty('Este chofer no tiene movimientos para estos filtros.');
    $('adminMoreActivity').hidden=rows.length<=count;
  }
  function renderClosures(state){
    if(!state.authorized)return;
    if(!state.ready){$('adminClosuresTable').innerHTML=empty('Sincronizando cierres…');return;}
    const rows=filterAdminRows(state.closures,{driverUid:selectedDriverUid||''});
    const cashbox=selectedDriver(state)?.cashbox;
    const history=filterAdminRows(state.cashboxClosures||[],{driverUid:selectedDriverUid||''});
    let cashboxHistory='';
    if(cashbox||history.length){
      const summary=r=>cashboxTotals.map(([,key])=>`<td class="number">${money(r[key])}</td>`).join('');
      cashboxHistory=`<h3>Caja 50/50</h3><table class="admin-table"><thead><tr><th>Período</th>${cashboxTotals.map(([title])=>`<th class="number">${title}</th>`).join('')}</tr></thead><tbody>
        ${cashbox?`<tr><td><strong>Caja abierta</strong></td>${summary(cashbox)}</tr>`:''}
        ${history.slice(0,count).map(r=>`<tr><td>Cerrada · ${date(r.time)}</td>${summary(r)}</tr>`).join('')}
        </tbody></table>${moreRecords(history,'cierres de caja')}${rows.length?'<h3>Cierres de la cuenta anterior</h3>':''}`;
    }
    const legacy=rows.length?`<table class="admin-table"><thead><tr><th>Fecha</th><th>Estado</th><th>Quién paga</th><th class="number">Monto</th><th>Comprobante</th></tr></thead><tbody>${rows.slice(0,count).map(r=>`<tr><td>${date(r.time)}</td><td><span class="admin-badge ${r.completed?'done':'pending'}">${esc(r.status)}</span></td><td>${esc(r.direction)}</td><td class="number">${money(r.amount)}</td><td>${adminProofMarkup(r)}</td></tr>`).join('')}</tbody></table>${moreRecords(rows,'cierres')}`:empty('Este chofer todavía no tiene cierres en esta cuenta.');
    $('adminClosuresTable').innerHTML=cashboxHistory+(cashboxHistory&&!rows.length?'':legacy);
  }
  function renderReceipts(state){
    if(!state.authorized)return;
    if(!state.ready){$('adminReceiptsTable').innerHTML=empty('Sincronizando comprobantes…');return;}
    const history=$('adminReceiptsScope').value==='history';
    const scopedClosures=state.closures.filter(row=>row.driverUid===selectedDriverUid);
    const scopedRows=[...state.movements,...state.closures].filter(row=>row.driverUid===selectedDriverUid);
    const rows=filterAdminRows(history?scopedRows:currentCycleReceipts(scopedRows,receiptCycle(scopedClosures)),{driverUid:selectedDriverUid||'',month:$('adminReceiptsMonth').value});
    $('adminReceiptsTable').innerHTML=rows.length?`<table class="admin-table"><thead><tr><th>Fecha</th><th>Movimiento</th><th class="number">Monto</th><th>Comprobante</th></tr></thead><tbody>${rows.slice(0,count).map(r=>`<tr><td>${date(r.time)}</td><td>${esc(r.detail)}<small>${esc(r.label)}</small></td><td class="number">${money(r.amount)}</td><td>${adminProofMarkup(r)}</td></tr>`).join('')}</tbody></table>${moreRecords(rows,'comprobantes')}`:empty(history?'Este chofer no tiene comprobantes para este mes.':'Este chofer no tiene comprobantes del período actual para este mes. Los anteriores están en Historial completo.');
  }
  function renderCards(state){
    const report=efficiency?.report;
    if(hub)return hub.update(state,report,view);
    const host=$('adminDriverList'),markup=state.compact?renderMobileDrivers(state,report):renderDriverCards(state.accounts,{ready:state.ready,report});
    if(renderedDriverMarkup===markup&&host.innerHTML===renderedDriverDOM)return;
    const active=document.activeElement,focused=host.contains(active)?{uid:active.dataset.driverUid,action:active.dataset.adminDriverAction}:null;
    host.innerHTML=markup;renderedDriverMarkup=markup;renderedDriverDOM=host.innerHTML;
    if(focused?.uid)Array.from(host.querySelectorAll('[data-admin-driver-action]')).find(b=>b.dataset.driverUid===focused.uid&&b.dataset.adminDriverAction===focused.action)?.focus({preventScroll:true});
  }
  function refresh(){
    const state=getState();
    if(state.authorized&&state.compact&&view!=='overview')return setView('overview');
    updateEfficiency(state);
    if(driverDialog && !driverDialog.current())dismissDialog();
    if(!state.authorized){hub?.reset();return;}
    $('adminDashboard').classList.toggle('compact-cashboxes',Boolean(state.compact));
    if(view!=='overview')hub?.update(state,efficiency?.report,view);
    if(state.compact){
      $('adminWorkspaceTitle').textContent='Caja por chofer';
      $('adminQuickStatus').textContent=state.error?'No pudimos actualizar las cajas. Revisá la conexión y volvé a abrir la app.':'';
      renderCards(state);
      return;
    }
    for(const id of ['adminDigitalExpenseBtn','adminAddDebtBtn','adminGroupDebtBtn'])$(id).disabled=!state.ready;
    $('adminQuickStatus').textContent=state.ready?'':state.error?'No pudimos sincronizar el equipo. Recargá para volver a intentar.':'Sincronizando el equipo…';
    const driver=selectedDriver(state);
    $('adminWorkspaceTitle').textContent=titles[view][0];
    $('adminWorkspaceSubtitle').textContent=scopedViews.has(view)?(driver?driver.name:'El chofer seleccionado ya no está activo.'):titles[view][1];
    $('adminWorkspaceSubtitle').classList.toggle('is-driver-name',scopedViews.has(view));
    document.querySelectorAll('[data-admin-scoped-name]').forEach(el=>el.textContent=driver?.name||'Chofer seleccionado');
    for(const id of ['adminMovementsBtn','adminManageClosuresBtn','adminAdjustmentBtn','adminHistoryBtn'])$(id).disabled=!state.ready||!driver;
    if(view==='overview'||view==='operations'){
      const owed=state.accounts.reduce((n,d)=>n+Math.max(0,d.balance),0),pay=state.accounts.reduce((n,d)=>n+Math.max(0,-d.balance),0);
      const mixed=state.accounts.some(d=>d.cashbox);
      $('adminOverviewMetrics').innerHTML=[['Choferes activos',state.accounts.length],[mixed?'Cuenta anterior · por cobrar':'Por cobrar a choferes',money(owed)],[mixed?'Cuenta anterior · por pagar':'Por pagar a choferes',money(pay)]].map(([label,value])=>`<article><span>${label}</span><strong>${state.ready?value:'—'}</strong></article>`).join('');
      if(view==='overview')renderCards(state);
    }
    if(view==='efficiency')historyView?.render(state);
    if(view==='movements')renderActivity(state);if(view==='closures')renderClosures(state);if(view==='receipts')renderReceipts(state);
  }
  function renderDocuments(){
    if(!documents)return;
    const rows=(documents.rows||[]).filter(r=>r.uid===selectedDriverUid);
    $('adminDocumentsTable').innerHTML=rows.length?`<table class="admin-table"><thead><tr><th>Chofer</th><th class="number">Facturación bruta</th><th class="number">Debe facturar · 40% del bruto</th><th>Factura del chofer</th><th>Resumen</th></tr></thead><tbody>${rows.map(r=>`<tr><td><strong>${esc(r.name)}</strong>${r.issues.length?`<small class="outgoing">${r.issues.length} observaciones en el resumen</small>`:''}</td><td class="number">${money(r.totals.gross)}${r.totals.driverCollected?`<small>Caja 50/50: ${money(r.totals.driverCollected)}</small>`:''}${r.uberNetTotals?'<small>Bruto conocido; falta Uber</small>':''}</td><td class="number">${money(r.totals.participation)}${r.fiscalComplete===false?'<small class="outgoing">Subtotal: revisar base antes de facturar</small>':''}${!r.closedMonth?'<small>Provisional</small>':''}</td><td>${r.invoices.length?r.invoices.map((i,index)=>`<a href="${safeUrl(i.url)}" target="_blank" rel="noopener">Factura recibida${index?' · versión anterior':''} ↗</a>`).join('<br>'):`<span class="admin-badge ${r.closedMonth&&r.totals.gross>0?'pending':''}">${r.fiscalComplete===false?'Base por completar':r.closedMonth?(r.totals.gross>0?'Pendiente de recibir':'Sin facturación'):'Mes en curso'}</span>`}</td><td><button type="button" class="admin-table-button" data-admin-report="${esc(r.uid)}">Descargar PDF</button></td></tr>`).join('')}</tbody></table>`:empty('Este chofer no tiene documentación para el mes seleccionado.');
  }
  async function refreshDocuments(){
    if(!getState().authorized||!selectedDriverUid||view!=='accountant')return;
    const sequence=++documentSequence,month=$('adminDocumentsMonth').value,driverUid=selectedDriverUid,key=documentKey();
    loadedDocumentKey='';documents=null;$('adminDocumentsTable').innerHTML='';$('adminDocumentsStatus').textContent='Preparando la documentación del chofer…';$('adminRefreshDocuments').disabled=true;
    try{const result=await loadDocuments({month,driverUid,overviewOnly:true});if(sequence!==documentSequence||!getState().authorized||selectedDriverUid!==driverUid)return;documents={...result,month};loadedDocumentKey=key;renderDocuments();$('adminDocumentsStatus').textContent='';}
    catch(error){if(sequence===documentSequence)$('adminDocumentsStatus').textContent=error.message||'No se pudo cargar. Volvé a intentar.';}
    finally{if(sequence===documentSequence)$('adminRefreshDocuments').disabled=false;}
  }
  $('adminRefreshDocuments').onclick=refreshDocuments;$('adminDocumentsMonth').onchange=refreshDocuments;
  $('adminDocumentsTable').addEventListener('click',async event=>{
    const button=event.target.closest('[data-admin-report]');if(!button||button.disabled||!getState().authorized||button.dataset.adminReport!==selectedDriverUid)return;
    const sequence=documentSequence;button.disabled=true;$('adminDocumentsStatus').textContent='Preparando el PDF del chofer…';
    try{const result=await loadDocuments({month:documents.month,driverUid:selectedDriverUid});if(sequence!==documentSequence||!getState().authorized)return;
      const bytes=Uint8Array.from(atob(result.pdf.base64),c=>c.charCodeAt(0)),url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
      const a=document.createElement('a');a.href=url;a.download=result.pdf.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);$('adminDocumentsStatus').textContent='Resumen descargado.';
    }catch(error){if(sequence===documentSequence)$('adminDocumentsStatus').textContent=error.message;}
    finally{button.disabled=false;}
  });
  return {refresh,openDriverView:setView,openRemittances,openReview,getSelectedDriverUid:()=>selectedDriverUid,
    invalidateDocuments(){loadedDocumentKey='';clearTimeout(refreshTimer);if(view==='accountant'&&getState().authorized)refreshTimer=setTimeout(refreshDocuments,700);},
    reset(){hub?.reset();resetEfficiency();dismissDialog();clearTimeout(refreshTimer);documentSequence++;documents=null;loadedDocumentKey='';renderedDriverMarkup='';renderedDriverDOM='';view='overview';selectedDriverUid=null;document.querySelectorAll('[data-admin-panel]').forEach(p=>p.hidden=p.dataset.adminPanel!=='overview');document.querySelectorAll('[data-admin-view]').forEach(b=>b.removeAttribute('aria-current'));$('adminBackToDrivers').hidden=true;for(const id of ['adminDocumentsTable','adminDocumentsStatus','adminActivityTable','adminClosuresTable','adminReceiptsTable','adminOverviewMetrics','adminDriverList'])$(id).innerHTML='';$('adminRefreshDocuments').disabled=false;}
  };
}
