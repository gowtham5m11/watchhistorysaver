// Run from the repo root:
//   jsc feedback/google-script.js tests/feedback.test.js
// Loads the spreadsheet script against a pretend spreadsheet.
let failures = 0;
let passes = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) passes++; else failures++;
  print(ok ? `PASS ${name}` : `FAIL ${name}\n  got:  ${JSON.stringify(got)}\n  want: ${JSON.stringify(want)}`);
}

const HEAD = ['Timestamp', 'Type', 'Message', 'Site', 'Status', 'Hide', 'My notes'];
const low = HEAD.map((h) => h.toLowerCase());
let minute = 0;
const row = (code, message, extra = {}) => [new Date(Date.UTC(2026, 11, 26, 12, minute++)), extra.type ?? `Problem ${code}`, message, extra.site ?? '', extra.status ?? '', extra.hide ?? false, extra.notes ?? ''];
const list = (rows, headers = low) => publicMessages(headers, rows);
const texts = (rows) => list(rows).map((m) => m.message);

const one = list([row('WHS-7K3Q9F', 'It forgot my place', { site: 'private.example', status: 'Fixed', notes: 'my note' })]);
eq('only four public fields', Object.keys(one[0]), ['code', 'type', 'date', 'message']);
eq('nothing private leaks', /private\.example|Fixed|my note/.test(JSON.stringify(one)), false);
eq('newest first', texts([row('WHS-AAAAAA', 'first'), row('WHS-BBBBBB', 'second')]), ['second', 'first']);
eq('hidden is left out', texts([row('WHS-AAAAAA', 'rude', { hide: true }), row('WHS-BBBBBB', 'fine')]), ['fine']);
eq('typing x also hides', texts([row('WHS-AAAAAA', 'rude', { hide: 'x' }), row('WHS-BBBBBB', 'fine', { hide: 'no' }), row('WHS-CCCCCC', 'ok', { hide: '' })]), ['ok', 'fine']);
eq('hidden text stays hidden when sent again', texts([row('WHS-AAAAAA', 'Rude  text', { hide: true }), row('WHS-BBBBBB', 'rude text')]), []);
eq('a retry appears once', texts([row('WHS-AAAAAA', 'same'), row('WHS-AAAAAA', 'same')]), ['same']);
eq('a copied code cannot replace a message', texts([row('WHS-AAAAAA', 'real'), row('WHS-AAAAAA', 'fake')]), ['real']);
eq('a copied code cannot bring back a hidden one', texts([row('WHS-AAAAAA', 'real', { hide: true }), row('WHS-AAAAAA', 'other')]), []);
eq('same text keeps the newest code', list([row('WHS-AAAAAA', 'same'), row('WHS-BBBBBB', 'same')]).map((m) => m.code), ['WHS-BBBBBB']);
eq('bad codes, types and lengths are left out', texts([row('hello', 'a'), row('WHS-AAAAA0', 'b'), row('WHS-AAAAAI', 'c'), row('', 'd', { type: 'Spam' }), row('', 'e', { type: 'Problem' }), row('', 'f', { type: 'Idea WHS-AAAAAA' }), row('WHS-BBBBBB', ''), row('WHS-CCCCCC', 'x'.repeat(1001))]), []);
eq('ideas and other messages have no code', list([row('', 'an idea', { type: 'Idea' }), row('', 'hello', { type: 'Other' }), row('', 'An  idea', { type: 'Idea' })]).map((m) => [m.code, m.type, m.message]), [['', 'Idea', 'An  idea'], ['', 'Other', 'hello']]);
eq('1,000 characters is allowed', texts([row('WHS-CCCCCC', 'x'.repeat(1000))])[0].length, 1000);
const letters = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const makeCode = (i) => 'WHS-' + [0, 1, 2, 3, 4, 5].map((p) => letters[Math.floor(i / 31 ** p) % 31]).join('');
eq('newest 100 only', (() => { const r = list(Array.from({ length: 130 }, (_, i) => row(makeCode(i), `m${i}`))); return [r.length, r[0].message, r[99].message]; })(), [100, 'm129', 'm30']);
eq('column order does not matter', publicMessages(['timestamp', 'message', 'site', 'type'], [[new Date(0), 'hi', 'secret.example', 'Idea']]), [{ code: '', type: 'Idea', date: '1970-01-01T00:00:00.000Z', message: 'hi' }]);
let threw = '';
try { list([], ['timestamp', 'name']); } catch (e) { threw = e.message; }
eq('missing questions are explained', threw, 'The form needs questions named Type and Message.');

const clean = (text) => texts([row('WHS-AAAAAA', text)])[0];
for (const [text, want] of [
  ['see https://a.example/x?y=1 now', 'see [link removed] now'],
  ['on www.shows.example today', 'on [link removed] today'],
  ['broken on ShowBox.TV and lantern-shows.to/watch/1', 'broken on [link removed] and [link removed]'],
  ['mail me at jo.b@mail.example please', 'mail me at [link removed] please'],
  ['It stopped at 42:10. Then 1.0.2 fixed S2.E5', 'It stopped at 42:10. Then 1.0.2 fixed S2.E5'],
  ['Edit manifest.json, e.g. the name', 'Edit manifest.json, e.g. the name'],
  ['<b>bold</b> & "quotes"', '<b>bold</b> & "quotes"'],
  ['a\r\n\r\n\r\n\r\nb', 'a\n\nb'],
]) eq(`cleaning: ${JSON.stringify(text)}`, clean(text), want);
eq('the page uses the same link rule', String(LINK).replace(/\/gi$/, ''), /const LINK = (.*)\/i;/.exec(readFile('docs/feedback.js'))[1]);

// The whole web app, with a pretend Google
let rows = [HEAD.slice(0, 4), ['', '', '', '']];
let reads = 0;
const made = [];
const sheet = {
  getFormUrl: () => 'x', getLastColumn: () => rows[0].length, getMaxRows: () => 1000,
  getDataRange: () => ({ getValues: () => { reads++; return rows; } }),
  getRange: (r, c) => ({
    getValues: () => [rows[0]],
    setValue(v) { rows[0][c - 1] = v; return this; },
    setFontWeight() { return this; },
    insertCheckboxes() { made.push(`boxes ${c}`); },
    setDataValidation() { made.push(`choices ${c}`); },
  }),
};
const rule = { requireValueInList: () => rule, build: () => rule };
const kept = {};
globalThis.SpreadsheetApp = { getActiveSpreadsheet: () => ({ getSheets: () => [{ getFormUrl: () => null }, sheet] }), newDataValidation: () => rule };
globalThis.CacheService = { getScriptCache: () => ({ get: (k) => kept[k] ?? null, put: (k, v) => { kept[k] = v; } }) };
globalThis.ContentService = { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType(m) { this.type = m; return this; } }) };
setup();
setup();
eq('setup adds the three columns once', [rows[0], made], [HEAD, ['choices 5', 'boxes 6']]);
rows = [HEAD, row('WHS-AAAAAA', 'hello')];
eq('answers with JSON', [doGet({}).type, JSON.parse(doGet({}).text).messages.length], ['json', 1]);
eq('and keeps it briefly', reads, 1);
rows.push(row('WHS-BBBBBB', 'new'));
eq('someone waiting gets a fresh list', JSON.parse(doGet({ parameter: { fresh: '1' } }).text).messages.length, 2);
eq('which others then see', JSON.parse(doGet().text).messages.length, 2);
print(`${passes} passed, ${failures} failed`);
