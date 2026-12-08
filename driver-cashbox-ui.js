import {todayKey} from './calendar-core.js';

const pesos = new Intl.NumberFormat('es-AR', {maximumFractionDigits:2});
const formatAmount = value => '$ ' + pesos.format(Math.abs(value));
const signedAmount = value => (value > 0 ? '+' : value < 0 ? '−' : '') + formatAmount(value);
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
  service:'Cobro registrado.', expense:'Gasto registrado.', expenses:'Gastos guardados.', close:'Caja cerrada.'
};

const regularExpenseLabels = {lavadero:'Lavadero', combustible:'Nafta', otro:'Otro'};
const monthlyExpenseLabels = {canon:'Canon', patente:'Patente', seguro_auto:'Seguro', licencia:'Licencia', seguro_vida:'Vida', monotributo:'Monotributo'};

export function createCashboxSession({uid, call, store=durablePending, newId=()=>crypto.randomUUID(),
  isCurrent=()=>true, onChange=()=>{}, onRestore=()=>{}, onCommit=()=>{}}) {
  const state = {snapshot:null, pending:null, busy:false, draftReady:false, feedback:null};
  let firstLiveSnapshot = null;
  const paint = () => { if (isCurrent()) onChange(state); };
  function applySnapshot(data) {
    const next = verifiedSnapshot(data);
    if (state.snapshot && Number.isSafeInteger(state.snapshot.sequence) &&
        (!Number.isSafeInteger(next.sequence) || next.sequence <= state.snapshot.sequence)) return false;
    state.snapshot = next;
    return true;
  }
  function receive(data) {
    if (!isCurrent()) return;
    // The stream can arrive before the callable has verified this driver's eligibility.
    if (!state.snapshot) { firstLiveSnapshot = data; return; }
    if (applySnapshot(data)) paint();
  }
  function restore(operation) {
    state.pending = operation;
    onRestore(operation);
    state.feedback = {kind:'pending', action:operation.action, detail:'Reintentá para verificar la operación pendiente.'};
  }
  async function load() {
    if (state.busy || !isCurrent()) return;
    state.busy = true;
    state.draftReady = false;
    paint();
    try {
      const recover = async () => {
        const pending = await store.read(uid);
        if (!isCurrent()) return;
        if (pending) restore(pending);
        state.draftReady = true;
        paint();
        return pending;
      };
      const [saved, current] = await Promise.allSettled([recover(), call({action:'get'})]);
      if (!isCurrent()) return;
      if (saved.status === 'rejected') throw saved.reason;
      if (current.status === 'rejected') throw current.reason;
      applySnapshot(current.value);
      if (Number.isSafeInteger(state.snapshot.sequence) && Number.isSafeInteger(firstLiveSnapshot?.sequence)) {
        applySnapshot(firstLiveSnapshot);
      }
      if (!saved.value) { state.pending = null; state.feedback = null; }
    } catch {
      if (!isCurrent()) return;
      if (!state.pending && !state.snapshot) {
        state.feedback = {kind:'error',action:'get',detail:'No se pudo cargar tu caja.'};
      }
    } finally {
      firstLiveSnapshot = null;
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
  const pickers = {};
  let distance = null, routeVersion = 0, statedRouteError = false, editingExpense = false;
  let enteringPin = false;
  let lastFeedback, stopWatching;
  let expenseBase, closeBase;
  const categoryControls = [];
  for (const [labels,group] of [[regularExpenseLabels,refs.dailyExpenseOptions],[monthlyExpenseLabels,refs.monthlyExpenseOptions]]) {
    group.replaceChildren();
    for (const [category,label] of Object.entries(labels)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.expenseCategory = category;
      button.className = 'cb-secondary';
      button.textContent = label;
      group.append(button);
      categoryControls.push({category,label,button});
    }
  }
  let expenseDay = todayKey(), dayTimer, expenseObserver;
  let monthlyStatus = null, statusRequest = null, statusCheckedAt = 0;
  function refreshExpenseStatus(force = false) {
    if (!active() || statusRequest) return;
    // Older payments entered by an administrator can live outside the cashbox document.
    const requestedMonth = expenseDay.slice(0,7);
    if (force !== true && monthlyStatus?.expenseMonth === requestedMonth && Date.now()-statusCheckedAt < 30000) return;
    const request = call({action:'expense-status'});
    statusRequest = request;
    paint(session.state);
    request.then(status => {
      if (active()) {
        monthlyStatus = status;
        statusCheckedAt = Date.now();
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
    if (!document.hidden && active() && !stopWatching && !session.state.busy) session.load().then(watchConfirmed);
  }
  let noticeTimer, aliasTimer;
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
  function resetService() {
    refs.serviceForm.reset();
    for (const part of ['origin','destination']) { selected[part]=null; pickers[part].select(null); }
    clearRoute();
  }
  function restore(op) {
    if (op.action === 'expense') refs.newExpenseAmount.value = pesos.format(op.amount);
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
    if (op.action === 'expenses') {
      editingExpense = true;
      refs.expenseAmount.value = pesos.format(op.amount);
    }
  }
  function committed(action) {
    if (action === 'expense' || action === 'close') refs.newExpenseForm.reset();
    if (action === 'service' || action === 'close') resetService();
    if (action === 'expenses' || action === 'close') {
      editingExpense = false;
      refs.expenseForm.reset();
    }
    if (action === 'close') { enteringPin=false; refs.closeForm.reset(); }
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
      retry.addEventListener('click',()=>session.retry().then(watchConfirmed),{once:true});
      panel.append(retry);
    }
    panel.hidden = false;
    if (kind === 'success') noticeTimer=setTimeout(()=>{panel.hidden=true;},3000);
  }
  function paint(state) {
    const {snapshot,pending,busy} = state;
    const locked = !state.draftReady || Boolean(pending) || (busy && Boolean(snapshot));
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
    refs.destinationField.hidden = !selected.origin;
    refs.destination.disabled = locked || !selected.origin;
    refs.serviceDetails.hidden = !(selected.origin && selected.destination);
    refs.charge.disabled = locked || !snapshot || !distance || !amount || amount > 100000000 || editingExpense || enteringPin || !validCustomer(customer());
    setText(refs.charge, busy && pending?.action === 'service' ? 'Guardando cobro…' : 'Confirmar cobro');
    refs.routeRetry.hidden = !statedRouteError;
    setText(refs.revenue, snapshot ? signedAmount(snapshot.revenue) : '—');
    setText(refs.expenses, snapshot ? (snapshot.expenses ? '−' : '') + formatAmount(snapshot.expenses) : '—');
    setText(refs.net, snapshot ? signedAmount(snapshot.net) : '—');
    const direction = snapshot?.toDavid > 0 ? 'pay' : snapshot?.toDavid < 0 ? 'collect' : 'zero';
    refs.balance.dataset.direction = direction;
    refs.copyAlias.hidden = direction !== 'pay';
    if(refs.copyAlias.hidden) {
      clearTimeout(aliasTimer);
      setText(refs.aliasFeedback,'');
      delete refs.copyAlias.dataset.manual;
    }
    refs.directionIcon.setAttribute('href','#cb-' + (direction === 'zero' ? 'check' : direction));
    setText(refs.direction, !snapshot ? 'Consultando caja…' : direction === 'zero' ? 'Caja en cero' :
      direction === 'pay' ? 'Pagá a David' : 'Cobrale a David');
    setText(refs.toDavid, snapshot ? formatAmount(snapshot.toDavid) : '—');
    refs.editExpenses.disabled = !snapshot || locked || enteringPin;
    refs.editExpenses.setAttribute('aria-expanded',String(editingExpense));
    refs.expenseForm.hidden = !editingExpense;
    refs.expenseAmount.disabled = refs.cancelExpense.disabled = locked;
    const expense = readPesos(refs.expenseAmount.value);
    refs.saveExpense.disabled = locked || !snapshot || expense === null || expense === snapshot.expenses;
    refs.close.disabled = locked || editingExpense || !snapshot || (snapshot.serviceCount === 0 && snapshot.expenses === 0);
    setText(refs.close, busy && pending?.action === 'close' ? 'Cerrando caja…' : 'CERRAR MI CAJA');
    refs.close.setAttribute('aria-expanded',String(enteringPin));
    refs.close.hidden = enteringPin;
    refs.closeForm.hidden = !enteringPin;
    refs.closePin.disabled = refs.cancelClose.disabled = locked;
    refs.confirmClose.disabled = refs.close.disabled || !/^\d{4}$/.test(refs.closePin.value);
    const expenseLocked = locked || editingExpense || enteringPin;
    refs.newExpenseAmount.disabled = expenseLocked;
    const month = expenseDay.slice(0,7);
    const paid = snapshot?.expenseMonth === month ? snapshot.monthlyExpenses : null;
    const external = snapshot && monthlyStatus?.expenseMonth === month ? monthlyStatus.monthlyExpenses : null;
    const paidRows = [];
    for (const {category,label,button} of categoryControls) {
      const sharedWithAdmin = category === 'canon' || category === 'patente';
      const paidAmount = paid?.[category] ?? (sharedWithAdmin ? external?.[category] : null);
      const isPaid = Object.hasOwn(monthlyExpenseLabels,category) && Number.isFinite(paidAmount) && paidAmount > 0;
      button.disabled = expenseLocked || !snapshot || (sharedWithAdmin && Boolean(statusRequest) && !external);
      button.hidden = isPaid;
      if (isPaid) paidRows.push(label+' · Pagado '+formatAmount(paidAmount));
    }
    setText(refs.paidMonthlyExpenses,paidRows.join('\n'));
    refs.paidMonthlyExpenses.hidden = paidRows.length === 0;
    notice(state);
  }
  for(const input of [refs.amount,refs.expenseAmount,refs.newExpenseAmount]) {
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
  bind(refs.copyAlias,'click',async()=>{
    if (refs.copyAlias.hidden) return;
    const label=refs.bankAlias, alias=label.textContent.trim();
    let copied=false;
    try {
      await navigator.clipboard.writeText(alias);
      copied=true;
    } catch {
      const selection=window.getSelection();
      if (selection) {
        const range=document.createRange();
        range.selectNodeContents(label);
        selection.removeAllRanges();
        selection.addRange(range);
        try { copied=document.execCommand('copy'); } catch { /* Manual selection remains available. */ }
        if (copied) selection.removeAllRanges();
      }
    }
    if (!active() || refs.copyAlias.hidden) return;
    clearTimeout(aliasTimer);
    refs.copyAlias.toggleAttribute('data-manual',!copied);
    setText(refs.aliasFeedback,copied ? 'Copiado' : 'Copiá el texto');
    if (copied) aliasTimer=setTimeout(()=>setText(refs.aliasFeedback,''),2000);
  });
  bind(refs.serviceForm,'submit',e => {
    e.preventDefault();
    if (refs.charge.disabled) return;
    const receiver = customer();
    const trip = {...selected,distanceKm:distance,amount:readPesos(refs.amount.value)};
    if (receiver) trip.customer = receiver;
    session.submit('service',trip);
  });
  bind(refs.editExpenses,'click',()=>{
    if (editingExpense) { refs.expenseAmount.focus(); return; }
    editingExpense = true;
    expenseBase = session.state.snapshot;
    refs.expenseAmount.value = pesos.format(expenseBase.expenses);
    paint(session.state);
    refs.expenseAmount.focus(); refs.expenseAmount.select();
  });
  bind(refs.expenseAmount,'input',()=>paint(session.state));
  bind(refs.cancelExpense,'click',()=>{editingExpense=false; paint(session.state); refs.editExpenses.focus();});
  bind(refs.expenseForm,'submit',e=>{
    e.preventDefault();
    if (!refs.saveExpense.disabled) {
      const base = expenseBase || session.state.snapshot;
      session.submit('expenses',{amount:readPesos(refs.expenseAmount.value)},base).then(() => {
        if (active()) expenseBase = session.state.snapshot;
      });
    }
  });
  bind(refs.newExpenseForm,'submit',event => event.preventDefault());
  bind(refs.newExpenseAmount,'focus',refreshExpenseStatus);
  bind(refs.newExpenseAmount,'input',() => refs.newExpenseAmount.setCustomValidity(''));
  bind(refs.newExpenseForm,'click',event => {
    const button = event.target.closest('button[data-expense-category]');
    if (!button || button.disabled || button.hidden) return;
    const amount = readPesos(refs.newExpenseAmount.value);
    if (!amount || amount > 100000000) {
      refs.newExpenseAmount.setCustomValidity('Ingresá un importe mayor a cero y de hasta $100.000.000.');
      refs.newExpenseAmount.focus();
      refs.newExpenseAmount.reportValidity();
      return;
    }
    const category = button.dataset.expenseCategory;
    const fields = {category,amount};
    if (Object.hasOwn(monthlyExpenseLabels,category)) fields.expenseMonth = todayKey().slice(0,7);
    session.submit('expense',fields);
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
  refs.name.textContent = name;
  resetService();
  refs.expenseForm.reset();
  refs.newExpenseForm.reset();
  refs.newExpenseAmount.setCustomValidity('');
  root.hidden = false;
  refreshExpenseDay();
  if ('IntersectionObserver' in window) {
    expenseObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) refreshExpenseStatus();
    });
    expenseObserver.observe(refs.newExpenseForm);
  } else refreshExpenseStatus();
  bind(document,'visibilitychange',() => {
    if (!document.hidden) {
      refreshExpenseDay();
      if (monthlyStatus) refreshExpenseStatus();
    }
  });
  bind(window,'online',refreshExpenseStatus);
  bind(document,'visibilitychange',resume);
  bind(window,'online',resume);
  startWatch();
  session.load().then(watchConfirmed);
  return {dispose() {
    stopWatching?.();
    clearTimeout(noticeTimer);
    clearTimeout(dayTimer);
    expenseObserver?.disconnect();
    clearTimeout(aliasTimer);
    listeners.abort();
    root.hidden = true;
    refs.serviceForm.reset(); refs.expenseForm.reset(); refs.closeForm.reset(); refs.newExpenseForm.reset();
    refs.name.textContent = '';
    refs.cashNotice.hidden = refs.serviceNotice.hidden = refs.newExpenseNotice.hidden = true;
  }};
}
