'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {initial,settings,calendar,choose,usable,manualText,localText}=require('../notice-policy');
const {notices}=require('../driver-notices');
const {writeNotice,acceptable,requestBody}=require('../notice-writer');
const {MemoryStore}=require('../../tools/preview/memory-store.mjs');
const at=d=>Date.parse(d+'T15:00:00Z');
const driver={uid:'driver',authUid:'driver',displayName:'valeria Gómez'};
const box={driverUid:driver.uid,driverProfileId:'d',cycleId:'cycle',revenueCents:9500000,expensesCents:0,revision:5,serviceCount:5};
const full={seguro_auto:1,licencia:1,patente:1,canon:1};
function make(extra={}){
  const db=new MemoryStore({'choferes/d':driver,'choferes/n':{uid:'second',nombre:'Javier'},
    'choferes/retired':{active:false,nombre:'Old'},'choferes/owner':{role:'admin',nombre:'Admin'},
    'driver_cashboxes/driver':box,...extra});
  const invoke=(uid,data,props={})=>notices({db,request:{auth:{uid},data},now:at('2026-12-02'),
    assertAdmin:async r=>{if(r.auth.uid!=='owner')throw Error('No autorizado');return uid;},
    isEligibleDriver:(id,p)=>p.active!==false&&p.role!=='admin',...props});
  const admin=(data,p)=>invoke('owner',data,p);
  const inbox=(props)=>invoke('driver',{action:'inbox'},props);
  const enable=()=>admin({action:'save',config:{...initial,live:true},version:0,confirmLive:true});
  return {db,admin,inbox,enable,invoke};
}
test('la IA ve el resultado y la cobertura, sin el nombre, los movimientos ni cifras',async()=>{
  const {db,admin}=make();
  const req={action:'preview',driver:'d',kind:'auto'};
  const contexts=[];
  const writer=async props=>{
    const input=JSON.parse(requestBody(props.event,props.config.tone,props.history).input);
    assert.doesNotMatch(JSON.stringify(input),/Valeria|driver|Gómez|\d|%|\$/);
    contexts.push(input.resumenInterno);
    return writeNotice(props);
  };
  const a=await admin(req,{writer});
  assert.equal(a.item.kind,'ready');
  assert.match(a.explanation,/ya alcanza/);
  db.data.set('driver_cashboxes/driver',{...box,expensesCents:3500000,driverExpensesCents:3500000,remittedCents:2000000});
  const b=await admin(req,{writer});
  assert.equal(b.item.kind,'pending');
  assert.doesNotMatch(b.item.body,/ya te alcanza/);
  assert.match(contexts[0].disponible,/Alcanza/);
  assert.match(contexts[1].disponible,/no se recomienda/);
  assert.equal(db.data.has('explora_notice_boxes/driver'),false);
});

test('ningún día dispara un cierre ni un recordatorio por calendario semanal',async()=>{
  const old={...initial,live:true,closing:true,efficiency:true,collection:true,maxDaily:3,
    charges:initial.charges.map(c=>({...c,enabled:true}))};
  const {admin,db,inbox}=make({'explora_notice_settings/current':{config:old,version:1}});
  db.data.set('driver_cashboxes/driver',{...box,expenseMonth:'2026-12',monthlyExpenses:full});
  for(const date of ['2026-12-04','2026-12-05','2026-12-06','2026-12-07','2026-12-08','2026-12-09','2026-12-10']){
    assert.equal((await inbox({now:at(date)})).currentId,'');
  }
  await assert.rejects(admin({action:'preview',driver:'d',kind:'close'}),/Revisá/);
  const panel=await admin({action:'panel'});
  assert.equal(panel.config.live,true);assert.ok(!panel.config.closing);
  assert.equal(panel.config.charges[0].amount,old.charges[0].amount);
  assert.equal(acceptable('{nombre}, registrá el cobro apenas te paga el pasajero y cerrá caja hoy.',{kind:'payment'},[]),false);
});

