import {mountRentalDestination} from './rental-destination-picker.js?v=20261213-teclado-destino';
import {todayKey} from './calendar-core.js';
import {openCashboxBalance} from './cashbox-balance.js?v=20261213-saldo';
import {driverIndicator,driverHelp,trackOpenCosts} from './cashbox-efficiency.js?v=20261214-caja';
import {shortDestination} from './short-destination.js?v=20261213-destino';
import {cashboxMonthlyExpenses, selectableCashboxMonthlyExpenses} from './functions/monthly-expense-policy.mjs?v=20261211-mensuales';
import {cashboxStore,createOutbox,projectedCashbox} from './driver-cashbox-offline.js?v=20261214-tablero';

const pesos = new Intl.NumberFormat('es-AR', {maximumFractionDigits:2});
const formatAmount = value => '$ ' + pesos.format(Math.abs(value));
const signedAmount = value => (value > 0 ? '+' : value < 0 ? '−' : '') + formatAmount(value);
export function driverShareOf(snapshot) {
  if (Number.isFinite(snapshot.driverShare)) return snapshot.driverShare;
  return (Math.round(snapshot.net*100) - Math.round(snapshot.toDavid*100))/100;
}
function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

export function readPesos(input) {
  const value = String(input).trim();
  let numeric;
  if (/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value)) {
    numeric = Number(value.replaceAll('.', '').replace(',', '.'));
  } else if (/^\d+\.\d{1,2}$/.test(value)) {
    numeric = Number(value);
  }
  return Number.isFinite(numeric) && Number.isSafeInteger(Math.round(numeric * 100)) ? numeric : null;
}

function verifiedSnapshot(data) {
  if (!data?.cycleId || !Number.isInteger(data.revision) || data.revision < 0 ||
      !Number.isInteger(data.serviceCount) || data.serviceCount < 0 ||
      !['revenue','expenses','net','toDavid'].every(key => Number.isFinite(data[key]))) {
    throw new Error('Respuesta de caja incompleta.');
  }
  return data;
}

const successMessage = {
  service:'Cobro registrado.', expense:'Gasto registrado.', expenses:'Gastos guardados.', close:'Caja cerrada.'
};

const regularExpenseLabels = {lavadero:'Lavadero', combustible:'Nafta', otro:'Otro'};
const monthlyItems = new Map(cashboxMonthlyExpenses.map(item => [item.category,item]));

// Only an explicit selection represents a destination. A partially typed query
// or a cleared field must never turn into an amount-only service.
function hasDestination(place,value=place?.label) {
  return typeof place?.id==='string' && Boolean(place.id.trim()) &&
    typeof value==='string' && Boolean(value.trim()) && value===place.label;
}

const sameCorrection=(a,b)=>a.cycleId===b.cycleId && a.remittanceId===b.remittanceId &&
  a.reviewVersion===b.reviewVersion && a.depositCents===b.depositCents && a.transferCents===b.transferCents;

