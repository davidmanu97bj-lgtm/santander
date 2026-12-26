import {mountAdminWorkspace} from './admin-workspace.js?v=20261225-panel-ia';
import {vehicleEditor} from './vehicle-editor.js?v=20261214-ayuda';
import {modelOf} from './fleet.js?v=20261214-tablero';
import {mountEfficiencyHistory} from './efficiency-history.js?v=20261214-tablero';

// Only this tab owns these sample records. No Firebase, uploads or device storage.
const zone='America/Argentina/Buenos_Aires';
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:zone});
const monthKey=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit'});
const hour=3600000;

function examples(){
  const now=Date.now(),moves=[],cashboxClosures=[],rows=[];
  const drivers=[
    ['Ana Salas','cruze-ltz','AA001XX',178000,42000,6000],
    ['Bruno Arias','onix-lt','AB002XX',95000,27500,5000],
    ['Clara Suárez','spin-lt','AC003XX',220000,63000,7000],
    ['Diego Vera','cronos','AD004XX',165000,32500,4500],
    ['Elena Acosta','cruze-18','AE005XX',72000,30000,5500],
    ['Francisco Paz','prisma','AF006XX',0,0,0]
  ];
  // Hours since the most recent close, revenue, fuel, wash, cash deposit, review.
  const recent=[
    [7,405000,98000,7000,100000,'pending'],
    [4,320000,86000,6000,0,'pending'],
    [12,460000,145000,9000,153000,'rejected'],
    [18,360000,72000,8000,65000,'accepted'],
    [24,285000,95000,6000,0,'accepted']
  ];
  const accounts=drivers.map(([name,model,plate,revenue,fuel,wash],index)=>{
    const uid='demo-'+(index+1),car=modelOf(model);
    const vehicle={model,name:car.name,color:car.color,plate,year:2022};
    function period(cycleId,openedAtMs,end,gross,gas,cleaning){
      const expenses=gas+cleaning,net=gross-expenses;
      const fares=gross?Math.max(1,Math.floor(gross/25000)):0;
      const entries=[];
      for(let i=0;i<fares;i++){
        const amount=i===fares-1?gross-i*25000:25000;
        entries.push(['driver_collected',['Aeropuerto de Iguazú','Cataratas','Traslado al hotel'][i%3],amount]);
      }
      if(gas)entries.splice(1,0,['expense','Combustible',gas]);
      if(cleaning)entries.push(['expense','Lavadero',cleaning]);
      entries.forEach(([kind,detail,amount],i)=>{
        const expense=kind==='expense',id='m'+moves.length;
        const time=Math.floor(openedAtMs+(end-openedAtMs)*(i+1)/(entries.length+1));
        const proof=expense?new URL('#prueba-'+id,location.href).href:'';
        moves.push({id,driverUid:uid,driver:name,cycleId,kind,detail,amount,time,proof,
          method:expense?'Efectivo':'Cobro del chofer',label:expense?'Gasto':'Servicio'});
      });
      return {cycleId,openedAtMs,revenue:gross,expenses,net,serviceCount:fares,
        revenueCents:gross*100,fuelCents:gas*100,washCents:cleaning*100,
        driverShare:net/2,davidShare:net/2,toDavid:net/2,remitted:0};
    }
    function close(hours,gross,gas,cleaning,deposit,reviewStatus,corrected=false){
      const number=cashboxClosures.length+1;
      const cycleId='00000000-0000-4000-8000-'+String(number).padStart(12,'0');
      const closedAtMs=now-hours*hour;
      const box=period(cycleId,closedAtMs-24*hour,closedAtMs,gross,gas,cleaning);
      const row={...box,id:cycleId,driverUid:uid,driverName:name,status:'closed',
        time:closedAtMs,closedAtMs,toDavid:0,remitted:box.toDavid,
        depositCents:deposit*100,transferCents:(box.toDavid-deposit)*100,
        reviewStatus,reviewVersion:corrected?2:reviewStatus==='pending'?0:1,
        ...(corrected?{correctedAtMs:now-15*60000}:{}),
        remittanceId:number.toString(16).padStart(64,'0')};
      cashboxClosures.push(row);
      return row;
    }
    const history=[];
    if(recent[index])history.push(close(...recent[index],index===1));
    history.push(close(80+index,320000+index*18000,76000+index*7500,7000,0,'accepted'));
    const cashbox=period('open-'+uid,history[0].closedAtMs,now,revenue,fuel,wash);
    rows.push({uid,current:cashbox,history});
    return {uid,authUid:uid,name,vehicle,cashbox,balance:0};
  });
  return {authorized:true,ready:true,accounts,cashboxClosures,movements:moves,closures:[],
    report:{asOf:day.format(now),rows}};
}

