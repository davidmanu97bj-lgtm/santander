'use strict';
const PDFDocument = require('pdfkit');

const accent = '#17594e', ink = '#193630', muted = '#516760', rule = '#c7d8d0';
const left = 40, right = 555, width = right-left;
const timezone = 'America/Argentina/Buenos_Aires';
const dates = new Intl.DateTimeFormat('es-AR',{timeZone:timezone,day:'2-digit',month:'2-digit',year:'numeric'});
const times = new Intl.DateTimeFormat('es-AR',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const pesos = new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',minimumFractionDigits:2,maximumFractionDigits:2});
const km = new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});
const channels = {qr_card:'QR / Tarjeta',alias:'Alias',cash:'Efectivo'};
const categories = {fuel:'Combustible',wash:'Lavado'};
const clean = value => String(value ?? '').replace(/\s+/g,' ').trim();
const money = value => clean(pesos.format(value));
const localDate = iso => String(iso).split('-').reverse().join('/');
const localTime = ms => dates.format(ms)+' · '+times.format(ms);

async function renderCashboxStatementPdf({statement,driverName,pages}) {
  const doc = new PDFDocument({autoFirstPage:false,size:'A4',margin:0,info:{
    Title:'Extracto de caja '+statement.id,Author:'Explora',Subject:'Liquidación del chofer',CreationDate:new Date(statement.cutoffAtMs)
  }});
  const chunks=[];
  const result=new Promise((resolve,reject)=>{
    doc.on('data',chunk=>chunks.push(chunk));
    doc.once('end',()=>resolve(Buffer.concat(chunks)));
    doc.once('error',reject);
  });
  const font=(size,bold=false,color=ink)=>doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(size).fillColor(color);
  function text(value,x,y,w,size=10,bold=false,color=ink,align='left') {
    font(size,bold,color).text(clean(value),x,y,{width:w,align,lineGap:1});
    return doc.y;
  }
  function line(y) {
    doc.moveTo(left,y).lineTo(right,y).lineWidth(0.6).strokeColor(rule).stroke();
  }

  let pageNumber=0, y;
  function pageHeader() {
    doc.addPage();
    pageNumber++;
    text('EXPLORA',left,30,210,13,true,accent);
    text('Extracto de caja  /  '+pageNumber,305,32,250,10,false,muted,'right');
    line(53);
    const driverBottom=text(driverName,left,64,width,14,true);
    const idBottom=text('ID del extracto  '+statement.id,left,driverBottom+2,width,8,false,muted);
    y=idBottom+11;
  }

  function summary() {
    y=text('Liquidación del chofer',left,y,width,24,true)+3;
    y=text(statement.label,left,y,width,12,true,accent)+4;
    const range=localDate(statement.startDate)+' al '+localDate(statement.endDate);
    const cutoff='Corte '+localTime(statement.cutoffAtMs)+' (hora argentina)';
    y=text(statement.label===range ? cutoff : range+'   |   '+cutoff,left,y,width,9,false,muted)+12;
    doc.roundedRect(left,y,width,67,6).fill('#e7f3ed');
    text('Explora te tiene que pagar',left+14,y+9,width-28,11,true,accent);
    text(money(statement.totalToDriver),left+14,y+26,width-28,24,true,accent);
    text('Pendiente de pago',292,y+36,248,10,false,accent,'right');
    y+=80;
    const items=[
      ['Total de servicios',statement.gross],['Total de gastos',statement.expenses],
      ['Combustible',statement.expensesByCategory.fuel],['Lavado',statement.expensesByCategory.wash],
      ['Neto después de gastos',statement.net],['Participación del chofer',statement.driverShare],
      ['Reintegro de gastos',statement.expenseReimbursement]
    ];
    for (const [label,amount] of items) {
      const category=label==='Combustible'||label==='Lavado';
      const indent=category?14:0;
      text(label,left+indent,y,318-indent,category?9:10,false,category?muted:ink);
      text(money(amount),left+319,y,width-319,category?9:10,!category,category?muted:ink,'right');
      y+=category?14:17;
    }
    if (statement.firstMovementAtMs!=null)
      y=text('Primer movimiento incluido el '+localTime(statement.firstMovementAtMs),left,y+3,width,9,false,muted)+3;
    if (statement.scopeNote) y=text(statement.scopeNote,left,y+2,width,9,false,muted)+4;
    y+=9;
  }

  const cols={date:left,detail:125,channel:354,amount:439};
  function tableHeader() {
    y=text('Movimientos',left,y,width,15,true)+3;
    y=text(statement.serviceCount+' servicios  ·  '+statement.expenseCount+' gastos  ·  Importes en pesos argentinos',
      left,y,width,9,false,muted)+7;
    doc.rect(left,y,width,21).fill('#eef3ef');
    text('Fecha y hora',left+4,y+5,80,9,true);
    text('Detalle',cols.detail,y+5,216,9,true);
    text('Medio',cols.channel,y+5,78,9,true);
    text('Importe',cols.amount,y+5,right-cols.amount-4,9,true,ink,'right');
    y+=21;
  }

  function movement(row) {
    const service=row.kind==='service';
    const detail=service ? row.destination : categories[row.category];
    const kind=service ? 'Servicio · '+km.format(row.distanceKm)+' km' : 'Gasto';
    const detailWidth=cols.channel-cols.detail-12;
    const detailHeight=font(10,true).heightOfString(clean(detail),{width:detailWidth,lineGap:1});
    const rowHeight=Math.max(35,detailHeight+23);
    if (y+rowHeight>793) {
      pageHeader();
      tableHeader();
    }
    const top=y+6;
    text(dates.format(row.createdAtMs),left+4,top,77,9);
    text(times.format(row.createdAtMs),left+4,top+12,77,9,false,muted);
    const bottom=text(detail,cols.detail,top,detailWidth,10,true);
    text(kind,cols.detail,bottom+1,detailWidth,8,false,muted);
    if (service) text(channels[row.collectionChannel],cols.channel,top,cols.amount-cols.channel-7,9);
    text(money(service?row.amount:-row.amount),cols.amount,top,right-cols.amount-4,10,true,ink,'right');
    y+=rowHeight;
    line(y);
  }

  try {
    pageHeader();
    summary();
    tableHeader();
    let count=0;
    for await (const batch of pages) {
      for (const row of batch) {movement(row);count++;}
    }
    if (!count) text('Sin movimientos en este extracto.',left+4,y+8,width-8,10,false,muted);
    doc.end();
  } catch(error) {
    doc.destroy(error);
  }
  return result;
}

module.exports={renderCashboxStatementPdf};
