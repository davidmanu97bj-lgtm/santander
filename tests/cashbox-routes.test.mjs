import test from 'node:test';
import assert from 'node:assert/strict';
import {airportPlace, hotelPlace, cashboxRouteForDestination} from '../functions/cashbox-routes.mjs';
import {tourismRoute} from '../functions/tourism-catalog.mjs';

const googleAirport = {
  id:'google-result', label:'Aeropuerto Internacional Cataratas del Iguazú (IGR) · Ruta Nacional 101',
  coordinates:[-54.4734,-25.7373], country:'AR', source:'google'
};

test('la salida por defecto es el IGR del catálogo con su distancia precalculada', () => {
  const terminal = {id:'place-1', label:'Terminal de Ómnibus', source:'catalog'};
  const route = cashboxRouteForDestination(terminal);
  assert.equal(route.destination,terminal);
  assert.equal(route.origin,airportPlace);
  assert.deepEqual(route.origin,{
    id:'place-0', label:'Aeropuerto Internacional de Puerto Iguazú · Iguazú',
    coordinates:[-54.476003,-25.731431], country:'AR', source:'catalog'
  });
  assert.ok(tourismRoute(route.origin.id,route.destination.id)?.distance > 0);
});

test('la opción Aeropuerto y las coincidencias de Google salen del hotel hacia IGR', () => {
  for (const selected of [
    airportPlace,
    {id:'place-0',source:'catalog'},
    googleAirport,
    {...googleAirport, label:'Aeropuerto de Iguazú', country:'ARG'},
    {...googleAirport, label:'Aeropuerto Internacional Cataratas del Iguazú - Mayor D. Carlos Eduardo Krause'},
    {...googleAirport, label:'Cataratas del Iguazú International Airport (IGR)'},
    {...googleAirport, label:'IGR'}
  ]) {
    const route = cashboxRouteForDestination(selected);
    assert.equal(route.origin,hotelPlace,selected.label);
    assert.equal(route.destination,airportPlace,selected.label);
  }
  assert.deepEqual(hotelPlace,{
    id:'hotel-el-libertador', label:'Hotel El Libertador · Puerto Iguazú',
    coordinates:[-54.57382,-25.59859], country:'AR', source:'catalog'
  });
  assert.equal(tourismRoute(hotelPlace.id,airportPlace.id),null);
});

test('otros aeropuertos, comercios y lugares sin identificar conservan el destino elegido', () => {
  for (const other of [
    {...googleAirport,label:'Aeropuerto Internacional de Foz do Iguaçu',country:'BR',coordinates:[-54.48,-25.60]},
    {...googleAirport,label:'Hotel Aeropuerto IGR'},
    {...googleAirport,label:'Aeropuerto de Iguazú Hotel'},
    {...googleAirport,label:'IGR Rent a Car'},
    {...googleAirport,label:'Estacionamiento · Aeropuerto Internacional Cataratas del Iguazú'},
    {...googleAirport,id:'place-0',label:'Parador'},
    {...googleAirport,country:'BR'},
    {...googleAirport,coordinates:[-54.57,-25.60]},
    {...googleAirport,coordinates:null},
    hotelPlace,
    null
  ]) {
    const route = cashboxRouteForDestination(other);
    assert.equal(route.origin,airportPlace,other?.label);
    assert.equal(route.destination,other,other?.label);
  }
});
