'use strict';
const {randomUUID, createHash, timingSafeEqual} = require('node:crypto');
const {Filter, Timestamp} = require('firebase-admin/firestore');
const {HttpsError} = require('firebase-functions/v2/https');
const {localDate,validDate} = require('./arca-invoice');
const {readDriverBillingMode,prepareRentalPayment} = require('./driver-billing-mode');
const {isTrialDriver} = require('./trial-driver');
const expensePolicy = require('./expense-policy');
const {withinArea} = require('./google-route-service');
const {tourismCatalog,tourismRoute} = require('./tourism-catalog.mjs');
const {normalizeRentalDestination} = require('./rental-destination-policy.mjs');
const {isIgrDeparture,remisNumbers} = require('./driver-cashbox-airport');
const {decodeHistoryCursor,driverCashboxHistory} = require('./driver-cashbox-history');
const {checkedClosure,proofKinds} = require('./driver-remittance-proofs');
const {
  cashboxMonthlyExpenses,monthlyChargeMonth,monthlyChargeId,monthlyChargeConcept,monthlyDigitalExpenseConcept,
  monthlyExpenseOwner,monthlyExpenseOwnerFields,validMonth
} = require('./monthly-expense-policy.mjs');

const MODEL = 'driver_net_half_v1';
const adminMonthlyCategories = ['canon','patente'];
const adminMonthlyAmounts = new Map(cashboxMonthlyExpenses.map(({category,amount})=>[category,amount*100]));
const expenseCategories = new Set(['lavadero','combustible','otro',...adminMonthlyAmounts.keys()]);
const legacyExpenseFields = [
  ...monthlyExpenseOwnerFields,'expenseType','tipo','category','expensePaymentMethod','expenseMonth',
  'createdAt','createdAtMs','dayKey','amount','monto','isSimulated','createdBySimulation','verificationMode',
  'deleted','isDeleted','eliminado','deletedAt','deletedAtMs','active','activo','disabled','status',
  'estado','state','reviewStatus','deletionStatus'
];
const keyPattern = /^[A-Za-z0-9_-]{1,128}$/;
const countryCodes = new Map([['AR','AR'],['ARG','AR'],['BR','BR'],['BRA','BR'],['PY','PY'],['PRY','PY']]);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = message => { throw new HttpsError('invalid-argument', message); };
const denied = () => { throw new HttpsError('permission-denied','La caja requiere una cuenta de chofer habilitada.'); };

function amountInCents(amount, requirePositive) {
  if (!Number.isFinite(amount)) invalid('Ingresá un importe válido en pesos.');
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents / 100 !== amount || cents < 0 ||
      (requirePositive && (cents === 0 || amount > 100000000))) invalid('Ingresá un importe válido en pesos, con hasta dos decimales.');
  return cents;
}

function requiredText(value, maxLength, message) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) invalid(message);
  return value.trim();
}

function servicePlace(place) {
  if (place?.source === 'catalog') {
    const item = tourismCatalog.places.find(entry => entry.id === place.id);
    if (!item) invalid('El lugar ya no está en el catálogo. Elegilo de nuevo.');
    return {id:item.id,label:item.city ? item.name+' · '+item.city : item.name,
      coordinates:item.coordinates,country:countryCodes.get(item.country),source:'catalog'};
  }
  if (place?.source !== 'google' || !withinArea(place.coordinates)) invalid('Elegí una dirección de Google dentro de la zona de servicio.');
  const country = countryCodes.get(place.country) || '';
  return {
    id:requiredText(place.id,256,'La dirección no tiene un identificador válido.'),
    label:requiredText(place.label,300,'La dirección no tiene un nombre válido.'),
    coordinates:place.coordinates, country, source:'google'
  };
}

function invoiceCustomer(customer) {
  if (customer == null) return {};
  if (typeof customer !== 'object' || Array.isArray(customer)) invalid('Revisá los datos fiscales del pasajero.');
  if (customer.requested === false || !Object.keys(customer).length) return {};
  if (customer.requested !== true || !['DNI','CUIT','passport'].includes(customer.documentType) ||
      !['consumer','registered','monotributo','exempt'].includes(customer.vatCondition)) invalid('Revisá los datos fiscales del pasajero.');
  return {
    requested:true, name:requiredText(customer.name,160,'Ingresá el nombre del receptor.'),
    documentType:customer.documentType, documentNumber:requiredText(customer.documentNumber,30,'Ingresá el documento del receptor.'),
    vatCondition:customer.vatCondition
  };
}

function classifyDeparture(origin,number,isPrivate) {
  if (isPrivate != null && typeof isPrivate !== 'boolean') invalid('La clasificación del viaje no es válida.');
  if (number == null && !isPrivate) return {};
  if (!isIgrDeparture(origin)) invalid('El número de remis corresponde a una salida del aeropuerto IGR.');
  if (number != null && (isPrivate || !remisNumbers.includes(number))) invalid('Elegí un número de remis válido o viaje privado.');
  return {remisNumber:number ?? null,viajePrivado:isPrivate === true,isPrivateTrip:isPrivate === true};
}

