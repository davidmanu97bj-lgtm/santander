import {cleanPlate,validPlate,modelOf,paintHex} from './fleet.js?v=20261214-tablero'

const pi=Math.PI,tau=pi*2,cos=Math.cos,sin=Math.sin
// The meshes share a floor, materials and panel tools, but the panels are built
// from each body's dimensions, wheel centres and profile. X points to the rear,
// Y up and Z across. Lengths in metres, excluding mirrors, rails and plates.
const cruze={
  name:'CRUZE',length:4.64,width:1.804,front:.9725,base:2.70,tire:.329,bumper:.312,
  roof:[[-1.09,.896],[-.89,1.032],[-.57,1.242],[-.29,1.36],[-.02,1.413],[.33,1.433],[.65,1.406],[.92,1.341],[1.28,1.219],[1.64,1.102],[1.875,1.049]],
  glass:[-.36,.817,1.491], rim:5
}
const bodies=new Map([
  ['cruze-ltz',{...cruze,trim:'LTZ'}],
  // Cronos Drive, 185/60 R15. The short nose and high trunk are relative to
  // the front bumper, not a scale transformation of another sedan.
  ['cronos',{
    name:'CRONOS',trim:'1.3',length:4.364,width:1.724,front:.813,base:2.521,tire:.3015,bumper:.246,
    roof:[[-1.086,.929],[-.728,1.21],[-.454,1.373],[-.213,1.434],[.112,1.462],[.438,1.447],[.738,1.38],[1.102,1.206],[1.416,1.077]],
    glass:[-.453,.703,1.083],rim:5
  }],
  ['onix-lt',{
    name:'ONIX',trim:'LT',length:4.48,width:1.746,front:.888,base:2.6,tire:.303,bumper:.289,
    roof:[[-1.074,.90],[-.67,1.19],[-.34,1.35],[.02,1.401],[.42,1.42],[.796,1.369],[1.18,1.235],[1.43,1.119],[1.631,1.042]],
    glass:[-.353,.752,1.24],rim:6
  }],
  ['spin-lt',{
    name:'SPIN',trim:'LT',length:4.36,width:1.735,front:.881,base:2.62,tire:.318,bumper:.206,
    roof:[[-1.27,.946],[-.93,1.184],[-.465,1.49],[-.183,1.553],[.3,1.569],[1.106,1.56],[1.486,1.528],[1.592,1.479],[1.695,1.27],[1.812,1.042]],
    glass:[-.461,1.58,1.595],rim:5
  }],
  ['prisma',{
    name:'PRISMA',trim:'1.4',length:4.282,width:1.705,front:.825,base:2.528,tire:.307,bumper:.258,
    roof:[[-1.126,.901],[-.79,1.151],[-.47,1.31],[-.22,1.361],[.147,1.377],[.578,1.342],[.854,1.253],[1.154,1.12],[1.367,1.024]],
    glass:[-.459,.64,1.067],rim:8
  }],
  ['cruze-18',{
    name:'CRUZE',trim:'1.8',length:4.597,width:1.788,front:.968,base:2.685,tire:.325,bumper:.31,
    roof:[[-1.037,.89],[-.778,1.091],[-.442,1.317],[-.169,1.387],[.21,1.427],[.557,1.396],[.855,1.31],[1.187,1.157],[1.51,1.023]],
    glass:[-.43,.705,1.246],rim:5
  }]
])
function paintRamp(color) {
  if(color==='#e5ebee')return ['e5ebee','dfe4e8','d9dfe4','c1cbd3','687780']
  if(color==='#989da2')return ['989da2','90969b','888e93','737a81','393f47']
  if(color==='#1a385f')return ['1a385f','122f56','102848','0a1e39','051729']
  // Preserve the chosen hue on the side panels. Vary the roof, bumpers,
  // creases and door gaps separately, even on a jet-black finish.
  const channels=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16))
  const shade=(gain,light=0)=>channels.map(n=>Math.round(n*gain+light).toString(16).padStart(2,'0')).join('')
  return [shade(.94,15),color.slice(1),shade(.93),shade(.79),shade(.42)]
}
export function buildCar(vehicle={}){
  const model=modelOf(vehicle?.model)
  const spec=bodies.get(model?.id)||bodies.get('cruze-ltz')
  const onix=spec.name==='ONIX',spin=spec.name==='SPIN',prisma=spec.name==='PRISMA',old=spec.trim==='1.8'
  const cruzeII=spec.name==='CRUZE'&&!old,ltz=spec.trim==='LTZ',cronos=spec.name==='CRONOS'
  const [white,metal,pearl,accent,seam]=paintRamp(paintHex(vehicle?.color)||paintHex(model?.color)||'#e5ebee')
  const rawPlate=vehicle?.plate===undefined&&!vehicle?.model?'AB893QO':String(vehicle?.plate||'')
  const plateText=cleanPlate(rawPlate)
  const registration=validPlate(plateText)?plateText:''
  const verts=[],tris=[],rgb=hex=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255)
  const unit=a=>{let n=Math.hypot(...a)||1;return a.map(v=>v/n)}
  const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
  const graphite='182830',glass='213d4c',dark='101b25',chrome='c2d1d9'
  function vert(p,n,c,m){verts.push(...p,...n,...c,m);return verts.length/10-1}
  function face(points,c,m=0){
    let n=unit(cross(sub(points[1],points[0]),sub(points[2],points[0]))),cc=rgb(c)
    const ids=points.map(p=>vert(p,n,cc,m))
    for(let t=1;t<ids.length-1;t++)tris.push(ids[0],ids[t],ids[t+1])
  }
  function shell(rows,c,m=0){
    let cc=rgb(c),L=rows[0].length,N=rows.length,idx=[]
    rows.forEach((row,j)=>{
      idx[j]=row.map((p,i)=>{
        let d=sub(row[(i+1)%L],row[(i+L-1)%L])
        let v=sub(rows[Math.min(N-1,j+1)][i],rows[Math.max(0,j-1)][i])
        return vert(p,unit(cross(v,d)),cc,m)
      })
      if(j>0)row.forEach((p,i)=>{let k=(i+1)%L;tris.push(idx[j-1][i],idx[j][i],idx[j-1][k],idx[j][i],idx[j][k],idx[j-1][k])})
    })
    ;[rows[0],rows[N-1]].forEach((r,top)=>{
      let n=unit(cross(sub(r[1],r[0]),sub(r[Math.floor(L/2)],r[0])))
      if(top)n=n.map(v=>-v)
      let avg=r.reduce((a,b)=>a.map((x,i)=>x+b[i]/L),[0,0,0])
      let ct=vert(avg,n,cc,m),ids=r.map(p=>vert(p,n,cc,m))
      ids.forEach((id,i)=>tris.push(ct,id,ids[(i+1)%L]))
    })
  }
  function roundrow(y,x0,x1,z,r,offset=0,s=7){
    r=Math.min(r,z-.0001,(x1-x0)*.5-.0001)
    let row=[]
    for(let j=0;j<4;j++)for(let k=0;k<=s;k++){
      const a=(j+k/s)*pi/2
      row.push([(j===0||j===3?x1-r:x0+r)+cos(a)*r,y,offset+(j<2?z-r:r-z)+sin(a)*r])
    }
    return row
  }
  function block(x,y,z,w,h,d,r,c,m=0){
    let fillet=Math.min(h*.42,r*.62)
    let layers=[[0,1],[.28,.27],[1,0]]
    let rows=layers.map(([k,b])=>roundrow(y-h/2+k*fillet,x-w/2+b*fillet,x+w/2-b*fillet,d/2-b*fillet,r-b*fillet,z,3))
    rows.push(...rows.slice().reverse().map(row=>row.map(p=>[p[0],2*y-p[1],p[2]])))
    shell(rows,c,m)
  }
  function lathe(rings,c,m,map=(x,y,z)=>[x,y,z],n=40){
    shell(rings.map(([y,r])=>Array.from({length:n},(_,i)=>map(r*cos(tau*i/n),y,r*sin(tau*i/n)))),c,m)
  }
  function beam(a,b,r,c,m=0){
    let d=unit(sub(b,a)),p=unit(cross(d,Math.abs(d[0])<.9?[1,0,0]:[0,0,1])),q=cross(d,p)
    shell([a,b].map(o=>Array.from({length:7},(_,i)=>o.map((v,k)=>v+r*(p[k]*cos(i*tau/7)-q[k]*sin(i*tau/7))))),c,m)
  }
  lathe([[-.114,2.51],[-.108,2.57],[-.09,2.60],[-.023,2.60],[-.012,2.584]],'1b312f',3,undefined,112)
  lathe([[-.047,2.601],[-.03,2.602],[-.007,2.577]],'8da9a1',3,undefined,112)
  lathe([[-.012,2.587],[.001,2.568]],'3e7868',5,undefined,112)
  // Local origin of the common front clip. Centre each model on the stand
  // after assembly, leaving the shadow disc in place.
  const bodyStart=verts.length, nose=-2.328, rear=nose+spec.length-spec.bumper
  const xEnd=sign=>sign<0?-2:rear
  const black='09121b'
  const mix=(a,b,t)=>a+(b-a)*t, sq=x=>x*x, clamp=x=>Math.min(1,Math.max(0,x))
  const peak=(x,w)=>Math.exp(-sq(x/w)), blend=(u,v,t)=>u.map((x,i)=>mix(x,v[i],t))
  const curve=points=>x=>{
    let i=0;while(i<points.length-2&&x>points[i+1][0])i++
    const [a,b]=points[i],[c,d]=points[i+1],p=points[Math.max(i-1,0)],q=points[Math.min(i+2,points.length-1)]
    const t=clamp((x-a)/(c-a)),u=1-t
    return u*u*(1+2*t)*b+t*t*(3-2*t)*d+t*u*(c-a)*(u*(d-p[1])/(c-p[0])-t*(q[1]-b)/(q[0]-a))
  }
  function panel(F,n,m,color,type=1){
    const col=rgb(color)
    let rows=[]
    for(let j=0;j<=m;j++){const row=[];for(let i=0;i<=n;i++)row.push(F(i/n,j/m));rows.push(row)}
    for(let j=0;j<=m;j++)for(let i=0;i<=n;i++){
      const a=rows[j][i],du=sub(rows[j][Math.min(n,i+1)],rows[j][Math.max(0,i-1)])
      const dv=sub(rows[Math.min(m,j+1)][i],rows[Math.max(0,j-1)][i])
      const norm=cross(du,dv)
      if(Math.hypot(...norm)<1e-10)norm[1]=1
      const b=vert(a,unit(norm),col,type)
      if(i&&j)tris.push(b-n-2,b-n-1,b,b-n-2,b,b-1)
    }
  }
  function line(F,steps,radius,color,type=0){
    const col=rgb(color),points=Array.from({length:steps+1},(_,i)=>F(i/steps))
    let axis
    points.forEach((p,j)=>{
      const d=unit(sub(points[Math.min(j+1,steps)],points[Math.max(0,j-1)]))
      if(!axis)axis=Math.abs(d[1])<.85?[0,1,0]:[1,0,0]
      let u=unit(cross(d,axis));axis=cross(u,d)
      for(let i=0;i<6;i++){
        let n=u.map((v,k)=>v*cos(i*tau/6)+axis[k]*sin(i*tau/6))
        const k=vert(p.map((v,l)=>v+n[l]*radius),n,col,type)
        if(j){let h=i===5?k-5:k+1;tris.push(k-6,h-6,k,h-6,k,h)}
      }
    })
  }
  function strip(a,b,n,m,c,t=1){panel((u,v)=>blend(a(u),b(u),v),n,m,c,t)}
  function oval(o,rx,ry,rz,c,t=0){
    panel((u,v)=>[o[0]+rx*cos(u*tau)*sin(v*pi),o[1]+ry*cos(v*pi),o[2]+rz*sin(u*tau)*sin(v*pi)],16,9,c,t)
  }
  const axles=[nose+spec.front,nose+spec.front+spec.base],R=spec.tire,arch=R+.045
  const first=spec.roof[0][0],last=spec.roof.at(-1)[0], [windshield,rearGlass,quarter]=spec.glass
  const fender=x=>Math.min(Math.abs(x-axles[0]),Math.abs(x-axles[1]))
  const bottom=x=>{
    const dx=fender(x)
    return dx>arch?.163:Math.max(.163,R+Math.sqrt(Math.max(0,arch*arch-dx*dx)))
  }
  const bw=curve([[-2,.831],[-1.74,.886],[axles[0],.897],[-.89,.881],[-.1,.877],[.62,.883],[axles[1],.902],[rear-.24,.891],[rear,.845]])
  const shoulder=curve(spin?
    [[-2,.85],[-1.64,.921],[-1.27,.946],[-.7,.969],[.4,.994],[1.3,1.01],[rear,1.031]]:
    cronos?[[-2,.821],[-1.73,.862],[-1.24,.915],[-.78,.939],[.31,.974],[1.25,1.038],[rear,1.061]]:
    old?[[-2,.817],[-1.7,.856],[-1.28,.878],[-.8,.898],[.25,.928],[1.28,.991],[rear,.993]]:
    prisma?[[-2,.78],[-1.7,.852],[-1.28,.893],[-.8,.912],[.25,.949],[1.28,1.011],[rear,1.001]]:
    [[-2,.766],[-1.7,.829],[-1.28,.88],[-.8,.9],[.25,.943],[1.28,cruzeII?1.015:1.001],[rear,cruzeII?1.033:1.012]])
  const crease=curve(spin?
    [[-2,.74],[-1.59,.8],[-.85,.868],[.14,.897],[1.21,.91],[rear,.933]]:
    cronos?[[-2,.713],[-1.62,.782],[-.9,.865],[.17,.919],[1.06,.957],[rear,.931]]:
    [[-2,.651],[-1.65,.732],[-1.2,.788],[.12,.866],[1.32,.949],[rear,.934]])
  const width=(x,y)=>{
    const rise=clamp((y-.16)/.16),b=shoulder(x)-y,at=crease(x)-y,radial=Math.hypot(fender(x),Math.max(0,y-R))
    return bw(x)+(spec.width-1.804)/2-.055*sq(1-rise)-.029*peak(y-.365-(spin?.026:.113)*x,.086)+.011*peak(at,.02)
      -.019*peak(at-.074,.064)-.057*peak(b,.043)+.016*peak(radial-arch-.015,.043)
  }
  function side(s,x,y,lift=0){return [x,y,s*(width(x,y)+lift)]}
  const roof=curve(spec.roof)
  function topWidth(x){return width(x,shoulder(x))-(spin?.133:.247)*(roof(x)-shoulder(x))-.051*peak(x-.45,1.06)}
  function pillar(s,x,y,push=0){
    let yy=shoulder(x),t=clamp((y-yy)/Math.max(.0001,roof(x)-yy))
    return [x,y,s*(mix(width(x,yy),topWidth(x),t)+.018*sin(t*pi)+push)]
  }
  const cab=(x,t,up=0)=>{
    const f=1-t*t
    return [x-.106*f*(peak(x-first,.55)+(spin?-.66:1)*peak(x-last,.62)),roof(x)+f*(.049+.004*peak(x-.05,.6))+up,topWidth(x)*t]
  }
  function edge(end,z,y,over=0){
    let v=Math.abs(z)/Math.max(.64,width(xEnd(end),y)),b=clamp(v)
    const deep=end<0?.328-(old||spin?.063:.103)*sq(clamp((y-.57)/.29))-.08*sq(clamp((.45-y)/.31)):spec.bumper-.055*sq(clamp((y-.64)/.39))-.105*sq(clamp((.49-y)/.32))
    const indent=end===1?.033*peak(y-.65,.143)*peak(z,.4)
      :.032*peak(y-(.398+.45*(Math.abs(z)-.57)),.069)*peak(Math.abs(z)-.682,.134)
    return [xEnd(end)+end*(-indent+deep*(1-.27*sq(b)-.73*Math.pow(b,4))+over),y,z]
  }
  const onEnd=(sign,u,y)=>edge(sign,width(xEnd(sign),y)*u,y)
  function crossEdge(sign,t){return onEnd(sign,t,shoulder(xEnd(sign)))}
  // Brightwork and sheet metal
  block((rear-2)/2,.19,0,rear+2.048,.098,1.429,.14,black)
  for(const s of [-1,1]){
    // Align the edge of the panel with the wheel arches.
    let seg=-2
    const section=(n,at)=>panel((u,v)=>{
      const x=at(u)
      return side(s,x,mix(bottom(x),shoulder(x),v))
    },n,29,metal)
    for(const x of axles){
      section(Math.ceil((x-arch-seg)*24),u=>mix(seg,x-arch-.00001,u))
      section(38,u=>x-(arch-.00001)*cos(pi*u))
      seg=x+arch+.00001
      for(const q of [-1,1]){
        const edge=x+q*arch
        strip(t=>side(s,edge-.0001,mix(.163,R+.004,t)),t=>side(s,edge+.0001,mix(.163,R+.004,t)),5,1,metal)
      }
    }
    section(9,u=>mix(seg,rear,u))
    for(const x of axles){
      const flare=(t,r,p)=>{const a=pi*t,xx=x+r*cos(a),y=R+r*sin(a);return side(s,xx,y,p)}
      strip(t=>flare(t,arch-.005,.006),t=>flare(t,arch+.022,.009),36,1,pearl)
      strip(t=>flare(t,arch-.009,.002),t=>[x+(arch-.009)*cos(pi*t),R+(arch-.009)*sin(pi*t),s*.666],36,2,'263036',0)
      for(const q of [-1,1]){
        const sx=x+(arch-.001)*q
        strip(t=>side(s,sx,mix(.16,R,t)),t=>[sx,mix(.16,R,t),s*.671],6,1,dark,0)
      }
      lathe([[-.02,arch-.003],[.02,arch-.003]],'060e15',0,(a,b,z)=>[x+a,R-z,s*(.657+b)],36)
    }
    panel((a,b)=>{const x=mix(first,last,a);return pillar(s,x,mix(shoulder(x),roof(x),b))},53,8,metal)
    const sill=t=>mix(axles[0]+arch,axles[1]-arch,t)
    line(t=>{let x=mix(-1.89,rear-.075,t);return side(s,x,crease(x)-.021,.001)},44,.0055,accent)
    line(t=>{let x=sill(t);return side(s,x,.293+(spin?.019:.106)*x,.005)},23,.007,pearl,1)
    strip(t=>side(s,sill(t),.178,.008),t=>side(s,sill(t),.16,.001),12,1,'566570')
    const belt=x=>shoulder(x)+.018+(spin?.015:prisma?.081:cronos?.103:.042)*sq(clamp((x-(prisma||cronos?.61:.82))/.72))
    const upper=x=>roof(x)-.036
    const sideGlass=(x,s,t,p=.008)=>pillar(s,x,mix(belt(x),Math.max(upper(x),belt(x)+.004),t),p)
    const glassBand=(lo,hi,paint,style=2,thick=.008)=>{
      panel((u,v)=>sideGlass(mix(lo(v),hi(v),u),s,v,thick),19,7,paint,style)
    }
    const left=t=>first+.127+.175*sq(t),right=t=>quarter-(spin?.123:old?.211:prisma?.18:cronos?.231:.286)*t*t
    const divider=spin?.02:prisma?.049:cronos?.022:onix?.09:.187
    const rearPillar=spin?1.078:quarter-.368
    glassBand(left,right,black,0,.004)
    if(cruzeII||spin){
      glassBand(t=>left(t)+.024,t=>first+.296+.077*t,glass)
      glassBand(t=>first+.319+.087*t,t=>divider-.048+.051*t,glass)
    }else glassBand(t=>left(t)+.024,t=>divider-.048+.051*t,glass)
    if(prisma||old||cronos){
      glassBand(t=>divider+.048+.054*t,t=>right(t)-.022,glass)
    }else{
      glassBand(t=>divider+.048+.054*t,t=>rearPillar-(spin?.029:.207)*t,glass)
      glassBand(t=>rearPillar+.049-(spin?.03:.209)*t,t=>right(t)-.017,glass)
    }
    const trim=ltz||old?chrome:'161f26'
    for(const h of [0,1]){
      const ledge=t=>sideGlass(mix(left(h),right(h),t),s,h,.013)
      line(ledge,37,.014,'273640')
      line(t=>{let [a,b,c]=ledge(t);return [a,b+(h?.009:-.009),c+s*.007]},37,.008,trim,1)
    }
    for(const end of [left,right])line(t=>sideGlass(end(t),s,t,.017),9,.009,trim,1)
    const leading=first+.159,trailing=axles[1]-.07
    const seams=[
      [[.17,axles[0]+arch+.046],[.47,leading],[.68,leading+.021],[shoulder(leading),leading-.03]],
      [[.17,divider-.02],[.54,divider-.017],[.78,divider-.01],[shoulder(divider),divider+.006]],
      [[.51,trailing-.26],[.705,trailing-.149],[.87,trailing-.024],[shoulder(trailing),trailing+.021]]
    ]
    for(const p of seams){
      let F=curve(p)
      line(t=>{let y=mix(p[0][0],p.at(-1)[0],t),x=F(y);return side(s,x,y,.004)},19,.0058,seam)
    }
    for(let x of [divider-.244,trailing-.225]){
      let y=crease(x)-.039,z=s*(width(x,y)+.008)
      oval([x,y,z],.102,.028,.014,'687881',1)
      oval([x,y+.006,z+s*.014],.092,.016,.016,ltz?chrome:white,1)
    }
    if(spin){
      strip(t=>side(s,sill(t),.363+.015*t,.012),t=>side(s,sill(t),.421+.018*t,.011),26,3,'172730',0)
      line(t=>side(s,sill(t),.417+.018*t,.018),26,.006,accent,1)
    }
    const mx=first+(cronos?.288:.341),my=shoulder(mx)+.08,mz=spin?.884:prisma?.889:cronos?.898:.94
    beam([mx-.08,my-.027,(mz-.16)*s],[mx,my-.012,mz*s],.03,dark)
    oval([mx,my-.01,s*mz],.098,.049,.092,dark)
    oval([mx-.017,my+.021,s*(mz+.003)],.095,.048,.088,white,1)
    oval([mx+.065,my+.004,s*(mz-.003)],.018,.038,.079,glass,2)
    line(t=>[mx-.108+.061*t,my-.001,s*(mz-.016+.09*t)],5,.006,'dce9ec',4)
  }
  panel((u,v)=>cab(mix(first,last,u),v*2-1),55,16,white)
  for(const isRear of [false,true]){
    const windowCurve=(q,w,height)=>{
      const t=(q*2-1)*(.948-.013*w)
      const lo=isRear?rearGlass+(spin?.012:.049)*t*t:first+.02+.029*t*t
      const hi=isRear?last-(spin?.019:.058)-.035*t*t:windshield-.026*t*t
      const p=cab(mix(lo,hi,w),t,height)
      if(isRear&&spin)p[0]+=height
      return p
    }
    panel((q,w)=>windowCurve(q,w,.009),18,15,glass,2)
    for(let a of [0,1]){
      line(t=>windowCurve(t,a,.012),18,.012,graphite)
      line(t=>windowCurve(a,t,.012),18,.013,graphite)
    }
  }
  for(const s of [-1,1]){
    line(t=>cab(mix(windshield+.052,rearGlass-.029,t),s*.90,.006),20,.006,seam)
    if(spin){
      const rail=t=>cab(mix(-.344,1.497,t),s*.811,.037+.045*sin(pi*t))
      line(rail,25,.023,'222c35')
      line(t=>{const p=rail(t);p[1]+=.018;return p},25,.009,chrome,1)
      for(const t of [0,.51,1]){const [x,y,z]=rail(t);beam([x,y-.083,z],[x,y,z],.029,dark)}
    }
  }
  for(const end of [-1,1]){
    panel((a,b)=>onEnd(end,2*a-1,mix(.163,shoulder(xEnd(end)),b)),36,20,pearl)
    const lid=(s,t)=>{
      const p=blend(crossEdge(end,s),cab(end<0?first:last,s),t)
      p[1]+=sin(t*pi)*(end<0?.032:.022)+(1-s*s)*(1-t)*.016*t
      if(end<0)p[1]+=.024*peak(Math.abs(s)-(.615+.175*t),.065)*sin(pi*t)
      else p[1]+=.023*sin(t*pi*1.3)*(1-t)
      return p
    }
    panel((a,t)=>lid(a*2-1,t),38,15,metal)
    for(let sign of [-1,1]){
      // Bridge the edge of the hood and the tops of both front fenders.
      strip(t=>lid(sign,t),t=>{let x=lid(sign,t)[0];return side(sign,x,shoulder(x))},28,4,metal)
      line(t=>lid(sign*(end<0?.77+.18*t:.683),t),20,.0046,seam)
    }
    line(t=>{const k=2*t-1;return crossEdge(end,k*.9)},24,.006,seam)
  }
  // Curved front and rear inserts follow the sheet metal.
  function fascia(sign,rows,c,mat=0,push=.007){
    const P=curve(rows)
    const low=rows[0][0],high=rows.at(-1)[0]
    const surface=(u,v)=>{const y=mix(low,high,v);return edge(sign,(2*u-1)*P(y),y,push)}
    panel(surface,30,Math.max(rows.length*2,9),c,mat)
    return surface
  }
  // Distinct bumper openings: tall crossbar on Cruze I, broad lower intake
  // and dark upper bar on Onix Plus, upright two-piece grille on Spin.
  const lower=old?[[.264,.282],[.278,.349],[.51,.458],[.556,.466],[.571,.445]]:
    cronos?[[.195,.61],[.218,.619],[.362,.548],[.444,.493],[.481,.391]]:
    onix?[[.209,.536],[.252,.599],[.445,.64],[.533,.596],[.586,.427]]:
    spin?[[.251,.349],[.304,.433],[.525,.533],[.602,.491],[.633,.442]]:
    prisma?[[.214,.371],[.237,.419],[.468,.561],[.531,.52],[.578,.401]]:
    [[.292,.415],[.305,.47],[.478,.59],[.505,.58],[.545,.487],[.557,.425]]
  const upper=old?[[.644,.443],[.655,.458],[.722,.466],[.741,.435]]:
    cronos?[[.527,.367],[.541,.406],[.632,.453],[.738,.505],[.778,.526]]:
    onix?[[.587,.423],[.599,.474],[.693,.51],[.717,.548]]:
    spin?[[.666,.429],[.681,.462],[.732,.505],[.766,.522]]:
    prisma?[[.619,.384],[.644,.422],[.68,.491],[.699,.516]]:
    [[.595,.356],[.613,.394],[.696,.465],[.716,.49]]
  const mouth=fascia(-1,lower,'080f16')
  const topGrill=fascia(-1,upper,'111922',0,.01)
  for(const f of [mouth,topGrill])for(const s of [0,1]){
    const outline=onix||cronos?'242d34':prisma&&f===mouth?'35404a':chrome
    line(t=>f(s,t),16,.012,outline,1);line(t=>f(t,s),22,.011,outline,1)
  }
  for(const rows of [lower,upper]){
    if(cronos && rows===upper)continue
    const lip=curve(rows)
    const step=onix?.052:.058
    for(let y=rows[0][0]+.029;y<rows.at(-1)[0]-.014;y+=step){
      const half=lip(y)-.018
      line(t=>edge(-1,(2*t-1)*half,y,.019),27,onix?.013:.008,onix?'44505a':'54606a',1)
      if(cruzeII||old)for(let i=-5;i<5;i++){
        const start=i*half/5
        line(t=>edge(-1,start+t*.051,y-.025+.023*t,.015),2,.0036,'293540')
      }
    }
  }
  if(cronos){
    // Converging vanes with a polished leading edge. Leave the centre free
    // for the silver lettering on the black carrier.
    for(const sign of [-1,1])for(let i=1;i<=9;i++){
      const rib=(t,d)=>edge(-1,sign*(.11+i*.029+(.013+i*.013)*t),.542+t*.222,d)
      line(t=>rib(t,.022),7,.013,'25303a')
      line(t=>rib(t,.034),7,.004,'69717a',1)
    }
    for(const [i,hue] of ['008450','f5faf7','d51d32'].entries()){
      panel((u,v)=>edge(-1,.351+.019*i+.016*u+.019*v,.547+.057*v,.049),2,2,hue,4)
    }
    line(t=>edge(-1,(2*t-1)*.557,.223,.035),24,.018,'4e575e',1)
  }
  if(onix)line(t=>edge(-1,(t*2-1)*.56,.594+.048*sq(t*2-1),.034),29,.017,chrome,1)
  if(cruzeII||old||spin)fascia(-1,[[.191,.598],[.226,.559],[.244,.456]],'0b141c',0,.011)
  line(t=>edge(-1,(2*t-1)*.612,.171,.016),28,.012,pearl,1)
  const recess=cronos?[[.577,.311],[.633,.326],[.75,.333],[.802,.278]]:
    [[.516,.344],[.547,.405],[.656,.467],[.773,.393],[.802,.365]]
  fascia(1,recess,accent,1,.006)
  if(cronos){
    line(t=>edge(1,(2*t-1)*.622,1.035-.032*sq(2*t-1),.015),31,.013,white,1)
  }else{
    line(t=>edge(1,(t*2-1)*.434,.807+.01*sq(2*t-1),.026),26,.019,'43525c')
    line(t=>edge(1,(t*2-1)*.434,.813+.01*sq(2*t-1),.041),26,.012,old||ltz?'e2edf3':pearl,1)
  }
  for(const sign of [-1,1]){
    const slot=curve(recess)
    line(t=>{const y=mix(recess[0][0],.802,t);return edge(1,sign*slot(y),y,.015)},14,.007,cronos?seam:'84909a')
  }
  function bow(sign,y,w,d){
    for(const [q,h,c,m] of [[1,d,'e3e7e9',1],[.79,d+.008,'dea232',4]]){
      const pt=(a,b)=>edge(sign,w*a*q,y+w*b*q,h)
      face([pt(-.799,.157),pt(1,.157),pt(.799,-.157),pt(-1,-.157)],c,m)
      face([pt(-.345,.309),pt(.345,.309),pt(.345,-.309),pt(-.345,-.309)],c,m)
    }
  }
  if(!cronos){
    bow(-1,spin?.651:onix?.608:prisma?.598:old?.609:.626,onix?.128:.112,.048)
    bow(1,.876,.112,.029)
  }
  // Flat, double-sided lettering follows the model through a full turn. The
  // local horizontal axis reverses with the car so both plates read left to right.
  const strokes={
    A:'090320405359 0555', B:'09004051534404 044455584909', C:'5140100108194958',
    E:'50000959 0444', G:'51401001081949585535', I:'2029', L:'000959',
    N:'09005950', O:'104051584919080110', P:'09004051544404', R:'09004051544404 2459',
    T:'0050 2029', U:'000819495850', Z:'00500959',
    '8':'104051534414030110 144455584919080514',
    '9':'5444140301104051584909', '3':'005024445558491908', Q:'104051584919080110 3659',
    D:'09003051573909', F:'090050 0444', H:'0009 5059 0454', J:'5058190807',
    K:'0009 500559', M:'0900245059', S:'514010010314445558491908', V:'002950',
    W:'0019253950', X:'0059 5009', Y:'002450 2429', '.':'2829',
    '0':'104051584919080110', '1':'022029 0949', '2':'0110405153080959',
    '4':'39300656', '5':'500004445558491908', '6':'5140100108194958554404', '7':'005019'
  }
  // Paths are pairs of single-digit x,y coordinates on a 5 x 9 grid.
  function lettering(at,text,advance,height,weight,paint,kind=4,centers){
    const w=height*.48
    Array.from(text).forEach((char,i)=>{
      if(char===' ')return
      const mid=centers?centers[i]:(i-(text.length-1)*.5)*advance
      for(const path of strokes[char].split(' ')){
        let last
        for(let j=0;j<path.length;j+=2){
          const x=mid+(+path[j]/5-.5)*w,y=(.5-path[j+1]/9)*height
          if(last){
            const [ax,ay]=last,l=Math.hypot(x-ax,y-ay)
            const dx=(x-ax)*weight/(l*2),dy=(y-ay)*weight/(l*2)
            face([at(ax-dx-dy,ay-dy+dx),at(ax-dx+dy,ay-dy-dx),
              at(x+dx+dy,y+dy-dx),at(x+dx-dy,y+dy+dx)],paint,kind)
          }
          last=[x,y]
        }
      }
    })
  }
  function plate(sign,y){
    const x=sign<0?nose-.049:rear+spec.bumper+.015
    block(x-sign*.024,y,0,.049,.155,.479,.011,'0c151d')
    const pos=(a,b,d=.004)=>[x+sign*d,y+b,-sign*a]
    function rect(l,b,r,t,d,color){
      face([pos(l,b,d),pos(r,b,d),pos(r,t,d),pos(l,t,d)],color,4)
    }
    if(registration.length===6){
      rect(-.233,-.071,.233,.071,.001,'e0e4e5')
      rect(-.189,-.071,.189,.071,.002,'0a1117')
      lettering((u,v)=>pos(u,v),registration,0,.085,.012,'f8faf9',4,[-.149,-.095,-.041,.041,.095,.149])
      return
    }
    rect(-.233,-.071,.233,.071,.001,'f8faf9')
    rect(-.233,.036,.233,.071,.002,'0756a6')
    lettering((u,v)=>pos(u,v-.017),registration,0,.069,.0105,'0a1117',4,[-.189,-.135,-.055,0,.055,.135,.189])
    lettering((u,v)=>pos(u,v+.053),'REPUBLICA ARGENTINA',.012,.016,.0026,'ffffff')
    rect(.189,.043,.222,.065,.004,'89ceff')
    rect(.189,.050,.222,.058,.005,'ffffff')
    rect(.203,.052,.208,.056,.006,'ffcb45')
    for(const [a,b] of [[-.211,.052],[-.201,.058],[-.192,.062],[-.194,.049]])
      rect(a-.002,b-.002,a+.002,b+.002,.004,'ffffff')
    rect(-.219,.04,-.184,.042,.004,'ffffff')
  }
  plate(-1,onix?.38:spin?.451:cronos?.384:.419);plate(1,.686)
  const lightStrip='f2fbff'
  for(const s of [-1,1]){
    // A single swept lens from the grille to the front quarter panel.
    const top=curve(old?[[0,.729],[.4,.745],[.78,.808],[1,.846]]:
      cronos?[[0,.781],[.36,.789],[.78,.813],[1,.862]]:
      spin?[[0,.747],[.38,.779],[.769,.84],[1,.909]]:
      onix?[[0,.677],[.41,.714],[.78,.753],[1,.821]]:
      prisma?[[0,.694],[.41,.713],[.78,.762],[1,.837]]:
      [[0,.708],[.36,.721],[.76,.764],[1,.826]])
    const base=curve(old?[[0,.557],[.29,.532],[.58,.543],[.78,.638],[1,.846]]:
      cronos?[[0,.664],[.28,.628],[.55,.625],[.78,.65],[1,.862]]:
      spin?[[0,.676],[.31,.632],[.64,.648],[.78,.683],[1,.909]]:
      onix?[[0,.63],[.28,.606],[.62,.628],[.78,.671],[1,.821]]:
      prisma?[[0,.619],[.29,.583],[.59,.596],[.78,.629],[1,.837]]:
      [[0,.617],[.24,.572],[.62,.597],[.79,.643],[1,.826]])
    const head=(u,v,d=.014)=>{
      const y=mix(base(u),top(u),v)
      if (u<=.78) return onLamp(old?.461+.013*v:cruzeII?.372+.092*v:cronos?.462+.058*v:.416+.084*v,u/.78)
      const x=-2+(old?.456:spin?.382:.34)*(u-.78)/.22
      return side(s,x,y,d)
      function onLamp(lo,t) {
        return edge(-1,s*mix(lo,width(-2,y),t),y,d*(1-t**6)).map((n,i)=>i===2?n+s*d*t**6:n)
      }
    }
    panel((u,v)=>head(u,v),32,6,'151e29',0)
    panel((u,v)=>head(.034+.914*u,.12+.76*v,.022),24,4,old||spin||prisma?'adb9c3':'7e8c98',1)
    line(t=>head(t,.94,.027),32,.008,'152332')
    line(t=>head(.032+.85*t,.82,.028),24,.0075,'eef6ff',1)
    for(const [u,r] of [[.173,onix?.029:.046],[.475,old?.079:onix?.041:cronos?.077:.059]]){
      // Project each lens onto its own curved housing. A world-aligned
      // bulb sticks through the outside corner in the three-quarter view.
      const span=Math.hypot(...sub(head(u+.05,.53),head(u-.05,.53)))*10
      const rx=r/span,ry=Math.min(.439,r/(top(u)-base(u)))
      const lens=(radius,d,color,mat=0,dy=0)=>panel((a,t)=>
        head(u+rx*cos(a*tau)*t*radius,.53+dy+ry*sin(a*tau)*t*radius,d+.005*(1-t*t)),
        16,2,color,mat)
      lens(1,.027,ltz||onix?'19212d':'697887')
      lens(.84,.031,u<.2||!ltz?'dae3e5':'728294',1)
      lens(.49,.035,u<.2?'b7c1cb':'34414e')
      lens(.178,.041,lightStrip,4,.079)
    }
    if(ltz||onix)line(t=>head(.331+.391*t,.153+.33*sq(Math.max(0,1-5*t))+.25*Math.pow(t,6),.062),21,.011,lightStrip,4)
    if(cronos)line(t=>head(.071+.735*t,.097+.267*sq(t),.051),20,.012,lightStrip,4)
    line(t=>head(.69+.251*t,.42,.026),12,.006,old?'ffba65':'dce6f3',4)
    // Deep fog-light pockets, bright horizontal lip and lower air dam.
    const fog=(u,v,d=.014)=>cronos?
      edge(-1,s*mix(.614-.104*v,.778+.014*v,u),.247+.031*u+(.141+.088*u)*v,d):
      edge(-1,s*mix(onix?.643+.01*v:old?.537-.023*v:.492+.052*v,.793-.032*v,u),
        .201+.031*u+(onix?.294:old?.213:.165)*v-.06*v*sq(1-u),d)
    panel((u,v)=>fog(u,v),13,5,'101921',0)
    if(cronos){
      for(const t of [.26,.52,.78])line(v=>fog(.084+.866*v,t,.026),10,.009,'414e5a',1)
      line(t=>fog(t,.035,.028),12,.014,'657481',1)
      line(t=>fog(.98,t,.028),8,.012,'657481',1)
    }else if(onix){
      line(t=>fog(.74-.18*t,.135+.726*t,.023),15,.009,'65757f',1)
      for(const h of [.22,.33,.44])line(t=>fog(.36*t+.085,h,.021),5,.006,'3e4a54')
    }else{
      if(ltz)panel((u,v)=>fog(u*.62,.18+.63*(1-u)*v,.022),10,3,'d9e2e9',1)
      line(t=>fog(.84*t,.155+.045*t,.031),14,.011,old||ltz?chrome:accent,1)
      if(!spin&&!prisma){
        const cp=fog(.706,.616,.015)
        oval(cp,.016,.042,.036,'b7c5cd',1)
        oval([cp[0]-.008,cp[1],cp[2]],.015,.036,.032,'111c25')
      }
      if(!old)strip(t=>edge(-1,s*(.533+.23*t),.381+.119*t,.005),t=>edge(-1,s*(.544+.223*t),.393+.113*t,.008),14,2,accent,1)
    }
    // Trapezoidal split tail lamps, with white insets on both sides of the lid seam.
    const tailTop=curve(old?[[0,.773],[.38,.868],[.69,.884],[1,.888]]:
      cronos?[[0,.902],[.32,.926],[.71,.97],[1,.983]]:
      spin?[[0,.825],[.44,.92],[.72,.978],[1,.951]]:
      onix?[[0,.82],[.42,.898],[.73,.934],[1,.94]]:
      prisma?[[0,.842],[.44,.92],[.76,.949],[1,.942]]:
      [[0,.817],[.30,.86],[.67,.934],[1,.905]])
    const tailBase=curve(old?[[0,.773],[.23,.708],[.39,.61],[.65,.625],[1,.72]]:
      cronos?[[0,.902],[.37,.801],[.60,.736],[.82,.711],[1,.731]]:
      spin?[[0,.825],[.235,.744],[.55,.73],[.78,.665],[1,.698]]:
      onix?[[0,.82],[.37,.756],[.66,.693],[1,.799]]:
      prisma?[[0,.842],[.38,.734],[.68,.673],[1,.726]]:
      [[0,.817],[.21,.695],[.37,.681],[.68,.693],[1,.741]])
    const tail=(u,v,d=.015)=>{
      const y=mix(tailBase(u),tailTop(u),v)
      const z=mix(cronos?.255:onix?.302:spin?.326:.406,width(rear,y),u)
      const p=edge(1,s*z,y,d*(1-u**6))
      p[2]+=s*d*u**6
      return p
    }
    panel((u,v)=>tail(u,v),22,6,'85101c',0)
    panel((u,v)=>tail(.03+.961*u,.09+.85*v,.022),23,4,'c61827',0)
    line(t=>tail(.024+.939*t,.85,.036),21,.012,'ff4e44',4)
    line(t=>tail(.093+.79*t,.129,.033),18,.011,'ef3530',4)
    for(const [start,end] of old?[[.26,.53]]:onix?[[.21,.78]]:cronos?[[.213,.62],[.635,.742]]:[[.125,.454],[.578,.867]]){
      const inset=(u,v)=>tail(mix(start+.074*(1-v),end-.048*(1-v),u),.29+v*(.36-.116*u),.035)
      panel(inset,13,3,'efe8db',1)
      line(t=>inset(t,.05),9,.006,'fbe5db',4)
    }
    if(old)for(const pos of [.418,.705]){
      const ring=(t,r)=>tail(pos+.111*cos(t*tau)*r,.503+.316*sin(t*tau)*r,.044)
      panel((t,r)=>ring(t,r),20,3,'ce2830')
      line(t=>ring(t,1),23,.009,'ff4234',4)
    }
    line(t=>tail((cronos?.621:.49)+.057*t,t,.045),8,.006,'43121d')
    const wrap=(t,v,offset=.006)=>{
      const x=rear-(spin?.398:prisma?.23:cronos?.419:.297)*(1-t)
      return side(s,x,tailTop(1)+.026*t*(1-t)-(1-v)*(tailTop(1)-tailBase(1))*t,offset)
    }
    panel((u,v)=>wrap(u,v,.006),14,5,'ad1524',0)
    line(t=>wrap(t,.79,.012),14,.009,'fc383b',4)
    if(!cronos)panel((u,v)=>wrap(.65+.35*u,.33+.25*v,.013),6,2,'eaebde',1)
    line(t=>edge(1,s*(.603+.209*t),.349+.03*t,.015),14,.016,'b01421',4)
    line(t=>edge(1,s*(.578+.228*t),.326+.03*t,.016),12,.005,chrome,1)
    const trunk=curve(spin?[[.454,.352],[.47,.572],[.531,.664],[.693,.666]]:[[.454,.352],[.47,.493],[.531,.603],[.693,.635]])
    line(t=>{const y=.454+.239*t;return edge(1,s*trunk(y),y,.015)},15,.006,seam)
    line(t=>edge(1,s*.352*t,.454,.015),11,.006,'33424d')
    if(ltz)for(const z of [.35,.734])oval(edge(1,s*z,.389,.007),.006,.011,.01,'71808a')
  }
  if(cronos){
    for(const [sign,height,size] of [[-1,.65,.127],[1,.904,.082]]){
      const at=(u,v,d)=>edge(sign,-sign*u,height+v,d)
      const centers=[-.775,-.355,.084,.691].map(x=>size*x)
      lettering((u,v)=>at(u,v,.044),'FIAT',0,size,.195*size,'1c2730',4,centers)
      lettering((u,v)=>at(u,v,.048),'FIAT',0,size,.14*size,'ecf0f1',4,centers)
    }
    lettering((u,v)=>edge(1,-u,.541+v,.025),spec.name,.046,.034,.006,'222a31',4)
    lettering((u,v)=>edge(1,-.47-u,.628+v,.023),spec.trim,.025,.025,.004,chrome,1)
  }else{
    const badge=spin||onix?.277:.367
    lettering((u,v)=>edge(1,badge-u,.893+v,.028),spec.name,.035,.031,.0051,chrome,1)
    lettering((u,v)=>edge(1,-badge-u,.893+v,.028),spec.trim,.032,.031,.0051,chrome,1)
  }
  // Whip antenna and the high brake light at the top of the rear window.
  const [ax,ay]=cab(rearGlass-.135,0,.005)
  oval([ax,ay,0],.068,.024,.044,'121d24')
  beam([ax,ay,0],[ax+.113,ay+.196,0],.006,'111920')
  if(spin){
    // Full-height tailgate, spoiler and rear wiper.
    block(1.628,1.546,0,.195,.039,1.238,.025,white,1)
    beam([1.72,1.541,-.194],[1.72,1.541,.194],.016,'cc1e22',4)
    beam([1.887,1.142,.184],[1.87,1.179,-.365],.011,black)
    oval([1.885,1.14,.177],.027,.022,.027,dark)
  }else line(t=>cab(rearGlass+.041,(t-.5)*.6,.019),12,.009,'982227')
  line(t=>side(1,axles[1]+.135+.096*cos(t*tau),.855+.087*sin(t*tau),.005),20,.004,seam)
  fascia(1,[[.167,.683],[.197,.644],[.227,.56]],'465159')
  for(const x of axles)for(let s of [-1,1]){
    const z=(x<0?.766:.775)+(spec.width-1.804)/2
    const W=(a,b,c)=>[x+a*R/.329,R-c*R/.329,s*(z+b)]
    lathe([[-.109,.229],[-.105,.288],[-.082,.32],[-.067,.327],[.062,.328],[.093,.317],[.113,.29],[.118,.249],[.115,.222]],'191f27',0,W,50)
    lathe([[.113,.226],[.121,.224],[.123,.207]],'848f96',1,W,42)
    lathe([[.123,.208],[.125,.204]],'151c25',0,W,42)
    lathe([[.126,.163],[.128,.161]],'686f74',0,W,36)
    lathe([[.129,.111],[.131,.109]],'343e42',0,W,32)
    for(let k=0;k<spec.rim;k++){
      let A=tau*k/spec.rim+.23
      function radial(a,r,d=.143){return W(r*cos(a),d,r*sin(a))}
      if(cronos)for(const q of [-1,1]){
        const a=radial(A+q*.07,.062),b=radial(A+q*.23,.213),c=radial(A+q*.417,.213)
        const d=radial(A+q*.42,.114)
        face([a,b,c,d],'3a454b',1)
        face([a,radial(A+q*.195,.207,.151),radial(A+q*.268,.207,.152),radial(A+q*.182,.069,.154)],'d6dde0',1)
        face([a,d,radial(A+q*.459,.094,.147),radial(A+q*.301,.048)],'8999a0',1)
      }else if(ltz)for(const q of [-1,1]){
        let pts=[radial(A+q*.07,.05),radial(A+q*.094,.214),radial(A+q*.36,.214),radial(A+q*.49,.058)]
        face(pts,'707982',1)
        face([pts[1],pts[2],radial(A+q*.246,.197,.154),radial(A+q*.103,.128,.149)],'b1babe',1)
        face([pts[0],pts[1],radial(A+q*.103,.129,.151)],'d5d9dc',1)
        face([pts[1],pts[0],radial(A+q*.06,.049,.135),radial(A+q*.244,.212,.135)],'869497',1)
      }else{
        const tip=old?.17:spin?.227:prisma?.142:.116
        const sweep=onix?.144:prisma?.086:0
        const lo=radial(A-.31,.052),hi=radial(A+.31,.052)
        const l=radial(A+sweep-tip,.212),h=radial(A+sweep+tip,.212)
        const mid=radial(A,.049,.158),end=radial(A+sweep,.211,.155)
        face([lo,l,end,mid],'f2f5f8',1)
        face([mid,end,h,hi],spin?'bdc8d0':'a3aeb7',1)
        if(!old)face([lo,l,radial(A+sweep-tip-.06,.206,.127),radial(A-.37,.06,.13)],'525a60',1)
      }
      let v=radial(A,.054,.158);oval(v,.009,.009,.006,graphite)
    }
    lathe([[.141,.072],[.148,.065],[.155,.045]],'bdc9cb',1,W,20)
    lathe([[.156,.036],[.16,.035]],'262e35',0,W,16)
    if(cronos)lettering((u,v)=>W(s*u,.162,-v),'FIAT',.014,.019,.003,'ced7dd')
    else face([W(-.024,.162,.008),W(.022,.162,.008),W(.024,.162,-.008),W(-.024,.162,-.008)],'edba45',4)
  }
  if(verts.length/10>65535)throw Error('La malla excede el límite del índice de 16 bits')
  for(let j=bodyStart;j<verts.length;j+=10)verts[j]-=nose+spec.length/2
  return {vertices:new Float32Array(verts),indices:new Uint16Array(tris)}
}

