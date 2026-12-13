// Loaded on demand. Tax details stay inside this one driver's modal and never
// enter the account-list markup, browser storage or the driver's offline queue.
const vatOptions = new Map([
  ['registered','Responsable inscripto'],
  ['monotributo','Monotributista'],
  ['exempt','Exento']
]);
const currency=new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS'});
const progress={
  authorized:'Factura autorizada',queued:'En cola de emisión',pending:'Pendiente de emisión',
  review:'Requiere revisión',disabled:'Emisión deshabilitada',rejected:'Rechazada',no_invoice:'Sin factura'
};
const rentalTerms='Al cierre de cada mes calendario, EXPLORA descuenta los gastos de la recaudación en alquiler. Factura automáticamente al CUIT del chofer el 50 % del neto positivo, con impuestos incluidos. Si el neto es cero o negativo, no se emite factura.';
const modeName=mode=>mode==='rental'?'Alquiler mensual':'Servicio exento';
const formatCuit=value=>String(value||'').replace(/^(\d{2})(\d{8})(\d)$/,'$1-$2-$3');

export function billingChange(driverUid,version,values){
  if(!driverUid || !Number.isSafeInteger(version) || version<0)throw Error('Volvé a consultar la configuración del chofer.');
  const request={action:'set',driverUid,version,mode:values.mode};
  if(values.mode==='service')return request;
  if(values.mode!=='rental')throw Error('Elegí una modalidad.');
  const cuit=String(values.cuit||'').replace(/[.\s-]/g,'');
  const sum=[5,4,3,2,7,6,5,4,3,2].reduce((total,x,i)=>total+x*Number(cuit[i]),0);
  if(!/^[23]\d{10}$/.test(cuit) || (11-sum%11)%11!==Number(cuit[10])){
    throw Error('Revisá los 11 dígitos del CUIT del chofer.');
  }
  const name=String(values.name||'').trim().replace(/\s+/g,' '),address=String(values.address||'').trim().replace(/\s+/g,' ');
  if(name.length<2 || name.length>160)throw Error('Completá el nombre fiscal del chofer.');
  if(address.length<4 || address.length>200)throw Error('Completá el domicilio fiscal del chofer.');
  if(!vatOptions.has(values.vatCondition))throw Error('Elegí la condición frente al IVA del chofer.');
  return {...request,cuit,name,address,vatCondition:values.vatCondition};
}

export function lastRentalMessage(row){
  if(!row || !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) ||
      !Number.isSafeInteger(row.grossCents) || !Number.isSafeInteger(row.amountCents))return '';
  const [year,month]=row.month.split('-');
  const heading=month+'/'+year+' · '+(progress[row.status]||'Revisar estado en Facturas ARCA');
  const gross='Bruto '+currency.format(row.grossCents/100);
  const rent='Alquiler '+currency.format(row.amountCents/100);
  // Older months report only the revenue and the amount originally billed.
  if(row.expenseCents==null)return [heading,gross,rent].join(' · ');
  if(!Number.isSafeInteger(row.expenseCents) || row.expenseCents<0)return '';
  const lines=[heading,gross,'Gastos '+currency.format(row.expenseCents/100),
    'Neto '+currency.format((row.grossCents-row.expenseCents)/100)];
  if(row.status!=='no_invoice')lines.push(rent);
  return lines.join('\n');
}

