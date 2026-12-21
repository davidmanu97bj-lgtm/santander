const dates=new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const alertWorker=new URL('./service-worker.js?v=20261221-avisos-directos',import.meta.url).href;

// serviceWorker.ready can still point to the previous, closure-only worker.
// Wait only in the bell, never during sign-in or dashboard loading.
export function readyForAlerts(mobile) {
  return new Promise((resolve,reject)=>{
    let timer,expired=false;
    const timeout=setTimeout(()=>{
      expired=true;
      clearTimeout(timer);
      reject(new Error('El registro de avisos todavía no está listo.'));
    },20000);
    const check=registration=>{
      if(expired)return;
      const worker=registration.active;
      if(!mobile || (worker?.scriptURL===alertWorker && worker.state==='activated')){
        clearTimeout(timeout);
        resolve(registration);
      } else {
        timer=setTimeout(()=>check(registration),250);
      }
    };
    navigator.serviceWorker.ready.then(check,error=>{clearTimeout(timeout);reject(error);});
  });
}

export function createClosureAlerts({root,call,open,active}) {
  root.innerHTML='<div class="ca-line"><b>Avisos de caja</b><button type="button" hidden disabled>Activar avisos</button></div><small role="status"></small><button type="button" class="ca-last" hidden></button>';
  root.hidden=false;
  const button=root.querySelector('button'),last=root.querySelector('.ca-last'),note=root.querySelector('small');
  const installed=window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const apple=/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
  const mobile=apple || /Android/i.test(navigator.userAgent) || navigator.userAgentData?.mobile===true;
  const deviceType=mobile?'mobile':'desktop';
  const phoneHint='Activá los avisos desde tu teléfono.';
  const events='servicios, gastos y cierres de caja';
  let subscription,registration,stopped=false,rows=[],target='',busy=false;
  const current=()=>!stopped && active();
  function label() {
    button.hidden=!mobile && !subscription;
    button.textContent=subscription?(mobile?'Desactivar avisos':'Quitar registro'):
      registration?'Activar avisos':'Reintentar';
    button.disabled=busy;
    button.setAttribute('aria-pressed',String(Boolean(subscription)));
  }
  async function register(sub) {
    await call({action:'subscribe',deviceType,subscription:sub.toJSON()});
    if(!current())return;
    subscription=sub;
    note.textContent=mobile?'Vas a recibir avisos de '+events+' en este teléfono.':
      phoneHint+' Podés quitar el registro anterior de este equipo.';
  }
  async function setup() {
    note.textContent=mobile?'Recibí avisos de '+events+'.':phoneHint;
    if(apple && !installed){
      button.hidden=true;
      note.textContent='En Safari, tocá Compartir y Agregar a inicio. Abrí EXPLORA desde ese ícono para activar avisos.';
      return;
    }
    if(!navigator.serviceWorker || !window.PushManager || !window.Notification){
      button.hidden=true;
      if(mobile)note.textContent=apple?'Para recibir avisos en iPhone usá iOS 16.4 o posterior y agregá EXPLORA a inicio.':
        'Abrí EXPLORA en Chrome para activar los avisos.';
      return;
    }
    try {
      registration=await readyForAlerts(mobile);
      if(!current())return;
      const previous=await registration.pushManager.getSubscription();
      if(previous && current() && Notification.permission==='granted')await register(previous);
    }catch {
      note.textContent=!mobile?phoneHint:registration?'No se pudo verificar el registro. Volvé a activar los avisos.':
        'EXPLORA todavía no pudo actualizar los avisos. Reintentá con conexión.';
    }
    if(current())label();
  }
  button.onclick=async()=>{
    if(!current() || busy || (!mobile && !subscription))return;
    busy=true;label();
    try {
      if(!registration){
        await setup();
      }else if(subscription){
        await call({action:'unsubscribe',endpoint:subscription.endpoint});
        await subscription.unsubscribe();
        subscription=null;
        note.textContent=mobile?'Avisos desactivados en este teléfono.':phoneHint;
      }else{
        const permission=await Notification.requestPermission();
        if(permission!=='granted'){
          note.textContent='Para recibir avisos, permití las notificaciones de EXPLORA en Ajustes.';
          return;
        }
        const {publicKey}=await call({action:'key'});
        if(!current())return;
        const key=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0));
        const sub=await registration.pushManager.getSubscription() ||
          await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
        if(current())await register(sub);
      }
    } catch {
      note.textContent='No se pudo actualizar el aviso. Verificá la conexión y el permiso de notificaciones.';
    } finally {busy=false;if(current())label();}
  };
  function render() {
    if(!current())return;
    const picked=rows.find(row=>row.id===target||row.cycleId===target);
    // A push can arrive before Firestore. Never fall back to another driver.
    const row=target?picked:rows[0];
    if(target&&!row){
      note.textContent='Buscando el cierre…';
      note.classList.add('ca-error');
    }
    last.hidden=!row;
    if(!row)return;
    last.textContent=[row.driverName||'Chofer',dates.format(row.closedAtMs),row.remitted>0?'Ver rendición':'Caja cerrada'].join(' · ');
    last.onclick=async()=>{
      if(!current())return;
      if(!row.driverUid || !await open(row.driverUid,row.cycleId||row.id)) {
        note.classList.add('ca-error');
        note.textContent='No se pudo abrir la rendición. Buscá el chofer en Administración.';
      }else if(note.classList.contains('ca-error')){
        note.classList.remove('ca-error');
        note.textContent='';
      }
    };
    if(picked && target) {target='';last.click();}
  }
  setup();
  return {
    update(state,id) {
      if (id)target=id;
      rows=(state.cashboxClosures||[]).filter(x=>Number.isFinite(x.closedAtMs)).sort((a,b)=>b.closedAtMs-a.closedAtMs);
      render();
    },
    dispose(){stopped=true;root.hidden=true;root.replaceChildren();}
  };
}
