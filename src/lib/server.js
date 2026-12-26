// Works out the name of the streaming server a viewer picked. Nothing here runs unless
// "Remember the server I used" is on; content.js calls it on a click or when asked once.
globalThis.WHS = globalThis.WHS || {};
(() => {
  const MAX_NAME = 40;
  const LEVELS = 5; // how far above an item its menu's heading may be
  const WORD = '(?:servers?|mirrors?|providers?|sources?|hosts?)';
  const HEADING = new RegExp(`(?:^|[^a-z])${WORD}(?:[^a-z]|$)`, 'i');
  const BARE_HEADING = new RegExp(`^(?:(?:select|choose|change|switch)\\s+)?(?:a\\s+|the\\s+)?(?:streaming\\s+|video\\s+)?${WORD}\\s*:?$`, 'i');
  const ATTRIBUTE = new RegExp(`server|(?:^|[\\s_-])${WORD}(?:[\\s_-]|$)`, 'i');
  const OTHER_MENU = /\b(?:quality|resolution|speed|audio|subtitles?|captions?|languages?|episodes?|seasons?|downloads?|share|comments?|playback)\b/i;
  const NOT_A_NAME = new RegExp(`^(?:${WORD}|(?:select|choose|change|switch|more|all|favou?rite|report|show|hide|close|back)\\b.*|\\d{3,4}p.*)$`, 'i');
  const OBVIOUS = /^(?:server|mirror)\s*[-#:.]?\s*(?:\d{1,2}|[a-z])\b.{0,20}$/i; // "Server 2" needs no heading
  const ITEM = 'button, a, li, label, [role="button"], [role="option"], [role="tab"], [role="radio"], [role="menuitem"], [role="menuitemradio"], [data-server], [data-server-id], [class*="server-item" i]';
  const MARKED = '[aria-selected="true"], [aria-checked="true"], [aria-pressed="true"], [aria-current]:not([aria-current="false"]), [data-active="true"], [data-state="active"], [data-state="checked"], [data-state="on"]';
  const MARKED_CLASS = /(?:^|[\s_-])(?:active|selected|current|playing)(?:[\s_-]|$)/i;

  const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  // '' unless the text could be a server's name. `heading` is its menu's heading, if it has one.
  function nameFrom(text, heading = '') {
    const name = tidy(text).replace(/^[\s▶►•✓✔]+|[\s▾▼⌄•✓✔]+$/g, '');
    if (!name || name.length > MAX_NAME || !/[\p{L}\d]/u.test(name)) return '';
    if (NOT_A_NAME.test(name) || OTHER_MENU.test(name)) return '';
    // One menu may say "Alpha 4K" where another says "Alpha · 4K"
    const plain = name.replace(/[\s·|,()[\]-]+(?:4k|\d{3,4}p)[)\]]?$/i, '');
    if (plain !== name) return nameFrom(plain, heading) || name;
    // A lone number under "Server:" is a server; anywhere else it is more likely an episode
    if (/^\d+$/.test(name)) return BARE_HEADING.test(tidy(heading)) && name.length < 3 ? `Server ${name}` : '';
    return name;
  }

  const isHeading = (text) => text.length <= 120 && HEADING.test(text) && !OTHER_MENU.test(text);
  const attributes = (el) => ['class', 'id', 'name', 'aria-label'].map((a) => el.getAttribute(a) || '').join(' ');

  // Text naming the menu around an element, or null when it isn't a server menu.
  function menuHeading(item) {
    let node = item;
    for (let i = 0; i < LEVELS && node.parentElement && node.parentElement.localName !== 'body'; i++) {
      const parent = node.parentElement;
      let before = node.previousElementSibling;
      for (let n = 0; before && n < 3; n++, before = before.previousElementSibling) {
        if (before.matches(ITEM) || before.querySelector(ITEM)) continue;
        const text = tidy(before.textContent);
        if (isHeading(text)) return text;
        if (text.length <= 40 && OTHER_MENU.test(text)) return null; // e.g. the Quality list beside it
      }
      if (OTHER_MENU.test(parent.getAttribute('aria-label') || '')) return null;
      const own = attributes(parent);
      if (ATTRIBUTE.test(own)) return OTHER_MENU.test(own.replace(/[_-]/g, ' ')) ? null : '-';
      node = parent;
    }
    return null;
  }

  function textOf(item) {
    const own = [];
    const nested = []; // inside a smaller button, such as a "favorite" heart
    const walker = item.ownerDocument.createTreeWalker(item, 4 /* text */);
    for (let node = walker.nextNode(); node && own.length + nested.length < 8; node = walker.nextNode()) {
      const text = tidy(node.data);
      if (text) (node.parentElement.closest(ITEM) === item ? own : nested).push(text);
    }
    const parts = own.length ? own : nested;
    const all = parts.join(' ');
    return all.length > MAX_NAME && parts.length < 8 ? parts[0] : all;
  }

  function nameOf(item) {
    // A button that opens a menu, or a wrapper around a dropdown, isn't a choice itself
    if (item.matches('[aria-haspopup]:not([aria-haspopup="false"])') || item.querySelector('select')) return '';
    const text = textOf(item);
    if (!text || text.length > MAX_NAME) return '';
    if (OBVIOUS.test(text)) return nameFrom(text);
    if (item.matches('[data-server], [data-server-id]')) return nameFrom(text, 'server');
    const heading = nameFrom(text, 'server') && menuHeading(item);
    return heading ? nameFrom(text, heading) : '';
  }

  function nameOfSelect(select) {
    const label = [...(select.labels || [])].map((l) => l.firstChild?.textContent || '').join(' ');
    const picked = tidy(select.selectedOptions?.[0]?.textContent);
    if (OBVIOUS.test(picked)) return nameFrom(picked);
    const about = `${attributes(select)} ${label}`;
    if (OTHER_MENU.test(about.replace(/[_-]/g, ' '))) return '';
    return ATTRIBUTE.test(about) || menuHeading(select) ? nameFrom(picked, 'server') : '';
  }

  // The server chosen by a click, or by a change of a dropdown.
  function fromEvent(event) {
    const target = event.composedPath?.()[0] ?? event.target;
    if (!(target instanceof Element)) return '';
    if (event.type === 'change') return target.localName === 'select' ? nameOfSelect(target) : '';
    const item = target.closest(ITEM);
    return item ? nameOf(item) : '';
  }

  // The item marked as chosen: by an attribute or class, or else the only one styled differently.
  function chosen(items) {
    if (items.length === 1) return items[0];
    const around = (el) => (el.parentElement?.localName === 'li' ? [el, el.parentElement] : [el]);
    const marked = items.filter((el) => around(el).some((x) => x.matches(MARKED) || MARKED_CLASS.test(x.getAttribute('class') || '')));
    if (marked.length) return marked.length === 1 ? marked[0] : null;
    if (items.length < 3) return null;
    const looks = new Map();
    for (const el of items) {
      const look = around(el).map((x) => `${x.getAttribute('class')}|${x.getAttribute('style')}`).join('|');
      looks.set(look, [...(looks.get(look) || []), el]);
    }
    const alone = [...looks.values()].filter((group) => group.length === 1);
    return looks.size === 2 && alone.length === 1 ? alone[0][0] : null;
  }

  // One look at the page for the server already in use, for viewers who keep the default.
  function selected(doc) {
    if (!doc.body) return '';
    const menus = new Set();
    const walker = doc.createTreeWalker(doc.body, 4 /* text */);
    for (let node = walker.nextNode(), n = 0; node && n < 10000 && menus.size < 10; node = walker.nextNode(), n++) {
      if (node.data.length > 60 || !HEADING.test(node.data) || !isHeading(tidy(node.data))) continue;
      const el = node.parentElement;
      if (!el || el.closest('script, style, noscript')) continue;
      let menu = el.parentElement;
      for (let i = 0; i < 2 && menu && menu !== doc.body && !menu.querySelector(ITEM); i++) menu = menu.parentElement;
      if (menu && menu !== doc.body) menus.add(menu);
    }
    for (const el of [...doc.querySelectorAll('[class*="server" i], [id*="server" i], [aria-label*="server" i]')].slice(0, 10)) menus.add(el);

    const names = new Set();
    for (const select of [...doc.querySelectorAll('select')].slice(0, 10)) names.add(nameOfSelect(select));
    for (const menu of menus) {
      const named = [...menu.querySelectorAll(ITEM)].slice(0, 200).filter(nameOf);
      const items = named.filter((el) => !named.some((other) => other !== el && el.contains(other)));
      const item = items.length ? chosen(items) : null;
      if (item) names.add(nameOf(item));
    }
    names.delete('');
    return names.size === 1 ? [...names][0] : ''; // two answers means we don't know
  }

  WHS.server = { nameFrom, isHeading, fromEvent, selected };
})();
