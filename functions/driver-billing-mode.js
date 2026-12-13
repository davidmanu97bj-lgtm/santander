'use strict';
const {createHash} = require('node:crypto');
const {Timestamp} = require('firebase-admin/firestore');
const {HttpsError} = require('firebase-functions/v2/https');
const {validCuit,validDate,localDate} = require('./arca-invoice');
const {activeExpense,validMonth} = require('./monthly-expense-policy.mjs');
const {rentalSettlement,rentalBasis} = require('./rental-settlement');
const {isTrialDriver} = require('./trial-driver');

// All fiscal details and monthly totals are server-only. The live cashbox
// exposes the mode, version and (only for the trial account) the trial flag.
const MODES='driver_billing_modes', CUITS='driver_billing_cuits';
const MONTHS='driver_rental_months', SOURCES='driver_rental_invoices';
const key=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const monthKey=(uid,month)=>key(uid,month);
const invoiceKey=(cuit,month)=>'rental_'+key(cuit,month);
const fail=(message,code='failed-precondition')=>{throw new HttpsError(code,message);};
const monthEnd=month=>new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
const dateAt=ms=>localDate(new Date(ms));
const validId=id=>typeof id==='string' && id.length<=128 && !!id.trim() && id===id.trim() &&
  !/[\u0000-\u001f/]/.test(id) && !['.','..'].includes(id);
const sameCustomer=(a,b)=>['documentNumber','name','address','vatCondition'].every(field=>a?.[field]===b?.[field]);
const requirement='Para habilitar el alquiler, verificá el régimen, el punto de venta y la autorización de emisión de ARCA para este chofer.';

function receiver(input) {
  const clean=value=>typeof value==='string' ? value.trim().replace(/\s+/g,' ') : '';
  const documentNumber=clean(input.cuit).replace(/[ .-]/g,'');
  const name=clean(input.name), address=clean(input.address), vatCondition=input.vatCondition;
  if (!/^[23]\d{10}$/.test(documentNumber) || !validCuit(documentNumber))
    fail('Ingresá un CUIT válido para el chofer.','invalid-argument');
  if (name.length<2 || name.length>160 || address.length<4 || address.length>200 ||
      !['registered','monotributo','exempt'].includes(vatCondition))
    fail('Completá el nombre fiscal, el domicilio y la condición frente al IVA.','invalid-argument');
  return {name,address,documentNumber,vatCondition};
}

// A missing private setting normally means per-service invoicing. A trial UID
// must never fall back to that default, nor may a normal UID opt out of ARCA.
function checkedTrial(uid,setting) {
  const trial=isTrialDriver(uid);
  if (trial ? (setting?.nonFiscalTrial!==true || setting.mode!=='rental' || setting.version!==1 ||
      setting.driverUid!==uid || setting.driverProfileId!==uid || setting.customer!==null ||
      !Number.isSafeInteger(setting.updatedAtMs) || setting.updatedAtMs<=0) : setting?.nonFiscalTrial)
    fail('Revisá la configuración de la cuenta de prueba.');
  return trial;
}

async function readDriverBillingMode({db,tx,uid}) {
  const saved=(await tx.get(db.collection(MODES).doc(uid))).data();
  checkedTrial(uid,saved);
  if (!saved) return {mode:'service',version:0};
  if (!['service','rental'].includes(saved.mode) || saved.driverUid && saved.driverUid!==uid)
    fail('Revisá la configuración de facturación del chofer.');
  return saved;
}

async function resolveDriver(db,tx,id,isEligibleDriver) {
  const profiles=db.collection('choferes');
  const profile=(await tx.get(profiles.doc(id))).data();
  if (!profile) fail('No se encontró el chofer.','not-found');
  const uid=profile.authUid || profile.uid || id;
  if (!validId(uid) || (isTrialDriver(id) && id!==uid) || (profile.authUid && profile.uid && profile.authUid!==profile.uid) ||
      profile.admin===true || profile.isAdmin===true || !await isEligibleDriver(id,profile))
    fail('Seleccioná un chofer activo sin permisos de administración.');
  const [admin,administrator,user,direct,byAuth,byUid]=await Promise.all([
    tx.get(db.collection('admins').doc(uid)),tx.get(db.collection('administradores').doc(uid)),
    tx.get(db.collection('usuarios').doc(uid)),uid===id?null:tx.get(profiles.doc(uid)),
    tx.get(profiles.where('authUid','==',uid).limit(2)),tx.get(profiles.where('uid','==',uid).limit(2))
  ]);
  if (admin.exists || administrator.exists || direct?.exists ||
      (user.exists && !await isEligibleDriver(uid,user.data())) ||
      [...byAuth.docs,...byUid.docs].some(doc=>doc.id!==id))
    fail('No se pudo verificar una única cuenta de chofer activa.');
  return uid;
}