function exampleImage(label,amount,name){
  const canvas=document.createElement('canvas');
  canvas.width=800;
  canvas.height=440;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#e9f5ef';
  ctx.fillRect(0,0,800,440);
  ctx.textAlign='center';
  ctx.fillStyle='#8f392c';
  ctx.font='bold 40px system-ui';
  ctx.fillText('EJEMPLO · SIN VALOR',400,88);
  ctx.fillStyle='#114a40';
  ctx.font='35px system-ui';
  ctx.fillText(label,400,188);
  ctx.font='bold 58px system-ui';
  ctx.fillText('$'+amount.toLocaleString('es-AR'),400,276);
  ctx.font='32px system-ui';
  ctx.fillText(name,400,360);
  canvas.setAttribute('role','img');
  canvas.setAttribute('aria-label',label+' de prueba de '+name+' por $'+amount.toLocaleString('es-AR'));
  return canvas;
}

function practiceRemittances(getState,refresh){
  return async input=>{
    const state=getState();
    const rows=state.cashboxClosures.filter(r=>r.driverUid===input.driverUid &&
      (!input.cycleId || input.cycleId===r.cycleId));
    if(input.action==='list'){
      return {items:rows.map(r=>({id:r.remittanceId,cycleId:r.cycleId,closed:true,
        createdAtMs:r.closedAtMs,status:'submitted',depositCents:r.depositCents,transferCents:r.transferCents,
        reviewStatus:r.reviewStatus,reviewVersion:r.reviewVersion}))};
    }
    if(input.action==='proof'){
      const row=rows.find(r=>r.remittanceId===input.remittanceId);
      const amount=row?.[input.kind+'Cents'];
      if(!['deposit','transfer'].includes(input.kind)||!amount)throw Error('Comprobante no disponible.');
      const label=input.kind==='deposit'?'Depósito Santander':'Transferencia por alias';
      const canvas=exampleImage(label,amount/100,row.driverName);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!blob||state!==getState())throw Error('Volvé a abrir el ejemplo.');
      return {url:URL.createObjectURL(blob),contentType:'image/png'};
    }
    const row=rows.find(r=>r.cycleId===input.cycleId);
    if(input.action==='review'&&row?.reviewStatus==='pending'&&row.reviewVersion===input.reviewVersion&&
        ['accepted','rejected'].includes(input.decision)){
      state.cashboxClosures=state.cashboxClosures.map(r=>r===row?
        {...r,reviewStatus:input.decision,reviewVersion:r.reviewVersion+1}:r);
      refresh();
      return {cycleId:row.cycleId,reviewStatus:input.decision};
    }
    throw Error('Volvé a abrir el ejemplo.');
  };
}

function practiceDocuments(state,{driverUid,month,overviewOnly}){
  if(!overviewOnly)throw Error('La descarga se habilita en la administración real.');
  const driver=state.accounts.find(d=>d.uid===driverUid);
  const gross=state.movements.filter(m=>m.driverUid===driverUid&&m.kind==='driver_collected'&&monthKey.format(m.time)===month)
    .reduce((total,m)=>total+m.amount,0);
  return {rows:driver&&gross?[{uid:driver.uid,name:driver.name,issues:[],invoices:[],
    closedMonth:month<monthKey.format(Date.now()),totals:{gross,driverCollected:gross,participation:gross*.4}}]:[]};
}

function practiceDialog(mount,title){
  const dialog=document.createElement('dialog');
  dialog.className='mc-dialog demo-car';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<header><strong></strong><button type="button">Cerrar</button></header><div class="mc-scroll"></div>';
  dialog.querySelector('strong').textContent=title;
  dialog.querySelector('button').onclick=()=>dialog.close();
  mount.append(dialog);
  return {dialog,body:dialog.querySelector('.mc-scroll')};
}

