/* Krikbuzz Live client v4.
   Scoreboard truth: REST snapshot (with full team scorecards & awards).
   Live stream: WebSocket with since-replay; strictly scoped to current innings.
   All visual assets resolve from /images/<exact uploaded filename> with graceful fallbacks. */
'use strict';

const MATCH_ID = 'demo';
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const desktop = () => window.matchMedia('(min-width: 1024px)').matches;
const imgUrl = (filename) => `/images/${encodeURIComponent(filename)}`;

// Exact filenames from the user's image folder (note R. Pant.jpg, Winner_trophy.png, etc.)
const PLAYER_IMAGES = {
  'Rohit Sharma': 'R. Sharma.webp',
  'Shubman Gill': 'S. Gill.webp',
  'Virat Kohli': 'V. Kohli.webp',
  'Shreyas Iyer': 'S. Iyer.webp',
  'Rishabh Pant': 'R. Pant.jpg',
  'Hardik Pandya': 'H. Pandya.webp',
  'Ravindra Jadeja': 'R. Jadeja.webp',
  'Kuldeep Yadav': 'K. Yadav.webp',
  'Jasprit Bumrah': 'J. Bumrah.webp',
  'Mohammed Siraj': 'M. Siraj.webp',
  'Axar Patel': 'A. Patel.webp',
  'Travis Head': 'T. Head.webp',
  'Matthew Short': 'T. Short.webp',
  'Steve Smith': 'S. Smith.webp',
  'Glenn Maxwell': 'G. Maxwell.webp',
  'Mitchell Marsh': 'M. Marsh.webp',
  'Ashton Turner': 'A. Turner.webp',
  'Marcus Stoinis': 'M. Stoinis.webp',
  'Pat Cummins': 'P. Cummins.webp',
  'Adam Zampa': 'A. Zampa.webp',
  'Josh Hazlewood': 'J. Hazlewood.webp',
  'Mitchell Starc': 'M. Starc.webp',
};

const LEGACY_NAME_MAP = {
  'R. Sharma': 'Rohit Sharma',
  'S. Gill': 'Shubman Gill',
  'V. Kohli': 'Virat Kohli',
  'S. Iyer': 'Shreyas Iyer',
  'R. Pant': 'Rishabh Pant',
  'H. Pandya': 'Hardik Pandya',
  'R. Jadeja': 'Ravindra Jadeja',
  'K. Yadav': 'Kuldeep Yadav',
  'J. Bumrah': 'Jasprit Bumrah',
  'M. Siraj': 'Mohammed Siraj',
  'A. Patel': 'Axar Patel',
  'T. Head': 'Travis Head',
  'T. Short': 'Matthew Short',
  'S. Smith': 'Steve Smith',
  'G. Maxwell': 'Glenn Maxwell',
  'M. Marsh': 'Mitchell Marsh',
  'A. Turner': 'Ashton Turner',
  'M. Stoinis': 'Marcus Stoinis',
  'P. Cummins': 'Pat Cummins',
  'A. Zampa': 'Adam Zampa',
  'J. Hazlewood': 'Josh Hazlewood',
  'M. Starc': 'Mitchell Starc',
};

const fullPlayerName = (name) => LEGACY_NAME_MAP[name] || String(name || '');

const EVENT_IMAGES = {
  waiting: 'new_match.png',
  new_match: 'new_match.png',
  result: 'match_over.png',
  dot: 'Neon Dot Ball Cricket Banner.png',
  run1: 'Neon 1 Run Cricket Badge.png',
  run2: 'Dynamic 2 Runs Cricket Scoreboard.png',
  run3: '3 Runs Cricket Score Banner.png',
  four: 'Neon 4 Runs Cricket Celebration.png',
  six: 'Cinematic Cricket SIX Celebration.png',
  wide: 'Wide Ball Cricket Broadcast Graphic.png',
  noball: 'Neon No Ball Cricket Poster.png',
  bye: 'Cricket BYE_ Stumps, Ball and Motion Glow.png',
  wicket_lbw: 'Dramatic LBW Cricket Wicket Banner.png',
  wicket: 'Cricket Wicket Explosion Graphic.png',
};

const state = {
  token: localStorage.getItem('kb_token') || null,
  user: JSON.parse(localStorage.getItem('kb_user') || 'null'),
  matchId: MATCH_ID,
  lastSeq: 0,
  game: 0,
  balls: [],
  ws: null,
  reconnectDelay: 1000,
  reconnectTimer: null,
  scoreboardTimer: null,
  matchStatus: 'live',
  snapshot: null,
  unread: 0,
  audioMuted: false,
  audioUnlocked: false,
  audioCtx: null,
  lastSpokenSeq: 0,
  speakingPriority: 0,
  selectedVoice: null,
  myReactions: new Set(),
  chatElements: new Map(),
  lastAwards: null,
  resultsShownForMatch: false,
  resultsTab: 'all',
  mojoMood: 'idle',
  mojoBubbleTimer: null,
  mojoMoodTimer: null,
  boundaryTimer: null,
  aiStatus: { configured: false, provider: 'gemini', model: 'gemini-4-hydrogen', paused: false },
  watchers: 148,
  notifyEnabled: false,
};

// ---------- helpers ----------
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { ...opts, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.status = res.status;
    if (body.error === 'invalid or expired token') {
      // Stale sign-in: clear it and ask the fan to sign in again.
      state.user = null; state.token = null;
      localStorage.removeItem('kb_token'); localStorage.removeItem('kb_user');
      updateAuthUI(); renderPredictPanel();
      err.message = 'Your sign-in expired. Please sign in again.';
      openAuth();
    }
    throw err;
  }
  return body;
}

