// Runs in tests/parse.html, or from the repo root:
// /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc src/lib/parse.js tests/parse.cases.js
(() => {
  if (typeof URL === 'undefined') {
    // The jsc shell has no URL. Just enough for these tests.
    globalThis.URL = class {
      constructor(url, base) {
        let full = String(url);
        if (!/^[a-z]+:/i.test(full)) {
          if (!base) throw new TypeError('Invalid URL');
          full = new URL(base).origin + (full[0] === '/' ? '' : '/') + full;
        }
        const m = /^([a-z]+:)\/\/([^/?#:]+)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(full);
        if (!m) throw new TypeError('Invalid URL');
        this.protocol = m[1].toLowerCase();
        this.hostname = m[2].toLowerCase();
        this.port = m[3] || '';
        this.host = this.hostname + (this.port ? ':' + this.port : '');
        this.origin = this.protocol + '//' + this.host;
        this.pathname = m[4] || '/';
        this.search = m[5] || '';
        this.hash = m[6] || '';
        this.href = this.origin + this.pathname + this.search + this.hash;
      }
    };
  }

  const P = WHS.parse;
  const S = 'https://www.streambox.example';
  const series = (title, season, episode, year = null) => ({ type: 'series', title, year, season, episode });
  const movie = (title, year = null) => ({ type: 'movie', title, year, season: null, episode: null });
  const page = (path, title, extra = {}) => ({ url: S + path, title, ...extra });
  const episodeLd = {
    '@type': 'TVEpisode', name: 'The Letter', episodeNumber: '5', datePublished: '2022-03-01',
    partOfSeason: { '@type': 'TVSeason', seasonNumber: 2 },
    partOfSeries: { '@type': 'TVSeries', name: 'Harbor Lights', startDate: '2021-01-04' },
  };

  // [description, parts, expected Meta]
  const cases = [
    ['tab title is only the site and "player"', page('/watch/tv/94605?season=1&episode=1', 'StreamBox Player', { heading: 'Harbor Lights' }), series('Harbor Lights', 1, 1)],
    ['same for a movie', page('/watch/movie/12', 'StreamBox Player', { heading: 'Paper Moons' }), movie('Paper Moons')],
    ['a good tab title beats the heading', page('/watch/tv/1?season=1&episode=2', 'Harbor Lights', { heading: 'Something Else' }), series('Harbor Lights', 1, 2)],
    ['heading with only an episode name loses to the address', page('/tv/harbor-lights/season-1/episode-2', 'StreamBox', { heading: 'Episode 2: The Pier' }), series('Harbor Lights', 1, 2)],
    // JSON-LD
    ['JSON-LD episode', page('/w/991', 'The Letter', { jsonld: [episodeLd] }), series('Harbor Lights', 2, 5, 2021)],
    ['JSON-LD in @graph', page('/w/991', 'x', { jsonld: [{ '@graph': [{ '@type': 'WebPage' }, episodeLd] }] }), series('Harbor Lights', 2, 5, 2021)],
    ['JSON-LD nested arrays', page('/w/991', 'x', { jsonld: [[episodeLd]] }), series('Harbor Lights', 2, 5, 2021)],
    ['JSON-LD series under the season', page('/w/1', 'x', { jsonld: [{ '@type': 'TVEpisode', episodeNumber: 3, partOfSeason: { seasonNumber: 1, partOfSeries: { name: 'Quiet Orbit' } } }] }), series('Quiet Orbit', 1, 3)],
    ['JSON-LD movie', page('/w/7', 'Watch it', { jsonld: [{ '@type': 'Movie', name: 'Paper Moons', datePublished: '2019-05-02' }] }), movie('Paper Moons', 2019)],
    ['JSON-LD type array', page('/w/7', 'x', { jsonld: [{ '@type': ['Movie', 'Product'], name: '1917', datePublished: '2019' }] }), movie('1917', 2019)],
    ['JSON-LD entities', page('/w/7', 'x', { jsonld: [{ '@type': 'Movie', name: 'Salt &amp; Smoke' }] }), movie('Salt & Smoke')],
    ['Missing season filled from URL', page('/harbor-lights/season-2/episode-5', 'x', { jsonld: [{ '@type': 'TVEpisode', episodeNumber: 5, partOfSeries: { name: 'Harbor Lights' } }] }), series('Harbor Lights', 2, 5)],
    ['Series data plus URL numbers', page('/w/s03e04', 'x', { jsonld: [{ '@type': 'TVSeries', name: 'Harbor Lights' }] }), series('Harbor Lights', 3, 4)],
    ['Stale data of another episode', page('/show/harbor-lights-s2e6', 'Harbor Lights', { jsonld: [{ ...episodeLd, url: S + '/show/harbor-lights-s2e5' }] }), series('Harbor Lights', 2, 6, 2021)],
    ['Mislabelled Movie with episode in URL', page('/harbor-lights-s02e05', 'x', { jsonld: [{ '@type': 'Movie', name: 'Harbor Lights' }] }), series('Harbor Lights', 2, 5)],

    // URLs
    ['URL s02e05', page('/watch/harbor-lights-s02e05', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['URL season-2/episode-5', page('/harbor-lights/season-2/episode-5', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['URL season/2/episode/5', page('/tv/harbor-lights/season/2/episode/5', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['URL 2x05', page('/harbor-lights-2x05/', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['URL ep-5', page('/anime/harbor-lights/ep-5', 'Harbor Lights'), series('Harbor Lights', null, 5)],
    ['URL episode-5', page('/harbor-lights-episode-5', 'Harbor Lights'), series('Harbor Lights', null, 5)],
    ['URL TMDB style', page('/tv/12345/2/5', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['URL embed TMDB style', page('/embed/tv/12345/2/5?autoplay=1', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['Query season and episode', page('/watch?id=77&season=2&episode=5', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['Query s and e', page('/watch?s=2&e=5', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['Query ep, season in title', page('/watch/77?ep=5', 'Harbor Lights Season 2'), series('Harbor Lights', 2, 5)],
    ['Hash route', page('/#/tv/12345/2/5', 'Harbor Lights'), series('Harbor Lights', 2, 5)],
    ['Database id is not an episode', page('/watch/harbor-lights?ep=94521', 'Harbor Lights Episode 7'), series('Harbor Lights', null, 7)],
    ['Search query is not a season', page('/?s=24', 'Paper Moons'), movie('Paper Moons')],
    ['Title from the address', page('/watch/harbor-lights-season-2-episode-5', 'Watch Online Free'), series('Harbor Lights', 2, 5)],

    // Titles
    ['Season 2 Episode 5', page('/v/1', 'Harbor Lights Season 2 Episode 5'), series('Harbor Lights', 2, 5)],
    ['S2E5', page('/v/1', 'Harbor Lights S2E5'), series('Harbor Lights', 2, 5)],
    ['S2 E5 with episode name', page('/v/1', 'Harbor Lights S2 E5 - The Letter | StreamBox'), series('Harbor Lights', 2, 5)],
    ['S2:E5', page('/v/1', 'Harbor Lights: S2:E5 "The Letter"'), series('Harbor Lights', 2, 5)],
    ['Dash Episode 5', page('/v/1', 'Harbor Lights - Episode 5'), series('Harbor Lights', null, 5)],
    ['Noisy series title', page('/v/1', 'Watch Harbor Lights Season 2 Episode 5 Online Free HD - StreamBox'), series('Harbor Lights', 2, 5)],
    ['Numbers first', page('/v/1', 'Season 2 Episode 5 - Harbor Lights | StreamBox'), series('Harbor Lights', 2, 5)],
    ['Episode of show', page('/v/1', 'Watch Episode 5 of Harbor Lights'), series('Harbor Lights', null, 5)],
    ['Episode name after colon', page('/v/1', 'Episode 5: The Letter - Harbor Lights'), series('Harbor Lights', null, 5)],
    ['Episode name before numbers', page('/tv/harbor-lights/1/1', 'The Letter - Harbor Lights S1E1'), series('Harbor Lights', 1, 1)],
    ['Episode name removed using og:title', page('/v/1', 'Harbor Lights - The Letter S2E5', { ogTitle: 'Harbor Lights' }), series('Harbor Lights', 2, 5)],
    ['og:title when title is useless', page('/v/1', 'StreamBox', { ogTitle: 'Harbor Lights S2E5', siteName: 'StreamBox' }), series('Harbor Lights', 2, 5)],
    ['English Sub', page('/v/1', 'Harbor Lights 2nd Season Episode 5 English Sub'), series('Harbor Lights', 2, 5)],
    ['Year of a series', page('/v/1', 'Harbor Lights (2021) S2E5'), series('Harbor Lights', 2, 5, 2021)],
    ['Series called 24', page('/v/1', '24 S2E5'), series('24', 2, 5)],
    ['Season but no episode', page('/tv/harbor-lights', 'Harbor Lights Season 2'), series('Harbor Lights', 2, null)],
    ['Series page with no numbers', page('/series/harbor-lights', 'Harbor Lights'), series('Harbor Lights', null, null)],

    // Active list item
    ['Active item, plain number', page('/v/1', 'Harbor Lights Season 2', { activeEpisodeText: '5' }), series('Harbor Lights', 2, 5)],
    ['Active item, wording', page('/v/1', 'Harbor Lights', { activeEpisodeText: 'S2 E5 The Letter' }), series('Harbor Lights', 2, 5)],
    ['Active item loses to URL', page('/harbor-lights-s2e6', 'Harbor Lights', { activeEpisodeText: '5' }), series('Harbor Lights', 2, 6)],

    // Movies, and titles that look like filler
    ['Noisy movie', page('/v/1', 'Watch Paper Moons (2021) Full Movie Online Free 1080p | StreamBox'), movie('Paper Moons', 2021)],
    ['Year as its own part', page('/v/1', 'Paper Moons - 2021 - StreamBox'), movie('Paper Moons', 2021)],
    ['On the site', page('/v/1', 'Watch Paper Moons on StreamBox', { siteName: 'StreamBox' }), movie('Paper Moons')],
    ['Watchmen', page('/v/1', 'Watchmen'), movie('Watchmen')],
    ['Watch Watchmen', page('/v/1', 'Watch Watchmen Online Free'), movie('Watchmen')],
    ['Free Guy', page('/v/1', 'Free Guy (2021) - StreamBox'), movie('Free Guy', 2021)],
    ['Watch Free Guy', page('/v/1', 'Watch Free Guy Online Free HD'), movie('Free Guy')],
    ['The Watch', page('/v/1', 'The Watch'), movie('The Watch')],
    ['The Watch noisy', page('/v/1', 'Watch The Watch Full Movie HD'), movie('The Watch')],
    ['The Watch HD', page('/v/1', 'The Watch HD'), movie('The Watch')],
    ['Watch Dogs', page('/v/1', 'Watch Dogs'), movie('Watch Dogs')],
    ['Watch Dogs with site', page('/v/1', 'Watch Dogs | StreamBox'), movie('Watch Dogs')],
    ['Watch Watch Dogs', page('/v/1', 'Watch Watch Dogs Online Free'), movie('Watch Dogs')],
    ['1917', page('/v/1', '1917 Full Movie'), movie('1917')],
    ['2012', page('/v/1', 'Watch 2012 (2009) Online'), movie('2012', 2009)],
    ['Blade Runner 2049', page('/movie/blade-runner-2049', 'Watch Blade Runner 2049 Online Free'), movie('Blade Runner 2049')],
    ['Sword Art Online', page('/v/1', 'Watch Sword Art Online Season 2 Episode 5'), series('Sword Art Online', 2, 5)],
    ['Star Wars numbering', page('/v/1', 'Star Wars: Episode 4 - A New Hope'), movie('Star Wars: Episode 4 - A New Hope')],
    ['Open Season 2', page('/v/1', 'Open Season 2'), movie('Open Season 2')],
    ['Subtitle kept', page('/v/1', 'Paper Moons - The Return'), movie('Paper Moons - The Return')],
    ['Accents kept in the title', page('/v/1', 'Amélie | StreamBox'), movie('Amélie')],
    ['Non-Latin title', page('/v/1', '千と千尋の神隠し'), movie('千と千尋の神隠し')],
    ['Nothing usable', { url: S + '/', title: '' }, movie('streambox.example')],
    ['label over the player, plain address', { url: 'https://x.example/tv/456', title: 'Harbor Lights', playerEpisodeText: 'S1 E2' }, { type: 'series', title: 'Harbor Lights', year: null, season: 1, episode: 2 }],
    ['label over the player beats a stale address', { url: 'https://x.example/tv/456/1/2', title: 'Harbor Lights', playerEpisodeText: 'S1 E3' }, { type: 'series', title: 'Harbor Lights', year: null, season: 1, episode: 3 }],
  ];

  // [description, actual, expected]
  const helpers = [
    ['normTitle', P.normTitle("  Amélie's  Spider-Man: Part 2! "), 'amelies spider man part 2'],
    ['normTitle non-Latin', P.normTitle('千と千尋'), '千と千尋'],
    ['pageKey drops anchors', P.pageKey('https://a.example/x?y=1#comments'), 'a.example/x?y=1'],
    ['pageKey keeps routes', P.pageKey('https://a.example/#/tv/1'), 'a.example/#/tv/1'],
    ['siteOf', P.siteOf('http://www.a.example:8080/x'), 'a.example:8080'],
    ['siteOf non-http', P.siteOf('about:blank'), ''],
    ['epKey movie', P.epKey({ type: 'movie' }), 'movie'],
    ['epKey default season', P.epKey({ type: 'series', season: null, episode: 5 }), 's1e5'],
    ['epKey no episode', P.epKey({ type: 'series', season: 2, episode: null }), 's0e0'],
    ['fmtTime short', P.fmtTime(2530.9), '42:10'],
    ['fmtTime long', P.fmtTime(3723), '1:02:03'],
    ['fmtTime invalid', P.fmtTime(NaN), '0:00'],
    ['fmtEp', P.fmtEp(series('x', 2, 5)), 'S2 E5'],
    ['fmtEp no season', P.fmtEp(series('x', null, 5)), 'E5'],
    ['fmtEp movie', P.fmtEp(movie('x')), ''],
  ];

  const stable = (v) => (v && typeof v === 'object' ? JSON.stringify(Object.keys(v).sort().map((k) => [k, v[k]])) : JSON.stringify(v));
  const results = [
    ...cases.map(([name, parts, expected]) => {
      let actual;
      try { actual = P.fromParts(parts); } catch (e) { actual = String(e); }
      return { name, actual, expected };
    }),
    ...helpers.map(([name, actual, expected]) => ({ name, actual, expected })),
  ].map((r) => ({ ...r, pass: stable(r.actual) === stable(r.expected) }));

  const failed = results.filter((r) => !r.pass).length;
  const lines = results.map((r) => (r.pass ? `PASS ${r.name}` : `FAIL ${r.name}\n  got      ${JSON.stringify(r.actual)}\n  expected ${JSON.stringify(r.expected)}`));
  lines.push(`${results.length - failed} passed, ${failed} failed`);

  if (typeof document === 'undefined') print(lines.join('\n'));
  else {
    const out = document.getElementById('results');
    for (const line of lines) {
      const row = document.createElement('pre');
      row.textContent = line;
      row.className = line.startsWith('FAIL') ? 'fail' : '';
      out.append(row);
    }
    document.title = failed ? `${failed} failed` : 'All passed';
  }
})();
