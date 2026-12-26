// The feedback page. A message waits here for a minute, then goes to a Google Form.
// feedback/google-script.js gives back the public list.
(() => {
  const HOLD_MS = 60e3;
  const CONFIRM_MS = 30e3; // how long to look for a sent message in the public list
  const MAX = 1000;
  const MIN_WRITING_MS = 3000; // quicker than this is a bot
  const PAGE = 20;
  const STORE = 'feedback';
  const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0 O 1 I L
  // Same rule as in feedback/google-script.js, which does the removing
  const LINK = /\b(?:https?:\/\/|www\.)\S+|[^\s@]+@[^\s@]+\.[^\s@]+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|tv|to|me|cc|sc|ws|app|dev|live|info|xyz|site|online|stream|ru|is|se|nl|de|uk|co|eu|in|us|fm|gg|watch|video|movie|zone|club|pro|biz|vip|fun|top|lol|wtf|sx|mx|ag|ac|la|li|pw|st|nz|ca|fr|es|it|pl|ch|at|be|cz|ro|si|sh|so|nu|ms|mom|bz|vc|ph|id|my|one|cam|art|link|page|world|space|website|store|shop|tech|cloud|digital|media|network|today|life|best|red|win|icu|buzz|cyou)(?![a-z0-9])(?:[/:?#]\S*)?/i;

  const $ = (id) => document.getElementById(id);
  const form = $('form');
  const typeOf = () => form.elements.type.value;
  // Only problems get a code, because only they need following up
  const codeOf = (m) => (m.type === 'Problem' ? m.code : '');
  let phase = 'write'; // write | held | edit | deleted | sending | published | unsure
  let msg = null; // { code, type, message, site, endsAt, sent }
  let startedAt = 0; // first key pressed
  let trusted = false; // text put back after a delete needs no waiting time
  let timer = 0;
  let spoken = 0;
  let attempt = 0;

  // ---------- small helpers ----------

  const say = (text) => { $('live').textContent = ''; setTimeout(() => { $('live').textContent = text; }, 50); };
  const tidy = (text) => text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

  function save() {
    try {
      if (msg) localStorage.setItem(STORE, JSON.stringify(msg));
      else localStorage.removeItem(STORE);
    } catch { /* storage is off: the message lives only in this tab */ }
  }
  function load() {
    try {
      const m = JSON.parse(localStorage.getItem(STORE));
      return m && typeof m.code === 'string' && typeof m.message === 'string' && Number.isFinite(m.endsAt) ? m : null;
    } catch { return null; }
  }

  function newCode() {
    let code = '';
    while (code.length < 6) {
      const [n] = crypto.getRandomValues(new Uint8Array(1));
      if (n < 248) code += LETTERS[n % 31]; // 248 = 31 * 8, so every letter is equally likely
    }
    return `WHS-${code}`;
  }

  function button(text, onClick, quiet) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = quiet ? 'button quiet' : 'button';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  // ---------- what the panel shows ----------

  // auto: the change came from the clock, so focus moves only if it was already in the panel
  function show(next, { heading = '', text = '', buttons = [], preview = false, fields = false, focus, auto = false } = {}) {
    const inside = $('panel').contains(document.activeElement);
    phase = next;
    $('state').textContent = heading;
    $('state').hidden = !heading;
    $('state-text').textContent = text;
    $('state-text').hidden = !text;
    $('preview').hidden = !preview;
    if (preview) {
      $('preview-text').textContent = msg.message;
      $('preview-type').textContent = msg.type;
      $('preview-code').textContent = codeOf(msg);
      $('preview-code').hidden = !codeOf(msg);
    }
    $('private-site').hidden = !(preview && msg.site);
    $('private-site').textContent = preview && msg.site ? `Site or page, seen only by the maker: ${msg.site}` : '';
    form.hidden = !fields;
    $('send-part').hidden = next !== 'write';
    $('timeline').hidden = !['held', 'edit', 'sending'].includes(next);
    $('actions').replaceChildren(...buttons);
    $('actions').hidden = !buttons.length;
    if (auto && !inside) say(heading);
    else if (focus) focus.focus();
    else if (heading) $('state').focus();
  }

  function fill(from) {
    form.elements.type.value = from.type;
    $('message').value = from.message;
    $('site').value = from.site;
    count();
  }

  function write(focus) {
    clearInterval(timer);
    show('write', { fields: true, focus });
  }

  function writeAnother() {
    msg = null;
    save();
    form.reset();
    trusted = false;
    startedAt = 0;
    setError('');
    count();
    write($('message'));
  }

  function hold(focus) {
    let text = 'After that it can’t be changed. If you close this page, it’s sent straight away.';
    if (LINK.test(msg.message)) text += ' Web and email addresses will show as [link removed].';
    const edit = button('Edit', startEdit);
    show('held', {
      heading: 'Paused for a minute before it’s public', text, preview: true,
      buttons: [edit, button('Delete', remove, true)],
      focus: focus === 'edit' ? edit : undefined,
    });
  }

  function startEdit() {
    fill(msg);
    setError('');
    show('edit', {
      heading: 'Edit your message', fields: true, focus: $('message'),
      text: 'Changes save as you type. At 0:00 it’s sent as it stands. Need longer? Choose Delete, then Put my text back.',
      buttons: [button('Done', () => { if (check()) hold('edit'); }), button('Delete', remove, true)],
    });
    $('message').setSelectionRange(msg.message.length, msg.message.length);
  }

  function remove() {
    clearInterval(timer);
    const kept = msg;
    msg = null;
    save();
    show('deleted', {
      heading: 'Deleted', text: 'Nothing was sent.',
      buttons: [button('Put my text back', () => {
        fill(kept);
        trusted = true;
        setError('');
        write($('message'));
      }), button('Write another message', writeAnother, true)],
    });
  }

  // ---------- checking what was written ----------

  function setError(text) {
    $('message-error').textContent = text;
    if (text) $('message').setAttribute('aria-invalid', 'true');
    else $('message').removeAttribute('aria-invalid');
  }

  function count() {
    const n = tidy($('message').value).length;
    $('count').textContent = `${n.toLocaleString('en')} of ${MAX.toLocaleString('en')}`;
    return n;
  }

  function problem(text) {
    const n = tidy(text).length;
    if (!n) return 'Write a message first.';
    if (n > MAX) return `Your message is ${n - MAX} ${n - MAX === 1 ? 'character' : 'characters'} too long.`;
    return '';
  }

  function check() {
    const error = problem($('message').value);
    setError(error);
    if (error) $('message').focus();
    return !error;
  }

  // ---------- the minute ----------

  function startClock() {
    clearInterval(timer);
    spoken = msg.endsAt - Date.now() > 31e3 ? 31 : 11;
    timer = setInterval(tick, 250);
    tick();
  }

  // Works from the saved end time, because phones slow down timers in the background.
  function tick() {
    if (phase !== 'held' && phase !== 'edit') return clearInterval(timer);
    const left = Math.max(0, msg.endsAt - Date.now());
    const seconds = Math.ceil(left / 1000);
    $('fill').style.setProperty('--done', 1 - left / HOLD_MS);
    $('left').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} left`;
    for (const mark of [30, 10]) {
      if (seconds <= mark && spoken > mark) {
        spoken = mark;
        if (seconds > mark - 3) say(`${mark} seconds left`);
      }
    }
    if (left <= 0) finish();
  }

  function finish(late) {
    clearInterval(timer);
    const error = problem(msg.message);
    if (error) {
      const kept = msg;
      msg = null;
      save();
      fill(kept);
      trusted = true;
      show('write', {
        heading: 'Nothing was sent', text: tidy(kept.message) ? 'Your message was too long.' : 'Your message was empty.',
        fields: true, auto: true,
      });
      return;
    }
    publish({ late, auto: true });
  }

  // ---------- sending ----------

  // The code travels with the type ("Problem WHS-7K3Q9F"), so the form needs no question for it
  const answers = () => {
    const keys = SITE.FORM_KEYS;
    return new URLSearchParams({
      [keys.type]: `${msg.type} ${codeOf(msg)}`.trim(), [keys.message]: tidy(msg.message), [keys.site]: msg.site.trim(),
    });
  };

  async function readList(fresh) {
    const url = SITE.MESSAGES_URL + (fresh ? '?fresh=1' : '');
    const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20e3) });
    const data = await res.json();
    if (!Array.isArray(data.messages)) throw new Error('Unexpected answer');
    return data.messages;
  }

  // As it will look in public, to recognise a message that has no code
  const publicText = (text) => tidy(text).replace(new RegExp(LINK.source, 'gi'), '[link removed]');

  // Google never says whether a form answer was saved, so look for the message in the public list.
  // The script shows the same code or text only once, so sending twice is harmless.
  async function publish({ late = false, auto = false, already = false } = {}) {
    const mine = ++attempt;
    msg.message = tidy(msg.message);
    const code = codeOf(msg);
    const text = publicText(msg.message);
    const isMine = (m) => (code ? m.code === code : !m.code && m.message.toLowerCase() === text.toLowerCase());
    msg.sent = true;
    save();
    $('fill').style.setProperty('--done', 1);
    $('left').textContent = '';
    show('sending', {
      heading: late ? 'Sending your earlier message' : 'Publishing…', preview: true, auto,
      text: late ? 'The page closed before it was confirmed.' : 'This usually takes a few seconds.',
    });
    const until = Date.now() + CONFIRM_MS;
    if (!already) {
      try {
        await fetch(SITE.FORM_URL, { method: 'POST', mode: 'no-cors', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true, body: answers(), signal: AbortSignal.timeout(20e3) });
      } catch { /* the list below decides */ }
    }
    do {
      let messages = null;
      try { messages = await readList(true); } catch { /* try again */ }
      if (mine !== attempt) return;
      const found = messages?.find(isMine);
      if (found) return published(messages, found);
      await sleep(3000);
      if (mine !== attempt) return;
    } while (Date.now() < until);
    unsure();
  }

  function published(messages, found) {
    msg = null;
    save();
    showList(messages, found);
    show('published', {
      heading: 'Published', auto: true,
      text: `Your message is now in the public list below.${found.code ? ` Its code is ${found.code}, which helps the maker follow it up. You don’t need to write it down.` : ''}`,
      buttons: [button('Write another message', writeAnother, true)],
    });
  }

  function unsure() {
    const copy = button('Copy my text', async () => {
      try {
        await navigator.clipboard.writeText(msg.message);
        copy.textContent = 'Copied';
        say('Copied');
      } catch { copy.textContent = 'Select the text above to copy it'; }
    }, true);
    show('unsure', {
      heading: 'We couldn’t confirm it was saved', preview: true, auto: true,
      text: `${navigator.onLine ? '' : 'You seem to be offline. '}It may still appear in a few minutes. Trying again won’t post it twice.`,
      buttons: [button('Try again', () => publish()), copy, button('Write another message', writeAnother, true)],
    });
  }

  // ---------- the public list ----------

  let all = [];
  let shown = 0;
  const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  function entry(m, isNew) {
    const li = document.createElement('li');
    if (isNew) li.className = 'new';
    li.tabIndex = -1;
    const text = document.createElement('p');
    text.className = 'entry-text';
    text.dir = 'auto';
    text.textContent = m.message;
    const meta = document.createElement('p');
    meta.className = 'entry-meta';
    const type = document.createElement('span');
    type.textContent = m.type;
    const when = document.createElement('time');
    const date = new Date(m.date);
    if (!Number.isNaN(date.getTime())) {
      when.dateTime = date.toISOString();
      when.textContent = DATE.format(date);
    }
    meta.append(type, when);
    if (m.code) {
      const code = document.createElement('code');
      code.textContent = m.code;
      meta.append(code);
    }
    li.append(text, meta);
    return li;
  }

  function more(newest, focus) {
    const next = all.slice(shown, shown + PAGE).map((m) => entry(m, m === newest));
    $('entries').append(...next);
    shown += next.length;
    $('list-actions').replaceChildren(...(shown < all.length ? [button('Show more messages', () => more(null, true), true)] : []));
    if (focus) next[0]?.focus();
  }

  function showList(messages, newest) {
    all = messages;
    shown = 0;
    $('entries').replaceChildren();
    $('list-state').textContent = all.length ? '' : 'No messages yet.';
    $('list-state').hidden = all.length > 0;
    more(newest);
  }

  async function refresh() {
    $('list-state').hidden = false;
    $('list-state').textContent = 'Loading messages…';
    $('list-actions').replaceChildren();
    try {
      const messages = await readList();
      if (!shown) showList(messages); // a message published meanwhile brought a newer list
    } catch {
      if (shown) return;
      $('list-state').textContent = 'The messages couldn’t load. You can still send one.';
      $('list-actions').replaceChildren(button('Try again', refresh, true));
    }
  }

  // ---------- start ----------

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (phase === 'edit') { if (check()) hold('edit'); return; }
    if (phase !== 'write' || !check()) return;
    if ($('leave-empty').value) return setError('Something went wrong. Reload the page and try again.');
    if (!trusted && Date.now() - startedAt < MIN_WRITING_MS) return setError('Please wait a few seconds, then send again.');
    msg = { code: newCode(), type: typeOf(), message: tidy($('message').value), site: $('site').value.trim(), endsAt: Date.now() + HOLD_MS, sent: false };
    save();
    hold();
    startClock();
  });

  form.addEventListener('input', () => {
    startedAt ||= Date.now();
    const n = count();
    if ($('message-error').textContent && !problem($('message').value)) setError('');
    if (n > MAX) setError(problem($('message').value));
    if (phase !== 'edit') return;
    Object.assign(msg, { type: typeOf(), message: $('message').value, site: $('site').value });
    save();
  });

  // Closing the page sends the message at once. Only switching apps doesn't fire this.
  addEventListener('pagehide', () => {
    if ((phase !== 'held' && phase !== 'edit') || problem(msg.message)) return;
    if (navigator.sendBeacon(SITE.FORM_URL, answers())) {
      msg.sent = true;
      save();
    }
  });
  addEventListener('pageshow', (e) => { if (e.persisted) resume(); });

  function resume() {
    clearInterval(timer);
    attempt++;
    msg = load();
    if (!msg) return phase === 'write' ? undefined : writeAnother();
    if (msg.sent) return publish({ late: true, already: true });
    if (msg.endsAt <= Date.now()) return finish(true);
    msg.endsAt = Math.min(msg.endsAt, Date.now() + HOLD_MS); // in case the computer's clock changed
    hold();
    $('state').textContent = 'Your message is still paused';
    startClock();
  }

  count();
  const k = SITE.FORM_KEYS;
  if (!SITE.FEEDBACK_OPEN || !SITE.FORM_URL || !SITE.MESSAGES_URL || !(k.type && k.message && k.site)) {
    $('state').textContent = 'Feedback isn’t open yet';
    $('state-text').textContent = 'Please check back soon.';
    $('state').hidden = $('state-text').hidden = false;
    return;
  }
  form.hidden = false;
  $('public').hidden = false;
  refresh();
  if (load()) resume();
})();
