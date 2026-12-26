/* Inuwa Membership Group Member Portal Main Application Controller */
(() => {
  let currentUser = null;
  let currentView = 'dashboard';
  let regPhotoBase64 = null;
  let regPhotoFile = null;
  let profPhotoBase64 = null;
  let profPhotoFile = null;
  let pendingAttachment = null;
  let lastChatMsgId = 0;
  let lastKnownNotifId = 0;
  let dismissedCallMeetingId = null;
  let activeIncomingCall = null;
  let bgPollTimer = null;
  let chatPollTimer = null;
  let dirPollTimer = null;

  const VIEW_TITLES = {
    dashboard: ['Member Dashboard', 'Your Inuwa Membership Group overview, stats & quick actions'],
    directory: ['Member Directory', 'Explore and connect with registered Inuwa Membership Group members'],
    messages: ['Contact Admin', 'Private direct messaging with photos, videos & documents'],
    meetings: ['Live Video Meetings', 'Zoom-style Inuwa Membership Group real-time community meetings'],
    idcard: ['My Membership ID Card', 'Your permanent Inuwa Membership Group digital & printable ID'],
    notifications: ['Notifications', 'Admin replies, announcements & live meeting alerts'],
    profile: ['Edit Profile', 'Update your Inuwa Membership Group membership information'],
  };

  document.addEventListener('DOMContentLoaded', () => {
    UG.populateStatesSelect(document.getElementById('reg-state-select'), 'Kano');
    UG.populateStatesSelect(document.getElementById('dir-state-filter'), '');
    UG.populateStatesSelect(document.getElementById('prof-state-select'), '');
    bindAuthEvents();
    bindAppEvents();

    // MANDATORY FIRST GATE: Strictly enforce genuine PWA installation before auth/portal
    UnityPWA.initGate(() => {
      bootAfterPwaVerified();
    });
  });

  async function bootAfterPwaVerified() {
    try {
      const res = await UG.apiGet('api/auth.php?action=session');
      if (res.authenticated && res.user) {
        enterMemberApp(res.user);
      } else {
        showAuthScreen('login');
      }
    } catch (err) {
      showAuthScreen('login');
    }
  }

  function showAuthScreen(mode = 'login') {
    stopTimers();
    document.getElementById('member-app').classList.add('hidden');
    document.getElementById('auth-screen').classList.remove('hidden');
    switchAuthTab(mode);
  }

  function switchAuthTab(mode) {
    const loginForm = document.getElementById('login-form');
    const regForm = document.getElementById('register-form');
    const tabLogin = document.getElementById('tab-btn-login');
    const tabReg = document.getElementById('tab-btn-register');
    const box = document.getElementById('auth-card-box');

    const isReg = mode === 'register';
    loginForm.classList.toggle('hidden', isReg);
    regForm.classList.toggle('hidden', !isReg);
    tabLogin.classList.toggle('active', !isReg);
    tabReg.classList.toggle('active', isReg);
    box.classList.toggle('narrow', !isReg);
  }

  function bindAuthEvents() {
    document.getElementById('tab-btn-login').onclick = () => switchAuthTab('login');
    document.getElementById('tab-btn-register').onclick = () => switchAuthTab('register');
    document.getElementById('link-switch-register').onclick = (e) => {
      e.preventDefault();
      switchAuthTab('register');
    };

    // Registration photo gallery / camera
    document.getElementById('reg-photo-file').onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      regPhotoFile = file;
      regPhotoBase64 = null;
      const url = URL.createObjectURL(file);
      document.getElementById('reg-photo-preview').innerHTML = `<img src="${url}" alt="Preview">`;
    };

    document.getElementById('reg-btn-camera').onclick = () => {
      UG.openCameraCapture((dataUrl) => {
        regPhotoBase64 = dataUrl;
        regPhotoFile = null;
        document.getElementById('reg-photo-preview').innerHTML = `<img src="${dataUrl}" alt="Captured">`;
      });
    };

    // Sign In Submit
    document.getElementById('login-form').onsubmit = async (e) => {
      e.preventDefault();
      const btn = document.getElementById('btn-login-submit');
      btn.disabled = true;
      btn.textContent = 'Signing in…';
      try {
        const res = await UG.apiPost('api/auth.php?action=login', {
          identifier: document.getElementById('login-identifier').value.trim(),
          password: document.getElementById('login-password').value,
        });
        UG.toast('Welcome back to Inuwa Membership Group!', 'success');
        enterMemberApp(res.user);
      } catch (err) {
        UG.toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Sign In to Member Portal';
      }
    };

    // Create Account Submit
    document.getElementById('register-form').onsubmit = async (e) => {
      e.preventDefault();
      const form = e.target;
      const pwd = form.password.value;
      const confirmPwd = form.confirm_password.value;
      if (pwd !== confirmPwd) {
        UG.toast('Passwords do not match.', 'error');
        return;
      }

      const btn = document.getElementById('btn-register-submit');
      btn.disabled = true;
      btn.textContent = 'Creating Account & Generating Member ID…';

      try {
        const fd = new FormData(form);
        fd.delete('confirm_password');
        if (regPhotoFile) {
          fd.append('photo', regPhotoFile);
        } else if (regPhotoBase64) {
          fd.append('photo_base64', regPhotoBase64);
        }

        const res = await UG.apiPost('api/auth.php?action=register', fd);
        UG.toast(`Account created! Your Member ID is ${res.user.member_id}`, 'success', 5500);
        form.reset();
        regPhotoFile = null;
        regPhotoBase64 = null;
        document.getElementById('reg-photo-preview').innerHTML = '👤';
        enterMemberApp(res.user);
      } catch (err) {
        UG.toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '✓ Create Account & Generate Member ID';
      }
    };
  }

  function enterMemberApp(user) {
    currentUser = user;
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('member-app').classList.remove('hidden');

    if (user.role === 'admin') {
      document.getElementById('nav-admin-link').classList.remove('hidden');
    } else {
      document.getElementById('nav-admin-link').classList.add('hidden');
    }

    renderUserChrome();
    fillProfileForm();
    switchView('dashboard');
    startBackgroundPolling();

    // Ask notification permission gracefully on first entry and subscribe to Web Push
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().then((perm) => {
        if (perm === 'granted') subscribeToWebPush(user.id);
      }).catch(() => {});
    } else if ('Notification' in window && Notification.permission === 'granted') {
      subscribeToWebPush(user.id);
    }
  }

  async function subscribeToWebPush(userId) {
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
      const reg = await navigator.serviceWorker.ready;
      const keyRes = await UG.apiGet('api/push.cjs?action=vapid_public_key');
      if (!keyRes || !keyRes.publicKey) return;
      const padding = '='.repeat((4 - (keyRes.publicKey.length % 4)) % 4);
      const base64 = (keyRes.publicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
      const rawData = atob(base64);
      const appServerKey = new Uint8Array(rawData.length);
      for (let i = 0; i < rawData.length; i++) appServerKey[i] = rawData.charCodeAt(i);
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appServerKey });
      }
      await UG.apiPost('api/push.cjs?action=subscribe', { user_id: userId, subscription: sub });
    } catch (e) {}
  }

  function renderUserChrome() {
    if (!currentUser) return;
    document.getElementById('sidebar-avatar').innerHTML = UG.avatarHtml(currentUser.photo_url, currentUser.full_name);
    document.getElementById('sidebar-user-name').textContent = currentUser.full_name;
    document.getElementById('sidebar-user-id').textContent = currentUser.member_id;

    document.getElementById('hero-avatar').innerHTML = UG.avatarHtml(currentUser.photo_url, currentUser.full_name, 'avatar-lg');
    document.getElementById('hero-name').textContent = currentUser.full_name;
    document.getElementById('hero-meta').textContent = `${currentUser.title_position || 'Member'} • ${currentUser.occupation || 'Inuwa Membership Group'} • ${currentUser.state_of_origin || ''}`;
    document.getElementById('hero-member-id').textContent = currentUser.member_id;
    document.getElementById('hero-status-badge').textContent = currentUser.status === 'active' ? '✓ Verified Active Member' : `Status: ${currentUser.status}`;

    // Membership summary card
    document.getElementById('dash-membership-info').innerHTML = `
      <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.08);"><span style="color:var(--text-muted);">Member ID</span><strong style="color:var(--gold-light);font-family:monospace;">${UG.esc(currentUser.member_id)}</strong></div>
      <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.08);"><span style="color:var(--text-muted);">Role / Title</span><strong>${UG.esc(currentUser.title_position || 'Member')}</strong></div>
      <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.08);"><span style="color:var(--text-muted);">Occupation</span><strong>${UG.esc(currentUser.occupation || '—')}</strong></div>
      <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.08);"><span style="color:var(--text-muted);">Origin</span><strong>${UG.esc([currentUser.lga_of_origin, currentUser.state_of_origin].filter(Boolean).join(', ') || '—')}</strong></div>
      <div style="display:flex;justify-content:space-between;padding:6px 0;"><span style="color:var(--text-muted);">Joined</span><strong>${UG.formatDate(currentUser.created_at)}</strong></div>
    `;

    // ID Card View
    document.getElementById('idcard-photo').innerHTML = UG.avatarHtml(currentUser.photo_url, currentUser.full_name, 'avatar-xl');
    document.getElementById('idcard-name').textContent = currentUser.full_name;
    document.getElementById('idcard-mid').textContent = currentUser.member_id;
    document.getElementById('idcard-status').textContent = (currentUser.status || 'active').toUpperCase();
    document.getElementById('idcard-issued').textContent = UG.formatDate(currentUser.created_at);
    document.getElementById('idcard-details').innerHTML = `
      <div><strong>Role:</strong> ${UG.esc(currentUser.title_position || 'Member')}</div>
      <div><strong>Business:</strong> ${UG.esc(currentUser.occupation || '—')}</div>
      <div><strong>Origin:</strong> ${UG.esc([currentUser.lga_of_origin, currentUser.state_of_origin].filter(Boolean).join(', ') || '—')}</div>
      <div><strong>Phone:</strong> ${UG.esc(currentUser.phone || '—')}</div>
    `;
  }

  function bindAppEvents() {
    // Sidebar + Mobile nav switching
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.onclick = () => switchView(btn.dataset.view);
    });
    document.querySelectorAll('[data-jump]').forEach((btn) => {
      btn.onclick = () => switchView(btn.dataset.jump);
    });

    document.getElementById('topbar-notif-btn').onclick = () => switchView('notifications');

    const doLogout = async () => {
      try {
        if (UnityMeeting.isActive()) await UnityMeeting.leave(true);
        await UG.apiPost('api/auth.php?action=logout');
      } catch (_) {}
      currentUser = null;
      UG.toast('Logged out securely.', 'info');
      showAuthScreen('login');
    };
    document.getElementById('btn-sidebar-logout').onclick = doLogout;
    document.getElementById('topbar-logout-btn').onclick = doLogout;

    // Copy Member ID
    document.getElementById('btn-copy-mid').onclick = () => {
      if (!currentUser) return;
      navigator.clipboard?.writeText(currentUser.member_id).catch(() => {});
      UG.toast(`Copied Member ID: ${currentUser.member_id}`, 'success');
    };

    // Directory search & filter
    let dirDebounce = null;
    document.getElementById('dir-search-input').oninput = () => {
      clearTimeout(dirDebounce);
      dirDebounce = setTimeout(loadDirectory, 240);
    };
    document.getElementById('dir-state-filter').onchange = loadDirectory;
    document.getElementById('dir-refresh-btn').onclick = loadDirectory;

    // Member -> Admin Chat attachment & submit
    document.getElementById('member-chat-file').onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      pendingAttachment = file;
      const preview = document.getElementById('member-attach-preview');
      preview.classList.remove('hidden');
      preview.innerHTML = `
        <div class="attachment-chip">
          <span>📎 ${UG.esc(file.name)} (${UG.formatFileSize(file.size)})</span>
          <button type="button" id="btn-clear-attach" style="background:none;border:none;color:#fff;cursor:pointer;font-weight:800;">✕</button>
        </div>
      `;
      preview.querySelector('#btn-clear-attach').onclick = clearPendingAttachment;
    };

    document.getElementById('member-chat-form').onsubmit = async (e) => {
      e.preventDefault();
      const input = document.getElementById('member-chat-input');
      const body = input.value.trim();
      if (!body && !pendingAttachment) return;

      const sendBtn = document.getElementById('member-chat-send');
      sendBtn.disabled = true;
      try {
        const fd = new FormData();
        if (body) fd.append('body', body);
        if (pendingAttachment) fd.append('attachment', pendingAttachment);

        const res = await UG.apiPost('api/messages.php?action=send', fd);
        input.value = '';
        clearPendingAttachment();
        if (res.message) {
          appendChatMessages([res.message]);
        }
      } catch (err) {
        UG.toast(err.message, 'error');
      } finally {
        sendBtn.disabled = false;
      }
    };

    // Meetings refresh
    document.getElementById('btn-refresh-meetings').onclick = loadMeetings;

    // Notifications mark all read
    document.getElementById('btn-mark-all-read').onclick = async () => {
      try {
        await UG.apiPost('api/notifications.php?action=mark_read', { all: true });
        loadNotifications();
        UG.toast('All notifications marked read.', 'success');
      } catch (err) {
        UG.toast(err.message, 'error');
      }
    };

    // Incoming Call Accept / Decline
    document.getElementById('btn-decline-call').onclick = async () => {
      if (!activeIncomingCall) return;
      const mid = activeIncomingCall.id;
      dismissedCallMeetingId = mid;
      hideIncomingCall();
      try {
        await UG.apiPost('api/meetings.php?action=respond', { meeting_id: mid, response: 'declined' });
        UG.toast('Meeting invitation declined.', 'info');
      } catch (_) {}
    };

    document.getElementById('btn-accept-call').onclick = async () => {
      if (!activeIncomingCall) return;
      const mid = activeIncomingCall.id;
      hideIncomingCall();
      try {
        await UnityMeeting.join(mid, currentUser, { onLeave: () => { loadDashboard(); loadMeetings(); } });
      } catch (_) {}
    };

    // Edit Profile photo & submit
    document.getElementById('prof-photo-file').onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      profPhotoFile = file;
      profPhotoBase64 = null;
      document.getElementById('prof-photo-preview').innerHTML = `<img src="${URL.createObjectURL(file)}" alt="Preview">`;
    };
    document.getElementById('prof-btn-camera').onclick = () => {
      UG.openCameraCapture((dataUrl) => {
        profPhotoBase64 = dataUrl;
        profPhotoFile = null;
        document.getElementById('prof-photo-preview').innerHTML = `<img src="${dataUrl}" alt="Captured">`;
      });
    };

    document.getElementById('profile-form').onsubmit = async (e) => {
      e.preventDefault();
      const btn = document.getElementById('btn-save-profile');
      btn.disabled = true;
      btn.textContent = 'Saving…';
      try {
        const fd = new FormData(e.target);
        if (profPhotoFile) fd.append('photo', profPhotoFile);
        else if (profPhotoBase64) fd.append('photo_base64', profPhotoBase64);
        const res = await UG.apiPost('api/auth.php?action=update_profile', fd);
        currentUser = res.user;
        profPhotoFile = null;
        profPhotoBase64 = null;
        e.target.current_password.value = '';
        e.target.new_password.value = '';
        renderUserChrome();
        UG.toast('Profile updated successfully!', 'success');
      } catch (err) {
        UG.toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save Profile Changes';
      }
    };

    // Close member profile modal on backdrop click
    document.getElementById('member-profile-modal').onclick = (e) => {
      if (e.target.id === 'member-profile-modal') {
        e.target.classList.add('hidden');
      }
    };
  }

  function clearPendingAttachment() {
    pendingAttachment = null;
    document.getElementById('member-chat-file').value = '';
    const p = document.getElementById('member-attach-preview');
    p.classList.add('hidden');
    p.innerHTML = '';
  }

  function switchView(view) {
    currentView = view;
    document.querySelectorAll('.view-section').forEach((s) => s.classList.add('hidden'));
    const target = document.getElementById(`view-${view}`);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('[data-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === view);
    });

    const [h, sub] = VIEW_TITLES[view] || ['Inuwa Membership Group', ''];
    document.getElementById('topbar-heading').textContent = h;
    document.getElementById('topbar-sub').textContent = sub;

    if (chatPollTimer) { clearInterval(chatPollTimer); chatPollTimer = null; }
    if (dirPollTimer) { clearInterval(dirPollTimer); dirPollTimer = null; }

    if (view === 'dashboard') loadDashboard();
    if (view === 'directory') {
      loadDirectory();
      // Auto-refresh directory so newly registered members appear without manual refresh
      dirPollTimer = setInterval(loadDirectory, 10000);
    }
    if (view === 'messages') {
      lastChatMsgId = 0;
      document.getElementById('member-chat-messages').innerHTML = '';
      loadChatThread();
      chatPollTimer = setInterval(loadChatThread, 3000);
    }
    if (view === 'meetings') loadMeetings();
    if (view === 'notifications') loadNotifications();
    if (view === 'profile') fillProfileForm();
  }

  async function loadDashboard() {
    try {
      const res = await UG.apiGet('api/members.php?action=dashboard');
      currentUser = res.user;
      renderUserChrome();

      document.getElementById('stat-total-members').textContent = res.stats.total_members;
      document.getElementById('stat-online-members').textContent = `${res.stats.online_members} online right now`;
      document.getElementById('stat-meetings').textContent = res.stats.upcoming_meetings;
      document.getElementById('stat-live-meetings').textContent = res.stats.live_meetings > 0 ? `${res.stats.live_meetings} LIVE now!` : 'No active live call';
      document.getElementById('stat-unread-msg').textContent = res.stats.unread_messages;
      document.getElementById('stat-unread-notif').textContent = res.stats.unread_notifications;
      updateBadges(res.stats.unread_notifications, res.stats.unread_messages, res.stats.live_meetings > 0);

      // Meetings widget
      const mList = document.getElementById('dash-meetings-list');
      if (!res.meetings.length) {
        mList.innerHTML = `<p style="color:var(--text-muted);font-size:0.86rem;">No upcoming or live group meetings right now.</p>`;
      } else {
        mList.innerHTML = res.meetings.slice(0, 4).map((m) => `
          <div class="glass-card" style="padding:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div>
              <div style="display:flex;align-items:center;gap:8px;">
                ${m.status === 'live' ? `<span class="badge badge-danger"><span class="live-dot"></span> LIVE</span>` : `<span class="badge badge-info">Scheduled</span>`}
                <strong>${UG.esc(m.title)}</strong>
              </div>
              <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">
                Host: ${UG.esc(m.host_name)} • ${m.status === 'live' ? `${m.active_participants} joined` : UG.formatDateTime(m.scheduled_at || m.created_at)}
              </div>
            </div>
            ${m.status === 'live' ? `<button class="btn btn-sm btn-emerald" data-join-meeting="${m.id}">🎥 Join</button>` : ''}
          </div>
        `).join('');
        mList.querySelectorAll('[data-join-meeting]').forEach((b) => {
          b.onclick = () => {
            hideIncomingCall();
            UnityMeeting.join(Number(b.dataset.joinMeeting), currentUser, { onLeave: loadDashboard });
          };
        });
      }

      // Announcements widget
      const aList = document.getElementById('dash-announcements-list');
      if (!res.announcements.length) {
        aList.innerHTML = `<p style="color:var(--text-muted);font-size:0.86rem;">No community announcements yet.</p>`;
      } else {
        aList.innerHTML = res.announcements.slice(0, 4).map((a) => `
          <div class="glass-card" style="padding:13px 15px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;">
              <strong>${UG.esc(a.title)}</strong>
              <span class="badge ${a.priority === 'urgent' ? 'badge-danger' : a.priority === 'important' ? 'badge-gold' : 'badge-emerald'}">${UG.esc(a.priority.toUpperCase())}</span>
            </div>
            <p style="font-size:0.85rem;color:var(--text-secondary);line-height:1.5;">${UG.esc(a.content)}</p>
            <div style="font-size:0.73rem;color:var(--text-muted);margin-top:6px;">${UG.esc(a.author_name)} • ${UG.formatDateTime(a.created_at)}</div>
          </div>
        `).join('');
      }

      // Recent community members
      const rList = document.getElementById('dash-recent-members');
      if (!res.recent_members.length) {
        rList.innerHTML = `<p style="color:var(--text-muted);font-size:0.86rem;">No other members registered yet.</p>`;
      } else {
        rList.innerHTML = res.recent_members.slice(0, 5).map((m) => `
          <div class="inbox-item" data-open-member="${m.id}">
            ${UG.avatarHtml(m.photo_url, m.full_name)}
            <div style="min-width:0;flex:1;">
              <div style="font-weight:700;font-size:0.88rem;display:flex;align-items:center;gap:6px;">
                ${UG.esc(m.full_name)} ${m.is_online ? '<span class="online-dot" title="Online"></span>' : ''}
              </div>
              <div class="member-id-small">${UG.esc(m.member_id)} • ${UG.esc(m.state_of_origin || '')}</div>
            </div>
          </div>
        `).join('');
        rList.querySelectorAll('[data-open-member]').forEach((el) => {
          el.onclick = () => openMemberProfileModal(Number(el.dataset.openMember));
        });
      }
    } catch (err) {
      if (String(err.message).includes('Authentication')) showAuthScreen('login');
    }
  }

  async function loadDirectory() {
    const q = document.getElementById('dir-search-input').value.trim();
    const st = document.getElementById('dir-state-filter').value;
    try {
      const res = await UG.apiGet(`api/members.php?action=directory&q=${encodeURIComponent(q)}&state=${encodeURIComponent(st)}`);
      document.getElementById('dir-total-badge').textContent = `${res.total} Members`;
      const grid = document.getElementById('directory-grid');

      if (!res.members.length) {
        grid.innerHTML = `<div class="glass-card panel-card" style="grid-column:1/-1;text-align:center;color:var(--text-muted);">No members matched your search.</div>`;
        return;
      }

      grid.innerHTML = res.members.map((m) => `
        <div class="glass-card member-card" data-open-member="${m.id}">
          <div class="member-card-top">
            ${UG.avatarHtml(m.photo_url, m.full_name, 'avatar-lg')}
            <div style="min-width:0;">
              <h4 style="display:flex;align-items:center;gap:6px;">
                ${UG.esc(m.full_name)}
                ${m.is_online ? '<span class="online-dot" title="Online now"></span>' : ''}
              </h4>
              <div class="member-id-small">${UG.esc(m.member_id)}</div>
              <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">${UG.esc(m.title_position || 'Member')}</div>
            </div>
          </div>
          <div class="member-meta-row">
            ${m.occupation ? `<span class="badge badge-emerald">💼 ${UG.esc(m.occupation)}</span>` : ''}
            ${m.state_of_origin ? `<span class="badge badge-gold">📍 ${UG.esc(m.state_of_origin)}</span>` : ''}
          </div>
          <div style="font-size:0.76rem;color:var(--text-muted);margin-top:auto;">Joined ${UG.formatDate(m.joined_at)} • Tap to view profile</div>
        </div>
      `).join('');

      grid.querySelectorAll('[data-open-member]').forEach((el) => {
        el.onclick = () => openMemberProfileModal(Number(el.dataset.openMember));
      });
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  async function openMemberProfileModal(id) {
    try {
      const res = await UG.apiGet(`api/members.php?action=profile&id=${id}`);
      const m = res.member;
      const modal = document.getElementById('member-profile-modal');
      document.getElementById('member-profile-modal-body').innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px;">
          <div style="display:flex;align-items:center;gap:14px;">
            ${UG.avatarHtml(m.photo_url, m.full_name, 'avatar-lg')}
            <div>
              <h3 style="font-size:1.2rem;">${UG.esc(m.full_name)}</h3>
              <div class="member-id-chip" style="margin-top:5px;padding:4px 10px;font-size:0.82rem;">${UG.esc(m.member_id)}</div>
            </div>
          </div>
          <button class="btn btn-sm btn-glass" id="close-member-modal">✕</button>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;">
          <span class="badge badge-emerald">${UG.esc(m.title_position || 'Member')}</span>
          ${m.is_online ? `<span class="badge badge-emerald"><span class="online-dot"></span> Online</span>` : ''}
          ${m.state_of_origin ? `<span class="badge badge-gold">📍 ${UG.esc(m.state_of_origin)}</span>` : ''}
        </div>
        ${m.bio ? `<p style="font-size:0.9rem;color:var(--text-secondary);margin-bottom:14px;line-height:1.55;">${UG.esc(m.bio)}</p>` : ''}
        <div class="glass-card" style="padding:14px;font-size:0.86rem;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Business / Occupation</span><strong>${UG.esc(m.occupation || '—')}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">State of Origin</span><strong>${UG.esc(m.state_of_origin || '—')}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Member Since</span><strong>${UG.formatDate(m.joined_at || m.created_at)}</strong></div>
        </div>
        <p style="font-size:0.74rem;color:var(--text-muted);margin-top:12px;">🔒 Private contact details, addresses, and next-of-kin records are protected by Inuwa Membership Group privacy policy.</p>
      `;
      modal.classList.remove('hidden');
      document.getElementById('close-member-modal').onclick = () => modal.classList.add('hidden');
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  async function loadChatThread() {
    try {
      const res = await UG.apiGet(`api/messages.php?action=thread&after_id=${lastChatMsgId}`);
      if (lastChatMsgId === 0 && res.messages.length === 0) {
        document.getElementById('member-chat-messages').innerHTML = `
          <div style="text-align:center;color:var(--text-muted);margin:auto;max-width:360px;">
            <div style="font-size:2.4rem;margin-bottom:8px;">💬</div>
            <strong style="color:#fff;">Direct Line to Inuwa Membership Group Admin</strong>
            <p style="font-size:0.84rem;margin-top:6px;">Send a text message, photograph, video, or document anytime. You'll be notified instantly when the Administrator replies.</p>
          </div>
        `;
      } else if (res.messages.length > 0) {
        if (lastChatMsgId === 0) document.getElementById('member-chat-messages').innerHTML = '';
        appendChatMessages(res.messages);
      }
    } catch (_) {}
  }

  function renderAttachmentHtml(m) {
    if (!m.attachment_path || m.attachment_type === 'none') return '';
    if (m.attachment_type === 'image') {
      return `<div class="msg-media"><a href="${UG.esc(m.attachment_path)}" target="_blank" rel="noopener"><img src="${UG.esc(m.attachment_path)}" alt="${UG.esc(m.attachment_name || 'Photo')}"></a></div>`;
    }
    if (m.attachment_type === 'video') {
      return `<div class="msg-media"><video controls preload="metadata" src="${UG.esc(m.attachment_path)}"></video></div>`;
    }
    return `
      <a class="msg-doc-card" href="${UG.esc(m.attachment_path)}" target="_blank" download="${UG.esc(m.attachment_name || 'document')}">
        <span style="font-size:1.4rem;">📄</span>
        <div style="min-width:0;flex:1;">
          <div style="font-weight:700;font-size:0.84rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${UG.esc(m.attachment_name || 'Document')}</div>
          <div style="font-size:0.72rem;color:var(--text-muted);">${UG.formatFileSize(m.attachment_size)} • Tap to download</div>
        </div>
      </a>
    `;
  }

  function appendChatMessages(msgs) {
    const box = document.getElementById('member-chat-messages');
    if (lastChatMsgId === 0 && box.querySelector('strong')) box.innerHTML = '';

    msgs.forEach((m) => {
      const id = Number(m.id);
      if (id <= lastChatMsgId) return;
      lastChatMsgId = id;
      const isMine = m.sender_role === 'member';
      const el = document.createElement('div');
      el.className = `msg-bubble ${isMine ? 'outgoing' : 'incoming'}`;
      el.innerHTML = `
        <div class="msg-sender">${isMine ? 'You' : `🛡️ ${UG.esc(m.sender_name || 'Inuwa Membership Group Admin')}`}</div>
        ${m.body ? `<div style="white-space:pre-wrap;">${UG.esc(m.body)}</div>` : ''}
        ${renderAttachmentHtml(m)}
        <div class="msg-time">${UG.formatDateTime(m.created_at)}</div>
      `;
      box.appendChild(el);
    });
    box.scrollTop = box.scrollHeight;
  }

  async function loadMeetings() {
    try {
      const res = await UG.apiGet('api/meetings.php?action=list');
      const wrap = document.getElementById('member-meetings-list');
      if (!res.meetings.length) {
        wrap.innerHTML = `<div class="glass-card panel-card" style="grid-column:1/-1;text-align:center;color:var(--text-muted);">No live or scheduled Inuwa Membership Group meetings yet. When the Administrator starts a call, you will receive an instant incoming call alert!</div>`;
        return;
      }

      wrap.innerHTML = res.meetings.map((m) => {
        const isLive = m.status === 'live';
        const isEnded = m.status === 'ended';
        return `
          <div class="glass-card panel-card" style="display:flex;flex-direction:column;gap:12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              ${isLive ? `<span class="badge badge-danger"><span class="live-dot"></span> LIVE NOW</span>` : isEnded ? `<span class="badge badge-glass">Ended</span>` : `<span class="badge badge-info">Scheduled</span>`}
              <span style="font-family:monospace;font-size:0.78rem;color:var(--gold-light);">${UG.esc(m.room_code)}</span>
            </div>
            <div>
              <h4 style="font-size:1.05rem;">${UG.esc(m.title)}</h4>
              ${m.description ? `<p style="font-size:0.84rem;color:var(--text-secondary);margin-top:4px;">${UG.esc(m.description)}</p>` : ''}
            </div>
            <div style="font-size:0.8rem;color:var(--text-muted);">
              Host: <strong>${UG.esc(m.host_name)}</strong><br>
              ${isLive ? `Active Participants: <strong style="color:#6ee7b7;">${m.active_participants}</strong>` : `Time: ${UG.formatDateTime(m.scheduled_at || m.created_at)}`}
            </div>
            <div style="margin-top:auto;display:flex;gap:8px;">
              ${isLive ? `
                <button class="btn btn-emerald btn-block" data-join-live="${m.id}">🎥 Join Live Meeting</button>
              ` : isEnded ? `<button class="btn btn-glass btn-block" disabled>Meeting Ended</button>` : `<button class="btn btn-glass btn-block" disabled>Waiting for Host to Start</button>`}
            </div>
          </div>
        `;
      }).join('');

      wrap.querySelectorAll('[data-join-live]').forEach((b) => {
        b.onclick = () => {
          hideIncomingCall();
          UnityMeeting.join(Number(b.dataset.joinLive), currentUser, { onLeave: loadMeetings });
        };
      });
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  async function loadNotifications() {
    try {
      const res = await UG.apiGet('api/notifications.php?action=list');
      const wrap = document.getElementById('notifications-list');
      if (!res.notifications.length) {
        wrap.innerHTML = `<p style="color:var(--text-muted);text-align:center;padding:24px;">No notifications yet.</p>`;
        return;
      }
      wrap.innerHTML = res.notifications.map((n) => `
        <div class="glass-card" data-notif-id="${n.id}" data-notif-type="${n.type}" style="padding:14px 16px;cursor:pointer;border-color:${Number(n.is_read) ? 'var(--glass-border)' : 'rgba(251,191,36,0.48)'};">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong style="font-size:0.94rem;">${Number(n.is_read) ? '' : '🟡 '}${UG.esc(n.title)}</strong>
            <span style="font-size:0.74rem;color:var(--text-muted);">${UG.formatDateTime(n.created_at)}</span>
          </div>
          ${n.body ? `<p style="font-size:0.85rem;color:var(--text-secondary);margin-top:5px;">${UG.esc(n.body)}</p>` : ''}
        </div>
      `).join('');

      wrap.querySelectorAll('[data-notif-id]').forEach((el) => {
        el.onclick = async () => {
          await UG.apiPost('api/notifications.php?action=mark_read', { id: Number(el.dataset.notifId) }).catch(() => {});
          const t = el.dataset.notifType;
          if (t === 'message') switchView('messages');
          else if (t === 'meeting') switchView('meetings');
          else loadNotifications();
        };
      });
    } catch (_) {}
  }

  function fillProfileForm() {
    if (!currentUser) return;
    const f = document.getElementById('profile-form');
    f.full_name.value = currentUser.full_name || '';
    f.age.value = currentUser.age || '';
    f.phone.value = currentUser.phone || '';
    f.next_of_kin.value = currentUser.next_of_kin || '';
    f.state_of_origin.value = currentUser.state_of_origin || '';
    f.lga_of_origin.value = currentUser.lga_of_origin || '';
    f.permanent_address.value = currentUser.permanent_address || '';
    f.current_address.value = currentUser.current_address || '';
    f.occupation.value = currentUser.occupation || '';
    f.title_position.value = currentUser.title_position || '';
    f.bio.value = currentUser.bio || '';
    document.getElementById('prof-photo-preview').innerHTML = currentUser.photo_url
      ? `<img src="${UG.esc(currentUser.photo_url)}" alt="Photo">`
      : '👤';
  }

  function updateBadges(unreadNotifs, unreadMsgs, hasLive) {
    const nb = document.getElementById('nav-badge-notif');
    const mb = document.getElementById('nav-badge-msg');
    const lb = document.getElementById('nav-badge-live');
    document.getElementById('topbar-notif-count').textContent = unreadNotifs;

    nb.textContent = unreadNotifs;
    nb.classList.toggle('hidden', unreadNotifs <= 0);
    mb.textContent = unreadMsgs;
    mb.classList.toggle('hidden', unreadMsgs <= 0);
    lb.classList.toggle('hidden', !hasLive);
  }

  function showIncomingCall(call) {
    if (UnityMeeting.isActive()) return;
    if (dismissedCallMeetingId === call.id) return;
    if (activeIncomingCall && activeIncomingCall.id === call.id) return;

    activeIncomingCall = call;
    document.getElementById('inc-call-title').textContent = call.title || 'Inuwa Membership Group Live Meeting';
    document.getElementById('inc-call-host').textContent = `${call.host_name} is calling Inuwa Membership Group (${call.active_participants} joined)`;
    document.getElementById('incoming-call-modal').classList.remove('hidden');
    UG.startRingtone();

    if ('Notification' in window && Notification.permission === 'granted') {
      const notifOpts = {
        body: `${call.host_name} is calling: "${call.title}". Tap to answer!`,
        icon: 'assets/icons/icon-192.png',
        badge: 'assets/icons/icon-192.png',
        tag: 'inuwa-incoming-call',
        renotify: true,
        requireInteraction: true,
        vibrate: [300, 150, 300, 150, 300],
        actions: [
          { action: 'accept', title: 'Answer' },
          { action: 'decline', title: 'Decline' }
        ],
      };
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then((reg) => reg.showNotification('Inuwa Membership Group — Incoming Call', notifOpts))
          .catch(() => new Notification('Inuwa Membership Group — Incoming Call', notifOpts));
      } else {
        new Notification('Inuwa Membership Group — Incoming Call', notifOpts);
      }
    }
  }

  function hideIncomingCall() {
    activeIncomingCall = null;
    UG.stopRingtone();
    document.getElementById('incoming-call-modal').classList.add('hidden');
  }

  function startBackgroundPolling() {
    stopTimers();
    const tick = async () => {
      if (!currentUser) return;
      try {
        const res = await UG.apiGet('api/notifications.php?action=list');
        updateBadges(res.unread_count, res.unread_messages, Boolean(res.incoming_call));

        if (res.notifications.length > 0) {
          const newest = res.notifications[0];
          const nid = Number(newest.id);
          if (lastKnownNotifId > 0 && nid > lastKnownNotifId && !Number(newest.is_read)) {
            UG.playChime(720);
            UG.toast(`${newest.title}: ${newest.body || ''}`, 'info', 4500);
          }
          lastKnownNotifId = Math.max(lastKnownNotifId, nid);
        }

        if (res.incoming_call) {
          showIncomingCall(res.incoming_call);
        } else if (activeIncomingCall) {
          hideIncomingCall();
        }
      } catch (_) {}
    };
    tick();
    bgPollTimer = setInterval(tick, 4000);
  }

  function stopTimers() {
    if (bgPollTimer) { clearInterval(bgPollTimer); bgPollTimer = null; }
    if (chatPollTimer) { clearInterval(chatPollTimer); chatPollTimer = null; }
    if (dirPollTimer) { clearInterval(dirPollTimer); dirPollTimer = null; }
    hideIncomingCall();
  }
})();
