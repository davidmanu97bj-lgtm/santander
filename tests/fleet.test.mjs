import test from 'node:test';
import assert from 'node:assert/strict';
import {
  models, modelOf, paints, paintHex, cleanPlate, validPlate, displayCar, validateCar, findVehicle,
  selectVehicle, assignVehicle, cacheCar, storedCar, followCar
} from '../fleet.js';

const profile={id:'perfil',authUid:'cuenta',nombre:'Chofer de prueba'};
const car={model:'onix-lt',color:'gris',plate:'AB123CD'};
const other={model:'spin-lt',color:'azul-marino',plate:'XYZ123'};
const ref=(name,id)=>name+'/'+id;
const stamp={updatedAt:100,updatedByUid:'admin'};

function fixture(driver=profile,vehicles=[]){
  const docs=new Map([['choferes/perfil',{...driver}],...vehicles.map(v=>['vehiculos/'+v.id,{...v}])]);
  const written=[];
  const tx={
    async get(key){
      assert.equal(written.length,0,'Firestore requiere leer antes de escribir');
      return {data:()=>docs.get(key)};
    },
    set(key,data,options){
      assert.equal(options.merge,true,'conservar los datos del auto');
      docs.set(key,{...docs.get(key),...data});
      written.push(key);
    },
    update(key,data){
      assert.ok(docs.has(key));
      this.set(key,data,{merge:true});
    }
  };
  const apply=change=>assignVehicle({profile:driver,tx,ref,stamp,...change});
  return {docs,written,apply};
}

test('el catálogo muestra cada versión sin año y conserva su color predeterminado',()=>{
  assert.deepEqual(models.map(m=>[m.id,m.name,m.color]),[
    ['cruze-ltz','Cruze 1.4','blanco'],['cruze-18','Cruze 1.8','blanco'],['cronos','Fiat Cronos','blanco'],
    ['spin-lt','Spin','azul-marino'],['onix-lt','Onix','gris'],['prisma','Prisma','gris']
  ]);
  for(const m of models){
    assert.equal(m.brand,m.id==='cronos'?'Fiat':'Chevrolet');
    assert.deepEqual(displayCar({modelo:m.name,patente:car.plate}),{model:m.id,color:m.color,plate:car.plate});
    assert.equal(displayCar({vehicleModelKey:m.id,vehicleColor:'Azul marino'}).color,'azul-marino');
  }
  assert.equal(displayCar({}).plate,'');
  assert.equal(displayCar({}).model,'');
});

test('los nombres antiguos permiten recuperar el modelo y el año, sin inventarlo si falta',()=>{
  for(const [vehicleDisplayName,model,year,color] of [
    ['Onix Plus LT 2026','onix-lt',2026,'gris'],['Cruze 1.8 2016','cruze-18',2016,'blanco'],
    ['Prisma 1.4 2018','prisma',2018,'gris'],['Cruze LT 1.4 2019','cruze-ltz',2019,'gris'],
    ['Cruze LTZ 1.4 2016','cruze-ltz',2016,'blanco'],['Cronos (2025)','cronos',2025,'blanco']
  ]){
    assert.deepEqual(displayCar({vehicleDisplayName}),{model,year,color,plate:''});
  }
  const legacy={vehicleDisplayName:'Spin LT 2022'};
  assert.equal(displayCar({...legacy,vehicleYear:'2023'}).year,2023);
  assert.equal(displayCar({nombre:'Spin',anio:2021},true).year,2021);
  assert.equal(displayCar({nombre:'Gisela 2024',anio:2020}).year,undefined);
  assert.ok(!Object.hasOwn(displayCar({...legacy,vehicleYear:null}),'year'));
  assert.ok(!Object.hasOwn(displayCar({vehicleModelKey:'onix-lt'}),'year'));
});

test('el Cruze LT de la flota anterior conserva el gris aun sin el campo color',()=>{
  const old={model:'cruze-lt',plate:car.plate};
  const expected={model:'cruze-ltz',color:'gris',plate:car.plate};
  assert.equal(modelOf(old.model).id,expected.model);
  assert.equal(modelOf(old.model).color,expected.color);
  assert.deepEqual(validateCar(old),expected);
  assert.deepEqual(displayCar({vehicleModelKey:old.model,patente:old.plate}),expected);
  assert.equal(validateCar({...old,color:'azul'}).color,'azul');
});