test('sin aceptar se puede releer pero el aviso ya visto no interrumpe otra vez',async()=>{
  const {enable,inbox,invoke}=make();await enable();
  const item=(await inbox()).items[0];assert.equal(item.seenAt,0);
  await assert.rejects(invoke('second',{action:'seen',id:item.id}),/No se encontró/);
  await invoke('driver',{action:'seen',id:item.id});
  const again=(await inbox()).items[0];
  assert.ok(again.seenAt);assert.equal(again.acceptedAt,0);
  await invoke('driver',{action:'accept',id:item.id});
  assert.equal((await inbox()).currentId,'');
});

test('una pausa real de 48 horas se aplica entre gastos, salvo canon al límite o mensajes del dueño',()=>{
  const createdAt=at('2026-12-22'),history=[{id:'ready-seguro_auto-2026-12',kind:'ready',createdAt,acceptedAt:createdAt}];
  const args={name:'Vale',config:initial,history,box};
  assert.equal(choose({...args,now:createdAt+48*3600000-1}),null);
  assert.equal(choose({...args,now:createdAt+48*3600000}).charge,'canon');
  const manual=[{id:'manual-x',start:'2026-12-22',end:'2026-12-23',body:'Un mensaje'}];
  assert.equal(choose({...args,now:createdAt+60000,manual}).kind,'manual');
  const last=at('2026-12-31'),recent=[{...history[0],createdAt:last-1000}];
  assert.equal(choose({...args,now:last,history:recent}).kind,'limit');
  assert.equal(choose({...args,now:last,history:recent,paid:{canon:1}}),null);
  assert.equal(choose({...args,now:last,history:[{id:'limit-2026-12',kind:'limit',createdAt:last,acceptedAt:last}]}),null);
});

test('rendimiento bajo se avisa una vez por caja y con siete días de intervalo',()=>{
  const args={config:initial,paid:full,name:'Vale',box:{...box,expensesCents:6000000},
    expenses:[{cycleId:'cycle',action:'expense',category:'combustible',amountCents:6000000}]};
  const now=at('2026-12-04'),e=choose({...args,now});
  assert.equal(e.kind,'review');
  const history=[{...e,createdAt:now,acceptedAt:now}];
  assert.equal(choose({...args,history,now:at('2026-12-18')}),null);
  const other={...args,box:{...args.box,cycleId:'fresh'},expenses:[{...args.expenses[0],cycleId:'fresh'}]};
  assert.equal(choose({...other,history,now:at('2026-12-10')}),null);
  assert.equal(choose({...other,history,now:at('2026-12-11')}).kind,'review');
});

test('solo se recuerda cuándo registrar si hay varios servicios juntos, sin insistir ni acusar',()=>{
  const run=(now,minutes,history=[])=>choose({name:'Vale',config:initial,box,paid:full,now,history,
    expenses:minutes.map(m=>({action:'service',cycleId:'cycle',createdAtMs:now-m*60000}))});
  const now=at('2026-12-16');
  for(const list of [[1,3],[2,10,19],[1,1,1],[1500,1503,1506]])assert.equal(run(now,list),null);
  const payment=run(now,[2,5,10]);assert.equal(payment.kind,'payment');
  const history=[{...payment,createdAt:now,acceptedAt:now}];
  assert.equal(run(at('2026-12-29'),[1,4,8],history),null);
  assert.equal(run(at('2026-12-30'),[1,4,8],history).kind,'payment');
});

test('la bandeja decide por los movimientos confirmados y deja de avisar al cambiar el ciclo',async()=>{
  const now=at('2026-12-18'),uid=driver.uid;
  const active={...box,expenseMonth:'2026-12',monthlyExpenses:full};
  const operations=Object.fromEntries([2,4,6].map(m=>['driver_cashbox_operations/s'+m,
    {driverUid:uid,action:'service',cycleId:active.cycleId,createdAtMs:now-60000*m}]));
  const {enable,inbox,db}=make({'driver_cashboxes/driver':active,...operations});
  await enable();
  const message=await inbox({now});
  assert.equal(message.items[0].kind,'payment');
  assert.equal((await inbox({now})).currentId,message.currentId);
  db.data.set('driver_cashboxes/driver',{...active,cycleId:'new',revision:0,serviceCount:0,revenueCents:0});
  assert.equal((await inbox({now})).currentId,'');
});

