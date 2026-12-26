// Run from the repo root:
//   jsc src/lib/parse.js src/lib/store.js tests/store.test.js
// (jsc: /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc)
// Also loads background.js against a pretend browser.

// ---------- Pretend browser ----------

if (typeof URL === 'undefined') {
  globalThis.URL = class {
    constructor(input, base) {
      let text = String(input);
      if (base && !/^[a-z-]+:/i.test(text)) text = /^[a-z-]+:\/\/[^/]*/i.exec(base)[0] + text;
      const m = /^([a-z-]+:)\/\/([^/?#:]*)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(text);
      if (!m) throw new TypeError('Invalid URL');
      this.protocol = m[1].toLowerCase();
      this.hostname = m[2].toLowerCase();
      this.port = m[3] || '';
      this.host = this.hostname + (this.port ? `:${this.port}` : '');
      this.pathname = m[4] || '/';
      this.search = m[5] || '';
      this.hash = m[6] || '';
      this.href = `${this.protocol}//${this.host}${this.pathname}${this.search}${this.hash}`;
    }
  };
}

// Timers and the clock are simulated, so waits take no real time.
let clock = Date.parse('2026-06-15T12:00:00Z');
Date.now = () => clock;
let timers = [];
globalThis.setTimeout = (fn, ms = 0) => { timers.push({ fn, at: clock + ms }); return timers.length; };
const turns = async (n = 60) => { for (let i = 0; i < n; i++) await null; };
// Lets everything pending finish, running timers in order.
async function settle(promise) {
  let done = !promise;
  let failed;
  let value;
  if (promise) promise.then((v) => { done = true; value = v; }, (e) => { done = true; failed = e; });
  for (let i = 0; i < 4000; i++) {
    await turns();
    if (done && !timers.length) break;
    if (!timers.length) continue;
    timers.sort((a, b) => a.at - b.at);
    const t = timers.shift();
    clock = Math.max(clock, t.at);
    t.fn();
  }
  if (failed) throw failed;
  if (!done) throw new Error('never finished (deadlock?)');
  return value;
}

const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
function area() {
  let data = {};
  return {
    dump: () => data,
    wipe: () => { data = {}; },
    async get(key) {
      await null;
      if (key === null) return copy(data);
      return key in data ? { [key]: copy(data[key]) } : {};
    },
    async set(values) { await null; Object.assign(data, copy(values)); },
    async remove(keys) { for (const k of [].concat(keys)) delete data[k]; },
  };
}
const event = () => { const fns = []; return { addListener: (f) => fns.push(f), fire: (...a) => fns.map((f) => f(...a)) }; };
const EXT = 'chrome-extension://abc/';
const local = area();
const session = area();
let tabs = {};
let sent = [];
let opened = [];
let notes = [];
let alarms = {};
let fetched = [];
let badge = '';
let reloads = 0;
let respond = () => ({ status: 404 });
let probe = { siteHasNext: false, next: null };
let onFlush = null;
let audible = [];

globalThis.fetch = async (url) => {
  fetched.push(url);
  const r = url === `${EXT}src/changes.json` ? { status: 200, body: { '1.0.0': 'First release.' } } : respond(url);
  return { status: r.status, ok: r.status === 200, json: async () => copy(r.body) };
};
globalThis.chrome = {
  runtime: {
    id: 'abc', getURL: (p) => EXT + p, getManifest: () => ({ version: '1.0.0' }), reload: () => { reloads++; },
    onMessage: event(), onInstalled: event(), onUpdateAvailable: event(), onStartup: event(),
  },
  storage: { local, session },
  tabs: {
    onRemoved: event(),
    async sendMessage(id, msg) {
      sent.push({ id, ...msg });
      if (msg.t === 'flush' && onFlush) await onFlush(id);
      if (msg.t === 'probeNext') return copy(probe);
      return undefined;
    },
    async get(id) { if (!tabs[id]) throw new Error('no tab'); return tabs[id]; },
    async query(q) { return q.audible ? audible : Object.values(tabs); },
    async create({ url }) { opened.push(url); },
    async update(id, { url }) { opened.push(`go ${url}`); },
  },
  alarms: {
    onAlarm: event(),
    async create(name, info) { alarms[name] = info; },
    async get(name) { return alarms[name]; },
    async clear(name) { delete alarms[name]; },
  },
  notifications: { onClicked: event(), async create(id, n) { notes.push({ id, ...n }); }, async clear() {} },
  action: { async setBadgeText({ text }) { badge = text; }, async setTitle() {}, async setBadgeBackgroundColor() {} },
  management: { async getSelf() { return { installType: 'development' }; } },
};

// ---------- Test helpers ----------

let failures = 0;
let passes = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) passes++; else failures++;
  print(ok ? `PASS ${name}` : `FAIL ${name}\n  got:  ${JSON.stringify(got)}\n  want: ${JSON.stringify(want)}`);
}
function throws(name, fn) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  eq(name, threw, true);
}
const S = WHS.store;
const DAY = 86400e3;
const show = (episode, extra) => ({ type: 'series', title: 'Paper Lanterns', year: null, season: 1, episode, ...extra });
const seen = (episode, position, extra) => ({
  meta: show(episode), url: `https://one.test/show/s1e${episode}`, site: 'one.test', position, duration: 2640, finished: false, at: clock, ...extra,
});

