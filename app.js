'use strict';

/* ───────── สถานะ ───────── */
const STORE_KEY = 'vinyl.state.v1';
const THEMES = [
  { id: 'midnight', name: 'Midnight', bg: '#171a21', dot: '#ff7a3d' },
  { id: 'walnut',   name: 'Walnut',   bg: '#7a4c2c', dot: '#f2c14e' },
  { id: 'cream',    name: 'Cream',    bg: '#f4ede1', dot: '#d6452b' },
  { id: 'sage',     name: 'Sage',     bg: '#d5dfd0', dot: '#2f6b4f' },
  { id: 'rose',     name: 'Rose',     bg: '#6a3549', dot: '#ff8fab' },
];

const state = {
  queue: [],          // { id, title, author, bad }
  index: -1,
  shuffle: false,
  repeat: 'off',      // off | all | one
  theme: 'midnight',
  accent: '',         // สีเน้นที่ผู้ใช้เลือกเอง ('' = ใช้ของธีม)
  apiKey: '',
  clientId: '',       // Google OAuth Client ID (ใส่ในตั้งค่า หรือกำหนดใน config.js)
  full: false,        // โหมดขยายเครื่องเล่นเต็มจอ
};

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      Object.assign(state, saved);
      if (!Array.isArray(state.queue)) state.queue = [];
      state.queue = state.queue.filter(t => t && /^[\w-]{11}$/.test(t.id));
      state.queue.forEach(t => { delete t.bad; });
      if (state.index >= state.queue.length) state.index = state.queue.length - 1;
    }
  } catch { /* เริ่มใหม่ด้วยค่าเริ่มต้น */ }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* ไม่มีที่เก็บก็ใช้ต่อได้ */ }
}

/* ───────── ตัวช่วย ───────── */
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const fmt = s => {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
const thumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
const decode = html => { const t = document.createElement('textarea'); t.innerHTML = html; return t.value; };
const cleanAuthor = a => (a || '').replace(/\s*-\s*Topic$/i, '');

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/* ───────── อ่านลิงก์ YouTube / YouTube Music ───────── */
function parseInput(text) {
  text = text.trim();
  if (/^[\w-]{11}$/.test(text) && /[\d_-]|[a-z][A-Z]|[A-Z][a-z]/.test(text) && !/^[a-z]+$/i.test(text)) {
    return { video: text };
  }
  let url;
  try { url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text); } catch { return null; }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    return /^[\w-]{11}$/.test(id) ? { video: id, list: url.searchParams.get('list') || undefined } : null;
  }
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
  const out = {};
  const v = url.searchParams.get('v');
  const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/);
  if (v && /^[\w-]{11}$/.test(v)) out.video = v; else if (m) out.video = m[1];
  const list = url.searchParams.get('list');
  if (list && /^[\w-]{10,}$/.test(list)) out.list = list;
  return out.video || out.list ? out : null;
}

/* ───────── YouTube Player ───────── */
// YouTube ไม่ยอมเล่นเพลงค่ายเพลงเมื่อหน้าเว็บถูกเปิดผ่านเลข IP ตรง ๆ ต้องเปิดผ่านชื่อเครื่อง (.local) หรือโดเมนจริง
const ON_IP_HOST = /^\d{1,3}(\.\d{1,3}){3}$/.test(location.hostname);
const IP_HOST_MSG = 'เปิดผ่านเลข IP แล้ว YouTube จะบล็อกเพลงส่วนใหญ่ — ให้เปิดด้วยลิงก์ที่ลงท้าย .local ตามที่หน้าต่าง start.command แสดง';
let player = null, playerReady = false;
let playing = false;
let wantPlay = false;       // ผู้ใช้สั่งเล่นแล้ว แต่เครื่องเล่นยังไม่เริ่ม
let hintTimer = null;
let adPlaying = false;      // YouTube กำลังเล่นโฆษณาก่อนเพลง (สถานะยังไม่เริ่ม แต่เวลาเดิน)
let adSeenAt = -1e9, lastPollTime = 0;
const HINT_TAP = 'แตะปุ่มเล่นบนจอนี้ 1 ครั้งเพื่อเริ่มเสียง';
const HINT_AD = 'โฆษณาจาก YouTube — เพลงจะเริ่มต่อเอง';
let errorStreak = 0;