let toastTimer = null;
function toast(msg, isErr = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('err', isErr);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (name) => String(name || '?').split(/[\s._]+/).map(w => w[0]).join('').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'KB';
const FULL_NAMES = {
  'R. Pant': 'Rishabh Pant', 'R. Sharma': 'Rohit Sharma', 'V. Kohli': 'Virat Kohli',
  'S. Gill': 'Shubman Gill', 'S. Iyer': 'Shreyas Iyer', 'H. Pandya': 'Hardik Pandya',
  'R. Jadeja': 'Ravindra Jadeja', 'K. Yadav': 'Kuldeep Yadav', 'J. Bumrah': 'Jasprit Bumrah',
  'M. Siraj': 'Mohammed Siraj', 'A. Patel': 'Axar Patel',
  'T. Head': 'Travis Head', 'S. Smith': 'Steve Smith', 'G. Maxwell': 'Glenn Maxwell',
  'M. Marsh': 'Mitchell Marsh', 'A. Turner': 'Ashton Turner', 'M. Stoinis': 'Marcus Stoinis',
  'P. Cummins': 'Pat Cummins', 'A. Zampa': 'Adam Zampa', 'J. Hazlewood': 'Josh Hazlewood',
  'M. Starc': 'Mitchell Starc'
};
const SHORT_OF = Object.fromEntries(Object.entries(FULL_NAMES).map(([k, v]) => [v, k]));
const fullName = (n) => FULL_NAMES[n] || n;
const teamClass = (name) => /india|^ind/i.test(String(name || '')) ? 'ind' : /austral|^aus/i.test(String(name || '')) ? 'aus' : '';

function playerAvatarHtml(name, team, extraClass = '') {
  const cls = teamClass(team || '');
  const file = PLAYER_IMAGES[name] || PLAYER_IMAGES[SHORT_OF[name]] || '';
  const src = file ? imgUrl(file) : '';
  const fallback = esc(initials(name));
  if (!src) {
    return `<span class="avatar-wrap ${cls} ${extraClass} img-missing"><span class="avatar-fallback">${fallback}</span></span>`;
  }
  return `<span class="avatar-wrap ${cls} ${extraClass}">
    <img class="avatar-img" src="${src}" alt="${esc(name)}" loading="lazy" onerror="this.parentElement.classList.add('img-missing')"/>
    <span class="avatar-fallback" aria-hidden="true">${fallback}</span>
  </span>`;
}

function getCurrentInnings() {
  if (state.snapshot && state.snapshot.current && state.snapshot.current.innings) {
    return state.snapshot.current.innings;
  }
  if (state.balls.length) {
    return state.balls[state.balls.length - 1].innings || 1;
  }
  return 1;
}

function baseMojoStatusLabel() {
  if (state.aiStatus.configured && !state.aiStatus.paused) {
    return `${state.aiStatus.provider.toUpperCase()} AI · match data only`;
  }
  return "Grounded local mode · match data only";
}

// ---------- Mascot (ported from Mascot.tsx) ----------
const MASCOT_REACH_X = 14, MASCOT_REACH_Y = 12, MASCOT_FULL_LOOK = 220;
function mountMascot(host, size = 34) {
  if (!host) return;
  const uid = 'mascot' + Math.random().toString(36).slice(2, 8);
  host.innerHTML = `
  <svg viewBox="-10 -10 140 140" width="${size}" height="${size}" aria-hidden="true" style="display:block">
    <defs>
      <radialGradient id="${uid}body" cx="50%" cy="55%" r="52%">
        <stop offset="0" stop-color="#1886ff"/><stop offset=".55" stop-color="#2b90ff"/><stop offset="1" stop-color="#72b2ff"/>
      </radialGradient>
      <linearGradient id="${uid}halo" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0" stop-color="#ffe9b8"/><stop offset=".55" stop-color="#f3d3ec"/><stop offset="1" stop-color="#cfd8ff"/>
      </linearGradient>
      <filter id="${uid}blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4"/></filter>
    </defs>
    <circle cx="60" cy="60" r="63" fill="url(#${uid}halo)" filter="url(#${uid}blur)" opacity=".8"/>
    <circle cx="60" cy="60" r="60" fill="url(#${uid}body)"/>
    <g class="mascot-eyes" fill="#fff" style="transition:transform 120ms ease-out">
      <rect x="35" y="22" width="15" height="30" rx="7.5"/>
      <rect x="70.5" y="22" width="15" height="30" rx="7.5"/>
    </g>
  </svg>`;
  const svgEl = host.querySelector('svg');
  const eyes = host.querySelector('.mascot-eyes');
  let frame = 0, x = 0, y = 0;
  const look = () => {
    frame = 0;
    if (!svgEl || !eyes) return;
    const box = svgEl.getBoundingClientRect();
    const dx = x - (box.left + box.width / 2);
    const dy = y - (box.top + box.height / 2);
    const dist = Math.hypot(dx, dy) || 1;
    const pull = Math.min(dist / MASCOT_FULL_LOOK, 1) / dist;
    eyes.style.transform = `translate(${dx * pull * MASCOT_REACH_X}px, ${dy * pull * MASCOT_REACH_Y}px)`;
  };
  const move = (e) => { x = e.clientX; y = e.clientY; frame ||= requestAnimationFrame(look); };
  const rest = () => { cancelAnimationFrame(frame); frame = 0; if (eyes) eyes.style.transform = ''; };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerdown', move);
  document.documentElement.addEventListener('pointerleave', rest);
}

function setMojoMood(mood, bubbleText = '', duration = 3500) {
  state.mojoMood = mood;
  const h = $('#mojoHeaderAvatar');
  const p = $('#mojoPanelAvatar');
  if (h && !h.dataset.mascot) { mountMascot(h, 34); h.dataset.mascot = '1'; }
  if (p && !p.dataset.mascot) { mountMascot(p, 34); p.dataset.mascot = '1'; }

  const moodLabel = $('#mojoMoodText');
  if (moodLabel) {
    const map = {
      idle: baseMojoStatusLabel(),
      happy: 'Boundary hit!',
      excited: 'Big moment in the match!',
      wicket: 'Wicket down!',
      thinking: 'Reading stored match stats…',
      speaking: 'Answer ready',
    };
    moodLabel.textContent = map[mood] || baseMojoStatusLabel();
  }

  if (bubbleText) {
    const bub = $('#mojoBubble');
    bub.textContent = bubbleText;
    bub.classList.add('show');
    clearTimeout(state.mojoBubbleTimer);
    state.mojoBubbleTimer = setTimeout(() => bub.classList.remove('show'), duration);
  }

  clearTimeout(state.mojoMoodTimer);
  if (mood !== 'idle' && duration > 0) {
    state.mojoMoodTimer = setTimeout(() => setMojoMood('idle', '', 0), duration);
  }
}

async function loadAiStatus() {
  try {
    state.aiStatus = await api('/api/ai/status');
    setMojoMood(state.mojoMood, '', 0);
  } catch { /* keep default label */ }
}

// ---------- Ball token (leather_ball.webp circular background + clear overlay) ----------
function renderBallToken(label, cls, pending = false, small = false, title = '') {
  const sizeCls = small ? ' sm' : '';
  const tAttr = title ? ` title="${esc(title)}"` : '';
  return `<div class="ball-token ${cls}${sizeCls}"${tAttr} aria-label="${pending ? 'Upcoming ball ' + esc(label) : 'Ball result ' + esc(label)}"><span class="ball-val">${esc(label)}</span></div>`;
}

// ---------- Audio Commentary & Smart Priority Queue ----------
const SPEAKER_ON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const SPEAKER_OFF_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;

function pickCommentaryVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  if (!voices.length) return null;
  return (
    voices.find(v => /en-IN/i.test(v.lang)) ||
    voices.find(v => /en-GB/i.test(v.lang)) ||
    voices.find(v => /en-AU/i.test(v.lang)) ||
    voices.find(v => /^en/i.test(v.lang)) ||
    voices[0]
  );
}

function updateAudioUI(status = '') {
  const btn = $('#audioToggle');
  btn.classList.toggle('muted', state.audioMuted);
  btn.classList.toggle('needs-gesture', !state.audioMuted && status === 'blocked');
  btn.setAttribute('aria-pressed', String(state.audioMuted));
  btn.setAttribute('aria-label', state.audioMuted ? 'Unmute commentary audio' : 'Mute commentary audio');
  $('#audioIcon').innerHTML = state.audioMuted ? SPEAKER_OFF_SVG : SPEAKER_ON_SVG;
  $('#audioLabel').textContent = state.audioMuted ? 'OFF' : 'ON';
}

function playSoundCue(kind) {
  if (state.audioMuted) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!state.audioCtx) state.audioCtx = new AC();
    if (state.audioCtx.state === 'suspended') state.audioCtx.resume().catch(() => {});
    const ctx = state.audioCtx;
    const now = ctx.currentTime;
    if (kind === 'six' || kind === 'four') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(kind === 'six' ? 520 : 420, now);
      osc.frequency.exponentialRampToValueAtTime(kind === 'six' ? 880 : 620, now + 0.16);
      g.gain.setValueAtTime(0.08, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.25);
    } else if (kind === 'wicket') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.28);
      g.gain.setValueAtTime(0.07, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.31);
    } else if (kind === 'win') {
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.1);
        g.gain.setValueAtTime(0.06, now + i * 0.1);
        g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.1 + 0.35);
        osc.connect(g); g.connect(ctx.destination);
        osc.start(now + i * 0.1); osc.stop(now + i * 0.1 + 0.36);
      });
    }
  } catch { /* optional */ }
}

function eventPriority(kind) {
  if (kind === 'win' || kind === 'wicket') return 3;
  if (kind === 'six' || kind === 'four') return 2;
  return 1;
}

function speakCommentary(text, eventKind = 'normal') {
  if (state.audioMuted || !text || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    const prio = eventPriority(eventKind);
    // Avoid cutting off a wicket/six/four call with a routine dot ball
    if (synth.speaking && prio < state.speakingPriority) return;
    if (synth.speaking && prio >= state.speakingPriority) synth.cancel();

    const utt = new SpeechSynthesisUtterance(text);
    const v = state.selectedVoice || pickCommentaryVoice();
    if (v) { utt.voice = v; utt.lang = v.lang; }
    else utt.lang = 'en-US';

    if (eventKind === 'six') { utt.rate = 1.1; utt.pitch = 1.14; }
    else if (eventKind === 'four') { utt.rate = 1.07; utt.pitch = 1.08; }
    else if (eventKind === 'wicket') { utt.rate = 0.98; utt.pitch = 0.94; }
    else { utt.rate = 1.03; utt.pitch = 1.0; }
    utt.volume = 0.92;

    state.speakingPriority = prio;
    utt.onstart = () => {
      state.audioUnlocked = true;
      $('#audioToggle').classList.add('speaking');
      updateAudioUI('ok');
    };
    utt.onend = () => { state.speakingPriority = 0; $('#audioToggle').classList.remove('speaking'); };
    utt.onerror = (ev) => {
      state.speakingPriority = 0;
      $('#audioToggle').classList.remove('speaking');
      if (ev && (ev.error === 'not-allowed' || ev.error === 'audio-busy')) updateAudioUI('blocked');
    };
    synth.speak(utt);
  } catch {
    updateAudioUI('blocked');
  }
}

function unlockAudioOnGesture() {
  if (state.audioUnlocked || state.audioMuted) return;
  state.audioUnlocked = true;
  if (state.audioCtx && state.audioCtx.state === 'suspended') state.audioCtx.resume().catch(() => {});
  updateAudioUI('ok');
}

