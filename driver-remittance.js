import {receiptContentType,withOperationDeadline} from './receipt-upload.js?v=20261023-cobro-rapido';

const number=new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});
const pesos=cents=>'$'+number.format(cents/100);
const methods=[['deposit','Depósito Santander'],['transfer','Transferencia por alias']];
const maxBytes=10*1024*1024;

// Never parse a partial value or use floating-point pesos to allocate a balance.
export function remittanceCents(value) {
  if(value==='')return 0;
  if(!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value))return null;
  const [whole,fraction='']=value.replaceAll('.','').split(',');
  const cents=Number(whole+fraction.padEnd(2,'0'));
  return Number.isSafeInteger(cents)?cents:null;
}

function formatInput(field,event) {
  const original=field.value, cursor=field.selectionStart??original.length;
  let raw=original.trim().replace(/^\$\s*/,'');
  if(event.inputType==='insertFromPaste' || event.data?.length>1) {
    if(/^\d+\.\d{1,2}$/.test(raw))raw=raw.replace('.',',');
    else if(raw.includes('.') && remittanceCents(raw)===null)return;
  } else if(event.data==='.' && !raw.includes(',')) {
    // A decimal keypad can send a period even when the app uses a comma.
    raw=raw.slice(0,cursor-1)+','+raw.slice(cursor);
  }
  if(!/^[\d.]*(?:,\d{0,2})?$/.test(raw))return;
  const [whole,fraction]=raw.replaceAll('.','').split(',');
  const grouped=whole.replace(/\B(?=(\d{3})+(?!\d))/g,'.');
  const next=fraction===undefined?grouped:(grouped||'0')+','+fraction;
  if(original===next)return;
  const tail=original.slice(cursor).replace(/[^\d,]/g,'').length;
  let pos=next.length,remaining=tail;
  while(pos>0 && remaining)if(next[--pos]!=='.')remaining--;
  field.value=next;
  field.setSelectionRange(pos,pos);
}