test('si viene bajo y solo quedaba un gasto sin cobertura se prioriza revisar sin acusar',()=>{
  const args={now:at('2026-12-03'),config:initial,box:{...box,expensesCents:6000000},name:'Vale',
    expenses:[{action:'expense',cycleId:box.cycleId,amountCents:6000000,category:'combustible'}]};
  assert.equal(choose(args).kind,'review');
  assert.equal(choose({...args,expenses:[]}).kind,'pending');
  assert.equal(choose({...args,paid:full,expenses:[]}),null);
});

test('cada recomendación con cobertura mantiene el dato esencial y cambia su redacción',async()=>{
  const event={kind:'ready',charge:'seguro_auto',net:'positive',covered:true};
  const history=[];
  const seen=new Set();
  for(let n=0;n<4;n++){
    const {motivo}=JSON.parse(requestBody(event,'cercano',history).input);
    const phrase=motivo.match(/«(.+?)»/)[1];
    const template='{nombre}, '+phrase+' el seguro del auto. Si podés, aprovechá.';
    assert.equal(acceptable(template,event,history),true);
    assert.equal(acceptable(template,{...event,kind:'pending'},[]),false);
    seen.add(phrase);history.unshift({kind:'ready',template});
  }
  assert.equal(seen.size,4);
  const request=async()=>({ok:true,json:async()=>({status:'completed',output:[{type:'message',
    content:[{type:'output_text',text:'{nombre}, cuando puedas pagá el seguro del auto.'}]}]})});
  const result=await writeNotice({event,config:initial,key:'test',request});
  assert.equal(result.reason,'coverage');
  assert.match(result.template,/ya te alcanza/i);
});

