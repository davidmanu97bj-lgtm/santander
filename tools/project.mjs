import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROJECT_ID = 'explora-control-operativo';
export const HOSTING_FILES = [
  'pwa-install.js', 'pwa-install.css','driver-notices.js','driver-notices.css',
  'fleet.js','vehicle-editor.js','efficiency-history.js','cashbox-efficiency.js',
  'driver-billing-admin.js','admin-cashbox-mobile.js','admin-cashbox-mobile.css','admin-cashbox-practice.js',
  'driver-remittance-admin.js','driver-remittance.js','driver-remittance.css','closure-alerts.js','closure-alerts.css',
  'driver-cruze.js', 'driver-service.js', 'driver-service.css', 'driver-studio.css', 'driver-session.js', 'driver-cashbox-offline.js',
  'driver-rental-entry.js', 'driver-rental-practice.js', 'rental-destination-picker.js', 'cashbox-balance.js', 'functions/rental-destination-policy.mjs', 'short-destination.js',
  'driver-cashbox-ui.js', 'driver-cashbox-history.js', 'driver-cashbox-ui.css', 'mobile-viewport.js', 'functions/tourism-catalog.mjs',
  'uber-fleet-ui.js', 'uber-fleet-ui.css', 'admin-uber-liquidation-ui.js', 'admin-uber-liquidation-ui.css', 'functions/uber-weekly-policy.js', 'ops-salidas-store.js',
  'ops-salidas.js', 'ops-salidas.css', 'login-entry.js', 'admin-workspace.js', 'admin-workspace.css', 'admin-monthly-charges.js', 'functions/monthly-expense-policy.mjs',
  'admin-hub.js', 'admin-hub.css', 'admin-panel.js', 'admin-panel.css',
  'assets/manrope-500.woff2', 'assets/manrope-600.woff2', 'assets/manrope-700.woff2', 'assets/manrope-800.woff2', 'admin-fleet-stage.js',
  'period-ui.js', 'explora-ui.js', 'explora-ui.css',
  'index.html', 'app.js', 'receipt-upload.js', 'auth-session.js', 'movement-colors.js', 'movement-colors.css', 'tourism-catalog.js', 'calendar-core.js', 'trip-calendar.js', 'styles.css', 'firebase-config.js',
  'service-worker.js', 'manifest.json', 'manifest-prueba.json', 'icon-192.png', 'icon-512.png',
  'assets/explora-marca-1200.webp', 'assets/uber-logo.svg', 'functions/expense-policy.js', 'functions/period-policy.js'
];

export function assertNode22(version = process.versions.node) {
  if (version.split('.')[0] !== '22') throw new Error('Usa Node.js 22, igual que Cloud Functions.');
}

export function validateProject(root = ROOT) {
  const required = [...HOSTING_FILES, 'firebase.json', 'firestore.rules', 'storage.rules',
    'functions/index.js', 'functions/package.json', 'functions/package-lock.json'];
  for (const file of required) {
    const full = path.join(root, file);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile() || fs.statSync(full).size === 0) {
      throw new Error(`Archivo obligatorio ausente o vacÃ­o: ${file}`);
    }
  }
  const config = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
  if (config.hosting.public !== 'dist' || config.functions[0].source !== 'functions' ||
      config.firestore.rules !== 'firestore.rules' || config.storage.rules !== 'storage.rules') {
    throw new Error('firebase.json debe usar dist, functions y las reglas versionadas.');
  }
  const functionsPackage = JSON.parse(fs.readFileSync(path.join(root, 'functions/package.json')));
  if (functionsPackage.engines.node !== '22') throw new Error('Functions debe usar Node 22.');
  const client = fs.readFileSync(path.join(root, 'firebase-config.js'), 'utf8');
  if (!client.includes(`projectId: "${PROJECT_ID}"`)) throw new Error('Proyecto Firebase del cliente inesperado.');

  // Every literal local resource used by the current entry must be in the release.
  const check = (reference, parent) => {
    if (/^(?:[a-z]+:|\/\/|#)/i.test(reference)) return;
    const clean = reference.split(/[?#]/)[0];
    if (!clean) return;
    const file = path.posix.normalize(path.posix.join(path.posix.dirname(parent), clean));
    if (!HOSTING_FILES.includes(file)) throw new Error(`Recurso fuera del paquete: ${parent} â†’ ${reference}`);
  };
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const match of html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) check(match[1], 'index.html');
  for (const file of ['admin-uber-liquidation-ui.js', 'uber-fleet-ui.js', 'ops-salidas.js', 'ops-salidas-store.js', 'admin-workspace.js', 'login-entry.js', 'period-ui.js', 'explora-ui.js', 'app.js', 'receipt-upload.js', 'auth-session.js', 'movement-colors.js', 'firebase-config.js', 'calendar-core.js', 'trip-calendar.js']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const match of source.matchAll(/\bfrom\s*["']([^"']+)["']/g)) check(match[1], file);
  }
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  for (const match of css.matchAll(/url\(\s*["']?([^\s)"']+)["']?\s*\)/g)) check(match[1], 'styles.css');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json')));
  for (const icon of manifest.icons) check(icon.src, 'manifest.json');
  check(manifest.start_url, 'manifest.json');
  return HOSTING_FILES;
}

export function buildHosting(root = ROOT, commit = null) {
  validateProject(root);
  const output = path.resolve(root, 'dist');
  // Only this generated directory can be replaced; never follow a dist symlink.
  if (path.dirname(output) !== path.resolve(root) ||
      (fs.existsSync(output) && fs.lstatSync(output).isSymbolicLink())) throw new Error('Directorio dist inseguro.');
  fs.rmSync(output, { recursive: true, force: true });
  fs.mkdirSync(output, { recursive: true });
  const hashes = {};
  for (const file of HOSTING_FILES) {
    const bytes = fs.readFileSync(path.join(root, file));
    const target = path.join(output, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    hashes[file] = createHash('sha256').update(bytes).digest('hex');
  }
  fs.writeFileSync(path.join(output, 'release.json'), JSON.stringify({ commit, files: hashes }, null, 2) + '\n');
  return output;
}