window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('yt', {
    width: '100%', height: '100%',
    playerVars: { playsinline: 1, rel: 0, origin: location.origin },
    events: {
      onReady: () => {
        playerReady = true;
        const cur = state.queue[state.index];
        if (cur) player.cueVideoById(cur.id);
      },
      onStateChange: onPlayerState,
      onError: onPlayerError,
    },
  });
};

function loadYouTubeApi() {
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  s.onerror = () => toast('โหลดตัวเล่น YouTube ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วเปิดใหม่', 6000);
  document.head.appendChild(s);
}

function onPlayerState(e) {
  const S = YT.PlayerState;
  if (e.data === S.PLAYING) {
    playing = true; wantPlay = false; errorStreak = 0;
    clearTimeout(hintTimer); $('hint').hidden = true;
    fillMetaFromPlayer();
  } else if (e.data === S.BUFFERING) {
    // คงสถานะเดิมไว้ระหว่างโหลด
  } else if (e.data === S.ENDED) {
    playing = false;
    next(true);
  } else {
    playing = false;
  }
  renderTransport();
}

function onPlayerError(e) {
  const cur = state.queue[state.index];
  if (cur) cur.bad = true;
  errorStreak++;
  renderList();
  const blocked = e.data === 101 || e.data === 150;
  if (blocked && ON_IP_HOST) toast(IP_HOST_MSG, 9000);
  else toast(blocked ? 'เพลงนี้เจ้าของไม่อนุญาตให้เล่นนอก YouTube — ข้ามไปเพลงถัดไป'
                     : 'เล่นเพลงนี้ไม่ได้ — ข้ามไปเพลงถัดไป');
  if (errorStreak < state.queue.length) next(true);
  else { playing = false; wantPlay = false; renderTransport(); }
}

function fillMetaFromPlayer() {
  const cur = state.queue[state.index];
  if (!cur || !player.getVideoData) return;
  const d = player.getVideoData() || {};
  if (d.video_id && d.video_id !== cur.id) return;
  let changed = false;
  if (d.title && cur.title !== d.title && !cur.title) { cur.title = d.title; changed = true; }
  if (d.author && !cur.author) { cur.author = cleanAuthor(d.author); changed = true; }
  if (changed) { save(); renderNow(); renderList(); }
}

function requestPlay() {
  if (!playerReady) { toast('กำลังเตรียมตัวเล่น รอสักครู่…'); return; }
  wantPlay = true;
  player.playVideo();
  clearTimeout(hintTimer);
  // iPad บางครั้งต้องให้แตะที่ตัววิดีโอเองครั้งแรก จึงขึ้นคำแนะนำถ้ายังไม่เริ่มเล่น
  hintTimer = setTimeout(() => {
    const st = player.getPlayerState();
    if (wantPlay && !adPlaying && st !== YT.PlayerState.PLAYING && st !== YT.PlayerState.BUFFERING) {
      $('hint').textContent = HINT_TAP; $('hint').hidden = false;
    }
  }, 2200);
}

function playIndex(i, autoplay = true) {
  if (i < 0 || i >= state.queue.length) return;
  state.index = i;
  save();
  renderNow(); renderList();
  $('seek').value = 0; setSeekFill(0);
  $('cur').textContent = '0:00'; $('dur').textContent = '0:00';
  if (!playerReady) return;
  if (autoplay) {
    wantPlay = true;
    player.loadVideoById(state.queue[i].id);
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => {
      const st = player.getPlayerState();
      if (wantPlay && !adPlaying && st !== YT.PlayerState.PLAYING && st !== YT.PlayerState.BUFFERING) {
      $('hint').textContent = HINT_TAP; $('hint').hidden = false;
    }
    }, 2500);
  } else {
    player.cueVideoById(state.queue[i].id);
  }
}

