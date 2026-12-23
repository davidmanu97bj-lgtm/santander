const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp=ms=>new Date(ms).toLocaleString('es-AR',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'America/Argentina/Buenos_Aires'});
const checked=value=>value?' checked':'';
const badge=`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M4 16h16l-2-3V9a6 6 0 0 0-12 0v4zm6 3c1 2 3 2 4 0"/></svg>`;
const envelope='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><rect x="2.5" y="4.5" width="19" height="15" rx="3"/><path d="m3 6 8 6a1.7 1.7 0 0 0 2 0l8-6"/></svg>';
const messageHeading=(id,preview=false)=>`<h2 id="${id}">Mensaje</h2><small>De: <strong>David</strong>${preview?' · Vista previa':''}</small>`;
const historyList=(list)=>list.length?list.map(item=>`<article class="an-record"><strong>${esc(item.title)}</strong>
  <small>${stamp(item.createdAt)} · ${item.acceptedAt?'Aceptado el '+stamp(item.acceptedAt):'Sin aceptar'}</small>
  <p>${esc(item.body)}</p></article>`).join(''):'<p class="an-muted">Todavía no hay avisos para mostrar.</p>';
function driverCard(row,simulation=false){
  return `<article class="an-sample">${row.kind==='manual'?'':'<small>'+esc(row.title)+'</small>'}<p>${esc(row.body)}</p></article>
    <button type="button" ${simulation?'data-dismiss-demo':'data-accept="'+esc(row.id)+'"'} class="an-main">Aceptar</button>`;
}
function options(drivers){
  return drivers.map(d=>`<option value="${esc(d.id)}">${esc(d.full)}</option>`).join('');
}
function exampleOptions(config){
  return `<option value="auto">Según la caja de hoy</option>
    <optgroup label="Probar un ejemplo">
    ${config.charges.map(c=>`<option value="pending/${c.id}">${esc(c.label)} pendiente</option>
      <option value="ready/${c.id}">${esc(c.label)} con caja suficiente</option>`).join('')}
    <option value="review">Rendimiento bajo</option><option value="payment">Registrar el cobro</option>
    <option value="close">Cierre del viernes</option><option value="limit">Último día del canon</option></optgroup>`;
}
function configMarkup(c){
  const toggle=(id,label)=>`<label class="an-check"><input type="checkbox" name="${id}"${checked(c[id])}>${label}</label>`;
  return `<form id="anConfig">
    <h3>Gastos mensuales</h3>
    <p class="an-muted">Estos valores en pesos son internos y solo sirven para los avisos. Los pagos registrados conservan sus importes.</p>
    <div class="an-prices"><span>Concepto</span><span>Desde el día</span><span>Importe en $</span>
    ${c.charges.map(g=>`<label class="an-check"><input type="checkbox" name="on-${g.id}"${checked(g.enabled)}>${esc(g.label)}</label>
      <input required aria-label="Día de ${esc(g.label)}" type="number" min="1" max="28" inputmode="numeric" name="day-${g.id}" value="${g.day}">
      <input required aria-label="Importe de ${esc(g.label)}" type="number" min="1" max="999999999" inputmode="numeric" name="amount-${g.id}" value="${g.amount}">`).join('')}</div>
    <p class="an-muted">El aviso de vencimiento del canon aparece solo el último día del mes si sigue pendiente.</p>
    <h3>Reglas y tono</h3>
    ${toggle('ai','Redactar con IA cuando esté disponible')}
    ${toggle('closing','Cierre de los viernes si la caja tiene movimientos')}
    ${toggle('collection','Los lunes, recordar que se registra al pagar el pasajero')}
    ${toggle('efficiency','Revisar rendimiento a partir de tres viajes')}
    <div class="an-fields">
      <label>Rendimiento mínimo (%)<input required name="threshold" type="number" inputmode="numeric" min="1" max="99" value="${c.threshold}"></label>
      <label>Avisos diarios de rutina<input required name="maxDaily" type="number" inputmode="numeric" min="1" max="3" value="${c.maxDaily}"></label>
      <label>Tono<select name="tone"><option value="cercano">Cercano</option><option value="directo"${c.tone==='directo'?' selected':''}>Directo</option></select></label>
    </div>
    <p class="an-muted">El cierre, el vencimiento y los mensajes manuales tienen prioridad sobre el límite diario.</p>
    <label class="an-check an-mode"><input type="checkbox" name="live"${checked(c.live)}>Habilitar avisos en la app de los choferes</label>
    <button class="an-main">Guardar configuración</button></form>`;
}
function configData(form,config){
  const data=new FormData(form),c={...config};
  for(const k of ['live','ai','efficiency','closing','collection'])c[k]=data.has(k);
  for(const k of ['threshold','maxDaily'])c[k]=Number(data.get(k));
  c.tone=data.get('tone');
  c.charges=c.charges.map(g=>({...g,enabled:data.has('on-'+g.id),amount:Number(data.get('amount-'+g.id)),day:Number(data.get('day-'+g.id))}));
  return c;
}
const sourceLabels={ai:'Redactado con IA',fixed:'Texto de vencimiento',admin:'Mensaje manual',
  disabled:'Texto de respaldo · IA desactivada',unavailable:'Texto de respaldo · IA no disponible',
  coverage:'Texto de respaldo · La IA no indicó con claridad que la caja alcanza',
  invalid:'Texto de respaldo · Se usó el mensaje guardado para respetar las reglas del aviso',quota:'Texto de respaldo · Revisá el saldo de la API de OpenAI'};
