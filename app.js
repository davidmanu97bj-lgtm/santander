import {shortDestination} from './short-destination.js?v=20261213-destino';
import {selectVehicle,assignVehicle,storedCar,displayCar,followCar,cacheCar,findVehicle} from './fleet.js?v=20261214-tablero';
import {vehicleEditor} from './vehicle-editor.js?v=20261214-tablero';
import {mountEfficiencyHistory} from './efficiency-history.js?v=20261214-tablero';
import {
  REMIS_NUMBERS,
  classifyRecordedCharge,
  OPS_EXITS_COLLECTION,
  opsDayKey,
  renderChargeRemisStep,
  readChargeRemisSelection,
  mountOpsSalidasBoard
} from "./ops-salidas.js?v=20261211-avisos";
import { createOpsExitStore } from "./ops-salidas-store.js?v=20260930-operaciones-v3";
import { mountAdminWorkspace } from "./admin-workspace.js?v=20261225-panel-ia";
import { assignedVehicle } from "./admin-cashbox-mobile.js?v=20261214-panel";
import { mountUberFleet } from "./uber-fleet-ui.js?v=20260929-fleet-shadow";
import { mountDriverCashbox } from "./driver-cashbox-ui.js?v=20261225-panel-ia";
import { mountNotices } from "./driver-notices.js?v=20261225-panel-ia";
import { mountDriverService } from "./driver-service.js?v=20261214-ayuda";
import { startDriverSession, rememberDriverSession, clearDriverSession } from "./driver-session.js?v=20261212-offline";
import { mountAdminUberLiquidation, isPendingAdminUberConfirmation, driverUberConfirmationMarkup } from "./admin-uber-liquidation-ui.js?v=20261211-avisos";
import { monthlyChargeMonth, monthlyChargesForDriver } from './admin-monthly-charges.js?v=20261211-mensuales';
import { cashboxMonthlyExpenses, selectableCashboxMonthlyExpenses, monthlyChargeConcept } from './functions/monthly-expense-policy.mjs?v=20261211-mensuales';
import { mountPeriodClose } from "./period-ui.js?v=20261002-uber-cashbox-separated";
import { exploraIcon, activityKind, activityRowContent, recentActivitiesMarkup, receiptCycle, currentCycleReceipts, receiptRecordedAtMs } from "./explora-ui.js?v=20261204-caja-chofer";
import { safeUsername, directLoginEmails, supplyLoginAliasLookup, signInFromLogin, loginErrorMessage } from "./login-entry.js?v=20261206-ingreso";
import { app, auth, authReady } from "./auth-session.js?v=20260914-web-only-1";
import { movementColor } from "./movement-colors.js?v=20260914-web-only-1";
import { searchTourismPlaces, tourismRoute } from "./tourism-catalog.js?v=20260922-maps-faster-iguazu";
import { mountTripCalendar } from "./trip-calendar.js?v=20260913-calendario-detalles";
import { monthRange, normalizeTripDraft, canManageTrip } from "./calendar-core.js?v=20260913-calendario-detalles";
import * as firebaseSettings from "./firebase-config.js?v=20260824-15";
import { prepareReceiptFile, uploadReceiptFile, createReceiptUploadCache, runBoundedTransaction, withOperationDeadline } from "./receipt-upload.js?v=20261023-cobro-rapido";

const { BUSINESS_ID } = firebaseSettings;

import {
  onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  initializeFirestore, collection, addDoc, doc, getDoc, getDocFromServer, getDocs, setDoc,
  onSnapshot, onSnapshotsInSync, serverTimestamp, deleteField, query, where, or, orderBy, limit, writeBatch, runTransaction
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import {
  getStorage, ref, uploadBytes, uploadBytesResumable, getDownloadURL
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-storage.js";
import {
  getFunctions, httpsCallable
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js";

const db = initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
supplyLoginAliasLookup(loginEmailCandidates);
const storage = getStorage(app);
// Only the proof is prepared early. No charge, wallet movement or invoice exists
// until the driver confirms and the Firestore transaction is acknowledged.
const chargeReceiptCache = createReceiptUploadCache({
  prepareFile:file => prepareReceiptFile(file, {timeoutMs:5000}),
  createPath:(file, uid) => `billing_receipts/${uid}/${localDayKey()}/proof_${randomOperationToken()}_${file.name.replace(/[^a-zA-Z0-9._-]/g,"_")}`,
  uploadFile:({file, path, onProgress}) => uploadReceiptFile({
    reference:ref(storage, path), file, uploadBytesResumable, getDownloadURL, onProgress,
    idleTimeoutMs:15000, totalTimeoutMs:45000, urlTimeoutMs:8000
  })
});
const chargeReceiptHashes = new WeakMap();
const functions = getFunctions(app, "southamerica-east1");
const exploraRouteCallable = httpsCallable(functions, "exploraRoute");
const driverCashboxCallable = httpsCallable(functions, "driverCashbox");
const driverBillingModeCallable = httpsCallable(functions, "driverBillingMode");
async function remittances(input) {
  const user=auth.currentUser;
  const data=(await httpsCallable(functions,'adminRemittances')(input)).data;
  if(!user || user!==auth.currentUser || !isAdminProfile()) throw Error('La sesión cambió.');
  if(input.action!=='proof') return data;
  const bytes=Uint8Array.from(atob(data.base64),x=>x.charCodeAt(0));
  return {url:URL.createObjectURL(new Blob([bytes],{type:data.contentType})),contentType:data.contentType};
}
const adminCreateDriverCallable = httpsCallable(functions, "adminCreateDriver");
const adminUpdateDriverCallable = httpsCallable(functions, "adminUpdateDriver");
const ensureTeamRealtimeBalancesCallable = httpsCallable(functions, "ensureTeamRealtimeBalances");
const adminDeleteFinancialMovementCallable = httpsCallable(functions, "adminDeleteFinancialMovement");
const adminModifyExpenseAmountCallable = httpsCallable(functions, "adminModifyExpenseAmount");
const adminModifyBillingAmountCallable = httpsCallable(functions, "adminModifyBillingAmount");
const periodClose = mountPeriodClose({
  getQuote:async () => (await httpsCallable(functions,"getPeriodQuote")({})).data,
  uploadProof:async (file,quoteId) => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error("Iniciá sesión para cerrar.");
    const path = `cierres_semanales/period/${uid}/${quoteId}/${file.name.replace(/[^a-zA-Z0-9._-]/g,"_")}`;
    await uploadBytes(ref(storage,path),file,{contentType:file.type});
    return path;
  },
  confirmClose:async input => (await httpsCallable(functions,"confirmPeriodClosure",{timeout:120000})(input)).data,
  showScreen:destination => showDriverScreen(destination),
  onCompleted:() => scheduleDashboardRender()
});
const AUTH_READY_TIMEOUT_MS = 2500;

const $ = id => document.getElementById(id);
const workerURL = new URL("./service-worker.js?v=20261225-panel-ia",import.meta.url).href;
let adminWorkspace = null;
let alertsView,alertsRequest,closureTarget=location.hash.match(/^#cierre=([\da-f-]{36})$/i)?.[1];
function showAdminClosures(){
  const user=auth.currentUser;
  if(!user || !EXPLORA_ADMIN_UIDS.has(user.uid) || !isAdminProfile() || !dashboardLoad?.complete())return;
  if(!alertsView){
    if(!alertsRequest) {
      const current=()=>user===auth.currentUser && isAdminProfile();
      const request=import('./closure-alerts.js?v=20261225-panel-ia');
      alertsRequest=request;
      request.then(({createClosureAlerts})=>{
        if(alertsRequest!==request || !current())return;
        alertsView=createClosureAlerts({root:$('closureAlerts'),active:current,workerURL,
          call:async input=>(await httpsCallable(functions,'closureAlerts')(input)).data,
          open:(uid,cycleId)=>adminWorkspace?.openReview(uid,cycleId)});
        showAdminClosures();
      }).catch(()=>{if(alertsRequest===request)alertsRequest=null;});
    }
    return;
  }
  alertsView.update(adminWorkspaceState(),closureTarget);
  if(closureTarget && location.hash==='#cierre='+closureTarget)history.replaceState(null,'',location.pathname+location.search);
  closureTarget=null;
}
window.addEventListener('hashchange',()=>{
  const id=location.hash.match(/^#cierre=([\da-f-]{36})$/i)?.[1];
  if(id){closureTarget=id;showAdminClosures();}
});
navigator.serviceWorker?.addEventListener('message',event=>{
  if(event.data?.type==='open-closure' && /^[a-f0-9-]{36}$/i.test(event.data.id)){
    closureTarget=event.data.id;
    showAdminClosures();
  }
});
let driverCashboxView = null;
let noticeCenter=null;
function openDriverCashbox(user, isCurrent) {
  const box = mountDriverCashbox({
    root:$("driverCashbox"), uid:user.uid, name:currentDriverName(), isCurrent, newId:randomOperationToken,
    mountPicker:initializeTourismSelector, tourismRoute,
    call:async input => {
      if (!isCurrent() || auth.currentUser?.uid !== user.uid) {
        throw Object.assign(new Error("La sesión cambió."), {code:"functions/unauthenticated"});
      }
      if (input.action==='remit' || input.action==='correctProof') {
        const {depositFile,transferFile,...command}=input;
        for (const [kind,file] of [['deposit',depositFile],['transfer',transferFile]]) {
          if (!command[kind+'Cents']) continue;
          if (!file?.size) throw Object.assign(Error('Volvé a adjuntar el comprobante.'),{code:'invalid-argument'});
          if (!isCurrent() || auth.currentUser?.uid!==user.uid) throw Object.assign(Error('La sesión cambió.'),{code:'unauthenticated'});
          const path='comprobantes/'+user.uid+'/rendiciones/'+command.operationId+'/'+kind;
          try { await uploadBytes(ref(storage,path),file,{contentType:file.type,cacheControl:'private, no-store'}); }
          catch(e) {
            if (['storage/unauthorized','storage/invalid-argument'].includes(e.code))
              throw Object.assign(Error('No se pudo adjuntar el comprobante. Revisalo y volvé a rendir.'),{code:'failed-precondition'});
            throw e;
          }
        }
        if (!isCurrent() || auth.currentUser?.uid!==user.uid) throw Object.assign(Error('La sesión cambió.'),{code:'unauthenticated'});
        return (await driverCashboxCallable(command)).data;
      }
      return (await driverCashboxCallable(input)).data;
    },
    watch:(receive,onError) => onSnapshot(doc(db,'driver_cashboxes',user.uid), {includeMetadataChanges:true}, snap => {
      if (snap.exists() && !snap.metadata.fromCache && !snap.metadata.hasPendingWrites) receive(snap.data());
    }, onError),
    maps:async input => (await exploraRouteCallable(input)).data,
    logout:() => $("logoutBtn").click()
  });
  const service = mountDriverService($("driverCashbox"),storedCar(user.uid)||displayCar(currentProfile||{}));
  const stopCar=followCar({
    uid:user.uid,profileId:currentProfile?.driverDocumentId||user.uid,
    watch:(name,id,receive)=>onSnapshot(doc(db,name,id),{includeMetadataChanges:true},snap=>{
      if(isCurrent()&&!snap.metadata.fromCache&&!snap.metadata.hasPendingWrites)receive(snap.data());
    },()=>{}),
    receive:service.setVehicle
  });
  return {readyForNotice:box.readyForNotice,dispose() { stopCar();cacheCar(user.uid,null);service.dispose();box.dispose(); }};
}
let uberFleetWorkspace = null;
let adminUberLiquidationWorkspace = null;

function photoPicker(key) {
  return document.querySelector(`[data-photo-picker="${key}"]`);
}

function selectedPhotoFile(key) {
  const picker = photoPicker(key);
  if (!picker) return null;
  const selectedInput = $(picker.dataset.selectedInput || "");
  if (selectedInput?.files?.[0]) return selectedInput.files[0];
  return Array.from(picker.querySelectorAll(".photo-source-input"))
    .map(input => input.files?.[0] || null)
    .find(Boolean) || null;
}

function clearPhotoPicker(key) {
  const picker = photoPicker(key);
  if (!picker) return;
  picker.querySelectorAll(".photo-source-input").forEach(input => { input.value = ""; });
  delete picker.dataset.selectedInput;
  const selection = picker.querySelector("[data-photo-selection]");
  if (selection) {
    selection.textContent = key === "management" ? "Ningún comprobante seleccionado." : "Ninguna foto seleccionada.";
    selection.classList.remove("has-photo");
  }
}

function setPhotoPickerDisabled(key, disabled) {
  const picker = photoPicker(key);
  if (!picker) return;
  picker.querySelectorAll(".photo-source-input, [data-photo-input]").forEach(control => {
    control.disabled = Boolean(disabled);
  });
}

function initializePhotoSourcePickers() {
  document.querySelectorAll("[data-photo-picker]").forEach(picker => {
    picker.querySelectorAll("[data-photo-input]").forEach(button => {
      button.addEventListener("click", () => {
        const input = $(button.dataset.photoInput || "");
        if (!input || input.disabled) return;
        input.click();
      });
    });

    picker.querySelectorAll(".photo-source-input").forEach(input => {
      input.addEventListener("change", () => {
        const file = input.files?.[0];
        if (!file) return;
        picker.querySelectorAll(".photo-source-input").forEach(other => {
          if (other !== input) other.value = "";
        });
        picker.dataset.selectedInput = input.id;
        const selection = picker.querySelector("[data-photo-selection]");
        if (selection) {
          const source = input.dataset.photoSource === "camera" ? "Foto tomada" : input.dataset.photoSource === "file" ? "Archivo seleccionado" : "Foto de galería";
          selection.textContent = `${source}: ${file.name || "imagen seleccionada"}`;
          selection.classList.add("has-photo");
        }
        if (picker.dataset.photoPicker === "expense") {
          showExpenseStep(2);
        }
        if (picker.dataset.photoPicker === "digital") warmChargeReceipt(file);
      });
    });

    picker.closest("form")?.addEventListener("reset", () => {
      window.setTimeout(() => clearPhotoPicker(picker.dataset.photoPicker), 0);
    });
  });
}

initializePhotoSourcePickers();

function warmChargeReceipt(file) {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const selection = photoPicker("digital")?.querySelector("[data-photo-selection]");
  const current = () => auth.currentUser?.uid === uid && selectedPhotoFile("digital") === file;
  const showProgress = progress => {
    if (!current() || !selection) return;
    selection.textContent = progress.stage === "ready" ? "Comprobante listo para confirmar el cobro."
      : progress.stage === "prepare" ? "Preparando comprobante… Podés continuar."
      : `Subiendo comprobante ${progress.percent || 0}%… Podés continuar.`;
  };
  // A reload creates a new File object: consult the pending operation before
  // starting a second upload of a proof already acknowledged by Storage.
  return chargeReceiptIdentity(file).then(fileHash => {
    if (!current()) return;
    const previous = Object.values(safePendingRegistry("payment", uid)).find(item =>
      item.receipt?.fileHash === fileHash && item.receipt.path?.startsWith(`billing_receipts/${uid}/`) && item.receipt.url);
    if (previous) { showProgress({stage:"ready", percent:100}); return; }
    return chargeReceiptCache.get(file, uid, showProgress);
  }).catch(() => {
    if (current() && selection) selection.textContent = "La foto sigue seleccionada. Reintentaremos su subida al confirmar.";
  });
}

function chargeReceiptIdentity(file) {
  if (!chargeReceiptHashes.has(file)) {
    const promise = withOperationDeadline(file.arrayBuffer().then(sha256Hex), 5000);
    chargeReceiptHashes.set(file, promise);
    promise.catch(() => chargeReceiptHashes.delete(file));
  }
  return chargeReceiptHashes.get(file);
}

function rememberChargeReceipt(uid, fingerprint, operationId, receipt) {
  const registry = safePendingRegistry("payment", uid);
  if (registry[fingerprint]?.operationId !== operationId) return;
  registry[fingerprint].receipt = receipt;
  savePendingRegistry("payment", uid, registry);
}

function setChargeFormBusy(busy) {
  const controls = new Set([
    ...($("chargeForm")?.querySelectorAll("input,select,textarea,button:not(#saveChargeBtn)") || []),
    ...($("chargeModal")?.querySelectorAll("[data-close]") || [])
  ]);
  controls.forEach(control => {
    if (busy) {
      control.dataset.chargeDisabledBeforeSave = control.disabled ? "1" : "0";
      control.disabled = true;
    } else if (control.dataset.chargeDisabledBeforeSave !== undefined) {
      control.disabled = control.dataset.chargeDisabledBeforeSave === "1";
      delete control.dataset.chargeDisabledBeforeSave;
    }
  });
}
let unsubscribePayments = null;
let unsubscribeExpenses = null;
let unsubscribeUber = null;
let unsubscribeClosures = null;
let unsubscribeDebts = null;
let unsubscribeDebtPayments = null;
let unsubscribeAdvances = null;
let payments = [];
let expenses = [];
let uberClosures = [];
let closures = [];
let debts = [];
let debtPayments = [];
let advances = [];
let advancesLoaded = false;
let currentProfile = null;
let teamRealtimeBalances = [];
let unsubscribeTeamRealtimeBalances = null;
let teamRealtimeLoadError = "";
let unsubscribeOwnProfileStatus = null;
let disabledProfileSignoutInProgress = false;

// Estado exclusivo del panel Admin. Se mantiene separado de la pantalla del chofer.
let adminDrivers = [];
let adminPayments = [];
let adminExpenses = [];
let adminUberClosures = [];
let adminAllClosures = [];
let adminDriverCashboxes = [];
let adminDriverCashboxClosures = [];
let adminAssignedVehicles = [];
const phoneDashboard=window.matchMedia('(max-width: 740px), (pointer: coarse) and (max-height: 540px) and (max-width: 980px)');
const phoneSources=['choferes','driver_cashboxes','driver_cashbox_closures'];
let adminDebts = [];
let adminDebtPayments = [];
let adminAdvances = [];
let adminUnsubscribers = [];
let adminSnapshotReady = new Set();
let adminPendingAction = null;
const adminDismissedPendingActionIds = new Set();
// Conserva los aliases históricos consultables con las reglas actuales.
// Una consulta OR entrega cada documento una sola vez y también sus cambios/bajas.
const OWNERSHIP_FIELDS = [
  "driverUid", "choferUid", "uid", "ownerUid", "driverId", "choferId",
  "userUid", "createdByUid"
];
let authGeneration = 0;
let dashboardLoad = null;
const dashboardRenderJobs = new Set();
let dashboardRenderFrame = null;
let selectedCloseDirection = "";
let selectedDriverClosePaymentMethod = "cash";
let selectedAdminClosureId = "";
const RECENT_RECEIPTS_LIMIT = 10;
const RECEIPTS_PAGE_SIZE = 10;
let visibleReceiptCount = RECENT_RECEIPTS_LIMIT;
let receiptSortOrder = "newest";
let receiptScope = "current";
let pendingOperationPreview = null;
// Primera semana administrada por este selector. Desde aquí, toda semana
// cerrada sin comprobante permanece pendiente hasta que el chofer la cargue.
const UBER_TRACKING_START_DATE = "2026-09-07";
const ADVANCE_MAX_AMOUNT = 400000;
const ADVANCE_INTEREST_RATE = 0.40;
const ADVANCE_DIFFERENCE_LIMIT = 50000;
const EXPLORA_TRANSFER_ALIAS = "MP.explora";
const EXPLORA_CUIT = "20-40411688-7";
const EXPLORA_ADMIN_UIDS = new Set(["2LziyTTdFcZzSOhK3hLbAKs2U4s2"]);
const ROOT_COLLECTIONS = Object.freeze({
  payments: "billing_records",
  expenses: "gastos",
  uber: "uber_weekly_closures",
  closures: "cierres_semanales",
  debts: "deudas_choferes",
  debtPayments: "deuda_pagos",
  advances: "prestamos_operativos"
});
const ADMIN_REQUIRED_SNAPSHOT_KEYS = new Set([
  "choferes",
  "driver_cashboxes",
  "driver_cashbox_closures",
  ROOT_COLLECTIONS.payments,
  ROOT_COLLECTIONS.expenses,
  ROOT_COLLECTIONS.uber,
  ROOT_COLLECTIONS.closures,
  ROOT_COLLECTIONS.debts,
  ROOT_COLLECTIONS.debtPayments,
  ROOT_COLLECTIONS.advances
]);
const TEAM_REALTIME_BALANCES_COLLECTION = "team_realtime_balances";
const PENDING_OPERATION_STORAGE_PREFIX = "explora_pending_operations_v1";
const PENDING_OPERATION_TTL_MS = 48 * 60 * 60 * 1000;
const pendingOperationFallback = new Map();
const activeSubmissionLocks = new Set();
const submissionPreviewBalances = new Map();

function operationStorageKey(kind, uid) {
  return `${PENDING_OPERATION_STORAGE_PREFIX}:${String(uid || "anonymous")}:${kind}`;
}

function safePendingRegistry(kind, uid) {
  const key = operationStorageKey(kind, uid);
  let registry = pendingOperationFallback.get(key) || {};
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const stored = JSON.parse(raw);
      if (stored && typeof stored === "object" && !Array.isArray(stored)) registry = stored;
    }
  } catch (_) {}

  const now = Date.now();
  const fresh = Object.fromEntries(Object.entries(registry).filter(([, entry]) => (
    entry && typeof entry.operationId === "string" && Number(entry.expiresAtMs || 0) > now
  )));
  pendingOperationFallback.set(key, fresh);
  try { localStorage.setItem(key, JSON.stringify(fresh)); } catch (_) {}
  return fresh;
}

function savePendingRegistry(kind, uid, registry) {
  const key = operationStorageKey(kind, uid);
  pendingOperationFallback.set(key, registry);
  try { localStorage.setItem(key, JSON.stringify(registry)); } catch (_) {}
}

function randomOperationToken() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().replace(/-/g, "");
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  return Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
}

function reservePendingOperation(kind, uid, fingerprint, context) {
  const registry = safePendingRegistry(kind, uid);
  const current = registry[fingerprint];
  if (current?.operationId) return current;
  const createdAtMs = Date.now();
  const entry = {
    operationId: `${kind}_${randomOperationToken()}`,
    createdAtMs,
    expiresAtMs: createdAtMs + PENDING_OPERATION_TTL_MS,
    ...(context ? {context} : {})
  };
  registry[fingerprint] = entry;
  savePendingRegistry(kind, uid, registry);
  return entry;
}

function clearPendingOperation(kind, uid, fingerprint, operationId) {
  const registry = safePendingRegistry(kind, uid);
  if (registry[fingerprint]?.operationId !== operationId) return;
  delete registry[fingerprint];
  savePendingRegistry(kind, uid, registry);
}

function fallbackHash(value) {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}`;
}

async function sha256Hex(input) {
  try {
    if (globalThis.crypto?.subtle) {
      const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
      const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, "0")).join("");
    }
  } catch (_) {}
  const fallbackValue = typeof input === "string"
    ? input
    : Array.from(new Uint8Array(input)).join(",");
  return fallbackHash(fallbackValue);
}

async function buildSubmissionFingerprint(kind, fields) {
  const normalizedFields = Object.fromEntries(Object.entries(fields).map(([key, value]) => [
    key,
    typeof value === "string"
      ? value.trim().normalize("NFKC").replace(/\s+/g, " ").toLocaleLowerCase("es-AR")
      : value
  ]));
  return `sha256_${await sha256Hex(JSON.stringify({ kind, fields:normalizedFields }))}`;
}

function acquireSubmissionLock(kind) {
  if (activeSubmissionLocks.has(kind)) return false;
  activeSubmissionLocks.add(kind);
  captureSubmissionBalance(kind);
  return true;
}

function releaseSubmissionLock(kind) {
  activeSubmissionLocks.delete(kind);
  submissionPreviewBalances.delete(kind);
  scheduleDashboardRender();
}

function captureSubmissionBalance(kind) {
  const balance = settlementModel().balance;
  if (activeSubmissionLocks.has(kind)) submissionPreviewBalances.set(kind, balance);
  return balance;
}

function previewSettlementBalance(kind) {
  // El listener puede recibir el alta mientras el formulario aún está abierto.
  // Conservamos su punto de partida para no volver a sumar la misma operación.
  return submissionPreviewBalances.get(kind) ?? settlementModel().balance;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function firebaseErrorCode(error) {
  return String(error?.code || error?.name || "").toLowerCase();
}

function isTransientFirebaseError(error) {
  const code = firebaseErrorCode(error);
  return [
    "unavailable",
    "deadline-exceeded",
    "aborted",
    "resource-exhausted",
    "internal",
    "unknown",
    "network-request-failed",
    "storage/retry-limit-exceeded",
    "storage/unknown",
    "storage/server-file-wrong-size"
  ].some(value => code.includes(value));
}

async function retryFirebaseOperation(task, attempts = 4) {
  const waits = [0, 650, 1500, 3000];
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (waits[attempt]) await delay(waits[attempt]);
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (!isTransientFirebaseError(error) || attempt >= attempts - 1) throw error;
    }
  }
  throw lastError;
}

async function runTransactionWithRetry(handler, timeoutMs = 45000) {
  // Firestore already retries contention. Do not multiply its attempts by four.
  return runBoundedTransaction(runTransaction, db, handler, timeoutMs);
}

async function confirmCommittedOperation(documentRef, operationId, fingerprint, {attempts = 3} = {}) {
  // Un dato local pendiente no equivale a una confirmación del servidor.
  // Una conexión inestable nunca debe anunciar como guardado un alta sin confirmar.
  const matchesOperation = snapshot => {
    if (!snapshot?.exists?.()) return false;
    if (snapshot.metadata?.hasPendingWrites || snapshot.metadata?.fromCache) return false;
    const data = snapshot.data() || {};
    return data.idempotencyKey === operationId && data.submissionFingerprint === fingerprint;
  };

  // Consulta acotada al servidor, incluso si se perdió la conexión.
  // Nunca genera otro documento: siempre consulta el mismo operationId.
  const waits = [0, 600, 1200].slice(0, attempts);
  for (const waitMs of waits) {
    if (waitMs) await delay(waitMs);
    try {
      const snapshot = await withOperationDeadline(getDocFromServer(documentRef), 2500);
      if (matchesOperation(snapshot)) return true;
    } catch (error) {
      if (["permission-denied", "unauthenticated"].some(code => String(error?.code || "").includes(code))) return false;
    }
  }
  return false;
}

function shouldCheckUncertainWrite(error, attempted) {
  if (!attempted) return false;
  const code = firebaseErrorCode(error);
  return !["permission-denied", "unauthenticated", "invalid-argument", "operation-id-conflict"].some(value => code.includes(value));
}

function receiptSaveError(error, noun) {
  const code = firebaseErrorCode(error);
  if (code.includes("permission-denied") || code.includes("storage/unauthorized")) return `Tu sesión no tiene permiso para guardar este ${noun}. Volvé a iniciar sesión e intentá nuevamente.`;
  if (code.includes("unauthenticated")) return "La sesión venció. Volvé a iniciar sesión.";
  if (code.startsWith("receipt/")) return error.message;
  if (code === "operation-timeout" && error.stage === "upload") return `${error.message} Se conserva la misma operación para evitar duplicados.`;
  return `No pudimos confirmar el ${noun}. Podés volver a tocar Confirmar: se reintentará la misma operación sin duplicarla.`;
}

function assertSameCommittedOperation(snapshot, operationId, fingerprint) {
  if (!snapshot.exists()) return false;
  const data = snapshot.data() || {};
  if (data.idempotencyKey === operationId && data.submissionFingerprint === fingerprint) return true;
  const error = new Error("El identificador de la operación ya está ocupado por otro registro.");
  error.code = "operation-id-conflict";
  throw error;
}

function profileRole(profile = {}, user = auth.currentUser) {
  if (user?.uid && EXPLORA_ADMIN_UIDS.has(user.uid)) return "admin";
  const raw = String(profile.role || profile.rol || profile.tipoUsuario || profile.tipo || "chofer").trim().toLowerCase();
  return ["admin", "administrador", "owner", "superadmin"].includes(raw) ? "admin" : "barber";
}

function moneyNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = String(value ?? "").replace(/\s/g, "");
  if (!text) return 0;
  const cleaned = text.replace(/[^0-9,.-]/g, "");
  if (!cleaned || cleaned === "-" || cleaned === "," || cleaned === ".") return 0;
  const lastComma = cleaned.lastIndexOf(",");
  const lastDot = cleaned.lastIndexOf(".");
  let normalized = cleaned;
  if (lastComma >= 0 && lastDot >= 0) {
    normalized = lastComma > lastDot ? cleaned.replace(/\./g, "").replace(/,/g, ".") : cleaned.replace(/,/g, "");
  } else if (lastDot >= 0) {
    const tail = cleaned.slice(lastDot + 1);
    normalized = tail.length === 3 ? cleaned.replace(/\./g, "") : cleaned;
  } else if (lastComma >= 0) {
    const tail = cleaned.slice(lastComma + 1);
    normalized = tail.length === 3 ? cleaned.replace(/,/g, "") : cleaned.replace(/,/g, ".");
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function recordAmount(item = {}) {
  for (const value of [item.amount, item.monto, item.valor, item.finalPrice, item.totalAmount, item.total, item.importe,
    item.price, item.precio, item.precioFinal, item.montoFinal, item.montoCobrado, item.importeTotal,
    item.finalAmount, item.billingAmount, item.chargedAmount, item.paidAmount, item.fare, item.tarifa,
    item.value, item.totalCobrado, item.facturacion, item.billingTotal]) {
    if (value === null || value === undefined || value === "") continue;
    const parsed = moneyNumber(value);
    if (parsed >= 0) return parsed;
  }
  return 0;
}

function recordTimestampMs(item = {}) {
  const candidates = [item.createdAt, item.completedAt, item.updatedAt, item.expenseDate, item.receiptUploadedAt];
  for (const value of candidates) {
    if (!value) continue;
    if (typeof value.toMillis === "function") return value.toMillis();
    if (typeof value.toDate === "function") return value.toDate().getTime();
    if (value instanceof Date) return value.getTime();
  }
  for (const value of [item.createdAtMs, item.completedAtMs, item.updatedAtMs, item.timestampMs]) {
    const parsed = Number(value || 0);
    if (parsed > 0) return parsed;
  }
  for (const value of [item.fechaISO, item.date, item.fecha]) {
    const parsed = Date.parse(String(value || ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function recordDayKey(item = {}) {
  if (item.dayKey) return String(item.dayKey);
  const ms = recordTimestampMs(item);
  return ms ? localDayKey(new Date(ms)) : "";
}

function recordProofUrl(item = {}) {
  return String(item.proofUrl || item.receiptUrl || item.downloadURL || item.comprobanteUrl || item.notificationPhotoUrl || "");
}

function recordProofPath(item = {}) {
  return String(item.proofPath || item.receiptPath || item.storagePath || item.fullPath || item.comprobantePath || "");
}

function normalizePaymentRecord(id, item = {}) {
  const rawMethod = String(item.method || item.paymentMethod || item.metodoPago || item.financialCategory || "").toLowerCase();
  const method = item.settlementModel === "driver_net_half_v1" ? "driver_collected" : /cash|efectivo/.test(rawMethod) ? "cash" : "digital";
  const originalType = String(item.type || item.operationType || "");
  const sourceModule = String(item.sourceModule || item.category || item.module || "").toLowerCase();
  let adjustmentDirection = String(item.adjustmentDirection || item.settlementDirection || item.paymentDirection || "").toLowerCase();
  if (["driver_pays_explora", "chofer_a_explora", "chofer_a_david"].includes(adjustmentDirection)) adjustmentDirection = "driver_to_explora";
  if (["explora_pays_driver", "explora_a_chofer", "david_a_chofer"].includes(adjustmentDirection)) adjustmentDirection = "explora_to_driver";
  const isLegacyBillingSettlement = item.affectsBillingSettlement === true ||
    originalType.toLowerCase() === "admin_billing_settlement_payment" ||
    (String(item.operationType || item.movementType || "").toLowerCase() === "driver_payment" && /factur|billing/.test(sourceModule));
  if (isLegacyBillingSettlement && !adjustmentDirection) adjustmentDirection = "driver_to_explora";
  let type = originalType;
  // No convertir las compensaciones de gastos: también son internas, pero tienen
  // una lógica propia distinta de un pago de cierre.
  if (adjustmentDirection || isLegacyBillingSettlement) type = "settlement_adjustment";
  return {
    ...item,
    id,
    amount: recordAmount(item),
    method,
    type,
    adjustmentDirection,
    service: item.service || item.serviceDescription || item.categoryLabel || (method === "driver_collected" ? "Servicio cobrado por el chofer" : method === "cash" ? "Cobro en efectivo" : "Cobro digital"),
    detail: item.detail || item.notes || item.detalle || item.descripcion || "Servicio registrado",
    proofUrl: recordProofUrl(item),
    proofPath: recordProofPath(item),
    dayKey: recordDayKey(item),
    operatorUid: item.operatorUid || item.driverUid || item.choferUid || item.uid || "",
    operatorName: item.operatorName || item.driverName || item.choferNombre || item.nombreChofer || ""
  };
}

function normalizeExpenseRecord(id, item = {}) {
  return {
    ...item,
    id,
    amount: recordAmount(item),
    detail: item.detail || item.notes || item.detalle || item.descripcion || item.expenseType || item.tipo || "Gasto",
    proofUrl: recordProofUrl(item),
    proofPath: recordProofPath(item),
    dayKey: recordDayKey(item),
    operatorUid: item.operatorUid || item.driverUid || item.choferUid || item.uid || item.ownerUid || "",
    operatorName: item.operatorName || item.driverName || item.choferNombre || ""
  };
}

function normalizeUberRecord(id, item = {}) {
  const dayKey = recordDayKey(item);
  const weekCloseDate = item.weekCloseDate || (item.weekDisplayEndMs ? localDayKey(new Date(Number(item.weekDisplayEndMs))) : dayKey);
  const grossAmount = recordAmount({ amount: item.grossAmount ?? item.totalAmount ?? item.amount ?? item.monto });
  const hasSplitAmounts = Object.prototype.hasOwnProperty.call(item, "cashAmount")
    || Object.prototype.hasOwnProperty.call(item, "uberCashAmount")
    || Object.prototype.hasOwnProperty.call(item, "transferAmount")
    || Object.prototype.hasOwnProperty.call(item, "uberTransferAmount");
  const cashAmount = hasSplitAmounts
    ? Math.max(0, Number(item.cashAmount ?? item.uberCashAmount ?? 0))
    : grossAmount;
  const transferAmount = hasSplitAmounts
    ? Math.max(0, Number(item.transferAmount ?? item.uberTransferAmount ?? item.digitalAmount ?? 0))
    : 0;
  return {
    ...item,
    id,
    amount: grossAmount,
    cashAmount,
    uberCashAmount: cashAmount,
    transferAmount,
    uberTransferAmount: transferAmount,
    weekKey: item.weekKey || item.weekId || id,
    weekLabel: item.weekLabel || item.weekId || id,
    weekStartDate: item.weekStartDate || (item.weekStartMs ? localDayKey(new Date(Number(item.weekStartMs))) : ""),
    weekCloseDate,
    proofUrl: recordProofUrl(item),
    proofPath: recordProofPath(item),
    dayKey,
    operatorUid: item.operatorUid || item.driverUid || item.choferUid || item.uid || "",
    operatorName: item.operatorName || item.driverName || item.choferNombre || ""
  };
}

function uberGrossRevenueOf(item = {}) {
  return Math.max(0, Number(item.grossAmount ?? item.totalAmount ?? item.amount ?? item.monto ?? 0));
}

function uberHasSplitAmounts(item = {}) {
  return Object.prototype.hasOwnProperty.call(item, "cashAmount")
    || Object.prototype.hasOwnProperty.call(item, "uberCashAmount")
    || Object.prototype.hasOwnProperty.call(item, "transferAmount")
    || Object.prototype.hasOwnProperty.call(item, "uberTransferAmount");
}

function uberCashRevenueOf(item = {}) {
  return uberHasSplitAmounts(item)
    ? Math.max(0, Number(item.cashAmount ?? item.uberCashAmount ?? 0))
    : uberGrossRevenueOf(item);
}

function uberTransferRevenueOf(item = {}) {
  return uberHasSplitAmounts(item)
    ? Math.max(0, Number(item.transferAmount ?? item.uberTransferAmount ?? item.digitalAmount ?? 0))
    : 0;
}

function uberSettlementDelta(cashAmount = 0, transferAmount = 0) {
  return (Math.max(0, Number(cashAmount || 0)) * 0.55)
    - (Math.max(0, Number(transferAmount || 0)) * 0.50);
}

function uberUsesGrossCashRule(item = {}) {
  return item.settlementRuleVersion === "uber_gross_cash_cashbox_5_v1";
}
function uberGrossPrincipalDelta(records = []) {
  const legacy = records.filter(uberUsesGrossCashRule).reduce((sum, item) => sum + uberCashRevenueOf(item) * 0.50, 0);
  const fleetRounding = records.filter(item => item.settlementRuleVersion === "uber_admin_fleet_split_10_v1").reduce((sum,item)=>sum+ExploraUberWeeklyPolicy.roundingAdjustment(item),0);
  return legacy + fleetRounding;
}
function roundBalanceForFleet(balance, records = [], cutoffMs = 0) {
  return records.some(item => item.settlementRuleVersion === "uber_admin_fleet_split_10_v1" && !movementIsDeleted(item) && recordTimestampMs(item) > cutoffMs && uberImpactsSettlement(item))
    ? ExploraUberWeeklyPolicy.roundMoney(balance) : balance;
}
function uberDriverSubmissionDelta(grossAmount = 0, item = {settlementRuleVersion:"uber_gross_cash_cashbox_5_v1"}) {
  if (item.settlementRuleVersion === "net_wallets_cashbox_10_v1") return Number(grossAmount || 0) * 0.60;
  return Math.max(0, Number(grossAmount || 0)) * (uberUsesGrossCashRule(item) ? 1.05 : 0.55);
}

function uberImpactsSettlement(item = {}) {
  const workflow = String(item.settlementWorkflowVersion || item.workflowVersion || "").toLowerCase();
  const status = String(item.reviewStatus || item.status || "").toLowerCase();
  if (workflow === "v86_admin_fleet_weekly" || item.settlementRuleVersion === "uber_admin_fleet_split_10_v1") return !item.isSimulated && !item.createdBySimulation && item.verificationMode !== "simulation" && ExploraUberWeeklyPolicy.confirmed(item);
  if (workflow === "v85_verified_direct") return item.verifiedAutomatically === true && status === "completed";
  if (workflow === "v84_driver_submission_admin_review") {
    return item.adminConfirmed === true && /approved|confirmed|completed/.test(status);
  }
  if (workflow === "v82_admin_driver_confirmation") {
    return item.driverConfirmed === true && /approved|confirmed|completed/.test(status);
  }
  return !/reject|rechaz|cancel|anulad/.test(status);
}

function normalizeDebtRecord(id, item = {}) {
  const remaining = Number(item.remainingAmount ?? item.saldoPendiente ?? item.amount ?? item.totalAmount ?? 0);
  const status = String(item.status || item.debtStatus || item.estado || "active").toLowerCase();
  return {
    ...item,
    id,
    amount: /paid|pagad|closed|cerrad|cancel/.test(status) ? 0 : Math.max(0, Number.isFinite(remaining) ? remaining : 0),
    detail: item.detail || item.reason || item.notes || item.descripcion || "Deuda",
    proofUrl: recordProofUrl(item),
    proofPath: recordProofPath(item),
    dayKey: recordDayKey(item),
    operatorUid: item.operatorUid || item.driverUid || item.choferUid || item.uid || ""
  };
}

function normalizeDebtPaymentRecord(id, item = {}) {
  const rawMethod = String(item.paymentMethod || item.method || item.paymentChannel || "").toLowerCase();
  const usesExpenses = item.expenseOffset === true || item.usedExpenseBalance === true ||
    rawMethod === "expense_offset" || /expense.*offset|gasto.*deuda|deuda.*gasto/.test(rawMethod) ||
    String(item.type || item.operationType || "").toLowerCase() === "debt_expense_offset";
  return {
    ...item,
    id,
    amount: recordAmount(item),
    expenseOffset: usesExpenses,
    dayKey: recordDayKey(item),
    operatorUid: item.operatorUid || item.driverUid || item.choferUid || item.uid || item.ownerUid || ""
  };
}

function normalizeClosureRecord(id, item = {}) {
  let direction = String(item.direction || item.paymentDirection || "");
  if (["driver_to_explora", "chofer_a_david", "chofer_a_explora"].includes(direction)) direction = "driver_pays_explora";
  if (["explora_to_driver", "david_a_chofer", "explora_a_chofer"].includes(direction)) direction = "explora_pays_driver";
  if (!direction) {
    if (Number(item.amountDueFromDriver || item.amountFromDriver || 0) > 0) direction = "driver_pays_explora";
    else if (Number(item.amountDueToDriver || item.amountToDriver || 0) > 0) direction = "explora_pays_driver";
  }
  const settlementAmount = Number(item.settlementAmount ?? item.requestedAmount ?? item.amountDueFromDriver ?? item.amountFromDriver ?? item.amountDueToDriver ?? item.amountToDriver ?? 0) || 0;
  const paidAmountTotal = Number(item.paidAmountTotal ?? item.amountPaid ?? item.billingSettlementPaymentTotal ?? 0) || 0;
  return {
    ...item,
    id,
    direction,
    settlementAmount,
    requestedAmount: Number(item.requestedAmount ?? settlementAmount) || settlementAmount,
    paidAmountTotal,
    remainingAmount: Number(item.remainingAmount ?? Math.max(0, settlementAmount - paidAmountTotal)) || 0,
    // Presentation only: legacy closed documents did not persist payment totals.
    // Keep the existing financial fallback, but do not mistake it for an unpaid close.
    _receiptCycleBalanceKnown: item._receiptCycleBalanceKnown ?? [item.remainingAmount, item.paidAmountTotal, item.amountPaid, item.billingSettlementPaymentTotal].some(value => value != null),
    operatorUid: item.operatorUid || item.driverUid || item.choferUid || item.uid || "",
    operatorName: item.operatorName || item.driverName || item.choferNombre || item.nombreChofer || "",
    proofUrl: recordProofUrl(item),
    proofPath: recordProofPath(item),
    dayKey: recordDayKey(item),
    requestedAt: item.requestedAt || item.createdAt || null
  };
}

function normalizeAdvanceRecord(id, item = {}) {
  return {
    ...item,
    id,
    type: item.type || item.loanType || "",
    remainingAmount: Number(item.remainingAmount ?? item.balance ?? item.saldoPendiente ?? item.totalDebt ?? 0) || 0,
    totalDebt: Number(item.totalDebt ?? item.totalAmount ?? item.originalAmount ?? item.amount ?? 0) || 0
  };
}

function currentWeeklyPeriodId(reference = new Date()) {
  const date = new Date(reference);
  date.setHours(12, 0, 0, 0);
  const daysSinceSaturday = (date.getDay() - 6 + 7) % 7;
  date.setDate(date.getDate() - daysSinceSaturday);
  return localDayKey(date);
}

function currentDriverUid() {
  return auth.currentUser?.uid || "";
}

function currentDriverName() {
  return currentProfile?.displayName || currentProfile?.nombre || currentProfile?.nombreCompleto || currentProfile?.username || auth.currentUser?.displayName || "Chofer";
}

function formatCuit(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length === 11 ? `${digits.slice(0,2)}-${digits.slice(2,10)}-${digits.slice(10)}` : String(value || "").trim() || "No informado";
}

function formatCuitInput(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 10) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
}

function ownedQuery(collectionName, uid = currentDriverUid()) {
  const fields = collectionName === ROOT_COLLECTIONS.uber ? ["driverUid"] : OWNERSHIP_FIELDS;
  return query(collection(db, collectionName), or(...fields.map(field => where(field, "==", uid))));
}

function createDashboardLoad(keys) {
  const ready = new Set(), cached = new Set(), errors = new Set(), pendingWrites = new Set();
  let resolve;
  const settled = new Promise(done => { resolve = done; });
  return {
    ready, cached, errors, pendingWrites, settled,
    complete: () => keys.every(key => ready.has(key)) && !errors.size,
    update(key, fromCache, error = false, hasPendingWrites = false) {
      if (error) { errors.add(key); resolve(); return; }
      errors.delete(key);
      if (hasPendingWrites) pendingWrites.add(key);
      else pendingWrites.delete(key);
      if (fromCache) cached.add(key);
      else { cached.delete(key); ready.add(key); }
      if (keys.every(item => ready.has(item))) resolve();
    }
  };
}

function scheduleDashboardRender(job = render) {
  dashboardRenderJobs.add(job);
  if (dashboardRenderFrame !== null) return;
  dashboardRenderFrame = window.requestAnimationFrame(() => {
    dashboardRenderFrame = null;
    flushDashboardRender();
  });
}

function flushDashboardRender() {
  if (dashboardRenderFrame !== null) window.cancelAnimationFrame(dashboardRenderFrame);
  dashboardRenderFrame = null;
  const jobs = [...dashboardRenderJobs];
  dashboardRenderJobs.clear();
  for (const update of jobs) update();
}

function cancelDashboardRender() {
  if (dashboardRenderFrame !== null) window.cancelAnimationFrame(dashboardRenderFrame);
  dashboardRenderFrame = null;
  dashboardRenderJobs.clear();
}

// Firestore avisa cuando todos los listeners afectados procesaron el cambio.
// Dibujamos saldo e historial juntos, sin esperar otro frame ni consultar otra vez.
onSnapshotsInSync(db, flushDashboardRender);

function resumeDashboard() {
  if (document.hidden || !auth.currentUser) return;
  scheduleDashboardRender(isAdminProfile() ? renderAdminDashboardUpdates : render);
  scheduleDashboardRender(renderTeamRealtimeList);
  flushDashboardRender();
}
document.addEventListener("visibilitychange", resumeDashboard);
window.addEventListener("pageshow", event => {
  if (event.persisted && auth.currentUser) finishSplash("app");
  else if (!document.hidden) ensureShellVisible();
  resumeDashboard();
});
window.addEventListener("online", resumeDashboard);
window.addEventListener("offline", resumeDashboard);

function renderDriverLoadState() {
  const ready = dashboardLoad?.complete() === true;
  const failed = Boolean(dashboardLoad?.errors.size);
  const syncing = !ready || Boolean(dashboardLoad?.cached.size);
  const pending = Boolean(dashboardLoad?.pendingWrites.size);
  const offline = navigator.onLine === false;
  $("syncStatus").textContent = failed ? "No se pudo sincronizar · recargá" : offline ? "Sin conexión" : pending ? "Guardando…" : syncing ? "Sincronizando…" : "En tiempo real";
  $("syncStatus").className = failed ? "sync bad" : syncing || pending || offline ? "sync" : "sync ok";
  $("driverBalanceCard").setAttribute("aria-busy", String(!ready));
  document.querySelectorAll("#driverQuickActions button").forEach(button => { button.disabled = !ready; });
  if (!ready) {
    $("settlementDirection").textContent = failed ? "Revisá la conexión" : "Consultando tu saldo";
    $("settlementTotal").textContent = "—";
    $("settlementTotal").removeAttribute("aria-label");
    delete $("settlementTotal").dataset.moneyCurrent;
    $("driverBalanceBadge").textContent = failed ? "Reintentar" : "Actualizando";
    $("receiptCount").textContent = "";
    $("receiptList").innerHTML = `<div class="empty">${failed ? "No pudimos cargar los movimientos. Recargá para volver a intentar." : "Consultando tus movimientos…"}</div>`;
    $("recentActivities").innerHTML = $("receiptList").innerHTML;
    $("receiptsToggle").classList.add("hidden");
  }
  return ready;
}

function subscribeOwnedRecords(user, { collectionName, normalizer, assign, afterRender }) {
  const load = dashboardLoad;
  const records = new Map();
  let active = true, received = false;
  const valid = () => active && dashboardLoad === load && auth.currentUser?.uid === user.uid;
  const stop = onSnapshot(ownedQuery(collectionName, user.uid), { includeMetadataChanges:true }, snap => {
    if (!valid()) return;
    const changes = snap.docChanges();
    const changed = !received || changes.length > 0;
    const wasReady = load.complete();
    if (changed) {
      if (!received) {
        for (const row of snap.docs) records.set(row.id, normalizer(row.id, row.data()));
      } else {
        for (const change of changes) {
          if (change.type === "removed") records.delete(change.doc.id);
          else records.set(change.doc.id, normalizer(change.doc.id, change.doc.data()));
        }
      }
      assign([...records.values()].sort((a,b) => recordTimestampMs(b)-recordTimestampMs(a)));
    }
    received = true;
    load.update(collectionName, snap.metadata.fromCache, false, snap.metadata.hasPendingWrites);
    if (changed || wasReady !== load.complete()) scheduleDashboardRender();
    else scheduleDashboardRender(renderDriverLoadState);
    if (changed && afterRender) scheduleDashboardRender(afterRender);
  }, err => {
    if (!valid()) return;
    console.error(`Firestore ${collectionName} snapshot error:`, err);
    load.update(collectionName, false, true);
    scheduleDashboardRender();
  });
  return () => { active = false; stop(); };
}

function startSplash(message = "Ingresando…") {
  $("splashMessage").textContent = message;
  // Mostrar una carga mínima: ocultar login y app a la vez sin splash
  // dejaba la PWA en blanco en iPhone al reabrir rápido.
  const splash = $("splashScreen");
  splash?.classList.remove("hidden");
  splash?.removeAttribute("hidden");
  splash?.setAttribute("aria-hidden", "false");
  $("loginScreen")?.classList.add("hidden");
  $("app")?.classList.add("hidden");
  scheduleShellWatchdog();
}

function finishSplash(targetId) {
  clearShellWatchdog();
  $("loginScreen")?.classList.toggle("hidden", targetId !== "loginScreen");
  $("app")?.classList.toggle("hidden", targetId !== "app");
  const splash = $("splashScreen");
  splash?.classList.add("hidden");
  splash?.setAttribute("hidden", "");
  splash?.setAttribute("aria-hidden", "true");
}

let shellWatchdog = null;
function clearShellWatchdog() {
  if (shellWatchdog) { clearTimeout(shellWatchdog); shellWatchdog = null; }
}
function scheduleShellWatchdog() {
  clearShellWatchdog();
  shellWatchdog = setTimeout(() => {
    shellWatchdog = null;
    ensureShellVisible();
  }, AUTH_READY_TIMEOUT_MS + 1500);
}
function ensureShellVisible() {
  const loginHidden = $("loginScreen")?.classList.contains("hidden") !== false;
  const appHidden = $("app")?.classList.contains("hidden") !== false;
  if (!loginHidden || !appHidden) return;
  if (auth.currentUser) finishSplash("app");
  else finishSplash("loginScreen");
}

if (document.documentElement.dataset.exploraLoginVisible !== "true") startSplash("Abriendo Explora…");

if ("serviceWorker" in navigator) {
  const registerWorker = () => {
    navigator.serviceWorker.register(workerURL)
      .catch(err => console.warn("No se pudo registrar el acceso directo:", err));
  };
  if (document.readyState === "complete") registerWorker();
  else window.addEventListener("load", registerWorker, {once:true});
}

const moneyFormatter = new Intl.NumberFormat("es-AR", {
  style: "currency", currency: "ARS", maximumFractionDigits: 0
});
const money = value => moneyFormatter.format(value || 0);
const signedMoney = value => {
  const numericValue = Number(value || 0);
  if (Math.abs(numericValue) < 0.5) return money(0);
  return `${numericValue > 0 ? "+" : "−"} ${money(Math.abs(numericValue))}`;
};
const moneyInputFormatter = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });

function moneyForElement(element, value) {
  return element?.dataset.moneyFormat === "signed" ? signedMoney(value) : money(value);
}

function setMoney(elementOrId, targetValue) {
  const element = typeof elementOrId === "string" ? $(elementOrId) : elementOrId;
  if (!element) return;
  const target = Number(targetValue || 0);
  const formatted = moneyForElement(element, target);
  // Siempre el importe exacto: sin interpolación ni lecturas que fuerzan layout.
  element.textContent = formatted;
  element.dataset.moneyCurrent = String(target);
  element.setAttribute("aria-label", formatted);
}

function moneyInputDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function parseMoneyInput(value) {
  const digits = moneyInputDigits(value);
  return digits ? Number(digits) : 0;
}

function formattedMoneyInput(value) {
  const amount = typeof value === "number" ? Math.round(value) : parseMoneyInput(value);
  return amount > 0 ? moneyInputFormatter.format(amount) : "";
}

function setMoneyInput(inputOrId, value) {
  const input = typeof inputOrId === "string" ? $(inputOrId) : inputOrId;
  if (input) input.value = formattedMoneyInput(value);
}

document.querySelectorAll("[data-money-input]").forEach(input => {
  input.addEventListener("input", () => {
    const digits = moneyInputDigits(input.value);
    input.value = digits ? moneyInputFormatter.format(Number(digits)) : "";
  });
});

function localDayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,"0");
  const day = String(d.getDate()).padStart(2,"0");
  return `${y}-${m}-${day}`;
}

async function loginEmailCandidates(usernameOrEmail) {
  const candidates = directLoginEmails(usernameOrEmail);
  if (usernameOrEmail.includes("@")) return candidates;
  const username = safeUsername(usernameOrEmail.trim().toLowerCase());
  if (username) {
    try {
      const aliasSnap = await getDoc(doc(db, "login_aliases", username));
      if (aliasSnap.exists()) {
        const data = aliasSnap.data() || {};
        const aliasEmail = String(data.authEmail || data.email || data.correo || data.firebaseEmail || "").trim().toLowerCase();
        if (aliasEmail.includes("@")) candidates.push(aliasEmail);
      }
    } catch (err) {
      console.warn("No se pudo consultar login_aliases; se intenta el acceso histórico.", err?.code || err);
    }
  }

  return [...new Set(candidates)];
}

async function waitForAuthReady() {
  let timer;
  try {
    await Promise.race([authReady, new Promise(resolve => { timer = setTimeout(resolve, AUTH_READY_TIMEOUT_MS); })]);
  } finally { clearTimeout(timer); }
}

function fallbackProfile(user) {
  const username = user.email?.split("@")[0] || "explora";
  return { username, displayName: user.displayName || username, role: EXPLORA_ADMIN_UIDS.has(user.uid) ? "admin" : "barber", active: true, uid:user.uid };
}
function isSettlementAdjustment(item) {
  return item.type === "settlement_adjustment";
}
function isReimbursementCompensation(item) {
  // El tipo anterior se conserva para interpretar correctamente cualquier
  // comprobante que ya se haya generado antes de esta corrección.
  return item.type === "reimbursement_compensation" || item.type === "debt_compensation";
}
function isAdminDebt(item) {
  return item.type === "admin_debt";
}
function isExpenseReceipt(item) {
  return item.type === "expense_receipt";
}
function isUberReceipt(item) {
  return item.type === "uber_receipt";
}
function isCashboxReceipt(item) {
  return item.type === "cashbox_receipt";
}
function isCashAdvance(item) {
  return item.type === "cash_advance";
}
function movementIsDeleted(item = {}) {
  const status = String(item.status || item.estado || item.state || item.deletionStatus || "").toLowerCase();
  return item.deleted === true || item.isDeleted === true || item.eliminado === true || /deleted|eliminado|borrado|anulado/.test(status);
}
function cashboxIsExcluded(item = {}) {
  return item.excludeFromCashbox === true || item.cashboxExcluded === true || item.cajaChicaEliminada === true || item.ignoreCashbox === true || item.noCashbox === true;
}
function digitalCashboxAmount(records = []) {
  return records
    .filter(item => !movementIsDeleted(item) && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .filter(item => item.method === "digital" && !cashboxIsExcluded(item))
    .filter(item => ["gross_cash_digital_cashbox_5_v1", "net_wallets_cashbox_10_v1"].includes(item.settlementRuleVersion))
    .reduce((sum, item) => sum + Number(item.amount || 0) * (item.settlementRuleVersion === "net_wallets_cashbox_10_v1" ? 0.10 : 0.05), 0);
}
function newCashboxSupplement(records = [], uber = []) {
  const cash = records.filter(item => item.settlementRuleVersion === "net_wallets_cashbox_10_v1" && item.method === "cash" && !movementIsDeleted(item) && !cashboxIsExcluded(item) && !isSettlementAdjustment(item) && !isReimbursementCompensation(item)).reduce((sum,item)=>sum+Number(item.amount||0),0);
  const uberCash = uber.filter(item => item.settlementRuleVersion === "net_wallets_cashbox_10_v1" && !movementIsDeleted(item) && uberImpactsSettlement(item)).reduce((sum,item)=>sum+uberCashRevenueOf(item),0);
  const fleetCashbox = uber.filter(item => item.settlementRuleVersion === "uber_admin_fleet_split_10_v1" && !movementIsDeleted(item) && uberImpactsSettlement(item)).reduce((sum,item)=>sum+ExploraUberWeeklyPolicy.supplementalCashbox(item),0);
  return (cash + uberCash) * 0.05 + fleetCashbox;
}

function grossFlowPrincipalDelta(records = []) {
  // Legacy calculators already include 50% of each payment. New receipts add
  // the other 50% with the same sign; cashbox is counted separately, exactly once.
  return records
    .filter(item => !movementIsDeleted(item) && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .filter(item => item.settlementRuleVersion === "gross_cash_digital_cashbox_5_v1" && ["cash", "digital"].includes(item.method))
    .reduce((sum, item) => sum + Number(item.amount || 0) * (item.method === "cash" ? 0.50 : -0.50), 0);
}
function revenueTotalFor(method) {
  return openBillingPayments()
    .filter(p => !movementIsDeleted(p) && p.method === method && !isSettlementAdjustment(p) && !isReimbursementCompensation(p))
    .reduce((a,p)=>a+Number(p.amount||0),0);
}
function adjustmentTotal(direction) {
  return openBillingPayments()
    .filter(p => !movementIsDeleted(p) && isSettlementAdjustment(p) && p.adjustmentDirection === direction)
    .reduce((total, item) => {
      const amount = Number(item.amount || 0);
      const paidToAdvance = direction === "driver_to_explora"
        ? Number(item.advanceRepaymentAmount || 0)
        : 0;
      return total + Math.max(0, amount - paidToAdvance) + Number(item.periodDebtSettlementAmount || 0) * (direction === "driver_to_explora" ? -1 : 1);
    }, 0);
}
function expensesTotal() {
  return openExpenses().reduce((a,e)=>a+Number(e.amount||0),0);
}

// Gastos que participan de "Quién paga a quién".
// Se toman con la misma base de Facturación (no con el cierre independiente de Gastos),
// para que cerrar el módulo Gastos no borre el 50% que ya impactó en la liquidación.
function billingExpensesTotal() {
  const baseline = billingMigrationBaselineMs();
  return expenses
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > baseline)
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);
}

// IMPORTANTE · migración del 26/08/2026:
// Los gastos anteriores al cambio de "50% automático" NO pueden aplicarse de golpe
// a Facturación, porque algunos ya habían sido utilizados manualmente como reintegro.
// Las versiones v68+ dejan una fotografía del saldo en el propio gasto; además desde
// esta corrección guardamos marcadores explícitos. Así distinguimos con seguridad los
// gastos nuevos de los históricos sin depender de una hora fija de despliegue.
function expenseUsesAutomaticBilling50(item = {}) {
  if (item.receiptFlowVersion === "gross_expense_policy_v3") return true;
  if (item.autoApplyToBilling === true || item.gastoAuto50 === true) return true;
  if (String(item.billingImpactMode || "").toLowerCase() === "auto_50") return true;
  const hasAuto50Snapshot = Object.prototype.hasOwnProperty.call(item, "telegramSettlementBeforeBalance") ||
    Object.prototype.hasOwnProperty.call(item, "telegramSettlementAfterBalance") ||
    Object.prototype.hasOwnProperty.call(item, "telegramExpenseRecognizedAmount");
  return hasAuto50Snapshot;
}

function expenseRefundRate(item = {}) {
  return item.receiptFlowVersion === "gross_expense_policy_v3" ? ExploraExpensePolicy.refundRate(item) : 0.5;
}
function expenseNetDriverRate(item = {}) {
  if (item.settlementRuleVersion === "net_wallets_cashbox_10_v1") return ExploraPeriodPolicy.expenseRate(item, ExploraExpensePolicy.find(item.expenseType));
  if (item.receiptFlowVersion === "gross_expense_policy_v3") return 1 - expenseRefundRate(item);
  return item.receiptFlowVersion === "gross_expense_driver_debit_50_v2" ? 0.5 : -0.5;
}

function automaticExpenseBillingImpactTotal(sourceExpenses = expenses, baseline = billingMigrationBaselineMs()) {
  return sourceExpenses
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > baseline)
    .filter(expenseUsesAutomaticBilling50)
    .reduce((sum, item) => sum - Number(item.amount || 0) * expenseNetDriverRate(item), 0);
}
function isAdminSettlementDebt(item = {}) {
  const type = String(item.type || item.debtType || "").toLowerCase();
  const role = String(item.createdByRole || item.registeredByRole || "").toLowerCase();
  const source = String(item.sourceModule || item.registrationOrigin || item.origin || "").toLowerCase();
  if (/uber_weekly/.test(source) || type === "uber_weekly") return false;
  return type === "admin_debt" || role === "admin" || role === "administrador" || source === "admin_debt_menu";
}

// Desde esta versión, las deudas nuevas cargadas por Admin requieren confirmación
// explícita del chofer antes de impactar en "Quién paga a quién". Las deudas
// históricas no llevan este marcador y conservan exactamente su comportamiento.
function debtRequiresDriverConfirmation(item = {}) {
  return isAdminSettlementDebt(item) && item.driverConfirmationRequired === true;
}

function debtImpactsSettlement(item = {}) {
  return isAdminSettlementDebt(item)
    && (!debtRequiresDriverConfirmation(item) || item.acknowledgedByDriver === true);
}

function pendingDriverDebtConfirmations() {
  if (isAdminProfile()) return [];
  return debts
    .filter(item => !movementIsDeleted(item))
    .filter(item => Number(item.amount || 0) > 0.5)
    .filter(item => debtRequiresDriverConfirmation(item) && item.acknowledgedByDriver !== true)
    .sort((a, b) => recordTimestampMs(a) - recordTimestampMs(b));
}

function debtsTotal() {
  return debts
    .filter(item => !movementIsDeleted(item) && debtImpactsSettlement(item))
    .reduce((a,item)=>a+Number(item.amount||0),0);
}
function advanceRemaining(item) {
  const status = String(item.status || item.approvalStatus || "active").toLowerCase();
  if (/pending|solicit|reject|rechaz|cancel/.test(status)) return 0;
  return Math.max(0, Number(item.remainingAmount ?? item.totalDebt ?? 0) || 0);
}
function advancesOutstandingTotal() {
  return advances.reduce((total, item) => total + advanceRemaining(item), 0);
}
function advanceRepaymentAppliedTotal() {
  return payments
    .filter(item => item.method === "digital" && !isSettlementAdjustment(item))
    .reduce((total, item) => total + Number(item.advanceRepaymentAmount || 0), 0);
}
function planAdvanceRepayment(availableAmount, sourceAdvances = advances) {
  let available = Math.max(0, Number(availableAmount || 0));
  const allocations = [];
  const activeAdvances = [...sourceAdvances]
    .filter(item => advanceRemaining(item) > 0.5)
    .sort((a, b) => {
      const aMs = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
      const bMs = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
      return aMs - bMs;
    });

  for (const advance of activeAdvances) {
    if (available <= 0.5) break;
    const before = advanceRemaining(advance);
    const applied = Math.min(before, available);
    const after = Math.max(0, before - applied);
    allocations.push({
      id: advance.id,
      applied,
      remainingAmount: after,
      repaidAmount: Math.max(0, Number(advance.totalDebt || 0) - after),
      status: after <= 0.5 ? "paid" : "active"
    });
    available -= applied;
  }

  return {
    allocations,
    totalApplied: allocations.reduce((total, item) => total + item.applied, 0)
  };
}
function reimbursementCompensationTotal() {
  const cutoff = lastExpensesClosureMs();

  // Compatibilidad completa con Santander Main:
  // 1) los ajustes históricos de deuda con Gastos viven en `deuda_pagos`;
  // 2) las compensaciones creadas por esta interfaz viven en `billing_records`.
  // Ambos reducen el reintegro bruto del 50% de gastos del período abierto.
  const legacyDebtOffsets = debtPayments
    .filter(item => {
      const linkedPeriodStart = Number(item.expensePeriodStartMs || item.gastosPeriodStartMs || 0);
      return linkedPeriodStart > 0 ? linkedPeriodStart === cutoff : recordTimestampMs(item) > cutoff;
    })
    .filter(item => item.expenseOffset === true)
    .reduce((sum, item) => sum + Math.max(0, Number(item.amount || 0)), 0);

  const newCompensations = payments
    .filter(item => recordTimestampMs(item) > cutoff)
    .filter(isReimbursementCompensation)
    .reduce((sum, item) => sum + Math.max(0, Number(item.amount || 0)), 0);

  return legacyDebtOffsets + newCompensations;
}

// Impacto histórico sobre Facturación. A diferencia del saldo disponible del módulo
// Gastos, este efecto debe sobrevivir a un cierre de Gastos y permanecer hasta el
// próximo cierre/base de Facturación.
function billingExpenseCompensationImpactTotal() {
  const baseline = billingMigrationBaselineMs();
  const legacyDebtOffsets = debtPayments
    .filter(item => recordTimestampMs(item) > baseline)
    .filter(item => item.expenseOffset === true)
    .reduce((sum, item) => sum + Math.max(0, Number(item.amount || 0)), 0);

  const paymentCompensations = payments
    .filter(item => recordTimestampMs(item) > baseline)
    .filter(isReimbursementCompensation)
    .reduce((sum, item) => sum + Math.max(0, Number(item.amount || 0)), 0);

  return legacyDebtOffsets + paymentCompensations;
}

function latestReimbursementSettlementAnchor(sourcePayments = payments, baseline = billingMigrationBaselineMs()) {
  const anchors = sourcePayments
    .filter(item => !movementIsDeleted(item))
    .filter(isReimbursementCompensation)
    .map(item => ({
      item,
      timestamp: recordTimestampMs(item),
      settlementAfter: Number(item.settlementAfter)
    }))
    .filter(entry => entry.timestamp > baseline && Number.isFinite(entry.settlementAfter))
    .sort((a, b) => b.timestamp - a.timestamp);

  if (!anchors.length) return null;
  const latest = anchors[0];
  return {
    item: latest.item,
    timestamp: latest.timestamp,
    balance: Math.abs(latest.settlementAfter) > 0.5 ? latest.settlementAfter : 0,
    amount: Math.max(0, Number(latest.item.amount || latest.item.monto || 0))
  };
}

function settlementMovementDeltaSince(cutoffMs, sourcePayments = payments, sourceUber = uberClosures, sourceExpenses = expenses) {
  const scopedPayments = sourcePayments
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > cutoffMs);

  const cashRevenue = scopedPayments
    .filter(item => item.method === "cash" && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const cashboxEligibleCash = scopedPayments
    .filter(item => item.method === "cash" && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .filter(item => !cashboxIsExcluded(item))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const digitalRevenue = scopedPayments
    .filter(item => item.method === "digital" && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const driverPaid = scopedPayments
    .filter(item => isSettlementAdjustment(item) && item.adjustmentDirection === "driver_to_explora")
    .reduce((sum, item) => sum + (Math.max(0, Number(item.amount || 0) - Number(item.advanceRepaymentAmount || 0)) - Number(item.periodDebtSettlementAmount || 0)), 0);

  const exploraPaid = scopedPayments
    .filter(item => isSettlementAdjustment(item) && item.adjustmentDirection === "explora_to_driver")
    .reduce((sum, item) => sum + Number(item.amount || 0) + Number(item.periodDebtSettlementAmount || 0), 0);

  const scopedUber = sourceUber
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > cutoffMs)
    .filter(uberImpactsSettlement);
  const uberPrincipalExtra = uberGrossPrincipalDelta(scopedUber);
  const uberCashRevenue = scopedUber.reduce((sum, item) => sum + uberCashRevenueOf(item), 0);
  const uberTransferRevenue = scopedUber.reduce((sum, item) => sum + uberTransferRevenueOf(item), 0);
  const uberRevenue = uberCashRevenue + uberTransferRevenue;

  const cashBox = (cashboxEligibleCash + uberCashRevenue) * 0.05 + digitalCashboxAmount(scopedPayments) + newCashboxSupplement(scopedPayments, scopedUber);
  const automaticExpenseImpact = automaticExpenseBillingImpactTotal(sourceExpenses, cutoffMs);
  const delta = (cashRevenue * 0.50) + (uberCashRevenue * 0.50 + uberPrincipalExtra) + cashBox
    - (digitalRevenue * 0.50) - (uberTransferRevenue * 0.50)
    - automaticExpenseImpact - driverPaid + exploraPaid + grossFlowPrincipalDelta(scopedPayments);

  return {
    cashRevenue, digitalRevenue, uberRevenue, uberCashRevenue, uberTransferRevenue, cashBox, automaticExpenseImpact,
    driverPaid, exploraPaid, delta:roundBalanceForFleet(delta, scopedUber, cutoffMs)
  };
}

function uberTodayItems() {
  const today = localDayKey();
  return uberClosures.filter(item => item.dayKey === today);
}
function uberTodayTotal() {
  return uberTodayItems().reduce((a,item)=>a+Number(item.amount||0),0);
}
function isoWeekKey(dateString) {
  const [y,m,d] = String(dateString).split("-").map(Number);
  if (!y || !m || !d) return "";
  const date = new Date(Date.UTC(y, m - 1, d));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2,"0")}`;
}
function parseLocalDateKey(dateString) {
  const [year, month, day] = String(dateString || "").split("-").map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}
function addLocalDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}
function startOfUberWeek(referenceDate = new Date()) {
  const date = new Date(referenceDate);
  date.setHours(12, 0, 0, 0);
  const daysSinceMonday = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - daysSinceMonday);
  return date;
}
function formatUberWeekDate(dateString) {
  const date = parseLocalDateKey(dateString);
  if (!date) return "Sin fecha";
  return new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "short" })
    .format(date)
    .replace(/\./g, "");
}
function buildUberWeek(startDate) {
  const start = new Date(startDate);
  const close = addLocalDays(start, 7);
  const weekStartDate = localDayKey(start);
  const weekCloseDate = localDayKey(close);
  return {
    weekStartDate,
    weekCloseDate,
    weekKey: isoWeekKey(weekCloseDate),
    label: `${formatUberWeekDate(weekStartDate)} – ${formatUberWeekDate(weekCloseDate)}`
  };
}
function currentUberWeek(referenceDate = new Date()) {
  return buildUberWeek(startOfUberWeek(referenceDate));
}
function uberWeekLabelForItem(item) {
  if (item.weekLabel) return item.weekLabel;
  const close = parseLocalDateKey(item.weekCloseDate);
  if (!close) return item.weekKey || "Semana sin fecha";
  const start = item.weekStartDate || localDayKey(addLocalDays(close, -7));
  return `${formatUberWeekDate(start)} – ${formatUberWeekDate(item.weekCloseDate)}`;
}
function isUberWeekLoaded(week) {
  return uberClosures.some(item =>
    !/reject|rechaz|cancel|anulad/.test(String(item.reviewStatus || item.status || "").toLowerCase())
    && (item.weekStartDate === week.weekStartDate
      || item.weekCloseDate === week.weekCloseDate
      || item.weekKey === week.weekKey
      || item.id === week.weekKey)
  );
}
function pendingUberWeeks(referenceDate = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {timeZone:"America/Argentina/Buenos_Aires", year:"numeric", month:"2-digit", day:"2-digit"}).formatToParts(referenceDate);
  const part = type => parts.find(item => item.type === type).value;
  const today = parseLocalDateKey(part("year") + "-" + part("month") + "-" + part("day"));
  const monday = startOfUberWeek(today);
  // A Monday closure becomes available on Tuesday, never during the closing day.
  const start = addLocalDays(monday, today.getDay() === 1 ? -14 : -7);
  if (localDayKey(start) < UBER_TRACKING_START_DATE) return [];
  const week = buildUberWeek(start);
  return isUberWeekLoaded(week) ? [] : [week];
}

function selectedPendingUberWeek() {
  const selectedStart = $("uberWeekSelect")?.value || "";
  return pendingUberWeeks().find(week => week.weekStartDate === selectedStart) || null;
}

async function resolveUberSubmissionTarget(userUid, week, maxRevisions = 20) {
  const normalizedWeekId = String(week?.weekKey || "").replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!userUid || !normalizedWeekId) throw new Error("No se pudo identificar la semana de Uber.");

  // No dependemos sólo del listener local: consultamos los IDs determinísticos
  // para distinguir un cierre ya existente de un verdadero error de permisos.
  // Si un intento fue rechazado, avanzamos a la siguiente revisión disponible.
  for (let revision = 1; revision <= maxRevisions; revision += 1) {
    const id = `uber_${userUid}_${normalizedWeekId}_v84_r${revision}`;
    const refDoc = doc(db, ROOT_COLLECTIONS.uber, id);
    const snap = await getDoc(refDoc);
    if (!snap.exists()) return { id, ref:refDoc, revision, blocked:false };

    const data = snap.data() || {};
    const state = String(data.reviewStatus || data.status || "").toLowerCase();
    if (/reject|rechaz|cancel|anulad/.test(state)) continue;

    return { id, ref:refDoc, revision, blocked:true, state, data };
  }

  throw new Error("Hay demasiados intentos anteriores para esta semana. David debe revisar el historial de Uber.");
}
function updateUberWeekSummary() {
  const week = selectedPendingUberWeek();
  const startLabel = $("uberWeekStartLabel");
  const endLabel = $("uberWeekEndLabel");
  const stateLabel = $("uberWeekStateLabel");
  if (!startLabel || !endLabel || !stateLabel) return;

  startLabel.textContent = week ? formatUberWeekDate(week.weekStartDate) : "—";
  endLabel.textContent = week ? formatUberWeekDate(week.weekCloseDate) : "—";
  stateLabel.textContent = week ? "Falta pedir" : "Al día";
}
function renderUberWeekSelector() {
  const select = $("uberWeekSelect");
  const notice = $("uberPendingNotice");
  const saveButton = $("saveUberBtn");
  if (!select || !notice || !saveButton) return;

  const pending = pendingUberWeeks();
  const previousValue = select.value;
  const hasPending = pending.length > 0;

  notice.classList.toggle("is-clear", !hasPending);
  if (hasPending) {
    notice.innerHTML = `<strong>${pending.length} ${pending.length === 1 ? "semana pendiente" : "semanas pendientes"}</strong><span>${pending.length === 1 ? "Cargá el total y el comprobante de esta semana." : "Los cierres atrasados se acumulan. Cargá uno por cada semana."}</span>`;
    select.innerHTML = pending
      .map(week => `<option value="${week.weekStartDate}">${week.label} · Falta pedir</option>`)
      .join("");
    select.value = pending.some(week => week.weekStartDate === previousValue)
      ? previousValue
      : pending[0].weekStartDate;
  } else {
    const activeWeek = currentUberWeek();
    notice.innerHTML = `<strong>Comprobantes al día</strong><span>La semana ${activeWeek.label} todavía está en curso.</span>`;
    select.innerHTML = `<option value="">No hay semanas cerradas pendientes</option>`;
  }

  select.disabled = !hasPending;
  saveButton.disabled = !hasPending;
  updateUberWeekSummary();
}
function renderUberPendingBadge() {
  const button = $("addUberBtn");
  const badge = $("uberPendingBadge");
  if (!button || !badge) return;
  button.classList.add("hidden");
  button.disabled = true;
  badge.classList.add("hidden");
  button.title = "El administrador carga el cierre semanal desde Fleet. Consultá Uber en Billeteras.";
}

setInterval(() => { if (auth.currentUser && !isAdminProfile()) renderUberPendingBadge(); }, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && auth.currentUser && !isAdminProfile()) renderUberPendingBadge(); });

function formatDate(dateString) {
  const [y,m,d] = String(dateString || "").split("-").map(Number);
  if (!y || !m || !d) return "Sin fecha";
  return new Intl.DateTimeFormat("es-AR", {day:"2-digit", month:"2-digit", year:"2-digit"}).format(new Date(y,m-1,d));
}
function escapeHtml(s="") {
  return String(s).replace(/[&<>"']/g, c => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"
  }[c]));
}

function closureCutoffMs(item = {}) {
  const direct = Number(item.cutoffAtMs || item.requestedAtMs || item.createdAtMs || 0);
  if (direct > 0) return direct;
  return recordTimestampMs({
    createdAt: item.cutoffAt || item.requestedAt || item.createdAt || item.completedAt || item.closedAt,
    createdAtMs: item.cutoffAtMs || item.requestedAtMs || item.createdAtMs || item.completedAtMs || item.closedAtMs
  });
}

function closureInvalidatesCutoff(item = {}) {
  const text = [item.status, item.estado, item.closureStatus, item.paymentStatus, item.receiptStatus,
    item.rejectionReason, item.rollbackStatus, item.closureMode, item.periodType]
    .map(v => String(v || "").toLowerCase()).join(" | ");
  return item.rejected === true || item.rollbackRestored === true || item.invalidatesCutoff === true ||
    item.cutoffActive === false || /reject|rechaz|cancel|anulad|no aceptado|rejected_on_demand/.test(text);
}

function closureKind(item = {}) {
  const raw = String(item.closureKind || item.closureType || item.payTab || item.closeKind || item.kind ||
    item.cierreTipo || item.type || item.category || item.homeModule || item.homeTab || item.moduleKey || "").toLowerCase();
  if (/gasto|expense/.test(raw)) return "gastos";
  if (/caja|chica|cashbox/.test(raw)) return "caja_chica";
  if (/factur|billing|cobro|explora|digital|transfer|qr|card|tarjeta|chofer|driver|efectivo|cash/.test(raw)) return "facturacion";
  return "";
}

function closureUsesCutoff(item = {}) {
  const mode = String(item.closureMode || item.periodType || "").toLowerCase();
  // Misma regla que Santander Main: solo un cierre on_demand válido corta el período abierto.
  return mode === "on_demand" && !closureInvalidatesCutoff(item);
}

function lastBillingClosureMs() {
  return closures
    .filter(closureUsesCutoff)
    .filter(item => closureKind(item) === "facturacion")
    .map(closureCutoffMs)
    .filter(Boolean)
    .sort((a,b) => b-a)[0] || 0;
}

function lastExpensesClosureMs() {
  return closures
    .filter(closureUsesCutoff)
    .filter(item => closureKind(item) === "gastos")
    .map(closureCutoffMs)
    .filter(Boolean)
    .sort((a,b) => b-a)[0] || 0;
}

function billingClosureClosesCashbox(item = {}) {
  const affects = Array.isArray(item.affectsTabs) ? item.affectsTabs.map(v => String(v || "").toLowerCase()) : [];
  return item.autoClosesCashbox === true || item.cashboxClosedWithBilling === true || item.cashboxAutoClosed === true ||
    affects.some(v => /caja|cashbox/.test(v));
}

function lastCashboxResetMs() {
  // Un cierre de Facturación NO reinicia la caja chica ni la facturación.
  // Solo un cierre explícito del módulo Caja chica puede cortar ese módulo.
  return closures
    .filter(closureUsesCutoff)
    .filter(item => closureKind(item) === "caja_chica")
    .map(closureCutoffMs).filter(Boolean).sort((a,b)=>b-a)[0] || 0;
}

function billingMigrationBaselineMs() {
  // Conservamos exactamente el período abierto que ya existía en Santander Main.
  // Solo los cierres históricos `on_demand` anteriores a la migración fijan la base.
  // Los cierres nuevos usan `settlement_only`, por lo que NUNCA vuelven a reiniciar
  // la facturación: únicamente registran pagos/ajustes hasta llevar el saldo a cero.
  return lastBillingClosureMs();
}

function openBillingPayments() {
  const baseline = billingMigrationBaselineMs();
  return payments
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > baseline);
}

function openCashboxAmount() {
  // Caja chica = 5% de efectivo, Uber y digitales con la nueva regla dentro del período abierto heredado
  // de Santander. Desde la migración en adelante no vuelve a reiniciarse.
  const baseline = billingMigrationBaselineMs();
  const regularCash = payments
    .filter(item => !movementIsDeleted(item) && !cashboxIsExcluded(item))
    .filter(item => recordTimestampMs(item) > baseline)
    .filter(item => item.method === "cash" && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .reduce((sum,item) => sum + Number(item.amount || 0), 0);
  const uberCash = uberClosures
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > baseline)
    .filter(uberImpactsSettlement)
    .reduce((sum,item) => sum + uberCashRevenueOf(item), 0);
  const digitalCashbox = digitalCashboxAmount(payments.filter(item => recordTimestampMs(item) > baseline));
  return (regularCash + uberCash) * 0.05 + digitalCashbox + newCashboxSupplement(payments.filter(item => recordTimestampMs(item) > baseline), uberClosures.filter(item => recordTimestampMs(item) > baseline));
}

function openExpenses() {
  const cutoff = lastExpensesClosureMs();
  return expenses.filter(item => recordTimestampMs(item) > cutoff);
}

// Billeteras espejo compensadas — regla operativa vigente:
// - En el cierre semanal de Uber, todo el dinero queda en poder del chofer.
// - Explora recibe el 50% del total y el 5% adicional de caja chica; el chofer conserva 45%.
// - Los cierres históricos que separaban efectivo/transferencia se siguen interpretando
//   con sus campos originales para no alterar saldos ya confirmados.
// - Los gastos históricos mantienen el porcentaje y el sentido de su versión.
// - Deudas y adelantos continúan como módulos separados.

// - Cobros nuevos: efectivo +100% +5%; digital -100% +5% de caja chica.
//   Los gastos v3 suman el bruto y reintegran 0%, 50% o 100% según la categoría.
// - El saldo positivo identifica quién debe compensar; el negativo, quién recibe.
// - Ambas billeteras muestran siempre el mismo saldo con signos opuestos.
function settlementModel() {
  const cashRevenue = revenueTotalFor("cash");
  const digitalRevenue = revenueTotalFor("digital");
  const driverPaid = adjustmentTotal("driver_to_explora");
  const exploraPaid = adjustmentTotal("explora_to_driver");
  const billingBaseline = billingMigrationBaselineMs();
  const activeUber = uberClosures
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > billingBaseline)
    .filter(uberImpactsSettlement);
  const uberPrincipalExtra = uberGrossPrincipalDelta(activeUber);
  const uberCashRevenue = activeUber.reduce((sum, item) => sum + uberCashRevenueOf(item), 0);
  const uberTransferRevenue = activeUber.reduce((sum, item) => sum + uberTransferRevenueOf(item), 0);
  const uberRevenue = uberCashRevenue + uberTransferRevenue;
  const cash = cashRevenue;
  const digital = digitalRevenue;
  const expense = billingExpensesTotal();
  const cashShare = cashRevenue * 0.50 + grossFlowPrincipalDelta(openBillingPayments().filter(item => item.method === "cash"));
  const uberShare = uberRevenue * 0.50 + uberPrincipalExtra;
  const digitalShare = digitalRevenue * 0.50 - grossFlowPrincipalDelta(openBillingPayments().filter(item => item.method === "digital"));
  const cashBox = openCashboxAmount();
  const legacyExpenses = expenses.filter(item => item.receiptFlowVersion !== "gross_expense_policy_v3");
  const expenseHalf = legacyExpenses.filter(item => !movementIsDeleted(item) && recordTimestampMs(item) > billingBaseline)
    .reduce((sum,item) => sum + Number(item.amount || 0) * 0.5,0);
  // Toda deuda creada por Explora se incorpora al saldo central al 100 %.
  // Las antiguas deudas automáticas de Uber quedan fuera para evitar duplicar
  // el 50 % de Uber que ya participa en Facturación.
  const adminDebt = debtsTotal();

  // MIGRACIÓN v69.2:
  // Las compensaciones históricas del sistema anterior NO eran acumulativas dentro
  // del cálculo de Facturación. Cada una guardaba una fotografía autoritativa
  // `settlementAfter` que también fue la que Telegram informó al chofer.
  // Por eso no sumamos $414.200 de comprobantes viejos: tomamos solamente la última
  // fotografía válida y, desde ese instante, aplicamos únicamente movimientos nuevos.
  const legacyAnchor = latestReimbursementSettlementAnchor(payments, billingBaseline);
  const postAnchor = legacyAnchor
    ? settlementMovementDeltaSince(legacyAnchor.timestamp, payments, uberClosures, expenses)
    : null;

  const automaticExpenseImpact = legacyAnchor
    ? postAnchor.automaticExpenseImpact
    : automaticExpenseBillingImpactTotal(expenses, billingBaseline);
  const reimbursementApplied = legacyAnchor ? legacyAnchor.amount : 0;
  const expenseBillingImpact = automaticExpenseImpact;
  const legacyAutomaticExpenseImpact = automaticExpenseBillingImpactTotal(legacyExpenses,legacyAnchor?.timestamp || billingBaseline);
  const expenseReimbursement = Math.max(0, expenseHalf - reimbursementApplied - legacyAutomaticExpenseImpact);

  let baseBalance;
  let balance;
  if (legacyAnchor) {
    baseBalance = legacyAnchor.balance;
    balance = legacyAnchor.balance + postAnchor.delta + adminDebt;
  } else {
    baseBalance = cashShare + (uberCashRevenue * 0.50 + uberPrincipalExtra) + cashBox + adminDebt
      - digitalShare - (uberTransferRevenue * 0.50) - automaticExpenseImpact;
    balance = baseBalance - driverPaid + exploraPaid;
  }

  const normalizedBalance = Math.abs(balance) > 0.5 ? roundBalanceForFleet(balance,activeUber,legacyAnchor?.timestamp || billingBaseline) : 0;
  const compensationAvailable = 0;

  return {
    cash, uber:uberRevenue, uberCash:uberCashRevenue, uberTransfer:uberTransferRevenue, digital, expense,
    adminDebt, advanceDebt:advancesOutstandingTotal(), advanceRepaidToday:advanceRepaymentAppliedTotal(),
    driverHeld:cashRevenue + uberCashRevenue,
    cashShare, uberShare, digitalShare, digitalShareGross:digitalShare,
    cashBox, expenseHalf, expenseReimbursement, reimbursementApplied, automaticExpenseImpact, expenseBillingImpact, compensationAvailable,
    cashRevenue, digitalRevenue, driverPaid, exploraPaid, baseBalance,
    cashAdjusted:cashShare + (uberCashRevenue * 0.50 + uberPrincipalExtra) + cashBox + exploraPaid,
    digitalAdjusted:digitalShare + (uberTransferRevenue * 0.50) + automaticExpenseImpact + driverPaid,
    cashDebt:cashShare + (uberCashRevenue * 0.50 + uberPrincipalExtra) + cashBox,
    digitalDebt:digitalShare + (uberTransferRevenue * 0.50) + automaticExpenseImpact,
    balance:normalizedBalance, amount:Math.abs(normalizedBalance),
    driverWallet:normalizedBalance, exploraWallet:-normalizedBalance,
    from:normalizedBalance > 0.5 ? "cash" : normalizedBalance < -0.5 ? "digital" : "balanced",
    to:normalizedBalance > 0.5 ? "digital" : normalizedBalance < -0.5 ? "cash" : "balanced",
    grand:cashRevenue + uberRevenue + digitalRevenue,
    billingShareEach:(cashRevenue + uberRevenue + digitalRevenue) * 0.50,
    billingCutoffMs:billingBaseline,
    legacySettlementAnchor: legacyAnchor
  };
}

function renderDriverNews(settlementBalance) {
  const card = $("driverNewsCard");
  const title = $("driverNewsTitle");
  const text = $("driverNewsText");
  if (!card || !title || !text) return;

  const balance = Number(settlementBalance || 0);
  const amount = Math.abs(balance);
  card.classList.remove("is-driver-owes", "is-explora-owes", "is-balanced");

  if (amount <= 0.5) {
    card.classList.add("is-balanced");
    title.textContent = "Todo está en orden";
    text.textContent = "Tu cuenta está equilibrada con Explora. Seguí así.";
    return;
  }

  if (balance > 0.5) {
    card.classList.add("is-driver-owes");
    title.textContent = "Estás en rojo";
    text.textContent = "Pedí a los pasajeros que paguen en digital o pedí un cierre para pagar tu deuda con efectivo sobrante en mano, alias o depósito.";
    return;
  }

  card.classList.add("is-explora-owes");
  title.textContent = "Estás en verde";
  text.textContent = "Priorizá cobrar en efectivo. También podés pedir un cierre para cobrar a Explora la deuda pendiente.";
}

function renderWalletStatus(elementId, settlementBalance) {
  const element = $(elementId);
  if (!element) return;

  renderDriverNews(settlementBalance);

  const differenceHint = $("settlementDifferenceHint");
  const amount = Math.abs(Number(settlementBalance || 0));

  element.classList.remove(
    "is-paying",
    "is-receiving",
    "is-balanced",
    "is-hidden-direction",
    "is-driver-owes",
    "is-explora-owes"
  );
  if (differenceHint) {
    differenceHint.classList.remove("is-driver-owes", "is-explora-owes", "is-balanced");
  }

  if (amount <= 0.5) {
    element.textContent = "Cuentas equilibradas";
    element.classList.add("is-balanced");
    if (differenceHint) {
      differenceHint.textContent = "Vos y Explora están equilibrados. No hay diferencia pendiente.";
      differenceHint.classList.add("is-balanced");
    }
    return;
  }

  if (settlementBalance > 0.5) {
    element.textContent = "Chofer debe";
    element.classList.add("is-driver-owes");
    if (differenceHint) {
      differenceHint.textContent = `Tenés ${money(amount)} más de tu lado que Explora. Esa diferencia corresponde a Explora.`;
      differenceHint.classList.add("is-driver-owes");
    }
    return;
  }

  element.textContent = "Explora debe";
  element.classList.add("is-explora-owes");
  if (differenceHint) {
    differenceHint.textContent = `Explora tiene ${money(amount)} más de su lado que vos. Esa diferencia te corresponde a vos.`;
    differenceHint.classList.add("is-explora-owes");
  }
}

function openDebtCompensationModal() {
  const modal = $("debtCompensationModal");
  if (!modal) return;
  const model = settlementModel();

  $("compensationReimbursementAvailable").textContent = money(model.expenseReimbursement);
  $("compensationDebtAvailable").textContent = money(Math.max(0, model.balance));
  $("compensationMaximum").textContent = money(model.compensationAvailable);
  if (model.compensationAvailable > 0.5) {
    $("compensationOutcome").textContent = `Se utilizarán ${money(model.compensationAvailable)}. El nuevo saldo que el chofer deberá compensar será de ${money(model.balance - model.compensationAvailable)} y el reintegro pendiente quedará en ${money(model.expenseReimbursement - model.compensationAvailable)}.`;
  } else if (model.expenseReimbursement <= 0.5) {
    $("compensationOutcome").textContent = "Todavía no hay dinero pendiente de reintegro para utilizar en una compensación.";
  } else {
    $("compensationOutcome").textContent = "El chofer no tiene una diferencia pendiente a favor de Explora para compensar con este reintegro.";
  }
  $("debtCompensationStatus").textContent = "";
  $("debtCompensationStatus").className = "status";
  $("confirmDebtCompensation").disabled = model.compensationAvailable <= 0.5;
  $("confirmDebtCompensation").textContent = model.compensationAvailable > 0.5 ? "OK, compensar" : "Sin saldo para compensar";
  modal.classList.remove("hidden");
}

function advanceQuote(principalValue) {
  const principal = Math.max(0, Number(principalValue || 0));
  const interest = Math.round(principal * ADVANCE_INTEREST_RATE);
  return { principal, interest, total: principal + interest };
}

function renderAdvanceQuote() {
  const input = $("advanceAmount");
  if (!input) return;
  const quote = advanceQuote(parseMoneyInput(input.value));
  const principal = $("advancePrincipalPreview");
  const interest = $("advanceInterestPreview");
  const total = $("advanceTotalPreview");
  if (principal) principal.textContent = money(quote.principal);
  if (interest) interest.textContent = money(quote.interest);
  if (total) total.textContent = money(quote.total);
}

function openAdvanceModal() {
  if (isAdminProfile()) return;
  const form = $("advanceForm");
  const modal = $("advanceModal");
  if (!form || !modal) return;
  form.reset();
  $("advanceStatus").textContent = "";
  $("advanceStatus").className = "status";
  $("confirmAdvanceBtn").disabled = false;
  $("confirmAdvanceBtn").textContent = "Confirmar adelanto";
  renderAdvanceQuote();
  modal.classList.remove("hidden");
}


function buildUnifiedReceipts(order = "newest") {
  const regularPayments = payments
    .filter(item => !movementIsDeleted(item))
    .map(item => ({ ...item, _receiptGroupKey:`payment:${item.id}`, _sortPriority: 2 }));

  // Cada cobro con caja chica muestra el ingreso y su 5% separado. El segundo se deriva del primero para
  // que una corrección o eliminación nunca deje valores huérfanos.
  const cashboxReceipts = regularPayments
    .filter(item => item.method === "cash" || (item.method === "digital" && ["gross_cash_digital_cashbox_5_v1","net_wallets_cashbox_10_v1"].includes(item.settlementRuleVersion)))
    .filter(item => !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .filter(item => !cashboxIsExcluded(item))
    .map(item => ({
      ...item,
      id: `${item.id}_cashbox_5`,
      type: "cashbox_receipt",
      service: item.settlementRuleVersion === "net_wallets_cashbox_10_v1" ? "Caja chica 10%" : "Caja chica 5%",
      detail: `A favor de Explora · Incluida en el cobro ${item.method === "cash" ? "en efectivo (en poder del chofer)" : "digital (recibido por Explora)"}${item.detail ? ` · ${item.detail}` : ""}`,
      amount: Number(item.amount || 0) * (item.settlementRuleVersion === "net_wallets_cashbox_10_v1" ? 0.10 : 0.05),
      _cashboxGrossAmount: Number(item.amount || 0),
      proofUrl: "",
      proofPath: "",
      _sortPriority: 1
    }));

  const debtReceipts = debts
    .filter(item => !movementIsDeleted(item) && debtImpactsSettlement(item))
    .map(item => ({
      ...item,
      method: "debt",
      type: "admin_debt",
      service: "Deuda agregada por Explora",
      amount: Number(item.totalAmount || item.originalAmount || item.amount || 0),
      detail: item.detail || item.reason || "Deuda del chofer",
      _sortPriority: 2
    }));

  const advanceReceipts = advances.map(item => {
    const state = String(item.approvalStatus || item.status || "active").toLowerCase();
    const pending = /pending/.test(state);
    const rejected = /reject|rechaz/.test(state);
    return {
      ...item,
      method: "advance",
      type: "cash_advance",
      amount: Number(item.principalAmount || item.originalAmount || item.amount || 0),
      service: pending ? "Adelanto solicitado" : rejected ? "Adelanto rechazado" : "Adelanto en efectivo",
      detail: pending
        ? `Pendiente de aprobación de Admin · Total si se aprueba: ${money(item.totalDebt)}`
        : rejected
          ? `Solicitud rechazada por Admin · Monto solicitado: ${money(item.principalAmount || item.originalAmount || item.amount || 0)}`
          : `Deuda con 40%: ${money(item.totalDebt)} · Saldo pendiente: ${money(advanceRemaining(item))}`,
      _sortPriority: 2
    };
  });

  const uberReceipts = uberClosures
    .filter(item => !movementIsDeleted(item))
    .filter(uberImpactsSettlement)
    .flatMap(item => {
      const gross = uberGrossRevenueOf(item);
      if (item.settlementRuleVersion === "uber_admin_fleet_split_10_v1") {
        const amounts = ExploraUberWeeklyPolicy.calculate({cashAmount:uberCashRevenueOf(item),transferAmount:uberTransferRevenueOf(item)});
        const base = {...item,method:"uber",_receiptGroupKey:"uber:"+item.id,detail:`Semana ${uberWeekLabelForItem(item)} · Efectivo ${money(amounts.cash)} · Digital ${money(amounts.digital)}`};
        return [
          {...base,type:"uber_receipt",service:"Liquidación UBER · Fleet",amount:gross,_sortPriority:2},
          {...base,id:item.id+"_cashbox",type:"cashbox_receipt",service:"Caja UBER · 10%",amount:amounts.cashbox,_cashboxGrossAmount:gross,_sortPriority:1}
        ];
      }
      if (uberUsesGrossCashRule(item) || item.settlementRuleVersion === "net_wallets_cashbox_10_v1") {
        const base = {...item, method:"uber", _receiptGroupKey:"uber:" + item.id, detail:"Semana " + uberWeekLabelForItem(item)};
        return [
          {...base, type:"uber_receipt", service:"Liquidación UBER", amount:gross, _sortPriority:2},
          {...base, id:item.id + "_cashbox", type:"cashbox_receipt", service:item.settlementRuleVersion === "net_wallets_cashbox_10_v1" ? "Caja UBER · 10%" : "Caja UBER · 5%", amount:gross * (item.settlementRuleVersion === "net_wallets_cashbox_10_v1" ? .10 : .05), _cashboxGrossAmount:gross, _sortPriority:1}
        ];
      }
      const workflow = String(item.settlementWorkflowVersion || "").toLowerCase();
      const isDriverSubmission = workflow === "v84_driver_submission_admin_review";
      const uberCash = uberCashRevenueOf(item);
      const uberTransfer = uberTransferRevenueOf(item);
      const cashbox = (isDriverSubmission ? gross : uberCash) * 0.05;
      return {
        ...item,
        method: "uber",
        type: "uber_receipt",
        service: "Cierre semanal de Uber",
        detail: isDriverSubmission
          ? `Semana ${uberWeekLabelForItem(item)} · Total ${money(gross)} · Explora 50% ${money(gross * 0.50)} · Caja chica ${money(cashbox)} · Chofer 45% ${money(gross * 0.45)}`
          : `Semana ${uberWeekLabelForItem(item)} · Efectivo ${money(uberCash)} · Transferencia ${money(uberTransfer)} · Caja chica ${money(cashbox)}`,
        _sortPriority: 2
      };
    });

  const expenseReceipts = expenses
    .filter(item => !movementIsDeleted(item))
    .flatMap(item => {
      const refundRate = expenseRefundRate(item);
      const expense = {
      ...item,
      _receiptGroupKey:`expense:${item.id}`,
      method: "expense",
      type: "expense_receipt",
      service: `Gasto · ${String(item.expenseLabel || item.detail || item.expenseType || "Varios").slice(0, 60)}`,
      detail: item.settlementRuleVersion === "net_wallets_cashbox_10_v1" ? `${item.detail || "Gasto"} · Pagado desde ${item.expensePaymentMethod === "digital" ? "Digital (Explora)" : "Efectivo (chofer)"}` : `${item.detail || "Gasto"} · ${refundRate ? `Reintegro ${refundRate * 100}%: ${money(Number(item.amount || 0) * refundRate)}` : "100% chofer · Sin reintegro"}`,
      _sortPriority: 2
      };
      if (item.settlementRuleVersion === "net_wallets_cashbox_10_v1" || !refundRate || !["gross_expense_reimbursement_50_v1","gross_expense_driver_debit_50_v2","gross_expense_policy_v3"].includes(item.receiptFlowVersion)) return [expense];
      return [expense, {
        ...expense,
        id:`${item.id}_reimbursement_${refundRate * 100}`,
        type:"expense_reimbursement_receipt",
        service:item.receiptFlowVersion === "gross_expense_policy_v3" ? `Reintegro de gasto · ${refundRate * 100}%` : "Reintegro de gasto",
        detail:`Explora devuelve el ${refundRate * 100}% de ${money(item.amount)} · ${item.detail || "Gasto"}`,
        amount:Number(item.amount || 0) * refundRate,
        _expenseGrossAmount:Number(item.amount || 0),
        proofUrl:"", proofPath:"",
        _sortPriority:1
      }];
    });

  return sortUnifiedReceipts([
    ...regularPayments,
    ...cashboxReceipts,
    ...debtReceipts,
    ...advanceReceipts,
    ...uberReceipts,
    ...expenseReceipts
  ], order);
}

function receiptGroupKey(item) {
  return item._receiptGroupKey || `${item.method || item.type}:${item.id}`;
}

function sortUnifiedReceipts(receipts, order = "newest") {
  return [...receipts].sort((a, b) => {
    const byDate = recordTimestampMs(a) - recordTimestampMs(b);
    if (byDate) return order === "oldest" ? byDate : -byDate;
    const byGroup = receiptGroupKey(a).localeCompare(receiptGroupKey(b));
    const byStep = Number(a._sortPriority || 0) - Number(b._sortPriority || 0);
    return byGroup || (order === "oldest" ? -byStep : byStep);
  });
}

function visibleReceiptRows(receipts, limit) {
  let end = Math.min(limit, receipts.length);
  while (end > 0 && end < receipts.length && receiptGroupKey(receipts[end - 1]) === receiptGroupKey(receipts[end])) end += 1;
  return receipts.slice(0, end);
}

function render() {
  if (!auth.currentUser || isAdminProfile() || !renderDriverLoadState()) return;
  syncDriverDebtConfirmationModal();
  syncUberDriverConfirmationModal();
  const model = settlementModel();
  const cycle = receiptCycle(closures);
  const allReceipts = buildUnifiedReceipts(receiptSortOrder);
  const periodReceipts = currentCycleReceipts(allReceipts, cycle);
  const receipts = (receiptScope === "history" ? allReceipts : periodReceipts).filter(item => !isCashboxReceipt(item) && item.migrationVersion !== "opening_balance_20260918_v1");
  const visibleReceipts = visibleReceiptRows(receipts, Math.max(RECENT_RECEIPTS_LIMIT, visibleReceiptCount));

  setMoney("settlementTotal", Math.abs(model.balance));
  renderWalletStatus("settlementDirection", model.balance);
  $("settlementDirection").textContent = settlementPreviewCopy(model.balance).label;
  $("driverBalanceCard").dataset.state = model.balance > 0.5 ? "owing" : model.balance < -0.5 ? "receiving" : "balanced";
  $("driverBalanceBadge").textContent = model.balance > 0.5 ? "Por liquidar" : model.balance < -0.5 ? "A tu favor" : "Al día";
  $("receiptCount").textContent = receipts.length;
  $("receiptScopeTitle").textContent = receiptScope === "history" ? "Historial completo" : "Período actual";

  const toggle = $("receiptsToggle");
  toggle.classList.toggle("hidden", visibleReceipts.length >= receipts.length);
  toggle.textContent = "Ver más movimientos";

  renderUberPendingBadge();
  if (!$("uberModal")?.classList.contains("hidden") && uberStep === 2) renderUberAccountPreview();
  renderList("receiptList", visibleReceipts);
  if (!receipts.length && receiptScope === "current" && cycle.cutoffAtMs) $("receiptList").innerHTML = '<div class="empty">Período nuevo iniciado, sin comprobantes. Podés consultar los anteriores en Historial completo.</div>';
  $("recentActivities").innerHTML = recentActivitiesMarkup(sortUnifiedReceipts(periodReceipts, "newest"), {money, timestamp:receiptRecordedAtMs, periodStartedAt:cycle.cutoffAtMs});
  if (!$("walletView").classList.contains("hidden")) refreshPeriodWallets();
  if (!$("chargeModal").classList.contains("hidden")) renderChargePreview();
  if (!$("expenseModal").classList.contains("hidden")) renderExpensePreview();
  window.setTimeout(maybeShowDriverDebtConfirmation, 0);
  window.setTimeout(maybeShowUberDriverConfirmation, 120);
}

function debtProofIsImage(item = {}) {
  const mime = String(item.proofMimeType || item.receiptMimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  if (mime === "application/pdf") return false;
  const path = String(item.proofPath || item.receiptPath || item.proofFileName || item.receiptFileName || item.proofUrl || "").toLowerCase();
  if (/\.pdf(?:$|[?#])/.test(path)) return false;
  return /\.(?:png|jpe?g|webp|gif|heic|heif)(?:$|[?#])/.test(path) || Boolean(item.proofUrl);
}

function settlementPreviewCopy(balance) {
  const value = Math.abs(Number(balance || 0)) <= 0.5 ? 0 : Number(balance || 0);
  if (value > 0) return { label:"Chofer debe", amount:value, tone:"driver" };
  if (value < 0) return { label:"Explora debe", amount:Math.abs(value), tone:"explora" };
  return { label:"Cuenta al día", amount:0, tone:"balanced" };
}

let activeDriverDebtConfirmationId = "";
let acceptingDriverDebtConfirmation = false;

function closeDriverDebtConfirmationModal() {
  $("driverDebtConfirmationModal")?.classList.add("hidden");
  document.documentElement.classList.remove("driver-debt-modal-open");
  document.body.classList.remove("driver-debt-modal-open");
  activeDriverDebtConfirmationId = "";
  window.setTimeout(maybeShowUberDriverConfirmation, 100);
}

function syncDriverDebtConfirmationModal() {
  if (acceptingDriverDebtConfirmation || !activeDriverDebtConfirmationId) return;
  const modal = $("driverDebtConfirmationModal");
  if (!modal || modal.classList.contains("hidden")) return;
  const stillPending = pendingDriverDebtConfirmations().some(item => item.id === activeDriverDebtConfirmationId);
  if (!stillPending) closeDriverDebtConfirmationModal();
}

function renderDriverDebtConfirmation(item = {}) {
  const modal = $("driverDebtConfirmationModal");
  const body = $("driverDebtConfirmationBody");
  const accept = $("acceptDriverDebtBtn");
  const status = $("driverDebtConfirmationStatus");
  if (!modal || !body || !accept || !status || !item?.id) return;

  const amount = Math.max(0, Number(item.totalAmount || item.originalAmount || item.amount || 0));
  const currentBalance = Number(settlementModel().balance || 0);
  const afterBalance = currentBalance + amount;
  const before = settlementPreviewCopy(currentBalance);
  const after = settlementPreviewCopy(afterBalance);
  const concept = String(item.detail || item.reason || item.notes || "Deuda agregada por Explora").trim();
  const proofUrl = String(item.proofUrl || item.receiptUrl || "");
  const imageProof = proofUrl && debtProofIsImage(item);

  activeDriverDebtConfirmationId = item.id;
  acceptingDriverDebtConfirmation = false;
  status.textContent = "";
  status.className = "status driver-debt-confirmation-status";
  accept.disabled = false;
  accept.textContent = "Aceptar deuda";

  body.innerHTML = `
    <div class="driver-debt-alert-badge">Explora agregó una deuda</div>
    <div class="driver-debt-confirmation-amount">${money(amount)}</div>
    <div class="driver-debt-confirmation-concept"><span>Concepto</span><strong>${escapeHtml(concept)}</strong></div>
    ${proofUrl ? (imageProof
      ? `<button type="button" class="driver-debt-confirmation-proof" data-proof-preview="${escapeHtml(proofUrl)}" data-proof-alt="Comprobante de ${escapeHtml(concept)}" aria-label="Ampliar comprobante de deuda"><img src="${escapeHtml(proofUrl)}" alt="Comprobante de ${escapeHtml(concept)}"></button>`
      : `<a class="driver-debt-confirmation-proof-link" target="_blank" rel="noopener" href="${escapeHtml(proofUrl)}">Abrir comprobante adjunto</a>`)
      : `<div class="driver-debt-confirmation-proof-missing">${item.receiptStatus === 'waived_by_admin' ? 'Sin comprobante · registrado por administración.' : 'Comprobante no disponible.'}</div>`}
    <div class="driver-debt-balance-grid" aria-label="Saldo antes y después de aceptar la deuda">
      <div class="driver-debt-balance-card is-${before.tone}">
        <span>Ahora</span>
        <strong>${escapeHtml(before.label)}</strong>
        <b>${money(before.amount)}</b>
      </div>
      <div class="driver-debt-balance-card is-${after.tone}">
        <span>Después de aceptar</span>
        <strong>${escapeHtml(after.label)}</strong>
        <b>${money(after.amount)}</b>
      </div>
    </div>
    <p class="driver-debt-confirmation-note">Al tocar “Aceptar deuda”, este importe se incorporará al saldo con Explora y aparecerá abajo como comprobante.</p>`;

  modal.classList.remove("hidden");
  document.documentElement.classList.add("driver-debt-modal-open");
  document.body.classList.add("driver-debt-modal-open");
  window.setTimeout(() => accept.focus({ preventScroll:true }), 60);
}

function maybeShowDriverDebtConfirmation() {
  if (!auth.currentUser || isAdminProfile() || acceptingDriverDebtConfirmation) return;
  const modal = $("driverDebtConfirmationModal");
  if (!modal) return;
  if (!modal.classList.contains("hidden")) return;

  const anotherModalOpen = Array.from(document.querySelectorAll(".modal:not(.hidden)"))
    .some(node => node.id !== "driverDebtConfirmationModal");
  if (anotherModalOpen) return;

  const pending = pendingDriverDebtConfirmations();
  if (pending.length) renderDriverDebtConfirmation(pending[0]);
}

async function acceptDriverDebtConfirmation() {
  if (acceptingDriverDebtConfirmation || !activeDriverDebtConfirmationId || isAdminProfile()) return;
  const user = auth.currentUser;
  const item = debts.find(row => row.id === activeDriverDebtConfirmationId);
  const accept = $("acceptDriverDebtBtn");
  const status = $("driverDebtConfirmationStatus");
  if (!user || !item || !debtRequiresDriverConfirmation(item)) {
    closeDriverDebtConfirmationModal();
    acceptingDriverDebtConfirmation = false;
    window.setTimeout(maybeShowDriverDebtConfirmation, 0);
    return;
  }

  acceptingDriverDebtConfirmation = true;
  accept.disabled = true;
  accept.textContent = "Confirmando…";
  status.textContent = "Guardando aceptación…";
  status.className = "status driver-debt-confirmation-status";

  try {
    await setDoc(doc(db, ROOT_COLLECTIONS.debts, item.id), {
      acknowledgedByDriver: true,
      acknowledgedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }, { merge:true });

    item.acknowledgedByDriver = true;
    status.textContent = "Deuda aceptada y sumada al saldo.";
    status.className = "status success driver-debt-confirmation-status";
    accept.textContent = "Aceptada ✓";
    render();
    window.setTimeout(() => {
      closeDriverDebtConfirmationModal();
      acceptingDriverDebtConfirmation = false;
      window.setTimeout(maybeShowDriverDebtConfirmation, 120);
    }, 700);
  } catch (err) {
    console.error("No se pudo aceptar la deuda:", err);
    acceptingDriverDebtConfirmation = false;
    accept.disabled = false;
    accept.textContent = "Aceptar deuda";
    status.textContent = "No se pudo confirmar. Revisá la conexión e intentá nuevamente.";
    status.className = "status error driver-debt-confirmation-status";
  }
}

$("acceptDriverDebtBtn")?.addEventListener("click", acceptDriverDebtConfirmation);

let activeUberDriverConfirmationId = "";
let acceptingUberDriverConfirmation = false;
const deferredUberDriverConfirmations = new Set();

function uberAdminDecisionStorageKey(item = {}) {
  const uid = auth.currentUser?.uid || "anonymous";
  const revision = Number(item.approvedAtMs || item.rejectedAtMs || item.updatedAtMs || 0);
  return `explora_uber_admin_decision_v84:${uid}:${item.id || "unknown"}:${revision}`;
}

function uberAdminDecisionWasSeen(item = {}) {
  try {
    return localStorage.getItem(uberAdminDecisionStorageKey(item)) === "seen";
  } catch (_) {
    return false;
  }
}

function pendingUberDriverConfirmations() {
  return uberClosures
    .filter(item => isPendingAdminUberConfirmation(item)
      ? !deferredUberDriverConfirmations.has(item.id)
      : String(item.settlementWorkflowVersion || "").toLowerCase() === "v84_driver_submission_admin_review"&&
        /approved|rejected/.test(String(item.reviewStatus || item.status || "").toLowerCase())&&!uberAdminDecisionWasSeen(item))
    .sort((a, b) => recordTimestampMs(a) - recordTimestampMs(b));
}

function closeUberDriverConfirmationModal() {
  $("uberDriverConfirmationModal")?.classList.add("hidden");
  activeUberDriverConfirmationId = "";
  window.setTimeout(maybeShowUberDriverConfirmation, 100);
}

function syncUberDriverConfirmationModal() {
  if (acceptingUberDriverConfirmation || !activeUberDriverConfirmationId) return;
  const modal = $("uberDriverConfirmationModal");
  if (!modal || modal.classList.contains("hidden")) return;
  if (!pendingUberDriverConfirmations().some(item => item.id === activeUberDriverConfirmationId)) {
    closeUberDriverConfirmationModal();
  }
}

function renderUberDriverConfirmation(item = {}) {
  const modal = $("uberDriverConfirmationModal");
  const body = $("uberDriverConfirmationBody");
  const button = $("confirmUberDriverResult");
  const status = $("uberDriverConfirmationStatus");
  if (!modal || !body || !button || !status || !item.id) return;

  $('deferUberDriverConfirmation').classList.toggle('hidden',!isPendingAdminUberConfirmation(item));
  $('deferUberDriverConfirmation').disabled=false;
  if(isPendingAdminUberConfirmation(item)) {
    activeUberDriverConfirmationId=item.id;acceptingUberDriverConfirmation=false;
    status.textContent='';status.className='status';button.disabled=false;button.textContent='Aceptar';
    $('uberDriverConfirmationTitle').textContent='Confirmá tus importes de Uber';
    body.innerHTML=driverUberConfirmationMarkup(item);
    modal.classList.remove('hidden');button.focus();return;
  }

  const review = String(item.reviewStatus || item.status || "").toLowerCase();
  const approved = /approved|confirmed|completed/.test(review) && item.adminConfirmed === true;
  const amount = uberGrossRevenueOf(item);
  const exploraShare = amount * 0.50;
  const cashboxAmount = amount * 0.05;
  const driverShare = amount * 0.45;
  const impact = uberDriverSubmissionDelta(amount, item);
  const storedAfter = Number(item.telegramSettlementAfterBalance ?? item.settlementAfterAdminDecision);
  const afterBalance = Number.isFinite(storedAfter)
    ? normalizedSettlementBalance(storedAfter)
    : settlementModel().balance;
  const storedBefore = Number(item.telegramSettlementBeforeBalance ?? item.settlementBeforeAdminDecision);
  const beforeBalance = Number.isFinite(storedBefore)
    ? normalizedSettlementBalance(storedBefore)
    : normalizedSettlementBalance(approved ? afterBalance - impact : afterBalance);
  const before = settlementState(beforeBalance, "before");
  const after = settlementState(afterBalance, "now");
  const proofUrl = recordProofUrl(item);

  activeUberDriverConfirmationId = item.id;
  acceptingUberDriverConfirmation = false;
  status.textContent = "";
  status.className = "status";
  button.disabled = false;
  button.textContent = "Entendido";
  $("uberDriverConfirmationTitle").textContent = approved ? "Cierre de Uber confirmado" : "Cierre de Uber rechazado";
  body.innerHTML = `
    <div class="uber-driver-confirmation-week">Semana ${escapeHtml(uberWeekLabelForItem(item))}</div>
    ${proofUrl ? `<button type="button" class="uber-driver-proof" data-proof-preview="${escapeHtml(proofUrl)}" data-proof-alt="Comprobante semanal de Uber">Ver comprobante de Uber</button>` : ""}
    <div class="uber-decision-title ${approved ? "uber-decision-approved" : "uber-decision-rejected"}">${approved ? "David verificó y confirmó el cierre" : "David rechazó el comprobante"}</div>
    <div class="uber-driver-result-grid">
      <div><span>Ganancias verificadas</span><b>${money(amount)}</b></div>
      <div><span>${uberUsesGrossCashRule(item) ? "Importe completo" : "Explora 50%"}</span><b>${money(uberUsesGrossCashRule(item) ? amount : exploraShare)}</b></div>
      <div><span>Caja chica 5%</span><b>${money(cashboxAmount)}</b></div>
      ${uberUsesGrossCashRule(item) ? "" : `<div><span>Vos conservás 45%</span><b>${money(driverShare)}</b></div>`}
      <div><span>Total para Explora</span><b>${money(impact)}</b></div>
    </div>
    <div class="uber-driver-balance-comparison">
      <div class="is-${before.payer}"><small>SALDO ANTERIOR</small><span>${escapeHtml(before.label)}</span><strong>${money(before.amount)}</strong></div>
      <div class="uber-driver-balance-arrow" aria-hidden="true">↓</div>
      <div class="is-${after.payer}"><small>${approved ? "SALDO ACTUAL" : "SALDO SIN CAMBIOS"}</small><span>${escapeHtml(after.label)}</span><strong>${money(after.amount)}</strong></div>
    </div>
    <p class="uber-driver-confirmation-note">${approved ? "El cierre ya fue aplicado y el comprobante quedó guardado en tu historial." : `${escapeHtml(item.rejectionReason || "El comprobante no pudo verificarse.")} Podés volver a cargar esta semana con una imagen correcta.`}</p>`;
  modal.classList.remove("hidden");
}

function maybeShowUberDriverConfirmation() {
  if (!auth.currentUser || isAdminProfile() || acceptingUberDriverConfirmation) return;
  const modal = $("uberDriverConfirmationModal");
  if (!modal || !modal.classList.contains("hidden")) return;
  const anotherModalOpen = Array.from(document.querySelectorAll(".modal:not(.hidden)"))
    .some(node => node.id !== "uberDriverConfirmationModal");
  if (anotherModalOpen) return;
  const pending = pendingUberDriverConfirmations();
  if (pending.length) renderUberDriverConfirmation(pending[0]);
}

async function confirmUberDriverResult() {
  if (acceptingUberDriverConfirmation || !activeUberDriverConfirmationId || isAdminProfile()) return;
  const item = uberClosures.find(row => row.id === activeUberDriverConfirmationId);
  if (!item) return;
  acceptingUberDriverConfirmation = true;
  if(isPendingAdminUberConfirmation(item)) {
    const actorUid=auth.currentUser?.uid,button=$('confirmUberDriverResult'),status=$('uberDriverConfirmationStatus');
    button.disabled=true;$('deferUberDriverConfirmation').disabled=true;button.textContent='Confirmando…';
    status.textContent='Guardando tu aceptación…';status.className='status';
    try {
      await httpsCallable(functions,'driverConfirmAdminUberWeeklyClosure',{timeout:120000})({closureId:item.id});
      if(auth.currentUser?.uid!==actorUid)return;
      deferredUberDriverConfirmations.add(item.id);
      closeUberDriverConfirmationModal();render();
    } catch(error) {
      if(auth.currentUser?.uid===actorUid){status.textContent=error.message||'No se pudo confirmar. Podés reintentar sin duplicar el importe.';status.className='status error';}
    } finally {acceptingUberDriverConfirmation=false;button.disabled=false;button.textContent='Aceptar';$('deferUberDriverConfirmation').disabled=false;}
    return;
  }
  try {
    localStorage.setItem(uberAdminDecisionStorageKey(item), "seen");
  } catch (_) {}
  closeUberDriverConfirmationModal();
  acceptingUberDriverConfirmation = false;
}

$("confirmUberDriverResult")?.addEventListener("click", confirmUberDriverResult);
$('deferUberDriverConfirmation')?.addEventListener('click',()=>{
  if(acceptingUberDriverConfirmation)return;
  if(activeUberDriverConfirmationId)deferredUberDriverConfirmations.add(activeUberDriverConfirmationId);
  closeUberDriverConfirmationModal();
});


function ensureProofImageViewer() {
  let viewer = $("proofImageViewer");
  if (viewer) return viewer;

  viewer = document.createElement("div");
  viewer.id = "proofImageViewer";
  viewer.className = "proof-image-viewer hidden";
  viewer.setAttribute("role", "dialog");
  viewer.setAttribute("aria-modal", "true");
  viewer.setAttribute("aria-label", "Comprobante ampliado");
  viewer.innerHTML = `
    <button type="button" class="proof-image-viewer-close" aria-label="Cerrar comprobante">×</button>
    <div class="proof-image-viewer-stage">
      <img class="proof-image-viewer-img" alt="Comprobante ampliado">
    </div>`;
  document.body.appendChild(viewer);

  const close = () => closeProofImageViewer();
  viewer.querySelector(".proof-image-viewer-close")?.addEventListener("click", close);
  viewer.addEventListener("click", event => {
    if (event.target === viewer || event.target?.classList?.contains("proof-image-viewer-stage")) close();
  });
  return viewer;
}

function openProofImageViewer(url, alt = "Comprobante ampliado") {
  const safeUrl = String(url || "").trim();
  if (!safeUrl) return;
  const viewer = ensureProofImageViewer();
  const img = viewer.querySelector(".proof-image-viewer-img");
  if (!img) return;

  img.src = safeUrl;
  img.alt = String(alt || "Comprobante ampliado");
  viewer.classList.remove("hidden");
  document.documentElement.classList.add("proof-image-viewer-open");
  document.body.classList.add("proof-image-viewer-open");
  window.setTimeout(() => viewer.querySelector(".proof-image-viewer-close")?.focus({ preventScroll:true }), 30);
}

function closeProofImageViewer() {
  const viewer = $("proofImageViewer");
  if (!viewer || viewer.classList.contains("hidden")) return;
  viewer.classList.add("hidden");
  document.documentElement.classList.remove("proof-image-viewer-open");
  document.body.classList.remove("proof-image-viewer-open");
  const img = viewer.querySelector(".proof-image-viewer-img");
  if (img) img.removeAttribute("src");
}

document.addEventListener("click", event => {
  const trigger = event.target?.closest?.("[data-proof-preview]");
  if (!trigger) return;
  event.preventDefault();
  event.stopPropagation();
  openProofImageViewer(trigger.getAttribute("data-proof-preview"), trigger.getAttribute("data-proof-alt") || "Comprobante ampliado");
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeProofImageViewer();
});

function receiptFooterLabel(item = {}) {
  if (isUberReceipt(item)) return `Semana ${escapeHtml(uberWeekLabelForItem(item))}`;
  if (isCashAdvance(item)) {
    const state = String(item.approvalStatus || item.status || "").toLowerCase();
    if (/pending/.test(state)) return "Pendiente de Admin";
    if (/reject|rechaz/.test(state)) return "Rechazado";
    return advanceRemaining(item) <= 0.5 ? "Adelanto pagado" : "Sin vencimiento";
  }
  const timestamp = recordTimestampMs(item);
  if (!timestamp) return "Ahora";
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString("es-AR", { hour:"2-digit", minute:"2-digit" });
  return recordDayKey(item) === localDayKey()
    ? `Hoy · ${time}`
    : `${date.toLocaleDateString("es-AR", { day:"2-digit", month:"2-digit", year:"2-digit" })} · ${time}`;
}

// Historical balances must come from the operation's saved snapshot. Never
// backfill old receipts from today's balance or count the cashbox detail twice.
function receiptBalanceSnapshot(item = {}) {
  if (item.type === "cash_advance" || Number(item.amountCorrectionCount || 0) > 0 || cashboxIsExcluded(item)) return null;
  const before = item.telegramSettlementBeforeBalance ?? item.settlementBeforeAdminDecision;
  const after = item.telegramSettlementAfterBalance ?? item.settlementAfterAdminDecision;
  const valid = value => (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) && Number.isFinite(Number(value));
  if (!valid(before) || !valid(after)) return null;
  let start = Number(before), finish = Number(after);
  if (item.settlementRuleVersion === "uber_admin_fleet_split_10_v1" && item.method === "uber") {
    const amounts = ExploraUberWeeklyPolicy.calculate({cashAmount:item.cashAmount ?? item.uberCashAmount ?? 0,transferAmount:item.transferAmount ?? item.uberTransferAmount ?? 0});
    const principal = ExploraUberWeeklyPolicy.roundMoney(amounts.balance - amounts.cashbox);
    if (item.type === "cashbox_receipt") start = ExploraUberWeeklyPolicy.roundMoney(start + principal);
    else finish = ExploraUberWeeklyPolicy.roundMoney(start + principal);
    return {before:start,after:finish,movementImpact:ExploraUberWeeklyPolicy.roundMoney(finish-start)};
  }
  if (item.settlementRuleVersion === "net_wallets_cashbox_10_v1") {
    if (!["expense_receipt","expense_reimbursement_receipt"].includes(item.type)) {
      const principal = Number(item._cashboxGrossAmount ?? item.amount) * (item.method === "digital" ? -0.5 : 0.5);
      if (item.type === "cashbox_receipt") start += principal;
      else finish = start + principal;
    }
    return {before:start,after:finish,movementImpact:finish-start};
  }
  const currentFlow = item.settlementRuleVersion === "gross_cash_digital_cashbox_5_v1";
  if (uberUsesGrossCashRule(item) && item.method === "uber") {
    const principal = Number(item.type === "cashbox_receipt" ? item._cashboxGrossAmount : item.amount);
    if (!Number.isFinite(principal)) return null;
    if (item.type === "cashbox_receipt") start += principal;
    else finish = start + principal;
  } else if (currentFlow && ["cash", "digital"].includes(item.method) && !isSettlementAdjustment(item) && !isReimbursementCompensation(item)) {
    const principal = Number(item.type === "cashbox_receipt" ? item._cashboxGrossAmount : item.amount);
    if (!Number.isFinite(principal)) return null;
    const intermediate = start + principal * (item.method === "cash" ? 1 : -1);
    if (item.type === "cashbox_receipt") start = intermediate;
    else finish = intermediate;
  } else if (["gross_expense_reimbursement_50_v1","gross_expense_driver_debit_50_v2","gross_expense_policy_v3"].includes(item.receiptFlowVersion) && ["expense_receipt", "expense_reimbursement_receipt"].includes(item.type)) {
    const grossExpense = Number(item.type === "expense_reimbursement_receipt" ? item._expenseGrossAmount : item.amount);
    if (!Number.isFinite(grossExpense)) return null;
    const intermediate = start + grossExpense * (item.receiptFlowVersion === "gross_expense_reimbursement_50_v1" ? -1 : 1);
    if (item.type === "expense_reimbursement_receipt") start = intermediate;
    else finish = intermediate;
  } else if (item.type === "cashbox_receipt") return null;
  return { before:start, after:finish, movementImpact:finish - start };
}

function receiptBalanceLabel(value) {
  const state = settlementPreviewCopy(value);
  return `${state.label}${state.amount ? ` ${money(state.amount)}` : ""}`;
}

function renderList(containerId, items) {
  const box = $(containerId);
  if (!items.length) {
    box.innerHTML = recentActivitiesMarkup([], {money,timestamp:recordTimestampMs});
    return;
  }

  box.innerHTML = items.map(item => {
    const uberReceipt = isUberReceipt(item);
    const debtCompensation = isReimbursementCompensation(item);
    const cashAdvance = isCashAdvance(item);
    const expenseReceipt = isExpenseReceipt(item);
    const expenseReimbursement = item.type === "expense_reimbursement_receipt";
    const cashboxReceipt = isCashboxReceipt(item);
    const adminDebt = isAdminDebt(item);
    const digitalReceipt = item.method === "digital" && !isSettlementAdjustment(item) && !cashboxReceipt && !debtCompensation && !cashAdvance && !adminDebt;
    const regularCashReceipt = item.method === "cash"
      && !isSettlementAdjustment(item)
      && !adminDebt
      && !debtCompensation
      && !cashAdvance
      && !expenseReceipt
      && !uberReceipt
      && !cashboxReceipt;
    const proofUrl = String(item.proofUrl || item.receiptUrl || "");
    const imageProof = proofUrl && debtProofIsImage(item);
    const proofLabel = cashboxReceipt
      ? "Caja chica"
      : regularCashReceipt
        ? "Cobro en efectivo"
        : debtCompensation
          ? "Comprobante interno"
          : cashAdvance
            ? (/pending/.test(String(item.approvalStatus || item.status || "").toLowerCase()) ? "Esperando Admin" : /reject|rechaz/.test(String(item.approvalStatus || item.status || "").toLowerCase()) ? "Rechazado" : "Aprobado")
            : adminDebt
              ? "Deuda agregada"
              : digitalReceipt
                ? "Cobro digital"
                : expenseReceipt
                  ? "Gasto"
                  : uberReceipt
                    ? "Uber"
                    : isSettlementAdjustment(item)
                      ? (item.internalManagement ? "Gestión" : "Cierre")
                      : "Operación registrada";
    const proof = proofUrl
      ? (imageProof
          ? `<button type="button" class="receipt-proof-thumb" data-proof-preview="${escapeHtml(proofUrl)}" data-proof-alt="Comprobante de ${escapeHtml(item.service || proofLabel)}" aria-label="Ampliar comprobante"><img src="${escapeHtml(proofUrl)}" alt="Comprobante de ${escapeHtml(item.service || proofLabel)}" loading="lazy"></button>`
          : `<a class="receipt-proof-file" target="_blank" rel="noopener" href="${escapeHtml(proofUrl)}" aria-label="Abrir archivo adjunto">PDF</a>`)
      : `<span class="proof internal-proof">${escapeHtml(proofLabel)}</span>`;

    const snapshot = receiptBalanceSnapshot(item);
    const impact = snapshot?.movementImpact || 0;
    const currentRule = item.settlementRuleVersion === "gross_cash_digital_cashbox_5_v1";

    const strip = snapshot
      ? `<div class="movement-balances" aria-label="Saldo histórico de esta operación">
          <div><span>Antes</span><p>${escapeHtml(receiptBalanceLabel(snapshot.before))}</p></div>
          <div><span>Impacto</span><strong class="${expenseReceipt ? "negative" : expenseReimbursement ? "positive" : impact > 0 ? "positive" : impact < 0 ? "negative" : "neutral"}">${impact > 0 ? "+" : impact < 0 ? "−" : ""}${money(Math.abs(impact))}</strong></div>
          <div><span>Después</span><p>${escapeHtml(receiptBalanceLabel(snapshot.after))}</p></div>
        </div>`
      : `<div class="movement-no-snapshot"><span>${cashboxReceipt ? "Incluida en el cobro · a favor de Explora" : cashAdvance ? "Adelanto · cuenta separada" : "Saldo histórico no disponible"}</span><strong>${money(item.amount)}</strong></div>`;
    return `<details class="activity-entry">
      <summary class="activity-row">${activityRowContent(item,{money,timestamp:recordTimestampMs})}</summary>
      <div class="activity-detail">${strip}
        <div class="movement-attachment"><p>${escapeHtml(item.detail || "Operación registrada")}</p>${currentRule && !cashboxIsExcluded(item) && (regularCashReceipt || digitalReceipt) ? `<p>El 100% ${regularCashReceipt ? "del efectivo queda en poder del chofer y suma al saldo" : "del digital lo recibe Explora y resta del saldo"}. La caja chica de 5% se suma una sola vez, en la tarjeta siguiente.</p>` : ""}${proof}${snapshot ? `<small>Saldo positivo: el chofer debe a Explora. Saldo negativo: Explora debe al chofer. Los importes muestran el paso histórico de esta tarjeta.</small>` : ""}</div>
      </div>
    </details>`;
  }).join("");
}

$("receiptsToggle")?.addEventListener("click", () => {
  visibleReceiptCount += RECEIPTS_PAGE_SIZE;
  render();
});

$("receiptSort")?.addEventListener("change", event => {
  receiptSortOrder = event.target.value;
  visibleReceiptCount = RECENT_RECEIPTS_LIMIT;
  render();
});
$("receiptScope")?.addEventListener("change", event => {
  receiptScope = event.target.value === "history" ? "history" : "current";
  visibleReceiptCount = RECENT_RECEIPTS_LIMIT;
  render();
});

let driverProfileOpener = null;
function openDriverProfile(opener) {
  if (!auth.currentUser || isAdminProfile()) return;
  driverProfileOpener = opener;
  $("driverProfileName").textContent = currentProfile?.displayName || auth.currentUser.displayName || "Conductor";
  $("driverProfileModal").classList.remove("hidden");
  $("driverProfileModal").querySelector("[data-close]").focus();
}
$("driverProfileBtn")?.addEventListener("click", event => openDriverProfile(event.currentTarget));
const tripCalendar = mountTripCalendar({
  getUser: () => auth.currentUser ? {uid:auth.currentUser.uid,name:currentDriverName(),isAdmin:isAdminProfile()} : null,
  listenMonth(month, onRows, onError) {
    const {start,end} = monthRange(month);
    return onSnapshot(query(collection(db,"trip_calendar"),
      where("serviceDate",">=",start),where("serviceDate","<",end),orderBy("serviceDate")),
      {includeMetadataChanges:true}, snapshot => onRows(snapshot.docs.map(item => ({
        ...item.data(),id:item.id,pending:item.metadata.hasPendingWrites
      })),{fromCache:snapshot.metadata.fromCache}),onError);
  },
  async saveTrip(input) {
    const user = auth.currentUser;
    if (!user) throw new Error("Iniciá sesión para agendar.");
    const driverName = currentDriverName().slice(0,120);
    const draft = normalizeTripDraft(input);
    const fingerprint = await buildSubmissionFingerprint("calendar",draft);
    const operation = reservePendingOperation("calendar",user.uid,fingerprint);
    const target = doc(db,"trip_calendar",operation.operationId);
    await runTransaction(db,async transaction => {
      const existing = await transaction.get(target);
      if (existing.exists() && existing.data().driverUid !== user.uid) throw new Error("Viaje de otro chofer.");
      if (assertSameCommittedOperation(existing,operation.operationId,fingerprint)) return;
      transaction.set(target,{
        version:"trip_calendar_v1",driverUid:user.uid,driverName,...draft,
        idempotencyKey:operation.operationId,submissionFingerprint:fingerprint,createdAt:serverTimestamp()
      });
    });
    clearPendingOperation("calendar",user.uid,fingerprint,operation.operationId);
  },
  async setTripDeleted(id, deleted) {
    const user = auth.currentUser && {uid:auth.currentUser.uid,isAdmin:isAdminProfile()};
    if (!user || typeof id !== "string" || !id || id.includes("/")) throw new Error("Viaje inválido.");
    return runTransaction(db,async transaction => {
      const target=doc(db,"trip_calendar",id),snapshot=await transaction.get(target);
      if (!snapshot.exists()) {
        if (deleted) return false;
        throw new Error("El viaje ya no está disponible.");
      }
      const trip=snapshot.data();
      if (!canManageTrip(trip,user)) throw Object.assign(new Error("No podés modificar este viaje."),{code:"permission-denied"});
      if (Boolean(trip.deletedAt) === deleted) return false;
      transaction.update(target,deleted ? {deletedAt:serverTimestamp(),deletedBy:user.uid} : {deletedAt:deleteField(),deletedBy:deleteField()});
      return true;
    });
  }
});
$("adminCalendarBtn")?.addEventListener("click",event => tripCalendar.open(event.currentTarget));
let driverScreen = "home";
let walletQueryGeneration = 0;
async function refreshPeriodWallets() {
  const generation = ++walletQueryGeneration;
  $("driverWalletValue").textContent = "…";
  $("exploraWalletValue").textContent = "…";
  try {
    const {data} = await httpsCallable(functions,"getPeriodQuote")({});
    if (generation !== walletQueryGeneration) return;
    $("driverWalletValue").textContent = money(data.summary.netCash);
    $("exploraWalletValue").textContent = money(data.summary.netDigital);
  } catch {
    if (generation !== walletQueryGeneration) return;
    $("driverWalletValue").textContent = "No disponible";
    $("exploraWalletValue").textContent = "No disponible";
  }
}
function showDriverScreen(destination) {
  driverScreen = destination;
  for (const [name, id] of Object.entries({home:"principalView",wallet:"walletView",history:"historyView",period:"periodView"})) {
    $(id).classList.toggle("hidden", name !== destination);
  }
  document.querySelectorAll("[data-driver-nav]").forEach(button => {
    const active = button.dataset.driverNav === (destination === "period" ? "wallet" : "home");
    if (active) button.setAttribute("aria-current","page");
    else button.removeAttribute("aria-current");
  });
  window.scrollTo({top:0,behavior:"instant"});
  if (destination === "wallet") refreshPeriodWallets();
}
document.querySelectorAll("[data-explora-icon]").forEach(el => el.innerHTML = exploraIcon(el.dataset.exploraIcon));
document.querySelectorAll("[data-driver-nav]").forEach(button => button.addEventListener("click", () => {
  if (button.dataset.driverNav === "wallet") periodClose.open();
  else showDriverScreen(button.dataset.driverNav);
}));
$("viewAllActivities").addEventListener("click", () => showDriverScreen("history"));
$("backFromHistory").addEventListener("click", () => showDriverScreen("home"));
$("backFromPeriod").addEventListener("click", () => showDriverScreen("home"));
$("backFromManagement").addEventListener("click", () => showDriverScreen("home"));
$("walletProfile")?.addEventListener("click", event => openDriverProfile(event.currentTarget));
$("walletCalendar").addEventListener("click", event => tripCalendar.open(event.currentTarget));
$("driverProfileModal")?.addEventListener("keydown", event => {
  const close = $("driverProfileModal").querySelector("[data-close]");
  const last = $("logoutBtn");
  if (event.key === "Escape") close.click();
  if (event.key === "Tab" && event.shiftKey && document.activeElement === close) { event.preventDefault(); last.focus(); }
  else if (event.key === "Tab" && !event.shiftKey && document.activeElement === last) { event.preventDefault(); close.focus(); }
});

async function loadProfile(user) {
  const directRefs = [doc(db, "usuarios", user.uid), doc(db, "choferes", user.uid)];
  // Conserva la prioridad histórica, pero un perfil encontrado no tiene que
  // esperar a que termine una consulta secundaria que ya no hace falta.
  const directSnapshots = directRefs.map(profileRef => getDoc(profileRef).catch(() => null));
  for (const pendingSnapshot of directSnapshots) {
    try {
      const snap = await pendingSnapshot;
      if (snap?.exists()) {
        const data = snap.data() || {};
        return {
          ...data,
          driverDocumentId:user.uid,
          username: data.username || data.usuario || user.email?.split("@")[0] || "explora",
          displayName: data.displayName || data.nombre || data.nombreCompleto || user.displayName || user.email?.split("@")[0] || "Explora",
          role: profileRole(data, user),
          active: !(data.active === false || data.activo === false || String(data.estado || "").toLowerCase() === "inactivo")
        };
      }
    } catch (_) {}
  }

  // Only when both direct documents are missing: start the two historical
  // lookups together, but keep the original uid-before-email role priority.
  const byUidTask = getDocs(query(collection(db, "choferes"), where("uid", "==", user.uid), limit(1))).catch(() => null);
  const byEmailTask = user.email
    ? getDocs(query(collection(db, "choferes"), where("email", "==", user.email.toLowerCase()), limit(1))).catch(() => null)
    : Promise.resolve(null);
  try {
    const byUid = await byUidTask;
    if (byUid && !byUid.empty) {
      const data = byUid.docs[0].data() || {};
      return {
        ...data,
        driverDocumentId:byUid.docs[0].id,
        username: data.username || data.usuario || user.email?.split("@")[0] || "explora",
        displayName: data.displayName || data.nombre || data.nombreCompleto || user.displayName || user.email?.split("@")[0] || "Explora",
        role: profileRole(data, user),
        active: !(data.active === false || data.activo === false || String(data.estado || "").toLowerCase() === "inactivo")
      };
    }
  } catch (_) {}

  if (user.email) {
    try {
      const byEmail = await byEmailTask;
      if (byEmail && !byEmail.empty) {
        const data = byEmail.docs[0].data() || {};
        return {
          ...data,
          driverDocumentId:byEmail.docs[0].id,
          username: data.username || data.usuario || user.email.split("@")[0],
          displayName: data.displayName || data.nombre || data.nombreCompleto || user.displayName || user.email.split("@")[0],
          role: profileRole(data, user),
          active: !(data.active === false || data.activo === false || String(data.estado || "").toLowerCase() === "inactivo")
        };
      }
    } catch (_) {}
  }

  return fallbackProfile(user);
}

function subscribeToday(user) {
  if (unsubscribePayments) unsubscribePayments();
  if (unsubscribeExpenses) unsubscribeExpenses();
  if (unsubscribeUber) unsubscribeUber();
  if (unsubscribeDebts) unsubscribeDebts();
  if (unsubscribeDebtPayments) unsubscribeDebtPayments();
  if (unsubscribeAdvances) unsubscribeAdvances();
  advancesLoaded = false;

  const setup = options => subscribeOwnedRecords(user, options);

  unsubscribePayments = setup({
    collectionName:ROOT_COLLECTIONS.payments,
    normalizer:normalizePaymentRecord,
    assign:rows => { payments = rows; }
  });
  unsubscribeExpenses = setup({
    collectionName:ROOT_COLLECTIONS.expenses,
    normalizer:normalizeExpenseRecord,
    assign:rows => { expenses = rows; }
  });
  unsubscribeUber = setup({
    collectionName:ROOT_COLLECTIONS.uber,
    normalizer:normalizeUberRecord,
    assign:rows => { uberClosures = rows.filter(item => item.noData !== true); },
    afterRender:() => { if (!$("uberModal")?.classList.contains("hidden")) renderUberWeekSelector(); }
  });
  unsubscribeDebts = setup({
    collectionName:ROOT_COLLECTIONS.debts,
    normalizer:normalizeDebtRecord,
    assign:rows => { debts = rows.filter(item => item.amount > 0); }
  });
  unsubscribeDebtPayments = setup({
    collectionName:ROOT_COLLECTIONS.debtPayments,
    normalizer:normalizeDebtPaymentRecord,
    assign:rows => { debtPayments = rows; }
  });
  unsubscribeAdvances = setup({
    collectionName:ROOT_COLLECTIONS.advances,
    normalizer:normalizeAdvanceRecord,
    assign:rows => {
      advances = rows.filter(item => item.type === "cash_advance" || item.loanType === "cash_advance");
      advancesLoaded = true;
    }
  });
}

function isAdminProfile() {
  return EXPLORA_ADMIN_UIDS.has(auth.currentUser?.uid || "") || currentProfile?.role === "admin";
}

function applyRoleUI() {
  const admin = isAdminProfile();
  $("app").classList.toggle("driver-view", !admin);
  resetTeamRealtimeDisclosure();
  $("driverDashboard")?.classList.toggle("hidden", admin);
  $("adminDashboard")?.classList.toggle("hidden", !admin);
  // En Admin, el único botón de salida queda dentro del panel para evitar duplicados.
  $("logoutBtn")?.classList.toggle("hidden", admin);

  // Main unificado v71: algunos controles históricos ya no existen en el HTML.
  // Todos los accesos visuales de este cambio deben tolerar que el elemento haya
  // sido retirado para no interrumpir el arranque ni dejar el splash en Cargando.
  const closeDayButton = $("closeDayBtn");
  if (closeDayButton) closeDayButton.setAttribute("aria-label", admin ? "Gestionar cierres" : "Gestión");
  if (admin && closeDayButton) closeDayButton.disabled = false;
  $("addDebtBtn")?.classList.toggle("hidden", !admin);
  $("advanceBox")?.classList.toggle("hidden", admin);
}


function adminDriverLabel(driver = {}) {
  return String(driver.displayName || driver.nombreCompleto || driver.nombre || driver.username || driver.usuario || "Chofer").trim() || "Chofer";
}

function adminDriverIsActive(driver = {}) {
  const state = String(driver.status || driver.estado || "").trim().toLowerCase();
  return driver.active !== false
    && driver.activo !== false
    && driver.deleted !== true
    && driver.isDeleted !== true
    && driver.eliminado !== true
    && !/inactiv|disabled|eliminad|deleted/.test(state);
}

function teamRealtimeDriverLabel(row = {}) {
  return String(row.driverName || row.displayName || row.nombre || row.username || "").trim();
}

function teamRealtimeHasValidDriver(row = {}) {
  return Boolean(teamRealtimeDriverLabel(row));
}

function setTeamRealtimeExpanded(expanded = false) {
  const card = document.querySelector(".team-realtime-card");
  const button = $("teamRealtimeToggle");
  if (!card || !button) return;
  card.classList.toggle("is-collapsed", !expanded);
  button.textContent = expanded ? "Cerrar choferes" : "Abrir choferes";
  button.setAttribute("aria-expanded", expanded ? "true" : "false");
}

function resetTeamRealtimeDisclosure() {
  setTeamRealtimeExpanded(false);
}

function teamRealtimeSignedBalance(row = {}) {
  const explicit = Number(row.settlementBalance);
  if (Number.isFinite(explicit)) return Math.abs(explicit) > 0.5 ? explicit : 0;
  const amount = Math.max(0, Number(row.amount || 0));
  const direction = String(row.direction || "").toLowerCase();
  if (direction === "driver_to_explora") return amount;
  if (direction === "explora_to_driver") return -amount;
  return 0;
}

function teamRealtimeIsCurrentDriver(row = {}) {
  const uid = String(auth.currentUser?.uid || "");
  if (!uid) return false;
  return [row.driverUid, row.profileDocumentId, row.driverId]
    .map(value => String(value || ""))
    .includes(uid);
}

function renderTeamRealtimeList() {
  const box = $("teamRealtimeList");
  if (!box) return;

  const rows = teamRealtimeBalances
    .filter(row => row.active !== false)
    .filter(teamRealtimeHasValidDriver)
    .sort((a, b) => teamRealtimeDriverLabel(a).localeCompare(teamRealtimeDriverLabel(b), "es", { sensitivity:"base" }));

  if (!rows.length) {
    box.innerHTML = teamRealtimeLoadError
      ? `<div class="team-realtime-empty error">${escapeHtml(teamRealtimeLoadError)}</div>`
      : `<div class="team-realtime-empty">Preparando saldos en tiempo real…</div>`;
    return;
  }

  box.innerHTML = rows.map(row => {
    const balance = teamRealtimeSignedBalance(row);
    const amount = Math.abs(balance);
    const stateClass = balance > 0.5 ? "driver-owes" : balance < -0.5 ? "explora-owes" : "balanced";
    const label = balance > 0.5
      ? "Chofer debe"
      : balance < -0.5
        ? "Explora debe"
        : "Cuentas equilibradas";
    const currentClass = teamRealtimeIsCurrentDriver(row) ? "is-current-driver" : "";
    return `<article class="team-driver-row ${stateClass} ${currentClass}">
      <strong class="team-driver-name">${escapeHtml(teamRealtimeDriverLabel(row))}</strong>
      <div class="team-driver-balance">
        <span>${label}</span>
        <b>${money(amount)}</b>
      </div>
    </article>`;
  }).join("");
}

function unsubscribeTeamRealtimeDashboard() {
  if (unsubscribeTeamRealtimeBalances) {
    try { unsubscribeTeamRealtimeBalances(); } catch (_) {}
  }
  unsubscribeTeamRealtimeBalances = null;
}

function subscribeTeamRealtimeDashboard() {
  unsubscribeTeamRealtimeDashboard();
  const generation = authGeneration;
  teamRealtimeLoadError = "";
  renderTeamRealtimeList();

  unsubscribeTeamRealtimeBalances = onSnapshot(
    collection(db, TEAM_REALTIME_BALANCES_COLLECTION),
    snapshot => {
      if (generation !== authGeneration) return;
      teamRealtimeBalances = snapshot.docs.map(document => ({ id:document.id, ...document.data() }));
      teamRealtimeLoadError = "";
      scheduleDashboardRender(renderTeamRealtimeList);
      scheduleDashboardRender(renderAdminDashboardUpdates);
    },
    error => {
      if (generation !== authGeneration) return;
      console.error("No se pudieron sincronizar los saldos del equipo:", error);
      teamRealtimeLoadError = "No se pudieron cargar los saldos en tiempo real.";
      renderTeamRealtimeList();
    }
  );

  ensureTeamRealtimeBalancesCallable({})
    .catch(error => {
      if (generation !== authGeneration) return;
      console.warn("No se pudo inicializar Tiempo real:", error);
      if (!teamRealtimeBalances.length) {
        teamRealtimeLoadError = "No se pudieron preparar los saldos en tiempo real.";
        renderTeamRealtimeList();
      }
    });
}

function unsubscribeOwnProfileDashboard() {
  if (unsubscribeOwnProfileStatus) {
    try { unsubscribeOwnProfileStatus(); } catch (_) {}
  }
  unsubscribeOwnProfileStatus = null;
  disabledProfileSignoutInProgress = false;
}

function subscribeOwnProfileDashboard(user) {
  unsubscribeOwnProfileDashboard();
  const generation = authGeneration;
  if (!user?.uid || EXPLORA_ADMIN_UIDS.has(user.uid)) return;
  unsubscribeOwnProfileStatus = onSnapshot(doc(db, "choferes", user.uid), async snapshot => {
    if (generation !== authGeneration || auth.currentUser?.uid !== user.uid) return;
    if (!snapshot.exists() || adminDriverIsActive(snapshot.data() || {}) || disabledProfileSignoutInProgress) return;
    disabledProfileSignoutInProgress = true;
    try {
      await signOut(auth);
      $("loginStatus").textContent = "Este usuario fue inhabilitado por el administrador.";
      $("loginStatus").className = "status error";
    } catch (error) {
      console.error("No se pudo cerrar la sesión inhabilitada:", error);
      disabledProfileSignoutInProgress = false;
    }
  }, error => {
    console.warn("No se pudo vigilar el estado del chofer:", error);
  });
}

function adminDriverIsAdministrator(driver = {}) {
  const role = String(driver.role || driver.rol || "").trim().toLowerCase();
  return EXPLORA_ADMIN_UIDS.has(String(driver.id || driver.uid || driver.authUid || ""))
    || ["admin", "administrador", "owner", "superadmin"].includes(role);
}

function adminDriverIdentitySet(driver = {}) {
  const values = [
    driver.id, driver.uid, driver.authUid, driver.firebaseUid, driver.userId,
    driver.driverUid, driver.driverId, driver.choferUid, driver.choferId,
    driver.profileId, driver.profileDocumentId, driver.usuario, driver.username,
    driver.usuarioNormalizado, driver.email, driver.authEmail, driver.contactEmail,
    driver.correo
  ];
  return new Set(values.map(value => String(value || "").trim().toLowerCase()).filter(Boolean));
}

function adminRecordIdentityValues(item = {}) {
  const values = [
    item.driverUid, item.choferUid, item.uid, item.ownerUid, item.driverId, item.choferId,
    item.driver_id, item.chofer_id, item.userUid, item.userId, item.ownerId,
    item.conductorUid, item.conductorId, item.assignedDriverUid,
    item.enteredOnBehalfOf, item.simulationDriverUid, item.operatorUid
  ];
  return values.map(value => String(value || "").trim().toLowerCase()).filter(Boolean);
}

function adminRecordBelongsToDriver(item = {}, driver = {}) {
  const aliases = adminDriverIdentitySet(driver);
  const ownershipValues = adminRecordIdentityValues(item);
  if (ownershipValues.length) return ownershipValues.some(value => aliases.has(value));

  // Solo para históricos sin UID: usar el nombre como último recurso.
  const driverNames = new Set([
    driver.displayName, driver.nombreCompleto, driver.nombre
  ].map(value => String(value || "").trim().toLowerCase()).filter(Boolean));
  const recordNames = [
    item.operatorName, item.driverName, item.choferNombre, item.nombreChofer
  ].map(value => String(value || "").trim().toLowerCase()).filter(Boolean);
  return recordNames.some(value => driverNames.has(value));
}

function adminScopedRecordOwner(item = {}, drivers = adminDrivers.filter(driver => !adminDriverIsAdministrator(driver))) {
  const explicit = String(item.driverUid || '').trim().toLowerCase();
  const matches = explicit
    ? drivers.filter(driver => adminDriverIdentitySet(driver).has(explicit))
    : drivers.filter(driver => adminRecordBelongsToDriver(item, driver));
  return matches.length === 1 ? matches[0] : null;
}
function adminScopedRecordBelongsToDriver(item, driver) {
  return Boolean(driver?.id && adminScopedRecordOwner(item)?.id === driver.id);
}

function adminClosurePaymentUid(item = {}) {
  const owner = adminScopedRecordOwner(item);
  const uid = String(item.operatorUid || item.driverUid || item.choferUid || item.uid || '').trim();
  if (!owner || !uid || !adminDriverIdentitySet(owner).has(uid.toLowerCase())) {
    throw new Error('El cierre tiene datos de chofer contradictorios o incompletos. Revisá el registro antes de confirmar.');
  }
  return uid;
}

function adminBillingBaselineForDriver(driver = {}) {
  return adminAllClosures
    .filter(item => adminRecordBelongsToDriver(item, driver))
    .filter(closureUsesCutoff)
    .filter(item => closureKind(item) === "facturacion")
    .map(closureCutoffMs)
    .filter(Boolean)
    .sort((a, b) => b - a)[0] || 0;
}

function adminBillingBalanceForDriver(driver = {}) {
  const baseline = adminBillingBaselineForDriver(driver);
  const adminDebtTotal = adminDebts
    .filter(item => adminRecordBelongsToDriver(item, driver))
    .filter(item => !movementIsDeleted(item) && debtImpactsSettlement(item))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const driverPayments = adminPayments
    .filter(item => adminRecordBelongsToDriver(item, driver))
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > baseline);

  const driverUber = adminUberClosures
    .filter(item => adminRecordBelongsToDriver(item, driver))
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > baseline);

  const driverExpenses = adminExpenses
    .filter(item => adminRecordBelongsToDriver(item, driver))
    .filter(item => !movementIsDeleted(item))
    .filter(item => recordTimestampMs(item) > baseline);

  // Mismo anclaje que ve el chofer: si existe una compensación histórica con
  // `settlementAfter`, esa fotografía es el saldo autoritativo que Telegram informó.
  // Después de ella solo se agregan movimientos realmente posteriores.
  const legacyAnchor = latestReimbursementSettlementAnchor(driverPayments, baseline);
  if (legacyAnchor) {
    const postAnchor = settlementMovementDeltaSince(
      legacyAnchor.timestamp,
      driverPayments,
      driverUber,
      driverExpenses
    );
    const anchoredBalance = legacyAnchor.balance + postAnchor.delta + adminDebtTotal;
    return Math.abs(anchoredBalance) > 0.5 ? roundBalanceForFleet(anchoredBalance,driverUber,legacyAnchor.timestamp) : 0;
  }

  const cashRevenue = driverPayments
    .filter(item => item.method === "cash" && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const cashboxEligibleCash = driverPayments
    .filter(item => item.method === "cash" && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .filter(item => !cashboxIsExcluded(item))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const digitalRevenue = driverPayments
    .filter(item => item.method === "digital" && !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const driverPaid = driverPayments
    .filter(item => isSettlementAdjustment(item) && item.adjustmentDirection === "driver_to_explora")
    .reduce((sum, item) => sum + (Math.max(0, Number(item.amount || 0) - Number(item.advanceRepaymentAmount || 0)) - Number(item.periodDebtSettlementAmount || 0)), 0);

  const exploraPaid = driverPayments
    .filter(item => isSettlementAdjustment(item) && item.adjustmentDirection === "explora_to_driver")
    .reduce((sum, item) => sum + Number(item.amount || 0) + Number(item.periodDebtSettlementAmount || 0), 0);

  const activeUber = driverUber.filter(uberImpactsSettlement);
  const uberPrincipalExtra = uberGrossPrincipalDelta(activeUber);
  const uberCashRevenue = activeUber.reduce((sum, item) => sum + uberCashRevenueOf(item), 0);
  const uberTransferRevenue = activeUber.reduce((sum, item) => sum + uberTransferRevenueOf(item), 0);

  const automaticExpenseImpact = automaticExpenseBillingImpactTotal(driverExpenses, baseline);
  const cashBox = (cashboxEligibleCash + uberCashRevenue) * 0.05 + digitalCashboxAmount(driverPayments) + newCashboxSupplement(driverPayments, activeUber);
  const balance = (cashRevenue * 0.50) + (uberCashRevenue * 0.50 + uberPrincipalExtra) + cashBox + adminDebtTotal
    - (digitalRevenue * 0.50) - (uberTransferRevenue * 0.50)
    - automaticExpenseImpact - driverPaid + exploraPaid + grossFlowPrincipalDelta(driverPayments);
  return Math.abs(balance) > 0.5 ? roundBalanceForFleet(balance,activeUber,baseline) : 0;
}

function adminOpenDebtItemsForDriver(driver = {}) {
  return adminDebts
    .filter(item => adminScopedRecordBelongsToDriver(item, driver))
    .filter(item => !movementIsDeleted(item))
    .filter(item => debtImpactsSettlement(item))
    .filter(item => Number(item.amount || 0) > 0.5)
    .sort((a, b) => recordTimestampMs(a) - recordTimestampMs(b));
}

function adminOpenDebtTotalForDriver(driver = {}) {
  return adminOpenDebtItemsForDriver(driver).reduce((sum, item) => sum + Number(item.amount || 0), 0);
}

function adminDriverById(driverId = "") {
  return adminDrivers.find(driver => String(driver.id) === String(driverId)) || null;
}

function renderAdminDriverOptions() {
  const drivers = adminDrivers
    .filter(driver => !adminDriverIsAdministrator(driver))
    .sort((a, b) => adminDriverLabel(a).localeCompare(adminDriverLabel(b), "es", { sensitivity: "base" }));

  const historicalOptions = drivers.map(driver => {
    const inactive = !adminDriverIsActive(driver);
    return `<option value="${escapeHtml(driver.id)}">${escapeHtml(adminDriverLabel(driver))}${inactive ? " · inactivo" : ""}</option>`;
  }).join("");

  const activeOptions = drivers.filter(adminDriverIsActive).map(driver =>
    `<option value="${escapeHtml(driver.id)}">${escapeHtml(adminDriverLabel(driver))}</option>`
  ).join("");

  [
    ["editDriverSelect", activeOptions],
    ["deleteDriverSelect", activeOptions],
    ["debtDriver", activeOptions ? activeOptions+'<option value="__all__">Todos los choferes activos · Deuda 100% grupal</option>' : activeOptions],
    ["adjustmentDriver", activeOptions],
    ["adminExpenseDriver", activeOptions],
    ["historyDriver", historicalOptions],
    ["movementDriver", historicalOptions]
  ].forEach(([id, options]) => {
    const select = $(id);
    if (!select) return;
    const previous = select.dataset.driverScope || select.value;
    select.innerHTML = options || `<option value="">No hay choferes disponibles</option>`;
    if (previous && Array.from(select.options).some(option => option.value === previous)) select.value = previous;
  });

}

function renderAdminDriverList() {
  if (!isAdminProfile()) return;
  renderAdminDriverOptions();
  adminWorkspace?.refresh();
}

// The selected card owns each opened form, even if live snapshots refresh options.
let adminClosureScopeUid = '';
function lockAdminDriverSelection(selectId, driverUid = '') {
  const select = $(selectId);
  if (!select) return;
  const driver = driverUid ? adminDriverById(driverUid) : null;
  if (driverUid && !driver) throw new Error('El chofer ya no está disponible.');
  select.dataset.driverScope = driver?.id || '';
  select.disabled = Boolean(driver);
  if (driver) select.value = driver.id;
}
function driverFromAdminControl(selectId) {
  const select = $(selectId);
  if (!select || (select.dataset.driverScope && select.value !== select.dataset.driverScope)) return null;
  return adminDriverById(select.value);
}
function adminScopedDriver() {
  return adminDriverById(adminWorkspace?.getSelectedDriverUid?.() || '');
}
function adminReceiptWaiver(actor, atMs = Date.now()) {
  if (!actor?.uid || auth.currentUser?.uid !== actor.uid || !isAdminProfile()) throw new Error('Solo administración puede registrar sin comprobante.');
  return {receiptStatus:'waived_by_admin',receiptRequired:false,receiptWaived:true,
    receiptWaivedByUid:actor.uid,receiptWaivedByRole:'admin',
    receiptWaivedAt:serverTimestamp(),receiptWaivedAtMs:atMs};
}
function syncAdminReceiptChoice(checkId, fileId) {
  const check = $(checkId), input = $(fileId);
  if (!check || !input) return;
  const waived = isAdminProfile() && check.checked;
  input.required = !waived;
  input.disabled = waived;
  if (waived) input.value = '';
}
for (const [checkId,fileId] of [['adminExpenseNoReceipt','adminExpenseProof'],['adjustmentNoReceipt','adjustmentProof'],['adminCloseNoReceipt','adminCloseProof'],['debtNoReceipt','debtProof']]) {
  $(checkId)?.addEventListener('change',()=>syncAdminReceiptChoice(checkId,fileId));
}

function renderAdminHistory() {
  const box = $("adminHistoryList");
  if (!box) return;
  const driver = driverFromAdminControl("historyDriver");
  if (!driver) {
    box.innerHTML = `<div class="admin-empty">Seleccioná un chofer.</div>`;
    return;
  }

  const rows = [];

  adminPayments
    .filter(item => adminScopedRecordBelongsToDriver(item, driver))
    .filter(item => isSettlementAdjustment(item))
    .forEach(item => rows.push({
      kind: "Ajuste",
      title: item.adjustmentDirection === "driver_to_explora" ? "Chofer pagó a Explora" : "Explora pagó al chofer",
      amount: Number(item.amount || 0),
      detail: item.detail || item.notes || "",
      proofUrl: item.proofUrl || "",
      createdAt: recordTimestampMs(item),
      className: "adjustment",
      visualMovementColor: movementColor(item)
    }));

  adminDebts
    .filter(item => adminScopedRecordBelongsToDriver(item, driver))
    .forEach(item => rows.push({
      kind: "Deuda",
      title: movementIsDeleted(item) || Number(item.amount || 0) <= 0.5 ? "Deuda cerrada / anulada" : "Deuda agregada",
      amount: Number(item.amount || 0),
      originalAmount: Number(item.totalAmount || item.amount || 0),
      detail: item.detail || item.reason || "",
      proofUrl: item.proofUrl || "",
      createdAt: recordTimestampMs(item),
      className: "debt",
      debtId: item.id,
      canAnnul: !movementIsDeleted(item) && Number(item.amount || 0) > 0.5 && String(item.type || item.debtType || "") === "admin_debt"
    }));

  adminDebtPayments
    .filter(item => adminScopedRecordBelongsToDriver(item, driver))
    .forEach(item => rows.push({
      kind: "Pago de deuda",
      title: "Pago registrado",
      amount: Number(item.amount || 0),
      detail: item.detail || item.notes || "",
      proofUrl: item.proofUrl || item.receiptUrl || "",
      createdAt: recordTimestampMs(item),
      className: "debt-payment"
    }));

  adminAllClosures
    .filter(item => adminScopedRecordBelongsToDriver(item, driver))
    .filter(item => closureKind(item) === "facturacion")
    .forEach(item => rows.push({
      kind: "Cierre",
      title: item.direction === "driver_pays_explora" ? "Cierre · paga chofer" : item.direction === "explora_pays_driver" ? "Cierre · paga Explora" : "Cierre de facturación",
      amount: Number(item.settlementAmount || item.requestedAmount || 0),
      detail: String(item.status || item.estado || ""),
      proofUrl: item.proofUrl || "",
      createdAt: recordTimestampMs(item),
      className: "closure",
      visualMovementColor: movementColor(item)
    }));

  rows.sort((a, b) => b.createdAt - a.createdAt);
  const visible = rows.slice(0, 40);

  if (!visible.length) {
    box.innerHTML = `<div class="admin-empty">Todavía no hay movimientos para ${escapeHtml(adminDriverLabel(driver))}.</div>`;
    return;
  }

  box.innerHTML = visible.map(item => {
    const date = item.createdAt
      ? new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(item.createdAt))
      : "Sin fecha";
    return `<article class="admin-history-item ${item.className}" data-movement-color="${item.visualMovementColor || ""}">
      <div class="admin-history-top"><span>${escapeHtml(item.kind)}</span><b>${money(item.amount || item.originalAmount || 0)}</b></div>
      <strong>${escapeHtml(item.title)}</strong>
      ${item.detail ? `<p>${escapeHtml(item.detail)}</p>` : ""}
      <div class="admin-history-foot">
        <small>${escapeHtml(date)}</small>
        <div>
          ${item.proofUrl ? `<a href="${item.proofUrl}" target="_blank" rel="noopener">Ver comprobante</a>` : ""}
          ${item.canAnnul ? `<button type="button" data-annul-debt="${escapeHtml(item.debtId)}">Anular deuda</button>` : ""}
        </div>
      </div>
    </article>`;
  }).join("");

  box.querySelectorAll("[data-annul-debt]").forEach(button => {
    button.addEventListener("click", () => annulAdminDebt(button.dataset.annulDebt));
  });
}

function adminDashboardFinancialReady() {
  return [...ADMIN_REQUIRED_SNAPSHOT_KEYS].every(key => adminSnapshotReady.has(key));
}

function refreshOpenAdminUberCalculation() {
  if (adminPendingAction?.kind !== "uber_request") return;
  const modal = $("adminPendingActionModal");
  if (!modal || modal.classList.contains("hidden")) return;
  renderAdminUberCalculation(adminPendingAction.item || {});
}

function unsubscribeAdminDashboard() {
  alertsView?.dispose();
  alertsView=alertsRequest=null;
  if (typeof opsSalidasBoard !== "undefined") opsSalidasBoard?.stop();
  adminWorkspace?.reset();
  uberFleetWorkspace?.reset();
  adminUberLiquidationWorkspace?.reset();
  adminUnsubscribers.forEach(unsubscribe => {
    try { unsubscribe?.(); } catch (_) {}
  });
  adminUnsubscribers = [];
  adminDriverCashboxes = [];
  adminDriverCashboxClosures = [];
  adminAssignedVehicles = [];
  adminSnapshotReady.clear();
}

function renderAdminDashboardUpdates() {
  if (!auth.currentUser || !isAdminProfile()) return;
  if(dashboardLoad?.compact){
    adminWorkspace?.refresh();
    showAdminClosures();
    return;
  }
  const uberEntry = $("adminUberLiquidationBtn");
  if (uberEntry) {
    uberEntry.disabled = !adminDashboardFinancialReady();
    uberEntry.title = uberEntry.disabled ? "Sincronizando los datos de los choferes" : "Cargar el cierre semanal conciliado de Fleet";
  }
  if (typeof opsSalidasBoard !== "undefined") opsSalidasBoard?.refresh();
  if (!dashboardLoad?.complete()) {
    adminWorkspace?.refresh();
    $("adminDriverList").innerHTML = `<div class="admin-driver-empty">${dashboardLoad?.errors.size ? "No se pudieron cargar los saldos. Recargá para volver a intentar." : "Consultando los saldos del equipo…"}</div>`;
    return;
  }
  renderAdminDriverList();
  showAdminClosures();
  if(!$('adminDigitalExpenseModal').classList.contains('hidden')&&!$('saveAdminDigitalExpense').disabled)renderAdminExpenseResponsibility();
  renderGroupDebtPreview();
  renderAdminClosures();
  refreshOpenAdminUberCalculation();
  maybeShowAdminPendingAction();
  if (!$("adminHistoryModal")?.classList.contains("hidden")) renderAdminHistory();
  if (!$("adminMovementsModal")?.classList.contains("hidden")) renderAdminFinancialMovements();
}

function subscribeAdminDashboard() {
  if (!isAdminProfile()) return;
  unsubscribeAdminDashboard();

  const load = dashboardLoad;
  const generation = authGeneration;
  const listen = (collectionName, normalize, assign) => {
    let rows = null;
    const readRow = d => normalize ? normalize(d.id, d.data()) : ({ id:d.id, ...d.data() });
    const stop = onSnapshot(collection(db, collectionName), { includeMetadataChanges:true }, snap => {
      if (generation !== authGeneration || load !== dashboardLoad) return;
      const changes = snap.docChanges();
      const changed = !rows || changes.length > 0 || rows.length !== snap.size;
      const wasReady = load.complete();
      load.update(collectionName, snap.metadata.fromCache);
      if (!snap.metadata.fromCache) adminSnapshotReady.add(collectionName);
      if (changed) {
        // The first result is complete. Later Firestore changes have positions
        // relative to the previous result, in the order in which they apply.
        if (!rows || !changes.length || changes.length >= snap.size ||
            !Number.isInteger(changes[0].newIndex)) {
          rows = snap.docs.map(readRow);
        } else {
          rows = rows.slice();
          for (const {type, doc, oldIndex, newIndex} of changes) {
            if (type === 'modified' && oldIndex === newIndex) {
              rows[newIndex] = readRow(doc);
            } else {
              if (oldIndex >= 0) rows.splice(oldIndex, 1);
              if (newIndex >= 0) rows.splice(newIndex, 0, readRow(doc));
            }
          }
        }
        assign(rows);
        adminWorkspace?.invalidateDocuments();
      }
      if (changed || wasReady !== load.complete()) scheduleDashboardRender(renderAdminDashboardUpdates);
    }, err => {
      if (generation !== authGeneration || load !== dashboardLoad) return;
      load.update(collectionName, false, true);
      scheduleDashboardRender(renderAdminDashboardUpdates);
      console.error(`Admin snapshot ${collectionName}:`, err);
      const box = $("adminDriverList");
      if (box) box.innerHTML = `<div class="admin-driver-empty error">No se pudieron cargar los datos del administrador.</div>`;
    });
    adminUnsubscribers.push(stop);
  };

  listen("choferes", null, rows => { adminDrivers = rows; });
  listen("driver_cashboxes", null, rows => { adminDriverCashboxes = rows; });
  listen("driver_cashbox_closures", null, rows => { adminDriverCashboxClosures = rows; });
  if(load.compact){
    // The review screen can be used immediately even if the fleet is unavailable.
    adminUnsubscribers.push(onSnapshot(collection(db,'vehiculos'),snap=>{
      if(generation!==authGeneration||load!==dashboardLoad)return;
      adminAssignedVehicles=snap.docs.map(d=>({...d.data(),id:d.id}));
      scheduleDashboardRender(renderAdminDashboardUpdates);
    },()=>{}));
    return;
  }
  listen(ROOT_COLLECTIONS.payments, normalizePaymentRecord, rows => { adminPayments = rows; });
  listen(ROOT_COLLECTIONS.expenses, normalizeExpenseRecord, rows => { adminExpenses = rows; });
  listen(ROOT_COLLECTIONS.uber, normalizeUberRecord, rows => { adminUberClosures = rows; });
  listen(ROOT_COLLECTIONS.closures, normalizeClosureRecord, rows => {
    adminAllClosures = [...rows].sort((a, b) => recordTimestampMs(b) - recordTimestampMs(a));
    closures = [...adminAllClosures];
  });
  listen(ROOT_COLLECTIONS.debts, normalizeDebtRecord, rows => { adminDebts = rows; });
  listen(ROOT_COLLECTIONS.debtPayments, normalizeDebtPaymentRecord, rows => { adminDebtPayments = rows; });
  listen(ROOT_COLLECTIONS.advances, normalizeAdvanceRecord, rows => { adminAdvances = rows; });
  adminUnsubscribers.push(onSnapshot(collection(db,'driver_monthly_invoices'),()=>{
    if(generation===authGeneration&&load===dashboardLoad)adminWorkspace?.invalidateDocuments();
  },()=>{if(generation===authGeneration)adminWorkspace?.invalidateDocuments();}));
}


function adminFinancialMovementRows() {
  const driver = driverFromAdminControl("movementDriver");
  if (!driver) return [];
  const filter = $("movementTypeFilter")?.value || "all";
  const rows = [];

  if (filter === "all" || filter === "cobro") {
    adminPayments
      .filter(item => adminScopedRecordBelongsToDriver(item, driver))
      .filter(item => !movementIsDeleted(item))
      .filter(item => !isSettlementAdjustment(item) && !isReimbursementCompensation(item))
      .filter(item => item.method === "cash" || item.method === "digital")
      .forEach(item => rows.push({
        id:item.id,
        type:"cobro",
        label:item.method === "cash" ? "Cobro en efectivo" : "Cobro digital",
        amount:Number(item.amount || 0),
        detail:item.detail || item.notes || item.service || "",
        createdAt:recordTimestampMs(item),
        method:item.method,
        visualMovementColor:movementColor(item),
        proofUrl:item.proofUrl || item.receiptUrl || ""
      }));
  }

  if (filter === "all" || filter === "gasto") {
    adminExpenses
      .filter(item => adminScopedRecordBelongsToDriver(item, driver))
      .filter(item => !movementIsDeleted(item))
      .forEach(item => rows.push({
        id:item.id,
        type:"gasto",
        label:"Gasto",
        amount:Number(item.amount || 0),
        detail:item.detail || item.notes || item.expenseType || "",
        createdAt:recordTimestampMs(item),
        method:"expense",
        visualMovementColor:movementColor({...item, method:"expense"}, {expensePolicy:ExploraExpensePolicy}),
        proofUrl:item.proofUrl || item.receiptUrl || ""
      }));
  }

  if (filter === "all" || filter === "uber") {
    adminUberClosures.filter(item => adminScopedRecordBelongsToDriver(item,driver))
      .filter(item => !movementIsDeleted(item)).forEach(item => rows.push({
        id:item.id,type:"uber",label:"Liquidación Uber",amount:uberGrossRevenueOf(item),
        detail:uberWeekLabelForItem(item),createdAt:recordTimestampMs(item),method:"cash",proofUrl:recordProofUrl(item)
      }));
  }

  return rows.sort((a,b)=>b.createdAt-a.createdAt).slice(0, 80);
}

function renderAdminFinancialMovements() {
  const box = $("adminMovementList");
  if (!box) return;
  const driver = driverFromAdminControl("movementDriver");
  if (!driver) {
    box.innerHTML = `<div class="admin-empty">Seleccioná un chofer.</div>`;
    return;
  }
  const rows = adminFinancialMovementRows();
  if (!rows.length) {
    box.innerHTML = `<div class="admin-empty">No hay movimientos para ${escapeHtml(adminDriverLabel(driver))}.</div>`;
    return;
  }
  box.innerHTML = rows.map(item => {
    const when = item.createdAt ? new Date(item.createdAt).toLocaleString("es-AR", { dateStyle:"short", timeStyle:"short" }) : "";
    return `<article class="admin-movement-item" data-movement-color="${item.visualMovementColor || ""}">
      <div class="admin-history-top"><span>${escapeHtml(item.label)}</span><b>${money(item.amount)}</b></div>
      <strong>${escapeHtml(item.detail || "Sin detalle")}</strong>
      <div class="admin-history-foot">
        <div><small>${escapeHtml(when)}</small>${item.proofUrl ? `<a target="_blank" rel="noopener" href="${item.proofUrl}">Comprobante</a>` : ""}</div>
        <div class="admin-movement-actions">
          ${item.type === "uber" ? "" : `<button type="button" data-edit-financial="${escapeHtml(item.id)}" data-financial-type="${item.type}" data-financial-amount="${item.amount}" data-financial-color="${item.visualMovementColor || ""}">Modificar</button>`}
          <button type="button" class="danger" data-delete-financial="${escapeHtml(item.id)}" data-financial-type="${item.type}">Eliminar</button>
        </div>
      </div>
    </article>`;
  }).join("");

  box.querySelectorAll("[data-edit-financial]").forEach(button => {
    button.addEventListener("click", () => openAdminFinancialEdit({
      id:button.dataset.editFinancial,
      type:button.dataset.financialType,
      amount:Number(button.dataset.financialAmount || 0),
      visualMovementColor:button.dataset.financialColor || ""
    }));
  });
  box.querySelectorAll("[data-delete-financial]").forEach(button => {
    button.addEventListener("click", () => deleteAdminFinancialMovement(button.dataset.financialType, button.dataset.deleteFinancial));
  });
}

function openAdminFinancialEdit(item = {}) {
  const driver = driverFromAdminControl("movementDriver");
  if (!driver || !item.id) return;
  $("financialEditModal").dataset.movementColor = ["green","red"].includes(item.visualMovementColor) ? item.visualMovementColor : "";
  $("financialEditDocumentId").value = item.id;
  $("financialEditType").value = item.type;
  $("financialEditDriverId").value = driver.id;
  setMoneyInput("financialEditAmount", item.amount || 0);
  $("financialEditReason").value = "";
  $("financialEditStatus").textContent = "";
  $("financialEditStatus").className = "status";
  $("financialEditModal").classList.remove("hidden");
}

async function deleteAdminFinancialMovement(type, documentId) {
  const driver = driverFromAdminControl("movementDriver");
  if (!driver || !documentId || !["cobro","gasto","uber"].includes(type)) return;
  const reason = window.prompt(`Motivo para eliminar este ${type}:`);
  if (!String(reason || "").trim()) return;
  const confirmed = window.confirm(`¿Eliminar este ${type}? El saldo se recalculará automáticamente.`);
  if (!confirmed) return;
  const status = $("adminMovementStatus");
  status.textContent = "Eliminando movimiento…";
  status.className = "status";
  try {
    await adminDeleteFinancialMovementCallable({
      type,
      documentId,
      driverUid:driver.id,
      reason:String(reason).trim()
    });
    status.textContent = "Movimiento eliminado. Los saldos y cierres relacionados fueron recalculados.";
    status.className = "status success";
    setTimeout(renderAdminFinancialMovements, 350);
  } catch (err) {
    console.error(err);
    status.textContent = err?.message?.replace(/^FirebaseError:\s*/i, "") || "No se pudo eliminar el movimiento.";
    status.className = "status error";
  }
}

function syncDriverEditForm() {
  const select = $("editDriverSelect");
  const name = $("editDriverName");
  if (!select || !name) return;
  const driver = adminDriverById(select.value);
  if (!driver) {
    name.value = "";
    return;
  }
  name.value = adminDriverLabel(driver);
}

function setDriverManagerMode(mode = "create") {
  const normalizedMode = mode === "edit" ? "edit" : mode === "delete" ? "delete" : "create";
  const createMode = normalizedMode === "create";
  const editMode = normalizedMode === "edit";
  const deleteMode = normalizedMode === "delete";
  $("driverManagerMode").value = normalizedMode;
  $("driverCreateFields").classList.toggle("hidden", !createMode);
  $("driverEditFields").classList.toggle("hidden", !editMode);
  $("driverDeleteFields").classList.toggle("hidden", !deleteMode);
  $("driverManagerCreateTab").classList.toggle("selected", createMode);
  $("driverManagerEditTab").classList.toggle("selected", editMode);
  $("driverManagerDisableTab").classList.toggle("selected", deleteMode);
  $("saveDriverManagerBtn").textContent = createMode ? "Crear chofer" : editMode ? "Guardar cambios" : "Borrar chofer";
  $("saveDriverManagerBtn").classList.toggle("danger", deleteMode);

  ["newDriverName", "newDriverUsername", "newDriverPassword"].forEach(id => {
    const input = $(id);
    if (input) input.required = createMode;
  });
  $("editDriverSelect").required = editMode;
  $("editDriverName").required = editMode;
  $("deleteDriverSelect").required = deleteMode;
  if (editMode) syncDriverEditForm();
}

async function writeAdminAudit(action, data = {}) {
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile()) return;
  try {
    await addDoc(collection(db, "admin_audit"), {
      action,
      adminUid: admin.uid,
      adminName: currentProfile?.displayName || currentProfile?.username || "Administrador",
      ...data,
      createdAtMs: Date.now(),
      createdAt: serverTimestamp()
    });
  } catch (err) {
    console.warn("No se pudo guardar auditoría admin:", err);
  }
}

function closureRemaining(item) {
  const original = Number(item.settlementAmount || item.requestedAmount || 0);
  const paid = Number(item.paidAmountTotal || 0);
  return Math.max(0, Number(item.remainingAmount ?? (original - paid)) || 0);
}

function closureDriverPaymentMethod(item = {}) {
  const raw = String(item.paymentMethod || item.method || item.metodoPago || item.financialCategory || "").toLowerCase();
  return /transfer|alias|transf/.test(raw) ? "transfer" : "cash";
}

function closureDriverPaymentMethodLabel(item = {}) {
  return closureDriverPaymentMethod(item) === "transfer" ? "Transferencia" : "Efectivo";
}

function renderAdminClosures() {
  if (!isAdminProfile()) return;
  const box = $("adminClosureList");
  const scopeDriver = adminDriverById(adminClosureScopeUid);
  const scopedClosures = adminClosureScopeUid ? (scopeDriver ? closures.filter(item => adminScopedRecordBelongsToDriver(item, scopeDriver)) : []) : closures;
  const pendingExplora = scopedClosures.filter(item => {
    const status = String(item.status || "").toLowerCase();
    return item.direction === "explora_pays_driver" && closureRemaining(item) > 0 && !/completed|reject|rechaz|cancel/.test(status);
  });
  const pendingDriverReview = scopedClosures.filter(item =>
    item.direction === "driver_pays_explora" && /awaiting_admin_review|pending_admin_review/.test(String(item.status || "").toLowerCase())
  );
  const driverPayments = scopedClosures.filter(item => {
    const status = String(item.status || "").toLowerCase();
    return item.direction === "driver_pays_explora" && Number(item.paidAmountTotal || 0) > 0.5 && !/reject|rechaz|awaiting|pending/.test(status);
  }).slice(0, 6);

  const reviewHtml = pendingDriverReview.map(item => {
    const method = closureDriverPaymentMethod(item);
    const methodLabel = closureDriverPaymentMethodLabel(item);
    return `
      <article class="admin-closure-card pending">
        <div class="admin-closure-top">
          <div><small>Pago a Explora por confirmar · ${methodLabel}</small><strong>${escapeHtml(item.operatorName || "Chofer")}</strong></div>
          <b>${money(item.requestedPaymentAmount || item.settlementAmount || 0)}</b>
        </div>
        <p>${method === "transfer" ? "El chofer realizó una transferencia y adjuntó el comprobante." : "El chofer informó que entregará el efectivo en mano a David."} Confirmá solamente después de recibir el dinero.</p>
        <button type="button" class="admin-proof-button" data-admin-review-closure="${escapeHtml(item.id)}">${method === "transfer" ? "Revisar comprobante" : "Confirmar entrega"}</button>
      </article>`;
  }).join("");

  const payHtml = pendingExplora.map(item => `
    <article class="admin-closure-card pending">
      <div class="admin-closure-top">
        <div><small>Cobrar a Explora</small><strong>${escapeHtml(item.operatorName || "Chofer")}</strong></div>
        <b>${money(closureRemaining(item))}</b>
      </div>
      <p>Transferir a ${escapeHtml(item.recipientAlias || "alias no informado")} · CUIT ${escapeHtml(formatCuit(item.recipientCuit || ""))}.</p>
      <button type="button" class="admin-proof-button" data-admin-closure="${escapeHtml(item.id)}">Registrar pago</button>
    </article>`).join("");

  const pendingHtml = reviewHtml || payHtml
    ? reviewHtml + payHtml
    : `<div class="admin-empty">No hay cierres pendientes.</div>`;

  const receivedHtml = driverPayments.length ? `
    <div class="admin-history-title">Pagos confirmados de choferes</div>
    ${driverPayments.map(item => `
      <article class="admin-closure-card received">
        <div class="admin-closure-top">
          <div><small>Ajuste del chofer · ${closureDriverPaymentMethodLabel(item)}</small><strong>${escapeHtml(item.operatorName || "Chofer")}</strong></div>
          <b>${money(item.paidAmountTotal || 0)}</b>
        </div>
        ${item.proofUrl ? `<a class="proof admin-proof-link" target="_blank" rel="noopener" href="${item.proofUrl}">Ver comprobante</a>` : ""}
      </article>`).join("")}` : "";

  box.innerHTML = pendingHtml + receivedHtml;
  box.querySelectorAll("[data-admin-closure]").forEach(button => {
    button.addEventListener("click", () => openAdminPayment(button.dataset.adminClosure));
  });
  box.querySelectorAll("[data-admin-review-closure]").forEach(button => {
    button.addEventListener("click", () => {
      const candidate = adminPendingCandidates().find(row => row.key === `closure:${button.dataset.adminReviewClosure}`);
      if (!candidate) return;
      adminDismissedPendingActionIds.delete(candidate.key);
      renderAdminPendingAction(candidate);
    });
  });
}

function adminPendingCandidates() {
  if (!isAdminProfile()) return [];
  const rows = [];
  adminAllClosures.forEach(item => {
    const status = String(item.status || item.reviewStatus || "").toLowerCase();
    if (item.direction === "driver_pays_explora" && /awaiting_admin_review|pending_admin_review/.test(status)) {
      rows.push({ key:`closure:${item.id}`, kind:"closure_driver_payment", id:item.id, createdAt:recordTimestampMs(item), item });
      return;
    }
    if (item.direction === "explora_pays_driver" && closureRemaining(item) > 0.5 && /awaiting_admin_payment|awaiting_admin_proof|pending_admin_payment/.test(status)) {
      rows.push({ key:`closure:${item.id}`, kind:"closure_explora_payment", id:item.id, createdAt:recordTimestampMs(item), item });
    }
  });
  adminAdvances.forEach(item => {
    const status = String(item.approvalStatus || item.status || "").toLowerCase();
    if (/pending/.test(status)) {
      rows.push({ key:`advance:${item.id}`, kind:"advance", id:item.id, createdAt:recordTimestampMs(item), item });
    }
  });
  adminUberClosures.forEach(item => {
    const workflow = String(item.settlementWorkflowVersion || "").toLowerCase();
    const status = String(item.reviewStatus || item.status || "").toLowerCase();
    if (workflow === "v84_driver_submission_admin_review" && status === "pending_admin_review") {
      rows.push({ key:`uber:${item.id}`, kind:"uber_request", id:item.id, createdAt:recordTimestampMs(item), item });
    } else if (workflow === "v82_admin_driver_confirmation" && /pending_admin_breakdown|awaiting_driver_confirmation/.test(status)) {
      rows.push({ key:`uber:${item.id}`, kind:"uber_legacy_request", id:item.id, createdAt:recordTimestampMs(item), item });
    }
  });
  return rows.sort((a,b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function adminDriverForUberItem(item = {}) {
  return adminDrivers.find(driver => adminRecordBelongsToDriver(item, driver)) || null;
}

function renderAdminUberCalculation(item = {}) {
  const output = $("adminUberCalculation");
  if (!output) return;
  if (!adminDashboardFinancialReady()) {
    output.innerHTML = `<div><span>Saldo del chofer</span><b>Sincronizando datos…</b></div>`;
    const approve = $("adminPendingApproveBtn");
    if (approve) approve.disabled = true;
    return;
  }
  const amount = parseUberAmount($("adminUberVerifiedAmount")?.value || "");
  const driver = adminDriverForUberItem(item);
  if (!driver) {
    output.innerHTML = `<div><span>Saldo del chofer</span><b>Sincronizando…</b></div>`;
    const approve = $("adminPendingApproveBtn");
    if (approve) approve.disabled = true;
    return;
  }
  const approve = $("adminPendingApproveBtn");
  if (approve) approve.disabled = false;
  const beforeBalance = adminBillingBalanceForDriver(driver);
  const exploraShare = amount * 0.50;
  const cashbox = amount * 0.05;
  const driverShare = amount * 0.45;
  const impact = uberDriverSubmissionDelta(amount, item);
  const afterBalance = normalizedSettlementBalance(beforeBalance + impact);
  const before = settlementState(beforeBalance, "before");
  const after = settlementState(afterBalance, "now");
  output.innerHTML = `
    <div><span>Ganancias verificadas</span><b>${money(amount)}</b></div>
    <div><span>${uberUsesGrossCashRule(item) ? "Importe completo" : "Explora 50%"}</span><b>${money(uberUsesGrossCashRule(item) ? amount : exploraShare)}</b></div>
    <div><span>Caja chica 5%</span><b>${money(cashbox)}</b></div>
    ${uberUsesGrossCashRule(item) ? "" : `<div><span>Chofer conserva 45%</span><b>${money(driverShare)}</b></div>`}
    <div><span>Total para Explora</span><b>${money(impact)}</b></div>
    <div class="admin-uber-balance-row"><span>${escapeHtml(before.label)}</span><b>${money(before.amount)}</b></div>
    <div class="admin-uber-balance-row result"><span>${escapeHtml(after.label)}</span><b>${money(after.amount)}</b></div>`;
}

function bindAdminUberForm(item = {}) {
  [$("adminUberVerifiedAmount")].filter(Boolean).forEach(input => {
    input.addEventListener("input", () => {
      renderAdminUberCalculation(item);
    });
  });
  renderAdminUberCalculation(item);
}

function renderAdminPendingAction(candidate) {
  const modal = $("adminPendingActionModal");
  if (!modal || !candidate) return;
  adminPendingAction = candidate;
  const item = candidate.item || {};
  const title = $("adminPendingActionTitle");
  const body = $("adminPendingActionBody");
  const approve = $("adminPendingApproveBtn");
  const reject = $("adminPendingRejectBtn");
  const status = $("adminPendingActionStatus");
  status.textContent = "";
  status.className = "status";
  approve.disabled = false;
  reject.disabled = false;
  reject.classList.remove("hidden");

  if (candidate.kind === "advance") {
    title.textContent = "Pedido de adelanto pendiente";
    const principal = Number(item.principalAmount || item.originalAmount || item.amount || 0);
    const totalDebt = Number(item.totalDebt || item.requestedTotalDebt || 0);
    body.innerHTML = `<div class="admin-pending-type">Adelanto / préstamo</div>
      <strong class="admin-pending-driver">${escapeHtml(item.driverName || item.operatorName || "Chofer")}</strong>
      <div class="admin-pending-amount">${money(principal)}</div>
      <div class="admin-pending-details">
        <div><span>Interés</span><b>${Number(item.interestPercent || 40)}%</b></div>
        <div><span>Total a devolver</span><b>${money(totalDebt)}</b></div>
        <div><span>Diferencia al pedir</span><b>${money(item.differenceAtRequest || 0)}</b></div>
      </div>`;
    approve.textContent = "Aprobar adelanto";
    reject.textContent = "Rechazar";
  } else if (candidate.kind === "uber_request") {
    title.textContent = "Confirmar cierre de Uber";
    const submittedAmount = uberGrossRevenueOf(item);
    const proofUrl = recordProofUrl(item);
    body.innerHTML = `<div class="admin-pending-type">El chofer cargó su cierre semanal de Uber</div>
      <strong class="admin-pending-driver">${escapeHtml(item.operatorName || item.driverName || "Chofer")}</strong>
      <div class="admin-uber-week-label">Semana ${escapeHtml(uberWeekLabelForItem(item))}</div>
      <div class="admin-uber-submission">
        <div><span>Monto informado por el chofer</span><strong>${money(submittedAmount)}</strong></div>
        ${proofUrl ? `<button type="button" class="admin-uber-proof" data-proof-preview="${escapeHtml(proofUrl)}" data-proof-alt="Comprobante semanal de Uber de ${escapeHtml(item.operatorName || item.driverName || "Chofer")}">Ver comprobante completo</button>` : `<div class="admin-proof-notice">No se encontró el comprobante. Rechazá este cierre.</div>`}
      </div>
      <div class="field"><label for="adminUberVerifiedAmount">Monto verificado por David</label><div class="money-entry"><span aria-hidden="true">$</span><input id="adminUberVerifiedAmount" class="money-input" type="text" inputmode="decimal" value="${escapeHtml(new Intl.NumberFormat("es-AR",{maximumFractionDigits:2}).format(submittedAmount))}" placeholder="0" autocomplete="off"></div><div class="file-note">Si el comprobante muestra otro total, corregilo antes de confirmar.</div></div>
      <label class="admin-uber-verified"><input id="adminUberVerified" type="checkbox"><span>Comprobante y semana verificados</span></label>
      <div id="adminUberCalculation" class="admin-uber-calculation"></div>`;
    approve.textContent = "Confirmar cierre";
    reject.textContent = "Rechazar comprobante";
    bindAdminUberForm(item);
  } else if (candidate.kind === "uber_legacy_request") {
    title.textContent = "Actualizar pedido de Uber";
    body.innerHTML = `<div class="admin-pending-type">Pedido creado con el menú anterior</div>
      <strong class="admin-pending-driver">${escapeHtml(item.operatorName || item.driverName || "Chofer")}</strong>
      <div class="admin-uber-week-label">Semana ${escapeHtml(uberWeekLabelForItem(item))}</div>
      <div class="admin-proof-notice">Este pedido no contiene monto ni comprobante. Liberá la semana para que el chofer la cargue nuevamente desde el menú actualizado.</div>`;
    approve.textContent = "Liberar semana";
    reject.classList.add("hidden");
  } else if (candidate.kind === "closure_driver_payment") {
    title.textContent = "Cierre pendiente de confirmación";
    const requested = Number(item.requestedPaymentAmount || item.settlementAmount || 0);
    const paymentMethod = closureDriverPaymentMethod(item);
    const paymentMethodLabel = closureDriverPaymentMethodLabel(item);
    body.innerHTML = `<div class="admin-pending-type">El chofer pagó a Explora · ${paymentMethodLabel}</div>
      <strong class="admin-pending-driver">${escapeHtml(item.operatorName || item.driverName || "Chofer")}</strong>
      <div class="admin-pending-amount">${money(requested)}</div>
      ${paymentMethod === "transfer"
        ? `<div class="admin-bank-card"><span>Transferencia enviada a</span><strong>${escapeHtml(item.transferAlias || EXPLORA_TRANSFER_ALIAS)}</strong><small>CUIT ${escapeHtml(item.transferCuit || EXPLORA_CUIT)}</small></div>
          ${item.proofUrl ? `<a class="admin-pending-proof" target="_blank" rel="noopener" href="${item.proofUrl}">Ver comprobante del chofer</a>` : `<div class="admin-proof-notice">No se encontró el comprobante. No confirmes hasta verificar la transferencia.</div>`}`
        : `<div class="admin-bank-card"><span>Entrega informada</span><strong>Efectivo en mano a David</strong><small>Confirmá únicamente después de recibirlo.</small></div>`}`;
    approve.textContent = "Confirmar pago";
    reject.textContent = paymentMethod === "transfer" ? "Rechazar comprobante" : "Rechazar entrega";
  } else {
    title.textContent = "Pedido de cierre pendiente";
    body.innerHTML = `<div class="admin-pending-type">Explora debe pagar al chofer</div>
      <strong class="admin-pending-driver">${escapeHtml(item.operatorName || item.driverName || "Chofer")}</strong>
      <div class="admin-pending-amount">${money(closureRemaining(item))}</div>
      <div class="admin-bank-card"><span>Transferir a</span><strong>${escapeHtml(item.recipientAlias || "Alias no informado")}</strong><small>CUIT ${escapeHtml(formatCuit(item.recipientCuit || ""))}</small></div>`;
    approve.textContent = "Pagar ahora";
    reject.textContent = "Rechazar pedido";
  }
  modal.classList.remove("hidden");
}

function maybeShowAdminPendingAction() {
  if (!isAdminProfile() || !adminDashboardFinancialReady()) return;
  if (dashboardLoad?.compact) return;
  const modal = $("adminPendingActionModal");
  if (!modal || !modal.classList.contains("hidden")) return;
  const anotherModalOpen = Array.from(document.querySelectorAll(".modal:not(.hidden)")).some(node => node.id !== "adminPendingActionModal");
  if (anotherModalOpen) return;
  const candidate = adminPendingCandidates().find(item => !adminDismissedPendingActionIds.has(item.key));
  if (candidate) renderAdminPendingAction(candidate);
}

function dismissAdminPendingAction({ showNext = false } = {}) {
  if (adminPendingAction?.key) adminDismissedPendingActionIds.add(adminPendingAction.key);
  adminPendingAction = null;
  $("adminPendingActionModal")?.classList.add("hidden");
  if (showNext) setTimeout(maybeShowAdminPendingAction, 80);
}

async function decideAdvanceFromAdmin(item, approved) {
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile()) return;
  const refAdvance = doc(db, ROOT_COLLECTIONS.advances, item.id);
  const totalDebt = Number(item.totalDebt || item.requestedTotalDebt || 0);
  await runTransaction(db, async transaction => {
    const snap = await transaction.get(refAdvance);
    if (!snap.exists()) throw new Error("La solicitud ya no existe.");
    const current = snap.data() || {};
    const state = String(current.approvalStatus || current.status || "").toLowerCase();
    if (!/pending/.test(state)) throw new Error("Esta solicitud ya fue resuelta.");
    transaction.update(refAdvance, approved ? {
      status:"active",
      approvalStatus:"approved",
      remainingAmount:Number(current.totalDebt || current.requestedTotalDebt || totalDebt),
      approvedByUid:admin.uid,
      approvedByName:currentProfile?.displayName || currentProfile?.username || "Administrador",
      approvedAt:serverTimestamp(),
      approvedAtMs:Date.now(),
      updatedAt:serverTimestamp(),
      updatedAtMs:Date.now()
    } : {
      status:"rejected",
      approvalStatus:"rejected",
      remainingAmount:0,
      rejectedByUid:admin.uid,
      rejectedByName:currentProfile?.displayName || currentProfile?.username || "Administrador",
      rejectedAt:serverTimestamp(),
      rejectedAtMs:Date.now(),
      updatedAt:serverTimestamp(),
      updatedAtMs:Date.now()
    });
  });
}

async function approveUberClosureFromAdmin(item = {}) {
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile()) throw new Error("Solo David puede confirmar este cierre.");
  if (!adminDashboardFinancialReady()) throw new Error("Los saldos todavía se están sincronizando. Esperá unos segundos antes de confirmar.");
  const amount = parseUberAmount($("adminUberVerifiedAmount")?.value || "");
  if (!(amount > 0)) throw new Error("Ingresá el monto verificado del comprobante.");
  if (!$("adminUberVerified")?.checked) throw new Error("Marcá que verificaste el comprobante y la semana.");

  const uberRef = doc(db, ROOT_COLLECTIONS.uber, item.id);
  const currentSnap = await getDoc(uberRef);
  if (!currentSnap.exists()) throw new Error("El pedido ya no existe.");
  const current = currentSnap.data() || {};
  if (String(current.settlementWorkflowVersion || "").toLowerCase() !== "v84_driver_submission_admin_review"
      || String(current.status || current.reviewStatus || "").toLowerCase() !== "pending_admin_review") {
    throw new Error("Este cierre ya fue confirmado o resuelto.");
  }

  const driverUid = current.driverUid || current.choferUid || current.uid || current.driverId || "";
  if (!driverUid) throw new Error("No se pudo identificar al chofer.");
  if (!recordProofUrl(current)) throw new Error("El cierre no tiene comprobante. Rechazalo para que el chofer lo vuelva a cargar.");

  const driver = adminDriverForUberItem({ ...item, ...current });
  if (!driver) throw new Error("El saldo del chofer todavía se está sincronizando. Intentá nuevamente en unos segundos.");
  const settlementBefore = adminBillingBalanceForDriver(driver);
  const settlementImpact = uberDriverSubmissionDelta(amount, current);
  const settlementAfter = normalizedSettlementBalance(settlementBefore + settlementImpact);
  const exploraShare = amount * 0.50;
  const cashboxAmount = amount * 0.05;
  const driverShare = amount - exploraShare - cashboxAmount;
  const submittedAmount = uberGrossRevenueOf(current);
  const corrected = Math.abs(submittedAmount - amount) > 0.5;

  await setDoc(uberRef, {
    driverSubmittedAmount:Number(current.driverSubmittedAmount ?? submittedAmount),
    grossAmount:amount,
    totalAmount:amount,
    amount,
    cashAmount:amount,
    uberCashAmount:amount,
    transferAmount:0,
    uberTransferAmount:0,
    digitalAmount:0,
    driverShare:uberUsesGrossCashRule(current) ? amount : driverShare,
    driverNetAmount:uberUsesGrossCashRule(current) ? amount : driverShare,
    exploraShare:uberUsesGrossCashRule(current) ? 0 : exploraShare,
    debtAmount:settlementImpact,
    cashboxRate:0.05,
    cashboxAmount,
    uberCashboxAmount:cashboxAmount,
    settlementImpact,
    settlementBeforeAdminDecision:settlementBefore,
    settlementAfterAdminDecision:settlementAfter,
    telegramSettlementBeforeBalance:settlementBefore,
    telegramSettlementAfterBalance:settlementAfter,
    telegramSettlementPayer:settlementAfter > 0.5 ? "driver" : settlementAfter < -0.5 ? "explora" : "balanced",
    correctedByAdmin:corrected,
    correctedByAdminUid:corrected ? admin.uid : "",
    correctedAt:corrected ? serverTimestamp() : null,
    correctedAtMs:corrected ? Date.now() : 0,
    adminConfirmed:true,
    approvedByUid:admin.uid,
    approvedByName:currentProfile?.displayName || currentProfile?.username || "David",
    approvedAt:serverTimestamp(),
    approvedAtMs:Date.now(),
    reviewStatus:"approved",
    status:"approved",
    updatedAt:serverTimestamp(),
    updatedAtMs:Date.now()
  }, { merge:true });
}

async function releaseLegacyUberRequestFromAdmin(item = {}) {
  await rejectUberRequestFromAdmin({ ...item, rejectionReason:"Pedido anterior liberado para cargar monto y comprobante" });
}

async function rejectUberRequestFromAdmin(item = {}) {
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile()) return;
  await setDoc(doc(db, ROOT_COLLECTIONS.uber, item.id), {
    reviewStatus:"rejected",
    status:"rejected",
    rejectionReason:item.rejectionReason || "El comprobante semanal de Uber fue rechazado por David",
    rejectedByUid:admin.uid,
    rejectedByName:currentProfile?.displayName || currentProfile?.username || "David",
    rejectedAt:serverTimestamp(),
    rejectedAtMs:Date.now(),
    updatedAt:serverTimestamp(),
    updatedAtMs:Date.now()
  }, { merge:true });
}

async function approveDriverClosurePayment(item) {
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile()) return;
  const closureRef = doc(db, ROOT_COLLECTIONS.closures, item.id);
  adminClosurePaymentUid(item);
  const expectedDriverId = adminScopedRecordOwner(item).id;
  const paymentRef = doc(collection(db, ROOT_COLLECTIONS.payments));

  await runTransaction(db, async transaction => {
    const closureSnap = await transaction.get(closureRef);
    if (!closureSnap.exists()) throw new Error("El cierre ya no existe.");
    const current = closureSnap.data() || {};
    const driverUid = adminClosurePaymentUid(current);
    if (adminScopedRecordOwner(current)?.id !== expectedDriverId) throw new Error("El chofer del cierre cambió. Volvé a revisarlo.");
    if (!/awaiting_admin_review|pending_admin_review/.test(String(current.status || "").toLowerCase())) {
      throw new Error("Este cierre ya fue resuelto.");
    }
    const settlementAmount = Number(current.settlementAmount || current.requestedAmount || 0);
    const amount = Math.min(settlementAmount, Number(current.requestedPaymentAmount || settlementAmount || 0));
    const paymentMethod = closureDriverPaymentMethod(current);
    const paymentMethodLabel = paymentMethod === "transfer" ? "Transferencia" : "Efectivo";
    const newRemaining = Math.max(0, settlementAmount - amount);
    const detail = [
      newRemaining <= 0.5 ? "Pago confirmado por Admin" : "Pago parcial confirmado por Admin",
      paymentMethodLabel,
      "Deudas independientes y adelantos sin cambios"
    ].filter(Boolean).join(" · ");

    transaction.set(paymentRef, {
      method:paymentMethod, paymentMethod, metodoPago:paymentMethod, financialCategory:paymentMethod,
      receiptRequired:paymentMethod === "transfer",
      receiptStatus:paymentMethod === "transfer" ? "uploaded" : "not_required",
      type:"admin_billing_settlement_payment", operationType:"admin_billing_settlement_payment", movementType:"driver_payment",
      sourceModule:"facturacion", affectsBillingSettlement:true, adjustmentDirection:"driver_to_explora",
      amount, monto:amount, previousBillingBalance:settlementAmount, newBillingBalance:newRemaining,
      advanceRepaymentAmount:0,
      advanceAllocations:[],
      service:"Ajuste del chofer", notes:detail, detail,
      proofUrl:current.proofUrl || "", proofPath:current.proofPath || "", receiptUrl:current.receiptUrl || current.proofUrl || "", receiptPath:current.receiptPath || current.proofPath || "",
      closureId:item.id, dayKey:current.dayKey || localDayKey(), weeklyPeriodId:current.weeklyPeriodId || currentWeeklyPeriodId(),
      driverUid, choferUid:driverUid, uid:driverUid, ownerUid:driverUid, driverId:driverUid,
      driverName:current.driverName || current.operatorName || "Chofer", operatorUid:driverUid, operatorName:current.operatorName || current.driverName || "",
      approvedByUid:admin.uid, approvedByName:currentProfile?.displayName || currentProfile?.username || "Administrador",
      businessId:BUSINESS_ID, createdAtMs:Date.now(), createdAt:serverTimestamp()
    });
    transaction.update(closureRef, {
      paidAmountTotal:amount,
      remainingAmount:newRemaining,
      amountDueFromDriver:newRemaining,
      amountFromDriver:newRemaining,
      projectedRemainingAmount:newRemaining,
      projectedBalanceAfterApproval:newRemaining,
      telegramSettlementAfterBalance:newRemaining,
      reviewStatus:"approved",
      status:newRemaining <= 0.5 ? "completed" : "partial",
      actionedByAdminUid:admin.uid,
      actionedByAdminName:currentProfile?.displayName || currentProfile?.username || "Administrador",
      approvedAt:serverTimestamp(),
      approvedAtMs:Date.now(),
      updatedAt:serverTimestamp(),
      updatedAtMs:Date.now(),
      completedAt:newRemaining <= 0.5 ? serverTimestamp() : null
    });
  });
}

async function rejectClosureFromAdmin(item) {
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile()) return;
  const closureRef = doc(db, ROOT_COLLECTIONS.closures, item.id);
  const isExploraPayment = item.direction === "explora_pays_driver";
  await runTransaction(db, async transaction => {
    const snap = await transaction.get(closureRef);
    if (!snap.exists()) throw new Error("El cierre ya no existe.");
    const current = snap.data() || {};
    const status = String(current.status || "").toLowerCase();
    if (/completed|reject|rechaz|cancel/.test(status)) throw new Error("Este cierre ya fue resuelto.");
    transaction.update(closureRef, {
      status:"rejected",
      reviewStatus:"rejected",
      rejectionReason:isExploraPayment ? "Pedido de cobro rechazado por Admin" : "Comprobante rechazado por Admin",
      ...(isExploraPayment ? { remainingAmount:0, amountDueToDriver:0, amountToDriver:0 } : {}),
      rejectedByUid:admin.uid,
      rejectedByName:currentProfile?.displayName || currentProfile?.username || "Administrador",
      rejectedAt:serverTimestamp(),
      rejectedAtMs:Date.now(),
      updatedAt:serverTimestamp(),
      updatedAtMs:Date.now()
    });
  });
}

$("adminPendingDismissBtn")?.addEventListener("click", () => dismissAdminPendingAction({ showNext:true }));

$("adminPendingApproveBtn")?.addEventListener("click", async () => {
  const candidate = adminPendingAction;
  if (!candidate) return;
  const approve = $("adminPendingApproveBtn");
  const reject = $("adminPendingRejectBtn");
  const status = $("adminPendingActionStatus");
  if (candidate.kind === "closure_explora_payment") {
    $("adminPendingActionModal").classList.add("hidden");
    adminPendingAction = null;
    $("closeModal").classList.remove("hidden");
    $("closeModalTitle").textContent = "Resolver cierre pendiente";
    $("closeDriverView").classList.add("hidden");
    $("closeAdminView").classList.remove("hidden");
    $("adminClosureList").classList.add("hidden");
    adminClosureScopeUid = adminScopedRecordOwner(candidate.item)?.id || "";
    openAdminPayment(candidate.id);
    return;
  }
  approve.disabled = true;
  reject.disabled = true;
  status.textContent = "Procesando…";
  status.className = "status";
  try {
    if (candidate.kind === "advance") await decideAdvanceFromAdmin(candidate.item, true);
    else if (candidate.kind === "uber_request") await approveUberClosureFromAdmin(candidate.item);
    else if (candidate.kind === "uber_legacy_request") await releaseLegacyUberRequestFromAdmin(candidate.item);
    else await approveDriverClosurePayment(candidate.item);
    adminDismissedPendingActionIds.add(candidate.key);
    status.textContent = candidate.kind === "advance"
      ? "Adelanto aprobado."
      : candidate.kind === "uber_request"
        ? "Cierre confirmado. El saldo ya fue actualizado."
        : candidate.kind === "uber_legacy_request"
          ? "Semana liberada. El chofer ya puede cargarla nuevamente."
        : "Pago confirmado.";
    status.className = "status success";
    setTimeout(() => { adminPendingAction = null; $("adminPendingActionModal").classList.add("hidden"); maybeShowAdminPendingAction(); }, 700);
  } catch (err) {
    console.error(err);
    status.textContent = err?.message || "No se pudo completar la acción.";
    status.className = "status error";
    approve.disabled = false;
    reject.disabled = false;
  }
});

$("adminPendingRejectBtn")?.addEventListener("click", async () => {
  const candidate = adminPendingAction;
  if (!candidate) return;
  const approve = $("adminPendingApproveBtn");
  const reject = $("adminPendingRejectBtn");
  const status = $("adminPendingActionStatus");
  approve.disabled = true;
  reject.disabled = true;
  status.textContent = "Procesando rechazo…";
  status.className = "status";
  try {
    if (candidate.kind === "advance") await decideAdvanceFromAdmin(candidate.item, false);
    else if (candidate.kind === "uber_request" || candidate.kind === "uber_legacy_request") await rejectUberRequestFromAdmin(candidate.item);
    else await rejectClosureFromAdmin(candidate.item);
    adminDismissedPendingActionIds.add(candidate.key);
    status.textContent = candidate.kind === "advance" ? "Adelanto rechazado." : "Cierre rechazado.";
    status.className = "status success";
    setTimeout(() => { adminPendingAction = null; $("adminPendingActionModal").classList.add("hidden"); maybeShowAdminPendingAction(); }, 700);
  } catch (err) {
    console.error(err);
    status.textContent = err?.message || "No se pudo rechazar el pedido.";
    status.className = "status error";
    approve.disabled = false;
    reject.disabled = false;
  }
});

function subscribeClosures(user) {
  if (unsubscribeClosures) unsubscribeClosures();
  unsubscribeClosures = subscribeOwnedRecords(user, {
    collectionName: ROOT_COLLECTIONS.closures,
    normalizer: normalizeClosureRecord,
    assign: rows => { closures = rows; }
  });
}

$("loginPasswordToggle")?.addEventListener("click", () => {
  const input = $("pass");
  const button = $("loginPasswordToggle");
  if (!input || !button) return;
  const showing = input.type === "text";
  input.type = showing ? "password" : "text";
  button.textContent = showing ? "Ver" : "Ocultar";
});

$("loginForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  $("loginStatus").textContent = "";
  $("loginStatus").className = "status";
  $("loginBtn").disabled = true;
  $("loginBtn").textContent = "Ingresando…";
  try {
    const usernameOrEmail = $("user").value.trim();
    const password = $("pass").value;
    if (!usernameOrEmail || !password) {
      throw Object.assign(new Error("Faltan credenciales"), { code: "auth/invalid-credential" });
    }
    startSplash();
    await waitForAuthReady();
    await signInFromLogin(usernameOrEmail, password);
  } catch (err) {
    console.error(err);
    await finishSplash("loginScreen");
    $("loginStatus").textContent = loginErrorMessage(err);
    $("loginStatus").className = "status error";
  } finally {
    $("loginBtn").disabled = false;
    $("loginBtn").textContent = "Ingresar";
  }
});


$("logoutBtn")?.addEventListener("click", async () => {
  startSplash("Cerrando sesión…");
  try {
    await signOut(auth);
  } catch (err) {
    console.error(err);
    await finishSplash("app");
  }
});


$("adminLogoutBtn")?.addEventListener("click", async () => {
  startSplash("Cerrando sesión…");
  try {
    await signOut(auth);
  } catch (err) {
    console.error(err);
    await finishSplash("app");
  }
});


const fleetEditor=vehicleEditor($('fleetEditor'));
function syncVehicleFields(){
  const mode=$('driverManagerMode').value;
  const editing=mode==='edit';
  const hide=mode==='delete';
  $('fleetEditor').hidden=hide;
  $('fleetEditor').disabled=hide;
  if(hide)fleetEditor.dispose();
  else fleetEditor.reset(editing?adminDriverById($('editDriverSelect').value):undefined,adminAssignedVehicles);
}
new MutationObserver(()=>{
  if($('driverManagerModal').classList.contains('hidden'))fleetEditor.dispose();
}).observe($('driverManagerModal'),{attributes:true,attributeFilter:['class']});

async function prepareAssignment(id){
  const change=fleetEditor.read(id);
  if(!change)return null;
  const {car,profile}=change;
  const admin=auth.currentUser;
  const fleet=car && await getDocs(collection(db,'vehiculos'));
  if(fleet?.metadata.fromCache)throw Error('Necesitás conexión para verificar la patente.');
  const vehicles=car?fleet.docs.map(d=>({...d.data(),id:d.id})):[];
  const targetId=car && selectVehicle(car,profile,vehicles,adminDrivers);
  const check=()=>{if(admin!==auth.currentUser||!isAdminProfile())throw Error('La sesión cambió.');};
  check();
  return async createdUid=>{
    check();
    const driver=profile||{id:createdUid,authUid:createdUid};
    await runTransaction(db,tx=>{
      check();
      return assignVehicle({...change,targetId,tx,profile:driver,ref:(name,id)=>doc(db,name,id),
        stamp:{updatedAt:serverTimestamp(),updatedByUid:admin.uid}});
    });
  };
}

$("adminDriversBtn")?.addEventListener("click", () => {
  if (!isAdminProfile()) return;
  $("driverManagerForm").reset();
  $("driverManagerStatus").textContent = "";
  $("driverManagerStatus").className = "status";
  renderAdminDriverOptions();
  setDriverManagerMode("create");
  syncVehicleFields();
  $("driverManagerModal").classList.remove("hidden");
});

document.querySelectorAll("[data-driver-manager-mode]").forEach(button => {
  button.addEventListener("click", () => {
    if($('saveDriverManagerBtn').disabled)return;
    setDriverManagerMode(button.dataset.driverManagerMode);
    syncVehicleFields();
  });
});

$("editDriverSelect")?.addEventListener("change", syncDriverEditForm);
$("editDriverSelect")?.addEventListener("change",syncVehicleFields);

$("driverManagerForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  if (!isAdminProfile()) return;

  const mode = $("driverManagerMode").value || "create";
  const status = $("driverManagerStatus");
  const button = $("saveDriverManagerBtn");
  if(button.disabled)return;
  status.textContent = "";
  status.className = "status";
  button.disabled = true;
  $('fleetEditor').disabled=true;
  $('editDriverSelect').disabled=true;

  try {
    if (mode === "create") {
      const nombre = $("newDriverName").value.trim();
      const username = $("newDriverUsername").value.trim().toLowerCase();
      const password = $("newDriverPassword").value;
      if (!nombre || !username || password.length < 6) throw new Error("Completá nombre, ID de acceso y una clave de al menos 6 caracteres.");

      button.textContent = "Creando…";
      const applyCar=await prepareAssignment();
      const {data}=await adminCreateDriverCallable({ nombre, username, password, role: "chofer" });
      if(applyCar){
        try{await applyCar(data.uid);}
        catch{
          $('newDriverPassword').value='';
          throw Error('El chofer ya fue creado. No se pudo asignar el auto. Completalo desde Editar chofer.');
        }
      }
      status.textContent = `Chofer ${nombre} creado correctamente.`;
    } else if (mode === "edit") {
      const driverId = $("editDriverSelect").value;
      const nombre = $("editDriverName").value.trim();
      const password = $("editDriverPassword").value;
      if (!driverId || !nombre) throw new Error("Seleccioná un chofer e indicá su nombre.");
      if (password && password.length < 6) throw new Error("La nueva clave debe tener al menos 6 caracteres.");

      button.textContent = "Guardando…";
      const applyCar=await prepareAssignment(driverId);
      const updateProfile=!applyCar||password||nombre!==adminDriverLabel(adminDriverById(driverId));
      if(updateProfile)await adminUpdateDriverCallable({ driverId, nombre, active:true, password });
      if(applyCar){
        try{await applyCar();}
        catch(error){
          if(!updateProfile)throw error;
          $('editDriverPassword').value='';
          throw Error('El perfil se guardó, pero el auto no se pudo actualizar. Revisá la asignación.');
        }
      }
      status.textContent = `Datos de ${nombre} actualizados.`;
    } else {
      const driverId = $("deleteDriverSelect").value;
      const driver = adminDriverById(driverId);
      if (!driverId || !driver) throw new Error("Seleccioná un chofer para borrar.");
      const nombre = adminDriverLabel(driver);
      const confirmed = window.confirm(`¿Borrar definitivamente a ${nombre}? Se eliminará su acceso y desaparecerá de los menús. Los movimientos históricos se conservarán.`);
      if (!confirmed) {
        status.textContent = "Borrado cancelado.";
        status.className = "status";
        return;
      }

      button.textContent = "Borrando…";
      await adminUpdateDriverCallable({ driverId, nombre, deleteDriver:true });
      status.textContent = `${nombre} fue borrado correctamente.`;
    }

    status.className = "status success";
    setTimeout(() => $("driverManagerModal").classList.add("hidden"), 1000);
  } catch (err) {
    console.error(err);
    status.textContent = err?.message?.replace(/^FirebaseError:\s*/i, "") || "No se pudo guardar el chofer.";
    status.className = "status error";
  } finally {
    button.disabled = false;
    $('fleetEditor').disabled=mode==='delete';
    $('editDriverSelect').disabled=false;
    button.textContent = mode === "create" ? "Crear chofer" : mode === "edit" ? "Guardar cambios" : "Borrar chofer";
  }
});

$("adminAddDebtBtn")?.addEventListener("click", () => {
  openAdminDebt(false);
});

$("adminAdjustmentBtn")?.addEventListener("click", () => {
  if (!isAdminProfile()) return;
  renderAdminDriverOptions();
  $("adminAdjustmentForm").reset();
  lockAdminDriverSelection("adjustmentDriver", adminScopedDriver()?.id);
  syncAdminReceiptChoice("adjustmentNoReceipt","adjustmentProof");
  $("adminAdjustmentStatus").textContent = "";
  $("adminAdjustmentStatus").className = "status";
  $("adminAdjustmentModal").classList.remove("hidden");
});


$("adminMovementsBtn")?.addEventListener("click", () => {
  if (!isAdminProfile()) return;
  renderAdminDriverOptions();
  lockAdminDriverSelection("movementDriver", adminScopedDriver()?.id);
  $("adminMovementStatus").textContent = "";
  $("adminMovementStatus").className = "status";
  $("adminMovementsModal").classList.remove("hidden");
  renderAdminFinancialMovements();
});

$("movementDriver")?.addEventListener("change", renderAdminFinancialMovements);
$("movementTypeFilter")?.addEventListener("change", renderAdminFinancialMovements);

$("financialEditForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  if (!isAdminProfile()) return;
  const type = $("financialEditType").value;
  const documentId = $("financialEditDocumentId").value;
  const driverUid = $("financialEditDriverId").value;
  const newAmount = parseMoneyInput($("financialEditAmount").value);
  const reason = $("financialEditReason").value.trim();
  const status = $("financialEditStatus");
  const button = $("saveFinancialEditBtn");
  if (!documentId || !driverUid || !["cobro","gasto"].includes(type)) return;
  if (!newAmount || newAmount <= 0) {
    status.textContent = "Ingresá un importe válido.";
    status.className = "status error";
    return;
  }
  if (!reason) {
    status.textContent = "Indicá el motivo de la modificación.";
    status.className = "status error";
    return;
  }
  button.disabled = true;
  button.textContent = "Guardando…";
  status.textContent = "";
  try {
    const callable = type === "gasto" ? adminModifyExpenseAmountCallable : adminModifyBillingAmountCallable;
    await callable({ documentId, driverUid, newAmount, reason });
    status.textContent = "Importe modificado. El saldo fue recalculado automáticamente.";
    status.className = "status success";
    setTimeout(() => {
      $("financialEditModal").classList.add("hidden");
      renderAdminFinancialMovements();
    }, 850);
  } catch (err) {
    console.error(err);
    status.textContent = err?.message?.replace(/^FirebaseError:\s*/i, "") || "No se pudo modificar el movimiento.";
    status.className = "status error";
  } finally {
    button.disabled = false;
    button.textContent = "Guardar modificación";
  }
});

$("adminHistoryBtn")?.addEventListener("click", () => {
  if (!isAdminProfile()) return;
  renderAdminDriverOptions();
  lockAdminDriverSelection("historyDriver", adminScopedDriver()?.id);
  $("adminHistoryStatus").textContent = "";
  $("adminHistoryStatus").className = "status";
  $("adminHistoryModal").classList.remove("hidden");
  renderAdminHistory();
});

$("historyDriver")?.addEventListener("change", renderAdminHistory);

$("adminManageClosuresBtn")?.addEventListener("click", () => {
  if (!isAdminProfile()) return;
  $("closeDayBtn")?.click();
});

onAuthStateChanged(auth, async user => {
  noticeCenter?.dispose();
  noticeCenter=null;
  driverCashboxView?.dispose();
  driverCashboxView = null;
  tripCalendar.reset();
  adminWorkspace?.reset();
  uberFleetWorkspace?.reset();
  $("adminDigitalExpenseModal")?.classList.add("hidden");
  $("adminDigitalExpenseForm")?.reset();
  $("driverManagerModal")?.classList.add("hidden");
  $("driverManagerForm")?.reset();
  adminClosureScopeUid = "";
  for (const id of ["adminExpenseDriver","adjustmentDriver","debtDriver","historyDriver","movementDriver"]) lockAdminDriverSelection(id);
  const generation = ++authGeneration;
  const isCurrent = () => generation === authGeneration && auth.currentUser?.uid === user?.uid;
  cancelDashboardRender();
  dashboardLoad = null;
  if (!user) {
    clearDriverSession();
    $("driverProfileModal")?.classList.add("hidden");
    driverProfileOpener = null;
    if (unsubscribePayments) unsubscribePayments();
    if (unsubscribeExpenses) unsubscribeExpenses();
    if (unsubscribeUber) unsubscribeUber();
    if (unsubscribeClosures) unsubscribeClosures();
    if (unsubscribeDebts) unsubscribeDebts();
    if (unsubscribeDebtPayments) unsubscribeDebtPayments();
    if (unsubscribeAdvances) unsubscribeAdvances();
    unsubscribeTeamRealtimeDashboard();
    unsubscribeOwnProfileDashboard();
    unsubscribeAdminDashboard();
    payments = [];
    expenses = [];
    uberClosures = [];
    closures = [];
    debts = [];
    debtPayments = [];
    advances = [];
    advancesLoaded = false;
    teamRealtimeBalances = [];
    teamRealtimeLoadError = "";
    adminDrivers = [];
    adminPayments = [];
    adminExpenses = [];
    adminUberClosures = [];
    adminAllClosures = [];
    adminDebts = [];
    adminDebtPayments = [];
    adminAdvances = [];
    adminSnapshotReady.clear();
    adminPendingAction = null;
    adminDismissedPendingActionIds.clear();
    currentProfile = null;
    visibleReceiptCount = RECENT_RECEIPTS_LIMIT;
    await finishSplash("loginScreen");
    return;
  }

  visibleReceiptCount = RECENT_RECEIPTS_LIMIT;
  receiptScope = "current";
  $("receiptScope").value = "current";
  $("splashMessage").textContent = "Cargando tu cuenta…";
  currentProfile = fallbackProfile(user);
  const initialAdmin = isAdminProfile();
  const profileTask = startDriverSession(user, initialAdmin, () => loadProfile(user), () => isCurrent() && signOut(auth));
  const startAdminDashboard = () => {
    const compact=typeof phoneDashboard!=='undefined' && phoneDashboard.matches;
    dashboardLoad = createDashboardLoad(compact?phoneSources:[...ADMIN_REQUIRED_SNAPSHOT_KEYS]);
    dashboardLoad.compact=compact;
    subscribeFleetDashboard();
  };
  $("operatorName").textContent = `Hola ${currentProfile.displayName || currentProfile.username || user.email?.split("@")[0] || "Chofer"}`;
  if ($("homeDriverGreeting")) $("homeDriverGreeting").textContent = `Hola, ${currentProfile.displayName || currentProfile.username || user.email?.split("@")[0] || "Chofer"}`;
  applyRoleUI();
  subscribeOwnProfileDashboard(user);
  if (initialAdmin) startAdminDashboard();
  try {
    const profile = await profileTask;
    if (!isCurrent()) return;
    currentProfile = profile;
    rememberDriverSession(user, profile, isAdminProfile());
    if (currentProfile.active === false) {
      await signOut(auth);
      $("loginStatus").textContent = "Este usuario está desactivado.";
      $("loginStatus").className = "status error";
      return;
    }
    $("operatorName").textContent = `Hola ${currentProfile.displayName || currentProfile.username || user.email?.split("@")[0] || "Chofer"}`;
    if ($("homeDriverGreeting")) $("homeDriverGreeting").textContent = `Hola, ${currentProfile.displayName || currentProfile.username || user.email?.split("@")[0] || "Chofer"}`;
    applyRoleUI();
    if (isAdminProfile() !== initialAdmin) {
      cancelDashboardRender();
      if (isAdminProfile()) startAdminDashboard();
      else { unsubscribeAdminDashboard(); dashboardLoad = null; }
    }
  } catch (err) {
    if (!isCurrent()) return;
    console.warn("Se inició sesión usando el perfil básico:", err);
  }
  if (!isCurrent()) return;
  // El saldo y las operaciones del chofer corresponden a un mismo período de caja.
  if (isAdminProfile()) renderAdminDashboardUpdates();
  else driverCashboxView = openDriverCashbox(user, isCurrent);
  await finishSplash("app");
  if (isCurrent()) {
    const admin=isAdminProfile();
    const callNotices=httpsCallable(functions,'exploraNotices',{timeout:42000});
    noticeCenter=mountNotices({
      admin,active:isCurrent,ready:()=>driverCashboxView?.readyForNotice?.(),
      call:async input=>(await callNotices(input)).data
    });
  }
  if (isCurrent() && isAdminProfile() && !dashboardLoad?.compact) {
    if ($("teamRealtimeList")) subscribeTeamRealtimeDashboard();
    if (typeof ensureOpsSalidasBoard === "function") ensureOpsSalidasBoard()?.start();
    refreshArcaBillingStatus();
  }
});

if(typeof phoneDashboard!=='undefined')phoneDashboard.addEventListener('change',()=>{
  if(!auth.currentUser || !isAdminProfile() || !dashboardLoad || dashboardLoad.compact===phoneDashboard.matches)return;
  const compact=phoneDashboard.matches;
  dashboardLoad=createDashboardLoad(compact?phoneSources:[...ADMIN_REQUIRED_SNAPSHOT_KEYS]);
  dashboardLoad.compact=compact;
  subscribeFleetDashboard();
  if(compact){
    unsubscribeTeamRealtimeDashboard();
    dismissAdminPendingAction();
  }else{
    if($("teamRealtimeList"))subscribeTeamRealtimeDashboard();
    if(typeof ensureOpsSalidasBoard==='function')ensureOpsSalidasBoard()?.start();
    refreshArcaBillingStatus();
  }
  renderAdminDashboardUpdates();
});

document.querySelectorAll("[data-mode]").forEach(btn => {
  btn.addEventListener("click", () => {
    if (activeSubmissionLocks.has("charge")) return;
    const mode = btn.dataset.mode;
    refreshArcaBillingStatus();
    $("chargeForm").reset();
    resetChargeRoute();
    syncChargeCustomerFields();
    clearPhotoPicker("digital");
    delete $("chargeForm").dataset.previewConfirmed;
    if ($("chargeRemisStep")) renderChargeRemisStep($("chargeRemisStep"), { numbers: REMIS_NUMBERS, selection: null });
    $("chargeMode").value = mode;
    $("chargeModal").dataset.tone = mode;
    $("chargeTitle").textContent = mode === "cash" ? "Cobro en efectivo y Uber" : "Cobro digital";
    $("chargeIntro").textContent = mode === "cash" ? "El dinero queda en tu poder." : "El pago ingresa a Explora. Adjuntá el comprobante.";
    $("chargeIcon").innerHTML = mode === "cash" ? '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><ellipse cx="12" cy="12" rx="3" ry="4"/></svg><img src="./assets/uber-logo.svg" alt="" width="34" height="12">' : '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/></svg>';
    $("chargeServiceDate").value = localDayKey();
    $("proofField").classList.toggle("hidden", mode !== "digital");
    $("chargeStatus").textContent = "";
    $("chargeStatus").className = "status";
    $("saveChargeBtn").disabled = false;
    $("saveChargeBtn").textContent = "Confirmar cobro";
    $("chargeModal").classList.remove("hidden");
    showChargeStep(0);
    renderChargePreview();
    $("chargeModal").scrollTop = 0;
    $("chargeAmount").focus({preventScroll:true});
  });
});

let arcaBillingDisplay = null;
function syncChargeCustomerFields() {
  const enabled = $("chargeNamedInvoice").checked;
  $("chargeCustomerFields").classList.toggle("hidden", !enabled);
  $("chargeNamedInvoice").setAttribute("aria-expanded", String(enabled));
  for (const id of ["chargeCustomerName","chargeCustomerDocType","chargeCustomerDoc","chargeCustomerVat"]) $(id).disabled = !enabled;
  $("chargeCustomerName").required = enabled;
  $("chargeCustomerDoc").required = enabled;
  $("chargeCustomerVat").required = enabled;
  const vat = $("chargeCustomerVat").value;
  const needsCuit = enabled && ["registered","monotributo","exempt"].includes(vat);
  if (needsCuit) $("chargeCustomerDocType").value = "CUIT";
  $("chargeCustomerDocType").disabled = !enabled || needsCuit;
  $("chargeCustomerInvoiceHint").textContent = !enabled ? "" :
    !["consumer","registered","monotributo","exempt"].includes(vat) ? "Confirmá la condición fiscal del receptor antes de solicitar la factura." :
    arcaBillingDisplay?.regime === "iva_exento" ? "Explora es IVA exento: corresponde Factura C a nombre del pasajero o empresa. La emisión depende de la autorización de ARCA." :
    arcaBillingDisplay?.regime === "monotributo" ? "Corresponde Factura C a nombre del pasajero o empresa. La emisión depende de la autorización de ARCA." :
    arcaBillingDisplay?.regime === "general" ? (["registered","monotributo"].includes(vat) ? "Factura A: ingresá el CUIT y la razón social del receptor. Se emitirá cuando ARCA la autorice." : "Factura B a nombre del pasajero. La clase de factura depende de la condición fiscal del emisor y del receptor.") :
    "Ingresá los datos fiscales del receptor. La clase de factura se determina al verificar la condición de Explora en ARCA.";
}
$("chargeNamedInvoice")?.addEventListener("change", syncChargeCustomerFields);
$("chargeCustomerVat")?.addEventListener("change", syncChargeCustomerFields);
function chargeDraftRequest() {
  return {
    version:"arca_c_v1",
    serviceDate:$("chargeServiceDate").value,
    origin:$("chargeOrigin").value.trim(), destination:$("chargeDestination").value.trim(),
    distanceKm:Number($("chargeDistance").value), scope:$("chargeTripScope").value,
    paymentChannel:$("chargeMode").value === "cash" ? "cash" : $("chargeDigitalType").value,
    customer:$("chargeNamedInvoice").checked ? {requested:true,name:$("chargeCustomerName").value.trim(),documentType:$("chargeCustomerDocType").value,documentNumber:$("chargeCustomerDoc").value.trim(),vatCondition:$("chargeCustomerVat").value} : {}
  };
}

function renderChargePreview() {
  const amount = parseMoneyInput($("chargeAmount").value) || 0;
  $("chargeInvoiceTotal").textContent = money(amount);
}
$("chargeAmount")?.addEventListener("input", renderChargePreview);
$("chargeModal")?.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("saveChargeBtn").disabled) $("chargeModal").classList.add("hidden");
  if (event.key === "Tab") {
    const controls = [...$("chargeModal").querySelectorAll('button,input,select,summary')].filter(el => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length);
    if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1).focus(); }
    else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus(); }
  }
});

document.querySelectorAll("[data-close]").forEach(btn => {
  btn.addEventListener("click", () => {
    $(btn.dataset.close).classList.add("hidden");
    if (btn.dataset.close === "driverProfileModal") driverProfileOpener?.focus();
    window.setTimeout(maybeShowDriverDebtConfirmation, 0);
    window.setTimeout(maybeShowUberDriverConfirmation, 100);
  });
});

// Se llama únicamente después de confirmar el guardado, sin una espera visual extra.
function closeModalAndGoTop(modalId) {
  $(modalId)?.classList.add("hidden");
  scheduleDashboardRender();
  flushDashboardRender();
  window.scrollTo({ top: 0, left: 0, behavior: "instant" });
}

function settlementState(balance, tense = "now") {
  const value = Math.abs(Number(balance || 0)) <= 0.5 ? 0 : Number(balance || 0);
  if (value > 0) {
    return {
      label: "Chofer debe",
      amount: value,
      payer: "driver"
    };
  }
  if (value < 0) {
    return {
      label: "Explora debe",
      amount: Math.abs(value),
      payer: "explora"
    };
  }
  return { label: "Cuentas equilibradas", amount: 0, payer: "balanced" };
}

function previewDefinition(kind, amount, details = {}) {
  const value = Math.max(0, Number(amount || 0));
  const definitions = {
    cash: {
      title: "Confirmar cobro en efectivo",
      subtitle: "El efectivo queda en tu billetera. Se reparte el neto y se suma 10% del bruto para Explora.",
      amountLabel: "Cobro en efectivo",
      impactLabel: "Reparto 50% + caja chica 10%",
      delta: value * 0.60,
      notice: "Se guardarán el cobro y su caja chica en el historial. ARCA desactivada: preparación de factura sin validez fiscal.",
      confirmLabel: "Confirmar cobro"
    },
    digital: {
      title: "Confirmar cobro digital",
      subtitle: "El digital queda en Explora. Se reparte el neto y se suma 10% del bruto para Explora.",
      amountLabel: "Cobro digital",
      impactLabel: "Reparto −50% + caja chica 10%",
      delta: value * -0.40,
      notice: "Se guardarán el cobro y su caja chica en el historial. ARCA desactivada: preparación de factura sin validez fiscal.",
      confirmLabel: "Confirmar cobro"
    },
    expense: {
      title: "Confirmar gasto",
      subtitle: "El gasto se descuenta de la billetera que pagó.",
      amountLabel: "Gasto total",
      impactLabel: "Compensación según quién pagó y a quién corresponde",
      delta: value * (details.expenseRate ?? -0.50),
      notice: "Al confirmar, el gasto se registrará en el saldo.",
      confirmLabel: "Confirmar gasto"
    },
    uber: {
      title: "Confirmar cierre semanal de Uber",
      subtitle: "Uber se contabiliza como efectivo, con reparto del 50% y caja chica del 10% para Explora.",
      amountLabel: "Ganancias semanales",
      impactLabel: "Reparto 50% + caja chica 10%",
      delta: value * .60,
      notice: "Se guarda la liquidación con su captura verificada.",
      confirmLabel: "Registrar liquidación"
    }
  };
  return definitions[kind] || definitions.expense;
}

function normalizedSettlementBalance(value) {
  const balance = Number(value || 0);
  return Math.abs(balance) > 0.5 ? balance : 0;
}

function operationImpactMessage(delta, afterBalance) {
  const change = Math.abs(Number(delta || 0));
  if (Math.abs(afterBalance) <= 0.5) return `La operación cambia la diferencia ${money(change)} y deja las cuentas equilibradas.`;
  return Number(delta || 0) > 0
    ? `La operación suma ${money(change)} al lado que debe liquidar el chofer.`
    : `La operación suma ${money(change)} al lado que debe liquidar Explora.`;
}

function renderOperationPreview() {
  if (!pendingOperationPreview) return;
  const details = pendingOperationPreview.details || {};
  const definition = previewDefinition(pendingOperationPreview.kind, pendingOperationPreview.amount, details);
  const beforeState = settlementState(pendingOperationPreview.beforeBalance, "before");
  const afterState = settlementState(pendingOperationPreview.afterBalance, "now");

  $("operationPreviewModal").dataset.tone = pendingOperationPreview.kind;
  $("operationPreviewModal").dataset.movementColor = movementColor({
    method:pendingOperationPreview.kind, type:pendingOperationPreview.kind === "expense" ? "expense_receipt" : "billing", ...details
  }, {expensePolicy:ExploraExpensePolicy});
  $("operationPreviewTitle").textContent = definition.title;
  $("operationPreviewSubtitle").textContent = definition.subtitle;
  $("operationPreviewAmountLabel").textContent = definition.amountLabel;
  $("operationPreviewAmount").textContent = money(pendingOperationPreview.amount);
  $("operationPreviewImpactLabel").textContent = definition.impactLabel;
  const isCharge = ["cash","digital"].includes(pendingOperationPreview.kind);
  const principal = pendingOperationPreview.amount * 0.5 * (pendingOperationPreview.kind === "cash" ? 1 : -1);
  if (isCharge) {
    $("operationPreviewImpact").innerHTML = `<span data-movement-color="${pendingOperationPreview.kind === "cash" ? "red" : "green"}" class="movement-value">${signedMoney(principal)}</span> / caja <span data-movement-color="red" class="movement-value">${signedMoney(pendingOperationPreview.amount * 0.10)}</span>`;
  } else $("operationPreviewImpact").textContent = signedMoney(definition.delta);
  $("operationPreviewBeforeLabel").textContent = beforeState.label;
  $("operationPreviewBeforeAmount").textContent = money(beforeState.amount);
  $("operationPreviewAfterLabel").textContent = afterState.label;
  $("operationPreviewAfterAmount").textContent = money(afterState.amount);
  $("operationPreviewImpactText").textContent = isCharge ? "Se muestra el reparto del neto y la caja chica del 10% del bruto. El resultado incluye ambos movimientos." : operationImpactMessage(definition.delta, pendingOperationPreview.afterBalance);
  $("operationPreviewNotice").textContent = pendingOperationPreview.kind === "uber"
    ? `${definition.notice} Nada se guarda antes de tocar Enviar a David.`
    : `${definition.notice} Nada se guarda antes de confirmar.`;
  $("operationPreviewConfirm").textContent = definition.confirmLabel;
  $("operationPreviewConfirm").disabled = false;
}

function openOperationPreview({ kind, amount, formId, details = {} }) {
  const definition = previewDefinition(kind, amount, details);
  const beforeBalance = settlementModel().balance;
  pendingOperationPreview = {
    kind,
    amount:Number(amount || 0),
    details,
    formId,
    beforeBalance,
    afterBalance:normalizedSettlementBalance(beforeBalance + definition.delta)
  };
  $("operationPreviewStatus").textContent = "";
  $("operationPreviewStatus").className = "status";
  renderOperationPreview();
  $("operationPreviewModal").classList.remove("hidden");
}

function closeOperationPreview() {
  $("operationPreviewModal")?.classList.add("hidden");
  pendingOperationPreview = null;
}

$("operationPreviewBack")?.addEventListener("click", closeOperationPreview);

$("operationPreviewConfirm")?.addEventListener("click", () => {
  if (!pendingOperationPreview) return;

  // Si llegó otra operación mientras el segundo aviso estaba abierto, se
  // actualiza la calculadora y se exige una nueva confirmación sobre ese valor.
  const currentBalance = settlementModel().balance;
  if (Math.abs(currentBalance - pendingOperationPreview.beforeBalance) > 0.5) {
    const definition = previewDefinition(
      pendingOperationPreview.kind,
      pendingOperationPreview.amount,
      pendingOperationPreview.details || {}
    );
    pendingOperationPreview.beforeBalance = currentBalance;
    pendingOperationPreview.afterBalance = normalizedSettlementBalance(currentBalance + definition.delta);
    $("operationPreviewStatus").textContent = "El saldo cambió. Revisá los valores actualizados y confirmá nuevamente.";
    $("operationPreviewStatus").className = "status error";
    renderOperationPreview();
    return;
  }

  const form = $(pendingOperationPreview.formId);
  if (!form) return;
  form.dataset.previewConfirmed = "true";
  $("operationPreviewConfirm").disabled = true;
  $("operationPreviewModal").classList.add("hidden");
  pendingOperationPreview = null;
  form.requestSubmit();
});

$("compensateDebtBtn")?.addEventListener("click", openDebtCompensationModal);

$("confirmDebtCompensation")?.addEventListener("click", async () => {
  const user = auth.currentUser;
  if (!user) return;

  // Se vuelve a calcular al confirmar para no utilizar un saldo desactualizado.
  const model = settlementModel();
  const amount = model.compensationAvailable;
  if (amount <= 0.5) {
    $("debtCompensationStatus").textContent = "Ya no hay saldo disponible para compensar.";
    $("debtCompensationStatus").className = "status error";
    return;
  }

  const remainingBalance = Math.max(0, model.balance - amount);
  const remainingReimbursement = Math.max(0, model.expenseReimbursement - amount);
  const button = $("confirmDebtCompensation");
  button.disabled = true;
  button.textContent = "Compensando…";
  $("debtCompensationStatus").textContent = "";

  try {
    // El identificador determinístico evita que dos dispositivos registren
    // dos veces la misma compensación antes de recibir la actualización.
    const compensationId = [
      "balance_comp",
      localDayKey(),
      Math.round(model.balance),
      Math.round(model.expenseHalf),
      Math.round(model.reimbursementApplied)
    ].join("_");
    const compensationRef = doc(db, ROOT_COLLECTIONS.payments, compensationId);
    await setDoc(compensationRef, {
      method: "digital",
      paymentMethod: "internal_compensation",
      type: "reimbursement_compensation",
      internalSettlementAdjustment: true,
      excludeFromBillingSettlement: true,
      suppressTelegram: true,
      amount,
      monto: amount,
      service: "Reintegro aplicado",
      detail: `Se utilizaron ${money(amount)} del reintegro de gastos para reducir la diferencia Chofer–Explora. Saldo restante: ${money(remainingBalance)}.`,
      compensationSource: "expense_reimbursement",
      reimbursementBefore: model.expenseReimbursement,
      reimbursementAfter: remainingReimbursement,
      settlementBefore: model.balance,
      settlementAfter: remainingBalance,
      internalReceipt: true,
      proofUrl: "",
      proofPath: "",
      dayKey: localDayKey(),
      operatorUid: user.uid,
      operatorName: currentDriverName(),
      driverUid: user.uid,
      choferUid: user.uid,
      uid: user.uid,
      driverName: currentDriverName(),
      businessId: BUSINESS_ID,
      weeklyPeriodId: currentWeeklyPeriodId(),
      createdAtMs: Date.now(),
      createdAt: serverTimestamp()
    });

    $("debtCompensationStatus").textContent = `Se aplicaron ${money(amount)} para reducir la diferencia Chofer–Explora.`;
    $("debtCompensationStatus").className = "status success";
    setTimeout(() => $("debtCompensationModal").classList.add("hidden"), 1200);
  } catch (err) {
    console.error(err);
    if (err?.code === "permission-denied") {
      $("debtCompensationStatus").textContent = "Esta compensación ya fue registrada. Actualizando los saldos…";
      $("debtCompensationStatus").className = "status success";
      setTimeout(() => $("debtCompensationModal").classList.add("hidden"), 1200);
    } else {
      $("debtCompensationStatus").textContent = "No se pudo compensar la diferencia. Intentá nuevamente.";
      $("debtCompensationStatus").className = "status error";
      button.disabled = false;
      button.textContent = "OK, compensar";
    }
  }
});

$("requestAdvanceBtn")?.addEventListener("click", openAdvanceModal);
$("advanceAmount")?.addEventListener("input", renderAdvanceQuote);

$("advanceForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const user = auth.currentUser;
  if (!user || isAdminProfile()) return;

  const principal = parseMoneyInput($("advanceAmount").value);
  const quote = advanceQuote(principal);
  if (!principal || principal <= 0) {
    $("advanceStatus").textContent = "Ingresá el monto que querés recibir.";
    $("advanceStatus").className = "status error";
    return;
  }
  if (principal > ADVANCE_MAX_AMOUNT) {
    $("advanceStatus").textContent = `El adelanto máximo es de ${money(ADVANCE_MAX_AMOUNT)}.`;
    $("advanceStatus").className = "status error";
    return;
  }
  const pendingAdvance = advances.some(item => /pending/.test(String(item.approvalStatus || item.status || "").toLowerCase()));
  if (pendingAdvance) {
    $("advanceStatus").textContent = "Ya tenés una solicitud de adelanto pendiente de respuesta de Admin.";
    $("advanceStatus").className = "status error";
    return;
  }

  // La elegibilidad se valida solamente al confirmar, tal como se informa
  // en el formulario. El chofer puede completar y revisar antes la cotización.
  const model = settlementModel();
  const difference = Math.abs(model.balance);
  if (difference >= ADVANCE_DIFFERENCE_LIMIT) {
    $("advanceStatus").textContent = model.balance > 0
      ? `Actualmente le debés ${money(difference)} a Explora. Reducí esa diferencia por debajo de ${money(ADVANCE_DIFFERENCE_LIMIT)} y volvé a solicitar el adelanto.`
      : `La diferencia actual entre Chofer y Explora es de ${money(difference)}. Debe ser menor a ${money(ADVANCE_DIFFERENCE_LIMIT)} para solicitar un adelanto.`;
    $("advanceStatus").className = "status error";
    return;
  }

  const button = $("confirmAdvanceBtn");
  button.disabled = true;
  button.textContent = "Solicitando…";
  $("advanceStatus").textContent = "";

  try {
    const advancesRef = collection(db, ROOT_COLLECTIONS.advances);
    await addDoc(advancesRef, {
      type: "cash_advance",
      loanType: "cash_advance",
      driverUid: user.uid,
      choferUid: user.uid,
      uid: user.uid,
      driverId: user.uid,
      driverName: currentDriverName(),
      amount: quote.principal,
      originalAmount: quote.principal,
      principalAmount: quote.principal,
      interestPercent: 40,
      interestAmount: quote.interest,
      totalDebt: quote.total,
      requestedTotalDebt: quote.total,
      remainingAmount: 0,
      repaidAmount: 0,
      status: "pending_admin_approval",
      approvalStatus: "pending",
      differenceAtRequest: difference,
      requestedDayKey: localDayKey(),
      weeklyPeriodId: currentWeeklyPeriodId(),
      operatorUid: user.uid,
      operatorName: currentDriverName(),
      businessId: BUSINESS_ID,
      createdAtMs: Date.now(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    $("advanceStatus").textContent = `Solicitud enviada. Admin debe aprobar el adelanto de ${money(quote.principal)} antes de que se active.`;
    $("advanceStatus").className = "status success";
    setTimeout(() => $("advanceModal").classList.add("hidden"), 1700);
  } catch (err) {
    console.error(err);
    $("advanceStatus").textContent = "No se pudo registrar el adelanto. Intentá nuevamente.";
    $("advanceStatus").className = "status error";
    button.disabled = false;
    button.textContent = "Confirmar adelanto";
  }
});

$("chargeForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  if ($( "saveChargeBtn").disabled) return;
  const step = Number($("chargeForm").dataset.step || 0);
  if (!validateChargeStep(step)) return;
  const steps = chargeSteps();
  const nextStep = steps[steps.indexOf(step) + 1];
  if (nextStep !== undefined) { showChargeStep(nextStep); return; }
  for (const previousStep of steps) { if (!validateChargeStep(previousStep)) return; }
  const user = auth.currentUser;
  if (!user) return;
  const mode = $("chargeMode").value;
  const service = mode === "cash" ? "Cobro en efectivo" : "Cobro digital";
  const amount = parseMoneyInput($("chargeAmount").value);
  const file = selectedPhotoFile("digital");
  const invoiceRequest = chargeDraftRequest();

  if (!amount || amount <= 0) {
    $("chargeStatus").textContent = "Ingresá un importe válido.";
    $("chargeStatus").className = "status error";
    return;
  }

  if (mode === "digital" && !file) {
    $("chargeStatus").textContent = "Adjuntá el comprobante del cobro digital.";
    $("chargeStatus").className = "status error";
    return;
  }
  if (!invoiceRequest.origin || !invoiceRequest.destination || !Number.isFinite(invoiceRequest.distanceKm) || invoiceRequest.distanceKm <= 0 || !invoiceRequest.serviceDate) {
    $("chargeStatus").textContent = "Completá origen, destino, kilómetros y fecha del servicio.";
    $("chargeStatus").className = "status error";
    return;
  }
  if (mode === "digital" && !advancesLoaded) {
    $("chargeStatus").textContent = "Esperá un momento mientras se actualiza el saldo de adelantos.";
    $("chargeStatus").className = "status error";
    return;
  }
  if (!acquireSubmissionLock("charge")) {
    $("chargeStatus").textContent = "Este cobro ya se está procesando.";
    $("chargeStatus").className = "status";
    return;
  }

  $("saveChargeBtn").disabled = true;
  setChargeFormBusy(true);
  $("saveChargeBtn").textContent = "Verificando…";
  $("chargeStatus").textContent = "";

  let fingerprint = "";
  let operation = null;
  let paymentRef = null;
  let completedSuccessfully = false;
  let writeAttempted = false;
  try {
    const enteredDetail = $("detail").value.trim();
    const chargeDelta = ExploraPeriodPolicy.chargeDelta(amount, mode);
    const remisSelection = readChargeRemisSelection($("chargeRemisStep") || document);
    fingerprint = await buildSubmissionFingerprint("charge", {
      mode,
      amount,
      detail:enteredDetail,
      invoiceRequest,
      remisNumber: remisSelection.viajePrivado ? null : remisSelection.remisNumber,
      viajePrivado: remisSelection.viajePrivado === true
    });
    const previousAttempt = safePendingRegistry("payment", user.uid)[fingerprint];
    operation = reservePendingOperation("payment", user.uid, fingerprint);
    paymentRef = doc(db, ROOT_COLLECTIONS.payments, operation.operationId);
    // Recover a lost acknowledgement before re-uploading the same proof.
    if (previousAttempt) {
      let previous = null;
      try { previous = await withOperationDeadline(getDocFromServer(paymentRef), 5000); }
      catch (error) { if (["permission-denied", "unauthenticated"].some(code => firebaseErrorCode(error).includes(code))) throw error; }
      if (previous && assertSameCommittedOperation(previous, operation.operationId, fingerprint)) {
        clearPendingOperation("payment", user.uid, fingerprint, operation.operationId);
        completedSuccessfully = true;
        $("chargeStatus").textContent = "Éxito. El cobro ya estaba registrado y se mantuvo una sola vez.";
        $("chargeStatus").className = "status success";
        $("chargeForm").reset();
        syncChargeCustomerFields();
        closeModalAndGoTop("chargeModal");
        return;
      }
    }

    let proofUrl = "";
    let proofPath = "";
    if (mode === "digital" && file) {
      const fileHash = await chargeReceiptIdentity(file);
      const savedProof = operation.receipt;
      if (savedProof?.fileHash === fileHash && savedProof.path?.startsWith(`billing_receipts/${user.uid}/`) && savedProof.url) {
        proofPath = savedProof.path;
        proofUrl = savedProof.url;
      } else {
        const uploaded = await chargeReceiptCache.get(file, user.uid, progress => {
          $("saveChargeBtn").textContent = progress.stage === "prepare" ? "Preparando comprobante…"
            : progress.stage === "ready" ? "Comprobante listo"
            : progress.percent < 100 ? `Subiendo comprobante ${progress.percent || 0}%…` : "Confirmando comprobante…";
        });
        proofPath = uploaded.path;
        proofUrl = uploaded.url;
        rememberChargeReceipt(user.uid, fingerprint, operation.operationId, {fileHash, path:proofPath, url:proofUrl});
      }
    }

    if (auth.currentUser?.uid !== user.uid) throw Object.assign(new Error("La sesión cambió."), {code:"unauthenticated"});

    const candidateAdvanceRefs = mode === "digital"
      ? advances
          .filter(item => advanceRemaining(item) > 0.5)
          .map(item => doc(db, ROOT_COLLECTIONS.advances, item.id))
      : [];

    // La transacción vuelve a leer los adelantos antes de descontarlos. Así,
    // dos cobros simultáneos no pueden pisarse ni perder una devolución.
    $("saveChargeBtn").textContent = "Guardando cobro…";
    writeAttempted = true;
    const transactionResult = await runTransactionWithRetry(async transaction => {
      const existingPayment = await transaction.get(paymentRef);
      if (assertSameCommittedOperation(existingPayment, operation.operationId, fingerprint)) {
        return { alreadyRegistered:true };
      }

      const advanceSnapshots = await Promise.all(candidateAdvanceRefs.map(advanceRef => transaction.get(advanceRef)));
      const freshAdvances = advanceSnapshots.filter(snap => snap.exists()).map(snap => ({id:snap.id, ...snap.data()}));

      const repaymentPlan = mode === "digital"
        ? planAdvanceRepayment(Math.floor(amount * 0.50), freshAdvances)
        : { allocations: [], totalApplied: 0 };
      const paymentDetail = [
        enteredDetail,
        repaymentPlan.totalApplied > 0.5 ? `Aplicado al adelanto: ${money(repaymentPlan.totalApplied)}` : ""
      ].filter(Boolean).join(" · ");

      const settlementBeforeCharge = captureSubmissionBalance("charge");
      const settlementAfterCharge = normalizedSettlementBalance(settlementBeforeCharge + chargeDelta);
      renderChargePreview();
      transaction.set(paymentRef, {
        method: mode,
        paymentMethod: mode === "cash" ? "cash" : "digital",
        metodoPago: mode === "cash" ? "cash" : "digital",
        financialCategory: mode === "cash" ? "cash" : "digital",
        type: mode === "cash" ? "billing" : "payment",
        amount,
        monto: amount,
        valor: amount,
        finalPrice: amount,
        service,
        serviceDescription: service,
        invoiceRequest,
        detail: paymentDetail,
        notes: paymentDetail,
        advanceRepaymentAmount: repaymentPlan.totalApplied,
        advanceAllocations: repaymentPlan.allocations.map(item => ({
          advanceId: item.id,
          amount: item.applied
        })),
        proofUrl,
        proofPath,
        receiptUrl: proofUrl,
        receiptPath: proofPath,
        receiptRequired: mode === "digital",
        settlementRuleVersion: ExploraPeriodPolicy.VERSION,
        grossAmount: amount,
        principalMovementAmount: (mode === "cash" ? amount : -amount) * 0.5,
        cashboxRate: 0.10,
        cashboxAmount: amount * 0.10,
        cashboxBeneficiary: "explora",
        moneyHolder: mode === "cash" ? "driver" : "explora",
        telegramSettlementBeforeBalance: settlementBeforeCharge,
        telegramSettlementAfterBalance: settlementAfterCharge,
        telegramSettlementPayer: settlementAfterCharge > 0.5 ? "driver" : settlementAfterCharge < -0.5 ? "explora" : "balanced",
        dayKey: localDayKey(),
        remisNumber: remisSelection.viajePrivado ? null : Number(remisSelection.remisNumber) || null,
        viajePrivado: remisSelection.viajePrivado === true,
        isPrivateTrip: remisSelection.viajePrivado === true,
        weeklyPeriodId: currentWeeklyPeriodId(),
        operatorUid: user.uid,
        operatorName: currentDriverName(),
        driverUid: user.uid,
        choferUid: user.uid,
        uid: user.uid,
        ownerUid: user.uid,
        driverId: user.uid,
        driverName: currentDriverName(),
        status: "completed",
        source: "barberia-main-migrated",
        idempotencyKey: operation.operationId,
        clientOperationId: operation.operationId,
        submissionFingerprint: fingerprint,
        idempotencyVersion: 1,
        createdAtMs: operation.createdAtMs,
        businessId: BUSINESS_ID,
        createdAt: serverTimestamp()
      });
      repaymentPlan.allocations.forEach(item => {
        const advanceRef = doc(db, ROOT_COLLECTIONS.advances, item.id);
        transaction.update(advanceRef, {
          remainingAmount: item.remainingAmount,
          repaidAmount: item.repaidAmount,
          status: item.status,
          updatedAt: serverTimestamp()
        });
      });
      return { alreadyRegistered:false };
    }, 15000);

    clearPendingOperation("payment", user.uid, fingerprint, operation.operationId);
    $("chargeStatus").textContent = transactionResult?.alreadyRegistered
      ? "Éxito. El cobro ya estaba registrado y se mantuvo una sola vez."
      : mode === "cash"
        ? "Cobro en efectivo guardado. Consultá su factura en Perfil → Facturas de viajes."
        : "Cobro digital guardado. Consultá su factura en Perfil → Facturas de viajes.";
    $("chargeStatus").className = "status success";
    completedSuccessfully = true;
    $("saveChargeBtn").textContent = "Éxito ✓";
    $("chargeForm").reset();
    syncChargeCustomerFields();
    closeModalAndGoTop("chargeModal");
  } catch (err) {
    console.error(err);
    const committed = shouldCheckUncertainWrite(err, writeAttempted) && paymentRef && operation && fingerprint
      ? await confirmCommittedOperation(paymentRef, operation.operationId, fingerprint)
      : false;
    if (committed) {
      clearPendingOperation("payment", user.uid, fingerprint, operation.operationId);
      $("chargeStatus").textContent = "Éxito. Cobro confirmado y registrado una sola vez.";
      $("chargeStatus").className = "status success";
      completedSuccessfully = true;
      $("saveChargeBtn").textContent = "Éxito ✓";
      $("chargeForm").reset();
    syncChargeCustomerFields();
      closeModalAndGoTop("chargeModal");
    } else {
      $("chargeStatus").textContent = receiptSaveError(err, "cobro");
      $("chargeStatus").className = "status error";
    }
  } finally {
    setChargeFormBusy(false);
    releaseSubmissionLock("charge");
    if (!completedSuccessfully) {
      $("saveChargeBtn").disabled = false;
      $("saveChargeBtn").textContent = "Confirmar cobro";
    }
  }
});

$("addExpenseBtn")?.addEventListener("click", () => {
  $("expenseForm").reset();
  $("expenseType").value = "";
  $("saveExpenseBtn").disabled = false;
  $("expenseStepBack").disabled = false;
  setPhotoPickerDisabled("expense", false);
  $("expenseModal").querySelectorAll("[data-close]").forEach(button => button.disabled = false);
  renderExpenseTypes();
  $("expenseModal").classList.remove("hidden");
  showExpenseStep(0);
});

$("addDebtBtn")?.addEventListener("click", () => {
  openAdminDebt(false);
});

let pendingGroupDebt=null;
async function registerGroupDriverDebt({admin,amount,detail,file}) {
  const drivers=adminDrivers.filter(d=>!adminDriverIsAdministrator(d)&&adminDriverIsActive(d));
  if(!drivers.length||drivers.length>400)throw new Error('Revisá la cantidad de choferes del grupo.');
  const fingerprint=JSON.stringify([admin.uid,drivers.map(d=>d.id).sort(),amount,detail,file.name,file.size,file.lastModified]);
  if(!pendingGroupDebt||pendingGroupDebt.fingerprint!==fingerprint){
    if(!window.confirm(`Deuda 100% grupal\n\n${drivers.map(adminDriverLabel).join(', ')}\n\n${money(amount)} por chofer\nTotal: ${money(amount*drivers.length)}\n\n¿Confirmar esta carga?`))throw new Error('Carga cancelada.');
    pendingGroupDebt={fingerprint,id:crypto.randomUUID()};
  }
  const id=pendingGroupDebt.id,proofPath=`deudas/${drivers[0].id}/grupo_${id}_${file.name.replace(/[^a-zA-Z0-9._-]/g,'_')}`;
  const storageRef=ref(storage,proofPath);
  await uploadBytes(storageRef,file);
  const proofUrl=await getDownloadURL(storageRef),auditRef=doc(db,'admin_audit','group_debt_'+id);
  await runTransaction(db,async tx=>{
    if((await tx.get(auditRef)).exists())return;
    const actor=currentProfile?.displayName||currentProfile?.username||'Administrador',now=Date.now();
    const attachment={proofUrl,proofPath,proofMimeType:file.type,proofFileName:file.name};
    for(const d of drivers)tx.set(doc(db,ROOT_COLLECTIONS.debts,`group_${id}_${d.id}`),{
      type:'admin_debt',debtType:'admin_debt',amount,monto:amount,totalAmount:amount,originalAmount:amount,remainingAmount:amount,saldoPendiente:amount,paidAmount:0,amountPaid:0,
      driverUid:d.id,choferUid:d.id,uid:d.id,ownerUid:d.id,driverId:d.id,operatorUid:d.id,driverName:adminDriverLabel(d),operatorName:adminDriverLabel(d),
      detail,reason:detail,notes:detail,...attachment,dayKey:localDayKey(),status:'active',debtStatus:'active',
      acknowledgedByDriver:false,driverConfirmationRequired:true,driverConfirmationVersion:1,
      createdByRole:'admin',registeredByAdmin:true,registrationOrigin:'admin_debt_menu',businessId:BUSINESS_ID,
      createdByUid:admin.uid,createdByName:actor,createdAtMs:now,createdAt:serverTimestamp(),groupDebtId:id,suppressTelegram:true
    });
    tx.set(auditRef,{action:'admin_group_debt_completed',groupDebtId:id,createdByUid:admin.uid,createdByName:actor,detail,amountPerDriver:amount,
      drivers:drivers.map(d=>({id:d.id,name:adminDriverLabel(d)})),...attachment,createdAtMs:now,createdAt:serverTimestamp()});
  });
}

$("debtForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile() || $("saveDebtBtn").disabled) return;

  if ($("debtDriver").dataset.driverScope && $("debtDriver").value !== $("debtDriver").dataset.driverScope) return;
  const groupDebt = $("debtDriver").value === "__all__";
  const driver = driverFromAdminControl("debtDriver");
  const amount = parseMoneyInput($("debtAmount").value);
  const detail = $("debtDetail").value.trim();
  const withoutReceipt = $("debtNoReceipt").checked;
  const file = withoutReceipt ? null : $("debtProof").files?.[0];

  if (!groupDebt && (!driver || !adminDriverIsActive(driver))) {
    $("debtStatus").textContent = "Seleccioná un chofer activo.";
    $("debtStatus").className = "status error";
    return;
  }
  if (!amount || amount <= 0) {
    $("debtStatus").textContent = "Ingresá un importe válido.";
    $("debtStatus").className = "status error";
    return;
  }
  if (!detail) {
    $("debtStatus").textContent = "Indicá el motivo de la deuda.";
    $("debtStatus").className = "status error";
    return;
  }
  if ((groupDebt && withoutReceipt) || (!file && !withoutReceipt)) {
    $("debtStatus").textContent = groupDebt ? "Adjuntá el comprobante de la deuda grupal." : "Adjuntá el comprobante o seleccioná Sin comprobante.";
    $("debtStatus").className = "status error";
    return;
  }

  $("saveDebtBtn").disabled = true;
  $("saveDebtBtn").textContent = "Guardando…";
  $("debtStatus").textContent = "";

  try {
    if(groupDebt){
      await registerGroupDriverDebt({admin,amount,detail,file});
      $("debtModal").classList.add("hidden");
      return;
    }
    const settlementBeforeDebt = adminBillingBalanceForDriver(driver);
    const debtBalanceBefore = adminDebts
      .filter(item => adminRecordBelongsToDriver(item, driver))
      .filter(item => !movementIsDeleted(item) && debtImpactsSettlement(item))
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const settlementAfterDebt = settlementBeforeDebt + amount;
    const now = Date.now();
    let proofUrl = '', proofPath = '', attachment;
    if (withoutReceipt) {
      attachment = {...adminReceiptWaiver(admin, now), proofUrl, proofPath, receiptUrl:'', receiptPath:''};
    } else {
      const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      proofPath = `deudas/${driver.id}/${localDayKey()}_${now}_${cleanName}`;
      const storageRef = ref(storage, proofPath);
      await uploadBytes(storageRef, file);
      proofUrl = await getDownloadURL(storageRef);
      attachment = {proofUrl, proofPath, receiptUrl:proofUrl, receiptPath:proofPath,
        proofMimeType:file.type||'', proofFileName:file.name||cleanName,
        receiptMimeType:file.type||'', receiptFileName:file.name||cleanName};
    }

    const debtRef = await addDoc(collection(db, ROOT_COLLECTIONS.debts), {
      type: "admin_debt",
      debtType: "admin_debt",
      amount,
      monto: amount,
      totalAmount: amount,
      originalAmount: amount,
      remainingAmount: amount,
      saldoPendiente: amount,
      paidAmount: 0,
      amountPaid: 0,
      detail,
      reason: detail,
      notes: detail,
      ...attachment,
      dayKey: localDayKey(),
      driverUid: driver.id,
      choferUid: driver.id,
      uid: driver.id,
      ownerUid: driver.id,
      driverId: driver.id,
      operatorUid: driver.id,
      driverName: adminDriverLabel(driver),
      operatorName: adminDriverLabel(driver),
      sourceModule: "pendientes",
      status: "active",
      debtStatus: "active",
      acknowledgedByDriver: false,
      driverConfirmationRequired: true,
      driverConfirmationVersion: 1,
      createdByRole: "admin",
      registeredByAdmin: true,
      registrationOrigin: "admin_debt_menu",
      driverDebtBalanceBefore: debtBalanceBefore,
      driverDebtBalanceAfter: debtBalanceBefore + amount,
      telegramSettlementBeforeBalance: settlementBeforeDebt,
      telegramSettlementAfterBalance: settlementAfterDebt,
      telegramSettlementPayer: settlementAfterDebt > 0.5 ? "driver" : settlementAfterDebt < -0.5 ? "explora" : "balanced",
      businessId: BUSINESS_ID,
      createdByUid: admin.uid,
      createdByName: currentProfile?.displayName || currentProfile?.username || "Administrador",
      createdAtMs: now,
      createdAt: serverTimestamp()
    });

    await writeAdminAudit("admin_add_driver_debt", {
      targetUid: driver.id,
      targetName: adminDriverLabel(driver),
      debtId: debtRef.id,
      amount,
      detail,
      proofUrl,
      ...(withoutReceipt ? adminReceiptWaiver(admin, now) : {})
    });

    $("debtStatus").textContent = `Deuda de ${money(amount)} agregada a ${adminDriverLabel(driver)}.`;
    $("debtStatus").className = "status success";
    setTimeout(() => $("debtModal").classList.add("hidden"), 900);
  } catch (err) {
    console.error(err);
    $("debtStatus").textContent = groupDebt ? (err?.message || "No se pudo registrar la deuda grupal.") : "No se pudo registrar la deuda.";
    $("debtStatus").className = "status error";
  } finally {
    $("saveDebtBtn").disabled = false;
    $("saveDebtBtn").textContent = "Registrar deuda";
  }
});



$("adminAdjustmentForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile() || $("saveAdminAdjustmentBtn").disabled) return;

  const driver = driverFromAdminControl("adjustmentDriver");
  const movementType = $("adjustmentType").value;
  const amount = parseMoneyInput($("adjustmentAmount").value);
  const detail = $("adjustmentDetail").value.trim();
  const withoutReceipt = $("adjustmentNoReceipt").checked;
  const file = withoutReceipt ? null : $("adjustmentProof").files?.[0];
  const status = $("adminAdjustmentStatus");
  const button = $("saveAdminAdjustmentBtn");

  if (!driver) {
    status.textContent = "Seleccioná un chofer.";
    status.className = "status error";
    return;
  }
  if (!amount || amount <= 0) {
    status.textContent = "Ingresá un importe válido.";
    status.className = "status error";
    return;
  }
  if (!detail) {
    status.textContent = "Indicá el motivo del movimiento.";
    status.className = "status error";
    return;
  }
  if (!file && !withoutReceipt) {
    status.textContent = "Adjuntá el comprobante.";
    status.className = "status error";
    return;
  }

  if (movementType === "debt_payment") {
    const debtTotal = adminOpenDebtTotalForDriver(driver);
    if (debtTotal <= 0.5) {
      status.textContent = `${adminDriverLabel(driver)} no tiene deuda pendiente.`;
      status.className = "status error";
      return;
    }
    if (amount > debtTotal + 0.5) {
      status.textContent = `El pago no puede superar la deuda pendiente de ${money(debtTotal)}.`;
      status.className = "status error";
      return;
    }
  }

  button.disabled = true;
  button.textContent = "Guardando…";
  status.textContent = "";

  try {
    let proofUrl = '', proofPath = '';
    const receiptAudit = withoutReceipt ? adminReceiptWaiver(admin) : {};
    if (file) {
      const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const folder = movementType === "debt_payment" ? "deudas" : "billing_receipts";
      proofPath = movementType === "debt_payment"
        ? `${folder}/${driver.id}/pagos/${localDayKey()}_${Date.now()}_${cleanName}`
        : `${folder}/${driver.id}/admin_${localDayKey()}_${Date.now()}_${cleanName}`;
      const storageRef = ref(storage, proofPath);
      await uploadBytes(storageRef, file);
      proofUrl = await getDownloadURL(storageRef);
    }
    if (auth.currentUser?.uid !== admin.uid || !isAdminProfile()) throw new Error('La sesión cambió.');

    if (movementType === "debt_payment") {
      const localDebts = adminOpenDebtItemsForDriver(driver);
      const debtRefs = localDebts.map(item => doc(db, ROOT_COLLECTIONS.debts, item.id));
      const paymentRef = doc(collection(db, ROOT_COLLECTIONS.debtPayments));

      await runTransaction(db, async transaction => {
        const snapshots = [];
        for (const debtRef of debtRefs) snapshots.push(await transaction.get(debtRef));

        let remainingPayment = amount;
        const allocations = [];

        for (const snap of snapshots) {
          if (!snap.exists() || remainingPayment <= 0.5) continue;
          const data = snap.data() || {};
          const statusText = String(data.status || data.debtStatus || "").toLowerCase();
          if (/paid|pagad|closed|cerrad|cancel|anulad|deleted|eliminad/.test(statusText)) continue;

          const currentRemaining = Math.max(0, Number(data.remainingAmount ?? data.saldoPendiente ?? data.amount ?? data.totalAmount ?? 0) || 0);
          if (currentRemaining <= 0.5) continue;
          const applied = Math.min(currentRemaining, remainingPayment);
          const nextRemaining = Math.max(0, currentRemaining - applied);
          const previousPaid = Math.max(0, Number(data.paidAmount ?? data.amountPaid ?? 0) || 0);
          const nextPaid = previousPaid + applied;

          transaction.update(snap.ref, {
            remainingAmount: nextRemaining,
            saldoPendiente: nextRemaining,
            paidAmount: nextPaid,
            amountPaid: nextPaid,
            status: nextRemaining <= 0.5 ? "paid" : "active",
            debtStatus: nextRemaining <= 0.5 ? "paid" : "active",
            lastPaymentAt: serverTimestamp(),
            lastPaymentAtMs: Date.now(),
            lastPaymentMethod: "admin_registered_payment",
            updatedAt: serverTimestamp(),
            updatedAtMs: Date.now()
          });

          allocations.push({ debtId: snap.id, amount: applied });
          remainingPayment -= applied;
        }

        transaction.set(paymentRef, {
          type: "admin_debt_payment",
          operationType: "debt_payment",
          paymentMethod: "admin_registered_payment",
          amount,
          monto: amount,
          detail,
          notes: detail,
          allocations,
          ...receiptAudit,
          proofUrl,
          proofPath,
          receiptUrl: proofUrl,
          receiptPath: proofPath,
          driverUid: driver.id,
          choferUid: driver.id,
          uid: driver.id,
          ownerUid: driver.id,
          driverId: driver.id,
          operatorUid: driver.id,
          driverName: adminDriverLabel(driver),
          operatorName: adminDriverLabel(driver),
          sourceModule: "pendientes",
          createdByUid: admin.uid,
          createdByRole: "admin",
          createdByName: currentProfile?.displayName || currentProfile?.username || "Administrador",
          businessId: BUSINESS_ID,
          dayKey: localDayKey(),
          createdAtMs: Date.now(),
          createdAt: serverTimestamp()
        });
      });

      await writeAdminAudit("admin_register_driver_debt_payment", {
        targetUid: driver.id,
        targetName: adminDriverLabel(driver),
        amount,
        detail,
        proofUrl
      });

      status.textContent = `Pago de deuda de ${money(amount)} registrado para ${adminDriverLabel(driver)}.`;
    } else {
      const direction = movementType === "explora_to_driver" ? "explora_to_driver" : "driver_to_explora";
      const method = direction === "explora_to_driver" ? "cash" : "digital";
      const service = direction === "explora_to_driver" ? "Ajuste de Explora" : "Ajuste del chofer";
      const paymentRef = await addDoc(collection(db, ROOT_COLLECTIONS.payments), {
        method,
        paymentMethod: "admin_manual_adjustment",
        metodoPago: "admin_manual_adjustment",
        financialCategory: "admin_manual_adjustment",
        type: "settlement_adjustment",
        operationType: "settlement_adjustment",
        sourceModule: "facturacion",
        affectsBillingSettlement: true,
        adjustmentDirection: direction,
        internalSettlementAdjustment: true,
        excludeFromBillingSettlement: true,
        suppressTelegram: true,
        amount,
        monto: amount,
        service,
        detail,
        notes: detail,
        ...receiptAudit,
        proofUrl,
        proofPath,
        receiptUrl: proofUrl,
        receiptPath: proofPath,
        dayKey: localDayKey(),
        weeklyPeriodId: currentWeeklyPeriodId(),
        driverUid: driver.id,
        choferUid: driver.id,
        uid: driver.id,
        ownerUid: driver.id,
        driverId: driver.id,
        operatorUid: driver.id,
        driverName: adminDriverLabel(driver),
        operatorName: adminDriverLabel(driver),
        createdByUid: admin.uid,
        createdByRole: "admin",
        createdByName: currentProfile?.displayName || currentProfile?.username || "Administrador",
        businessId: BUSINESS_ID,
        createdAtMs: Date.now(),
        createdAt: serverTimestamp()
      });

      await writeAdminAudit("admin_register_billing_adjustment", {
        targetUid: driver.id,
        targetName: adminDriverLabel(driver),
        paymentId: paymentRef.id,
        direction,
        amount,
        detail,
        proofUrl
      });

      status.textContent = `${service} por ${money(amount)} registrado para ${adminDriverLabel(driver)}.`;
    }

    status.className = "status success";
    $("adminAdjustmentForm").reset();
    renderAdminDriverOptions();
    setTimeout(() => $("adminAdjustmentModal").classList.add("hidden"), 1100);
  } catch (err) {
    console.error(err);
    status.textContent = "No se pudo registrar el movimiento.";
    status.className = "status error";
  } finally {
    button.disabled = false;
    button.textContent = "Registrar movimiento";
  }
});

async function annulAdminDebt(debtId = "") {
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile() || !debtId) return;

  const debt = adminDebts.find(item => item.id === debtId);
  if (!debt || Number(debt.amount || 0) <= 0.5) return;

  const reason = window.prompt("Motivo de la anulación de la deuda:");
  if (!String(reason || "").trim()) return;

  const status = $("adminHistoryStatus");
  status.textContent = "Anulando deuda…";
  status.className = "status";

  try {
    const debtRef = doc(db, ROOT_COLLECTIONS.debts, debtId);
    await setDoc(debtRef, {
      remainingAmount: 0,
      saldoPendiente: 0,
      status: "anulado",
      debtStatus: "anulado",
      annulledReason: String(reason).trim(),
      annulledByUid: admin.uid,
      annulledByName: currentProfile?.displayName || currentProfile?.username || "Administrador",
      annulledAtMs: Date.now(),
      annulledAt: serverTimestamp(),
      updatedAtMs: Date.now(),
      updatedAt: serverTimestamp()
    }, { merge: true });

    await writeAdminAudit("admin_annul_driver_debt", {
      targetUid: debt.operatorUid || debt.driverUid || debt.uid || "",
      debtId,
      originalAmount: Number(debt.totalAmount || debt.amount || 0),
      reason: String(reason).trim()
    });

    status.textContent = "Deuda anulada. El movimiento quedó registrado en el historial.";
    status.className = "status success";
  } catch (err) {
    console.error(err);
    status.textContent = "No se pudo anular la deuda.";
    status.className = "status error";
  }
}

$("expenseForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const user = auth.currentUser;
  if (!user) return;

  if ($("saveExpenseBtn").disabled) return;
  const step = Number($("expenseForm").dataset.step || 0);
  if (!validateExpenseStep(step)) return;
  if (step < 2) { showExpenseStep(step + 1); return; }
  for (const requiredStep of [0,1,2]) if (!validateExpenseStep(requiredStep)) return;
  const type = ExploraExpensePolicy.find($("expenseType").value);
  const amount = parseMoneyInput($("expenseAmount").value);
  const detail = $("expenseDetail").value.trim() || type.label;
  const file = selectedPhotoFile("expense");
  const refundRate = type.refundRate;
  const expensePaymentMethod = "cash";
  const expenseDelta = amount * ExploraPeriodPolicy.expenseRate({expensePaymentMethod}, type);
  if (!acquireSubmissionLock("expense")) {
    $("expenseStatus").textContent = "Este gasto ya se está procesando.";
    $("expenseStatus").className = "status";
    return;
  }

  $("saveExpenseBtn").disabled = true;
  $("expenseStepBack").disabled = true;
  setPhotoPickerDisabled("expense", true);
  $("expenseModal").querySelectorAll("[data-close]").forEach(button => button.disabled = true);
  $("saveExpenseBtn").textContent = "Verificando…";
  $("expenseStatus").textContent = "";

  let fingerprint = "";
  let operation = null;
  let expenseRef = null;
  let completedSuccessfully = false;
  let writeAttempted = false;
  let expenseBeforeBalance = 0;
  let expenseAfterBalance = 0;
  try {
    fingerprint = await buildSubmissionFingerprint("expense", {
      amount,
      detail,
      expenseType:type.id,
      receiptFlowVersion:ExploraExpensePolicy.version,
      expensePaymentMethod, settlementRuleVersion:ExploraPeriodPolicy.VERSION
    });
    const previousAttempt = safePendingRegistry("expense", user.uid)[fingerprint];
    operation = reservePendingOperation("expense", user.uid, fingerprint);
    expenseRef = doc(db, ROOT_COLLECTIONS.expenses, operation.operationId);
    // A retry must keep the original committed balance snapshot.
    let alreadyCommitted = false;
    if (previousAttempt) {
      try {
        const existing = await withOperationDeadline(getDocFromServer(expenseRef), 5000);
        alreadyCommitted = assertSameCommittedOperation(existing, operation.operationId, fingerprint);
      } catch (error) {
        if (error.code === "operation-id-conflict") throw error;
        // A missing expense cannot yet be read under the ownership rules.
      }
    }
    if (alreadyCommitted) {
      clearPendingOperation("expense", user.uid, fingerprint, operation.operationId);
      $("expenseStatus").textContent = "Éxito. El gasto ya estaba registrado.";
      $("expenseStatus").className = "status success";
      completedSuccessfully = true;
      $("saveExpenseBtn").textContent = "Éxito ✓";
      closeModalAndGoTop("expenseModal");
      return;
    }
    $("saveExpenseBtn").textContent = "Preparando comprobante…";

    const uploadFile = await prepareReceiptFile(file);
    const cleanName = uploadFile.name.replace(/[^a-zA-Z0-9._-]/g,"_");
    const proofPath = `gastos/${user.uid}/${operation.operationId}/comprobante_${cleanName}`;
    const storageRef = ref(storage, proofPath);
    const uploaded = await uploadReceiptFile({reference:storageRef, file:uploadFile, uploadBytesResumable, getDownloadURL,
      onProgress:percent => { $("saveExpenseBtn").textContent = percent < 100 ? `Subiendo comprobante ${percent}%…` : "Confirmando comprobante…"; }});
    const proofUrl = uploaded.url;
    $("saveExpenseBtn").textContent = "Guardando gasto…";

    // El gasto completo suma deuda y su reintegro se descuenta en el mismo registro.
    // Se congela el saldo justo antes del alta para mostrar el cambio exacto en el modal
    // y para que Telegram informe el mismo resultado que ve el chofer.
    const recognizedExpense = amount * refundRate;
    expenseBeforeBalance = captureSubmissionBalance("expense");
    renderExpensePreview();
    const rawAfterBalance = expenseBeforeBalance + expenseDelta;
    expenseAfterBalance = Math.abs(rawAfterBalance) > 0.5 ? rawAfterBalance : 0;

    // El ID estable evita duplicados; las reglas preservan los datos ya registrados.
    const expensePayload = {
      amount,
      settlementRuleVersion:ExploraPeriodPolicy.VERSION, expensePaymentMethod,
      driverDebtAmount:type.group === "driver" && expensePaymentMethod === "digital" ? amount : 0,
      monto: amount,
      detail,
      notes: detail,
      expenseType: type.id,
      tipo: type.id,
      category: type.id,
      expenseLabel: type.label,
      expenseResponsibility: type.group,
      reimbursementRate: refundRate,
      driverExpenseRate: 1 - refundRate,
      proofUrl,
      proofPath,
      receiptUrl: proofUrl,
      receiptPath: proofPath,
      dayKey: localDayKey(),
      weeklyPeriodId: currentWeeklyPeriodId(),
      operatorUid: user.uid,
      operatorName: currentDriverName(),
      driverUid: user.uid,
      choferUid: user.uid,
      uid: user.uid,
      ownerUid: user.uid,
      driverId: user.uid,
      choferId: user.uid,
      driverName: currentDriverName(),
      choferNombre: currentDriverName(),
      payerRole: expensePaymentMethod === "cash" ? "driver" : "explora",
      sharedRate: 1 - refundRate,
      porcentajeCompartido: (1 - refundRate) * 100,
      autoApplyToBilling: true,
      billingImpactMode: "expense_policy",
      receiptFlowVersion: ExploraExpensePolicy.version,
      billingImpactAmount: expenseDelta,
      telegramExpenseLoadedAmount: amount,
      telegramExpenseRecognizedAmount: recognizedExpense,
      telegramSettlementBeforeBalance: expenseBeforeBalance,
      telegramSettlementAfterBalance: expenseAfterBalance,
      telegramSettlementPayer: expenseAfterBalance > 0.5 ? "driver" : expenseAfterBalance < -0.5 ? "explora" : "balanced",
      status: "active",
      idempotencyKey: operation.operationId,
      clientOperationId: operation.operationId,
      submissionFingerprint: fingerprint,
      idempotencyVersion: 1,
      createdAtMs: operation.createdAtMs,
      businessId: BUSINESS_ID,
      createdAt: serverTimestamp()
    };
    writeAttempted = true;
    await withOperationDeadline(setDoc(expenseRef, expensePayload), 45000, "La conexión tardó demasiado en confirmar el gasto.");
    const transactionResult = { alreadyRegistered:false };

    clearPendingOperation("expense", user.uid, fingerprint, operation.operationId);
    $("expenseStatus").textContent = transactionResult?.alreadyRegistered
      ? "Éxito. El gasto ya estaba registrado y se mantuvo una sola vez."
      : "Éxito. Gasto registrado correctamente.";
    $("expenseStatus").className = "status success";
    completedSuccessfully = true;
    $("saveExpenseBtn").textContent = "Éxito ✓";
    $("expenseForm").reset();
    closeModalAndGoTop("expenseModal");
  } catch (err) {
    console.error(err);
    // An earlier timed-out write may commit between the retry preflight and setDoc.
    // Immutable expense rules then reject the retry: check that exact ID once.
    const permissionAfterWrite = writeAttempted && firebaseErrorCode(err).includes("permission-denied");
    const committed = (permissionAfterWrite || shouldCheckUncertainWrite(err, writeAttempted)) && expenseRef && operation && fingerprint
      ? await confirmCommittedOperation(expenseRef, operation.operationId, fingerprint, {attempts:permissionAfterWrite ? 1 : 3})
      : false;
    if (committed) {
      clearPendingOperation("expense", user.uid, fingerprint, operation.operationId);
      $("expenseStatus").textContent = "Éxito. Gasto confirmado y registrado una sola vez.";
      $("expenseStatus").className = "status success";
      completedSuccessfully = true;
      $("saveExpenseBtn").textContent = "Éxito ✓";
      $("expenseForm").reset();
      closeModalAndGoTop("expenseModal");
    } else {
      $("expenseStatus").textContent = receiptSaveError(err, "gasto");
      $("expenseStatus").className = "status error";
    }
  } finally {
    releaseSubmissionLock("expense");
    if (!completedSuccessfully) {
      $("expenseStepBack").disabled = false;
      setPhotoPickerDisabled("expense", false);
      $("expenseModal").querySelectorAll("[data-close]").forEach(button => button.disabled = false);
      $("saveExpenseBtn").disabled = false;
      $("saveExpenseBtn").textContent = "Confirmar gasto";
    }
  }
});

function parseUberAmount(value) {
  const text = String(value || '').replace(/[^0-9.,]/g,'');
  if (!text) return 0;
  const normalized = text.includes(',') ? text.replace(/\./g,'').replace(',','.') : /\.\d{3}(?:\.\d{3})*$/.test(text) ? text.replace(/\./g,'') : text;
  return Number(normalized);
}
let uberStep = 0;
let uberProofCheck = null;
let uberScanBusy = false;
let uberProofPreviewUrl = "";
function renderUberStep(step = uberStep) {
  uberStep = step;
  document.querySelectorAll("[data-uber-step]").forEach(panel => panel.classList.toggle("hidden", Number(panel.dataset.uberStep) !== step));
  $("uberStepLabel").textContent = "Paso " + (step + 1) + " de 3 · " + ["Monto", "Captura", "Movimientos"][step];
  $("uberStepTrack").innerHTML = [0,1,2].map(index => '<span class="' + (index <= step ? 'complete' : '') + '"></span>').join("");
  $("uberStepBack").textContent = step ? "Atrás" : "Cancelar";
  $("saveUberBtn").textContent = step === 2 ? "Registrar liquidación" : "Continuar";
  const week = selectedPendingUberWeek();
  $("uberWeekCaption").textContent = week ? "Semana del " + week.label : "Sin semanas pendientes";
  $("uberProofWeek").textContent = week ? "Captura de la semana del " + week.label : "";
  $("uberExampleWeek").textContent = week ? week.label : "Semana anterior";
  $("uberExampleAmount").textContent = money(parseUberAmount($("uberGrossAmount").value) || 100000);
  $("uberStatus").textContent = "";
  if (step === 2) renderUberAccountPreview();
}
function renderUberAccountPreview() {
  const amount = parseUberAmount($("uberGrossAmount").value) || 0;
  const before = previewSettlementBalance("uber");
  const row = (start, delta, end) => '<div><span>Antes</span><small>' + escapeHtml(settlementPreviewCopy(start).label) + '</small><strong>' + money(Math.abs(start)) + '</strong></div><div><span>Impacto</span><strong class="positive">+' + money(delta) + '</strong></div><div><span>Después</span><small>' + escapeHtml(settlementPreviewCopy(end).label) + '</small><strong>' + money(Math.abs(end)) + '</strong></div>';
  $("uberPrincipalPreview").innerHTML = row(before, amount * .5, before + amount * .5);
  $("uberCashboxPreview").innerHTML = row(before + amount * .5, amount * .10, before + amount * .60);
}
async function uberPhotoAsJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const picture = new Image(); picture.src = url;
    await picture.decode();
    const scale = Math.min(1, 2200 / Math.max(picture.naturalWidth, picture.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(picture.naturalWidth * scale); canvas.height = Math.round(picture.naturalHeight * scale);
    const context = canvas.getContext("2d");
    context.fillStyle = "white"; context.fillRect(0,0,canvas.width,canvas.height); context.drawImage(picture,0,0,canvas.width,canvas.height);
    return canvas.toDataURL("image/jpeg",0.94).split(",")[1];
  } finally { URL.revokeObjectURL(url); }
}
async function verifyUberPhoto(file, week, amount) {
  uberScanBusy = true;
  $("saveUberBtn").disabled = true;
  $("uberStepBack").disabled = true;
  setPhotoPickerDisabled("uber",true);
  $("uberScanFeedback").textContent = "Leyendo la semana y el total de la captura…";
  $("uberScanExample").classList.add("hidden");
  try {
    const image = await uberPhotoAsJpeg(file);
    const {data} = await httpsCallable(functions,"verifyUberScreenshot",{timeout:90000})({image,amount,weekStartDate:week.weekStartDate,weekCloseDate:week.weekCloseDate});
    if (file !== selectedPhotoFile("uber") || amount !== parseUberAmount($("uberGrossAmount").value) || week.weekStartDate !== selectedPendingUberWeek()?.weekStartDate) return false;
    if (!data.valid) {
      uberProofCheck = null;
      $("uberScanFeedback").textContent = data.reason;
      $("uberScanExample").classList.remove("hidden");
      return false;
    }
    uberProofCheck = {...data,checkedAt:Date.now()};
    $("uberScanFeedback").textContent = "Semana y total coinciden.";
    return true;
  } catch (error) {
    uberProofCheck = null;
    $("uberScanFeedback").textContent = "No pudimos verificar la captura. Subí una imagen nítida de la semana indicada y volvé a intentarlo.";
    $("uberScanExample").classList.remove("hidden");
    return false;
  } finally {
    uberScanBusy = false;
    $("saveUberBtn").disabled = false;
    $("uberStepBack").disabled = false;
    setPhotoPickerDisabled("uber",false);
  }
}
$("uberReplacePhoto")?.addEventListener("click", () => $("uberProof").click());
$("uberGrossAmount")?.addEventListener("input", () => { uberProofCheck = null; });
$("uberStepBack")?.addEventListener("click", () => {
  if ($("saveUberBtn").disabled) return;
  if (uberStep) renderUberStep(uberStep - 1);
  else $("uberModal").classList.add("hidden");
});
function refreshUberProofPreview() {
  uberProofCheck = null;
  $("uberScanFeedback").textContent = "";
  if (uberProofPreviewUrl) URL.revokeObjectURL(uberProofPreviewUrl);
  const file = selectedPhotoFile("uber");
  uberProofPreviewUrl = file && file.type.startsWith("image/") ? URL.createObjectURL(file) : "";
  const preview = $("uberProofPreview");
  preview.classList.toggle("hidden", !uberProofPreviewUrl);
  if (uberProofPreviewUrl) preview.src = uberProofPreviewUrl;
  else preview.removeAttribute("src");
}
photoPicker("uber")?.addEventListener("change", refreshUberProofPreview);
$("uberForm")?.addEventListener("reset", () => setTimeout(refreshUberProofPreview, 0));

$("addUberBtn")?.addEventListener("click", () => periodClose.open());

$("uberWeekSelect")?.addEventListener("change", updateUberWeekSummary);

$("openUberHelpBtn")?.addEventListener("click", () => {
  $("uberHelpModal")?.classList.remove("hidden");
});

$("closeUberHelpBtn")?.addEventListener("click", () => {
  $("uberHelpModal")?.classList.add("hidden");
});

$("uberForm")?.addEventListener("submit", e => {
  e.preventDefault();
  $("uberStatus").textContent = "El administrador registra el cierre semanal de Uber desde Fleet. Consultá el resultado en Billeteras.";
});

function resetDriverClose() {
  selectedCloseDirection = "";
  selectedDriverClosePaymentMethod = "cash";
  $("driverCloseForm").reset();
  $("driverCloseForm").classList.add("hidden");
  $("driverCloseAmountField").classList.add("hidden");
  $("driverClosePaymentPreview")?.classList.add("hidden");
  $("driverClosePaymentMethodField")?.classList.add("hidden");
  $("driverClosePaymentInstruction")?.classList.add("hidden");
  $("driverCloseProofField").classList.add("hidden");
  $("exploraTransferData")?.classList.add("hidden");
  $("driverCollectBankFields")?.classList.add("hidden");
  $("adminProofNotice").classList.add("hidden");
  $("driverCloseProof").required = false;
  $("driverCollectAlias").required = false;
  $("driverCollectCuit").required = false;
  $("closeStatus").textContent = "";
  $("closeStatus").className = "status";
  document.querySelectorAll("[data-driver-close-payment-method]").forEach(button => {
    const selected = button.dataset.driverClosePaymentMethod === "cash";
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  });
}

function updateDriverClosePreview() {
  const model = settlementModel();
  const preview = $("driverClosePaymentPreview");
  if (!preview || !selectedCloseDirection) return;

  if (selectedCloseDirection === "explora_to_driver") {
    $("driverCloseCurrentBalanceLabel").textContent = "Total que tenés para cobrar";
    $("driverClosePaymentAmountLabel").textContent = "Explora te pagará";
    $("driverCloseNewBalanceLabel").textContent = "Nuevo saldo después de confirmar";
    $("driverCloseCurrentBalance").textContent = money(model.amount);
    $("driverClosePaymentAmountPreview").textContent = money(model.amount);
    $("driverCloseNewBalance").textContent = `${money(0)} · Equilibrado`;
    preview.classList.remove("hidden");
    return;
  }

  const amount = parseMoneyInput($("driverCloseAmount")?.value || "");
  const newBalance = Math.max(0, model.amount - Math.min(amount, model.amount));
  $("driverCloseCurrentBalanceLabel").textContent = "Deuda actual";
  $("driverClosePaymentAmountLabel").textContent = "Dinero que vas a entregar";
  $("driverCloseNewBalanceLabel").textContent = "Nuevo saldo después de confirmar";
  $("driverCloseCurrentBalance").textContent = money(model.amount);
  $("driverClosePaymentAmountPreview").textContent = money(amount);
  $("driverCloseNewBalance").textContent = newBalance <= 0.5 ? `${money(0)} · Equilibrado` : money(newBalance);
  preview.classList.remove("hidden");
}

function setDriverClosePaymentMethod(method) {
  if (selectedCloseDirection !== "driver_to_explora") return;
  selectedDriverClosePaymentMethod = method === "transfer" ? "transfer" : "cash";
  const transfer = selectedDriverClosePaymentMethod === "transfer";
  document.querySelectorAll("[data-driver-close-payment-method]").forEach(button => {
    const selected = button.dataset.driverClosePaymentMethod === selectedDriverClosePaymentMethod;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", selected ? "true" : "false");
  });
  const instruction = $("driverClosePaymentInstruction");
  instruction.textContent = transfer
    ? "Enviá primero el dinero por transferencia y después subí aquí el comprobante."
    : "Dale el efectivo en mano a David. El saldo cambiará cuando David confirme que lo recibió.";
  instruction.classList.remove("hidden");
  $("exploraTransferData")?.classList.toggle("hidden", !transfer);
  $("driverCloseProofField")?.classList.toggle("hidden", !transfer);
  $("driverCloseProof").required = transfer;
}

function prepareDriverClose() {
  resetDriverClose();
  const model = settlementModel();

  if (model.from === "balanced") {
    $("closeBalanceMessage").innerHTML = `<strong>Las cuentas ya están equilibradas.</strong><span>No hay ningún importe pendiente para pagar ni cobrar.</span>`;
    return;
  }

  if (model.from === "cash") {
    selectedCloseDirection = "driver_to_explora";
    $("closeBalanceMessage").innerHTML = `<strong>Actualmente debés ${money(model.amount)} a Explora.</strong><span>Ingresá cuánto dinero querés usar para achicar la deuda.</span>`;
    $("driverCloseSelected").innerHTML = `<small>Achicar deuda</small><strong>${money(model.amount)} pendientes</strong><span>Podés pagar una parte o usar el total. El movimiento impactará recién cuando el administrador lo confirme.</span>`;
    $("driverCloseForm").classList.remove("hidden");
    $("driverCloseAmountField").classList.remove("hidden");
    $("driverClosePaymentMethodField")?.classList.remove("hidden");
    $("driverCloseLimit").textContent = `Podés ingresar entre $1 y ${money(model.amount)}.`;
    $("adminProofNotice").classList.remove("hidden");
    $("confirmClose").textContent = "Aceptar pago";
    setDriverClosePaymentMethod("cash");
    updateDriverClosePreview();
  } else {
    selectedCloseDirection = "explora_to_driver";
    $("closeBalanceMessage").innerHTML = `<strong>Tenés ${money(model.amount)} para cobrar a Explora.</strong><span>Completá tu CUIT y alias. Se solicitará el total completo.</span>`;
    $("driverCloseSelected").innerHTML = `<small>Solicitar cobro</small><strong>${money(model.amount)} a cobrar</strong><span>Cuando el administrador realice y confirme el pago, el nuevo saldo quedará equilibrado en ${money(0)}.</span>`;
    $("driverCloseForm").classList.remove("hidden");
    $("driverCollectBankFields").classList.remove("hidden");
    $("driverCollectAlias").required = true;
    $("driverCollectCuit").required = true;
    $("adminProofNotice").classList.remove("hidden");
    $("confirmClose").textContent = "Enviar solicitud de cobro";
    updateDriverClosePreview();
  }
}

function openAdminPayment(closureId) {
  const item = closures.find(closure => closure.id === closureId);
  if (!item) return;
  if (adminClosureScopeUid && !adminScopedRecordBelongsToDriver(item, adminDriverById(adminClosureScopeUid) || {})) return;
  try { adminClosurePaymentUid(item); } catch(error) { window.alert(error.message); return; }
  const remaining = closureRemaining(item);
  if (remaining <= 0) return;

  selectedAdminClosureId = closureId;
  $("adminClosureId").value = closureId;
  $("adminPaymentForm").reset();
  syncAdminReceiptChoice("adminCloseNoReceipt","adminCloseProof");
  $("adminClosureId").value = closureId;
  setMoneyInput("adminPaymentAmount", remaining);
  $("adminPaymentLimit").textContent = `Saldo máximo: ${money(remaining)}.`;
  $("adminPaymentSummary").innerHTML = `<small>Explora paga a</small><strong>${escapeHtml(item.operatorName || "Chofer")} · ${money(remaining)}</strong><span>Alias: ${escapeHtml(item.recipientAlias || "No informado")} · CUIT: ${escapeHtml(formatCuit(item.recipientCuit || ""))}</span>`;
  $("adminPaymentStatus").textContent = "";
  $("adminPaymentStatus").className = "status";
  $("adminClosureList").classList.add("hidden");
  $("adminPaymentForm").classList.remove("hidden");
}

$("closeDayBtn")?.addEventListener("click", () => {
  if (!isAdminProfile()) { showDriverScreen("wallet"); return; }
  render();
  $("closeModal").classList.remove("hidden");
  if (isAdminProfile()) {
    adminClosureScopeUid = adminScopedDriver()?.id || "";
    $("closeModalTitle").textContent = adminScopedDriver() ? "Cierres · " + adminDriverLabel(adminScopedDriver()) : "Gestionar cierres";
    $("closeDriverView").classList.add("hidden");
    $("closeAdminView").classList.remove("hidden");
    $("adminPaymentForm").classList.add("hidden");
    $("adminClosureList").classList.remove("hidden");
    selectedAdminClosureId = "";
    renderAdminClosures();
  } else {
    $("closeModalTitle").textContent = "Pedir cierre";
    $("closeAdminView").classList.add("hidden");
    $("closeDriverView").classList.remove("hidden");
    prepareDriverClose();
  }
});

$("driverClosePaymentMethodField")?.addEventListener("click", event => {
  const button = event.target.closest("[data-driver-close-payment-method]");
  if (button) setDriverClosePaymentMethod(button.dataset.driverClosePaymentMethod);
});
$("driverCloseAmount")?.addEventListener("input", updateDriverClosePreview);
$("driverCollectCuit")?.addEventListener("input", event => {
  event.target.value = formatCuitInput(event.target.value);
});
$("driverUseFullAmount")?.addEventListener("click", () => {
  const model = settlementModel();
  setMoneyInput("driverCloseAmount", model.amount);
  updateDriverClosePreview();
});

$("driverCloseForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const user = auth.currentUser;
  if (!user || !selectedCloseDirection || isAdminProfile()) return;

  const model = settlementModel();
  const expected = model.from === "cash" ? "driver_to_explora" : model.from === "digital" ? "explora_to_driver" : "";
  if (expected !== selectedCloseDirection) {
    $("closeStatus").textContent = "El saldo cambió. Volvé a abrir el cierre para recalcularlo.";
    $("closeStatus").className = "status error";
    return;
  }

  const isDriverPayment = selectedCloseDirection === "driver_to_explora";
  const driverPaymentMethod = selectedDriverClosePaymentMethod === "transfer" ? "transfer" : "cash";
  const amount = isDriverPayment ? parseMoneyInput($("driverCloseAmount").value) : model.amount;
  const file = $("driverCloseProof").files?.[0];
  const recipientAlias = !isDriverPayment ? String($("driverCollectAlias")?.value || "").trim() : "";
  const recipientCuitDigits = !isDriverPayment ? String($("driverCollectCuit")?.value || "").replace(/\D/g, "") : "";
  if (!amount || amount <= 0 || amount > model.amount + 0.5) {
    $("closeStatus").textContent = `Ingresá un importe entre $1 y ${money(model.amount)}.`;
    $("closeStatus").className = "status error";
    return;
  }
  if (isDriverPayment && driverPaymentMethod === "transfer" && !file) {
    $("closeStatus").textContent = "Primero transferí el dinero y después adjuntá el comprobante.";
    $("closeStatus").className = "status error";
    return;
  }
  if (!isDriverPayment && recipientAlias.length < 3) {
    $("closeStatus").textContent = "Ingresá el alias donde querés recibir el dinero.";
    $("closeStatus").className = "status error";
    return;
  }
  if (!isDriverPayment && recipientCuitDigits.length !== 11) {
    $("closeStatus").textContent = "Ingresá un CUIT válido de 11 dígitos.";
    $("closeStatus").className = "status error";
    return;
  }
  const alreadyPendingAnyClosure = closures.some(item =>
    item.operatorUid === user.uid && /awaiting_admin|pending_admin/.test(String(item.status || "").toLowerCase())
  );
  if (alreadyPendingAnyClosure) {
    $("closeStatus").textContent = "Ya tenés un cierre pendiente de resolución por Admin.";
    $("closeStatus").className = "status error";
    return;
  }
  if (!isDriverPayment) {
    const alreadyPending = closures.some(item =>
      item.operatorUid === user.uid && item.direction === "explora_pays_driver" && closureRemaining(item) > 0 && item.status !== "completed"
    );
    if (alreadyPending) {
      $("closeStatus").textContent = "Ya tenés un cobro pendiente de Explora.";
      $("closeStatus").className = "status error";
      return;
    }
  }

  $("confirmClose").disabled = true;
  $("confirmClose").textContent = isDriverPayment ? "Guardando pago…" : "Enviando pedido…";
  try {
    const closureRef = doc(collection(db, ROOT_COLLECTIONS.closures));
    let proofUrl = "";
    let proofPath = "";

    if (isDriverPayment) {
      if (driverPaymentMethod === "transfer") {
        const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g,"_");
        proofPath = `cierres_semanales/${currentWeeklyPeriodId()}/${user.uid}/${closureRef.id}_${Date.now()}_${cleanName}`;
        const storageRef = ref(storage, proofPath);
        await uploadBytes(storageRef, file);
        proofUrl = await getDownloadURL(storageRef);
      }
      const closureNowMs = Date.now();
      const projectedRemainingAmount = Math.max(0, model.amount - amount);
      await setDoc(closureRef, {
        direction: "driver_pays_explora",
        paymentDirection: "driver_to_explora",
        paymentMethod: driverPaymentMethod,
        method: driverPaymentMethod,
        metodoPago: driverPaymentMethod,
        financialCategory: driverPaymentMethod,
        receiptRequired: driverPaymentMethod === "transfer",
        receiptStatus: driverPaymentMethod === "transfer" ? "uploaded" : "not_required",
        requestedAmount: model.amount,
        settlementAmount: model.amount,
        requestedPaymentAmount: amount,
        projectedRemainingAmount,
        projectedBalanceAfterApproval: projectedRemainingAmount,
        paidAmountTotal: 0,
        remainingAmount: model.amount,
        amountDueFromDriver: model.amount,
        amountFromDriver: model.amount,
        amountDueToDriver: 0,
        amountToDriver: 0,
        gross: model.grand, grossAmount: model.grand, expenseTotal: model.expense, cashboxTotal: model.cashBox,
        proofUrl, proofPath, receiptUrl: proofUrl, receiptPath: proofPath,
        proofUploadedByUid: proofUrl ? user.uid : "", proofUploadedByRole: proofUrl ? "driver" : "",
        transferAlias: EXPLORA_TRANSFER_ALIAS,
        transferCuit: EXPLORA_CUIT,
        detail: driverPaymentMethod === "transfer" ? "Pago de cierre por transferencia" : "Pago de cierre en efectivo",
        notes: projectedRemainingAmount <= 0.5 ? "Pago total pendiente de confirmación" : "Pago parcial pendiente de confirmación",
        status: "awaiting_admin_review",
        reviewStatus: "pending",
        dayKey: localDayKey(), weeklyPeriodId: currentWeeklyPeriodId(),
        closureKind: "facturacion", closureType: "facturacion", moduleKey: "facturacion", payTab: "facturacion", billingClosure: true,
        closureMode: "settlement_only", autoClosesCashbox: false, cashboxClosedWithBilling: false, affectsTabs: ["chofer", "explora"],
        cashTotal: model.cash, uberTotal: model.uber, debtTotal: model.adminDebt + model.advanceDebt, advanceDebtTotal: model.advanceDebt,
        cashBox5: model.cashBox, digitalTotal: model.digital, expensesTotal: model.expense, total: model.grand,
        driverUid: user.uid, choferUid: user.uid, uid: user.uid, driverName: currentDriverName(),
        operatorUid: user.uid, operatorName: currentProfile?.displayName || currentProfile?.username || "",
        requestedByUid: user.uid, requestedByRole: "driver", createdByUid: user.uid, createdByRole: "driver", businessId: BUSINESS_ID,
        cutoffAtMs: closureNowMs, requestedAtMs: closureNowMs, createdAtMs: closureNowMs, requestedAt: serverTimestamp(), createdAt: serverTimestamp()
      });
      $("closeStatus").textContent = driverPaymentMethod === "transfer"
        ? "Transferencia enviada a Admin con su comprobante. El saldo cambiará cuando sea confirmada."
        : "Entrega en efectivo enviada a Admin. El saldo cambiará cuando David confirme que la recibió.";
    } else {
      const closureNowMs = Date.now();
      await setDoc(closureRef, {
        direction: "explora_pays_driver",
        paymentDirection: "explora_to_driver",
        requestedAmount: model.amount,
        settlementAmount: model.amount,
        paidAmountTotal: 0,
        remainingAmount: model.amount,
        amountDueFromDriver: 0,
        amountFromDriver: 0,
        amountDueToDriver: model.amount,
        amountToDriver: model.amount,
        projectedRemainingAmount: 0,
        projectedBalanceAfterApproval: 0,
        gross: model.grand,
        grossAmount: model.grand,
        expenseTotal: model.expense,
        cashboxTotal: model.cashBox,
        status: "awaiting_admin_payment",
        reviewStatus: "pending",
        recipientAlias,
        recipientCuit: recipientCuitDigits,
        detail: "El chofer solicita cobrar el total pendiente",
        notes: "Solicitud de cobro pendiente de confirmación del administrador",
        dayKey: localDayKey(),
        weeklyPeriodId: currentWeeklyPeriodId(),
        closureKind: "facturacion",
        closureType: "facturacion",
        moduleKey: "facturacion",
        payTab: "facturacion",
        billingClosure: true,
        closureMode: "settlement_only",
        autoClosesCashbox: false,
        cashboxClosedWithBilling: false,
        affectsTabs: ["chofer", "explora"],
        cashTotal: model.cash,
        uberTotal: model.uber,
        debtTotal: model.adminDebt + model.advanceDebt,
        advanceDebtTotal: model.advanceDebt,
        cashBox5: model.cashBox,
        digitalTotal: model.digital,
        expensesTotal: model.expense,
        total: model.grand,
        driverUid: user.uid,
        choferUid: user.uid,
        uid: user.uid,
        driverName: currentDriverName(),
        operatorUid: user.uid,
        operatorName: currentProfile?.displayName || currentProfile?.username || "",
        requestedByUid: user.uid,
        requestedByRole: "driver",
        createdByUid: user.uid,
        createdByRole: "driver",
        businessId: BUSINESS_ID,
        cutoffAtMs: closureNowMs,
        requestedAtMs: closureNowMs,
        createdAtMs: closureNowMs,
        requestedAt: serverTimestamp(),
        createdAt: serverTimestamp()
      });
      $("closeStatus").textContent = "Solicitud de cobro enviada al administrador. El saldo quedará equilibrado cuando se confirme el pago.";
    }
    $("closeStatus").className = "status success";
    setTimeout(() => $("closeModal").classList.add("hidden"), 1500);
  } catch (err) {
    console.error(err);
    $("closeStatus").textContent = "No se pudo registrar el cierre.";
    $("closeStatus").className = "status error";
  } finally {
    $("confirmClose").disabled = false;
    $("confirmClose").textContent = isDriverPayment ? "Aceptar pago" : "Enviar solicitud de cobro";
  }
});

$("adminUseFullAmount")?.addEventListener("click", () => {
  const item = closures.find(closure => closure.id === selectedAdminClosureId);
  if (item) setMoneyInput("adminPaymentAmount", closureRemaining(item));
});

$("cancelAdminPayment")?.addEventListener("click", () => {
  selectedAdminClosureId = "";
  $("adminPaymentForm").classList.add("hidden");
  $("adminClosureList").classList.remove("hidden");
  renderAdminClosures();
});

$("adminPaymentForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const admin = auth.currentUser;
  if (!admin || !isAdminProfile() || !selectedAdminClosureId || $("confirmAdminPayment").disabled) return;
  const item = closures.find(closure => closure.id === selectedAdminClosureId);
  if (!item || (adminClosureScopeUid && !adminScopedRecordBelongsToDriver(item, adminDriverById(adminClosureScopeUid) || {}))) return;

  let paymentDriverUid;
  try { paymentDriverUid = adminClosurePaymentUid(item); } catch(error) { $("adminPaymentStatus").textContent=error.message; return; }
  const expectedDriverId = adminScopedRecordOwner(item).id;
  const remaining = closureRemaining(item);
  const amount = parseMoneyInput($("adminPaymentAmount").value);
  const withoutReceipt = $("adminCloseNoReceipt").checked;
  const file = withoutReceipt ? null : $("adminCloseProof").files?.[0];
  if (!amount || amount <= 0 || amount > remaining + 0.5) {
    $("adminPaymentStatus").textContent = `Ingresá un importe entre $1 y ${money(remaining)}.`;
    $("adminPaymentStatus").className = "status error";
    return;
  }
  if (!file && !withoutReceipt) {
    $("adminPaymentStatus").textContent = "Adjuntá el comprobante del pago de Explora.";
    $("adminPaymentStatus").className = "status error";
    return;
  }

  $("confirmAdminPayment").disabled = true;
  $("confirmAdminPayment").textContent = "Guardando pago…";
  try {
    let proofUrl = '', proofPath = '';
    const receiptAudit = withoutReceipt ? adminReceiptWaiver(admin) : {};
    if (file) {
      const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g,"_");
      proofPath = `cierres_semanales/${currentWeeklyPeriodId()}/${paymentDriverUid}/admin_${item.id}_${Date.now()}_${cleanName}`;
      const storageRef = ref(storage, proofPath);
      await uploadBytes(storageRef, file);
      proofUrl = await getDownloadURL(storageRef);
    }
    if (auth.currentUser?.uid !== admin.uid || !isAdminProfile()) throw new Error('La sesión cambió.');

    const paymentRef = doc(collection(db, ROOT_COLLECTIONS.payments));
    const closureRef = doc(db, ROOT_COLLECTIONS.closures, item.id);
    let newRemaining;
    await runTransaction(db, async transaction => {
      const snapshot = await transaction.get(closureRef);
      if (!snapshot.exists()) throw new Error('El cierre ya no existe.');
      const current = normalizeClosureRecord(item.id, snapshot.data());
      paymentDriverUid = adminClosurePaymentUid(current);
      if (adminScopedRecordOwner(current)?.id !== expectedDriverId) throw new Error('El chofer del cierre cambió. Volvé a revisarlo.');
      const currentRemaining = closureRemaining(current);
      if (current.direction !== 'explora_pays_driver' || /completed|reject|rechaz|cancel/.test(String(current.status || '').toLowerCase()) || amount > currentRemaining + .5) throw new Error('El cierre cambió. Volvé a abrirlo para revisar el importe pendiente.');
      const newPaidTotal = Number(current.paidAmountTotal || 0) + amount;
      newRemaining = Math.max(0, currentRemaining - amount);
      transaction.set(paymentRef, {
      // Ajuste interno: la UI lo muestra del lado efectivo del chofer, pero no debe
      // sumarse otra vez a la facturación histórica ni disparar un Telegram de cobro.
      method: "cash",
      paymentMethod: "internal_admin_payment",
      metodoPago: "internal_admin_payment",
      financialCategory: "internal_admin_payment",
      type: "settlement_adjustment",
      operationType: "settlement_adjustment",
      adjustmentDirection: "explora_to_driver",
      internalSettlementAdjustment: true,
      excludeFromBillingSettlement: true,
      suppressTelegram: true,
      amount,
      monto: amount,
      service: "Ajuste de Explora",
      notes: newRemaining <= 0.5 ? "Pago total de Explora" : "Pago parcial de Explora",
      detail: newRemaining <= 0.5 ? "Pago total de Explora" : "Pago parcial de Explora",
      ...receiptAudit,
      proofUrl,
      proofPath,
      receiptUrl: proofUrl,
      receiptPath: proofPath,
      closureId: item.id,
      dayKey: localDayKey(),
      weeklyPeriodId: currentWeeklyPeriodId(),
      driverUid: paymentDriverUid,
      choferUid: paymentDriverUid,
      uid: paymentDriverUid,
      ownerUid: paymentDriverUid,
      driverId: paymentDriverUid,
      driverName: current.operatorName || "Chofer",
      operatorUid: paymentDriverUid,
      operatorName: current.operatorName || "",
      createdByUid: admin.uid,
      createdByRole: "admin",
      createdByName: currentProfile?.displayName || currentProfile?.username || "Administrador",
      businessId: BUSINESS_ID,
      createdAtMs: Date.now(),
      createdAt: serverTimestamp()
    });
    transaction.update(closureRef, {
      paidAmountTotal: newPaidTotal,
      remainingAmount: newRemaining,
      amountDueToDriver: newRemaining,
      amountToDriver: newRemaining,
      amountDueFromDriver: 0,
      amountFromDriver: 0,
      ...(withoutReceipt ? {} : {receiptStatus:"attached",receiptRequired:true,receiptWaived:deleteField(),receiptWaivedByUid:deleteField(),receiptWaivedByRole:deleteField(),receiptWaivedAt:deleteField(),receiptWaivedAtMs:deleteField()}),
      lastProofUrl: proofUrl,
      lastProofPath: proofPath,
      ...receiptAudit,
      proofUrl,
      proofPath,
      receiptUrl: proofUrl,
      receiptPath: proofPath,
      proofUploadedByUid: withoutReceipt ? deleteField() : admin.uid,
      proofUploadedByRole: withoutReceipt ? deleteField() : "admin",
      status: newRemaining <= 0.5 ? "completed" : "partially_paid",
      reviewStatus: newRemaining <= 0.5 ? "completed" : "approved_partial",
      actionedByAdminUid: admin.uid,
      actionedByAdminName: currentProfile?.displayName || currentProfile?.username || "Administrador",
      updatedAtMs: Date.now(),
      lastPaymentAt: serverTimestamp(),
      completedAt: newRemaining <= 0.5 ? serverTimestamp() : null
    });
    });

    $("adminPaymentStatus").textContent = newRemaining <= 0.5
      ? "Pago registrado. El cierre quedó equilibrado."
      : `Pago parcial registrado. Quedan ${money(newRemaining)} pendientes.`;
    $("adminPaymentStatus").className = "status success";
    setTimeout(() => {
      adminDismissedPendingActionIds.add(`closure:${item.id}`);
      adminPendingAction = null;
      selectedAdminClosureId = "";
      $("adminPaymentForm").classList.add("hidden");
      $("adminClosureList").classList.remove("hidden");
      renderAdminClosures();
    }, 1300);
  } catch (err) {
    console.error(err);
    $("adminPaymentStatus").textContent = "No se pudo registrar el pago de Explora.";
    $("adminPaymentStatus").className = "status error";
  } finally {
    $("confirmAdminPayment").disabled = false;
    $("confirmAdminPayment").textContent = "Registrar pago";
  }
});

// Si Admin cerró un pedido sin resolverlo y la PWA vuelve desde segundo plano,
// se vuelve a habilitar el aviso automático. Así el pedido no queda olvidado.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    adminDismissedPendingActionIds.clear();
    return;
  }
  if (isAdminProfile()) setTimeout(maybeShowAdminPendingAction, 120);
});
window.addEventListener("pageshow", () => {
  if (isAdminProfile()) setTimeout(maybeShowAdminPendingAction, 120);
});

function renderExpenseTypes() {
  const types = ExploraExpensePolicy.driverAllowedTypes.map(id => ExploraExpensePolicy.find(id));
  $("expenseTypeGroups").innerHTML = '<section class="charge-panel expense-type-group"><div class="expense-type-options">'+types.map(type => '<button type="button" class="expense-type-option" data-expense-type="'+type.id+'"><svg viewBox="0 0 24 24" aria-hidden="true">'+ExploraExpensePolicy.icons[type.icon]+'</svg><span>'+escapeHtml(type.label)+'</span></button>').join('')+'</div></section>';
}
function showExpenseStep(step) {
  $("expenseForm").dataset.step = String(step);
  document.querySelectorAll("[data-expense-step]").forEach(panel => panel.classList.toggle("hidden", Number(panel.dataset.expenseStep) !== step));
  const names = ["Tipo de gasto", "Monto y detalle", "Foto del comprobante"];
  $("expenseStepLabel").textContent = "Paso " + (step + 1) + " de 3 · " + names[step];
  $("expenseStepTrack").innerHTML = names.map((_,index) => '<span class="'+(index <= step ? 'complete' : '')+'"></span>').join('');
  $("saveExpenseBtn").classList.toggle("hidden", step === 0);
  $("saveExpenseBtn").textContent = step === 2 ? "Confirmar gasto" : "Continuar";
  $("expenseStepBack").textContent = step === 0 ? "Cancelar" : "Atrás";
  $("expenseStatus").textContent = "";
  renderExpensePreview();
  $("expenseModal").scrollTop = 0;
}
function validateExpenseStep(step) {
  let message = "";
  if (step === 0 && !ExploraExpensePolicy.driverAllowedTypes.includes($("expenseType").value)) message = "Elegí el tipo de gasto.";
  const amount = parseMoneyInput($("expenseAmount").value);
  if (step === 1 && !(Number.isFinite(amount) && amount > 0 && amount <= 100000000)) message = "Ingresá un importe válido de hasta $100.000.000.";
  if (step === 2 && !selectedPhotoFile("expense")) message = "Adjuntá una foto del comprobante para continuar.";
  if (!message) return true;
  showExpenseStep(step);
  $("expenseStatus").textContent = message;
  $("expenseStatus").className = "status error";
  return false;
}
function renderExpensePreview() {
  const type = ExploraExpensePolicy.find($("expenseType").value);
  const amount = parseMoneyInput($("expenseAmount").value) || 0;
  const rate = type?.refundRate || 0;
  const before = previewSettlementBalance("expense");
  const delta = amount * ExploraPeriodPolicy.expenseRate({expensePaymentMethod:$("expensePaymentMethod").value}, type);
  const intermediate = normalizedSettlementBalance(before + delta);
  const after = normalizedSettlementBalance(before + delta);
  const row = (start,delta,end) => '<div><span>Antes</span><small>'+escapeHtml(receiptBalanceLabel(start))+'</small></div><div><span>Impacto</span><strong class="'+(delta > 0 ? "negative" : "positive")+'">'+signedMoney(delta)+'</strong></div><div><span>Después</span><small>'+escapeHtml(receiptBalanceLabel(end))+'</small></div>';
  const visualColor = rate === 1 ? "green" : "red";
  $("expenseModal").dataset.movementColor = visualColor;
  if ($("expenseGrossPreview")) {
    $("expenseGrossPreview").dataset.movementColor = visualColor;
    $("expenseRefundBlock").dataset.movementColor = "green";
    $("expenseGrossPreview").innerHTML = row(before,delta,intermediate);
    $("expenseRefundBlock").classList.add("hidden");
    $("expenseRefundTitle").textContent = "Reintegro · " + (rate * 100) + "%";
    $("expenseRefundPreview").innerHTML = rate ? row(intermediate,-amount * rate,after) : "";
    $("expenseFinalBalance").textContent = receiptBalanceLabel(after);
  }
  document.querySelectorAll("[data-expense-selection]").forEach(item => {
    item.innerHTML = type ? '<svg viewBox="0 0 24 24" aria-hidden="true">'+ExploraExpensePolicy.icons[type.icon]+'</svg><div><strong>'+escapeHtml(type.label)+'</strong><span>'+escapeHtml(type.groupLabel)+' · Pagado desde '+($("expensePaymentMethod").value === 'cash' ? 'Efectivo' : 'Digital')+'</span></div>' : '';
  });
}
$("expenseTypeGroups").addEventListener("click", event => {
  const button = event.target.closest("[data-expense-type]");
  if (!button || $("saveExpenseBtn").disabled) return;
  if (!ExploraExpensePolicy.driverAllowedTypes.includes(button.dataset.expenseType)) return;
  $("expenseType").value = button.dataset.expenseType;
  $("expenseTypeGroups").querySelectorAll("[data-expense-type]").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
  $("expenseStatus").textContent = "";
  showExpenseStep(1);
  $("expenseAmount").focus({preventScroll:true});
});
$("expenseStepBack").addEventListener("click", () => {
  if ($("saveExpenseBtn").disabled) return;
  const step = Number($("expenseForm").dataset.step || 0);
  if (step === 0) $("expenseModal").classList.add("hidden");
  else showExpenseStep(step - 1);
});
$("expenseAmount").addEventListener("input", renderExpensePreview);
$("expensePaymentMethod").addEventListener("change", renderExpensePreview);

function chargeSteps() {
  return $("chargeMode").value === "digital" ? [0,1,4,2,3] : [0,1,4,3];
}
function showChargeStep(step) {
  $("chargeForm").dataset.step = String(step);
  document.querySelectorAll("[data-charge-step]").forEach(panel => panel.classList.toggle("hidden", Number(panel.dataset.chargeStep) !== step));
  const names = ["Monto", "Recorrido", "Foto del comprobante", "Factura de Explora", "Número remis"];
  const steps = chargeSteps();
  const position = steps.indexOf(step);
  $("chargeStepLabel").textContent = "Paso " + (position + 1) + " de " + steps.length + " · " + names[step];
  document.querySelector(".charge-step-track").innerHTML = steps.map((value,index) => index <= position ? '<span class="complete"></span>' : '<span></span>').join("");
  $("saveChargeBtn").textContent = step === 3 ? "Confirmar cobro" : "Continuar";
  $("chargeStepBack").textContent = step === 0 ? "Cancelar" : "Atrás";
  $("chargeStatus").textContent = "";
  if (step === 4) {
    const selected = readChargeRemisSelection($("chargeRemisStep") || document);
    renderChargeRemisStep($("chargeRemisStep"), { numbers: REMIS_NUMBERS, selection: (selected.remisNumber || selected.viajePrivado) ? selected : null });
  }
  renderChargePreview();
  $("chargeModal").scrollTop = 0;
}
function validateChargeStep(step) {
  if (step === 3 && parseMoneyInput($("chargeAmount").value) >= 10000000 && !$("chargeNamedInvoice").checked) {
    $("chargeNamedInvoice").checked = true;
    syncChargeCustomerFields();
    showChargeStep(3);
    $("chargeStatus").textContent = "Por este importe, ARCA exige identificar al pasajero. Completá sus datos.";
    return false;
  }
  if (step === 1 && !(chargeRouteState.points.Origin && chargeRouteState.points.Destination && Number($("chargeDistance").value)>0)) {
    showChargeStep(1); $("chargeRouteStatus").textContent="Elegí una salida y una llegada de Google Maps."; return false;
  }
  const panel = document.querySelector('[data-charge-step="' + step + '"]');
  for (const field of panel.querySelectorAll("input,select")) {
    if (!field.disabled && !field.checkValidity()) { showChargeStep(step); field.reportValidity(); return false; }
  }
  if (step === 0 && !(parseMoneyInput($("chargeAmount").value) > 0)) {
    showChargeStep(0); $("chargeStatus").textContent = "Ingresá un importe válido."; return false;
  }
  if (step === 1 && (!$("chargeOrigin").value.trim() || !$("chargeDestination").value.trim())) {
    showChargeStep(1); $("chargeStatus").textContent = "Elegí un recorrido de Google Maps."; return false;
  }
  if (step === 2 && $("chargeMode").value === "digital" && !selectedPhotoFile("digital")) {
    showChargeStep(2); $("chargeStatus").textContent = "Adjuntá la foto del comprobante digital."; return false;
  }
  if (step === 4) {
    const remis = readChargeRemisSelection($("chargeRemisStep") || document);
    if (!remis.viajePrivado && !(Number(remis.remisNumber) > 0)) {
      showChargeStep(4);
      $("chargeStatus").textContent = "Elegí un número remis o marcá que es un viaje privado.";
      return false;
    }
  }
  return true;
}
$("chargeStepBack").addEventListener("click", () => {
  if ($("saveChargeBtn").disabled) return;
  const step = Number($("chargeForm").dataset.step || 0);
  if (step === 0) $("chargeModal").classList.add("hidden");
  else { const steps = chargeSteps(); showChargeStep(steps[steps.indexOf(step) - 1]); }
});

const chargeRouteState = { version:0, points:{}, searches:{}, automatic:false };
function resetChargeRoute() {
  renderTourismSelectors();
  chargeRouteState.version++;
  chargeRouteState.points = {};
  chargeRouteState.searches = {};
  chargeRouteState.automatic = false;
  for (const part of ["Origin","Destination"]) {
    $("route"+part+"Results").replaceChildren();
    document.querySelector('[data-route-search="'+part+'"]').disabled = false;
  }
  $("chargeRouteStatus").textContent = "";
}
function invalidateChargeRoute(part) {
  chargeRouteState.version++;
  delete chargeRouteState.points[part];
  chargeRouteState.searches[part] = (chargeRouteState.searches[part] || 0) + 1;
  $("route"+part+"Results").replaceChildren();
  $("chargeDistance").value = "";
  chargeRouteState.automatic = false;
  $("chargeRouteStatus").textContent = "Recorrido modificado. Elegí los lugares o ingresá los kilómetros nuevamente.";
}
function routeFailureMessage(error) {
  const code = String(error?.code || "");
  if (code.endsWith("failed-precondition") || code.endsWith("not-found")) return "La búsqueda todavía no está disponible. Podés completar el recorrido y los kilómetros manualmente.";
  if (code.endsWith("resource-exhausted")) return "Se alcanzó el límite de consultas. Podés completar el recorrido manualmente.";
  return "No pudimos consultar las direcciones. Reintentá o completá el recorrido manualmente.";
}
async function calculateChargeRoute() {
  const origin = chargeRouteState.points.Origin, destination = chargeRouteState.points.Destination;
  if (!origin || !destination) {
    $("chargeRouteStatus").textContent = "Elegí el otro punto para calcular los kilómetros.";
    return;
  }
  const version = ++chargeRouteState.version;
  $("chargeDistance").value = "";
  $("chargeRouteStatus").textContent = "Calculando recorrido…";
  try {
    const response = await exploraRouteCallable({action:"route",origin:origin.coordinates,destination:destination.coordinates});
    if (version !== chargeRouteState.version) return;
    const distance = response.data?.distanceKm;
    if (!Number.isFinite(distance) || distance <= 0) throw new Error("Invalid distance");
    $("chargeDistance").value = String(distance);
    chargeRouteState.automatic = true;
    $("chargeTripScope").value = [origin.country,destination.country].some(country => ["BRA","BR","PRY","PY"].includes(country)) ? "international" : "national";
    $("chargeRouteStatus").textContent = distance > 100 ? "El recorrido por carretera supera los 100 km, aunque los lugares estén dentro del radio de búsqueda. Revisá el servicio." : "Kilómetros calculados por carretera. Revisá que correspondan al servicio realizado; podés corregirlos.";
  } catch (error) {
    if (version === chargeRouteState.version) $("chargeRouteStatus").textContent = routeFailureMessage(error);
  }
}
for (const part of ["Origin","Destination"]) {
  $("charge"+part).addEventListener("input", () => invalidateChargeRoute(part));
  const button = document.querySelector('[data-route-search="'+part+'"]');
  button.addEventListener("click", async () => {
    const query = $("charge"+part).value.trim();
    if (query.length < 3) {
      $("chargeRouteStatus").textContent = "Escribí al menos 3 caracteres para buscar.";
      return;
    }
    const session = chargeRouteState.version;
    const token = (chargeRouteState.searches[part] || 0) + 1;
    chargeRouteState.searches[part] = token;
    button.disabled = true;
    $("route"+part+"Results").replaceChildren();
    $("chargeRouteStatus").textContent = "Buscando direcciones…";
    try {
      const response = await exploraRouteCallable({action:"search",query});
      if (session !== chargeRouteState.version || token !== chargeRouteState.searches[part]) return;
      const places = response.data?.places || [];
      $("chargeRouteStatus").textContent = places.length ? "Seleccioná la dirección que corresponde." : "No encontramos ese lugar dentro de los 100 km de Puerto Iguazú. Probá otro nombre o completá los datos manualmente.";
      for (const place of places) {
        const option = document.createElement("button");
        option.type = "button";
        option.className = "route-result";
        option.textContent = place.label;
        option.addEventListener("click", () => {
          $("charge"+part).value = place.label;
          chargeRouteState.points[part] = place;
          $("route"+part+"Results").replaceChildren();
          calculateChargeRoute();
        });
        $("route"+part+"Results").append(option);
      }
    } catch (error) {
      if (session === chargeRouteState.version && token === chargeRouteState.searches[part]) $("chargeRouteStatus").textContent = routeFailureMessage(error);
    } finally {
      button.disabled = false;
    }
  });
}
$("chargeDistance").addEventListener("input", () => {
  chargeRouteState.version++;
  chargeRouteState.automatic = false;
  $("chargeRouteStatus").textContent = "Kilómetros ingresados manualmente.";
});

function renderTourismSelectors() {
  googleTourismPlaces.clear();
  for (const part of ["Origin","Destination"]) {
    $("tourism"+part).value="";$("tourism"+part+"Search").value="";
    $("tourism"+part+"Matches").replaceChildren();
    $("tourism"+part+"Search").setAttribute("aria-expanded","false");
    $("tourism"+part+"Clear").hidden=true;
  }
  syncTourismProgress();
}
function syncTourismProgress() {
  const hasOrigin = Boolean($("tourismOrigin").value);
  $("tourismDestinationField").classList.toggle("hidden", !hasOrigin);
  const connector = $("tourismRouteConnector");
  if (connector) connector.classList.toggle("hidden", !hasOrigin);
  $("tourismDestinationSearch").disabled = !hasOrigin;
  if (!hasOrigin) {
    $("tourismDestination").value = "";
    $("tourismDestinationSearch").value = "";
    $("tourismDestinationMatches").replaceChildren();
    $("tourismDestinationSearch").setAttribute("aria-expanded","false");
    $("tourismDestinationClear").hidden = true;
  }
  for (const part of ["Origin","Destination"]) {
    $("tourism"+part+"Search").closest(".tourism-location-field").classList.toggle("route-selected",Boolean($("tourism"+part).value));
  }
}
function selectTourismRoute() {
  syncTourismProgress();
  chargeRouteState.version++;
  const originId=$("tourismOrigin").value, destinationId=$("tourismDestination").value;
  $("chargeOrigin").value="";$("chargeDestination").value="";$("chargeDistance").value="";
  $("chargeTripScope").value="national";
  chargeRouteState.automatic=false;
  chargeRouteState.points={};
  const origin=googleTourismPlaces.get(originId),destination=googleTourismPlaces.get(destinationId);
  if(!origin||!destination){$("chargeRouteStatus").textContent="";return;}
  if(originId===destinationId){$("chargeRouteStatus").textContent="Elegí dos lugares diferentes.";return;}
  chargeRouteState.points={Origin:origin,Destination:destination};
  $("chargeOrigin").value=origin.label;
  $("chargeDestination").value=destination.label;
  // Catálogo local: km precalculados al instante; Google solo si hace falta.
  if(origin.source==="catalog"&&destination.source==="catalog"){
    const local=tourismRoute(origin.id,destination.id);
    if(local&&Number.isFinite(local.distance)&&local.distance>0){
      $("chargeDistance").value=String(local.distance);
      chargeRouteState.automatic=true;
      $("chargeTripScope").value=[origin.country,destination.country].some(country=>["BRA","BR","PRY","PY"].includes(country))?"international":"national";
      $("chargeRouteStatus").textContent=local.distance>100?"El recorrido del catálogo supera los 100 km. Revisá el servicio.":"Kilómetros del catálogo local. Revisá que correspondan al servicio; podés corregirlos.";
      return;
    }
  }
  calculateChargeRoute();
}

const googleTourismPlaces = new Map();
const googlePlaceSearchCache = new Map();
const TOURISM_GOOGLE_DEBOUNCE_MS = 150;
function tourismPlaceLabel(place) {
  if (!place) return "";
  if (place.name) return place.city ? `${place.name} · ${place.city}` : String(place.name);
  return String(place.label || "");
}
function normalizePlaceKey(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
function initializeTourismSelector(part, view) {
  const input=view?.input || $("tourism"+part+"Search"), matches=view?.matches || $("tourism"+part+"Matches");
  const selected=view ? {value:""} : $("tourism"+part), clear=view?.clear || $("tourism"+part+"Clear");
  const changed=place=>view ? view.onChange(place) : selectTourismRoute();
  const listen=(el,type,handler)=>el.addEventListener(type,handler,view?.signal ? {signal:view.signal} : undefined);
  let searchTimer=0, request=0;
  let renderedQuery='';
  const renderedOptions=new Set();
  const closeMatches=()=>{
    clearTimeout(searchTimer);request++;
    matches.replaceChildren();
    renderedQuery='';
    renderedOptions.clear();
    input.setAttribute("aria-expanded","false");
  };
  const renderOption=(place,source)=>{
    const option=document.createElement('button');option.type='button';option.className='route-result';option.setAttribute('role','option');
    option.textContent=tourismPlaceLabel(place)+(source==="catalog"?" · catálogo":"");
    option.onclick=()=>{
      if (input.disabled || view?.signal.aborted) return;
      const id=source==="catalog"?place.id:('google:'+place.id);
      const stored=source==="catalog"
        ?{id:place.id,label:tourismPlaceLabel(place),coordinates:place.coordinates,country:place.country,source:"catalog"}
        :{...place,source:"google"};
      if(!view)googleTourismPlaces.set(id,stored);
      selected.value=id;input.value=stored.label;clear.hidden=false;closeMatches();changed(stored);
      if(!view && part==='Destination')$("saveChargeBtn")?.scrollIntoView?.({behavior:'smooth',block:'center'});
    };
    return option;
  };
  const paintMatches=(catalogPlaces,googlePlaces,statusText)=>{
    // A Google response can arrive between pointerdown and click on a local result.
    // Keep existing options in place while appending results for the same search.
    const query=input.value.trim();
    if(renderedQuery!==query || !matches.children.length){
      renderedQuery=query;
      renderedOptions.clear();
      matches.replaceChildren();
    }
    const append=(place,source)=>{
      const id=source+':'+place.id;
      if(renderedOptions.has(id))return;
      renderedOptions.add(id);
      matches.append(renderOption(place,source));
    };
    const seen=new Set();
    for(const place of catalogPlaces||[]){
      const key=normalizePlaceKey(place.name||place.label);
      if(key)seen.add(key);
      append(place,"catalog");
    }
    for(const place of googlePlaces||[]){
      const key=normalizePlaceKey(place.label);
      if(key&&seen.has(key))continue;
      if(key)seen.add(key);
      append(place,"google");
    }
    if(!matches.children.length){
      matches.textContent=statusText||'No encontramos ese lugar dentro de los 100 km de Puerto Iguazú.';
    }
    input.setAttribute('aria-expanded','true');
  };
  const searchPlaces=()=>{
    clearTimeout(searchTimer);const query=input.value.trim();
    if(selected.value || input.disabled || view?.signal.aborted){closeMatches();return;}
    if(query.length<2){closeMatches();return;}
    const catalog=searchTourismPlaces(query);
    if (view && globalThis.navigator?.onLine === false) {
      paintMatches(catalog, [], "Sin conexión. Elegí un lugar del catálogo o buscá en Google Maps cuando vuelva la señal.");
      return;
    }
    if(catalog.length)paintMatches(catalog,[],null);
    else if(query.length<3){matches.textContent="Seguí escribiendo para buscar en Google Maps…";input.setAttribute("aria-expanded","true");}
    else {matches.textContent="Buscando en Google Maps…";input.setAttribute("aria-expanded","true");}
    if(query.length<3)return;
    const cacheKey=normalizePlaceKey(query);
    if(googlePlaceSearchCache.has(cacheKey)){
      paintMatches(catalog,googlePlaceSearchCache.get(cacheKey),null);
      return;
    }
    searchTimer=setTimeout(async()=>{
      const token=++request;
      if(!catalog.length){matches.textContent="Buscando en Google Maps…";input.setAttribute("aria-expanded","true");}
      try{
        const {data}=await exploraRouteCallable({action:'search',query});
        if(token!==request||input.value.trim()!==query||selected.value||input.disabled||view?.signal.aborted)return;
        const places=data.places||[];
        googlePlaceSearchCache.set(cacheKey,places);
        if(googlePlaceSearchCache.size>40)googlePlaceSearchCache.delete(googlePlaceSearchCache.keys().next().value);
        paintMatches(searchTourismPlaces(query),places,places.length?null:'No encontramos ese lugar dentro de los 100 km de Puerto Iguazú.');
      }catch(error){
        if(token===request&&input.value.trim()===query){
          if(catalog.length)paintMatches(catalog,[],null);
          else{matches.textContent=view ? "No pudimos consultar Google Maps. Volvé a buscar." : routeFailureMessage(error);input.setAttribute('aria-expanded','true');}
        }
      }
    },TOURISM_GOOGLE_DEBOUNCE_MS);
  };
  const clearSelection=()=>{
    input.value="";
    if(!view)googleTourismPlaces.delete(selected.value);
    selected.value="";
    clear.hidden=true;
    changed(null);
  };
  listen(clear,"click",()=>{
    clearSelection();
    input.focus();
    searchPlaces();
  });
  listen(input,"beforeinput",()=>{
    // Conserva la nueva tecla, pegado o composición: solo borra la selección previa.
    if(selected.value)clearSelection();
  });
  listen(input,"input",()=>{
    selected.value="";
    clear.hidden=!input.value;
    changed(null);
    searchPlaces();
  });
  listen(input,"focus",searchPlaces);
  if (view) {
    const refreshSearch=()=>{
      if (document.activeElement===input && !selected.value && !view.signal?.aborted) searchPlaces();
    };
    listen(window,"online",refreshSearch);
    listen(window,"offline",refreshSearch);
  }
  const field=view?.field || input.closest(".tourism-location-field");
  const closeWhenOutside=event=>{if(!field.contains(event.target))closeMatches();};
  // Un desenfoque táctil puede llegar antes del click y sin relatedTarget.
  // Cerrar por la interacción exterior conserva la opción hasta seleccionarla.
  listen(document,"pointerdown",closeWhenOutside);
  listen(document,"focusin",closeWhenOutside);
  listen(input,"keydown",event=>{
    if(event.key==="ArrowDown"&&matches.querySelector("button")){event.preventDefault();matches.querySelector("button").focus();}
    if(event.key==="Escape")closeMatches();
  });
  listen(matches,"keydown",event=>{
    const options=[...matches.querySelectorAll("button")];
    const index=options.indexOf(event.target);
    if(index<0)return;
    if(event.key==="ArrowDown"||event.key==="ArrowUp"){
      event.preventDefault();
      options[(index+(event.key==="ArrowDown"?1:options.length-1))%options.length].focus();
    }
    if(event.key==="Escape"){
      event.preventDefault();input.focus();closeMatches();
    }
  });
  if (view) {
    view.signal.addEventListener('abort',closeMatches,{once:true});
    return {select(place) {
      closeMatches();
      selected.value=place ? (place.source==='catalog' ? place.id : 'google:'+place.id) : '';
      input.value=place?.label || '';
      clear.hidden=!place;
    }};
  }
}
for(const part of ["Origin","Destination"])initializeTourismSelector(part);


let stopInvoiceSubscription = null;
let invoiceFileGeneration = 0;
const invoiceFileUrls = new Set();
function clearInvoiceFiles() {
  invoiceFileGeneration++;
  for (const url of invoiceFileUrls) URL.revokeObjectURL(url);
  invoiceFileUrls.clear();
}
async function prepareInvoiceDownload(id, button, panel) {
  const generation = invoiceFileGeneration, uid = auth.currentUser?.uid;
  if (!uid || button.disabled) return;
  button.disabled = true;
  button.textContent = "Preparando PDF…";
  const status = panel.querySelector(".invoice-file-status") || document.createElement("p");
  status.className = "invoice-file-status";
  status.textContent = "";
  status.setAttribute("role", "status");
  panel.append(status);
  try {
    const {data} = await httpsCallable(functions, "arcaInvoicePdf")({id});
    // A closed profile or account change must discard the pending response.
    if (generation !== invoiceFileGeneration || auth.currentUser?.uid !== uid) return;
    const decoded = atob(data.base64);
    if (!decoded.startsWith("%PDF-")) throw new Error("INVALID_PDF");
    const file = new File([Uint8Array.from(decoded, c => c.charCodeAt(0))], data.filename, {type:"application/pdf"});
    const url = URL.createObjectURL(file);
    invoiceFileUrls.add(url);
    const actions = document.createElement("div");
    actions.className = "invoice-file-actions";
    // Keep real links in the document: async synthetic clicks lose the user's
    // gesture in mobile and embedded browsers and can fail without feedback.
    const save = document.createElement("a");
    save.href = url; save.download = data.filename; save.className = "primary"; save.textContent = "Guardar PDF";
    const open = document.createElement("a");
    open.href = url; open.target = "_blank"; open.rel = "noopener"; open.className = "secondary"; open.textContent = "Abrir PDF";
    actions.append(save, open);
    if (navigator.canShare?.({files:[file]})) {
      const share = document.createElement("button");
      share.type = "button"; share.className = "secondary"; share.textContent = "Compartir PDF";
      share.addEventListener("click", async () => {
        try { await navigator.share({files:[file], title:"Factura de Explora"}); }
        catch (error) { if (error.name !== "AbortError") status.textContent = "Usá Guardar PDF o Abrir PDF para obtener la factura."; }
      });
      actions.append(share);
    }
    panel.append(actions);
    status.textContent = "PDF listo para guardar o compartir.";
    button.remove();
  } catch {
    if (generation !== invoiceFileGeneration || auth.currentUser?.uid !== uid) return;
    status.textContent = "No pudimos preparar el PDF. Volvé a intentarlo.";
    button.disabled = false;
    button.textContent = "Obtener PDF";
  }
}
async function refreshArcaBillingStatus() {
  const uid = auth.currentUser?.uid;
  const generation = authGeneration;
  if (!uid) return;
  try {
    const data = await cachedArcaStatus(uid);
    if (generation !== authGeneration || uid !== auth.currentUser?.uid) return;
    arcaBillingDisplay = data;
    syncChargeCustomerFields();
    $("arcaModeLabel").textContent=data.enabled ? (data.environment === "production" ? "Automática" : "Pruebas") : "Sin activar";
    if(data.enabled && data.environment === "production" && data.regime === "iva_exento") {
      $("arcaModeLabel").textContent="Automática · Factura C";
      $("arcaModeNote").textContent="Explora es IVA exento. Se solicitará Factura C para pasajeros y empresas. Los servicios anteriores al cambio o con datos incompletos quedan para revisión.";
      return;
    }
    if(data.enabled && data.environment === "production" && data.regime === "general" && !data.invoiceAEnabled) {
      $("arcaModeNote").textContent="Factura B automática para traslados exentos habilitados. Las solicitudes de factura A quedan pendientes hasta habilitar su emisión en ARCA.";
      return;
    }
    $("arcaModeNote").textContent=data.enabled ? (data.environment === "production" ? (data.regime === "general" ? (data.internationalEnabled ? "Se solicitará factura A para responsables inscriptos o monotributistas, y B para consumidores finales o exentos. Los datos incompletos o servicios fuera del alcance habilitado quedan para revisión." : "Se solicitará factura A o B según la condición fiscal del receptor, para viajes nacionales exentos habilitados. Los demás casos quedan para revisión.") : data.internationalEnabled ? "Al confirmar se solicitará la Factura C del viaje." : "Al confirmar se solicitará la factura. Los viajes internacionales quedan para revisión.") : "Homologación: las facturas de prueba no tienen validez fiscal.") : "El viaje se guarda. La emisión fiscal todavía no está activada.";
  } catch {
    if (generation !== authGeneration || uid !== auth.currentUser?.uid) return;
    arcaBillingDisplay = null;
    syncChargeCustomerFields();
    $("arcaModeLabel").textContent="Por verificar";
    $("arcaModeNote").textContent="Consultá el estado de la factura después de registrar el cobro.";
  }
}
let arcaStatusCache = null;
function cachedArcaStatus(uid) {
  const now = Date.now();
  if (arcaStatusCache?.uid === uid && arcaStatusCache.generation === authGeneration &&
      (arcaStatusCache.pending || arcaStatusCache.expires > now)) return arcaStatusCache.promise;
  const entry = { uid, generation:authGeneration, pending:true, expires:0 };
  entry.promise = httpsCallable(functions,"arcaBillingStatus")({}).then(({data}) => {
    entry.pending = false;
    entry.expires = Date.now() + 60000;
    return data;
  }, error => {
    if (arcaStatusCache === entry) arcaStatusCache = null;
    throw error;
  });
  arcaStatusCache = entry;
  return entry.promise;
}
const invoiceStatusLabels={queued:"En proceso",reserved:"En proceso",sent:"En proceso",uncertain:"Verificando",authorized:"Autorizada",rejected:"Rechazada",review:"Revisar",disabled:"Sin emitir"};
let invoiceRows = [], invoiceFilter = "all";
const invoiceViewCache = new Map();
let invoiceViewGeneration = 0;
function invoiceElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function invoiceDisplayDate(invoice) {
  const value = String(invoice.detail?.CbteFch || "");
  const date = /^\d{8}$/.test(value)
    ? new Date(`${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}T12:00:00-03:00`)
    : new Date(Number(invoice.createdAtMs));
  return Number.isNaN(date.getTime()) ? null : date;
}
function invoiceRejectionMessages(invoice) {
  if (invoice.status !== "rejected") return [];
  // WSFE returns Observaciones.Obs; request-level errors use code/message.
  const source = invoice.messages?.Obs ?? invoice.messages;
  const rows = Array.isArray(source) ? source : source && typeof source === "object" ? [source] : [];
  const clean = value => typeof value === "string" || typeof value === "number"
    ? String(value).replace(/[\u0000-\u001f\u007f]/g, " ").trim() : "";
  return [...new Set(rows.slice(0, 10).map(row => {
    if (!row || typeof row !== "object") return "";
    const code = clean(row.Code ?? row.code).slice(0, 20);
    const message = clean(row.Msg ?? row.message).slice(0, 400);
    return message ? `${code ? `Código ${code}: ` : ""}${message}` : code ? `Código ${code}` : "";
  }).filter(Boolean))];
}
function createInvoiceCard(invoice) {
  const card = invoiceElement("article", "invoice-card");
  const authorized = invoice.status === "authorized";
  const tone = authorized ? "success" : ["review","rejected"].includes(invoice.status) ? "attention" : "pending";
  const top = invoiceElement("div", "invoice-card-top");
  const date = invoiceDisplayDate(invoice);
  const dateLabel = date ? date.toLocaleDateString("es-AR", {day:"numeric",month:"short",year:"numeric",timeZone:"America/Argentina/Buenos_Aires"}) : "Fecha pendiente";
  top.append(invoiceElement("span", "invoice-date", dateLabel), invoiceElement("span", `invoice-badge invoice-badge-${tone}`, invoiceStatusLabels[invoice.status] || "Pendiente"));
  const main = invoiceElement("div", "invoice-card-main");
  const amount = invoiceElement("div", "invoice-amount");
  amount.append(invoiceElement("span", "invoice-caption", "Importe facturado"), invoiceElement("strong", "", money(invoice.detail?.ImpTotal || 0)));
  if (!authorized) amount.firstChild.textContent = "Importe a facturar";
  const reference = invoiceElement("div", "invoice-number");
  const invoiceLetter = {1:"A",6:"B",11:"C"}[invoice.invoiceType === undefined ? 11 : Number(invoice.invoiceType)];
  reference.append(invoiceElement("span", "invoice-caption", invoiceLetter ? `Factura ${invoiceLetter}` : "Comprobante por revisar"), invoiceElement("strong", "", authorized ? `${String(invoice.issuer.pointOfSale).padStart(5,"0")}-${String(invoice.number).padStart(8,"0")}` : "Pendiente de emisión"));
  main.append(amount, reference);
  const route = String(invoice.description || "Servicio de traslado")
    .replace(/^Traslado de pasajeros con chofer\.\s*/, "")
    .replace(/\.\s*Servicio:\s*\d{4}-\d{2}-\d{2}\.\s*$/, "");
  const trip = invoiceElement("div", "invoice-trip");
  trip.append(invoiceElement("span", "invoice-caption", "Recorrido"), invoiceElement("p", "invoice-route", route));
  const method = invoice.paymentMethod === "cash" ? "Cobro en efectivo" : invoice.paymentMethod === "digital" ? "Cobro digital" : "Cobro registrado";
  trip.append(invoiceElement("span", "invoice-payment", method));
  card.append(top, main, trip);
  const reasons = {international_requires_review:"Viaje internacional: revisar el tipo de factura.",international_before_activation:"Cobro anterior a la activación internacional: requiere revisión.",invalid_service_scope:"Revisar el trayecto del servicio.",issuer_print_data_missing:"Faltan datos fiscales del emisor.",customer_identification_required:"Falta identificar al pasajero.",point_of_sale_unavailable:"Revisar el punto de venta.",number_conflict:"El número corresponde a otros datos. Requiere revisión.",awaiting_reconciliation:"Esperando confirmar la autorización en ARCA."};
  const notices = [...new Set([...(invoice.issues || []),invoice.issue].filter(Boolean).map(code => reasons[code] || "Revisar los datos de la solicitud."))];
  if (notices.length) card.append(invoiceElement("p", "invoice-notice", notices.join(" ")));
  if (invoice.status === "rejected") {
    const messages = invoiceRejectionMessages(invoice);
    card.append(invoiceElement("p", "invoice-notice", messages.length
      ? `ARCA rechazó esta solicitud. ${messages.join(" ")}`
      : "ARCA rechazó esta solicitud. No hay un motivo detallado guardado; requiere revisión antes de volver a emitir."));
  }
  if (invoice.status === "review") {
    const reasons = {
      international_requires_review: "El traslado internacional requiere revisar el tipo de comprobante y su tratamiento fiscal.",
      service_tax_treatment_requires_review: "El recorrido no reúne los datos o condiciones de la exención nacional configurada.",
      invoice_a_requires_review: "La condición fiscal del cliente requiere revisar la emisión de factura A.",
      driver_not_authorized_for_invoicing: "Este perfil todavía no está habilitado para emitir facturas reales.",
      service_before_regime_activation: "El servicio es anterior a la activación y debe conciliarse con las facturas anteriores.",
      issuer_regime_not_active: "La nueva condición fiscal del emisor todavía no está vigente. Requiere revisión antes de emitir.",
      point_of_sale_unavailable: "El punto de venta requiere verificación en ARCA."
    };
    const messages = [...new Set([...(invoice.issues || []), invoice.issue].map(code => reasons[code]).filter(Boolean))];
    card.append(invoiceElement("p", "invoice-notice", messages.join(" ") || "Requiere revisar los datos fiscales antes de emitir."));
  }
  if (invoice.environment === "homologation") card.append(invoiceElement("p", "invoice-notice", "PRUEBA · Sin validez fiscal"));
  const details = invoiceElement("details", "invoice-details");
  details.append(invoiceElement("summary", "", "Ver detalles"));
  const data = invoiceElement("dl", "invoice-data");
  function addData(label, value) { if (value) { const row = invoiceElement("div"); row.append(invoiceElement("dt", "", label), invoiceElement("dd", "", value)); data.append(row); } }
  addData("Pasajero", invoice.customer?.name || "Consumidor final");
  addData("Emisor", invoice.issuer?.legalName);
  addData("CUIT", invoice.issuer?.cuit);
  if(invoice.issuerRegime === "iva_exento") addData("Condición del emisor", "IVA Exento");
  const point = Number(invoice.issuer?.pointOfSale);
  if (Number.isInteger(point) && point > 0 && point < 99999) addData("Punto de venta", String(point).padStart(5, "0"));
  if (!authorized && Number.isSafeInteger(invoice.number) && invoice.number > 0) {
    addData("Número solicitado (sin autorización confirmada)", String(invoice.number).padStart(8, "0"));
  }
  if (authorized) {
    addData("CAE", invoice.cae);
    const expires = String(invoice.caeExpires || "");
    if (/^\d{8}$/.test(expires)) addData("Vencimiento CAE", `${expires.slice(6,8)}/${expires.slice(4,6)}/${expires.slice(0,4)}`);
  }
  addData("Servicio", invoice.description);
  details.append(data); card.append(details);
  if (authorized) {
    const footer = invoiceElement("div", "invoice-card-footer");
    const button = invoiceElement("button", "invoice-pdf-button", "Obtener PDF"); button.type = "button";
    button.addEventListener("click", () => prepareInvoiceDownload(invoice.id,button,footer));
    footer.append(button); card.append(footer);
  }
  return card;
}
function renderInvoices() {
  clearInvoiceFiles();
  const list = $("invoicesList"); list.replaceChildren();
  const rows = invoiceRows.filter(invoice => invoiceFilter === "all" || (invoiceFilter === "authorized" ? invoice.status === "authorized" : invoice.status !== "authorized"));
  const counts = {all:invoiceRows.length, authorized:invoiceRows.filter(row=>row.status === "authorized").length};
  counts.pending = counts.all-counts.authorized;
  $("invoicesFilters").hidden = !invoiceRows.length;
  document.querySelectorAll("[data-invoice-filter]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.invoiceFilter === invoiceFilter)));
  document.querySelectorAll("[data-invoice-count]").forEach(label=>{label.textContent = counts[label.dataset.invoiceCount];});
  $("invoicesStatus").textContent = rows.length ? `${rows.length} ${rows.length === 1 ? "comprobante" : "comprobantes"} · Más recientes primero${invoiceRows.length === 30 ? " · Últimos 30" : ""}` : "";
  if (!rows.length) {
    const empty = invoiceElement("div", "invoices-empty");
    empty.append(invoiceElement("strong", "", !invoiceRows.length ? "Tus facturas aparecerán acá" : invoiceFilter === "pending" ? "Todo al día" : "Sin facturas emitidas"), invoiceElement("p", "", !invoiceRows.length ? "Después de registrar un viaje, podés consultar su factura en este espacio." : invoiceFilter === "pending" ? "No hay comprobantes por resolver en esta lista." : "Las facturas autorizadas por ARCA se mostrarán acá."));
    list.append(empty); return;
  }
  const groups = new Map();
  for (const invoice of rows) {
    const date = invoiceDisplayDate(invoice);
    const month = date ? date.toLocaleDateString("es-AR", {month:"long",year:"numeric",timeZone:"America/Argentina/Buenos_Aires"}) : "Sin fecha";
    if (!groups.has(month)) {
      const group = invoiceElement("section", "invoice-month");
      group.setAttribute("aria-label",month);
      group.append(invoiceElement("h3", "invoice-month-title", month));
      groups.set(month,group); list.append(group);
    }
    groups.get(month).append(createInvoiceCard(invoice));
  }
}
function showInvoices(allDrivers = false, driverId = "") {
  const user=auth.currentUser;if(!user)return;
  const generation = ++invoiceViewGeneration;
  const targetDriver = driverId && isAdminProfile() ? adminDriverById(driverId) : null;
  if (driverId && !targetDriver) return;
  const targetUid = targetDriver ? (targetDriver.authUid || targetDriver.uid || targetDriver.id) : user.uid;
  const teamScope = allDrivers && isAdminProfile() && !targetDriver;
  const scope = teamScope ? "all" : targetUid;
  $("invoicesTitle").textContent = targetDriver ? "Facturas ARCA · " + adminDriverLabel(targetDriver) : "Facturas ARCA";
  const cached = invoiceViewCache.get(scope);
  let receivedSnapshot = false;
  clearInvoiceFiles();
  invoiceRows=[]; invoiceFilter="all"; $("invoicesFilters").hidden=true;
  $("driverProfileModal").classList.add("hidden");$("invoicesModal").classList.remove("hidden");
  $("invoicesStatus").textContent="Buscando tus facturas…";$("invoicesList").replaceChildren();
  if (cached) {
    invoiceRows = cached;
    renderInvoices();
    $("invoicesStatus").textContent += " · Actualizando…";
  }
  document.querySelector('[data-close="invoicesModal"]').focus();
  stopInvoiceSubscription?.();
  const invoiceQuery = teamScope
    ? query(collection(db,"arca_invoices"),orderBy("createdAtMs","desc"),limit(30))
    : query(collection(db,"arca_invoices"),where("driverUid","==",targetUid),orderBy("createdAtMs","desc"),limit(30));
  stopInvoiceSubscription=onSnapshot(invoiceQuery,{includeMetadataChanges:true},snapshot=>{
    if (generation !== invoiceViewGeneration || auth.currentUser?.uid !== user.uid) return;
    if (cached && snapshot.empty && snapshot.metadata.fromCache) return;
    if (receivedSnapshot && snapshot.docChanges().length === 0) {
      if (!snapshot.metadata.fromCache) $("invoicesStatus").textContent = $("invoicesStatus").textContent.replace(" · Actualizando…", "");
      return;
    }
    receivedSnapshot = true;
    invoiceRows=snapshot.docs.map(row=>({...row.data(),id:row.id}));
    invoiceViewCache.set(scope, invoiceRows);
    renderInvoices();
  },()=>{if (generation === invoiceViewGeneration) $("invoicesStatus").textContent="No pudimos actualizar las facturas. Cerrá y volvé a intentar.";});
}
document.querySelectorAll("[data-invoice-filter]").forEach(button=>button.addEventListener("click",()=>{invoiceFilter=button.dataset.invoiceFilter;renderInvoices();$("invoicesList").scrollTop=0;}));
$("showInvoicesBtn").addEventListener("click",()=>showInvoices());
$("adminInvoicesBtn").addEventListener("click",()=>showInvoices(true));
// Do not retain another driver's fiscal data after sign-out or account switch.
onAuthStateChanged(auth,()=>{invoiceViewGeneration++;invoiceViewCache.clear();arcaStatusCache=null;arcaBillingDisplay=null;stopInvoiceSubscription?.();stopInvoiceSubscription=null;clearInvoiceFiles();invoiceRows=[];$("invoicesList").replaceChildren();$("invoicesModal").classList.add("hidden");});
document.querySelector('[data-close="invoicesModal"]').addEventListener('click',()=>{invoiceViewGeneration++;stopInvoiceSubscription?.();stopInvoiceSubscription=null;clearInvoiceFiles();invoiceRows=[];$("invoicesList").replaceChildren();});
$("invoicesModal").addEventListener("keydown",event=>{
  if(event.key==="Escape"){event.preventDefault();document.querySelector('[data-close="invoicesModal"]').click();return;}
  if(event.key!=="Tab")return;
  const controls=[...$("invoicesModal").querySelectorAll('button:not(:disabled), a[href], summary')].filter(element=>element.getClientRects().length);
  const first=controls[0],last=controls[controls.length-1];
  if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
  else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
});


// Compact mode already watches the fleet. On desktop the same optional
// feed refreshes the vehicle label without delaying balances or receipts.
function subscribeFleetDashboard(){
  subscribeAdminDashboard();
  const load=dashboardLoad;
  if(load.compact)return;
  adminUnsubscribers.push(onSnapshot(collection(db,'vehiculos'),snap=>{
    if(load!==dashboardLoad||!isAdminProfile())return;
    adminAssignedVehicles=snap.docs.map(d=>({...d.data(),id:d.id}));
    scheduleDashboardRender(renderAdminDashboardUpdates);
  },()=>{}));
}

function adminWorkspaceState() {
  const authorized=Boolean(auth.currentUser&&isAdminProfile()),ready=authorized&&Boolean(dashboardLoad?.complete());
  const compact=Boolean(dashboardLoad?.compact);
  if(!authorized||!ready){adminWorkspaceState.cached=null;return {authorized,ready,compact,error:Boolean(dashboardLoad?.errors.size),accounts:[],movements:[],closures:[]};}
  // Snapshot arrays are replaced when Firestore changes. Reuse the derived view
  // between clicks; never keep it across a new snapshot, session, or month.
  const month=monthlyChargeMonth();
  const sources=[auth.currentUser,dashboardLoad,typeof currentProfile==='undefined'?null:currentProfile,month,compact?adminAssignedVehicles:null,
    adminDrivers,adminPayments,adminExpenses,adminDebts,adminDebtPayments,adminUberClosures,adminAllClosures,adminDriverCashboxes,adminDriverCashboxClosures];
  const cached=adminWorkspaceState.cached;
  if(cached&&sources.every((value,index)=>value===cached.sources[index]))return cached.value;
  const drivers=adminDrivers.filter(d=>!adminDriverIsAdministrator(d));
  const owners=new Map();
  const owner=r=>{if(!owners.has(r))owners.set(r,adminScopedRecordOwner(r,drivers));return owners.get(r);};
  if(compact){
    const boxes=new Map(adminDriverCashboxes.map(r=>[owner(r)?.id,r]));
    const accounts=drivers.filter(adminDriverIsActive).map(d=>({uid:d.id,authUid:d.authUid||d.uid||d.id,name:adminDriverLabel(d),
      vehicle:assignedVehicle(d,adminAssignedVehicles),cashbox:boxes.get(d.id)}));
    const cashboxClosures=adminDriverCashboxClosures.map(r=>({...r,driverUid:owner(r)?.id||''}));
    const value={authorized,ready,compact,accounts,cashboxClosures};
    adminWorkspaceState.cached={sources,value};
    return value;
  }
  const name=r=>{const d=owner(r);return d?adminDriverLabel(d):r.driverName||r.operatorName||'Chofer sin identificar';};
  const row=(r,kind,label,method,amount=r.amount)=>({id:r.id,driverUid:owner(r)?.id||'',receiptCycleRecord:r,receiptStatus:r.receiptStatus||'',receiptWaivedByUid:r.receiptWaivedByUid||'',receiptWaivedAtMs:r.receiptWaivedAtMs||0,kind,label,method,amount:Number(amount)||0,time:recordTimestampMs(r),driver:name(r),detail:r.billingMode==='rental'&&r.internalDestination?.label?shortDestination(r.internalDestination.label,r.internalDestination.country):r.invoiceRequest?.origin&&r.invoiceRequest?.destination?r.invoiceRequest.origin+' → '+r.invoiceRequest.destination:r.detail||r.notes||r.reason||r.expenseLabel||label,proof:recordProofUrl(r)});
  // Keep this view's snapshot when its history is first opened.
  const payments = adminPayments, expenses = adminExpenses, debts = adminDebts;
  const debtPayments = adminDebtPayments, uberClosures = adminUberClosures;
  function buildMovements() {
    const movements=[];
    for(const r of payments.filter(r=>!movementIsDeleted(r)&&!r.migrationVersion)){
      const adjustment=isSettlementAdjustment(r)||isReimbursementCompensation(r);
      if(r.source==='admin_cashbox')movements.push(row(r,'driver_collected','Ingreso · Caja 50/50',
        (r.paymentMethod==='cash'?'Efectivo':'Digital')+' · Recibió '+(r.moneyHolder==='explora'?'David':'el chofer')));
      else if(r.settlementModel==='driver_net_half_v1')movements.push(row(r,'driver_collected','Servicio · Caja 50/50','Cobrado por el chofer'));
      else if(adjustment)movements.push(row(r,'payment','Pago / compensación',r.adjustmentDirection==='driver_to_explora'?'Chofer → Explora':r.adjustmentDirection==='explora_to_driver'?'Explora → chofer':'Compensación'));
      else if(['cash','digital'].includes(r.method))movements.push({...row(r,r.method,'Cobro de viaje',r.method==='cash'?'Efectivo':'Digital'),chargeClassification:classifyRecordedCharge(r)});
    }
    for(const r of expenses.filter(r=>!movementIsDeleted(r))){
      const label=(r.expenseLabel||'Gasto')+(r.expenseMonth?' · Mes '+r.expenseMonth:'');
      const method=r.expensePaymentMethod==='digital'?'Digital':'Efectivo';
      movements.push(row(r,'expense',label,r.source==='admin_cashbox' ? method+' · Pagó '+(r.payerRole==='explora'?'David':'el chofer')
        : method+' · '+(method==='Digital'?'Explora':'Chofer')));
    }
    for(const r of debts.filter(r=>!movementIsDeleted(r)))movements.push(row(r,'debt','Deuda 100% chofer','Deuda',r.totalAmount||r.originalAmount||r.amount));
    for(const r of debtPayments.filter(r=>!movementIsDeleted(r)))movements.push({...row(r,'payment','Pago de deuda','Chofer → Explora'),receiptCycleSource:'debtPayment'});
    for(const r of uberClosures.filter(r=>!movementIsDeleted(r)))movements.push(row(r,'uber','Liquidación Uber','Efectivo y Uber',r.grossAmount??r.amount));
    return movements;
  }
  let movementRows;
  const statusNames={completed:'Completado',paid:'Pagado',approved:'Aprobado',pending:'Pendiente',requested:'Solicitado',rejected:'Rechazado',cancelled:'Anulado'};
  const closureRows=adminAllClosures.filter(r=>!movementIsDeleted(r)).map(r=>{
    const direction=r.paymentDirection||r.direction;
    return {...row(r,'closure','Cierre','',r.settlementAmount??r.requestedPaymentAmount??r.requestedAmount??r.amount),
      status:statusNames[r.status]||r.status||'Pendiente',completed:['completed','paid','approved'].includes(r.status),
      direction:['driver_to_explora','driver_pays_explora'].includes(direction)?'Chofer → Explora':['explora_to_driver','explora_pays_driver'].includes(direction)?'Explora → chofer':'Sin transferencia'};
  }).sort((a,b)=>b.time-a.time);
  const cashboxes=new Map(adminDriverCashboxes.map(r=>[owner(r)?.id,r]));
  const cashboxClosures=adminDriverCashboxClosures.map(r=>({...r,driverUid:owner(r)?.id||'',time:r.closedAtMs}));
  const value={authorized,ready,accounts:drivers.filter(adminDriverIsActive).map(d=>({uid:d.id,name:adminDriverLabel(d),balance:adminBillingBalanceForDriver(d),cashbox:cashboxes.get(d.id),monthlyCharges:monthlyChargesForDriver(adminExpenses,d.id,month,r=>owner(r)?.id||'',cashboxes.get(d.id))})),
    get movements() { return movementRows ??= buildMovements(); },
    closures:closureRows,cashboxClosures};
  adminWorkspaceState.cached={sources,value};
  return value;
}

// Keep the shared financial view independent of vehicle lookups, and add the
// optional display metadata for desktop cards without materializing movements.
const fleetViews=new WeakMap();
function fleetWorkspaceState(){
  const state=adminWorkspaceState();
  if(!state.ready)return state;
  const cached=fleetViews.get(state);
  if(cached?.fleet===adminAssignedVehicles)return cached.view;
  const profiles=new Map(adminDrivers.map(d=>[d.id,d]));
  const linked=new Set();
  const accounts=state.accounts.map(account=>{
    const profile=profiles.get(account.uid);
    const vehicle=findVehicle(profile,adminAssignedVehicles);
    if(vehicle)linked.add(vehicle.id);
    return {...account,authUid:profile.authUid||profile.uid||account.uid,
      vehicle3d:displayCar(vehicle||profile,Boolean(vehicle)),
      vehicle:assignedVehicle(profile,adminAssignedVehicles)};
  });
  const otherVehicles=adminAssignedVehicles.filter(v=>!linked.has(v.id)&&v.active!==false&&!v.deletedAt).map(v=>({
    fleetKey:'vehicle:'+v.id,vehicle3d:displayCar(v,true),vehicle:assignedVehicle({vehicleId:v.id},[v])
  }));
  const view=Object.assign(Object.create(state),{accounts,otherVehicles});
  fleetViews.set(state,{fleet:adminAssignedVehicles,view});
  return view;
}
function renderGroupDebtPreview(){
  const group=$('debtDriver').value==='__all__';
  $('debtModalTitle').textContent=group?'Deuda grupal':'Deuda 100% chofer';
  $('debtAmountLabel').textContent=group?'Importe por chofer':'Importe de la deuda';
  $('debtModalNote').textContent=group?'El importe se suma completo a cada chofer activo. No se reparte entre el grupo.':'La deuda quedará asociada al chofer seleccionado. Adjuntá el comprobante o elegí Sin comprobante.';
  $('debtNoReceiptChoice').hidden=group;
  $('debtNoReceipt').disabled=group;
  if(group)$('debtNoReceipt').checked=false;
  syncAdminReceiptChoice('debtNoReceipt','debtProof');
  const box=$('groupDebtPreview');box.hidden=!group;
  if(group){const drivers=adminDrivers.filter(d=>!adminDriverIsAdministrator(d)&&adminDriverIsActive(d)),amount=parseMoneyInput($('debtAmount').value)||0;
    box.innerHTML='<strong>'+drivers.length+' choferes activos</strong><span>'+money(amount)+' por chofer · Total '+money(amount*drivers.length)+'</span><small>'+drivers.map(d=>escapeHtml(adminDriverLabel(d))).join(' · ')+'</small>';
  }
}
function openAdminDebt(group=false,driverUid=""){
  if(!isAdminProfile())return;
  pendingGroupDebt=null;renderAdminDriverOptions();$('debtForm').reset();
  lockAdminDriverSelection('debtDriver',group?'':driverUid);
  if(group)$('debtDriver').value='__all__';
  $('debtStatus').textContent='';$('debtStatus').className='status';$('saveDebtBtn').disabled=false;
  renderGroupDebtPreview();$('debtModal').classList.remove('hidden');
}
$('debtDriver').addEventListener('change',renderGroupDebtPreview);$('debtAmount').addEventListener('input',renderGroupDebtPreview);
function adminExpenseMonthState(driver, month) {
  const ownerId = row => adminScopedRecordOwner(row)?.id || '';
  const cashbox = driver && adminDriverCashboxes.find(row => ownerId(row) === driver.id);
  return monthlyChargesForDriver(adminExpenses, driver?.id || '', month, ownerId, cashbox);
}
const adminFixedExpenses = new Map(cashboxMonthlyExpenses.map(item => [item.category, item]));
const adminCashboxCall = input => httpsCallable(functions, 'adminDriverCashbox', {timeout: 30000})(input);
let adminCashboxIncomeDriverUid = '';

function openAdminCashboxIncome(driverUid) {
  const driver = adminDriverById(driverUid);
  if (!isAdminProfile() || !driver || !adminDriverIsActive(driver)) return;
  adminCashboxIncomeDriverUid = driver.id;
  $('adminCashboxIncomeForm').reset();
  $('adminCashboxIncomeDriver').textContent = adminDriverLabel(driver);
  $('adminCashboxIncomeStatus').textContent = '';
  $('adminCashboxIncomeModal').classList.remove('hidden');
  $('adminCashboxIncomeHolder').focus();
}

function openAdminDigitalExpense(driverUid = '') {
  if (!isAdminProfile()) return;
  renderAdminDriverOptions();
  $('adminDigitalExpenseForm').reset();
  lockAdminDriverSelection('adminExpenseDriver', driverUid);
  syncAdminReceiptChoice('adminExpenseNoReceipt', 'adminExpenseProof');
  const option = (id, label) => '<option value="' + escapeHtml(id) + '">' + escapeHtml(label) + '</option>';
  const regular = ExploraExpensePolicy.types.filter(type => type.id !== 'prestamo' &&
    !adminFixedExpenses.has(type.id) && !monthlyChargeConcept(type.id));
  $('adminExpenseType').innerHTML =
    '<optgroup label="Gastos de Caja">' + regular.map(type => option(type.id, type.label)).join('') + '</optgroup>' +
    '<optgroup label="Cargas mensuales">' + selectableCashboxMonthlyExpenses.map(item => option(item.category, item.label)).join('') + '</optgroup>';
  $('adminExpenseType').value = 'combustible';
  $('adminDigitalExpenseStatus').textContent = '';
  $('adminDigitalExpenseStatus').className = 'status';
  renderAdminExpenseResponsibility();
  $('adminDigitalExpenseModal').classList.remove('hidden');
  $('adminExpenseType').focus();
}

function renderAdminExpenseResponsibility() {
  const fixed = adminFixedExpenses.get($('adminExpenseType').value);
  $('adminExpenseMonthlyFields').hidden = !fixed;
  $('adminExpensePin').required = Boolean(fixed);
  $('adminExpensePin').disabled = !fixed;
  $('adminExpenseAmount').readOnly = Boolean(fixed);
  const month = monthlyChargeMonth();
  $('adminExpenseMonth').value = month;
  const state = adminExpenseMonthState(driverFromAdminControl('adminExpenseDriver'), month);
  $('adminExpenseMonthlyStatus').innerHTML = ['canon','patente'].map(category => {
    const loaded = state.completed.includes(category);
    return '<button type="button" data-monthly-concept="' + category + '" class="' + (loaded ? 'is-loaded' : '') + '">' +
      (category === 'canon' ? 'Canon' : 'Patente') + ' · ' + (loaded ? 'Cargado' : 'Falta cargar') + ' · ' + escapeHtml(month) + '</button>';
  }).join('');
}

function applyAdminExpenseCategory() {
  const amount = $('adminExpenseAmount');
  const fixed = adminFixedExpenses.get($('adminExpenseType').value);
  if (fixed) amount.value = new Intl.NumberFormat('es-AR').format(fixed.amount);
  else if (amount.readOnly) amount.value = '';
  $('adminExpensePin').value = '';
  renderAdminExpenseResponsibility();
}

$('adminExpenseType').addEventListener('change', applyAdminExpenseCategory);
$('adminExpenseDriver').addEventListener('change', renderAdminExpenseResponsibility);
$('adminExpenseMonthlyStatus').addEventListener('click', event => {
  const button = event.target.closest('[data-monthly-concept]');
  if (!button) return;
  $('adminExpenseType').value = button.dataset.monthlyConcept;
  applyAdminExpenseCategory();
});
for (const close of $('adminDigitalExpenseModal').querySelectorAll('[data-close]')) {
  close.addEventListener('click', () => { $('adminExpensePin').value = ''; });
}

async function saveAdminCashboxMovement({movement, pin, file, button, status, modal}) {
  const actor = auth.currentUser;
  const driver = adminDriverById(movement.driverUid);
  if (!actor || !isAdminProfile() || button.disabled) return;
  status.className = 'status error';
  if (!driver || !adminDriverIsActive(driver) || !Number.isFinite(movement.amount) ||
      movement.amount <= 0 || movement.amount > 100000000 || !movement.detail) {
    status.textContent = 'Completá el chofer, el importe y el detalle.';
    return;
  }
  if (!dashboardLoad?.complete()) {
    status.textContent = 'Esperá a que se sincronicen los datos del equipo.';
    return;
  }
  if (movement.action === 'expense' && !movement.withoutReceipt &&
      (!file || !file.size || file.size > 15 * 1024 * 1024 || !/^(image\/|application\/pdf$)/.test(file.type))) {
    status.textContent = 'Adjuntá una imagen o PDF de hasta 15 MB, o elegí Sin comprobante.';
    return;
  }
  if (movement.expenseMonth && !/^[0-9]{4}$/.test(pin)) {
    status.textContent = 'Ingresá el PIN de cuatro dígitos del gasto mensual.';
    return;
  }

  const label = button.textContent;
  const controls = [...modal.querySelectorAll('input,select,[data-close],[data-monthly-concept]')];
  const disabled = controls.map(control => control.disabled);
  button.disabled = true;
  button.textContent = 'Guardando…';
  status.textContent = '';
  controls.forEach(control => { control.disabled = true; });
  const kind = 'admin_cashbox_' + movement.action;
  let fingerprint, operation;
  try {
    const proof = file ? {name: file.name, hash: await sha256Hex(await file.arrayBuffer())} : null;
    fingerprint = await buildSubmissionFingerprint(kind, {...movement, proof});
    operation = safePendingRegistry(kind, actor.uid)[fingerprint];
    if (!operation?.context) {
      const {data: box} = await adminCashboxCall({action: 'load', driverUid: driver.id});
      operation = reservePendingOperation(kind, actor.uid, fingerprint, {cycleId: box.cycleId, revision: box.revision});
    }
    const payload = {...movement, ...operation.context, operationId: operation.operationId};
    if (file) {
      payload.proofPath = 'gastos/' + driver.id + '/' + operation.operationId + '/' + file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storageRef = ref(storage, payload.proofPath);
      await uploadBytes(storageRef, file, {contentType:file.type});
    }
    if (auth.currentUser?.uid !== actor.uid || !isAdminProfile()) throw new Error('La sesión cambió. Volvé a ingresar.');
    if (movement.expenseMonth) payload.pin = pin;
    await adminCashboxCall(payload);
    clearPendingOperation(kind, actor.uid, fingerprint, operation.operationId);
    modal.classList.add('hidden');
  } catch (error) {
    if (operation && error.code === 'functions/aborted') clearPendingOperation(kind, actor.uid, fingerprint, operation.operationId);
    status.textContent = error.message || 'No se pudo guardar. Volvé a intentar.';
  } finally {
    button.disabled = false;
    button.textContent = label;
    controls.forEach((control, index) => { control.disabled = disabled[index]; });
    if (movement.action === 'expense') syncAdminReceiptChoice('adminExpenseNoReceipt', 'adminExpenseProof');
  }
}

$('adminCashboxIncomeForm').addEventListener('submit', event => {
  event.preventDefault();
  return saveAdminCashboxMovement({
    movement: {action: 'income', driverUid: adminCashboxIncomeDriverUid, method: $('adminCashboxIncomeMethod').value,
      holder: $('adminCashboxIncomeHolder').value, amount: parseMoneyInput($('adminCashboxIncomeAmount').value),
      detail: $('adminCashboxIncomeDetail').value.trim()},
    button: $('saveAdminCashboxIncome'), status: $('adminCashboxIncomeStatus'), modal: $('adminCashboxIncomeModal')
  });
});
$('adminDigitalExpenseForm').addEventListener('submit', event => {
  event.preventDefault();
  const category = $('adminExpenseType').value;
  const fixed = adminFixedExpenses.get(category);
  const pinField = $('adminExpensePin');
  const pin = pinField.value;
  pinField.value = '';
  const withoutReceipt = $('adminExpenseNoReceipt').checked;
  return saveAdminCashboxMovement({
    movement: {action: 'expense', driverUid: driverFromAdminControl('adminExpenseDriver')?.id, category,
      method: $('adminExpenseMethod').value, holder: $('adminExpensePayer').value, withoutReceipt,
      amount: fixed?.amount ?? parseMoneyInput($('adminExpenseAmount').value), detail: $('adminExpenseDetail').value.trim(),
      ...(fixed ? {expenseMonth: $('adminExpenseMonth').value} : {})},
    pin, file: withoutReceipt ? null : $('adminExpenseProof').files?.[0],
    button: $('saveAdminDigitalExpense'), status: $('adminDigitalExpenseStatus'), modal: $('adminDigitalExpenseModal')
  });
});

let opsSalidasBoard = null;
function ensureOpsSalidasBoard() {
  if (opsSalidasBoard || !$("opsSalidasBoard")) return opsSalidasBoard;
  const exitStore = createOpsExitStore({db, doc, runTransaction, serverTimestamp,
    getActor: () => auth.currentUser && isAdminProfile() ? {uid:auth.currentUser.uid, name:currentDriverName()} : null});
  opsSalidasBoard = mountOpsSalidasBoard($("opsSalidasBoard"), {
    numbers: REMIS_NUMBERS,
    getDayKey: () => opsDayKey(),
    getPayments: () => (adminPayments || []).filter(item => !movementIsDeleted?.(item)),
    paymentsReady: () => isAdminProfile() && adminSnapshotReady.has(ROOT_COLLECTIONS.payments),
    listenExits: (onRows, onError) => {
      if (!isAdminProfile()) return () => {};
      return onSnapshot(
        collection(db, OPS_EXITS_COLLECTION), {includeMetadataChanges:true},
        snap => onRows(snap.docs.map(docSnap => ({ ...docSnap.data(), id: docSnap.id })), !snap.metadata.fromCache && !snap.metadata.hasPendingWrites),
        onError
      );
    },
    markExit: exitStore.markExit,
    linkPayment: exitStore.linkPayment,
    reviewExit: exitStore.reviewExit
  });
  return opsSalidasBoard;
}
adminWorkspace=mountAdminWorkspace({getState:fleetWorkspaceState,remittances,
  consult:async input=>{
    const user=auth.currentUser;
    if(!user||!isAdminProfile())throw Error('Iniciá sesión como administrador.');
    const {data}=await httpsCallable(functions,'exploraNotices',{timeout:20000})(input);
    if(user!==auth.currentUser||!isAdminProfile())throw Error('La sesión cambió.');
    return data;
  },
  historyView:mountEfficiencyHistory($('efficiencyHistory')),
  loadEfficiency:async()=>{
    const user=auth.currentUser;
    if(!user||!isAdminProfile())throw Error('La sesión cambió.');
    const {data}=await adminCashboxCall({action:'performance',...(dashboardLoad?.compact?{includeHistory:false}:{})});
    if(user!==auth.currentUser||!isAdminProfile())throw Error('La sesión cambió.');
    return data;
  },driverBillingMode:async input=>(await driverBillingModeCallable(input)).data,loadDocuments:async input=>(await httpsCallable(functions,'adminMonthlyDocuments',{timeout:300000})(input)).data,openDebt:openAdminDebt,openDigital:()=>openAdminDigitalExpense(),onDriverAction:(action,uid)=>{
  if(!isAdminProfile()||!dashboardLoad?.complete()||!adminDriverById(uid))return;
  if(action==='income')openAdminCashboxIncome(uid);
  if(action==='invoices')showInvoices(false,uid);
  if(action==='digital')openAdminDigitalExpense(uid);
  if(action==='debt')openAdminDebt(false,uid);
}});
// Monthly reminders are derived from saved expenses, never from a local dismissal.
// Refresh a tab left open across midnight, and immediately when it resumes.
const reminderDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Argentina/Buenos_Aires'});
let adminReminderDay=reminderDay.format(Date.now());
function refreshAdminMonthlyReminders(){
  const day=reminderDay.format(Date.now());
  if(day===adminReminderDay)return;
  adminReminderDay=day;
  if(isAdminProfile())adminWorkspace?.refresh();
}
setInterval(refreshAdminMonthlyReminders,30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshAdminMonthlyReminders();});
window.addEventListener('focus',refreshAdminMonthlyReminders);
uberFleetWorkspace=mountUberFleet({defaultDigitalRecipient:'explora',isAuthorized:()=>Boolean(auth.currentUser&&isAdminProfile()),call:async(name,input)=>(await httpsCallable(functions,name,{timeout:120000})(input)).data});
adminUberLiquidationWorkspace=mountAdminUberLiquidation({
  isAuthorized:()=>Boolean(auth.currentUser&&isAdminProfile()&&adminDashboardFinancialReady()),
  getDrivers:()=>[...new Map(adminDrivers.filter(driver=>driver.active!==false&&driver.activo!==false&&!driver.deleted&&!driver.isDeleted&&!['admin','administrador','owner','superadmin'].includes(String(driver.role||driver.rol||'').toLowerCase())).map(driver=>{const uid=driver.authUid||driver.uid||driver.id;return [uid,{uid,name:driver.displayName||driver.nombreCompleto||driver.nombre||driver.name||driver.username||'Chofer'}];})).values()],
  register:async input=>(await httpsCallable(functions,'adminRegisterUberWeeklyClosure',{timeout:120000})(input)).data,
  onCompleted:()=>scheduleDashboardRender(renderAdminDashboardUpdates)
});

// Hand a submit made during startup to the authenticated login handler once.
document.documentElement.dataset.exploraAppReady = 'true';
document.dispatchEvent(new Event('explora:app-ready'));