test('los colores de catálogo y los hexadecimales válidos se pueden pintar y guardar',()=>{
  assert.deepEqual(Object.values(paints),['Blanco','Gris','Azul marino','Negro','Rojo','Plata','Azul','Verde','Beige']);
  for(const [color,label] of Object.entries(paints)){
    assert.match(paintHex(color),/^#[a-f0-9]{6}$/);
    assert.equal(validateCar({...car,color}).color,color);
    assert.equal(displayCar({color:label}).color,color);
  }
  assert.equal(paintHex('#Aa00bb'),'#aa00bb');
  assert.equal(validateCar({...car,color:'#Aa00bb'}).color,'#aa00bb');
  for(const color of [null,undefined,0,{},['rojo'],'toString','__proto__','red',' #ffffff','#fff','#ffff00aa','#12345z','#abc123;','url()']){
    assert.equal(paintHex(color),null);
    assert.throws(()=>validateCar({...car,color}),/color/);
  }
});

test('el año opcional solo acepta cuatro cifras dentro del intervalo permitido',()=>{
  const nextYear=new Date().getFullYear()+1;
  assert.deepEqual(validateCar({...car,year:''}),car);
  assert.deepEqual(validateCar({...car,year:null}),{...car,year:null});
  for(const year of [1900,'2020',nextYear,String(nextYear)]){
    assert.equal(validateCar({...car,year}).year,Number(year));
  }
  for(const year of [1899,nextYear+1,0,2020.1,true,{},[2020],'01900',' 2020','2e03','2020.0','202A']){
    assert.throws(()=>validateCar({...car,year}),/año/);
    assert.equal(displayCar({vehicleYear:year}).year,undefined);
  }
});

test('acepta ambos formatos argentinos y rechaza datos inválidos antes de guardar',()=>{
  assert.deepEqual(validateCar({...car,plate:' ab 123-cd '}),car);
  assert.deepEqual(validateCar({...other,plate:'xyz-123'}),other);
  for(const plate of ['',null,'AB12CD','ABC1234','1B123CD','AB12OCD','<b>ABC123</b>']){
    assert.equal(validPlate(cleanPlate(plate)),false);
    assert.throws(()=>validateCar({...car,plate}),/patente/);
  }
  for(const patch of [{model:'otro'},{color:'otro'},{color:'toString'}])
    assert.throws(()=>validateCar({...car,...patch}),/modelo/);
});

test('un nombre de chofer nunca identifica el modelo, los datos del auto sí',()=>{
  const named={nombre:'Prisma',vehiclePlate:car.plate};
  assert.equal(displayCar(named).model,'');
  assert.equal(displayCar({...named,vehicleModel:'Onix Plus LT'}).model,'onix-lt');
  assert.equal(displayCar(named,true).model,'prisma');
});

test('la patente identifica un único auto, incluso en perfiles antiguos y altas sin UID',()=>{
  const vehicle={id:'original',plate:'ab 123 cd'};
  assert.equal(selectVehicle(car,undefined,[vehicle],[]),vehicle.id);
  assert.throws(()=>selectVehicle(car,profile,[vehicle,{...vehicle,id:'copia'}],[]),/dos autos/);
  for(const reserved of [{currentDriverUid:'otro'},{driverId:'otro'},{isAssigned:true}]){
    assert.throws(()=>selectVehicle(car,undefined,[{...vehicle,...reserved}],[]),/otro chofer/);
  }
  for(const reserved of [{vehiclePlate:'ab-123-cd'},{vehiculoId:vehicle.id}]){
    assert.throws(()=>selectVehicle(car,profile,[vehicle],[{id:'otro',...reserved}]),/otro chofer/);
  }
  const mine={...vehicle,currentDriverDocumentId:profile.id,currentDriverUid:profile.authUid};
  assert.equal(findVehicle(profile,[vehicle,mine]),mine);
  assert.equal(selectVehicle(car,profile,[mine],[profile]),mine.id);
});

test('alta de un auto guarda matrícula, modelo y color en chofer y vehículo con sus IDs correctos',async()=>{
  const {docs,apply}=fixture();
  const targetId=selectVehicle(car,undefined,[],[]);
  await apply({car,targetId});
  const driver=docs.get('choferes/perfil'),auto=docs.get('vehiculos/'+targetId);
  assert.deepEqual(displayCar(driver),car);
  assert.deepEqual(displayCar(auto),car);
  assert.equal(driver.vehicleDisplayName,'Onix');
  assert.equal(auto.nombre,'Onix');
  assert.equal(auto.marca,'Chevrolet');
  assert.ok(!Object.hasOwn(auto,'vehicleYear') && !Object.hasOwn(driver,'vehicleYear'));
  assert.equal(driver.vehicleId,targetId);
  assert.equal(auto.currentDriverUid,profile.authUid);
  assert.equal(auto.currentDriverDocumentId,profile.id);
  assert.equal(auto.isAssigned,true);
  assert.equal(auto.updatedByUid,stamp.updatedByUid);
});

test('un Cronos con color personalizado y año actualiza ambos documentos sin agregar el año al nombre',async()=>{
  const {docs,apply}=fixture();
  const cronos={...car,model:'cronos',color:'#d7a15e',year:2023};
  const targetId=selectVehicle(cronos,undefined,[],[]);
  await apply({car:{...cronos,year:'2023'},targetId});
  const auto=docs.get('vehiculos/'+targetId);
  assert.equal(auto.marca,'Fiat');
  assert.equal(auto.color,cronos.color);
  for(const item of [docs.get('choferes/perfil'),auto]){
    assert.equal(item.vehicleDisplayName,'Fiat Cronos');
    assert.equal(item.vehicleYear,cronos.year);
    assert.deepEqual(displayCar(item),cronos);
  }
});

const previous={id:'anterior',patente:car.plate,vehicleModelKey:car.model,vehicleColor:car.color,
  currentKm:63000,currentDriverUid:profile.authUid,currentDriverDocumentId:profile.id,isAssigned:true};
const assigned={...profile,vehicleId:previous.id,patente:car.plate};
const spare={id:'repuesto',plate:other.plate,currentKm:42000};

test('editar el color conserva el año de la misma patente y permite corregirlo o borrarlo',async()=>{
  for(const [year,expected] of [[undefined,2021],[2022,2022],[null,null]]){
    const old={...previous,nombre:'Onix Plus LT 2021'};
    const {docs,apply}=fixture(assigned,[old]);
    await apply({previous:old,car:{...car,year,color:'negro'},targetId:previous.id});
    for(const item of [docs.get('choferes/perfil'),docs.get('vehiculos/anterior')]){
      assert.equal(item.vehicleYear,expected);
      assert.equal(displayCar(item).year,expected??undefined);
    }
  }
});

test('cambiar de patente no traslada el año del auto anterior y liberar conserva su historial',async()=>{
  const old={...previous,vehicleYear:2020};
  for(const replacement of [null,spare,{...spare,vehicleYear:2015}]){
    const {docs,apply}=fixture({...assigned,vehicleYear:2020},[old,...(replacement?[replacement]:[])]);
    await apply({previous:old,car:replacement?other:null,targetId:replacement?.id});
    assert.equal(docs.get('choferes/perfil').vehicleYear,replacement?.vehicleYear??null);
    assert.equal(docs.get('vehiculos/anterior').vehicleYear,2020);
    if(replacement)assert.equal(docs.get('vehiculos/repuesto').vehicleYear,replacement.vehicleYear);
  }
});

test('el cambio de auto libera el anterior y conserva los kilómetros de ambos',async()=>{
  const {docs,apply}=fixture(assigned,[previous,spare]);
  await apply({previous,car:other,targetId:spare.id});
  const old=docs.get('vehiculos/anterior'),current=docs.get('vehiculos/repuesto');
  assert.equal(old.isAssigned,false);
  assert.equal(old.currentDriverUid,null);
  assert.equal(old.currentDriverDocumentId,null);
  assert.equal(old.currentKm,previous.currentKm);
  assert.equal(current.currentKm,spare.currentKm);
  assert.equal(current.currentDriverUid,profile.authUid);
  assert.deepEqual(displayCar(current),other);
  assert.equal(docs.get('choferes/perfil').vehicleId,spare.id);
});

test('cambiar el color del mismo auto no lo libera y quitarlo conserva su historial',async()=>{
  const updated=fixture(assigned,[previous]);
  await updated.apply({previous,car:{...car,color:'blanco'},targetId:previous.id});
  assert.equal(updated.written.filter(key=>key==='vehiculos/anterior').length,1);
  assert.equal(updated.docs.get('vehiculos/anterior').isAssigned,true);
  assert.equal(displayCar(updated.docs.get('choferes/perfil')).color,'blanco');
  const cleared=fixture(assigned,[previous]);
  await cleared.apply({previous,car:null});
  const driver=cleared.docs.get('choferes/perfil');
  assert.equal(displayCar(driver).plate,'');
  assert.equal(driver.vehicleId,null);
  assert.equal(cleared.docs.get('vehiculos/anterior').currentKm,previous.currentKm);
  assert.equal(cleared.docs.get('vehiculos/anterior').isAssigned,false);
});

test('al quitar una asignación no reaparecen las patentes anteriores del perfil',async()=>{
  const legacy={...assigned,vehiclePlate:car.plate,autoPatente:car.plate,modelo:'Onix Plus'};
  const {apply,docs}=fixture(legacy,[previous]);
  await apply({previous,car:null});
  const cleared=docs.get('choferes/perfil');
  assert.equal(cleared.vehiclePlate,car.plate);
  assert.deepEqual(displayCar(cleared),{model:'',color:'',plate:''});
  assert.equal(findVehicle(cleared,[previous]),undefined);
  assert.equal(selectVehicle(car,undefined,[{...docs.get('vehiculos/anterior'),id:previous.id}],[cleared]),previous.id);
});

test('los cambios simultáneos de identidad, propiedad o patente cancelan la operación antes de escribir',async()=>{
  for(const [key,patch] of [
    ['choferes/perfil',{authUid:'otra-cuenta'}],['choferes/perfil',{vehicleId:'otro'}],
    ['choferes/perfil',{vehicleYear:2021}],['vehiculos/anterior',{vehicleYear:2022}],
    ['vehiculos/anterior',{nombre:'Onix Plus LT 2020'}],
    ['vehiculos/anterior',{currentDriverUid:'otro'}],['vehiculos/anterior',{vehicleColor:'blanco'}],
    ['vehiculos/repuesto',{currentDriverDocumentId:'otro'}],['vehiculos/repuesto',{plate:'DEF456'}],
    ['vehiculos/repuesto',null]
  ]){
    const {docs,apply,written}=fixture(assigned,[previous,spare]);
    if(patch)docs.set(key,{...docs.get(key),...patch});else docs.delete(key);
    await assert.rejects(apply({previous,car:other,targetId:spare.id}),/asignación/);
    assert.deepEqual(written,[]);
  }
});

function storage(t){
  let value;
  const before=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:()=>value,setItem:(_,data)=>{value=data;},removeItem:()=>{value=undefined;}
  }});
  t.after(()=>{if(before)Object.defineProperty(globalThis,'localStorage',before);else delete globalThis.localStorage;});
}
test('el modo sin conexión solo muestra el último auto de la cuenta activa',t=>{
  storage(t);
  cacheCar('a',car);
  assert.deepEqual(storedCar('a'),car);
  assert.equal(storedCar('b'),null);
  cacheCar('b',other);
  assert.equal(storedCar('a'),null);
  assert.deepEqual(storedCar('b'),other);
  cacheCar('b',null);
  assert.equal(storedCar('b'),null);
});

