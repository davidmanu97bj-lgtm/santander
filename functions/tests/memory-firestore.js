'use strict';
// Serial transactions with commit/rollback, enough for financial concurrency tests.
module.exports = function memoryFirestore() {
  const data = new Map(); let pending = Promise.resolve(), serial = 0;
  const matches = (row,filter) => filter.operator==='OR'
    ? filter.filters.some(clause=>matches(row,clause))
    : filter.operator==='in' ? filter.value.includes(row[filter.field]) : row[filter.field]===filter.value;
  const snapshot = (ref,fields) => ({id:ref.id,exists:data.has(ref.path),data:()=>{
    const row = data.get(ref.path);
    return fields && row ? Object.fromEntries(fields.filter(field=>Object.hasOwn(row,field)).map(field=>[field,row[field]])) : row;
  },ref});
  const collection = name => ({
    doc:(id=String(++serial))=>{const ref={id,path:`${name}/${id}`}; ref.get=async()=>snapshot(ref); return ref;},
    where:(field,operator,value)=>({collection:name,filter:typeof field==='string'?{field,operator,value}:field,
      select(...fields){return {...this,fields};}})
  });
  return {data,collection,runTransaction:fn=>{
    const result=pending.then(async()=>{
      const writes=[];
      const value=await fn({
        get:async ref=>ref.collection ? {docs:[...data.entries()].filter(([key,row])=>key.startsWith(ref.collection+'/') && matches(row,ref.filter))
          .map(([key])=>snapshot(collection(ref.collection).doc(key.split('/')[1]),ref.fields))} : snapshot(ref),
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
