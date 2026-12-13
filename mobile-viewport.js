// Safari can shorten only the visual viewport when its keyboard opens.
const viewport = window.visualViewport;
if (viewport) {
  const root = document.documentElement;
  const compact = window.matchMedia('(pointer: coarse), (max-width: 850px)');
  const modalSelector = '.modal:not(.hidden), .admin-uber-net-dialog[open]';
  let frame = 0, reveal = false, keyboardModal = null, settle;
  const driverDialog = () => compact.matches && document.querySelector('#driverCashbox dialog[open]');

  function modalScroller(field, modal) {
    for (let parent = field.parentElement; parent && parent !== modal; parent = parent.parentElement) {
      if (parent.scrollHeight > parent.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) return parent;
    }
    return modal;
  }

  function update() {
    frame = 0;
    const field = document.activeElement;
    const form = field?.closest('#loginScreen, #driverCashbox');
    const modal = field?.closest(modalSelector);
    const modalField = modal && field.matches('input.money-input:not([readonly])');
    const editing = compact.matches && (modalField || form && field.matches('input:not([type="checkbox"]), textarea'));
    const scaleIsNormal = Math.abs(viewport.scale - 1) < 0.02;
    if (!scaleIsNormal) { reveal=false; return; }
    const dialog = driverDialog();
    // Never stretch the underlying page for a field inside a fixed dialog.
    const inset = compact.matches && !dialog ? Math.max(0,root.clientHeight - viewport.height - viewport.offsetTop) : 0;
    root.style.setProperty('--explora-keyboard-inset',Math.round(inset)+'px');
    root.style.setProperty('--explora-visible-height',Math.round(viewport.height)+'px');
    root.style.setProperty('--explora-viewport-top',Math.round(viewport.offsetTop)+'px');
    const adjusted = compact.matches && viewport.height < root.clientHeight - 1
      ? modalField && modal || (keyboardModal?.matches(modalSelector) ? keyboardModal : null)
      : null;
    if (adjusted !== keyboardModal) {
      keyboardModal?.removeAttribute('data-keyboard-viewport');
      keyboardModal = adjusted;
      keyboardModal?.setAttribute('data-keyboard-viewport','');
      if (reveal && modalField && keyboardModal === modal) {
        // WebKit may still clamp the dialog's scroll to its old height in this frame.
        schedule(true);
        return;
      }
    }
    if (reveal && editing) {
      const target = modalField ? field.closest('.money-entry') || field : field;
      const rect = target.getBoundingClientRect();
      let top = viewport.offsetTop+12;
      const space = field.matches('[role="combobox"]') ? Math.min(100,viewport.height*0.22) : 12;
      let bottom = viewport.offsetTop+viewport.height-space;
      let start = rect.top, end = rect.bottom;
      const expense = field.closest('#cbExpenseEntry');
      const scroller = modalField ? modalScroller(field, modal) : dialog || (form.id==='loginScreen' ? form : window);
      if (modalField || dialog) {
        const bounds = scroller.getBoundingClientRect();
        top = Math.max(top,bounds.top+8);
        bottom = Math.min(bottom,bounds.bottom-8);
      }
      if (expense && !dialog) {
        const entry = expense.getBoundingClientRect();
        // Keep the expense and its confirmation buttons together above the keyboard.
        if (entry.height <= bottom-top) start = entry.top;
        if (entry.bottom-start <= bottom-top) end = entry.bottom;
      }
      const delta = start < top ? start-top : Math.max(0,end-bottom);
      if (Math.abs(delta)>1) scroller.scrollBy(0,delta);
    }
    reveal = false;
  }
  function requestUpdate() {
    if (!frame) frame=requestAnimationFrame(update);
  }
  function schedule(moveField) {
    reveal ||= moveField;
    clearTimeout(settle);
    if (driverDialog()) {
      // WebKit reports alternating heights and offsets while sliding its
      // keyboard. Wait for one stable measurement before revealing the field.
      if (frame) { cancelAnimationFrame(frame); frame=0; }
      settle=setTimeout(requestUpdate,100);
    } else requestUpdate();
  }
  viewport.addEventListener('resize',()=>schedule(true));
  viewport.addEventListener('scroll',()=>schedule(false),{passive:true});
  document.addEventListener('focusin',()=>schedule(true));
  document.addEventListener('focusout',()=>schedule(false));
  schedule(false);
}
