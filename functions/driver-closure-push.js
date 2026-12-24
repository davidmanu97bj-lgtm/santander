'use strict';
const {
  createCipheriv, createECDH, createHash, createPrivateKey, ECDH, generateKeyPairSync,
  hkdfSync, randomBytes, randomUUID, sign
} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const {isSimulatedFiscalSource} = require('./arca-invoice');
const {cashboxExpenseLabel} = require('./driver-cashbox-history');

const CONTACT = 'https://davidmanu97bj-lgtm.github.io/santander/';
const DAY = 86400000;
const root = db => db.collection('driver_closure_push_private').doc('vapid');
const hash = value => createHash('sha256').update(value).digest('base64url');
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const invalid = () => { throw new HttpsError('invalid-argument','Suscripción de avisos inválida.'); };

// Endpoints are bearer capabilities. Reject ambiguous URLs, ports, credentials,
// query strings and redirects, both when registering and before sending.
function endpoint(value) {
  if (typeof value !== 'string' || value.length > 4096) invalid();
  let url;
  try { url = new URL(value); } catch { invalid(); }
  const {hostname,pathname} = url;
  if (value !== 'https://' + hostname + pathname) invalid();
  const apple = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+push\.apple\.com$/.test(hostname) &&
    /^\/[A-Za-z0-9_-]+={0,2}$/.test(pathname);
  const google = hostname === 'fcm.googleapis.com' && /^\/fcm\/send\/[A-Za-z0-9_:-]+$/.test(pathname);
  const mozilla = hostname === 'updates.push.services.mozilla.com' && /^\/wpush\/v[12]\/[A-Za-z0-9_-]+={0,2}$/.test(pathname);
  if (!apple && !google && !mozilla) invalid();
  return url;
}

function decodeKey(value,length) {
  if (typeof value !== 'string' || value.length !== Math.ceil(length*4/3)) invalid();
  const bytes = Buffer.from(value,'base64url');
  if (bytes.length !== length || bytes.toString('base64url') !== value) invalid();
  return bytes;
}
function subscription(data) {
  const url = endpoint(data?.endpoint);
  const ua = decodeKey(data?.keys?.p256dh,65);
  const auth = decodeKey(data?.keys?.auth,16);
  if (ua[0] !== 4) invalid();
  try { ECDH.convertKey(ua,'prime256v1'); } catch { invalid(); }
  return {url,ua,auth};
}

async function publicKey(ref,db) {
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (snap.exists) return snap.data().publicKey;
    const {privateKey} = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const jwk = privateKey.export({format:'jwk'});
    const key = Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')]);
    tx.create(ref,{publicKey:key.toString('base64url'),jwk});
    return key.toString('base64url');
  });
}

// Only a single Apple mobile subscription can receive the owner's movements.
// Existing iPhones were registered as "mobile" before the iPhone-only setting.
const appleMobile = data => data?.deviceType === 'mobile' &&
  /^https:\/\/(?:[a-z0-9-]+\.)+push\.apple\.com\//.test(data.endpoint);

function requireIPhone(request,url) {
  if (!appleMobile({deviceType:'mobile',endpoint:url.href}) || !/\biPhone\b/i.test(request.rawRequest?.headers?.['user-agent'] || '')) {
    throw new HttpsError('failed-precondition','Activá los avisos desde tu iPhone.');
  }
}

async function closureAlerts({db,request,assertAdmin,ownerUids}) {
  await assertAdmin(request);
  const uid = request.auth?.uid;
  if (!uid || !ownerUids.has(uid)) throw new HttpsError('permission-denied','Avisos reservados al titular.');
  const {action,subscription:data,endpoint:address,deviceType} = request.data || {};
  const ref = root(db);
  if (action === 'key') return {publicKey:await publicKey(ref,db)};
  if (!['subscribe','replace','unsubscribe','test'].includes(action)) invalid();
  const replacing = action === 'replace';
  if (replacing && deviceType !== 'mobile') invalid();
  const adding = action === 'subscribe' || replacing;
  const url = adding ? subscription(data).url : endpoint(address);
  const sub = ref.collection('subscriptions').doc(hash(url.href));
  if (action === 'test') {
    requireIPhone(request,url);
    return testAlert({db,ref,sub,uid,url});
  }
  return db.runTransaction(async tx => {
    const snap = await tx.get(sub);
    const prior = snap.data();
    if (snap.exists && prior.uid !== uid) throw new HttpsError('permission-denied','Suscripción de otro titular.');
    if (adding) {
      if (deviceType != null && !['mobile','desktop'].includes(deviceType)) invalid();
      if (!(await tx.get(ref)).exists) throw new HttpsError('failed-precondition','Volvé a activar los avisos.');
      if (deviceType === 'mobile') {
        requireIPhone(request,url);
        // Opening a second installation cannot switch phones. Bind an explicit
        // transfer to the exact previous registration and the proposed one.
        const devices = await tx.get(ref.collection('subscriptions').where('uid','==',uid));
        const others = devices.docs.filter(doc => doc.id !== sub.id && appleMobile(doc.data()));
        if (others.length) {
          const conflict = hash(JSON.stringify([uid,sub.id,others.map(doc=>[doc.id,doc.data().revision]).sort()]));
          if (!replacing || request.data.conflict !== conflict) {
            throw new HttpsError('already-exists','Ya hay otro registro de iPhone activo.',{conflict});
          }
          for (const old of others) tx.delete(old.ref);
        }
      }
      const keys = {p256dh:data.keys.p256dh,auth:data.keys.auth};
      if (!prior || prior.keys.p256dh !== keys.p256dh || prior.keys.auth !== keys.auth) {
        tx.set(sub,{uid,endpoint:url.href,keys,revision:randomUUID(),sinceMs:Date.now(),deviceType:deviceType || 'unknown'});
      } else if (deviceType && deviceType !== prior.deviceType) {
        // Upgrade an existing subscription without moving its original start time.
        tx.set(sub,{...prior,deviceType});
      }
    } else if (snap.exists) tx.delete(sub);
    return {subscribed:adding};
  });
}

