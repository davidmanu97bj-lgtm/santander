'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {HttpsError}=require('firebase-functions/v2/https');
const memoryDb=require('./memory-firestore');
const {getRemittanceProofs,adminRemittances}=require('../driver-remittance-proofs');
const {driverCashbox}=require('../driver-cashbox');

const uid='auth-01',profile='profile-01',operationId='op-01';
const command={operationId,cycleId:'cycle-01',depositCents:3000,transferCents:0};
const id=createHash('sha256').update(JSON.stringify([uid,operationId])).digest('hex');
const source=kind=>`comprobantes/${uid}/rendiciones/${operationId}/${kind}`;
const dest=kind=>`driver_remittances/${uid}/${operationId}/${kind}`;
const jpg=Buffer.from('ffd8ffe00102ffd9','hex'),pdf=Buffer.from('%PDF-1.4\n%%EOF');
const png=Buffer.from('89504e470d0a1a0a01020304','hex'),webp=Buffer.from('RIFF0000WEBPVP8 ');
const md5=bytes=>createHash('md5').update(bytes).digest('base64');
const code=value=>error=>error.code===value;
const reason=value=>error=>error.details?.reason==='remittance-proof-'+value;
const failure=code=>Object.assign(new Error('private storage error'),{code});

// Keep all generations so the tests can overwrite a temporary upload mid-read.
function storage() {
  const objects=new Map(),reads=[],writes=[];
  let serial=1700000000000000;
  function put(path,bytes=jpg,contentType='image/jpeg',extra={}) {
    const generation=String(++serial);
    const object={bytes,meta:{generation,contentType,size:String(bytes.length),md5Hash:md5(bytes),
      metadata:{firebaseStorageDownloadTokens:'untrusted-token'},...extra}};
    objects.set(path,object);
    objects.set(path+'#'+generation,object);
    return object;
  }
  const bucket={file(path,{generation}={}) {
    function lookup() {
      const entry=objects.get(generation ? path+'#'+generation : path);
      if (!entry) throw failure(404);
      return entry;
    }
    return {
      async getMetadata() {
        reads.push({path,generation});
        const {meta}=lookup();
        bucket.onMetadata?.(path);
        return [meta];
      },
      async download(options) {
        reads.push({path,generation,options});
        return [lookup().bytes];
      },
      async save(bytes,options) {
        writes.push({path,options});
        if (objects.has(path)) throw failure(412);
        put(path,Buffer.from(bytes),options.metadata.contentType,options.metadata);
      }
    };
  }};
  return {bucket,put,reads,writes,objects,submit:(data=command)=>getRemittanceProofs(bucket,uid,data)};
}

function setup() {
  const fixture=storage(),db=memoryDb(),collection=db.collection;
  db.collection=name=>{
    const c=collection(name);
    return {...c,where:(...args)=>{
      const q=c.where(...args);
      return {...q,get:()=>db.runTransaction(tx=>tx.get(q))};
    }};
  };
  const admin=(data,caller='admin')=>adminRemittances({db,bucket:fixture.bucket,
    request:{auth:{uid:caller},data:{driverUid:profile,...data}},
    assertAdmin:async request=>{
      if (request.auth.uid!=='admin') throw new HttpsError('permission-denied','Acceso denegado.');
      return request.auth.uid;
    }});
  return {...fixture,db,admin};
}

test('archiva por medio en rutas privadas, con generaciones, metadatos limpios y hashes de los bytes',async()=>{
  const {put,reads,writes,objects,submit}=storage();
  const first=put(source('deposit')),second=put(source('transfer'),pdf,'application/pdf');
  const proofs=await submit({...command,transferCents:1000});
  assert.equal(writes.length,2);
  for (const [kind,upload] of [['deposit',first],['transfer',second]]) {
    const path=dest(kind),file=objects.get(path);
    assert.deepEqual(proofs[kind],{path,generation:file.meta.generation,contentType:upload.meta.contentType,
      size:upload.bytes.length,md5Hash:md5(upload.bytes)});
    assert.notEqual(file.meta.generation,upload.meta.generation);
    assert.deepEqual(file.bytes,upload.bytes);
    assert.equal(file.meta.metadata.firebaseStorageDownloadTokens,undefined);
    assert.equal(file.meta.metadata.sha256,createHash('sha256').update(upload.bytes).digest('hex'));
    assert.match(file.meta.cacheControl,/private/);
    assert.deepEqual(writes.find(w=>w.path===path).options.preconditionOpts,{ifGenerationMatch:0});
    const read=reads.find(r=>r.path===source(kind) && r.options);
    assert.equal(read.generation,upload.meta.generation);
    assert.equal(read.options.decompress,false);
  }
});

