import assert from 'node:assert/strict';
import test from 'node:test';
import {shortDestination} from '../short-destination.js';
import {driverServiceFields} from '../driver-cashbox-ui.js';

test('Movimientos identifica cada destino en una sola línea y distingue cada lado de la frontera',()=>{
  for(const [full,country,expected] of [
    ['Uber',undefined,'Uber'],
    ['Aeropuerto Internacional de Puerto Iguazú · Iguazú','ARG','Aeropuerto Iguazú'],
    ['Aeropuerto Internacional Cataratas del Iguazú (IGR)','AR','Aeropuerto Iguazú'],
    ['Aeroporto Internacional das Cataratas de Foz do Iguaçu · Foz do Iguaçu','BR','Aeropuerto Foz'],
    ['Cataratas Argentina · acceso vial · Puerto Iguazú','AR','Cataratas argentinas'],
    ['Centro de Visitantes - Parque Nacional das Cataratas do Iguaçu','BRA','Cataratas Brasil'],
    ['Hotel del Río · Avenida Córdoba 25 · Puerto Iguazú','AR','Hotel del Río'],
    ['Terminal de Ómnibus de Ciudad del Este','PY','Terminal CDE'],
    ['Avenida Victoria Aguirre 120, Puerto Iguazú, Argentina','AR','Av. Victoria Aguirre 120']
  ])assert.equal(shortDestination(full,country),expected);
  const long=shortDestination('Complejo Turístico de la Reserva Natural El Paraíso · Puerto Iguazú');
  assert.ok(long.length<=23 && long.endsWith('…'));
});

test('El destino de alquiler se mantiene separado del recorrido fiscal, incluso al cambiar de modalidad',()=>{
  const selected={origin:{id:'A'},destination:{id:'B'}};
  const place={source:'custom',id:'uber',label:'Uber'};
  const receiver={name:'Pasajero'};
  const rental=driverServiceFields({billingMode:'rental',billingModeVersion:3},25000,selected,14,receiver,place);
  assert.deepEqual(rental.internalDestination,place);
  for(const field of ['origin','destination','distanceKm','customer'])assert.equal(field in rental,false);
  const trip=driverServiceFields({billingMode:'service'},25000,selected,14,receiver,place);
  assert.deepEqual(trip,{...selected,distanceKm:14,amount:25000,customer:receiver});
});
