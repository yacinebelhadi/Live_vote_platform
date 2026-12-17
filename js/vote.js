/* EventVote — voter page */
(function () {
  'use strict';
  const { $, $$, esc, t } = EV;
  const app = $('#app');
  if (!EV.configured) { app.innerHTML = EV.notConfiguredHTML; return; }

  const slug = (EV.param('p') || '').trim();
  const urlCode = (EV.param('c') || '').trim();
  const votedKey = 'ev_voted_' + slug;

  let token, fpPromise, powPromise, data, renderedKey = '', selected = new Set(), busy = false;
  const errText = (code) => t('err.' + code) === 'err.' + code ? t('err.generic') : t('err.' + code);

  function header(s, poll) {
    const logo = EV.safeUrl((poll && poll.logo_url) || (s && s.logo_url));
    return `<div class="event-head">${logo ? `<img src="${esc(logo)}" alt="">` : ''}
      <div style="flex:1;min-width:0"><div class="ev-name" dir="auto">${esc(s?.event_name || '')}</div>${s?.organizer ? `<div class="muted small" dir="auto">${esc(s.organizer)}</div>` : ''}</div>
      ${I18N.switcher()}</div>`;
  }
  const locallyVoted = () => { try { return !!localStorage.getItem(votedKey); } catch { return false; } };

  async function load() {
    const t0 = Date.now();
    try {
      data = await EV.rpc('get_poll_public', { p_slug: slug, p_device_token: token });
    } catch (e) {
      if (!data) app.innerHTML = `<div class="card big-state"><div class="icon">⚠️</div><p>${t('v.offline')}</p></div>`;
      return;
    }
    EV.syncClock(data.server_now, t0);
    EV.applyBrand(data.settings);
    if (data.found) document.title = data.poll.title;
    render();
  }

  function render() {
    if (!data.found) {
      app.innerHTML = header(data.settings) + `<div class="card big-state"><div class="icon">🔍</div><h2>${t('v.notFound')}</h2><p class="muted">${t('v.notFoundHint')}</p></div>`;
      I18N.bindSwitchers(app);
      return;
    }
    const p = data.poll, voted = data.has_voted || locallyVoted();
    const key = [p.state, voted, p.end_at, p.start_at].join('|');
    if (key === renderedKey) {
      const fr = $('#finalRes');
      if (fr && !$('.results', fr)) loadResults(fr);   // results released later by admin
      if ($('#liveRes')) loadResults($('#liveRes'));
      return updateTimer();
    }
    renderedKey = key;
    const title = `<h1 dir="auto">${esc(p.title)}</h1>`;

    let body = '';
    if (p.state === 'draft') {
      body = `<div class="card big-state"><div class="icon">🕒</div><h2 dir="auto">${esc(p.title)}</h2><p class="muted">${t('v.notOpen')}</p></div>`;
    } else if (p.state === 'upcoming') {
      body = `<div class="card big-state"><h2 dir="auto">${esc(p.title)}</h2><p class="muted">${t('v.opensIn')}</p>
        <div class="countdown-big" id="startCountdown" dir="ltr">--:--</div>
        <p class="muted small" style="margin-top:1rem">${t('v.keepOpen')}</p></div>`;
    } else if (p.state === 'open' && voted) {
      body = `<div class="card big-state"><div class="icon">✅</div><h2>${t('v.thanks')}</h2><p>${t('v.counted')}</p>
        ${p.end_at ? `<p class="muted">${t('v.resultsIn')} <span class="timer-pill" id="timer" dir="ltr">--:--</span></p>` : ''}
        ${p.results_visibility === 'live' ? '<div id="liveRes" style="text-align:start;margin-top:1rem"></div>' : `<p class="muted small">${t('v.resultsLater')}</p>`}</div>`;
    } else if (p.state === 'open') {
      const multi = p.multiple;
      body = `<div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:.4rem">
          <span class="badge open">${t('v.live')}</span>${p.end_at ? `<span class="timer-pill" id="timer" dir="ltr">--:--</span>` : ''}</div>
        ${title}
        ${p.description ? `<p class="muted" dir="auto">${esc(p.description)}</p>` : ''}
        ${multi ? `<p class="small muted">${t('v.chooseUpTo', { n: `<b>${Number(p.max_choices)}</b>` })}</p>` : ''}
        <form id="voteForm" novalidate>
          <div class="options" role="${multi ? 'group' : 'radiogroup'}" aria-label="${t('v.options')}">
            ${data.options.map((o) => `
              <label class="option ${multi ? 'multi' : ''}" data-id="${esc(o.id)}">
                <input type="${multi ? 'checkbox' : 'radio'}" name="opt" value="${esc(o.id)}">
                <span class="mark" aria-hidden="true"></span>
                ${EV.safeUrl(o.image_url) ? `<img src="${esc(EV.safeUrl(o.image_url))}" alt="" loading="lazy">` : ''}
                <span dir="auto">${esc(o.label)}</span>
              </label>`).join('')}
          </div>
          ${p.require_code ? `<div class="field"><label for="code">${t('v.accessCode')}</label>
            <input id="code" dir="ltr" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="16" value="${esc(urlCode)}" ${urlCode ? 'readonly' : ''} placeholder="${t('v.codePh')}"></div>` : ''}
          <div id="err" role="alert"></div>
          <button class="btn btn-primary btn-lg btn-block" id="submit" type="submit" disabled>${t('v.vote')}</button>
          <p class="muted small" style="text-align:center;margin-top:.7rem">${t('v.oneVote')}</p>
        </form></div>`;
    } else {
      body = `<div class="card"><div class="row" style="justify-content:space-between"><span class="badge ended">${t('v.closed')}</span></div>
        <h1 style="margin-top:.6rem" dir="auto">${esc(p.title)}</h1>
        ${voted ? `<p class="alert good">✅ ${t('v.yourVoteCounted')}</p>` : ''}
        <div id="finalRes"><p class="muted"><span class="spinner"></span> ${t('v.loadingResults')}</p></div></div>`;
    }
    app.innerHTML = header(data.settings, p) + body;
    I18N.bindSwitchers(app);
    wire();
    updateTimer();
  }

  function wire() {
    const p = data.poll;
    const form = $('#voteForm');
    if (form) {
      selected = new Set();
      $$('.option', form).forEach((lab) => {
        const input = $('input', lab);
        input.addEventListener('change', () => {
          if (!p.multiple) { selected = new Set([input.value]); }
          else if (input.checked) {
            if (selected.size >= p.max_choices) { input.checked = false; showErr(t('v.maxChoices', { n: p.max_choices })); return; }
            selected.add(input.value);
          } else selected.delete(input.value);
          showErr('');
          $$('.option', form).forEach((l) => l.classList.toggle('selected', selected.has(l.dataset.id)));
          $('#submit').disabled = selected.size === 0;
        });
      });
      form.addEventListener('submit', submit);
      ensurePow();
    }
    if ($('#finalRes')) loadResults($('#finalRes'));
    if ($('#liveRes')) loadResults($('#liveRes'));
  }

  async function loadResults(el) {
    try {
      const r = await EV.rpc('get_results', { p_slug: slug });
      if (!r.visible) {
        el.innerHTML = `<p class="muted">${r.state === 'ended' ? t('v.announced') : t('v.resultsLater')}</p>`;
        return;
      }
      EV.renderResults(el, r);
    } catch { el.innerHTML = `<p class="muted">${t('v.resUnavailable')}</p>`; }
  }

  function ensurePow() {
    if (!powPromise) {
      powPromise = EVDevice.solvePow(data.poll.id, token, data.pow_bits || 14).catch((e) => { powPromise = null; throw e; });
    }
    return powPromise;
  }

  const showErr = (m) => { const e = $('#err'); if (e) e.innerHTML = m ? `<div class="alert bad">${esc(m)}</div>` : ''; };

  async function submit(ev) {
    ev.preventDefault();
    if (busy) return;
    const p = data.poll;
    if (!selected.size) return showErr(errText('no_choice'));
    const code = p.require_code ? ($('#code').value || '').trim().toUpperCase() : null;
    if (p.require_code && !code) return showErr(errText('code_required'));
    busy = true;
    const btn = $('#submit');
    btn.disabled = true; btn.innerHTML = `<span class="spinner"></span> ${t('v.sending')}`;
    try {
      const [fp, nonce] = await Promise.all([fpPromise, ensurePow()]);
      const r = await EV.rpc('cast_vote', {
        p_slug: slug, p_option_ids: [...selected], p_device_token: token,
        p_device_hash: fp.deviceHash, p_hw_hash: fp.hwHash, p_code: code, p_pow_nonce: nonce,
        p_platform: EVDevice.platform(), p_automation: EVDevice.isAutomation(),
      });
      if (r.ok || r.error === 'already_voted' || r.error === 'already_voted_fingerprint') {
        try { localStorage.setItem(votedKey, String(Date.now())); } catch {}
        data.has_voted = true;
        if (!r.ok) EV.toast(errText(r.error));
        renderedKey = ''; render();
        if (navigator.vibrate) navigator.vibrate(40);
      } else {
        showErr(errText(r.error));
        if (r.error === 'ended' || r.error === 'not_started') { renderedKey = ''; await load(); }
      }
    } catch (e) {
      showErr(t('v.netErr'));
    } finally {
      busy = false;
      if (document.body.contains(btn)) { btn.disabled = selected.size === 0; btn.textContent = t('v.vote'); }
    }
  }

  function updateTimer() {
    if (!data || !data.found) return;
    const p = data.poll, now = EV.now();
    const tm = $('#timer');
    if (tm && p.end_at) {
      const left = new Date(p.end_at).getTime() - now;
      tm.textContent = '⏱ ' + EV.fmtDuration(left);
      tm.classList.toggle('urgent', left < 60000);
      if (left <= 0) { renderedKey = ''; load(); }
    }
    const s = $('#startCountdown');
    if (s && p.start_at) {
      const left = new Date(p.start_at).getTime() - now;
      s.textContent = EV.fmtDuration(left);
      if (left <= 0) { renderedKey = ''; load(); }
    }
  }

  async function init() {
    if (!slug) {
      app.innerHTML = `<div class="event-head"><span class="spacer"></span>${I18N.switcher()}</div>
        <div class="card big-state"><div class="icon">📱</div><h2>${t('v.scanTitle')}</h2><p class="muted">${t('v.scanHint')}</p></div>`;
      I18N.bindSwitchers(app);
      return;
    }
    token = await EVDevice.getToken();
    fpPromise = EVDevice.fingerprint();
    await load();
    setInterval(updateTimer, 500);
    // refresh state periodically (detects early close / extension / results release)
    setInterval(() => { if (!busy && document.visibilityState === 'visible') load(); }, 10000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') load(); });
  }
  init();
})();
