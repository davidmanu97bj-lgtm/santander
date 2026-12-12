// The list carries only amounts and dates. Request a single private attachment
// on tap and keep its object URL alive only while that preview is open.
const methods = new Map([['deposit','Depósito Santander'],['transfer','Transferencia por alias']]);
const date = new Intl.DateTimeFormat('es-AR',{
  timeZone:'America/Argentina/Buenos_Aires',day:'2-digit',month:'2-digit',year:'numeric',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});
const number = new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});
const pesos = cents => '$'+number.format(cents/100);
const imageTypes = new Set(['image/jpeg','image/png','image/webp']);
const validRow = row => row?.status==='submitted' && typeof row.id==='string' && row.id &&
  [row.depositCents,row.transferCents].every(value=>Number.isSafeInteger(value) && value>=0) &&
  Number.isSafeInteger(row.depositCents+row.transferCents) && row.depositCents+row.transferCents>0 &&
  Number.isFinite(row.createdAtMs) && Number.isFinite(new Date(row.createdAtMs).getTime());

function rowMarkup(row,index,canReview){
  const when=date.format(row.createdAtMs);
  const buttons=[...methods].map(([kind,label])=>{
    const amount=row[kind+'Cents'];
    if(!amount)return '';
    return `<button type="button" data-row="${index}" data-kind="${kind}" aria-label="Ver comprobante de ${label} por ${pesos(amount)} del ${when}">
        <span>${label}</span><b>${pesos(amount)}</b>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
      </button>`;
  }).join('');
  return `<article>
      <div class="remittance-date"><time>${when}</time>${row.closed===true?
        '<span class="is-closed">Caja cerrada</span>':'<span>Rendición parcial</span>'}</div>
      <strong>${pesos(row.depositCents+row.transferCents)}</strong>
      ${buttons}
      ${canReview && row.closed && row.cycleId?'<button type="button" data-kind="review" data-row="'+index+'">Revisar cierre</button>':''}
    </article>`;
}

export function openDriverRemittances({driver,call,current,mount,review}){
  const dialog=document.createElement('dialog');
  dialog.className='admin-billing-editor admin-remittances';
  dialog.setAttribute('aria-labelledby','remittanceHistoryTitle');
  dialog.setAttribute('aria-describedby','remittanceHistoryDriver');
  dialog.innerHTML=`<header>
      <div><h2 id="remittanceHistoryTitle">Rendiciones</h2><p id="remittanceHistoryDriver"></p></div>
      <button type="button" data-role="close" aria-label="Cerrar rendiciones">×</button>
    </header>
    <div class="remittance-list"></div>
    <section class="remittance-proof" hidden>
      <div class="remittance-toolbar"><button type="button" data-role="back">Volver</button>
        <a target="_blank" rel="noopener noreferrer" hidden></a></div>
      <p></p><div class="remittance-preview"></div>
    </section>
    <p role="status" aria-live="polite" class="billing-status"></p>
    <button type="button" data-role="retry" hidden>Volver a intentar</button>`;
  const $=selector=>dialog.querySelector(selector);
  const list=$('.remittance-list'),proof=$('.remittance-proof'),preview=$('.remittance-preview');
  const back=$('[data-role="back"]'),full=$('.remittance-toolbar a'),retry=$('[data-role="retry"]'),status=$('[role="status"]');
  let rows=[],selected=null,scroll=0,sequence=0,url='',disposed=false;
  const active=()=>!disposed && current();
  function releaseAttachment(){
    preview.replaceChildren();
    full.hidden=true;
    full.removeAttribute('href');
    if(url)URL.revokeObjectURL(url);
    url='';
  }
  function clearPreview(){
    sequence++;
    releaseAttachment();
    selected=null;
  }
  function close(){
    if(disposed)return;
    disposed=true;
    clearPreview();
    rows=[];
    list.replaceChildren();
    if(dialog.open)dialog.close();
    dialog.remove();
  }
  function report(message,error=false){
    status.textContent=message;
    status.classList.toggle('billing-error',error);
    retry.hidden=!error;
  }
  async function request(){
    if(!active()){close();return;}
    const ticket=++sequence;
    const query=selected?{action:'proof',remittanceId:selected.row.id,kind:selected.kind}:{action:'list'};
    report(selected?'Buscando el comprobante…':'Buscando rendiciones…');
    try{
      const result=await call({...query,driverUid:driver.uid});
      if(ticket!==sequence || !active()){
        if(result?.url?.startsWith('blob:'))URL.revokeObjectURL(result.url);
        if(!active())close();
        return;
      }
      if(!selected){
        if(!Array.isArray(result?.items) || !result.items.every(validRow))throw Error();
        rows=result.items.slice().sort((a,b)=>b.createdAtMs-a.createdAtMs);
        list.innerHTML=rows.map((row,index)=>rowMarkup(row,index,Boolean(review))).join('');
        report(rows.length?'':'Este chofer todavía no envió rendiciones.');
        return;
      }
      const pdf=result?.contentType==='application/pdf';
      if(!result?.url?.startsWith('blob:'))throw Error();
      if(!pdf && !imageTypes.has(result.contentType)){
        URL.revokeObjectURL(result.url);
        throw Error();
      }
      url=result.url;
      full.href=url;
      full.textContent=pdf?'Abrir PDF completo ↗':'Ampliar foto ↗';
      full.hidden=false;
      const media=document.createElement(pdf?'iframe':'img');
      media.setAttribute(pdf?'title':'alt','Comprobante de '+methods.get(selected.kind));
      media.onerror=()=>{
        if(sequence!==ticket)return;
        releaseAttachment();
        report('No se pudo abrir el comprobante.',true);
      };
      media.src=url;
      preview.replaceChildren(media);
      report('');
    }catch{
      if(!active()){close();return;}
      if(ticket===sequence)report(selected?'No se pudo consultar el comprobante.':'No se pudieron consultar las rendiciones.',true);
    }
  }
  list.onclick=event=>{
    if(selected || !active())return;
    const button=event.target.closest('[data-kind]');
    if(!button)return;
    const {kind,row:index}=button.dataset,row=rows[index];
    if(kind==='review' && row?.closed && row.cycleId && review){
      if(!review(row.cycleId))report('Todavía no se pudo ubicar este cierre. Actualizá la lista.',true);
      return;
    }
    if(!row || !methods.has(kind) || !row[kind+'Cents'])return;
    selected={row,kind,button};
    scroll=dialog.scrollTop;
    $('.remittance-proof p').textContent=[methods.get(kind),pesos(row[kind+'Cents']),date.format(row.createdAtMs)].join(' · ');
    proof.hidden=false;
    list.hidden=true;
    dialog.scrollTop=0;
    back.focus({preventScroll:true});
    void request();
  };
  back.onclick=()=>{
    const button=selected?.button;
    clearPreview();
    proof.hidden=true;
    list.hidden=false;
    report('');
    dialog.scrollTop=scroll;
    button?.focus({preventScroll:true});
  };
  retry.onclick=()=>{if(!retry.hidden)void request();};
  dialog.oncancel=event=>{if(selected){event.preventDefault();back.onclick();}};
  dialog.onclose=close;
  $('[data-role="close"]').onclick=close;
  $('#remittanceHistoryDriver').textContent=driver.name;
  mount.append(dialog);
  dialog.showModal();
  void request();
  return {current:active,close};
}
