import {models,paints,modelOf,displayCar,cleanPlate,validPlate,validateCar,findVehicle} from './fleet.js?v=20261214-flota';

export function carStage(stage,reduced,onReady=()=>{}){
  const caption=stage.querySelector?.('.cb-car-caption');
  let current,controller,car,frame;
  function release(){
    controller?.abort();
    if(frame)cancelAnimationFrame(frame);
    car?.dispose();
    car=null;
    current=null;
  }
  function show(value){
    const model=modelOf(value?.model);
    const plate=validPlate(value?.plate)?value.plate:'';
    const key=model?[model.id,value.color,plate].join('/'):'';
    if(current===key)return;
    release();
    current=key;
    const label=[model?.name,plate].filter(Boolean).join(' · ')||'Sin auto asignado';
    if(caption)caption.textContent=label;
    stage.setAttribute('aria-label',label);
    stage.disabled=true;
    stage.classList.add('cb-model-unavailable');
    if(!model)return;
    controller=new AbortController();
    const {signal}=controller;
    frame=requestAnimationFrame(async()=>{
      try{
        const {mountCruze}=await import('./driver-cruze.js?v=20261214-flota');
        if(signal.aborted)return;
        car=mountCruze(stage,reduced,signal,{model:model.id,color:value.color,plate});
        stage.classList.remove('cb-model-unavailable');
        stage.disabled=false;
        stage.setAttribute('aria-label','Girar el Chevrolet '+label+' en 3D');
        onReady();
      }catch{
        if(!signal.aborted)stage.setAttribute('aria-label',label+' · Vista 3D no disponible');
      }
    });
  }
  return {show,dispose:release,setSuspended:flag=>car?.setSuspended(flag)};
}

export function vehicleEditor(root){
  const field=key=>root.querySelector('[data-fleet="'+key+'"]');
  const model=field('model'),paint=field('paint'),plate=field('plate'),details=field('details');
  const preview=carStage(field('stage'),matchMedia('(prefers-reduced-motion: reduce)'));
  for(const item of models)model.add(new Option(item.name,item.id));
  for(const [key,name] of Object.entries(paints))paint.add(new Option(name,key));
  let selected,previous,dirty=false;
  function update(){
    const hasModel=Boolean(model.value);
    details.hidden=!hasModel;
    paint.disabled=plate.disabled=!hasModel;
    field('swatch').dataset.color=paint.value;
    const tag=cleanPlate(plate.value);
    preview.show(hasModel?{model:model.value,color:paint.value,plate:tag}:null);
  }
  model.onchange=()=>{
    dirty=true;
    paint.value=modelOf(model.value)?.color||'';
    update();
  };
  paint.onchange=()=>{dirty=true;update();};
  plate.oninput=()=>{dirty=true;update();};
  function reset(profile,vehicles=[]){
    selected=profile;
    previous=profile && findVehicle(profile,vehicles);
    const car=displayCar(previous||profile,Boolean(previous));
    model.value=car.model;
    paint.value=car.color;
    plate.value=car.plate;
    model.options[0].text=previous||car.plate?'Quitar asignación':'Sin auto asignado';
    dirty=false;
    update();
  }
  return {
    reset,
    read(id){
      if(selected?.id!==id)throw Error('Volvé a seleccionar el chofer.');
      if(!dirty)return null;
      const car=model.value?validateCar({model:model.value,color:paint.value,plate:plate.value}):null;
      if(!car && !selected)return null;
      return {car,profile:selected,previous};
    },
    dispose:preview.dispose
  };
}