function normalize(data) {
  const action = data?.action;
  if (action === 'get' || action === 'expense-status') return {action};
  if (action === 'history') return {action,cursor:decodeHistoryCursor(data.cursor)};
  if (!['service','expense','expenses','close','remit','correctProof'].includes(action)) invalid('Operación de caja inválida.');
  const {cycleId,revision,operationId} = data;
  if (typeof cycleId !== 'string' || !keyPattern.test(cycleId) || typeof operationId !== 'string' ||
      !keyPattern.test(operationId) || (action!=='correctProof' && (!Number.isSafeInteger(revision) || revision < 0)))
    invalid('Falta identificar la operación y la versión de la caja.');
  const command = {action,cycleId,revision,operationId};
  if (action === 'close') return command;
  if (action === 'remit' || action === 'correctProof') {
    const {depositCents,transferCents}=data;
    if (![depositCents,transferCents].every(value=>Number.isSafeInteger(value) && value>=0))
      invalid('Revisá los importes del depósito y la transferencia.');
    const amountCents=depositCents+transferCents;
    if (!Number.isSafeInteger(amountCents) || !amountCents) invalid('Ingresá el importe a rendir.');
    if (action==='correctProof') {
      const {remittanceId,reviewVersion}=data;
      if (typeof remittanceId!=='string' || !/^[a-f0-9]{64}$/.test(remittanceId) ||
          !Number.isSafeInteger(reviewVersion) || reviewVersion<0) invalid('Elegí la rendición que querés corregir.');
      return {action,cycleId,operationId,depositCents,transferCents,remittanceId,reviewVersion};
    }
    return {...command,depositCents,transferCents,amountCents};
  }
  if (action === 'expense' && adminMonthlyAmounts.has(data.category) && data.amount == null) {
    invalid('Ingresá el importe del gasto. Si no aparece el campo de importe, recargá la Caja.');
  }
  const amountCents = amountInCents(data.amount,action !== 'expenses');
  if (action === 'expenses') return {...command,amountCents};
  if (action === 'expense') {
    const {category,expenseMonth} = data;
    if (!expenseCategories.has(category)) invalid('Elegí un concepto de gasto válido.');
    if (adminMonthlyAmounts.has(category)) {
      if (typeof expenseMonth !== 'string' || !validMonth(expenseMonth)) invalid('El gasto mensual necesita un mes válido.');
      return {...command,amountCents,category,expenseMonth};
    }
    return {...command,amountCents,category};
  }
  // Do not reinterpret a trip drafted before a mode switch. Historical map
  // commands retain the same fingerprint, including when replayed after a switch.
  if (data.billingMode === 'rental') {
    if (['origin','destination','distanceKm','customer','invoiceRequest','remisNumber','viajePrivado']
        .some(key => data[key] != null)) invalid('El alquiler no admite un recorrido fiscal ni datos del pasajero.');
    if (typeof data.earnedDay !== 'string' || !validDate(data.earnedDay)) invalid('La fecha del servicio no es válida.');
    const {billingModeVersion,earnedDay} = data;
    if (!Number.isSafeInteger(billingModeVersion) || billingModeVersion < 1) invalid('Actualizá la modalidad de facturación de la caja.');
    let internalDestination;
    try { internalDestination=normalizeRentalDestination(data.internalDestination); }
    catch (err) { invalid(err.message); }
    return {...command,amountCents,billingMode:'rental',billingModeVersion,earnedDay,
      ...(internalDestination ? {internalDestination} : {})};
  }
  if (data.billingMode != null && data.billingMode !== 'service') invalid('La modalidad de facturación no es válida.');
  const origin = servicePlace(data.origin), destination = servicePlace(data.destination);
  if (origin.source === destination.source && origin.id === destination.id) invalid('Elegí dos lugares diferentes.');
  const local = origin.source==='catalog' && destination.source==='catalog' && tourismRoute(origin.id,destination.id);
  const distanceKm = local ? local.distance : data.distanceKm;
  if (!Number.isFinite(distanceKm) || distanceKm <= 0 || distanceKm > 20000) invalid('Los kilómetros del recorrido no son válidos.');
  const customer = invoiceCustomer(data.customer);
  if (amountCents >= 1000000000 && !customer.requested) invalid('Para cobrar $10.000.000 o más, identificá al pasajero.');
  return {...command,amountCents,origin,destination,distanceKm,customer,...(local ? {distanceSource:'catalog'} : {}),
    ...classifyDeparture(origin,data.remisNumber,data.viajePrivado)};
}

function normalizeAdmin(data) {
  const {action,driverUid} = data || {};
  if (typeof driverUid !== 'string' || !driverUid || driverUid.length > 128 ||
      driverUid.includes('/') || ['.','..'].includes(driverUid)) invalid('Elegí el chofer de la Caja.');
  if (action === 'load') return {action:'get',driverProfileId:driverUid};
  if (!['income','expense'].includes(action)) invalid('Operación de administración inválida.');
  const {cycleId,revision,operationId,holder,method} = data;
  if (typeof cycleId !== 'string' || !keyPattern.test(cycleId) || typeof operationId !== 'string' ||
      !keyPattern.test(operationId) || !Number.isSafeInteger(revision) || revision < 0) invalid('Falta identificar la operación y la versión de la Caja.');
  if (!['explora','driver'].includes(holder) || !['cash','digital'].includes(method)) invalid('Elegí quién recibió o pagó y el medio de pago.');
  const amountCents = amountInCents(data.amount,true);
  const detail = requiredText(data.detail,300,'Ingresá un detalle de la operación de hasta 300 caracteres.');
  const command = {action,cycleId,revision,operationId,driverProfileId:driverUid,holder,method,amountCents,detail};
  if (action === 'income') return command;

  const expenseType = data.category;
  const category = monthlyChargeConcept(expenseType) || expenseType;
  if (category === 'prestamo') invalid('Los préstamos se registran en su cuenta separada.');
  if (!expenseCategories.has(category) && !expensePolicy.find(category)) invalid('Elegí un concepto de gasto válido.');
  const expenseMonth = data.expenseMonth;
  if (adminMonthlyAmounts.has(category) && (typeof expenseMonth !== 'string' || !validMonth(expenseMonth))) {
    invalid('El gasto mensual necesita el mes vigente.');
  }
  const {proofPath,withoutReceipt} = data;
  const proofBase = 'gastos/'+driverUid+'/'+operationId+'/';
  if (withoutReceipt === true) {
    if (proofPath) invalid('Seleccioná un comprobante o Sin comprobante.');
  } else {
    if (typeof proofPath !== 'string' || !proofPath.startsWith(proofBase)) invalid('Adjuntá el comprobante de esta operación.');
    const name = proofPath.slice(proofBase.length);
    if (!/^[A-Za-z0-9_.-]{1,255}$/.test(name) || ['.','..'].includes(name)) invalid('El nombre del comprobante no es válido.');
  }
  return {...command,category,expenseType,...(adminMonthlyAmounts.has(category) ? {expenseMonth} : {}),
    ...(withoutReceipt === true ? {withoutReceipt:true} : {proofPath})};
}

