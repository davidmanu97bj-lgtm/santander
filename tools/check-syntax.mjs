import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './project.mjs';
import { command } from './command.mjs';

const files = ['ops-salidas.js', 'ops-salidas-store.js', 'uber-fleet-ui.js', 'admin-workspace.js', 'admin-digital-expense.js', 'admin-monthly-charges.js', 'login-entry.js', 'auth-session.js', 'movement-colors.js', 'app.js', 'receipt-upload.js', 'firebase-config.js', 'service-worker.js', 'calendar-core.js', 'trip-calendar.js'];
files.push('driver-cashbox-ui.js','driver-cashbox-history.js','mobile-viewport.js','tools/preview/cashbox-routes.mjs');
files.push('fleet.js','vehicle-editor.js','efficiency-history.js','driver-cruze.js','driver-service.js','driver-session.js','driver-cashbox-offline.js');
files.push('driver-rental-entry.js','driver-rental-practice.js','pwa-install.js');
files.push('driver-billing-admin.js','cashbox-efficiency.js');
files.push('driver-remittance-admin.js','driver-remittance.js','closure-alerts.js','team-notices.js');
for (const dir of ['functions', 'tools']) {
  files.push(...fs.readdirSync(path.join(ROOT, dir)).filter(name => /\.(mjs|js)$/.test(name)).map(name => `${dir}/${name}`));
}
for (const file of files) command(process.execPath, ['--check', file], ROOT);
console.log(`Sintaxis: ${files.length} archivos OK`);
