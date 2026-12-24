'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash,createPublicKey,randomUUID,verify} = require('node:crypto');
const {memory,browser,apple,decrypt} = require('./push-fixtures');
const {notifyMovement} = require('../driver-closure-push');

function legacyMobile(data,url) {
  const {subscription}=browser(url);
  const id=createHash('sha256').update(url).digest('base64url');
  data.set('driver_closure_push_private/vapid/subscriptions/'+id,{
    ...subscription,uid:'owner',deviceType:'mobile',revision:randomUUID(),sinceMs:Date.now()
  });
}

test('solo el iPhone ya registrado recibe los ingresos y gastos, incluso con registros viejos',async t=>{
  const {key,add,call,ownerUids,db,data}=memory();
  const first=browser(),another=browser(apple+'-2'),android='https://fcm.googleapis.com/fcm/send/token:body';
  await key();
  legacyMobile(data,android);
  await assert.rejects(add(browser(android)),{code:'failed-precondition'});
  await assert.rejects(call({action:'subscribe',subscription:first.subscription,deviceType:'mobile'},
    'owner',undefined,'Mozilla/5.0 (iPad)'),{code:'failed-precondition'});
  await add(first);
  await assert.rejects(add(another),{code:'already-exists'});
  await add(first);
  const calls=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  for(const action of ['service','expense']){
    const row={action,driverUid:'chofer',createdAtMs:Date.now(),amountCents:150000,
      settlementModel:'driver_net_half_v1',paymentId:'cashbox_service',category:'combustible'};
    await notifyMovement({db,ownerUids,event:{params:{docId:action},data:{data:()=>row}}});
  }
  assert.deepEqual(calls.mock.calls.map(c=>c.arguments[0]),[apple,apple]);
  await call({action:'unsubscribe',endpoint:apple});
  assert.deepEqual(await add(another),{subscribed:true});
});

test('solo un teléfono actualizado recibe movimientos, sin filtrar datos de pasajeros ni duplicar el cierre',async t=>{
  const {key,call,ownerUids,db,data,close}=memory(),device=browser();
  await key();
  const request={action:'subscribe',subscription:device.subscription};
  await call(request);
  const cycleId=randomUUID(),driverUid='chofer';
  const row={action:'service',billingMode:'rental',amountCents:2500000,createdAtMs:Date.now(),
    driverUid,cycleId,settlementModel:'driver_net_half_v1',paymentId:'cashbox_trip',detail:'Pasajero privado'};
  data.set('driver_cashboxes/'+driverUid,{driverName:'Gisela Gómez'});
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  const emit=override=>notifyMovement({db,ownerUids,event:{params:{docId:'trip'},data:{data:()=>({...row,...override})}}});
  await emit();
  await call({...request,deviceType:'desktop'});
  await emit();
  await close(cycleId);
  assert.equal(send.mock.callCount(),0);
  await call({...request,deviceType:'mobile'});
  for(const item of [{action:'remit'},{action:'close'},{action:'income'},{action:'correctProof'},
      {action:'expense',category:''},{isSimulated:true},{createdBySimulation:true},{verificationMode:'shadow'},
      {paymentId:'cashbox_other'},{amountCents:0},{createdAtMs:Date.now()-86400001}])await emit(item);
  assert.equal(send.mock.callCount(),0);
  await emit();
  await close(cycleId);
  await emit();
  assert.equal(send.mock.callCount(),2);
  const payload=decrypt(device,send.mock.calls[0].arguments[1].body);
  assert.match(payload.notificationId,/^[a-zA-Z0-9_-]{43}$/);
  assert.deepEqual(payload,{kind:'service',notificationId:payload.notificationId,driverName:'Gisela',amount:25000,detail:''});
  assert.equal(decrypt(device,send.mock.calls[1].arguments[1].body).cycleId,cycleId);
});

test('un reintento de gasto conserva su identificador y muestra solo el concepto y los pesos',async t=>{
  const {key,add,ownerUids,db,data}=memory(),dev=browser();
  await key();await add(dev);
  data.set('driver_cashboxes/driver',{driverName:'Javier Allende'});
  const row={driverUid:'driver',action:'expense',cycleId:randomUUID(),amountCents:1000000,category:'combustible',
    settlementModel:'driver_net_half_v1',createdAtMs:Date.now(),proofUrl:'privado.pdf'};
  const event={params:{docId:'expense'},data:{data:()=>row}};
  const push=()=>notifyMovement({db,event,ownerUids});
  let attempt=0;
  const send=t.mock.method(globalThis,'fetch',async()=>({status:++attempt===1?503:201}));
  await assert.rejects(push(),/PUSH_RETRY/);
  await push();await push();
  assert.equal(send.mock.callCount(),2);
  const [first,second]=send.mock.calls.map(call=>call.arguments[1]);
  assert.equal(first.headers.Topic,second.headers.Topic);
  const payload=decrypt(dev,second.body);
  assert.deepEqual(payload,{kind:'expense',notificationId:payload.notificationId,driverName:'Javier',amount:10000,detail:'Nafta'});
});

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

