'use strict';
const {createHash}=require('node:crypto');
const {HttpsError}=require('firebase-functions/v2/https');

const METHODS=['deposit','transfer'];
const proofKinds=row=>METHODS.filter(kind=>row[kind+'Cents']>0);
const MAX_BYTES=10*1024*1024;
const validId=id=>typeof id==='string' && id.length>0 && id.length<=128 && id===id.trim() &&
  !/[\u0000-\u001f/\\]/.test(id) && !['.','..'].includes(id);
const validKey=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const validGeneration=g=>typeof g==='string' && /^[1-9]\d*$/.test(g) && Number.isSafeInteger(Number(g));
const sha256=data=>createHash('sha256').update(data).digest('hex');
const md5=data=>createHash('md5').update(data).digest('base64');
const archivePath=(uid,operationId,kind)=>`driver_remittances/${uid}/${operationId}/${kind}`;
const binding=(uid,{operationId,cycleId,depositCents,transferCents},kind)=>
  sha256(JSON.stringify([uid,operationId,cycleId,depositCents,transferCents,kind]));
const signatures=new Map([
  ['image/jpeg',bytes=>bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))],
  ['image/png',bytes=>bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))],
  ['image/webp',bytes=>bytes.toString('latin1',0,4)==='RIFF' && bytes.toString('latin1',8,12)==='WEBP'],
  ['application/pdf',bytes=>bytes.toString('latin1',0,5)==='%PDF-']
]);

function validCommand({operationId,cycleId,depositCents,transferCents}) {
  return validKey(operationId) && validKey(cycleId) &&
    [depositCents,transferCents].every(value=>Number.isSafeInteger(value) && value>=0) &&
    Number.isSafeInteger(depositCents+transferCents) && depositCents+transferCents>0;
}

function invalidProof(method) {
  throw new HttpsError('failed-precondition','Revisá el comprobante. Adjuntá un JPG, PNG, WebP o PDF de hasta 10 MB.',
    {reason:'remittance-proof-invalid',method});
}

async function withStorageErrors(method,fn) {
  try { return await fn(); }
  catch (error) {
    if (error instanceof HttpsError) throw error;
    if (Number(error.code)===404) throw new HttpsError('failed-precondition','No encontramos el comprobante.',
      {reason:'remittance-proof-missing',method});
    throw new HttpsError('unavailable','No pudimos verificar el comprobante. Volvé a intentar.');
  }
}

async function inspect(file,path,kind) {
  const [meta]=await file.getMetadata();
  const {generation,contentType,md5Hash,contentEncoding}=meta;
  const size=Number(meta.size);
  if (!validGeneration(generation) || !signatures.has(contentType) || !Number.isSafeInteger(size) ||
      size<=0 || size>MAX_BYTES || (contentEncoding && contentEncoding!=='identity') ||
      typeof md5Hash!=='string' || !/^[A-Za-z0-9+/]{22}==$/.test(md5Hash)) invalidProof(kind);
  return {proof:{path,generation,contentType,size,md5Hash},custom:meta.metadata || {}};
}

// Download exactly the generation whose size and type were checked, even if
// the driver overwrites the temporary upload between these two requests.
async function readBytes(bucket,proof,kind) {
  const {path,generation,size,contentType,md5Hash}=proof;
  const [bytes]=await bucket.file(path,{generation}).download({validation:'crc32c',decompress:false});
  if (bytes.length!==size || md5(bytes)!==md5Hash || !signatures.get(contentType)(bytes)) invalidProof(kind);
  return bytes;
}

async function archive(bucket,uid,command,kind) {
  const source=`comprobantes/${uid}/rendiciones/${command.operationId}/${kind}`;
  const {proof:upload}=await inspect(bucket.file(source),source,kind);
  const bytes=await readBytes(bucket,upload,kind);
  const path=archivePath(uid,command.operationId,kind);
  const file=bucket.file(path);
  const metadata={sha256:sha256(bytes),binding:binding(uid,command,kind)};
  // Never copy client-controlled metadata, especially Firebase download tokens.
  let retry=false;
  try {
    await file.save(bytes,{resumable:false,validation:'crc32c',preconditionOpts:{ifGenerationMatch:0},
      metadata:{contentType:upload.contentType,cacheControl:'private, no-store',metadata}});
  } catch (error) {
    if (Number(error.code)!==412) throw error;
    retry=true;
  }
  const {proof,custom}=await inspect(file,path,kind);
  if (Object.hasOwn(custom,'firebaseStorageDownloadTokens') || custom.binding!==metadata.binding ||
      custom.sha256!==metadata.sha256 || proof.contentType!==upload.contentType || proof.size!==upload.size ||
      proof.md5Hash!==upload.md5Hash || (retry && sha256(await readBytes(bucket,proof,kind))!==metadata.sha256)) {
    throw new HttpsError('already-exists','El comprobante guardado no coincide con esta rendición.',
      {reason:'remittance-proof-conflict',method:kind});
  }
  return proof;
}

