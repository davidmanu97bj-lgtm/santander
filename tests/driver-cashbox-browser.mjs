import assert from 'node:assert/strict';
import {randomInt} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium, devices, webkit} from 'playwright';
import {expect} from 'playwright/test';

// All browser and Maps traffic stays in this isolated local preview.
const temp = await mkdtemp(path.join(tmpdir(),'explora-cashbox-browser-'));
process.env.PREVIEW_STATE_PATH = path.join(temp,'data.json');
process.env.PREVIEW_ROUTE_FIXTURES = '1';
process.env.PREVIEW_ROLE = 'driver';
process.env.PREVIEW_REQUIRE_LOGIN = '1';
process.env.PREVIEW_CASHBOX_START_MS = String(Date.parse('2026-12-15T18:00:00Z'));
const testPin = String(randomInt(1000,10000));
process.env.DRIVER_CASHBOX_CLOSE_PIN = testPin;

const {server} = await import('../tools/preview.mjs');
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const base = 'http://127.0.0.1:'+server.address().port;
const iphone = process.env.CASHBOX_BROWSER === 'webkit';
const engine = iphone ? 'webkit' : 'chromium';
const mobile = {...devices[iphone ? 'iPhone 13' : 'Pixel 5'],locale:'es-AR',timezoneId:'America/Argentina/Buenos_Aires'};
const shotDir = process.env.CASHBOX_SCREENSHOT_DIR;
const cb = (page,name) => page.locator('[data-cb="'+name+'"]');
const timeline = page => cb(page,'timeline').getByRole('listitem');
const channel = (page,id) => page.locator('[data-channel="'+id+'"]');
const clock = /\b(?:[01]?\d|2[0-3]):[0-5]\d/;
const errors = [];

