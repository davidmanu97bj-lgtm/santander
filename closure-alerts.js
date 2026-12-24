const dates=new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});

// serviceWorker.ready can still point to the previous, closure-only worker.
// Wait only in the bell, never during sign-in or dashboard loading.
function readyForAlerts(mobile,workerURL) {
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
      if(!mobile || (worker && worker.scriptURL===workerURL && worker.state==='activated')){
        clearTimeout(timeout);
        resolve(registration);
      } else {
        timer=setTimeout(()=>check(registration),250);
      }
    };
    navigator.serviceWorker.ready.then(check,error=>{clearTimeout(timeout);reject(error);});
  });
}

export function createClosureAlerts({root,call,open,active,workerURL}) {
  root.innerHTML='<div class="ca-line"><b>Avisos de caja</b><button type="button" hidden disabled>Activar avisos</button></div><small role="status"></small><button type="button" class="ca-test" hidden>Probar aviso</button><button type="button" class="ca-last" hidden></button>';
  root.hidden=false;
  const button=root.querySelector('button'),last=root.querySelector('.ca-last'),note=root.querySelector('small');
  const testButton=root.querySelector('.ca-test');
  const installed=window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const iphone=/\biPhone\b/i.test(navigator.userAgent);
  const phoneHint='Los avisos de servicios y gastos se envían solo al iPhone del titular.';
  const events='nuevos servicios y gastos';
  const settings='En Ajustes → Notificaciones → EXPLORA, activá Permitir notificaciones. Después volvé a abrir la app.';
  const registrationError=error=>error?.code?.endsWith('already-exists')
    ?'Hay un registro anterior. Para recibir avisos solo acá, tocá Usar este iPhone y confirmá el cambio.'
    :'No se pudo actualizar el aviso. Verificá la conexión y el permiso de notificaciones.';
  let subscription,registration,transfer,stopped=false,rows=[],target='',busy=false;
  const current=()=>!stopped && active();
  function label() {
    testButton.hidden=!iphone || !subscription;
    testButton.disabled=busy;
    button.hidden=!iphone && !subscription;
    button.textContent=subscription?(iphone?'Desactivar avisos':'Quitar registro'):
      transfer?'Usar este iPhone':registration?'Activar avisos':'Reintentar';
    button.disabled=busy;
    button.setAttribute('aria-pressed',String(Boolean(subscription)));
  }
  async function register(sub,conflict) {
    try {
      await call({...(conflict?{action:'replace',conflict}:{action:'subscribe'}),deviceType:'mobile',subscription:sub.toJSON()});
    }catch(error){
      if(error?.code?.endsWith('already-exists') && error.details?.conflict){
        transfer={endpoint:sub.endpoint,conflict:error.details.conflict};
      }
      throw error;
    }
    if(!current())return;
    transfer=null;
    subscription=sub;
    note.textContent='Vas a recibir avisos de '+events+' solo en este iPhone.';
  }
  async function setup() {
    note.textContent=iphone?'Recibí avisos de '+events+'.':phoneHint;
    if(iphone && !installed){
      button.hidden=true;
      note.textContent='En Safari, tocá Compartir y Agregar a inicio. Abrí EXPLORA desde ese ícono para activar avisos.';
      return;
    }
    if(!navigator.serviceWorker || !window.PushManager || !window.Notification){
      button.hidden=true;
      note.textContent=iphone?'Para recibir avisos en iPhone usá iOS 16.4 o posterior y agregá EXPLORA a inicio.':phoneHint;
      return;
    }
    try {
      registration=await readyForAlerts(iphone,workerURL);
      if(!current())return;
      const previous=await registration.pushManager.getSubscription();
      if(previous && current() && !iphone){
        subscription=previous;
        note.textContent=phoneHint+' Podés quitar el registro anterior de este equipo.';
      }else if(iphone && Notification.permission==='denied'){
        note.textContent=settings;
      }else if(previous && current() && Notification.permission==='granted')await register(previous);
    }catch(error) {
      note.textContent=!iphone?phoneHint:registration?registrationError(error):
        'EXPLORA todavía no pudo actualizar los avisos. Reintentá con conexión.';
    }
    if(current())label();
  }
  button.onclick=async()=>{
    if(!current() || busy || (!iphone && !subscription))return;
    busy=true;label();
    try {
      if(!registration){
        await setup();
      }else if(subscription){
        await call({action:'unsubscribe',endpoint:subscription.endpoint});
        await subscription.unsubscribe();
        subscription=null;
        note.textContent=iphone?'Avisos desactivados en este iPhone.':phoneHint;
      }else if(transfer){
        if(Notification.permission!=='granted'){note.textContent=settings;return;}
        if(!window.confirm('¿Querés recibir avisos solo en este iPhone? El registro anterior dejará de recibirlos.'))return;
        const sub=await registration.pushManager.getSubscription();
        if(!current())return;
        if(sub?.endpoint!==transfer.endpoint){
          transfer=null;
          await setup();
        }else await register(sub,transfer.conflict);
      }else{
        const permission=await Notification.requestPermission();
        if(permission!=='granted'){
          note.textContent=settings;
          return;
        }
        const {publicKey}=await call({action:'key'});
        if(!current())return;
        const key=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0));
        const sub=await registration.pushManager.getSubscription() ||
          await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
        if(current())await register(sub);
      }
    } catch(error) {
      note.textContent=registrationError(error);
    } finally {busy=false;if(current())label();}
  };
  testButton.onclick=async()=>{
    if(!current() || busy || !iphone || !subscription)return;
    if(Notification.permission!=='granted'){
      note.textContent=settings;
      return;
    }
    busy=true;label();
    note.textContent='Enviando el aviso de prueba…';
    try {
      const {status}=await call({action:'test',endpoint:subscription.endpoint});
      if(!current())return;
      if(status==='accepted'){
        note.textContent='Apple aceptó la prueba. Si no la ves, revisá las notificaciones de EXPLORA y el modo Concentración.';
      }else if(status==='gone'){
        await subscription.unsubscribe();
        subscription=null;
        note.textContent='El registro venció. Tocá Activar avisos para renovarlo.';
      }else{
        note.textContent='No se pudo enviar la prueba. Volvé a intentarlo en un minuto.';
      }
    }catch(error){
      note.textContent=error?.code?.endsWith('resource-exhausted')
        ?'Esperá un minuto antes de repetir la prueba.'
        :'No se pudo enviar la prueba. Revisá tu conexión y volvé a intentarlo.';
    }finally{busy=false;if(current())label();}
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
