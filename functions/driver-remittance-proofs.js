'use strict';
const {createHash}=require('node:crypto');
const {HttpsError}=require('firebase-functions/v2/https');

const METHODS=['deposit','transfer'];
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
  for (const kind of METHODS) {
    if (command[kind+'Cents']>0) proofs[kind]=await withStorageErrors(kind,()=>archive(bucket,uid,command,kind));
  }
  return proofs;
}

async function adminRemittances({db,bucket,request,assertAdmin}) {
  await assertAdmin(request);
  const {action,driverUid:profileId,remittanceId,kind}=request.data || {};
  if (!validId(profileId) || !['list','proof'].includes(action))
    throw new HttpsError('invalid-argument','Elegí un chofer y una acción.');
  const records=db.collection('driver_remittances');
  if (action==='list') {
    const result=await records.where('driverProfileId','==',profileId).get();
    const items=[];
    for (const doc of result.docs) {
      const {driverProfileId,status,cycleId,closed,depositCents,transferCents,createdAtMs,driverName}=doc.data();
      if (driverProfileId!==profileId || status!=='submitted') continue;
      items.push({id:doc.id,cycleId,status,closed,depositCents,transferCents,createdAtMs,driverName});
    }
    items.sort((a,b)=>b.createdAtMs-a.createdAtMs || a.id.localeCompare(b.id));
    return {items};
  }
  if (typeof remittanceId!=='string' || !/^[a-f0-9]{64}$/.test(remittanceId) || !METHODS.includes(kind))
    throw new HttpsError('invalid-argument','Elegí el comprobante de la rendición.');
  const doc=await records.doc(remittanceId).get();
  const row=doc.data();
  const proof=row?.proofs?.[kind];
  if (!doc.exists || row.driverProfileId!==profileId || row.status!=='submitted' || !validId(row.driverUid) ||
      !validCommand(row) || !row[kind+'Cents'] || !proof ||
      sha256(JSON.stringify([row.driverUid,row.operationId]))!==remittanceId)
    throw new HttpsError('not-found','No encontramos el comprobante de esa rendición.');
  const path=archivePath(row.driverUid,row.operationId,kind);
  if (proof.path!==path || !validGeneration(proof.generation)) invalidProof(kind);
  return withStorageErrors(kind,async()=>{
    const {proof:stored,custom}=await inspect(bucket.file(path,{generation:proof.generation}),path,kind);
    if (Object.keys(stored).some(field=>stored[field]!==proof[field]) ||
        Object.hasOwn(custom,'firebaseStorageDownloadTokens') || custom.binding!==binding(row.driverUid,row,kind))
      invalidProof(kind);
    const bytes=await readBytes(bucket,stored,kind);
    if (sha256(bytes)!==custom.sha256) invalidProof(kind);
    return {base64:bytes.toString('base64'),contentType:stored.contentType};
  });
}

module.exports={getRemittanceProofs,adminRemittances};
