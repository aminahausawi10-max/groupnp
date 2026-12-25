/* Inuwa Membership Group Zoom-Style Real-Time WebRTC Group Video Meeting Engine */
window.UnityMeeting = (() => {
  let activeMeeting = null;
  let currentUser = null;
  let isHost = false;
  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  let localStream = null;
  let screenStream = null;
  let isMuted = false;
  let isForceMuted = false;
  let isVideoOff = false;
  let isScreenSharing = false;
  let facingMode = 'user';
  let peers = new Map(); // remoteUserId -> { pc, stream, makingOffer }
  let participantsMap = new Map();
  let syncTimer = null;
  let durationTimer = null;
  let startedTs = 0;
  let lastChatId = 0;
  let chatMessages = [];
  let activeSideTab = null; // null | 'participants' | 'chat'
  let unreadChatCount = 0;
  let onLeaveCallback = null;

  function getRoot() {
    let root = document.getElementById('webrtc-room-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'webrtc-room-root';
      document.body.appendChild(root);
    }
    return root;
  }

  async function acquireLocalMedia() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      UG.toast('Camera/microphone API requires HTTPS or localhost. Joining in viewer mode.', 'info', 4500);
      isVideoOff = true;
      isMuted = true;
      return null;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      return stream;
    } catch (_) {
      // Fallback: audio-only if no webcam is attached
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        isVideoOff = true;
        UG.toast('No camera detected — joined with microphone audio.', 'info');
        return audioOnly;
      } catch (__) {
        // Fallback: receive-only mode so user can still watch & chat
        isVideoOff = true;
        isMuted = true;
        UG.toast('Camera & microphone unavailable — joined in listen/view mode.', 'info', 4500);
        return null;
      }
    }
  }

  async function join(meetingId, user, options = {}) {
    if (activeMeeting) {
      await leave(false);
    }
    currentUser = user;
    onLeaveCallback = options.onLeave || null;
    UG.stopRingtone();

    try {
      const data = await UG.apiPost('api/meetings.php?action=join', { meeting_id: meetingId });
      activeMeeting = data.meeting;
      isHost = Boolean(data.is_host);
      iceServers = data.ice_servers || iceServers;
      isMuted = Boolean(data.initial_muted);
      isForceMuted = false;
      isVideoOff = false;
      isScreenSharing = false;
      chatMessages = data.chat || [];
      lastChatId = chatMessages.length ? Number(chatMessages[chatMessages.length - 1].id) : 0;
      unreadChatCount = 0;
      activeSideTab = null;
      startedTs = Date.now();

      localStream = await acquireLocalMedia();
      if (localStream) {
        localStream.getAudioTracks().forEach((t) => { t.enabled = !isMuted; });
        localStream.getVideoTracks().forEach((t) => { t.enabled = !isVideoOff; });
      }

      await pushLocalState();
      renderRoomShell();
      syncParticipants(data.participants || []);
      startSyncLoop();

      window.addEventListener('beforeunload', handleUnloadLeave);
      UG.toast(`Joined "${activeMeeting.title}"`, 'success');
    } catch (err) {
      UG.toast(err.message || 'Could not join meeting.', 'error');
      throw err;
    }
  }

  function handleUnloadLeave() {
    if (activeMeeting && navigator.sendBeacon) {
      const blob = new Blob([JSON.stringify({ meeting_id: activeMeeting.id })], { type: 'application/json' });
      navigator.sendBeacon('api/meetings.php?action=leave', blob);
    }
  }

  async function pushLocalState() {
    if (!activeMeeting) return;
    try {
      await UG.apiPost('api/meetings.php?action=state', {
        meeting_id: activeMeeting.id,
        is_muted: isMuted ? 1 : 0,
        is_video_off: isVideoOff ? 1 : 0,
        is_screen_sharing: isScreenSharing ? 1 : 0,
      });
    } catch (_) {}
  }

  function getActiveVideoTrack() {
    if (isScreenSharing && screenStream) {
      return screenStream.getVideoTracks()[0] || null;
    }
    return localStream ? (localStream.getVideoTracks()[0] || null) : null;
  }

  function createPeerConnection(remoteUserId) {
    const uid = Number(remoteUserId);
    if (peers.has(uid)) {
      return peers.get(uid);
    }

    const pc = new RTCPeerConnection({ iceServers });
    const remoteStream = new MediaStream();
    const peerObj = { pc, stream: remoteStream, makingOffer: false };
    peers.set(uid, peerObj);

    // Attach current local audio & video (or screen) tracks
    if (localStream) {
      localStream.getAudioTracks().forEach((track) => pc.addTrack(track, localStream));
    }
    const videoTrack = getActiveVideoTrack();
    if (videoTrack) {
      const srcStream = isScreenSharing && screenStream ? screenStream : localStream;
      pc.addTrack(videoTrack, srcStream);
    }

    // Ensure receive capability even if local device has no camera/mic
    if (!localStream || localStream.getAudioTracks().length === 0) {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }
    if (!videoTrack) {
      pc.addTransceiver('video', { direction: 'recvonly' });
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && activeMeeting) {
        UG.apiPost('api/meetings.php?action=signal', {
          meeting_id: activeMeeting.id,
          to_user_id: uid,
          signal_type: 'ice',
          payload: ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate,
        }).catch(() => {});
      }
    };

    pc.ontrack = (ev) => {
      const incoming = ev.streams && ev.streams[0] ? ev.streams[0] : null;
      if (incoming) {
        peerObj.stream = incoming;
      } else if (ev.track) {
        peerObj.stream.addTrack(ev.track);
      }
      attachRemoteStreamToTile(uid, peerObj.stream);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        pc.restartIce?.();
      }
    };

    return peerObj;
  }

  async function initiateOfferTo(remoteUserId) {
    const uid = Number(remoteUserId);
    const peerObj = createPeerConnection(uid);
    try {
      peerObj.makingOffer = true;
      const offer = await peerObj.pc.createOffer();
      await peerObj.pc.setLocalDescription(offer);
      await UG.apiPost('api/meetings.php?action=signal', {
        meeting_id: activeMeeting.id,
        to_user_id: uid,
        signal_type: 'offer',
        payload: peerObj.pc.localDescription,
      });
    } catch (_) {
    } finally {
      peerObj.makingOffer = false;
    }
  }

  async function handleIncomingSignal(sig) {
    const fromId = Number(sig.from_user_id);
    const type = sig.signal_type;
    const payload = sig.payload;

    if (type === 'control') {
      handleControlCommand(payload);
      return;
    }

    const peerObj = createPeerConnection(fromId);
    const pc = peerObj.pc;

    try {
      if (type === 'offer') {
        if (pc.signalingState !== 'stable') {
          await Promise.all([
            pc.setLocalDescription({ type: 'rollback' }),
            pc.setRemoteDescription(new RTCSessionDescription(payload)),
          ]);
        } else {
          await pc.setRemoteDescription(new RTCSessionDescription(payload));
        }
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await UG.apiPost('api/meetings.php?action=signal', {
          meeting_id: activeMeeting.id,
          to_user_id: fromId,
          signal_type: 'answer',
          payload: pc.localDescription,
        });
      } else if (type === 'answer') {
        if (pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(payload));
        }
      } else if (type === 'ice') {
        if (payload && pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(payload));
        }
      }
    } catch (_) {}
  }

  function handleControlCommand(cmdObj) {
    const cmd = cmdObj?.cmd;
    if (cmd === 'force_mute') {
      isForceMuted = true;
      isMuted = true;
      if (localStream) localStream.getAudioTracks().forEach((t) => { t.enabled = false; });
      updateControlButtons();
      UG.toast('The Host muted your microphone.', 'info', 4200);
    } else if (cmd === 'allow_unmute') {
      isForceMuted = false;
      updateControlButtons();
      UG.toast('The Host allowed you to unmute your microphone.', 'success');
    } else if (cmd === 'disable_screen_share') {
      if (isScreenSharing) stopScreenShare();
      if (activeMeeting) activeMeeting.allow_screen_share = 0;
      updateControlButtons();
      UG.toast('The Host restricted screen sharing to host only.', 'info');
    } else if (cmd === 'kicked') {
      UG.toast('You have been removed from this meeting by the Host.', 'error', 5000);
      leave(false);
    } else if (cmd === 'meeting_ended') {
      UG.toast('The Host has ended the meeting.', 'info', 4500);
      leave(false);
    }
  }

  function closePeer(remoteUserId) {
    const uid = Number(remoteUserId);
    const peerObj = peers.get(uid);
    if (peerObj) {
      try { peerObj.pc.close(); } catch (_) {}
      peers.delete(uid);
    }
  }

  function syncParticipants(list) {
    const activeIds = new Set();
    const myId = Number(currentUser.id);

    list.forEach((p) => {
      const uid = Number(p.user_id);
      activeIds.add(uid);
      const isNew = !participantsMap.has(uid);
      participantsMap.set(uid, p);

      if (uid !== myId && isNew) {
        createPeerConnection(uid);
        // Deterministic offerer rule prevents WebRTC glare
        if (myId < uid) {
          initiateOfferTo(uid);
        }
      }
    });

    // Clean up departed peers
    for (const uid of Array.from(participantsMap.keys())) {
      if (!activeIds.has(uid)) {
        participantsMap.delete(uid);
        closePeer(uid);
      }
    }

    renderVideoGrid();
    renderSidePanel();
    const countBadge = document.getElementById('ug-meeting-count');
    if (countBadge) countBadge.textContent = `${participantsMap.size} in room`;
  }

  function startSyncLoop() {
    stopSyncLoop();
    const poll = async () => {
      if (!activeMeeting) return;
      try {
        const res = await UG.apiGet(`api/meetings.php?action=sync&meeting_id=${activeMeeting.id}&after_chat_id=${lastChatId}`);
        if (!activeMeeting) return;

        activeMeeting = { ...activeMeeting, ...res.meeting };

        if (res.meeting.status === 'ended') {
          UG.toast('This live meeting has ended.', 'info');
          leave(false);
          return;
        }
        if (res.self && Number(res.self.is_kicked) === 1 && !isHost) {
          UG.toast('You were removed from this meeting by the Host.', 'error');
          leave(false);
          return;
        }
        if (res.self && !isHost) {
          const fm = Number(res.self.force_muted) === 1;
          if (fm && !isForceMuted) {
            isForceMuted = true;
            isMuted = true;
            if (localStream) localStream.getAudioTracks().forEach((t) => { t.enabled = false; });
          } else if (!fm && isForceMuted) {
            isForceMuted = false;
          }
        }

        syncParticipants(res.participants || []);

        if (Array.isArray(res.signals)) {
          for (const sig of res.signals) {
            await handleIncomingSignal(sig);
          }
        }

        if (Array.isArray(res.chat) && res.chat.length > 0) {
          res.chat.forEach((m) => {
            chatMessages.push(m);
            lastChatId = Math.max(lastChatId, Number(m.id));
            if (activeSideTab !== 'chat' && Number(m.user_id) !== Number(currentUser.id)) {
              unreadChatCount++;
            }
          });
          if (activeSideTab === 'chat') {
            renderSidePanel();
          }
          updateControlButtons();
        }

        updateControlButtons();
      } catch (_) {}
    };

    syncTimer = setInterval(poll, 1200);
    durationTimer = setInterval(() => {
      const el = document.getElementById('ug-meeting-timer');
      if (!el) return;
      const secs = Math.floor((Date.now() - startedTs) / 1000);
      const mm = String(Math.floor(secs / 60)).padStart(2, '0');
      const ss = String(secs % 60).padStart(2, '0');
      el.textContent = `${mm}:${ss}`;
    }, 1000);
  }

  function stopSyncLoop() {
    if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
    if (durationTimer) { clearInterval(durationTimer); durationTimer = null; }
  }

  async function toggleMic() {
    if (isForceMuted && !isHost) {
      UG.toast('You were muted by the Host. Wait for host permission to unmute.', 'error');
      return;
    }
    if (!localStream || localStream.getAudioTracks().length === 0) {
      UG.toast('No microphone available on this device.', 'error');
      return;
    }
    isMuted = !isMuted;
    localStream.getAudioTracks().forEach((t) => { t.enabled = !isMuted; });
    updateControlButtons();
    await pushLocalState();
  }

  async function toggleCamera() {
    if (!localStream || localStream.getVideoTracks().length === 0) {
      UG.toast('No camera available on this device.', 'error');
      return;
    }
    isVideoOff = !isVideoOff;
    localStream.getVideoTracks().forEach((t) => { t.enabled = !isVideoOff; });
    updateControlButtons();
    renderVideoGrid();
    await pushLocalState();
  }

  async function flipCamera() {
    if (!localStream || !navigator.mediaDevices?.getUserMedia) return;
    facingMode = facingMode === 'user' ? 'environment' : 'user';
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: false });
      const newTrack = fresh.getVideoTracks()[0];
      const oldTrack = localStream.getVideoTracks()[0];
      if (oldTrack) {
        oldTrack.stop();
        localStream.removeTrack(oldTrack);
      }
      localStream.addTrack(newTrack);
      newTrack.enabled = !isVideoOff;
      if (!isScreenSharing) {
        await replaceVideoTrackOnPeers(newTrack);
      }
      renderVideoGrid();
      UG.toast(`Switched to ${facingMode === 'user' ? 'front' : 'back'} camera.`, 'info');
    } catch (_) {
      UG.toast('Could not switch camera on this device.', 'error');
    }
  }

  async function replaceVideoTrackOnPeers(newTrack) {
    for (const [remoteUid, peerObj] of peers.entries()) {
      const pc = peerObj.pc;
      const sender = pc.getSenders().find((s) => s.track && s.track.kind === 'video') ||
                     pc.getSenders().find((s) => !s.track && s.dtmf === null);
      if (sender && typeof sender.replaceTrack === 'function') {
        try {
          await sender.replaceTrack(newTrack);
        } catch (_) {}
      } else if (newTrack) {
        try {
          pc.addTrack(newTrack, isScreenSharing && screenStream ? screenStream : localStream);
          await initiateOfferTo(remoteUid);
        } catch (_) {}
      }
    }
  }

  async function toggleScreenShare() {
    if (isScreenSharing) {
      await stopScreenShare();
      return;
    }
    if (!isHost && Number(activeMeeting?.allow_screen_share) === 0) {
      UG.toast('Screen sharing is currently restricted to the Host.', 'error');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      UG.toast('Screen sharing is not supported by this browser.', 'error');
      return;
    }
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const screenTrack = screenStream.getVideoTracks()[0];
      isScreenSharing = true;
      screenTrack.onended = () => stopScreenShare();
      await replaceVideoTrackOnPeers(screenTrack);
      updateControlButtons();
      renderVideoGrid();
      await pushLocalState();
      UG.toast('You are now sharing your screen.', 'success');
    } catch (_) {
      UG.toast('Screen share cancelled.', 'info');
    }
  }

  async function stopScreenShare() {
    if (screenStream) {
      screenStream.getTracks().forEach((t) => t.stop());
      screenStream = null;
    }
    isScreenSharing = false;
    const camTrack = localStream ? (localStream.getVideoTracks()[0] || null) : null;
    await replaceVideoTrackOnPeers(camTrack);
    updateControlButtons();
    renderVideoGrid();
    await pushLocalState();
  }

  async function sendHostAction(subaction, extra = {}) {
    if (!isHost || !activeMeeting) return;
    try {
      const res = await UG.apiPost('api/meetings.php?action=host_action', {
        meeting_id: activeMeeting.id,
        subaction,
        ...extra,
      });
      if (res.message) UG.toast(res.message, 'success');
      if (subaction === 'end_meeting') {
        await leave(false);
      } else if (subaction === 'toggle_screen_share') {
        activeMeeting.allow_screen_share = res.allow_screen_share ? 1 : 0;
        renderSidePanel();
        updateControlButtons();
      }
    } catch (err) {
      UG.toast(err.message, 'error');
    }
  }

  async function leave(notifyServer = true) {
    stopSyncLoop();
    window.removeEventListener('beforeunload', handleUnloadLeave);

    const mid = activeMeeting?.id;
    activeMeeting = null;

    if (notifyServer && mid) {
      UG.apiPost('api/meetings.php?action=leave', { meeting_id: mid }).catch(() => {});
    }

    for (const uid of Array.from(peers.keys())) {
      closePeer(uid);
    }
    participantsMap.clear();

    if (screenStream) {
      screenStream.getTracks().forEach((t) => t.stop());
      screenStream = null;
    }
    if (localStream) {
      localStream.getTracks().forEach((t) => t.stop());
      localStream = null;
    }

    const root = getRoot();
    root.innerHTML = '';
    if (typeof onLeaveCallback === 'function') {
      const cb = onLeaveCallback;
      onLeaveCallback = null;
      cb();
    }
  }

  function renderRoomShell() {
    const root = getRoot();
    root.innerHTML = `
      <div class="meeting-overlay">
        <div class="meeting-topbar">
          <div style="display:flex;align-items:center;gap:12px;">
            <span class="badge badge-danger"><span class="live-dot"></span> LIVE</span>
            <div>
              <div style="font-weight:800;font-size:0.98rem;">${UG.esc(activeMeeting.title)}</div>
              <div style="font-size:0.74rem;color:var(--text-muted);">
                Room: <strong style="color:var(--gold-light);">${UG.esc(activeMeeting.room_code)}</strong>
                • <span id="ug-meeting-timer">00:00</span>
                • <span id="ug-meeting-count">1 in room</span>
              </div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            ${isHost ? `<button class="btn btn-sm btn-gold" id="ug-host-invite-btn">📢 Call All Members</button>` : ''}
            ${isHost ? `<button class="btn btn-sm btn-danger" id="ug-host-end-btn">End For All</button>` : ''}
          </div>
        </div>

        <div class="meeting-stage-wrap">
          <div class="video-grid" id="ug-video-grid"></div>
          <aside class="meeting-sidepanel hidden" id="ug-meeting-sidepanel"></aside>
        </div>

        <div class="meeting-controls">
          <button class="ctrl-btn" id="ug-ctrl-mic">🎤<span>Mute</span></button>
          <button class="ctrl-btn" id="ug-ctrl-cam">📹<span>Stop Video</span></button>
          <button class="ctrl-btn" id="ug-ctrl-flip">🔄<span>Flip</span></button>
          <button class="ctrl-btn" id="ug-ctrl-screen">🖥️<span>Share Screen</span></button>
          <button class="ctrl-btn" id="ug-ctrl-participants">👥<span>Participants</span></button>
          <button class="ctrl-btn" id="ug-ctrl-chat">💬<span>Chat</span></button>
          <button class="ctrl-btn leave" id="ug-ctrl-leave">📞<span>Leave</span></button>
        </div>
      </div>
    `;

    root.querySelector('#ug-ctrl-mic').onclick = toggleMic;
    root.querySelector('#ug-ctrl-cam').onclick = toggleCamera;
    root.querySelector('#ug-ctrl-flip').onclick = flipCamera;
    root.querySelector('#ug-ctrl-screen').onclick = toggleScreenShare;
    root.querySelector('#ug-ctrl-participants').onclick = () => toggleSideTab('participants');
    root.querySelector('#ug-ctrl-chat').onclick = () => toggleSideTab('chat');
    root.querySelector('#ug-ctrl-leave').onclick = () => leave(true);

    if (isHost) {
      root.querySelector('#ug-host-end-btn').onclick = () => {
        if (confirm('End this live meeting for all Inuwa Membership Group participants?')) {
          sendHostAction('end_meeting');
        }
      };
      root.querySelector('#ug-host-invite-btn').onclick = async () => {
        try {
          const res = await UG.apiPost('api/meetings.php?action=invite_all', { meeting_id: activeMeeting.id });
          UG.toast(res.message, 'success');
        } catch (err) {
          UG.toast(err.message, 'error');
        }
      };
    }

    updateControlButtons();
  }

  function updateControlButtons() {
    const micBtn = document.getElementById('ug-ctrl-mic');
    const camBtn = document.getElementById('ug-ctrl-cam');
    const scrBtn = document.getElementById('ug-ctrl-screen');
    const partBtn = document.getElementById('ug-ctrl-participants');
    const chatBtn = document.getElementById('ug-ctrl-chat');

    if (micBtn) {
      micBtn.classList.toggle('off', isMuted || isForceMuted);
      micBtn.innerHTML = isMuted ? `🔇<span>${isForceMuted ? 'Host Muted' : 'Unmute'}</span>` : `🎤<span>Mute</span>`;
    }
    if (camBtn) {
      camBtn.classList.toggle('off', isVideoOff);
      camBtn.innerHTML = isVideoOff ? `📷<span>Start Video</span>` : `📹<span>Stop Video</span>`;
    }
    if (scrBtn) {
      scrBtn.classList.toggle('active-accent', isScreenSharing);
      const locked = !isHost && Number(activeMeeting?.allow_screen_share) === 0;
      scrBtn.innerHTML = isScreenSharing
        ? `🛑<span>Stop Share</span>`
        : (locked ? `🔒<span>Share Locked</span>` : `🖥️<span>Share Screen</span>`);
    }
    if (partBtn) {
      partBtn.classList.toggle('active-accent', activeSideTab === 'participants');
      partBtn.innerHTML = `👥<span>People (${participantsMap.size})</span>`;
    }
    if (chatBtn) {
      chatBtn.classList.toggle('active-accent', activeSideTab === 'chat');
      chatBtn.innerHTML = unreadChatCount > 0
        ? `💬<span>Chat (${unreadChatCount})</span>`
        : `💬<span>Chat</span>`;
    }
  }

  function attachRemoteStreamToTile(uid, stream) {
    const videoEl = document.getElementById(`ug-remote-video-${uid}`);
    if (videoEl && videoEl.srcObject !== stream) {
      videoEl.srcObject = stream;
      videoEl.play().catch(() => {});
    }
  }

  function renderVideoGrid() {
    const grid = document.getElementById('ug-video-grid');
    if (!grid || !currentUser) return;

    const myId = Number(currentUser.id);
    const ordered = Array.from(participantsMap.values());
    if (!ordered.some((p) => Number(p.user_id) === myId)) {
      ordered.unshift({
        user_id: myId,
        full_name: currentUser.full_name,
        member_id: currentUser.member_id,
        photo_path: currentUser.photo_url,
        is_host: isHost ? 1 : 0,
        is_muted: isMuted ? 1 : 0,
        is_video_off: isVideoOff ? 1 : 0,
        is_screen_sharing: isScreenSharing ? 1 : 0,
      });
    }

    grid.innerHTML = ordered.map((p) => {
      const uid = Number(p.user_id);
      const isLocal = uid === myId;
      const muted = isLocal ? isMuted : Number(p.is_muted) === 1;
      const vidOff = isLocal ? (isVideoOff && !isScreenSharing) : (Number(p.is_video_off) === 1 && Number(p.is_screen_sharing) !== 1);
      const sharing = isLocal ? isScreenSharing : Number(p.is_screen_sharing) === 1;
      const hostTile = Number(p.is_host) === 1;

      return `
        <div class="video-tile ${isLocal ? 'local-video' : ''} ${hostTile ? 'host-tile' : ''} ${sharing ? 'screen-tile' : ''}" data-uid="${uid}">
          <video id="${isLocal ? 'ug-local-video' : `ug-remote-video-${uid}`}"
                 class="${isLocal && !sharing ? 'mirrored' : ''} ${vidOff ? 'hidden' : ''}"
                 autoplay playsinline ${isLocal ? 'muted' : ''}></video>
          <div class="video-avatar-fallback ${vidOff ? '' : 'hidden'}">
            ${UG.avatarHtml(p.photo_path, p.full_name, 'avatar-xl')}
            <div style="font-weight:700;">${UG.esc(p.full_name)}</div>
            <div style="font-size:0.76rem;color:var(--text-muted);">${UG.esc(p.member_id)}</div>
          </div>
          <div class="video-status-icons">
            ${hostTile ? `<span class="badge badge-gold">HOST</span>` : ''}
            ${sharing ? `<span class="badge badge-emerald">🖥️ Sharing Screen</span>` : ''}
            ${muted ? `<span class="badge badge-danger">🔇 Muted</span>` : ''}
          </div>
          <div class="video-label">
            <span>${UG.esc(p.full_name)}${isLocal ? ' (You)' : ''}</span>
            <span style="color:var(--gold-light);font-size:0.72rem;">${UG.esc(p.member_id)}</span>
          </div>
        </div>
      `;
    }).join('');

    // Bind local video stream
    const localVideoEl = document.getElementById('ug-local-video');
    if (localVideoEl) {
      const src = isScreenSharing && screenStream ? screenStream : localStream;
      if (src) {
        localVideoEl.srcObject = src;
        localVideoEl.play().catch(() => {});
      }
    }

    // Re-bind active remote streams
    peers.forEach((peerObj, uid) => {
      if (peerObj.stream) {
        attachRemoteStreamToTile(uid, peerObj.stream);
      }
    });
  }

  function toggleSideTab(tab) {
    activeSideTab = (activeSideTab === tab) ? null : tab;
    if (activeSideTab === 'chat') unreadChatCount = 0;
    const panel = document.getElementById('ug-meeting-sidepanel');
    if (panel) panel.classList.toggle('hidden', !activeSideTab);
    renderSidePanel();
    updateControlButtons();
  }

  function renderSidePanel() {
    const panel = document.getElementById('ug-meeting-sidepanel');
    if (!panel || !activeSideTab) return;

    if (activeSideTab === 'participants') {
      const list = Array.from(participantsMap.values());
      const allowScr = Number(activeMeeting?.allow_screen_share) === 1;
      panel.innerHTML = `
        <div class="chat-header">
          <strong>Participants (${list.length})</strong>
          <button class="btn btn-sm btn-glass" id="ug-side-close">✕</button>
        </div>
        ${isHost ? `
          <div style="padding:12px;border-bottom:1px solid var(--glass-border);display:flex;flex-wrap:wrap;gap:8px;">
            <button class="btn btn-sm btn-danger" id="ug-host-mute-all">🔇 Mute All</button>
            <button class="btn btn-sm btn-glass" id="ug-host-toggle-screen">
              ${allowScr ? '🔓 Screen Share: Allowed' : '🔒 Screen Share: Host Only'}
            </button>
          </div>
        ` : ''}
        <div style="flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;">
          ${list.map((p) => {
            const uid = Number(p.user_id);
            const isMe = uid === Number(currentUser.id);
            const pHost = Number(p.is_host) === 1;
            const pMuted = Number(p.is_muted) === 1;
            const pForced = Number(p.force_muted) === 1;
            return `
              <div class="glass-card" style="padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
                <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                  ${UG.avatarHtml(p.photo_path, p.full_name)}
                  <div style="min-width:0;">
                    <div style="font-weight:700;font-size:0.85rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                      ${UG.esc(p.full_name)} ${isMe ? '(You)' : ''}
                    </div>
                    <div style="font-size:0.72rem;color:var(--gold-light);">${UG.esc(p.member_id)} ${pHost ? '• Host' : ''}</div>
                  </div>
                </div>
                <div style="display:flex;align-items:center;gap:5px;">
                  <span>${pMuted ? '🔇' : '🎤'}</span>
                  ${isHost && !isMe && !pHost ? `
                    <button class="btn btn-sm btn-glass" data-host-mute="${uid}" data-forced="${pForced ? '1' : '0'}" title="${pForced ? 'Allow Unmute' : 'Mute Participant'}">
                      ${pForced ? 'Unmute' : 'Mute'}
                    </button>
                    <button class="btn btn-sm btn-danger" data-host-kick="${uid}" title="Remove Participant">Kick</button>
                  ` : ''}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;

      panel.querySelector('#ug-side-close').onclick = () => toggleSideTab(activeSideTab);
      if (isHost) {
        panel.querySelector('#ug-host-mute-all').onclick = () => sendHostAction('mute_all');
        panel.querySelector('#ug-host-toggle-screen').onclick = () => sendHostAction('toggle_screen_share', { allow: !allowScr });
        panel.querySelectorAll('[data-host-mute]').forEach((b) => {
          b.onclick = () => {
            const tid = Number(b.dataset.hostMute);
            const forced = b.dataset.forced === '1';
            sendHostAction(forced ? 'unmute_user' : 'mute_user', { target_user_id: tid });
          };
        });
        panel.querySelectorAll('[data-host-kick]').forEach((b) => {
          b.onclick = () => {
            const tid = Number(b.dataset.hostKick);
            if (confirm('Remove this participant from the live meeting?')) {
              sendHostAction('kick_user', { target_user_id: tid });
            }
          };
        });
      }
      return;
    }

    if (activeSideTab === 'chat') {
      panel.innerHTML = `
        <div class="chat-header">
          <strong>Meeting Chat</strong>
          <button class="btn btn-sm btn-glass" id="ug-side-close">✕</button>
        </div>
        <div id="ug-mchat-list" style="flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;">
          ${chatMessages.length === 0 ? `<div style="text-align:center;color:var(--text-muted);font-size:0.84rem;margin-top:24px;">No messages yet. Say hello to the group!</div>` :
            chatMessages.map((m) => {
              const mine = Number(m.user_id) === Number(currentUser.id);
              return `
                <div class="msg-bubble ${mine ? 'outgoing' : 'incoming'}" style="max-width:92%;padding:9px 12px;">
                  <div class="msg-sender">${UG.esc(m.full_name)} (${UG.esc(m.member_id)})</div>
                  <div>${UG.esc(m.message)}</div>
                  <div class="msg-time">${UG.formatDateTime(m.created_at)}</div>
                </div>
              `;
            }).join('')}
        </div>
        <form id="ug-mchat-form" style="padding:10px;border-top:1px solid var(--glass-border);display:flex;gap:8px;">
          <input type="text" class="input" id="ug-mchat-input" placeholder="Message everyone…" required style="padding:10px 12px;">
          <button type="submit" class="btn btn-gold btn-sm">Send</button>
        </form>
      `;

      panel.querySelector('#ug-side-close').onclick = () => toggleSideTab(activeSideTab);
      const listEl = panel.querySelector('#ug-mchat-list');
      listEl.scrollTop = listEl.scrollHeight;
      panel.querySelector('#ug-mchat-form').onsubmit = async (e) => {
        e.preventDefault();
        const inp = panel.querySelector('#ug-mchat-input');
        const text = inp.value.trim();
        if (!text || !activeMeeting) return;
        inp.value = '';
        try {
          const res = await UG.apiPost('api/meetings.php?action=chat', {
            meeting_id: activeMeeting.id,
            message: text,
          });
          if (res.chat_message) {
            chatMessages.push(res.chat_message);
            lastChatId = Math.max(lastChatId, Number(res.chat_message.id));
            renderSidePanel();
          }
        } catch (err) {
          UG.toast(err.message, 'error');
        }
      };
    }
  }

  return {
    join,
    leave,
    isActive: () => Boolean(activeMeeting),
  };
})();