function toggleAudio() {
  state.audioMuted = !state.audioMuted;
  if (state.audioMuted) {
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch {}
    state.speakingPriority = 0;
    $('#audioToggle').classList.remove('speaking');
    updateAudioUI('muted');
    toast('Audio commentary muted');
  } else {
    state.audioUnlocked = true;
    updateAudioUI('ok');
    speakCommentary('Audio commentary is live.', 'normal');
    toast('Audio commentary unmuted');
  }
}

// ---------- Bonus: wicket push notifications ----------
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function updateNotifyBtn() {
  const btn = $('#notifyBtn');
  if (!btn) return;
  if (!pushSupported()) { btn.hidden = true; return; }
  btn.classList.toggle('active', state.notifyEnabled);
  btn.setAttribute('aria-pressed', String(state.notifyEnabled));
  btn.title = state.notifyEnabled ? 'Wicket alerts on (click to turn off)' : 'Turn on wicket alerts';
}

async function restoreNotifications() {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.ready;
  state.notifyEnabled = Boolean(await reg.pushManager.getSubscription());
  updateNotifyBtn();
}

async function toggleNotifications() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const current = await reg.pushManager.getSubscription();
    if (current) {
      await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: current.endpoint }) });
      await current.unsubscribe();
      state.notifyEnabled = false;
      toast('Wicket alerts off');
    } else {
      if (await Notification.requestPermission() !== 'granted') return toast('Notifications are blocked in your browser settings', true);
      const { key } = await api('/api/push/key');
      const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
      await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify(sub) });
      state.notifyEnabled = true;
      toast('Wicket alerts on');
    }
  } catch {
    toast('Could not change wicket alerts', true);
  }
  updateNotifyBtn();
}