test('la caché restaura año y pintura personalizados y entiende el Cruze anterior',t=>{
  storage(t);
  const cronos={...car,model:'cronos',color:'#356d30',year:2023};
  cacheCar('a',cronos);
  assert.deepEqual(storedCar('a'),cronos);
  cacheCar('a',{...cronos,year:null});
  assert.ok(!Object.hasOwn(storedCar('a'),'year'));
  localStorage.setItem('explora:car:v1',JSON.stringify({uid:'a',car:{model:'cruze-lt',plate:car.plate}}));
  assert.deepEqual(storedCar('a'),{model:'cruze-ltz',color:'gris',plate:car.plate});
});

test('la escucha en vivo descarta el auto anterior y las respuestas tardías o de otra cuenta',t=>{
  storage(t);
  const events=[],listeners=new Map();
  const watch=(name,id,receive)=>{
    const key=ref(name,id);
    listeners.set(key,receive);
    return ()=>listeners.delete(key);
  };
  const stop=followCar({uid:profile.authUid,profileId:profile.id,watch,receive:value=>events.push(value)});
  const change=listeners.get('choferes/perfil');
  change(assigned);
  const first=listeners.get('vehiculos/anterior');
  first(previous);
  assert.deepEqual(events.at(-1),car);
  change({...assigned,vehicleId:spare.id});
  assert.equal(listeners.has('vehiculos/anterior'),false);
  const second=listeners.get('vehiculos/repuesto');
  second({...spare,modelo:'Spin LT',currentDriverUid:profile.authUid});
  first(previous);
  assert.deepEqual(events.at(-1),other);
  assert.deepEqual(storedCar(profile.authUid),other);
  second({...spare,currentDriverUid:'otra-cuenta'});
  assert.equal(events.at(-1),null);
  assert.equal(storedCar(profile.authUid),null);
  change({...assigned,authUid:'otra-cuenta'});
  assert.equal(listeners.has('vehiculos/anterior'),false);
  stop();
  const count=events.length;
  change(assigned);
  second(spare);
  assert.equal(events.length,count);
  assert.equal(listeners.size,0);
});
