import {airportPlace, cashboxRouteForDestination} from './functions/cashbox-routes.mjs';
import {mountCashboxStatements} from './cashbox-statements-ui.js';

const pesos = new Intl.NumberFormat('es-AR', {maximumFractionDigits:2});
const formatAmount = value => '$ ' + pesos.format(Math.abs(value));
const channels = {qr_card:'QR / Tarjeta',alias:'Alias',cash:'Efectivo'};
const clock = new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const calendarDate = new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',day:'2-digit',month:'2-digit'});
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

// Keep the *exact* outstanding request until the server acknowledges it. The
// transaction also serializes two tabs trying to start their own operation.
async function pendingTransaction(uid, mode, update) {
  return new Promise((resolve, reject) => {
    const opened = indexedDB.open('explora-driver-cashbox', 1);
    opened.onupgradeneeded = () => opened.result.createObjectStore('pending');
    opened.onerror = () => reject(opened.error);
    opened.onsuccess = () => {
      const db = opened.result;
      const tx = db.transaction('pending', mode);
      const records = tx.objectStore('pending');
      let result;
      const read = records.get(uid);
      read.onsuccess = () => { result = update(read.result || null, records); };
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('No se guardó la operación.')); };
    };
  });
}

const durablePending = {
  read: uid => pendingTransaction(uid, 'readonly', current => current),
  claim: (uid, proposed) => pendingTransaction(uid, 'readwrite', (current, records) => {
    if (current) return current;
    records.add(proposed, uid);
    return proposed;
  }),
  release: (uid, id) => pendingTransaction(uid, 'readwrite', (current, records) => {
    if (current?.operationId === id) records.delete(uid);
  })
};

function verifiedSnapshot(data) {
  if (!data?.cycleId || !Number.isInteger(data.revision) || data.revision < 0 ||
      !Number.isInteger(data.serviceCount) || data.serviceCount < 0 ||
      !['revenue','expenses','net','toDavid'].every(key => Number.isFinite(data[key]))) {
    throw new Error('Respuesta de caja incompleta.');
  }
  return data;
}

const successMessage = {
  service:'Servicio registrado.', expense:'Gasto registrado.', expenses:'Gastos guardados.', close:'Caja cerrada.'
};

