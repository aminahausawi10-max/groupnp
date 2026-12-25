/* Inuwa Membership Group Shared API Client & UI Utilities */
window.UG = (() => {
  const NIGERIAN_STATES = [
    'Kano', 'Abia', 'Adamawa', 'Akwa Ibom', 'Anambra', 'Bauchi', 'Bayelsa', 'Benue',
    'Borno', 'Cross River', 'Delta', 'Ebonyi', 'Edo', 'Ekiti', 'Enugu', 'FCT - Abuja',
    'Gombe', 'Imo', 'Jigawa', 'Kaduna', 'Katsina', 'Kebbi', 'Kogi', 'Kwara', 'Lagos',
    'Nasarawa', 'Niger', 'Ogun', 'Ondo', 'Osun', 'Oyo', 'Plateau', 'Rivers', 'Sokoto',
    'Taraba', 'Yobe', 'Zamfara'
  ];

  async function apiGet(url) {
    const res = await fetch(url, { credentials: 'same-origin' });
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function apiPost(url, payload = {}) {
    const isForm = payload instanceof FormData;
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: isForm ? {} : { 'Content-Type': 'application/json' },
      body: isForm ? payload : JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function initials(name) {
    const parts = String(name || 'UG').trim().split(/\s+/);
    return (parts[0]?.[0] || 'U').toUpperCase() + (parts[1]?.[0] || parts[0]?.[1] || 'G').toUpperCase();
  }

  function avatarHtml(photoUrl, name, extraClass = '') {
    if (photoUrl) {
      return `<div class="avatar ${extraClass}"><img src="${esc(photoUrl)}" alt="${esc(name)}"></div>`;
    }
    return `<div class="avatar ${extraClass}">${esc(initials(name))}</div>`;
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    const d = new Date(String(ts).replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return ts;
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function formatDate(ts) {
    if (!ts) return '';
    const d = new Date(String(ts).replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) return ts;
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function formatFileSize(bytes) {
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / 1048576).toFixed(1)} MB`;
  }

  function populateStatesSelect(selectEl, selected = '') {
    if (!selectEl) return;
    let html = `<option value="">-- Select State --</option>`;
    NIGERIAN_STATES.forEach((st) => {
      const label = st === 'Kano' ? 'Kano (Recommended)' : st;
      html += `<option value="${esc(st)}" ${selected === st ? 'selected' : ''}>${esc(label)}</option>`;
    });
    selectEl.innerHTML = html;
  }

  function toast(message, type = 'info', duration = 3800) {
    let stack = document.getElementById('ug-toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'ug-toast-stack';
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-8px)';
      el.style.transition = 'all 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  // Synthesize gentle notification chime or meeting ringtone using Web Audio API
  let ringInterval = null;
  function playChime(freq = 660) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.25, ctx.currentTime + 0.14);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch (_) {}
  }

  function startRingtone() {
    stopRingtone();
    const beep = () => {
      playChime(587);
      setTimeout(() => playChime(784), 220);
    };
    beep();
    ringInterval = setInterval(beep, 2400);
  }

  function stopRingtone() {
    if (ringInterval) {
      clearInterval(ringInterval);
      ringInterval = null;
    }
  }

  // Real camera capture modal for passport photo
  function openCameraCapture(onCapture) {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card glass-strong" style="max-width:440px;text-align:center;">
        <h3 style="margin-bottom:10px;">Take Passport Photograph</h3>
        <p style="font-size:0.84rem;color:var(--text-muted);margin-bottom:14px;">Position your face clearly inside the frame.</p>
        <video id="ug-cam-video" autoplay playsinline muted style="width:100%;border-radius:16px;background:#000;aspect-ratio:4/3;object-fit:cover;margin-bottom:14px;"></video>
        <div style="display:flex;gap:10px;justify-content:center;">
          <button type="button" class="btn btn-glass" id="ug-cam-cancel">Cancel</button>
          <button type="button" class="btn btn-gold" id="ug-cam-snap">Capture Photo</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    let stream = null;
    const video = backdrop.querySelector('#ug-cam-video');
    const cleanup = () => {
      if (stream) stream.getTracks().forEach((t) => t.stop());
      backdrop.remove();
    };

    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 }, audio: false })
      .then((s) => {
        stream = s;
        video.srcObject = s;
      })
      .catch(() => {
        toast('Camera permission unavailable. Please upload from Gallery instead.', 'error');
        cleanup();
      });

    backdrop.querySelector('#ug-cam-cancel').onclick = cleanup;
    backdrop.querySelector('#ug-cam-snap').onclick = () => {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 480;
      canvas.height = video.videoHeight || 360;
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      cleanup();
      onCapture(dataUrl);
    };
  }

  return {
    NIGERIAN_STATES,
    apiGet,
    apiPost,
    esc,
    initials,
    avatarHtml,
    formatDateTime,
    formatDate,
    formatFileSize,
    populateStatesSelect,
    toast,
    playChime,
    startRingtone,
    stopRingtone,
    openCameraCapture,
  };
})();