function togglePlay() {
  if (!state.queue.length) { $('addInput').focus(); toast('เลือกเพลงจาก “คลังของฉัน” หรือค้นหาเพลงก่อนนะ'); return; }
  if (state.index < 0) { playIndex(0); return; }
  if (!playerReady) { toast('กำลังเตรียมตัวเล่น รอสักครู่…'); return; }
  if (playing) { wantPlay = false; player.pauseVideo(); }
  else requestPlay();
}

function next(auto = false) {
  const n = state.queue.length;
  if (!n) return;
  if (auto && state.repeat === 'one') { player.seekTo(0, true); player.playVideo(); return; }
  let i;
  if (state.shuffle && n > 1) {
    do { i = Math.floor(Math.random() * n); } while (i === state.index);
  } else {
    i = state.index + 1;
    if (i >= n) {
      if (auto && state.repeat === 'off') { playing = false; wantPlay = false; renderTransport(); return; }
      i = 0;
    }
  }
  playIndex(i);
}

function prev() {
  if (!state.queue.length) return;
  if (playerReady && player.getCurrentTime && player.getCurrentTime() > 3) { player.seekTo(0, true); return; }
  playIndex(state.index > 0 ? state.index - 1 : state.queue.length - 1);
}

/* ───────── เพิ่มเพลง ───────── */
async function fetchMeta(track) {
  if (track.title) return;
  try {
    const u = 'https://www.youtube.com/oembed?format=json&url=' +
      encodeURIComponent('https://www.youtube.com/watch?v=' + track.id);
    const r = await fetch(u);
    if (!r.ok) return;
    const j = await r.json();
    track.title = j.title || track.title;
    track.author = cleanAuthor(j.author_name) || track.author;
  } catch { /* ไม่มีชื่อก็ยังเล่นได้ */ }
}

