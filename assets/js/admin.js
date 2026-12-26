/* Inuwa Membership Group Secure Administrator Dashboard Controller */
(() => {
  let adminUser = null;
  let activeView = 'overview';
  let inboxConversations = [];
  let selectedMemberId = null;
  let lastThreadMsgId = 0;
  let pendingAdminAttach = null;
  let pollTimer = null;
  let threadTimer = null;

  const TITLES = {
    overview: ['Administrator Overview', 'Live community statistics, active members & recent activity'],
    members: ['Manage Members', 'Inspect full profiles, search by Name or ID, approve, suspend or reactivate'],
    inbox: ['Central Member Inbox', 'Private conversations organized by Member Name & Inuwa Membership Group ID'],
    meetings: ['Live Group Video Meetings', 'Create, start, invite all members & moderate Zoom-style video rooms'],
    announcements: ['Announcements & Notifications', 'Broadcast updates and alerts to the entire Inuwa Membership Group community'],
  };

  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    try {
      const res = await UG.apiGet('api/auth.php?action=session');
      if (res.authenticated && res.user && res.user.role === 'admin') {
        enterAdminApp(res.user);
      }
    } catch (_) {}
  });

  function bindEvents() {
    document.getElementById('admin-login-form').onsubmit = async (e) => {
      e.preventDefault();
      const btn = document.getElementById('btn-admin-login');
      btn.disabled = true;
      btn.textContent = 'Verifying…';
      try {
        const res = await UG.apiPost('api/auth.php?action=login', {
          identifier: document.getElementById('admin-identifier').value.trim(),
          password: document.getElementById('admin-password').value,
          admin_only: true,
        });
        UG.toast('Administrator access granted.', 'success');
        enterAdminApp(res.user);
      } catch (err) {
        UG.toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = '🛡️ Unlock Admin Dashboard';
      }
    };

    document.querySelectorAll('[data-aview]').forEach((b) => {
      b.onclick = () => switchView(b.dataset.aview);
    });
    document.querySelectorAll('[data-ajump]').forEach((b) => {
      b.onclick = () => switchView(b.dataset.ajump);
    });

    const logout = async () => {
      try {
        if (UnityMeeting.isActive()) await UnityMeeting.leave(true);
        await UG.apiPost('api/auth.php?action=logout');
      } catch (_) {}
      adminUser = null;
      stopTimers();
      document.getElementById('admin-app').classList.add('hidden');
      document.getElementById('admin-login-screen').classList.remove('hidden');
    };
    document.getElementById('btn-admin-logout').onclick = logout;
    document.getElementById('btn-admin-top-logout').onclick = logout;

    // Quick "Call Entire Group Now" button in topbar
    document.getElementById('btn-quick-call-all').onclick = async () => {
      const title = prompt('Enter Live Group Meeting Title:', 'Inuwa Membership Group Live Community Meeting');
      if (!title) return;
      try {
        const res = await UG.apiPost('api/meetings.php?action=create', {
          title,
          start_now: true,
          allow_screen_share: true,
        });
        UG.apiPost('api/push.cjs?action=send_call', { title: 'Inuwa Membership Group — Incoming Call', body: `Admin started "${title}". Tap to answer!`, meeting_id: res.meeting?.id }).catch(() => {});
        UG.toast(res.message, 'success');
        await UnityMeeting.join(res.meeting.id, adminUser, { onLeave: () => { loadOverview(); loadMeetings(); } });
      } catch (err) {
        UG.toast(err.message, 'error');
      }
    };

    // Member search/filter
    let mDeb = null;
    document.getElementById('adm-member-search').oninput = () => {
      clearTimeout(mDeb);
      mDeb = setTimeout(loadMembers, 240);
    };
    document.getElementById('adm-member-status-filter').onchange = loadMembers;
    document.getElementById('adm-members-refresh').onclick = loadMembers;

    // Inbox search & refresh
    document.getElementById('adm-inbox-refresh').onclick = loadInbox;
    document.getElementById('adm-inbox-search').oninput = renderInboxList;

    // Admin chat attachment & send
    document.getElementById('adm-chat-file').onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      pendingAdminAttach = file;
      const p = document.getElementById('adm-attach-preview');
      p.classList.remove('hidden');
      p.innerHTML = `
        <div class="attachment-chip">
          <span>📎 ${UG.esc(file.name)} (${UG.formatFileSize(file.size)})</span>
          <button type="button" id="adm-clear-attach" style="background:none;border:none;color:#fff;cursor:pointer;font-weight:800;">✕</button>
        </div>
      `;
      p.querySelector('#adm-clear-attach').onclick = clearAdminAttach;
    };

    document.getElementById('adm-chat-form').onsubmit = async (e) => {
      e.preventDefault();
      if (!selectedMemberId) return;
      const inp = document.getElementById('adm-chat-input');
      const body = inp.value.trim();
      if (!body && !pendingAdminAttach) return;

      const btn = document.getElementById('adm-chat-send');
      btn.disabled = true;
      try {
        const fd = new FormData();
        fd.append('member_user_id', String(selectedMemberId));
        if (body) fd.append('body', body);
        if (pendingAdminAttach) fd.append('attachment', pendingAdminAttach);

        const res = await UG.apiPost('api/messages.php?action=send', fd);
        inp.value = '';
        clearAdminAttach();
        if (res.message) appendThreadMessages([res.message]);
        loadInbox();
      } catch (err) {
        UG.toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    };

    // Create / Schedule Meeting Form
    let meetingSubmitMode = 'live';
    document.querySelectorAll('#adm-meeting-form button[type="submit"]').forEach((b) => {
      b.onclick = () => { meetingSubmitMode = b.dataset.mode || 'live'; };
    });

    document.getElementById('adm-meeting-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const startNow = meetingSubmitMode === 'live';
      try {
        const res = await UG.apiPost('api/meetings.php?action=create', {
          title: f.title.value.trim(),
          description: f.description.value.trim(),
          scheduled_at: f.scheduled_at.value || null,
          allow_screen_share: f.allow_screen_share.checked,
          mute_on_entry: f.mute_on_entry.checked,
          start_now: startNow,
          notify_all: true,
        });
        f.reset();
        f.allow_screen_share.checked = true;
        UG.toast(res.message, 'success');
        loadMeetings();
        if (startNow && res.meeting) {
          await UnityMeeting.join(res.meeting.id, adminUser, { onLeave: () => { loadOverview(); loadMeetings(); } });
        }
      } catch (err) {
        UG.toast(err.message, 'error');
      }
    };
    document.getElementById('adm-meetings-refresh').onclick = loadMeetings;

    // Announcement submit
    document.getElementById('adm-announcement-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        const res = await UG.apiPost('api/announcements.php?action=create', {
          title: f.title.value.trim(),
          priority: f.priority.value,
          content: f.content.value.trim(),
        });
        f.reset();
        UG.toast(res.message, 'success');
        loadAnnouncements();
      } catch (err) {
        UG.toast(err.message, 'error');
      }
    };

    // Direct Notification broadcast
    document.getElementById('adm-notif-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        const res = await UG.apiPost('api/admin.php?action=broadcast_notification', {
          title: f.title.value.trim(),
          body: f.body.value.trim(),
        });
        f.reset();
        UG.toast(res.message, 'success');
      } catch (err) {
        UG.toast(err.message, 'error');
      }
    };

    document.getElementById('admin-detail-modal').onclick = (e) => {
      if (e.target.id === 'admin-detail-modal') e.target.classList.add('hidden');
    };
  }

  function clearAdminAttach() {
    pendingAdminAttach = null;
    document.getElementById('adm-chat-file').value = '';
    const p = document.getElementById('adm-attach-preview');
    p.classList.add('hidden');
    p.innerHTML = '';
  }

  function enterAdminApp(user) {
    adminUser = user;
    document.getElementById('admin-login-screen').classList.add('hidden');
    document.getElementById('admin-app').classList.remove('hidden');
    document.getElementById('admin-sidebar-avatar').innerHTML = UG.avatarHtml(user.photo_url, user.full_name);
    document.getElementById('admin-sidebar-name').textContent = user.full_name;
    document.getElementById('admin-sidebar-id').textContent = user.member_id;

    switchView('overview');
    stopTimers();
    pollTimer = setInterval(refreshBadges, 5000);
  }

  function switchView(view) {
    activeView = view;
    document.querySelectorAll('.aview-section').forEach((s) => s.classList.add('hidden'));
    const el = document.getElementById(`aview-${view}`);
    if (el) el.classList.remove('hidden');

    document.querySelectorAll('[data-aview]').forEach((b) => {
      b.classList.toggle('active', b.dataset.aview === view);
    });

    const [t, sub] = TITLES[view] || ['Admin', ''];
    document.getElementById('admin-topbar-title').textContent = t;
    document.getElementById('admin-topbar-sub').textContent = sub;

    if (threadTimer) { clearInterval(threadTimer); threadTimer = null; }

    if (view === 'overview') loadOverview();
    if (view === 'members') loadMembers();
    if (view === 'inbox') {
      loadInbox();
      threadTimer = setInterval(() => {
        loadInbox();
        if (selectedMemberId) loadThread(selectedMemberId, false);
      }, 3000);
    }
    if (view === 'meetings') loadMeetings();
    if (view === 'announcements') loadAnnouncements();
  }

  async function refreshBadges() {
    if (!adminUser) return;
    try {
      const res = await UG.apiGet('api/admin.php?action=overview');
      const mb = document.getElementById('admin-badge-msg');
      mb.textContent = res.stats.unread_messages;
      mb.classList.toggle('hidden', res.stats.unread_messages <= 0);
      document.getElementById('admin-badge-live').classList.toggle('hidden', res.stats.live_meetings <= 0);
    } catch (_) {}
  }

  async function loadOverview() {
    try {
      const res = await UG.apiGet('api/admin.php?action=overview');
      document.getElementById('adm-stat-total').textContent = res.stats.total_members;
      document.getElementById('adm-stat-active').textContent = `${res.stats.active_members} active`;
      document.getElementById('adm-stat-online').textContent = res.stats.online_members;
      document.getElementById('adm-stat-suspended').textContent = `${res.stats.suspended_members} suspended`;
      document.getElementById('adm-stat-unread').textContent = res.stats.unread_messages;
      document.getElementById('adm-stat-live').textContent = res.stats.live_meetings;
      document.getElementById('adm-stat-ann').textContent = `${res.stats.total_announcements} announcements`;

      const mb = document.getElementById('admin-badge-msg');
      mb.textContent = res.stats.unread_messages;
      mb.classList.toggle('hidden', res.stats.unread_messages <= 0);
      document.getElementById('admin-badge-live').classList.toggle('hidden', res.stats.live_meetings <= 0);

      const recentWrap = document.getElementById('adm-recent-members');
      recentWrap.innerHTML = res.recent_members.length ? res.recent_members.map((m) => `
        <div class="inbox-item" data-inspect-member="${m.id}">
          ${UG.avatarHtml(m.photo_url, m.full_name)}
          <div style="flex:1;min-width:0;">
            <div style="font-weight:700;font-size:0.88rem;">${UG.esc(m.full_name)}</div>
            <div class="member-id-small">${UG.esc(m.member_id)} • ${UG.esc(m.state_of_origin || '')}</div>
          </div>
          <span class="badge ${m.status === 'suspended' ? 'badge-danger' : 'badge-emerald'}">${UG.esc(m.status)}</span>
        </div>
      `).join('') : `<p style="color:var(--text-muted);font-size:0.86rem;">No registered members yet.</p>`;

      recentWrap.querySelectorAll('[data-inspect-member]').forEach((el) => {
        el.onclick = () => inspectMember(Number(el.dataset.inspectMember));
      });

      const onlineWrap = document.getElementById('adm-online-members');
      onlineWrap.innerHTML = res.online_list.length ? res.online_list.map((m) => `
        <div class="inbox-item" data-msg-member="${m.id}">
          ${UG.avatarHtml(m.photo_url, m.full_name)}
          <div style="flex:1;min-width:0;">
            <div style="font-weight:700;font-size:0.88rem;display:flex;align-items:center;gap:6px;">
              ${UG.esc(m.full_name)} <span class="online-dot"></span>
            </div>
            <div class="member-id-small">${UG.esc(m.member_id)}</div>
          </div>
          <span class="btn btn-sm btn-glass">💬 Chat</span>
        </div>
      `).join('') : `<p style="color:var(--text-muted);font-size:0.86rem;">No members online in the last 5 minutes.</p>`;

      onlineWrap.querySelectorAll('[data-msg-member]').forEach((el) => {
        el.onclick = () => openChatWithMember(Number(el.dataset.msgMember));
      });
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  async function loadMembers() {
    const q = document.getElementById('adm-member-search').value.trim();
    const status = document.getElementById('adm-member-status-filter').value;
    try {
      const res = await UG.apiGet(`api/admin.php?action=members&q=${encodeURIComponent(q)}&status=${encodeURIComponent(status)}`);
      document.getElementById('adm-members-count').textContent = `${res.total} Members`;
      const tbody = document.getElementById('adm-members-tbody');
      if (!res.members.length) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:26px;">No members found.</td></tr>`;
        return;
      }

      tbody.innerHTML = res.members.map((m) => `
        <tr>
          <td>
            <div style="display:flex;align-items:center;gap:10px;">
              ${UG.avatarHtml(m.photo_url, m.full_name)}
              <div>
                <div style="font-weight:700;display:flex;align-items:center;gap:6px;">
                  ${UG.esc(m.full_name)} ${m.is_online ? '<span class="online-dot" title="Online"></span>' : ''}
                </div>
                <div style="font-size:0.74rem;color:var(--text-muted);">${UG.esc(m.title_position || 'Member')}</div>
              </div>
            </div>
          </td>
          <td><span class="member-id-small">${UG.esc(m.member_id)}</span></td>
          <td>
            <div>${UG.esc(m.phone)}</div>
            <div style="font-size:0.76rem;color:var(--text-muted);">${UG.esc(m.email)}</div>
          </td>
          <td>
            <div>${UG.esc(m.state_of_origin || '—')}</div>
            <div style="font-size:0.76rem;color:var(--text-muted);">${UG.esc(m.occupation || '—')}</div>
          </td>
          <td>
            <span class="badge ${m.status === 'suspended' ? 'badge-danger' : m.status === 'pending' ? 'badge-gold' : 'badge-emerald'}">
              ${UG.esc(m.status.toUpperCase())}
            </span>
          </td>
          <td>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              <button class="btn btn-sm btn-glass" data-view-m="${m.id}">View</button>
              <button class="btn btn-sm btn-gold" data-chat-m="${m.id}">💬</button>
              ${m.status === 'suspended'
                ? `<button class="btn btn-sm btn-emerald" data-set-status="${m.id}" data-new-status="active">Reactivate</button>`
                : `<button class="btn btn-sm btn-danger" data-set-status="${m.id}" data-new-status="suspended">Suspend</button>`}
            </div>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('[data-view-m]').forEach((b) => { b.onclick = () => inspectMember(Number(b.dataset.viewM)); });
      tbody.querySelectorAll('[data-chat-m]').forEach((b) => { b.onclick = () => openChatWithMember(Number(b.dataset.chatM)); });
      tbody.querySelectorAll('[data-set-status]').forEach((b) => {
        b.onclick = async () => {
          const uid = Number(b.dataset.setStatus);
          const ns = b.dataset.newStatus;
          try {
            const r = await UG.apiPost('api/admin.php?action=member_status', { user_id: uid, status: ns });
            UG.toast(r.message, 'success');
            loadMembers();
            loadOverview();
          } catch (err) {
            UG.toast(err.message, 'error');
          }
        };
      });
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  async function inspectMember(id) {
    try {
      const res = await UG.apiGet(`api/members.php?action=profile&id=${id}`);
      const m = res.member;
      const modal = document.getElementById('admin-detail-modal');
      document.getElementById('admin-detail-modal-body').innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px;">
          <div style="display:flex;align-items:center;gap:14px;">
            ${UG.avatarHtml(m.photo_url, m.full_name, 'avatar-lg')}
            <div>
              <h3>${UG.esc(m.full_name)}</h3>
              <div class="member-id-chip" style="margin-top:4px;padding:4px 10px;font-size:0.82rem;">${UG.esc(m.member_id)}</div>
            </div>
          </div>
          <button class="btn btn-sm btn-glass" id="adm-close-modal">✕</button>
        </div>
        <div class="glass-card" style="padding:14px;display:flex;flex-direction:column;gap:8px;font-size:0.86rem;">
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Status</span><strong>${UG.esc((m.status || '').toUpperCase())}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Age</span><strong>${UG.esc(m.age ?? '—')}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Phone</span><strong>${UG.esc(m.phone)}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Email</span><strong>${UG.esc(m.email)}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Next of Kin</span><strong>${UG.esc(m.next_of_kin || '—')}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Origin</span><strong>${UG.esc([m.lga_of_origin, m.state_of_origin].filter(Boolean).join(', ') || '—')}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Permanent Address</span><strong style="text-align:right;max-width:60%;">${UG.esc(m.permanent_address || '—')}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Current Address</span><strong style="text-align:right;max-width:60%;">${UG.esc(m.current_address || '—')}</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Occupation / Role</span><strong>${UG.esc(m.occupation || '—')} (${UG.esc(m.title_position || 'Member')})</strong></div>
          <div style="display:flex;justify-content:space-between;"><span style="color:var(--text-muted);">Registered</span><strong>${UG.formatDateTime(m.created_at)}</strong></div>
        </div>
        <div style="display:flex;gap:10px;margin-top:16px;">
          <button class="btn btn-gold" style="flex:1;" id="adm-modal-chat-btn">💬 Open Chat Thread</button>
          <button class="btn ${m.status === 'suspended' ? 'btn-emerald' : 'btn-danger'}" style="flex:1;" id="adm-modal-status-btn">
            ${m.status === 'suspended' ? 'Reactivate Account' : 'Suspend Account'}
          </button>
        </div>
      `;
      modal.classList.remove('hidden');
      document.getElementById('adm-close-modal').onclick = () => modal.classList.add('hidden');
      document.getElementById('adm-modal-chat-btn').onclick = () => {
        modal.classList.add('hidden');
        openChatWithMember(m.id);
      };
      document.getElementById('adm-modal-status-btn').onclick = async () => {
        const ns = m.status === 'suspended' ? 'active' : 'suspended';
        await UG.apiPost('api/admin.php?action=member_status', { user_id: m.id, status: ns });
        UG.toast(`Member ${ns}.`, 'success');
        modal.classList.add('hidden');
        loadMembers();
        loadOverview();
      };
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  function openChatWithMember(userId) {
    selectedMemberId = userId;
    switchView('inbox');
    setTimeout(() => selectInboxThread(userId), 120);
  }

  async function loadInbox() {
    try {
      const res = await UG.apiGet('api/messages.php?action=inbox');
      inboxConversations = res.conversations || [];
      renderInboxList();
    } catch (_) {}
  }

  function renderInboxList() {
    const q = (document.getElementById('adm-inbox-search').value || '').toLowerCase();
    const list = inboxConversations.filter((c) =>
      c.full_name.toLowerCase().includes(q) || c.member_id.toLowerCase().includes(q)
    );
    const wrap = document.getElementById('adm-inbox-list');
    if (!list.length) {
      wrap.innerHTML = `<div style="padding:18px;text-align:center;color:var(--text-muted);font-size:0.84rem;">No member conversations yet.</div>`;
      return;
    }

    wrap.innerHTML = list.map((c) => {
      const snippet = c.last_body
        ? c.last_body
        : c.last_attachment_type !== 'none'
          ? `📎 Sent ${c.last_attachment_type}`
          : 'No messages yet';
      return `
        <div class="inbox-item ${selectedMemberId === c.user_id ? 'active' : ''}" data-select-thread="${c.user_id}">
          ${UG.avatarHtml(c.photo_url, c.full_name)}
          <div style="min-width:0;flex:1;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong style="font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${UG.esc(c.full_name)}</strong>
              ${c.unread_count > 0 ? `<span class="nav-badge">${c.unread_count}</span>` : ''}
            </div>
            <div class="member-id-small">${UG.esc(c.member_id)}</div>
            <div style="font-size:0.75rem;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${UG.esc(snippet)}</div>
          </div>
        </div>
      `;
    }).join('');

    wrap.querySelectorAll('[data-select-thread]').forEach((el) => {
      el.onclick = () => selectInboxThread(Number(el.dataset.selectThread));
    });
  }

  function selectInboxThread(userId) {
    selectedMemberId = userId;
    lastThreadMsgId = 0;
    document.getElementById('adm-chat-messages').innerHTML = '';
    document.getElementById('adm-chat-form').classList.remove('hidden');
    renderInboxList();
    loadThread(userId, true);
  }

  async function loadThread(userId, initial = false) {
    try {
      const res = await UG.apiGet(`api/messages.php?action=thread&member_user_id=${userId}&after_id=${lastThreadMsgId}`);
      if (res.member && initial) {
        document.getElementById('adm-chat-header').innerHTML = `
          <div style="display:flex;align-items:center;gap:12px;">
            ${UG.avatarHtml(res.member.photo_url, res.member.full_name)}
            <div>
              <div style="font-weight:800;">${UG.esc(res.member.full_name)}</div>
              <div class="member-id-small">${UG.esc(res.member.member_id)} • ${UG.esc(res.member.phone)}</div>
            </div>
          </div>
          <button class="btn btn-sm btn-glass" id="adm-chat-inspect-btn">View Profile</button>
        `;
        document.getElementById('adm-chat-inspect-btn').onclick = () => inspectMember(res.member.id);
      }
      if (lastThreadMsgId === 0 && res.messages.length === 0) {
        document.getElementById('adm-chat-messages').innerHTML = `<div style="margin:auto;color:var(--text-muted);">No messages yet in this conversation. Send the first message below.</div>`;
      } else if (res.messages.length > 0) {
        if (lastThreadMsgId === 0) document.getElementById('adm-chat-messages').innerHTML = '';
        appendThreadMessages(res.messages);
      }
    } catch (_) {}
  }

  function renderAttachmentHtml(m) {
    if (!m.attachment_path || m.attachment_type === 'none') return '';
    if (m.attachment_type === 'image') {
      return `<div class="msg-media"><a href="${UG.esc(m.attachment_path)}" target="_blank" rel="noopener"><img src="${UG.esc(m.attachment_path)}" alt="Photo"></a></div>`;
    }
    if (m.attachment_type === 'video') {
      return `<div class="msg-media"><video controls preload="metadata" src="${UG.esc(m.attachment_path)}"></video></div>`;
    }
    return `
      <a class="msg-doc-card" href="${UG.esc(m.attachment_path)}" target="_blank" download="${UG.esc(m.attachment_name || 'file')}">
        <span style="font-size:1.35rem;">📄</span>
        <div>
          <div style="font-weight:700;font-size:0.84rem;">${UG.esc(m.attachment_name || 'Document')}</div>
          <div style="font-size:0.72rem;color:var(--text-muted);">${UG.formatFileSize(m.attachment_size)}</div>
        </div>
      </a>
    `;
  }

  function appendThreadMessages(msgs) {
    const box = document.getElementById('adm-chat-messages');
    msgs.forEach((m) => {
      const id = Number(m.id);
      if (id <= lastThreadMsgId) return;
      lastThreadMsgId = id;
      const isMine = m.sender_role === 'admin';
      const el = document.createElement('div');
      el.className = `msg-bubble ${isMine ? 'outgoing' : 'incoming'}`;
      el.innerHTML = `
        <div class="msg-sender">${isMine ? '🛡️ You (Admin)' : `${UG.esc(m.sender_name)} (${UG.esc(m.sender_member_id)})`}</div>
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
      const wrap = document.getElementById('adm-meetings-list');
      if (!res.meetings.length) {
        wrap.innerHTML = `<p style="color:var(--text-muted);text-align:center;padding:18px;">No group meetings created yet. Start your first live meeting above!</p>`;
        return;
      }

      wrap.innerHTML = res.meetings.map((m) => {
        const isLive = m.status === 'live';
        const isEnded = m.status === 'ended';
        return `
          <div class="glass-card" style="padding:16px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;">
            <div style="min-width:220px;flex:1;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                ${isLive ? `<span class="badge badge-danger"><span class="live-dot"></span> LIVE</span>` : isEnded ? `<span class="badge badge-glass">ENDED</span>` : `<span class="badge badge-info">SCHEDULED</span>`}
                <strong>${UG.esc(m.title)}</strong>
                <span style="font-family:monospace;font-size:0.78rem;color:var(--gold-light);">${UG.esc(m.room_code)}</span>
              </div>
              <div style="font-size:0.8rem;color:var(--text-muted);margin-top:5px;">
                Active in Room: <strong style="color:#6ee7b7;">${m.active_participants}</strong>
                • Accepted: <strong>${m.accepted_count}</strong>
                • Pending: <strong>${m.pending_count}</strong>
                • Declined: <strong>${m.declined_count}</strong>
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              ${!isEnded && !isLive ? `<button class="btn btn-sm btn-emerald" data-start-m="${m.id}">🚀 Start &amp; Call All</button>` : ''}
              ${isLive ? `<button class="btn btn-sm btn-emerald" data-join-host="${m.id}">🎥 Enter Host Room</button>` : ''}
              ${isLive ? `<button class="btn btn-sm btn-gold" data-reinvite-m="${m.id}">📢 Re-Call All</button>` : ''}
              <button class="btn btn-sm btn-glass" data-rsvp-m="${m.id}">📋 Invitations</button>
              ${isLive ? `<button class="btn btn-sm btn-danger" data-end-m="${m.id}">End</button>` : ''}
            </div>
          </div>
        `;
      }).join('');

      wrap.querySelectorAll('[data-start-m]').forEach((b) => {
        b.onclick = async () => {
          const mid = Number(b.dataset.startM);
          const r = await UG.apiPost('api/meetings.php?action=start', { meeting_id: mid });
          UG.toast(r.message, 'success');
          loadMeetings();
          await UnityMeeting.join(mid, adminUser, { onLeave: loadMeetings });
        };
      });
      wrap.querySelectorAll('[data-join-host]').forEach((b) => {
        b.onclick = () => UnityMeeting.join(Number(b.dataset.joinHost), adminUser, { onLeave: loadMeetings });
      });
      wrap.querySelectorAll('[data-reinvite-m]').forEach((b) => {
        b.onclick = async () => {
          const r = await UG.apiPost('api/meetings.php?action=invite_all', { meeting_id: Number(b.dataset.reinviteM) });
          UG.toast(r.message, 'success');
          loadMeetings();
        };
      });
      wrap.querySelectorAll('[data-rsvp-m]').forEach((b) => {
        b.onclick = () => showMeetingInvitations(Number(b.dataset.rsvpM));
      });
      wrap.querySelectorAll('[data-end-m]').forEach((b) => {
        b.onclick = async () => {
          if (!confirm('End this live meeting for everyone?')) return;
          const r = await UG.apiPost('api/meetings.php?action=host_action', { meeting_id: Number(b.dataset.endM), subaction: 'end_meeting' });
          UG.toast(r.message, 'info');
          loadMeetings();
        };
      });
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  async function showMeetingInvitations(meetingId) {
    try {
      const res = await UG.apiGet(`api/meetings.php?action=invitations&meeting_id=${meetingId}`);
      const modal = document.getElementById('admin-detail-modal');
      document.getElementById('admin-detail-modal-body').innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
          <h3>Meeting Invitations (${res.invitations.length})</h3>
          <button class="btn btn-sm btn-glass" id="adm-close-modal">✕</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${res.invitations.length ? res.invitations.map((i) => `
            <div class="glass-card" style="padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <div>
                <strong>${UG.esc(i.full_name)}</strong>
                <div class="member-id-small">${UG.esc(i.member_id)}</div>
              </div>
              <span class="badge ${i.status === 'accepted' ? 'badge-emerald' : i.status === 'declined' ? 'badge-danger' : 'badge-gold'}">${UG.esc(i.status.toUpperCase())}</span>
            </div>
          `).join('') : `<p style="color:var(--text-muted);">No invitations sent yet.</p>`}
        </div>
      `;
      modal.classList.remove('hidden');
      document.getElementById('adm-close-modal').onclick = () => modal.classList.add('hidden');
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  async function loadAnnouncements() {
    try {
      const res = await UG.apiGet('api/announcements.php?action=list');
      const wrap = document.getElementById('adm-announcements-list');
      if (!res.announcements.length) {
        wrap.innerHTML = `<p style="color:var(--text-muted);text-align:center;padding:18px;">No announcements published yet.</p>`;
        return;
      }
      wrap.innerHTML = res.announcements.map((a) => `
        <div class="glass-card" style="padding:14px 16px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:5px;">
              <strong>${UG.esc(a.title)}</strong>
              <span class="badge ${a.priority === 'urgent' ? 'badge-danger' : a.priority === 'important' ? 'badge-gold' : 'badge-emerald'}">${UG.esc(a.priority.toUpperCase())}</span>
            </div>
            <p style="font-size:0.86rem;color:var(--text-secondary);line-height:1.5;">${UG.esc(a.content)}</p>
            <div style="font-size:0.74rem;color:var(--text-muted);margin-top:6px;">${UG.formatDateTime(a.created_at)}</div>
          </div>
          <button class="btn btn-sm btn-danger" data-del-ann="${a.id}">Delete</button>
        </div>
      `).join('');

      wrap.querySelectorAll('[data-del-ann]').forEach((b) => {
        b.onclick = async () => {
          await UG.apiPost('api/announcements.php?action=delete', { id: Number(b.dataset.delAnn) });
          UG.toast('Announcement removed.', 'info');
          loadAnnouncements();
        };
      });
    } catch (_) {}
  }

  function stopTimers() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (threadTimer) { clearInterval(threadTimer); threadTimer = null; }
  }
})();
