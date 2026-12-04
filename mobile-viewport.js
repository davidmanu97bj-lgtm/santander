// Safari can shorten only the visual viewport when its keyboard opens.
const viewport = window.visualViewport;
if (viewport) {
  const root = document.documentElement;
  const compact = window.matchMedia('(pointer: coarse), (max-width: 850px)');
  let frame = 0, reveal = false;
  function update() {
    frame = 0;
    const field = document.activeElement;
    const form = field?.closest('#loginScreen, #driverCashbox');
    const editing = compact.matches && form && field.matches('input:not([type="checkbox"]), textarea');
    const scaleIsNormal = Math.abs(viewport.scale - 1) < 0.02;
    if (!scaleIsNormal) { reveal=false; return; }
    const inset = compact.matches ? Math.max(0,root.clientHeight - viewport.height - viewport.offsetTop) : 0;
    root.style.setProperty('--explora-keyboard-inset',Math.round(inset)+'px');
    root.style.setProperty('--explora-visible-height',Math.round(viewport.height)+'px');
    root.style.setProperty('--explora-viewport-top',Math.round(viewport.offsetTop)+'px');
    if (reveal && editing) {
      const rect = field.getBoundingClientRect();
      const top = viewport.offsetTop+12;
      const space = field.matches('[role="combobox"]') ? Math.min(100,viewport.height*0.22) : 12;
      const bottom = viewport.offsetTop+viewport.height-space;
      const delta = rect.top < top ? rect.top-top : Math.max(0,rect.bottom-bottom);
      if (Math.abs(delta)>1) {
        // The login is a fixed scrolling panel. The driver's screen scrolls with the page.
        const scroller=form.id==='loginScreen' ? form : window;
        scroller.scrollBy(0,delta);
      }
    }
    reveal = false;
  }
  function schedule(moveField) {
    reveal ||= moveField;
    if (!frame) frame=requestAnimationFrame(update);
  }
  viewport.addEventListener('resize',()=>schedule(true));
  viewport.addEventListener('scroll',()=>schedule(false),{passive:true});
  document.addEventListener('focusin',()=>schedule(true));
  document.addEventListener('focusout',()=>schedule(false));
  schedule(false);
}