test('no busca comprobante sin importe y acepta PNG y WebP',async()=>{
  for (const [bytes,type] of [[png,'image/png'],[webp,'image/webp']]) {
    const {put,submit,reads}=storage();
    put(source('transfer'),bytes,type);
    const proofs=await submit({...command,depositCents:0,transferCents:1000});
    assert.deepEqual(Object.keys(proofs),['transfer']);
    assert.equal(proofs.transfer.contentType,type);
    assert.ok(reads.every(r=>r.path.endsWith('/transfer')));
  }
});

test('rechaza rutas e importes inválidos antes de acceder a Storage',async()=>{
  const {submit,reads,bucket}=storage();
  for (const fields of [{operationId:'../otra'},{cycleId:'x/y'},{depositCents:-30},{transferCents:1.5},
    {depositCents:0},{depositCents:Number.MAX_SAFE_INTEGER,transferCents:1}])
    await assert.rejects(submit({...command,...fields}),code('invalid-argument'));
  await assert.rejects(getRemittanceProofs(bucket,'../otra',command),code('invalid-argument'));
  assert.deepEqual(reads,[]);
});

test('valida existencia, tamaño, codificación y generación antes de descargar',async()=>{
  const {submit,put,reads,writes}=storage();
  await assert.rejects(submit(),reason('missing'));
  for (const invalid of [{size:'0'},{size:String(10*1024*1024+1)},{contentEncoding:'gzip'},
    {generation:'-2'},{generation:'1e6'},{md5Hash:'invalid'},{contentType:'image/svg+xml'}]) {
    put(source('deposit'),jpg,'image/jpeg',invalid);
    await assert.rejects(submit(),reason('invalid'));
  }
  assert.ok(!reads.some(r=>r.options));
  assert.deepEqual(writes,[]);
});

test('cada medio admite 10 MiB completos',async()=>{
  const {put,submit}=storage();
  const full=Buffer.alloc(10*1024*1024);
  jpg.copy(full);
  put(source('deposit'),full);
  assert.equal((await submit()).deposit.size,full.length);
});

test('rechaza MIME falsificado, cuerpo truncado y MD5 diferente',async()=>{
  const {submit,put,writes}=storage();
  for (const type of ['image/jpeg','image/png','image/webp','application/pdf']) {
    put(source('deposit'),Buffer.from('RIFFabcdFAKE'),type);
    await assert.rejects(submit(),reason('invalid'));
  }
  put(source('deposit'),jpg,'image/jpeg',{size:'1'});
  await assert.rejects(submit(),reason('invalid'));
  put(source('deposit'),jpg,'image/jpeg',{md5Hash:md5(pdf)});
  await assert.rejects(submit(),reason('invalid'));
  assert.deepEqual(writes,[]);
});

test('no sigue cambios del archivo de origen y no reemplaza un archivo archivado en reintentos',async()=>{
  const {bucket,put,submit,objects}=storage();
  put(source('deposit'));
  bucket.onMetadata=path=>{if (path===source('deposit')) put(path,pdf,'application/pdf');};
  const initial=await submit();
  assert.deepEqual(objects.get(dest('deposit')).bytes,jpg);
  delete bucket.onMetadata;
  await assert.rejects(submit(),reason('conflict'));
  put(source('deposit'));
  assert.deepEqual(await submit(),initial);
  await assert.rejects(submit({...command,depositCents:100}),reason('conflict'));
  await assert.rejects(submit({...command,cycleId:'another'}),reason('conflict'));
  const archived=objects.get(dest('deposit'));
  assert.equal(archived.meta.generation,initial.deposit.generation);
  archived.meta.metadata.firebaseStorageDownloadTokens='bad';
  await assert.rejects(submit(),reason('conflict'));
  delete archived.meta.metadata.firebaseStorageDownloadTokens;
  archived.bytes=pdf;
  await assert.rejects(submit(),reason('invalid'));
});

test('reintenta después de faltar el segundo archivo sin duplicar el primero',async()=>{
  const {put,submit,objects}=storage();
  const both={...command,transferCents:1200};
  put(source('deposit'));
  await assert.rejects(submit(both),e=>reason('missing')(e) && e.details.method==='transfer');
  const original=objects.get(dest('deposit')).meta.generation;
  put(source('transfer'),pdf,'application/pdf');
  const [a,b]=await Promise.all([submit(both),submit(both)]);
  assert.equal(a.deposit.generation,original);
  assert.deepEqual(a,b);
});