function authorization({jwk,publicKey},origin) {
  const claims = {aud:origin,exp:Math.floor(Date.now()/1000)+4*3600,sub:CONTACT};
  const token = encode({typ:'JWT',alg:'ES256'}) + '.' + encode(claims);
  const key = createPrivateKey({key:jwk,format:'jwk'});
  const signature = sign('sha256',Buffer.from(token),{key,dsaEncoding:'ieee-p1363'});
  return 'vapid t=' + token + '.' + signature.toString('base64url') + ', k=' + publicKey;
}

// Apple requires at least one hour between JWT refreshes. A Firestore
// transaction shares one token per origin even across cold starts and retries.
async function cachedAuthorization(db,tx,vapid,origin) {
  const ref = root(db).collection('tokens').doc(hash(origin));
  const cached = (await tx.get(ref)).data();
  if (cached?.publicKey === vapid.publicKey && cached.reuseUntilMs > Date.now()) return cached.header;
  const header = authorization(vapid,origin);
  tx.set(ref,{header,publicKey:vapid.publicKey,reuseUntilMs:Date.now()+3*3600000});
  return header;
}

// RFC 8291 §3.4 and RFC 8188. A fresh ephemeral ECDH key per message,
// independent of the persistent VAPID signing key, and a single final record.
function encrypt(ua,auth,payload) {
  const sender = createECDH('prime256v1');
  const pub = sender.generateKeys();
  const info = Buffer.concat([Buffer.from('WebPush: info\0'),ua,pub]);
  const ikm = hkdfSync('sha256',sender.computeSecret(ua),auth,info,32);
  const salt = randomBytes(16);
  const key = hkdfSync('sha256',ikm,salt,'Content-Encoding: aes128gcm\0',16);
  const nonce = hkdfSync('sha256',ikm,salt,'Content-Encoding: nonce\0',12);
  const cipher = createCipheriv('aes-128-gcm',key,nonce);
  const header = Buffer.alloc(5);
  header.writeUInt32BE(4096);
  header[4] = pub.length;
  return Buffer.concat([salt,header,pub,cipher.update(JSON.stringify(payload)),
    cipher.update(Buffer.from([2])),cipher.final(),cipher.getAuthTag()]);
}

async function sendPush({url,ua,auth},header,payload,topic,ttl) {
  const result = await fetch(url.href,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{
      Authorization:header,TTL:String(ttl),Urgency:'high',Topic:topic,
      'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream'
    },
    body:encrypt(ua,auth,payload)
  });
  await result.body?.cancel().catch(()=>{});
  return result.status;
}

// A manual test uses the already registered device and the production transport.
// Never accept caller-supplied text, keys or a different destination for a test.
async function testAlert({db,ref,sub,uid,url}) {
  const claim = await db.runTransaction(async tx => {
    const device = (await tx.get(sub)).data();
    if (!device) return null;
    if (device.uid !== uid || !appleMobile(device) || device.endpoint !== url.href) {
      throw new HttpsError('permission-denied','Solo podés probar tu iPhone registrado.');
    }
    const now = Date.now();
    if (device.lastTestAtMs > now-60000) throw new HttpsError('resource-exhausted','Esperá un minuto.');
    const target = subscription(device);
    const vapid = (await tx.get(ref)).data();
    const header = await cachedAuthorization(db,tx,vapid,target.url.origin);
    tx.set(sub,{...device,lastTestAtMs:now});
    return {target,header,revision:device.revision};
  });
  if (!claim) return {status:'gone'};
  let code;
  try { code = await sendPush(claim.target,claim.header,{kind:'test'},'explora-test',60); }
  catch { return {status:'failed'}; }
  if (code===404 || code===410) {
    await db.runTransaction(async tx => {
      const current = (await tx.get(sub)).data();
      if (current && current.revision === claim.revision) tx.delete(sub);
    });
    return {status:'gone'};
  }
  return {status:code>=200 && code<300 ? 'accepted' : 'failed'};
}

