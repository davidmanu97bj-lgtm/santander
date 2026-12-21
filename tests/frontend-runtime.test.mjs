import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, validateProject, buildHosting, HOSTING_FILES } from '../tools/project.mjs';
import os from 'node:os';

test('la entrada actual carga app.js, estilos, manifest y registra su service worker', () => {
  validateProject();
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.match(html, /<script type="module">\s*if \(isRentalPractice\)[\s\S]*?else\s*\{\s*import\("\.\/app\.js(?:\?[^"]*)?"\)/);
  assert.match(html, /href="\.\/styles\.css(?:\?[^\"]*)?"/);
  assert.match(html, /rel="manifest" href="\.\/manifest\.json(?:\?[^\"]*)?"/);
  const practice = fs.readFileSync(path.join(ROOT, 'driver-rental-entry.js'), 'utf8');
  const release = html.match(/href="\.\/driver-remittance\.css\?v=([\w-]+)"/)?.[1];
  assert.ok(release, 'La rendición necesita una versión para actualizar la copia sin conexión');
  const worker = './service-worker.js?v=' + release;
  assert.ok(app.includes('serviceWorker.register("' + worker + '")'));
  assert.ok(practice.includes("serviceWorker?.register('" + worker + "')"));
});

test('el chofer de alquiler entra por la app sin ejecutar el login ni la sesión real', async () => {
  const html=fs.readFileSync(path.join(ROOT,'index.html'),'utf8');
  const scripts=[...html.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)]
    .map(match=>match[1]).filter(code=>code.includes('isRentalPractice'));
  assert.equal(scripts.length,2);
  for(const trial of ['alquiler','alquiler&perfil=david','administracion','']){
    const modules=[];
    const manifest={},title={};
    const document={querySelector:s=>s.startsWith('link') ? manifest : title};
    const run=new Function('location','URLSearchParams','document','load',
      'return (async()=>{'+scripts.join('\n').replaceAll('import(','load(')+'})();');
    await run({search:trial?'?prueba='+trial:''},URLSearchParams,document,url=>{
      modules.push(url.split('?')[0]);
      return {openRentalPractice(){modules.push('prueba');},openAdminPractice(){modules.push('admin');}};
    });
    if (trial==='alquiler&perfil=david') {
      assert.equal(manifest.href,'./manifest-prueba.json?v=20261213-chofer-real');
      const shortcut=JSON.parse(fs.readFileSync(path.join(ROOT,'manifest-prueba.json'),'utf8'));
      assert.equal(shortcut.start_url,'./index.html?prueba='+trial);
      assert.notEqual(shortcut.id,JSON.parse(fs.readFileSync(path.join(ROOT,'manifest.json'),'utf8')).id);
      assert.equal(title.content,'EXPLORA Local');
      assert.equal(shortcut.short_name,title.content);
      assert.match(html,/Práctica local · Sin avisos/);
    } else assert.equal(manifest.href,undefined);
    assert.deepEqual(modules,trial==='administracion'?['./admin-cashbox-practice.js','admin']:
      trial?['./driver-rental-entry.js','prueba']:['./auth-session.js','./login-entry.js','./app.js']);
  }
});

