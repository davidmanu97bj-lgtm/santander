import test from 'node:test';
import assert from 'node:assert/strict';
import {createCashboxSession, driverServiceFields} from '../driver-cashbox-ui.js';
import {cashboxStore,projectedCashbox} from '../driver-cashbox-offline.js';

const first={cycleId:'original',revision:0,sequence:0,revenue:0,expenses:0,net:0,toDavid:0,serviceCount:0};
const trip={origin:{id:'p1',label:'A',coordinates:[1,2]},destination:{id:'p2',label:'B',coordinates:[3,4]},amount:50000.01,distanceKm:31};
const unavailable=()=>Object.assign(Error('Fuera de línea'),{code:'functions/unavailable'});
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('el rendimiento proyecta solo combustible y lavadero válidos de la misma caja en centavos',()=>{
  const snapshot={...first,expenses:5,net:-5,fuelCents:301,washCents:120};
  const entry=(category,amount,extra={})=>({op:{cycleId:first.cycleId,action:'expense',category,amount,...extra}});
  const entries=[entry('combustible',1.11),entry('lavadero',2.22),entry('canon',50),entry('otro',5),
    {...entry('lavadero',10),issue:'Falló'}, {...entry('combustible',15),unverified:true},
    entry('lavadero',20,{cycleId:'anterior'}),entry('lavadero',30,{action:'remit'}),entry('combustible',40,{action:'service'})];
  const result=projectedCashbox(snapshot,entries);
  assert.deepEqual([result.fuelCents,result.washCents,result.expenses,result.revenue],[412,342,63.33,40]);
  assert.equal(snapshot.fuelCents,301);
  assert.equal(snapshot.washCents,120);
  assert.deepEqual(projectedCashbox(first),{...first,fuelCents:0,washCents:0});
  for (const unknown of [{...first,expenses:5},{...snapshot,fuelCents:undefined},{...snapshot,fuelCents:-1},
    {...snapshot,expensesCents:500,efficiencyExpensesCents:421}]) {
    for (const queue of [[],entries]) {
      const projection=projectedCashbox(unknown,queue);
      assert.equal(projection.fuelCents,undefined);
      assert.equal(projection.washCents,undefined);
    }
  }
});

test('las categorías se conservan en el dispositivo, se sincronizan una sola vez y se reinician al cerrar',async t=>{
  const api=device(t);
  Object.assign(api.snapshot,{expenses:200,net:-200,toDavid:-100,fuelCents:15000,washCents:1000});
  const a=api.start();
  await a.load();
  api.online=false;
  await a.submit('expense',{amount:50.05,category:'combustible'});
  await a.submit('expense',{amount:20.10,category:'lavadero'});
  a.outbox.dispose();
  const b=api.start();
  await b.load();
  const costs=()=>{const box=projectedCashbox(b.state.snapshot,b.state.queued);return [box.fuelCents,box.washCents];};
  assert.deepEqual(costs(),[20005,3010]);
  api.online=true;
  await b.outbox.flush();
  assert.equal(b.state.queued.length,0);
  assert.deepEqual(costs(),[20005,3010]);
  await b.outbox.accept({...api.snapshot,sequence:3,expensesCents:27015,efficiencyExpensesCents:20000});
  assert.deepEqual(costs(),[undefined,undefined]);
  assert.equal('fuelCents' in b.state.snapshot,false);
  await b.outbox.accept({...first,sequence:4,cycleId:'nueva'});
  assert.deepEqual(costs(),[0,0]);
});

test('la rendición conserva los archivos fuera de línea y espera confirmación antes de cambiar de caja',async t=>{
  const api=device(t);
  Object.assign(api.snapshot,{revenue:400000,net:400000,toDavid:200000,serviceCount:1});
  const a=api.start();
  await a.load();
  api.online=false;
  const command={action:'remit',cycleId:'original',revision:0,operationId:'comprobante-1',depositCents:20000000,
    depositFile:new Blob(['prueba'],{type:'image/png'}),transferCents:0};
  await a.outbox.enqueue(command);
  await assert.rejects(a.outbox.enqueue({...command,operationId:'otra'}),/rendición/);
  a.outbox.dispose();
  const b=api.start({call:async input=>{
    assert.equal(input.action,'remit');
    assert.equal(await input.depositFile.text(),'prueba');
    return {...first,cycleId:'nueva',sequence:1};
  }});
  await b.load();
  const pending=projectedCashbox(b.state.snapshot,b.state.queued);
  assert.equal(pending.toDavid,200000);
  assert.equal(pending.expenses,0);
  api.online=true;
  await b.outbox.flush();
  assert.equal(b.state.queued.length,0);
  assert.equal(b.state.snapshot.cycleId,'nueva');
  assert.match(b.state.feedback.detail,/Caja cerrada/);
});

