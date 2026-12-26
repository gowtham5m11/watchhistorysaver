(() => {
  'use strict';
  const WHS = (globalThis.WHS = globalThis.WHS || {});
  const ui = WHS.ui;
  const { api, send, el, button } = ui;
  const $ = (id) => document.getElementById(id);
  const RECENT = 8;

  let tab = null;
  let state = null;
  let entries = [];
  let currentOpen = null; // 'fix' or 'report' while that panel is open

  const isPaused = () => Boolean(state.pause && (state.pause.until === -1 || state.pause.until > Date.now()));

  async function open(url) {
    await api.tabs.create({ url });
    window.close();
  }

  // Plain clicks open a tab and close the popup; modified clicks keep their usual meaning.
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    open(a.href).catch(() => ui.showError("That page couldn't be opened."));
  });

  async function load() {
    [tab] = await api.tabs.query({ active: true, currentWindow: true });
    const [s, l] = await Promise.all([
      send({ t: 'getState', tabId: tab?.id }),
      send({ t: 'list', includeHidden: true }),
    ]);
    if (state && state.activeProfile !== s.activeProfile) ui.clearUndo();
    state = s;
    entries = l.entries;
  }

  async function refresh() {
    await load();
    drawHeader();
    drawNotices();
    drawPause();
    drawRecent();
    if (!currentOpen) drawCurrent();
  }

  // ---- profiles ----

  function drawHeader() {
    const select = $('profile');
    if (document.activeElement !== select || select.options.length !== state.profiles.length) {
      ui.fillSelect(select, state.profiles.map((p) => [p.id, p.name]), state.activeProfile);
    }
    select.value = state.activeProfile;
  }

  function nameForm(label, value, submit, onSave, onCancel) {
    const input = el('input', { type: 'text', 'aria-label': label, maxlength: 40, autocomplete: 'off', value });
    const form = el('form', {}, input, el('button', { type: 'submit' }, submit), onCancel && button('Cancel', onCancel, { class: 'text' }));
    ui.onAct(form, 'submit', async () => {
      const name = input.value.trim();
      if (!name) {
        input.focus();
        throw new Error('Enter a profile name.');
      }
      await onSave(name);
    });
    return form;
  }

  function drawProfiles(mode = {}) {
    const redraw = async (text) => {
      await refresh();
      drawProfiles();
      $('manage').focus();
      if (text) ui.showStatus(text);
    };
    const row = (p) => {
      if (mode.rename === p.id) {
        return el('li', {}, nameForm(`New name for ${p.name}`, p.name, 'Save name', async (name) => {
          await send({ t: 'renameProfile', id: p.id, name });
          await redraw('Profile renamed.');
        }, () => drawProfiles()));
      }
      if (mode.remove === p.id) {
        return el('li', {}, ui.confirmBox({
          text: `Delete ${p.name} and everything saved in it? This can't be undone.`,
          yes: 'Delete profile',
          no: 'Keep profile',
          danger: true,
          onYes: async () => {
            await send({ t: 'deleteProfile', id: p.id });
            await redraw('Profile deleted.');
          },
          onNo: () => drawProfiles(),
        }));
      }
      return el('li', {},
        el('span', { class: 'name', title: p.name }, p.name),
        button('Rename', () => {
          drawProfiles({ rename: p.id });
          $('profiles').querySelector('li input').select();
        }, { class: 'text', 'aria-label': `Rename ${p.name}` }),
        state.profiles.length > 1 && button('Delete', () => {
          drawProfiles({ remove: p.id });
          $('profiles').querySelector('.confirm button:last-child').focus();
        }, { class: 'text danger', 'aria-label': `Delete ${p.name}` }));
    };
    const add = nameForm('Name for a new profile', '', 'Add profile', async (name) => {
      await send({ t: 'addProfile', name });
      await redraw(`Added ${name}.`);
    });
    add.classList.add('add');
    add.querySelector('input').placeholder = 'New profile name';
    $('profiles').replaceChildren(
      el('ul', {}, state.profiles.map(row)),
      add,
      el('p', { class: 'hint' }, 'Each profile has its own history and site choices. Profiles have no password, so anyone using this browser can open them.'));
  }

  $('manage').addEventListener('click', () => {
    if (!state) return;
    const show = $('profiles').hidden;
    $('profiles').hidden = !show;
    $('manage').setAttribute('aria-expanded', String(show));
    if (show) drawProfiles();
  });

  ui.onAct($('profile'), 'change', async () => {
    try {
      await send({ t: 'switchProfile', id: $('profile').value });
      ui.clearUndo();
      currentOpen = null;
    } finally {
      await refresh();
    }
  });

  // ---- notices and pause ----

  function drawNotices() {
    const list = [];
    const { ready, release } = state.update || {};
    if (ready && ready !== state.version) {
      list.push(el('div', { class: 'notice' },
        el('p', {}, el('strong', {}, 'Update ready. '), 'Your place is saved first.'),
        button('Restart extension', async () => {
          // The restart can cut off the reply, so silence is not an error here.
          const reply = await api.runtime.sendMessage({ t: 'applyUpdate' }).catch(() => null);
          if (reply && !reply.ok) throw new Error(reply.error || "The extension couldn't restart.");
          window.close();
        }, { key: 'restart' })));
    }
    if (release && ui.webUrl(release.url) && release.version !== state.version) {
      list.push(el('div', { class: 'notice' },
        el('p', {}, el('strong', {}, 'New version available. '), `Version ${release.version}`),
        ui.link('Open download page', release.url, { key: 'release' })));
    }
    if (isPaused()) {
      const until = state.pause.until === -1
        ? 'Until you turn it back on.'
        : `Until ${new Date(state.pause.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
      list.push(el('div', { class: 'notice' },
        el('p', {}, el('strong', {}, 'Tracking is paused. '), until),
        button('Turn on', () => setPause('off'), { key: 'unpause', 'aria-label': 'Turn tracking back on' })));
    }
    ui.keepFocus($('notices'), () => $('notices').replaceChildren(...list));
  }

  async function setPause(mode) {
    await send({ t: 'setPause', mode });
    await refresh();
    if (mode === 'off') {
      ui.showStatus('Tracking is on.');
      $('pause').querySelector('button')?.focus();
    } else {
      $('notices').querySelector('[data-key="unpause"]')?.focus();
    }
  }

  function drawPause() {
    ui.keepFocus($('pause'), () => $('pause').replaceChildren(isPaused()
      ? el('span', { class: 'muted' }, 'Nothing is being saved')
      : el('div', { class: 'actions', role: 'group', 'aria-label': 'Pause tracking' },
        el('span', {}, 'Pause:'),
        button('1 hour', () => setPause('hour'), { class: 'text', key: 'hour', 'aria-label': 'Pause tracking for 1 hour' }),
        button('Until I turn it on', () => setPause('forever'), { class: 'text', key: 'forever', 'aria-label': 'Pause tracking until I turn it on' }))));
  }

  // ---- this site ----


  function siteText(site) {
    if (isPaused()) return 'Paused. Nothing is saved on any site.';
    if (site === 'yes') return 'Your place is being saved here.';
    if (site === 'never') return "Nothing is saved here, and we won't ask. Titles already in your list stay.";
    return "Not saving here. We'll ask each time you open this site, or you can turn it on now.";
  }

  function drawCurrent() {
    const box = $('current');
    // A page with no report from its content script still has a site.
    const site = state.current?.site || WHS.parse.siteOf(tab?.url || '');
    if (!site) {
      box.replaceChildren(el('p', { class: 'muted' }, "This is a browser page, so there's nothing to track here."));
      return;
    }
    const cur = state.current || { site, state: 'new', meta: null };
    if (cur.state === 'ignored') {
      box.replaceChildren(el('h2', {}, site), el('p', { class: 'state' }, 'YouTube is ignored, so nothing is saved here.'));
      return;
    }
    const track = el('input', { type: 'checkbox', class: 'switch', role: 'switch', key: 'track' });
    track.checked = cur.state === 'yes';
    ui.onAct(track, 'change', async () => {
      currentOpen = null;
      try {
        await send({ t: 'setSite', site, yes: track.checked });
      } finally {
        await refresh();
      }
    });
    ui.keepFocus(box, () => box.replaceChildren(
      el('h2', {}, site),
      el('label', { class: 'track' }, 'Track this site', track),
      el('p', { class: 'state' }, siteText(cur.state)),
      playing(cur)));
  }

  function playing(cur) {
    if (!(cur.duration > 0)) return el('p', { class: 'playing muted' }, 'No video found on this page yet.');
    if (entries.some((e) => e.id === cur.entryId && e.hidden)) {
      return el('p', { class: 'playing muted' }, "You've hidden the title playing here.");
    }
    const meta = cur.meta || { type: 'movie', title: '' };
    const panel = el('div');
    const fix = button('Fix details', () => toggle('fix'), { class: 'text', key: 'fix', 'aria-expanded': 'false' });
    const report = state.repo
      && button('Report wrong title', () => toggle('report'), { class: 'text', key: 'report', 'aria-expanded': 'false' });

    const close = () => {
      const was = currentOpen;
      currentOpen = null;
      drawCurrent();
      $('current').querySelector(`[data-key="${was}"]`)?.focus();
    };
    const tabId = tab.id;
    const fixForm = () => ui.detailsForm({
      values: meta,
      submit: 'Save details',
      onCancel: close,
      onSubmit: async (details) => {
        await send({ t: 'correct', tabId, meta: details });
        await load();
        close();
        drawRecent();
        ui.showStatus('Details saved. This page will be read correctly from now on.');
      },
    });
    const reportBox = () => ui.confirmBox({
      text: 'This opens a GitHub issue for you to check and submit. GitHub issues are public. It includes this site\'s name, the details we detected and the extension version, not your history.',
      yes: 'Open GitHub issue',
      onYes: async () => {
        const { url } = await send({ t: 'reportUrl', tabId });
        if (!ui.webUrl(url)) throw new Error("The report couldn't be created for this page.");
        await open(url);
      },
      onNo: close,
    });
    function toggle(name) {
      if (currentOpen === name) return close();
      currentOpen = name;
      panel.replaceChildren(name === 'fix' ? fixForm() : reportBox());
      fix.setAttribute('aria-expanded', String(name === 'fix'));
      if (report) report.setAttribute('aria-expanded', String(name === 'report'));
      panel.querySelector('input, button').focus();
    }

    const finished = cur.position / cur.duration >= 0.95;
    return el('div', { class: 'playing' },
      el('h3', { title: meta.title }, meta.title || 'Title not found'),
      el('p', { class: 'times' }, [ui.epLabel(meta), ui.progressText({ ...cur, finished })].filter(Boolean).join(', ')),
      ui.progressBar({ ...cur, finished }),
      el('div', { class: 'actions' }, fix, report),
      panel);
  }

  // ---- recent ----

  function drawRecent() {
    const shown = entries.filter((e) => !e.hidden).slice(0, RECENT);
    ui.keepFocus($('recent'), () => $('recent').replaceChildren(...shown.map(recentRow)));
    $('empty').hidden = shown.length > 0;
    $('empty').textContent = entries.length
      ? 'All your titles are hidden. You can see them in your full history.'
      : `Nothing saved yet. Play something as usual. After about ${waitText()} of watching, we'll ask if you want your place saved on that site.`;
  }

  function recentRow(entry) {
    const ep = ui.currentEpisode(entry);
    const next = ep?.finished && entry.next;
    const nextLabel = next && ['Up next:', WHS.parse.fmtEp({ type: 'series', ...next })].join(' ');
    return el('li', {},
      ui.link(entry.title, entry.url, { class: 'title', title: entry.title, key: `open:${entry.id}` }),
      button('\u00d7', () => ui.deleteWithUndo(entry, refresh, () => $('recent-title').focus()),
        { class: 'remove', title: 'Delete', 'aria-label': `Delete ${entry.title}`, key: `delete:${entry.id}` }),
      el('div', {},
        el('div', { class: 'where' },
          el('span', { class: 'times' }, [ui.epLabel(entry), ui.progressText(ep), ui.serverText(ep, state?.settings)].filter(Boolean).join(', ')),
          el('span', { class: 'muted', title: entry.site }, entry.site || '')),
        next && el('div', { class: 'times' }, ui.link(nextLabel, next.url, { key: `next:${entry.id}` })),
        ui.progressBar(ep)));
  }

  refresh().catch((err) => {
    $('current').replaceChildren(el('p', { role: 'alert' }, err.message));
  });
  // A failed background refresh keeps what is already on screen.
  ui.onDataChange(() => refresh().catch(() => {}));
})();