async function newPage(context) {
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror',error => errors.push(error.message));
  await page.route('**/*',route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  await page.goto(base);
  return page;
}

async function login(page,checkKeyboard=false) {
  await page.locator('#user').fill('prueba');
  await page.locator('#pass').fill('explora-prueba');
  if (checkKeyboard) {
    // Simulate an iOS keyboard covering part of the layout viewport.
    await page.evaluate(()=>{
      Object.defineProperty(visualViewport,'height',{configurable:true,value:320});
      visualViewport.dispatchEvent(new Event('resize'));
    });
    await page.waitForFunction(()=>parseFloat(document.documentElement.style.getPropertyValue('--explora-keyboard-inset'))>0);
    await page.waitForFunction(()=>{
      const rect=document.querySelector('#pass').getBoundingClientRect();
      return rect.top>=0 && rect.bottom<=visualViewport.height+visualViewport.offsetTop;
    });
    await page.evaluate(()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'));});
    await page.setViewportSize({width:mobile.viewport.width,height:310});
  }
  await page.locator('#loginBtn').click();
  await page.setViewportSize(mobile.viewport);
  await expect(cb(page,'editExpenses')).toBeEnabled();
}

async function screenshot(page,name) {
  if (!shotDir) return;
  await mkdir(shotDir,{recursive:true});
  await page.screenshot({path:path.join(shotDir,engine+'-'+name+'.png'),fullPage:true});
}

async function expectEntry(page,index,parts) {
  const row=timeline(page).nth(index);
  for (const part of [clock,...parts]) await expect(row).toContainText(part);
}

async function expense(page,category,amount) {
  await page.bringToFront();
  await cb(page,'editExpenses').tap();
  await cb(page,'expenseAmount').fill(String(amount));
  await expect(cb(page,'expenseAmount')).toHaveValue(new Intl.NumberFormat('es-AR').format(amount));
  await cb(page,'expenseCategory').selectOption(category);
  await cb(page,'saveExpense').tap();
  await expect(cb(page,'expenseAmount')).toBeHidden();
}

let browser;
try {
  browser = iphone ? await webkit.launch() : await chromium.launch(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {});
  const context = await browser.newContext(mobile);
  const page = await newPage(context);
  await login(page,true);
  await expect(cb(page,'destination')).toBeVisible();
  await expect(cb(page,'origin')).toHaveCount(0);
  await expect(cb(page,'airport')).toBeVisible();
  await expect(cb(page,'totalKm')).toContainText(/\b0\s*km/i);
  await expect(cb(page,'close')).toBeDisabled();
  await expect(page.locator('#driverCashbox')).not.toContainText(/Pagá a David|Cobrale a David|bna\.explora/i);
  await screenshot(page,'caja-vacia');
  for (const width of [320,360,390,430,740]) {
    await page.setViewportSize({width,height:width===740 ? 330 : 720});
    await expect.poll(()=>page.locator('#driverCashbox .cb-card').evaluateAll(cards=>{
      const boxes=cards.map(card=>card.getBoundingClientRect());
      return boxes.length ? Math.max(...boxes.map(rect=>Math.max(
        Math.abs(rect.left-(innerWidth-rect.right)),Math.abs(rect.width-boxes[0].width)
      ))) : Infinity;
    }),{message:'Márgenes y anchos de tarjetas en '+width+' px'}).toBeLessThanOrEqual(1);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Desborde en '+width);
  }
  await page.setViewportSize(mobile.viewport);
  const otherTab = await newPage(context);
  await login(otherTab);

  await page.bringToFront();
  await cb(page,'destination').fill('terminal de omnibus');
  await page.setViewportSize({width:mobile.viewport.width,height:330});
  const matches = cb(page,'destinationMatches');
  const terminal = matches.getByRole('option',{name:/Terminal de Ómnibus de Puerto Iguazú.*catálogo/});
  await terminal.waitFor();
  assert.ok((await matches.boundingBox()).height<=135,'Las sugerencias dejan espacio al teclado');
  await terminal.tap();
  await page.setViewportSize(mobile.viewport);
  await expect(cb(page,'km')).toContainText(/20,2\s*km/i);
  await cb(page,'amount').pressSequentially('50000,50');
  await expect(cb(page,'amount')).toHaveValue('50.000,50');
  await cb(page,'named').check();
  await cb(page,'customerName').fill('Pasajero de prueba');
  await cb(page,'vat').selectOption('consumer');
  await cb(page,'docType').selectOption('DNI');
  await cb(page,'docNumber').fill('11111111');
  await expect(cb(page,'docNumber')).toHaveValue('11.111.111');
  await expect(channel(page,'qr_card')).toBeEnabled();
  // Two taps delivered in one event loop must still produce one payment.
  await channel(page,'qr_card').evaluate(button=>{button.click();button.click();});
  await expectEntry(page,0,[/Terminal de Ómnibus/i,/\$\s*50\.000,5(?:0)?\b/,/QR/i,/20,2\s*km/i]);
  await expect(timeline(otherTab)).toHaveCount(1);
  await expect(cb(page,'destination')).toHaveValue('');
  await expect(cb(page,'amount')).toHaveValue('');

  await expense(otherTab,'fuel',10000);
  await expectEntry(page,1,[/combustible/i,/\$\s*10\.000\b/]);

  await page.bringToFront();
  await cb(page,'airport').tap();
  await expect(cb(page,'destination')).toHaveValue(/Aeropuerto/i);
  await expect(cb(page,'km')).toContainText(/21\s*km/i);
  await cb(page,'amount').fill('33000');
  await channel(page,'alias').tap();
  await expectEntry(page,2,[/Aeropuerto/i,/\$\s*33\.000\b/,/alias/i,/21\s*km/i]);
  await cb(page,'destination').fill('Saint George');
  await cb(page,'destinationMatches').getByRole('option',{name:/Saint George/i}).tap();
  await expect(cb(page,'km')).toContainText(/19,8\s*km/i);
  await cb(page,'amount').fill('24000');
  await channel(page,'cash').tap();
  await expectEntry(page,3,[/Saint George/i,/\$\s*24\.000\b/,/efectivo/i,/19,8\s*km/i]);
  await expense(page,'wash',2500);
  await expectEntry(otherTab,4,[/lavado/i,/\$\s*2\.500\b/]);

  // A separate device starts with no IndexedDB, session storage, or broadcast messages.
  const independent = await browser.newContext(mobile);
  const otherDevice = await newPage(independent);
  await login(otherDevice);
  for (const device of [page,otherDevice]) {
    await device.bringToFront();
    await device.reload();
    await expect(timeline(device)).toHaveCount(5);
    await expect(cb(device,'totalKm')).toContainText(/\b61\s*km/i);
    await expectEntry(device,0,[/Terminal de Ómnibus/i]);
    await expectEntry(device,1,[/combustible/i]);
    await expectEntry(device,2,[/Aeropuerto/i]);
    await expectEntry(device,3,[/Saint George/i]);
    await expectEntry(device,4,[/lavado/i]);
    assert.ok(await device.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.bringToFront();
  await screenshot(page,'linea-de-tiempo');
  await cb(page,'close').tap();
  await screenshot(page,'pin-de-cierre');
  await cb(page,'cancelClose').tap();
  await expect(timeline(page)).toHaveCount(5);
  await cb(page,'close').tap();
  await cb(page,'closePin').fill('0000');
  await cb(page,'confirmClose').tap();
  await expect(page.getByText(/PIN incorrecto/i).first()).toBeVisible();
  await expect(timeline(page)).toHaveCount(5);
  if (!(await cb(page,'closePin').isVisible())) await cb(page,'close').tap();
  await cb(page,'closePin').fill(testPin);
  await cb(page,'confirmClose').tap();
  await expect(cb(page,'statements')).toContainText(/Extracto disponible/i);
  await expect(cb(page,'statements')).toContainText(/06\/12\/2026 al 15\/12\/2026/);
  await expect(cb(page,'statements')).toContainText(/59\.750,25/);
  await expect(cb(page,'statements').getByRole('listitem')).toHaveCount(5);
  const downloading=page.waitForEvent('download');
  await cb(page,'statements').getByRole('button',{name:'Descargar PDF'}).tap();
  const download=await downloading;
  assert.match(download.suggestedFilename(),/^Explora-extracto-2026-12-15_\d+\.pdf$/);
  const localPdf=path.join(temp,download.suggestedFilename());
  await download.saveAs(localPdf);
  const bytes=await readFile(localPdf);
  assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
  assert.match(bytes.subarray(-30).toString(),/%%EOF/);
  if (shotDir) await download.saveAs(path.join(shotDir,engine+'-'+download.suggestedFilename()));
  await expect(timeline(otherTab)).toHaveCount(0);
  await otherDevice.reload();
  for (const device of [page,otherDevice]) {
    await expect(cb(device,'totalKm')).toContainText(/\b0\s*km/i);
    await expect(timeline(device)).toHaveCount(0);
  }
  await expect(cb(otherDevice,'statements').getByRole('button',{name:'Ver extracto'})).toHaveCount(1);
  await expect(cb(otherDevice,'close')).toBeDisabled();
  const result = await page.request.post(base+'/__preview__/api',{data:{action:'inspect'}});
  assert.ok(result.ok());
  const {records} = await result.json();
  const closures = Object.entries(records).filter(([key])=>key.startsWith('driver_cashbox_closures/'));
  assert.equal(closures.length,1);
  const closed=closures[0][1];
  assert.equal(closed.revenue,107000.50);
  assert.equal(closed.expenses,12500);
  const versions=Object.entries(records).filter(([key])=>key.startsWith('driver_cashbox_statement_versions/'));
  assert.equal(versions.length,1);
  const published=versions[0][1];
  assert.equal(published.driverShare,47250.25);
  assert.equal(published.expenseReimbursement,12500);
  assert.equal(published.totalToDriver,59750.25);
  assert.equal(published.payoutStatus,'pending');
  const trips=Object.values(records).filter(record=>record.source==='driver_cashbox');
  assert.equal(trips.length,3);
  const byChannel = Object.fromEntries(trips.map(trip=>[trip.collectionChannel,trip]));
  assert.equal(byChannel.qr_card.origin.id,'place-0');
  assert.equal(byChannel.qr_card.destination.id,'place-1');
  assert.equal(byChannel.qr_card.distanceSource,'catalog');
  assert.equal(byChannel.qr_card.invoiceRequest.customer.name,'Pasajero de prueba');
  assert.equal(byChannel.alias.origin.id,'hotel-el-libertador');
  assert.equal(byChannel.alias.destination.id,'place-0');
  assert.equal(byChannel.cash.origin.id,'place-0');
  assert.equal(byChannel.cash.destination.id,'demo-saint-george');
  assert.equal(byChannel.cash.distanceSource,'google');
  assert.deepEqual(errors,[]);
  console.log(engine+' móvil: tres canales, rutas en ambos sentidos, dos gastos, historial, kilómetros, persistencia y cierre verificados.');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
