import {modelOf,validPlate} from './fleet.js?v=20261214-tablero';

// The dialog hosts the same driver controls as before. Closing it keeps a draft
// intact. Only a committed (or locally queued) trip clears it in cashbox-ui.
export function mountDriverService(root,vehicle={model:'cruze-ltz',color:'blanco',plate:'AB893QO'}) {
  const $ = selector => root.querySelector(selector);
  const modal = $('#cbTripDialog');
  const open = $('#cbOpenService');
  const notice = $('[data-cb="serviceNotice"]');
  const noticeHost = $('.cb-service-status');
  const controller = new AbortController();
  const {signal} = controller;
  const listen = (el, type, fn) => el.addEventListener(type, fn, {signal});
  const caption = $('.cb-car-caption');
  const plate = $('.cb-car-plate');
  function setVehicle(value) {
    const model = modelOf(value?.model);
    plate.textContent = validPlate(value?.plate) ? value.plate : '';
    caption.textContent = model?.name || (plate.textContent ? '' : 'Sin auto asignado');
  }
  const efficiency = $('#cbEfficiency');
  const help = $('#cbEfficiencyHelp');
  listen(efficiency, 'click', () => {
    if (!help.open) help.showModal();
    help.scrollTop = 0;
  });
  listen($('#cbEfficiencyDone'), 'click', () => help.close());
  const onBackdrop = (dialog, dismiss) => listen(dialog, 'click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dismiss();
  });
  onBackdrop(help, () => help.close());
  function close() {
    if (modal.open) modal.close();
    open.setAttribute('aria-expanded', 'false');
    if (notice.parentNode !== noticeHost) noticeHost.append(notice);
  }
  listen(open, 'click', () => {
    if (modal.open) return;
    modal.append(notice);
    modal.showModal();
    open.setAttribute('aria-expanded', 'true');
    modal.scrollTop = 0;
    const field = $('#cb-origin').disabled ? $('#cbAmount') : $('#cb-origin');
    if (!field.value && !field.disabled) field.focus({preventScroll:true});
  });
  listen($('#cbTripDismiss'), 'click', close);
  listen(modal, 'close', () => { if (!modal.open) close(); });
  onBackdrop(modal, close);
  listen(root, 'cb-service-saved', close);
  listen(root, 'cb-mode-changed', close);
  setVehicle(vehicle);
  return {setVehicle,dispose() {
    if (help.open) help.close();
    close();
    controller.abort();
  }};
}