export function createCashboxSession({uid, call, maps, store=cashboxStore(uid), newId=()=>crypto.randomUUID(),
  online=()=>globalThis.navigator?.onLine!==false, notify,
  isCurrent=()=>true, onChange=()=>{}, onRestore=()=>{}, onCommit=()=>{}}) {
  const state = {snapshot:null, pending:null, busy:false, draftReady:false, feedback:null,
    queued:[], proofCorrections:[], connected:false, syncing:false, storageError:false, authError:false};
  let firstLiveSnapshot = null, loading=false, proofSequence=-1;
  const paint = () => { if (isCurrent()) onChange(state); };
  // A review can change without a financial revision. Keep it out of the
  // offline balance and never save a corrected file in the payment queue.
  function syncCorrections(data) {
    const sequence=data.sequence??0;
    if (!Number.isSafeInteger(sequence) || sequence<proofSequence || sequence<(state.snapshot?.sequence??0)) return;
    proofSequence=sequence;
    const next=Array.isArray(data.proofCorrections)?data.proofCorrections.filter(row=>
      row?.cycleId && row.remittanceId && Number.isSafeInteger(row.reviewVersion) &&
      Number.isFinite(new Date(row.closedAtMs).getTime()) &&
      [row.depositCents,row.transferCents].every(value=>Number.isSafeInteger(value) && value>=0) &&
      row.depositCents+row.transferCents>0):[];
    if (next.length!==state.proofCorrections.length || next.some((row,i)=>!sameCorrection(row,state.proofCorrections[i])))
      state.proofCorrections=next;
  }
  async function correctProof(target,fields) {
    if (!isCurrent() || state.authError || !state.snapshot) throw Error('Volvé a iniciar sesión.');
    if (!online()) throw Error('Conectate a internet para reenviar los comprobantes.');
    if (!state.proofCorrections.some(row=>sameCorrection(row,target)))
      throw Error('La revisión de este cierre cambió. Volvé a Mi caja.');
    const {cycleId,remittanceId,reviewVersion,depositCents,transferCents}=target;
    const input={action:'correctProof',cycleId,remittanceId,reviewVersion,depositCents,transferCents,operationId:fields.operationId};
    for (const kind of ['deposit','transfer']) {
      if (!input[kind+'Cents']) continue;
      const file=fields[kind+'File'];
      if (!file?.size) throw Error('Adjuntá el comprobante de cada medio usado.');
      input[kind+'File']=file;
    }
    let updated;
    try { updated=await call(input); }
    catch(error) {
      if(error?.details?.reason==='remittance-proof-unchanged')
        throw Error('Adjuntá al menos un comprobante distinto al rechazado.');
      if(['unavailable','deadline-exceeded','retry-limit-exceeded'].includes(error?.code?.split('/').pop()))
        throw Error('No se pudo confirmar el reenvío. Revisá la conexión y volvé a intentar.');
      throw error;
    }
    if (!isCurrent() || state.authError) return;
    syncCorrections(verifiedSnapshot(updated));
    state.feedback={kind:'success',action:'correctProof',detail:'Comprobantes reenviados. El saldo sigue igual.'};
    paint();
  }
  function applySnapshot(data) {
    const next = verifiedSnapshot(data);
    if (state.snapshot && Number.isSafeInteger(state.snapshot.sequence) &&
        (!Number.isSafeInteger(next.sequence) || next.sequence <= state.snapshot.sequence)) return false;
    state.snapshot = next;
    return true;
  }
  const outbox = store.update && createOutbox({state,store,call,maps,online,notify,
    verify:verifiedSnapshot,applySnapshot,paint,isCurrent,onConfirmed:(action,updated,op)=>{
      if (!state.queued.length && !state.pending) {
        const closed=action==='remit' && updated.cycleId!==op.cycleId;
        if (closed) onCommit('close');
        const detail=action!=='remit' ? successMessage[action] : closed ? 'Rendición enviada. Caja cerrada.' :
          'Rendición enviada. Queda por rendir '+formatAmount(Math.max(0,updated.toDavid))+'.';
        state.feedback={kind:'success',action,detail};
        paint();
      }
    }});
  function storageError() {
    if (isCurrent()) { state.storageError=true; paint(); }
  }
  function receive(data) {
    if (!isCurrent() || state.authError) return;
    // The stream can arrive before the callable has verified this driver's eligibility.
    if (!state.snapshot) { firstLiveSnapshot = data; return; }
    syncCorrections(data);
    if (outbox) outbox.accept(data).catch(storageError);
    else { applySnapshot(data); paint(); }
  }
  function restore(operation) {
    state.pending = operation;
    onRestore(operation);
    state.feedback = {kind:'pending', action:operation.action, detail:'Reintentá para verificar la operación pendiente.'};
  }
  async function load() {
    if (loading || state.busy || !isCurrent()) return;
    loading=true;
    let ownsBusy=!state.snapshot;
    if (ownsBusy) { state.busy=true; state.draftReady=false; }
    paint();
    try {
      const recover = async () => {
        const pending = await store.read(uid);
        if (!isCurrent()) return;
        if (pending) restore(pending);
        if (outbox) await outbox.read();
        if (!isCurrent()) return;
        state.draftReady = true;
        if (outbox && state.snapshot && ownsBusy) { state.busy=false; ownsBusy=false; }
        paint();
        return pending;
      };
      const [saved, current] = await Promise.allSettled([recover(),
        !outbox || online() ? call({action:'get'}) : null]);
      if (!isCurrent()) return;
      if (saved.status === 'rejected') throw saved.reason;
      if (current.status === 'rejected') throw current.reason;
      if (!current.value) {
        if (!state.snapshot) throw Error('Abrí la caja con internet una vez.');
        return;
      }
      state.authError=false;
      syncCorrections(verifiedSnapshot(current.value));
      if (outbox) await outbox.accept(current.value);
      else applySnapshot(current.value);
      if (Number.isSafeInteger(state.snapshot?.sequence) && Number.isSafeInteger(firstLiveSnapshot?.sequence)) {
        syncCorrections(firstLiveSnapshot);
        if (outbox) await outbox.accept(firstLiveSnapshot);
        else applySnapshot(firstLiveSnapshot);
      }
      if (!saved.value && (!outbox || state.feedback?.action==='get')) { state.pending = null; state.feedback = null; }
    } catch (error) {
      if (!isCurrent()) return;
      outbox?.disconnected(error);
      if (!state.pending && !state.snapshot) {
        state.feedback = {kind:'error',action:'get',detail:!online()
          ? 'Conectate para abrir esta caja por primera vez.' : 'No se pudo cargar tu caja.'};
      }
    } finally {
      firstLiveSnapshot = null;
      loading=false;
      if (ownsBusy) state.busy=false;
      paint();
      outbox?.flush();
    }
  }
  async function run(action, fields, retrying, pin, expected) {
    if (!isCurrent() || state.busy || (!retrying && (!state.snapshot || state.pending))) return;
    if (outbox && (state.authError || (action==='close' && (!online() || state.queued.length || (!retrying && !state.connected))))) return;
    // Already queued commands from older versions must remain replayable.
    if (!retrying && action==='service' && state.snapshot.billingMode==='rental' && !hasDestination(fields?.internalDestination)) {
      state.feedback={kind:'error',action,detail:'Elegí un destino para confirmar el cobro.'};
      paint();
      return;
    }
    state.busy = true;
    state.feedback = null;
    paint();
    let op;
    try {
      if (retrying) {
        op = state.pending;
      } else {
        const base = expected || state.snapshot;
        const proposed = {...(action==='close' ? {} : fields),action,cycleId:base.cycleId,revision:base.revision,operationId:newId()};
        if (outbox && (action==='service' || action==='expense')) {
          delete proposed.pin;
          await outbox.enqueue(proposed);
          if (!isCurrent()) return;
          onCommit(action);
          outbox.flush();
          return;
        }
        op = await store.claim(uid, proposed);
        if (!isCurrent()) return;
        if (op.operationId !== proposed.operationId) { restore(op); return; }
        state.pending = op;
        paint();
      }
      // The PIN authorizes this request only. The durable command contains no credential.
      const request = pin ? {...op,pin} : op;
      const updated = verifiedSnapshot(await call(request));
      if (outbox) await outbox.accept(updated);
      await store.release(uid, op.operationId);
      if (!isCurrent()) return;
      applySnapshot(updated);
      state.pending = null;
      onCommit(action);
      state.feedback = {kind:'success',action,detail:successMessage[action]};
    } catch (error) {
      if (!isCurrent()) return;
      const code = String(error?.code || '').split('/').pop();
      let detail = state.pending
        ? 'Se conservaron los datos. Reintentá la misma operación.'
        : 'No se pudo guardar la operación en este dispositivo.';
      const pinRateLimited = action === 'close' && code === 'resource-exhausted' && error.details?.retryAfterMs > 0;
      if (op && (pinRateLimited || ['aborted','invalid-argument','failed-precondition','already-exists'].includes(code))) {
        // A rejected write has no effect. Fetch the current cycle before
        // accepting a fresh operation, especially an expense replacement/close.
        try {
          await store.release(uid, op.operationId);
          state.pending = null;
          const current=await call({action:'get'});
          if (outbox) await outbox.accept(current);
          else applySnapshot(current);
        } catch { /* A subsequent load or replay can safely recover. */ }
        detail = code === 'aborted' ? 'La caja cambió. Revisá los importes y volvé a confirmar.' :
          error.message || 'Revisá los datos y volvé a confirmar.';
      }
      state.feedback = {kind:'error',action:state.snapshot || state.pending ? action : 'get',detail:error?.local ? error.message : detail};
    } finally {
      state.busy = false;
      paint();
    }
  }
  return {
    state, load, receive, outbox, correctProof,
    submit:(action,fields={},expected) => run(action,fields,false,undefined,expected),
    close:(pin,expected) => /^\d{4}$/.test(pin) ? run('close',{},false,pin,expected) : Promise.resolve(),
    retry:() => state.pending ? run(state.pending.action,{},true) : load()
  };
}

