// Settings for the website, and the download count on the home page.
// Everything here is public. Never put a password or an email address in this file.
globalThis.SITE = {
  FEEDBACK_OPEN: true, // false shows "Feedback isn't open yet"
  // The Google Form that saves messages: its address ending in /formResponse, and the key of each question
  FORM_URL: 'https://docs.google.com/forms/d/e/1FAIpQLScK57YCDIKXpCb8Dws-0QIj17WV55GVsvOrCsq77q5OyfkBCg/formResponse',
  FORM_KEYS: { type: 'entry.565165744', message: 'entry.307897179', site: 'entry.830795430' },
  // The web app address of feedback/google-script.js, ending in /exec
  MESSAGES_URL: 'https://script.google.com/macros/s/AKfycbwaA5JmNatIR-WyX1ECwRoVRF9tF9Fa2TQhMaCVbIzAam5igSrU36s2khLb3j_YaLjykw/exec',
  RELEASES_URL: 'https://api.github.com/repos/gowtham5m11/watchhistorysaver/releases?per_page=100',
  DOWNLOAD: 'watch-history-saver.zip',
};

(async () => {
  const out = document.getElementById('downloads');
  if (!out || !/^https?:$/.test(location.protocol)) return; // the copy inside the extension makes no requests
  try {
    const res = await fetch(SITE.RELEASES_URL, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) return;
    let count = 0;
    for (const release of await res.json()) {
      for (const file of release.assets) if (file.name === SITE.DOWNLOAD) count += file.download_count;
    }
    if (!(count > 0)) return;
    out.textContent = count === 1 ? 'Downloaded once' : `Downloaded ${count.toLocaleString('en')} times`;
    out.hidden = false;
  } catch { /* the page is complete without it */ }
})();