async function fetchMetaAll(tracks) {
  let i = 0, dirty = 0;
  const worker = async () => {
    while (i < tracks.length) {
      const t = tracks[i++];
      await fetchMeta(t);
      if (++dirty % 6 === 0) { renderList(); renderNow(); }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  save(); renderList(); renderNow();
}

function addTracks(tracks, { play = false } = {}) {
  const have = new Set(state.queue.map(t => t.id));
  const fresh = tracks.filter(t => !have.has(t.id) && have.add(t.id));
  const firstNew = state.queue.length;
  state.queue.push(...fresh);
  save();
  showQueue();
  if (fresh.length) {
    if (play || state.index < 0) playIndex(firstNew);
    fetchMetaAll(fresh);
  } else if (tracks.length) {
    const i = state.queue.findIndex(t => t.id === tracks[0].id);
    if (play && i >= 0) playIndex(i);
  }
  return fresh.length;
}

// ดึงรายการเพลงของเพลย์ลิสต์ด้วยตัวเล่นสำรอง (ไม่ต้องใช้ API key)
function playlistIdsViaPlayer(listId) {
  return new Promise(resolve => {
    if (!window.YT || !YT.Player) { resolve([]); return; }
    const host = el('div');
    $('helper').appendChild(host);
    let done = false, p = null, iv = null, to = null;
    const finish = ids => {
      if (done) return;
      done = true;
      clearInterval(iv); clearTimeout(to);
      try { p.destroy(); } catch { /* ถูกลบไปแล้ว */ }
      $('helper').textContent = '';
      resolve(ids || []);
    };
    p = new YT.Player(host, {
      width: 200, height: 200,
      playerVars: { listType: 'playlist', list: listId, playsinline: 1, origin: location.origin },
      events: { onError: () => finish([]) },
    });
    iv = setInterval(() => {
      try {
        const l = p.getPlaylist && p.getPlaylist();
        if (l && l.length) finish(l.slice());
      } catch { /* ยังไม่พร้อม */ }
    }, 300);
    to = setTimeout(() => finish([]), 9000);
  });
}

async function addFromLink(parsed) {
  if (parsed.list) {
    toast('กำลังดึงเพลย์ลิสต์…', 9000);
    let tracks = [];
    if (state.apiKey || hasToken()) {
      try { tracks = await playlistViaApi(parsed.list); } catch { tracks = []; }
    }
    if (!tracks.length) tracks = (await playlistIdsViaPlayer(parsed.list)).map(id => ({ id }));
    if (tracks.length) {
      if (parsed.video) {             // เริ่มจากเพลงที่ลิงก์ชี้อยู่
        const k = tracks.findIndex(t => t.id === parsed.video);
        if (k > 0) tracks = tracks.slice(k).concat(tracks.slice(0, k));
      }
      const n = addTracks(tracks, { play: true });
      toast(n ? `เพิ่ม ${n} เพลงจากเพลย์ลิสต์แล้ว` : 'เพลงในเพลย์ลิสต์นี้อยู่ในคิวแล้ว');
      return;
    }
    if (!parsed.video) {
      toast('ดึงเพลย์ลิสต์ไม่ได้ — ตรวจว่าเพลย์ลิสต์ตั้งเป็น “สาธารณะ” หรือ “ไม่เป็นสาธารณะ (มีลิงก์)”', 6000);
      return;
    }
  }
  const n = addTracks([{ id: parsed.video }], { play: true });
  toast(n ? 'เพิ่มเพลงแล้ว' : 'เพลงนี้อยู่ในคิวแล้ว');
}

/* ───────── ค้นหา (ใช้การล็อกอิน Google หรือ API key) ───────── */
let view = 'queue';       // queue | library | playlist | results | needkey
let results = [];
let lastQuery = '';

async function search(q) {
  lastQuery = q;
  if (!state.apiKey && !hasToken()) {
    // เคยเชื่อมต่อแล้วแต่หมดอายุ: ต่ออายุแล้วกลับมาค้นหาต่อให้เอง
    if (lib.playlists.length && clientId() && canOAuth()) { reconnect({ type: 'search', q }); return; }
    view = 'needkey'; renderList(); return;
  }
  try {
    const j = await ytApi('search', {
      part: 'snippet', type: 'video', videoCategoryId: '10', videoEmbeddable: 'true', maxResults: '20', q,
    });
    results = (j.items || []).filter(it => it.id && it.id.videoId).map(it => ({
      id: it.id.videoId,
      title: decode(it.snippet.title),
      author: cleanAuthor(decode(it.snippet.channelTitle)),
    }));
    view = 'results';
    renderList();
  } catch (e) {
    apiToast(e, 'ค้นหาไม่ได้');
  }
}

function showQueue() { view = 'queue'; renderList(); }

/* ───────── วาดหน้าจอ ───────── */
function renderNow() {
  const cur = state.queue[state.index];
  $('title').textContent = cur ? (cur.title || 'กำลังโหลดชื่อเพลง…') : 'ยังไม่มีเพลง';
  $('artist').textContent = cur ? (cur.author || 'YouTube Music') : 'เลือกเพลงจากคลังของฉัน หรือค้นหาด้านล่าง';
  const img = $('labelImg');
  if (cur) {
    if (img.dataset.id !== cur.id) { img.dataset.id = cur.id; img.src = thumb(cur.id); }
    img.hidden = false;
  } else {
    img.hidden = true; img.removeAttribute('src'); delete img.dataset.id;
  }
}

function renderTransport() {
  const active = playing || wantPlay;
  // ไอคอนเป็น SVG ซึ่งไม่มี property .hidden จึงต้องสลับที่ attribute โดยตรง
  $('icoPlay').toggleAttribute('hidden', active);
  $('icoPause').toggleAttribute('hidden', !active);
  $('led').classList.toggle('on', playing);
  $('shuffle').setAttribute('aria-pressed', String(state.shuffle));
  $('repeat').setAttribute('aria-pressed', String(state.repeat !== 'off'));
  $('repOne').hidden = state.repeat !== 'one';
  syncWakeLock();
}

// กันจอ iPad ดับระหว่างเพลงเล่น (ใช้ได้เฉพาะเมื่อเปิดผ่าน https)
let wakeLock = null;
async function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    if (playing && !wakeLock && document.visibilityState === 'visible') {
      const w = await navigator.wakeLock.request('screen');
      wakeLock = w;
      w.addEventListener('release', () => { if (wakeLock === w) wakeLock = null; });
    } else if (!playing && wakeLock) {
      const w = wakeLock; wakeLock = null;
      await w.release();
    }
  } catch { /* ระบบไม่อนุญาตก็ปล่อยให้จอทำงานตามปกติ */ }
}
document.addEventListener('visibilitychange', syncWakeLock);