export function openDriverBilling({driver,call,current,mount}){
  const dialog=document.createElement('dialog');
  dialog.className='admin-billing-editor';
  dialog.setAttribute('aria-labelledby','billingEditorTitle');
  dialog.setAttribute('aria-describedby','billingEditorDriver');
  dialog.innerHTML=`
    <header>
      <div><h2 id="billingEditorTitle">Facturación</h2><p id="billingEditorDriver"></p></div>
      <button type="button" data-role="close" aria-label="Cerrar facturación">×</button>
    </header>
    <p class="billing-last" style="white-space:pre-line" hidden></p>
    <form autocomplete="off" hidden>
      <fieldset class="billing-options">
        <legend>Modalidad de los nuevos servicios</legend>
        <label><input type="radio" name="mode" value="service" required>
          <span><strong>Servicio exento</strong>El chofer elige salida y llegada en Google Maps. EXPLORA factura cada viaje según las reglas fiscales vigentes.</span>
        </label>
        <label><input type="radio" name="mode" value="rental" required>
          <span><strong>Alquiler mensual</strong>El chofer ingresa el importe y puede registrar un destino o elegir Uber. El destino es de uso interno. EXPLORA no factura cada viaje.</span>
        </label>
        <p class="billing-requirement" hidden></p>
      </fieldset>
      <fieldset class="billing-recipient" disabled hidden>
        <legend>Datos fiscales del chofer</legend>
        <label>CUIT<input name="cuit" placeholder="XX-XXXXXXXX-X" maxlength="15" inputmode="numeric" required></label>
        <label>Nombre o razón social<input name="name" maxlength="160" required></label>
        <label>Domicilio fiscal<input name="address" maxlength="200" required></label>
        <label>Condición frente al IVA<select name="vatCondition" required>
          <option value="">Elegí una opción</option>
          ${[...vatOptions].map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('')}
        </select></label>
        <p>${rentalTerms}</p>
      </fieldset>
      <p class="billing-notice">Solo afecta a operaciones nuevas. Antes de cambiar de modalidad, sincronizá los movimientos pendientes del chofer.</p>
      <button type="submit" class="billing-save">Revisar cambios</button>
    </form>
    <section class="billing-confirm" hidden>
      <h3></h3><p></p><p></p>
      <div><button type="button" data-role="back">Volver</button>
        <button type="button" class="billing-save" data-role="save">Confirmar cambio</button></div>
    </section>
    <p class="billing-status" role="status" aria-live="polite"></p>
    <button type="button" data-role="retry" hidden>Volver a consultar</button>`;
  const $=selector=>dialog.querySelector(selector);
  const form=$('form'),field=key=>form.elements.namedItem(key);
  const recipient=$('.billing-recipient'),review=$('.billing-confirm'),status=$('.billing-status');
  const last=$('.billing-last'),dismiss=$('[data-role="close"]'),retry=$('[data-role="retry"]');
  const save=$('[data-role="save"]'),back=$('[data-role="back"]');
  let saved,proposal,busy=false,disposed=false;
  const active=()=>!disposed && current();
  function close(){
    if(disposed)return;
    disposed=true;
    if(dialog.open)dialog.close();
    dialog.remove();
    saved=proposal=null;
  }
  function report(message,error=false){
    status.textContent=message;
    status.classList.toggle('billing-error',error);
  }
  function switchMode(){
    recipient.hidden=recipient.disabled=field('mode').value!=='rental';
  }
  function edit(){
    proposal=null;
    review.hidden=true;
    form.hidden=false;
    switchMode();
    report('');
    dialog.scrollTop=0;
  }
  function show(record){
    saved=record;
    field('mode').value=record.mode;
    for(const key of ['name','address','vatCondition'])field(key).value=record[key]||'';
    field('cuit').value=formatCuit(record.cuit);
    const requirement=$('.billing-requirement');
    requirement.textContent=record.rentalRequirement||'';
    requirement.hidden=!requirement.textContent;
    requirement.classList.toggle('billing-error',record.rentalEnabled===false);
    last.textContent=lastRentalMessage(record.lastRental);
    last.hidden=!last.textContent;
    edit();
  }
  async function request(change=null){
    if(busy || !active())return;
    busy=true;
    retry.hidden=true;
    save.disabled=back.disabled=dismiss.disabled=Boolean(change);
    report(change?'Guardando la modalidad…':'Consultando la configuración…');
    try{
      if(typeof call!=='function')throw Object.assign(Error(),{code:'unimplemented'});
      const result=await call(change||{action:'get',driverUid:driver.uid});
      if(!active()){close();return;}
      if(result?.driverUid!==driver.uid || !['rental','service'].includes(result.mode) ||
        !Number.isSafeInteger(result.version) || result.version<0 || (change && result.mode!==change.mode)){
        throw Object.assign(Error(),{code:'unimplemented'});
      }
      show(result);
      if(change){
        report('Guardado para '+driver.name+' · '+modeName(result.mode)+'.');
        dismiss.disabled=false;
        dismiss.focus({preventScroll:true});
      }
    }catch(error){
      if(!active()){close();return;}
      const code=String(error?.code||'').split('/').pop();
      if(change && ['invalid-argument','failed-precondition'].includes(code)){
        edit();
        report(error.message || 'Revisá los datos fiscales y la configuración de ARCA.',true);
      }else{
        form.hidden=review.hidden=true;
        proposal=saved=null;
        const reason=['not-found','unimplemented'].includes(code)?'Esta configuración todavía no está disponible.':
          ['permission-denied','unauthenticated'].includes(code)?'Se necesita una sesión de administrador activa.':
          code==='aborted'?'La modalidad cambió en otro dispositivo. Volvé a consultarla.':
          change?'No se pudo confirmar el cambio. Volvé a consultar antes de intentarlo de nuevo.':
          'No se pudo consultar la modalidad. Revisá tu conexión.';
        report(reason,true);
        retry.hidden=false;
      }
      status.scrollIntoView({block:'nearest'});
    }finally{
      busy=false;
      save.disabled=back.disabled=dismiss.disabled=false;
    }
  }
  form.onchange=switchMode;
  form.onsubmit=event=>{
    event.preventDefault();
    if(!active()||busy||!saved||form.hidden)return;
    const values=Object.fromEntries(['mode','cuit','name','address','vatCondition'].map(key=>[key,field(key).value]));
    try{proposal=billingChange(driver.uid,saved.version,values);}
    catch(error){report(error.message,true);status.scrollIntoView({block:'nearest'});return;}
    if(Object.keys(proposal).every(k=>k==='action'||proposal[k]===saved[k])){
      report('Ya está configurado de esa manera.');
      status.scrollIntoView({block:'nearest'});
      return;
    }
    const rental=proposal.mode==='rental';
    review.querySelector('h3').textContent=modeName(proposal.mode);
    const [who,effect]=review.querySelectorAll('p');
    who.textContent=rental?[proposal.name,'CUIT '+formatCuit(proposal.cuit),proposal.address,vatOptions.get(proposal.vatCondition)].join(' · '):
      'EXPLORA volverá a facturar cada viaje con su origen y destino. El alquiler ya acumulado se mantiene.';
    effect.textContent=rental?
      'Confirmá solo si hay un alquiler real y el chofer realiza los viajes por cuenta propia. '+rentalTerms:
      'Los próximos servicios requerirán las direcciones de salida y llegada.';
    form.hidden=true;
    review.hidden=false;
    report('');
    dialog.scrollTop=0;
    back.focus({preventScroll:true});
  };
  dismiss.onclick=close;
  dialog.oncancel=e=>{if(dismiss.disabled)e.preventDefault();};
  dialog.onclose=close;
  retry.onclick=()=>request();
  back.onclick=()=>{if(!busy)edit();};
  save.onclick=()=>{if(proposal && !review.hidden)void request(proposal);};
  $('#billingEditorDriver').textContent=driver.name;
  mount.append(dialog);
  dialog.showModal();
  void request();
  return {current:active,close};
}