test('el titular puede reemplazar el iPhone anterior solo tras reconocer el conflicto y confirmar el destino',async t=>{
  const {key,add,call,data,db,ownerUids}=memory();
  const first=browser(),second=browser(apple+'-2'),third=browser(apple+'-3');
  await key();
  await add(first);
  const current=()=>[...data.entries()].filter(([path])=>path.includes('/subscriptions/')).map(([,v])=>v.endpoint);
  const conflictFor=async phone=>{
    let conflict;
    await assert.rejects(add(phone),error=>{
      conflict=error.details?.conflict;
      return error.code==='already-exists' && /^[\w-]{43}$/.test(conflict);
    });
    return conflict;
  };
  const conflict=await conflictFor(second),stale=await conflictFor(third);
  const replace={action:'replace',deviceType:'mobile',subscription:second.subscription,conflict};
  await assert.rejects(call({...replace,deviceType:'desktop'}),{code:'invalid-argument'});
  await assert.rejects(call({...replace,conflict:undefined}),{code:'already-exists'});
  await assert.rejects(call({...replace,subscription:third.subscription}),{code:'already-exists'});
  await assert.rejects(call(replace,'owner',undefined,'Android'),{code:'failed-precondition'});
  assert.deepEqual(current(),[apple]);
  assert.deepEqual(await call(replace),{subscribed:true});
  assert.deepEqual(await add(second),{subscribed:true});
  await assert.rejects(call({...replace,conflict:stale,subscription:third.subscription}),{code:'already-exists'});
  await assert.rejects(add(first),{code:'already-exists'});
  assert.deepEqual(current(),[second.subscription.endpoint]);
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  const row={action:'service',driverUid:'chofer',settlementModel:'driver_net_half_v1',
    amountCents:3000000,paymentId:'cashbox_ride',createdAtMs:Date.now()};
  await notifyMovement({db,ownerUids,event:{params:{docId:'ride'},data:{data:()=>row}}});
  assert.deepEqual(send.mock.calls.map(c=>c.arguments[0]),[second.subscription.endpoint]);
});

test('la prueba manual usa solo el iPhone registrado y no genera movimientos ni entregas de caja',async t=>{
  const {key,add,call,data}=memory(),device=browser();
  const request={action:'test',endpoint:apple,body:'Privado',amount:5000};
  const send=t.mock.method(globalThis,'fetch',async()=>({status:201}));
  await key();
  assert.deepEqual(await call(request),{status:'gone'});
  await add(device);
  await assert.rejects(call(request,'owner',undefined,'Android'),{code:'failed-precondition'});
  await assert.rejects(call({...request,endpoint:'https://example.com/push'}),{code:'invalid-argument'});
  assert.deepEqual(await call({...request,endpoint:apple+'-other'}),{status:'gone'});
  assert.equal(send.mock.callCount(),0);
  assert.deepEqual(await call(request),{status:'accepted'});
  await add(device);
  await assert.rejects(call(request),{code:'resource-exhausted'});
  assert.equal(send.mock.callCount(),1);
  const [url,options]=send.mock.calls[0].arguments;
  assert.equal(url,apple);
  assert.equal(options.headers.TTL,'60');
  assert.deepEqual(decrypt(device,options.body),{kind:'test'});
  assert.ok([...data.keys()].every(k=>k.startsWith('driver_closure_push_private/')&&!k.includes('/deliveries/')));
});

test('la prueba distingue un registro vencido de un fallo transitorio de Apple',async t=>{
  const send=t.mock.method(globalThis,'fetch');
  for (const [code,status] of [[410,'gone'],[503,'failed']]) {
    const {key,add,call,data}=memory();
    await key();
    await add(browser());
    send.mock.mockImplementation(async()=>({status:code}));
    assert.deepEqual(await call({action:'test',endpoint:apple}),{status});
    assert.equal([...data.keys()].some(k=>k.includes('/subscriptions/')),code!==410);
  }
});

test('solo el titular administrador puede acceder a la clave pública, activar o desactivar',async()=>{
  const {call,add,key,data} = memory();
  const device = browser();
  for (const action of ['key','subscribe','replace','unsubscribe','test']) {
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
  await add(browser(apple));
  for (const url of [fcm,firefox]) legacyMobile(data,url);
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
