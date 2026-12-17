/* EventVote — admin dashboard */
(function () {
  'use strict';
  const { $, $$, esc, t } = EV;
  const view = $('#view');
  if (!EV.configured) { view.innerHTML = EV.notConfiguredHTML; return; }
  const sb = EV.sb;

  let settings = {}, session = null, refreshTimer = null;

  // static chrome
  $('[data-nav="polls"]').textContent = t('nav.polls');
  $('[data-nav="settings"]').textContent = t('nav.branding');
  $('#logout').textContent = t('a.logout');
  $('#langSlot').innerHTML = I18N.switcher('btn-sm');
  I18N.bindSwitchers($('#langSlot'));

  const visLabel = (v) => t('vis.' + v);
  const reasonLabel = (k) => (t('r.' + k) === 'r.' + k ? k : t('r.' + k));

  /* ------------------------------------------------------------------ auth */
  async function boot() {
    const { data } = await sb.auth.getSession();
    session = data.session;
    sb.auth.onAuthStateChange((_e, s) => { const was = !!session; session = s; if (was !== !!s) route(); });
    window.addEventListener('hashchange', route);
    route();
  }

  function loginView(msg) {
    $('#topbar').classList.add('hidden');
    view.innerHTML = `<div class="card login-box">
      <div class="row"><h1 style="margin:0">${t('a.signIn')}</h1><span class="spacer"></span>${I18N.switcher('btn-sm')}</div>
      <p class="muted small">${t('a.dashboard')}</p>
      <form id="loginForm">
        <div class="field"><label for="em">${t('a.email')}</label><input id="em" type="email" dir="ltr" autocomplete="username" required></div>
        <div class="field"><label for="pw">${t('a.password')}</label><input id="pw" type="password" dir="ltr" autocomplete="current-password" required></div>
        <div id="lerr">${msg ? `<div class="alert bad">${esc(msg)}</div>` : ''}</div>
        <button class="btn btn-primary btn-block" type="submit">${t('a.signInBtn')}</button>
      </form></div>`;
    I18N.bindSwitchers(view);
    $('#loginForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button[type=submit]', e.target); btn.disabled = true;
      const { error } = await sb.auth.signInWithPassword({ email: $('#em').value.trim(), password: $('#pw').value });
      btn.disabled = false;
      if (error) $('#lerr').innerHTML = `<div class="alert bad">${esc(error.message)}</div>`;
    };
  }

  async function ensureAdmin() {
    let ok = false;
    try { ok = await EV.rpc('is_admin'); } catch {}
    if (!ok) {
      $('#topbar').classList.add('hidden');
      view.innerHTML = `<div class="card" style="max-width:640px;margin:8vh auto">
        <h2>${t('a.notAdmin')}</h2>
        <p>${t('a.notAdminBody', { email: esc(session.user.email) })}</p>
        <p>${t('a.runSql')}</p>
        <pre dir="ltr" style="background:var(--surface-2);padding:.8rem;border-radius:8px;white-space:pre-wrap">insert into public.admins (user_id) values ('${esc(session.user.id)}');</pre>
        <button class="btn" id="lo2">${t('a.logout')}</button> <button class="btn btn-primary" data-reload>${t('a.didIt')}</button></div>`;
      $('#lo2').onclick = () => sb.auth.signOut();
      return false;
    }
    return true;
  }

  $('#logout').onclick = () => sb.auth.signOut();
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-print]')) window.print();
    if (e.target.closest('[data-reload]')) location.reload();
  });

  async function loadSettings() {
    const { data } = await sb.from('settings').select('*').eq('id', 1).single();
    settings = data || {};
    EV.applyBrand(settings);
    $('#topName').textContent = settings.event_name || 'EventVote';
    const logo = EV.safeUrl(settings.logo_url);
    $('#topLogo').classList.toggle('hidden', !logo);
    if (logo) $('#topLogo').src = logo;
  }

  /* ------------------------------------------------------------------ router */
  let adminChecked = false;
  async function route() {
    clearInterval(refreshTimer);
    if (!session) { adminChecked = false; return loginView(); }
    if (!adminChecked) { if (!(await ensureAdmin())) return; adminChecked = true; await loadSettings(); }
    $('#topbar').classList.remove('hidden');
    $('#who').textContent = session.user.email;
    const [, page, id] = (location.hash || '#/').split('/');
    $$('[data-nav]').forEach((a) => a.classList.toggle('active', (a.dataset.nav === 'settings') === (page === 'settings')));
    try {
      if (page === 'new') return await editorView(null);
      if (page === 'edit') return await editorView(id);
      if (page === 'stats') return await statsView(id);
      if (page === 'codes') return await codesView(id);
      if (page === 'settings') return await settingsView();
      return await listView();
    } catch (e) {
      view.innerHTML = `<div class="alert bad">${esc(e.message)}</div><a class="btn" href="#/">${t('a.back')}</a>`;
    }
  }

  const backBtn = () => `<a href="#/" class="btn btn-sm">${t('a.back')}</a>`;
  const screenUrl = (slug) => EV.displayUrl(slug) + '&lang=' + I18N.lang;

  /* ------------------------------------------------------------------ list */
  function windowText(p) {
    const s = p.start_at ? EV.fmtDate(p.start_at) : t('a.onPublish');
    const e = p.closed_at && (!p.end_at || p.closed_at < p.end_at) ? EV.fmtDate(p.closed_at) : p.end_at ? EV.fmtDate(p.end_at) : t('a.manualClose');
    return `${s} ${I18N.dir === 'rtl' ? '←' : '→'} ${e}`;
  }

  async function listView() {
    view.innerHTML = `<div class="row" style="margin-bottom:1rem"><h1 style="margin:0">${t('nav.polls')}</h1><span class="spacer"></span>
      <a class="btn btn-primary" href="#/new">${t('a.newPoll')}</a></div><div class="poll-list" id="plist"><span class="spinner"></span></div>`;
    const draw = async () => {
      const polls = await EV.rpc('admin_list_polls');
      const el = $('#plist'); if (!el) return;
      if (!polls.length) {
        el.innerHTML = `<div class="card big-state"><div class="icon">🗳️</div><h2>${t('a.noPolls')}</h2><p class="muted">${t('a.noPollsHint')}</p><a class="btn btn-primary" href="#/new">${t('a.createPoll')}</a></div>`;
        return;
      }
      el.innerHTML = polls.map((p) => `
        <div class="card poll-row" data-id="${esc(p.id)}" data-slug="${esc(p.slug)}">
          <div>
            <h3><span class="badge ${p.state}">${EV.stateLabel[p.state]}</span> <span dir="auto">${esc(p.title)}</span></h3>
            <div class="meta">
              <span>${t('votesN', { n: p.vote_count })}</span>
              <span>${t('a.optionsN', { n: p.option_count })} · ${p.multiple ? t('a.multiMax', { n: p.max_choices }) : t('a.single')}</span>
              <span>⏱ ${esc(windowText(p))}</span>
              <span>🏆 ${p.results_top_n ? t('a.top', { n: p.results_top_n }) : t('a.all')} · ${visLabel(p.results_visibility)}</span>
              <span>🛡 ${t('dd.' + p.dedup_level)}${p.require_code ? ' ' + t('a.plusCodes') : ''}${p.max_votes_per_ip ? ' ' + t('a.perIp', { n: p.max_votes_per_ip }) : ''}</span>
            </div>
          </div>
          <div class="actions">
            ${p.state === 'open' ? `<button class="btn-sm" data-act="extend">${t('a.plus5')}</button><button class="btn-sm btn-danger" data-act="close">${t('a.closeNow')}</button>`
              : `<button class="btn-sm btn-primary" data-act="start">${t('a.startNow')}</button>`}
            <a class="btn btn-sm" href="${esc(screenUrl(p.slug))}" target="_blank" rel="noopener">${t('a.screen')}</a>
            <a class="btn btn-sm" href="#/stats/${esc(p.id)}">${t('a.results')}</a>
            <a class="btn btn-sm" href="#/edit/${esc(p.id)}">${t('a.edit')}</a>
            <span class="menu"><button class="btn-sm" data-act="menu" aria-haspopup="true" aria-label="${t('a.more')}">⋯</button></span>
          </div>
        </div>`).join('');
    };
    await draw();
    $('#plist').onclick = (e) => onRowAction(e, draw);
    refreshTimer = setInterval(() => { if (!$('.menu-pop')) draw().catch(() => {}); }, 10000);
  }

  async function onRowAction(e, redraw) {
    const btn = e.target.closest('[data-act]'); if (!btn) return;
    const row = btn.closest('[data-id]'); const id = row.dataset.id, slug = row.dataset.slug;
    const act = btn.dataset.act;
    try {
      if (act === 'menu') {
        const open = $('.menu-pop'); if (open) { open.remove(); if (open.parentElement === btn.parentElement) return; }
        const pop = document.createElement('div'); pop.className = 'menu-pop';
        pop.innerHTML = `
          <button data-act="copy">${t('m.copy')}</button>
          <button data-act="qr">${t('m.qr')}</button>
          <button data-act="dup">${t('m.dup')}</button>
          <button data-act="codes">${t('m.codes')}</button>
          <button data-act="reset">${t('m.reset')}</button>
          <button data-act="del" class="btn-danger">${t('m.del')}</button>`;
        btn.parentElement.appendChild(pop);
        setTimeout(() => document.addEventListener('click', function h(ev) { if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener('click', h); } }), 0);
        return;
      }
      $('.menu-pop')?.remove();
      if (act === 'start') {
        const m = prompt(t('p.startMinutes'), '5');
        if (m === null) return;
        await EV.rpc('admin_set_window', { p_id: id, p_action: 'start', p_minutes: Math.max(0, parseInt(m, 10) || 0) });
        EV.toast(t('t.started'));
      } else if (act === 'close') {
        if (!confirm(t('p.closeConfirm'))) return;
        await EV.rpc('admin_set_window', { p_id: id, p_action: 'close' });
        EV.toast(t('t.closed'));
      } else if (act === 'extend') {
        await EV.rpc('admin_set_window', { p_id: id, p_action: 'extend', p_minutes: 5 }); EV.toast(t('t.plus5'));
      } else if (act === 'copy') {
        await navigator.clipboard.writeText(EV.voteUrl(slug)); EV.toast(t('t.copied')); return;
      } else if (act === 'qr') {
        const { data } = await sb.from('polls').select('logo_url').eq('id', id).single();
        await EV.downloadQR(EV.voteUrl(slug), (data && data.logo_url) || settings.logo_url, `qr-${slug}.png`); return;
      } else if (act === 'dup') {
        const nid = await EV.rpc('admin_duplicate_poll', { p_id: id }); EV.toast(t('t.duplicated')); location.hash = '#/edit/' + nid; return;
      } else if (act === 'codes') {
        location.hash = '#/codes/' + id; return;
      } else if (act === 'reset') {
        const w = t('w.reset');
        if ((prompt(t('p.resetConfirm', { word: w })) || '').trim().toUpperCase() !== w.toUpperCase()) return;
        await EV.rpc('admin_reset_poll', { p_id: id, p_reopen: confirm(t('p.resetTimes')) });
        EV.toast(t('t.reset'));
      } else if (act === 'del') {
        const w = t('w.delete');
        if ((prompt(t('p.deleteConfirm', { word: w })) || '').trim().toUpperCase() !== w.toUpperCase()) return;
        const { error } = await sb.from('polls').delete().eq('id', id); if (error) throw error;
        EV.toast(t('t.deleted'));
      }
      await redraw();
    } catch (err) { alert(err.message || err); }
  }

  /* ------------------------------------------------------------------ editor */
  const toLocalInput = (iso) => {
    if (!iso) return '';
    const d = new Date(iso), p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);

  async function editorView(id) {
    let poll = { title: '', description: '', multiple: false, max_choices: 2, published: false, results_top_n: 3,
      results_visibility: 'after_end', show_vote_count: true, dedup_level: 'strict', require_code: false,
      max_votes_per_ip: 0, ip_rate_per_min: 120, logo_url: '' };
    let options = [{ label: '' }, { label: '' }, { label: '' }], voteCount = 0;
    if (id) {
      const d = await EV.rpc('admin_get_poll', { p_id: id });
      if (!d.poll) throw new Error(t('e.notFound'));
      poll = d.poll; options = d.options; voteCount = d.vote_count;
    }
    const topPresets = [3, 5, 10, 0];
    view.innerHTML = `
      <div class="row" style="margin-bottom:1rem">${backBtn()}
        <h1 style="margin:0">${id ? t('e.editTitle') : t('e.newTitle')}</h1></div>
      ${voteCount ? `<div class="alert warn">${t('e.hasVotes', { n: voteCount })}</div>` : ''}
      <form id="ed" class="editor" novalidate>
        <div class="grid">
          <div class="card">
            <div class="field"><label for="f_title">${t('e.title')}</label><input id="f_title" dir="auto" maxlength="200" required value="${esc(poll.title)}" placeholder="${t('e.titlePh')}"></div>
            <div class="field"><label for="f_desc">${t('e.desc')}</label><textarea id="f_desc" dir="auto" rows="2" placeholder="${t('e.descPh')}">${esc(poll.description || '')}</textarea></div>
            <label>${t('e.options')}</label>
            <div id="optList"></div>
            <div class="row"><button type="button" class="btn-sm" id="addOpt">${t('e.addOpt')}</button>
              <button type="button" class="btn-sm" id="bulkOpt">${t('e.paste')}</button></div>
          </div>
          <div class="card">
            <h3>${t('e.type')}</h3>
            <label class="check"><input type="radio" name="mt" value="single" ${!poll.multiple ? 'checked' : ''}> ${t('e.single')}</label>
            <label class="check"><input type="radio" name="mt" value="multi" ${poll.multiple ? 'checked' : ''}> ${t('e.multiA')}
              <input id="f_max" type="number" min="1" max="50" value="${poll.max_choices}" style="width:5rem;padding:.2rem .4rem"> ${t('e.multiB')}</label>
          </div>
        </div>
        <div class="grid">
          <div class="card">
            <h3>${t('e.window')}</h3>
            <label class="check"><input type="checkbox" id="f_pub" ${poll.published ? 'checked' : ''}> ${t('e.published')}</label>
            <div class="field" style="margin-top:.7rem"><label for="f_start">${t('e.start')}</label><input type="datetime-local" id="f_start" value="${toLocalInput(poll.start_at)}">
              <div class="hint">${t('e.startHint')}</div></div>
            <div class="field"><label for="f_end">${t('e.end')}</label><input type="datetime-local" id="f_end" value="${toLocalInput(poll.end_at)}">
              <div class="row" style="margin-top:.4rem">${[2, 5, 10, 15, 30, 60].map((m) => `<button type="button" class="btn-sm" data-dur="${m}">${t('e.min', { n: m })}</button>`).join('')}</div>
              <div class="hint">${t('e.endHint')}</div></div>
            <div class="hint">${t('e.tip')}</div>
          </div>
          <div class="card">
            <h3>${t('e.results')}</h3>
            <div class="field"><label>${t('e.showTop')}</label>
              <div class="row"><div class="seg" id="topSeg">${topPresets.map((n) => `<button type="button" data-top="${n}">${n ? t('a.top', { n }) : t('a.all')}</button>`).join('')}</div>
                <input id="f_top" type="number" min="0" max="999" value="${poll.results_top_n}" style="width:5.5rem" aria-label="${t('e.topAria')}"></div>
              <div class="hint">${t('e.topHint')}</div></div>
            <div class="field"><label for="f_vis">${t('e.who')}</label>
              <select id="f_vis">
                <option value="after_end">${t('e.visAfter')}</option>
                <option value="live">${t('e.visLive')}</option>
                <option value="admin_only">${t('e.visAdmin')}</option>
              </select></div>
            <label class="check"><input type="checkbox" id="f_count" ${poll.show_vote_count ? 'checked' : ''}> ${t('e.showCount')}</label>
            <div class="field" style="margin-top:.7rem"><label for="f_logo">${t('e.logo')}</label>
              <input id="f_logo" type="url" dir="ltr" placeholder="${t('e.logoPh')}" value="${esc(poll.logo_url || '')}"></div>
          </div>
          <div class="card">
            <h3>${t('e.protect')}</h3>
            <label class="radio-card"><input type="radio" name="dd" value="strict" ${poll.dedup_level === 'strict' ? 'checked' : ''}>
              <span><b>${t('e.strictT')}</b><span class="small muted">${t('e.strictD')}</span></span></label>
            <label class="radio-card"><input type="radio" name="dd" value="standard" ${poll.dedup_level === 'standard' ? 'checked' : ''}>
              <span><b>${t('e.stdT')}</b><span class="small muted">${t('e.stdD')}</span></span></label>
            <label class="check" style="margin-top:.6rem"><input type="checkbox" id="f_code" ${poll.require_code ? 'checked' : ''}>
              <span>${t('e.codes')} <span class="hint" style="display:block">${t('e.codesHint')}</span></span></label>
            <div class="row" style="margin-top:.6rem;align-items:flex-start">
              <div style="flex:1;min-width:150px"><label for="f_ipmax">${t('e.ipMax')}</label><input id="f_ipmax" type="number" min="0" value="${poll.max_votes_per_ip}"><div class="hint">${t('e.ipMaxHint')}</div></div>
              <div style="flex:1;min-width:150px"><label for="f_rate">${t('e.rate')}</label><input id="f_rate" type="number" min="0" value="${poll.ip_rate_per_min}"><div class="hint">${t('e.rateHint')}</div></div>
            </div>
          </div>
          <div id="ederr"></div>
          <div class="row">
            <button class="btn btn-primary" type="submit" data-then="list">${t('e.save')}</button>
            <button class="btn" type="submit" data-then="start">${t('e.saveStart')}</button>
            <a class="btn" href="#/">${t('e.cancel')}</a>
          </div>
        </div>
      </form>`;
    $('#f_vis').value = poll.results_visibility;

    const list = $('#optList');
    const drawOpts = () => {
      list.innerHTML = options.map((o, i) => `
        <div class="opt-edit" data-i="${i}">
          <span class="handle">${i + 1}</span>
          <input class="o-label" dir="auto" maxlength="200" placeholder="${t('e.optPh', { n: i + 1 })}" value="${esc(o.label)}" aria-label="${t('e.optPh', { n: i + 1 })}">
          <input class="o-img img-url" type="url" dir="ltr" placeholder="${t('e.imgPh')}" value="${esc(o.image_url || '')}" aria-label="${t('e.imgPh')}">
          <span class="ops"><button type="button" class="btn-sm" data-op="up" title="${t('e.up')}" aria-label="${t('e.up')}" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn-sm" data-op="down" title="${t('e.down')}" aria-label="${t('e.down')}" ${i === options.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="btn-sm btn-danger" data-op="rm" title="${t('e.rm')}" aria-label="${t('e.rm')}">✕</button></span>
        </div>`).join('');
    };
    const syncOpts = () => $$('.opt-edit', list).forEach((row, i) => {
      options[i].label = $('.o-label', row).value; options[i].image_url = $('.o-img', row).value;
    });
    drawOpts();
    list.onclick = (e) => {
      const b = e.target.closest('[data-op]'); if (!b) return;
      syncOpts();
      const i = +b.closest('.opt-edit').dataset.i;
      if (b.dataset.op === 'rm') options.splice(i, 1);
      if (b.dataset.op === 'up') [options[i - 1], options[i]] = [options[i], options[i - 1]];
      if (b.dataset.op === 'down') [options[i + 1], options[i]] = [options[i], options[i + 1]];
      drawOpts();
    };
    $('#addOpt').onclick = () => { syncOpts(); options.push({ label: '' }); drawOpts(); $$('.o-label', list).pop().focus(); };
    $('#bulkOpt').onclick = () => {
      const txt = prompt(t('e.pastePrompt')); if (!txt) return;
      syncOpts(); options = options.filter((o) => o.label.trim() || o.id);
      txt.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).forEach((label) => options.push({ label }));
      drawOpts();
    };

    const topSync = () => $$('#topSeg button').forEach((b) => b.classList.toggle('on', +b.dataset.top === +$('#f_top').value));
    $('#topSeg').onclick = (e) => { const b = e.target.closest('[data-top]'); if (b) { $('#f_top').value = b.dataset.top; topSync(); } };
    $('#f_top').oninput = topSync; topSync();

    $$('[data-dur]').forEach((b) => (b.onclick = () => {
      const start = $('#f_start').value ? new Date($('#f_start').value) : new Date();
      $('#f_end').value = toLocalInput(new Date(start.getTime() + +b.dataset.dur * 60000).toISOString());
    }));

    let then = 'list';
    $$('#ed button[type=submit]').forEach((b) => b.addEventListener('click', () => (then = b.dataset.then)));
    $('#ed').onsubmit = async (e) => {
      e.preventDefault(); syncOpts();
      const err = (m) => ($('#ederr').innerHTML = `<div class="alert bad">${esc(m)}</div>`);
      const opts = options.filter((o) => o.label.trim());
      const title = $('#f_title').value.trim();
      if (!title) return err(t('e.errTitle'));
      if (opts.length < 2) return err(t('e.errOpts'));
      const labels = opts.map((o) => o.label.trim().toLowerCase());
      if (new Set(labels).size !== labels.length) return err(t('e.errDup'));
      const start = fromLocalInput($('#f_start').value), end = fromLocalInput($('#f_end').value);
      if (start && end && new Date(end) <= new Date(start)) return err(t('e.errEnd'));
      const multi = $('input[name=mt]:checked').value === 'multi';
      const payload = {
        id: id || null, title, description: $('#f_desc').value.trim(), multiple: multi,
        max_choices: multi ? Math.min(Math.max(1, +$('#f_max').value || 1), opts.length) : 1,
        published: then === 'start' ? true : $('#f_pub').checked,
        start_at: then === 'start' ? null : start, end_at: then === 'start' ? null : end,
        results_top_n: Math.max(0, +$('#f_top').value || 0), results_visibility: $('#f_vis').value,
        show_vote_count: $('#f_count').checked, dedup_level: $('input[name=dd]:checked').value,
        require_code: $('#f_code').checked, max_votes_per_ip: Math.max(0, +$('#f_ipmax').value || 0),
        ip_rate_per_min: Math.max(0, +$('#f_rate').value || 0), logo_url: $('#f_logo').value.trim(),
        options: opts.map((o) => ({ id: o.id || null, label: o.label.trim(), image_url: (o.image_url || '').trim() })),
      };
      try {
        const saved = await EV.rpc('admin_save_poll', { p: payload });
        if (then === 'start') {
          const m = prompt(t('p.duration'), '5'); if (m === null) { location.hash = '#/'; return; }
          await EV.rpc('admin_set_window', { p_id: saved, p_action: 'start', p_minutes: Math.max(0, parseInt(m, 10) || 0) });
        }
        EV.toast(t('t.saved'));
        location.hash = payload.require_code && !poll.require_code ? '#/codes/' + saved : '#/';
      } catch (ex) { err(ex.message); }
    };
  }

  /* ------------------------------------------------------------------ stats */
  async function statsView(id) {
    view.innerHTML = '<span class="spinner"></span>';
    const draw = async () => {
      const s = await EV.rpc('admin_poll_stats', { p_id: id });
      if (!$('#view')) return;
      const p = s.poll, r = s.results, total = s.total_votes;
      const rej = Object.entries(s.rejections || {}).sort((a, b) => b[1] - a[1]);
      const rejTotal = rej.reduce((a, [, n]) => a + n, 0);
      const dur = s.first_vote && s.last_vote ? new Date(s.last_vote) - new Date(s.first_vote) : 0;
      const peak = (s.timeline || []).reduce((m, x) => Math.max(m, x.n), 0);
      const leftMs = p.end_at ? new Date(p.end_at) - new Date(s.server_now) : null;
      const live = s.state === 'open' && leftMs != null;
      view.innerHTML = `
        <div class="row no-print" style="margin-bottom:1rem">
          ${backBtn()}
          <h1 style="margin:0"><span class="badge ${s.state}">${EV.stateLabel[s.state]}</span> <span dir="auto">${esc(p.title)}</span></h1>
          <span class="spacer"></span>
          ${s.state === 'open' ? `<button class="btn-sm" data-w="extend">${t('a.plus5')}</button><button class="btn-sm btn-danger" data-w="close">${t('a.closeNow')}</button>` : `<button class="btn-sm btn-primary" data-w="start">${t('a.startNow')}</button>`}
          <a class="btn btn-sm" target="_blank" rel="noopener" href="${esc(screenUrl(p.slug))}">${t('a.screen')}</a>
          <button class="btn-sm" id="csv">${t('s.csv')}</button>
          <button class="btn-sm" data-print>${t('s.print')}</button>
        </div>
        <div class="kpis">
          <div class="kpi"><div class="k-label">${t('s.total')}</div><div class="k-val">${EV.fmtInt(total)}</div><div class="k-sub">${p.multiple ? t('choicesN', { n: s.total_choices }) : t('s.onePerDevice')}</div></div>
          <div class="kpi"><div class="k-label">${live ? t('s.timeLeft') : t('s.duration')}</div><div class="k-val num"><span dir="ltr">${live ? EV.fmtDuration(leftMs) : dur ? EV.fmtDuration(dur) : '—'}</span></div><div class="k-sub">${esc(windowText(p))}</div></div>
          <div class="kpi"><div class="k-label">${t('s.blocked')}</div><div class="k-val">${EV.fmtInt(rejTotal)}</div><div class="k-sub">${total ? t('s.ofAttempts', { p: EV.fmtPct((rejTotal / (total + rejTotal)) * 100) }) : '&nbsp;'}</div></div>
          <div class="kpi"><div class="k-label">${t('s.networks')}</div><div class="k-val">${EV.fmtInt(s.unique_ips)}</div><div class="k-sub">${t('s.uniqueFp', { n: s.unique_fingerprints })}</div></div>
          <div class="kpi"><div class="k-label">${t('s.peak')}</div><div class="k-val">${EV.fmtInt(peak)}</div><div class="k-sub">${t('s.perMinute')}</div></div>
          ${s.codes.total ? `<div class="kpi"><div class="k-label">${t('s.codesUsed')}</div><div class="k-val">${EV.fmtInt(s.codes.used)}<span class="muted" style="font-size:1rem"> / ${EV.fmtInt(s.codes.total)}</span></div><div class="k-sub">${t('s.turnout', { p: EV.fmtPct((s.codes.used / s.codes.total) * 100) })}</div></div>` : ''}
        </div>
        <div class="two-col">
          <div class="card">
            <div class="row"><h2 style="margin:0">${t('s.results')}</h2><span class="spacer"></span>
              <span class="muted small">${t('s.publicShows', { top: p.results_top_n ? t('s.topLower', { n: p.results_top_n }) : t('s.allLower'), vis: visLabel(p.results_visibility) })}</span></div>
            <div id="resAll" style="margin-top:1rem"></div>
            <table class="simple" style="margin-top:1rem"><thead><tr><th>${t('s.rank')}</th><th>${t('s.option')}</th><th class="r">${t('s.votes')}</th><th class="r">${t('s.pctVoters')}</th>${p.multiple ? `<th class="r">${t('s.pctChoices')}</th>` : ''}</tr></thead><tbody>
              ${r.options.map((o) => `<tr style="${p.results_top_n && o.rank > p.results_top_n ? 'opacity:.55' : ''}"><td class="num">${o.rank}</td><td dir="auto">${esc(o.label)}</td><td class="r">${EV.fmtInt(o.votes)}</td><td class="r">${EV.fmtPct(o.percent)}</td>${p.multiple ? `<td class="r">${EV.fmtPct(s.total_choices ? (o.votes / s.total_choices) * 100 : 0)}</td>` : ''}</tr>`).join('')}
            </tbody></table>
          </div>
          <div class="grid">
            <div class="card"><h3 id="tlTitle">${t('s.perBucket', { b: t('s.minute') })}</h3><div class="chart-wrap" id="timeline"></div></div>
            <div class="card"><h3>${t('s.devices')}</h3><div id="plat"></div></div>
            <div class="card"><h3>${t('s.blockedTitle')}</h3>
              ${rej.length ? `<table class="simple"><tbody>${rej.map(([k, n]) => `<tr><td>${esc(reasonLabel(k))}</td><td class="r"><b>${EV.fmtInt(n)}</b></td></tr>`).join('')}</tbody></table>` : `<p class="muted">${t('s.noBlocked')}</p>`}
              <p class="small muted" style="margin-top:.6rem">${t('s.dupes', { n: EV.fmtInt(s.suspected_duplicates) })}${s.suspected_duplicates ? t('s.dupesHint') : ''}</p>
            </div>
          </div>
        </div>`;
      EV.renderResults($('#resAll'), r, { showAll: true });
      EV.syncClock(s.server_now);
      drawTimeline($('#timeline'), s.timeline || [], s.state === 'open' ? null : new Date(s.last_vote).getTime());
      drawPlatforms($('#plat'), s.platforms || {}, total);
      $('#csv').onclick = () => downloadCSV(`results-${p.slug}.csv`, [
        [t('s.rank'), t('s.option'), t('s.votes'), t('s.pctVoters')], ...r.options.map((o) => [o.rank, o.label, o.votes, o.percent]),
        [], [t('csv.totalVoters'), total], [t('csv.blocked'), rejTotal], [t('csv.exported'), new Date().toISOString()]]);
      $$('[data-w]').forEach((b) => (b.onclick = async () => {
        const a = b.dataset.w; let m = 5;
        if (a === 'start') { const v = prompt(t('p.duration'), '5'); if (v === null) return; m = parseInt(v, 10) || 0; }
        if (a === 'close' && !confirm(t('s.closeConfirm'))) return;
        await EV.rpc('admin_set_window', { p_id: id, p_action: a, p_minutes: m }); draw();
      }));
      return s.state;
    };
    const st = await draw();
    refreshTimer = setInterval(() => { if (document.visibilityState === 'visible' && !window.matchMedia('print').matches) draw().catch(() => {}); }, st === 'open' ? 4000 : 15000);
  }

  function drawTimeline(el, rows, stopAt) {
    if (!rows.length) { el.innerHTML = `<p class="muted">${t('s.noVotes')}</p>`; return; }
    // span: first vote → now (or end), at least 10 minutes so a single burst isn't one giant bar
    const t0 = new Date(rows[0].t).getTime();
    const endish = Math.min(stopAt || Infinity, Date.now() + EV.clockOffset);
    const t1 = Math.max(new Date(rows[rows.length - 1].t).getTime(), Math.floor(endish / 60000) * 60000, t0 + 9 * 60000);
    const spanMin = (t1 - t0) / 60000 + 1;
    const bucket = spanMin <= 60 ? 1 : spanMin <= 300 ? 5 : spanMin <= 1440 ? 30 : 120;
    $('#tlTitle').textContent = t('s.perBucket', { b: bucket === 1 ? t('s.minute') : t('s.minutes', { n: bucket }) });
    const nB = Math.ceil(spanMin / bucket), bins = new Array(nB).fill(0);
    rows.forEach((x) => { bins[Math.min(nB - 1, Math.floor((new Date(x.t).getTime() - t0) / 60000 / bucket))] += x.n; });
    const W = 520, H = 180, L = 34, B = 22, T = 8, max = Math.max(...bins), cw = (W - L) / nB;
    const nice = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v))); return [1, 2, 5, 10].map((k) => k * p).find((k) => k >= v); };
    const top = nice(Math.max(1, max)), ticks = [0, top / 2, top].filter((v, i, a) => Number.isInteger(v) && a.indexOf(v) === i);
    const y = (v) => H - B - (v / top) * (H - B - T);
    const fmtT = (i) => EV.fmtTime(t0 + i * bucket * 60000);
    const labelEvery = Math.ceil(nB / 6);
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${t('s.chartAria')}">
      <g class="axis">${ticks.map((v) => `<line class="grid-line" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${EV.fmtInt(v)}</text>`).join('')}
      ${bins.map((_, i) => (i % labelEvery === 0 ? `<text x="${L + i * cw + cw / 2}" y="${H - 6}" text-anchor="middle">${fmtT(i)}</text>` : '')).join('')}</g>
      ${bins.map((v, i) => {
        const bw = Math.max(1, cw - 2), x = L + i * cw + 1, h = Math.max(v ? 2 : 0, H - B - y(v));
        const r = Math.min(4, bw / 2, h);
        const path = h ? `M${x},${H - B} V${H - B - h + r} Q${x},${H - B - h} ${x + r},${H - B - h} H${x + bw - r} Q${x + bw},${H - B - h} ${x + bw},${H - B - h + r} V${H - B} Z` : '';
        return `<g data-i="${i}"><rect class="hit" x="${L + i * cw}" y="${T}" width="${cw}" height="${H - B - T}" fill="transparent"/>${path ? `<path class="bar" d="${path}"/>` : ''}</g>`;
      }).join('')}</svg><div class="tip hidden"></div>`;
    const tip = $('.tip', el), svg = $('svg', el);
    svg.addEventListener('mousemove', (e) => {
      const g = e.target.closest('g[data-i]'); $$('.bar.hover', el).forEach((b) => b.classList.remove('hover'));
      if (!g) { tip.classList.add('hidden'); return; }
      const i = +g.dataset.i; $('.bar', g)?.classList.add('hover');
      tip.textContent = `${fmtT(i)} · ${t('votesN', { n: bins[i] })}`;
      const rb = el.getBoundingClientRect(); tip.style.left = e.clientX - rb.left + 'px'; tip.style.top = e.clientY - rb.top - 6 + 'px';
      tip.classList.remove('hidden');
    });
    svg.addEventListener('mouseleave', () => { tip.classList.add('hidden'); $$('.bar.hover', el).forEach((b) => b.classList.remove('hover')); });
  }

  function drawPlatforms(el, plats, total) {
    const rows = Object.entries(plats).sort((a, b) => b[1] - a[1]);
    if (!rows.length) { el.innerHTML = `<p class="muted">${t('s.noVotes')}</p>`; return; }
    el.innerHTML = `<div class="results">${rows.map(([k, n]) => `
      <div class="res-item"><div class="res-top"><span class="res-label">${esc(k)}</span><span class="res-val">${EV.fmtPct((n / total) * 100)} <span class="muted small">· ${EV.fmtInt(n)}</span></span></div>
      <div class="res-track"><div class="res-bar" style="width:${(n / rows[0][1]) * 100}%;background:var(--series-1)"></div></div></div>`).join('')}</div>`;
  }

  function downloadCSV(name, rows) {
    const csv = rows.map((r) => r.map((v) => { const s = String(v ?? ''); return /[",\n;]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = name; a.click();
  }

  /* ------------------------------------------------------------------ access codes */
  async function codesView(id) {
    const d = await EV.rpc('admin_get_poll', { p_id: id });
    if (!d.poll) throw new Error(t('e.notFound'));
    const p = d.poll;
    const draw = async () => {
      const codes = await EV.rpc('admin_list_codes', { p_id: id });
      const used = codes.filter((c) => c.used_at).length;
      view.innerHTML = `
        <div class="row no-print" style="margin-bottom:1rem">${backBtn()}<h1 style="margin:0">${t('c.title', { title: `<span dir="auto">${esc(p.title)}</span>` })}</h1></div>
        ${!p.require_code ? `<div class="alert warn no-print">${t('c.notRequired', { id: esc(id) })}</div>` : ''}
        <div class="card no-print" style="margin-bottom:1rem"><div class="row">
          <label for="ncodes" style="margin:0">${t('c.generate')}</label><input id="ncodes" type="number" min="1" max="5000" value="50" style="width:7rem">
          <button class="btn btn-primary" id="gen">${t('c.genBtn')}</button><span class="spacer"></span>
          <span class="muted">${t('c.count', { n: EV.fmtInt(codes.length), u: EV.fmtInt(used) })}</span>
          <button class="btn" id="csvc">${t('s.csv')}</button><button class="btn" data-print>${t('c.printCards')}</button></div>
          <p class="hint">${t('c.hint')}</p></div>
        <div class="codes-grid">${codes.map((c, i) => `<div class="code-card ${c.used_at ? 'used' : ''}"><div class="small" dir="auto"><b>${esc(settings.event_name || '')}</b></div>
          <canvas data-i="${i}"></canvas><div class="code" dir="ltr">${esc(c.code)}</div><div class="small muted" dir="auto">${c.used_at ? t('c.used') : esc(p.title)}</div></div>`).join('')}</div>`;
      $$('.code-card canvas').forEach((cv) => {
        const q = EV.qrCanvas(EV.voteUrl(p.slug, codes[+cv.dataset.i].code), 4, 2, 'M');
        cv.width = q.width; cv.height = q.height; cv.getContext('2d').drawImage(q, 0, 0);
      });
      $('#gen').onclick = async () => {
        const n = Math.min(5000, Math.max(1, +$('#ncodes').value || 0));
        $('#gen').disabled = true;
        try { await EV.rpc('admin_generate_codes', { p_id: id, p_count: n }); EV.toast(t('t.generated', { n })); await draw(); }
        catch (e) { alert(e.message); $('#gen').disabled = false; }
      };
      $('#csvc').onclick = () => downloadCSV(`codes-${p.slug}.csv`, [[t('csv.code'), t('csv.link'), t('csv.usedAt')], ...codes.map((c) => [c.code, EV.voteUrl(p.slug, c.code), c.used_at || ''])]);
    };
    await draw();
  }

  /* ------------------------------------------------------------------ settings */
  async function settingsView() {
    await loadSettings();
    view.innerHTML = `<h1>${t('b.title')}</h1>
      <div class="editor">
        <form class="card" id="sf">
          <div class="field"><label for="s_name">${t('b.name')}</label><input id="s_name" dir="auto" maxlength="120" value="${esc(settings.event_name || '')}"></div>
          <div class="field"><label for="s_org">${t('b.org')}</label><input id="s_org" dir="auto" maxlength="120" value="${esc(settings.organizer || '')}"></div>
          <div class="field"><label for="s_color">${t('b.color')}</label><div class="row"><input id="s_color" type="color" value="${esc(settings.brand_color || '#5b3df5')}" style="width:4rem;height:2.6rem;padding:.2rem"><span class="hint">${t('b.colorHint')}</span></div></div>
          <div class="field"><label for="s_logo">${t('b.logo')}</label>
            <input id="s_logo" type="url" dir="ltr" placeholder="https://…/logo.png" value="${esc(settings.logo_url || '')}">
            <div class="row" style="margin-top:.5rem"><input id="s_file" type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" style="flex:1"><button type="button" class="btn-sm" id="s_up">${t('b.upload')}</button></div>
            <div class="hint">${t('b.logoHint')}</div></div>
          <button class="btn btn-primary" type="submit">${t('b.save')}</button>
        </form>
        <div class="card"><h3>${t('b.preview')}</h3><div id="pv" style="max-width:260px;margin:auto"></div><p class="hint" style="text-align:center">${t('b.previewHint')}</p></div>
      </div>`;
    const preview = () => EV.renderQR($('#pv'), EV.baseUrl() + '?p=preview', $('#s_logo').value);
    preview(); $('#s_logo').oninput = preview;
    $('#s_up').onclick = async () => {
      const f = $('#s_file').files[0]; if (!f) return alert(t('b.chooseImg'));
      if (f.size > 2 * 1024 * 1024) return alert(t('b.max'));
      const ext = (f.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z]/g, '');
      const path = `logo-${Date.now()}.${ext}`;
      const { error } = await sb.storage.from('branding').upload(path, f, { contentType: f.type, upsert: true, cacheControl: '31536000' });
      if (error) return alert(t('b.uploadFail') + error.message);
      $('#s_logo').value = sb.storage.from('branding').getPublicUrl(path).data.publicUrl; preview(); EV.toast(t('t.uploaded'));
    };
    $('#sf').onsubmit = async (e) => {
      e.preventDefault();
      const { error } = await sb.from('settings').update({
        event_name: $('#s_name').value.trim() || t('b.defaultName'), organizer: $('#s_org').value.trim() || null,
        brand_color: $('#s_color').value, logo_url: $('#s_logo').value.trim() || null, updated_at: new Date().toISOString(),
      }).eq('id', 1);
      if (error) return alert(error.message);
      await loadSettings(); EV.toast(t('t.brandSaved'));
    };
  }

  boot();
})();