// Retry only unfinished devices. A provider may accept a request just before
// a timeout, so keep the same Topic and client notification tag on every retry.
async function deliver({db,sub,payload,occurredAtMs,correctionVersion,ownerUids,vapid}) {
  // Keep the original closure's receipt key unchanged across deployments.
  const key = payload.notificationId || (correctionVersion ? payload.cycleId + ':correction:' + correctionVersion : payload.cycleId);
  const id = hash(key + ':' + sub.id);
  const receipt = root(db).collection('deliveries').doc(id);
  const token = randomUUID();
  const claim = await db.runTransaction(async tx => {
    const [device,delivery] = await Promise.all([tx.get(sub),tx.get(receipt)]);
    const data = device.data(), prior = delivery.data();
    if (!device.exists || !ownerUids.has(data.uid) || data.sinceMs > occurredAtMs || data.deviceType !== 'mobile') return;
    if (prior && !['sending','retry'].includes(prior.status)) return;
    if (correctionVersion) {
      // An out-of-order update or retry may arrive after another decision.
      const ref = db.collection('driver_cashbox_closures').doc(payload.cycleId);
      const current = (await tx.get(ref)).data();
      if (current?.reviewStatus !== 'pending' || current.reviewVersion !== correctionVersion ||
          current.correctedAtMs !== occurredAtMs) return;
    }
    if (prior?.leaseUntil > Date.now()) return {busy:true};
    const target = subscription(data);
    if (hash(target.url.href) !== sub.id) return;
    const header = await cachedAuthorization(db,tx,vapid,target.url.origin);
    tx.set(receipt,{status:'sending',token,leaseUntil:Date.now()+60000});
    return {target,header,revision:data.revision};
  });
  if (!claim) return false;
  if (claim.busy) return true;
  const ttl = Math.max(1,Math.min(86400,Math.ceil((occurredAtMs+DAY-Date.now())/1000)));
  let code;
  try { code = await sendPush(claim.target,claim.header,payload,id.slice(0,32),ttl); }
  catch { code = 0; } // Never propagate provider URLs, headers or response bodies.
  const gone = code === 404 || code === 410;
  const retry = !code || [408,425,429].includes(code) || code >= 500;
  const status = retry ? 'retry' : gone ? 'gone' : code >= 200 && code < 300 ? 'accepted' : 'rejected';
  await db.runTransaction(async tx => {
    if ((await tx.get(receipt)).data()?.token !== token) return;
    if (gone && (await tx.get(sub)).data()?.revision === claim.revision) tx.delete(sub);
    tx.set(receipt,{status,code,updatedAtMs:Date.now()});
  });
  return retry;
}

const validCents = value => Number.isSafeInteger(value) && value >= 0;
async function paymentBreakdown(db,data,remitted) {
  if (!(remitted > 0)) return;
  let {depositCents,transferCents} = data;
  // Cycles with earlier partial payments predate the new closure fields.
  // Only project the owner and amounts, never the attached files.
  if (depositCents == null && transferCents == null && data.driverUid) {
    const rows = await db.collection('driver_remittances').where('cycleId','==',data.cycleId)
      .select('driverUid','depositCents','transferCents').get();
    depositCents = transferCents = 0;
    for (const doc of rows.docs) {
      const row = doc.data();
      if (row.driverUid !== data.driverUid) continue;
      if (!validCents(row.depositCents) || !validCents(row.transferCents)) return;
      depositCents += row.depositCents;
      transferCents += row.transferCents;
    }
  }
  if (!validCents(depositCents) || !validCents(transferCents)) return;
  const total = depositCents + transferCents;
  if (validCents(total) && total / 100 === remitted) return {depositCents,transferCents};
}

