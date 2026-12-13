import assert from 'node:assert/strict';
import test from 'node:test';
import {createRentalPractice} from '../driver-rental-practice.js';
import {createCashboxSession,driverServiceFields} from '../driver-cashbox-ui.js';

function setup() {
  const saved=new Map([['other-account','untouched']]);
  const storage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
  let time=Date.parse('2026-12-31T20:00:00-03:00');
  const open=profile=>createRentalPractice({profile,storage,now:()=>time});
  return {saved,open,practice:open(),setTime:iso=>{time=Date.parse(iso);}};
}
const get={action:'get'};
const history={action:'history'};
const file={size:200,name:'private.jpg',content:'private-bytes'};
const command=({cycleId,revision},operationId,fields)=>({cycleId,revision,operationId,...fields});
const uber={source:'custom',id:'uber',label:'Uber'};

test('David tiene una caja local nueva, separada de la prueba general y sin facturas ni avisos',async()=>{
  const {practice,open,saved}=setup();
  const general=await seedBox(practice.call);
  const david=open('david');
  assert.equal(david.name,'David');
  assert.match(david.uid,/^practice:/);
  assert.notEqual(david.uid,practice.uid);
  assert.equal(open('otro').uid,practice.uid);
  const box=await david.call(get);
  assert.equal(box.billingMode,'rental');
  assert.equal(box.revenue,0);
  assert.notEqual(box.cycleId,general.cycleId);
  assert.deepEqual((await david.call(history)).items,[]);
  const trip=command(box,'example-0',{action:'service',...driverServiceFields(box,40000,null,null,null,uber)});
  await assert.rejects(david.call({...trip,invoiceRequest:{requested:true}}),{code:'invalid-argument'});
  for (const action of ['invoice','notify']) {
    await assert.rejects(david.call({...trip,action,internalDestination:null}),{code:'invalid-argument'});
  }
  const updated=await david.call(trip);
  assert.equal(updated.toDavid,20000);
  assert.deepEqual(await open().call(get),general);
  practice.reset();
  const reopened=open('david');
  assert.equal(reopened.uid,david.uid);
  assert.deepEqual(await reopened.call(get),updated);
  assert.equal((await reopened.call(history)).items[0].destination,'Uber');
  const freshGeneral=open();
  david.reset();
  await assert.rejects(reopened.call(get),{code:'aborted'});
  const freshDavid=open('david');
  assert.notEqual(freshDavid.uid,david.uid);
  assert.equal((await freshDavid.call(get)).revenue,0);
  assert.deepEqual((await freshDavid.call(history)).items,[]);
  assert.equal(open().uid,freshGeneral.uid);
  assert.equal(saved.get('other-account'),'untouched');
});

async function seedBox(call) {
  let box=await call(get);
  const examples=[[150000],[50000,'combustible'],[110000],[90000],[150000],[50000,'seguro_auto']];
  for (const [index,[amount,category]] of examples.entries()) {
    const fields=category ? {action:'expense',category,expenseMonth:box.expenseMonth} :
      {action:'service',billingMode:'rental',billingModeVersion:1,earnedDay:'2026-12-31',internalDestination:uber};
    box=await call(command(box,'example-'+index,{amount,...fields}));
  }
  return box;
}

test('solo se retiran los seis ejemplos intactos y se conserva la identidad de los borradores sin conexión',async()=>{
  const {practice,open,saved}=setup();
  const prior=await seedBox(practice.call);
  // Identical example IDs with actual operation receipts must not be cleared.
  assert.deepEqual(await open().call(get),prior);
  const key='explora:practice:rental:v1';
  const data=JSON.parse(saved.get(key));
  data.operations={};
  saved.set(key,JSON.stringify(data));
  const migrated=open();
  assert.equal(migrated.uid,practice.uid);
  const box=await migrated.call(get);
  assert.equal(box.cycleId,prior.cycleId);
  assert.ok(box.sequence>prior.sequence);
  assert.deepEqual([box.revenue,box.expenses,box.toDavid,box.serviceCount],[0,0,0,0]);
  assert.deepEqual(box.monthlyExpenses,{});
  assert.deepEqual((await migrated.call(history)).items,[]);
  assert.deepEqual(await open().call(get),box);
  const pending=command(prior,'pendiente',{action:'service',amount:30000,billingMode:'rental',
    billingModeVersion:1,earnedDay:'2026-12-31',internalDestination:uber});
  assert.equal((await migrated.call(pending)).revenue,30000);
});

