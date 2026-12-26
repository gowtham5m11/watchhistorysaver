/**
 * Gives the website the public list of feedback messages. It only reads this spreadsheet.
 *
 * Paste it into the spreadsheet linked to the form (Extensions > Apps Script), run "setup" once,
 * then Deploy > New deployment > Web app, run as "Me", access "Anyone".
 *
 * @OnlyCurrentDoc
 */

var LIMIT = 100;
// What the page sends as the type. Only problems carry a code, made by the page.
var TYPE = /^(?:(Problem) (WHS-[2-9A-HJKMNP-Z]{6})|(Idea|Other))$/;
// Same rule as in docs/feedback.js, which warns the writer
var LINK = /\b(?:https?:\/\/|www\.)\S+|[^\s@]+@[^\s@]+\.[^\s@]+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|tv|to|me|cc|sc|ws|app|dev|live|info|xyz|site|online|stream|ru|is|se|nl|de|uk|co|eu|in|us|fm|gg|watch|video|movie|zone|club|pro|biz|vip|fun|top|lol|wtf|sx|mx|ag|ac|la|li|pw|st|nz|ca|fr|es|it|pl|ch|at|be|cz|ro|si|sh|so|nu|ms|mom|bz|vc|ph|id|my|one|cam|art|link|page|world|space|website|store|shop|tech|cloud|digital|media|network|today|life|best|red|win|icu|buzz|cyou)(?![a-z0-9])(?:[/:?#]\S*)?/gi;

// Adds the maker's own columns beside the answers. Safe to run again.
function setup() {
  var sheet = answersSheet();
  var headers = headersOf(sheet);
  ['Status', 'Hide', 'My notes'].forEach(function (name) {
    if (headers.indexOf(name.toLowerCase()) >= 0) return;
    var column = sheet.getLastColumn() + 1;
    sheet.getRange(1, column).setValue(name).setFontWeight('bold');
    var cells = sheet.getRange(2, column, sheet.getMaxRows() - 1, 1);
    if (name === 'Hide') cells.insertCheckboxes();
    if (name === 'Status') {
      cells.setDataValidation(SpreadsheetApp.newDataValidation()
        .requireValueInList(['New', 'Looking into it', 'Fixed', "Won't do"], true).build());
    }
  });
}

function doGet(e) {
  var fresh = e && e.parameter && e.parameter.fresh;
  var cache = CacheService.getScriptCache();
  var text = fresh ? null : cache.get('messages'); // someone waiting for their message gets a fresh list
  if (!text) {
    var sheet = answersSheet();
    text = JSON.stringify({ messages: publicMessages(headersOf(sheet), sheet.getDataRange().getValues().slice(1)) });
    try { cache.put('messages', text, 20); } catch (err) { /* too big to keep: read it again next time */ }
  }
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.JSON);
}

function answersSheet() {
  var sheets = SpreadsheetApp.getActiveSpreadsheet().getSheets();
  var found = sheets.filter(function (s) { return s.getFormUrl(); })[0];
  if (!found) throw new Error('No form is linked to this spreadsheet.');
  return found;
}

function headersOf(sheet) {
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(function (h) {
    return String(h).trim().toLowerCase();
  });
}

// Only the code (for problems), type, date and cleaned-up text ever leave the spreadsheet.
function publicMessages(headers, rows) {
  var at = {};
  ['type', 'message', 'hide'].forEach(function (name) { at[name] = headers.indexOf(name); });
  if (at.type < 0 || at.message < 0) throw new Error('The form needs questions named Type and Message.');

  // Codes are public, so only the first row with one counts: a later copy can't replace it.
  var codes = {};
  var hiddenText = {};
  var valid = [];
  rows.forEach(function (row) {
    var type = TYPE.exec(String(row[at.type]).trim());
    var text = String(row[at.message]).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!type || !text || text.length > 1000) return;
    var code = type[2] || '';
    if (code && codes[code]) return;
    if (code) codes[code] = true;
    var key = '=' + text.toLowerCase().replace(/\s+/g, ' ');
    if (at.hide >= 0 && isTicked(row[at.hide])) { hiddenText[key] = true; return; }
    var date = new Date(row[0]);
    valid.push({ key: key, code: code, type: type[1] || type[3], date: isNaN(date.getTime()) ? '' : date.toISOString(), message: text });
  });

  // Newest first, and the same text only once.
  var seen = {};
  var out = [];
  for (var i = valid.length - 1; i >= 0 && out.length < LIMIT; i--) {
    var m = valid[i];
    if (seen[m.key] || hiddenText[m.key]) continue;
    seen[m.key] = true;
    out.push({ code: m.code, type: m.type, date: m.date, message: m.message.replace(LINK, '[link removed]') });
  }
  return out;
}

// A ticked box, or anything typed there except "no"
function isTicked(value) {
  return value === true || (value !== false && !/^(?:|no|false|0)$/i.test(String(value).trim()));
}
