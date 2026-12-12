const timeZone = 'America/Argentina/Buenos_Aires';
const dayFormat = new Intl.DateTimeFormat('es-AR',{timeZone,weekday:'long',day:'numeric',month:'long',year:'numeric'});
const timeFormat = new Intl.DateTimeFormat('es-AR',{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const pesos = new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});

function shortDestination(destination,country) {
  const [first,...parts] = destination.split(/,|\s+·\s+/);
  const name = first.trim() || destination;
  const address = parts.join(',').trim();
  const argentina = country ? country === 'AR' : /\bargentina\b/i.test(destination) || /^(?:Puerto )?Iguazú$/i.test(address);
  if (argentina && !/\b(?:brasil|brazil|foz)\b/i.test(destination)) {
    if (/^aeropuerto internacional (?:de puerto iguazú|cataratas del iguazú)$/i.test(name)) return 'Aeropuerto Iguazú';
    if (/^(?:acceso a las cataratas del iguazú|cataratas argentina)$/i.test(name)) return 'Cataratas argentinas';
  }
  return parts.length > 1 || destination.includes(' · ') || /\d|\b(?:calle|avenida|ruta|argentina|brasil|brazil|paraguay|foz|misiones)\b/i.test(address) ? name : destination;
}

export function createHistoryView({refs,call,isOpen,canRefresh=()=>true,acceptHistoryCycle,snapshot}) {
  let items = [], nextCursor = null, failedCursor = null;
  let loading = false, refreshQueued = false;
  let observed = snapshot, selectedId = null;

  function controls(message,busy=false,failed=false) {
    refs.historyStatus.textContent = message;
    refs.historySpinner.toggleAttribute('hidden',!busy);
    refs.historyList.setAttribute('aria-busy',String(busy));
    refs.retryHistory.hidden = !failed;
    refs.moreHistory.hidden = !nextCursor || failed;
    refs.moreHistory.disabled = busy;
  }

  function renderDetail(button) {
    selectedId = button?.parentElement.dataset.movementId ?? null;
    refs.historyDetail.hidden = !button;
    (button?.parentElement || refs.historyCard).append(refs.historyDetail);
    refs.historyDetail.textContent = button?.title || '';
  }

  function rowFor(item) {
    const row = document.createElement('li');
    row.dataset.movementId = item.id;
    const time = document.createElement('time');
    time.dateTime = new Date(item.createdAtMs).toISOString();
    time.textContent = timeFormat.format(item.createdAtMs);
    const description = document.createElement('button');
    description.type = 'button';
    description.className = 'cb-history-description';
    const label = item.category === 'licencia' && item.description === 'Licencia' ? 'Habilitación' : item.description;
    const fullDescription = item.kind === 'expense' && label !== 'Gasto' ? 'Gasto · '+label : label;
    description.textContent = item.destination ? shortDestination(item.destination,item.destinationCountry) : fullDescription;
    description.title = fullDescription;
    description.setAttribute('aria-label',fullDescription);
    description.setAttribute('aria-controls',refs.historyDetail.id);
    description.setAttribute('aria-expanded',String(item.id === selectedId));
    const amount = document.createElement('strong');
    amount.className = 'cb-history-amount';
    if (typeof item.amount === 'number') {
      amount.dataset.sign = item.amount > 0 ? 'positive' : item.amount < 0 ? 'negative' : 'zero';
      const sign = item.amount > 0 ? '+' : item.amount < 0 ? '−' : '';
      amount.textContent = sign+'$ '+pesos.format(Math.abs(item.amount));
    }
    row.append(time,description,amount);
    return row;
  }

  function appendRows(movements) {
    let group = refs.historyList.lastElementChild;
    for (const item of movements) {
      const day = dayFormat.format(item.createdAtMs).replace(',','');
      if (!group || group.firstChild.textContent !== day) {
        group = document.createElement('section');
        const heading = document.createElement('h3');
        heading.className = 'cb-history-day';
        heading.textContent = day;
        group.append(heading,document.createElement('ul'));
        refs.historyList.append(group);
      }
      group.lastChild.append(rowFor(item));
    }
  }

  function applyPage(page,cursor) {
    const byId = new Map(page.items.map(item => [item.id,item]));
    if (cursor) {
      const known = new Set(items.map(item => item.id));
      const newItems = [...byId.values()].filter(item => !known.has(item.id));
      items.push(...newItems);
      appendRows(newItems);
      nextCursor = page.nextCursor;
      return;
    }
    // A refreshed first page can overlap a previously paged list. Keep its
    // older tail and cursor only when there is a continuous page between them.
    const overlaps = items.some(item => byId.has(item.id));
    const tail = overlaps ? items.filter(item => !byId.has(item.id)) : [];
    if (!tail.length) nextCursor = page.nextCursor;
    const merged = [...byId.values(),...tail];
    if (items.length === merged.length && merged.every((item,i) => item.id === items[i].id &&
        item.amount === items[i].amount && item.kind === items[i].kind && item.createdAtMs === items[i].createdAtMs &&
        item.description === items[i].description && item.destination === items[i].destination && item.destinationCountry === items[i].destinationCountry)) return;
    const scroller = refs.historyScroll;
    const oldContentHeight = scroller.scrollHeight, oldPosition = scroller.scrollTop;
    const focused = document.activeElement?.closest('[data-movement-id]')?.dataset.movementId;
    refs.historyList.replaceChildren();
    items = merged;
    appendRows(items);
    if (selectedId) renderDetail(refs.historyList.querySelector('[aria-expanded="true"]'));
    if (oldPosition > 0 && overlaps) scroller.scrollTop = oldPosition + scroller.scrollHeight - oldContentHeight;
    if (focused) refs.historyList.querySelector('[data-movement-id="'+CSS.escape(focused)+'"] button')?.focus({preventScroll:true});
  }

  async function load(cursor=null) {
    if (!isOpen()) return;
    if (loading || !canRefresh()) { if (!cursor) refreshQueued = true; return; }
    if (!cursor) refreshQueued = false;
    loading = true;
    controls('Buscando movimientos',true);
    try {
      const page = await call(cursor ? {action:'history',cursor} : {action:'history'});
      if (!isOpen()) return;
      if (!Array.isArray(page?.items) || !Object.hasOwn(page,'cycleId')) throw new Error('Página de movimientos inválida');
      if (!acceptHistoryCycle(page.cycleId)) return;
      applyPage(page,page.reset ? null : cursor);
      controls(items.length ? '' : nextCursor ? 'Sin movimientos en esta página.' : 'Todavía no hay movimientos.');
    } catch {
      if (!isOpen()) return;
      failedCursor = cursor;
      controls('No se pudieron cargar los movimientos.',false,true);
    } finally {
      loading = false;
      if (refreshQueued && isOpen() && canRefresh()) void load();
    }
  }

  return {
    load,
    older() { if (nextCursor) void load(nextCursor); },
    retry() { void load(failedCursor); },
    observe(current) {
      if (!current || (current === observed && !refreshQueued)) return;
      const changed = !observed || current.cycleId !== observed.cycleId ||
        (current.sequence ?? current.revision) !== (observed.sequence ?? observed.revision);
      observed = current;
      if (changed || (refreshQueued && !loading)) void load();
    },
    showDetail(target) {
      const button = target.closest('.cb-history-description');
      if (!button) return;
      refs.historyList.querySelector('[aria-expanded="true"]')?.setAttribute('aria-expanded','false');
      renderDetail(button.parentElement.dataset.movementId === selectedId ? null : button);
      button.setAttribute('aria-expanded',String(selectedId !== null));
    }
  };
}
