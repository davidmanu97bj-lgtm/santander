const pi=Math.PI,tau=pi*2,cos=Math.cos,sin=Math.sin
export function buildCar(){
  const verts=[],tris=[],rgb=hex=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255)
  const unit=a=>{let n=Math.hypot(...a)||1;return a.map(v=>v/n)}
  const sub=(a,b)=>a.map((v,i)=>v-b[i]),cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
  const white='e5ebee',graphite='182830',glass='213d4c',dark='101b25',chrome='c2d1d9'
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
  const metal='dfe4e8', pearl='d9dfe4', black='09121b'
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
    return bw(x)-.055*sq(1-rise)-.029*peak(y-.365-.113*x,.086)+.011*peak(at,.02)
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
    const indent=end===1?.033*peak(y-.65,.143)*peak(z,.4)
      :.032*peak(y-(.398+.45*(Math.abs(z)-.57)),.069)*peak(Math.abs(z)-.682,.134)
    return [end*(2-indent+deep*(1-.27*sq(b)-.73*Math.pow(b,4))+over),y,z]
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
    line(t=>{let x=mix(-.948,.971,t);return side(s,x,.293+.106*x,.005)},23,.007,'ccd5d9',1)
    strip(t=>side(s,mix(-.98,.969,t),.178,.008),t=>side(s,mix(-.98,.969,t),.16,.001),12,1,'566570')
    const belt=x=>shoulder(x)+.018+.042*sq(clamp((x-.82)/.72))
    const upper=x=>roof(x)-.036
    const sideGlass=(x,s,t,p=.008)=>pillar(s,x,mix(belt(x),Math.max(upper(x),belt(x)+.004),t),p)
    const glassBand=(lo,hi,paint,style=2,thick=.008)=>{
      panel((u,v)=>sideGlass(mix(lo(v),hi(v),u),s,v,thick),19,7,paint,style)
    }
    const left=t=>-.963+.175*sq(t),right=t=>1.491-.286*t*t
    glassBand(left,right,black,0,.004)
    glassBand(t=>left(t)+.024,t=>-.794+.077*t,glass)
    glassBand(t=>-.771+.087*t,t=>.139+.051*t,glass)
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
      let y=crease(x)-.039,z=s*(width(x,y)+.008)
      oval([x,y,z],.102,.028,.014,'687881',1)
      oval([x,y+.006,z+s*.014],.092,.016,.016,'e4e9eb',1)
    }
    const mx=-.749,my=.982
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
  // Curved front and rear inserts follow the sheet metal.
  function fascia(sign,rows,c,mat=0,push=.007){
    const P=curve(rows)
    const low=rows[0][0],high=rows.at(-1)[0]
    const surface=(u,v)=>{const y=mix(low,high,v);return edge(sign,(2*u-1)*P(y),y,push)}
    panel(surface,30,Math.max(rows.length*2,9),c,mat)
    return surface
  }
  // The 2017 LTZ has two separate grilles above the low bumper slot.
  const mouth=fascia(-1,[[.292,.415],[.305,.47],[.478,.59],[.505,.58],[.545,.487],[.557,.425]],'080f16')
  const topGrill=fascia(-1,[[.595,.356],[.613,.394],[.696,.465],[.716,.49]],'111922',0,.01)
  for(const f of [mouth,topGrill])for(const s of [0,1]){
    line(t=>f(s,t),16,.012,chrome,1);line(t=>f(t,s),22,.011,chrome,1)
  }
  for(const [y,half] of [[.326,.468],[.383,.51],[.441,.549],[.496,.559],[.636,.405],[.68,.435]]){
    line(t=>edge(-1,(2*t-1)*half,y,.016),27,.008,'54606a',1)
    for(let i=-5;i<5;i++){
      const start=i*half/5
      line(t=>edge(-1,start+t*.051,y-.025+.023*t,.015),2,.0036,'293540')
    }
  }
  fascia(-1,[[.191,.598],[.226,.559],[.244,.456]],'0b141c',0,.011)
  line(t=>edge(-1,(2*t-1)*.612,.171,.016),28,.012,pearl,1)
  // The rear recess and chrome strip run between the inboard lamps.
  fascia(1,[[.516,.344],[.547,.405],[.656,.467],[.773,.393],[.802,.365]],'afbbc4',1,.006)
  line(t=>edge(1,(t*2-1)*.434,.807+.01*sq(2*t-1),.026),26,.019,'43525c')
  line(t=>edge(1,(t*2-1)*.434,.813+.01*sq(2*t-1),.041),26,.012,'e2edf3',4)
  for(const sign of [-1,1]){
    const slot=curve([[.516,.344],[.547,.405],[.656,.467],[.773,.393],[.802,.365]])
    line(t=>{const y=.522+t*.28;return edge(1,sign*slot(y),y,.015)},14,.007,'84909a')
  }
  function bow(sign,y,w,d){
    for(const [q,h,c,m] of [[1,d,'e3e7e9',1],[.79,d+.008,'dea232',4]]){
      const pt=(a,b)=>edge(sign,w*a*q,y+w*b*q,h)
      face([pt(-.799,.157),pt(1,.157),pt(.799,-.157),pt(-1,-.157)],c,m)
      face([pt(-.345,.309),pt(.345,.309),pt(.345,-.309),pt(-.345,-.309)],c,m)
    }
  }
  bow(-1,.626,.112,.036);bow(1,.876,.112,.029)
  // Flat, double-sided lettering follows the model through a full turn. The
  // local horizontal axis reverses with the car so both plates read left to right.
  const strokes={
    A:'090320405359 0555', B:'09004051534404 044455584909', C:'5140100108194958',
    E:'50000959 0444', G:'51401001081949585535', I:'2029', L:'000959',
    N:'09005950', O:'104051584919080110', P:'09004051544404', R:'09004051544404 2459',
    T:'0050 2029', U:'000819495850', Z:'00500959',
    '8':'104051534414030110 144455584919080514',
    '9':'5444140301104051584909', '3':'005024445558491908', Q:'104051584919080110 3659'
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
    const x=sign*(sign<0?2.377:2.327)
    block(x-sign*.024,y,0,.049,.155,.479,.011,'0c151d')
    const pos=(a,b,d=.004)=>[x+sign*d,y+b,-sign*a]
    function rect(l,b,r,t,d,color){
      face([pos(l,b,d),pos(r,b,d),pos(r,t,d),pos(l,t,d)],color,4)
    }
    rect(-.233,-.071,.233,.071,.001,'f8faf9')
    rect(-.233,.036,.233,.071,.002,'0756a6')
    lettering((u,v)=>pos(u,v-.017),'AB893QO',0,.069,.0105,'0a1117',4,[-.189,-.135,-.055,0,.055,.135,.189])
    lettering((u,v)=>pos(u,v+.053),'REPUBLICA ARGENTINA',.012,.016,.0026,'ffffff')
    rect(.189,.043,.222,.065,.004,'89ceff')
    rect(.189,.050,.222,.058,.005,'ffffff')
    rect(.203,.052,.208,.056,.006,'ffcb45')
    for(const [a,b] of [[-.211,.052],[-.201,.058],[-.192,.062],[-.194,.049]])
      rect(a-.002,b-.002,a+.002,b+.002,.004,'ffffff')
    rect(-.219,.04,-.184,.042,.004,'ffffff')
  }
  plate(-1,.419);plate(1,.686)
  const lightStrip='f2fbff'
  for(const s of [-1,1]){
    // A single swept lens from the grille to the front quarter panel.
    const top=curve([[0,.708],[.36,.721],[.76,.764],[1,.826]])
    const base=curve([[0,.617],[.24,.572],[.62,.597],[.79,.643],[1,.826]])
    const head=(u,v,d=.014)=>{
      const y=mix(base(u),top(u),v)
      if (u<=.78) return onLamp(.372+.092*v,u/.78)
      const x=-2+.34*(u-.78)/.22
      return side(s,x,y,d)
      function onLamp(lo,t) {
        return edge(-1,s*mix(lo,width(-2,y),t),y,d*(1-t**6)).map((n,i)=>i===2?n+s*d*t**6:n)
      }
    }
    panel((u,v)=>head(u,v),32,6,'151e29',0)
    panel((u,v)=>head(.034+.914*u,.12+.76*v,.022),24,4,'677681',1)
    line(t=>head(t,.94,.027),32,.008,'152332')
    line(t=>head(.032+.85*t,.82,.028),24,.0075,'eef6ff',1)
    for(const [u,r] of [[.173,.046],[.475,.059]]){
      const cp=head(u,.54,.027)
      oval(cp,.023,r,r,'19212d')
      oval([cp[0]-.015,cp[1],cp[2]],.017,r*.70,r*.72,u<.2?'dae3e5':'728294',1)
      oval([cp[0]-.029,cp[1]+.002,cp[2]],.012,r*.49,r*.49,u<.2?'b7c1cb':'192836')
      oval([cp[0]-.04,cp[1]+.013,cp[2]],.006,.009,.013,lightStrip,4)
    }
    line(t=>head(.331+.391*t,.153+.33*sq(Math.max(0,1-5*t))+.25*Math.pow(t,6),.062),21,.011,lightStrip,4)
    line(t=>head(.69+.251*t,.42,.026),12,.006,'dce6f3',4)
    // Deep fog-light pockets, bright horizontal lip and lower air dam.
    const fog=(u,v,d=.014)=>edge(-1,s*mix(.492+.052*v,.81-.039*v,u),
      .201+.031*u+.165*v-.06*v*sq(1-u),d)
    panel((u,v)=>fog(u,v),13,5,'101921',0)
    panel((u,v)=>fog(u*.62,.18+.63*(1-u)*v,.022),10,3,'d9e2e9',1)
    line(t=>fog(.84*t,.155+.045*t,.031),14,.011,chrome,1)
    const cp=fog(.706,.616,.015)
    oval(cp,.016,.042,.036,'b7c5cd',1)
    oval([cp[0]-.008,cp[1],cp[2]],.015,.036,.032,'111c25')
    strip(t=>edge(-1,s*(.533+.23*t),.381+.119*t,.005),t=>edge(-1,s*(.544+.223*t),.393+.113*t,.008),14,2,'bbc4cb',1)
    // Trapezoidal split tail lamps, with white insets on both sides of the lid seam.
    const tailTop=curve([[0,.817],[.30,.86],[.67,.934],[1,.905]])
    const tailBase=curve([[0,.817],[.21,.695],[.37,.681],[.68,.693],[1,.741]])
    const tail=(u,v,d=.015)=>{
      const y=mix(tailBase(u),tailTop(u),v)
      const z=mix(.406,width(2,y),u)
      const p=edge(1,s*z,y,d*(1-u**6))
      p[2]+=s*d*u**6
      return p
    }
    panel((u,v)=>tail(u,v),22,6,'85101c',0)
    panel((u,v)=>tail(.03+.961*u,.09+.85*v,.022),23,4,'c61827',0)
    line(t=>tail(.024+.939*t,.85,.036),21,.012,'ff4e44',4)
    line(t=>tail(.093+.79*t,.129,.033),18,.011,'ef3530',4)
    for(const [start,end] of [[.125,.454],[.578,.867]]){
      const inset=(u,v)=>tail(mix(start+.074*(1-v),end-.048*(1-v),u),.29+v*(.36-.116*u),.035)
      panel(inset,13,3,'efe8db',1)
      line(t=>inset(t,.05),9,.006,'fbe5db',4)
    }
    line(t=>tail(.49+.057*t,t,.045),8,.006,'43121d')
    const wrap=(t,v,offset=.006)=>{
      const x=1.703+.297*t
      return side(s,x,.906+.026*t*(1-t)-(1-v)*.164*t,offset)
    }
    panel((u,v)=>wrap(u,v,.006),14,5,'ad1524',0)
    line(t=>wrap(t,.79,.012),14,.009,'fc383b',4)
    panel((u,v)=>wrap(.65+.35*u,.33+.25*v,.013),6,2,'eaebde',1)
    line(t=>edge(1,s*(.603+.209*t),.349+.03*t,.015),14,.016,'b01421',4)
    line(t=>edge(1,s*(.578+.228*t),.326+.03*t,.016),12,.005,chrome,1)
    const trunk=curve([[.454,.352],[.47,.493],[.531,.603],[.693,.635]])
    line(t=>{const y=.454+.239*t;return edge(1,s*trunk(y),y,.015)},15,.006,'33424d')
    line(t=>edge(1,s*.352*t,.454,.015),11,.006,'33424d')
    for(const z of [.35,.734])oval(edge(1,s*z,.389,.007),.006,.011,.01,'71808a')
  }
  lettering((u,v)=>edge(1,.367-u,.893+v,.028),'CRUZE',.035,.031,.0051,'5b6974',4)
  lettering((u,v)=>edge(1,-.368-u,.893+v,.028),'LTZ',.032,.031,.0051,'5b6974',4)
  // Whip antenna and the high brake light at the top of the rear window.
  oval([.682,1.453,0],.068,.024,.044,'121d24')
  beam([.689,1.46,0],[.802,1.68,0],.006,'111920')
  line(t=>cab(.858,(t-.5)*.6,.019),12,.009,'982227')
  line(t=>side(1,1.48+.096*cos(t*tau),.855+.087*sin(t*tau),.005),20,.004,'8a959c')
  fascia(1,[[.167,.683],[.197,.644],[.227,.56]],'465159')
  for(const x of axles)for(let s of [-1,1]){
    let z=x<0?.766:.775
    const W=(a,b,c)=>[x+a,R-c,s*(z+b)]
    lathe([[-.109,.229],[-.105,.288],[-.082,.32],[-.067,.327],[.062,.328],[.093,.317],[.113,.29],[.118,.249],[.115,.222]],'191f27',0,W,50)
    lathe([[.113,.226],[.121,.224],[.123,.207]],'848f96',1,W,42)
    lathe([[.123,.208],[.125,.204]],'151c25',0,W,42)
    lathe([[.126,.163],[.128,.161]],'686f74',0,W,36)
    lathe([[.129,.111],[.131,.109]],'343e42',0,W,32)
    for(let k=0;k<5;k++){
      let A=tau*k/5+.23
      function radial(a,r,d=.143){return W(r*cos(a),d,r*sin(a))}
      for(const q of [-1,1]){
        let pts=[radial(A+q*.07,.05),radial(A+q*.094,.214),radial(A+q*.36,.214),radial(A+q*.49,.058)]
        face(pts,'707982',1)
        face([pts[1],pts[2],radial(A+q*.246,.197,.154),radial(A+q*.103,.128,.149)],'b1babe',1)
        face([pts[0],pts[1],radial(A+q*.103,.129,.151)],'d5d9dc',1)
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
export function mountCruze(stage, reduce, signal) {
  let screen = stage.querySelector('canvas')
  const listen = (target, name, handler) => target.addEventListener(name, handler, {signal})
  let running = !reduce.matches, suspended = false, visible = true
  let angle = 0, clock = 0, drag = null, spin = null, moved = false
  let frame = 0, previous = 0, draw, observer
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
