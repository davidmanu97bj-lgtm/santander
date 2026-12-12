import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildCar} from '../driver-cruze.js';
import {mountDriverService} from '../driver-service.js';

test('el Cruze tiene una malla finita con índices de 16 bits y matrícula visible',()=>{
  const {vertices,indices}=buildCar();
  assert.ok(vertices.length/10>10000 && vertices.length/10<65536);
  assert.ok(vertices.every(Number.isFinite));
  assert.ok(indices instanceof Uint16Array);
  assert.ok(indices.every(i=>i<vertices.length/10));
  const page=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  assert.match(page,/class="cb-car-caption">Cruze AB893QO/);
  assert.equal(page.match(/data-cb="serviceForm"/g).length,1);
  assert.match(page,/<dialog id="cbTripDialog"[\s\S]*?data-cb="serviceForm"[\s\S]*?data-cb="charge"[\s\S]*?<\/dialog>/);
});

test('el servicio funciona antes de descargar la animación y conserva el borrador al volver',t=>{
  class Element extends EventTarget {
    classList={remove(){},add(){}};
    attributes={};
    setAttribute(name,value){ this.attributes[name]=value; }
    append(child){ child.parentNode=this; }
    showModal(){this.open=true;}
    close(){this.open=false;this.dispatchEvent(new Event('close'));}
    focus(){this.focused=true;}
  }
  const root=new Element();
  const fields=new Map();
  const get=key=>{
    if(!fields.has(key)) fields.set(key,new Element());
    return fields.get(key);
  };
  root.querySelector=get;
  let frameCanceled=false;
  const globals={document:new Element(),matchMedia:()=>({matches:true}),
    MutationObserver:class {observe(){} disconnect(){}},
    requestAnimationFrame:()=>42,cancelAnimationFrame:id=>{frameCanceled=id===42;}};
  for(const [key,value] of Object.entries(globals)){
    const original=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>{if(original) Object.defineProperty(globalThis,key,original); else delete globalThis[key];});
  }
  const service=mountDriverService(root);
  const dialog=get('#cbTripDialog'),open=get('#cbOpenService'),origin=get('#cb-origin');
  const tap=el=>el.dispatchEvent(new Event('click'));
  tap(open);
  assert.equal(dialog.open,true);
  assert.equal(origin.focused,true);
  origin.value='Puerto Iguazú';
  tap(get('#cbTripDismiss'));
  assert.equal(dialog.open,false);
  tap(open);
  assert.equal(origin.value,'Puerto Iguazú');
  root.dispatchEvent(new Event('cb-service-saved'));
  assert.equal(dialog.open,false);
  assert.equal(get('[data-cb="serviceNotice"]').parentNode,get('.cb-service-status'));
  service.dispose();
  tap(open);
  assert.equal(dialog.open,false);
  assert.equal(frameCanceled,true);
});
