"use strict";
const {randomUUID} = require('node:crypto');
const {richMessage,invoiceFilename} = require('./telegram-compact');

// Both the collection event and ARCA authorization event use the same lease and
// message. Authorization upgrades that message; it never generates another invoice.
async function deliverTripNotification({db,ref,paymentId,caption,chatId,api,invoicePdf,now=Date.now}) {
  const owner = randomUUID();
  const previous = await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref), row = snapshot.data() || {};
    if (row.invoiceAttached === true || (row.status === 'sent' && row.layoutVersion !== 1)) return null;
    const leaseUntil = row.layoutVersion === 1 ? row.leaseUntil : Number(row.updatedAtMs || 0)+600000;
    if (row.status === 'processing' && leaseUntil > now()) throw new Error('TELEGRAM_NOTIFICATION_BUSY');
    tx.set(ref,{layoutVersion:1,status:'processing',owner,leaseUntil:now()+180000,updatedAtMs:now(),sourceCollection:'billing_records',sourceDocumentId:paymentId},{merge:true});
    return row;
  });
  if (!previous) return {skipped:true};
  let messageId = previous.telegramMessageId || null;
  const targetChat = previous.telegramChatId || chatId;
  const stableCaption = previous.captionVersion === 2 && previous.caption ? previous.caption : caption;
  const save = values => db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.owner !== owner) throw new Error('TELEGRAM_LEASE_LOST');
    tx.set(ref,{...values,updatedAtMs:now()},{merge:true});
  });
  try {
    const invoice = (await db.collection('arca_invoices').doc(paymentId).get()).data();
    const authorized = invoice?.status === 'authorized' && invoice.environment === 'production';
    const invoiceState = !authorized && invoice?.status === 'authorized' ? 'test' : invoice?.status || 'queued';
    if (messageId && previous.invoiceState === invoiceState && !authorized) {
      await save({status:'sent',leaseUntil:0});
      return {skipped:true,messageId};
    }
    const statusLabel = {
      authorized:'autorizada',test:'de prueba',review:'en revisión',rejected:'rechazada',disabled:'deshabilitada'
    }[invoiceState] || 'pendiente';
    let bytes = null, pdfError = null;
    if (authorized) {
      try { bytes = await invoicePdf(invoice); }
      catch(error) { pdfError = error; }
    }
    const text = stableCaption + '\nFactura AFIP: ' + (pdfError ? 'autorizada, preparando PDF' : statusLabel);
    const rich = richMessage(text,{document:bytes ? 'attach://invoice' : ''});
    const method = messageId ? 'editMessageText' : 'sendRichMessage';
    let payload = {chat_id:targetChat,rich_message:rich,...(messageId ? {message_id:messageId} : {})};
    if (bytes) {
      const form = new FormData();
      form.append('chat_id',String(targetChat));
      if (messageId) form.append('message_id',String(messageId));
      form.append('rich_message',JSON.stringify(rich));
      form.append('invoice',new Blob([bytes],{type:'application/pdf'}),invoiceFilename(invoice));
      payload = form;
    }
    let message;
    try { message = await api(method,payload,{multipart:Boolean(bytes)}); }
    catch(error) {
      if (messageId && /message is not modified/i.test(error.message)) message = {message_id:messageId};
      else throw error;
    }
    messageId = message?.message_id || messageId;
    if (!messageId) throw new Error('TELEGRAM_MESSAGE_ID_MISSING');
    await save({status:'sent',leaseUntil:0,telegramMessageId:messageId,telegramChatId:String(targetChat),caption:stableCaption,
      captionVersion:2,invoiceState,invoiceAttached:Boolean(bytes),invoiceFilename:bytes ? invoiceFilename(invoice) : null,
      sentAtMs:previous.sentAtMs || now(),lastError:null});
    if (pdfError) throw pdfError;
    return {sent:true,messageId,invoiceAttached:Boolean(bytes)};
  } catch(error) {
    await save({status:'error',leaseUntil:0,lastError:String(error.message || error).slice(0,500)}).catch(()=>{});
    throw error;
  }
}
module.exports = {deliverTripNotification};