// Keep the cursor anchored to digits when a thousands separator appears to its left.
function formatTypedPesos(input,event) {
  if (event.isComposing) return;
  const original=input.value;
  let raw=original.trim().replace(/^\$\s*/, '').replace(/\s/g,'');
  if ((event.inputType==='insertFromPaste' || event.data?.length>1) && /^\d+\.\d{1,2}$/.test(raw)) {
    raw=raw.replace('.',',');
  }
  if (!/^[\d.]*(?:,\d{0,2})?$/.test(raw)) return;
  const [integer,fraction]=raw.replaceAll('.','').split(',');
  const grouped=integer.replace(/\B(?=(\d{3})+(?!\d))/g,'.');
  const next=fraction===undefined ? grouped : (grouped || '0')+','+fraction;
  if (next===original) return;
  const end=input.selectionStart ?? original.length;
  const atEnd=end===original.length;
  const count=original.slice(0,end).replace(/[^\d,]/g,'').length;
  input.value=next;
  let cursor=0,seen=0;
  while(cursor<next.length && seen<count) {
    if (next[cursor]!=='.') seen++;
    cursor++;
  }
  input.setSelectionRange(atEnd ? next.length : cursor,atEnd ? next.length : cursor);
}

export function driverServiceFields(snapshot, amount, selected, distanceKm, receiver, internalDestination) {
  // A rental reference is separate from any fiscal route or passenger details.
  if (snapshot?.billingMode==='rental') {
    const fields={billingMode:'rental',billingModeVersion:snapshot.billingModeVersion,amount,earnedDay:todayKey()};
    if (internalDestination) {
      const {source,id,label,country}=internalDestination;
      fields.internalDestination={source,id,label,...(country?{country}:{})};
    }
    return fields;
  }
  return {...selected,distanceKm,amount,...(receiver ? {customer:receiver} : {})};
}

// The card can enter the viewport before the box loads, or after several
// changes. Read only the latest confirmed cycle and keep the list across scrolls.
export function createHistoryCard({refs,call,active,online,description,
  loadModule=retry=>import('./driver-cashbox-history.js?v=20261213-destino'+retry)}) {
  let snapshot,view,modulePromise,offlineQueue,visible=false,phase='idle',epoch=0,failures=0;
  function status(message='',busy=false,failed=false) {
    refs.historyStatus.textContent=message;
    refs.historySpinner.toggleAttribute('hidden',!busy);
    refs.historyList.setAttribute('aria-busy',String(busy));
    refs.retryHistory.hidden=!failed;
    refs.moreHistory.hidden=true;
  }
  function clear() {
    epoch++;
    phase='idle';
    view=offlineQueue=null;
    refs.historyList.replaceChildren();
    refs.historyScroll.scrollTop=0;
    status();
  }
  function acceptHistoryCycle(cycleId) {
    if (snapshot.cycleId===cycleId) return true;
    // A close reached the server before its live snapshot. Never mix cycles
    // or refetch the previous cycle on every unrelated UI repaint.
    clear();
    phase='failed';
    status('La caja cambió. Actualizá los movimientos.',false,true);
    return false;
  }
  async function start() {
    const generation=epoch;
    const isOpen=()=>active() && generation===epoch;
    phase='loading';
    status('Buscando movimientos',true);
    try {
      // Safari may cache a failed module URL for the lifetime of the page.
      modulePromise ||= loadModule(failures ? '&retry='+failures : '').catch(error=>{
        modulePromise=null;
        failures++;
        throw error;
      });
      const {createHistoryView}=await modulePromise;
      if (!isOpen()) return;
      if (!visible) { phase='idle'; status(); return; }
      view=createHistoryView({refs,call,isOpen,canRefresh:()=>visible,acceptHistoryCycle,snapshot});
      phase='ready';
      view.load();
    } catch {
      if (!isOpen()) return;
      phase='failed';
      status('No se pudieron cargar los movimientos.',false,true);
    }
  }
  function render(state,inView) {
    if (!active()) return;
    visible=inView && !state.syncing;
    const current=state.authError ? null : state.snapshot;
    if (snapshot?.cycleId!==current?.cycleId) clear();
    snapshot=current;
    if (!snapshot) return;
    if (!online() || !state.connected) {
      if (phase!=='offline') {
        clear();
        phase='offline';
        status('Sin conexión. Los movimientos confirmados se consultan con internet.');
      }
      if (!visible || offlineQueue===state.queued) return;
      offlineQueue=state.queued;
      const rows=offlineQueue.filter(entry=>!entry.issue && entry.op.cycleId===snapshot.cycleId);
      refs.historyList.replaceChildren(...rows.map(item=>{
        const row=document.createElement('p');
        row.textContent=description(item)+' · Pendiente';
        return row;
      }));
      return;
    }
    if (phase==='offline') clear();
    if (!visible) return;
    if (phase==='idle') void start();
    else view?.observe(snapshot);
  }
  return {
    render,dispose:clear,
    older:()=>view?.older(),
    retry:()=>{ if (view) view.retry(); else if (phase==='failed') void start(); }
  };
}

