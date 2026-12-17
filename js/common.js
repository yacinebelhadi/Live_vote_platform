/* EventVote — shared helpers (no build step, plain browser JS) */
(function () {
  'use strict';
  const cfg = window.EV_CONFIG || {};
  const EV = (window.EV = {});
  const t = (EV.t = window.I18N.t);
  const LOC = window.I18N.locale;

  EV.configured = !!cfg.SUPABASE_URL && !/YOUR-PROJECT/.test(cfg.SUPABASE_URL) && !/YOUR-ANON/.test(cfg.SUPABASE_ANON_KEY || '');
  EV.sb = EV.configured
    ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, storageKey: 'ev-admin-auth' },
      })
    : null;

  EV.notConfiguredHTML =
    `<div class="card" style="max-width:560px;margin:10vh auto"><h2>${t('setup.title')}</h2><p>${t('setup.body')}</p></div>`;

  /* ---------- tiny utils ---------- */
  EV.$ = (sel, root = document) => root.querySelector(sel);
  EV.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  EV.esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  EV.safeUrl = (u) => {
    if (!u) return '';
    try {
      const x = new URL(u, location.href);
      return x.protocol === 'https:' || x.protocol === 'http:' || x.protocol === 'data:' ? x.href : '';
    } catch { return ''; }
  };
  EV.param = (k) => new URLSearchParams(location.search).get(k);
  EV.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  EV.fmtInt = (n) => (n == null ? '–' : Number(n).toLocaleString(LOC));
  EV.fmtPct = (n) => (n == null ? '–' : (Number(n) / 100).toLocaleString(LOC, { style: 'percent', maximumFractionDigits: 1 }));
  EV.fmtDate = (d) => (d ? new Date(d).toLocaleString(LOC, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  EV.fmtTime = (d) => new Date(d).toLocaleTimeString(LOC, { hour: '2-digit', minute: '2-digit' });

  let toastTimer;
  EV.toast = (msg, ms = 2600) => {
    let t = EV.$('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  };

  /* ---------- server clock (countdowns never trust the device clock) ---------- */
  EV.clockOffset = 0;
  EV.syncClock = (serverNowIso, requestStartedAt) => {
    if (!serverNowIso) return;
    const rtt = Date.now() - (requestStartedAt || Date.now());
    EV.clockOffset = new Date(serverNowIso).getTime() + rtt / 2 - Date.now();
  };
  EV.now = () => Date.now() + EV.clockOffset;
  EV.fmtDuration = (ms) => {
    if (ms < 0) ms = 0;
    const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600),
      m = Math.floor((s % 3600) / 60), sec = s % 60, p = (x) => String(x).padStart(2, '0');
    if (d > 0) return `${d}${t('dayShort')} ${p(h)}:${p(m)}:${p(sec)}`;
    if (h > 0) return `${h}:${p(m)}:${p(sec)}`;
    return `${p(m)}:${p(sec)}`;
  };

  /* ---------- branding ---------- */
  EV.applyBrand = (settings) => {
    if (!settings) return;
    if (settings.brand_color && /^#[0-9a-f]{6}$/i.test(settings.brand_color)) {
      document.documentElement.style.setProperty('--brand', settings.brand_color);
      const n = parseInt(settings.brand_color.slice(1), 16);
      const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
      document.documentElement.style.setProperty('--brand-ink', lum > 0.62 ? '#111' : '#fff');
    }
  };

  /* ---------- URLs ---------- */
  EV.baseUrl = () => location.origin + location.pathname.replace(/[^/]*$/, '');
  EV.voteUrl = (slug, code) => `${EV.baseUrl()}?p=${encodeURIComponent(slug)}${code ? '&c=' + encodeURIComponent(code) : ''}`;
  EV.displayUrl = (slug) => `${EV.baseUrl()}display.html?p=${encodeURIComponent(slug)}`;

  /* ---------- QR code (+ logo in the middle, error-correction H) ---------- */
  EV.qrCanvas = (text, scale = 10, margin = 2, ecl = 'H') => {
    const qr = window.qrcode(0, ecl);
    qr.addData(text); qr.make();
    const n = qr.getModuleCount(), size = (n + margin * 2) * scale;
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#111';
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) g.fillRect((k + margin) * scale, (r + margin) * scale, scale, scale);
    return c;
  };
  EV.renderQR = (container, text, logoUrl) => {
    container.innerHTML = '';
    container.classList.add('qr-box');
    container.appendChild(EV.qrCanvas(text, 12, 2, 'H'));
    const safe = EV.safeUrl(logoUrl);
    if (safe) {
      const wrap = document.createElement('div'); wrap.className = 'qr-logo';
      const img = new Image(); img.alt = ''; img.src = safe;
      img.onerror = () => wrap.remove();
      wrap.appendChild(img); container.appendChild(wrap);
    }
  };
  EV.downloadQR = async (text, logoUrl, filename) => {
    const c = EV.qrCanvas(text, 24, 3, 'H'), g = c.getContext('2d');
    const safe = EV.safeUrl(logoUrl);
    if (safe) {
      try {
        const img = await new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = rej; i.src = safe; });
        const box = c.width * 0.24, x = (c.width - box) / 2, pad = box * 0.12;
        g.fillStyle = '#fff'; g.beginPath(); g.roundRect ? g.roundRect(x, x, box, box, box * 0.14) : g.rect(x, x, box, box); g.fill();
        const r = Math.min((box - 2 * pad) / img.width, (box - 2 * pad) / img.height);
        const w = img.width * r, h = img.height * r;
        g.drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h);
      } catch { EV.toast(t('qr.logoCors')); }
    }
    const a = document.createElement('a');
    try { a.href = c.toDataURL('image/png'); } catch { a.href = EV.qrCanvas(text, 24, 3, 'H').toDataURL('image/png'); }
    a.download = filename || 'qr.png'; a.click();
  };

  /* ---------- results renderer (voter page + admin) ---------- */
  const MEDALS = ['🥇', '🥈', '🥉'];
  EV.renderResults = (el, res, { showAll = false } = {}) => {
    const opts = (res.options || []).filter((o) => showAll || !res.top_n || o.rank <= res.top_n);
    const max = Math.max(1, ...opts.map((o) => o.votes));
    el.innerHTML = `<div class="results">${opts.map((o) => `
      <div class="res-item ${o.rank === 1 && o.votes > 0 ? 'winner' : ''}">
        <div class="res-top">
          <span class="res-rank">${o.rank <= 3 && o.votes > 0 ? `<span class="medal">${MEDALS[o.rank - 1]}</span>` : '#' + o.rank}</span>
          <span class="res-label" dir="auto">${EV.esc(o.label)}</span>
          <span class="res-val">${EV.fmtPct(o.percent)} <span class="muted small">· ${t('votesN', { n: o.votes })}</span></span>
        </div>
        <div class="res-track"><div class="res-bar" data-w="${(o.votes / max) * 100}"></div></div>
      </div>`).join('')}</div>
      <p class="muted small" style="margin-top:.8rem">${t('votersN', { n: res.total_votes })}${
        res.multiple ? ` · ${t('choicesN', { n: res.total_choices })} · ${t('res.shareNote')}` : ''}${
        !showAll && res.top_n && res.option_count > opts.length ? ` · ${t('res.showingTop', { k: EV.fmtInt(res.top_n), m: EV.fmtInt(res.option_count) })}` : ''}</p>`;
    requestAnimationFrame(() => requestAnimationFrame(() => EV.$$('.res-bar', el).forEach((b) => (b.style.width = b.dataset.w + '%'))));
  };

  EV.stateLabel = { draft: t('state.draft'), upcoming: t('state.upcoming'), open: t('state.open'), ended: t('state.ended') };

  /* ---------- RPC wrapper ---------- */
  EV.rpc = async (fn, args) => {
    const { data, error } = await EV.sb.rpc(fn, args || {});
    if (error) throw new Error(error.message || String(error));
    return data;
  };
})();
