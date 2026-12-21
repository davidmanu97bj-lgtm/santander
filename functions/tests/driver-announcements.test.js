'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {driverAnnouncements} = require('../driver-announcements');
const {browser,memory,decrypt} = require('./push-fixtures');

function setup() {
  const state = memory();
  const {db,data,ownerUids} = state;
  const run = (uid,input)=>driverAnnouncements({db,ownerUids,request:{auth:uid?{uid}:null,data:input},
    assertAdmin:async request=>{if(request.auth.uid!=='owner')throw Error('ADMIN_ONLY');},
    isEligibleDriver:(id,p)=>!ownerUids.has(id)&&p.active!==false&&p.role!=='admin'});
  for (const id of ['ana','mar','owner','suspended','admin']) {
    data.set('choferes/'+id,{active:id!=='suspended',role:id==='admin'?'admin':'driver'});
  }
  const sub = (uid,device)=>run(uid,{action:'subscribe',subscription:device.subscription});
  const send = (id,text)=>run('owner',{action:'publish',id,text});
  const history = uid=>run(uid,{action:'history'});
  return {...state,run,sub,send,history};
}

test('el chat exige una cuenta activa y solo el titular puede publicar',async()=>{
  const {run,sub,send,history} = setup();
  const device = browser();
  await assert.rejects(history(null),{code:'unauthenticated'});
  for(const uid of ['suspended','admin']) {
    await assert.rejects(history(uid),{code:'permission-denied'});
    await assert.rejects(sub(uid,device),{code:'permission-denied'});
    await assert.rejects(run(uid,{action:'key'}),{code:'permission-denied'});
  }
  await assert.rejects(run('ana',{action:'publish',id:randomUUID(),text:'Aviso'}),/ADMIN_ONLY/);
  await assert.rejects(sub('owner',device),{code:'permission-denied'});
  await assert.rejects(sub('ana',browser('https://example.org/bad')),{code:'invalid-argument'});
  for (const text of [' ',null,'a'.repeat(501),{},'hola\u0000']) {
    await assert.rejects(send(randomUUID(),text),{code:'invalid-argument'});
  }
  await assert.rejects(send('falso','Aviso'),{code:'invalid-argument'});
  assert.deepEqual(await history('owner'),{messages:[]});
});

test('un aviso llega solo a choferes activos, se cuenta por chofer y no se duplica al reintentar',async t=>{
  const {run,sub,send,history,data,add,close} = setup();
  const d1 = browser(),d2 = browser('https://fcm.googleapis.com/fcm/send/abc_xyz:123');
  const suspended = browser('https://web.push.apple.com/old');
  const owner = browser('https://web.push.apple.com/owner');
  await run('ana',{action:'key'});
  await add(owner);
  await assert.rejects(sub('ana',owner),{code:'already-exists'});
  await sub('ana',d1);
  await sub('ana',d1);
  await sub('ana',d2);
  await assert.rejects(sub('mar',d1),{code:'already-exists'});
  await sub('mar',suspended);
  data.set('choferes/mar',{active:false});
  data.set('choferes/new',{active:true});
  const post = t.mock.method(globalThis,'fetch',async()=>({status:201}));
  const id=randomUUID(),text='  Salida a las 9. 🚗  ';
  const first=await send(id,text);
  assert.deepEqual(first,{message:{id,text:text.trim(),createdAtMs:first.message.createdAtMs},registered:1,total:2,accepted:1});
  assert.deepEqual(await send(id,text),first);
  await assert.rejects(send(id,'Mensaje distinto'),{code:'already-exists'});
  assert.equal(post.mock.callCount(),2);
  for (const device of [d1,d2]) {
    const request=post.mock.calls.find(c=>c.arguments[0]===device.subscription.endpoint);
    const payload=decrypt(device,request.arguments[1].body);
    assert.deepEqual(payload,{kind:'announcement',text:text.trim(),messageId:id,notificationId:payload.notificationId});
  }
  for (const uid of ['ana','owner','new']) assert.deepEqual(await history(uid),{messages:[first.message]});
  data.set('choferes/mar',{active:true});
  assert.deepEqual(await history('mar'),{messages:[]});
  await close();
  assert.equal(post.mock.callCount(),3);
  assert.equal(post.mock.calls[2].arguments[0],owner.subscription.endpoint);
});

test('conserva el chat sin dispositivos, elimina los vencidos y respeta las bajas',async t=>{
  const {run,send,sub,history} = setup();
  const p = await send(randomUUID(),'Primero');
  assert.equal(p.accepted,0);
  assert.equal(p.registered,0);
  await run('ana',{action:'key'});
  const device = browser();
  await sub('ana',device);
  const unsubscribe = uid=>run(uid,{action:'unsubscribe',endpoint:device.subscription.endpoint});
  await unsubscribe('mar');
  const post = t.mock.method(globalThis,'fetch',async()=>({status:410}));
  assert.equal((await send(randomUUID(),'Segundo')).accepted,0);
  assert.equal((await send(randomUUID(),'Tercero')).registered,0);
  await sub('ana',device);
  await unsubscribe('ana');
  assert.equal((await send(randomUUID(),'Cuarto')).registered,0);
  assert.equal(post.mock.callCount(),1);
  assert.equal((await history('ana')).messages.length,4);
});