export function mountDriverCashbox({root,uid,name,call,watch,maps,mountPicker,tourismRoute,logout,isCurrent,newId,sampleProof}) {
  const refs = Object.fromEntries([...root.querySelectorAll('[data-cb]')].map(el => [el.dataset.cb,el]));
  let indicator;
  const listeners = new AbortController();
  const active = () => !listeners.signal.aborted && isCurrent();
  const bind = (el,event,fn) => el.addEventListener(event,fn,{signal:listeners.signal});
  const selected = {origin:null,destination:null};
  let internalDestination=null;
  const serviceButton = root.querySelector('#cbOpenService');
  const way = refs.originField.closest('.cb-way');
  const kmBox = refs.km.closest('.cb-km');
  const invoiceLabel = refs.named.closest('label');
  let previousMode;
  const pickers = {};
  let distance = null, routeVersion = 0, statedRouteError = false;
  let enteringPin = false;
  let lastFeedback, stopWatching;
  let historyObserver,historyVisible=false;
  let closeBase, expenseSelection = null;
  const online = () => navigator.onLine!==false;
  let channel;
  try { channel = new BroadcastChannel(sampleProof ? 'explora-driver-practice' : 'explora-driver-cashbox'); } catch { /* Resume also checks IndexedDB. */ }
  const syncBar=document.createElement('div');
  syncBar.className='cb-sync';
  syncBar.hidden=true;
  const syncMessage=document.createElement('span');
  syncMessage.setAttribute('role','status');
  const makeButton=(text,cls)=>{
    const button=document.createElement('button');
    button.type='button';
    button.className=cls;
    button.textContent=text;
    return button;
  };
  const retrySync=makeButton('Reintentar','cb-text cb-sync-retry');
  const reviewSync=makeButton('Ver','cb-text cb-sync-review');
  syncBar.append(syncMessage,retrySync,reviewSync);
  root.querySelector('.cb-wallet').before(syncBar);
  const corrections=document.createElement('div');
  corrections.setAttribute('aria-live','polite');
  root.querySelector('.cb-wallet').append(corrections);
  const closedAt=new Intl.DateTimeFormat('es-AR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',
    timeZone:'America/Argentina/Buenos_Aires'});
  let shownCorrections;
  function showCorrections(state) {
    const items=state.snapshot && !state.authError ? state.proofCorrections : null;
    if (shownCorrections===items) return;
    shownCorrections=items;
    corrections.hidden=!items?.length;
    corrections.replaceChildren(...(items??[]).map(item=>{
      const button=makeButton('Corregir comprobantes','cb-correct-proof');
      button.setAttribute('aria-haspopup','dialog');
      const detail=document.createElement('small');
      detail.textContent='Cierre rechazado · '+closedAt.format(item.closedAtMs)+' · '+formatAmount((item.depositCents+item.transferCents)/100);
      button.append(detail);
      button.onclick=()=>openPayment(item,button);
      return button;
    }));
  }
  const review=document.createElement('dialog');
  review.className='cb-sync-dialog';
  review.setAttribute('aria-label','Movimientos pendientes');
  root.append(review);
  const when=new Intl.DateTimeFormat('es-AR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  function description({op,time}) {
    if (op.action==='remit') return when.format(time)+' · Rendición · '+formatAmount((op.depositCents+op.transferCents)/100);
    const label=op.billingMode==='rental' ? (op.internalDestination
      ? shortDestination(op.internalDestination.label,op.internalDestination.country) : 'Servicio · Alquiler mensual')
      : op.action==='service' ? (op.origin.label || op.origin.name)+' → '+(op.destination.label || op.destination.name)
      : monthlyItems.get(op.category)?.label || regularExpenseLabels[op.category] || 'Gasto';
    return when.format(time)+' · '+label+' · '+signedAmount(op.action==='service' ? op.amount : -op.amount);
  }
  let reviewed;
  function showPending() {
    reviewed=session.state.queued;
    const title=document.createElement('h3');
    title.textContent='Movimientos pendientes';
    const back=makeButton('Volver','cb-text');
    back.onclick=()=>review.close();
    review.replaceChildren(title,back);
    for (const item of reviewed) {
      const line=document.createElement('p');
      line.textContent=description(item)+(item.issue ? ' · '+item.issue : '');
      review.append(line);
      // Only an explicit rejection can be removed. A timeout might be a
      // committed charge whose response was lost and must be replayed.
      if (item.issue) {
        const remove=makeButton('Quitar de pendientes','cb-secondary');
        remove.onclick=async()=>{
          if (!window.confirm('El servidor rechazó este envío. ¿Quitar de este dispositivo los datos de '+description(item)+'?')) return;
          try { await session.outbox.dismiss(item.op.operationId); }
          catch { storageError(); }
        };
        review.append(remove);
      }
    }
    if (!review.open) review.showModal();
  }
  function syncStatus(state) {
    const count=state.queued.length;
    const failed=state.queued.some(entry=>entry.issue);
    const offline=!online();
    let detail='';
    if (state.authError) detail='Volvé a iniciar sesión para sincronizar.';
    else if (state.storageError) detail='No se pudo actualizar la copia local.';
    else if (failed) detail='Hay movimientos rechazados para revisar.'+(state.queued.some(item=>!item.issue) ? ' Saldo provisional.' : '');
    else if (state.queued.some(item=>item.op.action==='remit')) detail=offline ?
      'Rendición guardada. Se enviará al volver la conexión.' : 'Confirmando rendición y comprobantes…';
    else if (count) detail=(offline ? 'Sin conexión' : state.syncing ? 'Sincronizando' : 'Guardado en el dispositivo')+
      ' · '+count+(count===1?' pendiente':' pendientes')+' · Saldo provisional';
    else if (offline) detail='Sin conexión · Los movimientos se guardarán en este dispositivo.';
    else if (state.snapshot && !state.connected) detail='Última caja guardada · Esperando conexión.';
    syncBar.hidden=!detail;
    setText(syncMessage,detail);
    reviewSync.hidden=!count || state.authError;
    retrySync.hidden=offline || state.syncing || state.authError || (state.connected && !state.storageError && !state.queued.some(item=>!item.issue));
    if (review.open && (!count || state.authError)) review.close();
    else if (review.open && reviewed!==state.queued) showPending();
  }
  const categoryControls = [];
  const regularItems = Object.entries(regularExpenseLabels).map(([category,label]) => ({category,label}));
  for (const [items,group] of [[regularItems,refs.dailyExpenseOptions],[selectableCashboxMonthlyExpenses,refs.monthlyExpenseOptions]]) {
    group.replaceChildren();
    for (const {category,label} of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.expenseCategory = category;
      button.className = 'cb-secondary';
      button.setAttribute('aria-controls',refs.expenseDialog.id);
      button.setAttribute('aria-haspopup','dialog');
      button.textContent = label;
      let check;
      if (monthlyItems.has(category)) {
        check = document.createElement('span');
        check.className = 'cb-expense-check';
        check.setAttribute('aria-hidden','true');
        check.textContent = '✓';
        check.hidden = true;
        button.prepend(check);
      }
      group.append(button);
      categoryControls.push({category,label,button,check});
    }
  }
  let expenseDay = todayKey(), dayTimer, expenseObserver;
  let monthlyStatus = null, statusRequest = null, statusCheckedAt = 0;
  function refreshExpenseStatus(force = false) {
    if (!active() || statusRequest || !online() || session.state.authError) return;
    // Older payments entered by an administrator can live outside the cashbox document.
    const requestedMonth = expenseDay.slice(0,7);
    if (force !== true && monthlyStatus?.expenseMonth === requestedMonth && Date.now()-statusCheckedAt < 30000) return;
    const request = call({action:'expense-status'});
    statusRequest = request;
    paint(session.state);
    request.then(status => {
      if (active() && !session.state.authError) {
        monthlyStatus = status;
        statusCheckedAt = Date.now();
        session.outbox.monthly(status).catch(storageError);
      }
    }, () => {
      // Submitting an expense also checks whether this month has already been paid.
    }).finally(() => {
      statusRequest = null;
      if (!active()) return;
      if (requestedMonth !== expenseDay.slice(0,7)) refreshExpenseStatus();
      else paint(session.state);
    });
  }
  function refreshExpenseDay() {
    if (!active()) return;
    const previousMonth = expenseDay.slice(0,7);
    expenseDay = todayKey();
    paint(session.state);
    if (previousMonth !== expenseDay.slice(0,7)) refreshExpenseStatus();
    clearTimeout(dayTimer);
    const nextMidnight = Date.parse(expenseDay+'T00:00:00-03:00') + 86400000;
    dayTimer = setTimeout(refreshExpenseDay,Math.max(1,nextMidnight-Date.now()));
  }
  function stopWatch() { stopWatching?.(); stopWatching = null; }
  function startWatch() {
    if (!active() || !watch || stopWatching) return;
    stopWatching = watch(session.receive, stopWatch);
  }
  function watchConfirmed() {
    if (session.state.snapshot) startWatch();
    else stopWatch();
  }
  function resume() {
    if (document.hidden || !active()) return;
    checkPending();
    if (!online()) { session.outbox.disconnected(); return; }
    if (!distance && selected.origin && selected.destination && statedRouteError) calculate();
    if ((!stopWatching || !session.state.connected) && !session.state.busy && online()) session.load().then(watchConfirmed);
  }
  let noticeTimer;
  const session = createCashboxSession({uid,call,maps,newId,online,isCurrent:active,onChange:paint,onRestore:restore,
    onCommit:committed,notify:()=>channel?.postMessage('changed')});
  const openCosts=trackOpenCosts({uid,call,active,online,refresh:()=>paint(session.state)});
  const historyCard=createHistoryCard({refs,call,active,online,description});
  const renderHistory=()=>historyCard.render(session.state,historyVisible && !document.hidden);
  function storageError() {
    if (!active()) return;
    session.state.storageError=true;
    paint(session.state);
  }
  async function checkPending() {
    if (!active() || !session.state.draftReady || session.state.authError) return;
    try {
      session.state.storageError=false;
      await session.outbox.read();
      if (active()) await session.outbox.flush();
    } catch { storageError(); }
  }
  if (channel) channel.onmessage=checkPending;
  bind(retrySync,'click',resume);
  bind(reviewSync,'click',showPending);
  function routeStatus(text,failed=false) {
    refs.km.textContent = text;
    statedRouteError = failed;
    refs.routeRetry.hidden = !failed;
  }
  function clearRoute() {
    routeVersion++;
    distance = null;
    routeStatus('Distancia automática');
    paint(session.state);
  }
  async function calculate() {
    clearRoute();
    const {origin,destination} = selected;
    if (!origin || !destination) return;
    if (origin.source === destination.source && origin.id === destination.id) { routeStatus('Elegí dos lugares diferentes.'); return; }
    const local=origin.source==='catalog' && destination.source==='catalog' && tourismRoute(origin.id,destination.id);
    if (local) {
      distance=local.distance;
      routeStatus(pesos.format(distance)+' km · Catálogo local');
      paint(session.state);
      return;
    }
    if (!online()) {
      routeStatus('Distancia al recuperar la conexión.',true);
      paint(session.state);
      return;
    }
    const token = routeVersion;
    routeStatus('Calculando distancia…');
    try {
      const info = await maps({action:'route',origin:origin.coordinates,destination:destination.coordinates});
      if (!active() || token !== routeVersion) return;
      if (!Number.isFinite(info?.distanceKm) || info.distanceKm <= 0 || info.distanceKm > 20000) throw Error();
      distance = info.distanceKm;
      routeStatus(pesos.format(distance) + ' km · Google Maps');
    } catch {
      if (!active() || token !== routeVersion) return;
      routeStatus('Distancia pendiente. Se calculará al sincronizar.',true);
    }
    paint(session.state);
  }
  for (const part of ['origin','destination']) {
    pickers[part] = mountPicker(part==='origin' ? 'Origin' : 'Destination',{
      input:refs[part],field:refs[part+'Field'],matches:refs[part+'Matches'],clear:refs[part+'Clear'],
      signal:listeners.signal,onChange:place=>{
        selected[part]=place;
        if (part==='origin' && !place) {
          selected.destination=null;
          pickers.destination.select(null);
        }
        calculate();
      }
    });
  }
  const internalPicker=mountRentalDestination({uid,maps,
    input:refs.internal,field:refs.internalField,matches:refs.internalMatches,clear:refs.internalClear,
    signal:listeners.signal,onChange:place=>{
      internalDestination=place;
      paint(session.state);
    }
  });
  function selectInternal(place) {
    internalDestination=place;
    internalPicker.select(place);
  }
  bind(refs.amount,'keydown',event=>{
    if (event.key==='Enter' && session.state.snapshot?.billingMode==='rental') {
      event.preventDefault();
      refs.internal.focus({preventScroll:true});
    }
  });
  function resetService() {
    refs.serviceForm.reset();
    selectInternal(null);
    for (const part of ['origin','destination']) { selected[part]=null; pickers[part].select(null); }
    clearRoute();
  }
  function restore(op) {
    if (expenseSelection) clearExpenseEntry();
    if (op.action==='service' && op.billingMode==='rental') {
      refs.amount.value = pesos.format(op.amount);
      selectInternal(op.internalDestination || null);
      return;
    }
    if (op.action === 'service') {
      for (const part of ['origin','destination']) { selected[part]=op[part]; pickers[part].select(op[part]); }
      routeVersion++;
      distance = op.distanceKm;
      const local=op.origin.source==='catalog' && op.destination.source==='catalog' && tourismRoute(op.origin.id,op.destination.id);
      routeStatus(pesos.format(distance)+(local ? ' km · Catálogo local' : ' km · Google Maps'));
      refs.amount.value = pesos.format(op.amount);
      const c = op.customer;
      refs.named.checked = Boolean(c?.requested);
      refs.customerName.value = c?.name || '';
      refs.docType.value = c?.documentType || 'DNI';
      refs.docNumber.value = c?.documentNumber || '';
      refs.vat.value = c?.vatCondition || '';
    }
  }
  function committed(action) {
    if (action === 'expense' || action === 'close') clearExpenseEntry();
    if (action === 'service' || action === 'close') resetService();
    if (action === 'close') { enteringPin=false; refs.closeForm.reset(); }
    if (action==='service' && root.dispatchEvent && typeof CustomEvent!=='undefined') root.dispatchEvent(new CustomEvent('cb-service-saved'));
  }
  function customer() {
    if (!refs.named.checked) return null;
    return {requested:true,name:refs.customerName.value.trim(),documentType:refs.docType.value,
      documentNumber:refs.docType.value==='DNI' ? refs.docNumber.value.replaceAll('.','').trim() : refs.docNumber.value.trim(),vatCondition:refs.vat.value};
  }
  function validCustomer(c) {
    if (!c) return true;
    const digits = c.documentNumber.replace(/[.\s-]/g,'');
    const docOk = c.documentType === 'CUIT' ? /^\d{11}$/.test(digits) :
      c.documentType === 'DNI' ? /^\d{1,11}$/.test(digits) : Boolean(c.documentNumber);
    return Boolean(c.name && c.vatCondition && docOk);
  }
  function notice(state) {
    if (lastFeedback === state.feedback) return;
    clearTimeout(noticeTimer);
    lastFeedback = state.feedback;
    refs.serviceNotice.hidden = refs.cashNotice.hidden = refs.newExpenseNotice.hidden = true;
    if (!state.feedback) return;
    const {kind,action,detail} = state.feedback;
    const panel = action === 'service' ? refs.serviceNotice : action === 'expense' ? refs.newExpenseNotice : refs.cashNotice;
    if (action === 'expense' && kind === 'error' && refs.expenseDialog.open)
      refs.expenseDialog.append(panel);
    if (action === 'expense' && kind === 'error') queueMicrotask(() => refreshExpenseStatus(true));
    panel.dataset.kind = kind;
    panel.replaceChildren();
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    const use = document.createElementNS(svg.namespaceURI,'use');
    svg.setAttribute('aria-hidden','true');
    use.setAttribute('href',kind === 'success' ? '#cb-check' : '#cb-alert');
    svg.append(use);
    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = kind === 'success' ? 'EXITOSO' : kind === 'error' ? 'FALLO, VUELVE A INTENTAR' : 'Confirmación pendiente';
    const body = document.createElement('small');
    body.textContent = detail;
    copy.append(title,body);
    panel.append(svg,copy);
    if (state.pending || action === 'get') {
      const retry = document.createElement('button');
      retry.type = 'button'; retry.className = 'cb-text'; retry.textContent = 'Reintentar';
      retry.addEventListener('click',() => {
        const pending = session.state.pending;
        if (pending?.action === 'expense') openExpenseEntry(pending.category,retry,pending);
        else session.retry().then(watchConfirmed);
      });
      panel.append(retry);
    }
    panel.hidden = false;
    if (kind === 'success') noticeTimer=setTimeout(()=>{panel.hidden=true;},3000);
  }
  let lastConfirmedBox;
  function paint(state) {
    const {pending,busy} = state;
    if(state.snapshot&&state.connected&&!busy&&!pending&&!state.syncing&&!state.queued.length&&!state.authError&&!state.storageError){
      const stamp=state.snapshot.cycleId+':'+state.snapshot.revision;
      const previous=lastConfirmedBox;
      lastConfirmedBox=stamp;
      if(previous&&previous!==stamp&&root.dispatchEvent&&typeof CustomEvent!=='undefined'){
        root.dispatchEvent(new CustomEvent('cb-summary-updated'));
      }
    }
    const snapshot=projectedCashbox(openCosts.resolve(state),state.queued);
    const {canClose,amountDue}=openCashboxBalance(snapshot);
    const due=amountDue>0;
    const canCloseWithPin=canClose && !due && snapshot.net>0;
    if (enteringPin && (!canCloseWithPin || closeBase?.cycleId!==snapshot.cycleId)) {
      enteringPin=false;
      refs.closeForm.reset();
    }
    const rental = snapshot?.billingMode === 'rental';
    refs.trialLabel.hidden = snapshot?.nonFiscalTrial !== true;
    const modeKey = rental ? 'rental-'+snapshot.billingModeVersion : 'service';
    if (snapshot && previousMode!==modeKey) {
      const changed = previousMode!==undefined;
      previousMode = modeKey;
      if (changed) {
        // Changing the fiscal meaning of an open draft needs a fresh confirmation.
        resetService();
        root.dispatchEvent(new CustomEvent('cb-mode-changed'));
      }
    }
    serviceButton.disabled = !snapshot || !state.draftReady || Boolean(pending) || enteringPin || state.authError;
    way.hidden = kmBox.hidden = invoiceLabel.hidden = rental;
    refs.serviceForm.dataset.billing = rental ? 'rental' : 'service';
    syncStatus(state);
    showCorrections(state);
    renderHistory();
    const month = expenseDay.slice(0,7);
    const external = snapshot && (monthlyStatus?.expenseMonth===month ? monthlyStatus.monthlyExpenses :
      state.monthly?.expenseMonth===month ? state.monthly.monthlyExpenses : null);
    const paid = {canon:external?.canon,patente:external?.patente,
      ...(snapshot?.expenseMonth === month ? snapshot.monthlyExpenses : {})};
    const reserved=new Set(state.queued.filter(item=>!item.issue && item.op.expenseMonth===month).map(item=>item.op.category));
    const staleExpense = expenseSelection && !expenseSelection.pending && !pending && !busy && (paid[expenseSelection.category] > 0 ||
        (expenseSelection.expenseMonth && expenseSelection.expenseMonth !== month) ||
        expenseSelection.base?.cycleId !== snapshot?.cycleId);
    if (staleExpense && (state.feedback === expenseSelection.feedbackAtOpen || state.feedback?.kind !== 'error'))
      clearExpenseEntry();
    const sendingPayment=state.queued.some(item=>item.op.action==='remit' && !item.issue);
    const locked = state.authError || !state.draftReady || Boolean(pending) || (busy && Boolean(snapshot)) || sendingPayment;
    if (sendingPayment) serviceButton.disabled=true;
    for (const el of refs.serviceForm.querySelectorAll('input,select,button')) el.disabled = locked;
    const amount = readPesos(refs.amount.value);
    const validServiceAmount = amount > 0 && amount <= 100000000;
    refs.amount.setAttribute('aria-invalid',String(Boolean(refs.amount.value) && !validServiceAmount));
    const requiresReceiver = !rental && amount >= 10000000;
    if (requiresReceiver) refs.named.checked = true;
    refs.named.disabled = rental || locked || requiresReceiver;
    const amountNote = amount > 100000000 ? 'El máximo por servicio es $ 100.000.000.' :
      requiresReceiver ? 'Por este importe, completá los datos del pasajero.' : '';
    refs.amountNote.hidden = !amountNote;
    setText(refs.amountNote, amountNote);
    const named = !rental && refs.named.checked;
    const needsCuit = named && ['registered','monotributo','exempt'].includes(refs.vat.value);
    if (needsCuit) refs.docType.value = 'CUIT';
    refs.docType.disabled = locked || needsCuit;
    refs.named.setAttribute('aria-expanded',String(named));
    refs.customerFields.hidden = !named;
    refs.customerFields.disabled = !named || locked;
    refs.destinationField.hidden = rental || !selected.origin;
    refs.origin.disabled = rental || locked;
    refs.destination.disabled = rental || locked || !selected.origin;
    refs.internalField.hidden = !rental;
    refs.internal.disabled = refs.internalClear.disabled = !rental || locked;
    const hint = rental ? 'next' : 'done';
    if (refs.amount.enterKeyHint!==hint) refs.amount.enterKeyHint=hint;
    refs.serviceDetails.hidden = !rental && !(selected.origin && selected.destination);
    const routePending=!rental && statedRouteError && selected.origin && selected.destination;
    const incompleteDestination=rental && !hasDestination(internalDestination,refs.internal.value);
    refs.charge.disabled = locked || !snapshot || incompleteDestination || (!rental && !distance && !routePending) || !validServiceAmount || expenseSelection !== null || enteringPin || (!rental && !validCustomer(customer()));
    setText(refs.charge, !online() || routePending ? 'Guardar cobro pendiente' : 'Confirmar cobro');
    refs.routeRetry.hidden = !statedRouteError;
    setText(refs.revenue, snapshot ? signedAmount(snapshot.revenue) : '—');
    const currentBox=state.authError?null:snapshot;
    const nextIndicator=driverIndicator(currentBox);
    if(refs.efficiency && indicator!==nextIndicator){
      indicator=nextIndicator;
      refs.efficiency.innerHTML=indicator;
      if(refs.efficiencyBadge)refs.efficiencyBadge.innerHTML=indicator;
    }
    if(refs.efficiencyMeaning){
      const {meaning,band}=driverHelp(currentBox);
      setText(refs.efficiencyMeaning,meaning);
      for(const item of refs.efficiencyScale?.children||[]){
        if(item.dataset.band===band)item.setAttribute('aria-current','true');
        else item.removeAttribute('aria-current');
      }
    }
    setText(refs.expenses, snapshot ? (snapshot.expenses ? '−' : '') + formatAmount(snapshot.expenses) : '—');
    setText(refs.net, snapshot ? signedAmount(snapshot.net) : '—');
    refs.balance.hidden = !due;
    refs.balance.disabled=locked || !due || Boolean(state.queued.length) || expenseSelection!==null || enteringPin;
    setText(refs.driverShare, due ? '$'+pesos.format(amountDue) : '');
    refs.close.disabled = !canCloseWithPin || locked || !online() || !state.connected || Boolean(state.queued.length) || expenseSelection !== null;
    setText(refs.close, busy && pending?.action === 'close' ? 'Cerrando caja…' : 'Cerrar caja');
    refs.close.setAttribute('aria-expanded',String(enteringPin));
    refs.close.hidden = !canCloseWithPin || enteringPin;
    refs.closeForm.hidden = !enteringPin;
    refs.closePin.disabled = refs.cancelClose.disabled = locked;
    refs.confirmClose.disabled = refs.close.disabled || !/^\d{4}$/.test(refs.closePin.value);
    const expenseLocked = locked || enteringPin;
    for (const {category,label,button,check} of categoryControls) {
      const sharedWithAdmin = category === 'canon' || category === 'patente';
      const paidAmount = paid[category];
      const isPaid = Number.isFinite(paidAmount) && paidAmount > 0;
      button.disabled = isPaid || reserved.has(category) || expenseLocked || !snapshot || (online() && sharedWithAdmin && Boolean(statusRequest) && !external);
      button.setAttribute('aria-expanded',String(expenseSelection?.category === category));
      if (check) {
        const unpaid = !isPaid && Boolean(snapshot) && (!sharedWithAdmin || Boolean(external));
        button.toggleAttribute('data-paid',isPaid);
        button.toggleAttribute('data-unpaid',unpaid);
        check.hidden = !isPaid;
        button.toggleAttribute('data-queued',reserved.has(category));
        button.setAttribute('aria-label',label+(isPaid ? ', pagado' : reserved.has(category) ? ', pendiente de sincronización' : unpaid ? ', sin pagar' : ''));
      }
    }
    const enteredAmount = readPesos(refs.expenseEntryAmount.value);
    const validAmount = enteredAmount > 0 && enteredAmount <= 100000000;
    const invalidExpenseAmount = Boolean(refs.expenseEntryAmount.value) && !validAmount;
    refs.expenseEntryAmount.setAttribute('aria-invalid',String(invalidExpenseAmount));
    refs.expenseEntryAmount.disabled = busy;
    refs.expenseEntryError.hidden = !invalidExpenseAmount;
    refs.cancelExpense.disabled = busy;
    refs.confirmExpense.disabled = !expenseSelection || staleExpense || busy || !validAmount ||
      (Boolean(pending) && expenseSelection?.pending?.operationId !== pending.operationId);
    notice(state);
  }
  for(const input of [refs.amount,refs.expenseEntryAmount]) {
    bind(input,'input',event=>formatTypedPesos(input,event));
  }
  bind(refs.docNumber,'input',event=>{
    if (refs.docType.value==='DNI' && /^[\d.]+$/.test(refs.docNumber.value))
      formatTypedPesos(refs.docNumber,{isComposing:event.isComposing});
  });
  bind(refs.serviceForm,'input',()=>paint(session.state));
  bind(refs.serviceForm,'change',()=>paint(session.state));
  bind(refs.routeRetry,'click',calculate);
  bind(refs.logout,'click',logout);
  bind(refs.serviceForm,'submit',e => {
    e.preventDefault();
    if (refs.charge.disabled) return;
    if (session.state.snapshot?.billingMode==='rental' && !hasDestination(internalDestination,refs.internal.value)) {
      paint(session.state);
      return;
    }
    const trip = driverServiceFields(session.state.snapshot,readPesos(refs.amount.value),selected,distance,customer(),internalDestination);
    session.submit('service',trip);
  });
  function clearExpenseEntry() {
    expenseSelection = null;
    if (refs.expenseDialog.open) refs.expenseDialog.close();
    refs.expenseEntryForm.reset();
    if (refs.newExpenseNotice.parentElement === refs.expenseDialog) refs.expenseDialog.after(refs.newExpenseNotice);
  }
  function openExpenseEntry(category,opener,pending) {
    if (session.state.busy) return;
    const item = monthlyItems.get(category);
    const focusField = pending ? refs.confirmExpense : refs.expenseEntryAmount;
    if (expenseSelection?.category === category) { focusField.focus({preventScroll:true}); return; }
    const expenseMonth = item ? (pending?.expenseMonth || todayKey().slice(0,7)) : null;
    expenseSelection = {category,expenseMonth,pending,opener,base:session.state.snapshot,feedbackAtOpen:session.state.feedback};
    refs.expenseEntryForm.reset();
    if (!pending && session.state.feedback?.action === 'expense') refs.newExpenseNotice.hidden = true;
    setText(refs.expenseEntryTitle,item?.label || regularExpenseLabels[category]);
    refs.expenseEntryAmount.value = pending ? pesos.format(pending.amount) : '';
    refs.expenseEntryAmount.readOnly = Boolean(pending);
    refs.expenseEntryAmount.autofocus = !pending;
    paint(session.state);
    if (!expenseSelection) return;
    refs.expenseDialog.showModal();
    focusField.focus({preventScroll:true});
  }
  function cancelExpenseEntry() {
    if (session.state.busy) return;
    const opener = expenseSelection?.opener;
    clearExpenseEntry();
    paint(session.state);
    opener?.focus({preventScroll:true});
  }
  bind(refs.cancelExpense,'click',cancelExpenseEntry);
  bind(refs.expenseDialog,'cancel',event => { event.preventDefault(); cancelExpenseEntry(); });
  bind(refs.expenseDialog,'click',event => {
    if (event.target !== refs.expenseDialog) return;
    const box = refs.expenseDialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) cancelExpenseEntry();
  });
  bind(refs.expenseEntryForm,'input',() => paint(session.state));
  bind(refs.expenseEntryForm,'submit',event => {
    event.preventDefault();
    if (refs.confirmExpense.disabled) return;
    const selection = expenseSelection;
    const {category,expenseMonth,pending,base} = selection;
    const amount = readPesos(refs.expenseEntryAmount.value);
    const fields = {category,amount};
    if (expenseMonth) fields.expenseMonth = expenseMonth;
    const attempt = pending ? session.retry() : session.submit('expense',fields,base);
    attempt.then(() => {
      if (!active()) return;
      watchConfirmed();
      if (selection !== expenseSelection || session.state.feedback?.kind !== 'error') return;
      selection.pending = session.state.pending;
      if (selection.base?.cycleId === session.state.snapshot?.cycleId) selection.base = session.state.snapshot;
      refs.expenseEntryAmount.readOnly = Boolean(selection.pending);
      paint(session.state);
      const nextField = selection.pending ? refs.confirmExpense : refs.expenseEntryAmount;
      nextField.focus({preventScroll:true});
    });
  });
  bind(refs.expenseEntryAmount,'focus',refreshExpenseStatus);
  bind(refs.expenseCategories,'click',event => {
    const button = event.target.closest('button[data-expense-category]');
    if (!button || button.disabled || button.hidden) return;
    openExpenseEntry(button.dataset.expenseCategory,button);
  });
  bind(refs.moreHistory,'click',()=>historyCard.older());
  bind(refs.retryHistory,'click',()=>historyCard.retry());
  let remittance,openingRemittance=false;
  bind(refs.balance,'click',()=>openPayment(null,refs.balance));
  async function openPayment(correction,opener) {
    if (opener.disabled || remittance || openingRemittance) return;
    const snapshot=session.state.snapshot;
    openingRemittance=true;
    try {
      const {openRemittance}=await import('./driver-remittance.js?v=20261213-cierre-pasos');
      if (!active() || session.state.authError || opener.disabled || !opener.isConnected) return;
      if (!correction && snapshot!==session.state.snapshot) return;
      remittance=openRemittance({root,name,snapshot,sampleProof,correction,onClose:()=>{
        remittance=null;
        if(active() && opener.isConnected)opener.focus({preventScroll:true});
      },submit:async fields=>{
        if (!active() || session.state.authError) throw Error('Volvé a iniciar sesión.');
        if (correction) return session.correctProof(correction,fields);
        const {cycleId,revision}=snapshot;
        const command={action:'remit',cycleId,revision,...fields};
        if (!command.depositCents) delete command.depositFile;
        if (!command.transferCents) delete command.transferFile;
        try { await session.outbox.enqueue(command); }
        catch(e) { throw e.local?e:Error('No se pudo guardar el comprobante en el teléfono. Revisá el espacio disponible.'); }
        if (active()) {
          session.state.feedback=null;
          paint(session.state);
          session.outbox.flush();
        }
      }});
    } catch {
      if (active()) {
        session.state.feedback={kind:'error',action:'remit',detail:'No se pudo abrir la rendición. Volvé a intentar con conexión.'};
        paint(session.state);
      }
    } finally {openingRemittance=false;}
  }
  bind(refs.close,'click',()=>{
    if (refs.close.disabled) return;
    closeBase=session.state.snapshot;
    enteringPin=true; refs.closePin.value=''; paint(session.state); refs.closePin.focus();
  });
  bind(refs.closePin,'input',()=>paint(session.state));
  function dismissPin() {
    enteringPin=false; refs.closePin.value=''; paint(session.state); refs.close.focus();
  }
  bind(refs.cancelClose,'click',dismissPin);
  bind(refs.closePin,'keydown',e=>{ if(e.key==='Escape') { e.preventDefault(); dismissPin(); } });
  bind(refs.closeForm,'submit',e=>{
    e.preventDefault();
    if (refs.confirmClose.disabled) return;
    const pin=refs.closePin.value;
    enteringPin=false; refs.closePin.value='';
    session.close(pin,closeBase);
  });
  refs.name.textContent = name;
  resetService();
  clearExpenseEntry();
  root.hidden = false;
  const theme = document.querySelector('meta[name="theme-color"]');
  const previousColor = theme?.content;
  if (theme) theme.content = getComputedStyle(root).getPropertyValue('--cb-back').trim() || previousColor;
  refreshExpenseDay();
  if ('IntersectionObserver' in window) {
    expenseObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) refreshExpenseStatus();
    });
    expenseObserver.observe(refs.expenseCategories);
    historyObserver=new IntersectionObserver(entries=>{
      historyVisible=entries.at(-1).isIntersecting;
      renderHistory();
    });
    historyObserver.observe(refs.historyCard);
  } else {
    historyVisible=true;
    refreshExpenseStatus();
  }
  bind(document,'visibilitychange',() => {
    renderHistory();
    if (!document.hidden) {
      refreshExpenseDay();
      if (monthlyStatus) refreshExpenseStatus();
    }
  });
  bind(window,'online',refreshExpenseStatus);
  bind(window,'offline',()=>{
    session.outbox.disconnected();
    if (!distance && selected.origin && selected.destination) calculate();
  });
  bind(document,'visibilitychange',resume);
  bind(window,'pageshow',resume);
  bind(window,'online',resume);
  bind(window,'online',renderHistory);
  startWatch();
  session.load().then(watchConfirmed);
  return {clearRecentDestinations:internalPicker.clearRecent,
    readyForNotice:()=>Boolean(session.state.snapshot && session.state.connected && !session.state.busy &&
      !session.state.syncing && !session.state.pending && !session.state.queued.length && !session.state.authError &&
      !session.state.storageError && !enteringPin && !root.hidden),
    dispose() {
    remittance?.close();
    stopWatching?.();
    session.outbox.dispose();
    channel?.close();
    if (review.open) review.close();
    review.remove();
    syncBar.remove();
    corrections.remove();
    clearTimeout(noticeTimer);
    clearTimeout(dayTimer);
    expenseObserver?.disconnect();
    historyObserver?.disconnect();
    listeners.abort();
    openCosts.dispose();
    historyCard.dispose();
    root.hidden = true;
    if (theme) theme.content = previousColor;
    refs.serviceForm.reset(); refs.closeForm.reset(); clearExpenseEntry();
    refs.efficiency?.replaceChildren();
    refs.efficiencyBadge?.replaceChildren();
    if(refs.efficiencyMeaning)setText(refs.efficiencyMeaning,'');
    for(const item of refs.efficiencyScale?.children||[])item.removeAttribute('aria-current');
    refs.name.textContent = '';
    refs.cashNotice.hidden = refs.serviceNotice.hidden = refs.newExpenseNotice.hidden = true;
  }};
}