function pureTests() {
  const d = S.emptyData();
  const id = S.upsert(d, seen(5, 1100));
  eq('upsert creates an entry', [id, d.entries[id].episode, d.entries[id].episodes.s1e5.position], ['series:paper lanterns:', 5, 1100]);
  S.upsert(d, seen(6, 50, { meta: show(6, { year: 2020 }), site: 'two.test' }));
  eq('a page with a year reuses the entry without one', Object.keys(d.entries), [id]);
  eq('and fills in the year', d.entries[id].year, 2020);
  S.upsert(d, seen(1, 50, { meta: show(1, { year: 1999 }) }));
  eq('a different year is a different title', Object.keys(d.entries).length, 2);

  eq('further saved place is at risk', S.placeAtRisk({ position: 900, finished: false }, 5, false), 'ahead');
  eq('a few seconds back is not', S.placeAtRisk({ position: 900, finished: false }, 895, false), null);
  eq('finished is at risk', S.placeAtRisk({ position: 1, finished: true }, 5, false), 'finished');

  // Corrections
  const c = S.emptyData();
  const url = 'https://one.test/watch/9';
  const raw = { type: 'movie', title: 'Watch 9', year: null, season: null, episode: null };
  S.upsert(c, seen(1, 700, { meta: raw, url }));
  S.correctPage(c, { url, site: 'one.test', raw, meta: show(9), now: clock });
  eq('correcting moves the progress', Object.keys(c.entries), ['series:paper lanterns:']);
  eq('to the right episode', c.entries['series:paper lanterns:'].episodes.s1e9.position, 700);
  eq('and is remembered', S.resolveMeta(c, url, 'one.test', raw).title, 'Paper Lanterns');
  const c2 = S.emptyData();
  const same = 'https://one.test/player';
  S.correctPage(c2, { url: same, site: 'one.test', raw: show(1, { title: 'Papr' }), meta: show(1), now: clock });
  eq('title fix carries to other episodes at one address', S.resolveMeta(c2, same, 'one.test', show(2, { title: 'Papr' })), show(2));
  const c3 = S.emptyData();
  S.upsert(c3, seen(5, 2000));
  S.upsert(c3, seen(1, 100, { meta: show(1, { title: 'Papr' }), url: same }));
  S.correctPage(c3, { url: same, site: 'one.test', raw: show(1, { title: 'Papr' }), meta: show(5), now: clock });
  eq('correcting never shortens a saved place', c3.entries['series:paper lanterns:'].episodes.s1e5.position, 2000);

  // Edit, delete, restore
  const e = S.emptyData();
  S.upsert(e, seen(5, 1100, { meta: show(5, { title: 'Papr' }) }));
  S.upsert(e, seen(2, 300));
  const edited = S.editEntry(e, 'series:papr:', { title: 'Paper Lanterns' }, clock);
  eq('editing a title merges into the existing one', [Object.keys(e.entries), Object.keys(edited.episodes)], [['series:paper lanterns:'], ['s1e2', 's1e5']]);
  eq('and is remembered for the site', S.resolveMeta(e, 'https://one.test/new', 'one.test', show(7, { title: 'Papr' })).title, 'Paper Lanterns');
  S.editEntry(e, edited.id, { hidden: true }, clock);
  eq('hidden titles are left out', [S.list(e, false).length, S.list(e, true).length], [0, 1]);
  const gone = S.removeEntry(e, edited.id, clock);
  eq('delete leaves a tombstone', [Object.keys(e.entries), e.deleted[edited.id]], [[], clock]);
  S.restoreEntry(e, copy(gone), clock);
  eq('undo restores everything', [e.entries[edited.id], e.deleted[edited.id]], [gone, undefined]);
  throws('bad links are refused', () => S.editEntry(e, edited.id, { url: 'javascript:alert(1)' }, clock));

  // Manual add
  const m = S.emptyData();
  S.upsert(m, seen(5, 1100));
  S.manualAdd(m, { type: 'series', title: 'paper lanterns!', season: 1, episode: 5, position: 0, duration: 0 }, clock);
  eq('manual add without a time keeps the saved one', m.entries['series:paper lanterns:'].episodes.s1e5.position, 1100);
  S.manualAdd(m, { type: 'series', title: 'Paper Lanterns', season: 1, episode: 7, position: 60 }, clock);
  eq('manual add updates the entry', [Object.keys(m.entries).length, m.entries['series:paper lanterns:'].episode], [1, 7]);

  // Moved site
  const v = S.emptyData();
  S.upsert(v, seen(5, 1100, { url: 'https://www.one.test:8080/a/b?x=1#/z', site: 'one.test:8080' }));
  S.upsert(v, seen(1, 5, { meta: { ...raw, title: 'Other' }, url: 'https://notone.test/', site: 'notone.test' }));
  v.corrections['www.one.test:8080/a/b?x=1#/z'] = { ...show(5), updatedAt: 1 };
  v.titleFixes['one.test:8080|x'] = { type: 'series', title: 'X', year: null, updatedAt: 1 };
  eq('move preview', S.movePreview(v, 'one.test:8080', 'https://new.test/ignored'),
    [{ title: 'Paper Lanterns', from: 'https://www.one.test:8080/a/b?x=1#/z', to: 'https://new.test/a/b?x=1#/z' }]);
  S.moveSite(v, 'http://one.test:8080/', 'new.test', clock);
  eq('move rewrites everything', [v.entries['series:paper lanterns:'].url, v.entries['series:paper lanterns:'].site,
    v.entries['series:paper lanterns:'].episodes.s1e5.url, Object.keys(v.corrections), Object.keys(v.titleFixes), S.siteState(v, 'new.test')],
  ['https://new.test/a/b?x=1#/z', 'new.test', 'https://new.test/a/b?x=1#/z', ['new.test/a/b?x=1#/z'], ['new.test|x'], 'yes']);
  eq('and leaves other sites alone', v.entries['movie:other:'].url, 'https://notone.test/');
  throws('nonsense addresses are refused', () => S.movePreview(v, 'one.test', 'what'));

  // Auto-delete
  const a = S.emptyData();
  S.upsert(a, seen(1, 5, { at: clock - 100 * DAY }));
  S.upsert(a, seen(1, 5, { meta: { ...raw, title: 'New' }, at: clock - 80 * DAY }));
  eq('off deletes nothing', S.autoDelete(a, 0, clock), 0);
  eq('three months deletes only older', [S.autoDelete(a, 3, clock), Object.keys(a.entries), Object.keys(a.deleted)], [1, ['movie:new:'], ['series:paper lanterns:']]);

  // Import
  const file = (data, more) => ({ app: 'watch-history-saver', format: 1, profiles: [{ id: 'default', name: 'Me' }], data: { default: data }, ...more });
  const source = S.emptyData();
  S.upsert(source, seen(5, 1100));
  const state = S.openState({});
  eq('import adds', S.importAll(state, copy(file(source)), clock), { added: 1, updated: 0 });
  eq('importing twice changes nothing', S.importAll(state, copy(file(source)), clock), { added: 0, updated: 0 });
  S.upsert(state.db(), seen(5, 1500, { at: clock + 10 }));
  S.importAll(state, copy(file(source)), clock + 20);
  eq('newest wins', state.db().entries['series:paper lanterns:'].episodes.s1e5.position, 1500);
  S.removeEntry(state.db(), 'series:paper lanterns:', clock + 30);
  S.importAll(state, copy(file(source)), clock + 40);
  eq('deleted titles stay deleted', Object.keys(state.db().entries), []);
  throws('other files are refused', () => S.importAll(state, { app: 'x' }, clock));

  const evil = JSON.parse(`{"sites":{"__proto__":{"state":"yes"},"ok.test":{"state":"yes","updatedAt":5},"bad.test":{"state":"hm"}},
    "entries":{"__proto__":{"type":"movie","title":"P"},
      "x":{"id":"constructor","type":"movie","title":"Film","url":"javascript:alert(1)","updatedAt":9e15,"extra":1,
        "episodes":{"movie":{"position":"12","duration":-4,"url":"data:x","updatedAt":3},"__proto__":{"position":1}},
        "tvmaze":{"id":3,"name":"n","url":"https://evil.test"}},
      "y":{"type":"movie"}},"deleted":{"junk":4}}`);
  const s2 = S.openState({});
  S.importAll(s2, file(evil, { settings: { episodeAlerts: true, autoDeleteMonths: 3, minMinutes: 2, junk: 1 } }), clock);
  const film = s2.db().entries['movie:film:'];
  eq('import drops bad data', [Object.keys(s2.db().entries), film.url, film.updatedAt, film.extra, film.episodes, 'tvmaze' in film, s2.db().sites, s2.db().deleted],
    [['movie:film:'], '', clock, undefined, { movie: { season: null, episode: null, position: 0, duration: 0, finished: false, url: '', updatedAt: 3 } }, false,
      { 'ok.test': { state: 'yes', updatedAt: 5 } }, {}]);
  eq('import never turns on auto-delete', [s2.settings.episodeAlerts, s2.settings.autoDeleteMonths, s2.settings.minMinutes], [undefined, 0, 2]);
  eq('prototype untouched', [({}).state, ({}).type], [undefined, undefined]);
}

