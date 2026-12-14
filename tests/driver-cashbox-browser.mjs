import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {chromium,devices,webkit} from 'playwright';
import {randomInt,randomUUID} from 'node:crypto';
import {mock} from 'node:test';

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
  const context = await browser.newContext({viewport:{width:iphone?390:360,height:iphone?844:800},hasTouch:true,isMobile:true,colorScheme:iphone?'light':'dark'});
  const page = await context.newPage();
  const base = 'http://127.0.0.1:'+server.address().port;
  await page.route('**/*',route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  const cb = name => page.locator('[data-cb="'+name+'"]');
  const expenseDialog = cb('expenseDialog');
  const historyCard = cb('historyCard');
  let historyImports=0;
  page.on('request',request=>{if(new URL(request.url()).pathname.endsWith('/driver-cashbox-history.js')) historyImports++;});
  await page.addInitScript(()=>{
    const fetchNormally=window.fetch.bind(window);
    window.historyRequests=0;
    window.fetch=async (url,options)=>{
      if (url!=='/__preview__/api' || JSON.parse(options.body).input?.action!=='history') return fetchNormally(url,options);
      window.historyRequests++;
      const response=await fetchNormally(url,options);
      if (window.holdNextHistory) {
        window.holdNextHistory=false;
        await new Promise(resolve=>{window.releaseHistory=resolve;});
      }
      return response;
    };
  });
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
  await page.evaluate(()=>{window.holdNextHistory=true;});
  await page.locator('#loginBtn').click();
  const width=iphone?390:360;
  await cb('expenses').waitFor({state:'visible'});
  assert.equal(await cb('editExpenses').count(),0);
  async function expectText(name, expected) {
    await page.waitForFunction(([key,text]) => document.querySelector('[data-cb="'+key+'"]').textContent.replace(/\s/g,'')===text,[name,expected.replace(/\s/g,'')]);
  }
  async function expectCashboxFits() {
    const original=page.viewportSize();
    // The local preview adds a banner above the app which is absent on the iPhone site.
    const previewBanner=page.locator('body > [role="note"]');
    const wasHidden=await previewBanner.evaluate(el=>{const before=el.hidden; el.hidden=true; return before;});
    try {
      const viewports=[{width:320,height:568},{width:375,height:550},{width:375,height:667},{width:390,height:844},
        devices['iPhone 14 Pro Max'].viewport,devices['iPhone 17 Pro Max'].viewport];
      for (const {width,height} of viewports) {
        await page.setViewportSize({width,height});
        await page.waitForFunction(h=>{
          const root=document.documentElement;
          return root.clientHeight===h && Math.abs(visualViewport.height-h)<1 &&
            parseFloat(root.style.getPropertyValue('--explora-visible-height'))===h &&
            parseFloat(root.style.getPropertyValue('--explora-keyboard-inset'))===0;
        },height,{timeout:6000});
        await page.evaluate(()=>{window.scrollTo(0,0);});
        const layout=await historyCard.evaluate(card=>{
          const root=card.closest('#driverCashbox'), title=card.querySelector('h2');
          const rect=title.getBoundingClientRect();
          const first=root.querySelector('.cb-header').getBoundingClientRect();
          const totals=[...root.querySelectorAll('.cb-wallet .cb-row')].map(row=>{
            const label=row.querySelector('span').getBoundingClientRect(), amount=row.querySelector('strong');
            const {right,left,top,bottom}=amount.getBoundingClientRect();
            return {key:amount.dataset.cb,right,top,bottom,aligned:label.right<left && label.top<bottom && label.bottom>top};
          });
          const expenses=[...root.querySelectorAll('[data-expense-category]')].map(el=>el.getBoundingClientRect());
          const groups=[...root.querySelectorAll('.cb-expense-options')].map(group=>{
            const label=document.getElementById(group.getAttribute('aria-labelledby'));
            const heading=label.getBoundingClientRect(), buttons=group.getBoundingClientRect();
            return {title:label.innerText,headingTop:heading.top,headingBottom:heading.bottom,
              top:buttons.top,bottom:buttons.bottom};
          });
          const monthly=[...root.querySelectorAll('[data-cb="monthlyExpenseOptions"] button')].map(button=>{
            const {x,top,width,bottom}=button.getBoundingClientRect();
            return {x,top,width,bottom};
          });
          const doc=document.scrollingElement;
          return {top:first.top,bottom:rect.bottom,screenTop:visualViewport.offsetTop,totals,
            screenBottom:visualViewport.offsetTop+visualViewport.height,expensesAbove:expenses.every(el=>el.bottom<=rect.top),
            count:expenses.length,minHeight:Math.min(...expenses.map(el=>el.height)),monthly,groups,
            overflowX:doc.scrollWidth-doc.clientWidth,overflowY:doc.scrollHeight-doc.clientHeight,
            historyBelow:card.getBoundingClientRect().bottom+parseFloat(getComputedStyle(root.parentElement).paddingBottom),
            accessible:title.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))};
        });
        const size=width+'×'+height;
        assert.equal(layout.count,7,'Deben verse los tres gastos diarios y los cuatro mensuales en '+size);
        const [habituales,mensuales]=layout.groups;
        assert.deepEqual(layout.groups.map(group=>group.title),['Gastos habituales','Gastos fijos mensuales']);
        assert.ok(layout.groups.every(group=>group.headingTop<group.headingBottom && group.headingBottom<=group.top+1) &&
          habituales.bottom<=mensuales.headingTop+1,'Los títulos deben quedar visibles entre los grupos en '+size);
        const [cannon,seguro,patente,habilitacion]=layout.monthly;
        const aligned=(a,b)=>Math.abs(a-b)<=1;
        assert.deepEqual(layout.totals.map(row=>row.key),['revenue','expenses','net']);
        assert.ok(layout.totals.every((row,i,rows)=>row.aligned && aligned(row.right,rows[0].right) &&
          (!i || row.top>=rows[i-1].bottom)),'Una fila por concepto con montos alineados a la derecha en '+size);
        assert.ok(aligned(cannon.top,seguro.top) && aligned(seguro.top,patente.top) &&
          cannon.x<seguro.x && seguro.x<patente.x && habilitacion.top>=seguro.bottom &&
          aligned(habilitacion.x,seguro.x) && aligned(habilitacion.width,seguro.width),
          'Habilitación debe quedar debajo de Seguro con el mismo ancho en '+size);
        assert.ok(layout.minHeight>=44,'Altura mínima de los gastos en '+size+': '+layout.minHeight);
        assert.equal(layout.overflowX,0,'Desborde horizontal en '+size);
        assert.ok(layout.overflowY<=Math.max(0,layout.historyBelow-layout.screenBottom)+2,
          'Solo el contenido de Movimientos puede requerir desplazamiento en '+size);
        assert.ok(layout.top>=layout.screenTop-1 && layout.bottom<=layout.screenBottom+1 &&
          layout.expensesAbove && layout.accessible,'Caja, gastos y título de Movimientos desde arriba en '+size+': '+JSON.stringify(layout));
      }
    } finally {
      await previewBanner.evaluate((el,hidden)=>{el.hidden=hidden;},wasHidden);
      await page.setViewportSize(original);
    }
  }
  async function expectExpenseKeyboard(fieldName,height,offsetTop) {
    const field = cb(fieldName);
    assert.equal(await field.evaluate(input => input === document.activeElement),true);
    await page.evaluate(({height,offsetTop}) => {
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
      const rect=form.closest('dialog[open]').getBoundingClientRect();
      const centered=Math.abs(rect.top+rect.height/2 - (top+visualViewport.height/2))<=2 &&
        Math.abs(rect.left+rect.width/2 - innerWidth/2)<=2;
      return centered && tappable && controls.every(visible) && (form.offsetHeight+24>visualViewport.height || visible(form));
    },fieldName,{timeout:5000});
    assert.equal(await field.evaluate(input => input === document.activeElement),true);
    assert.equal(await cb('confirmExpense').isEnabled(),true);
    await page.evaluate(() => {
      delete visualViewport.height;
      delete visualViewport.offsetTop;
      visualViewport.dispatchEvent(new Event('resize'));
    });
  }
  async function expectShareHidden() {
    await cb('balance').waitFor({state:'hidden'});
    for (const name of ['direction','driverShare']) assert.equal(await cb(name).isVisible(),false);
    assert.equal(await cb('balance').locator('svg').isVisible(),false);
    for (const name of ['revenue','expenses','net']) assert.equal(await cb(name).isVisible(),true);
  }
  async function expectNegativeCashbox() {
    await expectShareHidden();
    for (const key of ['close','closeForm','closePin','confirmClose']) {
      assert.equal(await cb(key).isVisible(),false,'Con pérdidas no se muestra '+key);
    }
    assert.equal(await cb('close').isDisabled(),true,'El cierre con PIN queda bloqueado con saldo negativo');
    assert.equal(await cb('balance').isDisabled(),true,'El cierre por rendición queda bloqueado con saldo negativo');
  }
  async function expectZeroCashbox() {
    await expectText('net','$0');
    await expectShareHidden();
    for (const key of ['close','closeForm','closePin','confirmClose']) {
      assert.equal(await cb(key).isVisible(),false,'Con total cero no se muestra '+key);
    }
    assert.equal(await cb('close').isDisabled(),true);
  }
  // The driver no longer closes a balanced box. End the fixture's cycle on
  // the isolated preview server to exercise the next cycle and live updates.
  async function finishPreviewCycle(checkWrongPin=false) {
    await expectZeroCashbox();
    const call=input=>page.request.post(base+'/__preview__/api',{data:{action:'call',name:'driverCashbox',input}});
    const {cycleId,revision,net}=await (await call({action:'get'})).json();
    assert.equal(net,0);
    const close=pin=>call({action:'close',cycleId,revision,pin,operationId:randomUUID()});
    if(checkWrongPin){
      const rejected=await close('0000');
      assert.equal(rejected.ok(),false);
      assert.match((await rejected.json()).error,/PIN incorrecto/i);
    }
    const closed=await close(testPin);
    assert.equal(closed.ok(),true);
    assert.notEqual((await closed.json()).cycleId,cycleId);
    await expectText('revenue','$0');
  }
  await expectText('net','$0');
  await expectShareHidden();
  assert.equal(await cb('close').isVisible(),false,'Una caja sin movimientos no ofrece cerrar caja');
  // A short viewport keeps the list off screen. Load it on first exposure, never by opening a dialog.
  await page.evaluate(()=>window.scrollTo(0,0));
  assert.ok(await historyCard.evaluate(el=>el.getBoundingClientRect().top>visualViewport.height));
  assert.equal(historyImports,0);
  assert.equal(await page.evaluate(()=>window.historyRequests),0);
  assert.equal(await historyCard.getByRole('heading',{name:'Movimientos',level:2,exact:true}).count(),1);
  assert.equal(await historyCard.locator('dialog').count(),0);
  assert.equal(await cb('openHistory').count(),0);
  await historyCard.scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>typeof window.releaseHistory==='function');
  assert.equal(await cb('historyStatus').innerText(),'Buscando movimientos');
  assert.equal(await cb('historySpinner').isVisible(),true);
  assert.notEqual(await cb('historySpinner').evaluate(el=>getComputedStyle(el).animationName),'none');
  assert.equal(await page.locator('dialog[open]').count(),0);
  assert.equal(await page.locator('#cbOpenService').isEnabled(),true);
  await page.evaluate(()=>window.releaseHistory());
  await expectText('historyStatus','Todavía no hay movimientos.');
  assert.equal(await cb('historySpinner').isVisible(),false);
  assert.equal(await page.evaluate(()=>window.historyRequests),1);
  assert.equal(historyImports,1);
  await page.setViewportSize({width,height:iphone?844:800});
  await expectCashboxFits();
  assert.equal(await page.locator('#cbCarMotion, #driverCashbox .cb-rotate').count(),0);
  assert.equal(await page.locator('#driverCashbox .cb-car-caption').innerText(),'Sin auto asignado');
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
  async function service(value,checkAmountLayout=false) {
    await page.locator('#cbOpenService').tap();
    await page.locator('#cbTripDialog[open]').waitFor();
    await cb('origin').fill('aeropuerto iguazu');
    await cb('originMatches').getByRole('option',{name:/Aeropuerto Internacional de Puerto Iguazú.*catálogo/}).tap();
    await cb('destination').waitFor({state:'visible'});
    if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'llegada.png'),fullPage:true});
    await cb('destination').fill('terminal de omnibus');
    await page.setViewportSize({width,height:330});
    const suggestions=cb('destinationMatches');
    await suggestions.getByRole('option').first().waitFor();
    await page.waitForFunction(()=>document.documentElement.style.getPropertyValue('--explora-visible-height')==='330px');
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
    if (checkAmountLayout) {
      const viewport=page.viewportSize(), input=cb('amount'), field=input.locator('..');
      await page.setViewportSize({...viewport,width:320});
      await input.blur();
      await input.scrollIntoViewIfNeeded();
      const prefix=await field.locator('span[aria-hidden="true"]').boundingBox();
      await page.touchscreen.tap(prefix.x+prefix.width/2,prefix.y+prefix.height/2);
      assert.equal(await input.evaluate(el=>document.activeElement===el),true,'Tocar $ enfoca el importe del servicio');
      await input.fill('100000000,00');
      assert.equal(await input.inputValue(),'100.000.000,00');
      assert.deepEqual(await input.evaluate(el=>{
        const wrapper=el.parentElement, nodes=[wrapper,...wrapper.children];
        const generated=nodes.flatMap(node=>['::before','::after'].map(p=>getComputedStyle(node,p).content));
        return {above:el.labels[0].getBoundingClientRect().bottom<=wrapper.getBoundingClientRect().top,
          fits:el.scrollWidth<=el.clientWidth+1, signs:(wrapper.innerText+generated.join('')).match(/\$/g)?.length};
      }),{above:true,fits:true,signs:1});
      await input.fill('');
      await page.setViewportSize(viewport);
    }
    await cb('amount').pressSequentially('50000,50');
    assert.equal(await cb('amount').inputValue(),'50.000,50');
    await cb('amount').fill(String(value));
    assert.equal(await cb('amount').inputValue(),new Intl.NumberFormat('es-AR').format(value));
    await cb('named').check();
    await cb('customerName').fill('Pasajero de prueba');
    await cb('vat').selectOption('consumer');
    await cb('docType').selectOption('DNI');
    await cb('docNumber').fill('11111111');
    assert.equal(await cb('docNumber').inputValue(),'11.111.111');
    await cb('charge').click();
  }
  async function openExpense(category,label) {
    const button=page.locator('[data-expense-category="'+category+'"]');
    assert.equal((await button.innerText()).trim(),label);
    await button.tap();
    const dialog=page.getByRole('dialog',{name:label,exact:true});
    assert.equal(await dialog.isVisible(),true);
    assert.equal(await cb('expenseEntryTitle').isVisible(),true);
    assert.equal(await cb('expenseEntryTitle').innerText(),label);
    const field=dialog.getByLabel('Monto del gasto',{exact:true});
    assert.equal(await field.isEditable(),true);
    assert.equal(await field.inputValue(),'');
    assert.equal(await dialog.getByLabel(/PIN/i).count(),0);
    assert.equal(await field.evaluate(input => input===document.activeElement &&
      input.closest('dialog')?.matches(':modal')),true,'El primer toque enfoca el campo de '+label);
    assert.equal(await dialog.getByRole('button',{name:'Aceptar',exact:true}).isDisabled(),true);
    assert.equal(await dialog.getByRole('button',{name:'Cancelar',exact:true}).isVisible(),true);
    const backdrop=await dialog.evaluate(el=>getComputedStyle(el,'::backdrop').backgroundColor);
    const channels=backdrop.match(/[\d.]+/g).map(Number);
    assert.ok(channels.length===4 && channels[0]===channels[1] && channels[1]===channels[2] &&
      channels[3]>0 && channels[3]<1,'Fondo gris translúcido: '+backdrop);
    assert.equal(await dialog.evaluate(el=>document.elementFromPoint(1,1)===el),true);
    return field;
  }
  const expenses = async (value,repeatClick=false) => {
    const field=await openExpense('otro','Otro');
    await field.fill(String(value));
    assert.equal(await field.inputValue(),new Intl.NumberFormat('es-AR').format(value));
    if (repeatClick) await cb('confirmExpense').evaluate(button=>{button.click();button.click();});
    else await cb('confirmExpense').tap();
    await expenseDialog.waitFor({state:'hidden'});
  };
  const second = await page.context().newPage();
  await second.route('**/*',route => route.request().url().startsWith(base+'/') ? route.continue() : route.abort());
  await second.goto(base);
  await second.locator('#user').fill('prueba');
  await second.locator('#pass').fill('explora-prueba');
  await second.locator('#loginBtn').click();
  const otherShows=(key,value)=>second.waitForFunction(([key,value])=>
    document.querySelector('[data-cb="'+key+'"]').textContent.replace(/\s/g,'')===value,[key,value]);
  await otherShows('net','$0');
  await service(50000,true);
  await cb('balance').waitFor({state:'visible'});
  await expectText('revenue','+$50.000');
  await otherShows('revenue','+$50.000');
  await cb('serviceNotice').getByText('EXITOSO').waitFor({state:'visible'});
  await cb('serviceNotice').waitFor({state:'hidden',timeout:5500});
  assert.equal(await cb('destinationField').isVisible(),false);
  await expectCashboxFits();
  await historyCard.scrollIntoViewIfNeeded();
  await cb('historyList').getByText(/^\+\$\s*50\.000$/).waitFor();
  await expenses(10000);
  await otherShows('driverShare','$20.000');
  await historyCard.scrollIntoViewIfNeeded();
  await cb('historyList').getByText('Gasto · Otro',{exact:true}).waitFor();
  assert.ok(await historyCard.evaluate(card=>{
    const rows=[...card.querySelectorAll('li')];
    return getComputedStyle(card.querySelector('.cb-history-day')).boxShadow!=='none' &&
      rows.every(row=>getComputedStyle(row).boxShadow==='none' && row.querySelector('span.cb-history-description') &&
        !row.querySelector('button,a,[role="button"],[tabindex],[aria-expanded]'));
  }),'Solo las fechas tienen relieve y las filas son de lectura');
  assert.equal(await cb('historyList').getByRole('listitem').count(),2);
  const originalViewport=page.viewportSize();
  for (const viewport of [{width:320,height:568},{width:390,height:844},
    devices['iPhone 14 Pro Max'].viewport,devices['iPhone 17 Pro Max'].viewport]) {
    await page.setViewportSize(viewport);
    await historyCard.scrollIntoViewIfNeeded();
    assert.equal(await historyCard.evaluate(card=>{
      const bounds=card.getBoundingClientRect(), rows=[...card.querySelectorAll('li')];
      return bounds.left>=0 && bounds.right<=innerWidth && card.scrollWidth<=card.clientWidth+1 &&
        rows.length===2 && rows.every(row=>{
          const [time,label,amount]=[...row.querySelectorAll('time,.cb-history-description,strong')].map(el=>el.getBoundingClientRect());
          return bounds.left<=time.left && time.right<=label.left+1 && label.right<=amount.left+1 &&
            Math.max(time.top,label.top,amount.top)<Math.min(time.bottom,label.bottom,amount.bottom) &&
            amount.right<=bounds.right && row.scrollWidth<=row.clientWidth+1;
        });
    }),true,'Movimientos sin desborde y hora, detalle e importe en una sola fila a '+viewport.width+' px');
  }
  await page.setViewportSize(originalViewport);
  assert.equal(historyImports,1);
  await expectText('direction','Cerrar caja');
  await expectText('driverShare','$20.000');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'caja-positiva.png'),fullPage:true});
  await page.reload();
  await expectText('driverShare','$20.000');
  await expenses(80000,true);
  await expectText('net','−$40.000');
  await expectNegativeCashbox();
  if(process.env.CASHBOX_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.CASHBOX_SCREENSHOT_DIR,'caja-negativa.png'),fullPage:true});
  await service(40000);
  await finishPreviewCycle(true);
  await expectText('net','$0');
  await expectShareHidden();
  await otherShows('revenue','$0');
  assert.equal(await cb('close').isDisabled(),true);
  assert.equal(await cb('close').isVisible(),false);
  await page.reload();
  await expectText('revenue','$0');
  const result = await page.request.post(base+'/__preview__/api',{data:{action:'inspect'}});
  const {records} = await result.json();
  const closures = Object.entries(records).filter(([key])=>key.startsWith('driver_cashbox_closures/'));
  assert.equal(closures.length,1);
  assert.equal(closures[0][1].toDavid,0);
  assert.equal(closures[0][1].revenue,90000);
  assert.equal(closures[0][1].expenses,90000);
  const trips=Object.values(records).filter(record=>record.method==='driver_collected');
  assert.equal(trips.length,2);
  assert.equal(trips[0].invoiceRequest.customer.name,'Pasajero de prueba');
  let testTime = Date.UTC(2030,11,12,15);
  const backend = createRequire(import.meta.url)('../functions/driver-cashbox.js');
  const driverCashbox = backend.driverCashbox;
  mock.method(backend,'driverCashbox',options => driverCashbox({...options,now:testTime}));
  await page.clock.setFixedTime(new Date(testTime));
  await page.reload();
  const monthlyExpenses = [
    ['canon','Cannon',154321],['seguro_auto','Seguro',62341],['patente','Patente',43210],
    ['licencia','Habilitación',27450]
  ];
  const monthlyButtons=cb('monthlyExpenseOptions').locator('button');
  await monthlyButtons.first().waitFor({state:'visible'});
  const cards=page.locator('#driverCashbox .cb-card');
  const backgrounds=await cards.evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).backgroundColor));
  assert.ok(backgrounds.length>=3 && backgrounds.every(color=>color==='rgb(255, 255, 255)'));
  assert.deepEqual(await monthlyButtons.evaluateAll(buttons=>buttons.map(el=>el.dataset.expenseCategory)),
    monthlyExpenses.map(([category])=>category));
  const expenseAppearance=button=>button.evaluate(el=>{
    const style=getComputedStyle(el);
    return {background:style.backgroundColor,border:style.borderTopColor,radius:style.borderRadius,color:style.color};
  });
  const neutral=await expenseAppearance(cb('dailyExpenseOptions').locator('button').first());
  assert.equal(neutral.radius,'8px');
  for (const color of [neutral.background,neutral.border]) {
    const [red,green,blue]=color.match(/[\d.]+/g).map(Number);
    assert.ok(Math.max(red,green,blue)-Math.min(red,green,blue)<=8,'El fondo y el borde deben ser grises: '+color);
  }
  async function expectMonthlyState(category,paid) {
    const state=paid?'data-paid':'data-unpaid';
    const button=page.locator('[data-expense-category="'+category+'"]['+state+']');
    await button.waitFor({state:'visible'});
    const appearance=await expenseAppearance(button);
    assert.equal(appearance.radius,neutral.radius);
    if (paid) {
      const [r,g,b]=appearance.background.match(/[\d.]+/g).map(Number);
      assert.ok(g>r && g>b && r>210,'Fondo verde claro para '+category);
    } else assert.deepEqual(appearance,neutral,'Mismo diseño mensual en '+category);
    const check=button.locator('.cb-expense-check');
    assert.equal(await check.isVisible(),paid);
    if (paid) {
      const color=await check.evaluate(el=>getComputedStyle(el).color);
      const [red,green,blue]=color.match(/[\d.]+/g).map(Number);
      assert.ok(green>red && green>blue,'La tilde de pago debe ser verde: '+color);
    }
    assert.equal(await button.isDisabled(),paid);
    assert.doesNotMatch(await button.innerText(),/\$/);
  }
  for (const [category] of monthlyExpenses) await expectMonthlyState(category,false);
  const dailyExpenses=[['lavadero','Lavadero'],['combustible','Nafta'],['otro','Otro']];
  for (const [category] of dailyExpenses) {
    const daily=page.locator('[data-expense-category="'+category+'"]');
    assert.deepEqual(await expenseAppearance(daily),neutral,'Mismo diseño habitual en '+category);
    assert.equal(await daily.evaluate(el=>el.matches('[data-paid],[data-unpaid]')),false);
  }
  for (const [category,label] of [...dailyExpenses,...monthlyExpenses]) {
    const field=await openExpense(category,label);
    await field.fill('0');
    assert.equal(await cb('confirmExpense').isDisabled(),true);
    await field.fill('1250');
    if (category==='lavadero') await expectExpenseKeyboard('expenseEntryAmount',320,24);
    if (category==='seguro_auto') await expectExpenseKeyboard('expenseEntryAmount',215,52);
    await cb('cancelExpense').tap();
    await expenseDialog.waitFor({state:'hidden'});
  }
  await expectText('expenses','$0');
  const habilitacion=page.locator('[data-expense-category="licencia"]');
  const manualAmount=await openExpense('licencia','Habilitación');
  await manualAmount.fill('53275');
  await cb('confirmExpense').evaluate(button=>{button.click();button.click();});
  await expenseDialog.waitFor({state:'hidden'});
  await expectText('expenses','−$53.275');
  await expectMonthlyState('licencia',true);
  await page.reload();
  await expectText('net','−$53.275');
  await expectNegativeCashbox();
  assert.equal(await habilitacion.isDisabled(),true);
  await service(53275);
  await finishPreviewCycle();
  await expectText('expenses','$0');
  await expectText('net','$0');
  await expectShareHidden();
  await page.reload();
  for (const key of ['revenue','expenses','net']) await expectText(key,'$0');
  await expectShareHidden();
  await expectMonthlyState('licencia',true);

  testTime = Date.UTC(2031,0,12,15);
  await page.clock.setFixedTime(new Date(testTime));
  await page.reload();
  for (const [category,label,value] of monthlyExpenses) {
    await expectMonthlyState(category,false);
    const field=await openExpense(category,label);
    await field.fill(String(value));
    await cb('confirmExpense').tap();
    await expenseDialog.waitFor({state:'hidden'});
    await expectMonthlyState(category,true);
  }
  const inspection = await page.request.post(base+'/__preview__/api',{data:{action:'inspect'}});
  const finalRecords = (await inspection.json()).records;
  const receipts = Object.entries(finalRecords)
    .filter(([key,record]) => key.startsWith('driver_cashbox_operations/') && record.action==='expense')
    .map(([,record]) => record);
  const dailyReceipts=receipts.filter(record=>!record.expenseMonth);
  assert.deepEqual(dailyReceipts.map(record=>[record.category,record.amountCents]).sort((a,b)=>a[1]-b[1]),
    [['otro',1000000],['otro',8000000]]);
  const habilitaciones = receipts.filter(record=>record.category==='licencia')
    .map(record=>[record.expenseMonth,record.amountCents]).sort();
  assert.deepEqual(habilitaciones,[['2030-12',5327500],['2031-01',2745000]]);
  for (const [category,,amount] of monthlyExpenses) {
    const paid = receipts.filter(record=>record.expenseMonth==='2031-01' && record.category===category);
    assert.deepEqual(paid.map(record=>record.amountCents),[amount*100]);
  }
  // A collection equal to expenses brings the open cycle to zero; an additional trip makes the share visible again.
  const currentExpenses=monthlyExpenses.reduce((sum,[,,amount])=>sum+amount,0);
  await expectText('net','−$'+new Intl.NumberFormat('es-AR').format(currentExpenses));
  await expectNegativeCashbox();
  await service(currentExpenses);
  await expectZeroCashbox();
  await service(10000);
  await expectText('net','+$10.000');
  await cb('balance').waitFor({state:'visible'});
  await expectText('direction','Cerrar caja');
  await expectText('driverShare','$5.000');
  await page.getByRole('button',{name:'Cerrar caja $5.000',exact:true}).waitFor({state:'visible'});
  assert.equal(await cb('balance').locator('svg').isVisible(),true);

  // Another phone can read the list while the driver closes the box.
  const history=second.locator('[data-cb="historyCard"]');
  const rows=history.getByRole('listitem');
  await history.scrollIntoViewIfNeeded();
  const insurance=rows.filter({hasText:'62.341'}).getByText('Gasto · Seguro',{exact:true});
  await insurance.tap();
  assert.equal(await rows.locator('button').count(),0);
  assert.equal(await history.locator('[data-cb="historyDetail"]').count(),0);
  assert.equal(await second.locator('dialog[open]').count(),0);
  assert.equal(await cb('close').isVisible(),false);
  await expenses(10000);
  await finishPreviewCycle();
  await expectText('net','$0');
  await otherShows('net','$0');
  assert.equal(await history.isVisible(),true);
  await history.scrollIntoViewIfNeeded();
  await history.getByText('Todavía no hay movimientos.',{exact:true}).waitFor();
  assert.equal(await rows.count(),0);
  for (const [category] of monthlyExpenses) await expectMonthlyState(category,true);

  await expenses(7833);
  const newExpense=rows.filter({hasText:'Gasto · Otro'});
  await newExpense.getByText(/^−\$\s*7\.833$/).waitFor();
  assert.equal(await rows.count(),1,'El nuevo ciclo sólo muestra su propio gasto');
  await second.close();
  console.log('Recorrido móvil completo, montos manuales, renovación, reparto y cierre verificados.');
} finally {
  mock.restoreAll();
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
