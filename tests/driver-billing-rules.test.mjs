import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const rules=readFileSync(new URL('../firestore.rules',import.meta.url),'utf8');
const billing=rules.slice(rules.indexOf('match /billing_records/{recordId}'),rules.indexOf('match /driver_cashboxes/{driverUid}'));

// Exercise the actual guard and its position relative to both permission
// branches. Mock the pre-existing access predicates, not the billing decision.
const guard=billing.match(/function directInvoiceAllowed\(d\)\s*\{[\s\S]*?\n      \}/)[0]
  .replaceAll('/databases/$(database)/documents/driver_billing_modes/$(target)','target')
  .replace('target is string','typeof target === "string"')
  .replace(/target\.matches\('([^']+)'\)/,'new RegExp("^$1$").test(target)');
const invoiceRequest={version:'arca_c_v1'};
function evaluate(action,admin,changes={}) {
  const expr=billing.match(new RegExp('allow '+action+': if ([^;]+);'))[1];
  const data={driverUid:'rental-driver',invoiceRequest,...changes};
  data.get=(key,fallback)=>Object.hasOwn(data,key)?data[key]:fallback;
  const modes={'rental-driver':'rental','service-driver':'service','invalid-driver':'invalid'};
  const reads=[];
  const context={
    request:{resource:{data}},resource:{data:{keys:()=>({hasAny:()=>false})}},
    isAdmin:()=>admin,signedIn:()=>true,owns:()=>true,validDriverCharge:()=>true,isDriverCashbox:()=>false,
    financialReceiptCreateAllowed:()=>true,financialReceiptUpdateAllowed:()=>true,
    exists:id=>{reads.push(id);return Object.hasOwn(modes,id);},
    get:id=>{reads.push(id);return {data:{mode:modes[id]}};}
  };
  const allowed=vm.runInNewContext(guard+'\n'+expr,context);
  return {allowed,reads};
}

test('las solicitudes de factura por viaje consultan al chofer de destino, incluso desde Administración',()=>{
  for(const [action,admin] of [['create',false],['create',true],['update',true]]) {
    const result=evaluate(action,admin);
    assert.equal(result.allowed,false);
    assert.deepEqual([...new Set(result.reads)],['rental-driver']);
    assert.ok(result.reads.length<=2);
    assert.equal(evaluate(action,admin,{driverUid:'service-driver'}).allowed,true);
    assert.equal(evaluate(action,admin,{driverUid:'legacy-driver'}).allowed,true);
    for(const driverUid of ['invalid-driver','','wrong/path',null,5]) {
      assert.equal(evaluate(action,admin,{driverUid}).allowed,false);
    }
  }
});

test('los movimientos administrativos sin solicitud de factura no leen la configuración',()=>{
  for(const action of ['create','update']) {
    assert.deepEqual(evaluate(action,true,{invoiceRequest:null}),{allowed:true,reads:[]});
  }
});