function trackRow(t, { current = false, mode, onPick }) {
  const row = el('div', 'item' + (current ? ' current' : '') + (t.bad ? ' bad' : ''));
  const main = el('button', 'item-main');
  main.type = 'button';
  const im = el('img', 'thumb');
  im.loading = 'lazy'; im.alt = ''; im.src = thumb(t.id);
  const tx = el('div', 'item-text');
  tx.append(el('div', 'item-title', t.title || 'กำลังโหลดชื่อเพลง…'),
            el('div', 'item-sub', t.bad ? 'เล่นนอก YouTube ไม่ได้' : (t.author || 'YouTube Music')));
  main.append(im, tx);
  row.append(main);
  if (mode === 'queue') {
    main.addEventListener('click', () => playIndex(state.queue.indexOf(t)));
    const rm = el('button', 'item-btn', '✕');
    rm.type = 'button'; rm.setAttribute('aria-label', 'เอาออกจากคิว');
    rm.addEventListener('click', () => removeAt(state.queue.indexOf(t)));
    row.append(rm);
  } else {
    main.addEventListener('click', onPick || (() => { addTracks([{ ...t }], { play: true }); }));
    const add = el('button', 'item-btn add-one', '+');
    add.type = 'button'; add.setAttribute('aria-label', 'เพิ่มต่อท้ายคิว');
    add.addEventListener('click', () => {
      const had = state.queue.some(x => x.id === t.id);
      if (!had) { state.queue.push({ ...t }); save(); }
      toast(had ? 'อยู่ในคิวแล้ว' : 'เพิ่มต่อท้ายคิวแล้ว', 1500);
      add.textContent = '✓';
    });
    row.append(add);
  }
  return row;
}

function setHead({ tabs = false, title = '', action = '' }) {
  $('tabs').hidden = !tabs;
  const t = $('listTitle'); t.hidden = tabs; t.textContent = title;
  const a = $('listAction'); a.hidden = !action; a.textContent = action;
  delete a.dataset.confirm;
  $('tabQueue').textContent = state.queue.length ? `คิวเพลง · ${state.queue.length}` : 'คิวเพลง';
  document.querySelectorAll('#tabs .tab').forEach(b => b.setAttribute('aria-selected', String(b.dataset.view === view)));
}

