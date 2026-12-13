// Keep the full place in the record. Only the compact lists use this label.
export function shortDestination(destination,country) {
  const full=String(destination || '').trim().replace(/\s+/g,' ');
  const name=full.split(/,|\s+·\s+/)[0].trim() || full;
  const key=name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const brazil=['BR','BRA'].includes(country) || /\b(?:brasil|brazil|foz)\b/i.test(full);
  const argentina=!brazil && (['AR','ARG'].includes(country) || /\bargentina\b|iguazú/i.test(full));
  if (argentina && /^aeropuerto\b.*\biguazu\b/.test(key)) return 'Aeropuerto Iguazú';
  if (brazil && /^aeroporto\b.*(?:foz|iguacu)/.test(key)) return 'Aeropuerto Foz';
  if (argentina && /^(?:acceso a las cataratas del iguazu|cataratas argentina[s]?|parque nacional iguazu)\b/.test(key))
    return 'Cataratas argentinas';
  if (brazil && /^(?:centro de visitantes - parque nacional das cataratas|cataratas do iguacu|parque nacional do iguacu)\b/.test(key))
    return 'Cataratas Brasil';
  if (/^terminal de omnibus de puerto iguazu$/.test(key)) return 'Terminal Iguazú';
  if (/^terminal de omnibus de ciudad del este$/.test(key)) return 'Terminal CDE';
  const compact=name.replace(/^Avenida\b/i,'Av.').replace(/^Ruta Nacional\b/i,'RN');
  if (compact.length<=24) return compact;
  const head=compact.slice(0,22);
  const space=head.lastIndexOf(' ');
  return (space>=14 ? head.slice(0,space) : head.trimEnd())+'…';
}
