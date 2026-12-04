// Two offline places for the opt-in local driver demonstration.
const places = [
  {id:'demo-igr', name:'Aeropuerto Internacional Cataratas del Iguazú', latitude:-25.7373, longitude:-54.4734},
  {id:'demo-libertador', name:'Hotel El Libertador', latitude:-25.5986, longitude:-54.5722}
];
const normalize = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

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
  const matches = location => places.find(place => place.latitude===location?.latitude && place.longitude===location?.longitude);
  const from = matches(query.origin?.location?.latLng);
  const to = matches(query.destination?.location?.latLng);
  return Response.json({routes:from && to && from.id!==to.id ? [{distanceMeters:21000}] : []});
}
