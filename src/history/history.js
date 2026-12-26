(() => {
  'use strict';
  const WHS = (globalThis.WHS = globalThis.WHS || {});
  const ui = WHS.ui;
  const { api, send, el, button } = ui;
  const $ = (id) => document.getElementById(id);
  const PAGE = 100;

  let state = null;
  let entries = [];
  let sites = [];
  let limit = PAGE;
  let editing = null; // id of the title being edited
  const expanded = new Set(); // ids with their episode list open
  const drawn = {}; // last data shown per settings list, to skip needless redraws

  async function load() {
    const [s, l, w] = await Promise.all([
      send({ t: 'getState' }),
      send({ t: 'list', includeHidden: true }),
      send({ t: 'listSites' }),
    ]);
    if (state && state.activeProfile !== s.activeProfile) {
      ui.clearUndo();
      editing = null;
      expanded.clear();
      clearMovePreview();
    }
    state = s;
    entries = l.entries;
    sites = w.sites;
  }

  // Pass background: true when the user didn't ask, so an open edit form is left alone.
  async function refresh(background) {
    await load();
    drawProfile();
    if (!(background === true && editing)) drawList();
    drawSettings();
  }

  function changed(name, data) {
    const text = JSON.stringify(data);
    if (drawn[name] === text) return false;
    drawn[name] = text;
    return true;
  }

  // ---- page switching ----

  function showView() {
    const settings = location.hash.startsWith('#settings');
    $('view-history').hidden = settings;
    $('view-settings').hidden = !settings;
    for (const [id, on] of [['nav-history', !settings], ['nav-settings', settings]]) {
      if (on) $(id).setAttribute('aria-current', 'page');
      else $(id).removeAttribute('aria-current');
    }
    document.title = `${settings ? 'Settings' : 'History'} - Watch History Saver`;
    if (location.hash === '#settings/alerts') $('alerts').scrollIntoView();
    else scrollTo(0, 0);
  }
  addEventListener('hashchange', () => {
    showView();
    $(location.hash.startsWith('#settings') ? 'settings-title' : 'history-title').focus({ preventScroll: true });
  });

  function drawProfile() {
    const select = $('profile');
    if (changed('profiles', state.profiles)) {
      ui.fillSelect(select, state.profiles.map((p) => [p.id, p.name]), state.activeProfile);
    }
    select.value = state.activeProfile;
    $('version').textContent = `Version ${state.version}`;
    const site = state.websiteUrl || '';
    if (ui.webUrl(site) || site.startsWith(api.runtime.getURL(''))) {
      $('website').href = site;
      $('website').hidden = false;
    }
  }

  ui.onAct($('profile'), 'change', async () => {
    try {
      await send({ t: 'switchProfile', id: $('profile').value });
    } finally {
      await refresh();
    }
  });

  // ---- history list ----

  function matches(entry, query) {
    if (!query) return true;
    const norm = WHS.parse.normTitle(query);
    return (norm && WHS.parse.normTitle(entry.title).includes(norm))
      || `${entry.title} ${entry.site || ''}`.toLowerCase().includes(query.toLowerCase());
  }

  function drawList() {
    const query = $('search').value.trim();
    const type = document.querySelector('[name="filter"]:checked').value;
    const showHidden = $('show-hidden').checked;
    const visible = entries.filter((e) => showHidden || !e.hidden);
    const found = visible.filter((e) => (type === 'all' || e.type === type) && matches(e, query));

    ui.keepFocus($('list'), () => {
      $('list').replaceChildren(...found.slice(0, limit).map(entryRow));
      if (!found.length) $('list').append(emptyRow(visible.length));
    });
    const total = found.length ? ui.count(found.length, 'title') : '';
    if ($('count').textContent !== total) $('count').textContent = total; // avoids repeat announcements
    $('more').hidden = found.length <= limit;
  }

  function emptyRow(visibleCount) {
    let head = 'No titles match';
    let text = 'Try a shorter search or a different filter.';
    if (!visibleCount && entries.length) {
      head = 'Everything here is hidden';
      text = 'Choose Show hidden to see your titles.';
    } else if (!entries.length) {
      head = 'Nothing saved yet';
      text = `Play something as usual. After about ${ui.count(state.settings.askAfterMinutes, 'minute')} of watching, we'll ask if you want your place saved on that site. You can also add a title yourself.`;
    }
    return el('li', { class: 'empty' }, el('strong', {}, head), text);
  }

  function redrawList() {
    limit = PAGE;
    drawList();
  }
  $('search').addEventListener('input', () => state && redrawList());
  $('show-hidden').addEventListener('change', () => state && redrawList());
  document.querySelectorAll('[name="filter"]').forEach((n) => n.addEventListener('change', () => state && redrawList()));
  $('more').addEventListener('click', () => {
    const first = limit;
    limit += PAGE;
    drawList();
    $('list').children[first]?.querySelector('a, button')?.focus();
  });

  const focusKey = (key) => {
    ([...$('list').querySelectorAll('[data-key]')].find((n) => n.dataset.key === key) || $('history-title')).focus();
  };

  function entryRow(entry) {
    const ep = ui.currentEpisode(entry);
    const next = ep?.finished && entry.next;
    const episodeCount = entry.type === 'movie' ? 0 : Object.keys(entry.episodes || {}).length;
    const isOpen = expanded.has(entry.id);
    const needsPick = state.settings.episodeAlerts && !entry.hidden && entry.tvmaze?.candidates?.length > 0;

    return el('li', { class: 'entry' },
      el('div', { class: 'entry-row' },
        el('div', {},
          el('h2', {}, ui.link(entry.title, entry.url, { key: `open:${entry.id}` }),
            entry.year && el('span', { class: 'year' }, ` ${entry.year}`)),
          el('p', { class: 'times' }, [ui.epLabel(entry), ui.progressText(ep), ui.serverText(ep, state.settings)].filter(Boolean).join(', ')),
          el('p', { class: 'muted about' }, [entry.site, ui.ago(ui.lastWatched(entry)), entry.hidden && 'Hidden'].filter(Boolean).join(', ')),
          next && el('p', { class: 'times' },
            ui.link(`Up next: ${WHS.parse.fmtEp({ type: 'series', ...next })}`, next.url, { key: `next:${entry.id}` })),
          needsPick && el('p', { class: 'note' }, el('a', { href: '#settings/alerts' }, 'Choose which show this is for alerts')),
          ui.progressBar(ep)),
        el('div', { class: 'actions entry-actions' },
          episodeCount > 0 && button(isOpen ? 'Hide episodes' : ui.count(episodeCount, 'episode'), () => {
            if (isOpen) expanded.delete(entry.id);
            else expanded.add(entry.id);
            drawList();
          }, { class: 'text', key: `episodes:${entry.id}`, 'aria-expanded': String(isOpen), 'aria-label': `${isOpen ? 'Hide episodes' : ui.count(episodeCount, 'episode')} of ${entry.title}` }),
          button('Edit', () => {
            editing = editing === entry.id ? null : entry.id;
            drawList();
            if (editing) $('list').querySelector('form input').focus();
          }, { class: 'text', key: `edit:${entry.id}`, 'aria-label': `Edit ${entry.title}`, 'aria-expanded': String(editing === entry.id) }),
          button(entry.hidden ? 'Unhide' : 'Hide', async () => {
            await send({ t: 'editEntry', id: entry.id, patch: { hidden: !entry.hidden } });
            await refresh();
            if (!$('list').contains(document.activeElement)) $('history-title').focus({ preventScroll: true });
            ui.showStatus(entry.hidden
              ? `${entry.title} is back in your list.`
              : `Hidden ${entry.title}. Your place is still saved.`);
          }, { class: 'text', key: `hide:${entry.id}`, 'aria-label': `${entry.hidden ? 'Unhide' : 'Hide'} ${entry.title}` }),
          button('Delete', () => {
            if (editing === entry.id) editing = null;
            return ui.deleteWithUndo(entry, refresh, () => $('history-title').focus({ preventScroll: true }));
          }, { class: 'text danger', key: `delete:${entry.id}`, 'aria-label': `Delete ${entry.title}` }))),
      editing === entry.id && el('div', { class: 'panel' }, editForm(entry, ep)),
      isOpen && episodeList(entry));
  }

  function episodeList(entry) {
    const list = Object.values(entry.episodes)
      .sort((a, b) => (a.season ?? 1) - (b.season ?? 1) || (a.episode ?? 0) - (b.episode ?? 0));
    return el('ul', { class: 'episodes', 'aria-label': `Episodes of ${entry.title}` }, list.map((ep) => el('li', { class: 'times' },
      ui.link(WHS.parse.fmtEp({ type: 'series', ...ep }) || 'Episode not known', ep.url),
      el('span', {}, [ui.progressText(ep), ui.serverText(ep, state.settings)].filter(Boolean).join(', ')),
      el('span', { class: 'muted' }, ui.ago(ep.updatedAt)))));
  }

  function editForm(entry, ep) {
    const before = {
      type: entry.type,
      title: entry.title,
      year: entry.year ?? null,
      season: entry.season ?? null,
      episode: entry.episode ?? null,
      position: ep?.position > 0 ? Math.floor(ep.position) : null,
      url: entry.url || '',
    };
    const close = () => {
      editing = null;
      drawList();
      focusKey(`edit:${entry.id}`);
    };
    return ui.detailsForm({
      values: before,
      time: true,
      link: true,
      submit: 'Save changes',
      onCancel: close,
      onSubmit: async (details) => {
        // Only send what changed, so an untouched field can't overwrite newer progress.
        const patch = {};
        for (const [name, value] of Object.entries(details)) {
          if (value !== before[name]) patch[name] = value;
        }
        if (patch.position === null) patch.position = 0;
        if (Object.keys(patch).length) await send({ t: 'editEntry', id: entry.id, patch });
        editing = null;
        await refresh();
        focusKey(`edit:${entry.id}`);
        ui.showStatus(`Saved ${details.title}.`);
      },
    });
  }

  function closeAdd() {
    $('add-panel').hidden = true;
    $('add-panel').replaceChildren();
    $('add').setAttribute('aria-expanded', 'false');
    $('add').focus();
  }

  $('add').addEventListener('click', () => {
    if (!$('add-panel').hidden) {
      closeAdd();
      return;
    }
    $('add-panel').replaceChildren(ui.detailsForm({
      time: true,
      length: true,
      link: true,
      submit: 'Add to history',
      onCancel: closeAdd,
      onSubmit: async (item) => {
        await send({ t: 'manualAdd', item });
        closeAdd();
        await refresh();
        ui.showStatus(`Saved ${item.title} to your history.`);
      },
    }));
    $('add-panel').hidden = false;
    $('add').setAttribute('aria-expanded', 'true');
    $('add-panel').querySelector('input').focus();
  });

  // ---- settings ----

  async function saveSettings(patch) {
    try {
      await send({ t: 'setSettings', patch });
      ui.showStatus('Setting saved.');
    } finally {
      await refresh();
    }
  }

  function drawSettings() {
    const s = state.settings;
    for (const [id, name] of [['min-minutes', 'minMinutes'], ['ask-minutes', 'askAfterMinutes']]) {
      if (document.activeElement !== $(id)) $(id).value = s[name];
    }
    $('remember-server').checked = s.rememberServer;
    $('update-notifs').checked = s.updateNotifs;
    $('release-check').checked = s.releaseCheck;
    if ($('auto-confirm').hidden) $('auto-delete').value = String(s.autoDeleteMonths || 0);
    drawSites();
    drawAlerts();
  }

  for (const [id, name] of [['min-minutes', 'minMinutes'], ['ask-minutes', 'askAfterMinutes']]) {
    ui.onAct($(id), 'change', async () => {
      const value = $(id).valueAsNumber;
      if (!Number.isFinite(value) || value < 0 || value > 600) {
        $(id).value = state.settings[name];
        throw new Error('Enter a number of minutes from 0 to 600.');
      }
      await saveSettings({ [name]: value });
    });
  }
  ui.onAct($('remember-server'), 'change', () => saveSettings({ rememberServer: $('remember-server').checked }));
  ui.onAct($('update-notifs'), 'change', () => saveSettings({ updateNotifs: $('update-notifs').checked }));
  ui.onAct($('release-check'), 'change', () => saveSettings({ releaseCheck: $('release-check').checked }));

  // Sites

  const SITE_TEXT = {
    yes: 'Saving your place',
    no1: "Not saving. We'll ask once more.",
    no2: "Not saving. We won't ask again.",
  };

  function drawSites() {
    if (!changed('sites', [state.activeProfile, sites])) return;
    $('no-sites').hidden = sites.length > 0;
    $('sites').hidden = !sites.length;
    $('move-sites').replaceChildren(...sites.map((s) => el('option', { value: s.site })));
    ui.keepFocus($('sites'), () => $('sites').replaceChildren(...sites.map(({ site, state: answer }) => {
      const toggle = el('input', { type: 'checkbox', class: 'switch', role: 'switch', key: `site:${site}`, 'aria-label': `Track ${site}` });
      toggle.checked = answer === 'yes';
      ui.onAct(toggle, 'change', async () => {
        try {
          await send({ t: 'setSite', site, yes: toggle.checked });
        } finally {
          drawn.sites = null;
          await refresh();
        }
      });
      return el('li', { class: 'row' },
        el('div', {}, el('strong', {}, site), el('span', { class: 'hint' }, SITE_TEXT[answer] || '')),
        toggle,
        button('Forget', async () => {
          await send({ t: 'forgetSite', site });
          await refresh();
          $('settings-title').focus({ preventScroll: true });
          ui.showStatus(`Forgot ${site}.`);
        }, { class: 'text', 'aria-label': `Forget ${site}` }));
    })));
  }

  // This site moved

  function clearMovePreview() {
    $('move-preview').replaceChildren();
    $('move-error').textContent = '';
  }

  function readSite(id) {
    const text = $(id).value.trim();
    const site = text && WHS.parse.siteOf(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!site) {
      $(id).focus();
      throw new Error('Enter both addresses, such as old.example and new.example.');
    }
    return site;
  }

  $('move').addEventListener('input', clearMovePreview);
  ui.onAct($('move'), 'submit', async () => {
    clearMovePreview();
    const from = readSite('move-from');
    const to = readSite('move-to');
    if (from === to) throw new Error('The old and new addresses are the same.');
    const typed = $('move-from').value + '\n' + $('move-to').value;
    const { changes } = await send({ t: 'movePreview', from, to });
    // The addresses may have been edited while the preview was loading.
    if (typed !== $('move-from').value + '\n' + $('move-to').value) return;
    if (!changes.length) {
      $('move-preview').replaceChildren(el('p', {}, `No saved links use ${from}, so there's nothing to change.`));
      return;
    }
    $('move-preview').replaceChildren(
      el('p', {}, `${ui.count(changes.length, 'title')} will have new links:`),
      el('ul', { class: 'changes', tabindex: '0', 'aria-label': 'Links that will change' }, changes.map((c) => el('li', {},
        el('strong', {}, c.title),
        el('span', { class: 'muted' }, `From ${c.from}`),
        el('span', {}, `To ${c.to}`)))),
      ui.confirmBox({
        text: `Your place will also be saved on ${to} from now on. Only confirm if you trust the new address.`,
        yes: `Update ${ui.count(changes.length, 'title')}`,
        onYes: async () => {
          await send({ t: 'moveSite', from, to });
          $('move').reset();
          clearMovePreview();
          await refresh();
          $('move-from').focus();
          ui.showStatus(`Saved links now use ${to}.`);
        },
        onNo: () => {
          clearMovePreview();
          $('move-from').focus();
        },
      }));
  }, (message) => { $('move-error').textContent = message; });

  // New episode alerts

  // Firefox asks for its own consent before data may be sent to another service.
  async function firefoxConsent() {
    if (typeof api.runtime.getBrowserInfo !== 'function' || !api.permissions?.request) return true;
    let asked;
    try {
      asked = api.permissions.request({ data_collection: ['websiteContent'] });
    } catch {
      return true; // Firefox versions without this permission; the page's own explanation applies.
    }
    return asked.catch((err) => {
      if (/data_collection/.test(err?.message || '')) return true;
      throw new Error("Firefox couldn't ask for permission. Try again.");
    });
  }

  function drawAlerts() {
    const on = state.settings.episodeAlerts;
    if (changed('alertsOn', on)) {
      ui.keepFocus($('alerts-actions'), () => $('alerts-actions').replaceChildren(...(on
        ? [
          button('Check now', async () => {
            ui.showStatus('Checking for new episodes\u2026');
            await send({ t: 'alertsCheck' });
            await refresh();
            ui.showStatus("Check finished. You'll get a notification for anything new.");
          }),
          button('Turn off alerts', () => saveSettings({ episodeAlerts: false }), { key: 'alerts' }),
        ]
        : [
          button('Turn on alerts and send my series titles', async () => {
            if (!(await firefoxConsent())) throw new Error('Alerts stay off because permission was not given.');
            await saveSettings({ episodeAlerts: true });
          }, { class: 'primary', key: 'alerts' }),
        ])));
      $('alerts-shows').hidden = !on;
    }
    if (!on) return;
    const shows = entries
      .filter((e) => e.type === 'series' && !e.hidden)
      .map(({ id, title, muted, tvmaze }) => ({ id, title, muted: Boolean(muted), tvmaze: tvmaze || null }))
      .sort((a, b) => Boolean(b.tvmaze?.candidates?.length) - Boolean(a.tvmaze?.candidates?.length) || a.title.localeCompare(b.title));
    if (!changed('shows', [state.activeProfile, shows])) return;
    $('no-shows').hidden = shows.length > 0;
    $('shows').hidden = !shows.length;
    ui.keepFocus($('shows'), () => $('shows').replaceChildren(...shows.map(showRow)));
  }

  function showRow(show) {
    const tv = show.tvmaze;
    const toggle = el('input', { type: 'checkbox', class: 'switch', role: 'switch', key: `mute:${show.id}`, 'aria-label': `Alerts for ${show.title}` });
    toggle.checked = !show.muted;
    ui.onAct(toggle, 'change', async () => {
      try {
        await send({ t: 'editEntry', id: show.id, patch: { muted: !toggle.checked } });
      } finally {
        drawn.shows = null;
        await refresh();
      }
    });
    let match = 'Not looked up yet';
    if (tv?.candidates?.length) match = 'More than one possible match';
    else if (tv?.none || tv?.candidates) match = 'No match on TVmaze, so no alerts';
    else if (tv?.id) match = ui.link(`Matched to ${tv.name}`, tv.url);
    return el('li', {},
      el('div', { class: 'row' },
        el('div', {}, el('strong', {}, show.title), el('span', { class: 'hint' }, match)),
        el('span', { 'aria-hidden': 'true', class: 'muted' }, show.muted ? 'Muted' : ''),
        toggle),
      tv?.candidates?.length > 0 && picker(show));
  }

  function picker(show) {
    const name = `pick:${show.id}`;
    const choice = (value, label, url) => el('div', { class: 'choice' },
      el('label', {}, el('input', { type: 'radio', name, value }), el('span', {}, label)),
      url && ui.link('View', url, { 'aria-label': `View ${label} on TVmaze` }));
    const error = el('p', { class: 'form-error', role: 'alert' });
    const form = el('form', { class: 'picker' },
      el('fieldset', {},
        el('legend', {}, `Which show is this: ${show.title}?`),
        show.tvmaze.candidates.map((c, i) => choice(i, c.year ? `${c.name} (${c.year})` : c.name, c.url)),
        choice('none', 'None of these')),
      error,
      el('button', { type: 'submit' }, 'Save choice'));
    ui.onAct(form, 'submit', async () => {
      error.textContent = '';
      const picked = form.querySelector('input:checked');
      if (!picked) throw new Error('Choose a show, or None of these.');
      await send({
        t: 'pickShow',
        id: show.id,
        show: picked.value === 'none' ? null : show.tvmaze.candidates[Number(picked.value)],
      });
      await refresh();
      $('settings-title').focus({ preventScroll: true });
      ui.showStatus(`Saved your choice for ${show.title}.`);
    }, (message) => { error.textContent = message; });
    return form;
  }

  // Auto-delete

  function closeAuto() {
    $('auto-confirm').hidden = true;
    $('auto-confirm').replaceChildren();
    $('auto-delete').value = String(state.settings.autoDeleteMonths || 0);
  }

  $('auto-delete').addEventListener('change', async () => {
    const months = Number($('auto-delete').value);
    $('auto-confirm').hidden = true;
    try {
      if (!months) {
        await saveSettings({ autoDeleteMonths: 0 });
        return;
      }
      const { count } = await send({ t: 'autoDeletePreview', months });
      if (Number($('auto-delete').value) !== months) return;
      const now = count
        ? `${ui.count(count, 'title')} in all profiles will be deleted now, because you haven't watched ${count === 1 ? 'it' : 'them'} for ${months} months.`
        : 'Nothing will be deleted now.';
      $('auto-confirm').replaceChildren(ui.confirmBox({
        text: `${now} From then on, any title you haven't watched for ${months} months is deleted. This can't be undone.`,
        yes: count ? `Delete ${ui.count(count, 'title')} and turn on` : 'Turn on auto-delete',
        danger: count > 0,
        onYes: async () => {
          await send({ t: 'setSettings', patch: { autoDeleteMonths: months } });
          state.settings.autoDeleteMonths = months;
          closeAuto();
          await refresh();
          $('auto-delete').focus();
          ui.showStatus('Auto-delete is on.');
        },
        onNo: () => {
          closeAuto();
          $('auto-delete').focus();
        },
      }));
      $('auto-confirm').hidden = false;
      $('auto-confirm').querySelector('button:last-child').focus();
    } catch (err) {
      closeAuto();
      ui.showError(err.message);
    }
  });

  // Backup

  ui.onAct($('export'), 'click', async () => {
    const { data } = await send({ t: 'export' });
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    el('a', { href: url, download: `watch-history-${day}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    $('backup-result').textContent = 'Export created. Check your downloads.';
  });

  $('import').addEventListener('click', () => $('import-file').click());
  ui.onAct($('import-file'), 'change', async () => {
    const file = $('import-file').files[0];
    if (!file) return;
    $('backup-result').textContent = '';
    try {
      let data;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error("That file couldn't be read. Choose a file exported from Watch History Saver.");
      }
      const { added, updated } = await send({ t: 'import', data });
      $('backup-result').textContent = added || updated
        ? `Import finished: ${ui.count(added, 'title')} added, ${ui.count(updated, 'title')} updated.`
        : 'Import finished. You already had everything in that file.';
      await refresh();
    } finally {
      $('import-file').value = ''; // lets the same file be chosen again
    }
  });

  refresh().then(showView).catch((err) => {
    showView();
    ui.showError(err.message);
  });
  // A failed background refresh keeps what is already on screen.
  ui.onDataChange(() => refresh(true).catch(() => {}));
})();
