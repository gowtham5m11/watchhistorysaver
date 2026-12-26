// Detects the site's own next-episode feature, and finds a link to the next episode.
(() => {
  globalThis.WHS = globalThis.WHS || {};
  const P = WHS.parse;

  const clip = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // ---------- does the site offer it already? ----------

  const CANDIDATES = [
    'a', 'button', '[role="button"]', '[rel~="next"]',
    '[class*="next" i]', '[id*="next" i]', '[aria-label*="next" i]', '[title*="next" i]',
    '[class*="autoplay" i]', '[class*="countdown" i]', '[id*="countdown" i]',
  ].join(',');

  const SAYS_NEXT = new RegExp([
    '\\bnext\\s+(?:ep|eps|episode|video)\\b', '\\b(?:up|play|playing|auto)\\s*-?\\s*next\\b', '\\bnext\\s+up\\b',
    '\\bnext\\s+in\\s+\\d', '\\b(?:playing|plays|starts|starting|continues|continuing)\\s+in\\s+\\d',
  ].join('|'), 'i');
  // "Next episode airs in 3 days" is news, not a control
  const SCHEDULE = /\b(?:airs?|airing|air date|released?|releasing|release date|coming|schedule|expected|estimated|\d+\s*(?:d|days?|weeks?|months?))\b/i;
  const NEXT_CLASS = /(?:^|[-_\s])(?:up-?_?next|next-?_?(?:ep|eps|episodes?|video|up)|(?:ep|episode)-?_?next|auto-?_?play-?_?(?:next|countdown)|auto-?_?next|next-?_?countdown|ytp-next-button|vjs-next[\w-]*|plyr__next|jw-icon-next)(?=$|[-_\s])/i;
  const GENERIC = /carousel|slider|slide|swiper|slick|splide|owl-|glide|flickity|paginat|pager|page-numbers|page-nav|comment|calendar|datepicker|gallery|lightbox/i;
  const PLAYER_AREA = '[class*="player" i], [id*="player" i], [class*="episode" i], [id*="episode" i], video';

  const names = (el) => `${el.getAttribute('class') || ''} ${el.id || ''}`.replace(/([a-z])([A-Z])/g, '$1-$2');

  function isGeneric(el) {
    for (let n = el, i = 0; n && n.localName !== 'body' && i < 5; n = n.parentElement, i++) {
      if (GENERIC.test(names(n))) return true;
    }
    return false;
  }

  // Opacity is ignored on purpose: players fade their controls out, but the button is still there.
  function isShown(el) {
    if (el.closest('[aria-hidden="true"], [inert]')) return false;
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom + (el.ownerDocument.defaultView?.scrollY || 0) > 0;
  }

  const isDisabled = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true' || /(?:^|[\s_-])disabled(?:$|\s)/i.test(names(el));

  function offersNext(el) {
    if (el.localName.startsWith('whs-') || isDisabled(el)) return false;
    const text = clip(el.textContent);
    const labels = [text.length <= 120 ? text : '', clip(el.getAttribute('aria-label')), clip(el.getAttribute('title'))].filter(Boolean);
    if ([text.slice(0, 300), ...labels].some((l) => SCHEDULE.test(l))) return false;
    if (labels.some((l) => SAYS_NEXT.test(l))) return !isGeneric(el);
    if (NEXT_CLASS.test(names(el))) return !isGeneric(el);

    const bare = labels.some((l) => /^[\s»›>→⏭]*next[\s»›>→⏭]*$/i.test(l));
    const relNext = /(?:^|\s)next(?:\s|$)/i.test(el.getAttribute('rel') || '');
    if ((!bare && !relNext) || isGeneric(el)) return false;
    const href = el.href || '';
    if (/[?&/](?:page|paged|p)[=/]\d/i.test(href) || labels.some((l) => /\b(?:page|posts?|results)\b/i.test(l))) return false;
    return relNext || P.urlEpisode(href)?.episode != null || !!el.closest(PLAYER_AREA);
  }

  function siteHasNext(doc) {
    const roots = [doc];
    let seen = 0;
    for (let i = 0; i < roots.length; i++) {
      for (const el of roots[i].querySelectorAll(CANDIDATES)) {
        if (offersNext(el) && isShown(el)) return true;
      }
      for (const el of roots[i].querySelectorAll('*')) {
        if (++seen > 20000) break;
        if (el.shadowRoot) roots.push(el.shadowRoot);
      }
    }
    return false;
  }

  // ---------- where is the next episode? ----------

  const AREA = '[class*="episode" i], [id*="episode" i], [class*="eps-" i], [id*="eps-" i], [class*="ep-list" i]';

  function numbersFromText(el, inArea) {
    const { season, episode } = el.dataset || {};
    if (/^\d{1,4}$/.test(episode || '')) return { season: /^\d{1,2}$/.test(season || '') ? +season : null, episode: +episode, lead: '' };
    const text = clip(el.textContent).slice(0, 200) || clip(el.getAttribute('aria-label') || el.getAttribute('title'));
    const found = P.textEpisode(text);
    if (found?.episode != null) return { ...found, lead: text.slice(0, found.start) };
    const bare = inArea && /^(\d{1,4})(?:$|\s*[.:)\-–]\s|\s+\D)/.exec(text);
    return bare ? { season: null, episode: +bare[1], lead: '' } : null;
  }

  // The address with season and episode blanked, to recognise other episodes of the same show.
  // Other numbers stay, since they may be the show's id.
  const shape = (url) => {
    const e = P.urlEpisode(url);
    if (e?.episode == null) return null;
    const cuts = [[e.start, e.end], [e.seasonStart, e.seasonEnd]].filter(([s]) => s >= 0).sort((a, b) => b[0] - a[0]);
    return cuts.reduce((s, [from, to]) => s.slice(0, from) + '*' + s.slice(to), url.replace(/#(?![/!]).*$/, ''));
  };

  function listEpisodes(doc, loc, meta) {
    const site = P.siteOf(loc.href);
    const title = P.normTitle(meta.title);
    const words = (s) => ` ${P.normTitle(s)} `;
    const pathWords = (url) => {
      try { return words(decodeURIComponent(new URL(url).pathname)); } catch { return ' '; }
    };
    const titleInUrl = pathWords(loc.href).includes(` ${title} `);
    const myShape = shape(loc.href);
    const items = [];

    let count = 0;
    for (const el of doc.querySelectorAll('a[href], link[rel~="next"][href]')) {
      if (++count > 4000) break;
      const url = el.href;
      if (!/^https?:/i.test(url) || P.siteOf(url) !== site) continue;
      const inArea = !!el.closest(AREA);
      const fromUrl = P.urlEpisode(url);
      const fromText = numbersFromText(el, inArea);
      const nums = fromUrl?.episode != null ? fromUrl : fromText;
      if (!nums) continue;

      const lead = fromText ? P.normTitle(fromText.lead || '') : '';
      const inUrl = pathWords(url).includes(` ${title} `);
      const sameShape = myShape != null && shape(url) === myShape;
      const otherLead = lead && !/^(?:watch|play|next|previous|prev|now playing|season \d+)$/.test(lead) && !words(lead).includes(` ${title} `);
      const otherUrl = titleInUrl && !inUrl;
      if (!sameShape && (otherLead || otherUrl)) continue;
      if (!sameShape && !inUrl && !inArea) continue;
      items.push({ el, url, season: nums.season ?? fromText?.season ?? fromUrl?.season ?? null, episode: nums.episode });
    }
    // Episodes shown as buttons still tell us where the season ends
    count = 0;
    for (const el of doc.querySelectorAll('li, button, option, [data-episode]')) {
      if (++count > 4000) break;
      if (el.querySelector('a[href]') || !el.closest(AREA)) continue;
      const nums = numbersFromText(el, true);
      if (nums && !nums.lead) items.push({ el, url: null, season: nums.season, episode: nums.episode });
    }
    return items;
  }

  function pickLink(found, items, loc) {
    const urls = new Set(found.map((i) => i.url));
    if (urls.size <= 1) return found[0] || null;
    // Several lists on the page: trust only the one that also holds the current episode
    const here = P.pageKey(loc.href);
    const current = items.filter((i) => i.url && P.pageKey(i.url) === here);
    return found.find((i) => {
      const area = i.el.closest(AREA);
      return area && current.some((c) => area.contains(c.el));
    }) || null;
  }

  // Words allowed after the number; anything else is an episode name or id we can't predict
  const SAFE_REST = /^(?:[-_.](?:watch|online|free|hd|english|eng|sub|subbed|dub|dubbed|html?|php|aspx?))*(?=\/|&|\?|#|$)/i;

  function guessNext(loc, meta) {
    const url = loc.href.replace(/#(?![/!]).*$/, '');
    const e = P.urlEpisode(url);
    if (!e || e.episode !== meta.episode) return null;
    if (e.season != null && e.season !== (meta.season ?? e.season)) return null;
    const rest = url.slice(e.end);
    if (!SAFE_REST.test(rest) || /\d{4,}/.test(rest.split(/[?#&]/)[0])) return null;
    const digits = url.slice(e.start, e.end);
    return url.slice(0, e.start) + String(e.episode + 1).padStart(digits.length, '0') + rest;
  }

  function findNext(doc, loc, meta) {
    if (!meta || meta.type !== 'series' || meta.episode == null) return null;
    const { season } = meta;
    const wanted = meta.episode + 1;
    const items = listEpisodes(doc, loc, meta);
    const sameSeason = (i) => i.season != null && i.season === (season ?? 1);
    const maybeSeason = (i) => i.season == null || sameSeason(i);

    const links = items.filter((i) => i.url && i.episode === wanted);
    const link = pickLink(links.filter(sameSeason), items, loc) || pickLink(links.filter((i) => i.season == null), items, loc);
    if (link) return { season: season ?? link.season, episode: wanted, url: link.url };

    const known = items.filter(maybeSeason).map((i) => i.episode);
    if (!known.includes(wanted)) {
      const nextSeason = (season ?? 1) + 1;
      const first = pickLink(items.filter((i) => i.url && i.season === nextSeason && i.episode === 1), items, loc);
      if (first) return { season: nextSeason, episode: 1, url: first.url };
      // The page lists earlier episodes and nothing after this one: it is the last
      if (known.some((n) => n < meta.episode) && !known.some((n) => n > meta.episode)) return null;
    }
    const url = guessNext(loc, meta);
    return url ? { season, episode: wanted, url } : null;
  }

  WHS.next = { siteHasNext, findNext };
})();