// Receipts survive cashbox closures. A second copy may also exist in gastos
// for an admin expense, so only count the immutable cashbox operation.
async function monthSettlement(db,tx,data) {
  const {month,driverUid:uid,startDate,endDate,grossCents}=data;
  if (!validMonth(month) || !validDate(startDate) || !validDate(endDate) ||
      startDate.slice(0,7)!==month || endDate.slice(0,7)!==month || startDate>endDate)
    throw Error('Período de alquiler inválido.');
  const midnight=date=>Date.parse(date+'T00:00:00-03:00');
  const from=midnight(startDate), until=midnight(endDate)+86400000;
  const [operations,audit]=await Promise.all([
    tx.get(db.collection('driver_cashbox_operations').where('driverUid','==',uid)
      .where('createdAtMs','>=',from).where('createdAtMs','<',until).orderBy('createdAtMs','desc')
      .select('action','amountCents','createdAtMs','expenseMonth','settlementModel','billingMode',
        'isSimulated','createdBySimulation','verificationMode','deleted','isDeleted','eliminado','deletedAt',
        'deletedAtMs','active','activo','disabled','status','estado','state','reviewStatus','deletionStatus')),
    tx.get(db.collection('admin_audit').where('targetUid','==',uid)
      .select('action','createdAt','mode','previousMode','version'))
  ]);
  // Expenses from earlier builds have no mode. Replay the changes recorded
  // in the same transaction as the mode, including switches within one day.
  const changes=audit.docs.map(d=>d.data()).filter(r=>r.action==='driver_billing_mode')
    .map(r=>({...r,at:r.createdAt?.toMillis?.()}));
  if (changes.some(r=>!Number.isSafeInteger(r.at) || !['rental','service'].includes(r.mode)))
    throw Error('Historial de modalidad inválido.');
  changes.sort((a,b)=>a.at-b.at || a.version-b.version);
  let expenseCents=0;
  for (const doc of operations.docs) {
    const row=doc.data();
    if (row.action!=='expense' || !activeExpense(row)) continue;
    const mode=row.billingMode ?? changes.findLast(c=>c.at<=row.createdAtMs)?.mode ??
      changes[0]?.previousMode ?? 'rental';
    if (mode==='service') continue;
    if (mode!=='rental' || row.settlementModel!=='driver_net_half_v1' ||
        !Number.isSafeInteger(row.amountCents) || row.amountCents<=0 ||
        (row.expenseMonth && row.expenseMonth!==month)) throw Error('Gasto de alquiler inválido.');
    expenseCents+=row.amountCents;
  }
  return rentalSettlement(grossCents,expenseCents);
}

async function lastRental(db,tx,uid,month) {
  const months=await tx.get(db.collection(MONTHS).where('driverUid','==',uid));
  const latest=months.docs.map(d=>d.data()).filter(r=>r.month<month).sort((a,b)=>b.month.localeCompare(a.month))[0];
  if (!latest) return null;
  const [job,source]=await Promise.all([
    tx.get(db.collection('arca_invoices').doc(latest.invoiceId)),
    tx.get(db.collection(SOURCES).doc(latest.invoiceId))
  ]);
  const totals=source.data() ?? (latest.frozen ? latest : await monthSettlement(db,tx,latest));
  return {month:latest.month,grossCents:latest.grossCents,amountCents:totals.amountCents,
    ...(totals.expenseCents!=null?{expenseCents:totals.expenseCents}:{}),
    status:job.data()?.status || (latest.frozen && totals.amountCents===0?'no_invoice':'pending')};
}

