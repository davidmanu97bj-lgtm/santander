// The same IDs select a mesh, a paint finish and the caption in both views.
export const models=[
  {id:'cruze-ltz',name:'Cruze 1.4',brand:'Chevrolet',color:'blanco'},
  {id:'cruze-18',name:'Cruze 1.8',brand:'Chevrolet',color:'blanco'},
  {id:'cronos',name:'Fiat Cronos',brand:'Fiat',color:'blanco'},
  {id:'spin-lt',name:'Spin',brand:'Chevrolet',color:'azul-marino'},
  {id:'onix-lt',name:'Onix',brand:'Chevrolet',color:'gris'},
  {id:'prisma',name:'Prisma',brand:'Chevrolet',color:'gris'}
];
export const paints={blanco:'Blanco',gris:'Gris','azul-marino':'Azul marino',negro:'Negro',rojo:'Rojo',
  plata:'Plata',azul:'Azul',verde:'Verde',beige:'Beige'};
const swatches={blanco:'#e5ebee',gris:'#989da2','azul-marino':'#1a385f',negro:'#22262b',rojo:'#bc232b',
  plata:'#c4c9ce',azul:'#245b9f',verde:'#25634c',beige:'#c4b49c'};
export function paintHex(value){
  if(typeof value!=='string')return null;
  if(Object.hasOwn(swatches,value))return swatches[value];
  return /^#[a-f0-9]{6}$/i.test(value)?value.toLowerCase():null;
}
// The old grey Cruze LT and white LTZ now share one model, not one paint.
const oldCruzeLT={...models.find(m=>m.id==='cruze-ltz'),color:'gris'};
export const modelOf=id=>id==='cruze-lt'?oldCruzeLT:models.find(m=>m.id===id);
function validYear(value){
  if(!(typeof value==='string' && /^\d{4}$/.test(value)) && !Number.isInteger(value))return undefined;
  const year=Number(value);
  return year>=1900 && year<=new Date().getFullYear()+1?year:undefined;
}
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
  const specified=modelOf(record.vehicleModelKey);
  let model=specified?.id;
  if(!model){
    if(/\bcronos\b/.test(title))model='cronos';
    else if(/\bspin\b/.test(title))model='spin-lt';
    else if(/\bprisma\b/.test(title))model='prisma';
    else if(/\bonix\b/.test(title))model='onix-lt';
    else if(/\bcruze\b/.test(title)||plate==='AB893QO'){
      model=/1[.,]8/.test(title) || (!/1[.,]4/.test(title) && /\b2016\b/.test(title))?'cruze-18':'cruze-ltz';
    }
  }
  const oldLT=model==='cruze-ltz' && /\blt\b|\b2019\b/.test(title);
  const defaults=specified || (oldLT?oldCruzeLT:modelOf(model));
  const color=String(record.vehicleColor||record.color||'').trim().toLowerCase().replace(/\s+/g,'-');
  const car={model:model||'',color:paintHex(color)?color:defaults?.color||'',plate:validPlate(plate)?plate:''};
  // A null stored year means that an administrator explicitly cleared it.
  const legacy=fromVehicle?(record.year??record.anio??record.año):undefined;
  const year=record.vehicleYear===null?undefined:validYear(record.vehicleYear??legacy??title.match(/\b\d{4}\b/)?.[0]);
  if(year!==undefined)car.year=year;
  return car;
}
export function validateCar({model,color,plate,year}){
  if(model==='cruze-lt' && (color==null || color===''))color=oldCruzeLT.color;
  const selected=modelOf(model);
  if(!selected||!paintHex(color))throw Error('Elegí el modelo y el color del auto.');
  plate=cleanPlate(plate);
  if(!validPlate(plate))throw Error('Ingresá una patente como AB 123 CD o ABC 123.');
  const car={model:selected.id,color:color.toLowerCase(),plate};
  if(year===null)car.year=null;
  else if(year!==undefined && year!==''){
    car.year=validYear(year);
    if(car.year===undefined)throw Error('Ingresá un año entre 1900 y '+(new Date().getFullYear()+1)+'.');
  }
  return car;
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

function detailsChanged(before,after,fromVehicle=false){
  return plateOf(before)!==plateOf(after) || before.vehicleModelKey!==after.vehicleModelKey ||
    before.vehicleColor!==after.vehicleColor || before.vehicleYear!==after.vehicleYear ||
    displayCar(before,fromVehicle).year!==displayCar(after,fromVehicle).year;
}

// One transaction changes the assignment in both directions. Never replace
// the vehicle document, since it may also carry service dates and mileage.
export async function assignVehicle({tx,ref,stamp,profile,previous,car,targetId}){
  const driverRef=ref('choferes',profile.id);
  const fresh=(await tx.get(driverRef)).data();
  const changed=()=>{throw Error('Cambió la asignación. Volvé a abrir Editar chofer y revisá el auto.');};
  if(!fresh || vehicleId(fresh)!==vehicleId(profile) || detailsChanged(profile,fresh) ||
     (fresh.authUid||fresh.uid||profile.id)!==(profile.authUid||profile.uid||profile.id))changed();
  const oldId=vehicleId(fresh)||previous?.id;
  const oldRef=oldId && ref('vehiculos',oldId);
  const old=oldRef && (await tx.get(oldRef)).data();
  if(old && (!matches(old,profile)||(!vehicleId(fresh) && !owners(old).length)))changed();
  if(previous && (!old || previous.id!==oldId || detailsChanged(previous,old,true)))changed();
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
    // A colour-only edit must keep the year of this plate. Never copy the
    // driver's previous year to a different car, or undo an explicit clear.
    const prior=target?.vehicleYear===null?null:displayCar(target,true).year??
      (plateOf(fresh)===car.plate?displayCar(fresh).year:undefined);
    const year=car.year===undefined?prior:car.year;
    if(year!==undefined)fields.vehicleYear=year;
    const uid=fresh.authUid||fresh.uid||profile.id;
    const name=fresh.displayName||fresh.nombreCompleto||fresh.nombre||'Chofer';
    const {brand}=modelOf(car.model);
    tx.set(targetRef,{...fields,plate:car.plate,marca:brand,modelo:fields.vehicleDisplayName,
      nombre:fields.vehicleDisplayName,color:paints[car.color]??car.color,currentDriverUid:uid,currentDriverDocumentId:profile.id,
      currentDriverName:name,driverUid:uid,driverId:profile.id,driverName:name,isAssigned:true,...stamp},{merge:true});
  }
  if(fresh.vehicleYear!=null && fields.vehicleYear===undefined)fields.vehicleYear=null;
  tx.update(driverRef,{...fields,vehicleId:id,vehiculoId:id,assignedVehicleId:id,...stamp});
}

// Only keep the last display hint. Offline startup must never show a plate
// left over from another account, nor use the hint to make an assignment.
const cacheKey='explora:car:v1';
export function storedCar(uid){
  try{
    const saved=JSON.parse(localStorage.getItem(cacheKey));
    if(saved?.uid===uid)return validateCar({...saved.car,year:saved.car.year??undefined});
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
