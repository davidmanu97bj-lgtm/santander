'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {notifyUberClosureTelegramGroupV1} = require('../index');

test('ninguna transición de un cierre Uber envía mensajes o comprobantes', async () => {
  const trigger = notifyUberClosureTelegramGroupV1.__endpoint.eventTrigger;
  assert.equal(trigger.eventFilterPathPatterns.document, 'uber_weekly_closures/{docId}');
  const event = new Proxy({}, {get() { assert.fail('El cierre Uber intentó leer el evento'); }});
  await notifyUberClosureTelegramGroupV1.run(event);
});
