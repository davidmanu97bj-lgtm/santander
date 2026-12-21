// Static assets only. Auth, storage, Maps, invoices, Firestore and callable
// requests always go directly to their servers, including on retries.
const SCOPE = self.registration.scope;
const HOME = new URL('index.html', SCOPE).href;
const PREFIX = 'explora-shell:' + SCOPE + ':';
const CACHE = PREFIX + '20261221-avisos-directos';
const SDK = /^https:\/\/www\.gstatic\.com\/firebasejs\/11\.10\.0\/firebase-(app|auth|firestore|storage|functions)\.js$/;

function publicAsset(href) {
  if (SDK.test(href)) return true;
  if (!href.startsWith(SCOPE)) return false;
  const file = href.slice(SCOPE.length);
  // Only version tags can be part of a cache key. No signed download links.
  return /^(?:[\w-]+\.(?:js|css)|functions\/(?:[\w-]+-policy|tourism-catalog)\.m?js|manifest(?:-prueba)?\.json|icon-\d+\.png|assets\/[\w.-]+\.(?:svg|png|webp))(?:\?v=[\w.-]+)?$/.test(file);
}

function references(url, source) {
  const links = new Set();
  const add = path => {
    const target = new URL(path, url).href;
    if (publicAsset(target)) links.add(target);
  };
  if (url === HOME) {
    for (const match of source.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) add(match[1]);
  }
  if (url === HOME || /\.m?js(?:\?|$)/.test(url)) {
    // Includes lazy imports, even if the driver hasn't opened that screen.
    for (const match of source.matchAll(/\b(?:from\s*|import\s*\(?\s*)["']((?:\.\.?\/|https:\/\/)[^"']+)["']/g)) add(match[1]);
  } else if (/\.css(?:\?|$)/.test(url)) {
    for (const match of source.matchAll(/url\(\s*["']?(\.[^\s"')]+)["']?\s*\)/g)) add(match[1]);
  } else if (/\/manifest(?:-prueba)?\.json(?:\?|$)/.test(url)) {
    for (const icon of JSON.parse(source).icons || []) add(icon.src);
  }
  return links;
}

async function precache() {
  const seen = new Set();
  const cache = await caches.open(CACHE);
  async function save(url) {
    if (seen.has(url)) return;
    seen.add(url);
    const response = await fetch(url, {mode:'cors', credentials:'omit', cache:'no-cache', redirect:'error'});
    if (!response.ok || (url !== HOME && /text\/html/i.test(response.headers.get('content-type') || ''))) {
      throw new Error('Recurso estático no disponible: ' + url);
    }
    const links = /\.(?:html|m?js|css|json)(?:\?|$)/.test(url)
      ? references(url, await response.clone().text()) : [];
    await Promise.all([...links].map(save));
    await cache.put(url, response);
  }
  // The first online visit is not yet controlled by this worker. Capture
  // the complete dependency graph now, without waiting for a second visit.
  await save(HOME);
}

self.addEventListener('install', event => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE && key.startsWith(PREFIX))
      .map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

async function serve(request, key) {
  let saved;
  try {
    const cache = await caches.open(CACHE);
    saved = await cache.match(key, {ignoreVary:true});
  } catch (_) { /* Browsing can continue even if local storage is disabled. */ }
  if (!saved) return fetch(request);
  if (self.navigator.onLine === false || SDK.test(key)) return saved;
  // Keep releases fresh online, including modules with unchanged filenames.
  // A captive portal or an unresponsive network must not block reopening.
  let timer;
  try {
    const fresh = await Promise.race([
      fetch(request),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 1800); })
    ]);
    if (!fresh?.ok || fresh.redirected) return saved;
    if (key !== HOME && /text\/html/i.test(fresh.headers.get('content-type') || '')) return saved;
    return fresh;
  } catch (_) {
    return saved;
  } finally { clearTimeout(timer); }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('authorization') || request.headers.has('range')) return;
  const url = new URL(request.url);
  const path = url.origin + url.pathname;
  if (request.mode === 'navigate' && (path === SCOPE || path === HOME)) {
    event.respondWith(serve(request, HOME));
  } else if (publicAsset(url.href)) {
    event.respondWith(serve(request, url.href));
  }
});

const closureId = id => typeof id==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ? id : '';
const pesos = new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});
function closureBody({depositCents,transferCents,remitted,corrected}) {
  if (remitted===0) return 'Sin saldo para rendir. Tocá para ver el cierre.';
  const amounts=[];
  if (corrected===true) amounts.push('Total $'+pesos.format(remitted));
  if ([depositCents,transferCents].every(c=>Number.isSafeInteger(c) && c>=0) &&
      Number.isSafeInteger(depositCents+transferCents) && (depositCents+transferCents)/100===remitted) {
    if (depositCents) amounts.push('Depósito Santander $'+pesos.format(depositCents/100));
    if (transferCents) amounts.push('Alias $'+pesos.format(transferCents/100));
  }
  return amounts.length ? amounts.join(' · ')+'\nTocá para revisar los comprobantes.' :
    'Tocá para revisar el cierre y los comprobantes.';
}

