import { SyncEngine } from './sync-engine.js';
import { AudioEngine, DEMO_TRACKS } from './audio-engine.js';
import { SyncTransport } from './transport.js';

const $ = (id) => document.getElementById(id);

const DEFAULT_CLOUD_WS_URL = 'wss://shareme-sync.leavesgeek.workers.dev/ws';
const queryWsUrl = new URLSearchParams(location.search).get('ws') || '';
const remoteWsUrl = queryWsUrl || DEFAULT_CLOUD_WS_URL || localStorage.getItem('shareme_ws_url') || '';
if (queryWsUrl && /^wss?:\/\//i.test(queryWsUrl)) {
  localStorage.setItem('shareme_ws_url', queryWsUrl);
}

const state = {
  mode: 'lan',
  pin: '',
  roomPin: null,
  role: 'client',
  selfId: null,
  peers: [],
  tracks: [...DEMO_TRACKS],
  currentTrack: DEMO_TRACKS[0],
  anchor: null,
  ntpTimer: null,
  ntpBurstTimers: [],
  healthTimer: null,
  uiTimer: null,
  consecutiveLargeDrift: 0,
  pingSeq: 0,
  isSeeking: false,
};

const syncEngine = new SyncEngine();
const audioEngine = new AudioEngine();
const transport = new SyncTransport(handleTransportMessage);

// Restore per-device DAC/Bluetooth hardware latency compensation
const savedLatency = Number(localStorage.getItem('shareme_latency_ms') || '0');
if (Number.isFinite(savedLatency)) {
  audioEngine.setLatencyOffset(savedLatency);
}

const deviceName = `Web-${navigator.platform?.slice(0, 6) || 'Device'}-${Math.floor(Math.random() * 90 + 10)}`;

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function updatePinUI() {
  const slots = $('pinDisplay').querySelectorAll('.pin-slot');
  slots.forEach((slot, i) => {
    slot.textContent = state.pin[i] || '';
  });
}

function setMode(mode) {
  state.mode = mode;
  $('modeLanBtn').classList.toggle('active', mode === 'lan');
  $('modeBrowserBtn').classList.toggle('active', mode === 'browser');
  $('modeHint').textContent =
    mode === 'lan'
      ? remoteWsUrl
        ? `已连接云端信令服务（硬件时钟锁相）：${remoteWsUrl}`
        : '同 Wi-Fi / 热点设备输入相同口令自动配对，先加入者自动成为 Host'
      : '纯前端零后端模式：在同一浏览器打开两个标签页，输入相同 4 位口令即可体验同步';
}

function renderPeers() {
  $('peerCount').textContent = String(state.peers.length || 1);
  const ul = $('peerList');
  ul.innerHTML = '';
  for (const peer of state.peers) {
    const li = document.createElement('li');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = peer.name + (peer.id === state.selfId ? ' (本机)' : '');
    const roleSpan = document.createElement('strong');
    roleSpan.textContent = peer.role === 'host' ? 'Host' : 'Client';
    roleSpan.style.color = peer.role === 'host' ? 'var(--ok)' : 'var(--accent)';
    li.append(nameSpan, roleSpan);
    ul.appendChild(li);
  }
  const badge = $('roleBadge');
  badge.textContent = state.role === 'host' ? 'Host (主控)' : 'Client (跟随)';
  badge.className = `role-chip ${state.role}`;
  $('becomeHostBtn').classList.toggle('hidden', state.role === 'host');
}

function renderPlaylist() {
  const ul = $('playlist');
  ul.innerHTML = '';
  for (const track of state.tracks) {
    const li = document.createElement('li');
    li.classList.toggle('active', state.currentTrack?.id === track.id);
    const meta = document.createElement('div');
    meta.className = 'meta';
    const title = document.createElement('strong');
    title.textContent = track.title;
    const artist = document.createElement('span');
    artist.textContent = track.artist || '本地音频';
    meta.append(title, artist);
    const dur = document.createElement('span');
    dur.textContent = track.duration ? formatTime(track.duration) : '音频';
    li.append(meta, dur);
    li.addEventListener('click', () => selectTrack(track));
    ul.appendChild(li);
  }
}

function updateNowPlayingUI() {
  if (state.currentTrack) {
    $('trackTitle').textContent = state.currentTrack.title;
    $('trackArtist').textContent = state.currentTrack.artist || 'ShareMe 同步曲目';
  }
  const playing = Boolean(state.anchor?.isPlaying);
  $('playPauseBtn').textContent = playing ? '⏸' : '▶';
  $('vinylDisc').classList.toggle('playing', playing);
}

/**
 * Host publishes a future-scheduled playback anchor.
 * Both Host and Client lock onto the exact same server timestamp using
 * AudioBufferSourceNode.start(when, offset).
 */