function shortName(value) {
  const first = typeof value === 'string' ? value.trim().split(/\s+/,1)[0] : '';
  return /^\p{L}[\p{L}\p{M}'’-]{0,27}$/u.test(first) ? first : 'Chofer';
}

// The immutable receipt is written atomically with the service or expense.
// Only a validated category label and the short name may appear on a lock screen.
async function notifyMovement({db,event,ownerUids}) {
  const data = event.data?.data();
  const docId = event.params?.docId;
  if (!data || data.settlementModel !== 'driver_net_half_v1' || isSimulatedFiscalSource(data) ||
      data.deleted || data.isDeleted || data.eliminado || data.suppressTelegram ||
      !['service','expense'].includes(data.action) || typeof docId !== 'string' || !/^[\w-]{1,128}$/.test(docId) ||
      typeof data.driverUid !== 'string' || !data.driverUid || data.driverUid.includes('/') ||
      !Number.isSafeInteger(data.amountCents) || data.amountCents <= 0 ||
      !Number.isSafeInteger(data.createdAtMs) || Date.now() - data.createdAtMs >= DAY ||
      data.createdAtMs > Date.now() + 60000) return;
  const kind = data.action;
  if (kind === 'service' && data.paymentId !== 'cashbox_' + docId) return;
  if (kind === 'expense' && (typeof data.category !== 'string' || !data.category.trim())) return;
  const notificationId = hash(kind + ':' + docId);
  return sendToOwner({db,ownerUids,occurredAtMs:data.createdAtMs,iphoneOnly:true,makePayload:async () => {
    const box = (await db.collection('driver_cashboxes').doc(data.driverUid).get()).data();
    return {kind,notificationId,driverName:shortName(box?.driverName),amount:data.amountCents / 100,
      detail:kind === 'expense' ? cashboxExpenseLabel(data.category) : ''};
  }});
}

async function notifyClosure({db,event,ownerUids}) {
  return notify({db,cycleId:event.params?.cycleId,data:event.data?.data(),ownerUids});
}

async function notifyProofCorrection({db,event,ownerUids}) {
  const before = event.data?.before?.data(), data = event.data?.after?.data();
  const previousVersion = before?.reviewVersion ?? 0;
  if (before?.reviewStatus !== 'rejected' || data?.reviewStatus !== 'pending' ||
      before.status !== 'closed' || before.cycleId !== data.cycleId || before.driverUid !== data.driverUid ||
      before.remitted !== data.remitted || !(data.remitted > 0) || isSimulatedFiscalSource(before) ||
      !Number.isSafeInteger(previousVersion) || previousVersion < 0 ||
      !Number.isSafeInteger(data.reviewVersion) || data.reviewVersion !== previousVersion + 1 ||
      !Number.isSafeInteger(data.correctedAtMs) || data.correctedAtMs <= (before.correctedAtMs ?? 0)) return;
  return notify({db,cycleId:event.params?.cycleId,data,ownerUids,correctionVersion:data.reviewVersion});
}

async function notify({db,cycleId,data,ownerUids,correctionVersion}) {
  const occurredAtMs = correctionVersion ? data.correctedAtMs : data?.closedAtMs;
  if (!data || data.status !== 'closed' || isSimulatedFiscalSource(data) ||
      typeof cycleId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(cycleId) ||
      data.cycleId !== cycleId || !Number.isSafeInteger(data.closedAtMs) ||
      occurredAtMs < data.closedAtMs || Date.now()-occurredAtMs >= DAY) return;
  return sendToOwner({db,ownerUids,occurredAtMs,correctionVersion,makePayload:async () => {
    // Include the short name and amounts only in the encrypted payload.
    const driverName = shortName(data.driverName);
    const remitted = Number.isFinite(data.remitted) && data.remitted >= 0 ? data.remitted : null;
    // A missing legacy breakdown should not suppress the closure alert.
    const methods = await paymentBreakdown(db,data,remitted).catch(()=>undefined);
    const payload = {cycleId,driverName,remitted,...methods};
    if (correctionVersion) payload.corrected = true;
    return payload;
  }});
}

async function sendToOwner({db,ownerUids,occurredAtMs,correctionVersion,iphoneOnly=false,makePayload}) {
  try {
    const ref = root(db);
    const vapid = (await ref.get()).data();
    if (!vapid) return;
    const devices = await ref.collection('subscriptions').get();
    const targets = devices.docs.filter(doc => {
      const device = doc.data();
      return ownerUids.has(device.uid) && (iphoneOnly ? appleMobile(device) : device.deviceType === 'mobile');
    });
    if (iphoneOnly && targets.length !== 1) return;
    if (!targets.length) return;
    const payload = await makePayload();
    const results = await Promise.allSettled(targets.map(({ref:sub}) =>
      deliver({db,sub,payload,occurredAtMs,correctionVersion,ownerUids,vapid})));
    if (results.every(r=>r.status === 'fulfilled' && !r.value)) return;
  } catch {} // Cloud Functions logs uncaught errors. Only expose a generic retry signal.
  throw new Error('CLOSURE_PUSH_RETRY');
}

module.exports = {closureAlerts,notifyClosure,notifyProofCorrection,notifyMovement};
