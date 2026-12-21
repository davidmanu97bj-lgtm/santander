import {readyForAlerts} from './closure-alerts.js?v=20261221-permisos';

const $ = id=>document.getElementById(id);
const dateFormat = new Intl.DateTimeFormat('es-AR',{
  timeZone:'America/Argentina/Buenos_Aires',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'
});
const validId = value => typeof value==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const read = key=>{try{return localStorage.getItem(key);}catch{return null;}};
function save(key,value) {
  try { if(value) localStorage.setItem(key,value); else localStorage.removeItem(key); } catch {}
}
const permitted = ()=>window.Notification?.permission==='granted';

// Capture the pointer on the thumb. A tap on the track or an interrupted
// drag cannot request permission. Keep the permission call in the user gesture.
export function bindNoticeSlider(track,thumb,activate,signal) {
  let drag,progress=0;
  function move(value) {
    progress=Math.max(0,Math.min(value,1));
    track.style.setProperty('--slide',String(progress));
    track.setAttribute('aria-valuenow',String(Math.round(progress*100)));
  }
  function reset() {
    drag=null;
    track.classList.remove('dragging');
    move(0);
  }
  function finish() {
    const complete=progress>=.88;
    reset();
    if (complete && track.getAttribute('aria-disabled')!=='true') activate();
  }
  thumb.addEventListener('pointerdown',event=>{
    if (drag || event.button!==0 || !event.isPrimary || track.getAttribute('aria-disabled')==='true') return;
    const width=track.clientWidth-thumb.offsetWidth-12;
    if (width<=0) return;
    drag={id:event.pointerId,x:event.clientX,width};
    thumb.setPointerCapture(drag.id);
    track.classList.add('dragging');
    track.style.setProperty('--travel',width+'px');
    move(0);
  },{signal});
  thumb.addEventListener('pointermove',event=>{
    if (drag?.id===event.pointerId) move((event.clientX-drag.x)/drag.width);
  },{signal});
  thumb.addEventListener('pointerup',event=>{
    if (drag?.id!==event.pointerId) return;
    move((event.clientX-drag.x)/drag.width);
    finish();
  },{signal});
  for (const type of ['pointercancel','lostpointercapture']) {
    thumb.addEventListener(type,event=>{if (drag?.id===event.pointerId) reset();},{signal});
  }
  track.addEventListener('keydown',event=>{
    if (!['ArrowRight','ArrowLeft','Home','End'].includes(event.key) || drag) return;
    event.preventDefault();
    if (track.getAttribute('aria-disabled')==='true') return;
    move(event.key==='Home'?0:event.key==='End'?1:progress+(event.key==='ArrowRight' ? .25 : -.25));
    if (progress>=1) finish();
  },{signal});
  track.addEventListener('blur',reset,{signal});
  return reset;
}

