// Firebase Auth remains the only source of identity. This is a display hint
// for that same account, never credentials, permissions or a second login.
const PROFILE_KEY = 'explora:driver-name:v1';
let activeSession;

function stopListening() {
  activeSession?.stop();
  activeSession = undefined;
}

export function clearDriverSession() {
  stopListening();
  try { localStorage.removeItem(PROFILE_KEY); } catch (_) {}
}

function previousDriver(user) {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_KEY));
    if (saved?.uid === user.uid && typeof saved.displayName === 'string') {
      return {uid:user.uid, displayName:saved.displayName, role:'barber', active:true};
    }
  } catch (_) {}
  return null;
}

export function rememberDriverSession(user, profile, admin) {
  if (!user?.uid || user !== activeSession?.user) return;
  if (admin || profile?.role !== 'barber' || !profile.active) {
    clearDriverSession();
    return;
  }
  const displayName = String(profile.displayName || user.displayName || 'Chofer').slice(0, 120);
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify({uid:user.uid, displayName})); } catch (_) {}
}

export async function startDriverSession(user, initialAdmin, loadProfile, signOutCurrent) {
  stopListening();
  if (initialAdmin || !user?.uid) {
    clearDriverSession();
    return loadProfile();
  }
  const cached = previousDriver(user);
  let refreshing = false;
  let wasOffline = navigator.onLine === false;
  const disconnected = () => { wasOffline = true; };
  const onResume = () => {
    if (navigator.onLine === false) disconnected();
    else if (wasOffline && !document.hidden) void verify();
  };
  const stop = () => {
    window.removeEventListener('offline', disconnected);
    window.removeEventListener('online', verify);
    window.removeEventListener('pageshow', onResume);
    document.removeEventListener('visibilitychange', onResume);
  };
  activeSession = { user, stop };
  const current = () => activeSession?.stop === stop;
  async function checkProfile(profile) {
    if (!current()) return;
    if (!profile?.active || profile.role !== 'barber') {
      clearDriverSession();
      await signOutCurrent();
    } else rememberDriverSession(user, profile, false);
  }
  async function verify() {
    if (refreshing || !current() || navigator.onLine === false) return;
    refreshing = true;
    try {
      await user.getIdToken(true);
      if (!current()) return;
      await checkProfile(await loadProfile());
      wasOffline = false;
    } catch (error) {
      wasOffline = true;
      if (current() && ['auth/user-disabled','auth/user-token-expired','auth/invalid-user-token','auth/user-not-found'].includes(error?.code)) {
        clearDriverSession();
        await signOutCurrent();
      }
    } finally { refreshing = false; }
  }
  window.addEventListener('offline', disconnected);
  window.addEventListener('online', verify);
  window.addEventListener('pageshow', onResume);
  document.addEventListener('visibilitychange', onResume);
  if (cached && wasOffline) return cached;
  const live = loadProfile();
  if (!cached) return live;
  // Some networks keep navigator.onLine true without actually reaching Firebase.
  let timer;
  try {
    const profile = await Promise.race([live, new Promise(resolve => {
      timer = setTimeout(() => resolve(cached), 1800);
    })]);
    if (profile === cached) {
      wasOffline = true;
      live.then(checkProfile).catch(() => {});
    }
    return profile;
  } finally { clearTimeout(timer); }
}
