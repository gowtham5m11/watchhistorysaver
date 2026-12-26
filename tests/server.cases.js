// Runs in tests/server.html. Each case: name, HTML, server expected to be in use, clicks [selector, expected].
(() => {
  const plain = (names, on) => names.map((n) => `<button class="row ${n === on ? 'bg-white/20' : 'text-gray'}"><img alt="${n}"><span><span>${n}</span></span><span role="button" aria-label="Favorite server">♡</span></button>`).join('');
  const cases = [
    ['city names beside a quality list, marked only by style', `<div class="flex"><div><p>Quality</p><div>${plain(['1080p', '720p', '480p'], '1080p')}</div></div><div><p>Server</p><div>${plain(['Miami', 'Boise', 'Reno'], 'Boise')}</div></div></div>`, 'Boise',
      [['[alt=Reno]', 'Reno'], ['[alt="720p"]', ''], ['[role=button]', '']]],
    ['numbered buttons with active class', '<div><button class="b active">Server 1</button><button class="b">Server 2</button></div>', 'Server 1', [['.b:nth-child(2)', 'Server 2']]],
    ['server list class with active item', '<ul class="server-list"><li class="active"><a href="#">Vidcloud</a></li><li><a href="#">UpCloud</a></li></ul>', 'Vidcloud', [['li:nth-child(2) a', 'UpCloud']]],
    ['sub and dub rows', '<div class="player-servers"><div>SUB:</div><div><a class="btn active">HD-1</a><a class="btn">HD-2</a></div></div>', 'HD-1', [['.btn:nth-child(2)', 'HD-2']]],
    ['bare numbers under a heading', '<div><h4>Select server:</h4><div><button aria-pressed="true">1</button><button aria-pressed="false">2</button></div></div>', 'Server 1', [['button:nth-child(2)', 'Server 2']]],
    ['two pop-up menus, opened', `<div class="top"><button aria-label="Back">x</button><div class="dd"><button class="b" aria-haspopup="listbox"><span>Direct</span></button><div role="listbox" aria-label="Playback mode"><button role="option" aria-selected="true">Direct</button><button role="option" aria-selected="false">Embed</button></div></div><div class="dd"><button class="b srv" aria-haspopup="listbox"><span>Alpha</span></button><div role="listbox" aria-label="Server"><button role="option" aria-selected="true"><span>Alpha</span><span>4K</span></button><button id="be" role="option" aria-selected="false">Beta</button></div></div><button id="hs" aria-label="Hide servers">x</button></div>
      <div class="mobile-server"><label><span>Direct</span><select aria-label="Playback mode"><option selected>Direct</option><option>Embed</option></select></label><label><span>Alpha</span><select aria-label="Server"><option selected>Alpha · 4K</option><option>Beta</option></select></label></div>`, 'Alpha',
      [['#be', 'Beta'], ['[aria-label="Playback mode"] button:nth-child(2)', ''], ['.srv', ''], ['#hs', '']]],
    ['tabs with aria-selected', '<div><span>Sources</span><div role="tablist"><div role="tab" aria-selected="false">Alpha</div><div role="tab" aria-selected="true">Beta</div></div></div>', 'Beta', []],
    ['dropdown with a label', '<label for="s1">Server</label><select id="s1"><option>Alpha</option><option selected>Beta</option></select>', 'Beta', []],
    ['quality dropdown', '<label for="q">Quality</label><select id="q"><option selected>Auto</option></select>', '', []],
    ['episode list', '<div><h3>Episodes</h3><div><button class="active">1</button><button>2</button></div></div>', '', [['button', '']]],
    ['episodes under a named server', '<div><h4>Server Vidcloud</h4><div><a class="active">1</a><a>2</a></div></div>', '', [['a', '']]],
    ['menu opener and tools', '<div><p>Server</p><button id="o">Change server</button><button id="r">Report server</button><button id="d">Download</button></div>', '', [['#o', ''], ['#r', ''], ['#d', '']]],
    ['unrelated page links', '<nav><a id="x">Discord server</a><a id="y">Home</a><a id="z">Open source</a></nav>', '', [['#x', ''], ['#y', ''], ['#z', '']]],
    ['subtitle list', '<div><p>Subtitles</p><div><button class="active">English</button><button>French</button></div></div>', '', [['button', '']]],
    ['very long text', `<div><p>Server</p><button>${'word '.repeat(30)}</button></div>`, '', [['button', '']]],
    ['two chosen servers is unknown', '<div class="servers"><a class="active">Alpha</a><a class="active">Beta</a></div>', '', []],
  ];
  const stage = document.getElementById('stage');
  const lines = [];
  let failed = 0;
  const check = (name, got, want) => {
    if (got !== want) failed++;
    lines.push(`${got === want ? 'PASS' : 'FAIL'} ${name}${got === want ? '' : `: got "${got}", expected "${want}"`}`);
  };
  for (const [name, html, inUse, clicks] of cases) {
    stage.innerHTML = html;
    check(name, WHS.server.selected(document), inUse);
    for (const [selector, want] of clicks) {
      let got = '';
      window.addEventListener('click', (e) => { got = WHS.server.fromEvent(e); e.preventDefault(); }, { capture: true, once: true });
      stage.querySelector(selector).click();
      check(`${name}, click ${selector}`, got, want);
    }
  }
  stage.innerHTML = '';
  const total = lines.length;
  lines.push(`${total - failed} passed, ${failed} failed`);
  document.getElementById('results').textContent = lines.join('\n');
})();
