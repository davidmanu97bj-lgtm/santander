import {escapeUi as esc} from './explora-ui.js?v=20261204-caja-chofer';
import {openCashboxBalance} from './cashbox-balance.js?v=20261213-saldo';
import {percent} from './cashbox-efficiency.js?v=20261214-tablero';
import {trialBadge} from './admin-cashbox-mobile.js?v=20261214-panel';
import {modelOf,paints} from './fleet.js?v=20261214-tablero';
function waves(){
 return `<svg class="waves" viewBox="0 0 640 244" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="fade"><stop stop-color="#4dfbc7" stop-opacity="0"/><stop offset=".5" stop-color="#53f2bf"/><stop offset="1" stop-color="#aaf4bc"/></linearGradient></defs>${Array.from({length:48},(_,j)=>`<path d="M 125 ${90+j*2.7} C 280 ${-110+j*3}, 318 ${235+j*2.4}, 457 ${113-j*1.35} S 603 ${8+j*1.5}, 690 ${53+j*2.7}" stroke="url(#fade)" stroke-width=".95" opacity="${.58-j*.009}" fill="none"/>`).join('')}</svg>`
}
function orb(){
 return `<svg class="orb" viewBox="0 0 80 80" aria-hidden="true"><defs><linearGradient id="teal" x2="1" y2="1"><stop stop-color="#a0f6c6"/><stop offset=".5" stop-color="#05a984"/><stop offset="1" stop-color="#003c38"/></linearGradient></defs>${Array.from({length:28},(_,j)=>`<ellipse cx="40" cy="40" rx="35" ry="${12+j*.21}" transform="rotate(${j*6.43} 40 40)" fill="none" stroke="url(#teal)" stroke-width="1.7"/>`).join('')}<path fill="#007e63" d="M40 26 Q41 39 53 40 Q41 41 40 54 Q39 41 27 40 Q39 39 40 26"/></svg>`
}

