// Available before sign-in, independently of Firebase and the main app.
(() => {
  const section = document.getElementById('loginInstall');
  const button = document.getElementById('installAppBtn');
  const help = document.getElementById('installAppHelp');
  if (!section || !button || !help) return;

  const android = /Android/i.test(navigator.userAgent);
  const ios = /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)');
  const fullscreen = window.matchMedia('(display-mode: fullscreen)');
  const hint = document.getElementById('installAppHint');
  const status = document.getElementById('installAppStatus');
  const installNow = document.getElementById('installAppNow');
  let deferredPrompt = null;
  let prompting = false;
  let installed = false;

  function isInstalled() {
    return installed || navigator.standalone === true || standalone.matches || fullscreen.matches;
  }

  function refresh() {
    section.hidden = isInstalled();
    button.disabled = prompting;
    installNow.disabled = prompting;
    installNow.hidden = !android || !deferredPrompt || isInstalled();
    document.getElementById('installIosSteps').hidden = android;
    document.getElementById('installAndroidSteps').hidden = ios;
    hint.textContent = ios ? 'Agregá Explora a la pantalla de inicio.' :
      android ? 'Abrí Explora como una app en tu teléfono.' : 'Disponible para iPhone y Android.';
  }

  function showHelp(message = '') {
    help.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    status.textContent = message;
    refresh();
  }

  async function install() {
    if (prompting || isInstalled()) return;
    // The native dialog must open directly from a tap; it cannot run on load.
    if (!android || !deferredPrompt) {
      if (!help.hidden) {
        help.hidden = true;
        button.setAttribute('aria-expanded', 'false');
      } else showHelp();
      return;
    }
    const prompt = deferredPrompt;
    deferredPrompt = null; // An installation event may only be used once.
    prompting = true;
    status.textContent = '';
    refresh();
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (isInstalled()) return;
      showHelp(choice.outcome === 'accepted'
        ? 'Instalación solicitada. Esperá a que el teléfono termine y buscá el ícono de Explora.'
        : 'Cancelaste la instalación. Podés volver a intentarlo desde el menú del navegador.');
    } catch (_) {
      if (!isInstalled()) showHelp('No se pudo abrir la instalación. Seguí estos pasos desde Chrome.');
    } finally {
      prompting = false;
      refresh();
    }
  }

  window.addEventListener('beforeinstallprompt', event => {
    // Keep the browser's own desktop installation experience unchanged.
    if (!android || isInstalled()) return;
    event.preventDefault();
    deferredPrompt = event;
    refresh();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferredPrompt = null;
    help.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    refresh();
  });
  for (const mode of [standalone, fullscreen]) {
    if (mode.addEventListener) mode.addEventListener('change', refresh);
    else if (mode.addListener) mode.addListener(refresh);
  }
  window.addEventListener('pageshow', refresh);
  button.addEventListener('click', install);
  installNow.addEventListener('click', install);
  refresh();
})();
