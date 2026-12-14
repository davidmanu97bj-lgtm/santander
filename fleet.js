// The same IDs select a mesh, a paint finish and the caption in both views.
export const models=[
  {id:'cruze-ltz',name:'Cruze LTZ 1.4',color:'blanco'},
  {id:'onix-lt',name:'Onix Plus LT 2026',color:'gris'},
  {id:'spin-lt',name:'Spin LT',color:'azul-marino'},
  {id:'cruze-18',name:'Cruze 1.8 2016',color:'blanco'},
  {id:'prisma',name:'Prisma 1.4 2018',color:'gris'},
  {id:'cruze-lt',name:'Cruze LT 1.4 2019',color:'gris'}
];
export const paints={blanco:'Blanco',gris:'Gris','azul-marino':'Azul marino'};
export const modelOf=id=>models.find(m=>m.id===id);
export const cleanPlate=value=>String(value??'').toUpperCase().replace(/[\s-]+/g,'');
export const validPlate=value=>/^(?:[A-Z]{2}\d{3}[A-Z]{2}|[A-Z]{3}\d{3})$/.test(value);
const vehicleId=p=>p?.vehicleId||p?.vehiculoId||p?.assignedVehicleId||'';
// A deliberate unlink takes precedence over leftover fields from older profiles.
const unlinked=v=>v?.vehicleModelKey===null && v.patente===null && !vehicleId(v);
const plateOf=v=>unlinked(v)?'':cleanPlate(v?.patente||v?.plate||v?.vehiclePlate||v?.dominio||v?.autoPatente);
const owners=v=>[v?.currentDriverDocumentId,v?.currentDriverUid,v?.driverId,v?.driverUid,v?.choferUid].filter(Boolean);
const matches=(v,p)=>owners(v).every(id=>[p?.id,p?.uid,p?.authUid].includes(id));
export function findVehicle(profile,vehicles){
  if(unlinked(profile))return undefined;
  const id=vehicleId(profile);
  return vehicles.find(v=>id ? v.id===id : owners(v).length && matches(v,profile));
}

export function displayCar(record={},fromVehicle=false){
  if(!record || unlinked(record))return {model:'',color:'',plate:''};
  const plate=plateOf(record);
  const title=String(record.vehicleDisplayName||record.vehicleModel||record.autoModelo||record.modelo||
    record.vehicleName||record.vehiculoNombre||record.autoNombre||(fromVehicle && (record.nombre||record.name||record.model))||'').toLowerCase();
  let model=modelOf(record.vehicleModelKey)?.id;
  if(!model){
    if(/\bspin\b/.test(title))model='spin-lt';
    else if(/\bprisma\b/.test(title))model='prisma';
    else if(/\bonix\b/.test(title))model='onix-lt';
    else if(/\bcruze\b/.test(title)||plate==='AB893QO'){
      model=/1[.,]8|2016/.test(title)?'cruze-18':/\blt\b|2019/.test(title)?'cruze-lt':'cruze-ltz';
    }
  }
  const color=String(record.vehicleColor||record.color||'').trim().toLowerCase().replace(/\s+/g,'-');
  return {model:model||'',color:Object.hasOwn(paints,color)?color:modelOf(model)?.color||'',plate:validPlate(plate)?plate:''};
}
export function validateCar({model,color,plate}){
  if(!modelOf(model)||!Object.hasOwn(paints,color))throw Error('Elegí el modelo y el color del auto.');
  plate=cleanPlate(plate);
  if(!validPlate(plate))throw Error('Ingresá una patente como AB 123 CD o ABC 123.');
  return {model,color,plate};
}
export function selectVehicle(car,profile,vehicles,drivers){
  const {plate}=validateCar(car);
  const candidates=vehicles.filter(v=>plateOf(v)===plate);
  if(candidates.length>1)throw Error('Hay dos autos con esa patente. Revisá la flota antes de asignarlo.');
  const vehicle=candidates[0];
  const id=vehicle?.id||'patente_'+plate;
  if((vehicle && (!matches(vehicle,profile) || (vehicle.isAssigned && !owners(vehicle).length && vehicleId(profile)!==id))) ||
    drivers.some(d=>d.id!==profile?.id && (vehicleId(d)===id || plateOf(d)===plate))){
    throw Error('Esa patente ya está asignada a otro chofer. Liberala desde Editar chofer.');
  }
  return id;
}

