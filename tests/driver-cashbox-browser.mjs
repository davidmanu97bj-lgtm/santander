import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium,webkit} from 'playwright';
import {randomInt} from 'node:crypto';

// Uses a private, empty local account and deterministic routes. Never contacts Firebase or Google.
const temp = await mkdtemp(path.join(tmpdir(),'explora-cashbox-browser-'));
process.env.PREVIEW_STATE_PATH = path.join(temp,'data.json');
process.env.PREVIEW_ROUTE_FIXTURES = '1';
process.env.PREVIEW_ROLE = 'driver';
process.env.PREVIEW_REQUIRE_LOGIN = '1';
const testPin=String(randomInt(1000,10000));
process.env.DRIVER_CASHBOX_CLOSE_PIN=testPin;
const {server} = await import('../tools/preview.mjs');
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  const iphone=process.env.CASHBOX_BROWSER==='webkit';
  browser = iphone ? await webkit.launch() : await chromium.launch(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {});
  const context = await browser.newContext({viewport:{width:iphone?390:360,height:iphone?844:800},hasTouch:true,isMobile:true});
  const page = await context.newPage();
  const base = 'http://127.0.0.1:'+server.address().port;
  await page.route('**/*',route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  const cb = name => page.locator('[data-cb="'+name+'"]');
  await page.goto(base);
  await page.locator('#user').fill('prueba');
  await page.locator('#pass').fill('explora-prueba');
  // iOS can overlay the keyboard without resizing the layout viewport.
  await page.evaluate(()=>{
    Object.defineProperty(visualViewport,'height',{configurable:true,value:320});
    visualViewport.dispatchEvent(new Event('resize'));
  });
  await page.waitForFunction(()=>parseFloat(document.documentElement.style.getPropertyValue('--explora-keyboard-inset'))>0);
  await page.waitForFunction(()=>{const rect=document.querySelector('#pass').getBoundingClientRect();return rect.top>=0 && rect.bottom<=visualViewport.height+visualViewport.offsetTop;});
  await page.evaluate(()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'));});
  await page.setViewportSize({width:page.viewportSize().width,height:310});
  await page.locator('#loginBtn').click();
  const width=iphone?390:360;
  await page.setViewportSize({width,height:iphone?844:800});
  await cb('editExpenses').waitFor({state:'visible'});
  async function expectText(name, expected) {
    await page.waitForFunction(([key,text]) => document.querySelector('[data-cb="'+key+'"]').textContent.replace(/\s/g,'')===text,[name,expected.replace(/\s/g,'')]);
  }
  await expectText('direction','Caja en cero');
  assert.equal(await cb('copyAlias').isVisible(),false);
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'salida.png'),fullPage:true});
  assert.equal(await cb('destinationField').isVisible(),false);
  assert.equal(await cb('amount').isVisible(),false);
  assert.equal(await cb('remisField').count(),0);
  assert.equal(await cb('charge').isDisabled(),true);
  for (const w of [320,360,390,430,740]) {
    await page.setViewportSize({width:w,height:w===740?330:720});
    const boxes=await page.locator('#driverCashbox .cb-card').evaluateAll(cards=>cards.map(card=>{
      const r=card.getBoundingClientRect();return {x:r.x,right:innerWidth-r.right,width:r.width};
    }));
    assert.ok(boxes.every(b=>Math.abs(b.x-b.right)<=1 && b.width===boxes[0].width),'Márgenes simétricos en '+w);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Desborde en '+w);
  }
  await page.setViewportSize({width,height:iphone?844:800});
  async function service() {
    await cb('origin').fill('aeropuerto iguazu');
    await cb('originMatches').getByRole('option',{name:/Aeropuerto Internacional de Puerto Iguazú.*catálogo/}).tap();
    await cb('destination').waitFor({state:'visible'});
    if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'llegada.png'),fullPage:true});
    await cb('destination').fill('terminal de omnibus');
    await page.setViewportSize({width,height:330});
    const suggestions=cb('destinationMatches');
    await suggestions.getByRole('option').first().waitFor();
    assert.ok((await suggestions.boundingBox()).height<=135,'Las sugerencias dejan espacio al teclado');
    await cb('destinationMatches').getByRole('option',{name:/Terminal de Ómnibus de Puerto Iguazú.*catálogo/}).click();
    await expectText('km','20,2 km · Catálogo local');
    await page.setViewportSize({width,height:iphone?844:800});
    await cb('originClear').click();
    assert.equal(await cb('destinationField').isVisible(),false);
    assert.equal(await cb('destination').inputValue(),'');
    await cb('origin').fill('Aeropuerto');
    await cb('originMatches').getByRole('option',{name:/Internacional Cataratas del Iguazú/}).click();
    await cb('destination').fill('Libertador');
    await cb('destinationMatches').getByRole('option',{name:/Hotel El Libertador/}).filter({hasNotText:/catálogo/}).first().click();
    await expectText('km','21 km · Google Maps');
    await cb('amount').pressSequentially('50000,50');
    assert.equal(await cb('amount').inputValue(),'50.000,50');
    await cb('amount').fill('50000');
    assert.equal(await cb('amount').inputValue(),'50.000');
    await cb('named').check();
    await cb('customerName').fill('Pasajero de prueba');
    await cb('vat').selectOption('consumer');
    await cb('docType').selectOption('DNI');
    await cb('docNumber').fill('11111111');
    assert.equal(await cb('docNumber').inputValue(),'11.111.111');
    await cb('charge').click();
  }
  const expenses = async value => {
    await cb('editExpenses').click();
    await cb('expenseAmount').fill(String(value));
    assert.equal(await cb('expenseAmount').inputValue(),new Intl.NumberFormat('es-AR').format(value));
    await cb('saveExpense').click();
  };
  const second = await page.context().newPage();
  await second.route('**/*',route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  await second.goto(base);
  await second.locator('#user').fill('prueba');
  await second.locator('#pass').fill('explora-prueba');
  await second.locator('#loginBtn').click();
  const otherShows=(key,value)=>second.waitForFunction(([key,value])=>
    document.querySelector('[data-cb="'+key+'"]').textContent.replace(/\s/g,'')===value,[key,value]);
  await otherShows('direction','Cajaencero');
  await service();
  await expectText('revenue','+$50.000');
  await otherShows('revenue','+$50.000');
  await cb('serviceNotice').getByText('EXITOSO').waitFor({state:'visible'});
  await cb('serviceNotice').waitFor({state:'hidden',timeout:5500});
  assert.equal(await cb('destinationField').isVisible(),false);
  await expenses(10000);
  await otherShows('toDavid','$20.000');
  await expectText('direction','Pagá a David');
  await expectText('toDavid','$20.000');
  assert.equal(await cb('copyAlias').isVisible(),true);
  // Exercise both copy paths without writing to the user's OS clipboard.
  await page.evaluate(fallback=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      async writeText(value){if(fallback)throw Error('Sin API');window.__copiedAlias=value;}
    }});
    if(fallback)document.execCommand=command=>{
      if(command!=='copy')return false;
      window.__copiedAlias=window.getSelection().toString();return true;
    };
  },iphone);
  await cb('balance').tap();
  await expectText('aliasFeedback','Copiado');
  assert.equal(await page.evaluate(()=>window.__copiedAlias),'bna.explora');
  await expectText('toDavid','$20.000');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'caja-positiva.png'),fullPage:true});
  await page.reload();
  await expectText('toDavid','$20.000');
  await expenses(90000);
  await expectText('direction','Cobrale a David');
  assert.equal(await cb('copyAlias').isVisible(),false);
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
  await page.waitForTimeout(3200);
  assert.equal(await page.getByText(/PIN incorrecto/i).first().isVisible(),true);
  await expectText('direction','Cobrale a David');
  await expectText('toDavid','$20.000');
  if(!(await cb('closePin').isVisible()))await cb('close').click();
  await cb('closePin').fill(testPin);
  await cb('confirmClose').click();
  await expectText('direction','Caja en cero');
  await otherShows('direction','Cajaencero');
  await second.close();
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