async function getRemittanceProofs(bucket,uid,command) {
  if (!validId(uid) || !validCommand(command || {})) throw new HttpsError('invalid-argument','Revisá la rendición.');
  const proofs={};
  for (const kind of proofKinds(command)) {
    proofs[kind]=await withStorageErrors(kind,()=>archive(bucket,uid,command,kind));
  }
  return proofs;
}

// Older closures have no profile ID or payment split. Check the owners
// and the entire set of submitted remittances, including legacy partials.
async function checkedClosure(db,tx,profileId,cycleId) {
  const ref=db.collection('driver_cashbox_closures').doc(cycleId);
  const closed=(await tx.get(ref)).data();
  if (closed?.status!=='closed' || closed.cycleId!==cycleId || !validId(closed.driverUid) ||
      (closed.driverProfileId!=null && closed.driverProfileId!==profileId))
    throw new HttpsError('not-found','No encontramos ese cierre del chofer.');
  const invalid=()=>new HttpsError('failed-precondition','Los comprobantes no coinciden con el cierre.',
    {reason:'remittance-review-mismatch'});
  const total=Math.round(closed.remitted*100);
  if (!Number.isSafeInteger(total) || total<=0 || total/100!==closed.remitted) throw invalid();
  const {docs}=await tx.get(db.collection('driver_remittances').where('cycleId','==',cycleId));
  let deposit=0,transfer=0;
  for (const doc of docs) {
    const row=doc.data();
    const upload=row.proofOperationId ?? row.operationId;
    if (row.driverProfileId!==profileId || row.driverUid!==closed.driverUid || !validKey(upload) ||
        row.status!=='submitted' || !validCommand(row) || row.amountCents!==row.depositCents+row.transferCents ||
        sha256(JSON.stringify([row.driverUid,row.operationId]))!==doc.id) throw invalid();
    for (const method of proofKinds(row)) {
      const proof=row.proofs?.[method];
      if (proof?.path!==archivePath(row.driverUid,upload,method) || !validGeneration(proof.generation)) throw invalid();
    }
    deposit+=row.depositCents;
    transfer+=row.transferCents;
  }
  if (deposit+transfer!==total || (closed.depositCents!=null && deposit!==closed.depositCents) ||
      (closed.transferCents!=null && transfer!==closed.transferCents)) throw invalid();
  return {ref,closed,docs};
}

// Neither an acceptance nor a rejection can reopen a closed cycle, mutate
// the payments or debit the current cashbox.
async function reviewClosure({db,profileId,cycleId,decision,reviewVersion=0,adminUid}) {
  if (!validKey(cycleId) || !['accepted','rejected'].includes(decision) ||
      !Number.isSafeInteger(reviewVersion) || reviewVersion<0)
    throw new HttpsError('invalid-argument','Elegí el cierre y una decisión válida.');
  return db.runTransaction(async tx=>{
    const {ref,closed,docs}=await checkedClosure(db,tx,profileId,cycleId);
    if ((closed.reviewVersion??0)!==reviewVersion)
      throw new HttpsError('aborted','Cambiaron los comprobantes. Volvé a revisar el cierre.',
        {reason:'remittance-review-stale'});
    const result={cycleId,reviewStatus:decision};
    if (closed.reviewStatus===decision) return result;
    if (closed.reviewStatus && closed.reviewStatus!=='pending')
      throw new HttpsError('failed-precondition','Ese cierre ya se resolvió con otra decisión.',
        {reason:'remittance-already-reviewed',reviewStatus:closed.reviewStatus});
    const now=Date.now();
    if (decision==='rejected') {
      const boxRef=db.collection('driver_cashboxes').doc(closed.driverUid);
      const box=(await tx.get(boxRef)).data();
      if (box?.driverUid!==closed.driverUid || (box.driverProfileId && box.driverProfileId!==profileId))
        throw new HttpsError('failed-precondition','No encontramos la caja actual del chofer.');
      const corrections=docs.map(doc=>{
        const {depositCents,transferCents}=doc.data();
        return {cycleId,remittanceId:doc.id,depositCents,transferCents,closedAtMs:closed.closedAtMs,reviewVersion};
      });
      tx.update(boxRef,{proofCorrections:[...(box.proofCorrections||[]),...corrections],
        sequence:(box.sequence??box.revision)+1,updatedAtMs:now});
    }
    tx.update(ref,{reviewStatus:decision,reviewVersion,reviewedByUid:adminUid,reviewedAtMs:now});
    return result;
  });
}

