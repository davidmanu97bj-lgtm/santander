import {escapeUi as esc} from './explora-ui.js?v=20261204-caja-chofer';
import {openCashboxBalance} from './cashbox-balance.js?v=20261213-saldo';
import {driverVehicle,trialBadge} from './admin-cashbox-mobile.js?v=20261214-panel';
import {mountFleetStage} from './admin-fleet-stage.js?v=20261225-panel-ia';
import {homePanel,livePanelData,driversPanel,fleetPanel,mountAssistant} from './admin-panel.js?v=20261225-panel-ia';

const paths={
  spark:'M11 3Q11.5 12 20 13Q11.5 13.5 11 22Q10 14 2 13Q10 12 11 3M19 2v6M16 5h6',
  eye:'M2 12Q12 -4 22 12Q12 28 2 12M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  blind:'M3 3l18 18M3 9l-1 3q6 9 13 6M9 5Q17 3 22 12l-2 3',
  messages:'M5 3h14q2 0 2 2v12H9l-6 4V5q0-2 2-2M7 8h10M7 12h7',
  info:'M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0M12 11v5M12 7v.5',
  mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v4',
  close:'M6 6l12 12M6 18 18 6',send:'M3 3l19 9-19 9 3-9ZM6 12h14',
  fuel:'M3 21V4a1 1 0 0 1 1-1h8v18M2 21h12M3 10h9M12 13h3v5a2 2 0 0 0 4 0V8l-3-3M18 8h2v3h-1',
  home:'M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z',
  receipt:'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 9h6M9 13h6',
  wallet:'M4 7h14a2 2 0 0 1 2 2v10H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12v3M20 11h-5v4h5',
  car:'M5 10l2-5h10l2 5m-14 0h14l2 3v5H3v-5l2-3Zm0 8v2m14-2v2M6 14h2m8 0h2',
  chart:'M3 3v18h18M7 16v-5m5 5V6m5 10V9',
  users:'M15 20v-2a5 5 0 0 0-5-5H8a5 5 0 0 0-5 5v2M12.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3.5 3.5 0 0 1 0 6.5M17 14a5 5 0 0 1 4 5v1',
  bell:'M4 17c4-6-1-12 8-13 9 1 4 7 8 13H4ZM10 20q2 2 4 0M12 3v1',
  arrow:'m9 5 7 7-7 7',back:'m15 5-7 7 7 7',down:'m6 9 6 6 6-6',extras:'M5 12h.01M12 12h.01M19 12h.01',
  search:'M17 10A7 7 0 1 1 3 10a7 7 0 1 1 14 0Zm-2 5 6 6',
  check:'m5 12 4 4 10-10',date:'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4',
  paper:'M8 13l6-6a2 2 0 0 1 3 3l-7 7a4 4 0 0 1-6-6l7-7a6 6 0 1 1 9 9l-8 8',
  up:'M5 12h14m-6-6 6 6-6 6',sort:'M8 18V5L4 9M16 6v13l4-4'
};
const icon=name=>`<svg class="ah-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name==='extras'?4:1.8}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
const moneyFormat=new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});
const money=n=>'$'+moneyFormat.format(n);
const dayFormat=new Intl.DateTimeFormat('es-AR',{day:'numeric',month:'long',year:'numeric',timeZone:'America/Argentina/Buenos_Aires'});
const timeFormat=new Intl.DateTimeFormat('es-AR',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'America/Argentina/Buenos_Aires'});
const normalize=text=>String(text||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,'');
const matches=(d,q)=>!q||[d.name,d.vehicle?.plate,d.vehicle?.name].some(s=>normalize(s).includes(q));
const isTrial=d=>Boolean(trialBadge(d.authUid||d.uid));
const due=d=>openCashboxBalance(d.cashbox).amountDue;
const initials=d=>esc((d.name||'?').trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase());
const avatar=d=>`<span aria-hidden="true" class="ah-avatar tone-${[...String(d.uid)].reduce((n,c)=>n+c.charCodeAt(0),0)%5}">${initials(d)}</span>`;
const zero=label=>`<div class="ah-empty">${esc(label)}</div>`;
const loading='Sincronizando cajas…';

// Work exclusively with the authorized snapshot. Never infer a payment from
// the open balance or match a closure by name, alias or license plate.
export function reviewGroups(state){
  const groups={pending:[],rejected:[],accepted:[]};
  if(!state?.authorized||!state.ready)return groups;
  const profiles=new Map(state.accounts.filter(d=>d.uid).map(d=>[d.uid,d]));
  const seen=new Set();
  for(const row of state.cashboxClosures||[]){
    const id=row.cycleId||row.id,driver=profiles.get(row.driverUid);
    const status=row.reviewStatus||'pending';
    if(!driver||!id||row.status!=='closed'||!Object.hasOwn(groups,status)||
      !Number.isFinite(row.remitted)||row.remitted<=0)continue;
    const key=JSON.stringify([driver.uid,id]);
    if(seen.has(key))continue;
    seen.add(key);
    groups[status].push({row,driver,id,status});
  }
  for(const rows of Object.values(groups))rows.sort((a,b)=>(b.row.correctedAtMs||b.row.closedAtMs||0)-(a.row.correctedAtMs||a.row.closedAtMs||0));
  return groups;
}

export function openTotals(accounts){
  let revenue=0,expenses=0,toRender=0,count=0;
  for(const driver of accounts){
    if(!driver.uid||isTrial(driver))continue;
    const box=driver.cashbox;
    if(!box)continue;
    revenue+=Math.round((box.revenue||0)*100);
    expenses+=Math.round((box.expenses||0)*100);
    toRender+=Math.round(due(driver)*100);
    if(box.revenue||box.expenses)count++;
  }
  return {revenue:revenue/100,expenses:expenses/100,toRender:toRender/100,count};
}

const totalSubmitted=entries=>entries.reduce((sum,{row,driver})=>sum+(isTrial(driver)?0:Math.round(row.remitted*100)),0)/100;
const names={pending:'Por revisar',rejected:'En corrección',accepted:'Aceptados'};
const plurals=(n,one,many)=>n+' '+(n===1?one:many);
export function reviewItem({row,driver,id,status},short=false){
  const timestamp=row.correctedAtMs||row.closedAtMs;
  const date=timestamp&&Number.isFinite(new Date(timestamp).getTime())?timeFormat.format(timestamp):'';
  const corrected=Boolean(row.correctedAtMs)&&status==='pending';
  const details=[['depositCents','Depósito'],['transferCents','Transferencia']].filter(([key])=>row[key]>0);
  const action=status==='pending'?'Revisar cierre':'Ver cierre';
  const meta=`data-hub-cycle="${esc(id)}" data-owner="${esc(driver.uid)}"`;
  const identity=`${avatar(driver)}<span class="ah-who"><strong>${esc(driver.name)}</strong><small>${isTrial(driver)?'Prueba · ':''}${corrected?'Corregido · ':''}${esc(date)}</small></span>`;
  if(short)return `<button class="ah-preview" type="button" ${meta} aria-haspopup="dialog">${identity}<strong>${money(row.remitted)}</strong>${icon('arrow')}</button>`;
  return `<article class="ah-review ah-surface" aria-label="Cierre de ${esc(driver.name)}">
    <div class="ah-person">${identity}</div>
    <div class="ah-submitted"><small>Total rendido</small><strong>${money(row.remitted)}</strong></div>
    <div class="ah-methods">${details.map(([key,label])=>`<span>${label} <b>${money(row[key]/100)}</b></span>`).join('')||'Consultar comprobantes'}</div>
    <div class="ah-review-foot"><span>${icon('paper')}${details.length?plurals(details.length,'comprobante','comprobantes'):'Comprobantes'}</span>
    <button type="button" class="ah-button" ${meta} aria-haspopup="dialog" aria-label="${action} de ${esc(driver.name)} por ${money(row.remitted)}">${action}${icon('arrow')}</button></div>
  </article>`;
}

const emptyMessages={pending:'No hay cierres pendientes de revisión.',rejected:'No hay comprobantes por corregir.',accepted:'Todavía no hay cierres aceptados.'};
function summaryMarkup(entries,status,ready){
  const title={pending:'Importe por revisar',rejected:'En espera de corrección',accepted:'Total aceptado'}[status];
  return `<div><div class="ah-hero-title">${icon('receipt')}${title}</div><strong class="ah-grand">${ready?money(totalSubmitted(entries)):'—'}</strong>
    <span class="ah-count">${ready?plurals(entries.length,'cierre','cierres'):loading}</span></div>
    <div class="ah-papers" aria-hidden="true"><div><i></i><i></i><i></i><b>$</b></div><span>${icon(status==='accepted'?'check':'search')}</span></div>`;
}

function rowMarkup(d,selected,report,compact,renderDriverCards){
  const box=d.cashbox,uid=esc(d.uid);
  const amount=key=>Number.isFinite(box?.[key])?money(box[key]):'—';
  const line=`<div class="ah-line">
    <div class="ah-person">${avatar(d)}<span class="ah-who"><strong>${esc(d.name)}</strong>${trialBadge(d.authUid||d.uid)}</span></div>
    ${driverVehicle(d,report,compact)}
    <span class="ah-finance ah-income">${amount('revenue')}</span><span class="ah-finance ah-cost">${amount('expenses')}</span>
    <strong class="ah-due">${compact?'<small>A rendir</small>':''}${money(due(d))}</strong>
    <button class="ah-expand" type="button" data-hub-driver="${uid}" aria-expanded="${selected}" aria-label="${selected?'Ocultar':'Ver'} caja de ${esc(d.name)}">${icon('down')}</button>
  </div>`;
  const detail=compact?`<dl class="ah-box-detail">${[['Ingresos','revenue'],['Gastos','expenses'],['Total','net']].map(([label,key])=>`<div><dt>${label}</dt><dd>${amount(key)}</dd></div>`).join('')}</dl>`:
    (selected?renderDriverCards([d],{report}):'');
  return `<div class="ah-account${selected?' is-open':''}">${line}${selected?detail:''}</div>`;
}

export function mountAdminHub({root,getState,consult,openReview,renderDriverCards,overview}){
  const el=id=>document.getElementById(id);
  const ui=Object.fromEntries(['Home','Team','Fleet','Garage','Stage','CarName','Boxes','FindDriver',
    'FindReview','Inbox','Filters','Reviews','ReviewSummary','Date','TeamCount','Alerts','Assign'].map(name=>[name,el('hub'+name)]));
  const list=el('adminDriverList');
  let stage=null,carUid=null,page=null,compact=null,review='pending',selected=null,report=null,limit=30,sort='name',direction=1;
  let masked=false;
  const snapshot=()=>{
    const state=getState();
    return state.authorized&&state.ready?livePanelData(state,report,reviewGroups(state)):null;
  };
  const assistant=mountAssistant({root,consult,getData:snapshot,icon});
  const nav=root.querySelectorAll('nav [data-hub-view]');
  const dates=()=>{const label=dayFormat.format(Date.now());if(ui.Date.textContent!==label)ui.Date.innerHTML=icon('date')+esc(label);};
  root.querySelectorAll('[data-hub-icon]').forEach(span=>span.innerHTML=icon(span.dataset.hubIcon));
  const last=new WeakMap();
  function render(destination,markup){
    const cached=last.get(destination);
    if(cached?.text===markup&&cached.first===destination.firstChild)return;
    const focused=destination.contains(document.activeElement)?document.activeElement:null;
    const find=focused&&['hubDriver','hubCycle','adminEfficiency','hubSort','hubFilter','adminDriverAction'].find(k=>focused.dataset[k]);
    destination.innerHTML=markup;
    last.set(destination,{text:markup,first:destination.firstChild});
    if(find)Array.from(destination.querySelectorAll('button')).find(b=>b.dataset[find]===focused.dataset[find])?.focus({preventScroll:true});
  }
  function paintTeam(state){
    render(el('paDrivers'),driversPanel(livePanelData(state,report,reviewGroups(state)),el('paQuery').value,el('paSort').value));
  }
  function showCar(state,shift=0){
    const current=fleetPanel(livePanelData(state,report,reviewGroups(state)),state,carUid,shift,icon);
    const d=current.item;
    carUid=current.key;
    render(el('paCars'),current.list);
    render(el('paCarTitle'),current.title);
    render(el('paCarData'),current.detail);
    ui.Assign.hidden=!!d?.vehicle3d?.model||!state.ready;
    ui.Garage.hidden=!d?.vehicle3d?.model;
    if(ui.Garage.hidden){
      stage?.show(null);delete ui.Stage.dataset.driverUid;ui.CarName.textContent='';return;
    }
    ui.Stage.dataset.driverUid=d.uid||'';
    stage??=mountFleetStage(ui.Stage,{allowCompact:true});
    stage.show(d);
    ui.CarName.textContent=d.name||'Sin chofer activo';
    ui.Garage.querySelectorAll('[data-car-shift]').forEach(b=>b.hidden=current.count<2);
    const active=el('paCars').querySelector('.caritem.on');
    if(active&&compact)active.parentNode.scrollLeft=active.offsetLeft-active.parentNode.offsetLeft-8;
  }
  function wipe(){
    for(const node of [ui.Home,ui.ReviewSummary,ui.Reviews,list,el('paDrivers'),el('paCars'),el('paCarTitle'),el('paCarData'),ui.CarName,ui.Filters,ui.TeamCount])render(node,'');
    stage?.show(null);ui.Garage.hidden=ui.Assign.hidden=true;
    delete ui.Stage.dataset.driverUid;
    assistant.reset();
  }
  function paintReview(groups,state){
    const entries=groups[review];
    const q=normalize(ui.FindReview.value);
    ui.FindReview.closest('label').hidden=!ui.FindReview.value&&entries.length<=3;
    const rows=q?entries.filter(entry=>matches(entry.driver,q)):entries;
    render(ui.ReviewSummary,summaryMarkup(rows,review,state.ready));
    render(ui.Filters,Object.keys(names).map(key=>`<button type="button" data-hub-filter="${key}" aria-pressed="${key===review}">${names[key]} <b>${groups[key].length}</b></button>`).join(''));
    render(ui.Reviews,!state.ready?zero(loading):rows.length?rows.slice(0,limit).map(entry=>reviewItem(entry)).join('')+
      (rows.length>limit?`<button type="button" data-hub-more class="ah-all">Mostrar más cierres (${limit} de ${rows.length})</button>`:''):
      zero(q?'Sin coincidencias para esta búsqueda.':emptyMessages[review]));
  }

  function paintDrivers(state){
    const q=normalize(ui.FindDriver.value);
    const matchesQuery=state.accounts.filter(d=>d.uid&&matches(d,q));
    if(!matchesQuery.some(d=>d.uid===selected))selected=null;
    const byName=(a,b)=>String(a.name).localeCompare(String(b.name),'es',{sensitivity:'base'});
    const value=d=>sort==='due'?due(d):d.cashbox?.[sort]||0;
    matchesQuery.sort((a,b)=>sort==='name'?byName(a,b)*direction:(value(a)-value(b))*direction||byName(a,b));
    ui.TeamCount.textContent=state.ready?matchesQuery.length:'';
    const heading=(key,title)=>`<button type="button" data-hub-sort="${key}" aria-label="Ordenar por ${title}" title="Ordenar por ${title}">${title}${key===sort?`<span aria-hidden="true">${direction>0?'↑':'↓'}</span>`:icon('sort')}</button>`;
    const columns=compact?'':`<div class="ah-columns">${heading('name','Chofer')}<span>Auto y rendimiento</span>${heading('revenue','Ingresos')}${heading('expenses','Gastos')}${heading('due','A rendir')}<span></span></div>`;
    render(list,!state.ready?zero(loading):!matchesQuery.length?zero(q?'No hay choferes para esa búsqueda.':'No hay choferes activos.'):
      columns+matchesQuery.map(d=>rowMarkup(d,d.uid===selected,report,compact,renderDriverCards)).join(''));
  }

  function update(state,nextReport,view){
    if(!state.authorized)return reset();
    if(compact!==Boolean(state.compact)){
      compact=Boolean(state.compact);
      page='home';
      ui.FindReview.value=ui.FindDriver.value='';
      review='pending';limit=30;selected=null;
    }
    report=nextReport;
    const groups=reviewGroups(state);
    const count=groups.pending.length;
    dates();
    for(const badge of root.querySelectorAll('[data-hub-count]')){
      badge.textContent=String(count);badge.hidden=!count;
    }
    for(const button of nav){
      if(view==='overview'&&button.dataset.hubView===page)button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
    ui.Home.hidden=view!=='overview'||page!=='home';
    ui.Inbox.hidden=view!=='overview'||page!=='inbox';
    ui.Boxes.hidden=view!=='overview'||page!=='boxes';
    ui.Team.hidden=view!=='overview'||page!=='team';
    ui.Fleet.hidden=view!=='overview'||page!=='fleet';
    if(!state.ready){selected=null;wipe();}
    if(ui.Fleet.hidden&&ui.Stage.dataset.driverUid!=null){
      stage?.show(null);delete ui.Stage.dataset.driverUid;
    }
    if(view!=='overview')return;
    const hour=Number(new Intl.DateTimeFormat('es-AR',{hour:'2-digit',hourCycle:'h23',timeZone:'America/Argentina/Buenos_Aires'}).format(Date.now()));
    const greeting=hour<6||hour>=20?'Buenas noches':hour<13?'Buen día':'Buenas tardes';
    el('adminWorkspaceTitle').textContent={home:greeting+', David',boxes:'Cajas abiertas',inbox:'Cierres',fleet:'Flota',team:'Choferes'}[page];
    el('adminWorkspaceSubtitle').textContent={home:dayFormat.format(Date.now())+' · Puerto Iguazú',boxes:'Cajas y movimientos por chofer',inbox:'Rendiciones y comprobantes',team:'Rendimiento por caja y por chofer',fleet:'Autos y choferes asignados'}[page];
    root.dataset.page=page;
    if(!state.ready){
      if(!ui.Home.hidden)render(ui.Home,zero(state.error?'No se pudo actualizar el panel.':loading));
      return;
    }
    if(!ui.Home.hidden){
      const data=livePanelData(state,report,groups);
      render(ui.Home,homePanel(data,masked,icon));
      ui.Home.querySelector('[data-panel=hide]').setAttribute('aria-label',masked?'Mostrar saldo':'Ocultar saldo');
      ui.Home.querySelector('[data-panel=basis]').setAttribute('aria-label','Cómo se calcula el pendiente');
    }
    if(!ui.Team.hidden)paintTeam(state);
    if(!ui.Fleet.hidden)showCar(state);
    if(!ui.Inbox.hidden)paintReview(groups,state);
    if(!ui.Boxes.hidden)paintDrivers(state);
  }
  function navigate(next,uid=null,status='pending'){
    if(!['home','inbox','boxes','team','fleet'].includes(next))return;
    assistant.reset();
    page=next;
    selected=uid;
    ui.FindDriver.value=ui.FindReview.value='';
    review=status;limit=30;
    overview();
    el('adminWorkspaceTitle').focus({preventScroll:true});
    root.scrollIntoView({block:'start',behavior:'auto'});
    if(selected)list.querySelector('.ah-account.is-open')?.scrollIntoView({block:'nearest'});
  }
  for(const id of ['paQuery','paSort'])el(id).addEventListener(id==='paQuery'?'input':'change',()=>{
    const state=getState();if(state.authorized&&state.ready)paintTeam(state);
  });
  function panelAction(action,id,state){
    if(['dismiss','ai','ask','mic','more','fuel','basis'].includes(action))return assistant.handle(action,id);
    assistant.reset();
    if(action==='hide'){masked=!masked;return update(state,report,'overview');}
    if(action==='notices'){
      const target=el('adminNoticeBtn');
      if(target.hidden){el('adminQuickStatus').textContent='Avisos no está disponible en esta sesión.';return;}
      return target.click();
    }
    if(action==='manage')return el('adminDriversBtn').click();
    if(action==='box'&&state.accounts.some(x=>x.uid===id))return navigate('boxes',id);
    if(action==='car'){
      carUid=id;
      if(page!=='fleet'||ui.Fleet.hidden)return navigate('fleet');
      return showCar(state);
    }
    if(action==='rejected')return navigate('inbox',null,'rejected');
    return navigate(action);
  }

  root.addEventListener('click',event=>{
    if(!ui.Alerts.contains(event.target))ui.Alerts.open=false;
    const button=event.target.closest('button');
    if(!button||button.disabled||button.closest('dialog:not(.pa-dialog)'))return;
    const key=button.dataset,state=getState();
    if(!state.authorized)return;
    if(key.hubView)return navigate(key.hubView);
    if(key.panel&&(state.ready||['more','dismiss','notices','manage','boxes','team','inbox','fleet'].includes(key.panel)))return panelAction(key.panel,key.target,state);
    if(!state.ready)return;
    if(button===ui.Assign)return el('adminDriversBtn').click();
    if(key.hubCycle){
      const ok=openReview(key.owner,key.hubCycle);
      if(!ok)el('adminQuickStatus').textContent='Este cierre cambió. Volvé a abrirlo desde Cierres.';
      return;
    }
    if(key.carShift)return showCar(state,Number(key.carShift));
    if(key.hubFilter||button.hasAttribute('data-hub-more')){
      if(key.hubFilter){review=key.hubFilter;limit=30;ui.FindReview.value='';}else limit+=30;
      return paintReview(reviewGroups(state),state);
    }
    if(key.hubSort){
      direction=sort===key.hubSort?-direction:(key.hubSort==='name'?1:-1);
      sort=key.hubSort;
      return paintDrivers(state);
    }
    if(key.hubDriver){
      selected=selected===key.hubDriver?null:key.hubDriver;
      paintDrivers(state);
    }
  });
  root.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&ui.Alerts.open){ui.Alerts.open=false;ui.Alerts.querySelector('summary').focus();}
  });
  ui.FindDriver.addEventListener('input',()=>{const state=getState();if(state.authorized)paintDrivers(state);});
  ui.FindReview.addEventListener('input',()=>{limit=30;const state=getState();if(state.authorized)paintReview(reviewGroups(state),state);});
  function reset(){
    wipe();masked=false;el('paQuery').value='';el('paSort').value='name';
    stage?.dispose();stage=null;carUid=selected=report=page=compact=null;
    sort='name';direction=1;limit=30;review='pending';
    ui.FindReview.value=ui.FindDriver.value='';
    ui.Alerts.open=false;
    delete ui.Stage.dataset.driverUid;
    ui.Team.hidden=ui.Fleet.hidden=ui.Assign.hidden=ui.Garage.hidden=ui.Home.hidden=ui.Inbox.hidden=ui.Boxes.hidden=true;
    for(const badge of root.querySelectorAll('[data-hub-count]'))badge.hidden=true;
  }
  return {reset,update};
}
