'use strict';
const {randomUUID, createHash, timingSafeEqual} = require('node:crypto');
const {Timestamp} = require('firebase-admin/firestore');
const {HttpsError} = require('firebase-functions/v2/https');
const {localDate} = require('./arca-invoice');
const {withinArea} = require('./google-route-service');
const {tourismCatalog,tourismRoute} = require('./tourism-catalog.mjs');
const {isIgrDeparture,remisNumbers} = require('./driver-cashbox-airport');

const MODEL = 'driver_net_half_v1';
const keyPattern = /^[A-Za-z0-9_-]{1,128}$/;
const countryCodes = new Map([['AR','AR'],['ARG','AR'],['BR','BR'],['BRA','BR'],['PY','PY'],['PRY','PY']]);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = message => { throw new HttpsError('invalid-argument', message); };
const denied = () => { throw new HttpsError('permission-denied','La caja requiere una cuenta de chofer habilitada.'); };

function amountInCents(amount, isService) {
  if (!Number.isFinite(amount)) invalid('Ingresá un importe válido en pesos.');
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents / 100 !== amount || cents < 0 ||
      (isService && (cents === 0 || amount > 100000000))) invalid('Ingresá un importe válido en pesos, con hasta dos decimales.');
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
  if (action === 'get') return {action};
  if (!['service','expenses','close'].includes(action)) invalid('Operación de caja inválida.');
  const {cycleId,revision,operationId} = data;
  if (typeof cycleId !== 'string' || !keyPattern.test(cycleId) || typeof operationId !== 'string' ||
      !keyPattern.test(operationId) || !Number.isSafeInteger(revision) || revision < 0) invalid('Falta identificar la operación y la versión de la caja.');
  const command = {action,cycleId,revision,operationId};
  if (action === 'close') return command;
  const amountCents = amountInCents(data.amount,action === 'service');
  if (action === 'expenses') return {...command,amountCents};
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

function newCycle(uid,now) {
  return {driverUid:uid, settlementModel:MODEL, cycleId:randomUUID(), openedAtMs:now,
    revision:0, revenueCents:0, expensesCents:0, serviceCount:0};
}

function davidShareCents(netCents) {
  // An odd cent goes to David's side of the transfer in either direction.
  return Math.sign(netCents) * Math.round(Math.abs(netCents) / 2);
}

function summary(box) {
  const netCents = box.revenueCents - box.expensesCents;
  return {cycleId:box.cycleId, revision:box.revision, sequence:box.sequence ?? box.revision, revenue:box.revenueCents / 100,
    expenses:box.expensesCents / 100, net:netCents / 100, toDavid:davidShareCents(netCents) / 100, serviceCount:box.serviceCount};
}

function openSnapshot(box,name,now,profileId) {
  return {...box,...summary(box),driverName:name,driverProfileId:profileId,currency:'ARS',updatedAtMs:now};
}

function fiscalScope(origin,destination) {
  if (!origin.country || !destination.country) return 'unknown';
  if (origin.country !== destination.country) return 'international';
  return origin.country === 'AR' ? 'national' : 'unknown';
}

