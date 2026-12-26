// Message router, tab tracking, alarms and notifications.
// Chrome runs this as a service worker; Firefox loads the same files from the manifest.
if (typeof importScripts === 'function') {
  importScripts('/src/config.js', '/src/lib/parse.js', '/src/lib/store.js', '/src/lib/episodes.js');
}
globalThis.WHS = globalThis.WHS || {};
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const { parse, store: S, episodes, config } = WHS;

  const HOUR = 3600e3;
  const GUARD_SECONDS = 120; // playback after which a new position may replace a better saved one
  const SETTLE_MS = 20e3; // wait after a page changes episode before its video does
  const META_WAIT_MS = 10e3; // wait for the page to say what is playing
  const SERVER_SETTLE_MS = 3000;
  const ASK_LIFETIME_MS = 20e3; // content answers within 15 s; past this it never will
  const VERSION = api.runtime.getManifest().version;
  const PAGES = api.runtime.getURL('');

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const quiet = (promise) => Promise.resolve(promise).catch(() => undefined);
  const within = (promise, ms) => Promise.race([quiet(promise), sleep(ms)]);
  const isPaused = (state) => !!state.pause && (state.pause.until === -1 || state.pause.until > Date.now());

  // ---------- Per-tab state (storage.session) ----------

  // Each tab has its own queue, so two reports can't interleave. A task may use S.update,
  // but must not wait for another tab task.
  const tabQueues = new Map();
  function withTab(tabId, fn) {
    const run = (tabQueues.get(tabId) || Promise.resolve()).then(async () => {
      const key = `tab:${tabId}`;
      const saved = (await api.storage.session.get(key))[key];
      const tab = { page: null, last: null, vids: {}, held: {}, ask: null, resume: null, ...saved };
      const result = await fn(tab);
      await api.storage.session.set({ [key]: tab });
      return result;
    });
    const tail = run.catch(() => {});
    tabQueues.set(tabId, tail);
    tail.then(() => { if (tabQueues.get(tabId) === tail) tabQueues.delete(tabId); });
    return run;
  }

  async function knownTabs() {
    const all = await api.storage.session.get(null);
    return Object.entries(all).filter(([k]) => k.startsWith('tab:')).map(([k, tab]) => ({ id: Number(k.slice(4)), tab }));
  }
  const send = (tabId, msg, options) => quiet(api.tabs.sendMessage(tabId, msg, options));
  const hidePrompts = (tabId) => send(tabId, { t: 'hidePrompt' });

  async function forEachTab(fn) {
    for (const { id } of await knownTabs()) await withTab(id, (tab) => fn(tab, id));
  }

  // Asks every player for its position now, then waits until those reports are saved.
  async function flushTabs() {
    const tabs = await knownTabs();
    if (!tabs.length) return;
    await within(Promise.all(tabs.map(({ id }) => send(id, { t: 'flush' }))), 800);
    await sleep(200);
    await Promise.all([...tabQueues.values()]);
  }

  // Starts each video's bookkeeping afresh, as if it had just been noticed.
  function resetVideos(tab, { newProfile }) {
    for (const v of Object.values(tab.vids)) {
      v.key = null;
      if (newProfile) { v.askBase = null; v.asked = null; }
    }
    if (newProfile) tab.held = {};
    tab.ask = null;
    tab.resume = null;
  }

  // ---------- Watching ----------

  // Null while the page's own details are still expected.
  function currentMeta(db, tab, c, now) {
    const page = parse.pageKey(c.url);
    if (tab.page && tab.page.key === page) {
      tab.waiting = null;
      return S.resolveMeta(db, c.url, c.site, tab.page.meta || titleFallback(c));
    }
    if (S.own(db.corrections, page)) return S.resolveMeta(db, c.url, c.site, null);
    if (!tab.waiting || tab.waiting.key !== page) tab.waiting = { key: page, since: now };
    return now - tab.waiting.since < META_WAIT_MS ? null : S.resolveMeta(db, c.url, c.site, titleFallback(c));
  }
  // Used when the page's details never came, such as a page opened while tracking was paused.
  // Reading the address and tab title keeps an episode from being saved as a movie.
  const titleFallback = (c) => S.cleanMeta(parse.fromParts({ url: c.url, title: c.title }))
    || S.cleanMeta({ type: 'movie', title: c.title || c.site });

  // Saves progress held while the site was unanswered.
  function saveHeld(db, tab, site) {
    const items = Object.entries(tab.held).filter(([, h]) => h.site === site).sort((a, b) => a[1].at - b[1].at);
    for (const [key, h] of items) {
      delete tab.held[key];
      if (S.placeAtRisk(S.savedEpisode(db, h.meta), h.position, h.finished)) continue;
      S.upsert(db, h);
      const v = tab.vids[h.vid];
      if (v && v.key === key) v.unlocked = true;
    }
  }
  function dropHeld(tab, site) {
    for (const [key, h] of Object.entries(tab.held)) if (h.site === site) delete tab.held[key];
  }

  function settleAsk(state, tab, yes, site, now) {
    const { ask } = tab;
    tab.ask = null;
    if (!ask && !yes) return; // already settled
    const pid = ask ? ask.profile : state.activeProfile;
    if (!state.profiles.some((p) => p.id === pid)) return;
    const db = state.db(pid);
    const target = ask ? ask.site : site;
    if (yes) {
      S.setSiteState(db, target, 'yes', now);
      saveHeld(db, tab, target);
    } else if (S.siteState(db, target) === ask.from) { // another tab may have answered first
      S.setSiteState(db, target, ask.from === 'new' ? 'no1' : 'no2', now);
      if (ask.from === 'no1') dropHeld(tab, target);
    }
  }

  // The server picked for what is playing now. A pick counts only once the video has gone on
  // playing after it, so a server that never worked isn't saved.
  function usedServer(tab, key, page, now) {
    const s = tab.server;
    if (!s) return '';
    if (s.key ? s.key !== key : s.page !== page) { tab.server = null; return ''; }
    if ((s.rank === 3 && now - s.at < SERVER_SETTLE_MS) || tab.last.watched < 1) return '';
    s.key = key;
    return s.name;
  }

  // One report from a player. Changes state and tab; returns {show, hide, finished}.
  function onVideo(state, tab, msg, c, now) {
    const { settings } = state;
    const position = S.seconds(msg.position);
    const duration = S.seconds(msg.duration);
    const watched = S.seconds(msg.watched);
    const vid = S.str(msg.vid, 80);
    const { reason } = msg;
    if (!vid || !duration || duration < settings.minMinutes * 60) return {};

    // Checked here as well as on switching, so a report landing mid-switch can't carry the
    // old profile's bookkeeping into the new one.
    if (tab.profile !== state.activeProfile) {
      if (tab.profile) resetVideos(tab, { newProfile: true });
      tab.profile = state.activeProfile;
    }
    const db = state.db();
    const canShow = reason !== 'hide' && reason !== 'ended';
    const page = parse.pageKey(c.url);
    const playing = msg.playing === true && reason !== 'pause' && reason !== 'ended';
    tab.last = { vid, position, duration, watched, playing, at: now, url: c.url, site: c.site, frame: c.frameId };
    if (tab.ask && now - tab.ask.at > ASK_LIFETIME_MS) settleAsk(state, tab, false, c.site, now);

    let v = S.own(tab.vids, vid);
    if (!v) {
      v = { key: null, askBase: 0, base: watched };
      tab.vids[vid] = v;
      const others = Object.keys(tab.vids).filter((id) => id !== vid).sort((a, b) => tab.vids[a].at - tab.vids[b].at);
      for (const old of others.slice(0, -7)) delete tab.vids[old];
    }
    v.at = now;
    if (v.askBase === null) v.askBase = watched;

    const meta = currentMeta(db, tab, c, now);
    if (!meta) return {};
    const key = S.playKey(meta);
    if (v.key !== key) {
      const known = v.key !== null;
      // Details that fill in just after a page opens aren't an episode change.
      const settling = v.page === page && watched < 15 && !v.unlocked;
      Object.assign(v, { key, base: watched, offered: false, unlocked: false, finished: false });
      v.holdUntil = known && !settling ? now + SETTLE_MS : 0;
      if (tab.resume === vid) {
        tab.resume = null;
        v.page = page;
        return { hide: true };
      }
    }
    v.page = page;
    const settled = now >= v.holdUntil;
    const finished = reason === 'ended' || S.isFinished(position, duration);
    const link = tab.page && tab.page.key === page && tab.page.link;
    const report = { meta, url: link || c.url, site: c.site, position, duration, finished, at: now };

    const site = S.siteState(db, c.site);
    if (site !== 'yes') {
      v.tracked = false;
      if (site === 'no2') { dropHeld(tab, c.site); return {}; }
      if (settled) {
        tab.held[key] = { ...report, vid };
        const keys = Object.keys(tab.held).sort((a, b) => tab.held[a].at - tab.held[b].at);
        for (const old of keys.slice(0, -20)) delete tab.held[old];
      }
      const due = site === 'new' ? watched - v.askBase >= settings.askAfterMinutes * 60 : reason === 'pause';
      if (!due || !canShow || tab.ask || v.asked === site) return {};
      v.asked = site;
      tab.ask = { site: c.site, from: site, profile: state.activeProfile, at: now };
      return { show: { kind: 'ask', site: c.site, profile: state.profiles.find((p) => p.id === state.activeProfile).name } };
    }

    saveHeld(db, tab, c.site);
    if (!v.tracked) { v.tracked = true; v.base = watched; }
    if (!settled) return {};

    const saved = S.savedEpisode(db, meta);
    const risk = S.placeAtRisk(saved, position, finished);
    const early = watched - v.base < GUARD_SECONDS;
    const used = settings.rememberServer ? usedServer(tab, key, page, now) : '';
    // The saved place is protected for now, but which server is in use is still worth knowing.
    const onlyServer = () => {
      S.setServer(saved, c.site, used);
      return lookForServer();
    };
    if (risk === 'finished' && early) return onlyServer();
    if (risk === 'ahead' && early && !v.unlocked) {
      if (v.offered || !canShow || saved.position >= duration - 5) return onlyServer();
      v.offered = true;
      tab.resume = vid;
      const server = settings.rememberServer && S.siteOf(saved.url) === c.site ? saved.server : undefined;
      return { show: { kind: 'resume', position: saved.position, server } };
    }

    const id = S.upsert(db, { ...report, server: used });
    v.unlocked = true; // from here on, going back is the viewer's choice
    // A finished mark gets its own fresh guard, so replays and credits don't undo it.
    if (finished) v.base = watched;
    const justFinished = finished && !v.finished;
    v.finished = finished;
    const next = justFinished && meta.type === 'series' && meta.episode !== null
      ? { finished: { pid: state.activeProfile, id, meta } } : {};
    return { ...lookForServer(), ...next };

    // Look for a default server early on, and once more in case its menu was still loading.
    function lookForServer() {
      const reads = v.reads || 0;
      if (!settings.rememberServer || !playing || reads > 1 || watched < [4, 14][reads]) return {};
      v.reads = reads + 1;
      return { readServer: true };
    }
  }

  const wantsServer = (state, site) => !isPaused(state) && state.settings.rememberServer && S.siteState(state.db(), site) === 'yes';

  async function handleVideo(msg, c, sender) {
    c.frameId = sender.frameId;
    let server = false;
    const result = await withTab(c.tabId, (tab) => S.update((state) => {
      server = wantsServer(state, c.site);
      return isPaused(state) ? {} : onVideo(state, tab, msg, c, Date.now());
    }));
    if (result.readServer) quiet(api.tabs.sendMessage(c.tabId, { t: 'readServer' }));
    if (result.hide) hidePrompts(c.tabId);
    if (result.finished) quiet(saveNext(c.tabId, result.finished));
    if (['pause', 'ended', 'hide'].includes(msg.reason)) quiet(notifyPending());
    return { show: result.show || null, server };
  }

  // ---------- Next episode ----------

  async function probeNext(tabId, meta) {
    const answer = await within(api.tabs.sendMessage(tabId, { t: 'probeNext', meta }, { frameId: 0 }), 1500);
    if (!answer) return null;
    const next = S.cleanNext(answer.next);
    const same = next && parse.epKey({ type: 'series', ...next }) === parse.epKey(meta);
    return { siteHasNext: answer.siteHasNext === true, next: same ? null : next };
  }

  async function saveNext(tabId, { pid, id, meta }) {
    const probe = await probeNext(tabId, meta);
    let next = probe && probe.next;
    if (!next) {
      const showId = await S.update((state) => {
        const e = S.own(state.db(pid).entries, id);
        return state.settings.episodeAlerts && e && !e.hidden && !e.muted && e.tvmaze ? e.tvmaze.id : null;
      });
      if (showId) next = await episodes.findNext(showId, meta);
    }
    if (!next) return;
    await S.update((state) => {
      if (!state.profiles.some((p) => p.id === pid)) return;
      const e = S.own(state.db(pid).entries, id);
      const ep = e && S.own(e.episodes, parse.epKey(meta));
      if (ep && ep.finished && e.season === meta.season && e.episode === meta.episode) e.next = next;
    });
  }

  async function handleNextCheck(msg, c) {
    if (msg.local) return { show: null };
    const meta = await withTab(c.tabId, (tab) => S.update((state) => {
      if (isPaused(state) || !tab.last) return null;
      const db = state.db();
      const v = S.own(tab.vids, tab.last.vid);
      if (!v || v.key === null || Date.now() < v.holdUntil || S.siteState(db, c.site) !== 'yes') return null;
      const now = currentMeta(db, tab, c, Date.now());
      // A different key means the site has already moved on by itself.
      return now && now.type === 'series' && now.episode !== null && S.playKey(now) === v.key ? now : null;
    }));
    const probe = meta && await probeNext(c.tabId, meta);
    if (!probe || probe.siteHasNext || !probe.next || !probe.next.url) return { show: null };
    return { show: { kind: 'next', ...probe.next } };
  }

  // ---------- Messages from pages ----------

  const content = {
    async meta(msg, c, sender) {
      if (sender.frameId !== 0) return {};
      let server = false;
      await withTab(c.tabId, (tab) => S.update((state) => {
        if (isPaused(state)) return;
        server = wantsServer(state, c.site);
        const url = S.httpUrl(msg.url) || c.url;
        const link = typeof msg.link === 'string' && parse.siteOf(msg.link) === parse.siteOf(url) ? msg.link : null;
        tab.page = { key: parse.pageKey(url), url, meta: S.cleanMeta(msg.meta), link };
      }));
      return { server };
    },
    // The viewer picked a server, or the page shows which one is in use.
    async server(msg, c, sender) {
      const name = S.str(msg.name, S.LIMITS.server);
      await withTab(c.tabId, (tab) => S.update((state) => {
        if (!name || !wantsServer(state, c.site)) return;
        // Other frames are adverts and widgets
        if (sender.frameId !== 0 && sender.frameId !== tab.last?.frame) return;
        const page = parse.pageKey(c.url);
        const v = tab.last && S.own(tab.vids, tab.last.vid);
        const key = v && v.page === page ? v.key : null;
        const old = tab.server;
        // What the page shows is only read while it plays, so it counts at once, but never over
        // a pick. A player's own menu says more than the page around it.
        const rank = msg.read !== true ? 3 : sender.frameId !== 0 ? 2 : 1;
        if (old && rank < old.rank && old.page === page && (!old.key || old.key === key)) return;
        tab.server = { name, page, key, rank, at: Date.now() };
      }));
      return {};
    },
    // A player in a frame asks before its first report, so an early pick isn't missed.
    async player(msg, c) {
      return { server: await S.update((state) => wantsServer(state, c.site)) };
    },
    video: handleVideo,
    nextCheck: handleNextCheck,
    async answer(msg, c) {
      await withTab(c.tabId, (tab) => S.update((state) => {
        if (!isPaused(state)) settleAsk(state, tab, msg.yes === true, c.site, Date.now());
      }));
      return {};
    },
    async resumeDone(msg, c) {
      await withTab(c.tabId, (tab) => {
        const v = tab.resume && S.own(tab.vids, tab.resume);
        tab.resume = null;
        if (!v) return;
        // After "resume", keep protecting the saved place until the player really gets there:
        // a slow seek would otherwise overwrite it with the opening seconds.
        if (msg.choice === 'restart') v.unlocked = true;
        else if (tab.last) v.base = tab.last.watched;
      });
      return {};
    },
    async go(msg, c) {
      const url = S.httpUrl(msg.url);
      if (url) await api.tabs.update(c.tabId, { url });
      return {};
    },
  };

  // ---------- Messages from the popup and history page ----------

  const websiteUrl = () => S.httpUrl(config.WEBSITE_URL) || api.runtime.getURL('docs/index.html');
  const repo = () => (/^[\w.-]+\/[\w.-]+$/.test(config.REPO || '') ? config.REPO : '');

  // What a tab is playing, or null. `raw` is what the page said before any correction.
  async function lookAt(tabId) {
    const info = Number.isInteger(tabId) ? await quiet(api.tabs.get(tabId)) : null;
    const site = info && !info.incognito ? S.siteOf(info.url) : '';
    if (!site) return null;
    const c = { tabId, url: info.url, title: info.title, site };
    const key = `tab:${tabId}`;
    const tab = (await api.storage.session.get(key))[key] || {};
    const page = parse.pageKey(c.url);
    const raw = (tab.page && tab.page.key === page && tab.page.meta) || titleFallback(c);
    const last = tab.last && parse.pageKey(tab.last.url) === page ? tab.last : null;
    return { c, raw, last };
  }

  async function currentVideo(tabId) {
    const seen = await lookAt(tabId);
    if (!seen) return null;
    const { c, raw, last } = seen;
    return S.update((state) => {
      const db = state.db();
      const current = { site: c.site, state: S.siteState(db, c.site), meta: null, position: 0, duration: 0, entryId: null };
      if (!last) return current;
      const meta = S.resolveMeta(db, c.url, c.site, raw);
      const entryId = S.findId(db, meta);
      const hidden = !!entryId && db.entries[entryId].hidden;
      // Hidden titles stay out of the popup, even while playing.
      return { ...current, meta: hidden ? null : meta, hidden, position: last.position, duration: last.duration, entryId };
    });
  }

  async function answerSite(site, yes) {
    const now = Date.now();
    await S.update((state) => S.setSiteState(state.db(), site, yes ? 'yes' : 'no2', now));
    await forEachTab(async (tab, id) => {
      if (tab.ask && tab.ask.site === site) { tab.ask = null; hidePrompts(id); }
      if (yes) await S.update((state) => saveHeld(state.db(), tab, site));
      else dropHeld(tab, site);
    });
  }

  async function useProfile(change) {
    await flushTabs();
    const active = await S.update((state) => { change(state); return state.activeProfile; });
    await forEachTab((tab, id) => {
      hidePrompts(id);
      resetVideos(tab, { newProfile: true });
      tab.profile = active;
    });
  }

  const profileName = (name) => {
    const clean = S.str(name, S.LIMITS.name);
    if (!clean) throw new Error('Enter a name.');
    return clean;
  };
  const needProfile = (state, id) => {
    const profile = state.profiles.find((p) => p.id === id);
    if (!profile) throw new Error('That profile no longer exists.');
    return profile;
  };
  const needSite = (site) => {
    const clean = S.cleanSite(site);
    if (!clean) throw new Error('That is not a site address.');
    return clean;
  };

  const ui = {
    async getState({ tabId }) {
      const current = await currentVideo(tabId);
      return S.update((state) => ({
        version: VERSION, profiles: state.profiles, activeProfile: state.activeProfile, settings: state.settings,
        pause: isPaused(state) ? state.pause : null, update: state.update, websiteUrl: websiteUrl(), repo: repo(), current,
      }));
    },
    list: ({ includeHidden }) => S.update((state) => ({ entries: S.list(state.db(), includeHidden === true) })),

    async setSite({ site, yes }) { await answerSite(needSite(site), yes === true); },
    listSites: () => S.update((state) => ({
      sites: Object.entries(state.db().sites).map(([site, s]) => ({ site, state: s.state })).sort((a, b) => (a.site < b.site ? -1 : 1)),
    })),
    async forgetSite({ site }) {
      await S.update((state) => { delete state.db().sites[needSite(site)]; });
      await forEachTab((tab, id) => {
        if (tab.ask && tab.ask.site === site) { tab.ask = null; hidePrompts(id); }
        dropHeld(tab, site);
        // "Back to new" includes the wait before asking.
        for (const v of Object.values(tab.vids)) { v.asked = null; v.askBase = null; }
      });
    },

    async setPause({ mode }) {
      if (!['hour', 'forever', 'off'].includes(mode)) throw new Error('Unknown pause option.');
      await started; // or its badge update could undo this one
      if (mode !== 'off') await flushTabs();
      const pause = mode === 'off' ? null : { until: mode === 'hour' ? Date.now() + HOUR : -1 };
      await S.update((state) => { state.pause = pause; });
      await applyPause(pause);
      if (pause) {
        await forEachTab((tab, id) => {
          resetVideos(tab, { newProfile: false });
          hidePrompts(id);
        });
      }
      return { pause };
    },

    deleteEntry: ({ id }) => S.update((state) => {
      const entry = S.removeEntry(state.db(), id, Date.now());
      if (!entry) throw new Error('That title is no longer in the list.');
      return { entry };
    }),
    restoreEntry: ({ entry }) => S.update((state) => ({ entry: S.restoreEntry(state.db(), entry, Date.now()) })),
    editEntry: ({ id, patch }) => S.update((state) => ({ entry: S.editEntry(state.db(), id, patch, Date.now()) })),
    manualAdd: ({ item }) => S.update((state) => {
      const db = state.db();
      return { entry: db.entries[S.manualAdd(db, item, Date.now())] };
    }),

    async correct({ tabId, meta }) {
      const clean = S.cleanMeta(meta);
      if (!clean) throw new Error('Enter a title.');
      const seen = await lookAt(tabId);
      if (!seen) throw new Error('This page can\'t be corrected.');
      const { c, raw } = seen;
      await withTab(tabId, (tab) => S.update((state) => {
        const db = state.db();
        const before = S.resolveMeta(db, c.url, c.site, raw);
        S.correctPage(db, { url: c.url, site: c.site, raw, meta: clean, now: Date.now() });
        const oldKey = S.playKey(before);
        const key = S.playKey(clean);
        const held = S.own(tab.held, oldKey);
        if (held && parse.pageKey(held.url) === parse.pageKey(c.url)) {
          delete tab.held[oldKey];
          tab.held[key] = { ...held, meta: clean };
        }
        if (tab.resume) { tab.resume = null; hidePrompts(tabId); }
        // Without a key, the next report is accepted at once under the corrected details.
        if (key !== oldKey) for (const v of Object.values(tab.vids)) v.key = null;
      }));
    },

    addProfile: ({ name }) => S.update((state) => {
      if (state.profiles.length >= S.LIMITS.profiles) throw new Error('There are too many profiles.');
      const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const profile = { id, name: profileName(name), createdAt: Date.now() };
      state.profiles.push(profile);
      return { profile };
    }),
    renameProfile: ({ id, name }) => S.update((state) => { needProfile(state, id).name = profileName(name); }),
    async deleteProfile({ id }) {
      const remove = (state) => {
        needProfile(state, id);
        if (state.profiles.length < 2) throw new Error('The last profile can\'t be deleted.');
        state.profiles = state.profiles.filter((p) => p.id !== id);
        if (state.activeProfile === id) state.activeProfile = state.profiles[0].id;
        state.dropDb(id);
      };
      const active = await S.update((state) => state.activeProfile);
      await (active === id ? useProfile(remove) : S.update(remove));
    },
    switchProfile: ({ id }) => useProfile((state) => { state.activeProfile = needProfile(state, id).id; }),

    async setSettings({ patch }) {
      const settings = await S.update((state) => {
        const clean = S.cleanSettings(patch);
        Object.assign(state.settings, clean);
        if (clean.releaseCheck === false) state.update.release = null;
        if (clean.updateNotifs === false) state.update.note = null;
        if (clean.autoDeleteMonths) deleteOld(state);
        return state.settings;
      });
      return { settings };
    },
    autoDeletePreview: ({ months }) => S.update((state) => ({
      count: state.profiles.reduce((n, p) => n + S.expiredIds(state.db(p.id), Number(months), Date.now()).length, 0),
    })),

    async export() {
      await flushTabs();
      return S.update((state) => ({ data: S.exportAll(state, VERSION, Date.now()) }));
    },
    import: ({ data }) => S.update((state) => S.importAll(state, data, Date.now())),

    movePreview: ({ from, to }) => S.update((state) => ({ changes: S.movePreview(state.db(), from, to) })),
    moveSite: ({ from, to }) => S.update((state) => ({ moved: S.moveSite(state.db(), from, to, Date.now()) })),

    async alertsCheck() {
      const on = await S.update((state) => state.settings.episodeAlerts);
      if (!on) throw new Error('New episode alerts are off.');
      const result = await checkEpisodes();
      if (result.problem) throw new Error(result.problem);
      return result;
    },
    pickShow: ({ id, show }) => S.update((state) => {
      const entry = S.own(state.db().entries, id);
      if (!entry) throw new Error('That title is no longer in the list.');
      const clean = show ? S.cleanShow(show) : { none: true };
      if (!clean) throw new Error('That show can\'t be used.');
      entry.tvmaze = clean;
      entry.lastAlert = null;
      return { entry };
    }),

    async applyUpdate() {
      await flushTabs();
      setTimeout(() => api.runtime.reload(), 150); // let this reply reach the page first
    },

    async reportUrl({ tabId }) {
      const seen = repo() ? await lookAt(tabId) : null;
      if (!seen) return { url: null };
      const { c, raw } = seen;
      const body = [
        '**This issue will be public.** Check the details below and remove anything you don\'t want to share.', '',
        `- Site: ${c.site}`, `- Detected title: ${raw.title}`, `- Detected type: ${raw.type}`,
        `- Detected year: ${raw.year ?? 'none'}`, `- Detected season: ${raw.season ?? 'none'}`,
        `- Detected episode: ${raw.episode ?? 'none'}`, `- Extension version: ${VERSION}`, '',
        'What it should be:', '',
      ].join('\n');
      const title = encodeURIComponent(`Wrong title on ${c.site}`);
      return { url: `https://github.com/${repo()}/issues/new?title=${title}&body=${encodeURIComponent(body)}` };
    },
  };

  // ---------- Pause badge ----------

  async function applyPause(pause) {
    await quiet(api.action.setBadgeText({ text: pause ? 'II' : '' }));
    await quiet(api.action.setTitle({ title: pause ? 'Watch History Saver (paused)' : 'Watch History Saver' }));
    if (pause) await quiet(api.action.setBadgeBackgroundColor({ color: '#666666' }));
    if (pause && pause.until > 0) await api.alarms.create('pause', { when: pause.until });
    else await api.alarms.clear('pause');
  }

  async function restorePause() {
    const pause = await S.update((state) => {
      if (state.pause && !isPaused(state)) state.pause = null;
      return state.pause;
    });
    await applyPause(pause);
  }

  // ---------- Notifications ----------

  const notify = (id, title, message) => quiet(api.notifications.create(id, {
    type: 'basic', iconUrl: api.runtime.getURL('icons/128.png'), title, message,
  }));
  const openTab = (url) => api.tabs.create({ url });

  async function somethingPlaying(paused) {
    const now = Date.now();
    const tabs = await knownTabs();
    if (tabs.some(({ tab }) => tab.last && tab.last.playing && now - tab.last.at < 25e3)) return true;
    // While paused, or just after an update cut off the open tabs, players can't report, so
    // go by sound instead.
    return (paused || !tabs.length) && ((await quiet(api.tabs.query({ audible: true }))) || []).length > 0;
  }

  // Shows waiting update news once nothing is playing.
  async function notifyPending() {
    const find = (state, take) => {
      const { ready, release, note } = state.update;
      if (!state.settings.updateNotifs) return [];
      const news = [];
      if (note) news.push(['note', `Updated to ${note.version}`, note.text]);
      if (ready && state.notified.ready !== ready) {
        news.push(['ready', 'Update ready', `Version ${ready} is ready. Click to save your place and restart the extension.`]);
      }
      if (release && state.notified.release !== release.version) {
        news.push(['release', 'New version available', `Version ${release.version} can be downloaded. Click to open it.`]);
      }
      if (take && news.length) {
        state.update.note = null;
        state.notified = { ready: ready || null, release: release ? release.version : null };
      }
      return news;
    };
    const { waiting, paused } = await S.update((state) => ({ waiting: find(state, false).length, paused: isPaused(state) }));
    if (!waiting) { await api.alarms.clear('news'); return; }
    if (await somethingPlaying(paused)) {
      if (!(await api.alarms.get('news'))) await api.alarms.create('news', { delayInMinutes: 1, periodInMinutes: 1 });
      return;
    }
    for (const [id, title, message] of await S.update((state) => find(state, true))) await notify(id, title, message);
    await api.alarms.clear('news');
  }

  async function onNotificationClick(id) {
    quiet(api.notifications.clear(id));
    if (id === 'note') return openTab(`${websiteUrl()}#whats-new`);
    if (id === 'ready') return ui.applyUpdate();
    if (id === 'release') {
      const release = await S.update((state) => state.update.release);
      return release && openTab(release.url);
    }
    if (id.startsWith('episode|')) {
      const [, pid, ...rest] = id.split('|');
      const url = await S.update((state) => {
        const entry = state.profiles.some((p) => p.id === pid) && S.own(state.db(pid).entries, rest.join('|'));
        return entry ? S.httpUrl(entry.url) : '';
      });
      return openTab(url || api.runtime.getURL('src/history/history.html'));
    }
  }

  // ---------- Periodic jobs ----------

  const checkEpisodes = () => episodes.checkAll(({ pid, id, title, season, episode }) => (
    notify(`episode|${pid}|${id}`, 'New episode', `${title}: ${parse.fmtEp({ type: 'series', season, episode })} has aired`)
  ));

  function deleteOld(state) {
    for (const p of state.profiles) S.autoDelete(state.db(p.id), state.settings.autoDeleteMonths, Date.now());
  }

  // 1, 0 or -1; null when either isn't a plain version number.
  function compareVersions(a, b) {
    const [x, y] = [a, b].map((v) => (/^v?(\d+(?:\.\d+){0,3})$/.exec(String(v)) || [])[1]);
    if (!x || !y) return null;
    const [p, q] = [x.split('.').map(Number), y.split('.').map(Number)];
    for (let i = 0; i < 4; i++) if ((p[i] || 0) !== (q[i] || 0)) return (p[i] || 0) > (q[i] || 0) ? 1 : -1;
    return 0;
  }

  // Only copies installed by hand need this; stores update the others.
  async function checkRelease() {
    const name = repo();
    if (!name || !(await S.update((state) => state.settings.releaseCheck))) return;
    const self = api.management && await quiet(api.management.getSelf());
    if (!self || self.installType !== 'development') return;
    const res = await fetch(`https://api.github.com/repos/${name}/releases/latest`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) return; // 404 until the first release
    const latest = await res.json();
    const url = String(latest.html_url || '');
    const ok = compareVersions(latest.tag_name, VERSION) === 1 && url.startsWith(`https://github.com/${name}/`);
    await S.update((state) => {
      state.update.release = ok && state.settings.releaseCheck ? { version: latest.tag_name.replace(/^v/, ''), url } : null;
    });
    await notifyPending();
  }

  // Alarms can be lost or late (sleep, browser restarts), so an hourly tick checks what is due.
  async function hourly() {
    const now = Date.now();
    const due = await S.update((state) => {
      const isDue = (job, every) => !(now - (state.lastRun[job] || 0) < every);
      const jobs = { daily: isDue('daily', 23.5 * HOUR), episodes: state.settings.episodeAlerts && isDue('episodes', 11.5 * HOUR) };
      if (jobs.daily) { state.lastRun.daily = now; deleteOld(state); }
      return jobs;
    });
    const open = new Set((await quiet(api.tabs.query({})) || []).map((t) => t.id));
    const closed = (await knownTabs()).filter(({ id }) => !open.has(id)).map(({ id }) => `tab:${id}`);
    if (open.size && closed.length) await api.storage.session.remove(closed);
    if (due.daily) await quiet(checkRelease());
    if (due.episodes) {
      const { complete } = await checkEpisodes();
      if (complete) await S.update((state) => { state.lastRun.episodes = now; });
    }
  }

  // ---------- Browser events ----------

  function context(sender) {
    const { tab } = sender;
    if (!tab || tab.incognito || !Number.isInteger(tab.id)) return null;
    const site = S.siteOf(tab.url);
    return site ? { tabId: tab.id, url: tab.url, title: tab.title, site } : null;
  }

  async function route(msg, sender) {
    // Extension pages opened in a tab also have sender.tab, so the address decides.
    if (typeof sender.url === 'string' && sender.url.startsWith(PAGES)) {
      const handler = S.own(ui, msg.t);
      if (!handler) return { ok: false, error: 'Unknown request.' };
      try {
        return { ok: true, ...(await handler(msg)) };
      } catch (e) {
        return { ok: false, error: e.message || 'Something went wrong.' };
      }
    }
    const handler = S.own(content, msg.t);
    const c = handler && context(sender);
    return c ? handler(msg, c, sender) : { show: null };
  }

  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== api.runtime.id || !msg || typeof msg.t !== 'string') return false;
    route(msg, sender).then(sendResponse, () => sendResponse({ show: null }));
    return true;
  });

  api.tabs.onRemoved.addListener((tabId) => quiet((async () => {
    await withTab(tabId, (tab) => {
      // Closing the tab on a question counts as ignoring it.
      if (tab.ask) return S.update((state) => { if (!isPaused(state)) settleAsk(state, tab, false, '', Date.now()); });
    });
    await api.storage.session.remove(`tab:${tabId}`);
    await notifyPending();
  })()));

  api.alarms.onAlarm.addListener((alarm) => {
    const jobs = { pause: restorePause, news: notifyPending, hourly };
    if (S.own(jobs, alarm.name)) quiet(jobs[alarm.name]());
  });

  api.notifications.onClicked.addListener((id) => quiet(onNotificationClick(id)));

  api.runtime.onInstalled.addListener(({ reason, previousVersion }) => quiet((async () => {
    if (reason === 'install') {
      const first = await S.update((state) => {
        const isFirst = !state.welcomed;
        state.welcomed = true;
        return isFirst;
      });
      if (first) await openTab(websiteUrl());
    } else if (reason === 'update' && previousVersion !== VERSION) {
      const notes = await (await fetch(api.runtime.getURL('src/changes.json'))).json();
      const text = S.str(S.own(notes, VERSION), 300);
      if (!text) return;
      await S.update((state) => {
        if (state.settings.updateNotifs) state.update.note = { version: VERSION, text };
      });
      await notifyPending();
    }
  })()));

  api.runtime.onUpdateAvailable.addListener(({ version }) => quiet((async () => {
    await S.update((state) => { state.update.ready = version; });
    await notifyPending();
  })()));

  // Having this listener makes the browser start the worker, which restores the badge.
  api.runtime.onStartup.addListener(() => {});

  async function start() {
    await S.update((state) => {
      const { ready, release } = state.update;
      if (ready && compareVersions(ready, VERSION) !== 1) state.update.ready = null;
      if (release && compareVersions(release.version, VERSION) !== 1) state.update.release = null;
    });
    await restorePause();
    if (!(await api.alarms.get('hourly'))) await api.alarms.create('hourly', { delayInMinutes: 1, periodInMinutes: 60 });
    await notifyPending();
  }
  const started = quiet(start());
})();
