// Runs in every frame: finds the playing video, reports progress, shows the prompts.
(() => {
  globalThis.WHS = globalThis.WHS || {};
  if (WHS.contentLoaded) return;
  WHS.contentLoaded = true;

  const api = globalThis.browser ?? globalThis.chrome;
  const DOC = Math.random().toString(36).slice(2) + Date.now().toString(36); // names this page or frame
  const isTop = window.top === window;

  // ---------- lifetime: everything stops together if the extension is updated ----------

  const life = new AbortController();
  const timers = new Set();
  const on = (target, type, fn, opts = {}) => target.addEventListener(type, fn, { ...opts, signal: life.signal });

  function later(ms, fn) {
    if (life.signal.aborted) return 0;
    const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
    return id;
  }

  function cancel(id) {
    clearTimeout(id);
    timers.delete(id);
  }

  function shutDown() {
    if (life.signal.aborted) return;
    life.abort();
    timers.forEach(clearTimeout);
    timers.clear();
    closePrompt();
    titleWatcher?.disconnect();
    try { api.runtime.onMessage.removeListener(onMessage); } catch { /* already gone */ }
  }

  async function send(message) {
    if (life.signal.aborted) return null;
    try {
      if (!api.runtime?.id) throw new Error('context invalidated');
      return await api.runtime.sendMessage(message);
    } catch (e) {
      if (!api.runtime?.id || /context invalidated/i.test(String(e?.message))) shutDown();
      return null;
    }
  }

  // ---------- videos ----------

  const states = new WeakMap(); // video -> state of its current source
  let current = null; // state of the video being followed

  const newState = (el) => ({
    el,
    vid: Math.random().toString(36).slice(2) + Date.now().toString(36),
    src: el.currentSrc,
    watched: 0,
    lastPos: el.currentTime,
    lastWall: performance.now(),
    used: false, // has played, so the next load is a new source
    early: [1, 3, 6], // seconds watched at which to send the first reports
    lastReport: 0,
    pauseTimer: 0,
    seekTimer: 0,
    resumeShown: false,
    next: 'idle', // idle | waiting | shown | dismissed
    nextTimer: 0,
  });

  let askedServer = false;
  function stateOf(el) {
    let st = states.get(el);
    if (!st) {
      states.set(el, (st = newState(el)));
      if (!isTop && !askedServer) {
        askedServer = true;
        send({ t: 'player' }).then((reply) => { if (reply) watchServers(reply.server); });
      }
    }
    return st;
  }

  // One load fires both emptied and loadstart, so an unused state is kept.
  function sourceChanged(el) {
    const old = states.get(el);
    if (!old || !old.used) {
      if (old) Object.assign(old, { src: el.currentSrc, lastPos: el.currentTime, lastWall: performance.now() });
      return;
    }
    [old.pauseTimer, old.seekTimer, old.nextTimer].forEach(cancel);
    const st = newState(el);
    states.set(el, st);
    if (current === old) {
      current = st;
      if (prompt && prompt.kind !== 'ask') closePrompt();
    }
    if (isTop) checkMetaSoon();
  }

  const area = (el) => {
    const r = el.getBoundingClientRect();
    return r.width * r.height;
  };
  const isPlaying = (el) => !el.paused && !el.ended && el.readyState > 1;

  // Follow the largest playing video. A small preview must not replace a paused main video.
  function consider(st) {
    if (current === st) return;
    if (current?.el.isConnected) {
      const mine = area(current.el);
      const other = area(st.el);
      if (isPlaying(current.el) ? other <= mine : other < mine / 2) return;
    }
    if (prompt && prompt.kind !== 'ask') closePrompt();
    current = st;
  }

  // Count only real playback: a seek moves the position further than the clock allows.
  function count(st) {
    const { el } = st;
    const now = performance.now();
    const moved = el.currentTime - st.lastPos;
    const possible = ((now - st.lastWall) / 1000) * (el.playbackRate || 1);
    if (!el.seeking && moved > 0) st.watched += Math.min(moved, possible);
    st.lastPos = el.currentTime;
    st.lastWall = now;
  }

  function report(st, reason) {
    const { el } = st;
    if (!Number.isFinite(el.duration) || el.duration <= 0) return;
    st.lastReport = performance.now();
    if (isTop) checkMeta(); // the label over the video may have changed; must go out first
    send({
      t: 'video',
      doc: DOC,
      reason,
      vid: st.vid,
      position: el.ended ? el.duration : el.currentTime,
      duration: el.duration,
      playing: isPlaying(el),
      watched: st.watched,
    }).then((reply) => {
      if (reply) watchServers(reply.server);
      if (reply?.show?.kind === 'ask') askAbout(reply.show, st.el);
      else if (reply?.show) present(reply.show, st);
    });
  }

  const hasStarted = (st) => st.early.length < 3;

  function onTime(el) {
    let st = stateOf(el);
    if (st.used && el.currentSrc && st.src && el.currentSrc !== st.src) {
      sourceChanged(el);
      st = stateOf(el);
    }
    st.src = el.currentSrc;
    if (isPlaying(el)) {
      st.used = true;
      consider(st);
    }
    count(st);
    if (st !== current || !isPlaying(el)) return;

    if (st.early.length && st.watched >= st.early[0]) {
      const reason = hasStarted(st) ? 'tick' : 'start';
      st.early = st.early.filter((s) => s > st.watched);
      report(st, reason);
    } else if (hasStarted(st) && performance.now() - st.lastReport >= 10000) {
      report(st, 'tick');
    }
    if (hasStarted(st) && isNearEnd(el)) startNext(st);
  }

  function onPause(el) {
    const st = stateOf(el);
    cancel(st.pauseTimer);
    st.pauseTimer = later(1000, () => {
      if (states.get(el) !== st || st !== current || !hasStarted(st)) return;
      if (el.paused && !el.ended && !el.seeking && el.readyState > 1) report(st, 'pause');
    });
  }

  function onSeeked(el) {
    const st = stateOf(el);
    st.lastPos = el.currentTime;
    st.lastWall = performance.now();
    if (st !== current || !hasStarted(st)) return;
    cancel(st.seekTimer);
    st.seekTimer = later(300, () => { if (states.get(el) === st && !el.seeking) report(st, 'seek'); });
  }

  function onEnded(el) {
    const st = stateOf(el);
    count(st);
    if (st !== current || !hasStarted(st)) return;
    report(st, 'ended');
    startNext(st, true);
  }

  const MEDIA = {
    timeupdate: onTime,
    play: (el) => cancel(stateOf(el).pauseTimer),
    pause: onPause,
    seeking: (el) => { stateOf(el).lastPos = el.currentTime; },
    seeked: onSeeked,
    ended: onEnded,
    emptied: sourceChanged,
    loadstart: sourceChanged,
  };

  const listened = new WeakSet();
  const roots = new Set(); // where to look for players
  function listenTo(root) {
    roots.add(root);
    if (listened.has(root)) return;
    listened.add(root);
    for (const type of Object.keys(MEDIA)) {
      on(root, type, (e) => { if (e.target?.localName === 'video') MEDIA[type](e.target); }, { capture: true, passive: true });
    }
  }

  // Media events do not leave shadow roots, so open ones need their own listeners.
  function findShadowRoots(root = document) {
    let seen = 0;
    for (const el of root.querySelectorAll('*')) {
      if (++seen > 20000) return;
      if (el.shadowRoot) {
        listenTo(el.shadowRoot);
        findShadowRoots(el.shadowRoot);
      }
    }
  }

  let shadowTimer = 0;
  function findShadowRootsSoon() {
    if (!shadowTimer) shadowTimer = later(1500, () => { shadowTimer = 0; findShadowRoots(); });
  }

  // ---------- asking about a site as soon as its player appears ----------

  const MIN_PLAYER = { width: 320, height: 180 }; // smaller ones are previews and adverts
  let firstSeen = 0;
  let lastSeen = '';

  function findPlayer() {
    for (const root of roots) {
      if (root !== document && !root.host?.isConnected) { roots.delete(root); continue; }
      for (const el of root.querySelectorAll('video')) {
        const r = el.getBoundingClientRect();
        // Looping videos are decoration, and an endless one is a live stream
        if (!el.loop && el.duration !== Infinity && r.width >= MIN_PLAYER.width && r.height >= MIN_PLAYER.height
          && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true }))) return el;
      }
    }
    return null;
  }

  async function lookForPlayer() {
    const el = document.hidden ? null : findPlayer();
    if (el) {
      firstSeen ||= performance.now();
      const duration = el.duration > 0 ? el.duration : 0;
      const now = `${el.currentSrc} ${duration}`;
      // Give the length a moment to load, so a short clip isn't asked about
      if (now !== lastSeen && (duration || performance.now() - firstSeen > 2500)) {
        lastSeen = now;
        const reply = await send({ t: 'seen', doc: DOC, duration });
        if (reply?.done) return;
        if (reply?.show) { askAbout(reply.show, el); return; }
        if (reply?.wait) lastSeen = '';
      }
    }
    later(1000, lookForPlayer);
  }

  // ---------- next episode ----------

  const isNearEnd = (el) => el.ended || (el.duration > 0 && el.currentTime / el.duration >= 0.95);

  function startNext(st, ended = false) {
    if (st.next === 'dismissed' || st.next === 'shown' || st.next === 'waiting') return;
    if (st.next === 'nothing' && !ended) return; // already tried at 95%; try once more at the end
    st.next = 'waiting';
    if (!ended) report(st, 'tick'); // so the background knows the episode counts as finished
    st.nextTimer = later(3000, () => checkNext(st)); // give the site time to act first
  }

  async function checkNext(st) {
    const alive = () => st === current && states.get(st.el) === st && st.el.isConnected && st.next !== 'dismissed';
    const stop = (state) => {
      if (st.next !== 'dismissed') st.next = state;
      if (prompt?.kind === 'next') closePrompt();
    };
    if (!alive()) return stop('nothing');
    if (!isNearEnd(st.el)) return stop('idle'); // went back to rewatch
    if (document.hidden) {
      st.nextTimer = later(2000, () => checkNext(st));
      return;
    }
    const reply = await send({ t: 'nextCheck', local: WHS.next.siteHasNext(document) });
    if (!alive()) {
      if (st.next !== 'dismissed') stop('nothing');
      return;
    }
    if (reply?.show?.kind !== 'next') return stop('nothing');
    present(reply.show, st);
    st.nextTimer = later(2000, () => checkNext(st));
  }

  // ---------- prompts ----------

  let prompt = null; // {kind, host, vid, secondsLeft, timer, onTimeout}

  const CSS = `
    .card { all: initial; display: block; box-sizing: border-box; max-width: 100%; padding: 12px 14px;
      font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #fff; background: #1b1c20;
      border: 1px solid #4a4d57; border-radius: 10px; box-shadow: 0 4px 18px rgba(0,0,0,.45);
      animation: appear .16s ease-out; }
    .text { font-weight: 600; overflow-wrap: anywhere; }
    .small { margin-top: 2px; font-size: 12px; color: #c4c7d0; overflow-wrap: anywhere; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
    button { all: unset; box-sizing: border-box; min-height: 32px; padding: 6px 14px; border-radius: 7px;
      font: 600 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; text-align: center; cursor: pointer;
      color: #fff; background: #3a3d47; }
    button:hover { background: #4b4f5c; }
    button.main { color: #14151a; background: #fff; }
    button.main:hover { background: #dfe2ea; }
    button:focus-visible { outline: 2px solid #8ab4ff; outline-offset: 2px; }
    @keyframes appear { from { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .card { animation: none; } }
    @media (forced-colors: active) { button { border: 1px solid; } }
  `;

  function addStyles(root) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch { // Firefox content scripts may not be allowed to do the above
      const style = document.createElement('style');
      style.textContent = CSS;
      root.append(style);
    }
  }

  // buttons: [{label, main, run}], onEscape: same as pressing "no"
  function openPrompt({ kind, over, text, detail, small, buttons, onEscape, seconds, onTimeout }) {
    closePrompt();
    const host = document.createElement('whs-prompt');
    const root = host.attachShadow({ mode: 'closed' });
    addStyles(root);

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', text);
    const add = (parent, tag, className, content) => {
      const el = document.createElement(tag);
      el.className = className;
      if (content) el.textContent = content;
      parent.append(el);
      return el;
    };
    add(card, 'div', 'text', text);
    if (detail) add(card, 'div', 'small', detail);
    if (small) add(card, 'div', 'small', small);
    const row = add(card, 'div', 'row');
    const targets = [];
    for (const b of buttons) {
      const el = add(row, 'button', b.main ? 'main' : '', b.label);
      el.type = 'button';
      const press = (e) => {
        if (!e.isTrusted) return; // the page must not answer for the user
        closePrompt();
        b.run();
      };
      el.addEventListener('click', press);
      targets.push({ el, press });
    }
    root.append(card);

    // Keep clicks and keys from reaching the player underneath
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu',
      'touchstart', 'touchend', 'keydown', 'keyup', 'keypress']) {
      host.addEventListener(type, (e) => {
        e.stopPropagation();
        if (type === 'keydown' && e.key === 'Escape' && e.isTrusted) {
          closePrompt();
          onEscape?.();
        }
      });
    }

    prompt = { kind, over, host, card, targets, secondsLeft: seconds ?? Infinity, onTimeout, timer: 0 };
    place(true);
    document.addEventListener('fullscreenchange', onFullscreen);
    for (const type of COVERED_EVENTS) window.addEventListener(type, onCoveredEvent, true);
    prompt.timer = setInterval(promptTick, 500);
  }

  const onFullscreen = () => place(true);

  // Chromium makes everything outside the fullscreen element inert. When that element is the
  // video itself, the prompt is visible on top but its clicks land on the video, so route them here.
  const COVERED_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'];
  function onCoveredEvent(e) {
    const full = document.fullscreenElement;
    if (!prompt || !full || full.contains(prompt.host) || e.target === prompt.host) return;
    const over = (el) => {
      const r = el.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    };
    if (!over(prompt.card)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'click') prompt.targets.find((t) => over(t.el))?.press(e);
  }

  function promptTick() {
    if (!prompt) return;
    const shown = place(false);
    if (document.hidden || !shown) return; // time the user couldn't see it doesn't count
    prompt.secondsLeft -= 0.5;
    if (prompt.secondsLeft <= 0) {
      const { onTimeout } = prompt;
      closePrompt();
      onTimeout?.();
    }
  }

  function closePrompt() {
    if (!prompt) return;
    clearInterval(prompt.timer);
    document.removeEventListener('fullscreenchange', onFullscreen);
    for (const type of COVERED_EVENTS) window.removeEventListener(type, onCoveredEvent, true);
    prompt.host.remove();
    prompt = null;
  }

  // Puts the prompt over the video. Returns whether it can be seen.
  function place(remount) {
    if (!prompt) return false;
    const { host } = prompt;
    const full = document.fullscreenElement;
    if (remount || !host.isConnected) {
      // Children of these are not rendered; as a popover the prompt still shows above them.
      const noChildren = !full || full.shadowRoot || /^(?:video|iframe|canvas|img|object|embed)$/.test(full.localName);
      (noChildren ? document.documentElement : full).append(host);
      host.setAttribute('popover', 'manual');
      try { host.showPopover(); } catch { /* fixed position is enough outside fullscreen */ }
    }

    const el = prompt.over?.isConnected ? prompt.over : current?.el;
    const r = el?.isConnected && el.getBoundingClientRect();
    const box = r && r.width > 0 ? r : { left: 0, top: 0, width: innerWidth };
    const width = Math.max(180, Math.min(320, box.width - 32, innerWidth - 16));
    const clamp = (v, max) => Math.round(Math.max(8, Math.min(v, max)));
    const style = {
      all: 'initial', display: 'block', position: 'fixed', inset: 'auto', margin: '0', padding: '0', border: '0',
      background: 'transparent', overflow: 'visible', height: 'auto', width: 'max-content', 'max-width': `${width}px`,
      left: `${clamp(box.left + 16, innerWidth - width - 8)}px`,
      top: `${clamp(box.top + 16, innerHeight - host.offsetHeight - 8)}px`,
      'z-index': '2147483647', 'pointer-events': 'auto', 'color-scheme': 'normal',
    };
    const css = Object.entries(style).map(([k, v]) => `${k}: ${v} !important`).join('; ');
    if (prompt.css !== css) {
      prompt.css = css;
      host.style.cssText = css;
    }
    let onTop = false;
    try { onTop = host.matches(':popover-open'); } catch { /* popover not supported */ }
    return onTop || !full || full.contains(host);
  }

  function askAbout(show, el) {
    if (life.signal.aborted || prompt?.kind === 'ask') return;
    const answer = (choice) => () => send({ t: 'answer', choice });
    openPrompt({
      kind: 'ask',
      over: el,
      text: 'Save your place on this site?',
      detail: 'Keeps the title, episode, time and page link in this browser.',
      small: show.profile ? `Saving to: ${show.profile}` : '',
      buttons: [
        { label: 'Yes', main: true, run: answer('yes') },
        { label: 'No', run: answer('no') },
        { label: 'Don\'t ask again', run: answer('never') },
      ],
      onEscape: answer('no'),
      seconds: 15,
      onTimeout: answer('no'),
    });
  }

  function present(show, st) {
    if (life.signal.aborted || st !== current || states.get(st.el) !== st) return;
    if (prompt?.kind === show.kind || prompt?.kind === 'ask') return;

    if (show.kind === 'resume' && !st.resumeShown) {
      st.resumeShown = true;
      openPrompt({
        kind: 'resume',
        text: `Resume from ${WHS.parse.fmtTime(show.position)}?`,
        small: show.server ? `Last time: ${show.server}` : '',
        buttons: [
          { label: 'Resume', main: true, run: () => resume(st, show.position) },
          { label: 'Start over', run: () => restart(st) },
        ],
        seconds: 20,
      });
    } else if (show.kind === 'next' && st.next !== 'dismissed') {
      st.next = 'shown';
      const dismiss = () => { st.next = 'dismissed'; };
      openPrompt({
        kind: 'next',
        text: `Next: ${WHS.parse.fmtEp({ type: 'series', season: show.season, episode: show.episode })}`,
        buttons: [
          { label: 'Play', main: true, run: () => { dismiss(); send({ t: 'go', url: show.url }); } },
          { label: 'Dismiss', run: dismiss },
        ],
        onEscape: dismiss,
      });
    }
  }

  function whenReady(st, fn) {
    if (st.el.readyState >= 1) fn();
    else on(st.el, 'loadedmetadata', () => { if (states.get(st.el) === st) fn(); }, { once: true });
  }

  function seekTo(st, position) {
    const { el } = st;
    const max = Number.isFinite(el.duration) ? Math.max(0, el.duration - 1) : position;
    el.currentTime = Math.min(position, max);
  }

  const play = (el) => { if (el.paused) el.play()?.catch?.(() => {}); };

  function resume(st, position) {
    whenReady(st, () => {
      seekTo(st, position);
      play(st.el);
      // Some players reset the position once. Confirm before the background may overwrite the saved place.
      later(1200, () => {
        if (states.get(st.el) !== st) return;
        if (st.el.currentTime < position - 5) seekTo(st, position);
        send({ t: 'resumeDone', choice: 'resume' });
      });
    });
  }

  function restart(st) {
    whenReady(st, () => {
      seekTo(st, 0);
      play(st.el);
      send({ t: 'resumeDone', choice: 'restart' });
    });
  }

  // ---------- servers: only while "Remember the server I used" is on ----------

  let serverWatch = null;

  const sendServer = (name, read = false) => { if (name) send({ t: 'server', name, read }); };

  function watchServers(wanted) {
    if (!wanted === !serverWatch) return;
    serverWatch?.abort();
    serverWatch = null;
    if (!wanted || life.signal.aborted) return;
    serverWatch = new AbortController();
    const signal = AbortSignal.any([serverWatch.signal, life.signal]);
    const onPick = (e) => {
      if (!e.isTrusted) return;
      try { sendServer(WHS.server.fromEvent(e)); } catch { /* an odd page: leave it unknown */ }
    };
    // pointerup too, because some menus close before a click arrives
    for (const type of ['pointerup', 'click', 'change']) window.addEventListener(type, onPick, { capture: true, passive: true, signal });
  }

  // ---------- page details (top frame only) ----------

  let titleWatcher = null;
  let metaTimer = 0;
  let lastMeta = '';
  let lastUrl = location.href;

  let lastFrames = '';
  let known = null; // episode last seen for this address and video, for players that remove their label
  let links = { base: '', byEpisode: new Map() };

  const frameUrls = () => [...document.querySelectorAll('iframe')].map((f) => f.src).join(' ');

  // Remembers this show's own episode links, so a saved title can open the right episode
  // even when the site plays it without changing the address.
  function collectLinks() {
    const here = location.href;
    const at = WHS.parse.urlEpisode(here);
    const start = at ? (at.seasonStart >= 0 ? at.seasonStart : at.start) : -1;
    const base = start >= 0 ? here.slice(0, start) : `${location.origin}${location.pathname.replace(/\/$/, '')}/`;
    if (links.base !== base) links = { base, byEpisode: new Map() };
    for (const a of [...document.links].slice(0, 3000)) {
      if (!a.href.startsWith(base)) continue;
      const ep = WHS.parse.urlEpisode(a.href);
      if (ep?.season == null || ep.episode == null) continue;
      const key = `${ep.season}:${ep.episode}`;
      if (!links.byEpisode.has(key)) links.byEpisode.set(key, a.href);
    }
  }

  function checkMeta() {
    lastUrl = location.href;
    lastFrames = frameUrls();
    const meta = WHS.parse.readPage(document, location);
    const vid = current?.vid ?? null;
    if (meta.episode != null) {
      known = { url: lastUrl, vid, title: meta.title, season: meta.season, episode: meta.episode };
    } else if (known && vid && known.url === lastUrl && known.vid === vid && known.title === meta.title) {
      Object.assign(meta, { type: 'series', season: known.season, episode: known.episode });
    }
    collectLinks();
    const at = WHS.parse.urlEpisode(lastUrl);
    const inAddress = at && at.season === meta.season && at.episode === meta.episode;
    const link = inAddress ? null : links.byEpisode.get(`${meta.season}:${meta.episode}`) ?? null;
    const key = JSON.stringify([lastUrl, meta, link]);
    if (key === lastMeta) return;
    lastMeta = key;
    send({ t: 'meta', url: lastUrl, meta, link }).then((reply) => { if (reply) watchServers(reply.server); });
  }

  function checkMetaSoon(ms = 300) {
    cancel(metaTimer);
    metaTimer = later(ms, checkMeta);
  }

  function watchPage() {
    checkMeta();
    later(1500, checkMeta);
    later(4000, checkMeta);
    later(10000, checkMeta);
    on(window, 'popstate', () => checkMetaSoon());
    on(window, 'hashchange', () => checkMetaSoon());
    on(window, 'pageshow', (e) => {
      if (!e.persisted) return;
      lastMeta = ''; // back button: another page has replaced our details since
      checkMetaSoon(0);
    });
    if (document.head) {
      let title = document.title;
      titleWatcher = new MutationObserver(() => {
        if (document.title === title) return;
        title = document.title;
        checkMetaSoon();
      });
      titleWatcher.observe(document.head, { childList: true, subtree: true, characterData: true });
    }
    // pushState gives no event that an extension script can see
    const checkUrl = () => {
      if (!document.hidden && (location.href !== lastUrl || frameUrls() !== lastFrames)) {
        checkMetaSoon();
        for (const ms of [2000, 5000]) later(ms, checkMeta); // headings often fill in later
      }
      later(1500, checkUrl);
    };
    later(1500, checkUrl);
  }

  // ---------- messages and start ----------

  function onMessage(message, sender, sendResponse) {
    if (message?.t === 'probeNext' && isTop) {
      let reply = { siteHasNext: false, next: null };
      try {
        reply = {
          siteHasNext: WHS.next.siteHasNext(document),
          next: WHS.next.findNext(document, location, message.meta),
        };
      } catch { /* an odd page must not leave the background waiting */ }
      sendResponse(reply);
    } else if (message?.t === 'flush' && current && hasStarted(current)) {
      count(current);
      report(current, 'tick');
      sendResponse({ ok: true });
    } else if (message?.t === 'readServer' && serverWatch) {
      try { sendServer(WHS.server.selected(document), true); } catch { /* an odd page: leave it unknown */ }
    } else if (message?.t === 'hidePrompt') {
      if (current) current.resumeShown = false; // if the background offers it again, it means it
      closePrompt();
    }
  }

  function reportLeaving() {
    if (!current || !hasStarted(current) || !current.el.isConnected) return;
    count(current);
    report(current, 'hide');
  }

  api.runtime.onMessage.addListener(onMessage);
  listenTo(document);
  findShadowRoots();
  later(2000, findShadowRoots);
  later(8000, findShadowRoots);
  on(document, 'pointerdown', () => {
    findShadowRootsSoon();
    // Some sites switch episodes without touching the address or title
    if (isTop && document.querySelector('video, iframe')) checkMetaSoon(1200);
  }, { capture: true, passive: true });
  on(document, 'visibilitychange', () => { if (document.hidden) reportLeaving(); });
  on(window, 'pagehide', () => {
    reportLeaving();
    if (prompt?.kind !== 'ask') return;
    closePrompt();
    send({ t: 'askGone', doc: DOC });
    on(window, 'pageshow', () => { lastSeen = ''; lookForPlayer(); }, { once: true }); // back button
  });
  if (isTop) watchPage();
  later(500, lookForPlayer);
})();
