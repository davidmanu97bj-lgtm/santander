import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mountDriverService} from '../driver-service.js';
import {driverIndicator,driverHelp} from '../cashbox-efficiency.js';
const driverMeaning=box=>driverHelp(box).meaning;

test('Los rangos coinciden con el porcentaje visible, incluido el 100% cuando ya hay ingresos',()=>{
  for(const [fuelCents,band] of [[11000,'low'],[10000,'low'],[4510,'low'],[4500,'normal'],[3010,'normal'],[3000,'high'],[0,'high']]){
    assert.equal(driverHelp({revenue:100,fuelCents,washCents:0,expenses:200}).band,band);
  }
  assert.equal(driverHelp({revenue:1000,fuelCents:30003,washCents:0}).band,'high');
  assert.equal(driverHelp({revenue:1000,fuelCents:0,washCents:45004}).band,'normal');
  assert.equal(driverHelp({revenue:0,fuelCents:200,washCents:0}).band,null);
  assert.equal(driverHelp(null).band,null);
  assert.equal(driverHelp({revenue:850}).band,null);
});

test('La ayuda explica el mismo rendimiento que la patente, aun sin ingresos o con gastos superiores',()=>{
  const box={revenue:25000,fuelCents:754880,washCents:100000};
  assert.match(driverIndicator(box),/65,8%/);
  assert.ok(driverMeaning(box).includes('$65,8'));
  assert.match(driverMeaning({...box,revenue:0}),/primer viaje/);
  assert.match(driverMeaning({...box,fuelCents:0,washCents:0}),/no registraste gastos/);
  assert.match(driverMeaning({...box,revenue:8548.8}),/toda la recaudación/);
  assert.match(driverMeaning({...box,revenue:5000}),/Gastaste más/);
  assert.doesNotMatch(driverMeaning({revenue:5000}),/Gastaste más|no registraste/);
});

test('El porcentaje abre su propia ayuda y no forma parte del botón para girar el auto',()=>{
  const page=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const spin=page.match(/<button\b[^>]*id="cbCarSpin"[^>]*>[^]*?<\/button>/)?.[0];
  const trigger=page.match(/<button\b[^>]*id="cbEfficiency"[^>]*>/)?.[0];
  assert.ok(spin && trigger);
  assert.doesNotMatch(spin,/id="cbEfficiency"/);
  for(const attr of ['type="button"','data-cb="efficiency"','aria-haspopup="dialog"','aria-controls="cbEfficiencyHelp"'])
    assert.ok(trigger.includes(attr),attr);
  const dialog=page.match(/<dialog\b[^>]*id="cbEfficiencyHelp"[^>]*>[^]*?<\/dialog>/)?.[0];
  assert.ok(dialog);
  assert.match(dialog,/id="cbEfficiencyDone"/);
  assert.match(dialog,/nafta|combustible/i);
  assert.match(dialog,/lavad/i);
  assert.match(dialog,/Los demás gastos no cuentan/);
  assert.match(dialog,/Malo.*Menos del 55%/);
  assert.match(dialog,/Normal.*55% a 69,9%/);
  assert.match(dialog,/Muy bueno.*70% o más/);
  assert.doesNotMatch(dialog,/aeropuerto|40 km/i);
});

test('La ayuda cierra al confirmar o tocar el fondo y se desactiva al salir de la caja',t=>{
  class Control extends EventTarget {
    open=false;
    classList={add(){},remove(){}};
    setAttribute(){}
    append(child){child.parentNode=this;}
    focus(){}
    showModal(){this.open=true;}
    close(){this.open=false;this.dispatchEvent(new Event('close'));}
    getBoundingClientRect(){return {left:20,top:20,right:240,bottom:320};}
    tap(x=100){this.dispatchEvent(Object.assign(new Event('click'),{clientX:x,clientY:70}));}
  }
  const controls=new Map();
  const get=selector=>{
    if(!controls.has(selector))controls.set(selector,new Control());
    return controls.get(selector);
  };
  const root=Object.assign(new Control(),{querySelector:get});
  const globals={document:new Control(),matchMedia:()=>({matches:true}),MutationObserver:class{observe(){} disconnect(){}}};
  for(const [name,value] of Object.entries(globals)){
    const original=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>{if(original)Object.defineProperty(globalThis,name,original);else delete globalThis[name];});
  }
  const service=mountDriverService(root,null);
  const trigger=get('#cbEfficiency'),help=get('#cbEfficiencyHelp');
  trigger.tap();
  assert.equal(help.open,true);
  assert.equal(get('#cbTripDialog').open,false);
  help.tap();
  assert.equal(help.open,true);
  get('#cbEfficiencyDone').tap();
  assert.equal(help.open,false);
  trigger.tap();
  help.tap(1);
  assert.equal(help.open,false);
  trigger.tap();
  service.dispose();
  assert.equal(help.open,false);
  trigger.tap();
  assert.equal(help.open,false);
});
