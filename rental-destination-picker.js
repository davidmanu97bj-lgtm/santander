import {searchTourismPlaces} from './tourism-catalog.js';

const uber={source:'custom',id:'uber',label:'Uber'};
const key=text=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();

export function rentalSuggestions(query) {
  const term=key(query);
  const items=term==='uber' ? [] : searchTourismPlaces(term,{},!term);
  const places=(term ? items : items.slice(0,2)).map(({id,name,city,country})=>({
    source:'catalog',id,label:city ? name+' · '+city : name,country
  }));
  if ('uber'.startsWith(term)) places.unshift(uber);
  return places;
}

// A touch may finish without a click when Safari resizes the keyboard.
// Keep the original option through release, and let vertical swipes scroll.
function bindOption(button,choose) {
  let press,swiped=false;
  button.onmousedown=event=>event.preventDefault();
  button.onpointerdown=event=>{
    if (event.isPrimary===false || event.button!==0) return;
    swiped=false;
    press={id:event.pointerId,x:event.clientX,y:event.clientY};
  };
  const moved=point=>Math.hypot(point.clientX-press.x,point.clientY-press.y)>12;
  button.onpointermove=event=>{
    if (press?.id===event.pointerId && moved(event)) swiped=true;
  };
  button.onpointercancel=()=>{swiped=true;press=null;};
  button.onpointerup=event=>{
    if (!press || press.id!==event.pointerId || event.pointerType==='mouse') return;
    if (moved(event)) swiped=true;
    if (!swiped) choose();
  };
  button.addEventListener('touchend',event=>{
    if (!press || swiped || event.touches.length || moved(event.changedTouches[0])) return;
    // Suppress the compatibility click after the list collapses over the form.
    event.preventDefault();
    choose();
  },{passive:false});
  button.onclick=event=>{if (!swiped || event.detail===0) choose();};
}

export function mountRentalDestination({input,clear,matches,field,signal,onChange,maps}) {
  const listen=(target,event,fn)=>target.addEventListener(event,fn,{signal});
  const cache=new Map();
  let selected=null,revision=0,timer;
  if (!maps) input.placeholder='Buscar en el catálogo';
  function hide(){
    clearTimeout(timer);
    revision++;
    matches.replaceChildren();
    input.setAttribute('aria-expanded','false');
  }
  function select(place) {
    hide();
    selected=place;
    input.value=place?.label || '';
    input.scrollLeft=0;
    clear.hidden=!place;
    field.classList.toggle('has-destination',Boolean(place));
  }
  function append(place) {
    const option=document.createElement('button');
    option.type='button';
    option.className='route-result';
    option.setAttribute('role','option');
    option.textContent=place.label;
    bindOption(option,()=>{
      if (signal.aborted || input.disabled || !matches.contains(option)) return;
      select(place);
      onChange(place);
      input.blur();
    });
    matches.append(option);
  }
  function search(){
    hide();
    if (selected || input.disabled || signal.aborted) return;
    const query=input.value.trim(),term=key(query),ticket=revision;
    const local=rentalSuggestions(query);
    local.forEach(append);
    input.setAttribute('aria-expanded','true');
    const offline=globalThis.navigator?.onLine===false;
    if (!maps || offline || term.length<3 || term==='uber') {
      if (!local.length) matches.textContent=term.length<3?'Seguí escribiendo…':
        !maps?'Probá con «Aeropuerto», «Cataratas» o «Uber».':'Sin conexión. Elegí un lugar del catálogo o Uber.';
      return;
    }
    // Append to existing buttons so a late Maps response never replaces
    // the result under the driver's finger.
    function showGoogle(places){
      const seen=new Set(local.map(item=>key(item.label.split(' · ')[0])));
      if (!local.length) matches.replaceChildren();
      for (const {id,label,country} of places) {
        if (!id || !label || seen.has(key(label)) || key(label)==='uber') continue;
        seen.add(key(label));
        append({source:'google',id,label,country});
      }
      if (!matches.children.length) matches.textContent='No encontramos ese destino. Probá con otro nombre.';
    }
    if (cache.has(term)) return showGoogle(cache.get(term));
    if (!local.length) matches.textContent='Buscando en Google Maps…';
    timer=setTimeout(async()=>{
      try {
        const {places=[]}=await maps({action:'search',query});
        if (ticket!==revision || signal.aborted || input.disabled) return;
        cache.set(term,places);
        if (cache.size>40) cache.delete(cache.keys().next().value);
        showGoogle(places);
      }catch{
        if (ticket===revision && !local.length) matches.textContent='No pudimos consultar Google Maps. Volvé a buscar.';
      }
    },150);
  }
  listen(input,'input',event=>{
    if (selected && input.value===selected.label) return;
    if (selected) {
      selected=null;
      field.classList.remove('has-destination');
      onChange(null);
    }
    clear.hidden=!input.value;
    if (!event.isComposing) search();
  });
  listen(input,'focus',search);
  listen(input,'click',()=>{if (!selected && input.getAttribute('aria-expanded')!=='true') search();});
  listen(clear,'click',()=>{
    select(null);
    onChange(null);
    input.focus();
    if (input.getAttribute('aria-expanded')!=='true') search();
  });
  listen(input,'keydown',event=>{
    if (event.isComposing || event.keyCode===229) return;
    if (event.key==='Escape') {event.preventDefault();hide();return;}
    if (event.key!=='Enter' && event.key!=='ArrowDown') return;
    event.preventDefault();
    if (selected) {input.blur();return;}
    if (input.getAttribute('aria-expanded')!=='true') search();
    const first=matches.querySelector('button');
    if (event.key==='ArrowDown') first?.focus();
    else if (input.value.trim()) first?.click();
  });
  listen(matches,'keydown',event=>{
    if (event.key==='Escape') {event.preventDefault();input.focus();hide();return;}
    if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const items=[...matches.querySelectorAll('button')];
    const i=items.indexOf(event.target);
    items[(i+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
  });
  const outside=event=>{if (!field.contains(event.target) && input.getAttribute('aria-expanded')==='true') hide();};
  listen(document,'pointerdown',outside);
  listen(document,'focusin',outside);
  for (const type of ['online','offline']) listen(window,type,()=>{
    if (document.activeElement===input && !selected) search();
  });
  signal.addEventListener('abort',hide,{once:true});
  return {select};
}
