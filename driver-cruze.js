const pi=Math.PI,tau=pi*2,cos=Math.cos,sin=Math.sin
export function buildCar(){
  const verts=[],tris=[],rgb=hex=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255)
  const unit=a=>{let n=Math.hypot(...a)||1;return a.map(v=>v/n)}
  const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
  const white='f4f7fa',graphite='182830',glass='213d4c',dark='101b25',green='087955',chrome='c2d1d9'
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
  // Cruze II, sedán argentino. Ejes X longitudinal, Y vertical, Z transversal. Metros.
  const metal='eef1f3', pearl='e8ebee', trim='8fa0ac', rubber='111922', black='09121b'
  const mix=(a,b,t)=>a+(b-a)*t, sq=x=>x*x, clamp=x=>Math.min(1,Math.max(0,x))
  const peak=(x,w)=>Math.exp(-sq(x/w)), blend=(u,v,t)=>u.map((x,i)=>mix(x,v[i],t))
  const curve=points=>x=>{
    let i=0;while(i<points.length-2&&x>points[i+1][0])i++
    const [a,b]=points[i],[c,d]=points[i+1],p=points[Math.max(i-1,0)],q=points[Math.min(i+2,points.length-1)]
    const t=clamp((x-a)/(c-a)),u=1-t
    return u*u*(1+2*t)*b+t*t*(3-2*t)*d+t*u*(c-a)*(u*(d-p[1])/(c-p[0])-t*(q[1]-b)/(q[0]-a))
  }
  function panel(F,n,m,color,type=1){
    const col=rgb(color),base=verts.length/10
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
  const axles=[-1.3555,1.3445],R=.329
  const fender=x=>Math.min(Math.abs(x-axles[0]),Math.abs(x-axles[1]))
  const bottom=x=>{
    const dx=fender(x)
    return dx>.374?.163:Math.max(.163,R+Math.sqrt(Math.max(0,.374*.374-dx*dx)))
  }
  const bw=curve([[-2,.831],[-1.74,.886],[-1.4,.897],[-.89,.881],[-.1,.877],[.62,.883],[1.31,.902],[1.76,.891],[2,.845]])
  const shoulder=curve([[-2,.766],[-1.7,.829],[-1.28,.88],[-.8,.9],[.25,.943],[1.28,1.015],[1.72,1.046],[2,1.033]])
  const crease=curve([[-2,.651],[-1.65,.732],[-1.2,.788],[.12,.866],[1.32,.949],[2,.934]])
  const width=(x,y)=>{
    const rise=clamp((y-.16)/.16),b=shoulder(x)-y,at=crease(x)-y,arch=Math.hypot(fender(x),Math.max(0,y-R))
    return bw(x)-.055*sq(1-rise)-.021*peak(y-.34-.047*x,.083)+.011*peak(at,.02)
      -.019*peak(at-.074,.064)-.057*peak(b,.043)+.016*peak(arch-.389,.043)
  }
  function side(s,x,y,lift=0){return [x,y,s*(width(x,y)+lift)]}
  const roof=curve([[-1.09,.896],[-.89,1.032],[-.57,1.242],[-.29,1.36],[-.02,1.413],[.33,1.433],[.65,1.406],[.92,1.341],[1.28,1.219],[1.64,1.102],[1.875,1.049]])
  function topWidth(x){return width(x,shoulder(x))-.247*(roof(x)-shoulder(x))-.051*peak(x-.45,1.06)}
  function pillar(s,x,y,push=0){
    let yy=shoulder(x),t=clamp((y-yy)/Math.max(.0001,roof(x)-yy))
    return [x,y,s*(mix(width(x,yy),topWidth(x),t)+.018*sin(t*pi)+push)]
  }
  const cab=(x,t,up=0)=>{
    const f=1-t*t
    return [x-.106*f*(peak(x+1.09,.55)+peak(x-1.875,.62)),roof(x)+f*(.049+.004*peak(x-.05,.6))+up,topWidth(x)*t]
  }
  function edge(end,z,y,over=0){
    let v=Math.abs(z)/Math.max(.64,width(2*end,y)),b=clamp(v)
    const deep=end<0?.328-.103*sq(clamp((y-.57)/.29))-.08*sq(clamp((.45-y)/.31)):.312-.055*sq(clamp((y-.64)/.39))-.105*sq(clamp((.49-y)/.32))
    return [end*(2+deep*(1-.27*sq(b)-.73*Math.pow(b,4))+over),y,z]
  }
  const onEnd=(sign,u,y)=>edge(sign,width(sign*2,y)*u,y)
  function crossEdge(sign,t){return onEnd(sign,t,shoulder(2*sign))}
  // Brightwork and sheet metal
  block(0,.19,0,4.048,.098,1.469,.14,black)
  for(const s of [-1,1]){
    // Align the edge of the panel with the wheel arches.
    let seg=-2
    const section=(n,at)=>panel((u,v)=>{
      const x=at(u)
      return side(s,x,mix(bottom(x),shoulder(x),v))
    },n,29,metal)
    for(const x of axles){
      section(Math.ceil((x-.375-seg)*24),u=>mix(seg,x-.37401,u))
      section(38,u=>x-.37399*cos(pi*u))
      seg=x+.37401
      for(const q of [-1,1]){
        const edge=x+q*.374
        strip(t=>side(s,edge-.0001,.163+.17*t),t=>side(s,edge+.0001,.163+.17*t),5,1,metal)
      }
    }
    section(9,u=>mix(seg,2,u))
    for(const x of axles){
      const arch=(t,r,p)=>{const a=pi*t,xx=x+r*cos(a),y=R+r*sin(a);return side(s,xx,y,p)}
      strip(t=>arch(t,.369,.006),t=>arch(t,.396,.009),36,1,pearl)
      strip(t=>arch(t,.365,.002),t=>[x+.365*cos(pi*t),R+.365*sin(pi*t),s*.708],36,2,'263036',0)
      for(const q of [-1,1]){
        const sx=x+.373*q
        strip(t=>side(s,sx,.16+.176*t),t=>[sx,.16+.176*t,s*.691],6,1,dark,0)
      }
      lathe([[-.02,.371],[.02,.371]],'060e15',0,(a,b,z)=>[x+a,R-z,s*(.657+b)],36)
    }
    panel((a,b)=>{const x=mix(-1.09,1.875,a);return pillar(s,x,mix(shoulder(x),roof(x),b))},53,8,metal)
    line(t=>{let x=mix(-1.89,1.925,t);return side(s,x,crease(x)-.021,.001)},44,.0055,'c1cbd3')
    line(t=>{let x=mix(-.948,.971,t);return side(s,x,.272+.056*x,.005)},23,.007,'ccd5d9',1)
    strip(t=>side(s,mix(-.98,.969,t),.178,.008),t=>side(s,mix(-.98,.969,t),.16,.001),12,1,'566570')
    const belt=x=>shoulder(x)+.018+.042*sq(clamp((x-.82)/.72))
    const upper=x=>roof(x)-.036
    const sideGlass=(x,s,t,p=.008)=>pillar(s,x,mix(belt(x),Math.max(upper(x),belt(x)+.004),t),p)
    const glassBand=(lo,hi,paint,style=2,thick=.008)=>{
      panel((u,v)=>sideGlass(mix(lo(v),hi(v),u),s,v,thick),19,7,paint,style)
    }
    const left=t=>-.963+.175*sq(t),right=t=>1.553-.286*t*t
    glassBand(left,right,black,0,.004)
    glassBand(t=>left(t)+.024,t=>.139+.051*t,glass)
    glassBand(t=>.235+.054*t,t=>1.123-.207*t,glass)
    glassBand(t=>1.17-.209*t,t=>right(t)-.017,glass)
    for(const h of [0,1]){
      const ledge=t=>sideGlass(mix(left(h),right(h),t),s,h,.013)
      line(ledge,37,.014,'273640')
      line(t=>{let [a,b,c]=ledge(t);return [a,b+(h?.009:-.009),c+s*.007]},37,.008,'eef7fd',1)
    }
    for(const end of [left,right])line(t=>sideGlass(end(t),s,t,.017),9,.009,chrome,1)
    const seams=[
      [[.17,-.924],[.47,-.94],[.68,-.91],[.88,-.958]],
      [[.17,.167],[.54,.17],[.78,.177],[.944,.193]],
      [[.51,1.014],[.705,1.125],[.87,1.25],[1.012,1.295]]
    ]
    for(const p of seams){
      let F=curve(p)
      line(t=>{let y=mix(p[0][0],p.at(-1)[0],t),x=F(y);return side(s,x,y,.004)},19,.0058,'6b7b87')
    }
    for(let x of [-.057,1.044]){
      let y=crease(x)-.049,z=s*(width(x,y)+.008)
      oval([x,y,z],.102,.022,.011,'74858c')
      oval([x,y+.006,z+s*.012],.087,.015,.014,'f3f4f1',1)
    }
    const mx=-.753,my=.992
    beam([mx-.08,.955,.806*s],[mx,.97,.96*s],.03,dark)
    oval([mx,my-.01,s*.94],.098,.049,.092,dark)
    oval([mx-.017,my+.021,s*.943],.095,.048,.088,white,1)
    oval([mx+.065,my+.004,s*.937],.018,.038,.079,glass,2)
    line(t=>[mx-.108+.061*t,my-.001,s*(.924+.09*t)],5,.006,'dce9ec',4)
  }
  panel((u,v)=>cab(mix(-1.09,1.875,u),v*2-1),55,16,white)
  for(const isRear of [false,true]){
    const windowCurve=(q,w,height)=>{
      const t=(q*2-1)*(.948-.013*w)
      const lo=isRear?.817+.049*t*t:-1.07+.029*t*t
      const hi=isRear?1.817-.055*t*t:-.36-.026*t*t
      return cab(mix(lo,hi,w),t,height)
    }
    panel((q,w)=>windowCurve(q,w,.009),18,15,glass,2)
    for(let a of [0,1]){
      line(t=>windowCurve(t,a,.012),18,.012,graphite)
      line(t=>windowCurve(a,t,.012),18,.013,graphite)
    }
  }
  for(const s of [-1,1])line(t=>cab(mix(-.308,.788,t),s*.90,.006),20,.006,'8b989e')
  for(const end of [-1,1]){
    panel((a,b)=>onEnd(end,2*a-1,mix(.163,shoulder(2*end),b)),36,20,pearl)
    const lid=(s,t)=>{
      const p=blend(crossEdge(end,s),cab(end<0?-1.09:1.875,s),t)
      p[1]+=sin(t*pi)*(end<0?.032:.022)+(1-s*s)*(1-t)*.016*t
      if(end<0)p[1]+=.024*peak(Math.abs(s)-(.615+.175*t),.065)*sin(pi*t)
      else p[1]+=.023*sin(t*pi*1.3)*(1-t)
      return p
    }
    panel((a,t)=>lid(a*2-1,t),38,15,metal)
    for(let sign of [-1,1]){
      // Bridge the edge of the hood and the tops of both front fenders.
      strip(t=>lid(sign,t),t=>{let x=lid(sign,t)[0];return side(sign,x,shoulder(x))},28,4,metal)
      line(t=>lid(sign*(end<0?.77+.18*t:.683),t),20,.0046,'6b7882')
    }
    line(t=>{const k=2*t-1;return crossEdge(end,k*.9)},24,.006,'7b8489')
  }
  // Curved grille with narrow upper slot and bright lower frame.
  function fascia(sign,rows,c,mat=0,push=.007){
    const P=curve(rows)
    const low=rows[0][0],high=rows.at(-1)[0]
    const surface=(u,v)=>{const y=mix(low,high,v);return edge(sign,(2*u-1)*P(y),y,push)}
    panel(surface,30,Math.max(rows.length*2,9),c,mat)
    return surface
  }
  const mouth=fascia(-1,[[.206,.374],[.23,.44],[.446,.558],[.487,.538],[.549,.411]],'101820')
  const topGrill=fascia(-1,[[.616,.367],[.707,.467],[.731,.501]],'131e24',0,.01)
  for(let f of [mouth,topGrill])for(let s of [0,1]){
    line(t=>f(s,t),16,.014,chrome,1);line(t=>f(t,s),22,.012,chrome,1)
  }
  for(let y of [.291,.36,.43,.49,.667]){
    const half=y>.6?.404:y>.47?.484:y>.38?.526:y>.32?.496:.451
    line(t=>edge(-1,(2*t-1)*half,y,.017),24,.009,'4b5963',1)
  }
  function bow(sign,y,w,d){
    for(const [q,h,c,m] of [[1,d,'e5e7e8',1],[.81,d+.009,'eaae32',4]]){
      let pt=(a,b)=>edge(sign,w*a*q,y+w*b*q,h)
      for(let x of [-1,1])face([pt(0,.171),pt(.861*x,.171),pt(1.017*x,-.164),pt(0,-.164)],c,m)
      face([pt(-.351,.311),pt(.348,.311),pt(.348,-.31),pt(-.351,-.31)],c,m)
    }
  }
  bow(-1,.6,.19,.041);bow(1,.816,.133,.026)
  function plate(sign,y){
    block(sign*(sign===1?2.311:2.351),y,0,.041,.133,.437,.016,dark)
    const x=sign*(sign===1?2.339:2.377)
    block(x,y,0,.016,.108,.407,.007,'f2f5f4',1)
    block(x+.01*sign,y+.044,0,.008,.022,.405,.003,'264383')
    // AB 893 QO
    const pattern=['010101111101101','110101110101110','111101111101111','111101111001111','111001111001111','010101101111011','111101101101111']
    for(let i=0;i<7;i++)for(let j=0;j<15;j++)if(pattern[i][j]==='1'){
      const z=sign*(.173-.054*i-(j%3)*.012),yy=y+.019-.014*Math.floor(j/3)
      face([[x+sign*.013,yy,z],[x+sign*.013,yy-.014,z],[x+sign*.013,yy-.014,z+.012*sign],[x+sign*.013,yy,z+.012*sign]],dark)
    }
  }
  plate(-1,.38);plate(1,.604)
  for(const s of [-1,1]){
    const towards=(t,u,d=.016)=>{
      const y=mix(.636-.036*sin(pi*t)+.078*t*t,.72+.045*t,t===1?1:u)
      const k=.421+.373*t+.034*u*(1-t)
      return edge(-1,s*k,y,d)
    }
    panel((t,u)=>towards(t,u),16,4,graphite)
    panel((t,u)=>towards(.073+.89*t,.19+.65*u,.02),14,3,'abbcc5',1)
    line(t=>towards(t,.18+.7*t*t*t,.028),18,.014,'f1ffff',4)
    line(t=>towards(t,.962,.024),14,.007,'0e1922')
    for(const z of [.532,.658]){
      let center=edge(-1,s*z,.684,.031)
      oval(center,.018,.039,.048,'27343b')
      oval([center[0]-.012,center[1],center[2]],.02,.026,.031,'d3edff',4)
    }
    const fog=(u,v,up=.012)=>edge(-1,s*(.562+u*.209+.026*v),.235+.034*u+.166*v-.032*u*v,up)
    panel((u,v)=>fog(u,v),10,6,'101e23',0)
    line(t=>fog(t,.034,.025),10,.011,chrome,1)
    line(t=>fog(.99,t,.023),6,.01,chrome,1)
    let cp=fog(.556,.514,.026)
    oval(cp,.03,.05,.052,'829398',1)
    oval([cp[0]-.024,cp[1],cp[2]],.029,.032,.033,'f9ffff',4)
    // Wrap lamps around both sides of the body.
    panel((u,v)=>{
      let x=-2+.293*u;return side(s,x,shoulder(x)-.014-(1-u)*(.066-.055*v),.01)
    },8,2,'627584')
    const tail=(u,v,d=.018)=>edge(1,s*(.378+.436*u+.027*(1-v)),.765+.036*u+.106*Math.pow(u,3)+v*(.141-.052*u),d)
    panel((u,v)=>tail(u,v),15,5,'951c29')
    line(t=>tail(t,.794,.028),14,.019,'fc4045',4)
    line(t=>tail(.09+.59*t,.26,.028),11,.015,'f54844',4)
    line(t=>tail(.05+.31*t,.48,.03),6,.014,'fee4db',4)
    line(t=>tail(.54,t,.033),5,.005,'64151c')
    panel((u,v)=>{
      const x=1.576+.424*u;return side(s,x,.913+.064*u-.119*u*v,.009)
    },12,5,'ae1726')
    line(t=>{const x=1.635+.365*t;return side(s,x,.925+.023*t,.017)},10,.013,'f84248',4)
    line(t=>edge(1,s*(.536+t*.23),.355+.015*t,.012),10,.014,'bf2d2b',1)
    line(t=>edge(1,s*(.658-.138*t),.9-.375*t,.012),11,.006,'84909a')
    line(t=>edge(1,s*.525*t,.527,.011),12,.005,'84909a')
  }
  fascia(-1,[[.168,.711],[.197,.678]],'1d272c')
  fascia(1,[[.167,.723],[.31,.695]],'283239')
  for(const x of axles)for(let s of [-1,1]){
    let z=x<0?.766:.775
    const W=(a,b,c)=>[x+a,R-c,s*(z+b)]
    lathe([[-.109,.229],[-.105,.288],[-.082,.32],[-.067,.327],[.062,.328],[.093,.317],[.113,.29],[.118,.249],[.115,.222]],'191f27',0,W,50)
    lathe([[.113,.226],[.121,.224],[.123,.207]],'d2d6d7',1,W,42)
    lathe([[.123,.208],[.125,.204]],'151c25',0,W,42)
    lathe([[.126,.163],[.128,.161]],'686f74',0,W,36)
    lathe([[.129,.111],[.131,.109]],'343e42',0,W,32)
    for(let k=0;k<5;k++){
      let A=tau*k/5+.23
      function radial(a,r,d=.143){return W(r*cos(a),d,r*sin(a))}
      for(const q of [-1,1]){
        let pts=[radial(A+q*.02,.048),radial(A+q*.204,.214),radial(A+q*.389,.214),radial(A+q*.60,.056)]
        face(pts,'e8edec',1)
        face([pts[1],pts[0],radial(A+q*.06,.049,.135),radial(A+q*.244,.212,.135)],'869497',1)
      }
      let v=radial(A,.054,.158);oval(v,.009,.009,.006,graphite)
    }
    lathe([[.141,.072],[.148,.065],[.155,.045]],'bdc9cb',1,W,20)
    lathe([[.156,.036],[.16,.035]],'262e35',0,W,16)
    face([W(-.024,.162,.008),W(.022,.162,.008),W(.024,.162,-.008),W(-.024,.162,-.008)],'edba45',4)
  }
  if(verts.length/10>65535)throw Error('La malla excede el límite del índice de 16 bits')
  return {vertices:new Float32Array(verts),indices:new Uint16Array(tris)}
}