function publishHostState(isPlaying, trackPosSec = null) {
  if (state.role !== 'host' || !state.currentTrack) return;
  const pos = trackPosSec !== null ? trackPosSec : audioEngine.getCurrentTime();
  const leadMs = isPlaying
    ? Math.max(400, Math.min(800, Math.round((syncEngine.bestRttMs || 120) * 3)))
    : 0;
  const anchor = {
    track: state.currentTrack,
    isPlaying,
    anchorServerTime: syncEngine.toServerNow(performance.now()) + leadMs,
    anchorTrackPos: pos,
    leadMs,
    playlist: state.tracks.map(({ id, title, artist, duration, url }) => ({
      id,
      title,
      artist,
      duration,
      url,
    })),
  };

  state.anchor = anchor;
  state.consecutiveLargeDrift = 0;
  window.__sharemeLastState = anchor;

  if (!isPlaying) {
    audioEngine.pauseAt(pos);
  } else if (!(state.mode === 'lan' && remoteWsUrl)) {
    // In local LAN / BroadcastChannel mode, messages aren't echoed back to sender
    audioEngine.scheduleAt(anchor.track, anchor.anchorServerTime, anchor.anchorTrackPos, (t) =>
      syncEngine.toServerNow(t)
    );
  }

  transport.send({ type: 'sync_state', state: anchor });
  updateNowPlayingUI();
}

function applyAnchor(anchor) {
  if (!anchor || !anchor.track) return;
  state.anchor = anchor;
  state.consecutiveLargeDrift = 0;
  if (Array.isArray(anchor.playlist) && anchor.playlist.length > 0) {
    state.tracks = anchor.playlist;
  }
  state.currentTrack = anchor.track;

  if (anchor.isPlaying) {
    audioEngine.scheduleAt(anchor.track, anchor.anchorServerTime, anchor.anchorTrackPos || 0, (t) =>
      syncEngine.toServerNow(t)
    );
  } else {
    audioEngine.pauseAt(anchor.anchorTrackPos || 0);
  }
  renderPlaylist();
  updateNowPlayingUI();
}

function selectTrack(track) {
  audioEngine.ensureContext();
  state.currentTrack = track;
  audioEngine.ensureBuffer(track); // start pre-decoding immediately
  if (state.role === 'host') {
    publishHostState(true, 0);
  } else {
    transport.send({ type: 'control', action: 'track', track });
  }
  renderPlaylist();
  updateNowPlayingUI();
}

function togglePlayPause() {
  audioEngine.ensureContext();
  if (!state.currentTrack) {
    state.currentTrack = state.tracks[0];
  }
  const willPlay = !state.anchor?.isPlaying;
  audioEngine.ensureBuffer(state.currentTrack);
  if (state.role === 'host') {
    publishHostState(willPlay);
  } else {
    transport.send({ type: 'control', action: willPlay ? 'play' : 'pause' });
  }
}

function switchTrackByDelta(delta) {
  if (!state.tracks.length) return;
  const idx = state.tracks.findIndex((t) => t.id === state.currentTrack?.id);
  const nextIdx = (Math.max(0, idx) + delta + state.tracks.length) % state.tracks.length;
  selectTrack(state.tracks[nextIdx]);
}

function handleTransportMessage(msg) {
  if (msg.type === 'joined') {
    state.selfId = msg.id;
    state.roomPin = msg.roomPin;
    state.role = msg.role;
    state.peers = msg.peers || [];
    $('roomPinLabel').textContent = msg.roomPin;
    $('pairView').classList.add('hidden');
    $('playerView').classList.remove('hidden');
    renderPeers();
    renderPlaylist();
    // Pre-decode the first demo track immediately on join so Play is instant
    audioEngine.ensureBuffer(state.currentTrack);
    startLoops();
    if (msg.state) {
      // Wait briefly for the first NTP burst sample before locking in playback
      setTimeout(() => applyAnchor(msg.state), 350);
    }
    return;
  }

  if (msg.type === 'room_update') {
    state.peers = msg.peers || [];
    const me = state.peers.find((p) => p.id === state.selfId);
    if (me) state.role = me.role;
    renderPeers();
    return;
  }

  if (msg.type === 'ntp_pong') {
    const t3 = performance.now();
    const res = syncEngine.recordSample(msg.t0, msg.t1, msg.t2, t3);
    $('statRtt').textContent = `${res.bestRttMs.toFixed(1)} ms`;
    // Display human-readable wall-clock difference instead of raw (Unix epoch - performance.now())
    const wallOffset = res.offsetMs - (Date.now() - t3);
    const displayOffset = Math.abs(res.offsetMs) > 1e9 ? wallOffset : res.offsetMs;
    $('statOffset').textContent = `${displayOffset >= 0 ? '+' : ''}${displayOffset.toFixed(1)} ms`;
    return;
  }

  if (msg.type === 'sync_state') {
    if (state.role !== 'host' || (state.mode === 'lan' && remoteWsUrl)) {
      applyAnchor(msg.state);
    }
    return;
  }

  if (msg.type === 'control' && state.role === 'host') {
    if (msg.action === 'play') {
      publishHostState(true);
    } else if (msg.action === 'pause') {
      publishHostState(false);
    } else if (msg.action === 'seek' && Number.isFinite(msg.pos)) {
      publishHostState(Boolean(state.anchor?.isPlaying), msg.pos);
    } else if (msg.action === 'track' && msg.track) {
      selectTrack(msg.track);
    }
    return;
  }

  if (msg.type === 'error') {
    $('pairStatus').textContent = msg.message;
  }
}