// Exercise the real IndexedDB key layout, migration and transaction boundaries.
// The store applies writes only on tx.oncomplete, as in the browser.
function device(t) {
  const rows=new Map();
  let jobs=Promise.resolve();
  const indexedDB={open() {
    const open={result:{close(){},transaction(){
      const pending=new Map(rows),reads=[];
      const objectStore={
        get(key) {
          const req={};
          reads.push(()=>{req.result=structuredClone(pending.get(JSON.stringify(key)));req.onsuccess?.();});
          return req;
        },
        put(value,key){pending.set(JSON.stringify(key),structuredClone(value));},
        add(value,key){assert.ok(!pending.has(JSON.stringify(key)));this.put(value,key);},
        delete(key){pending.delete(JSON.stringify(key));}
      };
      const tx={objectStore:()=>objectStore,abort(){this.aborted=true;}};
      queueMicrotask(()=>{
        for (const fn of reads) fn();
        if (tx.aborted) tx.onabort();
        else {
          rows.clear();
          for (let [key,value] of pending) rows.set(key,value);
          tx.oncomplete();
        }
      });
      return tx;
    }}};
    jobs=jobs.then(()=>open.onsuccess());
    return open;
  }};
  const before=globalThis.indexedDB;
  globalThis.indexedDB=indexedDB;
  t.after(()=>{if(before)globalThis.indexedDB=before;else delete globalThis.indexedDB;});
  const calls=[],accepted=new Map();
  let counter=0;
  const api={rows,online:true,current:true,snapshot:{...first},calls,accepted,
    async server(input){
      if(input.action==='get') return api.snapshot;
      calls.push(structuredClone(input));
      if(accepted.has(input.operationId)) {
        assert.deepEqual(accepted.get(input.operationId),input);
        return api.snapshot;
      }
      if(input.cycleId!==api.snapshot.cycleId) throw Object.assign(Error('Cierre'),{code:'functions/aborted'});
      const projected=projectedCashbox(api.snapshot,[{op:input}]);
      api.snapshot={...projected,revision:projected.revision+1,sequence:projected.sequence+1};
      accepted.set(input.operationId,structuredClone(input));
      return api.snapshot;
    },
    start(options={}){
      const session=createCashboxSession({uid:'chofer',online:()=>api.online,isCurrent:()=>api.current,
        call:input=>api.server(input),newId:()=>'op-'+(++counter),...options});
      t.after(()=>session.outbox.dispose());
      return session;
    }
  };
  return api;
}

test('la caja de prueba conserva la marca del servidor al reabrir sin red y nunca la manda en los cobros',async t=>{
  const api=device(t);
  Object.assign(api.snapshot,{billingMode:'rental',billingModeVersion:1,nonFiscalTrial:true});
  const first=api.start();
  await first.load();
  first.outbox.dispose();
  api.online=false;
  const cache=api.start();
  await cache.load();
  assert.equal(cache.state.snapshot.nonFiscalTrial,true);
  const fields=driverServiceFields(cache.state.snapshot,50000,null,null,null,{source:'custom',id:'uber',label:'Uber'});
  await cache.submit('service',fields);
  assert.equal(projectedCashbox(cache.state.snapshot,cache.state.queued).nonFiscalTrial,true);
  assert.equal(cache.state.queued.length,1);
  api.online=true;
  await cache.outbox.flush();
  assert.equal(api.calls.length,1);
  assert.equal('nonFiscalTrial' in api.calls[0],false);
  assert.equal(cache.state.snapshot.nonFiscalTrial,true);
  const regular=api.start({uid:'otro'});
  api.snapshot.nonFiscalTrial='true';
  await regular.load();
  assert.notEqual(regular.state.snapshot.nonFiscalTrial,true);
});

