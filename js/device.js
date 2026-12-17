/* EventVote — device identity & anti-duplicate signals.
 *
 * Browsers can NOT read a MAC address (and phones randomize it per Wi-Fi anyway).
 * Instead we combine signals that do NOT depend on the network:
 *   1. A random device token persisted in 4 independent storages
 *      (localStorage, cookie, IndexedDB, Cache Storage). If any one survives,
 *      it is restored into all the others.
 *   2. A browser fingerprint (canvas, WebGL GPU, audio stack, fonts, screen,
 *      CPU/memory, timezone, languages…) — survives clearing storage,
 *      switching Wi-Fi / mobile data, VPNs and MAC randomization.
 *   3. A hardware fingerprint (no browser-specific parts) for statistics.
 *   4. A proof-of-work token so scripted ballot stuffing costs CPU per vote.
 * All final decisions are made server-side in the database.
 */
(function () {
  'use strict';
  const D = (window.EVDevice = {});
  const KEY = 'ev_dt';

  const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  D.sha256 = async (str) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)));

  /* ---------------- 1. persistent device token ---------------- */
  const idb = (mode, value) =>
    new Promise((resolve) => {
      try {
        const req = indexedDB.open('ev', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('kv');
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          try {
            const tx = req.result.transaction('kv', mode === 'get' ? 'readonly' : 'readwrite');
            const st = tx.objectStore('kv');
            const r = mode === 'get' ? st.get(KEY) : st.put(value, KEY);
            r.onsuccess = () => resolve(mode === 'get' ? r.result || null : true);
            r.onerror = () => resolve(null);
          } catch { resolve(null); }
        };
      } catch { resolve(null); }
    });
  const cacheGet = async () => {
    try { const c = await caches.open('ev'); const r = await c.match('/__ev_dt'); return r ? await r.text() : null; } catch { return null; }
  };
  const cachePut = async (v) => { try { const c = await caches.open('ev'); await c.put('/__ev_dt', new Response(v)); } catch {} };
  const cookieGet = () => (document.cookie.match(/(?:^|;\s*)ev_dt=([a-f0-9]{32,64})/) || [])[1] || null;
  const cookiePut = (v) => {
    document.cookie = `ev_dt=${v}; Max-Age=${60 * 60 * 24 * 730}; Path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
  };
  const lsGet = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const lsPut = (v) => { try { localStorage.setItem(KEY, v); } catch {} };
  const valid = (v) => typeof v === 'string' && /^[a-f0-9]{32,64}$/.test(v);

  D.getToken = async () => {
    const found = [lsGet(), cookieGet(), await idb('get'), await cacheGet()].filter(valid);
    // most frequent wins, so a single tampered store cannot override the others
    let token = null;
    if (found.length) {
      const freq = {}; found.forEach((v) => (freq[v] = (freq[v] || 0) + 1));
      token = Object.keys(freq).sort((a, b) => freq[b] - freq[a])[0];
    } else {
      token = hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
    }
    lsPut(token); cookiePut(token); idb('put', token); cachePut(token);
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}
    return token;
  };

  /* ---------------- 2. fingerprint ---------------- */
  function canvasFP() {
    try {
      const c = document.createElement('canvas'); c.width = 280; c.height = 60;
      const g = c.getContext('2d');
      g.textBaseline = 'alphabetic'; g.fillStyle = '#f60'; g.fillRect(100, 1, 62, 20);
      g.fillStyle = '#069'; g.font = '15px "Arial"'; g.fillText('EventVote ✓ Ωβ 😃 ﷺ', 2, 15);
      g.fillStyle = 'rgba(102,204,0,0.7)'; g.font = '18px "Times New Roman"'; g.fillText('fp-canvas 1.2', 4, 45);
      const gr = g.createLinearGradient(0, 0, 280, 0); gr.addColorStop(0, '#f0f'); gr.addColorStop(1, '#0ff');
      g.fillStyle = gr; g.beginPath(); g.arc(240, 30, 20, 0, Math.PI * 2); g.fill();
      return c.toDataURL();
    } catch { return 'no-canvas'; }
  }
  function webglFP() {
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return { r: 'no-webgl' };
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const p = (k) => { try { const v = gl.getParameter(k); return v && v.length !== undefined && typeof v !== 'string' ? Array.from(v).join(',') : String(v); } catch { return ''; } };
      return {
        v: ext ? p(ext.UNMASKED_VENDOR_WEBGL) : p(gl.VENDOR),
        r: ext ? p(ext.UNMASKED_RENDERER_WEBGL) : p(gl.RENDERER),
        sl: p(gl.SHADING_LANGUAGE_VERSION),
        mx: [gl.MAX_TEXTURE_SIZE, gl.MAX_VIEWPORT_DIMS, gl.MAX_RENDERBUFFER_SIZE, gl.MAX_VERTEX_ATTRIBS,
             gl.MAX_VERTEX_UNIFORM_VECTORS, gl.MAX_FRAGMENT_UNIFORM_VECTORS, gl.ALIASED_LINE_WIDTH_RANGE].map(p).join('|'),
        ex: (gl.getSupportedExtensions() || []).length,
      };
    } catch { return { r: 'err' }; }
  }
  async function audioFP() {
    try {
      const A = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!A) return 'no-audio';
      const ctx = new A(1, 5000, 44100);
      const osc = ctx.createOscillator(); osc.type = 'triangle'; osc.frequency.value = 10000;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -50; comp.knee.value = 40; comp.ratio.value = 12; comp.attack.value = 0; comp.release.value = 0.25;
      osc.connect(comp); comp.connect(ctx.destination); osc.start(0);
      const buf = await Promise.race([
        new Promise((res) => { ctx.oncomplete = (e) => res(e.renderedBuffer); ctx.startRendering(); }),
        new Promise((res) => setTimeout(() => res(null), 1500)),
      ]);
      if (!buf) return 'audio-timeout';
      const d = buf.getChannelData(0); let s = 0;
      for (let i = 4500; i < 5000; i++) s += Math.abs(d[i]);
      return s.toFixed(6);
    } catch { return 'audio-err'; }
  }
  function fontsFP() {
    const list = ['Arial Black', 'Calibri', 'Cambria', 'Candara', 'Comic Sans MS', 'Consolas', 'Courier New', 'Franklin Gothic',
      'Garamond', 'Georgia', 'Helvetica Neue', 'Impact', 'Lucida Console', 'Menlo', 'Monaco', 'Palatino', 'Roboto', 'Segoe UI',
      'Tahoma', 'Trebuchet MS', 'Ubuntu', 'Verdana', 'Noto Sans', 'SF Pro Text', 'Avenir', 'Futura', 'Gill Sans', 'Optima',
      'Baskerville', 'Didot', 'Rockwell', 'Century Gothic', 'Book Antiqua', 'MS Gothic', 'Meiryo', 'Microsoft YaHei',
      'Arabic Typesetting', 'Traditional Arabic', 'Sakkal Majalla', 'DejaVu Sans', 'Liberation Sans', 'Cantarell', 'Droid Sans'];
    try {
      const g = document.createElement('canvas').getContext('2d'); const txt = 'mmmmmmmmmmlli10OQ@#ﺏ';
      const base = ['monospace', 'sans-serif', 'serif'].map((b) => { g.font = `72px ${b}`; return g.measureText(txt).width; });
      return list.filter((f) => ['monospace', 'sans-serif', 'serif'].some((b, i) => { g.font = `72px "${f}", ${b}`; return g.measureText(txt).width !== base[i]; })).join(',');
    } catch { return ''; }
  }
  function mathFP() {
    const M = Math;
    return [M.acos(0.123), M.acosh(1e308), M.asinh(1), M.atanh(0.5), M.cbrt(100), M.cosh(1), M.expm1(1), M.log1p(10),
      M.sinh(1), M.tanh(1), M.tan(-1e300), M.sin(1e300), M.exp(1e-5) * 1e15].join(',');
  }
  D.platform = () => {
    const ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iOS';
    if (/Android/.test(ua)) return 'Android';
    if (/Windows/.test(ua)) return 'Windows';
    if (/Mac OS X|Macintosh/.test(ua)) return 'macOS';
    if (/CrOS/.test(ua)) return 'ChromeOS';
    if (/Linux/.test(ua)) return 'Linux';
    return 'Other';
  };

  D.fingerprint = async () => {
    const n = navigator, s = screen;
    const gl = webglFP();
    const scr = [Math.max(s.width, s.height), Math.min(s.width, s.height), s.colorDepth, window.devicePixelRatio || 1].join('x');
    const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
    const hw = {
      gpu: gl.v + '|' + gl.r, glmx: gl.mx, scr, tz, cores: n.hardwareConcurrency || 0, mem: n.deviceMemory || 0,
      touch: n.maxTouchPoints || 0, plat: D.platform(),
    };
    const full = {
      ...hw, ua: n.userAgent, langs: (n.languages || [n.language]).join(','), canvas: await D.sha256(canvasFP()),
      audio: await audioFP(), fonts: fontsFP(), math: mathFP(), sl: gl.sl, ex: gl.ex,
      pdf: n.pdfViewerEnabled, dnt: n.doNotTrack, cookies: n.cookieEnabled,
    };
    return { deviceHash: await D.sha256(JSON.stringify(full)), hwHash: await D.sha256(JSON.stringify(hw)) };
  };

  D.isAutomation = () => {
    try { return !!(navigator.webdriver || window.callPhantom || window._phantom || window.__nightmare || window.domAutomation); }
    catch { return false; }
  };

  /* ---------------- 4. proof of work (in a Web Worker) ---------------- */
  const workerSrc = `
    self.onmessage = async (e) => {
      const { prefix, bits } = e.data, enc = new TextEncoder(), BATCH = 512;
      const ok = (d) => { let z = 0; for (const b of d) { if (b === 0) { z += 8; if (z >= bits) return true; continue; }
                          z += Math.clz32(b) - 24; break; } return z >= bits; };
      for (let n = 0; ; n += BATCH) {
        const jobs = [];
        for (let i = 0; i < BATCH; i++) jobs.push(crypto.subtle.digest('SHA-256', enc.encode(prefix + (n + i))));
        const res = await Promise.all(jobs);
        for (let i = 0; i < BATCH; i++) if (ok(new Uint8Array(res[i]))) { self.postMessage(String(n + i)); return; }
      }
    };`;
  D.solvePow = (pollId, token, bits) =>
    new Promise((resolve, reject) => {
      try {
        const w = new Worker(URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' })));
        w.onmessage = (e) => { resolve(e.data); w.terminate(); };
        w.onerror = (e) => { reject(e); w.terminate(); };
        w.postMessage({ prefix: `${pollId}:${token}:`, bits });
      } catch (e) { reject(e); }
    });
})();