// ---------- Background ----------

const U = (n) => `https://one.test/show/season-1/episode-${n}`;
const message = (msg, sender) => settle(new Promise((resolve) => {
  chrome.runtime.onMessage.fire(msg, { id: 'abc', ...sender }, (r) => resolve(copy(r)));
}));
const ui = (t, rest) => message({ t, ...rest }, { url: `${EXT}src/popup/popup.html` });
const page = (id, msg, frameId = 3) => message(msg, { url: 'https://player.test/embed', frameId, tab: { id, incognito: false, ...tabs[id] } });
function visit(id, n, title) {
  tabs[id] = { id, url: U(n), title: title || `Paper Lanterns Episode ${n}` };
  return page(id, { t: 'meta', url: U(n), meta: show(n) }, 0);
}
// Time passes by itself between reports, as it would while playing.
async function video(id, vid, position, watched, reason = 'tick', more) {
  clock += 1000;
  return (await page(id, { t: 'video', reason, vid, position, duration: 2640, playing: reason === 'tick', watched, ...more })).show;
}
const db = (pid = 'default') => local.dump()[`data:${pid}`];
const place = (n, pid) => { const e = db(pid).entries['series:paper lanterns:']; return e && e.episodes[`s1e${n}`] && e.episodes[`s1e${n}`].position; };
async function fresh() {
  await settle();
  local.wipe(); session.wipe();
  tabs = {}; sent = []; opened = []; notes = []; alarms = {}; fetched = []; onFlush = null; audible = [];
  probe = { siteHasNext: false, next: null };
}
async function tracked() { await fresh(); await ui('setSite', { site: 'one.test', yes: true }); }

