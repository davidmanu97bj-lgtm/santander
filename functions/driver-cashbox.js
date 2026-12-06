'use strict';
const {randomUUID, createHash, timingSafeEqual} = require('node:crypto');
const {FieldPath,Timestamp} = require('firebase-admin/firestore');
const {HttpsError} = require('firebase-functions/v2/https');
const {localDate} = require('./arca-invoice');
const {withinArea} = require('./google-route-service');
const {tourismCatalog,tourismRoute} = require('./tourism-catalog.mjs');
const {airportPlace,hotelPlace,cashboxRouteForDestination} = require('./cashbox-routes.mjs');
const {isIgrDeparture,remisNumbers} = require('./driver-cashbox-airport');
const statements = require('./cashbox-statements');

const MODEL = 'driver_net_half_v1';
const collectionChannels = ['qr_card','alias','cash'];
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
    if (place.id === hotelPlace.id) return hotelPlace;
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
  if (origin !== airportPlace && !isIgrDeparture(origin)) invalid('El número de remis corresponde a una salida del aeropuerto IGR.');
  if (number != null && (isPrivate || !remisNumbers.includes(number))) invalid('Elegí un número de remis válido o viaje privado.');
  return {remisNumber:number ?? null,viajePrivado:isPrivate === true,isPrivateTrip:isPrivate === true};
}