function mountPracticeEditor(mount,fields,getState,refresh){
  const {dialog,body}=practiceDialog(mount,'Prueba de autos');
  body.innerHTML='<label for="demoDriver">Chofer</label><select id="demoDriver" class="demo-driver-select"></select>';
  body.append(fields);
  body.insertAdjacentHTML('beforeend','<p role="status"></p><button type="button" class="demo-apply-car">Aplicar en la prueba</button>');
  const editor=vehicleEditor(fields),select=body.querySelector('select'),note=body.querySelector('[role=status]');
  const access=mount.querySelector('#adminDriversBtn');
  access.querySelector('[data-hub-drivers-label]').textContent='Probar autos 3D';
  function selectDriver(){
    const driver=getState().accounts.find(d=>d.uid===select.value);
    const {model,color,plate,year}=driver.vehicle;
    note.textContent='Solo cambia el ejemplo en esta pantalla.';
    editor.reset({id:driver.uid,vehicleModelKey:model,vehicleColor:color,vehicleYear:year,patente:plate});
  }
  select.onchange=selectDriver;
  access.onclick=()=>{
    const accounts=getState().accounts;
    select.replaceChildren(...accounts.map(d=>new Option(d.name,d.uid)));
    const active=mount.querySelector('#hubStage').dataset.driverUid;
    if(accounts.some(d=>d.uid===active))select.value=active;
    dialog.showModal();
    selectDriver();
  };
  body.querySelector('.demo-apply-car').onclick=()=>{
    try{
      const change=editor.read(select.value);
      if(change){
        const {car}=change,state=getState();
        if(car && state.accounts.some(d=>d.uid!==select.value && d.vehicle.plate===car.plate))
          throw Error('La patente ya está asignada a otro chofer de prueba.');
        const vehicle=car?{...car,name:modelOf(car.model).name}:{name:'',plate:''};
        state.accounts=state.accounts.map(d=>d.uid===select.value?{...d,vehicle}:d);
        refresh();
      }
      dialog.close();
    }catch(error){note.textContent=error.message;}
  };
  dialog.onclose=()=>editor.dispose();
}

export function openAdminPractice(){
  const $=id=>document.getElementById(id);
  const app=$('app'),main=app.querySelector('main'),mount=$('adminDashboard'),fields=$('fleetEditor');
  const phone=matchMedia('(max-width: 740px), (pointer: coarse) and (max-height: 540px) and (max-width: 980px)');
  document.title='EXPLORA · Prueba de administración';
  main.replaceChildren(mount);
  app.replaceChildren(main);
  mount.classList.add('hub-demo');
  $('hubMode').textContent='Modo de prueba';
  $('adminLogoutBtn').textContent='Reiniciar';
  $('hubAlerts').hidden=true;
  mount.querySelector('.ah-tools').hidden=true;

  let state=examples();
  const getState=()=>state;
  const refresh=()=>workspace.refresh();
  const unavailable=()=>{$('adminQuickStatus').textContent='Esta acción está disponible solo en la administración real.';};
  const workspace=mountAdminWorkspace({
    getState,historyView:mountEfficiencyHistory($('efficiencyHistory')),
    loadEfficiency:async()=>state.report,
    loadDocuments:input=>practiceDocuments(state,input),
    remittances:practiceRemittances(getState,refresh),
    openDebt:unavailable,openDigital:unavailable,onDriverAction:unavailable
  });
  mountPracticeEditor(mount,fields,getState,refresh);
  const receipt=practiceDialog(mount,'Comprobante de prueba');
  mount.addEventListener('click',event=>{
    const link=event.target.closest('a[href]');
    if(!link)return;
    const row=state.movements.find(m=>m.proof===link.href);
    if(!row)return;
    event.preventDefault();
    const canvas=exampleImage(row.detail,row.amount,row.driver);
    canvas.style.width='100%';
    receipt.body.replaceChildren(canvas);
    receipt.dialog.showModal();
  });
  function start(){
    state.compact=phone.matches;
    workspace.openDriverView('overview');
  }
  $('adminLogoutBtn').onclick=()=>{
    workspace.reset();
    state=examples();
    start();
  };
  phone.addEventListener('change',()=>{
    for(const dialog of mount.querySelectorAll('dialog.demo-car[open]'))dialog.close();
    workspace.reset();
    start();
  });
  mount.classList.remove('hidden');
  app.classList.remove('hidden');
  start();
}