test('alquiler conserva modalidad y fecha sin Maps ni datos del pasajero al reabrir sin señal',async t=>{
  const api=device(t);
  Object.assign(api.snapshot,{billingMode:'rental',billingModeVersion:5});
  const original=api.start();
  await original.load();
  original.outbox.dispose();
  api.online=false;
  const cache=api.start();
  await cache.load();
  assert.equal(cache.state.snapshot.billingMode,'rental');
  const chosen={source:'custom',id:'uber',label:'Uber'};
  const fields=driverServiceFields(cache.state.snapshot,120000,trip,32,{name:'Inválido'},chosen);
  assert.deepEqual(Object.keys(fields).sort(),['amount','billingMode','billingModeVersion','earnedDay','internalDestination']);
  for (const invalid of [null,{}, {...chosen,label:'  '}, {...chosen,id:''}]) {
    await cache.submit('service',{...fields,internalDestination:invalid});
    assert.equal(cache.state.queued.length,0);
    assert.match(cache.state.feedback.detail,/destino/);
  }
  assert.equal(fields.billingModeVersion,5);
  assert.match(fields.earnedDay,/^\d{4}-\d\d-\d\d$/);
  await cache.submit('service',fields);
  assert.equal(cache.state.queued.length,1);
  api.online=true;
  await cache.outbox.flush();
  assert.equal(api.calls.length,1);
  assert.equal(api.calls[0].amount,120000);
  assert.deepEqual(api.calls[0].internalDestination,chosen);
  assert.equal(api.calls[0].billingMode,'rental');
  assert.equal(api.calls[0].earnedDay,fields.earnedDay);
  assert.equal(cache.state.queued.length,0);
  assert.equal(cache.state.snapshot.revenue,120000);
  const normal=driverServiceFields({billingMode:'service'},33000,{origin:trip.origin,destination:trip.destination},32,null,
    {source:'custom',id:'uber',label:'Uber'});
  assert.deepEqual(normal,{amount:33000,origin:trip.origin,destination:trip.destination,distanceKm:32});
});

test('Los cobros nuevos necesitan destino incluso en línea, los encolados con versiones anteriores se sincronizan',async t=>{
  const api=device(t);
  Object.assign(api.snapshot,{billingMode:'rental',billingModeVersion:5});
  const session=api.start();
  await session.load();
  const old=driverServiceFields(session.state.snapshot,12000);
  await session.submit('service',old);
  assert.equal(api.calls.length,0);
  assert.equal(session.state.queued.length,0);
  assert.match(session.state.feedback.detail,/destino/);
  await session.outbox.enqueue({...old,action:'service',operationId:'anterior',cycleId:api.snapshot.cycleId,revision:0});
  await session.outbox.flush();
  assert.equal(api.calls.length,1);
  assert.equal(session.state.snapshot.revenue,12000);
  assert.equal(session.state.queued.length,0);
});

test('el destino interno de alquiler sobrevive a la recarga y a una respuesta perdida sin pedir rutas',async t=>{
  const api=device(t);
  Object.assign(api.snapshot,{billingMode:'rental',billingModeVersion:5});
  let routes=0;
  const maps=async()=>{routes++;throw unavailable();};
  const initial=api.start({maps});
  await initial.load();
  api.online=false;
  const destinations=[
    {source:'google',id:'g1',label:'Hotel de prueba, Puerto Iguazú',country:'AR'},
    {source:'custom',id:'uber',label:'Uber'}
  ];
  for(const place of destinations){
    const selection=place.source==='google'?{...place,coordinates:[-25.6,-54.5]}:place;
    const fields=driverServiceFields(initial.state.snapshot,25000,trip,31,{name:'Pasajero'},selection);
    await initial.submit('service',fields);
  }
  assert.equal(initial.state.queued.length,2);
  initial.outbox.dispose();
  const resumed=api.start({maps,call:async op=>{
    await api.server(op);
    throw unavailable();
  }});
  await resumed.load();
  assert.deepEqual(resumed.state.queued.map(e=>e.op.internalDestination),destinations);
  api.online=true;
  await resumed.outbox.flush();
  assert.equal(api.accepted.size,1);
  resumed.outbox.dispose();
  const retry=api.start({maps});
  await retry.load();
  await retry.outbox.flush();
  assert.deepEqual(api.calls[0],api.calls[1]);
  assert.deepEqual([...api.accepted.values()].map(op=>op.internalDestination),destinations);
  assert.equal(api.accepted.size,2);
  assert.equal(retry.state.snapshot.revenue,50000);
  assert.deepEqual(retry.state.queued,[]);
  assert.equal(routes,0);
  for(const op of api.calls){
    for(const key of ['origin','destination','distanceKm','customer','invoiceRequest'])assert.equal(key in op,false);
  }
});