function driverGate({uid,call,current,signal,unlocked}) {
  const gate=$('noticeGate'),track=$('gateTrack'),app=$('app');
  const apple=/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
  const android=/Android/i.test(navigator.userAgent);
  const installed=navigator.standalone===true || matchMedia('(display-mode: standalone)').matches ||
    matchMedia('(display-mode: fullscreen)').matches;
  const install=apple && !installed;
  const steps=$('gateSteps'),back=$('gateReturn');
  const supported=!!(window.isSecureContext && window.Notification && navigator.serviceWorker && window.PushManager);
  const deviceKey='explora:notice-device:v1';
  let busy=false,leaving=false,locked=true,registration,sub,keyPromise,verified=false,revision=0;
  const live=()=>current() && !leaving;
  const reset=bindNoticeSlider(track,$('gateThumb'),activate,signal);

  function show(title,detail,label='Deslizá para verificar',disabled=false,instructions=[],note='') {
    if (!live()) return;
    locked=true;
    app.inert=true;
    $('gateTitle').textContent=title;
    $('gateDetail').textContent=detail;
    steps.hidden=!instructions.length;
    steps.replaceChildren(...instructions.map(([name,hint])=>{
      const item=document.createElement('li'),heading=document.createElement('strong'),info=document.createElement('span');
      heading.textContent=name;
      info.textContent=hint;
      item.append(heading,info);
      return item;
    }));
    back.hidden=!note;
    back.textContent=note;
    gate.classList.toggle('gate-help',!!instructions.length);
    track.setAttribute('aria-describedby',instructions.length?'gateSteps gateReturn':'gateDetail');
    $('gateLabel').textContent=label;
    track.setAttribute('aria-label',label);
    track.setAttribute('aria-disabled',String(disabled));
    if (disabled) reset();
    if (!gate.open) {
      if (gate.showModal) gate.showModal();
      else gate.setAttribute('open','');
    }
  }
  // Web apps can open the permission prompt directly, but they cannot deep-link
  // to a denied site's system settings. Keep the correct route visible on return.
  function guide(expand=false,checked=false) {
    if (install) {
      if (!expand && steps.hidden) return show('Agregá EXPLORA a inicio',
        'En Safari, tocá Compartir y «Agregar a inicio». Para recibir avisos, abrí EXPLORA desde su ícono.',
        'Deslizá para ver cómo');
      return show('Instalá EXPLORA','En iPhone y iPad necesitás iOS 16.4 o posterior.',
        'Deslizá para verificar',false,[
          ['Abrí esta página en Safari','Tocá el botón Compartir.'],
          ['Elegí «Agregar a inicio»','Si aparece «Abrir como app web», dejalo activado y tocá Agregar.'],
          ['Usá el ícono de EXPLORA','Desde la pantalla de inicio, abrí la app y deslizá para dar el permiso.']
        ],checked?'Esta ventana sigue en el navegador. Abrí el ícono de EXPLORA.':'Los avisos se activan desde la app instalada.');
    }
    if (!supported) return show('Necesitás un navegador compatible',
      apple?'Actualizá iOS y abrí EXPLORA desde la pantalla de inicio.':'Abrí EXPLORA en Chrome actualizado, fuera del modo incógnito.');
    const denied=Notification.permission==='denied';
    if (denied && !expand && steps.hidden) return show('Notificaciones bloqueadas',
      'Deslizá para ver cómo habilitar los avisos de EXPLORA en '+(apple?'Ajustes.':android?'Android.':'tu navegador.'),
      'Deslizá para ver cómo');
    if (denied || expand) {
      const route=apple ? [
        ['Abrí Configuración','En el teléfono, entrá en Notificaciones.'],
        ['Buscá EXPLORA','Tocá el nombre de la app en la lista.'],
        ['Permití los avisos','Activá «Permitir notificaciones».']
      ] : android && installed ? [
        ['Buscá el ícono de EXPLORA','Mantenelo presionado y tocá Información de la app ⓘ.'],
        ['Entrá en Notificaciones','Activá «Permitir notificaciones».'],
        ['Si sigue bloqueado','Abrí EXPLORA en Chrome. En Controles del sitio → Permisos → Notificaciones, elegí Permitir.']
      ] : [
        ['Abrí los controles del sitio',android?'En Chrome, tocá ⋮ y luego Controles del sitio o el ícono junto a la dirección.':'Tocá el ícono a la izquierda de la dirección de EXPLORA.'],
        ['Entrá en Permisos','Buscá Notificaciones y elegí «Permitir».'],
        ['Revisá los avisos del navegador',android?'En Configuración → Apps → Chrome → Notificaciones, activá los avisos.':'Comprobá que el sistema permita los avisos del navegador.']
      ];
      return show(apple?'Notificaciones en iOS':android?'Notificaciones en Android':'Permisos del sitio',
        denied?'El permiso se bloqueó. Podés cambiarlo en tu dispositivo.':'Si no aparece la solicitud, revisá estos pasos.',
        denied?'Deslizá para verificar':'Deslizá para reintentar',false,route,
        checked?'El permiso sigue bloqueado. Revisá los pasos y volvé a EXPLORA.':'Al volver a EXPLORA, el permiso se verifica solo.');
    }
    show('Activá las notificaciones','Deslizá la flecha hasta el final y soltala. Cuando aparezca el aviso, tocá «Permitir».','Deslizá para activar');
  }
  function allow() {
    if (!live() || !locked || !permitted()) return;
    locked=false;
    app.inert=false;
    if (gate.open) {
      if (gate.close) gate.close();
      else gate.removeAttribute('open');
    }
    unlocked();
  }
  function getKey() {
    if (!keyPromise) keyPromise=call({action:'key'}).then(({publicKey})=>
      Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),x=>x.charCodeAt(0))
    ).catch(error=>{keyPromise=null;throw error;});
    return keyPromise;
  }
  async function setup() {
    if (!live() || busy || !permitted() || !supported || install) return;
    const attempt=++revision;
    const valid=()=>live() && attempt===revision && permitted();
    busy=true;
    if (locked) show('Comprobando avisos','Estamos vinculando este dispositivo con EXPLORA.','Un momento…',true);
    try {
      registration=await readyForAlerts(true);
      if (!valid()) return;
      sub=await registration.pushManager.getSubscription();
      if (!valid()) return;
      // Save only a local fingerprint. A cached registration can keep working
      // offline, but it can never replace the current permission or subscription.
      const fingerprint=async device=>{
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(uid+'|'+device.endpoint));
        return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
      };
      if (sub && read(deviceKey)===await fingerprint(sub) && valid()) {
        allow();
        if (navigator.onLine===false || verified) return;
      }
      if (!valid()) return;
      const create=async()=>{
        const key=await getKey();
        if (!valid()) return;
        return registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
      };
      if (!sub) sub=await create();
      if (!valid() || !sub) return;
      const add=()=>call({action:'subscribe',subscription:sub.toJSON()});
      let result;
      try { result=await add(); } catch (error) {
        if (!valid() || !error.code?.endsWith('already-exists')) throw error;
        await sub.unsubscribe();
        sub=await create();
        if (!valid() || !sub) return;
        result=await add();
      }
      if (!result?.subscribed) throw Error('Registro pendiente');
      const stamp=await fingerprint(sub);
      if (!valid()) return;
      save(deviceKey,stamp);
      verified=true;
      allow();
    } catch (error) {
      if (!valid()) return;
      if (error.code?.endsWith('permission-denied') || error.code?.endsWith('unauthenticated')) {
        save(deviceKey,null);
        show('Revisá tu cuenta','No pudimos habilitar los avisos para este chofer. Consultá con administración y volvé a intentar.');
      } else if (locked || !sub) {
        show('Falta activar los avisos',navigator.onLine===false?
          'Conectate a internet para terminar de activar este dispositivo.':
          'Verificá la conexión y los permisos de notificaciones. Después deslizá para reintentar.','Deslizá para reintentar');
      }
    } finally {
      if (attempt===revision) {
        busy=false;
        if (live() && !permitted()) guide();
      }
    }
  }
  function revoke() {
    revision++;
    busy=verified=false;
    save(deviceKey,null);
    const old=sub;
    sub=null;
    guide();
    if (old) call({action:'unsubscribe',endpoint:old.endpoint}).catch(()=>{});
  }
  let asking=false,promptVersion=0;
  async function activate() {
    if (!live() || asking || busy) return;
    if (install || !supported || Notification.permission==='denied') return guide(true,!steps.hidden);
    if (!permitted()) {
      const version=++promptVersion;
      asking=true;
      try {
        // Do not await a network call or an animation before this native request.
        const prompt=Notification.requestPermission();
        show('Elegí «Permitir»',android?'Buscá la solicitud de notificaciones en la parte superior o en el centro de la pantalla.':
          'Aceptá la solicitud de notificaciones de EXPLORA en este dispositivo.','Esperando permiso…',true);
        await prompt;
        if (version!==promptVersion || !live()) return;
        if (!permitted()) return guide(true);
      } catch {
        if (version===promptVersion && live()) guide(true);
        return;
      } finally { if(version===promptVersion) asking=false; }
    }
    await setup();
  }
  function check() {
    if (!live() || install || !supported) return;
    if (asking) {
      if (Notification.permission==='default') return;
      // The permission event may arrive before the request promise resolves.
      asking=false;
      promptVersion++;
      if (!permitted()) return guide(true);
    }
    if (!permitted()) {
      if (!locked || busy || sub) revoke();
      else guide();
    } else if (!busy) void setup();
  }
  gate.addEventListener('cancel',e=>e.preventDefault(),{signal});
  gate.addEventListener('close',()=>{if (live() && locked && !gate.open) guide();},{signal});
  for (const type of ['focus','pageshow','online']) window.addEventListener(type,check,{signal});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) check();},{signal});
  // Re-check before an action too, including browsers without PermissionStatus.
  const guard=event=>{
    if (!live() || gate.contains(event.target)) return;
    if (!locked && !permitted()) revoke();
    if (locked) {event.stopImmediatePropagation();event.preventDefault();}
  };
  for (const type of ['pointerdown','click','submit','keydown']) document.addEventListener(type,guard,{capture:true,signal});
  if (navigator.permissions?.query) {
    navigator.permissions.query({name:'notifications'}).then(status=>{
      if (live()) status.addEventListener('change',check,{signal});
    }).catch(()=>{});
  }
  let last=window.Notification?.permission;
  const interval=setInterval(()=>{
    if (!document.hidden && (last!==window.Notification?.permission || (!locked && !permitted()))) {
      last=window.Notification?.permission;
      check();
    }
  },1500);
  signal.addEventListener('abort',()=>{
    clearInterval(interval);
    app.inert=false;
    if (gate.open) gate.close?.();
    reset();
  },{once:true});
  if (install || !supported || !permitted()) guide();
  else void setup();
  if (supported && !install && Notification.permission==='default' && navigator.onLine!==false) getKey().catch(()=>{});
  return {
    accessible:()=>!locked && permitted(),
    async disconnect() {
      leaving=true;
      save(deviceKey,null);
      if (!sub) return;
      const cleanup=Promise.allSettled([call({action:'unsubscribe',endpoint:sub.endpoint}),sub.unsubscribe()]);
      await Promise.race([cleanup,new Promise(resolve=>setTimeout(resolve,1800))]);
    }
  };
}

