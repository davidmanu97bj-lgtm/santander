import {renderMobileDrivers,openClosureReview,driverEfficiencies} from './admin-cashbox-mobile.js?v=20261214-tablero';

import {vehicleEditor} from './vehicle-editor.js?v=20261214-tablero';
import {mountEfficiencyHistory} from './efficiency-history.js?v=20261214-tablero';

// This page uses the real mobile views with only in-memory examples.
function examples() {
  const accounts=[
    {uid:'demo-1',name:'Gisella',vehicle:{name:'Cruze 1.4',plate:'AB893QO'},cashbox:{cycleId:'open-1',revenue:100000,expenses:18000,toDavid:41000}},
    {uid:'demo-2',name:'Javier',vehicle:{name:'Onix',plate:'AA123BB'},cashbox:{cycleId:'open-2',revenue:0,expenses:0,toDavid:0}},
    {uid:'demo-3',name:'Lucía',vehicle:{name:'Spin',plate:'ABC123'},cashbox:{cycleId:'open-3',revenue:190000,expenses:20000,toDavid:85000}}
  ];
  const now=Date.now();
  const cashboxClosures=[[5000000,15000000],[0,15000000]].map(([depositCents,transferCents],index)=>{
    const driver=accounts[index], cycleId='00000000-0000-4000-8000-00000000000'+(index+1);
    return {id:cycleId,cycleId,driverUid:driver.uid,driverName:driver.name,closedAtMs:now-(index+3)*3600000,
      remitted:(depositCents+transferCents)/100,depositCents,transferCents,
      status:'closed',reviewStatus:'pending',reviewVersion:0};
  });
  const period=(income,fuel,wash)=>({revenueCents:income*100,fuelCents:fuel*100,washCents:wash*100});
  const asOf=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Buenos_Aires'}).format(now);
  const closed=[period(500000,85000,15000),period(400000,80000,20000)];
  const rows=accounts.map(({uid,cashbox},index)=>{
    const closure=cashboxClosures[index];
    const wash=[3000,0,5000][index];
    const current={cycleId:cashbox.cycleId,openedAtMs:closure?.closedAtMs??now-86400000,
      ...period(cashbox.revenue,cashbox.expenses-wash,wash)};
    const history=closure?[{cycleId:closure.cycleId,openedAtMs:closure.closedAtMs-86400000,
      closedAtMs:closure.closedAtMs,...closed[index]}]:[];
    return {uid,current,history};
  });
  rows[0].history.push({cycleId:'demo-anterior',openedAtMs:now-5*86400000,closedAtMs:now-3*86400000,...period(240000,40000,8000)});
  const report=driverEfficiencies(accounts,{asOf,rows});
  return {authorized:true,ready:true,accounts,cashboxClosures,report,raw:{asOf,rows}};
}

async function illustration(kind,closure) {
  const canvas=document.createElement('canvas');
  canvas.width=800;
  canvas.height=440;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#e9f5ef';
  ctx.fillRect(0,0,800,440);
  ctx.textAlign='center';
  ctx.fillStyle='#8f392c';
  ctx.font='bold 46px system-ui';
  ctx.fillText('EJEMPLO · SIN VALOR',400,112);
  ctx.fillStyle='#114a40';
  ctx.font='40px system-ui';
  ctx.fillText(kind==='deposit'?'Depósito Santander':'Transferencia por alias',400,216);
  ctx.font='bold 50px system-ui';
  ctx.fillText('$'+(closure[kind+'Cents']/100).toLocaleString('es-AR'),400,322);
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
  if(!blob)throw Error('No se pudo mostrar el ejemplo.');
  return {url:URL.createObjectURL(blob),contentType:'image/png'};
}