function newCycle(uid,now) {
  return {driverUid:uid, settlementModel:MODEL, cycleId:randomUUID(), openedAtMs:now,
    revision:0, revenueCents:0, expensesCents:0, serviceCount:0, remittedCents:0};
}

function davidShareCents(netCents) {
  // An odd cent goes to David's side of the transfer in either direction.
  return Math.sign(netCents) * Math.round(Math.abs(netCents) / 2);
}

function billingSnapshot(box) {
  return {billingMode:box.billingMode || 'service',billingModeVersion:box.billingModeVersion ?? 0,
    ...(box.nonFiscalTrial===true ? {nonFiscalTrial:true} : {})};
}

function settlementCents(box) {
  const netCents = box.revenueCents - box.expensesCents;
  const davidShare = davidShareCents(netCents);
  const driverShare = netCents-davidShare;
  const driverMoney = (box.driverRevenueCents ?? box.revenueCents) - (box.driverExpensesCents ?? box.expensesCents);
  const remitted=box.remittedCents ?? 0;
  return {netCents,davidShare,driverShare,remitted,toDavid:driverMoney-driverShare-remitted};
}

function summary(box) {
  const {netCents,davidShare,driverShare,remitted,toDavid}=settlementCents(box);
  return {cycleId:box.cycleId, revision:box.revision, sequence:box.sequence ?? box.revision, revenue:box.revenueCents / 100,
    expenses:box.expensesCents / 100, net:netCents / 100, toDavid:toDavid / 100,
    remitted:remitted / 100,
    driverShare:driverShare / 100, davidShare:davidShare / 100,
    serviceCount:box.serviceCount,...billingSnapshot(box),
    ...monthlySnapshot(box)};
}

function currentSummary(box) {
  return {...summary(box),...(box.proofCorrections ? {proofCorrections:box.proofCorrections} : {})};
}

function incrementGross(box,key,driverKey,amountCents,holder) {
  const total = box[key]+amountCents;
  if (!Number.isSafeInteger(total)) invalid('El total de la Caja excede el importe admitido.');
  box[driverKey] = (box[driverKey] ?? box[key]) + (holder==='explora' ? 0 : amountCents);
  box[key] = total;
}

function monthlySnapshot(box) {
  return box.expenseMonth ? {expenseMonth:box.expenseMonth,monthlyExpenses:box.monthlyExpenses || {}} : {};
}

function monthlyExpenseExists({category,expenseMonth}) {
  return new HttpsError('already-exists','Este gasto mensual ya está registrado para tu cuenta.',{
    reason:'monthly-expense-already-paid',category,expenseMonth
  });
}

function adminMonthlyGuard(db,profileId,month,category) {
  return db.collection('admin_audit').doc(monthlyChargeId(profileId,month,category));
}

function recordedAdminAmount(expense) {
  return Number(expense.amount ?? expense.monto) || 0;
}

async function adminPaidExpenses(tx,db,uid,profileId,month,categories) {
  const expenses = db.collection('gastos');
  const driverIds = [...new Set([profileId,uid])];
  const guardEntries = await Promise.all(categories.map(async category => {
    const snap = await tx.get(adminMonthlyGuard(db,profileId,month,category));
    const guard = snap.data();
    if (guard?.cashboxExpense === true) return [category,recordedAdminAmount(guard)];
    const priorId = guard?.expenseId;
    if (!priorId) return null;
    if (typeof priorId !== 'string' || priorId.includes('/')) {
      throw new HttpsError('failed-precondition','No se pudo verificar el registro del gasto mensual.');
    }
    const prior = await tx.get(expenses.doc(priorId));
    const expense = prior.data();
    return expense && driverIds.includes(monthlyExpenseOwner(expense)) &&
      monthlyDigitalExpenseConcept(expense,month) === category ? [category,recordedAdminAmount(expense)] : null;
  }));
  const paid = Object.fromEntries(guardEntries.filter(Boolean));
  if (categories.every(category => Object.hasOwn(paid,category))) return paid;

  // Older digital expenses can precede the guard and use any recognized owner
  // field. Recheck owner precedence when a secondary field matched the query.
  const owners = Filter.or(...monthlyExpenseOwnerFields.map(field => Filter.where(field,'in',driverIds)));
  const snapshot = await tx.get(expenses.where(owners).select(...legacyExpenseFields));
  for (const record of snapshot.docs) {
    const expense = record.data();
    if (!driverIds.includes(monthlyExpenseOwner(expense))) continue;
    const category = monthlyDigitalExpenseConcept(expense,month);
    if (categories.includes(category) && !Object.hasOwn(paid,category)) paid[category] = recordedAdminAmount(expense);
  }
  return paid;
}