// Mount after the first paint. Geometry and shaders stay local to the device.
export function mountCruze(stage, reduce, signal, vehicle={}) {
  let screen = stage.querySelector('canvas')
  const listen = (target, name, handler) => target.addEventListener(name, handler, {signal})
  let running = !reduce.matches, suspended = false, visible = true
  let angle = 0, clock = 0, drag = null, spin = null, moved = false
  let frame = 0, previous = 0, draw, observer, context
  function release(){
    context?.getExtension?.('WEBGL_lose_context')?.loseContext()
    context=null
  }
  function redraw() {
    if (!draw || signal.aborted || suspended || !visible || !stage.clientWidth) return
    draw(angle-.872+.145*sin(clock*.51), .215+.02*sin(clock*.45), 0)
  }
  function loop(now) {
    frame = 0
    if (signal.aborted || !visible || suspended || drag || !draw) return
    if (previous && running && !spin && now-previous<40) {
      frame=requestAnimationFrame(loop)
      return
    }
    if (previous && running) clock += Math.min(now-previous,85)*.001
    previous = now
    if (spin) {
      const t = Math.min(1,(now-spin.time)/2650)
      angle=spin.from+pi*(1-cos(pi*t))
      if (t>=1) spin=null
    }
    redraw()
    if (running || spin) frame=requestAnimationFrame(loop)
  }
  function wake() {
    if (frame) cancelAnimationFrame(frame)
    frame = previous = 0
    if (!suspended && visible && !signal.aborted) frame=requestAnimationFrame(loop)
  }
  function play(enabled) {
    running=enabled
    if (!enabled) spin=null
    wake()
  }
  function fit() {
    const d = Math.min(2.5,Math.max(devicePixelRatio||1,1.5))
    if (!stage.clientWidth) return
    screen.width=Math.round(screen.clientWidth*d)
    screen.height=Math.round(screen.clientHeight*d)
    redraw()
  }
  function start() {
    try { draw=driver() }
    catch {
      const other=screen.cloneNode()
      screen.replaceWith(other)
      screen=other
      release()
      draw=simple(buildCar(vehicle))
    }
  }
  start()
  const size = new ResizeObserver(fit)
  size.observe(stage)
  if ('IntersectionObserver' in window) {
    observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;wake()})
    observer.observe(stage)
  }
  listen(screen,'webglcontextlost',event=>{event.preventDefault();draw=null;context=null})
  listen(screen,'webglcontextrestored',()=>{start();fit();wake()})
  listen(stage,'pointerdown',e=>{
    if(!e.isPrimary)return
    spin=null
    moved=false
    drag={id:e.pointerId,x:e.clientX,angle}
    stage.setPointerCapture(e.pointerId)
  })
  listen(stage,'pointermove',e=>{
    if(!drag || drag.id!==e.pointerId)return
    const dx=e.clientX-drag.x
    if(Math.abs(dx)>4)moved=true
    if(moved){angle=drag.angle+dx*tau/stage.clientWidth;redraw()}
  })
  listen(stage,'lostpointercapture',e=>{
    if(drag?.id===e.pointerId){drag=null;wake()}
  })
  listen(stage,'click',e=>{
    if(moved && e.detail){moved=false;return}
    if(reduce.matches&&!running){angle+=pi/2;redraw();return}
    spin={from:angle,time:performance.now()};wake()
  })
  listen(reduce,'change',()=>play(!reduce.matches))
  fit()
  play(running)
  return {
    setSuspended(value) { if(value!==suspended){suspended=value;spin=null;wake()} },
    dispose() {
      cancelAnimationFrame(frame)
      size.disconnect()
      observer?.disconnect()
      screen.replaceWith(screen.cloneNode())
      release()
      draw=null
    }
  }