// ---------- WebSocket ----------
function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws?matchId=${state.matchId}&since=${state.lastSeq}`;
}

function connect() {
  clearTimeout(state.reconnectTimer);
  if (state.ws && (state.ws.readyState === 0 || state.ws.readyState === 1)) return;
  const ws = new WebSocket(wsUrl());
  state.ws = ws;
  ws.onopen = () => { state.reconnectDelay = 1000; $('#connBanner').hidden = true; };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    switch (msg.type) {
      case 'hello': break;
      case 'ball': onBall(msg); break;
      case 'commentary': onCommentary(msg); break;
      case 'over': onOver(msg); break;
      case 'innings_summary': onInningsSummary(msg); break;
      case 'chat': onChatMessage(msg); break;
      case 'chat_reaction': onChatReaction(msg); break;
      case 'match_complete': onMatchComplete(msg); break;
      case 'match_reset': onMatchReset(msg); break;
    }
  };
  ws.onclose = () => {
    $('#connBanner').hidden = false;
    state.reconnectTimer = setTimeout(connect, state.reconnectDelay);
    state.reconnectDelay = Math.min(state.reconnectDelay * 2, 15000);
  };
}

// ---------- Live events ----------
const BOOT_TIME = Date.now();

// ---------- Boundary Celebration Animation (4 runs / 6 runs) ----------
function triggerBoundaryAnimation(kind, batterName = '', bowlerName = '') {
  const overlay = $('#boundaryOverlay');
  if (!overlay) return;
  const isSix = kind === 'six';
  const tagText = isSix ? 'Six Runs' : 'Four Runs';
  const subText = batterName
    ? `${fullPlayerName(batterName)}${bowlerName ? ` off ${fullPlayerName(bowlerName)}` : ''}`
    : (isSix ? 'Maximum Over the Rope' : 'Boundary Along the Turf');

  clearTimeout(state.boundaryTimer);
  overlay.className = 'boundary-overlay';
  overlay.innerHTML = '';
  void overlay.offsetWidth; // restart animations on back-to-back boundaries

  overlay.innerHTML = `
    <div class="boundary-stage">
      <div class="boundary-art"><img class="boundary-sticker" src="${imgUrl(isSix ? 'six_cut.webp' : 'four_cut.webp')}" alt="${tagText}"/></div>
      <div class="boundary-line"></div>
      <div class="boundary-title">${tagText}</div>
      <div class="boundary-sub">${esc(subText)}</div>
    </div>`;

  overlay.setAttribute('aria-hidden', 'false');
  overlay.classList.add('active', isSix ? 'kind-six' : 'kind-four');

  const duration = 2800;
  state.boundaryTimer = setTimeout(() => {
    overlay.classList.remove('active', 'kind-six', 'kind-four');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = '';
  }, duration);
}
window.__triggerBoundary = triggerBoundaryAnimation;

function onBall(b) {
  if (b.seq <= state.lastSeq) return;
  if (state.game && b.game < state.game) return;
  if (state.game && b.game > state.game) onMatchReset(); // restarted while we were offline
  state.game = b.game;
  state.lastSeq = b.seq;
  state.balls.push(b);
  if (b.batter) b.batter = fullName(b.batter);
  if (b.bowler) b.bowler = fullName(b.bowler);
  if (b.wicket && b.wicket.playerOut) b.wicket.playerOut = fullName(b.wicket.playerOut);
  renderEvent(b);
  renderThisOver();
  renderFeedItem(b);

  if (b.event === 'six' || b.event === 'four' || b.event === 'wicket') {
    const bs = $('#bigScore');
    bs.classList.remove('bump'); void bs.offsetWidth; bs.classList.add('bump');
  }

  const isFresh = Date.now() - BOOT_TIME > 1500;
  const isCleanBoundary = !b.wicket && !(b.extras && (b.extras.wide || b.extras.noball));
  if (isFresh) {
    if (b.wicket) {
      setMojoMood('wicket', 'WICKET!', 3600);
      playSoundCue('wicket');
    } else if (b.batRuns === 6 && isCleanBoundary) {
      setMojoMood('excited', 'SIX RUNS!', 3600);
      playSoundCue('six');
      triggerBoundaryAnimation('six', b.batter, b.bowler);
    } else if (b.batRuns === 4 && isCleanBoundary) {
      setMojoMood('happy', 'FOUR RUNS!', 2800);
      playSoundCue('four');
      triggerBoundaryAnimation('four', b.batter, b.bowler);
    }
  }
  refreshScoreboardSoon();
}

function onCommentary(c) {
  const item = document.querySelector(`.feed-item[data-seq="${c.seq}"] .feed-comm`);
  if (item) item.textContent = c.text;
  if (c.seq > state.lastSpokenSeq) {
    state.lastSpokenSeq = c.seq;
    const ball = state.balls.find(b => b.seq === c.seq);
    const kind = ball ? (ball.wicket ? 'wicket' : ball.batRuns === 6 ? 'six' : ball.batRuns === 4 ? 'four' : 'normal') : 'normal';
    speakCommentary(c.text, kind);
  }
}

function onOver(o) {
  refreshScoreboard();
  loadLeaderboard();
  renderPredictPanel();
  toast(`Over ${o.over} complete — ${o.runs} runs (${o.actualBucket})`);
}

function onInningsSummary(sum) {
  if (!sum || !sum.highlights || !sum.highlights.length) return;
  const card = $('#inningsSummaryCard');
  $('#summaryTitle').textContent = `Innings ${sum.innings} Summary · ${sum.team} ${sum.runs}/${sum.wickets} (${sum.overs})`;
  $('#summarySource').textContent = sum.source === 'llm' ? 'AI Highlights' : 'Match Highlights';
  $('#summaryList').innerHTML = sum.highlights.map(line => `<li>${esc(line)}</li>`).join('');
  card.hidden = false;
  toast(`Innings ${sum.innings} complete — ${sum.team} ${sum.runs}/${sum.wickets}`);
}

function onChatMessage(m) {
  appendChat(m);
  const chatOpen = $('#chatCard').classList.contains('open') || desktop();
  if (!chatOpen) {
    state.unread += 1;
    const badge = $('#chatBadge');
    badge.textContent = state.unread;
    badge.hidden = false;
  }
}

function onChatReaction(msg) {
  const li = state.chatElements.get(String(msg.id));
  if (!li) return;
  renderReactionBar(li, String(msg.id), msg.counts || {});
}

function onMatchComplete(m) {
  state.matchStatus = 'complete';
  const resultStr = m.result || 'Match Complete';
  $('#resultBannerText').textContent = resultStr;
  $('#resultBanner').hidden = false;
  setEvent('MATCH OVER', 'result', resultStr, 'result', 'END');
  setMojoMood('excited', 'Match over!', 5000);
  playSoundCue('win');
  speakCommentary(`Match complete! ${resultStr}`, 'win');
  if (m.awards) {
    state.lastAwards = m.awards;
    state.resultsShownForMatch = true;
    showResultsDialog(m.awards);
  }
  refreshScoreboard();
}

function onMatchReset() {
  state.matchStatus = 'live';
  state.balls = [];
  state.resultsShownForMatch = false;
  state.lastAwards = null;
  $('#feed').innerHTML = '';
  $('#feedEmpty').hidden = false;
  $('#resultBanner').hidden = true;
  $('#inningsSummaryCard').hidden = true;
  setEvent('NEW MATCH', 'waiting', 'same teams, fresh pitch', 'new_match', 'LIVE');
  setMojoMood('happy', 'New match!', 3000);
  renderThisOver();
  loadLeaderboard();
  refreshScoreboard();
}

// ---------- Current Score Banner (graphic only, no text footer) ----------
function setEvent(word, cls, meta, imgKey = 'waiting', fallbackGlyph = '●') {
  const card = $('#eventCard');
  card.className = `event-card ${cls}`;
  card.setAttribute('aria-label', meta ? `${word} — ${meta}` : word);
  const media = $('#eventMedia');
  const img = $('#eventImg');
  const glyph = $('#eventFallbackGlyph');
  glyph.textContent = fallbackGlyph;

  const file = EVENT_IMAGES[imgKey] || EVENT_IMAGES.waiting;
  media.classList.remove('img-fallback');
  img.style.display = 'block';
  img.alt = word;
  img.onerror = () => { img.style.display = 'none'; media.classList.add('img-fallback'); };
  img.src = imgUrl(file);
}

function renderEvent(b) {
  let word, cls, imgKey, glyph;
  if (b.wicket) {
    word = 'WICKET';
    cls = 'wicket';
    imgKey = (b.wicket.type && /lbw|leg before wicket/i.test(b.wicket.type)) ? 'wicket_lbw' : 'wicket';
    glyph = 'WICKET';
  } else if (b.extras && b.extras.wide) {
    word = 'WIDE'; cls = 'extra'; imgKey = 'wide'; glyph = 'WIDE';
  } else if (b.extras && b.extras.noball) {
    word = 'NO BALL'; cls = 'extra'; imgKey = 'noball'; glyph = 'NO BALL';
  } else if (b.extras && b.extras.byes) {
    word = `${b.extras.byes} BYE${b.extras.byes > 1 ? 'S' : ''}`; cls = 'extra'; imgKey = 'bye'; glyph = `${b.extras.byes} BYE${b.extras.byes > 1 ? 'S' : ''}`;
  } else if (b.batRuns === 6) {
    word = 'SIX RUNS'; cls = 'six'; imgKey = 'six'; glyph = '6';
  } else if (b.batRuns === 4) {
    word = 'FOUR RUNS'; cls = 'four'; imgKey = 'four'; glyph = '4';
  } else if (b.batRuns === 3) {
    word = '3 RUNS'; cls = 'normal'; imgKey = 'run3'; glyph = '3';
  } else if (b.batRuns === 2) {
    word = '2 RUNS'; cls = 'normal'; imgKey = 'run2'; glyph = '2';
  } else if (b.batRuns === 1) {
    word = '1 RUN'; cls = 'normal'; imgKey = 'run1'; glyph = '1';
  } else {
    word = 'DOT BALL'; cls = 'dot'; imgKey = 'dot'; glyph = '0';
  }
  let meta = `Over ${b.over}.${b.ballInOver} · ${fullPlayerName(b.batter)} versus ${fullPlayerName(b.bowler)}`;
  if (b.wicket) meta = `Over ${b.over}.${b.ballInOver} · ${fullPlayerName(b.wicket.playerOut)} (${b.wicket.type})`;
  setEvent(word, cls, meta, imgKey, glyph);
}

// ---------- THIS OVER strip (full-cover untinted leather_ball.webp circular indicators) ----------
function renderThisOver() {
  const strip = $('#overStrip');
  const curInn = getCurrentInnings();
  const innTag = $('#overInningsTag');
  if (innTag) innTag.textContent = curInn === 2 ? 'Second Innings' : 'First Innings';

  const innBalls = state.balls.filter(b => (b.innings || 1) === curInn);
  if (!innBalls.length) {
    strip.innerHTML = Array.from({ length: 6 }, (_, i) =>
      renderBallToken(i + 1, 'pending', true)).join('');
    $('#overRuns').textContent = '—';
    $('#overNumLabel').textContent = 'Over 1';
    return;
  }

  const latestBall = innBalls[innBalls.length - 1];
  const ov = latestBall.over;
  const inOver = [];
  for (let i = innBalls.length - 1; i >= 0; i--) {
    const b = innBalls[i];
    if (b.over !== ov) break;
    inOver.unshift(b);
  }
  const extras = inOver.filter(b => b.extras && (b.extras.wide || b.extras.noball)).length;
  const legalCount = inOver.filter(b => !(b.extras && (b.extras.wide || b.extras.noball))).length;

  let html = '';
  for (const b of inOver) {
    const label = b.wicket ? 'W' : b.extras && b.extras.label ? b.extras.label.toUpperCase() : String(b.batRuns);
    const cls = b.wicket ? 'wicket'
      : (b.extras && (b.extras.wide || b.extras.noball || b.extras.byes)) ? 'extra'
      : b.event === 'dot' ? 'dot'
      : b.event;
    html += renderBallToken(label, cls, false, false, `Over ${b.over}.${b.ballInOver} · ${fullPlayerName(b.batter)} versus ${fullPlayerName(b.bowler)}`);
  }
  for (let i = legalCount; i < 6; i++) {
    html += renderBallToken(i + 1, 'pending', true);
  }
  strip.innerHTML = html;

  const total = inOver.reduce((a, b) => a + b.runs, 0);
  $('#overRuns').textContent = `${total} run${total === 1 ? '' : 's'}${extras ? ` (+${extras} extra${extras === 1 ? '' : 's'})` : ''}`;
  $('#overNumLabel').textContent = `Over ${ov + 1}`;
}

// ---------- Win Probability ----------
function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function winProb(snap) {
  if (!snap || snap.status !== 'live') return null;
  const inn = snap.innings[snap.current.innings - 1];
  const other = snap.innings.find(i => i.team !== inn.team);
  const maxBalls = (snap.oversLimit || 20) * 6;
  if (!inn.target) {
    const proj = inn.runRate * (snap.oversLimit || 20);
    const p = clamp(0.5 + (proj - 160) / 220, 0.06, 0.94);
    return { bat: p, batTeam: inn.team, bowl: 1 - p, bowlTeam: other ? other.team : '?' };
  }
  const parts = inn.overs.split('.');
  const ballsLeft = Math.max(0, maxBalls - Number(parts[0]) * 6 - Number(parts[1] || 0));
  const need = inn.target - inn.runs;
  if (need <= 0) return { bat: 1, batTeam: inn.team, bowl: 0, bowlTeam: other.team };
  if (ballsLeft <= 0) return { bat: 0, batTeam: inn.team, bowl: 1, bowlTeam: other.team };
  const reqRR = need / (ballsLeft / 6);
  const diff = inn.runRate * 1.1 + (10 - inn.wickets) * 0.18 - reqRR;
  const p = clamp(1 / (1 + Math.exp(-diff * 0.9)), 0.03, 0.97);
  return { bat: p, batTeam: inn.team, bowl: 1 - p, bowlTeam: other.team };
}

function renderProb(snap) {
  const p = winProb(snap);
  const bat = $('#probBat'), bowl = $('#probBowl'), fill = $('#probFill');
  if (!p) {
    bat.textContent = snap && snap.status === 'complete' ? 'MATCH COMPLETE' : '—';
    bowl.textContent = '';
    fill.style.width = '0%';
    return;
  }
  bat.textContent = `${p.batTeam} ${(p.bat * 100).toFixed(0)}%`;
  bowl.textContent = `${p.bowlTeam} ${(p.bowl * 100).toFixed(0)}%`;
  fill.style.width = `${(p.bat * 100).toFixed(1)}%`;
}

// ---------- Scorecards HTML Builder (used by BOTH Winner window & Scorecard tab) ----------
function renderTeamScorecardHtml(sc) {
  if (!sc) return '';
  const tCls = teamClass(sc.team);
  const batRows = (sc.batters || []).map(bt => {
    const isDnb = !bt.batted;
    const displayName = fullPlayerName(bt.name);
    return `<tr class="${isDnb ? 'dnb' : ''}">
      <td>
        <div class="sc-player-cell">
          ${playerAvatarHtml(displayName, sc.team, 'xs')}
          <div class="sc-player-meta">
            <span class="sc-player-name">${esc(displayName)}${bt.onStrike ? ' *' : ''}</span>
            <span class="sc-player-status">${esc(bt.statusText)}</span>
          </div>
        </div>
      </td>
      <td class="sc-runs">${isDnb ? '—' : bt.runs}</td>
      <td>${isDnb ? '—' : bt.balls}</td>
      <td>${isDnb ? '—' : bt.fours}</td>
      <td>${isDnb ? '—' : bt.sixes}</td>
      <td>${isDnb ? '—' : bt.sr.toFixed(1)}</td>
    </tr>`;
  }).join('');

  const usedBowlers = (sc.bowlers || []).filter(bw => bw.balls > 0 || bw.runs > 0 || bw.wickets > 0);
  const bowlRows = usedBowlers.length
    ? usedBowlers.map(bw => {
        const displayName = fullPlayerName(bw.name);
        return `<tr>
        <td>
          <div class="sc-player-cell">
            ${playerAvatarHtml(displayName, sc.bowlingTeam, 'xs')}
            <div class="sc-player-meta">
              <span class="sc-player-name">${esc(displayName)}</span>
              <span class="sc-player-status">${esc(sc.bowlingTeam)}</span>
            </div>
          </div>
        </td>
        <td>${bw.overs}</td>
        <td>${bw.runs}</td>
        <td class="sc-runs">${bw.wickets}</td>
        <td>${bw.econ.toFixed(2)}</td>
      </tr>`;
      }).join('')
    : `<tr><td colspan="5" style="text-align:center;color:var(--faint);padding:10px">No overs bowled yet</td></tr>`;

  const ex = sc.extras || { wide: 0, noball: 0, byes: 0, total: 0 };
  return `<div class="sc-team-card">
    <div class="sc-team-head ${tCls}">
      <span class="sc-team-title">${esc(sc.team)} · Innings ${sc.innings}</span>
      <span class="sc-team-total">${sc.runs}/${sc.wickets} <span style="font-size:13px;color:var(--muted);font-weight:500">(${sc.overs} overs · RR ${sc.runRate.toFixed(2)})</span></span>
    </div>
    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead><tr><th>Batter</th><th>Runs</th><th>Balls</th><th>Fours</th><th>Sixes</th><th>Strike Rate</th></tr></thead>
        <tbody>${batRows}</tbody>
      </table>
    </div>
    <div class="sc-extras-row">
      <span>Extras (wides ${ex.wide}, no balls ${ex.noball}, byes ${ex.byes})</span>
      <strong>${ex.total}</strong>
    </div>
    <div class="sc-subhead">Bowling · ${esc(sc.bowlingTeam)}</div>
    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead><tr><th>Bowler</th><th>Overs</th><th>Runs</th><th>Wickets</th><th>Economy</th></tr></thead>
        <tbody>${bowlRows}</tbody>
      </table>
    </div>
  </div>`;
}

// ---------- Scoreboard ----------
async function refreshScoreboard() {
  try {
    const data = await api('/api/matches');
    const m = (data.matches || []).find(x => x.id === state.matchId);
    // First load: replay the current game only, not every earlier one.
    if (m && !state.lastSeq && m.gameStartSeq) { state.lastSeq = m.gameStartSeq - 1; state.game = m.game; }
    if (m) renderScoreboard(m);
  } catch { /* transient; service worker serves cached snapshot when offline */ }
}

function refreshScoreboardSoon() {
  clearTimeout(state.scoreboardTimer);
  state.scoreboardTimer = setTimeout(refreshScoreboard, 400);
}

function playerRow(name, fig, sub, isStriker, team) {
  const displayName = fullPlayerName(name);
  return `<div class="player-row${isStriker ? ' striker' : ''}">
    ${playerAvatarHtml(displayName, team)}
    <span class="p-info"><span class="p-name">${esc(displayName)}</span><span class="p-sub">${esc(sub)}</span></span>
    <span class="p-fig">${esc(fig)}</span>
  </div>`;
}

function renderScoreboard(m) {
  for (const inn of (m.innings || [])) {
    for (const bt of (inn.batters || [])) bt.name = fullName(bt.name);
    for (const bw of (inn.bowlers || [])) bw.name = fullName(bw.name);
  }
  state.snapshot = m;
  state.matchStatus = m.status;
  const [i1, i2] = m.innings;
  $('#matchTitlePill').textContent = `${i1.team} versus ${i2.team}`;

  // Update banner team captions (left = Australia to match captains banner, right = India)
  $('#captionLeft').textContent = 'Australia';
  $('#captionRight').textContent = 'India';

  $('#teamRowA').innerHTML = `<span class="team-id"><span class="chip ${teamClass(i1.team) ? 'chip-' + teamClass(i1.team) : 'chip-neu'}" aria-hidden="true"></span><span class="team-name">${esc(i1.team)}</span></span><span class="team-score">${i1.runs}/${i1.wickets} (${i1.overs} overs)</span>`;
  const bNotBat = !i2.batting && i2.runs === 0 && i2.wickets === 0 && i2.overs === '0.0';
  $('#teamRowB').innerHTML = `<span class="team-id"><span class="chip ${teamClass(i2.team) ? 'chip-' + teamClass(i2.team) : 'chip-neu'}" aria-hidden="true"></span><span class="team-name">${esc(i2.team)}</span></span><span class="team-score">${bNotBat ? 'yet to bat' : `${i2.runs}/${i2.wickets} (${i2.overs} overs)`}</span>`;
  $('#teamRowA').classList.toggle('batting', i1.batting);
  $('#teamRowB').classList.toggle('batting', i2.batting);

  const cur = m.current;
  const curInn = m.innings[cur.innings - 1];
  const strikerName = fullPlayerName(cur.striker);
  const nonStrikerName = fullPlayerName(cur.nonStriker);
  const bowlerName = fullPlayerName(cur.bowler);

  $('#bigScore').textContent = `${curInn.runs}/${curInn.wickets}`;
  $('#bigOvers').textContent = `${curInn.overs} overs`;
  $('#bigCRR').textContent = `Current Run Rate ${curInn.runRate}`;

  if (m.result) {
    $('#needLine').textContent = m.result;
    $('#needLine').style.color = 'var(--amber)';
    $('#targetMeta').textContent = '';
    $('#resultBannerText').textContent = m.result;
    $('#resultBanner').hidden = false;
    if (m.awards) {
      state.lastAwards = m.awards;
      if (!state.resultsShownForMatch) {
        state.resultsShownForMatch = true;
        showResultsDialog(m.awards);
      }
    }
  } else if (curInn.target) {
    const parts = curInn.overs.split('.');
    const ballsLeft = Math.max(0, ((m.oversLimit || 20) * 6) - Number(parts[0]) * 6 - Number(parts[1] || 0));
    $('#needLine').textContent = `Need ${Math.max(0, curInn.target - curInn.runs)} runs to win`;
    $('#needLine').style.color = 'var(--green)';
    $('#targetMeta').textContent = `Target ${curInn.target} · ${ballsLeft} balls remaining`;
    $('#resultBanner').hidden = true;
  } else {
    $('#needLine').textContent = 'First innings in progress';
    $('#needLine').style.color = 'var(--muted)';
    $('#targetMeta').textContent = '';
    $('#resultBanner').hidden = true;
  }

  $('#duelLine').textContent = `${strikerName} versus ${bowlerName} · ${cur.strikerStats.runs} runs off ${cur.strikerStats.balls} balls`;

  const se = cur.strikerExtras || { fours: 0, sixes: 0 };
  const ne = cur.nonStrikerExtras || { fours: 0, sixes: 0 };
  $('#battingRows').innerHTML =
    playerRow(strikerName, `${cur.strikerStats.runs} (${cur.strikerStats.balls})`, `Fours ${se.fours} · Sixes ${se.sixes} · versus ${bowlerName}`, true, cur.battingTeam) +
    playerRow(nonStrikerName, `${cur.nonStrikerStats.runs} (${cur.nonStrikerStats.balls})`, `Fours ${ne.fours} · Sixes ${ne.sixes}`, false, cur.battingTeam);

  const bowlTeam = cur.bowlingTeam || (cur.battingTeam === i1.team ? i2.team : i1.team);
  const bw = cur.bowlerStats;
  const be = cur.bowlerExtras || { dots: 0 };
  const econ = bw.balls ? (bw.runs / (bw.balls / 6)).toFixed(2) : '0.00';
  $('#bowlingRows').innerHTML =
    playerRow(bowlerName, `${bw.wickets}/${bw.runs}`, `${Math.floor(bw.balls / 6)}.${bw.balls % 6} overs · Econ ${econ}`, false, bowlTeam) +
    `<div class="spell-line">Match figures · Dot balls ${be.dots} · ${cur.battingTeam} batting</div>`;

  // Show persisted innings summary if available
  const latestSum = m.innings[1] && m.innings[1].summary
    ? m.innings[1].summary
    : (m.innings[0] && m.innings[0].summary ? m.innings[0].summary : null);
  if (latestSum && latestSum.highlights && latestSum.highlights.length) {
    $('#summaryTitle').textContent = `Innings ${latestSum.innings} Summary · ${latestSum.team} ${latestSum.runs}/${latestSum.wickets} (${latestSum.overs} overs)`;
    $('#summarySource').textContent = latestSum.source === 'llm' ? 'AI Highlights' : 'Match Highlights';
    $('#summaryList').innerHTML = latestSum.highlights.map(line => `<li>${esc(line)}</li>`).join('');
    $('#inningsSummaryCard').hidden = false;
  }

  // Render live Scorecard tab for both teams
  const scHost = $('#liveScorecardHost');
  if (scHost && m.scorecards) {
    scHost.innerHTML = m.scorecards.map(renderTeamScorecardHtml).join('');
  }

  $('#livePill').classList.toggle('done', m.status === 'complete');
  $('#livePillText').textContent = m.status === 'complete' ? 'ENDED' : 'LIVE';

  renderThisOver();
  renderProb(m);
  renderPredictPanel();
}

// ---------- Redesigned Winner / Results Window ----------
function awardCardHtml(label, player, statLine) {
  if (!player) {
    return `<div class="award-info"><div class="award-label">${esc(label)}</div><div class="award-name">—</div><div class="award-stat">No data</div></div>`;
  }
  const displayName = fullPlayerName(player.name);
  return `${playerAvatarHtml(displayName, player.team || '', 'award-avi')}
    <div class="award-info">
      <div class="award-label">${esc(label)}</div>
      <div class="award-name">${esc(displayName)}</div>
      <div class="award-stat">${esc(player.team)} · ${esc(statLine)}</div>
    </div>`;
}

function renderResultsScorecards(scorecards, filter = 'all') {
  const host = $('#resultsScorecards');
  if (!scorecards || !scorecards.length) {
    host.innerHTML = '<p class="empty-note">Full scorecard unavailable.</p>';
    return;
  }
  const filtered = filter === 'all'
    ? scorecards
    : scorecards.filter(sc => String(sc.innings) === String(filter));
  host.innerHTML = filtered.map(renderTeamScorecardHtml).join('');
}

function showResultsDialog(awards) {
  if (!awards) return;
  const dlg = $('#resultsDialog');
  $('#resultsTitle').textContent = awards.tied ? 'Match Tied' : `${awards.winner} Win`;
  $('#resultsMargin').textContent = awards.tied ? 'Both teams finish level' : awards.margin;

  const scoresHtml = (awards.inningsSummary || []).map(i => {
    const isWin = awards.winner && i.team === awards.winner;
    return `<span class="res-score-pill${isWin ? ' winner' : ''}">${esc(i.team)} ${i.runs}/${i.wickets} (${i.overs} overs)</span>`;
  }).join('');
  $('#resultsScores').innerHTML = scoresHtml;

  const potm = awards.playerOfTheMatch;
  $('#awardPotm').innerHTML = awardCardHtml('Player of the Match', potm, potm ? potm.summary : '');

  const hs = awards.highestScorer;
  $('#awardScorer').innerHTML = awardCardHtml('Top Run Scorer', hs, hs ? `${hs.runs} runs (${hs.balls} balls · Strike Rate ${hs.sr})` : '');

  const hw = awards.highestWicketTaker;
  $('#awardWickets').innerHTML = awardCardHtml('Top Wicket-Taker', hw, hw ? `${hw.wickets}/${hw.runs} (${hw.overs} overs)` : '');

  // Full scorecard tabs for both teams (default: Both teams visible!)
  const sc = awards.scorecards || (state.snapshot && state.snapshot.scorecards) || [];
  const tabsHost = $('#resTeamTabs');
  const tabDefs = [{ id: 'all', label: 'Both Teams' }, ...sc.map(s => ({ id: String(s.innings), label: s.team }))];
  state.resultsTab = 'all';
  tabsHost.innerHTML = tabDefs.map(t =>
    `<button type="button" role="tab" class="res-team-tab${t.id === state.resultsTab ? ' active' : ''}" data-rstab="${esc(t.id)}">${esc(t.label)}</button>`
  ).join('');
  tabsHost.onclick = (e) => {
    const btn = e.target.closest('.res-team-tab');
    if (!btn) return;
    state.resultsTab = btn.dataset.rstab;
    $$('.res-team-tab').forEach(b => b.classList.toggle('active', b === btn));
    renderResultsScorecards(sc, state.resultsTab);
  };
  renderResultsScorecards(sc, state.resultsTab);

  if (!dlg.open) dlg.showModal();
}

// ---------- Feed ----------
function renderFeedBadgeHtml(b, label, cls) {
  // Use four_runs.png / six_runs.png sticker graphics for boundaries in the feed (with leather-ball fallback!)
  if (b.batRuns === 4 && !b.wicket && !(b.extras && (b.extras.wide || b.extras.noball))) {
    return `<img class="feed-sticker" src="${imgUrl('four_cut.webp')}" alt="4 runs" onerror="this.outerHTML='${renderBallToken('4', 'four', false, true).replace(/"/g, '&quot;')}'"/>`;
  }
  if (b.batRuns === 6 && !b.wicket && !(b.extras && (b.extras.wide || b.extras.noball))) {
    return `<img class="feed-sticker" src="${imgUrl('six_cut.webp')}" alt="6 runs" onerror="this.outerHTML='${renderBallToken('6', 'six', false, true).replace(/"/g, '&quot;')}'"/>`;
  }
  return renderBallToken(label, cls, false, true);
}

