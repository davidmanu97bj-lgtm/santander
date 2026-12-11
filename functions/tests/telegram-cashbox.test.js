'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {isCashboxService,isCashboxExpense,serviceCaption,expenseCaption} = require('../telegram-cashbox');

const common = {driverUid:'ana',settlementModel:'driver_net_half_v1'};
const service = {
  ...common,source:'driver_cashbox',type:'billing',status:'completed',driverName:'Ana',
  amount:25000.50,origin:{label:'Aeropuerto IGR'},destination:{label:'Puerto Iguazú'},
  invoiceRequest:{version:'arca_c_v1',customer:{requested:true,name:'Pasajero'}},
  cashboxToDavidAfter:12500,notes:'detalle interno'
};
const expense = {...common,action:'expense',category:'combustible',amountCents:8500000};
const visible = text => text.replace(/\u00a0/g,' ');

test('el servicio tiene cuatro renglones antes de añadir la factura autorizada o su estado',()=>{
  assert.equal(isCashboxService(service),true);
  assert.equal(visible(serviceCaption(service)),
    'Chofer: Ana\nSalida: Aeropuerto IGR\nLlegada: Puerto Iguazú\nValor: $ 25.000,5');
  const fallback = {...service,origin:null,invoiceRequest:{...service.invoiceRequest,origin:'Puerto\nIguazú'}};
  assert.match(serviceCaption(fallback),/^Salida: Puerto Iguazú$/m);
});

test('el gasto registra el nombre del chofer, el concepto del botón y el monto en dos renglones',()=>{
  assert.equal(isCashboxExpense(expense),true);
  assert.equal(visible(expenseCaption(expense,'Ana')),'Chofer: Ana\nGasto: Nafta · $ 85.000');
  for (const [category,label] of Object.entries({lavadero:'Lavadero',otro:'Otro',canon:'Cannon',
    patente:'Patente',seguro_auto:'Seguro',licencia:'Habilitación',seguro_vida:'Vida',monotributo:'Monotributo'})) {
    assert.equal(visible(expenseCaption({...expense,category},'Ana',label)),
      'Chofer: Ana\nGasto: '+label+' · $ 85.000');
  }
  assert.equal(visible(expenseCaption({...expense,category:'peaje'},'Ana','Puente\nTancredo')),
    'Chofer: Ana\nGasto: Peaje · Puente Tancredo · $ 85.000');
});

test('solo las altas reales del servicio y del gasto de Caja son elegibles',()=>{
  for (const extra of [{settlementModel:'otro'},{deleted:true},{eliminado:true},{isDeleted:true},
    {suppressTelegram:true},{isSimulated:true},{createdBySimulation:true},{verificationMode:'simulation'}]) {
    assert.equal(isCashboxService({...service,...extra}),false);
    assert.equal(isCashboxExpense({...expense,...extra}),false);
  }
  for (const extra of [{source:'admin_cashbox'},{type:'settlement_adjustment'},{amount:0},{status:'deleted'}]) {
    assert.equal(isCashboxService({...service,...extra}),false);
  }
  for (const extra of [{action:'close'},{action:'service'},{action:'expenses'},{action:'income'},
    {amountCents:0},{amountCents:4.5},{driverUid:''}]) {
    assert.equal(isCashboxExpense({...expense,...extra}),false);
  }
});
