const currency = new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',maximumFractionDigits:2});
const dateTime = new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const methods = {cash:'Efectivo',alias:'Alias',qr_card:'QR / Tarjeta'};
const expenseTitles = {fuel:'Combustible',wash:'Lavado'};

function node(tag,text,className) {
  const element=document.createElement(tag);
  if (text!=null) element.textContent=text;
  if (className) element.className=className;
  return element;
}

function action(label,handler) {
  const button=node('button',label,'cb-secondary');
  button.type='button';
  button.addEventListener('click',handler);
  return button;
}

export function mountCashboxStatements(root,{call,isCurrent}) {
  let generation=0, detailToken=0, disposed=false;
  let latestIds=[], archive=[], cursor=null;
  const active=()=>!disposed && isCurrent();
  const detail=node('section',null,'cb-statement-detail');
  const archiveNode=node('div');
  const notice=node('p',null,'cb-field-note');
  notice.setAttribute('role','status');
  root.replaceChildren(archiveNode,detail);
  root.hidden=true;

  async function download(button, id, status) {
    if (button.disabled) return;
    button.disabled=true; status.textContent='Preparando PDF…';
    try {
      const result=await call({action:'statementPdf',statementId:id});
      if (!active() || !button.isConnected) return;
      const bytes=Uint8Array.from(atob(result.base64),c=>c.charCodeAt(0));
      if (String.fromCharCode(...bytes.slice(0,5))!=='%PDF-') throw Error();
      const url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
      const a=node('a');
      a.href=url; a.download=result.filename || 'Extracto-Explora.pdf';
      root.append(a); a.click(); a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      status.textContent='PDF listo para guardar.';
    } catch { if(active()) status.textContent='No se pudo descargar. Volvé a tocar Descargar PDF.'; }
    finally {button.disabled=false;}
  }

  function present(statement,rows) {
    const heading=node('h3',statement.label);
    const meta=node('p','Cierre del '+dateTime.format(statement.cutoffAtMs),'cb-field-note');
    const breakdown=node('dl',null,'cb-statement-totals');
    function total(label,value,emphasis=false) {
      const line=node('div',null,emphasis?'cb-due':'');
      line.append(node('dt',label),node('dd',currency.format(value))); breakdown.append(line);
    }
    total('Total bruto · '+statement.serviceCount+' servicios',statement.gross);
    total('Gastos · '+statement.expenseCount,-statement.expenses);
    total('Total neto',statement.net);
    total('Tu 50% del neto',statement.driverShare);
    if (statement.expenseReimbursement) total('Reintegro de gastos',statement.expenseReimbursement);
    total('Esto te lo tiene que pagar Explora',statement.totalToDriver,true);
    const list=node('ol',null,'cb-ledger cb-extract-lines');
    list.setAttribute('aria-label','Detalle del extracto');
    for (const r of rows) {
      const li=node('li'), left=node('div');
      const title=r.kind==='service'?r.destination:'Gasto de '+(expenseTitles[r.category]||'caja').toLowerCase();
      left.append(node('b',title),node('small',[dateTime.format(r.createdAtMs),methods[r.collectionChannel]].filter(Boolean).join(' · ')));
      li.append(left,node('strong',currency.format(r.kind==='service'?r.amount:-r.amount))); list.append(li);
    }
    const status=node('p',null,'cb-field-note'); status.setAttribute('role','status');
    const pdf=action('Descargar PDF',e=>download(e.currentTarget,statement.id,status));
    const close=action('Cerrar extracto',()=>{detailToken++;detail.replaceChildren();archiveNode.querySelector('button')?.focus();});
    const buttons=node('div',null,'cb-statement-actions');buttons.append(pdf,close);
    detail.replaceChildren(heading,meta,breakdown);
    if (statement.firstMovementAtMs) detail.append(node('p','Primer movimiento incluido: '+dateTime.format(statement.firstMovementAtMs),'cb-field-note'));
    if (statement.scopeNote) detail.append(node('p',statement.scopeNote,'cb-field-note'));
    detail.append(list,buttons,status);
    if (latestIds.includes(statement.id)) detail.scrollIntoView?.({block:'nearest'});
  }

  async function open(id) {
    const token=++detailToken;
    detail.replaceChildren(node('p','Cargando extracto…','cb-field-note'));
    try {
      const rows=[], visited=new Set();
      let page,statement;
      do {
        const result=await call({action:'statement',statementId:id,...(page?{cursor:page}:{})});
        if (!active() || token!==detailToken) return;
        if (result.statement?.id!==id || !Array.isArray(result.rows)) throw Error();
        statement=result.statement; rows.push(...result.rows); page=result.nextCursor;
        if (page && visited.has(page)) throw Error();
        visited.add(page);
      } while(page);
      present(statement,rows);
    } catch {
      if (!active() || token!==detailToken) return;
      detail.replaceChildren(node('p','No se pudo abrir el extracto.'),action('Reintentar',()=>open(id)));
    }
  }

  function renderArchive() {
    root.hidden=!archive.length && !latestIds.length;
    archiveNode.replaceChildren();
    if(root.hidden) return;
    archiveNode.append(node('h3',latestIds.length?'Cierre de decena · Extracto disponible':'Mis extractos'));
    if(latestIds.length) archiveNode.append(node('p','Tu caja diaria quedó incluida en el extracto correspondiente.','cb-field-note'));
    for (const s of archive) {
      const row=node('div',null,'cb-extract-link');
      row.append(node('span',s.label),action('Ver extracto',()=>open(s.id))); archiveNode.append(row);
    }
    if(cursor) archiveNode.append(action('Ver períodos anteriores',()=>fetchList(true)));
    archiveNode.append(notice);
  }

  async function fetchList(more=false) {
    const token=++generation;
    try {
      const result=await call({action:'statements',...(more && cursor ? {cursor}: {})});
      if (!active() || token!==generation) return;
      if (!Array.isArray(result.statements)) throw Error();
      archive=more?[...archive,...result.statements]:result.statements;
      cursor=result.nextCursor; notice.textContent='';
      renderArchive();
    } catch {
      if (!active() || token!==generation) return;
      root.hidden=false; notice.replaceChildren(node('span','No se pudieron cargar los extractos. '),action('Reintentar',()=>fetchList(more)));
      if(!archiveNode.contains(notice)) archiveNode.append(notice);
    }
  }
  return {
    refresh(afterClose=false,ids=[]) {
      if (afterClose) {
        latestIds=Array.isArray(ids)?ids:[];
        detailToken++;detail.replaceChildren();
        if(latestIds.length) {renderArchive();open(latestIds[0]);}
      }
      return fetchList();
    },
    dispose(){ disposed=true; generation++; detailToken++; root.replaceChildren(); root.hidden=true; }
  };
}
