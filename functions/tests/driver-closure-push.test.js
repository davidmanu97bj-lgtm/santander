'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createECDH,createDecipheriv,createHmac,createPublicKey,randomBytes,randomUUID,verify
} = require('node:crypto');
const {closureAlerts,notifyClosure,notifyProofCorrection} = require('../driver-closure-push');

const ownerUids = new Set(['owner']);
const apple = 'https://web.push.apple.com/device_test-token';
function browser(endpoint=apple) {
  const ecdh = createECDH('prime256v1');
  const ua = ecdh.generateKeys(), auth = randomBytes(16);
  const keys = {p256dh:ua.toString('base64url'),auth:auth.toString('base64url')};
  return {ecdh,ua,auth,subscription:{endpoint,keys,expirationTime:null}};
}
function memory() {
  const data = new Map();
  const collection = path => ({
    doc(id) {
      const ref = {id,path:path+'/'+id,collection:name=>collection(ref.path+'/'+name),get:async()=>{
        const value = data.get(ref.path);
        return {id,ref,exists:!!value,data:()=>structuredClone(value)};
      }};
      return ref;
    },
    async get() {
      const ids = [...data.keys()].filter(k=>k.startsWith(path+'/')).map(k=>k.slice(path.length+1)).filter(k=>!k.includes('/'));
      return {docs:await Promise.all(ids.map(id=>this.doc(id).get()))};
    },
    where(field,op,value) {
      assert.equal(op,'==');
      return {select:(...keys)=>({get:async()=>{
        const {docs}=await this.get();
        return {docs:docs.filter(doc=>doc.data()[field]===value).map(doc=>({
          data:()=>Object.fromEntries(keys.map(key=>[key,doc.data()[key]]))
        }))};
      }})};
    }
  });
  let queue = Promise.resolve();
  function runTransaction(handler) {
    const result = queue.then(()=>handler({
      get:ref=>ref.get(),
      create:(ref,d)=>{assert.ok(!data.has(ref.path));data.set(ref.path,structuredClone(d));},
      set:(ref,d)=>data.set(ref.path,structuredClone(d)),
      delete:ref=>data.delete(ref.path)
    }));
    queue = result.catch(()=>{});
    return result;
  }
  const db = {collection,runTransaction};
  const call = (data,uid='owner',assertAdmin=async()=>uid) =>
    closureAlerts({db,ownerUids,request:{auth:{uid},data},assertAdmin});
  const add = dev=>call({action:'subscribe',subscription:dev.subscription});
  const key = ()=>call({action:'key'});
  const close = (cycleId=randomUUID(),overrides={},owners=ownerUids)=>{
    const source = {cycleId,status:'closed',closedAtMs:Date.now(),driverName:'Privado',revenue:5000,...overrides};
    const event = {params:{cycleId},data:{data:()=>source}};
    return notifyClosure({db,event,ownerUids:owners});
  };
  const correct=(before,after,current=after)=>{
    const cycleId=after.cycleId;
    data.set('driver_cashbox_closures/'+cycleId,current);
    const event={params:{cycleId},data:{before:{data:()=>before},after:{data:()=>after}}};
    return notifyProofCorrection({db,event,ownerUids});
  };
  return {data,call,add,key,close,correct};
}

// Independent RFC 8291 receiver using the HMAC steps, not the sender's HKDF.
function decrypt({ecdh,ua,auth},body) {
  assert.ok(body.length < 4096);
  const salt = body.subarray(0,16),pub = body.subarray(21,86);
  assert.equal(body.readUInt32BE(16),4096);
  assert.equal(body[20],65);
  const mac = (key,...parts)=>createHmac('sha256',key).update(Buffer.concat(parts)).digest();
  const one = Buffer.from([1]);
  const prkKey = mac(auth,ecdh.computeSecret(pub));
  const ikm = mac(prkKey,Buffer.from('WebPush: info\0'),ua,pub,one);
  const prk = mac(salt,ikm);
  const key = mac(prk,Buffer.from('Content-Encoding: aes128gcm\0'),one).subarray(0,16);
  const nonce = mac(prk,Buffer.from('Content-Encoding: nonce\0'),one).subarray(0,12);
  const decipher = createDecipheriv('aes-128-gcm',key,nonce);
  decipher.setAuthTag(body.subarray(-16));
  const result = Buffer.concat([decipher.update(body.subarray(86,-16)),decipher.final()]);
  assert.equal(result.at(-1),2);
  return JSON.parse(result.subarray(0,-1).toString());
}