function shell() {
  const scope = 'https://demo.invalid/santander/';
  const listeners = {};
  const files = new Map(), removed = [], requests = [];
  const state = {online:true, claimed:false, skipped:false, fail:''};
  const self = {
    navigator:{onLine:true}, registration:{scope},
    addEventListener:(event, callback) => { listeners[event] = callback; },
    skipWaiting:() => { state.skipped = true; }, clients:{claim:() => { state.claimed = true; }}
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'service-worker.js'), 'utf8'), {
    self, URL, setTimeout, clearTimeout,
    caches:{
      keys:async () => ['explora-shell:' + scope + ':old', 'explora-shell:other:old', 'another-app', state.cache],
      delete:async key => removed.push(key),
      open:async key => {
        state.cache = key;
        return {match:url => files.get(url)?.clone(), put:(url, response) => files.set(url, response)};
      }
    },
    fetch:async (request, options) => {
      const url = request.url || request;
      requests.push(url);
      if (!state.online) throw new Error('Sin conexión');
      if (!options) return new Response('nueva versión');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.mode, 'cors');
      if (state.fail && url.includes(state.fail)) return new Response('Error', {status:503});
      if (url.startsWith('https://www.gstatic.com/firebasejs/11.10.0/')) return new Response('SDK');
      assert.ok(url.startsWith(scope), url);
      const file = url.slice(scope.length).split('?')[0];
      assert.ok(HOSTING_FILES.includes(file), file);
      return new Response(fs.readFileSync(path.join(ROOT,file)));
    }
  });
  return {scope, files, removed, state, self, requests, listeners,
    run(event) {
      let pending;
      listeners[event]({waitUntil:promise => { pending = promise; }});
      return pending;
    },
    get(url, mode='cors', extras={}) {
      let response;
      listeners.fetch({request:{url, mode, method:'GET', headers:new Headers(), ...extras},
        respondWith:result => {response = result;}});
      return response;
    }
  };
}

test('una primera visita en línea alcanza para volver a abrir la caja sin red', async () => {
  const sw = shell();
  await sw.run('install');
  await sw.run('activate');
  assert.equal(sw.state.skipped, true);
  assert.equal(sw.state.claimed, true);
  assert.deepEqual(sw.removed, ['explora-shell:' + sw.scope + ':old']);
  const saved = [...sw.files.keys()];
  const unused = new Set(['service-worker.js']);
  for (const file of HOSTING_FILES.filter(item => !unused.has(item))) {
    assert.ok(saved.some(href => href.split('?')[0] === sw.scope + file), file);
    if (!/\.(?:html|m?js)$/.test(file)) continue;
    const source = fs.readFileSync(path.join(ROOT, file),'utf8');
    for (const [, specifier] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']((?:\.|https:)[^"']+)["']/g)) {
      const url = new URL(specifier, sw.scope + file).href;
      assert.ok(sw.files.has(url), file + ' → ' + url);
    }
  }
  for (const sdk of ['app','auth','firestore','functions','storage']) {
    assert.ok(sw.files.has('https://www.gstatic.com/firebasejs/11.10.0/firebase-' + sdk + '.js'));
  }
  const fresh = await sw.get(sw.scope, 'navigate');
  assert.equal(await fresh.text(), 'nueva versión');
  sw.state.online = false;
  assert.match(await (await sw.get(sw.scope + '?iphone=1', 'navigate')).text(), /id="loginScreen"/);
  sw.self.navigator.onLine = false;
  const firstCount = sw.requests.length;
  for (const url of saved) {
    const response = await sw.get(url, url.endsWith('/index.html') ? 'navigate' : 'cors');
    assert.ok(response?.ok, url);
  }
  assert.equal(sw.requests.length, firstCount);
});

test('el worker no intercepta APIs, escrituras, credenciales ni recursos ajenos', async () => {
  const sw = shell();
  for (const url of ['https://firestore.googleapis.com/Data','https://identitytoolkit.googleapis.com/login',
    'https://example.invalid/santander/app.js', sw.scope + 'app.js?token=private',
    sw.scope + 'api',sw.scope + 'documents/receipt.pdf']) {
    assert.equal(sw.get(url),undefined);
  }
  assert.equal(sw.get(sw.scope + 'app.js','cors',{method:'POST'}),undefined);
  assert.equal(sw.get(sw.scope + 'app.js','cors',{headers:new Headers({Authorization:'Bearer test'})}),undefined);
  assert.equal(sw.get('https://demo.invalid/another/', 'navigate'),undefined);
  assert.equal(sw.requests.length,0);
});

