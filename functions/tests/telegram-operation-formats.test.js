'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const functions = require('../index');

const retired = [
  'sendDailyDriverSummary', 'notifyCalendarTrip', 'notifyExpenseV2',
  'notifyAdminDebtPaymentTelegramV1', 'notifyAdminDriverDebtTelegramV1',
  'notifyGroupDebtTelegram', 'notifyClosureTelegramGroupV1',
  'notifyAdvanceTelegramV1', 'notifyAdvanceDecisionTelegramV1', 'notifyAdminAuditTelegramV1'
];

for (const name of retired) {
  test(name + ' ignora el evento y sus reintentos', async () => {
    const event = new Proxy({}, {get() { assert.fail('El aviso desactivado leyó el evento'); }});
    await functions[name].run(event);
    await functions[name].run(event);
  });
}

test('los avisos activos escuchan el alta del cobro, la factura y la operación de gasto', () => {
  const sources = {
    notifyBillingRecordV2: ['created', 'billing_records/{docId}'],
    notifyArcaInvoiceTelegramV1: ['written', 'arca_invoices/{docId}'],
    notifyCashboxExpenseTelegramV1: ['created', 'driver_cashbox_operations']
  };
  for (const [name, [type, source]] of Object.entries(sources)) {
    const event = functions[name].__endpoint.eventTrigger;
    assert.equal(event.eventType, 'google.cloud.firestore.document.v1.' + type);
    assert.equal(event.eventFilterPathPatterns.document.split('/')[0], source.split('/')[0]);
  }
});