// Mount after the first paint. Geometry and shaders stay local to the device.
export function mountCruze(stage, control, reduce, signal) {
  let screen = stage.querySelector('canvas')
  const listen = (target, name, handler) => target.addEventListener(name, handler, {signal})
  let running = !reduce.matches, suspended = false, visible = true
  let angle = 0, clock = 0, drag = null, spin = null, moved = false
  let frame = 0, previous = 0, draw, observer
  function redraw() {
    if (!draw || signal.aborted || suspended || !visible || !stage.clientWidth) return
    draw(angle-.745+.16*sin(clock*.57), .215+.02*sin(clock*.45), 0)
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
    control.toggleAttribute('data-paused',!enabled)
    control.setAttribute('aria-label',enabled?'Pausar movimiento':'Activar movimiento')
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
      draw=simple(buildCar())
    }
  }
  start()
  const size = new ResizeObserver(fit)
  size.observe(stage)
  if ('IntersectionObserver' in window) {
    observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;wake()})
    observer.observe(stage)
  }
  listen(screen,'webglcontextlost',event=>{event.preventDefault();draw=null})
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
  listen(control,'click',()=>play(!running))
  listen(reduce,'change',()=>play(!reduce.matches))
  control.hidden=false
  fit()
  play(running)
  return {
    setSuspended(value) { if(value!==suspended){suspended=value;spin=null;wake()} },
    dispose() {
      cancelAnimationFrame(frame)
      size.disconnect()
      observer?.disconnect()
      screen.replaceWith(screen.cloneNode())
      draw=null
    }
  }

function driver(){
  let geo=buildCar(),gl=screen.getContext('webgl',{alpha:true,antialias:true,powerPreference:'low-power',preserveDrawingBuffer:false})
  if(!gl)return simple(geo)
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