async function addCategorizedExpense({tx,db,box,next,uid,profileId,command,receiptRef,receiptData,now,expensePin,enteredPin}) {
  const {category,expenseMonth,amountCents} = command;
  if (expenseMonth) {
    const currentMonth = monthlyChargeMonth(now);
    if (expenseMonth !== currentMonth || (box.expenseMonth && box.expenseMonth > expenseMonth)) {
      throw new HttpsError('failed-precondition','Cambió el mes. Actualizá los gastos y confirmá otra vez.',{
        reason:'cashbox-expense-month-changed',expenseMonth:currentMonth,category
      });
    }
    const paid = box.expenseMonth === expenseMonth ? box.monthlyExpenses || {} : {};
    if (Object.hasOwn(paid,category)) throw monthlyExpenseExists(command);
    const attemptsRef = command.driverProfileId ? db.collection('driver_cashbox_expense_attempts').doc(uid) : null;
    if (attemptsRef && amountCents !== adminMonthlyAmounts.get(category)) {
      throw new HttpsError('invalid-argument','Actualizá el importe del gasto mensual y volvé a confirmar.',{
        reason:'cashbox-expense-amount-mismatch'
      });
    }
    const attempt = attemptsRef ? await checkPin(tx,attemptsRef,expensePin,enteredPin,now,'el gasto mensual',{
      reason:'cashbox-expense-pin'
    }) : null;
    if (attempt?.error) {
      if (attempt.update) tx.set(attemptsRef,attempt.update);
      return attempt.error;
    }
    if (adminMonthlyCategories.includes(category)) {
      const adminPaid = await adminPaidExpenses(tx,db,uid,profileId,expenseMonth,[category]);
      if (Object.hasOwn(adminPaid,category)) throw monthlyExpenseExists(command);
      const guardRef = adminMonthlyGuard(db,profileId,expenseMonth,category);
      // Older Admin versions accept only a gastos document ID. The ledger path
      // makes those versions reject this guard instead of overwriting it.
      tx.set(guardRef,{type:'monthly_cashbox_expense', cashboxExpense:true, driverUid:profileId,
        expenseMonth,concept:category,expenseId:receiptRef.path,amount:amountCents/100,
        operationId:command.operationId,createdAtMs:now});
    }
    if (attempt?.update) tx.set(attemptsRef,attempt.update);
    next.expenseMonth = expenseMonth;
    next.monthlyExpenses = {...paid,[category]:amountCents/100};
    receiptData.expenseMonth = expenseMonth;
  }
  incrementGross(next,'expensesCents','driverExpensesCents',amountCents,command.holder);
  receiptData.category = category;
  return null;
}

function openSnapshot(box,name,now,profileId) {
  return {...box,...summary(box),driverName:name,driverProfileId:profileId,currency:'ARS',updatedAtMs:now};
}

function fiscalScope(origin,destination) {
  if (!origin.country || !destination.country) return 'unknown';
  if (origin.country !== destination.country) return 'international';
  return origin.country === 'AR' ? 'national' : 'unknown';
}

// These records have real notifications and proofs. Only the server-owned
// identity distinguishes a trial from income for a taxable rental month.
function rentalFields(uid,day) {
  return isTrialDriver(uid) ? {nonFiscalTrial:true,isTest:true} : {rentalMonth:day.slice(0,7)};
}

function billingRecord({uid,name,command,now,businessId,before,after}) {
  const {origin,destination,distanceKm,customer,operationId} = command;
  const amount = command.amountCents / 100;
  const rental = command.billingMode === 'rental';
  const serviceDate = rental ? command.earnedDay : localDate(new Date(now));
  const saturday = new Date(serviceDate+'T12:00:00Z');
  saturday.setUTCDate(saturday.getUTCDate() - (saturday.getUTCDay()+1)%7);
  const service = rental ? 'Servicio' : origin.label+' → '+destination.label;
  const fiscal = rental ? {billingMode:'rental',...rentalFields(uid,serviceDate)} : {
    billingMode:'service',origin,destination,distanceKm,
    distanceSource:command.distanceSource || 'google',
    ...(Object.hasOwn(command,'remisNumber') ? {remisNumber:command.remisNumber,viajePrivado:command.viajePrivado,isPrivateTrip:command.isPrivateTrip} : {}),
    invoiceRequest:{version:'arca_c_v1', serviceDate, origin:origin.label, destination:destination.label, distanceKm,
      scope:fiscalScope(origin,destination), paymentChannel:'driver_collected', customer}
  };
  return {
    driverUid:uid, choferUid:uid, uid, ownerUid:uid, driverId:uid, operatorUid:uid, driverName:name, operatorName:name,
    type:'billing', method:'driver_collected', paymentMethod:'driver_collected', moneyHolder:'driver',
    amount, monto:amount, valor:amount, finalPrice:amount, grossAmount:amount, currency:'ARS',
    service, serviceDescription:service, detail:service, ...fiscal,
    ...(rental && command.internalDestination ? {internalDestination:command.internalDestination} : {}),
    status:'completed', source:'driver_cashbox', settlementModel:MODEL, cashboxCycleId:before.cycleId,
    cashboxToDavidBefore:before.toDavid, cashboxToDavidAfter:after.toDavid,
    idempotencyKey:operationId, clientOperationId:operationId, dayKey:serviceDate, weeklyPeriodId:saturday.toISOString().slice(0,10),
    createdAtMs:now, createdAt:Timestamp.fromMillis(now), ...(businessId ? {businessId} : {})
  };
}

