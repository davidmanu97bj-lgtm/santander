const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "../..");
const appSource = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");

function sourceSection(startMarker, endMarker) {
  const start = appSource.indexOf(startMarker);
  const end = appSource.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(start, -1, `No se encontró ${startMarker}`);
  assert.notEqual(end, -1, `No se encontró ${endMarker}`);
  return appSource.slice(start, end);
}

test("los cobros reutilizan un documento determinístico y verifican si ya existe", () => {
  const section = sourceSection(
    '$("chargeForm")?.addEventListener("submit"',
    '$("addExpenseBtn")?.addEventListener("click"'
  );
  assert.match(section, /reservePendingOperation\("payment"/);
  assert.match(section, /doc\(db, ROOT_COLLECTIONS\.payments, operation\.operationId\)/);
  assert.match(section, /transaction\.get\(paymentRef\)/);
  assert.match(section, /assertSameCommittedOperation\(existingPayment/);
  assert.match(section, /idempotencyKey:\s*operation\.operationId/);
  assert.match(section, /confirmCommittedOperation\(paymentRef/);
  assert.doesNotMatch(section, /addDoc\s*\(/);
});

test("los gastos reutilizan un documento determinístico sin leer un documento todavía inexistente", () => {
  const section = sourceSection(
    '$("expenseForm")?.addEventListener("submit"',
    '$("addUberBtn")?.addEventListener("click"'
  );
  assert.match(section, /reservePendingOperation\("expense"/);
  assert.match(section, /doc\(db, ROOT_COLLECTIONS\.expenses, operation\.operationId\)/);
  assert.match(section, /setDoc\(expenseRef, expensePayload\)/);
  assert.doesNotMatch(section, /await\s+[^;\n]*transaction\.get\(expenseRef\)/);
  assert.match(section, /idempotencyKey:\s*operation\.operationId/);
  assert.match(section, /confirmCommittedOperation\(expenseRef/);
  assert.doesNotMatch(section, /addDoc\s*\(/);
});

test("cada servicio y gasto de una misma caja llega una sola vez al teléfono ante entregas simultáneas", async t => {
  const {createHash, randomUUID} = require("node:crypto");
  const {notifyCashboxExpenseTelegramV1: notify} = require("../index");
  const {memory, browser, decrypt} = require("./push-fixtures");
  const {db, data, call, ownerUids} = memory();
  const firestore = require("firebase-admin/firestore").getFirestore();
  t.mock.method(firestore, "runTransaction", db.runTransaction);
  t.mock.method(firestore, "collection", db.collection);
  const send = t.mock.method(globalThis, "fetch", async () => ({status:201}));
  const uid = "2LziyTTdFcZzSOhK3hLbAKs2U4s2";
  const device = browser("https://web.push.apple.com/device_test-token");
  ownerUids.add(uid);
  await call({action:"key"}, uid);
  await call({action:"subscribe", subscription:device.subscription, deviceType:"mobile"}, uid);

  const driverUid = "driver", cycleId = randomUUID();
  data.set("driver_cashboxes/" + driverUid, {driverName:"Ana", driverUid, cycleId});
  const operations = [
    {action:"service", amountCents:3000000, billingMode:"service"},
    {action:"expense", category:"combustible", amountCents:2560000},
    {action:"expense", category:"combustible", amountCents:2560000, actorRole:"admin", sourceCollection:"gastos"}
  ];
  for (const [index, movement] of operations.entries()) {
    const operationId = randomUUID();
    const docId = createHash("sha256").update(JSON.stringify([driverUid, operationId])).digest("hex");
    const record = {driverUid, cycleId, operationId, settlementModel:"driver_net_half_v1", createdAtMs:Date.now(), ...movement};
    if (movement.action === "service") {
      record.paymentId = "cashbox_" + docId;
      data.set("billing_records/" + record.paymentId, {driverUid, driverName:"Ana", cashboxCycleId:cycleId,
        source:"driver_cashbox", type:"billing", status:"completed", amount:movement.amountCents / 100,
        invoiceRequest:{version:"arca_c_v1"}, settlementModel:record.settlementModel});
    } else if (movement.actorRole === "admin") {
      record.sourceId = operationId;
      data.set("gastos/" + operationId, {driverUid, driverName:"Ana", cashboxCycleId:cycleId, detail:"Tanque lleno"});
    }
    data.set("driver_cashbox_operations/" + docId, record);
    // La misma operación puede reaparecer con otro ID de evento de Firestore.
    const replay = () => notify.run({id:randomUUID(), params:{docId}, data:{data:() => record}});
    const attempts = await Promise.allSettled([replay(), replay(), replay()]);
    assert.ok(attempts.some(attempt => attempt.status === "fulfilled"));
    for (const attempt of attempts) {
      if (attempt.status === "rejected") assert.match(attempt.reason.message, /PUSH_RETRY/);
    }
    await replay();
    assert.equal(send.mock.callCount(), index + 1);
    const payload = decrypt(device, send.mock.calls[index].arguments[1].body);
    assert.equal(payload.kind, movement.action);
    assert.equal(payload.amount, movement.amountCents / 100);
    assert.equal(payload.driverName, "Ana");
  }
  const topics = new Set();
  for (const {arguments:[url, options]} of send.mock.calls) {
    assert.equal(url, device.subscription.endpoint);
    assert.equal(options.method, "POST");
    assert.equal(options.headers["Content-Encoding"], "aes128gcm");
    assert.match(options.headers.Topic, /^[A-Za-z0-9_-]{32}$/);
    topics.add(options.headers.Topic);
  }
  assert.equal(topics.size, operations.length);
  assert.ok(![...data.keys()].some(key => key.startsWith("telegram_notifications/")));
});
