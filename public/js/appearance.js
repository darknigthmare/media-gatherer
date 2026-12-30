// Loaded before the stylesheets to apply the selected palette on the first paint.
(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  const preferences = { theme: ['system', 'light', 'dark'], accent: ['orange', 'indigo', 'jade', 'rose'] };
  const selected = {};
  const byId = id => document.getElementById(id);

  function apply() {
    const theme = selected.theme === 'system' ? (system.matches ? 'dark' : 'light') : selected.theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.accent = selected.accent;
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#111318' : '#fafafa';
    for (const radio of document.querySelectorAll('#appearance-panel input[type="radio"]')) {
      radio.checked = selected[radio.name] === radio.value;
    }
  }

  function readPreferences() {
    for (const [key, choices] of Object.entries(preferences)) {
      let saved;
      try { saved = localStorage.getItem('mediagatherer_' + key); } catch { /* Storage disabled */ }
      selected[key] = choices.includes(saved) ? saved : choices[0];
    }
    apply();
  }

  readPreferences();
  system.addEventListener('change', apply);
  window.addEventListener('storage', event => {
    if (!event.key || ['mediagatherer_theme', 'mediagatherer_accent'].includes(event.key)) readPreferences();
  });

  let installPrompt;
  let installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  function showInstallOptions() {
    if (!byId('install-app')) return;
    byId('install-app').hidden = installed || !installPrompt;
    if (installed) byId('install-info').textContent = 'MediaGatherer est installé sur cet appareil.';
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    showInstallOptions();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    installPrompt = null;
    showInstallOptions();
  });

  async function setupOffline() {
    const status = byId('offline-info');
    const update = byId('update-app');
    if (!('serviceWorker' in navigator)) {
      status.textContent = 'Le mode hors connexion nécessite un navigateur compatible et une connexion sécurisée.';
      return;
    }
    status.textContent = 'Préparation de la galerie hors connexion…';
    let registration;
    try {
      registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    } catch {
      status.textContent = 'Mode hors connexion indisponible. Vérifiez la connexion et le stockage du navigateur.';
      return;
    }

    function showStatus() {
      update.hidden = !registration.waiting || !registration.active;
      if (!update.hidden) status.textContent = 'Une mise à jour est prête. Elle rechargera la page.';
      else if (registration.active) status.textContent = 'La galerie de découverte est disponible hors connexion.';
      else if (!registration.installing) status.textContent = 'Galerie hors connexion indisponible. Rechargez la page une fois connecté.';
    }
    function watchInstall() {
      registration.installing?.addEventListener('statechange', showStatus);
      showStatus();
    }
    watchInstall();
    registration.addEventListener('updatefound', watchInstall);
    window.addEventListener('online', () => registration.update().catch(() => {}));
    navigator.serviceWorker.addEventListener('controllerchange', showStatus);
    update.addEventListener('click', () => {
      if (!registration.waiting) return showStatus();
      update.disabled = true;
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      registration.waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    apply();
    byId('appearance-panel').addEventListener('change', ({ target }) => {
      const { name, value } = target;
      if (!preferences[name]?.includes(value)) return;
      selected[name] = value;
      apply();
      try { localStorage.setItem('mediagatherer_' + name, value); } catch { /* Keep selection in memory */ }
    });
    showInstallOptions();
    byId('install-app').addEventListener('click', async () => {
      const prompt = installPrompt;
      installPrompt = null;
      showInstallOptions();
      await prompt?.prompt().catch(() => {}); // The browser menu remains available.
    });
    const bar = byId('offline-bar');
    const showConnection = () => { bar.hidden = navigator.onLine; };
    showConnection();
    window.addEventListener('online', showConnection);
    window.addEventListener('offline', showConnection);
    // A cached navigation can be served while the browser still reports a network.
    if (navigator.onLine && performance.getEntriesByType('navigation')[0]?.deliveryType === 'cache-storage') {
      bar.hidden = false;
      async function checkServer() {
        if (bar.hidden || !navigator.onLine) return;
        if (!document.hidden) {
          try {
            const response = await fetch('/mark.svg', { method: 'HEAD', credentials: 'omit', cache: 'no-store' });
            if (response.ok) return showConnection();
          } catch { /* Still disconnected */ }
        }
        setTimeout(checkServer, 15000);
      }
      setTimeout(checkServer, 5000);
    }
    setupOffline();
  });
})();