function movementAlert(payload) {
  const {kind,notificationId,amount,detail,driverName}=payload;
  const service=kind==='service';
  const title=service?'Nuevo servicio':'Nuevo gasto';
  const validId=typeof notificationId==='string' && /^[a-zA-Z0-9_-]{43}$/.test(notificationId);
  const validName=typeof driverName==='string' && /^\p{L}[\p{L}\p{M}'-]{0,27}$/u.test(driverName);
  const validAmount=Number.isFinite(amount) && amount>0 && Number.isSafeInteger(Math.round(amount*100));
  const detailed=validId && validName && validAmount;
  const label=typeof detail==='string' && /^[\p{L}\p{M}\d ()/.-]{1,48}$/u.test(detail) ? detail.trim() : '';
  // Do not reuse the cycle as the tag or link a movement to a closure.
  return self.registration.showNotification(detailed ? title+' · '+driverName : title,{
    body:detailed ? (service?'+$':'−$')+pesos.format(amount)+(label?' · '+label:'') : 'Abrí EXPLORA para ver el movimiento.',
    icon:new URL('icon-192.png',SCOPE).href,
    tag:validId?kind+'-'+notificationId:undefined
  });
}

self.addEventListener('push', event => {
  let payload;
  try { payload=event.data.json(); } catch { /* Always display a visible alert. */ }
  if (payload?.kind==='announcement') {
    const messageId=closureId(payload.messageId);
    const body=messageId && typeof payload.text==='string' && payload.text.trim()
      ? payload.text.trim().slice(0,500) : 'Abrí el chat para leer el aviso.';
    event.waitUntil(Promise.all([
      self.registration.showNotification('EXPLORA · Administración',{
        body,icon:new URL('icon-192.png',SCOPE).href,tag:messageId?'aviso-'+messageId:undefined,
        data:{kind:'announcement',messageId}
      }),
      self.clients.matchAll({type:'window'}).then(windows=>{
        for (const client of windows.filter(isRealApp)) client.postMessage({type:'new-notice',messageId});
      }).catch(()=>{})
    ]));
    return;
  }
  if (payload?.kind==='service' || payload?.kind==='expense') {
    event.waitUntil(movementAlert(payload));
    return;
  }
  // Older deliveries have just a cycle id and must still open that closure.
  const {cycleId,driverName,remitted}=payload || {};
  const id=closureId(cycleId);
  const name=typeof driverName==='string'?driverName.trim().split(/\s+/)[0].slice(0,32):'';
  const detailed=id && name && Number.isFinite(remitted) && remitted>=0;
  const amount=detailed ? pesos.format(remitted) : '';
  const corrected=detailed && payload.corrected===true && remitted>0;
  const title=corrected ? name+' corrigió sus comprobantes' :
    detailed ? name+' cerró su caja '+(remitted>0?'+$':'$')+amount : 'EXPLORA · Caja cerrada';
  event.waitUntil(self.registration.showNotification(title,{
    body:closureBody(detailed ? payload : {}),
    icon:new URL('icon-192.png',SCOPE).href,tag:id?'cierre-'+id:undefined,data:{id}
  }));
});
function isRealApp(client) {
  if (client.frameType==='nested' || !client.url?.startsWith(SCOPE)) return false;
  const url=new URL(client.url);
  return [HOME,SCOPE].includes(url.origin+url.pathname) && !url.searchParams.has('prueba');
}
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const id=closureId(event.notification.data?.id);
  const notice=event.notification.data?.kind==='announcement';
  const messageId=notice ? closureId(event.notification.data.messageId) : '';
  event.waitUntil((async()=>{
    const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true}).catch(()=>[]);
    // A practice tab uses the same URL path, but has no admin listener.
    // Never forward a real closure ID to it or interrupt its test session.
    const apps=clients.filter(isRealApp);
    for (const app of apps) {
      try {
        await app.focus();
        if (notice) app.postMessage({type:'open-notice',messageId});
        else if (id) app.postMessage({type:'open-closure',id});
        return;
      } catch { /* iOS may have discarded the suspended window. */ }
    }
    if (notice) return self.clients.openWindow(HOME+'#avisos'+(messageId?'='+messageId:''));
    return self.clients.openWindow(id ? HOME+'#cierre='+id : HOME);
  })());
});
