'use strict';
/* ───────── คลังเพลงของฉัน: ล็อกอิน Google แล้วดึงเพลย์ลิสต์จากบัญชี YouTube / YouTube Music ─────────
   ไฟล์นี้ถูกโหลดก่อน app.js และใช้ตัวแปร/ฟังก์ชันของ app.js (state, $, el, toast, renderList …) ตอนถูกเรียกเท่านั้น */

const LIB_KEY = 'vinyl.lib.v1';
const AUTH_KEY = 'vinyl.auth.v1';
const OAUTH_STATE_KEY = 'vinyl.oauth.state';
const OAUTH_SILENT_KEY = 'vinyl.oauth.silent';
const PENDING_KEY = 'vinyl.pending';
const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';   // อ่านอย่างเดียว แก้ไขบัญชีไม่ได้
const LIKED = 'LIKED';

const lib = { playlists: [], tracks: {}, fetchedAt: 0 };
let auth = { token: '', exp: 0 };
let libBusy = false;
let openPl = null;        // เพลย์ลิสต์ที่กำลังเปิดดู
let plBusy = false;

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ไม่มีที่เก็บ */ } },
};
function saveAuth() { store.set(AUTH_KEY, auth); }
function saveLib() {
  if (store.set(LIB_KEY, lib)) return;
  // ที่เก็บเต็ม: เก็บเฉพาะรายชื่อเพลย์ลิสต์ไว้ รายการเพลงค่อยดึงใหม่
  store.set(LIB_KEY, { playlists: lib.playlists, tracks: {}, fetchedAt: lib.fetchedAt });
}

function clientId() {
  return ((state.clientId || '') || (window.VINYL_CONFIG && window.VINYL_CONFIG.googleClientId) || '').trim();
}
// Google อนุญาตให้ล็อกอินจากเว็บ https หรือ localhost เท่านั้น (ที่อยู่ .local ใช้ไม่ได้)
function canOAuth() {
  return location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
}
function hasToken() { return !!auth.token && Date.now() < auth.exp - 60000; }
function redirectUri() { return location.origin + location.pathname.replace(/index\.html$/, ''); }

/* ───────── ล็อกอิน (OAuth แบบ redirect — ใช้ได้ทั้งใน Safari และแอปบนหน้าโฮม) ───────── */
function signIn({ silent = false } = {}) {
  if (!canOAuth()) { toast('การล็อกอิน Google ใช้ได้เมื่อเปิดแอปผ่านลิงก์ออนไลน์ (https) เท่านั้น', 5000); return; }
  if (!clientId()) { toast('ยังไม่ได้ใส่ Google Client ID — เปิดตั้งค่าเพื่อใส่ก่อน', 5000); return; }
  const nonce = Array.from(crypto.getRandomValues(new Uint32Array(3)), n => n.toString(36)).join('');
  store.set(OAUTH_STATE_KEY, nonce);
  if (silent) store.set(OAUTH_SILENT_KEY, 1); else store.del(OAUTH_SILENT_KEY);
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  const p = {
    client_id: clientId(), redirect_uri: redirectUri(), response_type: 'token',
    scope: SCOPE, include_granted_scopes: 'true', state: nonce,
  };
  if (silent) p.prompt = 'none';     // เคยอนุญาตแล้ว: ต่ออายุโดยไม่ต้องกดอะไร
  u.search = new URLSearchParams(p);
  location.assign(u);
}

// ทำงานต่อจากที่ค้างไว้หลังกลับมาจากหน้า Google
function reconnect(pending) {
  if (pending) store.set(PENDING_KEY, pending);
  signIn({ silent: lib.playlists.length > 0 });
}

function signOut() {
  const t = auth.token;
  auth = { token: '', exp: 0 };
  lib.playlists = []; lib.tracks = {}; lib.fetchedAt = 0;
  store.del(AUTH_KEY); store.del(LIB_KEY); store.del(PENDING_KEY);
  openPl = null;
  if (t) {
    fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    }).catch(() => { /* ยกเลิกสิทธิ์ไม่สำเร็จก็ยังลบข้อมูลในเครื่องแล้ว */ });
  }
  toast('ออกจากระบบ Google แล้ว');
  if (view === 'playlist') view = 'library';
  renderList(); renderAccount();
}