test('una instalación incompleta no activa el worker ni borra el respaldo anterior', async () => {
  const sw = shell();
  sw.state.fail = 'firebase-auth.js';
  await assert.rejects(sw.run('install'), /Recurso estático no disponible/);
  assert.equal(sw.state.skipped,false);
  assert.equal(sw.state.claimed,false);
  assert.deepEqual(sw.removed,[]);
});

test('el paquete de Hosting contiene solo recursos publicados, limpia sobrantes y detecta recursos faltantes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'explora-hosting-test-'));
  try {
    for (const file of [...HOSTING_FILES, 'firebase.json', 'firestore.rules', 'storage.rules',
      'functions/index.js', 'functions/package.json', 'functions/package-lock.json']) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(ROOT, file), target);
    }
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist/old.js'), 'old');
    const sha = 'a'.repeat(40);
    const output = buildHosting(root, sha);
    assert.equal(fs.existsSync(path.join(output, 'old.js')), false);
    assert.deepEqual(fs.readdirSync(path.join(output, 'functions')).sort(), ['expense-policy.js', 'monthly-expense-policy.mjs', 'period-policy.js', 'rental-destination-policy.mjs', 'tourism-catalog.mjs', 'uber-weekly-policy.js']);
    assert.equal(fs.existsSync(path.join(output, 'functions/index.js')), false);
    const release = JSON.parse(fs.readFileSync(path.join(output, 'release.json')));
    assert.equal(release.commit, sha);
    assert.deepEqual(Object.keys(release.files).sort(), [...HOSTING_FILES].sort());
    for (const file of HOSTING_FILES) assert.deepEqual(fs.readFileSync(path.join(output, file)), fs.readFileSync(path.join(ROOT, file)));
    fs.appendFileSync(path.join(root, 'index.html'), '<script src="./missing.js"></script>');
    assert.throws(() => validateProject(root), /Recurso fuera del paquete/);
    fs.copyFileSync(path.join(ROOT, 'index.html'), path.join(root, 'index.html'));
    fs.unlinkSync(path.join(root, 'app.js'));
    assert.throws(() => validateProject(root), /app.js/);
  } finally {
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('explora-hosting-test-'))
      fs.rmSync(root, { recursive: true, force: true });
  }
});
test('una alerta no expone información bancaria y abre el cierre correcto en EXPLORA',async()=>{
  const sw=shell();
  const cycleId='d1b67e5f-3914-4095-a4f5-76d012156789';
  let display,launch,wait;
  const waitUntil=promise=>{wait=promise;};
  sw.self.registration.showNotification=async(title,options)=>{display={title,options};};
  sw.listeners.push({data:{json:()=>({cycleId,amount:12345,driverName:'Privado'})},waitUntil});
  await wait;
  assert.match(display.title,/Caja cerrada/);
  assert.doesNotMatch(JSON.stringify(display),/Privado|12345,/);
  sw.self.clients.matchAll=async()=>[];
  sw.self.clients.openWindow=async url=>{launch=url;};
  sw.listeners.notificationclick({notification:{close(){},data:display.options.data},waitUntil});
  await wait;
  assert.equal(launch,sw.scope+'index.html#cierre='+cycleId);
});