test('la caja de prueba usa el formulario de alquiler real y aísla sus cambios por navegador y sesión',async()=>{
  const {practice,open,saved}=setup();
  const {uid,name,call,reset}=practice;
  assert.equal(name,'Prueba');
  assert.match(uid,/^practice:/);
  const box=await call(get);
  assert.deepEqual([box.revenue,box.expenses,box.net,box.toDavid,box.serviceCount],[0,0,0,0,0]);
  assert.equal(box.billingMode,'rental');
  assert.deepEqual(box.monthlyExpenses,{});
  assert.deepEqual((await call(history)).items,[]);
  let id=0;
  const local={version:0,entries:[],snapshot:null};
  const session=createCashboxSession({...practice,newId:()=>String(++id),store:{
    read:async()=>null,update:async fn=>{
      if (fn && fn(local)!==false) local.version++;
      return structuredClone(local);
    }
  }});
  await session.load();
  const fields=driverServiceFields(session.state.snapshot,10000.01,null,null,null,uber);
  await session.submit('service',fields);
  await session.outbox.flush();
  assert.equal(session.state.snapshot.toDavid,5000.01);
  assert.equal(session.state.queued.length,0);
  session.outbox.dispose();
  const reopened=open();
  assert.equal(reopened.uid,uid);
  assert.equal((await reopened.call(get)).revenue,10000.01);
  assert.equal((await setup().practice.call(get)).revenue,0);
  const trip=command(box,'1',{action:'service',...fields});
  assert.equal((await call(trip)).revenue,10000.01);
  await assert.rejects(call({...trip,amount:300}),{code:'already-exists'});
  await assert.rejects(call({...trip,operationId:'2',origin:{label:'Airport'}}),{code:'invalid-argument'});
  reset();
  await assert.rejects(reopened.call(trip),{code:'aborted'});
  const fresh=open();
  assert.notEqual(fresh.uid,uid);
  assert.equal((await fresh.call(get)).revenue,0);
  assert.deepEqual((await fresh.call(history)).items,[]);
  assert.equal(saved.get('other-account'),'untouched');
});

test('los destinos internos de alquiler aparecen en movimientos y se eliminan de la prueba al cerrar',async()=>{
  const {practice:{call},open,saved}=setup();
  const box=await call(get);
  const fields={action:'service',amount:25000,billingMode:'rental',billingModeVersion:1,earnedDay:'2026-12-31'};
  const hotel={source:'google',id:'id-del-hotel',label:'Hotel de ejemplo, Puerto Iguazú',country:'AR'};
  const airport={source:'catalog',id:'place-0'};
  const trip=(key,internalDestination)=>command(box,key,{...fields,internalDestination});
  const first=trip('primero',hotel);
  const after=await call(first);
  assert.deepEqual(await open().call(first),after);
  await assert.rejects(call({...first,internalDestination:uber}),{code:'already-exists'});
  await assert.rejects(call(trip('invalido',{...uber,id:'otro'})),{code:'invalid-argument'});
  assert.deepEqual(await call(trip('primero',{...hotel,coordinates:[1,2]})),after);
  assert.doesNotMatch([...saved.values()].join(''),/coordinates/);
  await call(trip('segundo',airport));
  const next=await call(trip('tercero',uber));
  assert.equal(next.revenue,box.revenue+75000);
  assert.equal(next.toDavid,box.toDavid+37500);
  const items=(await open().call(history)).items.slice(0,3);
  assert.deepEqual(items.map(item=>item.description),['Uber','Aeropuerto Internacional de Puerto Iguazú · Iguazú',hotel.label]);
  for(const item of items){
    assert.equal(item.destination,item.description);
    assert.equal(item.amount,25000);
    assert.equal(item.kind,'income');
  }
  assert.deepEqual(items.map(item=>item.destinationCountry),[undefined,'AR','AR']);
  const close=command(next,'cierre',{action:'remit',depositCents:next.toDavid*100,depositFile:file,transferCents:0});
  const closed=await call(close);
  assert.deepEqual((await call(history)).items,[]);
  assert.doesNotMatch([...saved.values()].join(''),/Hotel de ejemplo|id-del-hotel|Uber|Aeropuerto Internacional/);
  assert.deepEqual(await call(first),closed);
});