export function createCashboxSession({uid, call, store=durablePending, newId=()=>crypto.randomUUID(),
  isCurrent=()=>true, onChange=()=>{}, onRestore=()=>{}, onCommit=()=>{}}) {
  const state = {snapshot:null, pending:null, busy:false, feedback:null};
  const paint = () => { if (isCurrent()) onChange(state); };
  function applySnapshot(data,fromGet=false) {
    const next = verifiedSnapshot(data);
    if (fromGet && state.snapshot?.cycleId===next.cycleId && state.snapshot?.sequence===next.sequence) {
      state.snapshot={...state.snapshot,canPublishStatement:Boolean(next.canPublishStatement)};
      return true;
    }
    if (state.snapshot && Number.isSafeInteger(state.snapshot.sequence) &&
        (!Number.isSafeInteger(next.sequence) || next.sequence <= state.snapshot.sequence)) return false;
    state.snapshot = next;
    return true;
  }
  function receive(data) {
    if (isCurrent() && applySnapshot(data)) paint();
  }
  function restore(operation) {
    state.pending = operation;
    onRestore(operation);
    state.feedback = {kind:'pending', action:operation.action, detail:'Reintentá para verificar la operación pendiente.'};
  }
  async function load() {
    if (state.busy || !isCurrent()) return;
    state.busy = true;
    paint();
    try {
      const pending = await store.read(uid);
      if (!isCurrent()) return;
      if (pending) restore(pending);
      const current = verifiedSnapshot(await call({action:'get'}));
      if (!isCurrent()) return;
      applySnapshot(current,true);
      if (!pending) { state.pending = null; state.feedback = null; }
    } catch {
      if (!isCurrent()) return;
      if (!state.pending && !state.snapshot) {
        state.feedback = {kind:'error',action:'get',detail:'No se pudo cargar tu caja.'};
      }
    } finally {
      state.busy = false;
      paint();
    }
  }
  async function run(action, fields, retrying, closePin, expected) {
    if (!isCurrent() || state.busy || (!retrying && (!state.snapshot || state.pending))) return;
    state.busy = true;
    state.feedback = null;
    paint();
    let op;
    try {
      if (retrying) {
        op = state.pending;
      } else {
        const base = expected || state.snapshot;
        const proposed = {action,cycleId:base.cycleId,revision:base.revision,operationId:newId()};
        if (action !== 'close') Object.assign(proposed,fields);
        op = await store.claim(uid, proposed);
        if (!isCurrent()) return;
        if (op.operationId !== proposed.operationId) { restore(op); return; }
        state.pending = op;
        paint();
      }
      // The PIN authorizes this request only. The durable command contains no credential.
      const request = closePin && action === 'close' ? {...op,pin:closePin} : op;
      const updated = verifiedSnapshot(await call(request));
      await store.release(uid, op.operationId);
      if (!isCurrent()) return;
      applySnapshot(updated);
      state.pending = null;
      onCommit(action,updated);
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
          applySnapshot(await call({action:'get'}));
        } catch { /* A subsequent load or replay can safely recover. */ }
        detail = code === 'aborted' ? 'La caja cambió. Revisá los importes y volvé a confirmar.' :
          error.message || 'Revisá los datos y volvé a confirmar.';
      }
      state.feedback = {kind:'error',action:state.snapshot || state.pending ? action : 'get',detail};
    } finally {
      state.busy = false;
      paint();
    }
  }
  return {
    state, load, receive,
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

export function mountDriverCashbox({root,uid,name,call,watch,maps,mountPicker,tourismRoute,logout,isCurrent,newId}) {
  const refs = Object.fromEntries([...root.querySelectorAll('[data-cb]')].map(el => [el.dataset.cb,el]));
  const listeners = new AbortController();
  const active = () => !listeners.signal.aborted && isCurrent();
  const bind = (el,event,fn) => el.addEventListener(event,fn,{signal:listeners.signal});
  const selected = {origin:null,destination:null};
  let distance = null, routeVersion = 0, statedRouteError = false, editingExpense = false;
  let enteringPin = false, lastFeedback, stopWatching, closeBase, expenseBase;
  let ledgerVersion = '', ledgerCycle = '', ledgerRequest = 0;
  const payments = [...refs.channels.querySelectorAll('[data-channel]')];
  const statements = mountCashboxStatements(refs.statements,{call,name,isCurrent:active});
  function watchConfirmed() {
    if (!active() || !watch || stopWatching || !session.state.snapshot) return;
    stopWatching = watch(session.receive, () => { stopWatching?.(); stopWatching = null; });
  }
  function resume() {
    if (!document.hidden && active() && (!stopWatching || session.state.snapshot?.serviceCount===0)) session.load().then(watchConfirmed);
  }
  let noticeTimer;
  const session = createCashboxSession({uid,call,newId,isCurrent:active,onChange:paint,onRestore:restore,onCommit:committed});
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
      routeStatus('No se pudo calcular la distancia.',true);
    }
    paint(session.state);
  }
  const picker = mountPicker('Destination',{input:refs.destination,field:refs.destinationField,
    matches:refs.destinationMatches,clear:refs.destinationClear,signal:listeners.signal,onChange:chooseDestination});
  function chooseDestination(place) {
    const route = place ? cashboxRouteForDestination(place) : {origin:null,destination:null};
    Object.assign(selected,route);
    refs.routeOrigin.textContent = route.origin ? 'Salida · '+route.origin.label : '';
    calculate();
  }
  bind(refs.airport,'click',()=>{
    picker.select(airportPlace);
    chooseDestination(airportPlace);
  });
  function resetService() {
    refs.serviceForm.reset();
    picker.select(null);
    chooseDestination(null);
  }
  function restore(op) {
    if (op.action === 'service') {
      Object.assign(selected,{origin:op.origin,destination:op.destination});
      picker.select(op.destination);
      refs.routeOrigin.textContent = 'Salida · '+op.origin.label;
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
    if (op.action === 'expense' || op.action === 'expenses') {
      refs.expenseCategory.value = op.category || '';
      editingExpense = true;
      refs.expenseAmount.value = pesos.format(op.amount);
    }
  }
  function committed(action,updated) {
    if (action === 'service' || action === 'close') resetService();
    if (action === 'expense' || action === 'expenses' || action === 'close') {
      editingExpense = false;
      refs.expenseForm.reset();
    }
    if (action === 'close') { enteringPin=false; refs.closeForm.reset(); statements.refresh(true,updated.emittedStatementIds); }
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
    refs.serviceNotice.hidden = refs.expenseNotice.hidden = refs.cashNotice.hidden = true;
    if (!state.feedback) return;
    const {kind,action,detail} = state.feedback;
    const panel = action === 'service' ? refs.serviceNotice : action === 'expense' ? refs.expenseNotice : refs.cashNotice;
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
      retry.addEventListener('click',()=>session.retry().then(watchConfirmed),{once:true});
      panel.append(retry);
    }
    panel.hidden = false;
    if (kind === 'success') noticeTimer=setTimeout(()=>{panel.hidden=true;},3000);
  }
  async function loadLedger(snapshot) {
    if (!snapshot) return;
    const key = snapshot.cycleId + '/' + snapshot.revision;
    if (key === ledgerVersion) return;
    ledgerVersion = key;
    const request = ++ledgerRequest;
    const cycleChanged = ledgerCycle !== snapshot.cycleId;
    if (cycleChanged) {
      if (ledgerCycle) statements.refresh();
      ledgerCycle = snapshot.cycleId;
      refs.timeline.replaceChildren();
      refs.totalKm.textContent='';
    }
    refs.timelineRetry.hidden = true;
    refs.timelineStatus.hidden = false;
    if (snapshot.revision === 0) {
      refs.timelineStatus.textContent='Todavía no registraste movimientos en esta caja.';
      refs.totalKm.textContent='0 km';
      return;
    }
    refs.timelineStatus.textContent='Actualizando movimientos…';
    try {
      const all = new Map(), cursors = new Set();
      let afterId;
      do {
        const result = await call({action:'timeline',cycleId:snapshot.cycleId,...(afterId ? {afterId} : {})});
        if (!active() || request!==ledgerRequest) return;
        if (result.cycleId!==snapshot.cycleId || !Array.isArray(result.entries)) throw Error('Historial incompleto');
        for (const entry of result.entries) all.set(entry.id,entry);
        afterId=result.nextAfterId;
        if (afterId && cursors.has(afterId)) throw Error('Página repetida');
        cursors.add(afterId);
      } while (afterId);
      const entries=[...all.values()].sort((a,b)=>a.atMs-b.atMs || a.id.localeCompare(b.id));
      const fragment=document.createDocumentFragment();
      let kilometers=0;
      for (const e of entries) {
        const li=document.createElement('li'), time=document.createElement('time'), detail=document.createElement('div');
        const title=document.createElement('b'), note=document.createElement('small'), value=document.createElement('strong');
        const date=new Date(e.atMs);
        time.dateTime=date.toISOString();
        time.textContent=clock.format(date);
        const day=document.createElement('small');
        day.textContent=calendarDate.format(date);
        time.append(day);
        if (e.kind==='service') {
          title.textContent=e.destination || 'Servicio';
          note.textContent=[channels[e.collectionChannel],Number.isFinite(e.distanceKm) ? pesos.format(e.distanceKm)+' km' : ''].filter(Boolean).join(' · ');
          if (Number.isFinite(e.distanceKm)) kilometers+=e.distanceKm;
        } else {
          title.textContent=e.kind==='expenses' ? 'Ajuste de gastos anterior' : e.category==='fuel' ? 'Gasto de combustible' : 'Gasto de lavado';
        }
        value.textContent=(e.kind==='service' ? '' : e.amount<0 ? '+ ' : '− ')+formatAmount(e.amount);
        detail.append(title,note); li.append(time,detail,value); fragment.append(li);
      }
      refs.timeline.replaceChildren(fragment);
      refs.totalKm.textContent=pesos.format(kilometers)+' km';
      refs.timelineStatus.textContent=entries.length ? '' : 'Todavía no registraste movimientos en esta caja.';
      refs.timelineStatus.hidden=Boolean(entries.length);
    } catch {
      if (!active() || request!==ledgerRequest) return;
      refs.timelineStatus.textContent='No se pudieron actualizar los movimientos.';
      refs.timelineRetry.hidden=false;
    }
  }
  function paint(state) {
    const {snapshot,pending,busy} = state;
    const locked = busy || Boolean(pending);
    for (const el of refs.serviceForm.querySelectorAll('input,select,button')) el.disabled = locked;
    const amount = readPesos(refs.amount.value);
    const requiresReceiver = amount >= 10000000;
    if (requiresReceiver) refs.named.checked = true;
    refs.named.disabled = locked || requiresReceiver;
    const amountNote = amount > 100000000 ? 'El máximo por servicio es $ 100.000.000.' :
      requiresReceiver ? 'Por este importe, completá los datos del pasajero.' : '';
    refs.amountNote.hidden = !amountNote;
    setText(refs.amountNote, amountNote);
    const named = refs.named.checked;
    const needsCuit = named && ['registered','monotributo','exempt'].includes(refs.vat.value);
    if (needsCuit) refs.docType.value = 'CUIT';
    refs.docType.disabled = locked || needsCuit;
    refs.named.setAttribute('aria-expanded',String(named));
    refs.customerFields.hidden = !named;
    refs.customerFields.disabled = !named || locked;
    refs.serviceDetails.hidden = !selected.destination;
    refs.airport.hidden = Boolean(selected.destination);
    refs.channels.hidden = !(amount > 0);
    for (const button of payments) button.disabled = locked || !snapshot || !distance || !amount || amount > 100000000 || editingExpense || enteringPin || !validCustomer(customer());
    refs.routeRetry.hidden = !statedRouteError;
    refs.editExpenses.disabled = !snapshot || locked || enteringPin;
    refs.editExpenses.setAttribute('aria-expanded',String(editingExpense));
    refs.expenseForm.hidden = !editingExpense;
    refs.expenseAmount.disabled = refs.expenseCategory.disabled = refs.cancelExpense.disabled = locked;
    const expense = readPesos(refs.expenseAmount.value);
    refs.saveExpense.disabled = locked || !snapshot || !(expense > 0 && expense <= 100000000) || !refs.expenseCategory.value;
    if (snapshot) loadLedger(snapshot);
    refs.close.disabled = locked || editingExpense || !snapshot || (snapshot.serviceCount === 0 && snapshot.expenses === 0 && !snapshot.canPublishStatement);
    setText(refs.close, busy && pending?.action === 'close' ? 'Cerrando caja…' : 'CERRAR MI CAJA');
    refs.close.setAttribute('aria-expanded',String(enteringPin));
    refs.close.hidden = enteringPin;
    refs.closeForm.hidden = !enteringPin;
    refs.closePin.disabled = refs.cancelClose.disabled = locked;
    refs.confirmClose.disabled = refs.close.disabled || !/^\d{4}$/.test(refs.closePin.value);
    notice(state);
  }
  for(const input of [refs.amount,refs.expenseAmount]) {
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
  bind(refs.serviceForm,'submit',e=>e.preventDefault());
  for (const button of payments) bind(button,'click',()=>{
    if (button.disabled) return;
    const receiver = customer();
    const trip = {...selected,distanceKm:distance,amount:readPesos(refs.amount.value),collectionChannel:button.dataset.channel};
    if (receiver) trip.customer = receiver;
    session.submit('service',trip);
  });
  bind(refs.editExpenses,'click',()=>{
    if (editingExpense) { editingExpense=false; paint(session.state); return; }
    editingExpense = true;
    expenseBase = session.state.snapshot;
    refs.expenseForm.reset();
    paint(session.state);
    refs.expenseCategory.focus();
  });
  bind(refs.expenseCategory,'change',()=>paint(session.state));
  bind(refs.expenseAmount,'input',()=>paint(session.state));
  bind(refs.cancelExpense,'click',()=>{editingExpense=false; paint(session.state); refs.editExpenses.focus();});
  bind(refs.expenseForm,'submit',e=>{
    e.preventDefault();
    if (!refs.saveExpense.disabled) {
      const base = expenseBase || session.state.snapshot;
      session.submit('expense',{amount:readPesos(refs.expenseAmount.value),category:refs.expenseCategory.value},base).then(() => {
        if (active()) expenseBase = session.state.snapshot;
      });
    }
  });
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
  bind(refs.timelineRetry,'click',()=>{ ledgerVersion=''; loadLedger(session.state.snapshot); });
  refs.name.textContent = name;
  statements.refresh(false);
  resetService();
  refs.expenseForm.reset();
  root.hidden = false;
  paint(session.state);
  let dayTimer;
  function scheduleDayBoundary() {
    // Iguazú calendar uses UTC−03. Recheck report eligibility even if the page stays open.
    const now=Date.now(), local=new Date(now-3*3600000);
    const next=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate()+1,3);
    dayTimer=setTimeout(()=>{ resume(); scheduleDayBoundary(); },Math.max(1000,next-now+1000));
  }
  scheduleDayBoundary();
  bind(document,'visibilitychange',resume);
  bind(window,'online',resume);
  session.load().then(watchConfirmed);
  return {dispose() {
    stopWatching?.();
    clearTimeout(noticeTimer);
    clearTimeout(dayTimer);
    statements.dispose();
    ledgerRequest++;
    refs.timeline.replaceChildren(); refs.totalKm.textContent='';
    listeners.abort();
    root.hidden = true;
    refs.serviceForm.reset(); refs.expenseForm.reset(); refs.closeForm.reset();
    refs.name.textContent = '';
    refs.cashNotice.hidden = refs.serviceNotice.hidden = true;
  }};
}