function normalize(data) {
  const action = data?.action;
  if (action === 'get') return {action};
  if (['statements','statement','statementPdf'].includes(action)) return statements.normalizeRequest(data);
  if (action === 'timeline') {
    if (typeof data.cycleId !== 'string' || !keyPattern.test(data.cycleId) ||
        (data.afterId != null && (typeof data.afterId !== 'string' || !keyPattern.test(data.afterId)))) invalid('La página de movimientos no es válida.');
    return {action,cycleId:data.cycleId,afterId:data.afterId};
  }
  if (!['service','expense','expenses','close'].includes(action)) invalid('Operación de caja inválida.');
  const {cycleId,revision,operationId} = data;
  if (typeof cycleId !== 'string' || !keyPattern.test(cycleId) || typeof operationId !== 'string' ||
      !keyPattern.test(operationId) || !Number.isSafeInteger(revision) || revision < 0) invalid('Falta identificar la operación y la versión de la caja.');
  const command = {action,cycleId,revision,operationId};
  if (action === 'close') return command;
  const amountCents = amountInCents(data.amount,action === 'service');
  if (action === 'expenses') return {...command,amountCents};
  if (action === 'expense') {
    if (!['fuel','wash'].includes(data.category) || amountCents === 0) invalid('Ingresá un gasto positivo de combustible o lavadero.');
    return {...command,amountCents,category:data.category};
  }
  const useOfficeSettlement = Object.hasOwn(data,'collectionChannel') || data.origin == null;
  if (useOfficeSettlement && !collectionChannels.includes(data.collectionChannel)) invalid('Elegí cómo se cobró el servicio.');
  const selected = servicePlace(data.destination);
  const {origin,destination} = useOfficeSettlement ? cashboxRouteForDestination(selected) : {origin:servicePlace(data.origin),destination:selected};
  if (origin.source === destination.source && origin.id === destination.id) invalid('Elegí dos lugares diferentes.');
  const local = origin.source==='catalog' && destination.source==='catalog' && tourismRoute(origin.id,destination.id);
  const distanceKm = local ? local.distance : data.distanceKm;
  if (!Number.isFinite(distanceKm) || distanceKm <= 0 || distanceKm > 20000) invalid('Los kilómetros del recorrido no son válidos.');
  const customer = invoiceCustomer(data.customer);
  if (amountCents >= 1000000000 && !customer.requested) invalid('Para cobrar $10.000.000 o más, identificá al pasajero.');
  return {...command,amountCents,origin,destination,distanceKm,customer,...(local ? {distanceSource:'catalog'} : {}),
    ...(useOfficeSettlement ? {collectionChannel:data.collectionChannel} : {}),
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

function legacyNetCents(box) {
  const {gross=0,fuel=0,wash=0} = box.officeCents || {};
  return (box.revenueCents - gross) - (box.expensesCents - fuel - wash);
}

const driverShareCents = net => net - davidShareCents(net);

function settlementAmounts(box) {
  if (!box.officeCents) return null;
  const {gross,fuel,wash} = box.officeCents;
  const expenses = fuel + wash;
  const net = gross - expenses;
  const driverShare = driverShareCents(net);
  // The driver remits the gross and paid these expenses out of pocket.
  // Closing a cycle calculates the reimbursement and share, without recording a payout.
  return {gross:gross/100,expenses:expenses/100,expensesByCategory:{fuel:fuel/100,wash:wash/100},
    driverShare:driverShare/100,expenseReimbursement:expenses/100,totalToDriver:(driverShare+expenses)/100,
    legacyToDavid:davidShareCents(legacyNetCents(box))/100,payoutStatus:'pending'};
}

function isEmpty(box) {
  return !box.serviceCount && !box.expensesCents;
}

function summary(box) {
  const netCents = box.revenueCents - box.expensesCents;
  const officeSettlement = settlementAmounts(box);
  return {cycleId:box.cycleId, revision:box.revision, sequence:box.sequence ?? box.revision, revenue:box.revenueCents / 100,
    expenses:box.expensesCents / 100, net:netCents / 100, toDavid:officeSettlement?.legacyToDavid ?? davidShareCents(netCents) / 100,
    serviceCount:box.serviceCount,...(officeSettlement ? {officeSettlement} : {})};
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
    type:'billing', method:'driver_collected', paymentMethod:'driver_collected',
    moneyHolder:['qr_card','alias'].includes(command.collectionChannel) ? 'explora' : 'driver',
    ...(command.collectionChannel ? {collectionChannel:command.collectionChannel} : {}),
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

async function timelineEntry(tx,db,snap) {
  const row = snap.data();
  const entry = {id:snap.id,kind:row.action,atMs:row.createdAtMs,amount:row.amountCents/100};
  if (row.action === 'expenses') {
    return {...entry,amount:(row.amountCents - row.previousExpensesCents)/100};
  }
  if (row.action === 'expense') return {...entry,category:row.category};
  if (row.destination && Number.isFinite(row.distanceKm)) {
    return {...entry,destination:row.destination,distanceKm:row.distanceKm,
      ...(row.collectionChannel ? {collectionChannel:row.collectionChannel} : {})};
  }
  // Services recorded before the timeline carry their route on the billing record only.
  const payment = (await tx.get(db.collection('billing_records').doc(row.paymentId))).data();
  if (payment?.driverUid !== row.driverUid || payment?.cashboxCycleId !== row.cycleId) return entry;
  return {...entry,destination:payment.destination.label,distanceKm:payment.distanceKm};
}

async function timelinePage(tx,db,uid,command) {
  const pageSize = 50;
  let query = db.collection('driver_cashbox_operations').where('cycleId','==',command.cycleId).orderBy(FieldPath.documentId());
  if (command.afterId) query = query.startAfter(command.afterId);
  const snapshot = await tx.get(query.limit(pageSize+1));
  const page = snapshot.docs.slice(0,pageSize);
  const visible = page.filter(doc=>doc.data().driverUid === uid && ['service','expense','expenses'].includes(doc.data().action));
  const entries = await Promise.all(visible.map(doc=>timelineEntry(tx,db,doc)));
  return {cycleId:command.cycleId,entries,nextAfterId:snapshot.docs.length>pageSize ? page[page.length-1].id : null};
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
    if (['statements','statement','statementPdf'].includes(command.action)) return statements.read(tx,db,uid,command);
    if (command.action === 'get') {
      const pending = existing.exists && isEmpty(box) && await statements.prepareMovement(tx,db,uid,now,{action:'close'});
      if (!existing.exists) tx.create(boxRef,openSnapshot(box,name,now,driver.id));
      return {...summary(box),...(pending && statements.canPublish(pending) ? {canPublishStatement:true} : {})};
    }
    if (command.action === 'timeline') {
      if (!existing.exists || box.cycleId !== command.cycleId) throw new HttpsError('aborted','La caja cambió. Actualizá los movimientos.');
      return timelinePage(tx,db,uid,command);
    }
    if (receipt?.exists) {
      if (receipt.data().fingerprint !== fingerprint) throw new HttpsError('already-exists','La clave de la operación ya se usó con otros datos.');
      if (!existing.exists) throw new HttpsError('failed-precondition','No se encontró la caja de esta operación.');
      return {...summary(box),...(receipt.data().emittedStatementIds ? {emittedStatementIds:receipt.data().emittedStatementIds} : {})};
    }
    if (!existing.exists || command.cycleId !== box.cycleId || command.revision > box.revision ||
        (['expenses','close'].includes(command.action) && command.revision !== box.revision)) {
      throw new HttpsError('aborted','La caja cambió. Actualizá los importes antes de confirmar.');
    }
    const period = await statements.prepareMovement(tx,db,uid,now,command);
    let next = {...box, revision:box.revision+1};
    const receiptData = {driverUid:uid,cycleId:box.cycleId,operationId:command.operationId,action:command.action,
      fingerprint,settlementModel:MODEL,createdAtMs:now,createdAt:Timestamp.fromMillis(now)};
    if (command.collectionChannel || command.action === 'expense') {
      const office = {...(box.officeCents || {gross:0,fuel:0,wash:0})};
      office[command.category || 'gross'] += command.amountCents;
      next.officeCents = office;
    }
    if (command.action === 'service') {
      next.revenueCents += command.amountCents;
      if (!Number.isSafeInteger(next.revenueCents)) invalid('El total de la caja excede el importe admitido.');
      next.serviceCount++;
      const paymentRef = db.collection('billing_records').doc('cashbox_'+operationKey);
      tx.create(paymentRef,billingRecord({uid,name,command,now,businessId,before:summary(box),after:summary(next)}));
      receiptData.paymentId = paymentRef.id;
      receiptData.destination = command.destination.label;
      receiptData.distanceKm = command.distanceKm;
      if (command.collectionChannel) receiptData.collectionChannel = command.collectionChannel;
    } else if (command.action === 'expense') {
      next.expensesCents += command.amountCents;
      if (!Number.isSafeInteger(next.expensesCents)) invalid('El total de gastos excede el importe admitido.');
      receiptData.category = command.category;
    } else if (command.action === 'expenses') {
      if (box.officeCents && command.amountCents < box.officeCents.fuel + box.officeCents.wash) {
        throw new HttpsError('failed-precondition','El total incluye gastos individuales de combustible y lavadero que deben conservarse.');
      }
      receiptData.previousExpensesCents = box.expensesCents;
      next.expensesCents = command.amountCents;
    } else {
      if (isEmpty(box) && !statements.canPublish(period)) throw new HttpsError('failed-precondition','La caja está vacía.');
      const attemptsRef = db.collection('driver_cashbox_close_attempts').doc(uid);
      const pinError = await checkClosePin(tx,attemptsRef,closePin,request.data.pin,now);
      // Commit the failed-attempt counter before returning an error to the caller.
      if (pinError) return pinError;
      if (!isEmpty(box)) {
        const closed = summary(box);
        const legacyNet = legacyNetCents(box);
        const officeNet = (box.revenueCents - box.expensesCents) - legacyNet;
        const combinedDriverShare = driverShareCents(legacyNet) + driverShareCents(officeNet);
        const closureRef = db.collection('driver_cashbox_closures').doc(box.cycleId);
        tx.create(closureRef,{...closed,driverUid:uid,driverName:name,driverShare:combinedDriverShare/100,
          settlementModel:MODEL,status:'closed',currency:'ARS',openedAtMs:box.openedAtMs,closedAtMs:now,
          closedAt:Timestamp.fromMillis(now),operationId:command.operationId});
        receiptData.closureId = closureRef.id;
        next = newCycle(uid,now);
      }
    }
    if (command.action !== 'close') receiptData.amountCents = command.amountCents;
    // This sequence also advances across a close, when the per-cycle revision resets.
    next.sequence = (box.sequence ?? box.revision) + 1;
    if (command.action === 'close') {
      const ids = statements.publish(tx,period,now,next.sequence,name);
      if (ids.length) receiptData.emittedStatementIds = ids;
    } else {
      statements.recordMovement(tx,period,receiptData,next.sequence,command,settlementAmounts(box),settlementAmounts(next));
    }
    tx.set(boxRef,openSnapshot(next,name,now,driver.id));
    tx.create(receiptRef,receiptData);
    return {...summary(next),...(receiptData.emittedStatementIds ? {emittedStatementIds:receiptData.emittedStatementIds} : {})};
  });
  if (result instanceof HttpsError) throw result;
  if (command.action === 'statementPdf') return statements.pdf(db,uid,result.statement);
  return result;
}

module.exports = {driverCashbox};
