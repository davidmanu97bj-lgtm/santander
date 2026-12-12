import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');

test('los comprobantes conservan su ruta en Storage y su índice en el servidor',()=>{
  assert.match(source('storage.rules'),/match \/billing_receipts\/\{ownerUid\}\/\{allPaths=\*\*\}/);
  assert.match(source('functions/index.js'),/financialReceiptIndexDocuments/);
});

test('el servidor mantiene los controladores de pagos y deudas de Administración',()=>{
  const backend=source('functions/index.js');
  assert.match(backend,/notifyAdminDebtPaymentTelegramV1/);
  assert.match(backend,/notifyAdminDriverDebtTelegramV1/);
});
