import {renderMobileDrivers,openClosureReview} from './admin-cashbox-mobile.js?v=20261213-chofer-real';

// This page uses the real mobile views with only in-memory examples.
function examples() {
  const accounts=[
    {uid:'demo-1',name:'Gisella',vehicle:{name:'Cruze',plate:'AB893QO'},cashbox:{revenue:0,expenses:0,toDavid:0}},
    {uid:'demo-2',name:'Javier',vehicle:{name:'Auto de prueba',plate:''},cashbox:{revenue:0,expenses:0,toDavid:0}},
    {uid:'demo-3',name:'Lucía',vehicle:{name:'',plate:''},cashbox:{revenue:190000,expenses:20000,toDavid:85000}}
  ];
  const now=Date.now();
  const cashboxClosures=[[5000000,15000000],[0,15000000]].map(([depositCents,transferCents],index)=>{
    const driver=accounts[index], cycleId='00000000-0000-4000-8000-00000000000'+(index+1);
    return {id:cycleId,cycleId,driverUid:driver.uid,driverName:driver.name,closedAtMs:now-index*3600000,
      remitted:(depositCents+transferCents)/100,depositCents,transferCents,
      status:'closed',reviewStatus:'pending',reviewVersion:0};
  });
  return {authorized:true,ready:true,accounts,cashboxClosures};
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
  function render() {
    list.innerHTML=renderMobileDrivers(state);
  }
  reset.onclick=()=>{
    dialog?.close();
    state=examples();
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