// One transaction changes the assignment in both directions. Never replace
// the vehicle document, since it may also carry service dates and mileage.
export async function assignVehicle({tx,ref,stamp,profile,previous,car,targetId}){
  const driverRef=ref('choferes',profile.id);
  const fresh=(await tx.get(driverRef)).data();
  const changed=()=>{throw Error('Cambió la asignación. Volvé a abrir Editar chofer y revisá el auto.');};
  if(!fresh || vehicleId(fresh)!==vehicleId(profile) || plateOf(fresh)!==plateOf(profile) ||
     (fresh.authUid||fresh.uid||profile.id)!==(profile.authUid||profile.uid||profile.id))changed();
  const oldId=vehicleId(fresh)||previous?.id;
  const oldRef=oldId && ref('vehiculos',oldId);
  const old=oldRef && (await tx.get(oldRef)).data();
  if(old && (!matches(old,profile)||(!vehicleId(fresh) && !owners(old).length)))changed();
  if(previous && (!old || previous.id!==oldId || plateOf(previous)!==plateOf(old) ||
    previous.vehicleModelKey!==old.vehicleModelKey || previous.vehicleColor!==old.vehicleColor))changed();
  const targetRef=car && ref('vehiculos',targetId);
  const target=targetRef && (oldId===targetId ? old : (await tx.get(targetRef)).data());
  if(car){
    car=validateCar(car);
    if(target && (!matches(target,profile) || plateOf(target)!==car.plate ||
        (target.isAssigned && !owners(target).length && oldId!==targetId)))changed();
    if(!target && targetId!=='patente_'+car.plate)changed();
  }
  if(old && (!car || targetId!==oldId)){
    tx.update(oldRef,{currentDriverDocumentId:null,currentDriverUid:null,currentDriverName:null,
      driverId:null,driverUid:null,driverName:null,choferUid:null,isAssigned:false,...stamp});
  }
  const id=car?targetId:null;
  const fields={vehicleModelKey:car?.model||null,vehicleColor:car?.color||null,
    vehicleDisplayName:car?modelOf(car.model).name:null,patente:car?.plate||null};
  if(car){
    const uid=fresh.authUid||fresh.uid||profile.id;
    const name=fresh.displayName||fresh.nombreCompleto||fresh.nombre||'Chofer';
    tx.set(targetRef,{...fields,plate:car.plate,marca:'Chevrolet',modelo:fields.vehicleDisplayName,
      nombre:fields.vehicleDisplayName,color:paints[car.color],currentDriverUid:uid,currentDriverDocumentId:profile.id,
      currentDriverName:name,driverUid:uid,driverId:profile.id,driverName:name,isAssigned:true,...stamp},{merge:true});
  }
  tx.update(driverRef,{...fields,vehicleId:id,vehiculoId:id,assignedVehicleId:id,...stamp});
}

// Only keep the last display hint. Offline startup must never show a plate
// left over from another account, nor use the hint to make an assignment.
const cacheKey='explora:car:v1';
export function storedCar(uid){
  try{
    const saved=JSON.parse(localStorage.getItem(cacheKey));
    if(saved?.uid===uid)return validateCar(saved.car);
  }catch{}
  return null;
}
export function cacheCar(uid,car){
  try{
    if(car?.model && car?.plate)localStorage.setItem(cacheKey,JSON.stringify({uid,car:validateCar(car)}));
    else localStorage.removeItem(cacheKey);
  }catch{}
}

export function followCar({uid,profileId,watch,receive}){
  let stopVehicle,generation=0,stopped=false;
  const show=car=>{cacheCar(uid,car);receive(car);};
  const stopProfile=watch('choferes',profileId,profile=>{
    if(stopped)return;
    const ticket=++generation;
    stopVehicle?.();
    stopVehicle=undefined;
    if(!profile || (profile.authUid||profile.uid||profileId)!==uid)return show(null);
    const id=vehicleId(profile);
    if(!id)return show(displayCar(profile));
    stopVehicle=watch('vehiculos',id,vehicle=>{
      if(ticket!==generation)return;
      if(!vehicle || !matches(vehicle,{id:profileId,uid}))return show(null);
      show(displayCar(vehicle,true));
    });
  });
  return ()=>{
    if(stopped)return;
    stopped=true;
    generation++;
    stopProfile();
    stopVehicle?.();
  };
}
