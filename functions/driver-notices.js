'use strict';
const {HttpsError}=require('firebase-functions/v2/https');
const {randomUUID}=require('node:crypto');
const {isTrialDriver}=require('./trial-driver');
const {readDriver,adminPaidExpenses}=require('./driver-cashbox');
const {allocation,initial,settings,calendar,firstName,choose,manualText,why,needsActivity}=require('./notice-policy');
const {writeNotice}=require('./notice-writer');

function fail(code,message){throw new HttpsError(code,message);}
const deny=()=>fail('permission-denied','No se pudo validar la cuenta.');
const invalid=()=>fail('invalid-argument','Revisá los datos del aviso.');
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=128&&!id.includes('/')&&!/^\.+$/.test(id);
const profileData=doc=>doc?.data()||{};
const reader={get:ref=>ref.get()};
const readSettings=snap=>{
  const saved=profileData(snap);
  return {config:settings(saved.config)||initial,version:saved.version||0,manual:saved.manual||[]};
};
function person(doc,isEligibleDriver) {
  if(!doc.exists)return null;
  const raw=doc.data(),uid=raw.authUid||raw.uid||raw.driverUid||raw.choferUid||doc.id;
  if(!validId(uid)||isTrialDriver(uid)||raw.nonFiscalTrial||raw.isAdmin||raw.admin||
    !isEligibleDriver(doc.id,raw))return null;
  const full=String(raw.displayName||raw.nombreCompleto||raw.nombre||raw.username||raw.usuario||'').trim().slice(0,94);
  const name=firstName(full);
  return name?{uid,id:doc.id,full,name}:null;
}
function validDay(d){
  return typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&
    Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
}
function toUser(row){
  const {id,title,body,createdAt,acceptedAt,kind}=row;
  return {id,title,body,createdAt,acceptedAt,kind,seenAt:row.seenAt||0};
}
function example(kind,charge){
  if(!['ready','pending','payment','limit','review'].includes(kind))invalid();
  const type=initial.charges.find(c=>c.id===charge);
  if(['ready','pending'].includes(kind)){
    if(!type)invalid();
    return {kind,charge,title:type.label};
  }
  return {kind,title:{payment:'Registro de cobros',limit:'Último día para el canon',review:'Revisar cobros'}[kind]};
}
async function readSituation({db,driver,box,config,manual,history,now,planning=false}) {
  const {uid,id,name}=driver;
  if((box.driverUid&&box.driverUid!==uid)||(box.driverProfileId&&box.driverProfileId!==id)||box.nonFiscalTrial)deny();
  const t=calendar(now);
  const paid=box.expenseMonth===t.month?{...box.monthlyExpenses}:{};
  const missing=['canon','patente'].filter(c=>!paid[c]&&config.charges.some(item=>item.id===c&&(planning||item.day<=t.day)));
  if(missing.length)Object.assign(paid,await adminPaidExpenses(reader,db,uid,id,t.month,missing));
  if(planning)return Object.fromEntries(allocation(config,box,paid).map(({charge,settled,ready})=>
    [charge.id,settled?'paid':ready?'covered':'pending']));
  const args={now,config,history,manual:manual.filter(m=>m.target==='all'||m.target===id),name,box,paid};
  const selected=choose(args);
  if(needsActivity(args,selected)){
    const rows=await db.collection('driver_cashbox_operations').where('driverUid','==',uid)
      .where('cycleId','==',box.cycleId).orderBy('createdAtMs','desc').limit(500)
      .select('action','cycleId','category','amountCents','createdAtMs').get();
    return choose({...args,expenses:rows.docs.map(d=>d.data())});
  }
  return selected;
}