function adminMovementRecord({uid,profileId,name,actorUid,command,now,businessId,proof,billingMode}) {
  const amount = command.amountCents/100;
  const timestamp = Timestamp.fromMillis(now);
  const base = {
    driverUid:uid,choferUid:uid,uid,driverProfileId:profileId,driverName:name,operatorName:name,
    amount,monto:amount,detail:command.detail,createdByUid:actorUid,createdByRole:'admin',registeredByAdmin:true,
    source:'admin_cashbox',settlementModel:MODEL,cashboxCycleId:command.cycleId,currency:'ARS',
    clientOperationId:command.operationId,idempotencyKey:command.operationId,
    dayKey:localDate(new Date(now)),createdAtMs:now,createdAt:timestamp,...(businessId ? {businessId} : {})
  };
  if (command.action === 'income') return {
    billingMode,...(billingMode === 'rental' ? rentalFields(uid,base.dayKey) : {}),
    ...base,type:'cashbox_income',status:'completed',method:command.method,paymentMethod:command.method,
    moneyHolder:command.holder,excludeFromBillingGross:true,excludeFromCashbox:true,suppressTelegram:true
  };
  const expenseLabel = cashboxMonthlyExpenses.find(item=>item.category===command.category)?.label ||
    expensePolicy.find(command.expenseType)?.label || 'Otro';
  const attachment = command.withoutReceipt ? {
    receiptRequired:false,receiptStatus:'waived_by_admin',receiptWaived:true,receiptWaivedByUid:actorUid,
    receiptWaivedByRole:'admin',receiptWaivedAtMs:now,receiptWaivedAt:timestamp
  } : {
    proofPath:command.proofPath,receiptPath:command.proofPath,proofUrl:proof.url,receiptUrl:proof.url,
    proofMimeType:proof.mimeType,proofFileName:command.proofPath.split('/').at(-1)
  };
  return {
    ...base,...attachment,type:'expense',status:'active',expenseType:command.expenseType,category:command.category,
    ...(isTrialDriver(uid) ? {nonFiscalTrial:true,isTest:true} : {}),
    expenseLabel,payerRole:command.holder,expensePaymentMethod:command.method,autoApplyToBilling:false,
    billingImpactMode:'cashbox',...(command.expenseMonth ? {expenseMonth:command.expenseMonth,monthlyConcept:command.category} : {})
  };
}

async function readDriver(tx,db,uid) {
  const profiles = db.collection('choferes');
  const direct = await tx.get(profiles.doc(uid));
  if (direct.exists) return direct;
  // Older profiles may have a separate document ID. Only server-managed owner fields identify a driver.
  for (const field of ['authUid','uid','driverUid','choferUid','driverId','choferId']) {
    const matches = await tx.get(profiles.where(field,'==',uid));
    if (matches.docs.length > 1) denied();
    if (matches.docs.length === 1) return matches.docs[0];
  }
  denied();
}

const pinAttemptWindow = 15 * 60 * 1000;
const fourDigits = value => typeof value === 'string' && value.length === 4 && /^[0-9]{4}$/.test(value);

async function checkPin(tx,ref,expected,entered,now,operation,details) {
  const locked = retryAfterMs => new HttpsError('resource-exhausted',
    'Demasiados intentos de PIN. Podés volver a intentar '+operation+' en '+Math.ceil(retryAfterMs/60000)+' min.',
    {...details,retryAfterMs});
  if (!fourDigits(expected)) {
    throw new HttpsError('failed-precondition','El PIN para '+operation+' todavía no está configurado.',details);
  }
  const snap = await tx.get(ref);
  const previous = snap.data() || {};
  if (previous.blockedUntilMs > now) return {error:locked(previous.blockedUntilMs-now)};
  const incorrect = new HttpsError('invalid-argument','PIN incorrecto. Ingresá el PIN de cuatro dígitos para '+operation+'.',details);
  if (!fourDigits(entered)) return {error:incorrect};
  if (timingSafeEqual(Buffer.from(expected,'ascii'),Buffer.from(entered,'ascii'))) {
    return {update:snap.exists ? {failures:0,windowStartedAtMs:now,blockedUntilMs:0} : null};
  }
  const sameWindow = Number.isFinite(previous.windowStartedAtMs) && now < previous.windowStartedAtMs+pinAttemptWindow;
  const failures = (sameWindow ? previous.failures : 0) + 1;
  const blockedUntilMs = failures >= 5 ? now+pinAttemptWindow : 0;
  return {error:blockedUntilMs ? locked(blockedUntilMs-now) : incorrect,
    update:{failures,windowStartedAtMs:sameWindow ? previous.windowStartedAtMs : now,blockedUntilMs}};
}

// Archived files and their server metadata are the only source of evidence.
// A hash can be claimed just once, across drivers, methods and cashbox cycles.
async function claimProofs({db,tx,now,command,remittanceId,archived,previous}) {
  const proofs={}, guards=new Map();
  const duplicate=()=>new HttpsError('already-exists','Ese comprobante ya se usó en una rendición.',{
    reason:'remittance-proof-used'
  });
  for (const method of proofKinds(command)) {
    const {path,generation,contentType,size,md5Hash}=archived?.[method] || {};
    const digest=typeof md5Hash==='string' ? Buffer.from(md5Hash,'base64') : null;
    if (typeof path!=='string' || !path || !/^\d+$/.test(String(generation)) ||
        typeof contentType!=='string' || !contentType || !Number.isSafeInteger(Number(size)) || Number(size)<=0 ||
        digest?.length!==16 || digest.toString('base64')!==md5Hash) {
      throw new HttpsError('failed-precondition','No se pudo verificar el comprobante de '+
        (method==='deposit'?'depósito.':'transferencia.'),{reason:'remittance-proof-missing',method});
    }
    proofs[method]={path,generation:String(generation),contentType,size:Number(size),md5Hash};
    const key=hash(md5Hash);
    if (guards.has(key)) throw duplicate();
    guards.set(key,{ref:db.collection('driver_remittance_proofs').doc(key),
      retained:previous?.[method]?.md5Hash===md5Hash});
  }
  const entries=[...guards.values()];
  if (previous && entries.every(item=>item.retained))
    throw new HttpsError('failed-precondition','Adjuntá al menos un comprobante diferente.',
      {reason:'remittance-proof-unchanged'});
  const claims=await Promise.all(entries.map(({ref})=>tx.get(ref)));
  for (const [index,{ref,retained}] of entries.entries()) {
    if (retained ? claims[index].data()?.remittanceId!==remittanceId : claims[index].exists) throw duplicate();
    if (!retained) tx.create(ref,{remittanceId,createdAtMs:now});
  }
  return proofs;
}