function sendNtpPing() {
  if (state.mode === 'lan' || state.role !== 'host') {
    transport.send({ type: 'ntp_ping', id: ++state.pingSeq, t0: performance.now() });
  }
}

function startLoops() {
  stopLoops();

  // Burst 6 fast NTP pings immediately so clockOffsetMs locks in right away
  for (let i = 0; i < 6; i++) {
    state.ntpBurstTimers.push(setTimeout(sendNtpPing, i * 120));
  }
  state.ntpTimer = setInterval(sendNtpPing, 2500);

  // Gentle health check ONLY (1000ms):
  // Hardware AudioContext clocks already stay within ~1-3ms/min!
  // We ONLY reschedule if drift exceeds 150ms for 3 consecutive seconds (e.g. tab slept).
  state.healthTimer = setInterval(() => {
    if (!state.anchor?.isPlaying || !audioEngine.isPlaying || audioEngine.isWaitingForStart) {
      $('statDrift').textContent = '0.0 ms';
      $('statSyncState').textContent = audioEngine.isWaitingForStart ? '预约起播中' : '空闲';
      state.consecutiveLargeDrift = 0;
      return;
    }
    const dur = audioEngine.getDuration();
    const health = syncEngine.evaluateHealth(
      audioEngine.getCurrentTime(),
      state.anchor,
      performance.now(),
      dur
    );
    $('statDrift').textContent = `${health.driftMs.toFixed(1)} ms`;
    if (health.action === 'resync') {
      state.consecutiveLargeDrift++;
      $('statSyncState').textContent = `偏差观察 (${state.consecutiveLargeDrift}/3)`;
      if (state.consecutiveLargeDrift >= 3) {
        state.consecutiveLargeDrift = 0;
        applyAnchor(state.anchor);
        $('statSyncState').textContent = '已重锁相';
      }
    } else {
      state.consecutiveLargeDrift = 0;
      $('statSyncState').textContent = '硬件锁相';
    }
  }, 1000);

  // Smooth UI progress & VU meters
  state.uiTimer = setInterval(() => {
    const cur = audioEngine.getCurrentTime();
    const dur = audioEngine.getDuration() || state.currentTrack?.duration || 0;
    $('currentTime').textContent = formatTime(cur);
    $('totalTime').textContent = formatTime(dur);
    if (!state.isSeeking && dur > 0) {
      $('seekBar').max = String(dur);
      $('seekBar').value = String(cur);
    }
    const levels = audioEngine.getLevels();
    $('vuLeft').style.width = `${Math.round(levels.left * 100)}%`;
    $('vuRight').style.width = `${Math.round(levels.right * 100)}%`;
  }, 80);
}

function stopLoops() {
  clearInterval(state.ntpTimer);
  clearInterval(state.healthTimer);
  clearInterval(state.uiTimer);
  for (const t of state.ntpBurstTimers) clearTimeout(t);
  state.ntpBurstTimers = [];
}

async function joinRoom(pin) {
  audioEngine.ensureContext(); // unlock audio on user gesture
  $('pairStatus').textContent = `正在加入房间 ${pin}...`;
  try {
    await transport.connect(state.mode, pin, deviceName, remoteWsUrl);
  } catch (err) {
    $('pairStatus').textContent = err.message || '连接失败';
    state.pin = '';
    updatePinUI();
  }
}

function handleDialKey(key) {
  if (key === 'clear') {
    state.pin = '';
  } else if (key === 'back') {
    state.pin = state.pin.slice(0, -1);
  } else if (/^\d$/.test(key) && state.pin.length < 4) {
    state.pin += key;
  }
  updatePinUI();
  if (state.pin.length === 4) {
    joinRoom(state.pin);
  }
}

