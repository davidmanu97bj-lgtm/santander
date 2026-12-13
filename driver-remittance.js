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

const sources=[
  ['camera','Cámara','<path d="M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/>'],
  ['gallery','Galería','<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m4 18 5-5 3 3 4-5 5 5"/>'],
  ['pdf','PDF','<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M8 12h8M8 16h5"/>']
];

function section([key,label],correction,sampleProof) {
  const fixed=correction || key==='transfer';
  const amount=`<div data-amount ${fixed?'':'hidden'}>
    <label for="remit-${key}">${correction?label:fixed?'Te falta transferir por alias':'¿Cuánto depositaste?'}</label>
    <div class="remit-entry">
      <span class="cb-money-field money-entry"><span aria-hidden="true">$</span>
        <input id="remit-${key}" class="money-input" type="text" placeholder="0" maxlength="20" inputmode="decimal" enterkeyhint="next" ${fixed?'readonly tabindex="-1"':''}>
      </span>
      ${fixed?'':`<button class="cb-secondary" type="button" data-fill aria-label="Completar con el total a rendir">Todo</button>`}
    </div>
  </div>`;
  const pickers=sampleProof?`<button class="cb-secondary" type="button" data-attach>Usar comprobante de prueba</button>`:
    sources.map(([source,text,icon])=>`
      <input type="file" class="photo-source-input" tabindex="-1" aria-hidden="true" data-picker="${source}"
        accept="${source==='pdf'?'application/pdf,.pdf':'image/*'}"${source==='camera'?' capture="environment"':''}>
      <button class="cb-secondary" type="button" data-source="${source}" aria-label="${text} para ${label}">
        <svg aria-hidden="true" viewBox="0 0 24 24">${icon}</svg>${text}
      </button>`).join('');
  return `<section class="remit-method" data-method="${key}" aria-label="${label}">
    <div class="remit-proof">
      ${fixed?amount:'<h4>Depósito Santander</h4>'}
      <div data-receipt hidden>
        <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>
        <span data-filename></span>
        <button type="button" data-change aria-expanded="false">Cambiar</button>
        <button type="button" data-remove aria-label="Quitar comprobante de ${label}">Quitar</button>
      </div>
      <div data-sources>
        <p data-prompt>${correction?'Adjuntá el comprobante.':fixed?'Adjuntá el comprobante de la transferencia.':'Sacá una foto o adjuntá el comprobante del depósito.'}</p>
        <div class="remit-options">${pickers}</div>
      </div>
      <p data-loading role="status" hidden>Preparando comprobante…</p>
    </div>
    ${fixed?'':amount}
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
      ${correction?'':'<p data-step tabindex="-1" aria-live="polite"></p>'}
      <div class="remit-balance">
        <div><span>${correction?'Ya rendido':'Por rendir'}</span><strong data-balance></strong></div>
        <p data-caption></p>
      </div>
      ${correction?`<p class="remit-explain"><strong>No vuelvas a pagar.</strong> ${split
        ?'Adjuntá los dos comprobantes. Podés repetir el que estaba bien.'
        :'Adjuntá el comprobante correcto del mismo pago.'}</p>`:''}
      ${section(methods[0],correction,sampleProof)}
      ${correction?'':`<button type="button" data-alias-only class="remit-route">No hice depósito
        <small>Voy a transferir todo por alias</small></button>`}
      ${section(methods[1],correction,sampleProof)}
      ${correction?'':`<section data-review hidden>
        <h4>Revisá los importes</h4>
        <dl>
          <div data-review-deposit><dt>Depósito</dt><dd data-summary-deposit></dd></div>
          <div data-review-transfer><dt>Transferencia</dt><dd data-summary-transfer></dd></div>
          <div class="remit-total"><dt>Total rendido</dt><dd data-summary-total></dd></div>
        </dl>
      </section>`}
      <p data-status role="status" hidden></p>
      ${correction?'':'<button type="button" class="cb-primary" data-next hidden>Continuar</button>'}
      <button class="cb-primary" type="submit" disabled>Confirmar y cerrar caja</button>
      ${correction?'':'<button type="button" class="remit-route" data-back hidden>Volver</button>'}
    </form>`;
  const find=selector=>dialog.querySelector(selector);
  const send=find('button[type="submit"]'),dismiss=find('[data-dismiss]'),status=find('[data-status]');
  const aliasOnly=find('[data-alias-only]'),back=find('[data-back]'),next=find('[data-next]');
  const stepLabel=find('[data-step]'),review=find('[data-review]'),balance=find('.remit-balance');
  const date=new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',dateStyle:'medium',timeStyle:correction?'short':undefined,hourCycle:'h23'});
  find('[data-balance]').textContent=pesos(available);
  if (sampleProof) find('#cbRemittanceTitle').textContent='Rendición de prueba';
  find('[data-caption]').textContent=correction?'Cierre del '+date.format(correction.closedAtMs):
    [name,date.format(new Date())].filter(Boolean).join(' · ');
  let disposed=false,busy=false,operationId,error='',onlyTransfer=false;
  let step=correction?'correction':'deposit';
  const rows=methods.map(([key,label])=>{
    const row=find(`[data-method="${key}"]`),get=s=>row.querySelector(s);
    const amount=get('.money-input'),fill=get('[data-fill]'),cents=correction?.[key+'Cents']??0;
    amount.readOnly=Boolean(correction) || key==='transfer';
    return {row,label,amount,fill,entry:get('[data-amount]'),proof:get('.remit-proof'),options:get('[data-sources]'),
      receipt:get('[data-receipt]'),fileName:get('[data-filename]'),progress:get('[data-loading]'),
      change:get('[data-change]'),remove:get('[data-remove]'),note:get('.remit-error'),
      sample:sampleProof?get('[data-attach]'):null,
      sources:sampleProof?[]:sources.map(([source])=>({
        button:get(`[data-source="${source}"]`),picker:get(`[data-picker="${source}"]`)
      })),
      file:null,loading:false,changing:false,selection:0,cents,error:''};
  });
  const [deposit,transfer]=rows;
  function clearProof(r) {
    // A slow conversion must not restore a removed or superseded payment.
    r.selection++;
    r.file=null;
    r.loading=r.changing=false;
    r.error='';
    if(r===deposit && !correction)r.amount.value='';
  }
  function goTo(target) {
    if(disposed || busy || correction)return;
    step=target;
    error='';
    update();
    dialog.scrollTop=0;
    (step==='amount'?deposit.amount:stepLabel).focus({preventScroll:true});
  }
  function renderStep(full) {
    const isFirst=step==='deposit',isAmount=step==='amount',isReview=step==='review';
    const heading=isReview?'Confirmación':'Paso '+(isFirst?1:isAmount || onlyTransfer?2:3);
    if(stepLabel.textContent!==heading)stepLabel.textContent=heading;
    balance.hidden=!isFirst && !isAmount;
    deposit.row.hidden=!isFirst && !isAmount;
    deposit.proof.hidden=!isFirst;
    deposit.entry.hidden=!isAmount;
    transfer.row.hidden=step!=='transfer';
    if(!transfer.row.hidden){
      transfer.row.querySelector('label').textContent=transfer.file?'Transferencia por alias':'Te falta transferir por alias';
    }
    aliasOnly.hidden=!isFirst || deposit.loading;
    aliasOnly.disabled=back.disabled=busy;
    back.hidden=isFirst;
    review.hidden=!isReview;
    if(isReview){
      find('[data-review-deposit]').hidden=!deposit.cents;
      find('[data-review-transfer]').hidden=!transfer.cents;
      find('[data-summary-deposit]').textContent=pesos(deposit.cents);
      find('[data-summary-transfer]').textContent=pesos(transfer.cents);
      find('[data-summary-total]').textContent=pesos(deposit.cents+transfer.cents);
    }
    const current=isFirst?deposit:transfer;
    next.hidden=isReview || (!isAmount && (!current.file || current.loading || current.changing));
    next.disabled=busy || next.hidden || (isAmount && (!full || !deposit.file));
  }
  function update(edited=false) {
    if(!correction){
      const cents=onlyTransfer || !deposit.file ? 0 : remittanceCents(deposit.amount.value);
      const remainder=onlyTransfer ? available : cents>0 && cents<=available ? available-cents : 0;
      if(cents!==deposit.cents || remainder!==transfer.cents){
        clearProof(transfer);
        edited=true;
      }
      deposit.cents=cents;
      transfer.cents=remainder;
    }
    if(edited){operationId=undefined;error='';}
    const over=deposit.cents>available;
    const full=available>0 && deposit.cents!==null && deposit.cents+transfer.cents===available;
    if(!correction)renderStep(full);
    let ready=full && (step==='correction' || step==='review');
    for(const r of rows){
      if(correction)r.row.hidden=!r.cents;
      if(r.amount.readOnly)r.amount.value=r.cents ? number.format(r.cents/100) : '';
      const bad=r.cents===null || (!correction && r===deposit && r.file && r.amount.value!=='' && !r.cents);
      const issue=r.error || (bad && step==='amount'?'Ingresá un importe mayor a cero con hasta dos decimales.':'');
      r.note.hidden=!issue;
      r.note.textContent=issue;
      r.amount.setAttribute('aria-invalid',String(Boolean(bad || (over && r===deposit))));
      r.amount.disabled=busy || r.entry.hidden || r.row.hidden || r.loading;
      if(r.fill)r.fill.disabled=busy || !available || !r.file || r.loading;
      r.receipt.hidden=!r.file;
      r.fileName.textContent=r.file?.name || 'Comprobante adjunto';
      r.options.hidden=r.loading || Boolean(r.file && !r.changing);
      r.progress.hidden=!r.loading;
      r.change.disabled=r.remove.disabled=busy || r.loading;
      r.change.textContent=r.changing?'Cancelar':'Cambiar';
      r.change.setAttribute('aria-expanded',String(r.changing));
      const locked=busy || r.row.hidden || r.proof.hidden || r.options.hidden;
      if(r.sample)r.sample.disabled=locked;
      for(const {button,picker} of r.sources)button.disabled=picker.disabled=locked;
      if(r.loading || issue || r.changing || Boolean(r.cents)!==Boolean(r.file))ready=false;
    }
    status.textContent=error || (over && step==='amount'?'El depósito supera el saldo por rendir.':'');
    status.hidden=!status.textContent;
    status.classList.toggle('remit-error',Boolean(over||error));
    send.textContent=correction ? (busy?'Reenviando…':split?'Reenviar comprobantes':'Reenviar comprobante') :
      busy?'Enviando rendición…':'Confirmar y cerrar caja';
    send.hidden=!correction && step!=='review';
    send.disabled=busy || !ready;
    dismiss.disabled=busy;
    return ready;
  }
  if(!correction){
    aliasOnly.onclick=()=>{
      clearProof(deposit);
      onlyTransfer=true;
      goTo('transfer');
    };
    next.onclick=()=>{
      update();
      if(next.disabled)return;
      if(step==='deposit')goTo('amount');
      else goTo(step==='amount' && transfer.cents?'transfer':'review');
    };
    back.onclick=()=>{
      if(busy || step==='deposit')return;
      // Discard unfinished conversions, but keep accepted files and the operation ID.
      if(step==='transfer'){
        transfer.selection++;
        transfer.changing=transfer.loading=false;
        transfer.error='';
      }
      if(step==='review')goTo(transfer.cents?'transfer':'amount');
      else goTo(step==='amount' || onlyTransfer?'deposit':'amount');
    };
    deposit.amount.oninput=event=>{
      if(event.isComposing)return;
      formatInput(deposit.amount,event);
      update(true);
    };
    deposit.amount.onkeydown=event=>{
      if(event.key==='Enter' && !event.isComposing){event.preventDefault();next.click();}
    };
    deposit.fill.onclick=()=>{
      deposit.amount.value=number.format(available/100);
      update(true);
    };
  }
  function acceptProof(r,file) {
    if(r===deposit && !correction){
      onlyTransfer=false;
      r.amount.value='';
    }
    r.file=file;
    r.error='';
    r.loading=r.changing=false;
    operationId=undefined;
    if(correction)update(true);
    else goTo(r===deposit?'amount':'review');
  }
  for(const r of rows){
    if(correction && !r.cents)continue;
    if(r.sample)r.sample.onclick=()=>acceptProof(r,sampleProof(r.label));
    for(const {button,picker} of r.sources){
      // Keep the native picker in the original tap, including on iOS Safari.
      button.onclick=()=>picker.click();
      picker.onchange=async()=>{
        const file=picker.files?.[0];
        if(!file || picker.disabled || disposed)return;
        picker.value='';
        const selection=++r.selection;
        r.loading=true;
        r.error='';
        update();
        try {
          const proof=await remittanceProof(file);
          if(!disposed && selection===r.selection)acceptProof(r,proof);
        } catch(e) {
          if(disposed || selection!==r.selection)return;
          r.loading=false;
          r.error=e.message;
          update();
        }
      };
    }
    r.change.onclick=()=>{
      r.changing=!r.changing;
      r.error='';
      update();
    };
    r.remove.onclick=()=>{
      clearProof(r);
      update(true);
      (r.sample || r.sources[0].button).focus({preventScroll:true});
    };
  }
  function close() {
    if(disposed)return;
    disposed=true;
    if(dialog.open)dialog.close();
    dialog.remove();
    onClose?.();
  }
  dismiss.onclick=close;
  dialog.oncancel=e=>{
    if(busy)e.preventDefault();
    else if(!correction && step!=='deposit'){e.preventDefault();back.click();}
  };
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
  return {close};
}