async function backgroundTests() {
  await settle();
  eq('start creates the hourly alarm', !!alarms.hourly, true);

  // Asking
  await fresh();
  await visit(1, 5);
  const seen = (id, duration, doc = 'd1') => page(id, { t: 'seen', doc, duration });
  const question = { kind: 'ask', site: 'one.test', profile: 'Me' };
  eq('a short clip is not asked about', await seen(1, 60), {});
  eq('asks as soon as a player appears', await seen(1, 0), { show: question });
  eq('only one frame asks', await seen(1, 2640, 'd2'), { wait: true });
  eq('playing does not ask twice', await video(1, 'a', 301, 301), null);
  eq('nothing saved before a yes', [Object.keys(db().entries), db().sites], [[], {}]);
  await page(1, { t: 'answer', choice: 'yes' });
  eq('yes saves held progress', place(5), 301);
  eq('nothing to ask once saved', await seen(1, 2640), { done: true });

  await fresh();
  await visit(1, 5);
  await seen(1, 2640);
  await video(1, 'a', 20, 20);
  await page(1, { t: 'answer', choice: 'no' });
  eq('a no is not saved and drops progress', [db().sites, session.dump()['tab:1'].held], [{}, {}]);
  await visit(1, 6);
  eq('a no lasts for the visit', [await seen(1, 2640), await video(1, 'b', 60, 60), await video(1, 'b', 61, 61, 'pause'), session.dump()['tab:1'].held], [{ done: true }, null, null, {}]);
  await visit(2, 5);
  eq('opening the site again asks again', await seen(2, 2640), { show: question });
  tabs[1] = { id: 1, url: 'https://two.test/', title: 'Two' };
  await page(1, { t: 'meta', url: tabs[1].url, meta: { type: 'movie', title: 'Two' } }, 0);
  await visit(1, 5);
  eq('so does coming back from another site', await seen(1, 2640), { show: question });
  await page(1, { t: 'answer', choice: 'never' });
  eq("don't ask again is remembered", [db().sites['one.test'].state, await seen(1, 2640), await video(1, 'c', 60, 60)], ['never', { done: true }, null]);
  await visit(3, 5);
  eq('in every tab', await seen(3, 2640), { done: true });
  await ui('forgetSite', { site: 'one.test' });
  eq('forgetting the site asks again', await seen(3, 2640), { show: question });
  await page(3, { t: 'askGone', doc: 'other' });
  eq('another frame closing changes nothing', await seen(3, 2640), { wait: true });
  await page(3, { t: 'askGone', doc: 'd1' });
  eq('an unanswered question comes back on the next page', await seen(3, 2640), { show: question });
  chrome.tabs.onRemoved.fire(3); await settle();
  eq('closing the tab on a question saves nothing', [db().sites, session.dump()['tab:3']], [{}, undefined]);
  await ui('setPause', { mode: 'forever' });
  await visit(4, 5);
  eq('paused: no question', await seen(4, 2640), {});
  await ui('setPause', { mode: 'off' });
  await visit(4, 6);
  eq('a playing video asks if nothing did before', await video(4, 'p', 3, 3, 'start'), question);

  // YouTube
  await fresh();
  tabs[1] = { id: 1, url: 'https://www.youtube.com/watch?v=abc', title: 'A video' };
  eq('YouTube is not asked about', await seen(1, 2640), { show: null });
  await ui('setSite', { site: 'youtube.com', yes: true });
  await video(1, 'y', 500, 500);
  const { current } = await ui('getState', { tabId: 1 });
  eq('or saved, even if it was turned on before', [current.state, db().entries, db().sites], ['ignored', {}, {}]);
  eq('only YouTube is ignored', ['youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com:443', 'notyoutube.com', 'youtube.com.example.org'].map(S.isIgnored), [true, true, true, false, false]);

  // Data from before 1.0.4
  await fresh();
  await chrome.storage.local.set({ settings: { episodeAlerts: true, askAfterMinutes: 5, minMinutes: 3 }, 'data:default': { ...S.emptyData(),
    sites: { 'a.test': { state: 'yes', updatedAt: 1 }, 'b.test': { state: 'no1', updatedAt: 1 }, 'c.test': { state: 'no2', updatedAt: 1 } },
    entries: { 'series:old:': { id: 'series:old:', type: 'series', title: 'Old', year: null, season: 1, episode: 1, url: '', site: '', createdAt: 1, updatedAt: 1, hidden: false, muted: true, episodes: {}, next: null, tvmaze: { id: 3, name: 'Old', url: '' }, lastAlert: 's1e1' } } } });
  await ui('list', {}); await ui('setSettings', { patch: { minMinutes: 4 } });
  eq('old answers are asked again and alert details are deleted', [Object.keys(db().sites), Object.keys(db().entries['series:old:']).filter((k) => ['tvmaze', 'lastAlert', 'muted'].includes(k)), 'episodeAlerts' in local.dump().settings, local.dump().settings.minMinutes], [['a.test'], [], false, 4]);
  eq('and nothing was sent anywhere', fetched, []);

  // Resuming
  await tracked();
  await visit(1, 5);
  await video(1, 'a', 1500, 5);
  await video(1, 'a', 1510, 15);
  eq('going back in the same video is saved', [await video(1, 'a', 600, 20, 'seek'), place(5)], [null, 600]);
  await video(1, 'a', 1510, 25, 'seek');
  eq('resume is offered', await video(1, 'b', 1, 1, 'start'), { kind: 'resume', position: 1510 });
  eq('once per video, and nothing is overwritten', [await video(1, 'b', 11, 11), place(5)], [null, 1510]);
  await page(1, { t: 'resumeDone', choice: 'resume' });
  await video(1, 'b', 14, 14);
  eq('a slow seek does not overwrite the place', place(5), 1510);
  await video(1, 'b', 1512, 16, 'seek');
  eq('saving continues from the resumed place', place(5), 1512);
  await video(1, 'c', 1, 1, 'start');
  await page(1, { t: 'resumeDone', choice: 'restart' });
  await video(1, 'c', 8, 8);
  eq('start over saves the new place', place(5), 8);
  await video(1, 'c', 900, 20, 'seek');
  await video(1, 'd', 1, 1, 'start');
  await video(1, 'd', 119, 119);
  eq('an ignored prompt keeps the place for two minutes', place(5), 900);
  await video(1, 'd', 125, 125);
  eq('then the new place is saved', place(5), 125);

  // Page details arriving late
  await tracked();
  await visit(1, 5);
  await video(1, 'a', 1500, 5);
  session.wipe(); tabs[1].url = U(5);
  eq('no offer before the page is known', await video(1, 'b', 1, 1, 'start'), null);
  await page(1, { t: 'meta', url: U(5), meta: show(5) }, 0);
  eq('resume offered on a later tick', (await video(1, 'b', 3, 3)).kind, 'resume');

  // Page changes episode before the video does
  await tracked();
  await visit(1, 5);
  await video(1, 'a', 1500, 500);
  await visit(1, 6);
  await video(1, 'a', 1510, 510);
  eq('the old video is not saved as the new episode', [place(5), place(6)], [1500, undefined]);
  await video(1, 'b', 3, 3, 'start');
  eq('a new video is saved at once', place(6), 3);
  clock += 1000;
  await visit(1, 7);
  await video(1, 'b', 10, 40); clock += 21000; await video(1, 'b', 31, 61);
  eq('same video element saves after the wait', place(7), 31);

  // Finishing and next
  await tracked();
  probe = { siteHasNext: false, next: { season: 1, episode: 6, url: U(6) } };
  await visit(1, 5);
  await video(1, 'a', 2600, 100);
  const done = () => db().entries['series:paper lanterns:'];
  eq('finishing stores what is next', [done().episodes.s1e5.finished, done().next], [true, probe.next]);
  eq('next is offered', (await page(1, { t: 'nextCheck', local: false })).show, { kind: 'next', ...probe.next });
  eq('not when the player has its own', (await page(1, { t: 'nextCheck', local: true })).show, null);
  probe.siteHasNext = true;
  eq('nor when the page does', (await page(1, { t: 'nextCheck', local: false })).show, null);
  await video(1, 'a', 0, 105); await video(1, 'a', 90, 200);
  eq('looping does not undo finished', done().episodes.s1e5.finished, true);
  await video(1, 'z', 1, 1, 'start');
  eq('no resume prompt for finished', await video(1, 'z', 11, 11), null);
  await page(1, { t: 'go', url: 'javascript:alert(1)' }); await page(1, { t: 'go', url: U(6) });
  eq('go accepts web links only', opened, [`go ${U(6)}`]);

  // Ignored videos and senders
  await tracked();
  await visit(1, 5);
  await video(1, 'ad', 20, 20, 'tick', { duration: 30 });
  eq('short videos are ignored', [db().entries, (await ui('getState', { tabId: 1 })).current.meta], [{}, null]);
  tabs[1].incognito = true; await video(1, 'a', 20, 20); delete tabs[1].incognito;
  eq('private windows are ignored', db().entries, {});
  eq('web pages cannot use UI requests', (await page(1, { t: 'export' })).data, undefined);
  eq('the history page in a tab can', (await message({ t: 'list' }, { url: `${EXT}src/history/history.html`, tab: { id: 9, url: `${EXT}src/history/history.html` } })).ok, true);
  eq('content requests need a tab', await message({ t: 'video', vid: 'q' }, { url: 'https://x.test/' }), { show: null });

  // Profiles
  await tracked();
  await visit(1, 5);
  await video(1, 'a', 1000, 500);
  const { profile } = await ui('addProfile', { name: ' Sam ' });
  onFlush = () => new Promise((resolve) => {
    chrome.runtime.onMessage.fire({ t: 'video', reason: 'tick', vid: 'a', position: 1008, duration: 2640, playing: true, watched: 508 },
      { id: 'abc', url: 'https://player.test/', frameId: 3, tab: tabs[1] }, resolve);
  });
  eq('switching works', await ui('switchProfile', { id: profile.id }), { ok: true });
  onFlush = null;
  eq('old profile saved first', place(5), 1008);
  await ui('manualAdd', { item: { ...show(5), position: 2000, duration: 2640 } });
  await ui('setSite', { site: 'one.test', yes: true });
  eq('new profile keeps its own place', [(await video(1, 'a', 1018, 518)).kind, place(5, profile.id), place(5)], ['resume', 2000, 1008]);
  await ui('deleteProfile', { id: profile.id });
  eq('deleting the active profile falls back', [local.dump().activeProfile, db(profile.id)], ['default', undefined]);
  eq('the last profile stays', (await ui('deleteProfile', { id: 'default' })).ok, false);

  // Pause
  await tracked();
  await visit(1, 5);
  await video(1, 'a', 100, 100);
  await ui('setPause', { mode: 'hour' });
  await video(1, 'a', 200, 200);
  eq('paused: nothing saved, badge shown', [place(5), badge, !!alarms.pause], [100, 'II', true]);
  clock += 3601e3;
  chrome.alarms.onAlarm.fire({ name: 'pause' }); await settle();
  await video(1, 'a', 300, 300);
  eq('pause ends after an hour', [place(5), badge, local.dump().pause], [300, '', null]);

  await ui('setPause', { mode: 'forever' });
  await visit(1, 8);
  await ui('setPause', { mode: 'off' });
  await video(1, 'p', 5, 5, 'start'); clock += 10e3; await video(1, 'p', 16, 16);
  eq('a page opened while paused is still read as an episode', [Object.keys(db().entries), place(8)], [['series:paper lanterns:'], 16]);
  await visit(1, 5);
  await video(1, 'q', 300, 5);

  // Correcting a playing video
  await ui('correct', { tabId: 1, meta: show(6) });
  await video(1, 'q', 310, 15);
  eq('correcting moves progress and keeps saving', [place(5), place(6)], [undefined, 310]);
  const report = decodeURIComponent((await ui('reportUrl', { tabId: 1 })).url);
  eq('report has no address', [report.includes('Paper Lanterns'), report.includes('episode-5'), report.startsWith('https://github.com/')], [true, false, true]);

  // Install, updates, releases
  await fresh();
  chrome.runtime.onInstalled.fire({ reason: 'install' }); await settle();
  chrome.runtime.onInstalled.fire({ reason: 'install' }); await settle();
  eq('install opens the website once', opened, [WHS.config.WEBSITE_URL]);
  await visit(1, 5);
  await video(1, 'a', 50, 50);
  chrome.runtime.onInstalled.fire({ reason: 'update', previousVersion: '0.9.0' }); await settle();
  chrome.runtime.onUpdateAvailable.fire({ version: '1.1.0' }); await settle();
  eq('no update news while playing', [notes.length, !!alarms.news], [0, true]);
  await video(1, 'a', 60, 60, 'pause');
  eq('update news after playing', [notes.map((n) => n.id), local.dump().update.note, local.dump().update.ready], [['note', 'ready'], null, '1.1.0']);
  await video(1, 'a', 61, 61, 'pause');
  eq('and only once', notes.length, 2);
  chrome.notifications.onClicked.fire('ready'); await settle();
  eq('clicking restarts', reloads, 1);
  const repo = WHS.config.REPO;
  respond = () => ({ status: 200, body: { tag_name: 'v1.2.0', html_url: `https://github.com/${repo}/releases/tag/v1.2.0` } });
  chrome.alarms.onAlarm.fire({ name: 'hourly' }); await settle();
  eq('new release found', local.dump().update.release, { version: '1.2.0', url: `https://github.com/${repo}/releases/tag/v1.2.0` });
  clock += DAY;
  respond = () => ({ status: 200, body: { tag_name: 'v1.3.0', html_url: 'https://evil.test/' } });
  chrome.alarms.onAlarm.fire({ name: 'hourly' }); await settle();
  eq('links outside the repository are refused', local.dump().update.release, null);

  // Every contract request has a handler
  const names = ['getState', 'list', 'setSite', 'listSites', 'forgetSite', 'setPause', 'deleteEntry', 'restoreEntry', 'editEntry', 'correct', 'manualAdd',
    'addProfile', 'renameProfile', 'deleteProfile', 'switchProfile', 'setSettings', 'autoDeletePreview', 'export', 'import', 'movePreview', 'moveSite',
    'applyUpdate', 'reportUrl'];
  const missing = [];
  for (const t of names) if ((await ui(t, {})).error === 'Unknown request.') missing.push(t);
  eq('every UI request is handled', missing, []);
  const { data } = await ui('export');
  eq('export can be imported', await ui('import', { data }), { ok: true, added: 0, updated: 0 });
}