function renderFeedItem(b) {
  $('#feedEmpty').hidden = true;
  const feed = $('#feed');
  const li = document.createElement('li');
  li.className = 'feed-item';
  li.dataset.seq = b.seq;
  const badge = b.wicket ? 'W' : b.extras && b.extras.label ? b.extras.label.toUpperCase() : String(b.batRuns);
  const cls = b.wicket ? 'wicket' : (b.extras && (b.extras.wide || b.extras.noball || b.extras.byes)) ? 'extra' : b.event === 'dot' ? 'dot' : b.event;
  const batterName = fullPlayerName(b.batter);
  const bowlerName = fullPlayerName(b.bowler);
  let line;
  if (b.wicket) line = `<strong>WICKET</strong> — ${esc(fullPlayerName(b.wicket.playerOut))} (${esc(b.wicket.type)}) · ${esc(bowlerName)} strikes`;
  else if (b.batRuns === 6) line = `<strong>SIX RUNS</strong> — ${esc(batterName)} launches ${esc(bowlerName)}`;
  else if (b.batRuns === 4) line = `<strong>FOUR RUNS</strong> — ${esc(batterName)} finds the fence off ${esc(bowlerName)}`;
  else if (b.extras && b.extras.wide) line = `<strong>Wide</strong> — ${esc(bowlerName)} strays, extra run`;
  else if (b.extras && b.extras.noball) line = `<strong>No ball</strong> — free hit for ${esc(batterName)}`;
  else if (b.extras && b.extras.byes) line = `<strong>${b.extras.byes} bye${b.extras.byes > 1 ? 's' : ''}</strong> — past the keeper`;
  else line = `<strong>${b.runs} run${b.runs === 1 ? '' : 's'}</strong> — ${esc(batterName)} off ${esc(bowlerName)}`;
  li.innerHTML = `
    <span class="feed-ov">${b.over}.${b.ballInOver}</span>
    <span class="feed-badge">${renderFeedBadgeHtml(b, badge, cls)}</span>
    <span class="feed-body">
      <span class="feed-line">${line}</span>
      <span class="feed-comm">${b.commentary ? esc(b.commentary) : ''}</span>
    </span>`;
  feed.prepend(li);
  while (feed.children.length > 40) feed.lastChild.remove();
}