function panelMarkup({drivers,config,manual,today}){
  const names=options(drivers);
  const feed=drivers.flatMap(d=>d.items.map(i=>({...i,driver:d.full}))).sort((a,b)=>b.createdAt-a.createdAt);
  return `<div class="an-mode"><b>${config.live?'Envíos habilitados':'Solo vista previa'}</b>
    <span>${config.live?'Los choferes pueden ver sus avisos al abrir la app.':'Los choferes no reciben mensajes.'}</span></div>
    <nav aria-label="Administrar avisos">
      <button data-tab="preview">Vista previa</button><button data-tab="manual">Escribir</button>
      <button data-tab="rules">Ajustes</button><button data-tab="log">Historial</button>
    </nav>
    <section data-page="preview">
      <p class="an-muted">EXPLORA elige el aviso de cada chofer según su caja. Los ejemplos son opcionales. Solo tenés que escribir si querés agregar un mensaje propio.</p>
      <div class="an-fields"><label>Chofer<select id="anDriver">${names}</select></label>
      <label>Situación<select id="anEvent">${exampleOptions(config)}</select></label></div>
      <button class="an-main" id="anGenerate" ${drivers.length?'':'disabled'}>Generar vista previa</button>
      <div id="anSample" aria-live="polite"></div>
      <h3>Resumen de hoy</h3>
      <p class="an-muted">Decisión automática según los últimos movimientos sincronizados. Tocá un nombre para probar el aviso.</p>
      ${drivers.map(d=>`<button class="an-line" data-person="${esc(d.id)}"><div><strong>${esc(d.full)}</strong><small>${esc(d.reason||"")}</small></div><span>${esc(d.next)} ›</span></button>`).join('')||'<p>No hay choferes activos.</p>'}
    </section>
    <section data-page="manual" hidden><form id="anCompose">
      <label>Destinatarios<select name="target"><option value="all">Todos los choferes activos</option>${names}</select></label>
      <label>Mensaje<textarea required rows="3" maxlength="380" name="body" placeholder="Acordate de registrar el cobro apenas te paga el pasajero."></textarea></label>
      <p class="an-muted">Usá {nombre} donde quieras saludar. Si lo omitís, lo agregamos al comienzo. Evitá cifras, importes y porcentajes.</p>
      <div class="an-fields"><label>Desde<input required name="start" type="date" min="${today}" value="${today}"></label>
      <label>Hasta<input required name="end" type="date" min="${today}" value="${today}"></label></div>
      <div id="anManualExample" class="an-muted" aria-live="polite"></div>
      <button class="an-try" type="button" data-manual-demo hidden>Ver como chofer</button>
      <button class="an-main" ${config.live&&drivers.length?'':'disabled'}>Publicar aviso</button>
      ${config.live?'':'<p class="an-muted">En vista previa podés probar el texto sin publicarlo.</p>'}
    </form>
    ${manual.length?'<h3>Programados y vigentes</h3>':''}
    ${manual.map(m=>`<article class="an-record"><strong>${m.target==='all'?'Todos':esc(drivers.find(d=>d.id===m.target)?.full||'Chofer inactivo')}</strong>
      <small>${esc(m.start)} – ${esc(m.end)}</small><p>${esc(m.body)}</p><button class="an-sub" data-withdraw="${esc(m.id)}">Retirar aviso</button></article>`).join('')}
    </section>
    <section data-page="rules" hidden>${configMarkup(config)}</section>
    <section data-page="log" hidden><h3>Últimos avisos por chofer</h3>${feed.length?historyList(feed.map(i=>({...i,title:i.driver+' · '+i.title}))):'<p class="an-muted">Acá vas a ver cuándo aceptan los avisos. Las pruebas quedan afuera del historial.</p>'}</section>`;
}

