'use strict';
const assert = require('node:assert/strict');
const {
  createECDH,createDecipheriv,createHmac,randomBytes,randomUUID
} = require('node:crypto');
const {closureAlerts,notifyClosure,notifyProofCorrection} = require('../driver-closure-push');

const apple = 'https://web.push.apple.com/device_test-token';
function browser(endpoint=apple) {
  const ecdh = createECDH('prime256v1');
  const ua = ecdh.generateKeys(), auth = randomBytes(16);
  const keys = {p256dh:ua.toString('base64url'),auth:auth.toString('base64url')};
  return {ecdh,ua,auth,subscription:{endpoint,keys,expirationTime:null}};
}
function memory() {
  const ownerUids = new Set(['owner']);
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
    orderBy(field,direction) {
      return {limit:n=>({get:async()=>{
        const {docs}=await this.get();
        docs.sort((a,b)=>(a.data()[field]-b.data()[field])*(direction==='desc'?-1:1));
        return {docs:docs.slice(0,n)};
      }})};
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
  const add = dev=>call({action:'subscribe',subscription:dev.subscription,deviceType:'mobile'});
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
  return {db,ownerUids,data,call,add,key,close,correct};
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

module.exports = {memory,browser,apple,decrypt};