test('días de Argentina, mes corto, año bisiesto y día final sin fechas fijas',()=>{
  assert.equal(calendar(Date.parse('2028-03-01T02:59:59Z')).date,'2028-02-29');
  assert.equal(calendar(Date.parse('2028-03-01T03:00:00Z')).last,false);
  for(const date of ['2027-02-28','2028-02-29','2026-04-30','2026-12-31']){
    assert.equal(choose({now:at(date),config:initial,name:'Vale'}).kind,'limit');
    assert.notEqual(choose({now:at(date)-86400000,config:initial,name:'Vale'})?.kind,'limit');
    assert.equal(choose({now:at(date),config:initial,paid:full,name:'Vale'}),null);
  }
});
test('pendientes y disponible neto del chofer. Un mismo saldo no cubre varios conceptos',()=>{
  const run=(date,paid={},options={})=>choose({now:at(date),config:initial,name:'V',paid,box,...options});
  assert.equal(usable({...box,expensesCents:1500000,driverExpensesCents:1000000,remittedCents:2500000}),5500000);
  assert.equal(usable({...box,driverRevenueCents:0}),box.revenueCents);
  assert.equal(run('2026-12-02',{}, {box:{...box,driverRevenueCents:0}}).kind,'ready');
  assert.equal(run('2026-12-01'),null);
  assert.equal(run('2026-12-02').kind,'ready');
  assert.equal(run('2026-12-02',{}, {box:{...box,revenueCents:4500000}}).kind,'pending');
  assert.equal(run('2026-12-08',{seguro_auto:1}).charge,'licencia');
  assert.equal(run('2026-12-15',{seguro_auto:1,licencia:1}).charge,'patente');
  assert.equal(run('2026-12-24',{...full,canon:0}).charge,'canon');
  const next=run('2026-12-08',{}, {history:[{id:'ready-seguro_auto-2026-12',acceptedAt:1}]});
  assert.equal(next.charge,'licencia');assert.equal(next.kind,'pending');
  assert.equal(run('2026-12-04').kind,'ready');
  assert.equal(run('2026-12-04',full,{box:{}}),null);
  assert.equal(run('2026-12-07',full),null);
  assert.equal(settings({...initial,threshold:101}),null);
});
test('un recordatorio anterior sin aceptar no tapa gastos nuevos ni usa dos veces el saldo',()=>{
  const args={config:initial,box,name:'Vale',history:[{id:'ready-seguro_auto-2026-12',date:'2026-12-02',acceptedAt:0}]};
  const license=choose({...args,now:at('2026-12-08')});
  assert.equal(license.charge,'licencia');
  assert.equal(license.kind,'pending');
  assert.equal(choose({...args,now:at('2026-12-09')}).charge,'licencia');
  assert.equal(choose({...args,now:at('2026-12-24')}).charge,'canon');
});
test('se revisa solo el ciclo vigente con tres viajes y gastos comprobados',()=>{
  const args={now:at('2026-12-02'),config:initial,paid:full,name:'Vale',box:{...box,expensesCents:6000000}};
  const item={cycleId:'cycle',action:'expense',category:'combustible',amountCents:6000000};
  assert.equal(choose({...args,expenses:[item]}).kind,'review');
  assert.equal(choose({...args,expenses:[item],box:{...args.box,serviceCount:2}}),null);
  for(const change of [{category:'patente'},{cycleId:'old'},{amountCents:5000000}]){
    assert.equal(choose({...args,expenses:[{...item,...change}]}),null);
  }
});
test('vista previa predeterminada, acceso de administrador y protección de datos',async()=>{
  const {db,admin,inbox,invoke}=make();
  assert.deepEqual(await inbox(),{live:false,items:[]});
  for(const action of ['panel','save','publish','preview','withdraw'])await assert.rejects(invoke('driver',{action}),/No autorizado/);
  const panel=await admin({action:'panel'});
  assert.equal(panel.drivers.length,2);
  assert.equal(panel.config.live,false);
  assert.equal(panel.drivers.find(d=>d.id==='d').next,'Seguro del auto');
  const sample=await admin({action:'preview',driver:'d',kind:'auto'});
  assert.match(sample.item.body,/Valeria/);
  assert.doesNotMatch(sample.item.body,/[%$\d]/);
  assert.equal(db.data.has('explora_notice_boxes/driver'),false);
  await assert.rejects(admin({action:'publish',target:'all',body:'Hola',version:0}),/vista previa/);
  await assert.rejects(admin({action:'save',config:{...initial,live:true},version:0}),/datos/);
});
test('evita duplicados, respeta la aceptación y descarta avisos de gastos pagados',async()=>{
  const {admin,db,invoke,enable,inbox}=make();
  await enable();
  const [a,b]=await Promise.all([inbox(),inbox()]);
  const current=(a.items[0]||b.items[0]);
  assert.ok(current.body.includes('Valeria'));
  assert.ok(!JSON.stringify(current).includes('9500000'));
  assert.equal((await inbox()).items.length,1);
  await assert.rejects(invoke('second',{action:'accept',id:current.id}),/No se encontró/);
  await invoke('driver',{action:'accept',id:current.id});
  assert.equal((await inbox()).currentId,'');
  assert.ok((await admin({action:'panel'})).drivers.find(d=>d.id==='d').items[0].acceptedAt);
  const next=await inbox({now:at('2027-01-02')});assert.ok(next.currentId);
  db.data.set('driver_cashboxes/driver',{...box,expenseMonth:'2027-01',monthlyExpenses:{seguro_auto:100}});
  assert.equal((await inbox({now:at('2027-01-02')})).currentId,'');
});
test('una caja modificada durante la generación nunca muestra la recomendación anterior',async()=>{
  const {enable,inbox,db}=make();await enable();
  const reply=await inbox({writer:async props=>{
    db.data.set('driver_cashboxes/driver',{...box,revision:6,revenueCents:0});
    return writeNotice(props);
  }});
  assert.ok(reply.retry);assert.deepEqual(reply.items,[]);
  assert.equal((await inbox()).items[0].kind,'pending');
});
test('mensajes manuales personalizados, alcance, vigencia, control de versión y retiro',async()=>{
  const {enable,admin,inbox,invoke}=make();await enable();
  assert.equal(manualText('Monto $100'), '');assert.equal(manualText('caja al 25%'),'');
  const m={action:'publish',version:1,body:'Hoy revisá la caja, {nombre}.',target:'d',start:'2026-12-02',end:'2026-12-02'};
  const saved=await admin(m);
  assert.equal((await inbox()).items[0].body,'Hoy revisá la caja, Valeria.');
  assert.notEqual((await invoke('second',{action:'inbox'})).items[0].kind,'manual');
  await assert.rejects(admin(m),/cambió/);
  await admin({action:'withdraw',version:saved.version,id:saved.manual[0].id});
  assert.deepEqual((await inbox()).items,[]); // Withdrawal cannot trigger another pop-up immediately.
});
test('la IA recibe solo la situación y se descartan montos, textos repetidos o instrucciones de registrar al subir',async()=>{
  const e={kind:'payment',title:'Registrar el cobro'};
  const text='{nombre}, registrá el cobro apenas te paga el pasajero así no se te junta.';
  const payload=requestBody({...e,uid:driver.uid,amount:123456,name:'Valeria'},'cercano',[{kind:'manual',body:'Privado',template:'Privado'}]);
  assert.doesNotMatch(JSON.stringify(payload),/Valeria|123456|Privado/);
  for(const bad of [text+' $50',text+' 5%',text+' al subir',text.replace('{nombre}','Javi')])assert.equal(acceptable(bad,e,[]),false);
  assert.equal(acceptable(text,e,[{template:text}]),false);
  const model=async()=>({ok:true,json:async()=>({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]})});
  const args={event:e,config:initial,key:'test'};
  assert.equal((await writeNotice({...args,request:model})).source,'ai');
  const quota=await writeNotice({...args,request:async()=>({ok:false,json:async()=>({error:{code:'credit_balance_exhausted'}})})});
  assert.equal(quota.reason,'quota');
  assert.notEqual(localText(e,[{kind:'payment',charge:'',template:quota.template}]),quota.template);
});