test('cola por chofer sobrevive a recarga, muestra el 50% provisional y no permite cierres ni duplicados',async t=>{
  const api=device(t), a=api.start();
  await a.load();
  api.online=false;
  await Promise.all([a.submit('service',trip),a.submit('service',trip)]);
  await a.submit('expense',{amount:10000,category:'combustible'});
  await a.submit('expense',{amount:50,category:'canon',expenseMonth:'2026-12'});
  await a.submit('expense',{amount:500,category:'canon',expenseMonth:'2026-12'});
  assert.equal(a.state.feedback.kind,'error');
  await a.close('4567');
  assert.equal(api.calls.length,0);
  assert.equal(a.state.queued.length,3);
  assert.doesNotMatch(JSON.stringify([...api.rows]),/4567/);
  a.outbox.dispose();
  const other=api.start({uid:'otro'});
  await other.load();
  assert.equal(other.state.snapshot,null);
  assert.deepEqual(other.state.queued,[]);
  const b=api.start();
  await b.load();
  const summary=projectedCashbox(b.state.snapshot,b.state.queued);
  assert.equal(summary.net,39950.01);
  assert.equal(summary.driverShare,19975);
  api.online=true;
  await b.close('4567');
  assert.equal(api.calls.length,0);
  await b.load();
  await b.outbox.flush();
  assert.deepEqual(api.calls.map(op=>op.action),['service','expense','expense']);
  assert.equal(api.calls.at(-1).expenseMonth,'2026-12');
  assert.equal(b.state.snapshot.net,39950.01);
  assert.deepEqual(b.state.queued,[]);
  assert.equal(b.state.connected,true);
});

test('respuesta perdida, distancia calculada al reconectar y listener previo no duplican un cobro',async t=>{
  const api=device(t);
  let routes=0;
  const a=api.start({maps:async()=>({distanceKm:++routes+20}),call:async op=>{
    const snapshot=await api.server(op);
    if(op.action==='service') {a.receive(snapshot);throw unavailable();}
    return snapshot;
  }});
  await a.load();
  api.online=false;
  await a.submit('service',{...trip,distanceKm:null});
  assert.equal(routes,0);
  api.online=true;
  await a.outbox.flush();
  await turn();
  assert.equal(routes,1);
  assert.equal(a.state.queued.length,1);
  assert.equal(projectedCashbox(a.state.snapshot,a.state.queued).revenue,trip.amount);
  a.outbox.dispose();
  const b=api.start({maps:async()=>({distanceKm:++routes+20})});
  await b.load();
  await b.outbox.flush();
  assert.equal(routes,1);
  assert.equal(api.calls[0].distanceKm,21);
  assert.deepEqual(api.calls[0],api.calls[1]);
  assert.equal(api.accepted.size,1);
  assert.equal(b.state.snapshot.revenue,trip.amount);
  assert.deepEqual(b.state.queued,[]);
});

test('los rechazos de mes y ciclo no se imputan a uno nuevo, ni frenan los restantes',async t=>{
  const api=device(t);
  const a=api.start({call:async op=>{
    if(op.expenseMonth==='2026-12') throw Object.assign(Error('Cambió el mes.'),{code:'functions/failed-precondition'});
    return api.server(op);
  }});
  await a.load();
  api.online=false;
  await a.submit('expense',{category:'patente',expenseMonth:'2026-12',amount:47000});
  await a.submit('service',trip);
  api.online=true;
  await a.outbox.flush();
  assert.equal(a.state.queued.length,1);
  assert.equal(a.state.queued[0].issue,'Cambió el mes.');
  assert.equal(a.state.snapshot.net,trip.amount);
  await a.outbox.dismiss(a.state.queued[0].op.operationId);
  api.online=false;
  await a.submit('service',trip);
  const id=a.state.queued[0].op.operationId;
  await a.outbox.dismiss(id);
  assert.equal(a.state.queued.length,1,'Un cobro sin respuesta nunca se puede descartar');
  api.snapshot={...first,cycleId:'siguiente',sequence:4};
  api.online=true;
  await a.outbox.flush();
  assert.match(a.state.queued[0].issue,/caja original/);
  assert.equal(a.state.queued[0].op.cycleId,'original');
  assert.equal(a.state.snapshot.net,0);
  assert.equal(api.accepted.size,1);
});

