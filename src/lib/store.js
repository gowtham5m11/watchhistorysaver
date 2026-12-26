// All saved data. The first part is pure logic on plain objects (testable without a
// browser); the last part reads and writes storage.local through one queue.
globalThis.WHS = globalThis.WHS || {};
(() => {
  const P = () => WHS.parse;

  const DEFAULT_SETTINGS = {
    minMinutes: 5, askAfterMinutes: 5, updateNotifs: true, releaseCheck: true,
    episodeAlerts: false, autoDeleteMonths: 0, rememberServer: false,
  };
  const FINISHED_AT = 0.95;
  const MIN_PLACE = 30; // a saved position below this isn't worth protecting
  const NEAR = 10; // being this close to the saved position counts as being there
  const LIMITS = { title: 300, name: 40, server: 40, url: 4096, profiles: 50, items: 20000 };
  const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const EP_KEY = /^(movie|s\d{1,4}e\d{1,5})$/;

  // ---------- Validation ----------

  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const own = (obj, key) => (isObj(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined);
  const str = (x, max) => (typeof x === 'string' ? x.trim().slice(0, max) : '');
  const int = (x, min, max) => {
    if (x === null || x === undefined || x === '') return null;
    const n = Number(x);
    return Number.isInteger(n) && n >= min && n <= max ? n : null;
  };
  const seconds = (x) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.min(x, 1e6) : 0);
  // Times from a file are capped at now, or a wrong clock would win every later merge.
  const time = (x, now) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.min(x, now) : 0);
  const siteOf = (url) => {
    const site = typeof url === 'string' ? P().siteOf(url) : '';
    return BAD_KEYS.has(site) ? '' : site;
  };
  const httpUrl = (x) => (typeof x === 'string' && x.length <= LIMITS.url && /^https?:\/\//i.test(x) && siteOf(x) ? x : '');

  function cleanMeta(m) {
    if (!isObj(m) || (m.type !== 'series' && m.type !== 'movie')) return null;
    const title = str(m.title, LIMITS.title);
    if (!title) return null;
    const series = m.type === 'series';
    return {
      type: m.type, title,
      year: int(m.year, 1870, 2200),
      season: series ? int(m.season, 0, 9999) : null,
      episode: series ? int(m.episode, 0, 99999) : null,
    };
  }

  function cleanNext(n) {
    if (!isObj(n)) return null;
    const episode = int(n.episode, 0, 99999);
    if (episode === null) return null;
    return { season: int(n.season, 0, 9999), episode, url: httpUrl(n.url) || null };
  }

  function cleanShow(s) {
    if (!isObj(s)) return null;
    const id = int(s.id, 1, 1e9);
    const name = str(s.name, LIMITS.title);
    if (id === null || !name) return null;
    const url = typeof s.url === 'string' && s.url.startsWith('https://www.tvmaze.com/') ? s.url.slice(0, 500) : '';
    return { id, name, url };
  }

  function cleanTvmaze(t) {
    if (!isObj(t)) return null;
    if (t.none === true) return { none: true };
    if (Array.isArray(t.candidates)) {
      const candidates = t.candidates.slice(0, 5).flatMap((c) => {
        const show = cleanShow(c);
        return show ? [{ id: show.id, name: show.name, year: int(c.year, 1870, 2200), url: show.url }] : [];
      });
      return candidates.length ? { candidates } : null;
    }
    return cleanShow(t);
  }

  function cleanEntry(raw, now) {
    const meta = cleanMeta(raw);
    if (!meta) return null;
    const episodes = {};
    if (isObj(raw.episodes)) {
      for (const [key, ep] of Object.entries(raw.episodes).slice(0, LIMITS.items)) {
        if (!EP_KEY.test(key) || !isObj(ep)) continue;
        episodes[key] = {
          season: int(ep.season, 0, 9999), episode: int(ep.episode, 0, 99999),
          position: seconds(ep.position), duration: seconds(ep.duration),
          finished: ep.finished === true, url: httpUrl(ep.url), updatedAt: time(ep.updatedAt, now),
        };
        const server = str(ep.server, LIMITS.server);
        if (server) episodes[key].server = server;
      }
    }
    const url = httpUrl(raw.url);
    const prefix = `${meta.type}:${norm(meta.title)}:`;
    const idOk = typeof raw.id === 'string' && raw.id.startsWith(prefix) && /^\d{0,4}$/.test(raw.id.slice(prefix.length));
    return {
      id: idOk ? raw.id : makeId(meta), ...meta,
      url, site: siteOf(url) || cleanSite(raw.site),
      createdAt: time(raw.createdAt, now), updatedAt: time(raw.updatedAt, now),
      hidden: raw.hidden === true, muted: raw.muted === true,
      episodes, next: cleanNext(raw.next), tvmaze: cleanTvmaze(raw.tvmaze),
      lastAlert: typeof raw.lastAlert === 'string' && EP_KEY.test(raw.lastAlert) ? raw.lastAlert : null,
    };
  }

  const cleanSite = (s) => (typeof s === 'string' && s.length <= 260 && siteOf(`http://${s}/`) === s ? s : '');

  function cleanSettings(patch) {
    const out = {};
    if (!isObj(patch)) return out;
    for (const key of ['minMinutes', 'askAfterMinutes']) {
      const n = own(patch, key);
      if (typeof n === 'number' && n >= 0 && n <= 600) out[key] = n;
    }
    for (const key of ['updateNotifs', 'releaseCheck', 'episodeAlerts', 'rememberServer']) {
      if (typeof own(patch, key) === 'boolean') out[key] = patch[key];
    }
    const months = int(own(patch, 'autoDeleteMonths'), 0, 120);
    if (months !== null) out.autoDeleteMonths = months;
    return out;
  }

  // ---------- Titles and entries ----------

  const emptyData = () => ({ sites: {}, entries: {}, corrections: {}, titleFixes: {}, deleted: {} });
  // Titles made only of symbols would normalize to nothing and all collide.
  const norm = (title) => P().normTitle(title) || title.trim().toLowerCase();
  const makeId = (m) => `${m.type}:${norm(m.title)}:${m.year ?? ''}`;
  const epKey = (m) => P().epKey(m);
  const isFinished = (position, duration) => duration > 0 && position / duration >= FINISHED_AT;
  const sameTitle = (a, b) => a.type === b.type && a.title === b.title && (a.year ?? null) === (b.year ?? null);
  // Leaves the year out, because pages often reveal it late.
  const playKey = (m) => `${m.type}:${norm(m.title)}|${epKey(m)}`;

  function findId(data, meta) {
    const wanted = norm(meta.title);
    const year = meta.year ?? null;
    const same = Object.values(data.entries).filter((e) => e.type === meta.type && norm(e.title) === wanted);
    const exact = same.find((e) => (e.year ?? null) === year);
    if (exact) return exact.id;
    if (same.length === 1 && (year === null || same[0].year === null)) return same[0].id;
    const id = makeId(meta);
    return own(data.entries, id) ? id : null;
  }

  function savedEpisode(data, meta) {
    const id = findId(data, meta);
    return (id && own(data.entries[id].episodes, epKey(meta))) || null;
  }

  // Would saving `position` lose a finished mark or a place further on?
  // Notes the server without touching the saved place. Its name means nothing on another site.
  function setServer(saved, site, server) {
    const name = str(server, LIMITS.server);
    if (saved && name && siteOf(saved.url) === site) saved.server = name;
  }

  function placeAtRisk(saved, position, finished) {
    if (!saved || finished) return null;
    if (saved.finished) return 'finished';
    return saved.position > MIN_PLACE && saved.position > position + NEAR ? 'ahead' : null;
  }

  function newEntry(meta, id, now) {
    return {
      id, ...meta, url: '', site: '', createdAt: now, updatedAt: now, hidden: false, muted: false,
      episodes: {}, next: null, tvmaze: null, lastAlert: null,
    };
  }

  function upsert(data, { meta, url, site, position, duration, finished, at, server }) {
    const id = findId(data, meta) || makeId(meta);
    const entry = own(data.entries, id) || newEntry(meta, id, at);
    const key = epKey(meta);
    const old = own(entry.episodes, key);
    data.entries[id] = entry;
    if (entry.year === null) entry.year = meta.year;
    const sameEpisode = entry.season === meta.season && entry.episode === meta.episode;
    if (!sameEpisode || !finished) entry.next = null;
    entry.season = meta.season;
    entry.episode = meta.episode;
    entry.url = url || entry.url;
    entry.site = site || entry.site;
    entry.updatedAt = at;
    entry.episodes[key] = {
      season: meta.season, episode: meta.episode, position, duration, finished,
      url: url || (old && old.url) || '', updatedAt: at,
    };
    // A server's name means nothing on another site.
    const sameSite = old && (!url || siteOf(old.url) === siteOf(url));
    const used = str(server, LIMITS.server) || (sameSite && old.server);
    if (used) entry.episodes[key].server = used;
    // Once the episode is known, drop the place saved for the same page while it wasn't.
    const unknown = own(entry.episodes, 's0e0');
    if (unknown && key !== 's0e0' && url && P().pageKey(url).startsWith(P().pageKey(unknown.url) || '\n')) delete entry.episodes.s0e0;
    delete data.deleted[id];
    return id;
  }

  function manualAdd(data, item, now) {
    const meta = cleanMeta(item);
    if (!meta) throw new Error('Enter a title.');
    if (item.url && !httpUrl(item.url)) throw new Error('The link must start with http:// or https://.');
    const old = savedEpisode(data, meta);
    // The form sends 0 for a blank time, which must not wipe a saved place.
    const given = seconds(item.position) > 0;
    const position = given ? seconds(item.position) : old ? old.position : 0;
    const duration = seconds(item.duration) || (old ? old.duration : 0);
    const finished = !given && old ? old.finished : isFinished(position, duration);
    const url = httpUrl(item.url);
    return upsert(data, { meta, url, site: siteOf(url), position, duration, finished, at: now });
  }

  const lastWatched = (e) => Object.values(e.episodes).reduce((max, ep) => Math.max(max, ep.updatedAt), 0) || e.updatedAt;

  function list(data, includeHidden) {
    return Object.values(data.entries)
      .filter((e) => includeHidden || !e.hidden)
      .sort((a, b) => lastWatched(b) - lastWatched(a));
  }

  function removeEntry(data, id, now) {
    const entry = own(data.entries, id);
    if (!entry) return null;
    delete data.entries[id];
    data.deleted[id] = now;
    return entry;
  }

  const newer = (a, b) => (b.updatedAt > a.updatedAt ? b : a);
  function further(a, b) {
    if (a.finished !== b.finished) return a.finished ? a : b;
    return b.position > a.position ? b : a;
  }

  // Combines `b` into `a`: newest details win, episodes are chosen one by one.
  function mergeEntries(a, b, pickEpisode = newer) {
    const top = newer(a, b);
    const episodes = { ...a.episodes };
    for (const [key, ep] of Object.entries(b.episodes)) {
      const mine = own(episodes, key);
      episodes[key] = mine ? pickEpisode(mine, ep) : ep;
    }
    const other = top === a ? b : a;
    return {
      ...top, id: a.id, year: top.year ?? other.year, url: top.url || other.url, site: top.site || other.site,
      createdAt: Math.min(a.createdAt || b.createdAt, b.createdAt || a.createdAt),
      tvmaze: top.tvmaze || other.tvmaze, lastAlert: top.tvmaze ? top.lastAlert : other.lastAlert, episodes,
    };
  }

  function restoreEntry(data, raw, now) {
    const entry = cleanEntry(raw, now);
    if (!entry) throw new Error('That title could not be restored.');
    const current = own(data.entries, entry.id);
    data.entries[entry.id] = current ? mergeEntries(current, entry) : entry;
    delete data.deleted[entry.id];
    return data.entries[entry.id];
  }

  // ---------- Corrections ----------

  // What a page is really showing, after the user's fixes.
  function resolveMeta(data, url, site, raw) {
    const fix = own(data.corrections, P().pageKey(url));
    // Some sites play every episode at one address, so a correction made for one
    // episode must not relabel the others.
    const otherEpisode = fix && fix.rawEp && raw && raw.episode !== null && epKey(raw) !== fix.rawEp;
    if (fix && !otherEpisode) return cleanMeta(fix);
    if (!raw) return null;
    const rename = own(data.titleFixes, `${site}|${norm(raw.title)}`);
    return cleanMeta(rename ? { ...raw, type: rename.type, title: rename.title, year: rename.year } : raw);
  }

  function setTitleFix(data, site, raw, meta, now) {
    const key = `${site}|${norm(raw.title)}`;
    if (sameTitle(raw, meta)) delete data.titleFixes[key];
    else data.titleFixes[key] = { type: meta.type, title: meta.title, year: meta.year, updatedAt: now };
  }

  // Applies the user's correction to a page and moves the progress saved from it.
  function correctPage(data, { url, site, raw, meta, now }) {
    const before = resolveMeta(data, url, site, raw) || raw;
    const page = P().pageKey(url);
    data.corrections[page] = { ...meta, updatedAt: now, rawEp: raw.episode === null ? null : epKey(raw) };
    setTitleFix(data, site, raw, meta, now);

    const oldId = findId(data, before);
    const oldKey = epKey(before);
    const ep = oldId && own(data.entries[oldId].episodes, oldKey);
    if (!ep || P().pageKey(ep.url) !== page) return;
    if (oldKey === epKey(meta) && findId(data, meta) === oldId) {
      Object.assign(data.entries[oldId], { title: meta.title, year: meta.year ?? data.entries[oldId].year, updatedAt: now });
      return;
    }
    const source = data.entries[oldId];
    delete source.episodes[oldKey];
    const left = Object.values(source.episodes).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (left) {
      Object.assign(source, { season: left.season, episode: left.episode, url: left.url || source.url, next: null, updatedAt: now });
      source.site = siteOf(source.url) || source.site;
    } else {
      removeEntry(data, oldId, now);
    }
    const there = savedEpisode(data, meta);
    const best = there ? further(there, ep) : ep;
    const id = upsert(data, { meta, url, site, position: best.position, duration: best.duration, finished: best.finished, at: now, server: best.server });
    if (!left) data.entries[id].hidden = data.entries[id].hidden || source.hidden;
  }

  function editEntry(data, id, patch, now) {
    const entry = own(data.entries, id);
    if (!entry) throw new Error('That title is no longer in the list.');
    if (!isObj(patch)) throw new Error('Nothing to change.');
    const has = (key) => own(patch, key) !== undefined;
    const before = cleanMeta(entry);
    const wanted = { ...before };
    for (const key of ['type', 'title', 'year', 'season', 'episode']) if (has(key)) wanted[key] = patch[key];
    const meta = cleanMeta(wanted);
    if (!meta) throw new Error('Enter a title.');
    if (has('url') && patch.url && !httpUrl(patch.url)) throw new Error('The link must start with http:// or https://.');

    const oldKey = epKey(before);
    const key = epKey(meta);
    const oldPage = entry.url;
    const oldSite = entry.site;
    if (key !== oldKey) {
      const ep = own(entry.episodes, oldKey);
      if (ep) {
        const moved = { ...ep, season: meta.season, episode: meta.episode };
        const there = own(entry.episodes, key);
        delete entry.episodes[oldKey];
        entry.episodes[key] = there ? further(there, moved) : moved;
      }
      entry.next = null;
    }
    if (has('position')) {
      const ep = own(entry.episodes, key) || { duration: 0, url: entry.url };
      const position = seconds(patch.position);
      if (position !== ep.position) {
        const finished = isFinished(position, ep.duration);
        entry.episodes[key] = { ...ep, season: meta.season, episode: meta.episode, position, finished, updatedAt: now };
        if (!finished) entry.next = null;
      }
    }
    if (has('url')) {
      entry.url = httpUrl(patch.url);
      entry.site = siteOf(entry.url);
      const ep = own(entry.episodes, key);
      if (ep) ep.url = entry.url;
    }
    if (typeof patch.hidden === 'boolean') entry.hidden = patch.hidden;
    if (typeof patch.muted === 'boolean') entry.muted = patch.muted;

    // Remember the fix, or the next visit would bring the wrong reading back.
    const samePage = oldPage && entry.url === oldPage;
    if (!sameTitle(before, meta)) {
      for (const fix of [...Object.values(data.corrections), ...Object.values(data.titleFixes)]) {
        if (sameTitle(fix, before)) Object.assign(fix, { type: meta.type, title: meta.title, year: meta.year, updatedAt: now });
      }
      if (oldSite && samePage) setTitleFix(data, oldSite, before, meta, now);
    }
    if (samePage && key !== oldKey) {
      const page = P().pageKey(oldPage);
      const rawEp = (own(data.corrections, page) || {}).rawEp ?? (before.episode === null ? null : oldKey);
      data.corrections[page] = { ...meta, updatedAt: now, rawEp };
    }

    Object.assign(entry, meta, { updatedAt: now });
    if (sameTitle(before, meta)) return entry;
    entry.tvmaze = null;
    entry.lastAlert = null;
    removeEntry(data, id, now);
    const newId = findId(data, meta) || makeId(meta);
    const there = own(data.entries, newId);
    entry.id = newId;
    data.entries[newId] = there ? { ...mergeEntries(there, entry, further), ...meta } : entry;
    delete data.deleted[newId];
    return data.entries[newId];
  }

  // ---------- Sites ----------

  const siteState = (data, site) => (own(data.sites, site) || {}).state || 'new';
  function setSiteState(data, site, state, now) {
    if (state === 'new') delete data.sites[site];
    else data.sites[site] = { state, updatedAt: now };
  }

  function parseAddress(input) {
    const text = str(input, LIMITS.url);
    const typed = /^(https?):\/\//i.exec(text);
    const url = typed ? text : `https://${text}`;
    const site = /^[^\s@]+$/.test(text) ? siteOf(url) : '';
    if (!site || !/^[^/]*(\.|localhost|\[)/i.test(url.replace(/^https?:\/\//i, ''))) {
      throw new Error('Enter a site address, such as example.com.');
    }
    const host = /^https?:\/\/([^/?#]+)/i.exec(url)[1].toLowerCase();
    return { site, host, protocol: typed ? typed[1].toLowerCase() : null };
  }

  function mover(from, to) {
    const a = parseAddress(from);
    const b = parseAddress(to);
    if (a.site === b.site) throw new Error('The old and new addresses are the same.');
    const url = (old) => {
      if (!old || siteOf(old) !== a.site) return old;
      const [, protocol, rest] = /^(https?):\/\/[^/?#]*(.*)$/is.exec(old);
      return `${b.protocol || protocol.toLowerCase()}://${b.host}${rest}`;
    };
    return { from: a.site, to: b.site, url };
  }

  function movePreview(data, from, to) {
    const move = mover(from, to);
    const changes = [];
    for (const e of list(data, true)) {
      const urls = [e.url, ...Object.values(e.episodes).map((ep) => ep.url), e.next && e.next.url];
      const old = urls.find((u) => u && move.url(u) !== u);
      if (old) changes.push({ title: e.title, from: old, to: move.url(old) });
    }
    return changes;
  }

  function moveSite(data, from, to, now) {
    const move = mover(from, to);
    let moved = 0;
    for (const e of Object.values(data.entries)) {
      const before = JSON.stringify(e);
      e.url = move.url(e.url);
      for (const ep of Object.values(e.episodes)) ep.url = move.url(ep.url);
      if (e.next) e.next.url = move.url(e.next.url);
      if (e.site === move.from) e.site = move.to;
      if (JSON.stringify(e) !== before) { e.updatedAt = now; moved++; }
    }
    const rekey = (map, newKey) => {
      for (const [key, value] of Object.entries(map)) {
        const next = newKey(key);
        if (next === key) continue;
        delete map[key];
        const there = own(map, next);
        map[next] = there ? newer(there, value) : value;
      }
    };
    rekey(data.corrections, (key) => {
      const url = `https://${key}`;
      const next = move.url(url);
      return next === url ? key : P().pageKey(next);
    });
    rekey(data.titleFixes, (key) => (key.startsWith(`${move.from}|`) ? move.to + key.slice(move.from.length) : key));
    setSiteState(data, move.from, 'new', now);
    setSiteState(data, move.to, 'yes', now);
    return moved;
  }

  // ---------- Auto-delete ----------

  function expiredIds(data, months, now) {
    if (!(months > 0)) return [];
    const limit = new Date(now);
    limit.setMonth(limit.getMonth() - months);
    return Object.values(data.entries).filter((e) => lastWatched(e) < limit.getTime()).map((e) => e.id);
  }
  function autoDelete(data, months, now) {
    const ids = expiredIds(data, months, now);
    for (const id of ids) removeEntry(data, id, now);
    return ids.length;
  }

  // ---------- Export and import ----------

  const PROFILE_ID = /^[\w-]{1,64}$/;

  function cleanData(raw, now) {
    const out = emptyData();
    if (!isObj(raw)) return out;
    const each = (name, fn) => {
      if (!isObj(raw[name])) return;
      for (const [key, value] of Object.entries(raw[name]).slice(0, LIMITS.items)) {
        if (!BAD_KEYS.has(key) && key.length <= LIMITS.url) fn(key, value);
      }
    };
    each('sites', (site, s) => {
      if (cleanSite(site) && isObj(s) && ['yes', 'no1', 'no2'].includes(s.state)) {
        out.sites[site] = { state: s.state, updatedAt: time(s.updatedAt, now) };
      }
    });
    each('entries', (_, value) => {
      const entry = cleanEntry(value, now);
      if (!entry) return;
      const there = own(out.entries, entry.id);
      out.entries[entry.id] = there ? mergeEntries(there, entry) : entry;
    });
    each('corrections', (key, value) => {
      const meta = cleanMeta(value);
      if (!meta) return;
      const rawEp = typeof value.rawEp === 'string' && EP_KEY.test(value.rawEp) ? value.rawEp : null;
      out.corrections[key] = { ...meta, updatedAt: time(value.updatedAt, now), rawEp };
    });
    each('titleFixes', (key, value) => {
      const meta = cleanMeta(value);
      if (meta && key.includes('|')) {
        out.titleFixes[key] = { type: meta.type, title: meta.title, year: meta.year, updatedAt: time(value.updatedAt, now) };
      }
    });
    each('deleted', (id, at) => {
      if (/^(series|movie):/.test(id) && time(at, now)) out.deleted[id] = time(at, now);
    });
    return out;
  }

  // Merges cleaned `theirs` into `mine`.
  function mergeData(mine, theirs) {
    let added = 0;
    const updated = new Set();
    for (const [id, at] of Object.entries(theirs.deleted)) {
      const entry = own(mine.entries, id);
      if (entry && entry.updatedAt > at) continue;
      if (entry) { delete mine.entries[id]; updated.add(id); }
      mine.deleted[id] = Math.max(own(mine.deleted, id) || 0, at);
    }
    for (const entry of Object.values(theirs.entries)) {
      if ((own(mine.deleted, entry.id) || 0) >= entry.updatedAt) continue;
      const id = findId(mine, entry) || entry.id;
      const there = own(mine.entries, id);
      if (there) {
        const merged = mergeEntries(there, entry);
        if (JSON.stringify(merged) !== JSON.stringify({ ...there })) {
          mine.entries[id] = merged;
          updated.add(id);
        }
      } else {
        mine.entries[id] = entry;
        added++;
      }
      delete mine.deleted[id];
    }
    for (const name of ['sites', 'corrections', 'titleFixes']) {
      for (const [key, value] of Object.entries(theirs[name])) {
        const there = own(mine[name], key);
        mine[name][key] = there ? newer(there, value) : value;
      }
    }
    return { added, updated: updated.size };
  }

  function exportAll(state, version, now) {
    const data = {};
    for (const p of state.profiles) data[p.id] = state.db(p.id);
    return { app: 'watch-history-saver', format: 1, version, exportedAt: now, settings: state.settings, profiles: state.profiles, data };
  }

  function importAll(state, file, now) {
    if (!isObj(file) || file.app !== 'watch-history-saver' || !Array.isArray(file.profiles) || !isObj(file.data)) {
      throw new Error('This is not a Watch History Saver export.');
    }
    if (file.format !== 1) throw new Error('This export was made by a newer version. Update the extension first.');
    const total = { added: 0, updated: 0 };
    for (const raw of file.profiles.slice(0, LIMITS.profiles)) {
      if (!isObj(raw) || typeof raw.id !== 'string' || !PROFILE_ID.test(raw.id) || BAD_KEYS.has(raw.id)) continue;
      const name = str(raw.name, LIMITS.name) || 'Profile';
      const mine = state.profiles.find((p) => p.id === raw.id);
      if (!mine) state.profiles.push({ id: raw.id, name, createdAt: time(raw.createdAt, now) || now });
      else if (mine.id === 'default' && mine.name === 'Me') mine.name = name;
      const result = mergeData(state.db(raw.id), cleanData(own(file.data, raw.id), now));
      total.added += result.added;
      total.updated += result.updated;
    }
    // Only fill in settings the user hasn't changed here, and never let a file turn on
    // something that sends titles out or deletes history.
    const { episodeAlerts, autoDeleteMonths, ...safe } = cleanSettings(file.settings);
    for (const [key, value] of Object.entries(safe)) {
      if (state.settings[key] === DEFAULT_SETTINGS[key]) state.settings[key] = value;
    }
    return total;
  }

  // ---------- Storage ----------

  const api = () => globalThis.browser ?? globalThis.chrome;
  const PLAIN = ['settings', 'profiles', 'activeProfile', 'pause', 'update', 'notified', 'lastRun', 'welcomed'];

  function openState(raw) {
    const state = {
      settings: { ...DEFAULT_SETTINGS, ...cleanSettings(raw.settings) },
      profiles: Array.isArray(raw.profiles) && raw.profiles.length ? raw.profiles : [{ id: 'default', name: 'Me', createdAt: Date.now() }],
      activeProfile: raw.activeProfile,
      pause: raw.pause || null,
      update: { ready: null, release: null, note: null, ...raw.update },
      notified: raw.notified || {}, // versions already announced
      lastRun: raw.lastRun || {}, // when the periodic jobs last ran
      welcomed: raw.welcomed === true,
    };
    if (!state.profiles.some((p) => p.id === state.activeProfile)) state.activeProfile = state.profiles[0].id;
    // Text copies, because state shares objects with raw and changes them in place. Taken after
    // filling in defaults: the browser returns keys in its own order, which would look like a change.
    const textOf = (key, value) => (raw[key] === undefined ? undefined : JSON.stringify(value));
    const before = Object.fromEntries(PLAIN.map((key) => [key, textOf(key, state[key])]));
    const opened = {};
    const removed = new Set();
    state.db = (id = state.activeProfile) => {
      if (!opened[id]) {
        const data = { ...emptyData(), ...raw[`data:${id}`] };
        opened[id] = { before: textOf(`data:${id}`, data), data };
      }
      return opened[id].data;
    };
    state.dropDb = (id) => { delete opened[id]; removed.add(`data:${id}`); };
    state.changes = () => {
      const set = {};
      for (const key of PLAIN) {
        if (JSON.stringify(state[key]) !== before[key]) set[key] = state[key];
      }
      for (const [id, { before: old, data }] of Object.entries(opened)) {
        if (JSON.stringify(data) !== old) set[`data:${id}`] = data;
      }
      return { set, remove: [...removed] };
    };
    return state;
  }

  let queue = Promise.resolve();

  // Runs fn(state) and saves whatever it changed. fn must be synchronous: that makes each
  // update atomic, and makes it impossible to deadlock by waiting on the queue from inside.
  function update(fn) {
    const run = queue.then(async () => {
      const area = api().storage.local;
      const state = openState(structuredCloneSafe(await area.get(null)));
      const result = fn(state);
      if (result && typeof result.then === 'function') throw new Error('store.update needs a synchronous function');
      const { set, remove } = state.changes();
      if (Object.keys(set).length) await area.set(set);
      if (remove.length) await area.remove(remove);
      return result;
    });
    queue = run.catch(() => {});
    return run;
  }
  const structuredCloneSafe = (x) => (typeof structuredClone === 'function' ? structuredClone(x) : JSON.parse(JSON.stringify(x)));

  WHS.store = {
    DEFAULT_SETTINGS, LIMITS,
    // pure
    own, str, seconds, httpUrl, siteOf, cleanMeta, cleanNext, cleanShow, cleanEntry, cleanSettings, cleanData, cleanSite,
    emptyData, norm, makeId, playKey, findId, savedEpisode, setServer, placeAtRisk, isFinished, upsert, manualAdd, list, lastWatched,
    removeEntry, restoreEntry, mergeEntries, resolveMeta, correctPage, editEntry,
    siteState, setSiteState, movePreview, moveSite, expiredIds, autoDelete, mergeData, exportAll, importAll, openState,
    // storage
    update,
  };
})();