test('la cuenta de prueba real mantiene una notificación cifrada del cierre al titular',async t=>{
  const {key,add,close}=memory(),device=browser(),cycleId=randomUUID();
  await key();
  await add(device);
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  const closure={driverUid:'explora_trial_'+'a'.repeat(32),driverName:'Prueba David',
    billingMode:'rental',nonFiscalTrial:true,remitted:150000,depositCents:10000000,transferCents:5000000,
    reviewStatus:'pending',reviewVersion:0};
  await close(cycleId,closure);
  await close(cycleId,closure);
  assert.equal(send.mock.callCount(),1);
  const payload=decrypt(device,send.mock.calls[0].arguments[1].body);
  assert.equal(payload.cycleId,cycleId);
  assert.equal(payload.driverName,'Prueba');
  assert.equal(payload.remitted,150000);
});

test('solo el titular administrador puede acceder a la clave pública, activar o desactivar',async()=>{
  const {call,add,key,data} = memory();
  const device = browser();
  for (const action of ['key','subscribe','unsubscribe']) {
    await assert.rejects(call({action},'driver'),{code:'permission-denied'});
    await assert.rejects(call({action},'owner',async()=>{throw new Error('NO_ADMIN');}),/NO_ADMIN/);
  }
  await assert.rejects(add(device),{code:'failed-precondition'});
  assert.equal(data.size,0);
  const [first,second] = await Promise.all([key(),key()]);
  assert.deepEqual(first,second);
  assert.deepEqual(Object.keys(first),['publicKey']);
  assert.equal(Buffer.from(first.publicKey,'base64url').length,65);
  assert.deepEqual(await add(device),{subscribed:true});
  assert.deepEqual(await add(device),{subscribed:true});
  assert.equal(data.size,2);
  for (const path of data.keys()) assert.ok(path.startsWith('driver_closure_push_private/vapid') && !path.includes('token'));
  for (let i=0; i<2; i++) assert.deepEqual(await call({action:'unsubscribe',endpoint:apple}),{subscribed:false});
  assert.equal(data.size,1);
});

test('valida el origen, la ruta y las claves P-256 y auth',async()=>{
  const {key,add,data} = memory();
  await key();
  for (const url of ['http://web.push.apple.com/a','https://web.push.apple.com.evil.test/a',
    'https://web.push.apple.com@evil.test/b','https://user@web.push.apple.com/b','https://127.0.0.1/a',
    'https://web.push.apple.com:443/b',apple+'?query',apple+'#frag',apple+'/../other',apple+'%2Fpath',
    'https://fcm.googleapis.com/other/path','https://updates.push.services.mozilla.com/other/path']) {
    await assert.rejects(add(browser(url)),{code:'invalid-argument'});
  }
  for (const change of [{auth:'abc'},{p256dh:'abc'},{p256dh:Buffer.alloc(65,4).toString('base64url')}]) {
    const bad = browser();
    Object.assign(bad.subscription.keys,change);
    await assert.rejects(add(bad),{code:'invalid-argument'});
  }
  assert.equal(data.size,1);
});

