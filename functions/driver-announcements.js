'use strict';

const {randomUUID} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const {readDriver} = require('./driver-cashbox');
const {pushTransport:push} = require('./driver-closure-push');

const denied = () => { throw new HttpsError('permission-denied','Cuenta sin acceso a estos avisos.'); };
const invalid = () => { throw new HttpsError('invalid-argument','Revisá el mensaje e intentá nuevamente.'); };
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const historySize = 50;

function forChat({id,text,createdAtMs}) {
  return {id,text,createdAtMs};
}

async function history(root,profileId) {
  const snapshot = await root.collection('announcements').orderBy('createdAtMs','desc').limit(historySize).get();
  return {messages:snapshot.docs.map(doc=>doc.data())
    .filter(row=>!profileId || row.audience.includes(profileId)).reverse().map(forChat)};
}

// An authenticated driver can only attach this browser to their own active profile.
// The private subscription and the audience never appear in a chat response.
async function register({db,root,uid,input,isEligibleDriver}) {
  const adding = input.action === 'subscribe';
  const data = input.subscription;
  const address = adding ? push.subscription(data).url.href : push.endpoint(input.endpoint).href;
  const id = push.hash(address);
  const ref = root.collection('driverDevices').doc(id);
  return db.runTransaction(async tx=>{
    const prior = (await tx.get(ref)).data();
    if (!adding) {
      if (prior?.uid === uid) tx.delete(ref);
      return {subscribed:false};
    }
    const profile = await readDriver(tx,db,uid);
    if (!isEligibleDriver(profile.id,profile.data())) denied();
    if ((prior && prior.uid !== uid) || (await tx.get(root.collection('subscriptions').doc(id))).exists) {
      // Never reassign a different user's existing endpoint. Ask the browser
      // to discard it and issue a new subscription on this device.
      throw new HttpsError('already-exists','Renová los avisos de este dispositivo.');
    }
    if (!(await tx.get(root)).exists) throw new HttpsError('failed-precondition','Primero activá los avisos.');
    const keys = {p256dh:data.keys.p256dh,auth:data.keys.auth};
    if (!prior || prior.profileId !== profile.id ||
        prior.keys.p256dh !== keys.p256dh || prior.keys.auth !== keys.auth) {
      tx.set(ref,{uid,profileId:profile.id,endpoint:address,keys,revision:randomUUID(),
        deviceType:'driver',sinceMs:Date.now()});
    }
    return {subscribed:true};
  });
}

async function announce({db,root,input,isEligibleDriver}) {
  const {id} = input;
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (typeof id !== 'string' || !idPattern.test(id) || !text || text.length > 500 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) invalid();
  const ref = root.collection('announcements').doc(id);
  const profiles = await db.collection('choferes').get();
  const active = new Map(profiles.docs.filter(p=>isEligibleDriver(p.id,p.data())).map(p=>[p.id,p.data()]));
  // Save the chat first. A timed-out call can resume delivery using the same
  // message ID, original audience and per-installation delivery receipts.
  const row = await db.runTransaction(async tx=>{
    const previous = (await tx.get(ref)).data();
    if (previous) {
      if (previous.text !== text) throw new HttpsError('already-exists','Este aviso ya se publicó con otro texto.');
      return previous;
    }
    const message = {id,text,createdAtMs:Date.now(),audience:[...active.keys()]};
    tx.create(ref,message);
    return message;
  });
  const result = {message:forChat(row),total:row.audience.length};
  if (Date.now()-row.createdAtMs >= 86400000) return {...result,expired:true};
  const [devices,key] = await Promise.all([root.collection('driverDevices').get(),root.get()]);
  const vapid = key.data();
  const targets = devices.docs.filter(doc=>{
    const {uid,profileId,sinceMs} = doc.data();
    const profile = active.get(profileId);
    return profile && row.audience.includes(profileId) && sinceMs <= row.createdAtMs &&
      [profileId,profile.authUid,profile.uid,profile.driverUid,profile.choferUid,profile.driverId,profile.choferId].includes(uid);
  });
  const registered = new Set(targets.map(doc=>doc.data().profileId)).size;
  const accepted = new Set();
  const payload = {kind:'announcement',notificationId:push.hash('announcement:'+id),messageId:id,text};
  const deliver = async doc=>{
    const {uid,profileId} = doc.data();
    const args = {db,sub:doc.ref,payload,occurredAtMs:row.createdAtMs,ownerUids:new Set([uid]),vapid,driverProfileId:profileId};
    if (await push.deliver(args)) {
      await new Promise(resolve=>setTimeout(resolve,750));
      await push.deliver(args);
    }
    const receiptId = push.hash(payload.notificationId+':'+doc.id);
    const receipt = await root.collection('deliveries').doc(receiptId).get();
    if (receipt.data()?.status === 'accepted') accepted.add(profileId);
  };
  if (vapid) await Promise.allSettled(targets.map(deliver));
  return {...result,registered,accepted:accepted.size};
}

async function driverAnnouncements({db,request,assertAdmin,ownerUids,isEligibleDriver}) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated','Iniciá sesión para ver los avisos.');
  const root = push.root(db);
  const input = request.data || {};
  const owner = ownerUids.has(uid);
  if (input.action === 'publish' || owner) {
    await assertAdmin(request);
    if (!owner) denied();
    if (input.action === 'publish') return announce({db,root,input,isEligibleDriver});
    if (input.action === 'history') return history(root);
    denied();
  }
  if (input.action === 'subscribe' || input.action === 'unsubscribe') {
    return register({db,root,uid,input,isEligibleDriver});
  }
  if (!['key','history'].includes(input.action)) invalid();
  const profileId = await db.runTransaction(async tx=>{
    const profile = await readDriver(tx,db,uid);
    if (!isEligibleDriver(profile.id,profile.data())) denied();
    return profile.id;
  });
  if (input.action === 'key') return {publicKey:await push.publicKey(root,db)};
  return history(root,profileId);
}

module.exports = {driverAnnouncements};