// Safari may return the original HEIC from Files, even for a small iPhone photo.
async function convertPhoto(file) {
  const image=new Image(), url=URL.createObjectURL(file);
  try {
    image.src=url;
    await withOperationDeadline(image.decode(),12000);
    const canvas=document.createElement('canvas');
    const scale=Math.min(1,2200/Math.max(image.naturalWidth,image.naturalHeight));
    canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
    const jpg=await withOperationDeadline(new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.9)),12000);
    if(!jpg?.size || jpg.type!=='image/jpeg')throw Error();
    return new File([jpg],file.name.replace(/\.[^.]+$/,'')+'.jpg',{type:jpg.type});
  } catch {
    throw Error('No se pudo convertir la foto. Adjuntá una captura de pantalla o un PDF.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function remittanceProof(file) {
  if(!file?.size)throw Error('Elegí un comprobante que no esté vacío.');
  const type=receiptContentType(file);
  if(!['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'].includes(type))
    throw Error('Adjuntá una foto o un PDF.');
  if(file.size>maxBytes)throw Error('Cada comprobante puede pesar hasta 10 MB.');
  if(type==='image/heic' || type==='image/heif')return convertPhoto(file);
  return file.type===type?file:new File([file],file.name,{type,lastModified:file.lastModified});
}

function section([key,label],correction) {
  const title=correction?label:key==='deposit'?'Primero depositá en Santander':'Después transferí el resto por alias';
  const fixed=correction || key==='transfer';
  return `<section class="remit-method" data-method="${key}">
    <label for="remit-${key}">${title}</label>
    <div class="remit-entry">
      <span class="cb-money-field money-entry"><span aria-hidden="true">$</span>
        <input id="remit-${key}" class="money-input" type="text" placeholder="0" maxlength="20" inputmode="decimal" enterkeyhint="done" ${fixed?'readonly':''}>
      </span>
      ${fixed?'':`<button class="cb-secondary" type="button" data-fill aria-label="Completar saldo en ${label}">Saldo</button>`}
    </div>
    <div class="remit-proof">
      <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf" aria-label="Comprobante de ${label}" hidden>
      <button type="button" data-attach>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11 11.5 20.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l8-8"/></svg>
        <span>Adjuntar foto o PDF</span>
      </button>
      <button type="button" data-remove aria-label="Quitar comprobante de ${label}" hidden>Quitar</button>
    </div>
    <p role="alert" class="remit-error" hidden></p>
  </section>`;
}

export function openRemittance({root,name,snapshot,submit,onClose,sampleProof,correction}) {
  const available=correction ? correction.depositCents+correction.transferCents : Math.max(0,Math.round(snapshot.toDavid*100));
  const split=correction?.depositCents>0 && correction.transferCents>0;
  const dialog=document.createElement('dialog');
  dialog.className=correction?'cb-remittance remit-correction':'cb-remittance';
  dialog.setAttribute('aria-labelledby','cbRemittanceTitle');
  dialog.innerHTML=`<header>
      <h3 id="cbRemittanceTitle">${correction?'Corregir comprobantes':'Rendir a EXPLORA'}</h3>
      <button type="button" data-dismiss aria-label="Cerrar rendición" autofocus>×</button>
    </header>
    <form autocomplete="off" novalidate>
      <div class="remit-balance">
        <div><span>${correction?'Ya rendido':'Por rendir'}</span><strong data-balance></strong></div>
        <p data-caption></p>
      </div>
      <p class="remit-explain">${correction?`<strong>No vuelvas a pagar.</strong> ${split
        ?'Adjuntá los dos comprobantes. Podés repetir el que estaba bien.'
        :'Adjuntá el comprobante correcto del mismo pago.'}`:'Si transferís todo por alias, dejá el depósito en cero.'}</p>
      ${methods.map(method=>section(method,correction)).join('')}
      <p data-status role="status" hidden></p>
      <button class="cb-primary" type="submit" disabled>Enviar y cerrar caja</button>
    </form>`;
  const find=selector=>dialog.querySelector(selector);
  const send=find('button[type="submit"]'),dismiss=find('[data-dismiss]'),status=find('[data-status]');
  const date=new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',dateStyle:'medium',timeStyle:correction?'short':undefined,hourCycle:'h23'});
  find('[data-balance]').textContent=pesos(available);
  if (sampleProof) find('#cbRemittanceTitle').textContent='Rendición de prueba';
  find('[data-caption]').textContent=correction?'Cierre del '+date.format(correction.closedAtMs):
    [name,date.format(new Date())].filter(Boolean).join(' · ');
  let disposed=false,busy=false,operationId,error='';
  const rows=methods.map(([key,label])=>{
    const row=find(`[data-method="${key}"]`),get=s=>row.querySelector(s);
    const amount=get('.money-input'),fill=get('[data-fill]'),cents=correction?.[key+'Cents']??0;
    if(correction)row.hidden=!cents;
    amount.readOnly=Boolean(correction) || key==='transfer';
    return {label,amount,fill,picker:get('[type="file"]'),
      attach:get('[data-attach]'),caption:get('[data-attach] span'),remove:get('[data-remove]'),
      note:get('.remit-error'),file:null,loading:false,cents};
  });
  const [deposit,transfer]=rows;
  function update(edited=false) {
    // Only the deposit is editable. Recompute the remainder on submit too.
    if(!correction){
      const cents=remittanceCents(deposit.amount.value);
      if(cents!==deposit.cents)edited=true;
      deposit.cents=cents;
      transfer.cents=cents===null?0:Math.max(0,available-cents);
    }
    if(edited){operationId=undefined;error='';}
    const invalid=rows.some(r=>r.cents===null);
    const sum=deposit.cents+transfer.cents;
    const over=!invalid && sum>available;
    const full=available>0 && !invalid && sum===available;
    let ready=full,missing;
    for(const r of rows){
      if(r.amount.readOnly)r.amount.value=number.format(r.cents/100);
      if(r.cents===0)r.error='';
      const bad=r.cents===null;
      const orphan=r.file && !r.cents;
      const issue=bad?'Revisá el importe. Usá hasta dos decimales.':
        orphan?'Quitá el comprobante de este medio o revisá el depósito.':r.error;
      const needsProof=r.cents>0 && !r.file && !r.loading;
      if(needsProof && !issue)missing??=r;
      r.note.hidden=!issue;
      r.note.textContent=issue||'';
      r.amount.setAttribute('aria-invalid',String(bad || (over && r===deposit)));
      r.amount.disabled=r.remove.disabled=busy;
      if(r.fill)r.fill.disabled=busy || !available;
      r.attach.disabled=busy || r.loading || !r.cents;
      r.attach.setAttribute('aria-invalid',String(needsProof));
      r.remove.hidden=!r.file;
      r.caption.textContent=r.loading?'Preparando foto…':r.file?.name||(sampleProof?'Usar comprobante de prueba':'Adjuntar foto o PDF');
      r.attach.setAttribute('aria-label',(sampleProof?'Usar comprobante de prueba de ':r.file?'Cambiar comprobante de ':'Adjuntar comprobante de ')+r.label);
      if(r.loading || issue || needsProof)ready=false;
    }
    status.textContent=error || (over?'El depósito supera el saldo por rendir.':
      missing?'Adjuntá el comprobante de '+missing.label+'.':'');
    status.hidden=!status.textContent;
    status.classList.toggle('remit-error',Boolean(over||error));
    send.textContent=correction ? (busy?'Reenviando…':split?'Reenviar comprobantes':'Reenviar comprobante') :
      busy?'Enviando rendición…':'Enviar y cerrar caja'+(full?' · '+pesos(available):'');
    send.disabled=busy || !ready;
    dismiss.disabled=busy;
    return ready;
  }
  if(!correction){
    deposit.amount.oninput=event=>{
      if(event.isComposing)return;
      formatInput(deposit.amount,event);
      update(true);
    };
    deposit.fill.onclick=()=>{
      deposit.amount.value=number.format(available/100);
      update(true);
    };
  }
  for(const r of rows){
    if(correction && !r.cents)continue;
    r.attach.onclick=()=>{
      if (!sampleProof) return r.picker.click();
      r.file=sampleProof(r.label);
      update(true);
    };
    r.picker.onchange=async()=>{
      const file=r.picker.files[0];
      if(!file)return;
      r.picker.value='';
      r.loading=true;r.error='';r.file=null;
      update(true);
      try{r.file=await remittanceProof(file);}
      catch(e){r.error=e.message;}
      r.loading=false;
      if(!disposed)update();
    };
    r.remove.onclick=()=>{
      r.file=null;
      update(true);
      r.attach.focus({preventScroll:true});
    };
  }
  function close() {
    if(disposed)return;
    disposed=true;
    window.visualViewport?.removeEventListener('resize',reveal);
    if(dialog.open)dialog.close();
    dialog.remove();
    onClose?.();
  }
  function reveal() {
    requestAnimationFrame(()=>{
      if(disposed)return;
      const active=rows.find(r=>r.amount===document.activeElement);
      if(active)active.amount.scrollIntoView({block:'nearest'});
    });
  }
  dismiss.onclick=close;
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  dialog.onclose=close;
  find('form').onsubmit=async event=>{
    event.preventDefault();
    if(disposed || busy || !update())return;
    busy=true;
    error='';
    update();
    try {
      operationId??=crypto.randomUUID();
      await submit({depositCents:deposit.cents,transferCents:transfer.cents,
        depositFile:deposit.file,transferFile:transfer.file,operationId});
      close();
    } catch(e) {
      if(disposed)return;
      busy=false;
      error=e?.message || 'No se pudo confirmar el envío. Volvé a intentar.';
      update();
      status.scrollIntoView({block:'nearest'});
    }
  };
  update();
  root.append(dialog);
  dialog.showModal();
  window.visualViewport?.addEventListener('resize',reveal);
  return {close};
}
