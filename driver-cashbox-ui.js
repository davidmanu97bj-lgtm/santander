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
  service:'Cobro registrado.', expenses:'Gastos guardados.', close:'Caja cerrada.'
};

export function createCashboxSession({uid, call, store=durablePending, newId=()=>crypto.randomUUID(),
  isCurrent=()=>true, onChange=()=>{}, onRestore=()=>{}, onCommit=()=>{}}) {
  const state = {snapshot:null, pending:null, busy:false, feedback:null};
  const paint = () => { if (isCurrent()) onChange(state); };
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
      state.snapshot = current;
      if (!pending) { state.pending = null; state.feedback = null; }
    } catch {
      if (!isCurrent()) return;
      if (!state.pending) {
        state.snapshot = null;
        state.feedback = {kind:'error',action:'get',detail:'No se pudo cargar tu caja.'};
      }
    } finally {
      state.busy = false;
      paint();
    }
  }
  async function run(action, fields, retrying, closePin) {
    if (!isCurrent() || state.busy || (!retrying && (!state.snapshot || state.pending))) return;
    state.busy = true;
    state.feedback = null;
    paint();
    let op;
    try {
      if (retrying) {
        op = state.pending;
      } else {
        const proposed = {action,cycleId:state.snapshot.cycleId,revision:state.snapshot.revision,operationId:newId()};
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
      state.snapshot = updated;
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
          state.snapshot = null;
          state.snapshot = verifiedSnapshot(await call({action:'get'}));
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
    state, load,
    submit:(action,fields={}) => run(action,fields,false),
    close:pin => /^\d{4}$/.test(pin) ? run('close',{},false,pin) : Promise.resolve(),
    retry:() => state.pending ? run(state.pending.action,{},true) : load()
  };
}

function mountPlace({input, field, matches, search, maps, signal, onSelect, onEdit}) {
  let timer, generation = 0, selected = false;
  const bind = (node, type, handler) => node.addEventListener(type,handler,{signal});
  function hide() {
    clearTimeout(timer);
    generation++;
    matches.replaceChildren();
    matches.hidden = true;
    input.setAttribute('aria-expanded','false');
  }
  function select(place) {
    hide();
    selected = Boolean(place);
    input.value = place?.label || '';
    search.hidden = true;
  }
  function status(text) {
    matches.textContent = text;
    matches.hidden = false;
    input.setAttribute('aria-expanded','true');
  }
  async function find() {
    hide();
    const query = input.value.trim();
    if (query.length < 3 || selected || input.disabled) return;
    const token = generation;
    status('Buscando en Google Maps…');
    try {
      const {places} = await maps({action:'search',query});
      if (signal.aborted || token !== generation || input.disabled) return;
      const results = (places || []).filter(p => p.id && p.label && p.source === 'google' &&
        Array.isArray(p.coordinates) && p.coordinates.length === 2 && p.coordinates.every(Number.isFinite));
      if (!results.length) { status('No encontramos ese lugar. Probá con otra dirección.'); return; }
      matches.replaceChildren();
      const credits = new Set(['Google Maps']);
      for (const p of results) {
        const option = document.createElement('button');
        option.type = 'button';
        option.setAttribute('role','option');
        option.textContent = p.label;
        option.addEventListener('click',() => {
          const place = {id:p.id,label:p.label,coordinates:p.coordinates,country:p.country,source:'google'};
          select(place);
          onSelect(place);
          input.focus();
        });
        matches.append(option);
        for (const credit of p.attributions || []) if (credit.provider) credits.add(credit.provider);
      }
      const credit = document.createElement('small');
      credit.textContent = [...credits].join(' · ');
      matches.append(credit);
    } catch {
      if (!signal.aborted && token === generation) status('No pudimos consultar Google Maps. Tocá Buscar para reintentar.');
    }
  }
  bind(input,'input',() => {
    hide();
    selected = false;
    onEdit();
    search.hidden = input.value.trim().length < 3;
    if (!search.hidden) timer = setTimeout(find,220);
  });
  bind(input,'focus',() => { if (!selected && input.value.trim().length >= 3) timer = setTimeout(find,220); });
  bind(search,'click',find);
  bind(input,'keydown',e => {
    if (e.key === 'Escape') hide();
    if (e.key === 'ArrowDown' && matches.querySelector('button')) {
      e.preventDefault(); matches.querySelector('button').focus();
    }
    if (e.key === 'Enter') { e.preventDefault(); if (!selected) find(); }
  });
  bind(matches,'keydown',e => {
    const options = [...matches.querySelectorAll('button')];
    const index = options.indexOf(e.target);
    if (index < 0) return;
    if (e.key === 'Escape') { input.focus(); hide(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      options[(index + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length].focus();
    }
  });
  for (const event of ['focusin','pointerdown']) {
    bind(document,event,e => { if (!field.contains(e.target)) hide(); });
  }
  signal.addEventListener('abort',hide,{once:true});
  return {select,hide};
}

export function mountDriverCashbox({root,uid,name,call,maps,logout,isCurrent,remisNumbers,isIgrDeparture,newId}) {
  const refs = Object.fromEntries([...root.querySelectorAll('[data-cb]')].map(el => [el.dataset.cb,el]));
  const listeners = new AbortController();
  const active = () => !listeners.signal.aborted && isCurrent();
  const bind = (el,event,fn) => el.addEventListener(event,fn,{signal:listeners.signal});
  const selected = {origin:null,destination:null};
  const pickers = {};
  let distance = null, routeVersion = 0, statedRouteError = false, editingExpense = false;
  let enteringPin = false;
  let lastFeedback;
  for (const number of remisNumbers) {
    if (![...refs.remis.options].some(option => option.value === String(number))) {
      refs.remis.add(new Option('Nº remis ' + number, String(number)));
    }
  }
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
    if (origin.id === destination.id) { routeStatus('Elegí dos lugares diferentes.'); return; }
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
    pickers[part] = mountPlace({
      input:refs[part],field:refs[part+'Field'],matches:refs[part+'Matches'],search:refs[part+'Search'],
      maps,signal:listeners.signal,onSelect:place=>{selected[part]=place; calculate();},
      onEdit:()=>{selected[part]=null; if (part === 'origin') refs.remis.value=''; clearRoute();}
    });
  }
  function resetService() {
    refs.serviceForm.reset();
    for (const part of ['origin','destination']) { selected[part]=null; pickers[part].select(null); }
    clearRoute();
  }
  function restore(op) {
    if (op.action === 'service') {
      for (const part of ['origin','destination']) { selected[part]=op[part]; pickers[part].select(op[part]); }
      routeVersion++;
      distance = op.distanceKm;
      routeStatus(pesos.format(distance) + ' km · Google Maps');
      refs.amount.value = pesos.format(op.amount);
      const c = op.customer;
      refs.named.checked = Boolean(c?.requested);
      refs.customerName.value = c?.name || '';
      refs.docType.value = c?.documentType || 'DNI';
      refs.docNumber.value = c?.documentNumber || '';
      refs.vat.value = c?.vatCondition || '';
      refs.remis.value = op.viajePrivado ? 'private' : String(op.remisNumber || '');
    }
    if (op.action === 'expenses') {
      editingExpense = true;
      refs.expenseAmount.value = pesos.format(op.amount);
    }
  }
  function committed(action) {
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
      documentNumber:refs.docNumber.value.trim(),vatCondition:refs.vat.value};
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
    lastFeedback = state.feedback;
    refs.serviceNotice.hidden = refs.cashNotice.hidden = true;
    if (!state.feedback) return;
    const {kind,action,detail} = state.feedback;
    const panel = action === 'service' ? refs.serviceNotice : refs.cashNotice;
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
      retry.addEventListener('click',()=>session.retry(),{once:true});
      panel.append(retry);
    }
    panel.hidden = false;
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
    refs.remisField.hidden = !selected.origin || !isIgrDeparture(selected.origin);
    refs.remis.disabled = locked || refs.remisField.hidden;
    refs.charge.disabled = locked || !snapshot || !distance || !amount || amount > 100000000 || editingExpense || enteringPin || !validCustomer(customer());
    setText(refs.charge, busy && pending?.action === 'service' ? 'Guardando cobro…' : 'Confirmar cobro');
    refs.routeRetry.hidden = !statedRouteError;
    setText(refs.revenue, snapshot ? signedAmount(snapshot.revenue) : '—');
    setText(refs.expenses, snapshot ? (snapshot.expenses ? '−' : '') + formatAmount(snapshot.expenses) : '—');
    setText(refs.net, snapshot ? signedAmount(snapshot.net) : '—');
    const direction = snapshot?.toDavid > 0 ? 'pay' : snapshot?.toDavid < 0 ? 'collect' : 'zero';
    refs.balance.dataset.direction = direction;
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
    notice(state);
  }
  bind(refs.serviceForm,'input',()=>paint(session.state));
  bind(refs.serviceForm,'change',()=>paint(session.state));
  bind(refs.routeRetry,'click',calculate);
  bind(refs.logout,'click',logout);
  bind(refs.serviceForm,'submit',e => {
    e.preventDefault();
    if (refs.charge.disabled) return;
    const receiver = customer();
    const classification = refs.remis.disabled ? '' : refs.remis.value;
    const trip = {...selected,distanceKm:distance,amount:readPesos(refs.amount.value)};
    if (classification === 'private') trip.viajePrivado = true;
    else if (classification) trip.remisNumber = Number(classification);
    if (receiver) trip.customer = receiver;
    session.submit('service',trip);
  });
  bind(refs.editExpenses,'click',()=>{
    if (editingExpense) { refs.expenseAmount.focus(); return; }
    editingExpense = true;
    refs.expenseAmount.value = pesos.format(session.state.snapshot.expenses);
    paint(session.state);
    refs.expenseAmount.focus(); refs.expenseAmount.select();
  });
  bind(refs.expenseAmount,'input',()=>paint(session.state));
  bind(refs.cancelExpense,'click',()=>{editingExpense=false; paint(session.state); refs.editExpenses.focus();});
  bind(refs.expenseForm,'submit',e=>{
    e.preventDefault();
    if (!refs.saveExpense.disabled) session.submit('expenses',{amount:readPesos(refs.expenseAmount.value)});
  });
  bind(refs.close,'click',()=>{
    if (refs.close.disabled) return;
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
    session.close(pin);
  });
  refs.name.textContent = name;
  resetService();
  refs.expenseForm.reset();
  root.hidden = false;
  paint(session.state);
  session.load();
  return {dispose() {
    listeners.abort();
    root.hidden = true;
    refs.serviceForm.reset(); refs.expenseForm.reset(); refs.closeForm.reset();
    refs.name.textContent = '';
    refs.cashNotice.hidden = refs.serviceNotice.hidden = true;
  }};
}
