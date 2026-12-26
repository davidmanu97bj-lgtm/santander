import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildCar} from '../driver-cruze.js';
import {mountDriverService} from '../driver-service.js';

test('la caja y sus diálogos conservan el tema claro incluso en teléfonos con tema oscuro',()=>{
  const css=['driver-studio','driver-remittance','driver-service','driver-cashbox-ui']
    .map(name=>readFileSync(new URL('../'+name+'.css',import.meta.url),'utf8')).join('\n');
  assert.match(css,/#driverCashbox\s*\{\s*color-scheme:\s*only light;/);
  assert.match(css,/--cb-face:\s*#fff;/);
  assert.doesNotMatch(css,/prefers-color-scheme|color-scheme:\s*(?:only )?dark|filter:\s*invert\(1\)/i);
  assert.match(css,/#cbTripDialog\s*\{[^}]+background:var\(--cb-face\)/);
  assert.match(css,/\.cb-remittance\s*\{[^}]+background:var\(--cb-face\)/);
  assert.match(css,/\.cb-secondary\[data-paid\]\s*\{[^}]+var\(--cb-sub\)/);
});

test('el aviso de mejoras reemplaza el auto solo en la cabecera del chofer',()=>{
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const css=readFileSync(new URL('../driver-service.css',import.meta.url),'utf8');
  const header=html.match(/<section class="cb-showroom"[^]*?<\/section>/)[0];
  assert.doesNotMatch(header,/cbCarMotion|cb-rotate|cbCarSpin|<canvas/);
  assert.match(header,/id="cbOpenService"[^]*?class="cb-roadwork"[^]*?Estamos mejorando <b>EXPLORA<\/b>/);
  assert.match(header,/más información para facilitar tu trabajo y ayudarte a tomar mejores decisiones cada día\./);
  assert.match(header,/class="cb-car-caption"[^]*?class="cb-car-plate"/);
  assert.match(html,/id="fleetEditor"[^]*?data-fleet="stage"[^]*?<canvas/);
  assert.doesNotMatch(css,/#cbCarMotion|\.cb-rotate/);
  assert.match(css,/\.cb-car-caption\s*\{[^}]+text-align:center;/);
});

test('cada importe de Mi caja ocupa una fila completa, con el monto a la derecha',()=>{
  const css=readFileSync(new URL('../driver-studio.css',import.meta.url),'utf8');
  assert.match(css,/\.cb-card\.cb-wallet \.cb-row\s*\{[^}]+grid-column:1 \/ -1;[^}]+justify-content:space-between;/);
  assert.match(css,/\.cb-wallet \.cb-row > strong\s*\{[^}]+text-align:right;/);
});

test('el Cruze tiene una malla finita con índices de 16 bits y matrícula visible',()=>{
  const {vertices,indices}=buildCar();
  assert.ok(vertices.length/10>10000 && vertices.length/10<65536);
  assert.ok(vertices.every(Number.isFinite));
  assert.ok(indices instanceof Uint16Array);
  assert.ok(indices.every(i=>i<vertices.length/10));
  // Inspect the actual geometry for the blue band and dark plate lettering
  // in camera coordinates, looking first at the front and then the rear.
  const plates=[-1,1].map(sign=>{
    const lettering=[],blue=[];
    for(let i=0;i<vertices.length;i+=10){
      if(sign*vertices[i]<2.30 || vertices[i+9]!==4) continue;
      const pixel=Array.from(vertices.subarray(i+6,i+9),f=>Math.round(f*255)).join(',');
      const pt=[-sign*vertices[i+2],vertices[i+1]];
      if(pixel==='10,17,23')lettering.push(pt);
      if(pixel==='7,86,166')blue.push(pt);
    }
    assert.equal(blue.length,4);
    assert.ok(lettering.length>120);
    assert.ok(Math.min(...blue.map(pt=>pt[1]))>Math.max(...lettering.map(pt=>pt[1])));
    return lettering.map(pt=>pt[0]);
  });
  assert.deepEqual(plates[0],plates[1]);
  const model=readFileSync(new URL('../driver-cruze.js',import.meta.url),'utf8');
  assert.match(model,/'AB893QO'/);
  assert.match(model,/'REPUBLICA ARGENTINA'/);
  assert.doesNotMatch(model,/Pausar movimiento|Activar movimiento|cbCarMotion/);
  const page=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  assert.equal(page.match(/data-cb="serviceForm"/g).length,1);
  assert.match(page,/<dialog id="cbTripDialog"[\s\S]*?data-cb="serviceForm"[\s\S]*?data-cb="charge"[\s\S]*?<\/dialog>/);
});

test('el servicio mantiene vehículo, patente y borrador sin cargar la animación',()=>{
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
  const service=mountDriverService(root);
  assert.equal(get('.cb-car-caption').textContent,'Cruze 1.4');
  assert.equal(get('.cb-car-plate').textContent,'AB893QO');
  service.setVehicle({model:'spin-lt',plate:'AAA111'});
  assert.equal(get('.cb-car-caption').textContent,'Spin');
  assert.equal(get('.cb-car-plate').textContent,'AAA111');
  service.setVehicle(null);
  assert.equal(get('.cb-car-caption').textContent,'Sin auto asignado');
  assert.equal(get('.cb-car-plate').textContent,'');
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
  assert.equal(fields.has('#cbCarSpin'),false);
});

test('El teclado móvil se ajusta al terminar la animación y solo desplaza el diálogo del chofer',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const source=readFileSync(new URL('../mobile-viewport.js',import.meta.url),'utf8');
  const styles={},scrolls=[];
  const visualViewport=Object.assign(new EventTarget(),{height:812,offsetTop:0,scale:1});
  const dialog={getBoundingClientRect:()=>({top:40,bottom:340}),scrollBy:(x,y)=>scrolls.push(y)};
  const field={
    closest:s=>s.includes('#driverCashbox') ? {} : null,
    matches:s=>s.startsWith('input'),
    getBoundingClientRect:()=>({top:330,bottom:375})
  };
  const document=Object.assign(new EventTarget(),{
    activeElement:field,querySelector:()=>dialog,
    documentElement:{clientHeight:812,style:{setProperty:(name,value)=>{styles[name]=value;}}}
  });
  const window={visualViewport,matchMedia:()=>({matches:true}),scrollBy(){assert.fail('Se desplazó el fondo');}};
  runInNewContext(source,{document,window,setTimeout,clearTimeout,requestAnimationFrame:f=>setTimeout(f,16),cancelAnimationFrame:clearTimeout});
  for (const height of [700,515,365,395,360]) {
    visualViewport.height=height;
    visualViewport.offsetTop=10;
    visualViewport.dispatchEvent(new Event('resize'));
    visualViewport.dispatchEvent(new Event('scroll'));
    t.mock.timers.tick(24);
  }
  assert.deepEqual(scrolls,[]);
  assert.deepEqual(styles,{});
  t.mock.timers.tick(110);
  t.mock.timers.tick(16);
  assert.equal(styles['--explora-visible-height'],'360px');
  assert.equal(styles['--explora-viewport-top'],'10px');
  assert.equal(styles['--explora-keyboard-inset'],'0px');
  assert.deepEqual(scrolls,[43]);
});
