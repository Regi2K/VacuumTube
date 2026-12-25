//fork additions on the page: mirror capture (ported from YtWrap) and the overlay link
//idle unless a viewer connects or a program subscribes: no timers, no listeners, no capture

const { ipcRenderer } = require('electron')

module.exports = () => {
const post = m => { if (m.t !== 'log') ipcRenderer.send('ytx', m); };
const player = () => document.getElementById('movie_player') || document.querySelector('.html5-video-player');
const vid = () => {
  const a = [...document.querySelectorAll('video')];
  return a.find(v => !v.paused && v.readyState > 1) ||
         a.sort((x, y) => y.videoWidth * y.videoHeight - x.videoWidth * x.videoHeight)[0] || null;
};
const NativePC = window.RTCPeerConnection;
const peers = {};                                  // viewer id -> { pc, a, v, ip, qh, as, vs, q, ready }
let rcfg = { maxH: 0, fps: 30, h264: true };
let curEl = null, rstream = null, capA = false, capV = false, rtimer = 0, ptimer = 0, warned = false;
const rout = (id, p) => post({ t: 'rtc', id, p: JSON.stringify(p) });
// a sleeping viewer (screen off / tab hidden) needs no picture
const anyOf = k => Object.values(peers).some(p => p[k] && !(k === 'v' && p.asleep));

let lastGrab = 0, dirty = false, grabs = 0, rtick = 0;
const hooked = new WeakSet();
function dropCapture() {                           // every capture we make must be stopped, or it keeps copying frames forever
  if (rstream) rstream.getTracks().forEach(t => t.stop());
  rstream = null;
}
function grab(el, needA, needV) {
  const s = el.captureStream();
  if (!needV) s.getVideoTracks().forEach(t => t.stop());       // audio only: no picture is copied at all
  if (!needA) s.getAudioTracks().forEach(t => t.stop());
  capA = needA; capV = needV;
  post({ t: 'log', id: '', m: 'capture #' + (++grabs) + ' a=' + needA + ' v=' + needV });
  return s;
}
const live = k => rstream && rstream.getTracks().find(t => t.kind === k && t.readyState === 'live');

// stay on the element we already stream; only move when it is gone, or paused while another one plays
function pickEl() {
  if (curEl && curEl.isConnected && curEl.readyState > 0 && !curEl.ended) {
    if (!curEl.paused) return curEl;
    const o = vid();
    return (!o || o === curEl || o.paused) ? curEl : o;
  }
  return vid();
}

// self-heal: the video plays but nothing was sent to a viewer for ~6 s (e.g. after the next video autoplayed) -> restart its stream
async function watchdog() {
  const el = curEl;
  const playing = el && !el.paused && !el.ended && el.readyState > 2;
  for (const [id, p] of Object.entries(peers)) {
    if (p.asleep && !p.a) { p.stall = 0; continue; }
    let bytes = 0;
    try { (await p.pc.getStats()).forEach(x => { if (x.type === 'outbound-rtp') bytes += x.bytesSent || 0; }); } catch (e) { continue; }
    if (playing && p.pc.connectionState === 'connected' && bytes === p.bytes) p.stall = (p.stall || 0) + 1; else p.stall = 0;
    p.bytes = bytes;
    if (p.stall >= 3) {
      p.stall = 0;
      post({ t: 'log', id: '', m: 'watchdog: nothing sent to ' + id + ' for ~6 s while playing, restarting its stream' });
      post({ t: 'restream', id });
    }
  }
}

// keep every viewer's tracks pointed at the current element (a new video in the same element ends the old tracks)
function refresh() {
  const needA = anyOf('a'), needV = anyOf('v');
  if (!needA && !needV) { dropCapture(); curEl = null; capA = capV = false; return; }
  if (++rtick % 2 === 0) watchdog();
  const el = pickEl();
  if (!el || !el.captureStream) return;
  if (el !== curEl) { dropCapture(); curEl = el; dirty = true; }
  if (!hooked.has(el)) {
    hooked.add(el);
    ['loadstart', 'emptied', 'loadedmetadata'].forEach(n => el.addEventListener(n, () => { if (curEl === el) dirty = true; }));
  }
  const now = Date.now();
  const modeChange = needA !== capA || needV !== capV;
  const missing = (needA && !live('audio')) || (needV && !live('video'));
  if (!rstream || modeChange || (missing && (dirty || now - lastGrab > 5000))) {
    dirty = false;
    dropCapture();
    try { rstream = grab(el, needA, needV); lastGrab = now; }
    catch (e) {
      if (!warned) { warned = true; Object.keys(peers).forEach(id => rout(id, { t: 'err', m: 'This video cannot be captured (' + ((e && e.name) || 'error') + ').' })); }
      return;
    }
  }
  const at = live('audio'), vt = live('video');
  for (const [pid, p] of Object.entries(peers)) {
    if (p.as && at && p.as.track !== at) {
      post({ t: 'log', id: '', m: 'audio track -> ' + pid });
      p.as.replaceTrack(at).catch(e => post({ t: 'log', id: '', m: 'replaceTrack(audio) failed: ' + e }));
    }
    if (p.vs && !p.asleep && vt && p.vs.track !== vt) {
      post({ t: 'log', id: '', m: 'video track -> ' + pid });
      p.vs.replaceTrack(vt).catch(e => post({ t: 'log', id: '', m: 'replaceTrack(video) failed: ' + e }));
      setTimeout(() => applyCap(p), 500);
    }
  }
}

const bitrate = h => h <= 240 ? 350e3 : h <= 360 ? 700e3 : h <= 480 ? 1.1e6 : h <= 720 ? 2.2e6 : h <= 1080 ? 4e6 : 6e6;
async function applyCap(p) {
  if (!p.vs) return;
  try {
    const h = curEl && curEl.videoWidth && curEl.videoHeight ? Math.min(curEl.videoWidth, curEl.videoHeight) : 0;   // short edge = "720p"
    const prm = p.vs.getParameters();
    if (!prm.encodings || !prm.encodings.length) prm.encodings = [{}];
    const e = prm.encodings[0], target = p.qh || rcfg.maxH || 0;
    if (target && h > target) e.scaleResolutionDownBy = h / target; else delete e.scaleResolutionDownBy;
    e.maxBitrate = bitrate(target || h || 720);
    if (rcfg.fps) e.maxFramerate = rcfg.fps;
    await p.vs.setParameters(prm);
  } catch (e) {}
}

function tuneOpus(sdp) {                           // Opus: stereo, 128 kbps, in-band FEC, no DTX
  const m = sdp.match(/a=rtpmap:(\d+) opus\/48000\/2/i);
  if (!m) return sdp;
  const pt = m[1], add = 'stereo=1;sprop-stereo=1;maxaveragebitrate=128000;useinbandfec=1;usedtx=0';
  const re = new RegExp('a=fmtp:' + pt + ' ([^\\r\\n]*)');
  if (re.test(sdp)) return sdp.replace(re, (_, p) => 'a=fmtp:' + pt + ' ' + p.split(';').filter(x => !/^(stereo|sprop-stereo|maxaveragebitrate|useinbandfec|usedtx)=/.test(x)).concat(add).join(';'));
  return sdp.replace(new RegExp('(a=rtpmap:' + pt + ' [^\\r\\n]*\\r?\\n)'), '$1a=fmtp:' + pt + ' ' + add + '\r\n');
}
const fixCand = (c, ip) => (ip && ip.indexOf(':') < 0) ? c.replace(/\b[0-9a-f-]{8,}\.local\b/i, ip) : c;   // mDNS name -> real LAN address

function drop(id) {
  const p = peers[id];
  if (p) { try { p.pc.close(); } catch (e) {} delete peers[id]; }
  if (!Object.keys(peers).length) idle();
}
function idle() {                                  // nobody left: stop capturing, drop the element reference, stop the timer
  clearInterval(rtimer); rtimer = 0;
  dropCapture();
  curEl = null; capA = capV = false; warned = false; dirty = false;
}

async function want(m) {
  const id = m.id;
  drop(id);
  if (m.cfg) rcfg = Object.assign(rcfg, m.cfg);
  if (!m.a && !m.v) return;
  const pc = new NativePC({ iceServers: [] });                 // LAN only, no STUN
  const p = peers[id] = { pc, a: !!m.a, v: !!m.v, ip: m.ip, qh: m.qh || 0, asleep: !!m.asleep, as: null, vs: null, q: [], ready: false };
  pc.onicecandidate = e => { if (e.candidate) rout(id, { t: 'cand', c: e.candidate.candidate, m: e.candidate.sdpMid, i: e.candidate.sdpMLineIndex }); };
  pc.onconnectionstatechange = () => rout(id, { t: 'pcs', s: pc.connectionState });
  const ms = new MediaStream(), msV = m.sync === false ? new MediaStream() : ms;   // separate streams = no automatic lip-sync
  if (p.a) p.as = pc.addTransceiver('audio', { direction: 'sendonly', streams: [ms] }).sender;
  if (p.v) {
    const tr = pc.addTransceiver('video', { direction: 'sendonly', streams: [msV] });
    p.vs = tr.sender;
    try {                                                      // H.264 first (phones decode it in hardware) unless told otherwise
      if (rcfg.h264 === false) throw 0;
      const caps = RTCRtpSender.getCapabilities('video').codecs;
      tr.setCodecPreferences(caps.filter(c => /h264/i.test(c.mimeType)).concat(caps.filter(c => !/h264/i.test(c.mimeType))));
    } catch (e) {}
  }
  refresh();                                                   // attach what is playing right now
  if (!rtimer) rtimer = setInterval(refresh, 1000);
  if (!vid()) rout(id, { t: 'err', m: 'No video found on this page yet. It starts when one appears.' });
  const off = await pc.createOffer();
  try { await pc.setLocalDescription({ type: 'offer', sdp: tuneOpus(off.sdp) }); } catch (e) { await pc.setLocalDescription(off); }
  rout(id, { t: 'offer', sdp: pc.localDescription.sdp });
}
// detach only the picture: audio keeps playing and nothing renegotiates
function sleep(m) {
  const p = peers[m.id]; if (!p) return;
  p.asleep = !!m.on; p.stall = 0;
  if (p.asleep && p.vs) p.vs.replaceTrack(null).catch(() => {});
  refresh();
}
async function answer(m) {
  const p = peers[m.id]; if (!p) return;
  await p.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
  p.ready = true; p.q.forEach(c => p.pc.addIceCandidate(c).catch(() => {})); p.q = [];
  applyCap(p);
}
function cand(m) {
  const p = peers[m.id]; if (!p) return;
  const c = { candidate: fixCand(m.c, p.ip), sdpMid: m.m, sdpMLineIndex: m.i };
  if (p.ready) p.pc.addIceCandidate(c).catch(() => {}); else p.q.push(c);
}

// seek bar / play state for the viewer (runs once per second, only while a viewer is connected)
// the web player's own volume (what the mirror's volume control drives)
function webVol() {
  try {
    const p = player();
    if (p && p.getVolume) return { vol: p.getVolume(), mut: !!(p.isMuted && p.isMuted()) };
    const m = vid();
    if (m) return { vol: Math.round(m.volume * 100), mut: m.muted };
  } catch (_) {}
  return {};
}
function setWebVol(x) {
  x = Math.max(0, Math.min(100, Math.round(+x || 0)));
    try { const p = player(); if (p && p.setVolume) { p.setVolume(x); if (x > 0 && p.isMuted && p.isMuted()) p.unMute(); } } catch (_) {}
  const m = vid();
  if (m) { m.volume = x / 100; if (x > 0) m.muted = false; }
}
function setWebMute(on) {
  try { const p = player(); if (p) { if (on) p.mute(); else p.unMute(); } } catch (_) {}
  const m = vid();
  if (m) m.muted = on;
}
function probe() {
  const mu = webVol();
  const m = vid();
  if (!m || m.readyState === 0) return post({ t: 'state', id: '', st: Object.assign({ has: false, title: document.title }, mu) });
  const d = m.duration;
  post({ t: 'state', id: '', st: Object.assign({ has: true, cur: m.currentTime, dur: isFinite(d) ? d : 0, live: !isFinite(d), paused: m.paused, title: document.title }, mu) });
}
function act(a, v) {
  if (a === 'next' || a === 'prev') {
    const p = player(), f = p && p[a === 'next' ? 'nextVideo' : 'previousVideo'];
    if (!f) throw new Error(a + ' is not supported by this player');
    f.call(p);
    return;
  }
  if (a === 'vol') { setWebVol(v); return; }
  if (a === 'mute') { setWebMute(!!+v); return; }
  const m = vid();
  if (!m) return;
  if (a === 'play') m.play().catch(() => {});
  else if (a === 'pause') m.pause();
  else if (a === 'toggle') { if (m.paused) m.play().catch(() => {}); else m.pause(); }
  else if (a === 'seek') m.currentTime = Math.max(0, +v || 0);
  else if (a === 'rel') m.currentTime = Math.max(0, m.currentTime + (+v || 0));
}
function rtc(m) {
  switch (m.cmd) {
    case 'want': want(m).catch(() => {}); break;
    case 'answer': answer(m).catch(() => {}); break;
    case 'cand': cand(m); break;
    case 'q': { const p = peers[m.id]; if (p) { p.qh = +m.h || 0; applyCap(p); } break; }
    case 'drop': drop(m.id); break;
    case 'sleep': sleep(m); break;
    case 'act': try { act(m.a, m.v); } catch (e) {} break;
    case 'probe': clearInterval(ptimer); ptimer = 0; if (m.on) { probe(); ptimer = setInterval(probe, 1000); } break;
    case 'halt': Object.keys(peers).forEach(drop); clearInterval(ptimer); ptimer = 0; idle(); break;
  }
}


// ---- overlay link ----
function now() {
  const m = vid(), p = player();
  let d = {};
  try { d = (p && p.getVideoData && p.getVideoData()) || {}; } catch (_) {}
  const md = navigator.mediaSession && navigator.mediaSession.metadata;
  const vol = webVol();
  return {
    videoId: d.video_id || null,
    title: d.title || (md && md.title) || null,
    channel: d.author || (md && md.artist) || null,
    hasVideo: !!(m && m.readyState > 0),
    paused: m ? m.paused : true,
    position: m ? m.currentTime : 0,
    duration: m && isFinite(m.duration) ? m.duration : 0,
    rate: m ? m.playbackRate : 1,
    live: !!m && m.duration === Infinity,
    volume: vol.vol ?? null,
    muted: !!vol.mut,
    at: Date.now()            // while playing: position now = position + (now - at) / 1000 * rate
  };
}
// pushed on changes only; the listeners exist only while a program is subscribed
const EVENTS = ['loadedmetadata', 'playing', 'pause', 'seeked', 'ended', 'emptied', 'ratechange', 'volumechange'];
let queued = 0;
const changed = e => {
  if (!(e.target instanceof HTMLMediaElement) || queued) return;
  queued = setTimeout(() => { queued = 0; post({ t: 'event', data: now() }); }, 100);
};
function events(on) {
  EVENTS.forEach(n => on ? document.addEventListener(n, changed, true) : document.removeEventListener(n, changed, true));
  if (on) post({ t: 'event', data: now() });
}

ipcRenderer.on('ytx', (_, m) => {
  if (m.cmd === 'events') return events(m.on);
  if (m.cmd === 'now') return post({ t: 'reply', rid: m.rid, data: now() });
  if (m.cmd === 'control') {
    try {
      if (!vid()) throw new Error('no video');
      act(m.a, m.v);
      return post({ t: 'reply', rid: m.rid, data: null });
    } catch (e) { return post({ t: 'reply', rid: m.rid, error: e.message }); }
  }
  rtc(m);
});

// the main process answers by restoring subscriptions and asking viewers to reconnect
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => post({ t: 'ready' }), { once: true });
else post({ t: 'ready' });
}
