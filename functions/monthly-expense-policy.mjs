const concepts = Object.freeze(['canon', 'patente']);
export const selectableCashboxMonthlyExpenses = Object.freeze([
  {category:'canon', label:'Cannon', amount:300000},
  {category:'seguro_auto', label:'Seguro', amount:50000},
  {category:'patente', label:'Patente', amount:70000},
  {category:'licencia', label:'Habilitación', amount:70000}
].map(Object.freeze));

// Older clients and saved monthly payments still use the full catalog.
export const cashboxMonthlyExpenses = Object.freeze([
  ...selectableCashboxMonthlyExpenses,
  {category:'seguro_vida', label:'Vida', amount:17000},
  {category:'monotributo', label:'Monotributo', amount:45000}
].map(Object.freeze));

const monthFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit'
});
export const text = value => String(value ?? '').trim();
export const validMonth = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && !value.startsWith('0000-');

// Iguazú follows Argentina's calendar, regardless of the administrator's device zone.
export function monthlyChargeMonth(ms = Date.now()) {
  if (!(ms instanceof Date) && typeof ms !== 'number') return '';
  const date = ms instanceof Date ? ms : new Date(ms);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = monthFormat.formatToParts(date);
  const month = `${parts.find(part => part.type === 'year').value.padStart(4, '0')}-${parts.find(part => part.type === 'month').value}`;
  return validMonth(month) ? month : '';
}

export function monthlyChargeConcept(typeId) {
  const type = text(typeId).toLowerCase();
  if (type === 'canon' || type === 'canon_compartido') return 'canon';
  if (type === 'patente' || type === 'patente_chofer') return 'patente';
  return '';
}

// This is an admin_audit guard ID. Expenses retain their individual operation IDs
// so an annulled charge can be replaced without overwriting its history.
export function monthlyChargeId(driverUid, month, concept) {
  const uid = text(driverUid);
  if (!uid || !validMonth(month) || !concepts.includes(concept)) throw new Error('Cargo mensual inválido.');
  return `monthly_${encodeURIComponent(uid)}_${month}_${concept}`;
}

export function activeExpense(row) {
  if (!row || typeof row !== 'object') return false;
  if (row.isSimulated === true || row.createdBySimulation === true || row.verificationMode === 'simulation') return false;
  if (row.deleted === true || row.isDeleted === true || row.eliminado === true || row.deletedAt || row.deletedAtMs
    || row.active === false || row.activo === false || row.disabled === true) return false;
  return ![row.status, row.estado, row.state, row.reviewStatus, row.deletionStatus]
    .some(value => /reject|rechaz|cancel|anulad|delet|eliminad|borrad|inactiv|disabled|draft|borrador/.test(text(value).toLowerCase()));
}

function timestampMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value?.toMillis === 'function') return value.toMillis();
  const seconds = value?.seconds ?? value?._seconds;
  if (typeof seconds === 'number') return seconds * 1000 + Number(value.nanoseconds ?? value._nanoseconds ?? 0) / 1000000;
  // A timestamp string must declare its zone so browser-local time cannot shift it.
  if (typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return Date.parse(value);
  return NaN;
}

function expenseMonth(row) {
  if (row.expenseMonth !== undefined && row.expenseMonth !== null) {
    return validMonth(row.expenseMonth) ? row.expenseMonth : '';
  }
  for (const value of [row.createdAt, row.createdAtMs]) {
    const ms = timestampMillis(value);
    if (Number.isFinite(ms)) {
      const month = monthlyChargeMonth(ms);
      if (month) return month;
    }
  }
  const day = text(row.dayKey);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !validMonth(day.slice(0, 7))) return '';
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? day.slice(0, 7) : '';
}

export const monthlyExpenseOwnerFields = Object.freeze([
  'driverUid', 'choferUid', 'driverId', 'choferId', 'uid', 'ownerUid', 'operatorUid'
]);

export function monthlyExpenseOwner(row) {
  return text(monthlyExpenseOwnerFields.map(field => row[field]).find(Boolean));
}

export function monthlyDigitalExpenseConcept(row, month) {
  if (!activeExpense(row) || text(row.expensePaymentMethod).toLowerCase() !== 'digital' ||
      expenseMonth(row) !== month) return '';
  return monthlyChargeConcept(row.expenseType || row.tipo || row.category);
}

// Both a digital expense and a payment confirmed by the driver's cashbox settle the reminder.
export function monthlyChargesForDriver(expenses = [], driverUid = '', month = monthlyChargeMonth(), ownerFn = monthlyExpenseOwner, cashbox) {
  const uid = text(driverUid);
  const found = {canon: new Set(), patente: new Set()};
  const hasMonth = uid && validMonth(month);
  const paidInBox = hasMonth && cashbox?.expenseMonth === month && text(ownerFn(cashbox)) === uid
    ? cashbox.monthlyExpenses : null;
  const representedInExpenses = new Set();
  if (hasMonth) for (const row of Array.isArray(expenses) ? expenses : []) {
    const concept = monthlyDigitalExpenseConcept(row, month);
    if (concept && text(ownerFn(row)) === uid) {
      found[concept].add(text(row.id || row.documentId) || row);
      // Caja keeps the month's payment after a close. The source expense
      // can therefore refer to an earlier cycle of the same driver and month.
      if (row.source === 'admin_cashbox' && row.settlementModel === 'driver_net_half_v1' &&
          text(row.cashboxCycleId) && paidInBox?.[concept] === Number(row.amount ?? row.monto)) {
        representedInExpenses.add(concept);
      }
    }
  }
  for (const concept of concepts) {
    if (paidInBox?.[concept] > 0 && !representedInExpenses.has(concept)) found[concept].add(cashbox);
  }
  return {
    month,
    missing: concepts.filter(concept => found[concept].size === 0),
    completed: concepts.filter(concept => found[concept].size > 0),
    duplicates: concepts.filter(concept => found[concept].size > 1)
  };
}