function driver(){
  const geo=buildCar(vehicle),gl=screen.getContext('webgl',{alpha:true,antialias:true,powerPreference:'low-power',preserveDrawingBuffer:false})
  if(!gl)return simple(geo)
  context=gl
  const pg=gl.createProgram()
  function compile(type,src){
    const sh=gl.createShader(type);gl.shaderSource(sh,src);gl.compileShader(sh)
    if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh))
    gl.attachShader(pg,sh)
  }
  compile(gl.VERTEX_SHADER,`
  attribute vec3 p,n,c;
  attribute float mat;
  uniform vec4 ae;
  uniform vec3 setup;
  varying mediump vec3 normal,position,tint;
  varying mediump float kind;
  vec3 camera(vec3 q){
    float z=q.x*ae.y+q.z*ae.x;
    return vec3(q.x*ae.x-q.z*ae.y,q.y*ae.z-z*ae.w,z*ae.z+q.y*ae.w);
  }
  void main(){
    vec3 pt=p;

    vec3 v=camera(pt);
    float persp=1.-.039*v.z; gl_Position=vec4(v.x*setup.x,v.y*setup.y-.344*persp,-v.z*.16,persp);
    normal=camera(n);position=p;tint=c;kind=mat;
  }`)
  compile(gl.FRAGMENT_SHADER,`
  precision mediump float;
  varying mediump vec3 normal,position,tint;
  varying mediump float kind;
  void main(){
    vec3 N=normalize(normal);
    if(N.z<0.)N=-N;
    vec3 V=vec3(0.,0.,1.);
    vec3 R=reflect(-V,N);
    vec3 L=normalize(vec3(-.54,.81,.36));
    float df=max(0.,dot(N,L)),rim=pow(1.-N.z,3.);
    float high=pow(max(0.,dot(R,L)),19.);
    float strip=smoothstep(.29,.39,R.y)*(1.-smoothstep(.48,.64,R.y));
    float r=R.x*.42+R.y*.884+R.z*.17;
    float softBox=smoothstep(.64,.94,r);
    float lineB=smoothstep(-.26,-.19,R.y)*(1.-smoothstep(-.15,-.11,R.y));
    vec3 col=tint*(vec3(.56,.60,.64)+.405*df+.135*N.y);
    col+=.068*high+.025*rim;
    if(kind>.5&&kind<1.5){
      float under=smoothstep(.155,.53,position.y);
      float up=smoothstep(-.3,.52,N.y);
      vec3 paint=vec3(.43,.485,.535)+vec3(.19,.186,.172)*up+.26*df;
      paint+=.076*R.y+.095*smoothstep(-.19,.14,R.y);
      col=tint*paint;
      col+=.12*strip+.054*lineB+.18*rim+.109*softBox+.13*high;
      col*=.78+.22*under;
      col=mix(col,vec3(.92,.963,1.),.08*up);
    }
    if(kind>1.5&&kind<2.5){
      float env=smoothstep(-.15,.73,R.y);
      col=mix(vec3(.021,.053,.069),vec3(.175,.257,.316),env);
      col+=.038*strip+.12*softBox+.10*high+.124*rim;
      col+=.087*smoothstep(-.45,-.42,R.x+.43*R.y);
      col-=.043*smoothstep(.28,.32,R.x+.57*R.y);
      col*=.6+.4*smoothstep(.90,1.46,position.y);
    }
    if(kind>2.5&&kind<3.5)col+=.17*strip+.09*rim+.18*high;
    if(kind>3.5&&kind<4.5)col=tint;
    if(kind>4.5){
      vec2 a=position.xz;
      float q=length(a);
      vec2 h=abs(a)-vec2(1.51,.41);
      float shadow=length(max(h,0.));
      float wheel=length((abs(a)-vec2(1.35,.77))*vec2(.87,1.24));
      col=mix(vec3(.149,.255,.245),vec3(.385,.533,.488),smoothstep(.55,2.64,q));
      col*=.17+.83*smoothstep(.28,.90,shadow);
      col*=.17+.83*smoothstep(.05,.43,wheel);
      col+=.08*smoothstep(2.46,2.535,q);
    }
    gl_FragColor=vec4(col,1.);
  }
`)
  gl.linkProgram(pg)
  if(!gl.getProgramParameter(pg,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(pg))
  gl.useProgram(pg)
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER,geo.vertices,gl.STATIC_DRAW)
  ;['p','n','c','mat'].forEach((name,i)=>{
    let attr=gl.getAttribLocation(pg,name)
    gl.enableVertexAttribArray(attr)
    gl.vertexAttribPointer(attr,i===3?1:3,gl.FLOAT,false,40,i*12)
  })
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer())
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,geo.indices,gl.STATIC_DRAW)
  const ae=gl.getUniformLocation(pg,'ae'),setup=gl.getUniformLocation(pg,'setup')
  gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.clearColor(0,0,0,0)
  return (a,e,lift)=>{
    gl.viewport(0,0,screen.width,screen.height);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
    gl.uniform4f(ae,cos(a),sin(a),cos(e),sin(e))
    const px=Math.min(screen.width/5.48,screen.height/3.12)
    gl.uniform3f(setup,2*px/screen.width,2*px/screen.height,lift)
    gl.drawElements(gl.TRIANGLES,geo.indices.length,gl.UNSIGNED_SHORT,0)
  }
}
function simple({vertices:v,indices:t}){
  const ctx=screen.getContext('2d'),count=v.length/10,p=new Float32Array(count*3),colors=new Float32Array(count*3)
  const smooth=(a,b,x)=>{let f=Math.min(1,Math.max(0,(x-a)/(b-a)));return f*f*(3-2*f)}
  let depth,image,prev=0
  return (a,e)=>{
    let now=performance.now()
    if(!drag&&running&&now-prev<52&&image&&image.width===screen.width)return
    prev=now
    const w=screen.width,h=screen.height,px=Math.min(w/5.48,h/3.12),c=cos(a),s=sin(a),u=cos(e),r=sin(e)
    if(!image||image.width!==w||image.height!==h){image=ctx.createImageData(w,h);depth=new Float32Array(w*h)}
    const out=image.data;out.fill(0);depth.fill(-10)
    for(let i=0;i<count;i++){
      let k=i*10,j=i*3,z=v[k]*s+v[k+2]*c
      let z2=z*u+v[k+1]*r,scale=px/(1-.039*z2)
      p[j]=w*.5+(v[k]*c-v[k+2]*s)*scale;p[j+1]=h*.672-(v[k+1]*u-z*r)*scale;p[j+2]=z2
      let m=v[k+9],nx=v[k+3]*c-v[k+5]*s,ny=v[k+4]*u-(v[k+3]*s+v[k+5]*c)*r,nz=v[k+4]*r+(v[k+3]*s+v[k+5]*c)*u
      if(nz<0){nx*=-1;ny*=-1;nz*=-1}
      const rx=2*nz*nx,ry=2*nz*ny,rz=2*nz*nz-1,df=Math.max(0,-.52*nx+.78*ny+.347*nz),rim=(1-nz)**3
      const highlight=Math.max(0,-.52*rx+.78*ry+.347*rz)**19,strip=smooth(.29,.39,ry)*(1-smooth(.48,.64,ry)),soft=smooth(.64,.94,rx*.42+ry*.884+rz*.17)
      let light=.405*df+.135*ny,shine=.068*highlight+.025*rim
      let cr=v[k+6]*(.56+light)+shine,cg=v[k+7]*(.60+light)+shine,cb=v[k+8]*(.64+light)+shine
      if(m===1){
        let f=smooth(-.3,.52,ny),base=.26*df+.076*ry+.095*smooth(-.19,.14,ry)
        let add=.12*strip+.054*smooth(-.26,-.19,ry)*(1-smooth(-.15,-.11,ry))+.18*rim+.109*soft+.13*highlight
        let shade=(.78+.22*smooth(.155,.53,v[k+1]))*(1-.08*f)
        cr=(v[k+6]*(base+.43+.19*f)+add)*shade+.0736*f
        cg=(v[k+7]*(base+.485+.186*f)+add)*shade+.077*f
        cb=(v[k+8]*(base+.535+.172*f)+add)*shade+.08*f
      }else if(m===2){
        let env=smooth(-.15,.73,ry),shade=.6+.4*smooth(.90,1.46,v[k+1])
        let add=.038*strip+.12*soft+.10*highlight+.124*rim+.087*smooth(-.45,-.42,rx+.43*ry)-.043*smooth(.28,.32,rx+.57*ry)
        cr=(.021+.154*env+add)*shade;cg=(.053+.204*env+add)*shade;cb=(.069+.247*env+add)*shade
      }else if(m===3){
        const q=.17*strip+.09*rim+.18*highlight;cr+=q;cg+=q;cb+=q
      }else if(m===4){cr=v[k+6];cg=v[k+7];cb=v[k+8]}
      colors[j]=cr*255;colors[j+1]=cg*255;colors[j+2]=cb*255
    }
    for(let i=0;i<t.length;i+=3){
      const j=t[i]*3,k=t[i+1]*3,l=t[i+2]*3,X=p[j],Y=p[j+1],Z=p[j+2],ax=p[k]-X,ay=p[k+1]-Y,bx=p[l]-X,by=p[l+1]-Y,az=p[k+2]-Z,bz=p[l+2]-Z,dt=ax*by-bx*ay
      if(Math.abs(dt)<.001)continue
      const x0=Math.max(0,Math.ceil(X+Math.min(0,ax,bx))),x1=Math.min(w-1,Math.floor(X+Math.max(0,ax,bx)))
      const y0=Math.max(0,Math.ceil(Y+Math.min(0,ay,by))),y1=Math.min(h-1,Math.floor(Y+Math.max(0,ay,by)))
      const floor=v[t[i]*10+9]===5
      for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
        let a1=((x-X)*by-(y-Y)*bx)/dt,a2=((y-Y)*ax-(x-X)*ay)/dt,ac=1-a1-a2
        if(a1<-.00015||a2<-.00015||ac<-.00015)continue
        const z=Z+az*a1+bz*a2,f=x+y*w
        if(z<=depth[f])continue
        depth[f]=z
        if(floor){
          const d=px/(1-.039*z),tx=(x-w*.5)/d,vec=z*u-(h*.672-y)*r/d
          let xx=Math.abs(c*tx+s*vec),zz=Math.abs(c*vec-s*tx),q=Math.sqrt(xx*xx+zz*zz)
          let shadow=Math.sqrt(Math.max(0,xx-1.51)**2+Math.max(0,zz-.41)**2)
          let wheel=Math.sqrt(((xx-1.35)*.87)**2+((zz-.77)*1.24)**2)
          const val=smooth(.55,2.64,q),dark=(.17+.83*smooth(.28,.9,shadow))*(.17+.83*smooth(.05,.43,wheel)),rim=20*smooth(2.46,2.535,q)
          out[4*f]=(38+60*val)*dark+rim;out[4*f+1]=(65+71*val)*dark+rim;out[4*f+2]=(62+62*val)*dark+rim
        }else for(let o=0;o<3;o++)out[4*f+o]=colors[j+o]*ac+colors[k+o]*a1+colors[l+o]*a2
        out[4*f+3]=255
      }
    }
    ctx.putImageData(image,0,0)
  }
}


}
