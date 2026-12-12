// The dialog hosts the same driver controls as before. Closing it keeps a draft
// intact. Only a committed (or locally queued) trip clears it in cashbox-ui.
export function mountDriverService(root) {
  const $ = selector => root.querySelector(selector);
  const modal = $('#cbTripDialog');
  const open = $('#cbOpenService');
  const notice = $('[data-cb="serviceNotice"]');
  const noticeHost = $('.cb-service-status');
  const controller = new AbortController();
  const {signal} = controller;
  const listen = (el, type, fn) => el.addEventListener(type, fn, {signal});
  const stage = $('#cbCarSpin');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let car, frame;
  const update = () => {
    const hidden = document.hidden || Boolean(root.querySelector('dialog[open]'));
    car?.setSuspended(hidden);
  };
  const observer = new MutationObserver(update);
  observer.observe(root, {subtree:true, attributes:true, attributeFilter:['open']});
  listen(document, 'visibilitychange', update);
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
  listen(modal, 'click', event => {
    if (event.target !== modal) return;
    const rect = modal.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) close();
  });
  listen(root, 'cb-service-saved', close);
  listen(root, 'cb-mode-changed', close);
  const placeholder = () => {
    stage.disabled = true;
    stage.setAttribute('aria-label', 'Cruze AB893QO');
    $('#cbCarMotion').hidden = true;
    stage.classList.add('cb-model-unavailable');
  };
  // Rendering the car must never delay login or the first cashbox request.
  stage.classList.remove('cb-model-unavailable');
  stage.disabled = false;
  stage.setAttribute('aria-label','Girar el Chevrolet Cruze AB893QO en 3D');
  frame = requestAnimationFrame(async () => {
    try {
      const {mountCruze} = await import('./driver-cruze.js?v=20261212-cruze-offline');
      if (signal.aborted) return;
      car = mountCruze(stage, $('#cbCarMotion'), reduced, signal);
      update();
    } catch {
      if (!signal.aborted) placeholder();
    }
  });
  return {dispose() {
    close();
    observer.disconnect();
    controller.abort();
    cancelAnimationFrame(frame);
    car?.dispose();
    $('#cbCarMotion').hidden = true;
  }};
}