// ---------- Predictions (always targets next UNLOCKED over!) ----------
function guessNextOver() {
  const maxOvers = (state.snapshot && state.snapshot.oversLimit) || 20;
  let legalCount = 0;
  if (state.snapshot && state.snapshot.current && typeof state.snapshot.current.legalBalls === 'number') {
    legalCount = state.snapshot.current.legalBalls;
  } else {
    const curInn = getCurrentInnings();
    legalCount = state.balls.filter(b => (b.innings || 1) === curInn && !(b.extras && (b.extras.wide || b.extras.noball))).length;
  }
  const next = legalCount % 6 === 0
    ? Math.floor(legalCount / 6) + 1
    : Math.floor(legalCount / 6) + 2;
  return Math.min(next, maxOvers);
}

function renderPredictPanel() {
  const status = $('#predictStatus');
  const nextOv = guessNextOver();
  const curInn = getCurrentInnings();
  $('#predictOver').textContent = nextOv;
  $('#predictInnings').textContent = `Innings ${curInn}`;
  $$('.bucket').forEach(b => { b.disabled = !state.user || state.matchStatus !== 'live'; });
  if (!state.user) { status.textContent = 'Sign in to predict and climb the leaderboard.'; status.className = 'status-note'; }
  else if (state.matchStatus !== 'live') { status.textContent = 'Match complete — leaderboard is final.'; status.className = 'status-note'; }
}

