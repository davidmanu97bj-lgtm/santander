'use strict';
// Serial transactions with commit/rollback, enough for financial concurrency tests.
module.exports = function memoryFirestore() {
  const data = new Map(); let pending = Promise.resolve(), serial = 0;
  const matches = (row,filter) => filter.operator==='OR'
    ? filter.filters.some(clause=>matches(row,clause))
    : filter.operator==='>=' ? row[filter.field]>=filter.value
    : filter.operator==='<' ? row[filter.field]<filter.value
    : filter.operator==='in' ? filter.value.includes(row[filter.field]) : row[filter.field]===filter.value;
  const snapshot = (ref,fields) => ({id:ref.id,exists:data.has(ref.path),data:()=>{
    const row = data.get(ref.path);
    return fields && row ? Object.fromEntries(fields.filter(field=>Object.hasOwn(row,field)).map(field=>[field,row[field]])) : row;
  },ref});
  const query = name => ({collection:name,filters:[],ordering:[],
    where(field,operator,value){return {...this,filters:[...this.filters,typeof field==='string'?{field,operator,value}:field]};},
    orderBy(key,direction='asc'){return {...this,ordering:[...this.ordering,[String(key),direction]]};},
    startAfter(...cursor){return {...this,cursor};},
    limit(count){return {...this,count};},
    select(...fields){return {...this,fields};}});
  const collection = name => ({
    doc:(id=String(++serial))=>{const ref={id,path:`${name}/${id}`}; ref.get=async()=>snapshot(ref); return ref;},
    where:(...args)=>query(name).where(...args)
  });
  const values = (row,ordering)=>ordering.map(([field])=>field==='__name__' ? row.id : row.data()[field]);
  const compare = (a,b,ordering)=>{
    for (const [index,[,direction]] of ordering.entries()) {
      if (a[index]===b[index]) continue;
      return (a[index]<b[index] ? -1 : 1)*(direction==='desc' ? -1 : 1);
    }
    return 0;
  };
  function read(ref) {
    if (!ref.collection) return snapshot(ref);
    const ordering = ref.ordering || [];
    const rows = [...data.entries()].filter(([key,row])=>key.startsWith(ref.collection+'/') && ref.filters.every(filter=>matches(row,filter)))
      .map(([key])=>snapshot(collection(ref.collection).doc(key.split('/')[1]),ref.fields));
    if (ordering.length) rows.sort((a,b)=>compare(values(a,ordering),values(b,ordering),ordering));
    const page = ref.cursor ? rows.filter(row=>compare(values(row,ordering),ref.cursor,ordering)>0) : rows;
    return {docs:page.slice(0,ref.count)};
  }
  return {data,collection,runTransaction:fn=>{
    const result=pending.then(async()=>{
      const writes=[];
      const value=await fn({
        get:async ref=>read(ref),
        getAll:async (...refs)=>{
          const options = refs.at(-1)?.fieldMask ? refs.pop() : null;
          return refs.map(ref=>snapshot(ref,options?.fieldMask.map(field=>field.split('.')[0])));
        },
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
