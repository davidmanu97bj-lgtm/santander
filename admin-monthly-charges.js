import {activeExpense, text} from './functions/monthly-expense-policy.mjs?v=20261208-gastos-fijos';
export {monthlyChargeMonth, monthlyChargeConcept, monthlyChargeId, monthlyChargesForDriver} from './functions/monthly-expense-policy.mjs?v=20261208-gastos-fijos';

export function monthlyChargeType(concept, split) {
  if (concept === 'canon') return split === 'shared' ? 'canon_compartido' : split === 'driver' ? 'canon' : '';
  if (concept === 'patente') return split === 'shared' ? 'patente' : split === 'driver' ? 'patente_chofer' : '';
  return '';
}

const snapshotExists = snapshot => typeof snapshot.exists === 'function' ? snapshot.exists() : snapshot.exists;
const monthlyError = (code, message) => Object.assign(new Error(message), {code});

// Invoke inside runTransaction. The caller supplies prepared timestamps and refs;
// all reads precede writes, and the expense and its guard commit atomically.
export async function commitMonthlyExpense({tx, expenseRef, guardRef, payload, operationId, fingerprint, expenseRefById, guardData}) {
  if (!text(operationId) || !text(fingerprint) || payload?.idempotencyKey !== operationId
    || payload?.submissionFingerprint !== fingerprint) {
    throw monthlyError('monthly-charge-conflict', 'No se pudo identificar el cargo mensual.');
  }
  const existing = await tx.get(expenseRef);
  if (snapshotExists(existing)) {
    const row = existing.data();
    if (row.idempotencyKey === operationId && row.submissionFingerprint === fingerprint) return {id: expenseRef.id, duplicate: true};
    throw monthlyError('monthly-charge-conflict', 'Esta operación ya existe con otros datos.');
  }
  const guard = await tx.get(guardRef);
  const guardDataBefore = snapshotExists(guard) ? guard.data() : {};
  if (guardDataBefore.cashboxExpense === true) {
    throw monthlyError('monthly-charge-exists', 'Este concepto ya fue pagado desde la Caja del chofer para ese mes.');
  }
  const priorId = text(guardDataBefore.expenseId);
  if (priorId && priorId !== expenseRef.id) {
    if (priorId.includes('/')) throw monthlyError('monthly-charge-conflict', 'La referencia del cargo mensual no es válida.');
    const prior = await tx.get(expenseRefById(priorId));
    if (snapshotExists(prior) && activeExpense(prior.data())) {
      throw monthlyError('monthly-charge-exists', 'Este concepto ya fue cargado para el chofer y el mes elegidos.');
    }
  }
  tx.set(expenseRef, payload);
  tx.set(guardRef, {...guardData, expenseId: expenseRef.id});
  return {id: expenseRef.id, duplicate: false};
}
