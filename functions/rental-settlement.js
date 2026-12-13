'use strict';

// A month is rounded only once, with the odd cent on EXPLORA's side,
// exactly as in the cashbox. Deposits and transfers settle the balance.
const NET_RENTAL = 'monthly_net_half_v1';

function rentalSettlement(grossCents, expenseCents) {
  if (!Number.isSafeInteger(grossCents) || grossCents<=0 ||
      !Number.isSafeInteger(expenseCents) || expenseCents<0) {
    throw Error('ARCA_RENTAL_AMOUNT_INVALID');
  }
  const netCents=grossCents-expenseCents;
  const amountCents=Math.round(Math.max(0,netCents)/2);
  if (amountCents>999999999999999) throw Error('ARCA_RENTAL_AMOUNT_INVALID');
  return {calculationVersion:NET_RENTAL,expenseCents,netCents,amountCents};
}

// Unversioned origins were frozen under the previous agreement. Their
// amount, description and hash must remain identical for CAE reconciliation.
function rentalBasis(source) {
  const legacy=!['calculationVersion','expenseCents','netCents'].some(k=>Object.hasOwn(source,k));
  const result=rentalSettlement(source.grossCents,legacy?0:source.expenseCents);
  if (!result.amountCents || source.amountCents!==result.amountCents ||
      (!legacy && (source.calculationVersion!==NET_RENTAL || source.netCents!==result.netCents))) {
    throw Error('ARCA_RENTAL_AMOUNT_INVALID');
  }
  return legacy ? {} : {calculationVersion:NET_RENTAL,expenseCents:result.expenseCents,netCents:result.netCents};
}

module.exports={rentalSettlement,rentalBasis};