export function openAdminPractice() {
  const app=document.getElementById('app'),main=app.querySelector('main');
  const mount=document.getElementById('adminDashboard'),list=document.getElementById('adminDriverList');
  const reset=document.getElementById('adminLogoutBtn');
  document.title='EXPLORA · Prueba de administración';
  main.replaceChildren(mount);
  app.replaceChildren(main);
  mount.classList.add('compact-cashboxes');
  mount.querySelector('.admin-eyebrow').textContent='Prueba · Sin datos reales';
  document.getElementById('adminWorkspaceTitle').textContent='Caja por chofer';
  document.getElementById('adminWorkspaceSubtitle').hidden=true;
  mount.querySelector('.admin-primary-actions').hidden=true;
  mount.querySelector('.admin-driver-list-heading').hidden=true;
  document.getElementById('adminQuickStatus').textContent='';
  reset.textContent='Reiniciar prueba';
  let state=examples(),dialog;
  const editorRoot=document.getElementById('fleetEditor');
  const preview=document.createElement('dialog');
  preview.className='mc-dialog demo-car';
  preview.setAttribute('aria-label','Probar autos en 3D');
  preview.innerHTML='<header><strong>Prueba de autos</strong><button type="button">Cerrar</button></header><div class="mc-scroll"></div>';
  preview.querySelector('.mc-scroll').append(editorRoot);
  mount.append(preview);
  const editor=vehicleEditor(editorRoot);
  preview.onclose=()=>editor.dispose();
  preview.querySelector('header button').onclick=()=>preview.close();
  const toolbar=document.createElement('div');
  toolbar.className='demo-actions';
  toolbar.innerHTML='<button id="demoFleet" type="button">Probar autos 3D</button><button type="button" class="admin-outline">Rendimiento</button>';
  list.before(toolbar);
  toolbar.firstElementChild.onclick=()=>{
    preview.showModal();
    editor.reset({vehicleModelKey:'cronos',vehicleYear:2026,vehicleColor:'blanco',patente:'AA123BB'});
  };
  const desktop=matchMedia('(min-width:741px) and (pointer:fine)');
  const samples=document.createElement('div');
  toolbar.after(samples);
  const history=mountEfficiencyHistory(samples);
  const showHistory=open=>{
    samples.hidden=!open;
    list.hidden=open;
    toolbar.lastElementChild.hidden=!desktop.matches;
    toolbar.lastElementChild.textContent=open?'Volver a cajas':'Rendimiento';
    if(open){history.update(state.raw,state);history.render(state);}
    else history.reset();
  };
  toolbar.lastElementChild.onclick=()=>showHistory(samples.hidden&&desktop.matches);
  desktop.addEventListener('change',()=>showHistory(false));
  showHistory(false);
  function render() {
    list.innerHTML=renderMobileDrivers(state,state.report);
  }
  reset.onclick=()=>{
    dialog?.close();
    state=examples();
    showHistory(false);
    render();
  };
  list.onclick=event=>{
    const button=event.target.closest('[data-review-cycle]');
    if(!button)return;
    const snapshot=state;
    const closure=state.cashboxClosures.find(row=>row.cycleId===button.dataset.reviewCycle);
    const driver=state.accounts.find(row=>row.uid===closure?.driverUid);
    if(!driver)return;
    const current=()=>snapshot===state;
    const {cycleId,closedAtMs,depositCents,transferCents}=closure;
    const id=cycleId.slice(-1).repeat(64);
    async function call(input) {
      if(!current() || input.driverUid!==driver.uid || (input.cycleId && input.cycleId!==cycleId))
        throw Error('Volvé a abrir el ejemplo.');
      if(input.action==='list')return {items:[{id,cycleId,closed:true,createdAtMs:closedAtMs,
        status:'submitted',depositCents,transferCents}]};
      if(input.action==='proof' && input.remittanceId===id &&
          ['deposit','transfer'].includes(input.kind) && closure[input.kind+'Cents']>0)
        return illustration(input.kind,closure);
      if(input.action==='review' && ['accepted','rejected'].includes(input.decision)) {
        const reviewStatus=input.decision;
        state.cashboxClosures=state.cashboxClosures.map(row=>row.cycleId===cycleId
          ? {...row,reviewStatus,reviewVersion:row.reviewVersion+1} : row);
        render();
        return {cycleId,reviewStatus};
      }
      throw Error('Elegí una opción de prueba.');
    }
    dialog?.close();
    dialog=openClosureReview({driver,closure,decision:button.dataset.decision||'',call,current,mount});
  };
  render();
  mount.classList.remove('hidden');
  app.classList.remove('hidden');
}