async function recordRemittance({db,tx,uid,profileId,name,now,command,operationKey,archived}) {
  const {depositCents,transferCents,amountCents,cycleId,operationId}=command;
  const proofs=await claimProofs({db,tx,now,command,remittanceId:operationKey,archived});
  tx.create(db.collection('driver_remittances').doc(operationKey),{
    driverUid:uid,driverProfileId:profileId,driverName:name,operationId,cycleId,proofs,
    depositCents,transferCents,amountCents,currency:'ARS',status:'submitted',closed:true,
    createdAtMs:now,createdAt:Timestamp.fromMillis(now)
  });
}

// Corrections replace evidence only. The original payment ID, amounts and
// operation remain immutable. Keep each rejected generation for audit.
async function correctProof({db,tx,box,boxRef,profileId,now,command,upload}) {
  const {cycleId,remittanceId,reviewVersion,operationId,depositCents,transferCents}=command;
  const stale=()=>new HttpsError('failed-precondition','Esta rendición ya no espera correcciones.',
    {reason:'remittance-correction-stale'});
  const pending=box.proofCorrections?.find(entry=>entry.remittanceId===remittanceId);
  if (!pending || pending.cycleId!==cycleId || pending.reviewVersion!==reviewVersion) throw stale();
  const {ref,closed,docs}=await checkedClosure(db,tx,profileId,cycleId);
  const doc=docs.find(record=>record.id===remittanceId);
  const row=doc?.data();
  if (!row || closed.driverUid!==box.driverUid || closed.reviewStatus!=='rejected' ||
      closed.reviewVersion!==reviewVersion || operationId===row.operationId) throw stale();
  if (row.depositCents!==depositCents || row.transferCents!==transferCents)
    invalid('Solo se pueden corregir los comprobantes. Los importes ya están registrados.');
  const proofs=await claimProofs({db,tx,now,command,remittanceId,archived:await upload(),previous:row.proofs});
  const version=db.collection('driver_remittances/'+remittanceId+'/proof_versions').doc(String(reviewVersion));
  tx.create(version,{proofs:row.proofs,operationId:row.proofOperationId??row.operationId,
    rejectedByUid:closed.reviewedByUid,rejectedAtMs:closed.reviewedAtMs,replacedAtMs:now});
  const correctedAtMs=Math.max(now,(closed.correctedAtMs??0)+1);
  tx.update(doc.ref,{proofs,proofOperationId:operationId,correctedAtMs});
  const proofCorrections=box.proofCorrections.filter(entry=>entry.remittanceId!==remittanceId);
  if (!proofCorrections.some(entry=>entry.cycleId===cycleId)) {
    tx.update(ref,{reviewStatus:'pending',reviewVersion:reviewVersion+1,correctedAtMs,
      reviewedByUid:null,reviewedAtMs:null});
  }
  const changes={proofCorrections,sequence:(box.sequence??box.revision)+1,updatedAtMs:now};
  tx.update(boxRef,changes);
  return currentSummary({...box,...changes});
}

async function driverCashbox({db,request,isEligibleDriver,now=Date.now(),businessId,closePin,getRemittanceProofs}) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated','Iniciá sesión para abrir la caja.');
  const token = request.auth.token || {};
  if (token.admin === true || token.isAdmin === true || !(await isEligibleDriver(uid,token))) denied();
  return recordCashbox({db,request,command:normalize(request.data),actorUid:uid,isEligibleDriver,now,businessId,closePin,getRemittanceProofs});
}

async function adminDriverCashbox({db,request,assertAdmin,isEligibleDriver,now=Date.now(),businessId,expensePin,getProof}) {
  const actorUid = await assertAdmin(request);
  if (request.data?.action === 'performance') {
    const currentOnly = request.data.includeHistory === false;
    if (Object.keys(request.data).some(key=>key!=='action' && !(currentOnly && key==='includeHistory')))
      invalid('La consulta de rendimiento no requiere otros datos.');
    return require('./driver-efficiency').driverEfficiency(db,now,!currentOnly);
  }
  const command = normalizeAdmin(request.data);
  return recordCashbox({db,request,command,actorUid,isEligibleDriver,now,businessId,expensePin,getProof});
}

