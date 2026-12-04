import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {randomInt} from 'node:crypto';

// Uses a private, empty local account and deterministic routes. Never contacts Firebase or Google.
const temp = await mkdtemp(path.join(tmpdir(),'explora-cashbox-browser-'));
process.env.PREVIEW_STATE_PATH = path.join(temp,'data.json');
process.env.PREVIEW_ROUTE_FIXTURES = '1';
process.env.PREVIEW_ROLE = 'driver';
const testPin=String(randomInt(1000,10000));
process.env.DRIVER_CASHBOX_CLOSE_PIN=testPin;
const {server} = await import('../tools/preview.mjs');
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {});
  const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const base = 'http://127.0.0.1:'+server.address().port;
  await page.route('**/*',route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  const cb = name => page.locator('[data-cb="'+name+'"]');
  await page.goto(base);
  await cb('editExpenses').waitFor({state:'visible'});
  async function expectText(name, expected) {
    await page.waitForFunction(([key,text]) => document.querySelector('[data-cb="'+key+'"]').textContent.replace(/\s/g,'')===text,[name,expected.replace(/\s/g,'')]);
  }
  await expectText('direction','Caja en cero');
  assert.equal(await cb('charge').isDisabled(),true);
  async function service() {
    for(const [name,term] of [['origin','Aeropuerto'],['destination','Libertador']]) {
      await cb(name).fill(term);
      await cb(name+'Matches').getByRole('option').first().click();
    }
    await cb('amount').fill('50000');
    await cb('named').check();
    await cb('customerName').fill('Pasajero de prueba');
    await cb('vat').selectOption('consumer');
    await cb('docType').selectOption('DNI');
    await cb('docNumber').fill('11111111');
    await cb('charge').click();
  }
  const expenses = async value => {
    await cb('editExpenses').click();
    await cb('expenseAmount').fill(String(value));
    await cb('saveExpense').click();
  };
  await service();
  await expectText('revenue','+$50.000');
  await expenses(10000);
  await expectText('direction','Pagá a David');
  await expectText('toDavid','$20.000');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'caja-positiva.png'),fullPage:true});
  await page.reload();
  await expectText('toDavid','$20.000');
  await expenses(90000);
  await expectText('direction','Cobrale a David');
  await expectText('net','−$40.000');
  await expectText('toDavid','$20.000');
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'caja-negativa.png'),fullPage:true});
  await cb('close').click();
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'pin-de-cierre.png'),fullPage:true});
  await cb('cancelClose').click();
  await expectText('toDavid','$20.000');
  await cb('close').click();
  await cb('closePin').fill('0000');
  await cb('confirmClose').click();
  await page.getByText(/PIN incorrecto/i).first().waitFor();
  await expectText('direction','Cobrale a David');
  await expectText('toDavid','$20.000');
  if(!(await cb('closePin').isVisible()))await cb('close').click();
  await cb('closePin').fill(testPin);
  await cb('confirmClose').click();
  await expectText('direction','Caja en cero');
  assert.equal(await cb('close').isDisabled(),true);
  await page.reload();
  await expectText('revenue','$0');
  const result = await page.request.post(base+'/__preview__/api',{data:{action:'inspect'}});
  const {records} = await result.json();
  const closures = Object.entries(records).filter(([key])=>key.startsWith('driver_cashbox_closures/'));
  assert.equal(closures.length,1);
  assert.equal(closures[0][1].toDavid,-20000);
  const trips=Object.values(records).filter(record=>record.method==='driver_collected');
  assert.equal(trips.length,1);
  assert.equal(trips[0].invoiceRequest.customer.name,'Pasajero de prueba');
  console.log('Recorrido móvil completo, reparto positivo y negativo, persistencia y cierre único verificados.');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
