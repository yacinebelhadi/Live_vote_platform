/* EventVote — big-screen display: QR + countdown + live counter, then results reveal */
(function () {
  'use strict';
  const { $, $$, esc, t } = EV;
  const stage = $('#dStage'), head = $('#dHead'), foot = $('#dFoot');
  if (!EV.configured) { document.body.className = ''; document.body.innerHTML = EV.notConfiguredHTML; return; }

  // controls + language switcher
  $('#ctrlLang').innerHTML = I18N.switcher('btn-sm');
  I18N.bindSwitchers($('#ctrlLang'));
  $('#btnReplay').textContent = t('d.replay');
  $('#btnFull').textContent = t('d.fullscreen');

  const slug = (EV.param('p') || '').trim();
  if (!slug) { stage.textContent = t('d.addParam'); return; }

  let data, mode = null, results = null, forceQR = false;
  // "Scan to vote" in all three languages so a mixed audience understands it immediately
  const scanAll = () => {
    const order = [I18N.lang, ...Object.keys(I18N.LANGS).filter((l) => l !== I18N.lang)];
    return order.map((l, i) => `<span lang="${l}" dir="${l === 'ar' ? 'rtl' : 'ltr'}" class="${i ? 'scan-alt' : ''}">${esc(I18N.dict[l]['d.scan'])}</span>`).join('');
  };

  async function load() {
    const t0 = Date.now();
    try { data = await EV.rpc('get_poll_public', { p_slug: slug }); } catch { return; }
    EV.syncClock(data.server_now, t0);
    EV.applyBrand(data.settings);
    renderHead();
    if (!data.found) { setMode('msg'); stage.className = 'center-msg'; stage.textContent = t('v.notFound'); return; }
    document.title = data.poll.title;
    const ended = data.poll.state === 'ended';
    if (ended && !forceQR) {
      if (!results || !results.visible) {
        try { results = await EV.rpc('get_results', { p_slug: slug }); } catch {}
      }
      if (results && results.visible) { if (mode !== 'results') { setMode('results'); renderResults(); } }
      else { setMode('closed'); renderClosed(); }
    } else {
      if (!ended) results = null;
      if (mode !== 'live') { setMode('live'); renderLive(); }
      updateLive();
    }
    $('#btnToggle').hidden = !ended;
    $('#btnToggle').textContent = forceQR ? t('d.showResults') : t('d.showQR');
    $('#btnReplay').hidden = mode !== 'results';
  }

  function setMode(m) { mode = m; }

  function renderHead() {
    const s = data.settings || {}, logo = EV.safeUrl((data.poll && data.poll.logo_url) || s.logo_url);
    const html = `${logo ? `<img src="${esc(logo)}" alt="">` : ''}<div class="ev" dir="auto">${esc(s.event_name || '')}${s.organizer ? `<small dir="auto">${esc(s.organizer)}</small>` : ''}</div>`;
    if (head.dataset.h !== html) { head.innerHTML = html; head.dataset.h = html; }
  }

  function renderLive() {
    const p = data.poll, url = EV.voteUrl(slug);
    stage.className = 'stage';
    stage.innerHTML = `
      <div class="qr-card"><div id="qr"></div><div class="scan">${scanAll()}</div></div>
      <div class="info">
        <h1 dir="auto">${esc(p.title)}</h1>
        ${p.description ? `<div class="desc" dir="auto">${esc(p.description)}</div>` : ''}
        <div class="clock-label" id="clockLabel"></div>
        <div class="clock" id="clock" dir="ltr"></div>
        <div class="count ${p.show_vote_count ? '' : 'hidden'}"><b id="count"></b><span id="countWord"></span></div>
        <div class="url" dir="ltr">${esc(url.replace(/^https?:\/\//, ''))}</div>
      </div>`;
    EV.renderQR($('#qr'), url, p.logo_url || data.settings.logo_url);
    foot.textContent = '';
  }

  function updateLive() {
    if (mode !== 'live' || !data) return;
    const p = data.poll, now = EV.now(), label = $('#clockLabel'), clock = $('#clock');
    if (!clock) return;
    let left = null;
    if (p.state === 'draft') { label.textContent = t('d.notOpen'); clock.textContent = '—'; }
    else if (p.state === 'upcoming') { left = new Date(p.start_at) - now; label.textContent = t('d.opensIn'); clock.textContent = EV.fmtDuration(left); }
    else if (p.state === 'open' && p.end_at) { left = new Date(p.end_at) - now; label.textContent = t('d.timeLeft'); clock.textContent = EV.fmtDuration(left); }
    else if (p.state === 'open') { label.textContent = t('d.open'); clock.textContent = t('d.liveBadge'); }
    else { label.textContent = t('d.closed'); clock.textContent = '00:00'; }
    clock.classList.toggle('urgent', p.state === 'open' && left != null && left < 30000);
    if (left != null && left <= 0) load();
    const c = $('#count');
    if (c && data.total_votes != null) {
      const txt = EV.fmtInt(data.total_votes);
      if (c.textContent !== txt) { c.textContent = txt; $('#countWord').textContent = t('votesWord', { n: data.total_votes }); }
    }
  }

  function renderClosed() {
    stage.className = 'center-msg';
    stage.innerHTML = `<div><div style="font-size:8vh">🗳️</div><div style="color:#fff;font-weight:800;font-size:5vh" dir="auto">${esc(data.poll.title)}</div>
      <div>${t('d.closedMsg', { votes: t('votesN', { n: data.total_votes ?? 0 }) })}</div></div>`;
  }

  function renderResults() {
    const r = results;
    const list = r.options.filter((o) => !r.top_n || o.rank <= r.top_n);
    const pod = list.slice(0, Math.min(3, list.length)), rest = list.slice(pod.length);
    const order = [1, 0, 2].filter((i) => pod[i]);
    stage.className = 'res-stage';
    stage.innerHTML = `
      <div><h1 dir="auto">${esc(r.title)}</h1>
        <div class="sub">${t('votersN', { n: r.total_votes })} · ${r.top_n ? t('d.topX', { n: Math.min(r.top_n, r.option_count) }) : t('d.all')}</div></div>
      <div class="podium">${order.map((i) => {
        const o = pod[i];
        return `<div class="p p${i + 1}" data-step="${i}">
          ${EV.safeUrl(o.image_url) ? `<img src="${esc(EV.safeUrl(o.image_url))}" alt="">` : ''}
          <div class="who" dir="auto">${esc(o.label)}</div>
          <div class="pct"><b>${EV.fmtPct(o.percent)}</b> · ${t('votesN', { n: o.votes })}</div>
          <div class="block">${o.rank}</div></div>`;
      }).join('')}</div>
      ${rest.length ? `<div class="rest results">${rest.map((o) => `
        <div class="res-item">
          <div class="res-top"><span class="res-rank">#${o.rank}</span><span class="res-label" dir="auto">${esc(o.label)}</span>
            <span class="res-val">${EV.fmtPct(o.percent)} <span class="muted">· ${EV.fmtInt(o.votes)}</span></span></div>
          <div class="res-track"><div class="res-bar" data-w="${list[0].votes ? (o.votes / list[0].votes) * 100 : 0}"></div></div>
        </div>`).join('')}</div>` : ''}`;
    // make the podium fit if there is a long "rest" list
    if (rest.length > 4) $$('.podium .block', stage).forEach((b) => (b.style.height = parseFloat(getComputedStyle(b).height) * 0.6 + 'px'));
    reveal();
  }

  async function reveal() {
    const items = $$('.rest .res-item', stage).reverse();
    for (const it of items) { it.classList.add('show'); const b = $('.res-bar', it); b.style.width = b.dataset.w + '%'; await EV.sleep(450); }
    for (const step of [2, 1, 0]) {
      const el = $(`.podium .p[data-step="${step}"]`, stage);
      if (el) { await EV.sleep(step === 0 ? 1100 : 700); el.classList.add('show'); }
    }
  }

  $('#btnFull').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}));
  $('#btnToggle').onclick = () => { forceQR = !forceQR; mode = null; load(); };
  $('#btnReplay').onclick = () => { renderResults(); };
  document.addEventListener('keydown', (e) => { if (e.key === 'f' && e.target.tagName !== 'SELECT') $('#btnFull').click(); });

  load();
  setInterval(updateLive, 250);
  setInterval(load, 2500);
})();
