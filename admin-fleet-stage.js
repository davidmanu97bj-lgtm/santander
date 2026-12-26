import {displayCar} from './fleet.js?v=20261214-tablero';
import {carStage} from './vehicle-editor.js?v=20261214-ayuda';

// The desktop workspace resolves the assignment from the vehicle record.
// Practice accounts and older profiles may only have a display name and plate.
function assignedCar(driver){
  if(!driver)return null;
  if('vehicle3d' in driver)return driver.vehicle3d;
  const vehicle=driver.vehicle;
  if(!vehicle)return displayCar(driver);
  return displayCar({...vehicle,
    vehicleModelKey:vehicle.vehicleModelKey||vehicle.model||driver.vehicleModelKey,
    vehicleColor:vehicle.vehicleColor||vehicle.color||driver.vehicleColor,
    patente:vehicle.patente||vehicle.plate||driver.patente
  },true);
}

export function mountFleetStage(button,{allowCompact=false}={}){
  if(!button?.querySelector?.('canvas') || typeof matchMedia!=='function')return {show(){},dispose(){}};
  const mobile=matchMedia('(max-width: 740px), (pointer: coarse) and (max-height: 540px) and (max-width: 980px)');
  const stage=carStage(button,matchMedia('(prefers-reduced-motion: reduce)'),refresh);
  const overlays='.modal,[role="dialog"][aria-modal="true"]:not(dialog)';
  let vehicle=null,disposed=false,inView=typeof IntersectionObserver==='undefined';
  function refresh(){
    if(disposed)return;
    button.hidden=(!allowCompact&&mobile.matches) || !vehicle?.model;
    if(button.hidden){
      button.removeAttribute('data-fleet-model');
      stage.show(null);
      return;
    }
    button.setAttribute('data-fleet-model',vehicle.model);
    const paused=!inView || document.hidden ||
      !!document.querySelector('dialog[open],:is('+overlays+'):not(.hidden):not([hidden])');
    if(!paused)stage.show(vehicle);
    stage.setSuspended(paused);
  }

  // Avoid creating a graphics context before the overview comes into view.
  const viewport=inView ? null : new IntersectionObserver(([entry])=>{
    inView=entry.isIntersecting;
    refresh();
  });
  viewport?.observe(button);
  const dialogs=new MutationObserver(refresh);
  dialogs.observe(document.body,{subtree:true,attributeFilter:['open']});
  for(const overlay of document.querySelectorAll(overlays)){
    dialogs.observe(overlay,{attributeFilter:['hidden','class']});
  }
  mobile.addEventListener('change',refresh);
  document.addEventListener('visibilitychange',refresh);
  refresh();
  return {
    show(driver){
      if(disposed)return;
      vehicle=assignedCar(driver);
      refresh();
    },
    dispose(){
      if(disposed)return;
      disposed=true;
      dialogs.disconnect();
      viewport?.disconnect();
      mobile.removeEventListener('change',refresh);
      document.removeEventListener('visibilitychange',refresh);
      stage.dispose();
      button.hidden=button.disabled=true;
      button.removeAttribute('data-fleet-model');
      button.removeAttribute('aria-label');
      vehicle=null;
    }
  };
}
