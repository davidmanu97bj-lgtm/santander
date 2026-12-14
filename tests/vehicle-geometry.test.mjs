import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildCar} from '../driver-cruze.js';
import {models} from '../fleet.js';

// Check the actual meshes, not just the names shown alongside the turntable.
const dimensions = new Map([
  // Distance between wheel centres in metres, expected paint and sample plate.
  ['cruze-ltz',[2.700,'dfe4e8','AB 012 CD']],
  ['onix-lt',[2.600,'90969b','EF345GH']],
  ['spin-lt',[2.620,'122f56','ij 678 kl']],
  ['prisma',[2.528,'90969b','MN901OP']],
  ['cruze-18',[2.685,'dfe4e8','QRS 234']],
  ['cruze-lt',[2.700,'90969b','TU567VW']]
]);
const rgb=(v,i)=>[6,7,8].map(d=>Math.round(v[i+d]*255).toString(16).padStart(2,'0')).join('');

test('los seis Chevrolet respetan la batalla, el color inicial y los límites de WebGL móvil',()=>{
  const meshes=new Set();
  assert.equal(models.length,dimensions.size);
  for(const {id} of models){
    const [base,paint,plate]=dimensions.get(id);
    const {vertices:v,indices}=buildCar({model:id,plate});
    assert.ok(v.length/10<65536&&v.every(Number.isFinite),id);
    assert.ok(indices instanceof Uint16Array&&indices.every(k=>k<v.length/10),id);
    meshes.add(indices.length);
    let hubs=0,offset=0,panels=0,upper=0,front=0,rear=0;
    for(let i=0;i<v.length;i+=10){
      const x=v[i],y=v[i+1],material=v[i+9];
      if(material===1&&rgb(v,i)===paint)panels++;
      if(material===2&&y>1.46)upper++;
      if(material!==4)continue;
      // Gold centres on the wheels, excluding the badges on the body.
      if(y<.36&&rgb(v,i)==='edba45'){
        offset+=Math.abs(x);
        hubs++;
      }
      if(Math.abs(x)>2.10&&rgb(v,i)===(id==='cruze-18'?'f8faf9':'0a1117')){
        if(x<0)front++; else rear++;
      }
    }
    assert.ok(Math.abs(2*offset/hubs-base)<1e-4,id);
    assert.ok(panels>2000,id);
    assert.equal(upper>0,id==='spin-lt',id);
    assert.ok(front>80&&front===rear,id);
  }
  assert.equal(meshes.size,models.length);
});

test('la pintura se puede cambiar sin alterar la carrocería, las ruedas ni la patente',()=>{
  const car={model:'spin-lt',plate:'XY-890-ZA'};
  const a=buildCar(car),b=buildCar({...car,color:'blanco'});
  assert.deepEqual(a.indices,b.indices);
  let changed=0;
  for(let i=0;i<a.vertices.length;i+=10){
    for(const d of [0,1,2,3,4,5,9])if(a.vertices[i+d]!==b.vertices[i+d])assert.fail('Cambió la geometría');
    if(a.vertices[i+9]===4&&rgb(a.vertices,i)!==rgb(b.vertices,i))assert.fail('Cambió el texto o el emblema');
    if(a.vertices[i+9]===1&&a.vertices[i+6]!==b.vertices[i+6])changed++;
  }
  assert.ok(changed>2000);
});

test('durante la edición no aparece una matrícula prestada ni se intenta dibujar texto inválido',()=>{
  const blank=buildCar({model:'prisma',plate:''});
  const incomplete=buildCar({model:'prisma',plate:'--XY?'});
  assert.deepEqual(blank.vertices,incomplete.vertices);
  assert.ok(buildCar({model:'prisma',plate:'XY890ZA'}).indices.length>blank.indices.length);
});