test('el aviso grupal abre el chat en la app real, sin pasar su texto a otras ventanas',async()=>{
  const sw=shell(),actions=[],notices=[];
  const id='ee5b4073-51db-40b1-bd30-d5369f0aa9be';
  const client={url:sw.scope,focus:async()=>actions.push('focus'),postMessage:data=>actions.push({...data})};
  const demo={...client,url:sw.scope+'?prueba=alquiler',postMessage:()=>actions.push('demo')};
  sw.self.registration.showNotification=async(title,options)=>notices.push({title,...options});
  sw.self.clients.matchAll=async()=>[demo,client];
  sw.self.clients.openWindow=async url=>actions.push(url);
  const push=data=>new Promise((resolve,reject)=>sw.listeners.push({
    data:{json:()=>data},waitUntil:task=>task.then(resolve,reject)
  }));
  const click=notice=>new Promise((resolve,reject)=>sw.listeners.notificationclick({
    notification:{...notice,close(){}},waitUntil:task=>task.then(resolve,reject)
  }));
  await push({kind:'announcement',messageId:id,text:'Cambio de horario',cycleId:id});
  assert.equal(notices[0].title,'EXPLORA · Administración');
  assert.equal(notices[0].body,'Cambio de horario');
  assert.equal(notices[0].tag,'aviso-'+id);
  assert.deepEqual(actions,[{type:'new-notice',messageId:id}]);
  await click(notices[0]);
  assert.deepEqual(actions.slice(1),['focus',{type:'open-notice',messageId:id}]);
  sw.self.clients.matchAll=async()=>[demo];
  await click(notices[0]);
  assert.equal(actions.at(-1),sw.scope+'index.html#avisos='+id);
  await push({kind:'announcement',messageId:'https://bad.invalid/',text:'Datos'});
  await click(notices[1]);
  assert.equal(actions.at(-1),sw.scope+'index.html#avisos');
  assert.doesNotMatch(notices[1].body,/Datos|cierre/);
});

test('servicios y gastos muestran montos con signo, no se pisan y no abren una rendición',async()=>{
  const sw=shell(),notices=[],actions=[];
  const first='A'.repeat(43),second='B'.repeat(43);
  sw.self.registration.showNotification=async(title,options)=>{notices.push({title,...options});};
  const push=data=>new Promise((resolve,reject)=>sw.listeners.push({
    data:{json:()=>({...data,cycleId:'5b54431b-c616-455d-a290-e2a081a85d67',proof:'privado.pdf'})},
    waitUntil:p=>p.then(resolve,reject)
  }));
  const service={kind:'service',notificationId:first,driverName:'Gisela',amount:25000,detail:''};
  await push(service);
  await push({...service,notificationId:second});
  await push(service);
  await push({...service,kind:'expense',amount:10000,detail:'Nafta'});
  assert.equal(notices[0].title,'Nuevo servicio · Gisela');
  assert.equal(notices[0].body,'+$25.000');
  assert.equal(notices[3].title,'Nuevo gasto · Gisela');
  assert.equal(notices[3].body,'−$10.000 · Nafta');
  assert.notEqual(notices[0].tag,notices[1].tag);
  assert.notEqual(notices[0].tag,notices[3].tag);
  assert.equal(notices[0].tag,notices[2].tag);
  assert.doesNotMatch(JSON.stringify(notices),/privado|5b54431b/);
  const click=notice=>new Promise((resolve,reject)=>sw.listeners.notificationclick({
    notification:{...notice,close(){}},waitUntil:p=>p.then(resolve,reject)
  }));
  sw.self.clients.openWindow=async url=>actions.push(url);
  sw.self.clients.matchAll=async()=>[{url:sw.scope+'?prueba=administracion',focus:()=>actions.push('prueba')}];
  await click(notices[0]);
  sw.self.clients.matchAll=async()=>[{url:sw.scope,focus:()=>actions.push('panel'),postMessage:()=>actions.push('cierre')}];
  await click(notices[3]);
  assert.deepEqual(actions,[sw.scope+'index.html','panel']);
  await push({...service,amount:-12,driverName:'nombre@privado.com'});
  assert.equal(notices.at(-1).title,'Nuevo servicio');
  assert.doesNotMatch(notices.at(-1).body,/cierre|privado|12/);
});

