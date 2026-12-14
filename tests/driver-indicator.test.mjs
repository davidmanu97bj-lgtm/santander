import test from 'node:test';
import assert from 'node:assert/strict';
import {driverIndicator,compactIndicator,openCosts,trackOpenCosts} from '../cashbox-efficiency.js';
import {projectedCashbox} from '../driver-cashbox-offline.js';
import {vehicleEditor} from '../vehicle-editor.js';
import {createRentalPractice} from '../driver-rental-practice.js';

test('El indicador del chofer es el de administración, con gastos pendientes de esta caja únicamente',()=>{
  const box={cycleId:'a',revenue:100000,expenses:25000,net:75000,toDavid:37500,serviceCount:1,
    fuelCents:1500000,washCents:0};
  const queue=['lavadero','otro','combustible'].map(category=>({op:{cycleId:'a',action:'expense',category,amount:3000}}));
  queue[2].op.cycleId='anterior';
  const projected=projectedCashbox(box,queue);
  assert.equal(driverIndicator(projected),compactIndicator(82));
  assert.match(driverIndicator(projected),/<\/svg>82%/);
  assert.match(driverIndicator({...box,revenue:10000}),/<\/svg>-50%/);
  assert.match(driverIndicator({...box,revenue:15000}),/<\/svg>0%/);
  assert.match(driverIndicator({...box,washCents:undefined}),/no disponible[^]*<\/svg>—/);
  assert.doesNotMatch(driverIndicator(projected),/Otro|Último cierre|Otros del mes|button/);
});

test('Un cierre completo limpia el porcentaje incluso al reabrir la práctica local',async()=>{
  const saved=new Map(),storage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
  const {call}=createRentalPractice({storage});
  let box=await call({action:'get'});
  const post=async command=>{
    box=await call({...command,cycleId:box.cycleId,revision:box.revision,operationId:crypto.randomUUID()});
  };
  const trip={action:'service',amount:100000,billingMode:'rental',billingModeVersion:1,earnedDay:'2026-12-14'};
  await post(trip);
  await post({action:'expense',amount:15000,category:'combustible'});
  await post({action:'expense',amount:3000,category:'lavadero'});
  await post({action:'expense',amount:2000,category:'otro'});
  assert.equal(driverIndicator(box),compactIndicator(82));
  assert.equal(box.toDavid,40000);
  await post({action:'remit',transferCents:4000000,depositCents:0,transferFile:{size:20}});
  assert.match(driverIndicator(box),/Sin ingresos[^]*<\/svg>—/);
  assert.equal(driverIndicator(await createRentalPractice({storage}).call({action:'get'})),compactIndicator(null));
  await post(trip);
  assert.equal(driverIndicator(box),compactIndicator(100));
});

test('Alta y edición separan año, patente y tono manual del nombre del modelo',t=>{
  const fields=new Map();
  const field=k=>{
    if(!fields.has(k))fields.set(k,{options:[{}],add(item){this.options.push(item);},style:{},value:'',
      classList:{add(){}},setAttribute(){},querySelector(){return null;}});
    return fields.get(k);
  };
  const globals={Option:class{constructor(text,value){Object.assign(this,{text,value});}},
    matchMedia:()=>({matches:true}),requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}};
  for(const [key,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key];});
  }
  const editor=vehicleEditor({querySelector:s=>field(s.split('"')[1])});
  editor.reset();
  assert.equal(editor.read(),null);
  const enter=(k,v)=>{const el=field(k);el.value=v;(el.onchange||el.oninput)();};
  enter('model','cronos');
  enter('plate','Aa 123 bb');
  enter('year','2025');
  enter('paint','custom');
  assert.equal(field('custom').hidden,false);
  enter('custom','#933ab8');
  assert.deepEqual(editor.read().car,{plate:'AA123BB',model:'cronos',color:'#933ab8',year:2025});
  enter('model','spin-lt');
  assert.equal(editor.read().car.color,'#933ab8');
  enter('year','20');
  assert.throws(()=>editor.read(),/año/);
  editor.reset({id:'demo',vehicleModelKey:'cruze-lt',vehicleYear:2019,patente:'ABC123',vehicleColor:'gris'});
  assert.equal(field('model').value,'cruze-ltz');
  assert.equal(field('year').value,2019);
  assert.equal(editor.read('demo'),null);
  enter('year','');
  assert.equal(editor.read('demo').car.year,null);
  editor.dispose();
});

test('Una caja iniciada en otro equipo recupera importes de todas las páginas de su ciclo',async()=>{
  const requests=[];
  const call=async input=>{
    requests.push(input);
    if(input.cursor)return {cycleId:'actual',items:[
      {kind:'expense',category:'combustible',amount:-15.22},
      {kind:'expense',category:'otro',amount:-9}
    ]};
    return {cycleId:'actual',nextCursor:'segunda',items:[
      {kind:'income',amount:100},{kind:'expense',category:'lavadero',amount:-2.78}
    ]};
  };
  const totals=await openCosts(call,'actual',2700,()=>true);
  assert.deepEqual(totals,{fuelCents:1522,washCents:278});
  assert.equal(driverIndicator({...totals,revenue:100}),compactIndicator(82));
  assert.deepEqual(requests,[{action:'history'},{action:'history',cursor:'segunda'}]);
  assert.equal(await openCosts(call,'distinto',2700,()=>true),null);
  assert.equal(await openCosts(call,'actual',500,()=>true),null);
  assert.equal(await openCosts(call,'actual',2700,()=>false),null);
});

test('No se consulta al equipo ni se repite una consulta con el mismo gasto, y se descartan respuestas tardías',async()=>{
  const state={snapshot:{cycleId:'a',expenses:20,revenue:100},connected:true,queued:[]};
  const requests=[];
  const ready=Promise.withResolvers();
  const load=trackOpenCosts({uid:'test',active:()=>true,online:()=>true,refresh:ready.resolve,
    call:input=>new Promise(resolve=>requests.push({input,resolve}))});
  load.resolve(state);
  load.resolve(state);
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].input,{action:'history'});
  const items=[{kind:'expense',category:'lavadero',amount:-20}];
  requests[0].resolve({cycleId:'a',items});
  await ready.promise;
  state.snapshot.revenue=200;
  assert.equal(driverIndicator(load.resolve(state)),compactIndicator(90));
  assert.equal(requests.length,1);
  state.snapshot.expenses=40;
  load.resolve(state);
  state.snapshot={cycleId:'b',expenses:0,revenue:0};
  load.resolve(state);
  requests[1].resolve({cycleId:'a',items:[...items,...items]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(driverIndicator(load.resolve(state)),compactIndicator(null));
  assert.equal(requests.length,2);
  load.dispose();
});
