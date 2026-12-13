import {tourismCatalog} from './tourism-catalog.mjs';

const countries = new Map([['AR','AR'],['ARG','AR'],['BR','BR'],['BRA','BR'],['PY','PY'],['PRY','PY']]);

// A rental destination is only a reference for the driver's ledger.
// Never copy coordinates, route information or passenger data into it.
export function normalizeRentalDestination(place) {
  if (place == null) return null; // Older offline drafts have only an amount.
  if (place.source === 'custom' && place.id === 'uber') {
    return {source:'custom',id:'uber',label:'Uber'};
  }
  if (place.source === 'catalog') {
    const item = tourismCatalog.places.find(entry => entry.id === place.id);
    if (item) return {source:'catalog',id:item.id,label:item.city ? item.name+' · '+item.city : item.name,
      country:countries.get(item.country)};
  }
  if (place.source === 'google') {
    const id = typeof place.id === 'string' ? place.id.trim() : '';
    const label = typeof place.label === 'string' ? place.label.trim().replace(/\s+/g,' ') : '';
    const country = countries.get(place.country);
    if (country && id && id.length<=256 && label && label.length<=300) {
      return {source:'google',id,label,country};
    }
  }
  throw new TypeError('Elegí un destino de la lista o seleccioná Uber.');
}