function consumeOAuthRedirect() {
  const h = location.hash.slice(1);
  if (!/(^|&)(access_token|error)=/.test(h)) return null;
  const p = new URLSearchParams(h);
  history.replaceState(null, '', location.pathname + location.search);
  const want = store.get(OAUTH_STATE_KEY); store.del(OAUTH_STATE_KEY);
  const silent = !!store.get(OAUTH_SILENT_KEY); store.del(OAUTH_SILENT_KEY);
  if (!want || p.get('state') !== want) { toast('การเชื่อมต่อ Google ไม่สมบูรณ์ ลองใหม่อีกครั้ง', 5000); return 'bad'; }
  const err = p.get('error');
  if (err) {
    if (silent) { signIn(); return 'redirecting'; }      // ต่ออายุเงียบ ๆ ไม่ได้ ให้ล็อกอินแบบปกติ
    store.del(PENDING_KEY);
    toast(err === 'access_denied' ? 'ยกเลิกการเชื่อมต่อแล้ว' : 'เชื่อมต่อ Google ไม่สำเร็จ: ' + err, 5000);
    return 'error';
  }
  if (!(p.get('scope') || '').includes('youtube.readonly')) {
    store.del(PENDING_KEY);
    toast('ต้องติ๊กอนุญาต “ดูบัญชี YouTube ของคุณ” ในหน้า Google ด้วย ลองเชื่อมต่อใหม่', 7000);
    return 'error';
  }
  auth = { token: p.get('access_token'), exp: Date.now() + (parseInt(p.get('expires_in'), 10) || 3600) * 1000 };
  saveAuth();
  return 'ok';
}

/* ───────── เรียก YouTube Data API ───────── */
async function ytApi(path, params) {
  const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
  const p = { ...params };
  const headers = {};
  const byToken = hasToken();
  if (byToken) headers.Authorization = 'Bearer ' + auth.token;
  else if (state.apiKey) p.key = state.apiKey;
  else { const e = new Error('no credentials'); e.status = 401; e.reason = 'noCredentials'; throw e; }
  u.search = new URLSearchParams(p);
  const r = await fetch(u, { headers });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    const first = j.error && j.error.errors && j.error.errors[0];
    const e = new Error('api ' + r.status);
    e.status = r.status; e.reason = (first && first.reason) || '';
    if (r.status === 401 && byToken) { auth = { token: '', exp: 0 }; saveAuth(); }
    throw e;
  }
  return r.json();
}

function apiToast(e, fallback) {
  const msg =
    e.reason === 'quotaExceeded' ? 'โควตา YouTube ของวันนี้หมดแล้ว ลองใหม่พรุ่งนี้' :
    e.reason === 'accessNotConfigured' ? 'ยังไม่ได้เปิดใช้ “YouTube Data API v3” ในโปรเจกต์ Google Cloud' :
    e.status === 401 ? 'การเชื่อมต่อ Google หมดอายุ แตะ “เชื่อมต่ออีกครั้ง”' :
    e.status === 400 || e.status === 403 ? (fallback || 'YouTube ปฏิเสธคำขอ') + ' (ตรวจการตั้งค่า Google Cloud)' :
    !e.status ? 'เชื่อมต่อ YouTube ไม่ได้ ตรวจสอบอินเทอร์เน็ต' :
    (fallback || 'ดึงข้อมูลจาก YouTube ไม่ได้');
  toast(msg, 5000);
}

async function playlistViaApi(listId, maxPages = 20) {
  const out = [];
  let pageToken = '';
  for (let page = 0; page < maxPages; page++) {
    const q = { part: 'snippet', maxResults: '50', playlistId: listId };
    if (pageToken) q.pageToken = pageToken;
    const j = await ytApi('playlistItems', q);
    for (const it of j.items || []) {
      const sn = it.snippet || {};
      const id = sn.resourceId && sn.resourceId.videoId;
      if (!id || sn.title === 'Private video' || sn.title === 'Deleted video') continue;
      out.push({ id, title: sn.title, author: cleanAuthor(sn.videoOwnerChannelTitle) });
    }
    pageToken = j.nextPageToken || '';
    if (!pageToken) break;
  }
  return out;
}

async function fetchTracksFor(plId) {
  if (plId !== LIKED) return playlistViaApi(plId);
  // LM = เพลงที่ถูกใจใน YouTube Music, LL = วิดีโอที่ถูกใจใน YouTube (ใช้แทนเมื่อ LM ดึงไม่ได้)
  try {
    const t = await playlistViaApi('LM');
    if (t.length) return t;
  } catch (e) {
    if (e.status === 401 || e.reason === 'quotaExceeded') throw e;
  }
  return playlistViaApi('LL');
}

function pickThumb(th) {
  return (th && ((th.medium && th.medium.url) || (th.default && th.default.url))) || '';
}

