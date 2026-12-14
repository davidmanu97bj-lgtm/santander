import {models,paints,paintHex,modelOf,displayCar,cleanPlate,validPlate,validateCar,findVehicle} from './fleet.js?v=20261214-tablero';

export function carStage(stage,reduced,onReady=()=>{}){
  const labels=stage.closest?.('.cb-car-stage')||stage;
  const caption=labels.querySelector?.('.cb-car-caption');
  const plateTag=labels.querySelector?.('.cb-car-plate');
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
    const key=[model?.id,value?.color,plate].join('/');
    if(current===key)return;
    release();
    current=key;
    const label=[model?.name,plate].filter(Boolean).join(' · ')||'Sin auto asignado';
    if(caption)caption.textContent=plateTag && plate ? model?.name||'' : label;
    if(plateTag)plateTag.textContent=plate;
    stage.setAttribute('aria-label',label);
    stage.disabled=true;
    stage.classList.add('cb-model-unavailable');
    if(!model)return;
    controller=new AbortController();
    const {signal}=controller;
    frame=requestAnimationFrame(async()=>{
      try{
        const {mountCruze}=await import('./driver-cruze.js?v=20261214-tablero');
        if(signal.aborted)return;
        car=mountCruze(stage,reduced,signal,{model:model.id,color:value.color,plate});
        stage.classList.remove('cb-model-unavailable');
        stage.disabled=false;
        const brand=label.startsWith(model.brand+' ')?'':model.brand+' ';
        stage.setAttribute('aria-label','Girar el '+brand+label+' en 3D');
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
  const year=field('year'),custom=field('custom'),swatch=field('swatch');
  const preview=carStage(field('stage'),matchMedia('(prefers-reduced-motion: reduce)'));
  for(const item of models)model.add(new Option(item.name,item.id));
  for(const [key,name] of Object.entries(paints))paint.add(new Option(name,key));
  paint.add(new Option('Otro tono','custom'));
  let selected,previous,dirty=false,initialYear,initialPlate;
  const color=()=>paint.value==='custom'?custom.value:paint.value;
  function update(){
    const hasModel=Boolean(model.value);
    details.hidden=!hasModel;
    year.disabled=paint.disabled=plate.disabled=!hasModel;
    custom.hidden=custom.disabled=!hasModel||paint.value!=='custom';
    swatch.style.backgroundColor=paintHex(color())||'';
    const tag=cleanPlate(plate.value);
    preview.show(hasModel?{model:model.value,color:color(),plate:tag}:null);
  }
  model.onchange=()=>{
    dirty=true;
    if(!paint.value)paint.value=modelOf(model.value)?.color||'';
    update();
  };
  paint.onchange=()=>{
    dirty=true;
    if(paint.value!=='custom')custom.value=paintHex(paint.value);
    update();
  };
  // Update the swatch while dragging, and the mesh when the picker commits.
  custom.oninput=()=>{dirty=true;swatch.style.backgroundColor=custom.value;};
  custom.onchange=()=>{dirty=true;update();};
  year.oninput=()=>{dirty=true;};
  plate.oninput=()=>{dirty=true;update();};
  function reset(profile,vehicles=[]){
    selected=profile;
    previous=profile && findVehicle(profile,vehicles);
    const car=displayCar(previous||profile,Boolean(previous));
    model.value=car.model;
    initialYear=car.year;
    initialPlate=car.plate;
    year.value=initialYear??'';
    custom.value=paintHex(car.color)||paintHex('blanco');
    paint.value=car.color.startsWith('#')?'custom':car.color;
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
      const car=model.value?validateCar({model:model.value,color:color(),plate:plate.value,
        year:year.value.trim()||(initialYear && cleanPlate(plate.value)===initialPlate?null:undefined)}):null;
      if(!car && !selected)return null;
      return {car,profile:selected,previous};
    },
    dispose:preview.dispose
  };
}