async function submitPrediction(bucket) {
  if (!state.user) { openAuth(); return; }
  const over = guessNextOver();
  const innings = getCurrentInnings();
  try {
    await api(`/api/matches/${state.matchId}/predictions`, {
      method: 'POST',
      body: JSON.stringify({ innings, over, bucket }),
    });
    $$('.bucket').forEach(b => b.classList.toggle('selected', b.dataset.bucket === bucket));
    const st = $('#predictStatus');
    st.textContent = `Locked in: ${bucket} runs for Over ${over} (Innings ${innings}). Good luck!`;
    st.className = 'status-note ok';
  } catch (e) {
    const st = $('#predictStatus');
    st.textContent = e.status === 409 ? 'Predictions are locked for that over (or you already called it).' : e.message;
    st.className = 'status-note err';
  }
}

async function loadLeaderboard() {
  try {
    const { leaderboard } = await api(`/api/matches/${state.matchId}/leaderboard`);
    const tbody = $('#leaderboard tbody');
    tbody.innerHTML = '';
    $('#leaderboardEmpty').hidden = leaderboard.length > 0;
    leaderboard.forEach((row, i) => {
      const tr = document.createElement('tr');
      if (state.user && row.name === state.user.name) tr.className = 'me';
      tr.innerHTML = `<td>${i + 1}</td><td>${esc(row.name)}</td><td>${row.points}</td><td>${row.predictions}</td>`;
      tbody.appendChild(tr);
    });
  } catch { /* keep previous table */ }
}

// ---------- Fan Chat + Reactions + Emoji Picker ----------
const QUICK_REACTS = ['🔥', '👏', '😂', '😱', '💙', '💛'];
const EMOJI_CRICKET = ['🏏', '🔥', '🚀', '💥', '🏆', '🥇', '⚡', '🎯', '🙌', '👏', '💪', '🎉', '🇮🇳', '🇦🇺', '💙', '💛'];
const EMOJI_FACES = ['😂', '😱', '🤩', '😎', '😤', '😭', '🤯', '😍', '👍', '👎', '❤️', '🙏', '👀', '😅', '🫣', '🍿'];

function initEmojiPicker() {
  const mkCells = (list) => list.map(em => `<button type="button" class="emoji-cell" data-emoji="${em}" aria-label="Insert ${em}">${em}</button>`).join('');
  $('#emojiGridCricket').innerHTML = mkCells(EMOJI_CRICKET);
  $('#emojiGridFaces').innerHTML = mkCells(EMOJI_FACES);

  const picker = $('#emojiPicker');
  const toggle = $('#emojiBtn');

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !picker.hidden;
    picker.hidden = open;
    toggle.setAttribute('aria-expanded', String(!open));
  });

  picker.addEventListener('click', (e) => {
    const cell = e.target.closest('.emoji-cell');
    if (!cell) return;
    const input = $('#chatInput');
    const em = cell.dataset.emoji;
    const start = input.selectionStart != null ? input.selectionStart : input.value.length;
    const end = input.selectionEnd != null ? input.selectionEnd : input.value.length;
    input.value = input.value.slice(0, start) + em + input.value.slice(end);
    input.focus();
    const pos = start + em.length;
    try { input.setSelectionRange(pos, pos); } catch {}
  });

  document.addEventListener('click', (e) => {
    if (!picker.hidden && !picker.contains(e.target) && e.target !== toggle && !toggle.contains(e.target)) {
      picker.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
    }
  });
}

function renderReactionBar(li, msgId, counts = {}) {
  let bar = li.querySelector('.chat-reactions');
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'chat-reactions';
    li.querySelector('.chat-body').appendChild(bar);
  }
  const entries = Object.entries(counts).filter(([, c]) => c > 0);
  let html = entries.map(([em, c]) => {
    const mine = state.myReactions.has(`${msgId}:${em}`);
    return `<button type="button" class="react-chip${mine ? ' mine' : ''}" data-mid="${esc(msgId)}" data-em="${em}" aria-label="React ${em}, ${c}">${em}<span>${c}</span></button>`;
  }).join('');
  const unused = QUICK_REACTS.filter(em => !counts[em]).slice(0, 3);
  html += `<span class="react-quick">${unused.map(em =>
    `<button type="button" class="react-chip react-add" data-mid="${esc(msgId)}" data-em="${em}" aria-label="Add reaction ${em}">${em}</button>`
  ).join('')}</span>`;
  bar.innerHTML = html;
}

async function sendReaction(msgId, emoji, btn) {
  const key = `${msgId}:${emoji}`;
  state.myReactions.add(key);
  try {
    await api(`/api/matches/${state.matchId}/chat/${encodeURIComponent(msgId)}/react`, {
      method: 'POST',
      body: JSON.stringify({ emoji }),
    });
  } catch {
    if (btn) {
      const sp = btn.querySelector('span');
      if (sp) sp.textContent = String(Number(sp.textContent || 0) + 1);
      btn.classList.add('mine');
    }
  }
}

async function loadChatHistory() {
  try {
    const { messages } = await api(`/api/matches/${state.matchId}/chat`);
    $('#chatList').innerHTML = '';
    state.chatElements.clear();
    if (messages && messages.length) {
      messages.forEach(appendChat);
    } else {
      const seeds = [
        { id: 'seed-1', name: 'Aarav_IND', team: 'IND', avatarColor: '#38bdf8', text: 'Match day energy! Who are you backing tonight?', reactions: { '🔥': 4, '💙': 3 } },
        { id: 'seed-2', name: 'Liam_MCG', team: 'AUS', avatarColor: '#fbbf24', text: 'Huge clash — every over counts in T20.', reactions: { '💛': 3, '👏': 2 } },
      ];
      seeds.forEach(appendChat);
    }
  } catch { /* offline */ }
}

function appendChat(m) {
  $('#chatEmpty').hidden = true;
  const msgId = String(m.id || `local-${Date.now()}-${Math.random()}`);
  const li = document.createElement('li');
  li.className = 'chat-item';
  li.dataset.mid = msgId;

  const t = m.created_at ? new Date(m.created_at.replace(' ', 'T') + 'Z') : new Date();
  const hh = String(t.getHours()).padStart(2, '0'), mm = String(t.getMinutes()).padStart(2, '0');
  const tTeam = m.team || (/aus|sydney|perth|mcg/i.test(m.name) ? 'AUS' : 'IND');
  const nameCls = tTeam === 'AUS' ? 'aus' : 'ind';
  const aviColor = m.avatarColor || (tTeam === 'AUS' ? '#fbbf24' : '#38bdf8');

  li.innerHTML = `
    <span class="chat-avi" style="background:${aviColor}" aria-hidden="true">${esc(initials(m.name))}</span>
    <div class="chat-body">
      <div class="chat-meta">
        <span class="chat-name ${nameCls}">${esc(m.name)}</span>
        <span class="chat-team-tag">${esc(tTeam)}</span>
        <span class="chat-time">${hh}:${mm}</span>
      </div>
      <div class="chat-text">${esc(m.text)}</div>
    </div>`;

  renderReactionBar(li, msgId, m.reactions || {});

  const list = $('#chatList');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 90;
  list.appendChild(li);
  state.chatElements.set(msgId, li);
  while (list.children.length > 80) {
    const first = list.firstChild;
    if (first && first.dataset && first.dataset.mid) state.chatElements.delete(first.dataset.mid);
    first.remove();
  }
  if (nearBottom || list.children.length <= 5) list.scrollTop = list.scrollHeight;
}

function startAmbientChatPresence() {
  const typers = ['KabirCricket', 'Chloe_Sydney', 'DevMumbai', 'NoahB_Aus', 'Ananya_BLR', 'Jack_Perth'];
  setInterval(() => {
    state.watchers = Math.max(118, Math.min(240, state.watchers + Math.floor(Math.random() * 7) - 3));
    const el = $('#chatWatchers');
    if (el) el.textContent = String(state.watchers);
  }, 5000);

  setInterval(() => {
    const ty = $('#chatTyping');
    const tn = $('#chatTypingName');
    if (!ty || !tn || state.matchStatus !== 'live') return;
    tn.textContent = typers[Math.floor(Math.random() * typers.length)];
    ty.hidden = false;
    setTimeout(() => { ty.hidden = true; }, 2200);
  }, 12500);
}

// ---------- Ask Mojo (Q&A + Bonus Voice Input) ----------
function askBubble(role, html) {
  const log = $('#askLog');
  const div = document.createElement('div');
  div.className = `ask-bubble ${role}`;
  div.innerHTML = html;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  return div;
}

