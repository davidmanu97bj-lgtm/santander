// A UID owns a confirmed snapshot and a FIFO of immutable commands. Keep the
// previous single-operation key for closes and for upgrades with a lost reply.
const empty = () => ({version:0, entries:[], snapshot:null, monthly:null});
const failure = message => Object.assign(new Error(message), {local:true});

export function cashboxStore(uid) {
  const key = [uid,'outbox'];
  const transact = change => new Promise((resolve,reject) => {
    const open = indexedDB.open('explora-driver-cashbox',1);
    open.onupgradeneeded = () => open.result.createObjectStore('pending');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      let tx, result, error;
      try {
        tx = db.transaction('pending','readwrite');
        const store = tx.objectStore('pending');
        const legacy = store.get(uid);
        const local = store.get(key);
        local.onsuccess = () => {
          try {
            const box = local.result || empty();
            let pending = legacy.result;
            if (pending?.action === 'service' || pending?.action === 'expense') {
              if (!box.entries.some(item => item.op.operationId === pending.operationId)) {
                // A previous app version may have submitted it already.
                box.entries.unshift({op:pending,time:Date.now(),unverified:true});
              }
              store.delete(uid);
              pending = null;
              box.version++;
              store.put(box,key);
            }
            result = change(box,pending,store);
          } catch (err) { error=err; tx.abort(); }
        };
        tx.oncomplete = () => { db.close(); resolve(result); };
        tx.onabort = () => { db.close(); reject(error || tx.error || failure('No se pudo guardar en este dispositivo.')); };
      } catch (err) { db.close(); reject(err); }
    };
  });
  return {
    read: () => transact((box,pending) => pending || null),
    claim: (_,proposed) => transact((box,pending,store) => {
      if (pending) return pending;
      if (box.entries.length) throw failure('Sincronizá los movimientos antes de cerrar la caja.');
      store.add(proposed,uid);
      return proposed;
    }),
    release: (_,id) => transact((box,pending,store) => {
      if (pending?.operationId===id) store.delete(uid);
    }),
    update: change => transact((box,pending,store) => {
      if (change && change(box,pending)!==false) {
        box.version++;
        store.put(box,key);
      }
      return box;
    })
  };
}

function expenseBreakdown({expenses,fuelCents,washCents,expensesCents,efficiencyExpensesCents}) {
  // During rollout an older endpoint may have added to the total only.
  if (efficiencyExpensesCents!=null && expensesCents!=null && efficiencyExpensesCents!==expensesCents) return null;
  // An older device may only have the gross expense total. In that case
  // queued expenses alone can't establish the cost of the whole cycle.
  if (expenses===0) return {fuelCents:0,washCents:0};
  if ([fuelCents,washCents].every(n=>Number.isSafeInteger(n) && n>=0) &&
      fuelCents+washCents<=Math.round(expenses*100)) return {fuelCents,washCents};
  return null;
}

export function projectedCashbox(snapshot,entries=[]) {
  if (!snapshot) return snapshot;
  const costs=expenseBreakdown(snapshot);
  const {fuelCents,washCents,...base}=snapshot;
  if (!entries.length) return fuelCents===costs?.fuelCents && washCents===costs?.washCents ? snapshot : {...base,...costs};
  let revenue=Math.round(snapshot.revenue*100), expenses=Math.round(snapshot.expenses*100), count=snapshot.serviceCount;
  for (const {op,issue,unverified} of entries) {
    if (issue || unverified || op.cycleId!==snapshot.cycleId) continue;
    if (op.action==='remit') continue;
    const amount = Math.round(op.amount*100);
    if (op.action==='service') { revenue+=amount; count++; }
    else {
      expenses+=amount;
      if (costs && op.action==='expense') {
        if (op.category==='combustible') costs.fuelCents+=amount;
        if (op.category==='lavadero') costs.washCents+=amount;
      }
    }
  }
  const net=revenue-expenses, davidShare=Math.sign(net)*Math.round(Math.abs(net)/2);
  const oldNet=Math.round(snapshot.net*100);
  const oldDavid=Math.sign(oldNet)*Math.round(Math.abs(oldNet)/2);
  const toDavid=(Math.round(snapshot.toDavid*100)+davidShare-oldDavid)/100;
  return {...base,...costs, revenue:revenue/100, expenses:expenses/100, net:net/100,
    toDavid,driverShare:(net-davidShare)/100, davidShare:davidShare/100, serviceCount:count};
}