test('el administrador es obligatorio antes de leer o validar y se rechazan acciones y rutas inválidas',async()=>{
  const {admin,reads}=setup();
  for (const action of ['list','proof']) await assert.rejects(admin({action},uid),code('permission-denied'));
  for (const data of [{action:'list',driverUid:'../other'},{action:'delete'},
    {action:'proof',kind:'../test',remittanceId:id},{action:'proof',kind:'deposit',remittanceId:'../other'}])
    await assert.rejects(admin(data),code('invalid-argument'));
  assert.deepEqual(reads,[]);
});

test('lista solo las rendiciones presentadas del perfil en orden descendente sin exponer metadatos',async()=>{
  const {admin,db,reads}=setup();
  const row={driverProfileId:profile,driverUid:uid,proofs:{deposit:{path:'hidden'}},operationId,
    cycleId:'cycle',status:'submitted',closed:false,depositCents:100,transferCents:0,createdAtMs:1,driverName:'Ana'};
  const insert=(key,fields)=>db.data.set('driver_remittances/'+key,{...row,...fields});
  insert('old',{});
  insert('new',{createdAtMs:8,closed:true});
  insert('deleted',{status:'deleted'});
  insert('other',{driverProfileId:'other'});
  const summary={cycleId:'cycle',status:'submitted',closed:false,depositCents:100,transferCents:0,
    createdAtMs:1,driverName:'Ana'};
  assert.deepEqual(await admin({action:'list'}),{items:[{id:'new',...summary,createdAtMs:8,closed:true},{id:'old',...summary}]});
  assert.deepEqual(await admin({action:'list',driverUid:uid}),{items:[]});
  assert.deepEqual(reads,[]);
  assert.equal(db.data.size,4);
});

test('admin obtiene solo la generación registrada y rechaza perfiles, rutas, comprobantes o hashes alterados',async()=>{
  const {admin,db,reads,submit,objects,put}=setup();
  put(source('deposit'));
  const proofs=await submit();
  const row={...command,driverProfileId:profile,driverUid:uid,status:'submitted',proofs};
  db.data.set('driver_remittances/'+id,row);
  const proof=fields=>admin({action:'proof',kind:'deposit',remittanceId:id,...fields});
  reads.length=0;
  await assert.rejects(proof({driverUid:'another'}),code('not-found'));
  await assert.rejects(proof({kind:'transfer'}),code('not-found'));
  for (const fields of [{driverUid:'other'},{operationId:'other'},{status:'void'}]) {
    db.data.set('driver_remittances/'+id,{...row,...fields});
    await assert.rejects(proof(),code('not-found'));
  }
  db.data.set('driver_remittances/'+id,row);
  const saved=proofs.deposit;
  proofs.deposit={...saved,path:source('deposit')};
  await assert.rejects(proof(),reason('invalid'));
  assert.deepEqual(reads,[]);
  const archived=objects.get(dest('deposit'));
  put(dest('deposit'),pdf,'application/pdf');
  proofs.deposit=saved;
  assert.deepEqual(await proof(),{base64:jpg.toString('base64'),contentType:'image/jpeg'});
  assert.ok(reads.every(read=>read.generation===saved.generation));
  proofs.deposit={...saved,md5Hash:md5(pdf)};
  await assert.rejects(proof(),reason('invalid'));
  proofs.deposit=saved;
  archived.meta.metadata.sha256='tampered';
  await assert.rejects(proof(),reason('invalid'));
});

test('caja y administrador usan la misma rendición y el reintento de cierre no vuelve a leer Storage',async()=>{
  const {admin,db,reads,bucket,put}=setup();
  db.data.set('choferes/'+profile,{authUid:uid,uid,nombre:'Ana',activo:true,role:'driver'});
  const call=data=>driverCashbox({db,request:{auth:{uid},data},isEligibleDriver:()=>true,
    getRemittanceProofs:(owner,cmd)=>getRemittanceProofs(bucket,owner,cmd)});
  const box=await call({action:'get'});
  const next=await call({action:'service',cycleId:box.cycleId,revision:box.revision,operationId:'trip',amount:100,
    origin:{id:'place-0',source:'catalog'},destination:{id:'place-1',source:'catalog'}});
  const data={...command,action:'remit',cycleId:next.cycleId,revision:next.revision,transferCents:2000};
  put(source('deposit'));
  put(source('transfer'),pdf,'application/pdf');
  const closed=await call(data);
  assert.notEqual(closed.cycleId,next.cycleId);
  reads.length=0;
  await call(data);
  assert.deepEqual(reads,[]);
  const {items}=await admin({action:'list'});
  assert.equal(items.length,1);
  assert.equal(items[0].id,id);
  assert.equal(items[0].closed,true);
  assert.deepEqual(await admin({action:'proof',kind:'transfer',remittanceId:id}),
    {base64:pdf.toString('base64'),contentType:'application/pdf'});
});