function billingRecord({uid,name,command,now,businessId,before,after}) {
  const {origin,destination,distanceKm,customer,operationId} = command;
  const amount = command.amountCents / 100;
  const serviceDate = localDate(new Date(now));
  const saturday = new Date(serviceDate+'T12:00:00Z');
  saturday.setUTCDate(saturday.getUTCDate() - (saturday.getUTCDay()+1)%7);
  const service = origin.label+' → '+destination.label;
  return {
    driverUid:uid, choferUid:uid, uid, ownerUid:uid, driverId:uid, operatorUid:uid, driverName:name, operatorName:name,
    type:'billing', method:'driver_collected', paymentMethod:'driver_collected', moneyHolder:'driver',
    amount, monto:amount, valor:amount, finalPrice:amount, grossAmount:amount, currency:'ARS',
    service, serviceDescription:service, detail:service, origin, destination, distanceKm,
    distanceSource:command.distanceSource || 'google',
    ...(Object.hasOwn(command,'remisNumber') ? {remisNumber:command.remisNumber,viajePrivado:command.viajePrivado,isPrivateTrip:command.isPrivateTrip} : {}),
    invoiceRequest:{version:'arca_c_v1', serviceDate, origin:origin.label, destination:destination.label, distanceKm,
      scope:fiscalScope(origin,destination), paymentChannel:'driver_collected', customer},
    status:'completed', source:'driver_cashbox', settlementModel:MODEL, cashboxCycleId:before.cycleId,
    cashboxToDavidBefore:before.toDavid, cashboxToDavidAfter:after.toDavid,
    idempotencyKey:operationId, clientOperationId:operationId, dayKey:serviceDate, weeklyPeriodId:saturday.toISOString().slice(0,10),
    createdAtMs:now, createdAt:Timestamp.fromMillis(now), ...(businessId ? {businessId} : {})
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

const closeAttemptWindow = 15 * 60 * 1000;
const fourDigits = value => typeof value === 'string' && value.length === 4 && /^[0-9]{4}$/.test(value);
const locked = retryAfterMs => new HttpsError('resource-exhausted','Demasiados intentos de PIN. Podés volver a intentar el cierre en '+Math.ceil(retryAfterMs/60000)+' min.',{retryAfterMs});

async function checkClosePin(tx,ref,expected,entered,now) {
  if (!fourDigits(expected)) throw new HttpsError('failed-precondition','El PIN de cierre todavía no está configurado.');
  const snap = await tx.get(ref);
  const previous = snap.data() || {};
  if (previous.blockedUntilMs > now) return locked(previous.blockedUntilMs-now);
  const incorrect = new HttpsError('invalid-argument','PIN incorrecto. Ingresá el PIN de cierre de cuatro dígitos.');
  if (!fourDigits(entered)) return incorrect;
  if (timingSafeEqual(Buffer.from(expected,'ascii'),Buffer.from(entered,'ascii'))) {
    if (snap.exists) tx.set(ref,{failures:0,windowStartedAtMs:now,blockedUntilMs:0});
    return null;
  }
  const sameWindow = Number.isFinite(previous.windowStartedAtMs) && now < previous.windowStartedAtMs+closeAttemptWindow;
  const failures = (sameWindow ? previous.failures : 0) + 1;
  const blockedUntilMs = failures >= 5 ? now+closeAttemptWindow : 0;
  tx.set(ref,{failures,windowStartedAtMs:sameWindow ? previous.windowStartedAtMs : now,blockedUntilMs});
  return blockedUntilMs ? locked(blockedUntilMs-now) : incorrect;
}

async function driverCashbox({db,request,isEligibleDriver,now=Date.now(),businessId,closePin}) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated','Iniciá sesión para abrir la caja.');
  const token = request.auth.token || {};
  if (token.admin === true || token.isAdmin === true || !(await isEligibleDriver(uid,token))) denied();
  const command = normalize(request.data);
  const boxRef = db.collection('driver_cashboxes').doc(uid);
  const operationKey = command.operationId && hash([uid,command.operationId]);
  const receiptRef = operationKey && db.collection('driver_cashbox_operations').doc(operationKey);
  const fingerprint = receiptRef && hash(command);
  const result = await db.runTransaction(async tx => {
    const [driver, admin, administrador, existing, receipt] = await Promise.all([
      readDriver(tx,db,uid), tx.get(db.collection('admins').doc(uid)), tx.get(db.collection('administradores').doc(uid)),
      tx.get(boxRef), receiptRef && tx.get(receiptRef)
    ]);
    const profile = driver.data();
    const boundUid = profile.authUid || profile.uid;
    if (admin.exists || administrador.exists || (boundUid && boundUid !== uid) || profile.admin === true ||
        profile.isAdmin === true || !(await isEligibleDriver(driver.id,profile))) denied();
    const name = String(profile.displayName || profile.nombreCompleto || profile.nombre || profile.username || 'Chofer');
    const box = existing.exists ? existing.data() : newCycle(uid,now);
    if (command.action === 'get') {
      if (!existing.exists) tx.create(boxRef,openSnapshot(box,name,now,driver.id));
      return summary(box);
    }
    if (receipt?.exists) {
      if (receipt.data().fingerprint !== fingerprint) throw new HttpsError('already-exists','La clave de la operación ya se usó con otros datos.');
      if (!existing.exists) throw new HttpsError('failed-precondition','No se encontró la caja de esta operación.');
      return summary(box);
    }
    if (!existing.exists || command.cycleId !== box.cycleId || command.revision > box.revision ||
        (command.action !== 'service' && command.revision !== box.revision)) {
      throw new HttpsError('aborted','La caja cambió. Actualizá los importes antes de confirmar.');
    }
    let next = {...box, revision:box.revision+1};
    const receiptData = {driverUid:uid,cycleId:box.cycleId,operationId:command.operationId,action:command.action,
      fingerprint,settlementModel:MODEL,createdAtMs:now,createdAt:Timestamp.fromMillis(now)};
    if (command.action === 'service') {
      next.revenueCents += command.amountCents;
      if (!Number.isSafeInteger(next.revenueCents)) invalid('El total de la caja excede el importe admitido.');
      next.serviceCount++;
      const paymentRef = db.collection('billing_records').doc('cashbox_'+operationKey);
      tx.create(paymentRef,billingRecord({uid,name,command,now,businessId,before:summary(box),after:summary(next)}));
      receiptData.paymentId = paymentRef.id;
    } else if (command.action === 'expenses') {
      receiptData.previousExpensesCents = box.expensesCents;
      next.expensesCents = command.amountCents;
    } else {
      if (!box.serviceCount && !box.expensesCents) throw new HttpsError('failed-precondition','La caja está vacía.');
      const attemptsRef = db.collection('driver_cashbox_close_attempts').doc(uid);
      const pinError = await checkClosePin(tx,attemptsRef,closePin,request.data.pin,now);
      // Commit the failed-attempt counter before returning an error to the caller.
      if (pinError) return pinError;
      const closed = summary(box);
      const netCents = box.revenueCents - box.expensesCents;
      const closureRef = db.collection('driver_cashbox_closures').doc(box.cycleId);
      tx.create(closureRef,{...closed,driverUid:uid,driverName:name,driverShare:(netCents-davidShareCents(netCents))/100,
        settlementModel:MODEL,status:'closed',currency:'ARS',openedAtMs:box.openedAtMs,closedAtMs:now,
        closedAt:Timestamp.fromMillis(now),operationId:command.operationId});
      receiptData.closureId = closureRef.id;
      next = newCycle(uid,now);
    }
    if (command.action !== 'close') receiptData.amountCents = command.amountCents;
    // This sequence also advances across a close, when the per-cycle revision resets.
    next.sequence = (box.sequence ?? box.revision) + 1;
    tx.set(boxRef,openSnapshot(next,name,now,driver.id));
    tx.create(receiptRef,receiptData);
    return summary(next);
  });
  if (result instanceof HttpsError) throw result;
  return result;
}

module.exports = {driverCashbox};
