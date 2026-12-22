'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const functions = require('../index');

const retired = [
  'sendDailyDriverSummary', 'notifyCalendarTrip', 'notifyExpenseV2', 'availabilityTelegram',
  'notifyBillingRecordV2', 'notifyArcaInvoiceTelegramV1', 'notifyDriverCashboxClosure', 'notifyDriverProofCorrection',
  'notifyAdminDebtPaymentTelegramV1', 'notifyAdminDriverDebtTelegramV1',
  'notifyGroupDebtTelegram', 'notifyClosureTelegramGroupV1', 'notifyUberClosureTelegramGroupV1',
  'notifyAdvanceTelegramV1', 'notifyAdvanceDecisionTelegramV1', 'notifyAdminAuditTelegramV1'
];

for (const name of retired) {
  test(name + ' ignora el evento y sus reintentos', async () => {
    const event = new Proxy({}, {get() { assert.fail('El aviso desactivado leyó el evento'); }});
    await functions[name].run(event);
    await functions[name].run(event);
  });
}

test('se conservan las rutas desplegadas al pasar los avisos de Caja al teléfono', () => {
  const sources = {
    notifyBillingRecordV2: ['created', 'billing_records/{docId}'],
    notifyArcaInvoiceTelegramV1: ['written', 'arca_invoices/{docId}'],
    notifyCashboxExpenseTelegramV1: ['created', 'driver_cashbox_operations/{docId}'],
    notifyDriverCashboxClosure: ['created', 'driver_cashbox_closures/{cycleId}'],
    notifyDriverProofCorrection: ['updated', 'driver_cashbox_closures/{cycleId}']
  };
  for (const [name, [type, source]] of Object.entries(sources)) {
    const event = functions[name].__endpoint.eventTrigger;
    assert.equal(event.eventType, 'google.cloud.firestore.document.v1.' + type);
    assert.equal(event.eventFilterPathPatterns.document, source);
  }
});

test('ninguna función desplegada recibe secretos del bot de Telegram', () => {
  for (const name of retired) {
    if (name !== 'notifyDriverProofCorrection') {
      assert.deepEqual(functions[name].__endpoint.secretEnvironmentVariables, [], name);
    }
  }
  for (const [name, handler] of Object.entries(functions)) {
    const secrets = handler.__endpoint?.secretEnvironmentVariables ?? [];
    assert.ok(!secrets.some(secret => /^TELEGRAM_/.test(secret.key)), name);
  }
});