async function refreshLibrary() {
  if (!hasToken()) { reconnect({ type: 'library' }); return; }
  libBusy = true; renderList();
  try {
    const pls = [];
    try {
      let pageToken = '';
      do {
        const q = { part: 'snippet,contentDetails', mine: 'true', maxResults: '50' };
        if (pageToken) q.pageToken = pageToken;
        const j = await ytApi('playlists', q);
        for (const it of j.items || []) {
          pls.push({
            id: it.id, title: it.snippet.title,
            count: it.contentDetails ? it.contentDetails.itemCount : null,
            thumb: pickThumb(it.snippet.thumbnails),
          });
        }
        pageToken = j.nextPageToken || '';
      } while (pageToken && pls.length < 500);
    } catch (e) {
      // บัญชีที่ยังไม่มีช่อง YouTube จะไม่มีเพลย์ลิสต์ แต่ยังใช้ “เพลงที่ถูกใจ” ได้
      if (e.status !== 404) throw e;
    }
    lib.playlists = [{ id: LIKED, title: 'เพลงที่ถูกใจ', count: null, thumb: '' }, ...pls];
    lib.tracks = {};
    lib.fetchedAt = Date.now();
    saveLib();
    prefetchTracks();
  } catch (e) {
    apiToast(e, 'ดึงเพลย์ลิสต์ไม่ได้');
  } finally {
    libBusy = false; renderList(); renderAccount();
  }
}

// ดึงรายการเพลงของทุกเพลย์ลิสต์เก็บไว้ในเครื่อง จะได้เปิดได้ทันทีแม้การเชื่อมต่อ (1 ชั่วโมง) หมดอายุแล้ว
async function prefetchTracks() {
  for (const pl of lib.playlists.slice(0, 60)) {
    if (!hasToken()) return;
    if (lib.tracks[pl.id]) continue;
    try {
      lib.tracks[pl.id] = await fetchTracksFor(pl.id);
      saveLib();
      if (view === 'playlist' && openPl && openPl.id === pl.id) { plBusy = false; renderList(); }
    } catch (e) {
      if (e.status === 401 || e.reason === 'quotaExceeded') return;
    }
  }
}

async function openPlaylist(pl) {
  openPl = pl; view = 'playlist';
  if (lib.tracks[pl.id]) { plBusy = false; renderList(); return; }
  if (!hasToken()) { plBusy = false; renderList(); return; }     // แสดงปุ่มเชื่อมต่ออีกครั้ง
  plBusy = true; renderList();
  try {
    lib.tracks[pl.id] = await fetchTracksFor(pl.id);
    saveLib();
  } catch (e) {
    apiToast(e, 'ดึงเพลงในเพลย์ลิสต์ไม่ได้');
  } finally {
    plBusy = false;
    if (view === 'playlist' && openPl === pl) renderList();
  }
}

// แทนที่คิวด้วยเพลงทั้งเพลย์ลิสต์ แล้วเริ่มเล่นจากเพลงที่เลือก
function replaceQueue(tracks, start = 0, { shuffle = false } = {}) {
  if (!tracks.length) return;
  state.queue = tracks.map(t => ({ id: t.id, title: t.title, author: t.author }));
  state.index = -1;
  if (shuffle) { state.shuffle = true; start = Math.floor(Math.random() * tracks.length); }
  save();
  view = 'queue';
  renderTransport();
  playIndex(start);
}