async function driverBillingMode({db,request,assertAdmin,isEligibleDriver,now=Date.now(),
  readiness=require('./arca-worker').rentalReadiness,issuerReadiness=require('./arca-worker').rentalIssuerReadiness}) {
  const actorUid=await assertAdmin(request);
  const {action,driverUid:id,mode,version}=request.data || {};
  if (!validId(id) || !['get','set'].includes(action)) fail('Elegí un chofer y una acción.','invalid-argument');
  if (action==='set' && (!['service','rental'].includes(mode) || !Number.isSafeInteger(version) || version<0))
    fail('Revisá la modalidad seleccionada y su versión.','invalid-argument');
  const day=dateAt(now), month=day.slice(0,7);
  return db.runTransaction(async tx=>{
    const uid=await resolveDriver(db,tx,id,isEligibleDriver);
    if (isTrialDriver(uid)) {
      const saved=await readDriverBillingMode({db,tx,uid});
      if (saved.driverProfileId!==id) fail('El perfil no coincide con la cuenta del chofer.');
      if (action==='set') fail('La cuenta de prueba no admite cambios de facturación.');
      return {driverUid:id,mode:saved.mode,version:saved.version,nonFiscalTrial:true,
        name:'',address:'',cuit:'',vatCondition:'',lastRental:null,rentalEnabled:false,
        rentalRequirement:'Cuenta de prueba sin facturación.'};
    }
    const boxRef=db.collection('driver_cashboxes').doc(uid);
    const currentRef=db.collection(MONTHS).doc(monthKey(uid,month));
    const [saved,box,settings,current,last]=await Promise.all([
      readDriverBillingMode({db,tx,uid}),tx.get(boxRef),tx.get(db.collection('arca_settings').doc('current')),
      tx.get(currentRef),lastRental(db,tx,uid,month)
    ]);
    if ((saved.driverProfileId && saved.driverProfileId!==id) || (box.data()?.driverProfileId && box.data().driverProfileId!==id))
      fail('El perfil no coincide con la cuenta del chofer.');
    const config=settings.data() || {};
    const issuer=issuerReadiness(config,uid,now);
    const rentalEnabled=issuer.ready;
    const result=data=>({driverUid:id,mode:data.mode,version:data.version,
      name:data.customer?.name || '',address:data.customer?.address || '',cuit:data.customer?.documentNumber || '',
      vatCondition:data.customer?.vatCondition || '',lastRental:last,rentalEnabled,
      rentalRequirement:rentalEnabled?'':issuer.issues?.[0] || requirement});
    if (action==='get') return result(saved);
    if (saved.version!==version) fail('La modalidad cambió en otra sesión. Volvé a abrir la configuración.','aborted');
    const customer=mode==='rental'?receiver(request.data):null;
    if (mode===saved.mode && sameCustomer(customer,saved.customer)) return result(saved);
    const oldCuit=saved.customer?.documentNumber;
    if (customer) {
      if (current.exists && !sameCustomer(current.data().customer,customer))
        fail('Ya hay cobros de alquiler este mes. Conservá los datos fiscales del mismo receptor hasta el mes siguiente.');
      if (String(config.cuit || '').replace(/\D/g,'')===customer.documentNumber)
        fail('El CUIT del chofer no puede ser el del emisor.');
      const check=readiness(config,uid,customer,now);
      if (!check.ready)
        fail(check.issues?.[0] || (rentalEnabled?'ARCA no está habilitada para la condición fiscal de este receptor.':requirement));
    }
    const activeRef=cuit=>db.collection(CUITS).doc(key('active',cuit));
    const [owner,prior,used]=await Promise.all([
      customer && tx.get(activeRef(customer.documentNumber)),oldCuit && tx.get(activeRef(oldCuit)),
      customer && tx.get(db.collection(CUITS).doc(invoiceKey(customer.documentNumber,month)))
    ]);
    if ([owner,prior,used].some(doc=>doc?.exists && doc.data().driverUid!==uid))
      fail('Este CUIT ya corresponde a otra cuenta de chofer.');
    const changed={mode,version:version+1,updatedAtMs:now,updatedBy:actorUid,driverUid:uid,driverProfileId:id,customer};
    if (prior?.exists && oldCuit!==customer?.documentNumber) tx.delete(prior.ref);
    if (customer) tx.set(activeRef(customer.documentNumber),{driverUid:uid});
    if (current.exists) tx.update(currentRef,{endDate:customer?monthEnd(month):day});
    tx.set(db.collection(MODES).doc(uid),changed);
    tx.create(db.collection('admin_audit').doc(),{action:'driver_billing_mode',adminUid:actorUid,targetUid:uid,
      mode,version:changed.version,previousMode:saved.mode,createdAt:Timestamp.fromMillis(now)});
    if (box.exists) {
      const {sequence,revision}=box.data();
      tx.update(boxRef,{billingMode:mode,billingModeVersion:changed.version,
        revision:revision+1,sequence:(sequence??revision)+1,updatedAtMs:now});
    }
    return result(changed);
  });
}

