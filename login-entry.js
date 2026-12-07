import {auth,authReady} from "./auth-session.js?v=20260914-web-only-1";
import {USER_EMAIL_DOMAIN, LOGIN_ALIASES} from "./firebase-config.js?v=20260824-15";
import {signInWithEmailAndPassword} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

// Legacy aliases need Firestore. Ordinary email/password sign-ins only need Auth.
let supplyLoginAliasLookup;
const aliasLookupReady = new Promise(resolve => { supplyLoginAliasLookup = resolve; });
async function loginEmailCandidates(username) {
  const lookup = await aliasLookupReady;
  return lookup(username);
}

function safeUsername(value) {
  return value.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/\s+/g,"").replace(/[^a-z0-9._-]/g,"");
}

function directLoginEmails(usernameOrEmail) {
  const value = usernameOrEmail.trim().toLowerCase();
  if (value.includes("@")) return [value];
  const username = safeUsername(value);
  return [...new Set([
    LOGIN_ALIASES[value],
    username ? `${username}@${USER_EMAIL_DOMAIN}` : ""
  ].filter(Boolean))];
}

function isCredentialError(err) {
  return ["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"]
    .includes(String(err?.code || ""));
}

async function signInFromLogin(usernameOrEmail, password) {
  const candidates = directLoginEmails(usernameOrEmail);
  const attempted = new Set();
  let lastError = Object.assign(new Error("Faltan credenciales"), { code: "auth/invalid-credential" });
  // El usuario habitual entra directamente. Los aliases históricos se consultan
  // solo si fallan las credenciales directas, sin repetir un intento ya hecho.
  for (let pass = 0; pass < 2; pass += 1) {
    if (pass === 1) {
      if (usernameOrEmail.includes("@")) break;
      candidates.push(...await loginEmailCandidates(usernameOrEmail));
    }
    for (const email of candidates) {
      if (attempted.has(email)) continue;
      attempted.add(email);
      try {
        return await signInWithEmailAndPassword(auth, email, password);
      } catch (err) {
        lastError = err;
        if (!isCredentialError(err)) throw err;
      }
    }
  }

  throw lastError;
}

function loginErrorMessage(err) {
  const code = String(err?.code || "");
  if (["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"].includes(code)) {
    return "El usuario o la contraseña no son correctos.";
  }
  if (code === "auth/too-many-requests") {
    return "Hubo varios intentos. Esperá un momento y volvé a probar.";
  }
  if (code === "auth/network-request-failed") {
    return "No hay conexión con Firebase. Revisá internet e intentá nuevamente.";
  }
  if (code === "auth/unauthorized-domain") {
    return "Este dominio todavía no está autorizado en Firebase.";
  }
  if (code === "auth/operation-not-allowed") {
    return "Activá el acceso con correo y contraseña en Firebase Authentication.";
  }
  return "No se pudo iniciar sesión. Intentá nuevamente.";
}

export {safeUsername, directLoginEmails, supplyLoginAliasLookup, signInFromLogin, loginErrorMessage};

export function mountEarlyLogin({document,auth,authReady,MutationObserver,signIn = signInFromLogin}) {
  if (document.documentElement.dataset.exploraAppReady === 'true') return;
  let form, button, observer, ready = false, submitting = false;
  function handoff() {
    ready = true;
    observer?.disconnect();
    if (!submitting) {
      form?.removeEventListener('submit', earlySubmit, true);
      if (button) { button.disabled = false; button.textContent = 'Ingresar'; }
    }
  }
  async function earlySubmit(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (submitting || auth.currentUser) return;
    const username = document.getElementById('user').value.trim();
    const password = document.getElementById('pass').value;
    if (!username || !password) return;
    submitting = true;
    button.disabled = true;
    button.textContent = 'Ingresando…';
    const status = document.getElementById('loginStatus');
    status.textContent = '';
    status.className = 'status';
    try {
      await signIn(username, password);
    } catch (error) {
      status.textContent = loginErrorMessage(error);
      status.className = 'status error';
    } finally {
      submitting = false;
      if (ready) handoff();
      else if (!auth.currentUser) { button.disabled = false; button.textContent = 'Ingresar'; }
    }
  }
  function attach() {
    if (ready) return true;
    form = document.getElementById('loginForm');
    button = document.getElementById('loginBtn');
    const app = document.getElementById('app');
    if (!form || !button || !app) return false;
    form.addEventListener('submit', earlySubmit, true);
    authReady.then(() => {
      if (ready || auth.currentUser) return;
      document.getElementById('loginScreen').classList.remove('hidden');
      document.getElementById('splashScreen').classList.add('hidden');
      app.classList.add('hidden');
      document.documentElement.dataset.exploraLoginVisible = 'true';
    }).catch(() => {});
    return true;
  }
  document.addEventListener('explora:app-ready', handoff, {once:true});
  if (!attach()) {
    observer = new MutationObserver(() => { if (attach()) observer.disconnect(); });
    observer.observe(document.documentElement, {childList:true,subtree:true});
  }
}
mountEarlyLogin({document,auth,authReady,MutationObserver});