function renderList() {
  const list = $('list');
  list.textContent = '';
  if (renderLibraryView(list)) return;
  if (view === 'library' || view === 'playlist') view = 'queue';
  if (view === 'results') {
    setHead({ title: `ผลค้นหา “${lastQuery}”`, action: 'กลับไปคิว' });
    if (!results.length) list.append(el('div', 'empty', 'ไม่พบเพลงที่ตรงกับคำค้น'));
    results.forEach(t => list.append(trackRow(t, { mode: 'results' })));
    return;
  }
  if (view === 'needkey') {
    setHead({ title: 'ค้นหา', action: 'กลับไปคิว' });
    const box = el('div', 'empty');
    const canConnect = canOAuth() && clientId();
    box.append(el('b', null, canConnect ? 'เชื่อมต่อบัญชี Google ก่อนจึงจะค้นหาในแอปได้' : 'การค้นหาในแอปต้องเชื่อมต่อบัญชี Google หรือใส่ API key ก่อน'),
               document.createTextNode(canConnect ? ' หรือ ' : ' (ตั้งได้ที่ปุ่ม ⚙︎ มุมขวาบน) หรือ '));
    const a = el('a', null, `เปิด YouTube Music ค้นหา “${lastQuery}”`);
    a.href = 'https://music.youtube.com/search?q=' + encodeURIComponent(lastQuery);
    a.target = '_blank'; a.rel = 'noopener';
    box.append(a, document.createTextNode(' แล้วกด แชร์ → คัดลอกลิงก์ มาวางในช่องด้านบน'));
    list.append(box);
    if (canConnect) list.append(bigButton('เชื่อมต่อ YouTube Music', () => reconnect({ type: 'search', q: lastQuery })));
    return;
  }
  setHead({ tabs: true, action: state.queue.length ? 'ล้างคิว' : '' });
  if (!state.queue.length) {
    const box = el('div', 'empty');
    box.append(el('b', null, 'คิวยังว่างอยู่'));
    const ol = el('ol');
    ['เปิดแท็บ “คลังของฉัน” เพื่อเล่นเพลย์ลิสต์และเพลงที่ถูกใจจากบัญชีของคุณ',
     'พิมพ์ชื่อเพลงในช่องด้านบนเพื่อค้นหา',
     'หรือวางลิงก์เพลง/เพลย์ลิสต์จาก YouTube Music'].forEach(t => ol.append(el('li', null, t)));
    box.append(ol);
    list.append(box);
    return;
  }
  state.queue.forEach((t, i) => list.append(trackRow(t, { current: i === state.index, mode: 'queue' })));
  const cur = list.querySelector('.current');
  if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
}

function removeAt(i) {
  if (i < 0) return;
  const wasCurrent = i === state.index;
  state.queue.splice(i, 1);
  if (i < state.index) state.index--;
  if (wasCurrent) {
    if (!state.queue.length) {
      state.index = -1; wantPlay = false;
      if (playerReady) player.stopVideo();
    } else {
      state.index = Math.min(i, state.queue.length - 1);
      const keep = playing || wantPlay;
      save(); playIndex(state.index, keep);
    }
  }
  save(); renderNow(); renderList(); renderTransport();
}

function clearQueue() {
  state.queue = []; state.index = -1; wantPlay = false; playing = false;
  if (playerReady) player.stopVideo();
  save(); renderNow(); renderList(); renderTransport();
  $('seek').value = 0; setSeekFill(0); $('cur').textContent = '0:00'; $('dur').textContent = '0:00';
}

/* ───────── โหมดขยาย ───────── */
function applyFull() {
  document.body.classList.toggle('full', !!state.full);
  $('icoExpand').toggleAttribute('hidden', !!state.full);
  $('icoShrink').toggleAttribute('hidden', !state.full);
  const b = $('fullBtn');
  b.setAttribute('aria-pressed', String(!!state.full));
  b.setAttribute('aria-label', state.full ? 'ย่อเครื่องเล่นกลับ' : 'ขยายเครื่องเล่นเต็มจอ');
}
function toggleFull() { state.full = !state.full; save(); applyFull(); }