test('un seguro de 50 mil se cubre con 50 mil netos, aunque la liquidación sea de 25 mil',async()=>{
  const {db,admin,inbox,invoke,enable}=make();
  await enable();
  const live={...box,revenueCents:8000000,expensesCents:3000000,driverExpensesCents:500000,driverShare:25000,toDavid:25000};
  db.data.set('driver_cashboxes/driver',live);
  const status=async()=> (await admin({action:'coverage'})).rows.find(x=>x.id==='d').result;
  assert.equal(usable(live),5000000);
  assert.equal((await status()).seguro_auto,'covered');
  assert.equal((await status()).licencia,'pending');
  assert.equal((await inbox()).items[0].kind,'ready');
  assert.equal(usable({...live,expensesCents:9500000}),0);
  for(const adjust of [{expensesCents:3000001},{remittedCents:1}]){
    db.data.set('driver_cashboxes/driver',{...live,...adjust});
    assert.equal((await status()).seguro_auto,'pending');
    assert.notEqual((await inbox()).items[0]?.kind,'ready');
  }
  db.data.set('driver_cashboxes/driver',{...live,expenseMonth:'2026-12',monthlyExpenses:{seguro_auto:50000}});
  assert.equal((await status()).seguro_auto,'paid');
  for(const action of ['coverage','question'])await assert.rejects(invoke('driver',{action}),/No autorizado/);
});
test('el asistente clasifica palabras generales, no comunica identidad, importes ni texto libre',async()=>{
  const {interpret}=require('../admin-question');
  const mock=async(_,request)=>{
    assert.equal(JSON.parse(request.body).input,'cuanto me falta recibir');
    assert.equal(JSON.parse(request.body).store,false);
    return {ok:true,json:async()=>({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'balance'}]}]})};
  };
  const result=await interpret(['cuanto','me','falta','recibir','Valeria','12345','<texto>'],'test',mock);
  assert.equal(result.intent,'balance');
  assert.equal((await interpret(['cierre'],'test',async()=>{throw Error('offline')})).intent,null);
  assert.equal((await interpret(['Valeria','123'],'test',mock)).intent,null);
});
