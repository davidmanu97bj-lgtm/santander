import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp=fs.mkdtempSync(path.join(os.tmpdir(),'explora-avisos-'));
process.env.PREVIEW_NOTICES='1';
process.env.PREVIEW_SHARED_ROLES='1';
process.env.PREVIEW_STATE_PATH=path.join(temp,'data.json');
const {server}=await import('../tools/preview.mjs');
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
const apple=process.env.CASHBOX_BROWSER==='webkit';
const screenshot=async(page,name)=>{
  if (!process.env.SCREEN_DIR) return;
  await page.screenshot({path:path.join(process.env.SCREEN_DIR,(apple?'ios-':'android-')+name+'.png')});
};
const id='ca836321-88f4-4b09-a217-26e3ca5b60df';
const errors=[];
let browser;
try {
  browser=apple?await webkit.launch():await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{});
  async function start(role,permission='default',installed=true,width=390) {
    const page=await browser.newPage({viewport:{width,height:width>500?900:844},isMobile:width<500,hasTouch:true,
      userAgent:width>500?'Desktop':apple?'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile':'Mozilla/5.0 (Linux; Android 14) Chrome/142 Mobile'});
    page.setDefaultTimeout(12000);
    page.on('pageerror',e=>{errors.push(String(e));console.error(e.message);});
    await page.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
    await page.addInitScript(({permission,installed,id})=>{
      const stub=(object,name,value)=>Object.defineProperty(object,name,{value,configurable:true});
      const state=window.sim={permission,answer:'granted',requests:0,calls:[],messages:[{id,createdAtMs:Date.now()-5000,text:'Primer aviso <b>para el equipo</b>'}]};
      stub(navigator,'standalone',installed);
      let opening=false;
      window.addEventListener('click',event=>{opening=event.isTrusted && !!event.target.closest('#gateAction');},true);
      window.addEventListener('click',()=>{opening=false;});
      stub(window,'Notification',{get permission(){return state.permission;},async requestPermission(){
        state.requests++;
        state.requestOnClick=opening;
        if (state.answer==='pending') return new Promise(resolve=>{state.complete=resolve;});
        return state.permission=state.answer;
      }});
      const status=new EventTarget();
      stub(navigator,'permissions',{query:async()=>status});
      state.change=value=>{state.permission=value;status.dispatchEvent(new Event('change'));};
      stub(window,'PushManager',function(){});
      const subscription={endpoint:'https://web.push.apple.com/local',toJSON(){return {endpoint:this.endpoint};},unsubscribe:async()=>{state.sub=null;return true;}};
      let ready;
      const worker=new EventTarget();
      worker.ready=new Promise(resolve=>{ready=resolve;});
      worker.register=async url=>{
        const registration={active:{scriptURL:new URL(url,location.href).href,state:'activated'},
          pushManager:{getSubscription:async()=>state.sub,subscribe:async()=>state.sub=subscription}};
        ready(registration);
        return registration;
      };
      stub(navigator,'serviceWorker',worker);
      const original=fetch.bind(window);
      window.fetch=async(url,options)=>{
        if (url==='/__preview__/api') {
          const {name,input}=JSON.parse(options.body);
          if (name==='driverAnnouncements') {
            state.calls.push(input);
            const reply=data=>new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
            if (input.action==='key') return reply({publicKey:'AQID'});
            if (input.action==='history') return reply({messages:state.messages});
            if (input.action==='publish') {
              const message={id:input.id,text:input.text,createdAtMs:Date.now()};
              state.messages.push(message);
              return reply({message,accepted:2,registered:2,total:3});
            }
            if (state.fail && input.action==='subscribe') throw Error('offline');
            if (state.pauseRegistration && input.action==='subscribe') await new Promise(resolve=>{state.resumeRegistration=resolve;});
            return reply({subscribed:input.action==='subscribe'});
          }
        }
        return original(url,options);
      };
    },{permission,installed,id});
    await page.goto(base+'/?demo='+role);
    return page;
  }
  const openSettings=page=>page.getByRole('button',{name:'Abrir configuración',exact:true}).tap();
  async function assertStaticStatus(page) {
    const gate=page.locator('#noticeGate');
    assert.ok(await gate.isVisible());
    assert.equal(await gate.getByRole('button').count(),0);
    assert.equal(await gate.getByRole('slider').count(),0);
    assert.equal(await gate.evaluate(el=>el.getAnimations({subtree:true}).length),0);
    assert.ok(await page.locator('#app').evaluate(el=>el.inert));
  }
  const driver=await start('chofer');
  const gate=driver.locator('#noticeGate');
  await gate.waitFor();
  await screenshot(driver,'gate');
  assert.equal(await driver.locator('#app').evaluate(el=>el.inert),true);
  await driver.keyboard.press('Escape');
  await driver.touchscreen.tap(10,10);
  assert.equal(await gate.getByRole('slider').count(),0);
  assert.equal(await gate.getByRole('button').count(),1);
  await driver.locator('#gateDetail').tap();
  assert.equal(await driver.evaluate(()=>sim.requests),0);
  assert.ok(await gate.isVisible());
  await driver.evaluate(()=>{sim.answer='denied';});
  await openSettings(driver);
  assert.equal(await driver.evaluate(()=>sim.requests),1);
  assert.equal(await driver.evaluate(()=>sim.requestOnClick),true);
  await driver.locator('#gateSteps').waitFor();
  assert.equal(await driver.locator('#gateSteps li').count(),3);
  assert.match(await driver.locator('#gateSteps').innerText(),apple?/Configuración/:/Información de la app/);
  assert.ok(await gate.isVisible());
  await screenshot(driver,'denied');
  await driver.getByRole('button',{name:'Verificar permiso'}).tap();
  assert.equal(await driver.evaluate(()=>sim.requests),1);
  assert.match(await driver.locator('#gateReturn').innerText(),/sigue bloqueado/);
  await driver.evaluate(()=>{sim.change('default');sim.answer='granted';});
  await openSettings(driver);
  await gate.waitFor({state:'hidden'});
  assert.equal(await driver.evaluate(()=>sim.calls.filter(c=>c.action==='subscribe').length),1);
  await driver.locator('#cbOpenService').waitFor();
  await screenshot(driver,'driver');
  await driver.locator('#cbOpenService').click();
  await driver.locator('#cbTripDialog[open]').waitFor();
  await driver.evaluate(()=>sim.change('denied'));
  await gate.waitFor();
  assert.ok(await driver.evaluate(()=>document.querySelector('#app').inert));
  await driver.locator('#gateSteps').waitFor();
  assert.equal(await driver.evaluate(()=>sim.requests),2);
  await driver.keyboard.press('Escape');
  assert.ok(await gate.isVisible());
  await driver.evaluate(()=>{sim.permission='granted';window.dispatchEvent(new Event('focus'));});
  await gate.waitFor({state:'hidden'});
  await driver.locator('#cbTripDismiss').click();
  await driver.locator('#driverNotices').click();
  await driver.locator('#chatMessages article').waitFor();
  assert.equal(await driver.locator('#chatForm').isVisible(),false);
  assert.equal(await driver.locator('#chatMessages article b').count(),0);
  await driver.locator('#chatClose').click();
  await driver.evaluate(id=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data:{type:'open-notice',messageId:id}})),id);
  await driver.locator('#noticeChat[open]').waitFor();
  await screenshot(driver,'history');
  await driver.locator('#chatClose').click();
  await driver.evaluate(()=>{sim.permission='denied';});
  await gate.waitFor({timeout:4000});
  await driver.close();
  console.log('Bloqueo, rechazo, alta, revocación, segunda activación y chat de lectura OK');
  const blocked=await start('chofer','denied',apple,360);
  await blocked.locator('#noticeGate').waitFor();
  await blocked.locator('#gateSteps').waitFor();
  assert.equal(await blocked.getByRole('button',{name:'Abrir configuración'}).count(),0);
  assert.match(await blocked.locator('#gateSteps').innerText(),apple?/Buscá EXPLORA/:/Controles del sitio/);
  assert.equal(await blocked.evaluate(()=>sim.requests),0);
  await screenshot(blocked,'settings');
  await blocked.evaluate(()=>{sim.permission='granted';window.dispatchEvent(new Event('pageshow'));});
  await blocked.locator('#noticeGate').waitFor({state:'hidden'});
  assert.equal(await blocked.evaluate(()=>sim.requests),0);
  await blocked.close();
  const pending=await start('chofer');
  await pending.locator('#noticeGate').waitFor();
  await pending.evaluate(()=>{sim.answer='pending';sim.pauseRegistration=true;});
  await openSettings(pending);
  await pending.getByText('Elegí «Permitir»',{exact:true}).waitFor();
  await assertStaticStatus(pending);
  assert.equal(await pending.evaluate(()=>sim.requests),1);
  await pending.evaluate(()=>sim.change('granted'));
  await pending.waitForFunction(()=>!!sim.resumeRegistration);
  await assertStaticStatus(pending);
  await pending.evaluate(()=>sim.resumeRegistration());
  await pending.locator('#noticeGate').waitFor({state:'hidden'});
  await pending.evaluate(()=>sim.complete('denied'));
  assert.equal(await pending.evaluate(()=>sim.calls.filter(c=>c.action==='subscribe').length),1);
  assert.equal(await pending.locator('#noticeGate').isVisible(),false);
  await pending.close();
  console.log('Un toque, estados sin animación, pasos directos tras bloqueo y regreso desde Ajustes OK');
  const retry=await start('chofer');
  await retry.locator('#noticeGate').waitFor();
  await retry.evaluate(()=>{sim.fail=true;});
  await openSettings(retry);
  await retry.getByRole('button',{name:'Reintentar',exact:true}).waitFor();
  await retry.evaluate(()=>{sim.fail=false;});
  await retry.getByRole('button',{name:'Reintentar',exact:true}).tap();
  await retry.locator('#noticeGate').waitFor({state:'hidden'});
  await retry.close();
  if (apple) {
    const safari=await start('chofer','default',false,320);
    await safari.locator('#noticeGate').waitFor();
    await safari.locator('#gateSteps').waitFor();
    assert.match(await safari.locator('#gateSteps').textContent(),/Agregar a inicio/);
    await assertStaticStatus(safari);
    assert.equal(await safari.evaluate(()=>sim.requests),0);
    await screenshot(safari,'install');
    await safari.close();
  }
  for (const width of [390,1366]) {
    const page=await start('admin','denied',true,width);
    await page.locator('#launchNotice').waitFor();
    assert.equal(await page.locator('#noticeGate').isVisible(),false);
    await screenshot(page,'admin'+width);
    await page.locator('#launchNotice').click();
    await page.locator('#chatMessages article').waitFor();
    assert.equal(await page.locator('#chatSend').isEnabled(),false);
    await page.locator('#chatText').fill('Mañana nos encontramos a las 7 en el aeropuerto.');
    await screenshot(page,'compose'+width);
    await page.locator('#chatSend').click();
    await page.getByText(/2 de 3 choferes/).waitFor();
    await screenshot(page,'sent'+width);
    assert.equal(await page.evaluate(()=>sim.calls.filter(c=>c.action==='publish').length),1);
    await page.close();
  }
  assert.deepEqual(errors,[]);
  console.log('Reintento y envío local como administrador en móvil y escritorio OK');
} finally {
  await browser?.close();
  server.close();
  fs.rmSync(temp,{recursive:true,force:true});
}