/* ───────── ธีม ───────── */
function applyTheme() {
  const root = document.documentElement;
  root.dataset.theme = state.theme;
  if (state.accent) {
    root.style.setProperty('--accent', state.accent);
    root.style.setProperty('--on-accent', luminance(state.accent) > 0.5 ? '#1a1206' : '#ffffff');
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--on-accent');
  }
  const cs = getComputedStyle(root);
  $('accent').value = state.accent || cs.getPropertyValue('--accent').trim();
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = cs.getPropertyValue('--bg1').trim();
  document.querySelectorAll('.swatch').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === state.theme)));
}
function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => {
    v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function buildThemes() {
  const box = $('themes');
  THEMES.forEach(t => {
    const b = el('button', 'swatch');
    b.type = 'button'; b.dataset.id = t.id;
    const i = el('i'); i.style.background = t.bg; i.style.setProperty('--dot', t.dot);
    b.append(i, el('span', null, t.name));
    b.addEventListener('click', () => { state.theme = t.id; state.accent = ''; save(); applyTheme(); });
    box.append(b);
  });
}

/* ───────── แอนิเมชันแผ่นเสียงและเข็ม ───────── */
const ARM_REST = 6.3, ARM_START = 19.2, ARM_END = 41.3;   // องศา: พัก / ร่องนอก / ร่องใน
const SPIN = 200;                                          // 33⅓ รอบต่อนาที = 200°/วินาที
let discAngle = 0, spinVel = 0, armAngle = ARM_REST;
let lastFrame = 0, lastPoll = 0, progress = 0;
let seeking = false;
const drag = { on: false, last: 0, total: 0, moved: 0 };

function setSeekFill(p) { $('seek').style.setProperty('--p', (p * 100).toFixed(2) + '%'); }

function frame(ts) {
  const dt = Math.min(0.05, (ts - lastFrame) / 1000 || 0);
  lastFrame = ts;

  if (!drag.on) {
    const target = playing ? SPIN : 0;
    spinVel += (target - spinVel) * Math.min(1, dt * (playing ? 2.2 : 3));
    discAngle = (discAngle + spinVel * dt) % 360;
  }
  $('disc').style.transform = `rotate(${discAngle.toFixed(2)}deg)`;

  if (ts - lastPoll > 250) {
    lastPoll = ts;
    if (playerReady && player.getDuration) {
      const d = player.getDuration() || 0;
      let c = player.getCurrentTime() || 0;
      // ระหว่างโฆษณา ตัวเล่นรายงานว่า "ยังไม่เริ่ม" (-1) แต่เวลาเดินอยู่
      const st = player.getPlayerState ? player.getPlayerState() : 0;
      if (wantPlay && st === -1 && c > 0.3 && c !== lastPollTime) adSeenAt = ts;
      lastPollTime = c;
      const ad = wantPlay && st === -1 && ts - adSeenAt < 1500;
      if (ad !== adPlaying) {
        adPlaying = ad;
        if (ad) { clearTimeout(hintTimer); $('hint').textContent = HINT_AD; $('hint').hidden = false; }
        else if ($('hint').textContent === HINT_AD) $('hint').hidden = true;
      }
      if (adPlaying) c = 0;
      progress = d > 0 ? Math.min(1, c / d) : 0;
      if (!seeking) {
        $('seek').value = Math.round(progress * 1000);
        setSeekFill(progress);
        $('cur').textContent = fmt(c);
      }
      $('dur').textContent = fmt(d);
    }
  }

  const onRecord = playing || drag.on;
  let armTarget = onRecord ? ARM_START + (ARM_END - ARM_START) * progress : ARM_REST;
  if (playing) armTarget += Math.sin(ts / 420) * 0.18;     // เข็มสั่นเบา ๆ ตามร่องแผ่น
  armAngle += (armTarget - armAngle) * Math.min(1, dt * 4);
  $('armG').setAttribute('transform', `rotate(${armAngle.toFixed(2)} 520 80)`);

  requestAnimationFrame(frame);
}

function pointerAngle(e) {
  const r = $('vinyl').getBoundingClientRect();
  return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180 / Math.PI;
}
function bindVinyl() {
  const v = $('vinyl');
  v.addEventListener('pointerdown', e => {
    drag.on = true; drag.last = pointerAngle(e); drag.total = 0; drag.moved = 0;
    v.setPointerCapture(e.pointerId);
  });
  v.addEventListener('pointermove', e => {
    if (!drag.on) return;
    const a = pointerAngle(e);
    let d = a - drag.last;
    if (d > 180) d -= 360; else if (d < -180) d += 360;
    drag.last = a; drag.total += d; drag.moved += Math.abs(d);
    discAngle = (discAngle + d) % 360;
  });
  const end = () => {
    if (!drag.on) return;
    drag.on = false;
    if (drag.moved < 6) { togglePlay(); return; }
    // หมุน 1 รอบ = กรอ 10 วินาที
    if (playerReady && state.index >= 0 && player.getDuration && player.getDuration() > 0) {
      const t = Math.max(0, Math.min(player.getDuration() - 1, player.getCurrentTime() + drag.total / 360 * 10));
      player.seekTo(t, true);
    }
  };
  v.addEventListener('pointerup', end);
  v.addEventListener('pointercancel', () => { drag.on = false; });
}

/* ───────── ผูกปุ่มต่าง ๆ ───────── */
function bindUi() {
  $('play').addEventListener('click', togglePlay);
  $('power').addEventListener('click', togglePlay);
  $('fullBtn').addEventListener('click', toggleFull);
  $('armG').addEventListener('click', togglePlay);
  $('next').addEventListener('click', () => next(false));
  $('prev').addEventListener('click', prev);
  $('shuffle').addEventListener('click', () => { state.shuffle = !state.shuffle; save(); renderTransport(); });
  $('repeat').addEventListener('click', () => {
    state.repeat = { off: 'all', all: 'one', one: 'off' }[state.repeat] || 'off';
    save(); renderTransport();
    toast({ off: 'ปิดเล่นซ้ำ', all: 'เล่นซ้ำทั้งคิว', one: 'เล่นซ้ำเพลงเดียว' }[state.repeat], 1400);
  });

  const seek = $('seek');
  seek.addEventListener('input', () => {
    seeking = true;
    const p = seek.value / 1000;
    setSeekFill(p);
    if (playerReady && player.getDuration) $('cur').textContent = fmt(p * (player.getDuration() || 0));
  });
  seek.addEventListener('change', () => {
    if (playerReady && player.getDuration && player.getDuration() > 0) {
      player.seekTo(seek.value / 1000 * player.getDuration(), true);
    }
    seeking = false;
  });

  $('addForm').addEventListener('submit', async e => {
    e.preventDefault();
    const input = $('addInput'), btn = $('addBtn');
    const text = input.value.trim();
    if (!text) return;
    btn.disabled = true;
    try {
      const parsed = parseInput(text);
      if (parsed) { await addFromLink(parsed); input.value = ''; }
      else if (/^https?:\/\//i.test(text)) toast('ลิงก์นี้ไม่ใช่ลิงก์ YouTube หรือ YouTube Music');
      else await search(text);
    } finally {
      btn.disabled = false;
      input.blur();
    }
  });

  $('listAction').addEventListener('click', () => {
    if (libraryHeadAction()) return;
    if (view !== 'queue') { showQueue(); return; }
    const b = $('listAction');
    if (b.dataset.confirm) { delete b.dataset.confirm; clearQueue(); return; }
    b.dataset.confirm = '1'; b.textContent = 'แตะอีกครั้งเพื่อยืนยัน';
    setTimeout(() => { if (b.dataset.confirm) renderList(); }, 2500);
  });
  document.querySelectorAll('#tabs .tab').forEach(b => {
    b.addEventListener('click', () => { view = b.dataset.view; renderList(); });
  });

  const dlg = $('settings');
  $('openSettings').addEventListener('click', () => {
    $('apiKey').value = state.apiKey;
    $('clientId').value = state.clientId;
    renderAccount();
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  });
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => {
    state.apiKey = $('apiKey').value.trim();
    state.clientId = $('clientId').value.trim();
    save(); renderList();
  });
  $('signOut').addEventListener('click', signOut);
  $('accent').addEventListener('input', e => { state.accent = e.target.value; save(); applyTheme(); });
  $('accentReset').addEventListener('click', () => { state.accent = ''; save(); applyTheme(); });

  document.addEventListener('keydown', e => {
    if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowRight') next(false);
    else if (e.code === 'ArrowLeft') prev();
    else if (e.code === 'KeyF') toggleFull();
    else if (e.code === 'Escape' && state.full) toggleFull();
  });
}

/* ───────── เริ่มทำงาน ───────── */
load();
buildThemes();
applyTheme();
applyFull();
bindUi();
bindVinyl();
renderNow(); renderList(); renderTransport();
initLibrary();
requestAnimationFrame(frame);
loadYouTubeApi();
if (ON_IP_HOST) toast(IP_HOST_MSG, 9000);
// เติมชื่อเพลงที่ยังไม่มี (เช่น เพิ่มไว้ตอนออฟไลน์)
fetchMetaAll(state.queue.filter(t => !t.title));
