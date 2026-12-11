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

test("el gasto de Caja genera un único aviso en reintentos del chofer y de Administración", async t => {
  const {notifyCashboxExpenseTelegramV1, notifyExpenseV2} = require("../index");
  const db = require("firebase-admin/firestore").getFirestore();
  const {defineSecret} = require("firebase-functions/params");
  const memory = require("./memory-firestore")();
  const messages = [];
  t.mock.method(db, "runTransaction", memory.runTransaction);
  t.mock.method(db, "collection", name => ({
    doc(id) {
      const ref = memory.collection(name).doc(id);
      ref.set = (value, options) => memory.runTransaction(tx => tx.set(ref, value, options));
      return ref;
    }
  }));
  t.mock.method(Object.getPrototypeOf(defineSecret("TEST_TELEGRAM")), "value", () => "offline");
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.telegram.org/botoffline/sendMessage");
    messages.push(JSON.parse(options.body).text);
    return Response.json({ok:true, result:{message_id:messages.length}});
  });

  const event = (docId, data) => ({id:docId, params:{docId}, data:{data:() => data}});
  const movement = {
    driverUid:"driver", action:"expense", category:"combustible", amountCents:2560000,
    cycleId:"current", settlementModel:"driver_net_half_v1"
  };
  memory.data.set("driver_cashboxes/driver", {driverName:"Ana"});
  const adminExpense = {
    driverUid:"driver", driverName:"Ana", cashboxCycleId:"current", detail:"Tanque lleno",
    proofUrl:"https://example.test/comprobante.jpg", createdByRole:"admin"
  };
  memory.data.set("gastos/admin-source", adminExpense);

  const driver = event("driver-operation", movement);
  const admin = event("admin-operation", {...movement, sourceCollection:"gastos", sourceId:"admin-source"});
  // La primera ejecución del chofer se interrumpió justo después de reservar el envío.
  const reservation = "telegram_notifications/expense_driver-operation";
  memory.data.set(reservation, {status:"processing",updatedAtMs:Date.now()});
  await assert.rejects(notifyCashboxExpenseTelegramV1.run(driver), /TELEGRAM_NOTIFICATION_BUSY/);
  assert.equal(messages.length, 0);
  memory.data.set(reservation, {status:"processing",updatedAtMs:Date.now() - 11 * 60 * 1000});
  for (const operation of [driver, admin]) {
    const attempts = await Promise.allSettled([1, 2, 3].map(() => notifyCashboxExpenseTelegramV1.run(operation)));
    assert.equal(attempts.filter(result => result.status === "fulfilled" && result.value.sent).length, 1);
    for (const attempt of attempts) {
      if (attempt.status === "rejected") assert.match(attempt.reason.message, /TELEGRAM_NOTIFICATION_BUSY/);
    }
    assert.equal((await notifyCashboxExpenseTelegramV1.run(operation)).reason, "already-processed");
  }
  await notifyExpenseV2.run(event("admin-source", adminExpense));
  assert.deepEqual(messages.map(text => text.replace(/\s+/g, " ").trim()), [
    "Chofer: Ana Gasto: Nafta · $ 25.600",
    "Chofer: Ana Gasto: Nafta · Tanque lleno · $ 25.600"
  ]);
  assert.ok(messages.every(text => text.split("\n").length === 2));
});
