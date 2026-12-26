// Shared pieces for the popup and the history page.
(() => {
  'use strict';
  const WHS = (globalThis.WHS = globalThis.WHS || {});
  const api = globalThis.browser ?? globalThis.chrome;
  let nextId = 0;

  // ---- talking to the background ----

  async function send(msg) {
    let reply;
    try {
      reply = await api.runtime.sendMessage(msg);
    } catch {
      reply = null;
    }
    if (!reply) throw new Error("The extension didn't answer. Close this page and try again.");
    if (!reply.ok) throw new Error(reply.error || 'That didn\u2019t work. Try again.');
    return reply;
  }

  // Calls fn after stored data changes, but never in the middle of a click.
  function onDataChange(fn) {
    let timer = 0;
    let pressed = false;
    addEventListener('pointerdown', () => { pressed = true; }, true);
    for (const type of ['pointerup', 'pointercancel', 'blur']) {
      addEventListener(type, () => { pressed = false; }, true);
    }
    const run = () => {
      if (pressed) timer = setTimeout(run, 200);
      else { timer = 0; fn(); }
    };
    api.storage.onChanged.addListener(() => {
      if (!timer) timer = setTimeout(run, 250);
    });
  }

  // ---- building elements ----

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (name === 'class') node.className = value;
      else if (name === 'key') node.dataset.key = value;
      else if (name === 'value') node.value = value;
      else node.setAttribute(name, value === true ? '' : value);
    }
    node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
    return node;
  }

  function button(label, fn, props) {
    const node = el('button', { type: 'button', ...props }, label);
    onAct(node, 'click', fn);
    return node;
  }

  // Runs an async handler once at a time and shows any error.
  function onAct(node, event, fn, onError = showError) {
    let busy = false;
    node.addEventListener(event, async (e) => {
      if (event === 'submit') e.preventDefault();
      if (busy) return;
      busy = true;
      try {
        await fn(e);
      } catch (err) {
        onError(err.message, err);
      } finally {
        busy = false;
      }
    });
  }

  function webUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
    } catch {
      return '';
    }
  }

  // A link when the address is safe to open, otherwise plain text.
  function link(label, url, props) {
    const href = webUrl(url);
    return href
      ? el('a', { href, target: '_blank', rel: 'noopener', ...props }, label)
      : el('span', { class: props?.class }, label);
  }

  function fillSelect(select, options, value) {
    select.replaceChildren(...options.map(([v, label]) => el('option', { value: v }, label)));
    select.value = value;
  }

  function progressBar(ep) {
    const part = ep?.finished ? 1 : ep?.duration > 0 ? Math.min(1, ep.position / ep.duration) : 0;
    const fill = el('span');
    fill.style.width = `${(part * 100).toFixed(1)}%`;
    return el('div', { class: 'bar', 'aria-hidden': 'true' }, fill);
  }

  // Redraws part of the page without losing keyboard focus.
  function keepFocus(root, draw) {
    const active = document.activeElement;
    const inside = active && active !== root && root.contains(active);
    const key = inside && active.dataset.key;
    draw();
    if (!inside || document.activeElement === active) return;
    const target = root.contains(active)
      ? active
      : key && [...root.querySelectorAll('[data-key]')].find((n) => n.dataset.key === key);
    if (target) target.focus({ preventScroll: true });
  }

  // ---- words ----

  function progressText(ep) {
    if (!ep) return '';
    if (ep.finished) return 'Finished';
    if (!(ep.position > 0)) return 'Not started';
    const at = WHS.parse.fmtTime(ep.position);
    return ep.duration > 0 ? `${at} / ${WHS.parse.fmtTime(ep.duration)}` : `Stopped at ${at}`;
  }

  const serverText = (ep, settings) => (settings?.rememberServer && ep?.server) || '';

  function currentEpisode(entry) {
    const all = entry.episodes || {};
    return all[WHS.parse.epKey(entry)]
      || Object.values(all).sort((a, b) => b.updatedAt - a.updatedAt)[0]
      || null;
  }

  // Editing or hiding a title doesn't count as watching it.
  const lastWatched = (entry) => Math.max(0, ...Object.values(entry.episodes || {}).map((ep) => ep.updatedAt || 0)) || entry.updatedAt;

  const epLabel = (item) => (item.type === 'movie' ? '' : WHS.parse.fmtEp(item));

  function count(n, one, many = `${one}s`) {
    return `${Number(n).toLocaleString()} ${n === 1 ? one : many}`;
  }

  function ago(ms) {
    if (!ms) return '';
    const min = Math.floor((Date.now() - ms) / 60000);
    if (min < 1) return 'Just now';
    if (min < 60) return `${count(min, 'minute')} ago`;
    const hours = Math.floor(min / 60);
    if (hours < 24) return `${count(hours, 'hour')} ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${count(days, 'day')} ago`;
    return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // '42:10' or '1:02:03' to seconds; null when it isn't a time.
  function parseTime(text) {
    const m = /^(?:(\d{1,3}):)?(\d{1,3}):(\d{2})$/.exec(text.trim());
    if (!m) return null;
    const [h, min, s] = [Number(m[1] || 0), Number(m[2]), Number(m[3])];
    if (s > 59 || (m[1] && min > 59)) return null;
    return h * 3600 + min * 60 + s;
  }

  // ---- messages ----

  function addMessage(node, ms, onGone) {
    const box = document.getElementById('messages');
    let timer = 0;
    const remove = () => {
      clearTimeout(timer);
      const hadFocus = node.contains(document.activeElement);
      node.remove();
      if (hadFocus && onGone) onGone();
    };
    if (ms) timer = setTimeout(remove, ms);
    box.append(node);
    return remove;
  }

  function showStatus(text) {
    document.querySelectorAll('#messages .status').forEach((n) => n.remove());
    addMessage(el('div', { class: 'message status' }, el('p', {}, text)), 4000);
  }

  function showError(text) {
    document.querySelectorAll('#messages .error').forEach((n) => n.remove());
    const node = el('div', { class: 'message error', role: 'alert' }, el('p', {}, text));
    let remove;
    node.append(button('Dismiss', () => remove(), { class: 'text' }));
    remove = addMessage(node, 0);
  }

  // Deletes at once and offers Undo for 8 seconds.
  async function deleteWithUndo(entry, refresh, focusAfter) {
    const reply = await send({ t: 'deleteEntry', id: entry.id });
    await refresh();
    let remove;
    const undo = button('Undo', async () => {
      await send({ t: 'restoreEntry', entry: reply.entry || entry });
      remove();
      await refresh();
      showStatus(`Restored ${entry.title}.`);
    });
    const node = el('div', { class: 'message undo' }, el('p', {}, `Deleted ${entry.title}.`), undo);
    remove = addMessage(node, 8000, focusAfter);
    undo.focus({ preventScroll: true });
  }

  // Undo belongs to the profile the title was deleted from.
  function clearUndo() {
    document.querySelectorAll('#messages .undo').forEach((n) => n.remove());
  }

  // An inline "are you sure" step.
  function confirmBox({ text, yes, no = 'Cancel', danger, onYes, onNo }) {
    return el('div', { class: 'confirm', role: 'group', 'aria-label': 'Confirm' },
      el('p', {}, text),
      el('div', { class: 'actions' },
        button(yes, onYes, { class: danger ? 'danger-fill' : 'primary' }),
        button(no, onNo)));
  }

  // ---- forms ----

  function field(label, control, hint) {
    control.id = control.id || `f${++nextId}`;
    const note = hint && el('p', { class: 'hint', id: `${control.id}-hint` }, hint);
    if (note) control.setAttribute('aria-describedby', note.id);
    return el('div', { class: 'field' }, el('label', { for: control.id }, label), control, note);
  }

  function fail(control, text) {
    throw Object.assign(new Error(text), { control });
  }

  function readNumber(control, name, min, max) {
    if (control.validity.badInput) fail(control, `${name} must be a number.`);
    const text = control.value.trim();
    if (!text) return null;
    const n = Number(text);
    if (!Number.isInteger(n) || n < min || n > max) fail(control, `${name} must be a whole number from ${min} to ${max}.`);
    return n;
  }

  function readTime(control, name) {
    const text = control.value.trim();
    if (!text) return null;
    const sec = parseTime(text);
    if (sec === null) fail(control, `${name} should look like 42:10 or 1:02:03.`);
    return sec;
  }

  function readLink(control) {
    const text = control.value.trim();
    if (!text) return '';
    const url = webUrl(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (!url) fail(control, 'The link should be a web address, such as https://example.com/show.');
    return url;
  }

  // Form for a title's details. Options: values, time, length, link, submit, onSubmit(details), onCancel.
  function detailsForm(o) {
    const v = o.values || {};
    const text = (value, props) => el('input', { type: 'text', autocomplete: 'off', value: value ?? '', ...props });
    const number = (value) => el('input', { type: 'number', min: 0, step: 1, value: value ?? '' });

    const type = el('select');
    fillSelect(type, [['series', 'Series'], ['movie', 'Movie']], v.type || 'series');
    const title = text(v.title, { maxlength: 300 });
    const season = number(v.season);
    const episode = number(v.episode);
    const year = number(v.year);
    const time = o.time && text(v.position > 0 ? WHS.parse.fmtTime(v.position) : '');
    const length = o.length && text(v.duration > 0 ? WHS.parse.fmtTime(v.duration) : '');
    const url = o.link && text(v.url, { inputmode: 'url', maxlength: 4000 });

    const seasonField = field('Season', season);
    const episodeField = field('Episode', episode);
    const showType = () => {
      seasonField.hidden = episodeField.hidden = type.value === 'movie';
    };
    type.addEventListener('change', showType);
    showType();

    const error = el('p', { class: 'form-error', role: 'alert' });
    const form = el('form', { class: 'details', novalidate: true },
      el('div', { class: 'fields' },
        el('div', { class: 'wide' }, field('Title', title)),
        field('Type', type), field('Year (optional)', year), seasonField, episodeField,
        time && field('Stopped at', time, 'For example 42:10 or 1:02:03'),
        length && field('Total length (optional)', length),
        url && el('div', { class: 'wide' }, field('Link (optional)', url))),
      error,
      el('div', { class: 'actions' },
        el('button', { type: 'submit', class: 'primary' }, o.submit),
        button('Cancel', o.onCancel)));

    onAct(form, 'submit', async () => {
      error.textContent = '';
      form.querySelectorAll('[aria-invalid]').forEach((n) => n.removeAttribute('aria-invalid'));
      const isMovie = type.value === 'movie';
      const details = {
        type: type.value,
        title: title.value.trim() || fail(title, 'Enter a title.'),
        year: readNumber(year, 'Year', 1870, 2200),
        season: isMovie ? null : readNumber(season, 'Season', 0, 9999),
        episode: isMovie ? null : readNumber(episode, 'Episode', 0, 99999),
      };
      if (time) details.position = readTime(time, 'The time');
      if (length) {
        details.duration = readTime(length, 'The length');
        if (details.duration && details.position > details.duration) {
          fail(time, 'The time is past the end. Check the time and the length.');
        }
      }
      if (url) details.url = readLink(url);
      await o.onSubmit(details);
    }, (message, err) => {
      error.textContent = message;
      if (err.control) {
        err.control.setAttribute('aria-invalid', 'true');
        err.control.focus();
      }
    });
    return form;
  }

  WHS.ui = {
    api, send, onDataChange, el, button, onAct, webUrl, link, fillSelect, progressBar, keepFocus,
    progressText, serverText, currentEpisode, lastWatched, epLabel, count, ago, parseTime,
    showStatus, showError, deleteWithUndo, clearUndo, confirmBox, field, detailsForm,
  };
})();