// Called only in the cashbox transaction after the existing operation-id
// receipt has been checked. No expenses, closures or duplicated receipts pass here.
async function prepareRentalPayment({db,tx,uid,mode,amountCents,now,earnedDay}) {
  const day=dateAt(now), month=day.slice(0,7), earned=earnedDay??day;
  const trial=checkedTrial(uid,mode);
  if (!Number.isSafeInteger(amountCents) || amountCents<=0 || mode.mode!=='rental' ||
      !Number.isFinite(mode.updatedAtMs) || (mode.driverUid && mode.driverUid!==uid))
    fail('No se pudo verificar la modalidad de alquiler.');
  const activation=dateAt(mode.updatedAtMs);
  if (typeof earned!=='string' || !validDate(earned) || (!trial && earned.slice(0,7)!==month) || earned>day || earned<activation)
    fail('El cobro es de otro mes o período de alquiler. Revisalo con Administración.');
  // Offline trial trips can cross midnight at month-end. They never claim a
  // CUIT or create a monthly balance, even when recorded by an administrator.
  if (trial) return ()=>{};
  if (!mode.customer) fail('No se pudo verificar la modalidad de alquiler.');
  const customer=receiver({...mode.customer,cuit:mode.customer.documentNumber});
  const ref=db.collection(MONTHS).doc(monthKey(uid,month));
  const invoiceId=invoiceKey(customer.documentNumber,month);
  const claim=db.collection(CUITS).doc(invoiceId);
  const [current,owner]=await Promise.all([tx.get(ref),tx.get(claim)]);
  const previous=current.data();
  if ((owner.exists && owner.data().driverUid!==uid) ||
      (previous && (previous.driverUid!==uid || previous.invoiceId!==invoiceId || previous.frozen ||
       !sameCustomer(previous.customer,customer) || previous.month!==month)))
    fail('El mes ya está cerrado o los datos fiscales del alquiler cambiaron.');
  const grossCents=(previous?.grossCents??0)+amountCents;
  if (!Number.isSafeInteger(grossCents) || Math.round(grossCents/2)>999999999999999)
    fail('El acumulado de alquiler supera el límite permitido.');
  const opened=month+'-01';
  const startDate=previous?.startDate || (activation>opened?activation:opened);
  return ()=>{
    if (!owner.exists) tx.create(claim,{driverUid:uid,month});
    tx.set(ref,{driverUid:uid,customer,month,invoiceId,startDate,endDate:monthEnd(month),
      grossCents,serviceCount:(previous?.serviceCount || 0)+1,updatedAtMs:now,pending:true,frozen:false});
  };
}

async function freeze(db,ref,month,now) {
  return db.runTransaction(async tx=>{
    const data=(await tx.get(ref)).data();
    if (!data?.pending || data.month>=month) return null;
    const {invoiceId,driverUid,customer,grossCents,startDate,endDate}=data;
    // A trial must be ignored even if a bad import supplied a valid tax ID
    // and a pending (or already frozen) month.
    if (isTrialDriver(driverUid)) return null;
    if (data.nonFiscalTrial) throw Error('Acumulado de prueba sin cuenta de prueba.');
    if (!validId(driverUid) || ref.id!==monthKey(driverUid,data.month) ||
        invoiceId!==invoiceKey(customer.documentNumber,data.month) || !Number.isSafeInteger(grossCents) || grossCents<=0)
      throw Error('Acumulado de alquiler inconsistente.');
    const invoice=db.collection(SOURCES).doc(invoiceId);
    const source=(await tx.get(invoice)).data();
    if (source) {
      if (source.driverUid!==driverUid || source.month!==data.month || source.grossCents!==grossCents ||
          !sameCustomer(source.customer,customer)) throw Error('Origen de alquiler inconsistente.');
      rentalBasis(source);
    } else {
      if (data.frozen) throw Error('Falta el origen del alquiler ya cerrado.');
      const totals=await monthSettlement(db,tx,data);
      if (!totals.amountCents) {
        tx.update(ref,{...totals,frozen:true,pending:false,closedAtMs:now});
        return null;
      }
      tx.create(invoice,{driverUid,month:data.month,startDate,endDate,customer,grossCents,
        ...totals,createdAt:Timestamp.fromMillis(now)});
      tx.update(ref,{...totals,frozen:true,closedAtMs:now});
    }
    return invoiceId;
  });
}

// A crash between freezing and enqueuing leaves pending=true. Retrying uses
// the same immutable origin and invoice id, also after a lost worker response.
async function closeDriverRentalMonths({db,now=Date.now(),enqueue=require('./arca-worker').enqueueRentalInvoice}) {
  const month=dateAt(now).slice(0,7);
  const pending=await db.collection(MONTHS).where('pending','==',true).get();
  let handled=0,failed=0;
  for (const item of pending.docs) {
    if (item.data().month>=month) continue;
    try {
      const id=await freeze(db,item.ref,month,now);
      if (!id) continue;
      const config=(await db.collection('arca_settings').doc('current').get()).data() || {};
      const job=await enqueue(db,id,config,now);
      if (!job?.status) throw Error('No se confirmó la preparación del comprobante.');
      await db.runTransaction(async tx=>{
        const [row,jobDoc]=await Promise.all([tx.get(item.ref),tx.get(db.collection('arca_invoices').doc(id))]);
        if (!jobDoc.exists || jobDoc.data().driverUid!==row.data()?.driverUid) throw Error('Falta el comprobante de alquiler.');
        if (row.data().pending) tx.update(item.ref,{pending:false,enqueuedAtMs:now});
      });
      handled++;
    } catch { failed++; }
  }
  if (failed) throw Error('Quedaron '+failed+' cierres de alquiler por reintentar.');
  return {handled};
}

module.exports={driverBillingMode,readDriverBillingMode,prepareRentalPayment,closeDriverRentalMonths};
