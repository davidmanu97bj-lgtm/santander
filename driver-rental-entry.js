import {createRentalPractice} from './driver-rental-practice.js?v=20261213-destino';
import {mountDriverCashbox} from './driver-cashbox-ui.js?v=20261213-destino';
import {mountDriverService} from './driver-service.js?v=20261212-ltz';
import {cashboxStore} from './driver-cashbox-offline.js?v=20261212-cruze';
import {searchTourismPlaces} from './tourism-catalog.js';

// The public demo has no authenticated Maps session. Use the same local
// destinations as the driver's offline search.
function practicePicker(part,view) {
  if (part!=='InternalDestination') return {select(){}};
  const {input,clear,matches,field,signal,onChange}=view;
  input.placeholder='Buscar en el catálogo';
  function hide(){
    matches.replaceChildren();
    input.setAttribute('aria-expanded','false');
  }
  function select(place){
    hide();
    input.value=place?.label || '';
    clear.hidden=!place;
  }
  function search(){
    const query=input.value.trim();
    hide();
    if (query.length<2) return;
    for (const place of searchTourismPlaces(query)) {
      const {id,country,name,city}=place;
      const label=city ? name+' · '+city : name;
      const option=document.createElement('button');
      option.type='button';
      option.setAttribute('role','option');
      option.textContent=label;
      option.onclick=()=>{
        const next={source:'catalog',id,country,label};
        select(next);
        onChange(next);
      };
      matches.append(option);
    }
    if (!matches.children.length) matches.textContent='En la prueba podés buscar «Aeropuerto», «Cataratas» o elegir Uber.';
    input.setAttribute('aria-expanded','true');
  }
  input.addEventListener('input',()=>{clear.hidden=!input.value;onChange(null);search();},{signal});
  clear.addEventListener('click',()=>{select(null);onChange(null);input.focus();},{signal});
  document.addEventListener('pointerdown',event=>{if(!field.contains(event.target))hide();},{signal});
  return {select};
}

// Use the published driver view and its offline queue without starting a real
// sign-in, connecting Maps, reading an existing session or uploading any files.
export function openRentalPractice() {
  const practice=createRentalPractice();
  const {uid,call,name}=practice;
  const app=document.querySelector('#app');
  const main=app.querySelector('main');
  const root=main.querySelector('#driverCashbox');
  main.replaceChildren(root);
  app.replaceChildren(main);
  app.classList.add('driver-view');
  app.classList.remove('hidden');
  document.title='EXPLORA · Prueba de alquiler';
  const logout=root.querySelector('[data-cb="logout"]');
  logout.parentElement.replaceChildren('Alquiler · ',logout);
  const note=document.createElement('div');
  note.className='cb-practice';
  const restart=document.createElement('button');
  restart.className='cb-text';
  restart.type='button';
  restart.textContent='Reiniciar prueba';
  note.append('Solo en este dispositivo. Sin facturas ni avisos.',restart);
  root.querySelector('.cb-history').before(note);
  root.querySelector('label[for="cbClosePin"]').textContent='PIN de prueba · 1234';
  let active=true;
  const box=mountDriverCashbox({
    root,uid,name,call,isCurrent:()=>active,
    mountPicker:practicePicker,
    sampleProof:label=>new File([label],'Comprobante de prueba',{type:'text/plain'}),
    logout:()=>location.replace('./')
  });
  const service=mountDriverService(root);
  restart.onclick=async()=>{
    if (!window.confirm('¿Volver a los importes de ejemplo y descartar los cambios de esta prueba?')) return;
    active=false;
    service.dispose();
    box.dispose();
    practice.reset();
    // Release only this practice profile's offline drafts, never an account's.
    const drafts=cashboxStore(uid);
    try {
      const pending=await drafts.read();
      if (pending) await drafts.release(uid,pending.operationId);
      await drafts.update(box=>{box.entries=[];box.snapshot=null;box.monthly=null;});
    } finally { location.reload(); }
  };
  navigator.serviceWorker?.register('./service-worker.js').catch(()=>{});
}
