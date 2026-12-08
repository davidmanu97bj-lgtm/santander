import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {chromium,webkit} from 'playwright';
import {randomInt} from 'node:crypto';
import {mock} from 'node:test';

// Uses a private, empty local account and deterministic routes. Never contacts Firebase or Google.
const temp = await mkdtemp(path.join(tmpdir(),'explora-cashbox-browser-'));
process.env.PREVIEW_STATE_PATH = path.join(temp,'data.json');
process.env.PREVIEW_ROUTE_FIXTURES = '1';
process.env.PREVIEW_ROLE = 'driver';
process.env.PREVIEW_REQUIRE_LOGIN = '1';
const testPin=String(randomInt(1000,10000));
process.env.DRIVER_CASHBOX_CLOSE_PIN=testPin;
const testExpensePin=String(randomInt(1000,10000));
process.env.PREVIEW_MONTHLY_EXPENSE_PIN=testExpensePin;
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
  const monthlyDialog = cb('monthlyExpenseDialog');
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
  await cb('expenses').waitFor({state:'visible'});
  assert.equal(await cb('editExpenses').count(),0);
  async function expectText(name, expected) {
    await page.waitForFunction(([key,text]) => document.querySelector('[data-cb="'+key+'"]').textContent.replace(/\s/g,'')===text,[name,expected.replace(/\s/g,'')]);
  }
  async function expectExpenseKeyboard(fieldName,height,offsetTop) {
    const field = cb(fieldName);
    assert.equal(await field.evaluate(input => input === document.activeElement),true);
    const card = page.locator('#driverCashbox .cb-new-expense');
    const padding = await card.evaluate(el => parseFloat(getComputedStyle(el).paddingBottom));
    const normalPadding = await page.locator('#driverCashbox .cb-card').first()
      .evaluate(el => parseFloat(getComputedStyle(el).paddingBottom));
    assert.ok(padding > normalPadding,'Nuevo gasto tiene espacio adicional debajo en móvil');
    // Start from a low field before the software keyboard covers the bottom of the screen.
    await field.evaluate((input,{height,offsetTop}) => {
      if (!input.closest('dialog[open]')) window.scrollBy(0,input.getBoundingClientRect().top - (height + offsetTop));
      Object.defineProperties(visualViewport,{
        height:{configurable:true,value:height},
        offsetTop:{configurable:true,value:offsetTop}
      });
      visualViewport.dispatchEvent(new Event('resize'));
    },{height,offsetTop});
    await page.waitForFunction(name => {
      const form=document.querySelector('[data-cb="expenseEntryForm"]');
      const top=visualViewport.offsetTop, bottom=top+visualViewport.height;
      const visible=element => {
        const rect=element.getBoundingClientRect();
        return rect.height>0 && rect.top>=top && rect.bottom<=bottom;
      };
      const controls=[name,'cancelExpense','confirmExpense'].map(key=>form.querySelector('[data-cb="'+key+'"]'));
      const tappable=controls.slice(1).every(button => {
        const rect=button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
      });
      const dialog=form.closest('dialog[open]');
      if (dialog) {
        const rect=dialog.getBoundingClientRect();
        if (Math.abs(rect.top+rect.height/2 - (top+visualViewport.height/2))>2 ||
            Math.abs(rect.left+rect.width/2 - innerWidth/2)>2) return false;
      }
      return tappable && controls.every(visible) && (form.offsetHeight+24>visualViewport.height || visible(form));
    },fieldName,{timeout:5000});
    assert.equal(await field.evaluate(input => input === document.activeElement),true);
    assert.equal(await cb('confirmExpense').isEnabled(),true);
    assert.equal(await card.evaluate(el => parseFloat(getComputedStyle(el).paddingBottom)),padding);
    await page.evaluate(() => {
      delete visualViewport.height;
      delete visualViewport.offsetTop;
      visualViewport.dispatchEvent(new Event('resize'));
    });
  }
  await expectText('direction','Tu parte');
  assert.equal(await page.locator('#driverCashbox').getByText(/Alias de David|bna\.explora/i).count(),0);
  assert.equal(await cb('expenseEntryAmount').isVisible(),false);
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
    await page.locator('[data-expense-category="otro"]').click();
    assert.equal(await monthlyDialog.isVisible(),false);
    assert.equal(await cb('expenseEntryForm').evaluate(form => !form.closest('dialog') && !form.hidden),true);
    assert.equal(await cb('expenseEntryAmount').inputValue(),'');
    assert.equal(await cb('expensePin').isVisible(),false);
    assert.equal(await cb('confirmExpense').innerText(),'Confirmar');
    await cb('expenseEntryAmount').fill(String(value));
    assert.equal(await cb('expenseEntryAmount').inputValue(),new Intl.NumberFormat('es-AR').format(value));
    await cb('confirmExpense').click();
  };
  const second = await page.context().newPage();
  await second.route('**/*',route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  await second.goto(base);
  await second.locator('#user').fill('prueba');
  await second.locator('#pass').fill('explora-prueba');
  await second.locator('#loginBtn').click();
  const otherShows=(key,value)=>second.waitForFunction(([key,value])=>
    document.querySelector('[data-cb="'+key+'"]').textContent.replace(/\s/g,'')===value,[key,value]);
  await otherShows('direction','Tuparte');
  await service();
  await expectText('revenue','+$50.000');
  await otherShows('revenue','+$50.000');
  await cb('serviceNotice').getByText('EXITOSO').waitFor({state:'visible'});
  await cb('serviceNotice').waitFor({state:'hidden',timeout:5500});
  assert.equal(await cb('destinationField').isVisible(),false);
  await expenses(10000);
  await otherShows('driverShare','$20.000');
  await expectText('direction','Tu parte');
  await expectText('driverShare','$20.000');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'caja-positiva.png'),fullPage:true});
  await page.reload();
  await expectText('driverShare','$20.000');
  await expenses(80000);
  await expectText('direction','Tu parte del faltante');
  await expectText('net','−$40.000');
  await expectText('driverShare','−$20.000');
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'caja-negativa.png'),fullPage:true});
  await cb('close').click();
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'pin-de-cierre.png'),fullPage:true});
  await cb('cancelClose').click();
  await expectText('driverShare','−$20.000');
  await cb('close').click();
  await cb('closePin').fill('0000');
  await cb('confirmClose').click();
  await page.getByText(/PIN incorrecto/i).first().waitFor();
  await page.waitForTimeout(3200);
  assert.equal(await page.getByText(/PIN incorrecto/i).first().isVisible(),true);
  await expectText('direction','Tu parte del faltante');
  await expectText('driverShare','−$20.000');
  if(!(await cb('closePin').isVisible()))await cb('close').click();
  await cb('closePin').fill(testPin);
  await cb('confirmClose').click();
  await expectText('direction','Tu parte');
  await otherShows('direction','Tuparte');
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
  let testTime = Date.UTC(2030,11,12,15);
  const backend = createRequire(import.meta.url)('../functions/driver-cashbox.js');
  const driverCashbox = backend.driverCashbox;
  mock.method(backend,'driverCashbox',options => driverCashbox({...options,now:testTime}));
  await page.clock.setFixedTime(new Date(testTime));
  await page.reload();
  const fixedAmounts = [
    ['canon','300.000'],['seguro_auto','50.000'],['patente','70.000'],
    ['licencia','70.000'],['seguro_vida','17.000'],['monotributo','45.000']
  ];
  const monthlyButtons = cb('monthlyExpenseOptions').locator('button');
  assert.deepEqual(await monthlyButtons.evaluateAll(buttons => buttons.map(el=>el.dataset.expenseCategory)),
    fixedAmounts.map(([category])=>category));
  const seguro = page.locator('[data-expense-category="seguro_auto"]');
  await page.locator('[data-expense-category="lavadero"]').tap();
  await cb('expenseEntryAmount').fill('1250');
  await expectExpenseKeyboard('expenseEntryAmount',320,24);
  for (const [category,amount] of fixedAmounts) {
    const button = page.locator('[data-expense-category="'+category+'"]');
    await button.tap();
    assert.equal(await monthlyDialog.evaluate(dialog => dialog.matches(':modal')),true);
    assert.equal(await cb('expensePin').evaluate(input => input === document.activeElement &&
      input.closest('dialog')?.matches(':modal')),true,'El primer toque enfoca el PIN de '+category);
    assert.equal((await button.locator('small').first().innerText()).replace(/\s/g,''),'$'+amount);
    assert.equal(await cb('expenseEntryAmount').isVisible(),false);
    assert.equal(await monthlyDialog.getByRole('button',{name:'Aceptar',exact:true}).count(),1);
    assert.equal(await monthlyDialog.getByRole('button',{name:'Cancelar',exact:true}).count(),1);
    const visibleLabels = (await monthlyDialog.innerText()).trim().split(/\s+/).sort();
    assert.deepEqual(visibleLabels,['Aceptar','Cancelar','PIN']);
    const backdrop = await monthlyDialog.evaluate(dialog => getComputedStyle(dialog,'::backdrop').backgroundColor);
    const channels = backdrop.match(/[\d.]+/g).map(Number);
    assert.ok(channels.length===4 && channels[0]===channels[1] && channels[1]===channels[2] &&
      channels[3]>0 && channels[3]<1,'Fondo gris translúcido: '+backdrop);
    assert.equal(await monthlyDialog.evaluate(dialog => document.elementFromPoint(1,1)===dialog),true,
      'El modal cubre el fondo hasta el borde de la pantalla');
    assert.equal(await cb('confirmExpense').isDisabled(),true);
    if (category==='seguro_auto') {
      await cb('expensePin').fill(testExpensePin);
      await expectExpenseKeyboard('expensePin',215,52);
    }
    await cb('cancelExpense').tap();
    assert.equal(await monthlyDialog.isVisible(),false);
  }
  await expectText('expenses','$0');
  await seguro.tap();
  await cb('expensePin').fill('0000');
  await cb('confirmExpense').tap();
  await monthlyDialog.getByText(/PIN incorrecto/i).waitFor({state:'visible'});
  await expectText('expenses','$0');
  assert.equal(await seguro.isDisabled(),false);
  await cb('expensePin').fill(testExpensePin);
  await cb('confirmExpense').tap();
  await monthlyDialog.waitFor({state:'hidden'});
  await expectText('expenses','−$50.000');
  assert.equal(await seguro.isDisabled(),true);
  assert.equal(await seguro.locator('.cb-expense-check').isVisible(),true);
  await page.reload();
  await expectText('driverShare','−$25.000');
  assert.equal(await seguro.isDisabled(),true);
  await cb('close').tap();
  await cb('closePin').fill(testPin);
  await cb('confirmClose').tap();
  await expectText('driverShare','$0');
  await page.reload();
  for (const key of ['revenue','expenses','net','driverShare']) await expectText(key,'$0');
  assert.equal(await seguro.isDisabled(),true);
  assert.equal(await seguro.locator('.cb-expense-check').isVisible(),true);

  testTime = Date.UTC(2031,0,12,15);
  await page.clock.setFixedTime(new Date(testTime));
  await page.reload();
  await seguro.tap();
  await cb('expensePin').fill(testExpensePin);
  await cb('confirmExpense').tap();
  await monthlyDialog.waitFor({state:'hidden'});
  await expectText('expenses','−$50.000');
  assert.equal(await seguro.isDisabled(),true);
  for (const [category] of fixedAmounts.filter(([id]) => id!=='seguro_auto')) {
    await page.locator('[data-expense-category="'+category+'"]').tap();
    await cb('expensePin').fill(testExpensePin);
    await cb('confirmExpense').tap();
    await monthlyDialog.waitFor({state:'hidden'});
  }
  const inspection = await page.request.post(base+'/__preview__/api',{data:{action:'inspect'}});
  const finalRecords = (await inspection.json()).records;
  const receipts = Object.entries(finalRecords)
    .filter(([key,record]) => key.startsWith('driver_cashbox_operations/') && record.action==='expense')
    .map(([,record]) => record);
  const monthsPaid = receipts.filter(record=>record.category==='seguro_auto').map(record=>record.expenseMonth).sort();
  assert.deepEqual(monthsPaid,['2030-12','2031-01']);
  for (const [category,amount] of fixedAmounts) {
    const paid = receipts.filter(record=>record.expenseMonth==='2031-01' && record.category===category);
    assert.deepEqual(paid.map(record=>record.amountCents),[Number(amount.replaceAll('.',''))*100]);
  }
  console.log('Recorrido móvil completo, PIN mensual, renovación, reparto y cierre verificados.');
} finally {
  mock.restoreAll();
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
