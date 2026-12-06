import {tourismCatalog} from './tourism-catalog.mjs';

const igr = tourismCatalog.places.find(place => place.id === 'place-0');
export const airportPlace = Object.freeze({
  id:igr.id, label:igr.name+' · '+igr.city, coordinates:Object.freeze([...igr.coordinates]),
  country:'AR', source:'catalog'
});

// Bompland 110, Puerto Iguazú. This cashbox stop has no precalculated tourism route.
// https://misiones.tur.ar/web/pub_fisca/ver.php?id=295
// https://hotelesargentina.org/h/hotel-el-libertador/
export const hotelPlace = Object.freeze({
  id:'hotel-el-libertador', label:'Hotel El Libertador · Puerto Iguazú',
  coordinates:Object.freeze([-54.57382,-25.59859]), country:'AR', source:'catalog'
});

// Match the place's full name. Shops and hotels can include the airport in their address.
const airportNames = new Set([
  'igr','aeropuerto igr','aeropuerto iguazu','aeropuerto de iguazu','aeropuerto de puerto iguazu',
  'aeropuerto internacional de iguazu','aeropuerto internacional de puerto iguazu',
  'aeropuerto cataratas del iguazu','aeropuerto de cataratas del iguazu',
  'aeropuerto internacional cataratas del iguazu','aeropuerto internacional de cataratas del iguazu',
  'cataratas del iguazu international airport','iguazu falls international airport','iguazu airport'
]);

function isGoogleAirport(place) {
  if (place?.source !== 'google' || !['AR','ARG'].includes(place.country) ||
      !Array.isArray(place.coordinates) || place.coordinates.length !== 2 ||
      !place.coordinates.every(Number.isFinite)) return false;

  const [lon,lat] = place.coordinates;
  const [airportLon,airportLat] = airportPlace.coordinates;
  // Both the terminal and the airport's main map pin lie within this radius.
  if (Math.hypot((lat-airportLat)*111.2,(lon-airportLon)*100.2) > 1.8) return false;

  const name = String(place.label || '').split(/[·,]/,1)[0].normalize('NFD')
    .replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const shortName = name.replace(/ igr$/,'').replace(/ mayor (?:d )?carlos (?:eduardo|e) krause$/,'');
  return airportNames.has(name) || airportNames.has(shortName);
}

export function cashboxRouteForDestination(destination) {
  if ((destination?.source === 'catalog' && destination.id === airportPlace.id) || isGoogleAirport(destination)) {
    return {origin:hotelPlace,destination:airportPlace};
  }
  return {origin:airportPlace,destination};
}
