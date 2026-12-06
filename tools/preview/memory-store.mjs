// Small transactional store for offline preview and service tests; never connects Firebase.
export class MemoryStore {
  constructor(seed={}) { this.data=new Map(Object.entries(seed)); this.queue=Promise.resolve(); }
  snapshot(path) { const data=this.data.get(path);return {id:path.split('/').at(-1),exists:data!==undefined,data:()=>data===undefined?undefined:structuredClone(data),ref:this.reference(path)}; }
  reference(path,conditions=[]) {
    const store=this;
    return {path,id:path.split('/').at(-1),conditions,
      doc(id=crypto.randomUUID()){return store.reference(path+'/'+id);},
      where(field,op,value){return store.reference(path,[...conditions,{field,op,value}]);},
      orderBy(field,direction='asc'){return store.reference(path,[...conditions,{order:field,direction}]);},
      startAt(value){return store.reference(path,[...conditions,{start:value}]);},
      startAfter(value){return store.reference(path,[...conditions,{after:value}]);},
      endAt(value){return store.reference(path,[...conditions,{end:value}]);},
      limit(count){return store.reference(path,[...conditions,{count}]);},
      async get(){return store.read(this);}};
  }
  collection(path){return this.reference(path);}
  read(target) {
    if(target.path.split('/').length%2===0) return this.snapshot(target.path);
    let docs=[...this.data.keys()].filter(path=>path.startsWith(target.path+'/')&&path.split('/').length===target.path.split('/').length+1).map(path=>this.snapshot(path));
    const conditions=target.conditions||[];
    for(const condition of conditions.filter(item=>'field' in item))
      docs=docs.filter(snap=>snap.data()[condition.field]===condition.value);
    const ordering=conditions.find(item=>'order' in item);
    const start=conditions.find(item=>'start' in item);
    const after=conditions.find(item=>'after' in item);
    const end=conditions.find(item=>'end' in item);
    const limit=conditions.find(item=>'count' in item);
    if(ordering || start || after || end) {
      const field=String(ordering?.order ?? '__name__');
      const valueOf=snap=>field==='__name__' ? snap.id : snap.data()[field];
      const direction=ordering?.direction==='desc' ? -1 : 1;
      const compare=(a,b)=>direction*(a<b ? -1 : a>b ? 1 : 0);
      docs=docs.filter(doc=>valueOf(doc)!==undefined).sort((a,b)=>compare(valueOf(a),valueOf(b)));
      if(start) docs=docs.filter(doc=>compare(valueOf(doc),start.start)>=0);
      if(after) docs=docs.filter(doc=>compare(valueOf(doc),after.after)>0);
      if(end) docs=docs.filter(doc=>compare(valueOf(doc),end.end)<=0);
    }
    if(limit) docs=docs.slice(0,limit.count);
    return {docs,empty:!docs.length,size:docs.length};
  }
  runTransaction(callback) {
    const run=async()=>{const writes=[];const tx={get:async target=>this.read(target),set:(ref,data,options)=>writes.push({ref,data,options}),create:(ref,data)=>{if(this.data.has(ref.path))throw new Error('exists');writes.push({ref,data});},update:(ref,data)=>writes.push({ref,data,options:{merge:true}})};
      const result=await callback(tx);for(const {ref,data,options} of writes)this.data.set(ref.path,options?.merge?{...this.data.get(ref.path),...data}:data);return result;};
    const promise=this.queue.then(run,run);this.queue=promise.catch(()=>{});return promise;
  }
}
