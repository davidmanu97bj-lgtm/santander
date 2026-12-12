'use strict';

const {cashboxExpenseLabel} = require('./driver-cashbox-history');
const pesos = new Intl.NumberFormat('es-AR',{
  style:'currency',currency:'ARS',minimumFractionDigits:0,maximumFractionDigits:2
});
const field = value => typeof value === 'string' ? value.replace(/\s+/g,' ').trim() : '';

function isRealMovement(data) {
  return data && data.settlementModel === 'driver_net_half_v1' && !data.suppressTelegram &&
    !data.deleted && !data.isDeleted && !data.eliminado && !data.isSimulated &&
    !data.createdBySimulation && data.verificationMode !== 'simulation';
}

function isCashboxService(data) {
  return Boolean(isRealMovement(data) && data.source === 'driver_cashbox' && data.type === 'billing' &&
    data.status === 'completed' && data.billingMode !== 'rental' && data.invoiceRequest?.version === 'arca_c_v1' &&
    Number.isFinite(data.amount) && data.amount > 0);
}

function isRentalCashboxService(data) {
  return Boolean(isRealMovement(data) && data.source === 'driver_cashbox' && data.type === 'billing' &&
    data.status === 'completed' && data.billingMode === 'rental' && data.method === 'driver_collected' &&
    !data.invoiceRequest && field(data.driverUid) && Number.isFinite(data.amount) && data.amount > 0);
}

function isCashboxExpense(data) {
  return Boolean(isRealMovement(data) && data.action === 'expense' && field(data.driverUid) &&
    field(data.category) && Number.isSafeInteger(data.amountCents) && data.amountCents > 0);
}

function serviceCaption(data) {
  if (isRentalCashboxService(data)) return [
    'Chofer: '+field(data.driverName), 'Servicio · Alquiler mensual', 'Valor: '+pesos.format(data.amount)
  ].join('\n');
  return [
    'Chofer: '+field(data.driverName),
    'Salida: '+field(data.origin?.label || data.invoiceRequest.origin),
    'Llegada: '+field(data.destination?.label || data.invoiceRequest.destination),
    'Valor: '+pesos.format(data.amount)
  ].join('\n');
}

function expenseCaption(data,driverName,detail) {
  const label = cashboxExpenseLabel(data.category);
  const description = field(detail);
  const concept = description && description.toLowerCase() !== label.toLowerCase()
    ? label+' · '+description : label;
  return 'Chofer: '+field(driverName)+'\nGasto: '+concept+' · '+pesos.format(data.amountCents/100);
}

module.exports = {isCashboxService,isRentalCashboxService,isCashboxExpense,serviceCaption,expenseCaption};
