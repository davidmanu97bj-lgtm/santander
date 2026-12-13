import {createRentalPractice} from './driver-rental-practice.js?v=20261213-david-prueba';
import {mountDriverCashbox} from './driver-cashbox-ui.js?v=20261213-teclado-destino';
import {mountDriverService} from './driver-service.js?v=20261212-ltz';
import {cashboxStore} from './driver-cashbox-offline.js?v=20261212-cruze';

// Use the published driver view and its offline queue without starting a real
// sign-in, connecting Maps, reading an existing session or uploading any files.
export function openRentalPractice() {
  const profile=new URLSearchParams(location.search).get('perfil');
  const practice=createRentalPractice({profile});
  const {uid,call,name}=practice;
  const app=document.querySelector('#app');
  const main=app.querySelector('main');
  const root=main.querySelector('#driverCashbox');
  main.replaceChildren(root);
  app.replaceChildren(main);
  app.classList.add('driver-view');
  app.classList.remove('hidden');
  document.title=profile==='david' ? 'David · Prueba de alquiler' : 'EXPLORA · Prueba de alquiler';
  const logout=root.querySelector('[data-cb="logout"]');
  logout.parentElement.replaceChildren(profile==='david' ? 'Prueba de alquiler · ' : 'Alquiler · ',logout);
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
    mountPicker:()=>({select(){}}),
    sampleProof:label=>new File([label],'Comprobante de prueba',{type:'text/plain'}),
    logout:()=>location.replace('./')
  });
  const service=mountDriverService(root);
  restart.onclick=async()=>{
    if (!window.confirm('¿Reiniciar la caja de prueba en $0 y borrar sus movimientos y destinos recientes?')) return;
    active=false;
    service.dispose();
    box.clearRecentDestinations();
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