const amount=new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});
const money=n=>Number.isFinite(n)?'$ '+amount.format(n):'—';
const total=(list,f)=>list.reduce((n,x)=>n+Math.round((f(x)||0)*100),0)/100;
const due=d=>openCashboxBalance(d.cashbox).amountDue;
const norm=text=>String(text||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
const test=d=>Boolean(trialBadge(d.authUid||d.uid));
const car=d=>d.vehicle?.name||modelOf(d.vehicle3d?.model)?.name||'Sin auto';

const control=(act,text,cls='txt',id='')=>`<button type="button" class="${cls}" data-panel="${act}" data-target="${esc(id)}">${text}</button>`;
const metric=(label,value)=>`<div class="metric"><small>${label}</small><strong>${value}</strong></div>`;
const line=(label,value)=>`<div class="line"><span>${label}</span><b>${value}</b></div>`;
const card=(label,body,action='',cls='')=>`<section class="card ${cls}"><div class="sectiontitle"><h2>${label}</h2>${action}</div>${body}</section>`;
const empty=s=>`<div class="empty">${s}</div>`;
const name=d=>esc(d.name||'Chofer');
const identity=(d,sub=esc(car(d)))=>`<span class="person"><span class="avatar v${[...String(d.uid)].reduce((n,c)=>n+c.charCodeAt(0),0)%6}">${esc(String(d.name||'?').trim().split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase())}</span><span><b>${name(d)}</b><small>${test(d)?'Prueba · ':''}${sub}</small></span></span>`;
const stamp=new Intl.DateTimeFormat('es-AR',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'America/Argentina/Buenos_Aires'});
const status=x=>x?x+' '+(x===1?'cierre por revisar':'cierres por revisar'):'Todos los cierres están revisados';
const delay='Esperando el informe de rendimiento.';
export function livePanelData(state,report,groups){
  const team=state.ready&&state.authorized?state.accounts.filter(d=>d.uid).map(d=>{
    const box=d.cashbox||{},entry=report?.byDriver?.get(d.uid),p=entry?.current;
    const current=p?.cycleId&&p.cycleId===box.cycleId&&p.revenueCents===Math.round(box.revenue*100)?p:null;
    const previous=entry?.previous;
    const fuel=current?.revenueCents?current.fuelCents/current.revenueCents*100:null;
    const prior=previous?.revenueCents?previous.fuelCents/previous.revenueCents*100:null;
    return {...d,vehicle3d:d.vehicle3d||(d.vehicle?.model?d.vehicle:null),rate:current?.rate??null,revenue:box.revenue||0,expenses:box.expenses||0,
      net:(Math.round((box.revenue||0)*100)-Math.round((box.expenses||0)*100))/100,
      current,previous,fuel,prior,change:fuel!=null&&prior!=null?fuel-prior:null};
  }):[];
  const real=team.filter(d=>!test(d)),open=real.filter(d=>d.revenue||d.expenses);
  const pending=groups.pending.filter(x=>!test(x.driver)),rejected=groups.rejected.filter(x=>!test(x.driver));
  const closed=total(pending,x=>x.row.remitted),owed=total(open,due);
  const income=total(open,d=>d.revenue),cost=total(open,d=>d.expenses);
  const top=open.filter(d=>d.rate!=null).sort((a,b)=>b.rate-a.rate);
  const fuelRise=open.filter(d=>d.change>=1).sort((a,b)=>b.change-a.change)[0];
  const declines=top.filter(d=>d.previous?.rate!=null&&(d.cashbox.serviceCount||0)>=3&&d.previous.rate-d.rate>=5);
  return {team,real,open,pending,closed,owed,income,cost,top,fuelRise,declines,rejected,
    combined:total([closed,owed],v=>v),net:total(open,d=>d.net),waiting:report?.loading,failed:report?.error};
}
const perf=d=>`<span class="eff ${d.previous?.rate-d.rate>=5&&d.rate!=null?'warn':''}">${d.rate==null?'':`<span class="bar"><span style="width:${Math.max(0,Math.min(100,d.rate))}%"></span></span>`}${percent(d.rate)}</span>`;
const lowText=d=>`${d.name} pasó de ${percent(d.previous.rate)} a ${percent(d.rate)} de rendimiento. Conviene revisar combustible, lavados y cobros registrados.`;
const fuelText=d=>`En la caja de ${d.name}, el combustible pasó del ${percent(d.prior)} al ${percent(d.fuel)} de la recaudación.`;
function insight(data){
  const {pending,declines,fuelRise,open,income,cost,waiting,failed}=data;
  const overview=status(pending.length)+'. ';
  if(fuelRise)return [overview+fuelText(fuelRise),'Comparar gastos','fuel'];
  if(declines.length)return [overview+lowText(declines[0]),'Ver caja','box',declines[0].uid];
  if(!open.length)return [overview+'Todavía no hay movimientos en las cajas abiertas.','Ver cierres','inbox'];
  const extra=waiting?delay:failed?'No se pudo actualizar el rendimiento.':income>0?'Los gastos representan el '+percent(cost*100/income)+' de la recaudación.':'Hay gastos registrados sin ingresos.';
  return [overview+open.length+(open.length===1?' caja con movimientos. ':' cajas con movimientos. ')+extra,'Ver gastos','fuel'];
}
function alerts(data,icon){
  const out=[];
  const item=(glyph,color,title,sub,action,id)=>control(action,`<span class="tile ${color}">${icon(glyph)}</span><span><b>${title}</b><small>${esc(sub)}</small></span>`,'alert',id);
  if(data.rejected.length)out.push(item('receipt','yellow','Cierres en corrección',data.rejected.length===1?'Un comprobante pendiente':data.rejected.length+' comprobantes pendientes','rejected'));
  for(const d of data.open.filter(d=>d.net<0))out.push(item('wallet','yellow','Gastos superiores a ingresos',d.name+' · '+money(d.net),'box',d.uid));
  if(data.fuelRise)out.push(item('fuel','mint','Mayor gasto en combustible',data.fuelRise.name+' · '+percent(data.fuelRise.fuel)+' de la recaudación','fuel'));
  for(const d of data.declines)out.push(item('chart','violet','Rendimiento para revisar',d.name+' · '+percent(d.rate),'box',d.uid));
  if(data.failed)out.push(item('chart','yellow','Rendimiento no disponible','Revisá las cajas del equipo','boxes'));
  return out.join('')||empty(data.waiting?delay:'Sin alertas adicionales.');
}
export function homePanel(data,hidden,icon){
  const {open,pending,closed,owed,income,cost,combined,net}=data;
  const m=n=>hidden?'••••••':money(n);
  const wallet=`<section class="wallet">${waves()}<div class="walletcontent">
    <div class="balance">Pendiente de recibir ${control('hide',icon(hidden?'blind':'eye'),'eye')}${control('basis',icon('info'),'eye')}</div>
    <div class="big">${m(combined)}</div><div class="split">${control('boxes',metric('En cajas abiertas',m(owed)),'')}${control('inbox',metric('Rendido por revisar',m(closed)),'')}</div></div></section>`;
  const [summary,label,action,id]=insight(data);
  const ai=`<section class="card insights"><div class="ai-heading">${orb()}<h2>Asistente IA</h2></div><p>${esc(summary)}</p><div class="actions">${control(action,label,'soft',id)}${control('ai',icon('messages')+'Consultar')}</div></section>`;
  const table=`<div class="table"><div class="tr th"><span>Chofer</span><span>Recaudado</span><span>Rendimiento</span><span>A rendir</span></div>${open.map(d=>control('box',identity(d)+`<span>${money(d.revenue)}</span>${perf(d)}<b>${money(due(d))}</b>`,'tr',d.uid)).join('')||empty('Todavía no hay movimientos.')}<div class="tfoot">${line('Total a rendir',money(owed))}</div></div>`;
  const closures=pending.slice(0,3).map(({row,driver,id})=>{
    const time=row.correctedAtMs||row.closedAtMs;
    const sub=[row.correctedAtMs?'Corregido':row.depositCents&&row.transferCents?'Mixto':row.depositCents?'Depósito':row.transferCents?'Transferencia':'Cierre',time&&Number.isFinite(new Date(time).getTime())?stamp.format(time):''].filter(Boolean).join(' · ');
    return `<button class="review" type="button" data-hub-cycle="${esc(id)}" data-owner="${esc(driver.uid)}">${identity(driver,esc(sub))}<span class="right"><b>${money(row.remitted)}</b><small class="link">Revisar</small></span></button>`;
  }).join('')||empty('Estás al día con los cierres.');
  return `<div class="home">${wallet}${ai}<div class="leftcol">
    ${card('Cajas abiertas <em>'+open.length+'</em>',table,control('boxes','Ver cajas'),'tablecard')}
    ${card('Resumen de cajas abiertas',`<div class="metrics">${metric('Recaudación',money(income))}${metric('Gastos',money(cost))}${metric('Neto',money(net))}</div>`,'','sumcard')}</div>
    <div class="rightcol">${card('Cierres por revisar <em>'+pending.length+'</em>',closures,control('inbox','Ver todos'),'closures')}
    ${card('Alertas',alerts(data,icon),'','alerts')}</div></div>`;
}
export function driversPanel(data,q,sort){
  return data.team.filter(d=>norm(d.name+' '+car(d)+' '+(d.vehicle?.plate||'')).includes(norm(q)))
    .sort((a,b)=>sort==='name'?a.name.localeCompare(b.name,'es'):(b[sort]??-Infinity)-(a[sort]??-Infinity))
    .map(d=>card(identity(d,esc([car(d),d.vehicle?.plate].filter(Boolean).join(' · '))),
      line('Recaudación',money(d.revenue))+line('Gastos',money(d.expenses))+line('Neto',money(d.net))+
      `<div class="actions">${control('box','Ver caja','soft',d.uid)}${d.vehicle3d?.model?control('car','Ver auto','txt',d.uid):''}</div>`,perf(d))).join('')||empty('No hay choferes para mostrar.');
}
const vehicleKey=d=>d.fleetKey||d.uid;
export function fleetPanel(data,state,selected,shift,icon){
  const cars=[...data.team,...(state.otherVehicles||[])].filter(d=>d.vehicle3d?.model||d.vehicle?.name||d.vehicle?.plate);
  const index=Math.max(0,cars.findIndex(d=>vehicleKey(d)===selected));
  const d=cars[(index+shift+cars.length)%cars.length];
  const list=cars.map(x=>control('car',`<span class="paint">${icon('car')}</span><span><b>${esc(car(x))}</b><small>${esc([x.vehicle?.plate,x.name||'Sin chofer activo'].filter(Boolean).join(' · '))}</small></span>`,'alert caritem '+(d===x?'on':''),vehicleKey(x))).join('');
  return {item:d,count:cars.length,key:d?vehicleKey(d):null,
    title:d?`<h2>${esc(car(d))}</h2><small>${esc([d.vehicle?.plate,paints[d.vehicle3d?.color]].filter(Boolean).join(' · '))}</small>`:empty('Todavía no hay autos asignados.'),
    list:card('Mis autos <em>'+cars.length+'</em>',list,control('manage','Gestionar'),'carlist'),
    detail:d?card('Caja del chofer',d.uid?line('Chofer',name(d)+(test(d)?' · Prueba':''))+line('Recaudación',money(d.revenue))+line('Gastos',money(d.expenses))+line('Neto',money(d.net))+line('A rendir',money(due(d)))+control('box','Ver caja','soft',d.uid):empty('Sin chofer activo vinculado.'),d.uid?perf(d):''):''
  };
}