const codeOf = error => String(error?.code || '').split('/').pop();
const finalErrors = new Set(['aborted','already-exists','invalid-argument','failed-precondition','not-found']);
const pending = box => box.entries.find(item => !item.issue);
const find = (box,id) => box.entries.find(item => item.op.operationId===id);
function advance(box,next,confirmed) {
  if (!next) return false;
  const current=box.snapshot;
  if (Number.isSafeInteger(current?.sequence) &&
      (!Number.isSafeInteger(next.sequence) || next.sequence<=current.sequence)) return false;
  if (!Number.isSafeInteger(next.sequence) && current?.cycleId===next.cycleId && current.revision>=next.revision) return false;
  // A reply with exactly one new revision confirms this specific queued
  // expense. If another device changed the total, recover from this cycle.
  let breakdown=expenseBreakdown(next);
  if(!breakdown && current?.cycleId===next.cycleId && next.fuelCents==null && next.washCents==null){
    if(next.expenses===current.expenses)breakdown=expenseBreakdown(current);
    else if(confirmed?.action==='expense' && confirmed.cycleId===current.cycleId &&
        confirmed.revision===current.revision && next.revision===current.revision+1){
      const projected=projectedCashbox(current,[{op:confirmed}]);
      if(projected.expenses===next.expenses)breakdown=expenseBreakdown(projected);
    }
  }
  // Never mirror the complete Firestore profile or credentials.
  const {cycleId,revision,sequence,revenue,expenses,net,toDavid,driverShare,davidShare,serviceCount,expenseMonth,monthlyExpenses}=next;
  box.snapshot={cycleId,revision,sequence,revenue,expenses,net,toDavid,driverShare,davidShare,serviceCount,expenseMonth,monthlyExpenses,
    ...breakdown,
    remitted:next.remitted || 0,
    ...(next.nonFiscalTrial===true ? {nonFiscalTrial:true} : {}),
    billingMode:next.billingMode==='rental'?'rental':'service',
    billingModeVersion:next.billingModeVersion ?? 0};
  return true;
}

