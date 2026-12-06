// Deterministic Google responses used only in the opt-in offline preview.
import {airportPlace,hotelPlace} from '../../functions/cashbox-routes.mjs';

const places = [
  {id:'demo-igr', name:'Aeropuerto Internacional Cataratas del Iguazú', latitude:-25.7373, longitude:-54.4734, routeId:airportPlace.id},
  {id:'demo-libertador', name:'Hotel El Libertador', latitude:-25.5986, longitude:-54.5722, routeId:hotelPlace.id},
  {id:'demo-saint-george', name:'Hotel Saint George', latitude:-25.5993, longitude:-54.5706, routeId:'saint-george'}
];
const metersFromAirport = new Map([[hotelPlace.id,21000],['saint-george',19800]]);
const normalize = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

function routeId(location) {
  if (!location) return;
  const {latitude,longitude}=location;
  return places.find(place=>place.latitude===latitude && place.longitude===longitude)?.routeId ??
    [airportPlace,hotelPlace].find(place=>place.coordinates[0]===longitude && place.coordinates[1]===latitude)?.id;
}

export async function demoMapsResponse(url, options) {
  const query = JSON.parse(options.body);
  if (url.endsWith('places:searchText')) {
    const matches = places.filter(place => normalize(place.name).includes(normalize(query.textQuery)));
    return Response.json({places:matches.map(place => ({
      id:place.id, displayName:{text:place.name}, formattedAddress:place.name+', Puerto Iguazú, Argentina',
      location:{latitude:place.latitude, longitude:place.longitude},
      addressComponents:[{types:['country'],shortText:'AR'}, {types:['locality'],longText:'Puerto Iguazú'}]
    }))});
  }
  const from = routeId(query.origin?.location?.latLng);
  const to = routeId(query.destination?.location?.latLng);
  const distanceMeters = metersFromAirport.get(from===airportPlace.id ? to : to===airportPlace.id ? from : null);
  return Response.json({routes:distanceMeters ? [{distanceMeters}] : []});
}