function setStereo(left, right) {
  $('leftVol').value = String(left);
  $('rightVol').value = String(right);
  $('leftVolVal').textContent = `${left}%`;
  $('rightVolVal').textContent = `${right}%`;
  audioEngine.setStereoVolume(left, right);
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.l) === left && Number(btn.dataset.r) === right);
  });
}

function setLatencyCompensation(ms) {
  audioEngine.setLatencyOffset(ms);
  localStorage.setItem('shareme_latency_ms', String(audioEngine.latencyOffsetMs));
  $('latencyOffset').value = String(audioEngine.latencyOffsetMs);
  $('latencyOffsetVal').textContent = `${audioEngine.latencyOffsetMs >= 0 ? '+' : ''}${audioEngine.latencyOffsetMs} ms`;
}

// Event bindings
$('modeLanBtn').addEventListener('click', () => setMode('lan'));
$('modeBrowserBtn').addEventListener('click', () => setMode('browser'));
$('dialpad').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-key]');
  if (btn) handleDialKey(btn.dataset.key);
});
window.addEventListener('keydown', (e) => {
  if ($('pairView').classList.contains('hidden')) return;
  if (/^\d$/.test(e.key)) handleDialKey(e.key);
  else if (e.key === 'Backspace') handleDialKey('back');
  else if (e.key === 'Escape') handleDialKey('clear');
});

$('playPauseBtn').addEventListener('click', togglePlayPause);
$('prevBtn').addEventListener('click', () => switchTrackByDelta(-1));
$('nextBtn').addEventListener('click', () => switchTrackByDelta(1));
$('becomeHostBtn').addEventListener('click', () => transport.send({ type: 'become_host' }));
$('leaveRoomBtn').addEventListener('click', () => {
  stopLoops();
  audioEngine.pauseAt(0);
  transport.disconnect();
  syncEngine.reset();
  state.pin = '';
  state.anchor = null;
  updatePinUI();
  $('pairStatus').textContent = '已离开房间';
  $('playerView').classList.add('hidden');
  $('pairView').classList.remove('hidden');
});

$('seekBar').addEventListener('input', () => {
  state.isSeeking = true;
});
$('seekBar').addEventListener('change', (e) => {
  const pos = Number(e.target.value);
  state.isSeeking = false;
  if (state.role === 'host') {
    publishHostState(Boolean(state.anchor?.isPlaying), pos);
  } else {
    transport.send({ type: 'control', action: 'seek', pos });
  }
});

$('leftVol').addEventListener('input', (e) => setStereo(Number(e.target.value), Number($('rightVol').value)));
$('rightVol').addEventListener('input', (e) => setStereo(Number($('leftVol').value), Number(e.target.value)));
document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => setStereo(Number(btn.dataset.l), Number(btn.dataset.r)));
});

$('latencyOffset').addEventListener('input', (e) => {
  setLatencyCompensation(Number(e.target.value));
});
$('latencyOffset').addEventListener('change', () => {
  if (state.anchor?.isPlaying) {
    applyAnchor(state.anchor); // cleanly re-lock with new hardware offset
  }
});
$('latencyResetBtn').addEventListener('click', () => {
  setLatencyCompensation(0);
  if (state.anchor?.isPlaying) {
    applyAnchor(state.anchor);
  }
});

$('fileInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const id = `local-${Date.now()}`;
  const ab = await file.arrayBuffer();
  await audioEngine.setExternalBuffer(id, ab.slice(0));

  let url = '';
  if (state.mode === 'lan' && !remoteWsUrl) {
    try {
      const resp = await fetch(
        `/api/audio?room=${encodeURIComponent(state.roomPin || '0000')}&name=${encodeURIComponent(file.name)}`,
        { method: 'POST', headers: { 'Content-Type': file.type || 'audio/mpeg' }, body: ab }
      );
      if (resp.ok) url = (await resp.json()).url;
    } catch {
      // ignore upload error
    }
  }
  const track = {
    id,
    title: file.name.replace(/\.[^.]+$/, ''),
    artist: url ? '局域网共享音频' : '本地音频（仅本机播放）',
    duration: audioEngine.buffers.get(id)?.duration || 0,
    url,
  };
  state.tracks.push(track);
  selectTrack(track);
  e.target.value = '';
});

// Initialize mode & UI
setLatencyCompensation(Number.isFinite(savedLatency) ? savedLatency : 0);
if (
  !remoteWsUrl &&
  (location.protocol === 'file:' ||
    location.hostname.endsWith('github.io') ||
    location.pathname.includes('/playground/'))
) {
  setMode('browser');
} else {
  setMode('lan');
}
renderPlaylist();
updateNowPlayingUI();
