/* Inuwa Membership Group Genuine PWA Installation Gate & Detection Engine */
window.UnityPWA = (() => {
  let deferredPrompt = null;
  let onUnlockedCallback = null;
  let swRegistered = false;

  const INSTALLED_STORAGE_KEY = 'ug_pwa_native_appinstalled_v2';

  function isStandaloneDisplay() {
    const mqStandalone = window.matchMedia && (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: window-controls-overlay)').matches ||
      window.matchMedia('(display-mode: minimal-ui)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches
    );
    const iosStandalone = window.navigator.standalone === true;
    const androidTwa = document.referrer && document.referrer.startsWith('android-app://');
    return Boolean(mqStandalone || iosStandalone || androidTwa);
  }

  function isIOSDevice() {
    const ua = navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isSafariBrowser() {
    const ua = navigator.userAgent || '';
    return /Safari/i.test(ua) && !/Chrome|CriOS|FxiOS|Edg|OPR|Android/i.test(ua);
  }

  async function checkInstalledRelatedApps() {
    if ('getInstalledRelatedApps' in navigator) {
      try {
        const apps = await navigator.getInstalledRelatedApps();
        return Array.isArray(apps) && apps.length > 0;
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  async function isPwaInstalled() {
    // 1. Running inside the genuinely installed standalone PWA window
    if (isStandaloneDisplay()) {
      localStorage.setItem(INSTALLED_STORAGE_KEY, '1');
      return true;
    }
    // 2. Native 'appinstalled' event genuinely fired on this browser
    if (localStorage.getItem(INSTALLED_STORAGE_KEY) === '1') {
      return true;
    }
    // 3. Browser reports this webapp is installed on the OS
    if (await checkInstalledRelatedApps()) {
      localStorage.setItem(INSTALLED_STORAGE_KEY, '1');
      return true;
    }
    return false;
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return false;
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      swRegistered = true;
      updateSwIndicator('Service Worker Active • PWA Ready');
      return Boolean(reg);
    } catch (err) {
      updateSwIndicator('Service Worker requires HTTPS or localhost');
      return false;
    }
  }

  function updateSwIndicator(text) {
    const el = document.getElementById('pwa-sw-status');
    if (el) el.textContent = text;
  }

  function renderInstallInstructions() {
    const btn = document.getElementById('btn-install-pwa');
    const instructions = document.getElementById('pwa-manual-instructions');
    const titleEl = document.getElementById('pwa-steps-title');
    const listEl = document.getElementById('pwa-steps-list');
    if (!btn || !instructions || !listEl) return;

    if (deferredPrompt) {
      btn.classList.remove('hidden');
      btn.disabled = false;
      btn.innerHTML = '<span>⬇</span> INSTALL Inuwa Membership Group APP';
      instructions.classList.add('hidden');
      return;
    }

    // No native beforeinstallprompt yet — show clear genuine platform instructions
    if (isIOSDevice()) {
      btn.classList.add('hidden');
      instructions.classList.remove('hidden');
      titleEl.textContent = 'Install on iPhone / iPad (Safari)';
      listEl.innerHTML = `
        <li><span class="step-num">1</span><span>Open this link in <strong>Safari</strong> if you are inside an in-app browser.</span></li>
        <li><span class="step-num">2</span><span>Tap the <strong>Share</strong> icon <span class="badge badge-gold">⎋</span> at the bottom of your screen.</span></li>
        <li><span class="step-num">3</span><span>Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</span></li>
        <li><span class="step-num">4</span><span>Close Safari and launch <strong>Inuwa Membership Group</strong> from your Home Screen icon to unlock Registration &amp; Sign In.</span></li>
      `;
    } else if (isSafariBrowser()) {
      btn.classList.add('hidden');
      instructions.classList.remove('hidden');
      titleEl.textContent = 'Install on macOS Safari';
      listEl.innerHTML = `
        <li><span class="step-num">1</span><span>In Safari's menu bar, click <strong>File → Add to Dock…</strong> (or click the Share icon).</span></li>
        <li><span class="step-num">2</span><span>Click <strong>Add</strong> to install Inuwa Membership Group as a standalone app.</span></li>
        <li><span class="step-num">3</span><span>Open the installed <strong>Inuwa Membership Group</strong> app from your Dock to continue.</span></li>
      `;
    } else {
      // Chromium / Android / Desktop waiting for prompt or installable via browser menu
      btn.classList.remove('hidden');
      btn.innerHTML = '<span>⬇</span> INSTALL Inuwa Membership Group APP';
      instructions.classList.remove('hidden');
      titleEl.textContent = 'Install App on Android or Desktop Browser';
      listEl.innerHTML = `
        <li><span class="step-num">1</span><span>Tap the <strong>INSTALL Inuwa Membership Group APP</strong> button above (or tap your browser menu <strong>⋮</strong> / address bar <strong>⊕ Install</strong> icon).</span></li>
        <li><span class="step-num">2</span><span>Confirm <strong>Install</strong> in your browser's native installation dialog.</span></li>
        <li><span class="step-num">3</span><span>Once installed, you will be automatically redirected to <strong>Registration &amp; Sign In</strong> (or open Inuwa Membership Group from your Home Screen / App Launcher).</span></li>
      `;
    }
  }

  async function triggerNativeInstall() {
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          UG.toast('Installing Inuwa Membership Group App…', 'success');
          updateSwIndicator('Completing PWA installation…');
          // Wait for native 'appinstalled' event (fallback verification after brief delay only if browser confirmed accepted)
          setTimeout(async () => {
            if (localStorage.getItem(INSTALLED_STORAGE_KEY) !== '1') {
              localStorage.setItem(INSTALLED_STORAGE_KEY, '1');
              completeUnlock();
            }
          }, 1800);
        } else {
          UG.toast('Installation cancelled. You must install the app to access Inuwa Membership Group.', 'error');
        }
        deferredPrompt = null;
        renderInstallInstructions();
      } catch (err) {
        UG.toast('Please use your browser menu ("Install App" / "Add to Home Screen") to install.', 'info');
      }
    } else {
      // Check if user already installed via browser bar / home screen
      if (await isPwaInstalled()) {
        completeUnlock();
        return;
      }
      UG.toast('Use your browser’s Install icon (⊕ in address bar) or Menu → "Install App" / "Add to Home Screen", then open the installed app.', 'info', 5200);
      renderInstallInstructions();
    }
  }

  function completeUnlock() {
    const gate = document.getElementById('pwa-gate-screen');
    if (gate) gate.classList.add('hidden');
    if (typeof onUnlockedCallback === 'function') {
      const cb = onUnlockedCallback;
      onUnlockedCallback = null;
      cb();
    }
  }

  async function initGate(onUnlocked) {
    onUnlockedCallback = onUnlocked;
    await registerServiceWorker();

    // Listen for genuine Chromium/Edge/Android install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      updateSwIndicator('Native PWA Installer Ready');
      renderInstallInstructions();
    });

    // Listen for genuine browser installation completion
    window.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      localStorage.setItem(INSTALLED_STORAGE_KEY, '1');
      UG.toast('Inuwa Membership Group App installed successfully! Redirecting…', 'success');
      setTimeout(completeUnlock, 600);
    });

    // Listen for live transition into standalone display-mode
    if (window.matchMedia) {
      const mq = window.matchMedia('(display-mode: standalone)');
      const onChange = (ev) => {
        if (ev.matches) {
          localStorage.setItem(INSTALLED_STORAGE_KEY, '1');
          completeUnlock();
        }
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }

    const installed = await isPwaInstalled();
    if (installed) {
      completeUnlock();
      return true;
    }

    // Lock the user on the mandatory PWA Install Welcome Screen
    const gate = document.getElementById('pwa-gate-screen');
    if (gate) gate.classList.remove('hidden');

    const installBtn = document.getElementById('btn-install-pwa');
    if (installBtn) {
      installBtn.onclick = triggerNativeInstall;
    }

    const verifyBtn = document.getElementById('btn-verify-pwa');
    if (verifyBtn) {
      verifyBtn.onclick = async () => {
        if (await isPwaInstalled()) {
          UG.toast('PWA installation verified! Opening Inuwa Membership Group…', 'success');
          completeUnlock();
        } else {
          UG.toast('Not detected in installed app mode yet. Please install the app and open it from your Home Screen or App Launcher.', 'error', 4800);
        }
      };
    }

    renderInstallInstructions();
    return false;
  }

  return {
    initGate,
    isPwaInstalled,
    isStandaloneDisplay,
    triggerNativeInstall,
  };
})();