test('no reenvía otra cuenta ni permite usar la caja tras revocación del permiso',async t=>{
  const api=device(t);
  const a=api.start();
  await a.load();
  api.online=false;
  await a.submit('service',trip);
  api.current=false;
  api.online=true;
  await a.outbox.flush();
  assert.equal(api.calls.length,0);
  a.outbox.dispose();
  api.current=true;
  let writes=0;
  const b=api.start({call:async input=>{
    if (input.action!=='get') writes++;
    throw Object.assign(Error('Rol no válido'),{code:'functions/permission-denied'});
  }});
  await b.load();
  await b.outbox.flush();
  assert.equal(writes,0);
  assert.equal(b.state.snapshot,null);
  assert.equal(b.state.authError,true);
  assert.equal(b.state.queued.length,1);
  await b.submit('service',trip);
  assert.equal(b.state.queued.length,1);
});

test('la migración conserva el identificador original y el PIN no se guarda en IndexedDB',async t=>{
  const api=device(t);
  const old={...trip,operationId:'viaje-anterior',cycleId:'original',revision:0,action:'service'};
  api.rows.set(JSON.stringify('chofer'),old);
  const a=api.start();
  await a.load();
  await a.outbox.flush();
  assert.deepEqual(api.calls,[old]);
  assert.equal(await cashboxStore('chofer').read(),null);
  assert.equal(a.state.snapshot.revenue,trip.amount);
  const close=api.start({call:async input=>{
    if(input.action!=='close')return api.server(input);
    assert.equal(input.pin,'4567');
    throw unavailable();
  }});
  await close.load();
  await close.close('4567');
  assert.equal(close.state.pending.action,'close');
  assert.equal(close.state.pending.pin,undefined);
  assert.doesNotMatch(JSON.stringify([...api.rows]),/4567/);
});

test('una migración sin copia de la caja muestra el saldo confirmado sin sumar de nuevo un viaje ya recibido',async t=>{
  const api=device(t);
  const old={...trip,operationId:'guardado',cycleId:'original',revision:0,action:'service'};
  await api.server(old);
  api.rows.set(JSON.stringify('chofer'),old);
  const wait=Promise.withResolvers();
  const a=api.start({call:async input=>{
    if(input.action!=='get') await wait.promise;
    return api.server(input);
  }});
  await a.load();
  assert.equal(a.state.snapshot.revenue,trip.amount);
  assert.equal(a.state.queued.length,1);
  assert.equal(projectedCashbox(a.state.snapshot,a.state.queued).revenue,trip.amount);
  wait.resolve();
  await a.outbox.flush();
  assert.equal(a.state.queued.length,0);
  assert.equal(api.accepted.size,1);
});

test('una caída de rutas no impide subir gastos y la próxima sincronización completa el viaje',async t=>{
  const api=device(t);
  let failed=true;
  const a=api.start({maps:async()=>{if(failed)throw unavailable();return {distanceKm:44};}});
  await a.load();
  api.online=false;
  await a.submit('service',{...trip,distanceKm:null});
  await a.submit('expense',{amount:3200,category:'lavadero'});
  api.online=true;
  await a.outbox.flush();
  assert.equal(a.state.queued.length,1);
  assert.equal(a.state.snapshot.net,-3200);
  assert.equal(projectedCashbox(a.state.snapshot,a.state.queued).net,46800.01);
  failed=false;
  await a.outbox.flush();
  assert.equal(api.calls[1].distanceKm,44);
  assert.equal(a.state.snapshot.net,46800.01);
  assert.equal(a.state.queued.length,0);
});
