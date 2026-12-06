'use strict';
const {FieldPath} = require('firebase-admin/firestore');
// Serial transactions with commit/rollback, enough for financial concurrency tests.
module.exports = function memoryFirestore() {
  const data = new Map(); let pending = Promise.resolve(), serial = 0;
  const snapshot = ref => ({id:ref.id,exists:data.has(ref.path),data:()=>data.get(ref.path),ref});
  function query(name,options={}) {
    const withOptions = extra => query(name,{...options,...extra});
    return {collection:name,...options,
      where:(field,op,value)=>{
        if (op!=='==') throw Error('unsupported filter');
        return withOptions({field,value});
      },
      orderBy:(order,direction='asc')=>withOptions({order,direction}),
      startAt:start=>withOptions({start}),startAfter:after=>withOptions({after}),endAt:end=>withOptions({end}),
      limit:count=>withOptions({count}),get:async()=>read({collection:name,...options})
    };
  }
  const collection = name => ({
    doc:(id=String(++serial))=>{const ref={id,path:`${name}/${id}`}; ref.get=async()=>snapshot(ref); return ref;},
    ...query(name)
  });
  function read(ref) {
    if (!ref.collection) return snapshot(ref);
    let docs=[...data.entries()].filter(([path,row])=>path.startsWith(ref.collection+'/') && (!ref.field || row[ref.field]===ref.value))
      .map(([path])=>snapshot(collection(ref.collection).doc(path.split('/')[1])));
    if (ref.order) {
      const byId=typeof ref.order!=='string' && FieldPath.documentId().isEqual(ref.order);
      const key=doc=>byId?doc.id:doc.data()[ref.order];
      const compare=(a,b)=>(a<b?-1:a>b?1:0)*(ref.direction==='desc'?-1:1);
      docs=docs.filter(doc=>key(doc)!==undefined);
      docs.sort((a,b)=>compare(key(a),key(b)) || compare(a.id,b.id));
      if (ref.start!==undefined) docs=docs.filter(doc=>compare(key(doc),ref.start)>=0);
      if (ref.after!==undefined) docs=docs.filter(doc=>compare(key(doc),ref.after)>0);
      if (ref.end!==undefined) docs=docs.filter(doc=>compare(key(doc),ref.end)<=0);
    }
    if (ref.count) docs=docs.slice(0,ref.count);
    return {docs};
  }
  return {data,collection,runTransaction:fn=>{
    const result=pending.then(async()=>{
      const writes=[];
      const value=await fn({
        get:async ref=>read(ref),
        set:(ref,row,options)=>writes.push(()=>data.set(ref.path,options?.merge ? {...data.get(ref.path),...row} : row)),
        create:(ref,row)=>{if(data.has(ref.path))throw Error('already exists');writes.push(()=>data.set(ref.path,row));},
        update:(ref,row)=>{if(!data.has(ref.path))throw Error('not found');writes.push(()=>data.set(ref.path,{...data.get(ref.path),...row}));},
        delete:ref=>writes.push(()=>data.delete(ref.path))
      });
      writes.forEach(write=>write()); return value;
    });
    pending=result.catch(()=>{}); return result;
  }};
};