test('el aviso indica el chofer y el total rendido sin incluir datos de los comprobantes',async()=>{
  const sw=shell(),cycleId='d1b67e5f-3914-4095-a4f5-76d012156789';
  let notice,wait;
  sw.self.registration.showNotification=async(title,options)=>{notice={title,options};};
  for(const [driverName,remitted,expected] of [
    ['Gisella',150000,'Gisella cerró su caja +$150.000'],
    ['Javier',200000,'Javier cerró su caja +$200.000'],
    ['Javier',1500.25,'Javier cerró su caja +$1.500,25'],
    ['Gisella',0,'Gisella cerró su caja $0'],
    ['Gisella',null,'EXPLORA · Caja cerrada']
  ]){
    sw.listeners.push({data:{json:()=>({cycleId,driverName,remitted,receipt:'datos privados'})},waitUntil:p=>{wait=p;}});
    await wait;
    assert.equal(notice.title,expected);
    assert.equal(notice.options.data.id,cycleId);
    assert.doesNotMatch(JSON.stringify(notice),/datos privados/);
  }
});

test('el cierre y sus correcciones indican los medios usados sin exponer los comprobantes',async()=>{
  const sw=shell(),cycleId='d1b67e5f-3914-4095-a4f5-76d012156789';
  let notice,wait;
  sw.self.registration.showNotification=async(title,options)=>{notice={title,options};};
  for (const [depositCents,transferCents,corrected,detail] of [
    [5000000,15000000,false,'Depósito Santander $50.000 · Alias $150.000'],
    [5000000,15000000,true,'Total $200.000 · Depósito Santander $50.000 · Alias $150.000'],
    [0,20000000,false,'Alias $200.000'],
    [20000000,0,false,'Depósito Santander $200.000'],
    [5000001,14999999,false,'Depósito Santander $50.000,01 · Alias $149.999,99'],
    [undefined,undefined,true,'Total $200.000'],
    [0,15000000,false,''],[-1,20000001,false,''],['privado',0,false,'']
  ]) {
    const payload={cycleId,driverName:'Gisella',remitted:200000,depositCents,transferCents,corrected,proof:'privado.pdf'};
    sw.listeners.push({data:{json:()=>payload},waitUntil:p=>{wait=p;}});
    await wait;
    assert.equal(notice.title,corrected?'Gisella corrigió sus comprobantes':'Gisella cerró su caja +$200.000');
    assert.equal(notice.options.body,detail ? detail+'\nTocá para revisar los comprobantes.' :
      'Tocá para revisar el cierre y los comprobantes.');
    assert.deepEqual(structuredClone(notice.options.data),{id:cycleId});
    assert.doesNotMatch(JSON.stringify(notice),/privado/);
  }
});

test('el aviso real ignora la prueba de alquiler y abre la administración',async()=>{
  const sw=shell();
  const id='5b54431b-c616-455d-a290-e2a081a85d67';
  const events=[];
  const trial={url:sw.scope+'?prueba=alquiler',focus:()=>events.push('prueba'),postMessage:()=>events.push('filtrado')};
  const live={url:sw.scope+'index.html?v=actual',focus:()=>events.push('real'),postMessage:m=>events.push(structuredClone(m))};
  sw.self.clients.openWindow=async url=>events.push(url);
  const click=clients=>new Promise((resolve,reject)=>{
    sw.self.clients.matchAll=async()=>clients;
    sw.listeners.notificationclick({notification:{close(){},data:{id}},waitUntil:p=>p.then(resolve,reject)});
  });
  await click([trial,live]);
  assert.deepEqual(events,['real',{type:'open-closure',id}]);
  events.length=0;
  await click([trial]);
  assert.deepEqual(events,[sw.scope+'index.html#cierre='+id]);
  events.length=0;
  const suspended={...live,focus:async()=>{throw new Error('Ventana descartada');}};
  const other={...live,url:sw.scope+'otro.html'};
  await click([{...live,url:''},other,{...live,frameType:'nested'},suspended,live]);
  assert.deepEqual(events,['real',{type:'open-closure',id}]);
  events.length=0;
  await click([suspended,trial]);
  assert.deepEqual(events,[sw.scope+'index.html#cierre='+id]);
});
