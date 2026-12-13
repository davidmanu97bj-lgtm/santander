"use strict";
const {randomUUID}=require('node:crypto');
const {isTrialDriver}=require('./trial-driver');
const {RENTAL_SOURCE,RENTAL_POLICY,rentalIssuerIssues,rentalIssues,rentalInvoice,verifiedRentalDetail}=require('./arca-rental');
const {buildInvoice,isSimulatedFiscalSource,matchesAuthorized,authorizationFromResponse,localDate}=require('./arca-invoice');
const {CASHBOX_EXEMPT_TREATMENT,generalCashboxExemptionEnabled,configuredInvoiceType,generalPolicyReady,ivaExemptActive,internationalBEnabled,internationalExemptCEnabled,invoiceTypeOf,pointMatches,enabledInvoiceTypes}=require('./arca-policy');
const LEASE_MS=180000;
const JOBS='arca_invoices',SERIES='arca_series';
function enabled(config, now=Date.now()) {
  return config?.enabled===true && ['homologation','production'].includes(config.environment) &&
    (config.regime==='monotributo'||generalPolicyReady(config)||ivaExemptActive(config,now)) && config.exclusivePointOfSale===true &&
    (config.environment!=='production'||(config.registrationVerified===true&&
      (config.regime==='iva_exento'?config.ivaExemptHomologationPassed===true:
        config.homologationPassed===true&&(config.regime!=='general'||config.generalHomologationPassed===true))));
}
const seriesKey=(c,type=configuredInvoiceType(c))=>`${c.environment}_${c.cuit}_${Number(c.pointOfSale)}_${type}`;
function rentalIssuerReadiness(config,uid,now=Date.now()) {
  const issues=rentalIssuerIssues(config||{},uid,now,enabled(config,now));
  return {ready:!issues.length,issues};
}
function rentalReadiness(config,uid,customer,now=Date.now()) {
  const issues=rentalIssues(config||{},uid,customer,now,enabled(config,now));
  return {ready:!issues.length,issues};
}
async function enqueueRentalInvoice(db,id,config={},now=Date.now()) {
  if (!/^rental_[a-zA-Z0-9_-]{1,173}$/.test(id)) throw new Error('ARCA_RENTAL_ID_INVALID');
  const jobRef=db.collection(JOBS).doc(id),sourceRef=db.collection(RENTAL_SOURCE).doc(id);
  return db.runTransaction(async tx=>{
    const [existing,source]=await Promise.all([tx.get(jobRef),tx.get(sourceRef)]);
    if (!source.exists) throw new Error('ARCA_RENTAL_SOURCE_MISSING');
    const data=source.data();
    if (isTrialDriver(data.driverUid)) return null;
    if (existing.exists) {
      const job=existing.data();
      if (job.sourceCollection!==RENTAL_SOURCE || job.driverUid!==data.driverUid || job.rentalMonth!==data.month)
        throw new Error('ARCA_RENTAL_ID_CONFLICT');
      return {status:job.status};
    }
    const invoice=rentalInvoice(data,config,now,enabled(config,now));
    const status=invoice.issues.length?'review':'queued';
    tx.create(jobRef,{...invoice,paymentId:id,driverUid:data.driverUid,status,createdAtMs:now,updatedAtMs:now,
      number:null,cae:null,caeExpires:null,seriesKey:seriesKey(config,invoice.invoiceType),leaseUntil:0});
    return {status};
  });
}
async function enqueueInvoice(db,id,config,now=Date.now()) {
  const jobRef=db.collection(JOBS).doc(id),paymentRef=db.collection('billing_records').doc(id);
  await db.runTransaction(async tx=>{
    const [existing,source]=await Promise.all([tx.get(jobRef),tx.get(paymentRef)]);
    if(existing.exists||!source.exists)return;
    const payment=source.data();if(isSimulatedFiscalSource(payment))return;
    const invoice=buildInvoice(payment,config,new Date(now));if(!invoice)return;
    const created=payment.createdAt?.toMillis?.();
    const cutoff=Date.parse(config.activeFrom||'');
    const active=enabled(config,now)&&Number.isFinite(created)&&Number.isFinite(cutoff)&&created>=cutoff;
    const cashboxNeedsReview=invoice.issues.includes('cashbox_requires_iva_exento');
    const status=cashboxNeedsReview?'review':!active?'disabled':invoice.issues.length?'review':'queued';
    tx.create(jobRef,{...invoice,paymentId:id,driverUid:String(payment.driverUid||''),status,createdAtMs:now,updatedAtMs:now,number:null,cae:null,caeExpires:null,seriesKey:seriesKey(config,invoice.invoiceType),leaseUntil:0});
  });
}
async function processInvoice({db,id,config,client,now=()=>Date.now()}) {
  if(!enabled(config,now()))return;
  const ref=db.collection(JOBS).doc(id);
  // Read the immutable fiscal snapshot first, then recheck it while locking its own series.
  const initial=await db.runTransaction(async tx=>(await tx.get(ref)).data());
  if(!initial || isTrialDriver(initial.driverUid))return;
  const rental=initial.sourceCollection===RENTAL_SOURCE;
  const paymentRef=db.collection(rental?RENTAL_SOURCE:'billing_records').doc(id);
  const type=invoiceTypeOf(initial);
  if(!enabledInvoiceTypes(config).includes(type))return;
  const series=db.collection(SERIES).doc(seriesKey(config,type));
  const owner=randomUUID();
  const job=await db.runTransaction(async tx=>{
    const [snap,s,source]=await Promise.all([tx.get(ref),tx.get(series),tx.get(paymentRef)]);
    if(!snap.exists)return null;const j=snap.data(),lock=s.data()||{};
    // Legacy jobs may predate simulation guards. Check their original payment too,
    // before any ARCA call; preserve an occupied series if its outcome is uncertain.
    if(isTrialDriver(j.driverUid) || isTrialDriver(source.data()?.driverUid))return null;
    if(isSimulatedFiscalSource(j)||(source.exists&&isSimulatedFiscalSource(source.data())))return null;
    if (rental) {
      const detail=verifiedRentalDetail(j,source.data(),config,id,now());
      if (!detail) return null;
      // Numbered requests are immutable: allow reconciliation, never resubmit.
      if (!['sent','uncertain'].includes(j.status)) {
        if (j.number!=null) return null;
        if (Date.parse(localDate(new Date(now())))-Date.parse(localDate(new Date(j.createdAtMs)))>10*86400000) {
          tx.update(ref,{status:'review',issue:'rental_date_requires_review',updatedAtMs:now()});
          return null;
        }
        j.detail=detail;
      }
    } else if (j.taxPolicy===RENTAL_POLICY || j.paymentMethod==='monthly_rental' || j.sourceCollection===RENTAL_SOURCE) return null;
    else if (j.requiredTaxTreatment === CASHBOX_EXEMPT_TREATMENT) {
      // The passenger service is exempt. The registered issuer still uses A/B.
      const payment = source.data(), d = j.detail;
      if (!generalCashboxExemptionEnabled(config) || j.requiredIssuerRegime || j.issuerRegime !== 'general' ||
          payment?.settlementModel !== 'driver_net_half_v1' || payment.method !== 'driver_collected' ||
          !d || type !== ([1,6].includes(d.CondicionIVAReceptorId) ? 1 : 6) ||
          !(d.ImpTotal > 0) || d.ImpTotal !== payment.amount || d.ImpOpEx !== d.ImpTotal ||
          [d.ImpNeto,d.ImpIVA,d.ImpTrib,d.ImpTotConc].some(value => value !== 0) || d.Iva) return null;
    } else if (j.requiredIssuerRegime==='iva_exento'||source.data()?.settlementModel==='driver_net_half_v1') {
      if(type!==11 || j.issuerRegime!=='iva_exento' || !ivaExemptActive(config,now()) ||
         j.issuer?.vatCondition!=='IVA Exento' || j.detail?.ImpIVA!==0 || j.issues?.length)return null;
    }
    if(!['queued','reserved','sent','uncertain'].includes(j.status)||j.seriesKey!==series.id||j.environment!==config.environment||j.leaseUntil>now())return null;
    if(invoiceTypeOf(j)!==type||Number(j.issuer?.pointOfSale)!==Number(config.pointOfSale)||String(j.issuer?.cuit)!==String(config.cuit))return null;
    if(type===1&&(![1,6].includes(Number(j.detail?.CondicionIVAReceptorId))||Number(j.detail?.DocTipo)!==80))return null;
    if(config.regime==='general'&&(j.issuerRegime!=='general'||j.taxPolicy!==(rental?RENTAL_POLICY:config.taxPolicy)||j.issues?.length))return null;
    if(config.regime==='general'&&!config.approvedDriverUids.includes(j.driverUid))return null;
    if(config.regime==='general'&&j.scope==='international'&&(!internationalBEnabled(config,new Date(now()))||j.internationalTaxPolicy!==config.internationalTaxPolicy))return null;
    if(config.regime==='iva_exento') {
      // Historical A/B/C jobs keep their immutable issuer snapshot. In particular,
      // a monotributo C never becomes an exempt C just because both have type 11.
      if(j.issuerRegime!=='iva_exento'||type!==11||j.issuer?.vatCondition!=='IVA Exento'||
        j.taxPolicy!==config.taxPolicy||j.regimeEffectiveFrom!==config.regimeEffectiveFrom||j.issues?.length||
        !config.approvedDriverUids.includes(j.driverUid))return null;
      const effectiveDate=localDate(new Date(config.regimeEffectiveFrom)).replaceAll('-','');
      if(String(j.detail?.FchServDesde||'')<effectiveDate||String(j.detail?.CbteFch||'')<effectiveDate)return null;
      if(j.scope==='international'&&(!internationalExemptCEnabled(config,new Date(now()))||j.internationalTaxPolicy!==config.internationalTaxPolicy))return null;
    }
    if(config.regime==='monotributo'&&j.issuerRegime&&j.issuerRegime!=='monotributo')return null;
    // An uncertain request blocks this entire point/type series until reconciled.
    if(lock.activeId&&lock.activeId!==id)return null;
    tx.set(series,{activeId:id},{merge:true});
    tx.update(ref,{owner,leaseUntil:now()+LEASE_MS,updatedAtMs:now()});return j;
  });
  if(!job)return;
  async function update(data,release=false) {
    return db.runTransaction(async tx=>{
      const [snap,s]=await Promise.all([tx.get(ref),tx.get(series)]);
      if(snap.data()?.owner!==owner||s.data()?.activeId!==id)return false;
      tx.update(ref,{...data,updatedAtMs:now()});if(release)tx.set(series,{activeId:null},{merge:true});return true;
    });
  }
  async function finish(result) { await update({...result,leaseUntil:0},true); }
  try {
    if(job.status==='sent'||job.status==='uncertain') {
      const record=await client.consult(job.issuer.pointOfSale,job.number,type);
      if(record&&matchesAuthorized(record,job.detail,job.issuer.pointOfSale,type,{requireRecipientVat:job.issuerRegime==='iva_exento'}))await finish({status:'authorized',cae:String(record.CodAutorizacion),caeExpires:String(record.FchVto),reconciled:true});
      else await update({status:'uncertain',issue:record?'number_conflict':'awaiting_reconciliation',leaseUntil:0});
      return; // Never send again after an ambiguous response, even if ARCA currently returns not found.
    }
    let points;
    try { points=await client.points(); }
    catch(error) {
      // Homologation returned 602 without a point list while authorizing C successfully.
      // This exception is specific to testing and never relaxes production validation.
      if(type===11&&config.environment==='homologation'&&error.code==='ARCA_REJECTED_REQUEST'&&error.details?.length===1&&error.details[0].code==='602')points=null;
      else throw error;
    }
    if(points!==null&&!points.some(p=>pointMatches(p,config))) {
      await finish({status:'review',issue:'point_of_sale_unavailable'});return;
    }
    const number=await client.last(job.issuer.pointOfSale,type)+1;
    if(!Number.isSafeInteger(number)||number>99999999)throw new Error('ARCA_INVALID_NUMBER');
    const detail={...job.detail,CbteDesde:number,CbteHasta:number};
    // Freeze numbering BEFORE sending. A crashed process resumes by consulting that number.
    if(!await update({status:'sent',detail,number,sentAtMs:now()}))return;
    job.status='sent';
    const result=authorizationFromResponse(await client.authorize(job.issuer.pointOfSale,detail,type),detail,job.issuer.pointOfSale,type);
    await finish(result);
  } catch(error) {
    await update({status:job.status==='sent'||job.status==='uncertain'?'uncertain':'queued',issue:job.status==='sent'||job.status==='uncertain'?'awaiting_reconciliation':'connection_pending',leaseUntil:0});
    // Tokens, signed payloads, SOAP and customer details must never be logged.
  }
}
module.exports={enqueueInvoice,enqueueRentalInvoice,rentalReadiness,rentalIssuerReadiness,processInvoice,enabled,seriesKey};