export function createOutbox({state,store,call,maps,verify,applySnapshot,paint,isCurrent,onConfirmed,
  online=()=>navigator.onLine!==false, notify=()=>{}, clock=Date.now}) {
  let sending, retryTimer, attempt=0, deferred=null, version=-1, stopped=false;
  const active=()=>!stopped && isCurrent();
  const canSend=()=>active() && online() && !state.authError && !state.pending;
  function adopt(box) {
    if (!active() || box.version < version) return;
    version=box.version;
    state.queued=box.entries;
    state.monthly=box.monthly;
    if (box.snapshot && !state.authError) applySnapshot(verify(box.snapshot));
    paint();
  }
  async function update(fn,announce=false) {
    const box=await store.update(fn);
    if (active()) {
      adopt(box);
      if (announce) notify();
    }
    return box;
  }
  async function accept(snapshot) {
    if (!active() || state.authError) return;
    const next=verify(snapshot);
    state.connected=true;
    // A listener may already include an unacknowledged payment. Do not add it
    // twice. Release the latest live snapshot with the last receipt.
    return update(box=>{
      if (pending(box) && box.snapshot) {
        if (!deferred || next.sequence>deferred.sequence) deferred=next;
        return false;
      }
      // Upgrades have no cached summary. Display the first verified server
      // balance, but don't project a legacy request of unknown receipt status.
      return advance(box,next);
    });
  }
  async function enqueue(op) {
    if (!active()) return;
    await update((box,other)=>{
      if (!active() || other) throw failure('Hay una confirmación en curso.');
      if (box.snapshot?.cycleId!==op.cycleId) throw failure('La caja cambió. Revisá los importes.');
      if (box.entries.some(entry=>entry.op.action==='remit' && !entry.issue))
        throw failure('Esperá a que se confirme la rendición.');
      if (op.action==='remit' && (box.entries.length || op.revision!==box.snapshot.revision))
        throw failure('La caja cambió o hay movimientos pendientes. Revisá el saldo antes de rendir.');
      if (op.expenseMonth && (box.entries.some(item=>!item.issue && item.op.expenseMonth===op.expenseMonth && item.op.category===op.category) ||
          [box.snapshot,box.monthly].some(data=>data?.expenseMonth===op.expenseMonth && data.monthlyExpenses?.[op.category]>0)))
        throw failure('Este gasto ya está pagado o pendiente.');
      if (find(box,op.operationId)) throw failure('El movimiento ya está guardado.');
      box.entries.push({op,time:clock()});
    },true);
  }
  function postpone() {
    clearTimeout(retryTimer);
    if (!active() || !online() || state.authError) return;
    retryTimer=setTimeout(()=>flush(),Math.min(60000,2000*2**Math.min(attempt++,5)));
  }
  function disconnected(error) {
    if (!active()) return;
    state.connected=false;
    if (['permission-denied','unauthenticated'].includes(codeOf(error))) {
      state.authError=true;
      state.snapshot=null;
    }
    paint();
  }
  async function prepare(op) {
    if (op.action!=='service' || op.billingMode==='rental' || op.distanceKm>0) return op;
    const {distanceKm} = await maps({action:'route',origin:op.origin.coordinates,destination:op.destination.coordinates});
    if (!Number.isFinite(distanceKm) || distanceKm<=0 || distanceKm>20000)
      throw Object.assign(new Error('No se pudo validar la distancia.'),{code:'invalid-argument'});
    if (!active()) return;
    // Two tabs can receive different routes. Persist one answer before the
    // first send, so every replay has the exact same server fingerprint.
    const next=await update(box=>{
      const entry=find(box,op.operationId);
      if (!entry || entry.issue || entry.op.distanceKm>0) return false;
      entry.op.distanceKm=distanceKm;
    });
    const item=find(next,op.operationId);
    if (!item?.issue) return item?.op;
  }
  async function drain() {
    let box=await update();
    const skipped=new Set();
    while (canSend()) {
      const item=box.entries.find(row=>!row.issue && !skipped.has(row.op.operationId));
      if (!item) break;
      const {operationId:id,action}=item.op;
      let op, snapshot, issue;
      try {
        op=await prepare(item.op);
        if (!canSend()) return;
        if (!op) { box=await update(); continue; }
        snapshot=verify(await call(op));
      } catch (error) {
        if (!active()) return;
        const code=codeOf(error);
        if (!finalErrors.has(code)) {
          if (!op && action==='service' && !['permission-denied','unauthenticated'].includes(code)) {
            // A route outage should not prevent other uploads.
            skipped.add(id); continue;
          }
          disconnected(error);
          return;
        }
        issue=code==='aborted' ? 'La caja original ya cambió.' :
          code==='already-exists' ? 'Este movimiento ya existe. Revisá la caja.' :
          (error.message || 'Revisá los datos del movimiento.').slice(0,200);
      }
      if (!active()) return;
      state.connected=true;
      state.storageError=false;
      attempt=0;
      box=await update(data=>{
        const entry=find(data,id);
        if (!entry) return false;
        if (issue) entry.issue=issue;
        else data.entries=data.entries.filter(row=>row.op.operationId!==id);
        advance(data,snapshot,issue?null:item.op);
        if (!pending(data)) { advance(data,deferred); deferred=null; }
      },true);
      if (!active()) return;
      if (!issue) onConfirmed(action,snapshot,item.op);
      else if (canSend()) {
        try { await accept(await call({action:'get'})); } catch (error) { disconnected(error); }
      }
    }
  }
  function flush() {
    if (sending) return sending;
    if (!canSend() || !pending({entries:state.queued})) return Promise.resolve();
    clearTimeout(retryTimer);
    state.syncing=true; paint();
    sending=drain().catch(()=>{
      if (active()) state.storageError=true;
    }).finally(()=>{
      sending=null;
      if (!active()) return;
      state.syncing=false;
      if (pending({entries:state.queued})) postpone();
      paint();
    });
    return sending;
  }
  return {
    read:()=>update(), enqueue, accept, flush, disconnected,
    monthly:status=>update(box=>{
      box.monthly={expenseMonth:status.expenseMonth,monthlyExpenses:status.monthlyExpenses};
    }),
    dismiss:id=>update(box=>{
      const item=find(box,id);
      if (!item?.issue) return false;
      box.entries=box.entries.filter(row=>row.op.operationId!==id);
    },true),
    dispose(){ stopped=true; clearTimeout(retryTimer); }
  };
}