test('firma VAPID válida y aviso cifrado para el iPhone con nombre corto y total rendido',async t=>{
  const {key,add,close,data} = memory();
  const {publicKey} = await key(), device = browser(), cycleId = randomUUID();
  await add(device);
  const send = t.mock.method(globalThis,'fetch',async()=>({status:201}));
  const closure = {driverName:'  Gisella  Gómez',remitted:150000,revenue:400000,toDavid:0,
    amount:70000,proofs:['privado.pdf'],driverUid:'cuenta-privada'};
  await close(cycleId,closure);
  await close(cycleId,closure);
  assert.equal(send.mock.callCount(),1);
  const [url,{method,headers,body,redirect}] = send.mock.calls[0].arguments;
  assert.equal(url,apple);
  assert.equal(method,'POST');assert.equal(redirect,'error');
  assert.equal(headers['Content-Encoding'],'aes128gcm');
  assert.ok(Number(headers.TTL)>0 && Number(headers.TTL)<=86400);
  assert.match(headers.Topic,/^[A-Za-z0-9_-]{32}$/);
  const [,jwt,pub] = /^vapid t=([^,]+), k=(\S+)$/.exec(headers.Authorization);
  assert.equal(pub,publicKey);
  const [head,claims,signature] = jwt.split('.');
  const parse = v=>JSON.parse(Buffer.from(v,'base64url').toString());
  assert.deepEqual(parse(head),{typ:'JWT',alg:'ES256'});
  const {aud,exp,sub} = parse(claims);
  assert.equal(aud,'https://web.push.apple.com');
  assert.equal(sub,'https://davidmanu97bj-lgtm.github.io/santander/');
  assert.ok(exp>Date.now()/1000 && exp<Date.now()/1000+86400);
  const point = Buffer.from(pub,'base64url');
  const signing = createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',
    x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url')}});
  assert.ok(verify('sha256',Buffer.from(head+'.'+claims),{key:signing,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')));
  assert.notDeepEqual(body.subarray(21,86),point);
  assert.ok(!body.includes(cycleId));
  assert.ok(!body.includes('Gisella') && !body.includes('150000'));
  assert.doesNotMatch(JSON.stringify([headers,...data.values()]),/Gisella|Gómez|privado\.pdf|cuenta-privada/);
  assert.deepEqual(decrypt(device,body),{cycleId,driverName:'Gisella',remitted:150000});
  const nextId=randomUUID();
  await close(nextId,{driverName:'Javier Ortiz',remitted:200000});
  const next = send.mock.calls[1].arguments[1];
  assert.deepEqual(decrypt(device,next.body),{cycleId:nextId,driverName:'Javier',remitted:200000});
  assert.equal(next.headers.Authorization,headers.Authorization);
  assert.notEqual(next.headers.Topic,headers.Topic);
  assert.notDeepEqual(next.body.subarray(21,86),body.subarray(21,86));
});

test('distingue un cierre sin dinero de un importe ausente y evita mostrar correos u otros datos',async t=>{
  const {key,add,close} = memory(),device=browser();
  await key();
  await add(device);
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  for (const [source,driverName,remitted] of [
    [{driverName:'José Luis',remitted:0},'José',0],
    [{driverName:'María-José Pérez',remitted:187.25},'María-José',187.25],
    [{driverName:'chofer@example.com',amount:99},'Chofer',null],
    [{driverName:'\u202eJuan',remitted:-1},'Chofer',null],
    [{driverName:null,remitted:'200000'},'Chofer',null]
  ]) {
    const cycleId=randomUUID();
    await close(cycleId,source);
    const {body}=send.mock.calls.at(-1).arguments[1];
    assert.deepEqual(decrypt(device,body),{cycleId,driverName,remitted});
  }
});

test('el iPhone recibe solo importes por medio que coincidan con el total rendido',async t=>{
  const {key,add,close}=memory(),device=browser();
  await key();
  await add(device);
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  for (const [depositCents,transferCents,valid] of [
    [5000000,15000000,true],[20000000,0,true],[0,20000000,true],
    [0,15000000,false],[-1,20000001,false],['0',20000000,false],[1.5,19999998.5,false]
  ]) {
    const cycleId=randomUUID(),driverName='Gisella',remitted=200000;
    await close(cycleId,{driverName,remitted,depositCents,transferCents,
      proofs:[{path:'privado.pdf'}],corrected:true});
    const {body}=send.mock.calls.at(-1).arguments[1];
    const methods=valid?{depositCents,transferCents}:{};
    assert.deepEqual(decrypt(device,body),{cycleId,driverName,remitted,...methods});
  }
});

test('si la caja tenía pagos anteriores, el aviso suma solo los del mismo chofer y ciclo',async t=>{
  const {key,add,close,data}=memory(),device=browser();
  await key();
  await add(device);
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  const cycleId=randomUUID(),driverUid='titular-caja';
  const row={cycleId,driverUid,depositCents:0,transferCents:3000000,proofs:{transfer:'privado.pdf'}};
  data.set('driver_remittances/1',row);
  data.set('driver_remittances/2',{...row,depositCents:5000000,transferCents:12000000});
  data.set('driver_remittances/3',{...row,cycleId:randomUUID()});
  data.set('driver_remittances/4',{...row,driverUid:'otra-caja'});
  await close(cycleId,{driverUid,driverName:'Javier',remitted:200000});
  const {body}=send.mock.calls[0].arguments[1];
  assert.deepEqual(decrypt(device,body),{cycleId,driverName:'Javier',remitted:200000,
    depositCents:5000000,transferCents:15000000});
});

test('el cierre y cada versión de comprobantes corregidos se notifican una sola vez',async t=>{
  const {key,add,close,correct}=memory(),device=browser();
  await key();
  await add(device);
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  const cycleId=randomUUID(),driverName='Javier',remitted=200000;
  const payload={cycleId,driverName,remitted,depositCents:5000000,transferCents:15000000};
  const closure={...payload,driverUid:'conductor',status:'closed',closedAtMs:Date.now()};
  await close(cycleId,closure);
  const rejected={...closure,reviewStatus:'rejected',reviewVersion:0};
  const first={...rejected,reviewStatus:'pending',reviewVersion:1,correctedAtMs:Date.now()};
  await Promise.allSettled([correct(rejected,first),correct(rejected,first)]);
  await correct(rejected,first);
  await close(cycleId,closure);
  const next={...first,reviewStatus:'pending',reviewVersion:2,correctedAtMs:first.correctedAtMs+1};
  await correct({...first,reviewStatus:'rejected'},next);
  const sent=send.mock.calls.map(call=>call.arguments[1]);
  assert.equal(new Set(sent.map(item=>item.headers.Topic)).size,3);
  assert.deepEqual(sent.map(item=>decrypt(device,item.body)),[
    payload,{...payload,corrected:true},{...payload,corrected:true}
  ]);
});

test('solo se avisa la corrección pendiente y vigente aunque el cierre sea antiguo',async t=>{
  const {key,add,correct}=memory(),device=browser();
  await key();
  await add(device);
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  const before={cycleId:randomUUID(),driverUid:'conductor',driverName:'Gisella',remitted:200000,
    status:'closed',closedAtMs:Date.now()-3*86400000,reviewStatus:'rejected',reviewVersion:1,
    correctedAtMs:Date.now()-2*86400000};
  const after={...before,reviewStatus:'pending',reviewVersion:2,correctedAtMs:Date.now()};
  for (const bad of [{reviewStatus:'accepted'},{reviewStatus:'rejected'},{reviewVersion:3},{reviewVersion:1},
    {correctedAtMs:before.correctedAtMs},{correctedAtMs:Date.now()-86400001},{correctedAtMs:null},
    {status:'open'},{isSimulated:true},{remitted:400000},{driverUid:'otro'}])
    await correct(before,{...after,...bad});
  await correct({...before,reviewStatus:'pending'},after);
  await correct(before,after,{...after,reviewStatus:'accepted'});
  await correct(before,after,{...after,reviewVersion:3});
  assert.equal(send.mock.callCount(),0);
  await correct(before,after);
  assert.equal(send.mock.callCount(),1);
  assert.equal(decrypt(device,send.mock.calls[0].arguments[1].body).corrected,true);
});

test('no reenvía a dispositivos ya entregados y retira solo los vencidos',async t=>{
  const {key,add,close,data} = memory();
  await key();
  const cycle = randomUUID(), fcm='https://fcm.googleapis.com/fcm/send/token:body', firefox='https://updates.push.services.mozilla.com/wpush/v2/test';
  for (const url of [apple,fcm,firefox]) await add(browser(url));
  let attempt = 0;
  const send = t.mock.method(globalThis,'fetch',async url=>{
    if (url===apple) {
      attempt++;
      if (attempt===1) throw new Error('Provider leaked '+url);
      if (attempt===2) return {status:429};
    }
    return {status:url===firefox?410:201};
  });
  for (let i=0; i<2; i++) await assert.rejects(close(cycle),{message:'CLOSURE_PUSH_RETRY'});
  await close(cycle);
  const calls = send.mock.calls.map(c=>c.arguments);
  assert.equal(calls.length,5);
  assert.equal(calls.filter(([url])=>url===apple).length,3);
  assert.equal(new Set(calls.filter(([url])=>url===apple).map(([,o])=>o.headers.Topic)).size,1);
  assert.equal([...data.values()].some(d=>d.endpoint===firefox),false);
  assert.equal(JSON.stringify([...data.values()]).includes('Provider leaked'),false);
});

test('descarta simulaciones, cierres anteriores al alta, cuentas revocadas y duplicados simultáneos',async t=>{
  const {key,add,close} = memory();
  const send = t.mock.method(globalThis,'fetch',async()=>({status:201}));
  await close();await key();await add(browser());
  for (const data of [{isSimulated:true},{status:'open'},{closedAtMs:Date.now()-10000},{cycleId:'otra'}]) await close(randomUUID(),data);
  await close('dato-privado');await close(randomUUID(),{},new Set(['someone-else']));
  assert.equal(send.mock.callCount(),0);
  const cycle = randomUUID();
  await Promise.allSettled([close(cycle),close(cycle)]);
  await close(cycle);
  assert.equal(send.mock.callCount(),1);
});

test('un 404 de una suscripción reemplazada no borra las claves nuevas',async t=>{
  const {key,add,close} = memory();
  await key();await add(browser());
  const next = browser();
  let attempt=0;
  const send = t.mock.method(globalThis,'fetch',async()=>{
    if (++attempt===1) {
      await add(next);
      return {status:404};
    }
    return {status:201};
  });
  await close();await close();
  assert.equal(send.mock.callCount(),2);
  assert.ok(decrypt(next,send.mock.calls[1].arguments[1].body).cycleId);
});