async function notices({db,request,assertAdmin,isEligibleDriver,key,now=Date.now(),writer=writeNotice}) {
  const startTime=Date.now();
  const actor=request.auth?.uid;
  if(!validId(actor))fail('unauthenticated','Iniciá sesión.');
  const input=request.data||{},action=input.action;
  const admin=!['inbox','accept','seen'].includes(action);
  if(admin)await assertAdmin(request);
  const control=db.collection('explora_notice_settings').doc('current');
  const historyRef=uid=>db.collection('explora_notice_boxes').doc(uid);
  const profiles=db.collection('choferes');
  const t=calendar(now);
  const {config,manual,version}=readSettings(await control.get());
  if(!admin&&!config.live)return {live:false,items:[]};
  if(action==='question')return require('./admin-question').interpret(input.words,key);
  if(action==='coverage'){
    const people=(await profiles.get()).docs.map(d=>person(d,isEligibleDriver)).filter(Boolean);
    const rows=await Promise.all(people.map(async driver=>{
      const box=profileData(await db.collection('driver_cashboxes').doc(driver.uid).get());
      try {
        const result=await readSituation({db,driver,box,config,now,planning:true});
        return {id:driver.id,result};
      } catch(error){if(error.code==='permission-denied')return null;throw error;}
    }));
    return {rows:rows.filter(Boolean),month:t.month};
  }
  if(action==='panel'){
    const people=(await profiles.get()).docs.map(d=>person(d,isEligibleDriver)).filter(Boolean);
    const drivers=await Promise.all(people.map(async d=>{
      const [boxSnap,log]=await Promise.all([db.collection('driver_cashboxes').doc(d.uid).get(),historyRef(d.uid).get()]);
      const history=profileData(log).items||[];
      let event;
      try{ event=await readSituation({db,driver:d,box:profileData(boxSnap),config,manual,history,now}); }
      catch(err){
        if(err.code==='permission-denied')return null;
        throw err;
      }
      return {id:d.id,full:d.full,name:d.name,next:event?.title||'Sin aviso',reason:why(event),
        items:history.slice(0,30).map(toUser)};
    }));
    return {drivers:drivers.filter(Boolean).sort((a,b)=>a.full.localeCompare(b.full,'es')),config,version,today:t.date,
      manual:manual.filter(m=>m.end>=t.date)};
  }
  if(['save','publish','withdraw'].includes(action)){
    const next=settings(input.config);
    if(action==='save'&&(!next||(!config.live&&next.live&&input.confirmLive!==true)))invalid();
    let message;
    if(action==='publish'){
      if(!config.live)fail('failed-precondition','La vista previa no envía avisos.');
      const {target,start,end}=input;
      const body=manualText(input.body);
      if(!body||!validDay(start)||!validDay(end)||start<t.date||end<start||
        Date.parse(end)-Date.parse(start)>31*86400000)invalid();
      if(target!=='all'&&(!validId(target)||!person(await profiles.doc(target).get(),isEligibleDriver)))invalid();
      message={id:'manual-'+randomUUID(),target,body,start,end};
    }
    return db.runTransaction(async tx=>{
      const prev=readSettings(await tx.get(control));
      if(prev.version!==input.version||prev.version!==version)
        fail('aborted','La configuración cambió. Actualizá antes de continuar.');
      const active=prev.manual.filter(m=>m.end>=t.date&&(action!=='withdraw'||m.id!==input.id));
      if(message)active.push(message);
      if(active.length>30)fail('resource-exhausted','Ya hay 30 avisos programados.');
      const result={version:version+1,config:action==='save'?next:prev.config,manual:active};
      tx.set(control,{...result,updatedAt:now,updatedBy:actor});
      return result;
    });
  }
  if(!['preview','inbox','accept','seen'].includes(action))invalid();
  if(admin&&!validId(input.driver))invalid();
  const profile=admin?await profiles.doc(input.driver).get():await readDriver(reader,db,actor);
  const driver=person(profile,isEligibleDriver);
  if(!driver||(!admin&&(driver.uid!==actor||request.auth.token?.admin||request.auth.token?.isAdmin)))deny();
  const {uid,name}=driver;
  const [admin1,admin2]=await Promise.all(['admins','administradores'].map(collection=>db.collection(collection).doc(uid).get()));
  if(admin1.exists||admin2.exists)deny();
  const ref=historyRef(uid);
  if(action==='accept'||action==='seen'){
    return db.runTransaction(async tx=>{
      const log=profileData(await tx.get(ref)),items=log.items||[];
      const row=items.find(i=>i.id===input.id);
      if(!row)fail('not-found','No se encontró el aviso.');
      const field=action==='seen'?'seenAt':'acceptedAt';
      if(!row[field]){
        row.seenAt=row.seenAt||now;
        row[field]=now;
        tx.set(ref,{...log,items});
      }
      return {seenAt:row.seenAt,acceptedAt:row.acceptedAt};
    });
  }
  const boxRef=db.collection('driver_cashboxes').doc(uid);
  const [boxSnap,log]=await Promise.all([boxRef.get(),ref.get()]);
  const box=profileData(boxSnap),history=profileData(log).items||[];
  const inbox=(event,items)=>({live:true,currentId:event?.id||'',
    items:items.filter(r=>r.acceptedAt||r.id===event?.id).slice(0,30).map(toUser)});
  const event=admin&&input.kind&&input.kind!=='auto'?example(input.kind,input.charge):
    await readSituation({db,driver,box,history,config,manual,now});
  if(!event)return admin?{item:null,explanation:why(null)}:inbox(null,history);
  const found=history.find(i=>i.id===event.id);
  if(!admin&&found)return inbox(event,history);
  const lease=randomUUID();
  // A single delivery per event, even on two phones. No API calls inside a transaction.
  if(!admin){
    const result=await db.runTransaction(async tx=>{
      const state=profileData(await tx.get(ref));
      const items=state.items||[];
      if(items.some(r=>r.id===event.id))return inbox(event,items);
      if((state.until||0)>now)return {...inbox(null,items),retry:true};
      tx.set(ref,{...state,lease,until:now+17000});
      return null;
    });
    if(result)return result;
  }
  const result=await writer({event,config,history,key});
  const row={id:event.id||'sample',kind:event.kind,charge:event.charge||'',date:t.date,title:event.title,
    ...(event.cycleId?{cycleId:event.cycleId}:{}),...result,body:result.template.replace('{nombre}',name),createdAt:now,acceptedAt:0};
  if(admin)return {item:{...toUser(row),source:row.source,reason:row.reason},explanation:event.id?why(event):''};
  return db.runTransaction(async tx=>{
    const locked=profileData(await tx.get(ref)),items=locked.items||[];
    if(locked.lease!==lease)return {...inbox(null,items),retry:true};
    const [latest,latestBox,currentProfile]=await Promise.all([tx.get(control),tx.get(boxRef),tx.get(profile.ref)]);
    const state=readSettings(latest),updated=profileData(latestBox);
    const personNow=person(currentProfile,isEligibleDriver);
    if(!state.config.live||state.version!==version||updated.cycleId!==box.cycleId||
      updated.revision!==box.revision||personNow?.uid!==uid||personNow?.name!==name||
      calendar(now+(Date.now()-startTime)).date!==t.date){
      tx.set(ref,{items});
      return {live:false,items:[],retry:state.config.live};
    }
    if(items.some(i=>i.id===row.id&&i.acceptedAt)){tx.set(ref,{items});return inbox(null,items);}
    const next=[row,...items.filter(i=>i.id!==row.id)].slice(0,120);
    tx.set(ref,{items:next});
    return inbox(event,next);
  });
}
module.exports={notices,readSituation};