async function submitAsk(question) {
  if (!state.user) { openAuth(); return; }
  askBubble('user', `<p>${esc(question)}</p>`);
  setMojoMood('thinking', 'Thinking…', 8000);
  const typing = askBubble('bot typing', '<p>Mojo is reading the stored match data…</p>');
  try {
    const { answer, source } = await api(`/api/matches/${state.matchId}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
      signal: AbortSignal.timeout(15000),
    });
    typing.classList.remove('typing');
    typing.innerHTML = `<p>${esc(answer)}</p><span class="source-badge">${source === 'llm' ? 'Mojo AI · match data only' : 'Mojo Local · match data only'}</span>`;
    $('#askLog').scrollTop = $('#askLog').scrollHeight;
    setMojoMood('speaking', 'Got it!', 2400);
  } catch (e) {
    typing.classList.remove('typing');
    typing.innerHTML = `<p>${esc(e.name === 'TimeoutError' ? 'No reply from the server. Check that it is still running, then ask again.' : e.message)}</p>`;
    setMojoMood('idle', '', 0);
  }
}

function initVoiceAsk() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $('#voiceAskBtn');
  if (!SR || !btn) return;
  btn.hidden = false;
  let rec = null;
  let listening = false;
  btn.addEventListener('click', () => {
    if (!state.user) { openAuth(); return; }
    if (listening && rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    listening = true;
    btn.classList.add('listening');
    rec.onresult = (ev) => {
      const text = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : '';
      if (text) {
        $('#askInput').value = text;
        submitAsk(text);
        $('#askInput').value = '';
      }
    };
    rec.onerror = () => { toast('Voice input failed — type your question instead', true); };
    rec.onend = () => { listening = false; btn.classList.remove('listening'); };
    try { rec.start(); } catch { listening = false; btn.classList.remove('listening'); }
  });
}

// ---------- Panels ----------
function openPanel(id) {
  ['askCard', 'chatCard'].forEach(p => { if (p !== id) $('#' + p).classList.remove('open'); });
  $('#' + id).classList.add('open');
  $('#fabBackdrop').hidden = desktop();
  if (id === 'chatCard') {
    state.unread = 0;
    $('#chatBadge').hidden = true;
  }
}
function closePanels() {
  $('#askCard').classList.remove('open');
  $('#chatCard').classList.remove('open');
  $('#fabBackdrop').hidden = true;
  $('#emojiPicker').hidden = true;
  $('#emojiBtn').setAttribute('aria-expanded', 'false');
}

function onMojoClick() {
  setMojoMood('happy', 'Ask me!', 2200);
  openPanel('askCard');
  const card = $('#askCard');
  card.classList.remove('pulse-focus');
  void card.offsetWidth;
  card.classList.add('pulse-focus');
  setTimeout(() => card.classList.remove('pulse-focus'), 1200);
  if (desktop()) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  setTimeout(() => { try { $('#askInput').focus(); } catch {} }, 120);
}

// ---------- Auth ----------
function openAuth() { if (!$('#authDialog').open) $('#authDialog').showModal(); }
let authMode = 'login';
function setAuthMode(mode) {
  authMode = mode;
  $$('.auth-tab').forEach(t => t.classList.toggle('active', t.dataset.mode === mode));
  $('#authName').closest('label').style.display = mode === 'signup' ? 'block' : 'none';
  $('#authTitle').textContent = mode === 'signup' ? 'Join Krikbuzz' : 'Welcome back';
  $('#authError').textContent = '';
}
function onAuthed(user, token) {
  state.user = user;
  state.token = token;
  localStorage.setItem('kb_token', token);
  localStorage.setItem('kb_user', JSON.stringify(user));
  updateAuthUI();
  $('#authDialog').close();
  toast(`Welcome, ${user.name}!`);
  renderPredictPanel();
}
function updateAuthUI() {
  $('#authBtn').textContent = !state.user ? 'Sign in'
    : window.matchMedia('(max-width: 520px)').matches ? state.user.name.trim().split(/\s+/)[0] : state.user.name;
  $('#adminBar').hidden = !(state.user && state.user.role === 'admin');
}

// ---------- Admin ----------
async function simulate(action) {
  try {
    await api(`/api/matches/${state.matchId}/simulate`, { method: 'POST', body: JSON.stringify({ action }) });
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------- Init ----------
function init() {
  setMojoMood('idle', 'Hi! I’m Mojo', 3400);
  setEvent('WAITING', 'waiting', 'for the first delivery', 'new_match', 'LIVE');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  if ('speechSynthesis' in window) {
    state.selectedVoice = pickCommentaryVoice();
    window.speechSynthesis.onvoiceschanged = () => { state.selectedVoice = pickCommentaryVoice(); };
  }
  updateAudioUI('ok');
  $('#audioToggle').addEventListener('click', toggleAudio);
  ['click', 'touchstart', 'keydown'].forEach(ev =>
    document.addEventListener(ev, unlockAudioOnGesture, { once: true, passive: true })
  );

  updateNotifyBtn();
  restoreNotifications().catch(() => {});
  $('#notifyBtn').addEventListener('click', toggleNotifications);
  $('#mojoBtn').addEventListener('click', onMojoClick);
  $$('.drawer-switch').forEach(btn => btn.addEventListener('click', () => openPanel(btn.dataset.switch)));

  $$('.tab').forEach(tab => tab.addEventListener('click', () => {
    $$('.tab').forEach(t => { t.classList.toggle('active', t === tab); t.setAttribute('aria-selected', t === tab); });
    $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `tab-${tab.dataset.tab}`));
    if (tab.dataset.tab === 'predict') { loadLeaderboard(); renderPredictPanel(); }
  }));

  $('#authBtn').addEventListener('click', () => {
    if (state.user) {
      state.user = null; state.token = null;
      localStorage.removeItem('kb_token'); localStorage.removeItem('kb_user');
      updateAuthUI(); renderPredictPanel(); toast('Signed out');
    } else openAuth();
  });
  $$('.auth-tab').forEach(t => t.addEventListener('click', () => setAuthMode(t.dataset.mode)));
  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#authError').textContent = '';
    const payload = { email: $('#authEmail').value, password: $('#authPassword').value };
    if (authMode === 'signup') payload.name = $('#authName').value;
    try {
      const res = await api(`/api/auth/${authMode}`, { method: 'POST', body: JSON.stringify(payload) });
      onAuthed(res.user, res.token);
    } catch (err) {
      $('#authError').textContent = err.message;
    }
  });

  $$('.bucket').forEach(b => b.addEventListener('click', () => submitPrediction(b.dataset.bucket)));

  initEmojiPicker();
  $('#chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.user) { openAuth(); return; }
    const input = $('#chatInput');
    const text = input.value.trim();
    if (!text) return;
    try {
      await api(`/api/matches/${state.matchId}/chat`, { method: 'POST', body: JSON.stringify({ text }) });
      input.value = '';
      $('#emojiPicker').hidden = true;
      $('#emojiBtn').setAttribute('aria-expanded', 'false');
    } catch (err) {
      toast(err.status === 422 ? 'Message blocked by moderation' : err.message, true);
    }
  });
  $('#chatList').addEventListener('click', (e) => {
    const btn = e.target.closest('.react-chip');
    if (!btn) return;
    sendReaction(btn.dataset.mid, btn.dataset.em, btn);
  });

  $('#askForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#askInput');
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    await submitAsk(q);
  });
  $$('.ask-chip').forEach(chip => chip.addEventListener('click', () => {
    if (!state.user) { openAuth(); return; }
    submitAsk(chip.dataset.q);
  }));
  initVoiceAsk();

  $('#chatFab').addEventListener('click', () => openPanel('chatCard'));
  $('#fabBackdrop').addEventListener('click', closePanels);
  $$('.rail-close').forEach(b => b.addEventListener('click', closePanels));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closePanels();
      if ($('#resultsDialog').open) $('#resultsDialog').close();
    }
  });

  const resDlg = $('#resultsDialog');
  $('#openResultsBtn').addEventListener('click', () => {
    if (state.lastAwards) showResultsDialog(state.lastAwards);
    else refreshScoreboard();
  });
  $('#closeResultsBtn').addEventListener('click', () => resDlg.close());
  $('#resultsDoneBtn').addEventListener('click', () => resDlg.close());
  resDlg.addEventListener('click', (e) => { if (e.target === resDlg) resDlg.close(); });

  $$('#adminBar [data-sim]').forEach(b => b.addEventListener('click', () => simulate(b.dataset.sim)));

  setAuthMode('login');
  updateAuthUI();
  loadAiStatus();
  refreshScoreboard();
  loadChatHistory();
  loadLeaderboard();
  renderThisOver();
  startAmbientChatPresence();
  refreshScoreboard().finally(connect); // learn where this game starts first
}

document.addEventListener('DOMContentLoaded', init);