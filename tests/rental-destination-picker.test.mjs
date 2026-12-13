import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountRentalDestination,rentalSuggestions} from '../rental-destination-picker.js';

function fixture(t,maps,uid) {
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
  const picker=mountRentalDestination({uid,input,field,clear,matches,maps,signal:controller.signal,onChange:p=>changes.push(p)});
  const type=value=>{input.value=value;input.emit('input');};
  return {input,clear,matches,changes,type,picker};
}

for (const [mode,maps] of [['prueba',undefined],['app real',async()=>({places:[]})]]) {
  test('Se conserva Buscar en Google Maps en '+mode,t=>{
    assert.equal(fixture(t,maps).input.placeholder,'Buscar en Google Maps');
  });
}

test('Destino vacío no despliega sugerencias al enfocar, borrar, tocar o presionar Enter',t=>{
  const {input,matches,clear,type,changes}=fixture(t);
  input.focus(); input.emit('click');
  for(const q of ['', '   ', '  \t ']) {
    type(q);
    input.emit('keydown',{key:'ArrowDown'});
    input.emit('keydown',{key:'Enter'});
    assert.equal(input.getAttribute('aria-expanded'),'false');
    assert.deepEqual(rentalSuggestions(q),[]);
    assert.equal(matches.children.length,0);
  }
  assert.equal(changes.length,0);
  type('u');matches.children[0].click();
  clear.emit('click');
  assert.equal(input.value,'');
  assert.equal(input.getAttribute('aria-expanded'),'false');
  assert.equal(matches.children.length,0);
  assert.equal(changes.at(-1),null);
});

test('Uber aparece al escribir desde la primera letra',()=>{
  for (const q of ['u', 'UB', 'ube', ' Uber '])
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

function mockStorage(t,storage){
  const prev=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage});
  t.after(()=>{if(prev) Object.defineProperty(globalThis,'localStorage',prev);else delete globalThis.localStorage;});
}

test('Solo destinos elegidos y coincidentes, primero el más reciente, sin duplicados ni cruces de choferes',t=>{
  const store=new Map();
  const storage={getItem:key=>store.get(key),setItem:(key,v)=>store.set(key,v),removeItem:key=>store.delete(key)};
  mockStorage(t,storage);
  const choose=fixture(t,undefined,'uno');
  choose.type('catar');
  const names=choose.matches.children.map(o=>o.textContent);
  assert.ok(names.length>=2);
  choose.matches.children[1].click();
  choose.type('aerop');choose.matches.children[0].click();
  choose.type('catar');
  assert.equal(choose.matches.children[0].textContent,names[1]);
  choose.matches.children[0].click();
  const reload=fixture(t,undefined,'uno');
  reload.input.focus();
  assert.equal(reload.matches.children.length,0);
  reload.type('catar');
  const labels=reload.matches.children.map(o=>o.textContent);
  assert.equal(labels[0],names[1]);
  assert.equal(labels.filter(s=>s===names[1]).length,1);
  assert.ok(!labels.some(s=>s.startsWith('Aeropuerto Internacional de Puerto')));
  reload.type('ub');assert.equal(reload.matches.children[0].textContent,'Uber');
  reload.type(' ');
  assert.equal(reload.matches.children.length,0);
  const other=fixture(t,undefined,'dos');
  other.type('catar');
  assert.equal(other.matches.children[0].textContent,names[0]);
  reload.picker.clearRecent();
  assert.equal(store.size,0);
});

test('Un destino elegido en Maps se encuentra sin tildes y sin red antes que los destinos nuevos',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const store=new Map();
  mockStorage(t,{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)});
  const place={id:'g1',label:'Hotel del Río · Puerto Iguazú',country:'AR',coordinates:[0,0]};
  const maps=async()=>({places:[place]});
  const a=fixture(t,maps,'uno');
  a.type('nuevomaps');t.mock.timers.tick(150);
  await Promise.resolve();
  a.matches.children.find(o=>o.textContent===place.label).click();
  assert.doesNotMatch([...store.values()].join(''),/coordinates|nuevomaps/);
  const b=fixture(t,undefined,'uno');
  b.type('rio');
  assert.equal(b.matches.children[0].textContent,place.label);
  const c=fixture(t,maps,'uno');
  c.type('hotel');
  const first=c.matches.children[0];
  assert.equal(first.textContent,place.label);
  t.mock.timers.tick(150);await Promise.resolve();
  assert.equal(c.matches.children[0],first);
  assert.equal(c.matches.children.filter(o=>o.textContent===place.label).length,1);
  first.click();
  c.type('Ho');
  assert.equal(c.changes.at(-1),null);
});

test('Borrar la consulta también descarta la respuesta tardía de Maps',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const waiting=Promise.withResolvers();
  const {input,matches,type}=fixture(t,()=>waiting.promise);
  type('hotel');t.mock.timers.tick(150);
  type('');
  waiting.resolve({places:[{id:'tarde',label:'Hotel Tardío',country:'AR'}]});
  await Promise.resolve();
  assert.equal(matches.children.length,0);
  assert.equal(input.getAttribute('aria-expanded'),'false');
});

test('Si el navegador no permite guardar, la prioridad sigue funcionando durante el uso de la app',t=>{
  mockStorage(t,{getItem(){throw Error('Privado');},setItem(){throw Error('Cuota');}});
  const {matches,type}=fixture(t,undefined,'chofer');
  type('catar');
  const second=matches.children[1];
  second.click();
  type('catar');
  assert.equal(matches.children[0].textContent,second.textContent);
});