test('un comprobante por medio, cierre al completar el saldo y reintento sin duplicar ni guardar archivos',async()=>{
  const {practice:{call},saved}=setup();
  const initial=await seedBox(call);
  const split=command(initial,'pago',{action:'remit',depositCents:5000000,transferCents:15000000,transferFile:file});
  await assert.rejects(call(split),{code:'invalid-argument'});
  await assert.rejects(call({...split,depositCents:0}),{code:'failed-precondition'});
  const last={...split,depositFile:{size:400}};
  await assert.rejects(call({...last,depositCents:4999999}),{code:'failed-precondition'});
  await assert.rejects(call({...last,depositCents:5000001}),{code:'failed-precondition'});
  await assert.rejects(call({...last,depositCents:0,transferCents:20000000}),{code:'invalid-argument'});
  assert.deepEqual(await call(get),initial);
  const next=await call(last);
  assert.notEqual(next.cycleId,initial.cycleId);
  assert.deepEqual([next.revision,next.revenue,next.expenses,next.remitted,next.serviceCount],[0,0,0,0,0]);
  assert.deepEqual(next.monthlyExpenses,{seguro_auto:50000});
  assert.deepEqual((await call(history)).items,[]);
  assert.deepEqual(await call(last),next);
  assert.doesNotMatch([...saved.values()].join(''),/private|[a-z]File/);
  assert.ok(next.sequence>initial.sequence);
});

test('el saldo completo cierra la caja en un envío por depósito, transferencia o ambos',async()=>{
  for (const depositCents of [20000000,0,13000000]) {
    const {practice:{call}}=setup();
    const box=await seedBox(call);
    const transferCents=20000000-depositCents;
    const next=await call(command(box,'total',{action:'remit',depositCents,transferCents,
      depositFile:depositCents?file:null,transferFile:transferCents?{size:400}:null}));
    assert.notEqual(next.cycleId,box.cycleId);
    assert.equal(next.toDavid,0);
  }
});

test('movimientos pagina sin repetir filas y descarta el cursor anterior al cierre',async()=>{
  const {practice:{call}}=setup();
  let box=await seedBox(call);
  for (let i=0;i<20;i++) {
    box=await call(command(box,'lavado-'+i,{action:'expense',category:'lavadero',amount:1000}));
  }
  const first=await call(history);
  const more={action:'history',cursor:first.nextCursor};
  const second=await call(more);
  assert.equal(first.items.length,25);
  assert.equal(new Set([...first.items,...second.items].map(item=>item.id)).size,26);
  assert.equal(second.nextCursor,null);
  await call(command(box,'cierre',{action:'remit',depositCents:19000000,depositFile:file,transferCents:0}));
  const stale=await call(more);
  assert.deepEqual(stale.items,[]);
  assert.equal(stale.reset,true);
});

test('el cierre manual exige PIN, no deja deuda positiva y preserva los gastos mensuales hasta medianoche argentina',async()=>{
  const {practice:{call},saved,setTime}=setup();
  const box=await seedBox(call);
  const close={action:'close',pin:'1234'};
  await assert.rejects(call(command(box,'prematuro',close)),{code:'failed-precondition'});
  const expense={action:'expense',category:'canon',expenseMonth:'2026-12',amount:430000};
  const debt=await call(command(box,'canon',expense));
  assert.equal(debt.net,-30000);
  assert.equal((await call(history)).items[0].amount,-430000);
  await assert.rejects(call(command(debt,'pin',{...close,pin:'0000'})),{code:'invalid-argument'});
  const next=await call(command(debt,'cerrar',close));
  assert.equal(next.net,0);
  assert.doesNotMatch([...saved.values()].join(''),/"pin"|"1234"/);
  await assert.rejects(call(command(debt,'tarde',expense)),{code:'aborted'});
  await assert.rejects(call(command(next,'repetido',expense)),{code:'already-exists'});
  setTime('2027-01-01T02:59:59Z');
  assert.deepEqual((await call({action:'expense-status'})).monthlyExpenses,{seguro_auto:50000,canon:430000});
  setTime('2027-01-01T03:00:00Z');
  assert.deepEqual(await call({action:'expense-status'}),{expenseMonth:'2027-01',monthlyExpenses:{}});
  const renewed=await call(command(next,'enero',{...expense,expenseMonth:'2027-01'}));
  assert.equal(renewed.expenses,430000);
});