export function mountNotices({admin,active,call,ready}){
  const button=document.getElementById(admin?'adminNoticeBtn':'driverNoticeBtn');
  if(!button)return {dispose(){}};
  const dialog=document.createElement('dialog');
  dialog.className='an-dialog'+(admin?' an-admin':'');
  dialog.setAttribute('aria-labelledby','anTitle');
  dialog.innerHTML=`<div class="an-head"><span>${badge}</span><div class="an-heading"><small>EXPLORA · ${admin?'Administración':'Chofer'}</small>
    <h2 id="anTitle">${admin?'Avisos inteligentes':'Avisos'}</h2></div>
    <button type="button" id="anClose" aria-label="Cerrar avisos">×</button></div>
    <div id="anScroll"><div id="anContent"></div><div role="status" id="anStatus"></div></div>`;
  document.body.append(dialog);
  const $=s=>dialog.querySelector(s);
  const status=$('#anStatus'),content=$('#anContent'),scroll=$('#anScroll');
  const heading=$('.an-heading'),originalHeading=heading.innerHTML;
  const controller=new AbortController(),signal=controller.signal;
  const current=()=>active()&&!signal.aborted;
  let demo,lastSample;
  let panel,revision=0,tab='preview',pending=false,timer,displayed='',lastRequest=0;
  const show=()=>{
    if(!dialog.open)dialog.showModal();
    scroll.scrollTop=0;
  };
  const announce=(message,error=false)=>{
    status.textContent=message;
    status.classList.toggle('an-error',error);
    if(message&&dialog.open)status.scrollIntoView({block:'nearest'});
  };
  async function run(action,receive){
    if(!current()||pending)return;
    const version=++revision;
    pending=true;
    content.inert=true;
    announce('');
    dialog.setAttribute('aria-busy','true');
    try{
      const result=await call(action);
      if(current()&&version===revision)receive(result);
    }catch(err){
      if(current()&&version===revision&&dialog.open){
        const known=/invalid-argument|failed-precondition|permission-denied|aborted|not-found|resource-exhausted/.test(err.code);
        announce(known?err.message:'No se pudo consultar el servidor. Revisá la conexión y volvé a intentar.',true);
      }
    }finally{
      if(version===revision){pending=false;content.inert=false;dialog.removeAttribute('aria-busy');}
    }
  }
  function switchTab(next){
    tab=next;
    for(const b of dialog.querySelectorAll('[data-tab]'))b.setAttribute('aria-pressed',String(b.dataset.tab===tab));
    for(const p of dialog.querySelectorAll('[data-page]'))p.hidden=p.dataset.page!==tab;
    scroll.scrollTop=0;announce('');
  }
  function renderPanel(){
    content.innerHTML=panelMarkup(panel);
    switchTab(tab);
  }
  function loadPanel(){
    if(pending)return;
    content.innerHTML='<p class="an-muted">Consultando las cajas…</p>';
    show();
    run({action:'panel'},data=>{panel=data;renderPanel();});
  }
  function save(payload,done){
    run({...payload,version:panel.version},result=>{
      Object.assign(panel,result);
      renderPanel();announce(done);
    });
  }
  function simulate(sample=lastSample){
    if(!sample||demo?.open||!admin)return;
    demo=document.createElement('dialog');
    demo.className='an-dialog an-demo';
    demo.setAttribute('aria-labelledby','anPreviewTitle');
    demo.innerHTML=`<div class="an-head"><span>${envelope}</span><div>${messageHeading('anPreviewTitle',true)}</div><button class="an-demo-close" type="button" aria-label="Cerrar simulación">×</button></div>
      <div class="an-demo-body">${driverCard(sample,true)}</div>`;
    const simulation=demo;
    simulation.addEventListener('click',e=>{
      if(e.target.closest('.an-demo-close,[data-dismiss-demo]'))simulation.close();
    });
    simulation.addEventListener('close',()=>simulation.remove(),{once:true});
    document.body.append(simulation);
    simulation.showModal();
  }
  function generate(){
    if(!$('#anDriver').value)return;
    const [kind,charge]=$('#anEvent').value.split('/');
    const sample=$('#anSample');
    lastSample=null;
    sample.innerHTML='<p class="an-muted">Preparando el mensaje…</p>';
    run({action:'preview',driver:$('#anDriver').value,kind,...(charge?{charge}:{})},({item,explanation})=>{
      lastSample=item;
      sample.innerHTML=item?`<article class="an-sample"><small>${kind==='auto'?'Según la caja':'Ejemplo'} · ${esc(item.title)}</small>
        <p>${esc(item.body)}</p><small>${esc(sourceLabels[item.reason||item.source]||'Vista previa')} · Sin enviar</small></article>
        ${explanation?'<p class="an-muted">'+esc(explanation)+'</p>':''}
        <button type="button" class="an-try" data-simulate>Ver como chofer</button>`:
        '<p class="an-muted">No corresponde ningún aviso por ahora. Podés elegir un ejemplo en Situación.</p>';
    });
  }
  function previewManual(){
    const form=$('#anCompose'),d=panel.drivers.find(x=>x.id===form.elements.target.value)||panel.drivers[0];
    const text=form.elements.body.value.trim();
    $('[data-manual-demo]').hidden=!d||!text||/[\p{N}\p{Sc}%‰<>]/u.test(text);
    $('#anManualExample').textContent=!d||!text?'':(text.includes('{nombre}')?text.replace('{nombre}',d.name):d.name+', '+text);
  }
  function adminSubmit(event){
    event.preventDefault();
    if(pending)return;
    if(event.target.id==='anConfig'){
      const config=configData(event.target,panel.config);
      const confirmLive=config.live&&!panel.config.live;
      if(confirmLive&&!confirm('¿Habilitar los avisos para los choferes? Al entrar verán los avisos automáticos y los manuales vigentes.'))return;
      save({action:'save',config,confirmLive},'Configuración guardada.');
    }else if(event.target.id==='anCompose'&&panel.config.live){
      const data=Object.fromEntries(new FormData(event.target));
      if(!data.body.trim()||/[\p{N}\p{Sc}%‰<>]/u.test(data.body)){
        announce('Escribí un mensaje sin cifras, importes ni porcentajes.',true);return;
      }
      if(data.end<data.start){announce('La fecha final debe ser igual o posterior al inicio.',true);return;}
      const who=event.target.elements.target.selectedOptions[0].textContent;
      if(confirm('¿Publicar este aviso para '+who+'?'))save({...data,action:'publish'},'Aviso programado.');
    }
  }
  function driverDisplay(data,force){
    if(data.retry){clearTimeout(timer);timer=setTimeout(()=>check(false),6000);}
    button.hidden=!data.live;
    if(!data.live){if(dialog.open)dialog.close();return;}
    const row=data.items.find(i=>i.id===data.currentId&&!i.acceptedAt);
    button.classList.toggle('an-unread',!!row);
    if(!force&&(!row||row.id===displayed||!available()))return;
    if(row)displayed=row.id;
    heading.innerHTML=row?messageHeading('anTitle'):originalHeading;
    $('.an-head>span').innerHTML=row?envelope:badge;
    content.innerHTML=`${row?driverCard(row):''}
      ${force?'<h3>Historial</h3>'+historyList(data.items.filter(i=>i.acceptedAt)):''}`;
    show();
  }
  function available(){
    return current()&&document.visibilityState!=='hidden'&&navigator.onLine!==false&&ready()&&
      !document.querySelector('dialog[open],.modal:not(.hidden):not([hidden])')&&
      !document.activeElement?.matches('input,textarea,select,[contenteditable=true]');
  }
  function check(force=false){
    if(pending||!current())return;
    if(!force&&!available()){
      if(!dialog.open&&navigator.onLine!==false&&document.visibilityState!=='hidden'){
        clearTimeout(timer);timer=setTimeout(()=>check(),5000);
      }
      return;
    }
    if(force){
      heading.innerHTML=originalHeading;$('.an-head>span').innerHTML=badge;
      content.innerHTML='<p class="an-muted">Consultando avisos…</p>';show();
    }
    lastRequest=Date.now();
    run({action:'inbox'},data=>driverDisplay(data,force));
  }
  $('#anClose').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{
    revision++;pending=false;content.inert=false;dialog.removeAttribute('aria-busy');content.replaceChildren();announce('');
  });
  content.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b||pending)return;
    if(!admin){
      if(b.dataset.accept)run({action:'accept',id:b.dataset.accept},()=>{
        button.classList.remove('an-unread');dialog.close();
      });
      return;
    }
    if(b.dataset.tab)switchTab(b.dataset.tab);
    if(b.id==='anGenerate')generate();
    if(b.hasAttribute('data-simulate'))simulate();
    if(b.hasAttribute('data-manual-demo'))simulate({kind:'manual',title:'Mensaje de administración',body:$('#anManualExample').textContent});
    if(b.dataset.person){
      $('#anDriver').value=b.dataset.person;$('#anEvent').value='auto';scroll.scrollTop=0;generate();
    }
    if(b.dataset.withdraw&&confirm('¿Retirar este aviso? Se dejará de mostrar.')){
      save({action:'withdraw',id:b.dataset.withdraw},'Aviso retirado.');
    }
  });
  if(admin){
    button.hidden=false;
    button.addEventListener('click',loadPanel,{signal});
    content.addEventListener('submit',adminSubmit);
    content.addEventListener('input',e=>{
      if(e.target.closest('#anCompose'))previewManual();
      if(e.target.closest('[data-page="preview"]'))$('#anSample').replaceChildren();
    });
  }else{
    button.addEventListener('click',()=>check(true),{signal});
    const resume=()=>{
      if(document.visibilityState!=='hidden'&&Date.now()-lastRequest>60000)check();
    };
    // Re-evaluate confirmed changes once the driver has finished entering a fare or expense.
    document.getElementById('driverCashbox')?.addEventListener('cb-summary-updated',()=>{
      if(button.hidden||!current())return;
      clearTimeout(timer);
      const afterSync=()=>{
        if(!current()||button.hidden)return;
        if(pending||dialog.open){timer=setTimeout(afterSync,4500);return;}
        check();
      };
      timer=setTimeout(afterSync,3200);
    },{signal});
    document.addEventListener('visibilitychange',resume,{signal});
    window.addEventListener('online',resume,{signal});
    timer=setTimeout(()=>check(),1600);
  }
  const refresh=admin?null:setInterval(()=>{if(Date.now()-lastRequest>=240000&&available())check();},60000);
  return {dispose(){
    controller.abort();clearTimeout(timer);clearInterval(refresh);
    if(demo?.open)demo.close();
    demo?.remove();
    if(dialog.open)dialog.close();
    dialog.remove();button.hidden=true;button.classList.remove('an-unread');
  }};
}