export function mountTeamNotices({uid,admin,call,isCurrent}) {
  const controller=new AbortController(),{signal}=controller;
  const current=()=>!signal.aborted && isCurrent();
  const trigger=$(admin?'launchNotice':'driverNotices'),chat=$('noticeChat');
  const form=$('chatForm'),field=$('chatText'),send=$('chatSend'),list=$('chatMessages'),status=$('chatStatus');
  const seenKey='explora:notice-read:'+uid;
  let gate,sending=false,draft,request=0,messages=[],target='',pendingOpen=false;
  const allowed=()=>current() && (admin || gate?.accessible());
  const setStatus=text=>{status.textContent=text;};
  trigger.hidden=false;
  form.hidden=!admin;
  chat.classList.toggle('notice-admin',admin);
  $('chatTitle').textContent=admin?'Lanzar notificación':'Avisos de EXPLORA';
  $('chatAudience').textContent=admin?'Para todos los choferes activos':'Mensajes de administración';

  function render() {
    list.replaceChildren();
    if (!messages.length) {
      const empty=document.createElement('p');
      empty.textContent='Todavía no hay avisos.';
      list.append(empty);
    }
    let picked;
    for (const message of messages) {
      const bubble=document.createElement('article'),body=document.createElement('p'),time=document.createElement('time');
      body.textContent=message.text;
      body.dir='auto';
      time.dateTime=new Date(message.createdAtMs).toISOString();
      time.textContent=dateFormat.format(message.createdAtMs);
      bubble.append(body,time);
      if (target===message.id) {picked=bubble;bubble.className='notice-target';}
      list.append(bubble);
    }
    if (picked) picked.scrollIntoView({block:'nearest'});
    else list.scrollTop=list.scrollHeight;
    target='';
    if (!admin && messages.length) {
      save(seenKey,messages.at(-1).id);
      trigger.classList.remove('has-notice');
    }
  }
  async function refresh() {
    if (!allowed() || sending) return;
    const turn=++request;
    if (chat.open && !messages.length) setStatus('Buscando avisos…');
    try {
      const data=await call({action:'history'});
      if (!allowed() || turn!==request) return;
      messages=data.messages;
      if (chat.open) {render();setStatus('');}
      else if (!admin) trigger.classList.toggle('has-notice',!!messages.length && messages.at(-1).id!==read(seenKey));
    } catch {
      if (current() && turn===request && chat.open) setStatus('No pudimos actualizar el chat. Revisá tu conexión.');
    }
  }
  function open(id='') {
    if (!allowed()) {pendingOpen=true;target=id;return;}
    pendingOpen=false;
    target=id;
    if (!chat.open) chat.showModal();
    if (messages.length) {render();target=id;}
    if (!sending) void refresh();
  }
  function fromHash() {
    if (admin || !/^#avisos(?:=[a-f0-9-]{36})?$/i.test(location.hash)) return;
    const id=location.hash.split('=')[1];
    history.replaceState(null,'',location.pathname+location.search);
    open(validId(id)?id:'');
  }
  function unlocked() {
    if (pendingOpen || chat.open) open(target);
    else if (location.hash.startsWith('#avisos')) fromHash();
    else if (navigator.onLine!==false) void refresh();
  }
  trigger.addEventListener('click',()=>open(),{signal});
  $('chatClose').addEventListener('click',()=>chat.close(),{signal});
  if (!admin) {
    gate=driverGate({uid,call,current,signal,unlocked});
    window.addEventListener('hashchange',fromHash,{signal});
    window.addEventListener('online',refresh,{signal});
    navigator.serviceWorker?.addEventListener('message',event=>{
      const {type,messageId}=event.data || {};
      if (type==='open-notice') open(validId(messageId)?messageId:'');
      if (type==='new-notice') {
        if (chat.open) void refresh();
        else if (read(seenKey)!==messageId) trigger.classList.add('has-notice');
      }
    },{signal});
  } else {
    function update() {
      send.disabled=sending || !field.value.trim() || field.value.length>500;
      field.disabled=sending;
      $('chatLength').textContent=field.value.length+' / 500';
    }
    update();
    field.addEventListener('input',()=>{update();setStatus('');},{signal});
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const text=field.value.trim();
      if (!allowed() || sending || !text || field.value.length>500) return;
      if (draft?.text!==text) draft={id:crypto.randomUUID(),text};
      sending=true;request++;update();
      setStatus('Enviando a todos los choferes…');
      try {
        const result=await call({action:'publish',...draft});
        if (!allowed()) return;
        const {message,total,registered,accepted,expired}=result;
        messages=[...messages.filter(row=>row.id!==message.id),message].slice(-50);
        field.value='';draft=null;
        render();
        setStatus(expired?'El aviso ya estaba publicado.':!total?'Publicado. No hay choferes activos.':
          'Publicado en el chat. Avisos aceptados para '+accepted+' de '+total+' choferes. '+
          (registered<total?(total-registered)+' sin dispositivo registrado.':''));
      } catch {
        if (allowed()) setStatus('No se pudo confirmar el envío. Reintentá con el mismo texto para evitar duplicados.');
      } finally {sending=false;if(current()) update();}
    },{signal});
  }
  return {
    disconnect:()=>gate?.disconnect(),
    dispose(){
      controller.abort();
      if (chat.open) chat.close();
      trigger.hidden=true;
      trigger.classList.remove('has-notice');
      list.replaceChildren();
      field.value='';form.hidden=true;
      setStatus('');
    }
  };
}
