// Both views use the amount from the open cycle. The server has already
// accounted for who collected each fare, paid expenses or sent a payment.
export function openCashboxBalance(snapshot) {
  const canClose = Boolean(snapshot && snapshot.revenue > 0 && snapshot.revenue >= snapshot.expenses);
  const amountDue = canClose && Number.isFinite(snapshot.toDavid) && snapshot.toDavid > 0
    ? snapshot.toDavid : 0;
  return {canClose, amountDue};
}
