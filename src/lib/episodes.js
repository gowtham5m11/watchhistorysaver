// TVmaze lookups for new episode alerts. Sends series titles and TVmaze show ids, nothing else.
globalThis.WHS = globalThis.WHS || {};
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const S = WHS.store;
  const BASE = 'https://api.tvmaze.com';
  const SPACING = 600; // TVmaze allows 20 calls per 10 seconds
  const NO_EPISODES_YET = 's0e0';

  // ---------- Requests ----------

  let line = Promise.resolve();
  let lastCall = 0;

  // One call at a time, spaced out. Resolves to null for 404; throws with .stop when the
  // whole run should end (rate limited or offline).
  function get(path) {
    const run = line.then(async () => {
      const wait = lastCall + SPACING - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastCall = Date.now();
      let res;
      try {
        res = await fetch(BASE + path, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      } catch (e) {
        throw Object.assign(new Error('TVmaze could not be reached.'), { stop: true });
      }
      if (res.status === 404) return null;
      if (res.status === 429) throw Object.assign(new Error('TVmaze is busy. Try again later.'), { stop: true });
      if (!res.ok) throw new Error(`TVmaze answered with an error (${res.status}).`);
      return res.json();
    });
    line = run.catch(() => {});
    return run;
  }

  // ---------- Pure helpers ----------

  function matchShow(entry, results) {
    const shows = (Array.isArray(results) ? results : []).flatMap((r) => {
      const show = S.cleanShow(r && r.show);
      if (!show) return [];
      const year = parseInt(String(r.show.premiered || '').slice(0, 4), 10);
      return [{ id: show.id, name: show.name, year: Number.isInteger(year) ? year : null, url: show.url }];
    });
    if (!shows.length) return { none: true };
    const exact = shows.filter((s) => S.norm(s.name) === S.norm(entry.title)
      && (!entry.year || !s.year || entry.year === s.year));
    if (exact.length === 1) return { id: exact[0].id, name: exact[0].name, url: exact[0].url };
    return { candidates: shows.slice(0, 5) };
  }

  const order = (a, b) => a.season - b.season || a.episode - b.episode;

  function cleanEpisodes(raw) {
    return (Array.isArray(raw) ? raw : [])
      .filter((e) => e && Number.isInteger(e.season) && Number.isInteger(e.number))
      .map((e) => ({ season: e.season, episode: e.number, airs: Date.parse(e.airstamp) || null }))
      .sort(order);
  }

  const latestAired = (episodes, now) => episodes.filter((e) => e.airs && e.airs <= now).pop() || null;

  function fromKey(key) {
    const m = /^s(\d+)e(\d+)$/.exec(key || '');
    return m ? { season: Number(m[1]), episode: Number(m[2]) } : null;
  }

  // The aired episode after this one, moving into the next season when this one is over.
  function nextAfter(episodes, meta, now) {
    const at = { season: meta.season ?? 1, episode: meta.episode };
    if (!episodes.some((e) => order(e, at) === 0)) return null; // numbered differently here
    const next = episodes.find((e) => order(e, at) > 0);
    return next && next.airs && next.airs <= now ? { season: next.season, episode: next.episode, url: null } : null;
  }

  // ---------- With storage ----------

  async function episodesOf(showId, maxAge) {
    const key = `eps:${showId}`;
    const saved = (await api.storage.session.get(key))[key];
    if (saved && Date.now() - saved.at < maxAge) return saved.episodes;
    const episodes = cleanEpisodes(await get(`/shows/${showId}/episodes`));
    await api.storage.session.set({ [key]: { at: Date.now(), episodes } });
    return episodes;
  }

  const findNext = async (showId, meta) => nextAfter(await episodesOf(showId, 12 * 3600e3), meta, Date.now());

  const wanted = (state, pid, id) => {
    if (!state.settings.episodeAlerts || !state.profiles.some((p) => p.id === pid)) return null;
    const e = S.own(state.db(pid).entries, id);
    return e && e.type === 'series' && !e.hidden && !e.muted ? e : null;
  };

  // Checks one entry; returns {pid, id, title, season, episode} when there is news.
  async function checkEntry(pid, id) {
    let entry = await S.update((state) => wanted(state, pid, id));
    if (!entry) return null;
    if (!entry.tvmaze) {
      const { title } = entry;
      const found = matchShow(entry, await get(`/search/shows?q=${encodeURIComponent(title)}`));
      entry = await S.update((state) => {
        const e = wanted(state, pid, id);
        if (!e || e.title !== title || e.tvmaze) return e;
        e.tvmaze = found;
        return e;
      });
    }
    const showId = entry && entry.tvmaze && entry.tvmaze.id;
    if (!showId) return null;
    // Two profiles can follow the same show, so reuse an answer from this run.
    const latest = latestAired(await episodesOf(showId, 10 * 60e3), Date.now());
    return S.update((state) => {
      const e = wanted(state, pid, id); // it may have been hidden or muted meanwhile
      if (!e || !e.tvmaze || e.tvmaze.id !== showId) return null;
      const seen = fromKey(e.lastAlert);
      if (seen && (!latest || order(latest, seen) <= 0)) return null;
      e.lastAlert = latest ? `s${latest.season}e${latest.episode}` : NO_EPISODES_YET;
      return seen ? { pid, id, title: e.title, season: latest.season, episode: latest.episode } : null;
    });
  }

  async function run(notify) {
    const todo = await S.update((state) => (state.settings.episodeAlerts
      ? state.profiles.flatMap((p) => Object.keys(state.db(p.id).entries).filter((id) => wanted(state, p.id, id)).map((id) => [p.id, id]))
      : []));
    const result = { checked: 0, found: 0, complete: true };
    for (const [pid, id] of todo) {
      try {
        const news = await checkEntry(pid, id);
        result.checked++;
        if (news) { result.found++; await notify(news); }
      } catch (e) {
        if (e.stop) return { ...result, complete: false, problem: e.message };
      }
    }
    return result;
  }

  let running = null;
  function checkAll(notify) {
    running = running || run(notify).finally(() => { running = null; });
    return running;
  }

  WHS.episodes = { checkAll, findNext, matchShow, cleanEpisodes, latestAired, nextAfter };
})();