const quick=[
 ['balance','¿Cuánto me falta recibir?'],['closures','¿Qué cierres tengo que revisar?'],
 ['ranking','¿Quién rinde mejor?'],['fuel','Comparar combustible'],['low','¿Qué cajas conviene revisar?'],
 ['net','¿Cuánto queda después de gastos?'],['seguro_auto','¿A quién le alcanza para el seguro?'],
 ['licencia','Licencia'],['patente','Patente'],['canon','Canon']
];
const chargeNames={seguro_auto:'el seguro',licencia:'la licencia',patente:'la patente',canon:'el canon'};
function guess(q){
  return [
    [/seguro/,'seguro_auto'],[/licencia|habilitacion/,'licencia'],[/patente/,'patente'],[/can+on/,'canon'],
    [/combustible|nafta|gasoi|consum/,'fuel'],[/cierre|rendido|deposito|transferencia/,'closures'],
    [/revis|bajo|peor|olvid|cobro/,'low'],[/rendim|mejor|rinde/,'ranking'],
    [/neto|gananci|despues de gastos|beneficio/,'net'],[/recaud|ingreso/,'income'],[/gastos/,'expenses'],
    [/recibir|mi parte|saldo|deben|pendiente|dinero|rendir|falta/,'balance'],[/activ|trabaja/,'active']
  ].find(([pattern])=>pattern.test(q))?.[1];
}
function costs(data){
  const rows=data.open.filter(d=>d.current&&d.fuel!=null).sort((a,b)=>b.fuel-a.fuel);
  return `<p>Combustible como porcentaje de lo recaudado en cada caja. Los cambios de tarifa o de precio del combustible también influyen.</p>${rows.map(d=>`<div class="pa-cost">${identity(d)}${line('Combustible',money(d.current.fuelCents/100))}${d.prior!=null?line('Caja anterior',percent(d.prior)):''}${line('Caja abierta',percent(d.fuel))}
  <div class="track"><span style="width:${Math.min(100,d.fuel)}%"></span></div></div>`).join('')||empty(data.waiting?delay:'Sin datos de combustible para comparar.')}${line('Gastos de cajas abiertas',money(data.cost))}`;
}
export function answer(data,topic,person,coverage){
  const {open,closed,owed,pending,top,declines,net,income,cost}=data;
  const target=person?control('box','Ver caja','soft',person.uid):'';
  if(Object.hasOwn(chargeNames,topic)){
    if(!coverage?.rows)return '<p>No pude comprobar los gastos del mes. Consultá de nuevo antes de dar por cubierto el pago.</p>';
    const states=new Map(coverage.rows.map(x=>[x.id,x.result[topic]]));
    const labels={paid:'Pagado',covered:'Alcanza',pending:'Aún no alcanza'};
    const drivers=person?[person]:data.real;
    return `<p>Disponibilidad para ${chargeNames[topic]} · ${esc(coverage.month)}</p>${drivers.map(d=>line(name(d),labels[states.get(d.uid)]||'Sin verificar')).join('')||empty('Sin choferes activos.')}<p class="note">Se usa todo el neto de cada caja, descontando lo ya rendido y reservando los gastos anteriores pendientes. Los pagos registrados se omiten. Esta consulta no envía avisos.</p>`;
  }
  if(person){
    const d=person;
    if(topic==='fuel')return costs({...data,open:[d],cost:d.expenses})+target;
    if(topic==='closures')return answer({...data,pending:pending.filter(x=>x.driver.uid===d.uid)},'closures');
    return identity(d)+line('Recaudación',money(d.revenue))+line('Gastos',money(d.expenses))+line('Neto',money(d.net))+line('A rendir',money(due(d)))+line('Rendimiento',percent(d.rate))+target;
  }
  switch(topic){
    case 'closures':return `<p>${status(pending.length)}.</p>`+pending.map(x=>line(name(x.driver),money(x.row.remitted))).join('')+control('inbox','Ver cierres','soft');
    case 'balance':return line('A rendir de cajas abiertas',money(owed))+line('Rendido por revisar',money(closed))+line('Total pendiente',money(data.combined))+'<p class="note">Los importes rendidos ya tienen comprobante. Verificá si los recibiste antes de confirmarlos.</p>'+control('inbox','Revisar cierres','soft');
    case 'ranking':return '<p>Rendimiento de las cajas abiertas después de combustible y lavados.</p>'+(top.map(d=>line(name(d),percent(d.rate))).join('')||empty(data.waiting?delay:'Sin rendimiento disponible.'))+control('team','Ver choferes','soft');
    case 'low':return (declines.map(d=>`<p>${esc(lowText(d))}</p>`).join('')||'<p>Sin bajas comprobadas de cinco puntos o más en cajas con al menos tres cobros y datos de la caja anterior.</p>')+control('boxes','Ver cajas','soft');
    case 'fuel':return costs(data);
    case 'net':case 'income':case 'expenses':return line('Recaudación',money(income))+line('Gastos',money(cost))+line('Neto antes del reparto',money(net))+control('boxes','Ver cajas','soft');
    case 'active':return '<p>Cajas con movimientos</p>'+(open.map(d=>line(name(d),esc(car(d)))).join('')||empty('Sin actividad.'))+control('team','Ver choferes','soft');
    default:return '<p>Podés consultar por un chofer, cierres, recaudación, gastos, rendimiento o pagos del mes. Elegí una de las consultas rápidas.</p>';
  }
}
export function mountAssistant({root,consult,getData,icon}){
  const dialog=document.createElement('dialog');
  dialog.className='pa pa-dialog';
  dialog.setAttribute('aria-labelledby','paTitle');
  root.append(dialog);
  let generation=0,recognition=null;
  function reset(){
    generation++;recognition?.abort();recognition=null;
    if(dialog.open)dialog.close();
    dialog.replaceChildren();
  }
  function show(title,body,chat=false){
    generation++;recognition?.abort();recognition=null;
    dialog.classList.toggle('chat',chat);
    dialog.innerHTML=`<div class="dialogtitle"><h2 id="paTitle">${title}</h2><button type="button" data-panel="dismiss" class="x" aria-label="Cerrar ventana">${icon('close')}</button></div><div class="dialogbody">${body}</div>`;
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
  }
  dialog.addEventListener('cancel',reset);
  dialog.addEventListener('submit',e=>{e.preventDefault();ask(e.target.elements.query.value.trim());});
  async function ask(text,topic){
    if(!text)return;
    const g=++generation;
    const dest=dialog.querySelector('[data-answer]');
    const valid=()=>g===generation&&dialog.open&&getData();
    if(!dest||!valid())return;
    const q=norm(text),words=q.match(/[a-z]+/g)||[];
    dest.innerHTML='<p>Consultando las cajas…</p>';
    try{
      let mode='';
      if(!topic){
        const names=new Set(getData().team.flatMap(d=>norm(d.name).split(/\s+/)));
        const safe=words.filter(w=>!names.has(w)).slice(0,40);
        try{
          const result=consult&&await consult({action:'question',words:safe});
          topic=result?.intent;
        }catch{}
        if(!valid())return;
        if(!topic||topic==='unknown'){topic=guess(q);mode='Consulta directa';}
        else mode='Consulta interpretada por IA';
      }
      const coverage=Object.hasOwn(chargeNames,topic)&&consult?await consult({action:'coverage'}):null;
      const data=valid();if(!data)return;
      let matches=data.real.filter(d=>norm(d.name)&&(' '+words.join(' ')+' ').includes(' '+norm(d.name)+' '));
      if(!matches.length)matches=data.real.filter(d=>words.includes(norm(d.name).split(' ')[0]));
      const html=matches.length>1?'<p>Hay más de una coincidencia. Escribí el nombre y apellido de un chofer.</p>':answer(data,topic,matches[0],coverage);
      dest.innerHTML=`<div class="query">${esc(text)}</div>${html}<small>${mode||'Consulta directa'} · ${new Date().toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit',timeZone:'America/Argentina/Buenos_Aires'})}</small>`;
    }catch{if(valid())dest.textContent='No pude verificar los datos. Volvé a consultar en un momento.';}
    if(valid()){dialog.scrollTop=0;dialog.querySelector('input')?.blur();}
  }
  function handle(key,id){
    if(key==='dismiss'){reset();return;}
    if(key==='more'){
      show('Más opciones',`<div class="pa-links">${[['team','users','Choferes'],['fleet','car','Flota'],['notices','messages','Avisos']].map(([act,glyph,t])=>control(act,icon(glyph)+t,'alert')).join('')}</div>`);
      return;
    }
    const data=getData();
    if(!data)return;
    if(key==='ask'&&quick[id])return ask(quick[id][1],quick[id][0]);
    if(key==='basis')return show('Pendiente de recibir',answer(data,'balance')+'<p>El importe a rendir usa la liquidación de cada caja. Para los avisos de gastos se considera el neto completo antes del reparto. Las cuentas de prueba no se suman.</p>');
    if(key==='fuel')return show('Comparar gastos',costs(data));
    const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(key==='mic'&&Speech){
      if(recognition){recognition.stop();return;}
      const r=recognition=new Speech(),hint=dialog.querySelector('[data-hint]');
      r.lang='es-AR';hint.textContent='Te escucho…';
      r.onresult=ev=>{if(recognition===r){dialog.querySelector('input').value=ev.results[0][0].transcript;hint.textContent='Revisá la pregunta antes de consultar.';}};
      r.onerror=()=>{hint.textContent='Podés escribir la consulta.';};
      r.onend=()=>{if(recognition===r)recognition=null;if(hint.textContent==='Te escucho…')hint.textContent='';};
      try{r.start();}catch{r.onerror();r.onend();}return;
    }
    if(key==='ai')show(icon('spark')+'Asistente IA',`<div class="conversation" data-answer aria-live="polite"><p>${esc(insight(data)[0])}</p></div>
      <form class="ask"><input name="query" placeholder="Preguntá por tus cajas o autos" maxlength="200" required aria-label="Pregunta" autocomplete="off">${Speech?'<button type="button" aria-label="Dictar con el navegador" data-panel="mic" class="txt">'+icon('mic')+'</button>':''}<button class="mainbtn" aria-label="Consultar">${icon('send')}</button></form>
      <small data-hint>Las consultas no modifican saldos ni envían avisos.</small>
      <h3>Consultas rápidas</h3><div class="suggestions">${quick.map(([_,label],index)=>control('ask',label,'',String(index))).join('')}</div>`,true);
  }
  return {handle,reset};
}