/* ───────── วาดหน้าคลัง ───────── */
function bigButton(text, onClick, cls = 'primary') {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function playlistRow(pl) {
  const row = el('div', 'item');
  const main = el('button', 'item-main');
  main.type = 'button';
  let pic;
  if (pl.thumb) { pic = el('img', 'thumb'); pic.loading = 'lazy'; pic.alt = ''; pic.src = pl.thumb; }
  else pic = el('div', 'thumb thumb-heart', '♥');
  const cached = lib.tracks[pl.id];
  const n = cached ? cached.length : pl.count;
  const tx = el('div', 'item-text');
  tx.append(el('div', 'item-title', pl.title),
            el('div', 'item-sub', n != null ? `${n} เพลง` : 'จากบัญชีของคุณ'));
  main.append(pic, tx);
  main.addEventListener('click', () => openPlaylist(pl));
  row.append(main, el('span', 'chev', '›'));
  return row;
}

// คืน true เมื่อวาดหน้าคลังหรือหน้าเพลย์ลิสต์แล้ว
function renderLibraryView(list) {
  if (view === 'library') {
    setHead({ tabs: true, action: lib.playlists.length ? (libBusy ? 'กำลังโหลด…' : 'รีเฟรช') : '' });
    if (!canOAuth()) {
      const box = el('div', 'empty');
      box.append(el('b', null, 'คลังของฉันใช้ได้ในเวอร์ชันออนไลน์'),
                 document.createTextNode(' Google อนุญาตให้ล็อกอินจากเว็บ https เท่านั้น ให้เปิดแอปผ่านลิงก์ออนไลน์ (github.io) แทนลิงก์ .local'));
      list.append(box);
      return true;
    }
    if (!lib.playlists.length) {
      const box = el('div', 'empty');
      if (libBusy) { box.textContent = 'กำลังดึงเพลย์ลิสต์ของคุณ…'; list.append(box); return true; }
      if (!clientId()) {
        box.append(el('b', null, 'ต้องใส่ Google Client ID ก่อน'),
                   document.createTextNode(' เป็นการตั้งค่าครั้งเดียว เปิดตั้งค่า (ปุ่ม ⚙︎) แล้ววาง Client ID ในช่อง “บัญชี Google”'));
        list.append(box, bigButton('เปิดตั้งค่า', () => $('openSettings').click()));
        return true;
      }
      box.append(el('b', null, 'เชื่อมต่อบัญชีเพื่อเล่นเพลย์ลิสต์ของคุณ'),
                 document.createTextNode(' แอปจะขอสิทธิ์ “ดู” เพลย์ลิสต์และเพลงที่ถูกใจเท่านั้น แก้ไขหรือลบอะไรในบัญชีไม่ได้'));
      list.append(box, bigButton('เชื่อมต่อ YouTube Music', () => reconnect({ type: 'library' })));
      return true;
    }
    lib.playlists.forEach(pl => list.append(playlistRow(pl)));
    return true;
  }

  if (view === 'playlist' && openPl) {
    setHead({ title: openPl.title, action: '‹ คลังของฉัน' });
    const tracks = lib.tracks[openPl.id];
    if (plBusy) { list.append(el('div', 'empty', 'กำลังดึงเพลง…')); return true; }
    if (!tracks) {
      list.append(el('div', 'empty', 'การเชื่อมต่อ Google หมดอายุ (อยู่ได้ครั้งละ 1 ชั่วโมง) เชื่อมต่ออีกครั้งเพื่อดึงเพลย์ลิสต์นี้'),
                  bigButton('เชื่อมต่ออีกครั้ง', () => reconnect({ type: 'playlist', id: openPl.id })));
      return true;
    }
    if (!tracks.length) { list.append(el('div', 'empty', 'เพลย์ลิสต์นี้ยังไม่มีเพลงที่เล่นได้')); return true; }
    const bar = el('div', 'pl-actions');
    bar.append(
      bigButton('▶ เล่นทั้งหมด', () => replaceQueue(tracks, 0)),
      bigButton('สุ่ม', () => replaceQueue(tracks, 0, { shuffle: true }), 'ghost'),
      bigButton('+ ต่อคิว', () => {
        const n = addTracks(tracks.map(t => ({ ...t })));
        toast(n ? `เพิ่ม ${n} เพลงต่อท้ายคิวแล้ว` : 'เพลงทั้งหมดอยู่ในคิวแล้ว');
      }, 'ghost'));
    list.append(bar);
    const curId = state.queue[state.index] && state.queue[state.index].id;
    tracks.forEach((t, i) => list.append(trackRow(t, {
      mode: 'pick', current: t.id === curId, onPick: () => replaceQueue(tracks, i),
    })));
    return true;
  }
  return false;
}

// ปุ่มขวาบนของรายการ เมื่ออยู่ในหน้าคลัง/เพลย์ลิสต์ — คืน true เมื่อจัดการแล้ว
function libraryHeadAction() {
  if (view === 'playlist') { view = 'library'; renderList(); return true; }
  if (view === 'library') { if (!libBusy) refreshLibrary(); return true; }
  return false;
}

function renderAccount() {
  const s = $('accountStatus'), out = $('signOut');
  if (!s) return;
  const connected = lib.playlists.length > 0 || hasToken();
  s.textContent = !canOAuth() ? 'ใช้ได้เมื่อเปิดแอปผ่านลิงก์ออนไลน์ (https)'
    : connected ? `เชื่อมต่อแล้ว · ${Math.max(0, lib.playlists.length - 1)} เพลย์ลิสต์`
    : 'ยังไม่ได้เชื่อมต่อ';
  out.hidden = !connected;
}

function initLibrary() {
  const savedLib = store.get(LIB_KEY);
  if (savedLib && Array.isArray(savedLib.playlists)) {
    lib.playlists = savedLib.playlists;
    lib.tracks = savedLib.tracks && typeof savedLib.tracks === 'object' ? savedLib.tracks : {};
    lib.fetchedAt = savedLib.fetchedAt || 0;
  }
  const savedAuth = store.get(AUTH_KEY);
  if (savedAuth && savedAuth.token) auth = savedAuth;

  const result = consumeOAuthRedirect();
  if (result === 'redirecting') return;
  if (result === 'ok') {
    const pending = store.get(PENDING_KEY); store.del(PENDING_KEY);
    if (pending && pending.type === 'search' && pending.q) { search(pending.q); }
    else if (pending && pending.type === 'playlist') {
      const pl = lib.playlists.find(x => x.id === pending.id);
      if (pl) openPlaylist(pl); else { view = 'library'; renderList(); }
      prefetchTracks();
    } else { view = 'library'; refreshLibrary(); }
  }
  renderAccount();
}
