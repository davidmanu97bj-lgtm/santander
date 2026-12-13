import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountRentalDestination,rentalSuggestions} from '../rental-destination-picker.js';

function fixture(t,maps) {
  class Field extends EventTarget {
    children=[];
    attrs={};
    value='';
    classList={toggle() {},remove() {}};
    setAttribute(k,v) {this.attrs[k]=v;}
    getAttribute(k) {return this.attrs[k];}
    append(node) {this.children.push(node);}
    replaceChildren() {this.children=[];}
    contains(node) {return this.children.includes(node);}
    querySelector() {return this.children[0];}
    click() {this.onclick({detail:0});}
    emit(type,data={}) {this.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),data));}
    focus() {this.emit('focus');}
    blur() {}
  }
  const controller=new AbortController();
  const doc=globalThis.document,win=globalThis.window;
  globalThis.document=Object.assign(new Field(),{createElement:()=>new Field()});
  globalThis.window=new Field();
  t.after(()=>{
    controller.abort();
    globalThis.document=doc;
    globalThis.window=win;
  });
  const input=new Field(),field=new Field(),clear=new Field(),matches=new Field(),changes=[];
  input.placeholder='Buscar en Google Maps';
  field.append(input);
  mountRentalDestination({input,field,clear,matches,maps,signal:controller.signal,onChange:p=>changes.push(p)});
  const type=value=>{input.value=value;input.emit('input');};
  return {input,clear,matches,changes,type};
}

for (const [mode,maps] of [['prueba',undefined],['app real',async()=>({places:[]})]]) {
  test('Se conserva Buscar en Google Maps en '+mode,t=>{
    assert.equal(fixture(t,maps).input.placeholder,'Buscar en Google Maps');
  });
}

test('Uber es una opción de la lista inicial y se puede buscar sin Google',()=>{
  assert.ok(rentalSuggestions('').length>1);
  for (const q of ['', 'u', 'UB', 'ube', ' Uber '])
    assert.deepEqual(rentalSuggestions(q)[0],{id:'uber',label:'Uber',source:'custom'});
  assert.ok(!rentalSuggestions('aerop').some(r=>r.id==='uber'));
});

test('Volver al texto escrito permite seleccionar con Enter y corregir con Uber',t=>{
  const {input,clear,matches,changes,type}=fixture(t);
  type('aerop');
  document.emit('pointerdown');
  assert.equal(matches.children.length,0);
  input.focus();
  assert.ok(matches.children.length);
  input.emit('keydown',{key:'Enter'});
  assert.match(input.value,/Aeropuerto Internacional/);
  assert.equal(changes.at(-1).source,'catalog');
  assert.equal(matches.children.length,0);
  clear.emit('click');
  assert.equal(changes.at(-1),null);
  type('uber');
  input.emit('keydown',{key:'Enter'});
  assert.equal(changes.at(-1).id,'uber');
  input.emit('input');
  assert.equal(changes.at(-1).id,'uber');
});

test('Un toque conserva el resultado original aun si llega Maps. Un deslizamiento no selecciona',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const google=Promise.withResolvers();
  const {input,matches,changes,type}=fixture(t,()=>google.promise);
  type('aerop');
  t.mock.timers.tick(150);
  const opt=matches.children[0];
  const touch={pointerId:2,pointerType:'touch',button:0,clientX:21,clientY:40};
  opt.onpointerdown(touch);
  opt.onpointermove({...touch,clientY:95});
  opt.onpointerup(touch);
  opt.onclick({detail:1});
  assert.equal(changes.length,0);
  opt.onpointerdown(touch);
  google.resolve({places:[{id:'g1',label:'Aeropuerto de prueba',country:'AR'}]});
  await Promise.resolve();
  assert.equal(matches.children[0],opt);
  opt.onpointerup(touch);
  opt.onclick({detail:1});
  assert.equal(changes.length,1);
  assert.equal(changes[0].source,'catalog');
  assert.equal(input.value,changes[0].label);
  assert.equal(matches.children.length,0);
});

test('El resultado de Google se selecciona al soltar y una búsqueda antigua no pisa Uber',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const waiting=Promise.withResolvers();
  const {input,clear,matches,changes,type}=fixture(t,async({query})=>
    query==='hotelqa' ? {places:[{id:'g1',label:'Hotel del Río',country:'AR'}]} : waiting.promise);
  type('hotelqa');t.mock.timers.tick(150);
  await Promise.resolve();
  const opt=matches.children.find(item=>item.textContent==='Hotel del Río');
  const touch={pointerId:7,pointerType:'touch',button:0,clientX:5,clientY:10};
  opt.onpointerdown(touch);
  opt.emit('touchend',{touches:[],changedTouches:[touch]});
  assert.equal(changes.at(-1).source,'google');
  assert.equal(input.value,'Hotel del Río');
  clear.emit('click');
  type('xyz');t.mock.timers.tick(150);
  type('uber');matches.children[0].click();
  waiting.resolve({places:[{id:'g2',label:'Otro hotel',country:'AR'}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(input.value,'Uber');
  assert.equal(matches.children.length,0);
});
