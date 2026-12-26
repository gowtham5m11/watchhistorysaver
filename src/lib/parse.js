// Works out what a page is playing. Pure except readPage, and safe to load in a service worker.
(() => {
  globalThis.WHS = globalThis.WHS || {};

  // ---------- small helpers ----------

  const ENTITIES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

  function tidy(s) {
    return String(s ?? '')
      .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, code) => {
        if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? all;
        const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
      })
      .replace(/[\u200b-\u200f\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normTitle(s) {
    const lower = tidy(s).toLowerCase();
    const norm = lower
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
      .replace(/['’‘`]/g, '')
      .replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
      .trim();
    return norm || lower; // a title made only of symbols still needs a key
  }

  const squash = (s) => normTitle(s).replace(/ /g, '');

  function parseUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
    } catch {
      return null;
    }
  }

  const isRouteHash = (hash) => /^#[/!]/.test(hash || '');

  function pageKey(url) {
    const u = parseUrl(url);
    return u ? u.host + u.pathname + u.search + (isRouteHash(u.hash) ? u.hash : '') : '';
  }

  function siteOf(url) {
    const u = parseUrl(url);
    return u ? u.hostname.replace(/^www\./, '') + (u.port ? ':' + u.port : '') : '';
  }

  function epKey(meta) {
    if (meta.type === 'movie') return 'movie';
    return meta.episode == null ? 's0e0' : `s${meta.season ?? 1}e${meta.episode}`;
  }

  function fmtTime(sec) {
    const t = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
    const two = (n) => String(n).padStart(2, '0');
    const h = Math.floor(t / 3600);
    const m = Math.floor(t / 60) % 60;
    return h ? `${h}:${two(m)}:${two(t % 60)}` : `${m}:${two(t % 60)}`;
  }

  function fmtEp(meta) {
    if (!meta || meta.type === 'movie' || meta.episode == null) return '';
    return (meta.season == null ? '' : `S${meta.season} `) + `E${meta.episode}`;
  }

  function toInt(v) {
    const m = /\d{1,4}/.exec(String(v ?? ''));
    return m ? parseInt(m[0], 10) : null;
  }

  function toYear(v) {
    const m = /(?:^|\D)((?:19|20)\d\d)(?!\d)/.exec(String(v ?? ''));
    return m ? parseInt(m[1], 10) : null;
  }

  // ---------- episode numbers in URLs ----------

  // Groups: text before, season, text between, episode.
  const SEP = '(?:%20|[-_/.+ ])';
  const URL_PAIRS = [
    new RegExp(`((?:^|[^a-z0-9])s)(\\d{1,2})(${SEP}?e(?:p|pisode)?${SEP}?)(\\d{1,4})(?!\\d)`, 'i'),
    new RegExp(`((?:^|[^a-z])season${SEP}?)(\\d{1,2})(${SEP}+(?:episode|ep|e)${SEP}?)(\\d{1,4})(?!\\d)`, 'i'),
    /((?:^|[^a-z0-9]))(\d{1,2})(x)(\d{1,3})(?![a-z0-9])/i,
    /(\/(?:tv|tv-?shows?|series|shows?)\/(?:[^/?#]*[a-z][^/?#]*\/|\d+\/){1,2})(\d{1,2})(\/)(\d{1,4})(?=[/?#]|$)/i,
  ];
  const URL_EPISODE = new RegExp(`((?:^|[^a-z])ep(?:isode)?${SEP}?)(\\d{1,4})(?!\\d)`, 'i');
  const URL_SEASON = new RegExp(`(?:^|[^a-z])season${SEP}?(\\d{1,2})(?!\\d)|[/-]s(\\d{1,2})(?=[/?#-]|$)`, 'i');
  const Q_EPISODE = /([?&](?:episode|ep|e)=)(\d{1,4})(?=[&#]|$)/i;
  const Q_SEASON = /[?&](?:season|s)=(\d{1,2})(?=[&#]|$)/i;
  // Larger numbers with no season are nearly always database ids.
  const MAX_LONE_EPISODE = 1999;

  // -> {season, episode, start, end, seasonStart, seasonEnd}: where the digits are in the string (-1 = absent)
  function urlEpisode(url) {
    const s = String(url || '');
    const origin = /^https?:\/\/[^/?#]*/i.exec(s);
    if (!origin) return null;
    const from = origin[0].length;
    const hashAt = s.indexOf('#', from);
    const full = hashAt >= 0 && !isRouteHash(s.slice(hashAt)) ? s.slice(from, hashAt) : s.slice(from);
    const queryAt = full.indexOf('?');
    const path = queryAt < 0 ? full : full.slice(0, queryAt);
    const at = (seasonDigits, seasonIndex, digits, index) => ({
      season: seasonDigits ? parseInt(seasonDigits, 10) : null,
      episode: digits ? parseInt(digits, 10) : null,
      start: digits ? from + index : -1,
      end: digits ? from + index + digits.length : -1,
      seasonStart: seasonDigits ? from + seasonIndex : -1,
      seasonEnd: seasonDigits ? from + seasonIndex + seasonDigits.length : -1,
    });

    for (const re of URL_PAIRS) {
      const m = re.exec(path);
      if (m) {
        const seasonIndex = m.index + m[1].length;
        return at(m[2], seasonIndex, m[4], seasonIndex + m[2].length + m[3].length);
      }
    }
    const inPath = URL_EPISODE.exec(path);
    const m = inPath && +inPath[2] <= MAX_LONE_EPISODE ? inPath : Q_EPISODE.exec(full);
    const season = URL_SEASON.exec(path) || Q_SEASON.exec(full);
    const seasonDigits = season ? season[1] ?? season[2] : '';
    const seasonIndex = season ? season.index + season[0].length - seasonDigits.length : 0;
    if (m && (season || +m[2] <= MAX_LONE_EPISODE)) {
      return at(seasonDigits, seasonIndex, m[2], m.index + m[1].length);
    }
    // "s=" alone is usually a search, so only the path may give a season by itself
    return URL_SEASON.test(path) ? at(seasonDigits, seasonIndex, '', 0) : null;
  }

  // ---------- episode numbers in text ----------

  const GAP = '[\\s\\-–—:.,|/·•(\\[]*';
  const TEXT_PAIRS = [
    new RegExp(`\\bs(\\d{1,2})${GAP}(?:episode|eps?|e)\\.?\\s*[-#]?\\s*(\\d{1,4})\\b`, 'i'),
    new RegExp(`\\bseason\\s*(\\d{1,2})${GAP}(?:episode|eps?|e)\\.?\\s*[-#:]?\\s*(\\d{1,4})\\b`, 'i'),
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)\\s+season${GAP}(?:episode|eps?|e)\\.?\\s*[-#:]?\\s*(\\d{1,4})\\b`, 'i'),
    /\b(\d{1,2})x(\d{2,3})\b/i,
  ];
  const TEXT_EPISODE = /\b(?:episode|ep)\.?\s*[-#:]?\s*(\d{1,4})\b/i;
  const TEXT_E = /\bE(\d{1,4})\b/;
  const TEXT_SEASON = /\bseason\s*(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/i;
  // Film titles that contain words we would otherwise read as numbering
  const NOT_EPISODE = /\bstar wars\b/i;
  const NOT_SEASON = /\bopen season\b/i;

  // -> {season, episode, start, end} where start/end cover the numbering in the text
  function textEpisode(text) {
    for (const re of TEXT_PAIRS) {
      const m = re.exec(text);
      if (m) return { season: +m[1], episode: +m[2], start: m.index, end: m.index + m[0].length };
    }
    const s = NOT_SEASON.test(text) ? null : TEXT_SEASON.exec(text);
    const e = NOT_EPISODE.test(text) ? null : TEXT_EPISODE.exec(text) || TEXT_E.exec(text);
    if (!s && !e) return null;
    const both = [s, e].filter(Boolean);
    return {
      season: s ? +(s[1] ?? s[2]) : null,
      episode: e ? +e[1] : null,
      start: Math.min(...both.map((m) => m.index)),
      end: Math.max(...both.map((m) => m.index + m[0].length)),
    };
  }

  // ---------- title cleaning ----------

  const DIVIDER = /\s+[-–—|·•»~]+\s+|\s*\|\s*|\s+::\s+/;
  const EDGE_START = /^[\s\-–—|:·•,/)\]}»~▶►]+/;
  const EDGE_END = /[\s\-–—|:·•,/([{»~]+$/;
  const trimEdges = (s) => s.replace(EDGE_START, '').replace(EDGE_END, '');

  const FILLER_WORDS = new Set(('watch watching online free hd uhd fhd 4k 480p 720p 1080p 2160p full movie movies film films ' +
    'series tv show shows episode episodes stream streaming streams english eng sub subs subbed subtitle subtitles ' +
    'dub dubbed with in for and on now best quality anime download no ads all hdrip webrip bluray').split(' '));
  const FILLER_END = new RegExp('(?:^|[\\s,]+|\\s*[(\\[])(?:' + [
    'full\\s+(?:movie|film|episodes?|series)',
    '(?:watch\\s+)?online\\s+(?:for\\s+)?(?:free|hd|streaming|now)',
    'free\\s+(?:online|streaming|stream|hd|movie|download)',
    'watch\\s+online', 'for\\s+free', 'streaming',
    '(?:in\\s+)?(?:full\\s+)?(?:u|f)?hd', '\\d{3,4}p', '4k',
    '(?:hd|web|br|dvd)-?rip', 'blu-?ray', 'web-?dl',
    '(?:with\\s+)?eng(?:lish)?\\s+(?:sub(?:bed|titles?|s)?|dub(?:bed)?)',
    'subbed', 'dubbed',
  ].join('|') + ')[)\\]]?$', 'i');
  const WEAK_END = /\s+(?:online|free|now)$/i;
  // Real titles whose own words look like filler
  const KEEP_END = /(?:sword art online|born free|set it free)$/i;
  const KEEP_START = /^watch dogs?\b/i;
  const YEAR_TAG = /\s*[([](?:[a-z ]+\s)?((?:19|20)\d\d)(?:\s*[-–—]\s*(?:(?:19|20)\d\d)?)?\s*[)\]]/i;

  const isFiller = (seg) => {
    const words = normTitle(seg).split(' ');
    return words.every((w) => FILLER_WORDS.has(w));
  };

  function siteNames(url, siteName) {
    const host = (parseUrl(url)?.hostname || '').replace(/^www\./, '');
    const labels = host.split('.');
    const names = [siteName, host, labels.length > 1 ? labels[labels.length - 2] : host];
    return new Set(names.filter(Boolean).map(squash).filter(Boolean));
  }

  // -> {name, year}. ctx: {sites:Set, slug:' words of the url '}.
  // hasEpisode: the text sat next to "S2E5", so it may be pure filler and "Watch" is not part of it.
  function clean(raw, ctx, hasEpisode) {
    let text = trimEdges(tidy(raw).replace(/^\(\d{1,2}\)\s+/, ''));
    let year = null;
    const tag = YEAR_TAG.exec(text);
    if (tag && tag.index > 0) {
      year = +tag[1];
      text = (text.slice(0, tag.index) + ' ' + text.slice(tag.index + tag[0].length)).trim();
    }

    const all = text.split(DIVIDER).map(trimEdges).filter(Boolean);
    let evidence = hasEpisode || year != null;
    let segs = all.filter((seg, i) => {
      if (i > 0 && /^(?:19|20)\d\d$/.test(seg)) {
        year = year ?? +seg;
        return false;
      }
      const junk = ctx.sites.has(squash(seg)) || (all.length > 1 && isFiller(seg)) ||
        (i > 0 && /^[\w-]+\.[a-z]{2,6}$/i.test(seg));
      if (junk) evidence = true;
      return !junk;
    });
    if (hasEpisode && segs.length === 1 && isFiller(segs[0]) && /^(?:watch|stream)|online/i.test(segs[0])) segs = [];
    if (!hasEpisode && segs.length === 1 && isFiller(segs[0]) && /^watch online\b/i.test(segs[0])) return { name: '', year };
    if (!segs.length) return { name: hasEpisode ? '' : all[0] || '', year };

    segs = segs.map((seg) => stripFiller(seg, ctx, evidence)).filter(Boolean);
    if (hasEpisode && segs.length > 1) {
      // One part may be the episode's own name; the address usually has only the show's.
      const inUrl = segs.filter((seg) => ctx.slug.includes(` ${normTitle(seg)} `));
      if (inUrl.length) segs = inUrl;
    }
    return { name: segs.join(' - '), year };
  }

  function stripFiller(seg, ctx, evidence) {
    let s = seg.replace(/^(?:you are watching|now playing|now watching)[:\s]+/i, '');
    const onSite = /^(.+)\s+(?:on|at)\s+(\S+(?:\s\S+)?)$/i.exec(s);
    if (onSite && ctx.sites.has(squash(onSite[2]))) {
      s = onSite[1];
      evidence = true;
    }
    const cutEnd = (re) => {
      while (!KEEP_END.test(s)) {
        const m = re.exec(s);
        const rest = m ? trimEdges(s.slice(0, m.index)) : '';
        if (!rest || /^(?:watch|the)$/i.test(rest)) return;
        s = rest;
        evidence = true;
      }
    };
    cutEnd(FILLER_END);
    const watch = /^watch\s+(?=\S)/i.exec(s);
    if (watch && !KEEP_START.test(s)) {
      const rest = s.slice(watch[0].length);
      const inUrl = ctx.slug.includes(` ${normTitle(rest)} `) && !ctx.slug.includes(` watch ${normTitle(rest)} `);
      if (evidence || inUrl || WEAK_END.test(rest)) {
        s = rest;
        cutEnd(WEAK_END);
      }
    }
    return trimEdges(s);
  }

  // -> {name, year, season, episode}
  function readTitle(raw, ctx, isMovie) {
    const text = tidy(raw);
    if (!text) return null;
    let ep = textEpisode(text);
    if (isMovie && ep && (ep.season == null || ep.episode == null)) ep = null;
    if (!ep) return { ...clean(text, ctx, false), season: null, episode: null };

    const before = clean(text.slice(0, ep.start), ctx, true);
    let after = text.slice(ep.end);
    const afterYear = YEAR_TAG.exec(after);
    let name = before.name;
    let year = before.year ?? (afterYear ? +afterYear[1] : null);
    if (!name) {
      // "Episode 5: The Letter - Show": what follows the colon names the episode
      const parts = after.split(DIVIDER);
      if (/^\s*:/.test(after) && parts.length > 1) {
        const rest = clean(parts.slice(1).join(' - '), ctx, true);
        name = rest.name;
      }
      after = after.replace(/^[\s\-–—|:,]*of\s+/i, '');
      if (!name) name = clean(after, ctx, true).name;
    }
    return { name, year, season: ep.season, episode: ep.episode };
  }

  // Last resort: a readable name from the address
  function slugTitle(u, ctx) {
    if (!u) return '';
    const parts = (u.pathname + (isRouteHash(u.hash) ? u.hash : '')).split('/').map((part) => {
      let p = part;
      try { p = decodeURIComponent(part); } catch { /* keep the raw text */ }
      p = p.replace(/\.(?:html?|php|aspx?)$/i, '').replace(/[-_+.]+/g, ' ').replace(/^[#!\s]+/, '').trim();
      const ep = textEpisode(p);
      return ep ? p.slice(0, ep.start).trim() : p;
    });
    const named = parts.filter((p) => /\p{L}/u.test(p) && !isFiller(p) && !/^(?:season|index|embed|player|play|video|watch|title|home)$/i.test(p));
    const best = named.sort((a, b) => b.length - a.length)[0] || '';
    return clean(best, ctx, false).name.replace(/(^|\s)\p{Ll}/gu, (c) => c.toUpperCase());
  }

  // ---------- JSON-LD ----------

  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const isType = (node, name) => list(node['@type']).some((t) => String(t).replace(/^.*[/:]/, '') === name);
  const nameOf = (v) => tidy(typeof v === 'string' ? (/^https?:/.test(v) ? '' : v) : v?.name);

  function flatten(value, out = [], depth = 0) {
    for (const node of list(value)) {
      if (!node || typeof node !== 'object' || depth > 5) continue;
      if (Array.isArray(node)) flatten(node, out, depth + 1);
      else {
        out.push(node);
        flatten(node['@graph'], out, depth + 1);
        flatten(node.mainEntity, out, depth + 1);
      }
    }
    return out;
  }

  function readJsonld(jsonld, url, fromUrl) {
    const nodes = flatten(jsonld);
    const here = parseUrl(url);
    const linkOf = (n) => {
      const raw = [n.url, n['@id'], n.mainEntityOfPage?.['@id'], n.mainEntityOfPage].find((v) => typeof v === 'string');
      try { return raw && here ? new URL(raw, url) : null; } catch { return null; }
    };
    const isHere = (n) => {
      const l = linkOf(n);
      return !!l && l.pathname.replace(/\/$/, '') === here.pathname.replace(/\/$/, '') && (!l.search || l.search === here.search);
    };
    const pick = (type, numberOf) => {
      const found = nodes.filter((n) => isType(n, type));
      return found.find(isHere) ||
        (numberOf && fromUrl?.episode != null && found.find((n) => numberOf(n) === fromUrl.episode)) ||
        (found.length === 1 ? found[0] : null);
    };

    const series = pick('TVSeries');
    const episode = pick('TVEpisode', (n) => toInt(n.episodeNumber));
    if (episode) {
      const season = list(episode.partOfSeason)[0];
      const show = list(episode.partOfSeries)[0] || list(season?.partOfSeries)[0] || series;
      const result = {
        type: 'series',
        name: nameOf(show) || nameOf(series),
        episodeName: nameOf(episode),
        year: toYear(show?.startDate || show?.datePublished || series?.startDate || series?.datePublished),
        season: toInt(season?.seasonNumber ?? (typeof season === 'object' ? /season\s*\d+/i.exec(season?.name || '')?.[0] : season)),
        episode: toInt(episode.episodeNumber),
      };
      // Single-page sites can leave the previous episode's data behind
      const stale = linkOf(episode) && !isHere(episode) && fromUrl?.episode != null && fromUrl.episode !== result.episode;
      if (stale) result.season = result.episode = null;
      return result;
    }
    const movie = pick('Movie');
    if (movie) return { type: 'movie', name: nameOf(movie), year: toYear(movie.datePublished || movie.dateCreated || movie.copyrightYear) };
    if (series) return { type: 'series', name: nameOf(series), year: toYear(series.startDate || series.datePublished), season: null, episode: null };
    return null;
  }

  // ---------- putting it together ----------

  const MOVIE_PATH = /\/(?:movies?|films?)(?:[/-]|$)/i;
  const SERIES_PATH = /\/(?:tv|tv-?shows?|series|shows?|episodes?|seasons?)(?:[/-]|$)/i;
  const USELESS = new Set(['', 'watch', 'player', 'video player', 'video', 'home', 'loading', 'untitled', 'index', 'embed']);

  function fromParts({ url = '', title = '', ogTitle = '', siteName = '', jsonld = [], activeEpisodeText = '', playerEpisodeText = '', heading = '' } = {}) {
    const u = parseUrl(url);
    let path = u ? u.pathname + (isRouteHash(u.hash) ? u.hash : '') : '';
    try { path = decodeURIComponent(path); } catch { /* malformed escapes: use as is */ }
    const ctx = { sites: siteNames(url, siteName), slug: ` ${path ? normTitle(path) : ''} ` };
    const usable = (name) => {
      const norm = normTitle(name || '');
      const joined = squash(name);
      // "StreamBox Player" says no more than "StreamBox"
      const justSite = [...ctx.sites].some((site) => site && joined.startsWith(site) && USELESS.has(joined.slice(site.length)));
      return !USELESS.has(norm) && !justSite && !(norm.includes(' ') && isFiller(norm));
    };

    let fromUrl = urlEpisode(url);
    const ld = readJsonld(jsonld, url, fromUrl);
    const moviePage = ld?.type === 'movie' || (!ld && MOVIE_PATH.test(path));
    if (fromUrl && (fromUrl.season == null || fromUrl.episode == null) && (moviePage || NOT_EPISODE.test(path.replace(/[-_]/g, ' ')))) {
      fromUrl = null;
    }
    const page = readTitle(title, ctx, moviePage);
    const og = readTitle(ogTitle, ctx, moviePage);

    const activeText = tidy(activeEpisodeText);
    const active = moviePage || !activeText ? null
      : /^\d{1,4}$/.test(activeText) ? { season: null, episode: +activeText } : textEpisode(activeText);

    // The first source with an episode wins; others may only add a season they agree on.
    const player = playerEpisodeText ? textEpisode(playerEpisodeText) : null;
    const sources = [player, ld, fromUrl, page, og, active].filter(Boolean);
    const episode = sources.find((s) => s.episode != null)?.episode ?? null;
    const season = sources.find((s) => s.season != null && (s.episode == null || s.episode === episode))?.season ?? null;

    const isSeries = episode != null || season != null || ld?.type === 'series' ||
      (!moviePage && SERIES_PATH.test(path));

    let name = '';
    if (ld?.name) {
      const t = readTitle(ld.name, ctx, !isSeries);
      name = t.name || ld.name;
    } else if (ld?.episodeName) {
      const t = readTitle(ld.episodeName, ctx, false);
      if (t.episode != null) name = t.name;
    }
    if (!usable(name)) {
      name = [page?.name, og?.name].find(usable) || '';
      const short = og?.name;
      // og:title often has just the show where the page title adds the episode's name
      if (isSeries && usable(short) && normTitle(name).startsWith(normTitle(short) + ' ')) name = short;
    }
    if (!usable(name)) {
      const h = readTitle(heading, ctx, moviePage);
      const slug = slugTitle(u, ctx);
      // A heading that names an episode may hold only the episode's own title
      name = (h?.episode == null ? [h?.name, slug] : [slug, h.name]).find(usable) || '';
    }
    if (!name) name = page?.name || og?.name || siteOf(url);

    return {
      type: isSeries ? 'series' : 'movie',
      title: name,
      year: ld?.year ?? page?.year ?? og?.year ?? null,
      season: isSeries ? season : null,
      episode: isSeries ? episode : null,
    };
  }

  // ---------- reading a live page ----------

  const ACTIVE = '[aria-current]:not([aria-current="false"]), [aria-selected="true"], .active, .current, .selected, .playing, .is-active, .now-playing';
  const EPISODE_AREA = '[class*="episode" i], [id*="episode" i], [class*="eps-" i], [class*="ep-list" i], [id*="eps-" i]';

  function activeEpisode(doc) {
    const picked = doc.querySelector('select[name*="episode" i], select[id*="episode" i]')?.selectedOptions?.[0]?.textContent;
    if (picked && /\d/.test(picked)) return tidy(picked).slice(0, 200);
    let checked = 0;
    for (const el of doc.querySelectorAll(ACTIVE)) {
      if (++checked > 200) break;
      if (!el.closest(EPISODE_AREA)) continue;
      const data = el.dataset || {};
      if (/^\d{1,4}$/.test(data.episode || '')) {
        return (/^\d{1,2}$/.test(data.season || '') ? `S${data.season} ` : '') + `E${data.episode}`;
      }
      const text = tidy(el.textContent);
      if (text.length > 200) continue; // a whole panel, not one episode
      for (const t of [text, tidy(el.getAttribute('aria-label')), tidy(el.getAttribute('title'))]) {
        if (/^\d{1,4}$/.test(t) || textEpisode(t)?.episode != null) return t;
      }
      const lead = /^(\d{1,3})(?:\s*[.:)\-–]\s*|\s+)\D/.exec(text);
      if (lead) return lead[1];
    }
    return '';
  }

  // Episode shown by the player itself: a label over the video ("S1 E2 The Pier"), or the address
  // of an embedded player. Some sites start or change episodes without touching their own address.
  const PLAYER_LABEL = /^\W*(?:s(?:eason)?\s*\d{1,2})[\s:·•.,|\-–]*(?:e(?:p(?:isode)?)?)\.?\s*\d{1,4}\b/i;

  function playerEpisode(doc) {
    const big = [...doc.querySelectorAll('video, iframe')]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width >= 200 && r.height >= 110)
      .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
    if (!big) return '';
    const { el, r } = big;
    if (el.localName === 'iframe') {
      const ep = urlEpisode(el.src);
      return ep?.season != null && ep.episode != null ? `S${ep.season} E${ep.episode}` : '';
    }
    const found = new Set();
    const walker = doc.createTreeWalker(doc.body, 4 /* text */);
    for (let node = walker.nextNode(), n = 0; node && n < 20000; node = walker.nextNode(), n++) {
      if (!/\d/.test(node.data)) continue;
      const box = node.parentElement;
      // Links and buttons name episodes to go to, not the one playing
      if (!box || box.closest('a, button, li, option, script, style, [role="option"], [class*="next" i]')) continue;
      const text = tidy(box.textContent);
      if (text.length > 160 || !PLAYER_LABEL.test(text)) continue;
      const b = box.getBoundingClientRect();
      const x = b.left + b.width / 2;
      const y = b.top + b.height / 2;
      if (!b.width || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const ep = textEpisode(text);
      if (ep?.season != null && ep.episode != null) found.add(`S${ep.season} E${ep.episode}`);
    }
    return found.size === 1 ? [...found][0] : '';
  }

  // The page's one main heading, for sites whose tab title is the same on every page
  function mainHeading(doc) {
    const found = [...doc.querySelectorAll('h1')].map((h) => tidy(h.textContent)).filter((t) => t && t.length <= 150);
    return new Set(found).size === 1 ? found[0] : '';
  }

  function readPage(doc, loc) {
    const metaTag = (name) => doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute('content') || '';
    const jsonld = [];
    for (const el of [...doc.querySelectorAll('script[type="application/ld+json"]')].slice(0, 20)) {
      if (el.textContent.length > 1e6) continue;
      try { jsonld.push(JSON.parse(el.textContent)); } catch { /* broken data is common; other sources cover it */ }
    }
    return fromParts({
      url: loc.href,
      title: doc.title,
      ogTitle: metaTag('og:title'),
      siteName: metaTag('og:site_name'),
      jsonld,
      activeEpisodeText: activeEpisode(doc),
      playerEpisodeText: playerEpisode(doc),
      heading: mainHeading(doc),
    });
  }

  WHS.parse = { normTitle, fromParts, readPage, pageKey, siteOf, epKey, fmtTime, fmtEp, urlEpisode, textEpisode };
})();
