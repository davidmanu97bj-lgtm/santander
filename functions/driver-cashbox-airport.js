// Shared by the driver form and its server-side validation.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ExploraCashboxAirport = api;
})(globalThis, function () {
  'use strict';
  const remisNumbers = Object.freeze([28,57,104,31,43,154,15,134]);
  function isIgrDeparture(origin) {
    if (origin?.source !== 'google' || !['AR','ARG'].includes(origin.country) ||
        !Array.isArray(origin.coordinates) || origin.coordinates.length !== 2 || !origin.coordinates.every(Number.isFinite)) return false;
    const [lon,lat] = origin.coordinates;
    // IGR in tourism-catalog.js. Allow the terminal and the airport's main map pin.
    const distanceKm = Math.hypot((lat + 25.731431) * 111.2,(lon + 54.476003) * 100.2);
    if (distanceKm > 1.8) return false;
    const name = String(origin.label || '').split(/[·,]/,1)[0].trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    return /^(?:igr\b|(?:aeropuerto|aeroporto)\b.*\b(?:iguazu|iguassu|cataratas|igr)\b|(?:cataratas|iguazu|iguassu)\b.*\bairport\b|terminal\b.*\b(?:airport|aeropuerto|igr)\b)/.test(name);
  }
  return Object.freeze({isIgrDeparture,remisNumbers});
});
