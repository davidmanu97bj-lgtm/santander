'use strict';
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {validCuit, validDate, localDate, isSimulatedFiscalSource} = require('./arca-invoice');
const {generalPolicyReady, invoiceAEnabled} = require('./arca-policy');
const {rentalBasis} = require('./rental-settlement');

// A rental is a separate taxable service. It is not an exempt ride and is
// never added to billing_records, the driver's cashbox or the settlement.
const RENTAL_SOURCE = 'driver_rental_invoices';
const RENTAL_POLICY = 'vehicle_rental_vat_21_included_v1';
const condition = new Map([['registered',1],['monotributo',6],['exempt',4]]);
const clean = v => typeof v==='string' ? v.trim() : '';
const digits = value => String(value || '').replace(/[ .-]/g,'');
const isCuit = value => /^[1-9]\d{10}$/.test(value) && validCuit(value);

function rentalIssuerIssues(config, uid, now, enabled) {
  const issues = [];
  if (!generalPolicyReady(config) || !enabled || config.pointEmissionType!=='CAE - Ri Iva') {
    issues.push('ARCA debe tener un emisor responsable inscripto y un punto de venta habilitado para facturar alquileres.');
  }
  if (!Number.isFinite(Date.parse(config.activeFrom)) || Date.parse(config.activeFrom)>now ||
      !isCuit(String(config.cuit || '')) || !clean(config.legalName) || !clean(config.address) ||
      !config.grossIncomeId || !validDate(config.activityStart) || config.activityStart>localDate(new Date(now)) ||
      !Number.isInteger(Number(config.pointOfSale)) || config.pointOfSale<1 || config.pointOfSale>99998) {
    issues.push('Revisá los datos fiscales, el punto de venta y la fecha de alta del emisor.');
  }
  if (!uid || !Array.isArray(config.approvedDriverUids) || !config.approvedDriverUids.includes(uid)) {
    issues.push('El chofer no está habilitado para facturación en ARCA.');
  }
  return issues;
}

function rentalIssues(config, uid, customer, now, enabled) {
  const issues=rentalIssuerIssues(config,uid,now,enabled);
  const cuit = digits(customer?.documentNumber);
  if (!isCuit(cuit) || cuit===digits(config.cuit) || (customer?.documentType && customer.documentType!=='CUIT')) {
    issues.push('Ingresá el CUIT válido del chofer, distinto del CUIT del emisor.');
  }
  if (!clean(customer?.name) || !clean(customer?.address)) issues.push('Completá el nombre y el domicilio fiscal del chofer.');
  const vat = condition.get(customer?.vatCondition);
  if (!vat) issues.push('Seleccioná la condición frente al IVA del chofer.');
  else if ([1,6].includes(vat) && !invoiceAEnabled(config)) issues.push('El emisor necesita autorización para factura A.');
  return issues;
}

function rentalInvoice(source, config, now, enabled) {
  const {driverUid, customer, month, startDate, endDate, grossCents, amountCents} = source;
  if (isSimulatedFiscalSource(source) || source.deleted || source.isDeleted || source.eliminado) {
    throw new Error('ARCA_RENTAL_SOURCE_INVALID');
  }
  const basis=rentalBasis(source);
  if (!Number.isSafeInteger(now)) throw new Error('ARCA_RENTAL_AMOUNT_INVALID');
  const issued = localDate(new Date(now));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !validDate(startDate) || !validDate(endDate) ||
      startDate.slice(0,7)!==month || endDate.slice(0,7)!==month || startDate>endDate || issued.slice(0,7)<=month) {
    throw new Error('ARCA_RENTAL_PERIOD_INVALID');
  }
  const issues = rentalIssues(config,driverUid,customer,now,enabled);
  const activation = Date.parse(config.activeFrom);
  const created = source.createdAt?.toMillis?.();
  if (!Number.isFinite(created) || !Number.isFinite(activation) || created<activation ||
      startDate<localDate(new Date(activation)) || startDate<config.activityStart) issues.push('rental_before_activation');
  const lastDay = Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0);
  if (Date.parse(issued)-lastDay>10*86400000) issues.push('rental_period_requires_review');
  // VAT is inside the requested final price. Round once in cents, then
  // calculate VAT as the remainder of EXPLORA's final rental amount.
  const baseCents=Number((BigInt(amountCents)*100n+60n)/121n);
  const net=baseCents/100, iva=(amountCents-baseCents)/100;
  if (!net || !iva) issues.push('rental_tax_rounding_requires_review');
  const vat = condition.get(customer?.vatCondition) || 0;
  const invoiceType = vat===4 ? 6 : 1;
  const compact = date => date.replaceAll('-','');
  // Rebuilt in WSFE schema order before sending, since Firestore sorts map keys.
  const detail = {
    Concepto:2,DocTipo:80,DocNro:digits(customer?.documentNumber),CbteDesde:0,CbteHasta:0,CbteFch:compact(issued),
    ImpTotal:amountCents/100,ImpTotConc:0,ImpNeto:net,ImpOpEx:0,ImpTrib:0,ImpIVA:iva,
    FchServDesde:compact(startDate),FchServHasta:compact(endDate),FchVtoPago:compact(issued),
    MonId:'PES',MonCotiz:1,CondicionIVAReceptorId:vat,Iva:{AlicIva:{Id:5,BaseImp:net,Importe:iva}}
  };
  const issuer={cuit:digits(config.cuit),legalName:config.legalName||'',pointOfSale:Number(config.pointOfSale)||0,
    address:config.address||'',grossIncomeId:config.grossIncomeId||'',activityStart:config.activityStart||''};
  const recipient={name:clean(customer?.name),address:clean(customer?.address)};
  const sourceHash=createHash('sha256').update(JSON.stringify({
    driverUid,month,startDate,endDate,grossCents,amountCents,recipient,vat,cuit:detail.DocNro,...basis
  })).digest('hex');
  return {
    sourceCollection:RENTAL_SOURCE, taxPolicy:RENTAL_POLICY, invoiceType, issuer, issuerRegime:config.regime||'unknown',
    environment:config.environment||'disabled', customer:recipient, scope:'national', paymentMethod:'monthly_rental',
    rentalMonth:month,grossCents,sourceHash,issues,detail,...basis,
    description:'Alquiler de vehículo sin chofer. Período '+month+'. Canon variable del 50 % '+
      (basis.calculationVersion?'del resultado mensual positivo después de gastos.':'de la recaudación bruta mensual.')
  };
}

function verifiedRentalDetail(job,source,config,id,now) {
  if (!source || source.driverUid!==job.driverUid || job.paymentId!==id ||
      !Number.isSafeInteger(job.createdAtMs) || job.createdAtMs>now || job.issues?.length) return null;
  try {
    const expected=rentalInvoice(source,config,job.createdAtMs,true);
    if (expected.issues.length) return null;
    const {detail,...immutable}=expected;
    for (const [key,value] of Object.entries(immutable)) if (!isDeepStrictEqual(value,job[key])) return null;
    const n=job.number??0;
    if (!Number.isSafeInteger(n) || n<0 ||
        !isDeepStrictEqual({...detail,CbteDesde:n,CbteHasta:n},job.detail)) return null;
    return detail;
  } catch { return null; }
}
module.exports={RENTAL_SOURCE,RENTAL_POLICY,rentalIssuerIssues,rentalIssues,rentalInvoice,verifiedRentalDetail};
