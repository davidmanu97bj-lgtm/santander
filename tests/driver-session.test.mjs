import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../driver-session.js',import.meta.url),'utf8');
const wait = () => new Promise(resolve => setImmediate(resolve));
function harness() {
  const memory = new Map();
  const ctx = vm.createContext({
    localStorage:{
      getItem:key => memory.get(key) || null,
      setItem:(key,value) => memory.set(key,value),
      removeItem:key => memory.delete(key)
    },
    window:new EventTarget(), document:new EventTarget(), navigator:{onLine:true},
    setTimeout, clearTimeout
  });
  vm.runInContext(source.replace(/export /g,''), ctx);
  let calls = 0, signedOut = 0, tokens = 0;
  const user = {uid:'driver-A',getIdToken:async force => {assert.equal(force,true); tokens++;}};
  const profile = {active:true,role:'barber',displayName:'Ana',privateInfo:'sensible'};
  const load = async () => { calls++; return profile; };
  const open = async (who=user,admin=false,read=load) => {
    const fresh = await ctx.startDriverSession(who,admin,read,async () => signedOut++);
    ctx.rememberDriverSession(who,fresh,admin);
    return fresh;
  };
  const setNetwork = online => {
    ctx.navigator.onLine = online;
    ctx.window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  };
  return {user,profile,memory,open,setNetwork,ctx,stats:()=>({calls,signedOut,tokens})};
}

test('la sesión existente puede reabrir sin red y renueva token y perfil al volver', async () => {
  const h = harness();
  await h.open();
  assert.deepEqual(JSON.parse([...h.memory.values()][0]), {uid:'driver-A',displayName:'Ana'});
  h.setNetwork(false);
  const offline = await h.open();
  assert.equal(offline.displayName,'Ana');
  assert.equal(h.stats().calls,1);
  h.setNetwork(true);
  await wait();
  assert.deepEqual(h.stats(),{calls:2,signedOut:0,tokens:1});
  h.ctx.clearDriverSession();
  assert.equal(h.memory.size,0);
  h.setNetwork(true);
  assert.equal(h.stats().tokens,1);
});

test('no comparte datos entre perfiles, ni acepta un rol admin del almacenamiento', async () => {
  const h = harness();
  await h.open();
  h.setNetwork(false);
  h.memory.set([...h.memory.keys()][0],JSON.stringify({uid:h.user.uid,displayName:'Ana',role:'admin'}));
  assert.equal((await h.open()).role,'barber');
  const other = await h.open({uid:'driver-B'}, false, async () => ({active:true,role:'barber',displayName:'Ben'}));
  assert.equal(other.displayName,'Ben');
  const admin = await h.open({uid:'admin'},true,async () => ({active:true,role:'admin'}));
  assert.equal(admin.role,'admin');
  assert.equal(h.memory.size,0);
});

test('cierra la sesión inhabilitada al reconectar pero conserva la sesión en errores de red', async () => {
  for (const code of ['auth/user-disabled','auth/network-request-failed','inactive-profile']) {
    const h = harness();
    await h.open();
    h.setNetwork(false);
    if (code === 'inactive-profile') h.profile.active = false;
    else h.user.getIdToken = async () => {throw Object.assign(new Error(code),{code});};
    h.setNetwork(true);
    await wait();
    assert.equal(h.stats().signedOut,code==='auth/network-request-failed' ? 0 : 1);
    assert.equal(h.memory.size,code==='auth/network-request-failed' ? 1 : 0);
  }
});

test('una verificación anterior no cierra ni cambia la sesión siguiente', async () => {
  const h = harness();
  let release;
  h.user.getIdToken = () => new Promise(resolve => { release = resolve; });
  await h.open();
  h.setNetwork(false);
  h.setNetwork(true);
  await h.open({uid:'other'},false,async () => ({active:true,role:'barber',displayName:'Otro'}));
  h.profile.active = false;
  release();
  await wait();
  assert.equal(h.stats().signedOut,0);
  assert.deepEqual(JSON.parse([...h.memory.values()][0]),{uid:'other',displayName:'Otro'});
});