function serverTests() {
  const S = WHS.store;
  const db = S.emptyData();
  const report = (extra) => ({
    meta: { type: 'series', title: 'Harbor Lights', year: null, season: 1, episode: 1 },
    url: 'https://one.test/s1e1', site: 'one.test', position: 100, duration: 2000, finished: false, at: 1000, ...extra,
  });
  const ep = (id, key = 's1e1') => db.entries[id].episodes[key];
  const id = S.upsert(db, report());
  eq('no server field unless one is known', 'server' in ep(id), false);
  S.upsert(db, report({ server: 'Miami' }));
  S.upsert(db, report({ server: '', at: 2000 }));
  eq('server is kept while unknown', ep(id).server, 'Miami');
  S.upsert(db, report({ meta: { ...report().meta, episode: 2 }, url: 'https://one.test/s1e2', server: 'Boise', at: 3000 }));
  eq('episodes keep their own servers', [ep(id).server, ep(id, 's1e2').server], ['Miami', 'Boise']);
  S.upsert(db, report({ url: 'https://two.test/s1e1', site: 'two.test', at: 4000 }));
  eq('server is dropped on another site', 'server' in ep(id), false);
  S.upsert(db, report({ url: 'https://two.test/s1e1', site: 'two.test', at: 5000, server: 'x'.repeat(500) }));
  eq('server name is cut to 40 characters', ep(id).server.length, 40);
  const kept = ep(id);
  S.setServer(kept, 'two.test', 'Reno');
  S.setServer(kept, 'one.test', 'Boise');
  S.setServer(kept, 'two.test', '');
  S.setServer(null, 'two.test', 'Boise');
  eq('server alone can change, only on its own site', [kept.server, kept.position], ['Reno', 100]);
  const raw = { settings: { rememberServer: true, minMinutes: 5 }, 'data:default': { sites: {}, entries: {} }, profiles: [{ id: 'default', name: 'Me' }] };
  const opened = S.openState(raw);
  opened.db();
  eq('looking is not a change', ['settings', 'data:default', 'profiles'].filter((k) => k in opened.changes().set), []);
  opened.settings.rememberServer = false;
  eq('a change is a change', opened.changes().set.settings.rememberServer, false);
  eq('setting is off by default', S.DEFAULT_SETTINGS.rememberServer, false);
}

(async () => {
  try {
    pureTests();
    serverTests();
    for (const file of ['src/config.js', 'src/background.js']) load(file);
    await backgroundTests();
  } catch (e) {
    failures++;
    print(`FAIL crashed: ${e.message}\n${e.stack}`);
  }
  print(`${passes} passed, ${failures} failed`);
})();