async function recordCashbox({db,request,command,actorUid,isEligibleDriver,now,businessId,closePin,expensePin,getProof,getRemittanceProofs}) {
  const adminAction = Boolean(command.driverProfileId);
  let proofRequest;
  const result = await db.runTransaction(async tx => {
    const chosen = adminAction ? await tx.get(db.collection('choferes').doc(command.driverProfileId)) : null;
    if (chosen && !chosen.exists) throw new HttpsError('not-found','No encontramos al chofer seleccionado.');
    const chosenProfile = chosen?.data();
    const uid = chosen ? chosenProfile.authUid || chosenProfile.uid || chosen.id : actorUid;
    if (typeof uid !== 'string' || !uid || uid.includes('/') || ['.','..'].includes(uid)) denied();
    const boxRef = db.collection('driver_cashboxes').doc(uid);
    const operationKey = command.operationId && hash([uid,command.operationId]);
    const receiptRef = operationKey && db.collection('driver_cashbox_operations').doc(operationKey);
    const {revision,...effect} = command;
    const fingerprint = receiptRef && hash(adminAction || command.action==='remit' ? effect : command);
    // Recheck trial credentials on every operation, including offline replays,
    // even when the live cashbox already has a cached billing mode.
    const trial=isTrialDriver(uid);
    const [driver, admin, administrador, existing, receipt, trialMode] = await Promise.all([
      chosen || readDriver(tx,db,uid), tx.get(db.collection('admins').doc(uid)), tx.get(db.collection('administradores').doc(uid)),
      tx.get(boxRef), receiptRef && tx.get(receiptRef),trial ? readDriverBillingMode({db,tx,uid}) : null
    ]);
    const profile = driver.data();
    const boundUid = profile.authUid || profile.uid;
    if (admin.exists || administrador.exists || (boundUid && boundUid !== uid) || profile.admin === true ||
        profile.isAdmin === true || !(await isEligibleDriver(driver.id,profile))) denied();
    const name = String(profile.displayName || profile.nombreCompleto || profile.nombre || profile.username || 'Chofer');
    const box = existing.exists ? {...existing.data()} : newCycle(uid,now);
    if (adminAction && box.driverProfileId && box.driverProfileId !== driver.id) denied();
    if (trial) {
      if (driver.id!==uid || (profile.uid && profile.uid!==uid) ||
          (existing.exists && (box.driverUid!==uid || box.driverProfileId!==uid || box.nonFiscalTrial!==true ||
            box.billingMode!==trialMode.mode || box.billingModeVersion!==trialMode.version))) denied();
      box.nonFiscalTrial=true;
    } else if (box.nonFiscalTrial || isTrialDriver(driver.id)) denied();
    if (command.action === 'history') return driverCashboxHistory(tx,db,uid,existing.data()?.cycleId,command.cursor);
    if (command.action === 'get') {
      if (!box.billingMode || box.billingModeVersion == null) {
        const mode=trialMode ?? await readDriverBillingMode({db,tx,uid});
        if (mode.driverProfileId && mode.driverProfileId !== driver.id) denied();
        box.billingMode=mode.mode;
        box.billingModeVersion=mode.version;
        if (existing.exists) {
          box.sequence=(box.sequence ?? box.revision)+1;
          tx.update(boxRef,{...billingSnapshot(box),sequence:box.sequence});
        }
      }
      if (!existing.exists) tx.create(boxRef,openSnapshot(box,name,now,driver.id));
      return currentSummary(box);
    }
    if (command.action === 'expense-status') {
      const expenseMonth = monthlyChargeMonth(now);
      const paid = box.expenseMonth === expenseMonth ? box.monthlyExpenses : {};
      const categories = adminMonthlyCategories.filter(category => !Object.hasOwn(paid || {},category));
      const adminPaid = categories.length ? await adminPaidExpenses(tx,db,uid,driver.id,expenseMonth,categories) : {};
      return {expenseMonth,monthlyExpenses:{...paid,...adminPaid}};
    }
    if (receipt?.exists) {
      if (receipt.data().fingerprint !== fingerprint) throw new HttpsError('already-exists','La clave de la operación ya se usó con otros datos.');
      if (!existing.exists) throw new HttpsError('failed-precondition','No se encontró la caja de esta operación.');
      return currentSummary(box);
    }
    if (command.action==='correctProof') {
      if (!existing.exists || box.driverUid!==uid || (box.driverProfileId && box.driverProfileId!==driver.id)) denied();
      if (!getRemittanceProofs) throw new HttpsError('failed-precondition','No se pueden verificar los comprobantes.');
      const result=await correctProof({db,tx,box,boxRef,profileId:driver.id,now,command,
        upload:()=>proofRequest??=getRemittanceProofs(uid,command)});
      tx.create(receiptRef,{driverUid:uid,action:command.action,cycleId:command.cycleId,operationId:command.operationId,
        remittanceId:command.remittanceId,fingerprint,createdAtMs:now,createdAt:Timestamp.fromMillis(now)});
      return result;
    }
    if (command.action === 'expenses') {
      throw new HttpsError('failed-precondition','Los gastos totales se calculan con los gastos cargados por concepto.');
    }
    if (!existing.exists || command.cycleId !== box.cycleId || command.revision > box.revision ||
        (command.action === 'close' && command.revision !== box.revision)) {
      throw new HttpsError('aborted','La caja cambió. Actualizá los importes antes de confirmar.');
    }
    // The live sequence also advances across a close, when the cycle revision resets.
    const sequence=(box.sequence ?? box.revision)+1;
    let next = {...box, revision:box.revision+1, sequence};
    const receiptData = {driverUid:uid,cycleId:box.cycleId,operationId:command.operationId,action:command.action,
      ...(trial ? {nonFiscalTrial:true} : {}),
      fingerprint,settlementModel:MODEL,createdAtMs:now,createdAt:Timestamp.fromMillis(now)};
    let sourceRef, proof, closingBox;
    if (adminAction) {
      sourceRef = command.action==='income' ? db.collection('billing_records').doc('cashbox_'+operationKey) :
        db.collection('gastos').doc(command.operationId);
      if ((await tx.get(sourceRef)).exists) {
        throw new HttpsError('already-exists','La operación ya existe en Movimientos. No se registró otra vez.');
      }
      if (command.proofPath) {
        proofRequest ??= getProof(command.proofPath);
        proof = await proofRequest;
        if (!proof?.url) throw new HttpsError('failed-precondition','No se encontró el comprobante de esta operación.');
      }
      Object.assign(receiptData,{actorUid,actorRole:'admin',holder:command.holder,method:command.method,
        sourceCollection: command.action==='income' ? 'billing_records' : 'gastos',sourceId:sourceRef.id});
    }
    if (command.action === 'service' || command.action === 'income') {
      // Read the server-owned setting in the same transaction as the receipt.
      // Existing operation IDs returned above must not increment a month twice.
      const mode=trialMode ?? await readDriverBillingMode({db,tx,uid});
      if (mode.driverProfileId && mode.driverProfileId !== driver.id) denied();
      if (command.action==='service' && ((command.billingMode || 'service')!==mode.mode ||
          (mode.mode==='rental' && command.billingModeVersion!==mode.version))) {
        throw new HttpsError('failed-precondition','Cambió la modalidad de facturación. Revisá el servicio y cargalo de nuevo.',{
          reason:'cashbox-billing-mode-changed',billingMode:mode.mode,billingModeVersion:mode.version
        });
      }
      next.billingMode = mode.mode;
      next.billingModeVersion = mode.version;
      Object.assign(receiptData,billingSnapshot(next));
      if (mode.mode==='rental') {
        const earnedDay=command.earnedDay || localDate(new Date(now));
        const apply=await prepareRentalPayment({db,tx,uid,mode,amountCents:command.amountCents,now,earnedDay});
        receiptData.earnedDay=earnedDay;
        apply();
      }
    }
    if (command.action === 'service') {
      incrementGross(next,'revenueCents','driverRevenueCents',command.amountCents,'driver');
      next.serviceCount++;
      const paymentRef = db.collection('billing_records').doc('cashbox_'+operationKey);
      tx.create(paymentRef,billingRecord({uid,name,command,now,businessId,before:summary(box),after:summary(next)}));
      receiptData.paymentId = paymentRef.id;
    } else if (command.action === 'income') {
      incrementGross(next,'revenueCents','driverRevenueCents',command.amountCents,command.holder);
    } else if (command.action === 'expense') {
      const pinError = await addCategorizedExpense({tx,db,box,next,uid,profileId:driver.id,command,
        receiptRef,receiptData,now,expensePin,enteredPin:request.data.pin});
      if (pinError) return pinError;
    } else if (command.action === 'remit') {
      const {toDavid,remitted}=settlementCents(box);
      // Recheck the exact balance on every transaction attempt, including
      // after another device changes this box while proofs are being archived.
      if (command.amountCents!==toDavid || !Number.isSafeInteger(remitted+command.amountCents)) {
        const partial=command.amountCents<toDavid;
        throw new HttpsError('failed-precondition',partial ?
          'Tenés que rendir el saldo completo. Actualizá la caja.' :
          'La rendición supera el saldo pendiente. Actualizá la caja.',
          {reason:partial?'remittance-amount-below-balance':'remittance-amount-exceeds-balance'});
      }
      if (!getRemittanceProofs) throw new HttpsError('failed-precondition','No se pueden verificar los comprobantes.');
      // Retry a conflicted transaction with the same immutable file generations.
      proofRequest ??= getRemittanceProofs(uid,command);
      await recordRemittance({db,tx,uid,profileId:driver.id,name,now,command,operationKey,archived:await proofRequest});
      next.remittedCents=remitted+command.amountCents;
      receiptData.remittanceId=operationKey;
      closingBox=next;
    } else {
      if (!box.revenueCents && !box.expensesCents) throw new HttpsError('failed-precondition','La caja está vacía.');
      if (settlementCents(box).toDavid>0) {
        throw new HttpsError('failed-precondition','Rendí el saldo pendiente con sus comprobantes para cerrar la caja.',{
          reason:'cashbox-remittance-required'
        });
      }
      const attemptsRef = db.collection('driver_cashbox_close_attempts').doc(uid);
      const attempt = await checkPin(tx,attemptsRef,closePin,request.data.pin,now,'el cierre');
      if (attempt.update) tx.set(attemptsRef,attempt.update);
      // Commit the failed-attempt counter before returning an error to the caller.
      if (attempt.error) return attempt.error;
      closingBox=box;
    }
    if (closingBox) {
      const closed = summary(closingBox);
      const closureRef = db.collection('driver_cashbox_closures').doc(box.cycleId);
      // Do not present the final payment alone as the entire breakdown
      // when this cycle already contained a legacy partial remittance.
      const methods=command.action==='remit' && !box.remittedCents ?
        {depositCents:command.depositCents,transferCents:command.transferCents} : {};
      tx.create(closureRef,{...closed,driverUid:uid,driverProfileId:driver.id,driverName:name,...methods,
        ...(closed.remitted>0 ? {reviewStatus:'pending',reviewVersion:0} : {}),
        settlementModel:MODEL,status:'closed',currency:'ARS',openedAtMs:box.openedAtMs,closedAtMs:now,
        closedAt:Timestamp.fromMillis(now),operationId:command.operationId});
      receiptData.closureId = closureRef.id;
      next = {...newCycle(uid,now),sequence,...billingSnapshot(box),...monthlySnapshot(box),
        ...(box.proofCorrections ? {proofCorrections:box.proofCorrections} : {})};
    }
    if (command.action !== 'close') receiptData.amountCents = command.amountCents;
    if (sourceRef) tx.create(sourceRef,adminMovementRecord({uid,profileId:driver.id,name,actorUid,command,now,businessId,proof,billingMode:next.billingMode}));
    tx.set(boxRef,openSnapshot(next,name,now,driver.id));
    tx.create(receiptRef,receiptData);
    return currentSummary(next);
  });
  if (result instanceof HttpsError) throw result;
  return result;
}

module.exports = {driverCashbox,adminDriverCashbox,readDriver,adminPaidExpenses,settlementCents};