async function adminRemittances({db,bucket,request,assertAdmin}) {
  const adminUid=await assertAdmin(request);
  const {action,driverUid:profileId,remittanceId,kind,cycleId,decision,reviewVersion}=request.data || {};
  if (!validId(profileId) || !['list','proof','review'].includes(action) ||
      (cycleId!==undefined && !validKey(cycleId)))
    throw new HttpsError('invalid-argument','Elegí un chofer y una acción.');
  const records=db.collection('driver_remittances');
  if (action==='review') return reviewClosure({db,profileId,cycleId,decision,reviewVersion,adminUid});
  if (action==='list') {
    // Read the revision alongside the exact remittances being displayed.
    const [result,closure]=cycleId ? await db.runTransaction(tx=>Promise.all([
      tx.get(records.where('cycleId','==',cycleId)),tx.get(db.collection('driver_cashbox_closures').doc(cycleId))
    ])) : [await records.where('driverProfileId','==',profileId).get()];
    const review=closure?.data();
    const items=[];
    for (const doc of result.docs) {
      const {driverProfileId,driverUid,status,cycleId,closed,depositCents,transferCents,createdAtMs,driverName}=doc.data();
      if (driverProfileId!==profileId || status!=='submitted' ||
          (review && (review.driverUid!==driverUid || (review.driverProfileId && review.driverProfileId!==profileId)))) continue;
      items.push({id:doc.id,cycleId,status,closed,depositCents,transferCents,createdAtMs,driverName,
        ...(review?{reviewVersion:review.reviewVersion??0,reviewStatus:review.reviewStatus||'pending'}:{})});
    }
    items.sort((a,b)=>b.createdAtMs-a.createdAtMs || a.id.localeCompare(b.id));
    return {items};
  }
  if (typeof remittanceId!=='string' || !/^[a-f0-9]{64}$/.test(remittanceId) || !METHODS.includes(kind))
    throw new HttpsError('invalid-argument','Elegí el comprobante de la rendición.');
  const doc=await records.doc(remittanceId).get();
  const row=doc.data();
  const proof=row?.proofs?.[kind];
  if (!doc.exists || row.driverProfileId!==profileId || (cycleId && row.cycleId!==cycleId) ||
      row.status!=='submitted' || !validId(row.driverUid) ||
      !validCommand(row) || !proofKinds(row).includes(kind) || !proof ||
      sha256(JSON.stringify([row.driverUid,row.operationId]))!==remittanceId)
    throw new HttpsError('not-found','No encontramos el comprobante de esa rendición.');
  const operationId=row.proofOperationId ?? row.operationId;
  const path=archivePath(row.driverUid,operationId,kind);
  if (!validKey(operationId) || proof.path!==path || !validGeneration(proof.generation)) invalidProof(kind);
  return withStorageErrors(kind,async()=>{
    const {proof:stored,custom}=await inspect(bucket.file(path,{generation:proof.generation}),path,kind);
    if (Object.keys(stored).some(field=>stored[field]!==proof[field]) ||
        Object.hasOwn(custom,'firebaseStorageDownloadTokens') || custom.binding!==binding(row.driverUid,{...row,operationId},kind))
      invalidProof(kind);
    const bytes=await readBytes(bucket,stored,kind);
    if (sha256(bytes)!==custom.sha256) invalidProof(kind);
    return {base64:bytes.toString('base64'),contentType:stored.contentType};
  });
}

module.exports={getRemittanceProofs,adminRemittances,checkedClosure,proofKinds};
