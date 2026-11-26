// Token Radar's dark dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// paints the ranked board, a filterable table, and a per-protocol drawer with the model's own
// inputs and the protocol's farm plan. No network: every byte it shows lives in data.js.
(function () {
  'use strict';

  var RADAR = window.RADAR;
  if (!RADAR) return;
  var mount = document.getElementById('board');
  var ui = { query: '', cat: 'all', net: 'all', range: 'all', view: 'pre-token', order: 'implied', flip: -1, picked: null };

  var dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function money(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return dollars.format(n);
  }
  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function ageLabel(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }

  // The model in one place: the page re-derives a row from the snapshot figures and checks the
  // number board.json carries, so the page's code and the board's data are visibly the same arithmetic.
  // radar-2: implied = round(tvl ^ 0.8 x 0.5 x driftGain x seasoned x spread).
  function recompute(row, tuning) {
    var drift = Math.min(tuning.growth_cap, Math.max(tuning.growth_floor, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var driftGain = 1 + (drift / 100) * tuning.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? tuning.unknown_age_days : row.age_days;
    var seasoned = tuning.maturity_floor + (Math.min(Math.max(age, 0), tuning.maturity_days) / tuning.maturity_days) * tuning.maturity_range;
    var nets = row.chains && row.chains.length ? row.chains.length : 0;
    var spread = 1 + tuning.breadth_step * Math.min(Math.max(nets - 1, 0), tuning.breadth_cap);
    return Math.max(1, Math.round(Math.pow(row.tvl_usd, tuning.size_exponent) * tuning.size_scale * driftGain * seasoned * spread));
  }

  function node(tag, attrs) {
    var made = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var val = attrs[key];
        if (key === 'class') made.className = val;
        else if (key === 'text') made.textContent = val;
        else if (key === 'html') made.innerHTML = val;
        else if (key.slice(0, 2) === 'on') made.addEventListener(key.slice(2), val);
        else if (val !== null && val !== undefined) made.setAttribute(key, val);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var kid = arguments[i];
      if (kid === null || kid === undefined) continue;
      if (Array.isArray(kid)) kid.forEach(function (c) { if (c) made.appendChild(c); });
      else if (typeof kid === 'string') made.appendChild(document.createTextNode(kid));
      else made.appendChild(kid);
    }
    return made;
  }

  // The farm plan is the same derivation main.ts writes to board.json: category, chains, TVL and age
  // decide the action, the stake, the hold and every cost and time. No name is special-cased.
  function mainChain(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function stake(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }
  function holdFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  var MAIN_ACTIONS = [
    { keys: ['lend', 'cdp', 'collateral'], make: function (s, name, net) { return 'Supply $' + s + ' of USDC to ' + name + ' on ' + net + ' and leave the position open.'; } },
    { keys: ['dex', 'leveraged farm'], make: function (s, name, net) { return 'Add $' + s + ' of liquidity to ' + name + "'s deepest pool on " + net + ' and leave the position open.'; } },
    { keys: ['yield aggregator', 'yield'], make: function (s, name, net) { return 'Deposit $' + s + ' of USDC into ' + name + "'s highest-yield vault on " + net + ' and leave the shares in place.'; } },
    { keys: ['bridge'], make: function (s, name, net) { return 'Bridge $' + s + ' of USDC onto ' + net + ' through ' + name + " and put the bridged funds to work in its app."; } },
    { keys: ['staking', 'restak'], make: function (s, name) { return 'Stake $' + s + " of the chain's staking asset through " + name + ' and keep the receipt token.'; } },
    { keys: ['perpetual', 'derivative'], make: function (s, name, net) { return 'Deposit $' + s + ' of USDC as margin on ' + name + ' and open one small hedged position.'; } },
    { keys: ['prediction'], make: function (s, name) { return 'Fund $' + s + ' on ' + name + ' and take one small position in an active market.'; } },
    { keys: ['curator', 'allocator'], make: function (s, name, net) { return 'Deposit $' + s + ' into a ' + name + ' vault on ' + net + ' and keep the vault shares.'; } },
    { keys: ['stable'], make: function (s, name, net) { return 'Mint or deposit $' + s + ' of the stable asset through ' + name + ' on ' + net + '.'; } },
    { keys: ['rwa'], make: function (s, name, net) { return 'Mint $' + s + " of the protocol's yield-bearing asset on " + net + ' and hold it.'; } },
    { keys: ['insurance'], make: function (s, name, net) { return 'Buy $' + s + ' of cover from ' + name + ' on ' + net + ' and keep the policy active.'; } },
    { keys: ['liquid locker', 'locker'], make: function (s, name, net) { return 'Lock $' + s + ' of the asset ' + name + ' supports on ' + net + ' for its shortest term.'; } }
  ];
  function primaryAction(p, amount, net) {
    var c = (p.category || '').toLowerCase();
    for (var i = 0; i < MAIN_ACTIONS.length; i++) {
      var entry = MAIN_ACTIONS[i];
      if (entry.keys.some(function (k) { return c.indexOf(k) >= 0; })) return entry.make(amount, p.name, net);
    }
    return 'Deposit $' + amount + ' of USDC into ' + p.name + ' on ' + net + ' and leave the position open.';
  }
  var WEEKLY_TASKS = [
    { keys: ['lend', 'cdp', 'collateral'], text: 'Borrow a small amount against the deposit once a week and repay it the same day.' },
    { keys: ['dex', 'leveraged farm'], text: 'Swap a small amount through the pool each week, alternating the direction.' },
    { keys: ['yield'], text: 'Claim the vault yield once a week and put it straight back into the vault.' },
    { keys: ['bridge'], text: 'Bridge a small amount back and forth once a week so both directions are used.' },
    { keys: ['staking', 'restak'], text: 'Restake the staking rewards once a week instead of leaving them idle.' },
    { keys: ['perpetual', 'derivative'], text: 'Open and close one small hedged position each week.' },
    { keys: ['prediction'], text: 'Settle one small market position each week.' },
    { keys: ['rwa'], text: 'Mint a small amount of the yield asset each week on top of the first mint.' },
    { keys: ['insurance'], text: 'Renew or top up the cover once a month so the policy never lapses.' }
  ];
  function weeklyTask(p) {
    var c = (p.category || '').toLowerCase();
    for (var i = 0; i < WEEKLY_TASKS.length; i++) {
      var entry = WEEKLY_TASKS[i];
      if (entry.keys.some(function (k) { return c.indexOf(k) >= 0; })) return entry.text;
    }
    return 'Make one qualifying action each week, such as a deposit, a swap or a vote.';
  }
  function renderStep(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function planFor(p) {
    var net = mainChain(p);
    var amount = stake(p);
    var hold = holdFor(p.age_days);
    var second = p.chains && p.chains.length > 1 ? p.chains[1] : null;
    var sixth = second !== null
      ? { text: "Repeat the same deposit on " + second + ", the protocol's second chain, so the activity is not on one chain only.", cost: '$' + Math.round(amount / 2) + ' of capital and about $4 of gas', time: '15 minutes' }
      : { text: 'Add $' + Math.round(amount / 2) + ' to the position once after two weeks, so the position grows instead of sitting still.', cost: '$' + Math.round(amount / 2) + ' of capital and about $4 of gas', time: '10 minutes' };
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
      { text: primaryAction(p, amount, net), cost: '$' + amount + ' of capital and about $' + (amount >= 150 ? 8 : 4) + ' of gas', time: '15 minutes to set up' },
      { text: weeklyTask(p), cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: "If the protocol publishes a points or quests page, complete its recurring tasks each week and keep a screenshot of each one.", cost: 'no fee to check, gas only for the tasks you do', time: '15 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + amount + ' stays in the position', time: hold + ' days' },
      sixth,
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' }
    ].map(renderStep);
  }

  function tvlBand(tvl) {
    if (tvl < 5e7) return '5-50M';
    if (tvl < 2.5e8) return '50-250M';
    if (tvl < 1e9) return '250M-1B';
    return '1B+';
  }
  function bandName(b) {
    if (b === '5-50M') return '$5–50M TVL';
    if (b === '50-250M') return '$50–250M TVL';
    if (b === '250M-1B') return '$250M–1B TVL';
    return '$1B+ TVL';
  }

  function loadHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) ui.query = params.get('q');
    if (params.get('p')) ui.picked = params.get('p');
    if (params.get('category')) ui.cat = params.get('category');
    if (params.get('chain')) ui.net = params.get('chain');
    if (params.get('band')) ui.range = params.get('band');
    if (params.get('tab')) ui.view = params.get('tab');
  }
  function saveHash() {
    var params = new URLSearchParams();
    if (ui.query) params.set('q', ui.query);
    if (ui.cat !== 'all') params.set('category', ui.cat);
    if (ui.net !== 'all') params.set('chain', ui.net);
    if (ui.range !== 'all') params.set('band', ui.range);
    if (ui.view !== 'pre-token') params.set('tab', ui.view);
    if (ui.picked) params.set('p', ui.picked);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function visibleRows() {
    var q = ui.query.trim().toLowerCase();
    return RADAR.rows.filter(function (r) {
      if (ui.cat !== 'all' && (r.category || 'Other') !== ui.cat) return false;
      if (ui.net !== 'all' && !(r.chains || []).some(function (c) { return c === ui.net; })) return false;
      if (ui.range !== 'all' && tvlBand(r.tvl_usd) !== ui.range) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function orderedRows(list) {
    var key = ui.order;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -ui.flip;
      if (av > bv) return ui.flip;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function topBar() {
    return node('header', { class: 'top' },
      node('div', { class: 'brand' },
        node('span', { class: 'sweep', 'aria-hidden': 'true' }),
        node('span', { class: 'brand-name' }, node('b', { text: 'Token Radar' }), ' — pre-token protocols, ranked')
      ),
      node('div', { class: 'top-meta' },
        node('span', { text: 'Snapshot ' + RADAR.as_of }),
        node('span', { text: 'DefiLlama protocol index' }),
        node('span', { text: RADAR.model_version + ' model' })
      )
    );
  }

  function intro() {
    return node('section', { class: 'lede' },
      node('div', null,
        node('h1', { text: RADAR.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        node('p', { text: 'The watchlist is the floor: every protocol with at least $' + Math.round(RADAR.floor_usd / 1e6) + 'M of TVL and no token on record. The early radar adds ' + RADAR.early_size + ' pre-token protocols below that floor, chosen by the model, not by size. Implied value is a model, not a promise.' })
      ),
      node('div', { class: 'facts' },
        node('div', { class: 'fact' }, node('span', { text: 'Watchlist covered' }), node('b', { text: RADAR.watchlist_size + ' / ' + RADAR.watchlist_size })),
        node('div', { class: 'fact' }, node('span', { text: 'Pre-token rows scored' }), node('b', { text: String(RADAR.board_size) })),
        node('div', { class: 'fact' }, node('span', { text: 'Early rows below the floor' }), node('b', { text: String(RADAR.early_size) })),
        node('div', { class: 'fact' }, node('span', { text: 'Live-token protocols set aside' }), node('b', { text: String(RADAR.live_size) }))
      )
    );
  }

  function statStrip() {
    var top = RADAR.rows[0];
    var growers = RADAR.rows.filter(function (r) { return r.change_7d !== null && r.change_7d > 0; }).length;
    return node('section', { class: 'stats' },
      node('div', { class: 'stat' }, node('b', { text: String(RADAR.board_size) }), node('span', { text: 'pre-token protocols ranked' })),
      node('div', { class: 'stat' }, node('b', { text: top ? money(top.implied_value_usd) : 'n/a' }), node('span', { text: 'highest implied value — ' + (top ? top.name : '') })),
      node('div', { class: 'stat' }, node('b', { text: growers + ' / ' + RADAR.board_size }), node('span', { text: 'rows growing over 7 days' })),
      node('div', { class: 'stat' }, node('b', { text: String(RADAR.live_size) }), node('span', { text: 'live-token protocols set aside' }))
    );
  }

  // The hero answers the first question a reader asks of the board: why is #1 first?
  // It is data, not copy: every number comes from the same rows the table ranks, and
  // selecting a hero card opens that protocol's detail drawer, exactly like a table row.
  function heroStrip() {
    var top = RADAR.rows.slice(0, 3);
    if (top.length === 0) return null;
    var first = top[0];
    var nets = first.chains ? first.chains.length : 0;
    var reason = 'The largest TVL on the board (' + money(first.tvl_usd) + ') across ' + nets +
      (nets === 1 ? ' chain' : ' chains') + ', ' + ageLabel(first.age_days) +
      ' with no token. The model values it at ' + money(first.implied_value_usd) +
      ' — the highest of ' + RADAR.board_size +
      ' — because size, age, and breadth all count, not one number alone.';
    var side = top.slice(1).map(function (r) {
      return node('div', {
        class: 'hero-card', role: 'button', tabindex: '0',
        onclick: function () { showDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showDetail(r.slug); } }
      },
        node('div', { class: 'hero-label', text: '#' + r.rank + ' ' + r.name.toUpperCase() }),
        node('div', { class: 'hero-value', text: money(r.implied_value_usd) }),
        node('div', { class: 'sub', text: money(r.tvl_usd) + ' TVL · ' + pct(r.change_7d) + ' 7d' })
      );
    });
    return node('section', { class: 'hero', 'aria-label': 'Why the top protocol ranks first' },
      node('div', {
        class: 'hero-main', role: 'button', tabindex: '0',
        onclick: function () { showDetail(first.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showDetail(first.slug); } }
      },
        node('div', { class: 'hero-label', text: 'Why #1 — top pick' }),
        node('h2', { text: first.name + ' — ' + money(first.implied_value_usd) }),
        node('p', { text: reason }),
        node('div', { class: 'hero-chips' },
          node('span', { class: 'chip', text: 'TVL ' + money(first.tvl_usd) }),
          node('span', { class: 'chip', text: nets + (nets === 1 ? ' chain' : ' chains') }),
          node('span', { class: 'chip', text: '7d ' + pct(first.change_7d) }),
          node('span', { class: 'chip', text: 'Age ' + ageLabel(first.age_days) })
        )
      ),
      node('div', { class: 'hero-side' }, side),
      node('p', { class: 'hero-model sub', text: 'Model ' + RADAR.model_version + ': one function scores all ' + RADAR.board_size + ' rows — the number here is the same number board.json carries.' })
    );
  }

  function dropdown(id, label, options, value, onChange) {
    var select = node('select', { id: id, 'aria-label': label },
      options.map(function (o) { return node('option', { value: o[0], text: o[1], selected: o[0] === value ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { onChange(select.value); saveHash(); paint(); });
    return node('div', { class: 'field' }, node('label', { for: id, text: label }), select);
  }

  function filterBar() {
    var categories = Array.from(new Set(RADAR.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chainCounts = {};
    RADAR.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chainCounts[c] = (chainCounts[c] || 0) + 1; }); });
    var chains = Object.keys(chainCounts).sort(function (a, b) { return chainCounts[b] - chainCounts[a]; }).slice(0, 12);
    var search = node('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: ui.query, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { ui.query = search.value; saveHash(); paint(); });
    var pre = node('button', { type: 'button', 'aria-pressed': ui.view === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { ui.view = 'pre-token'; saveHash(); paint(); } });
    var live = node('button', { type: 'button', 'aria-pressed': ui.view === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { ui.view = 'live'; saveHash(); paint(); } });
    return node('div', { class: 'controls' },
      node('div', { class: 'field' }, node('label', { for: 'q', text: 'Search' }), search),
      dropdown('category', 'Category', [['all', 'All categories']].concat(categories.map(function (c) { return [c, c]; })), ui.cat, function (v) { ui.cat = v; }),
      dropdown('chain', 'Chain', [['all', 'All chains']].concat(chains.map(function (c) { return [c, c + ' (' + chainCounts[c] + ')']; })), ui.net, function (v) { ui.net = v; }),
      dropdown('band', 'TVL band', [['all', 'All TVL bands'], ['5-50M', '$5–50M'], ['50-250M', '$50–250M'], ['250M-1B', '$250M–1B'], ['1B+', '$1B+']], ui.range, function (v) { ui.range = v; }),
      node('div', { class: 'field' }, node('span', { class: 'sub', text: 'Token status' }), node('div', { class: 'tabs' }, pre, live)),
      node('span', { class: 'count', text: ui.view === 'pre-token' ? visibleRows().length + ' rows shown' : RADAR.live.length + ' live-token protocols' })
    );
  }

  function sortCell(key, label) {
    return node('th', { scope: 'col' },
      node('button', { type: 'button', onclick: function () { if (ui.order === key) ui.flip = -ui.flip; else { ui.order = key; ui.flip = -1; } paint(); } },
        label,
        ui.order === key ? node('span', { 'aria-hidden': 'true', text: ui.flip < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function boardView() {
    var list = orderedRows(visibleRows());
    if (list.length === 0) {
      return node('div', { class: 'panel' }, node('div', { class: 'empty' },
        node('h2', { text: 'No protocol matches that filter' }),
        node('p', { text: 'Clear the search or pick another category to see the board again.' }),
        node('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { ui.query = ''; ui.cat = 'all'; ui.net = 'all'; ui.range = 'all'; saveHash(); paint(); } })
      ));
    }
    var max = 0;
    list.forEach(function (r) { if (r.implied_value_usd > max) max = r.implied_value_usd; });
    if (!max) max = 1;
    var tbody = node('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : pct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var tr = node('tr', {
        'data-selected': ui.picked === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { showDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showDetail(r.slug); } }
      },
        node('td', { class: 'num', text: String(r.rank) }),
        node('td', null, node('div', { class: 'name' },
          node('b', { text: r.name }),
          node('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
        )),
        node('td', { class: 'num', text: money(r.tvl_usd) }),
        node('td', { class: 'num ' + growthClass, text: growth }),
        node('td', { class: 'num', text: ageLabel(r.age_days) }),
        node('td', null, node('div', { class: 'implied' },
          node('div', { class: 'bar', 'aria-hidden': 'true' }, node('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          node('span', { class: 'num', text: money(r.implied_value_usd) })
        )),
        node('td', null, node('span', { class: 'status', text: 'no token' }))
      );
      tbody.appendChild(tr);
    });
    return node('div', { class: 'panel' },
      node('div', { class: 'table-wrap' },
        node('table', null,
          node('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          node('thead', null, node('tr', null,
            sortCell('implied', 'Rank'),
            sortCell('name', 'Protocol'),
            sortCell('tvl', 'TVL'),
            sortCell('growth', '7d'),
            sortCell('age', 'Age'),
            sortCell('implied', 'Implied value'),
            node('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  function liveView() {
    var tbody = node('tbody');
    RADAR.live.forEach(function (r) {
      tbody.appendChild(node('tr', null,
        node('td', { class: 'num', text: 'live' }),
        node('td', null, node('div', { class: 'name' }, node('b', { text: r.name }), node('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        node('td', { class: 'num', text: money(r.tvl_usd) }),
        node('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: pct(r.change_7d) }),
        node('td', { class: 'num', text: money(r.mcap_usd) }),
        node('td', null, node('span', { class: 'status live', text: 'already trades' }))
      ));
    });
    return node('div', { class: 'panel' },
      node('div', { class: 'table-wrap' },
        node('table', null,
          node('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          node('thead', null, node('tr', null, node('th', { scope: 'col', text: 'Status' }), node('th', { scope: 'col', text: 'Protocol' }), node('th', { scope: 'col', text: 'TVL' }), node('th', { scope: 'col', text: '7d' }), node('th', { scope: 'col', text: 'Market cap' }), node('th', { scope: 'col', text: 'Token' }))),
          tbody
        )
      )
    );
  }

  function howPanel() {
    var m = RADAR.model;
    return node('section', { class: 'panel model' },
      node('h2', { text: 'How implied value is computed' }),
      node('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked.' }),
      node('div', { class: 'formula' },
        node('span', { html: 'implied = round( <b>tvl_usd ^ ' + m.size_exponent + '</b> x ' + m.size_scale + ' x (1 + clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight + ') x (' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + ' x ' + m.maturity_range + ') x (1 + ' + m.breadth_step + ' x min(chains - 1, ' + m.breadth_cap + ')) )' })
      ),
      node('p', { class: 'sub', text: 'TVL enters as a power law, so doubling size lifts value by less than double: growth and age can move a mid-size protocol above a stagnant giant. Age is the time since the protocol was first listed, the best record of how long it has run with no token; an unlisted age uses ' + m.unknown_age_days + ' days. Chain breadth adds up to ' + Math.round(m.breadth_step * m.breadth_cap * 100) + '% for a protocol live on many chains. The early radar is every pre-token protocol below the watchlist floor, scored the same way, the best ' + RADAR.early_size + ' of them; the live-token protocols are set aside with their market caps shown.' })
    );
  }

  var drawer = node('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  drawer.addEventListener('close', function () { ui.picked = null; saveHash(); });

  function showDetail(slug) {
    var row = RADAR.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    ui.picked = slug;
    saveHash();
    drawer.textContent = '';
    var steps = planFor(row);
    drawer.appendChild(node('div', { class: 'detail-head' },
      node('div', null,
        node('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + RADAR.board_size }),
        node('h2', { id: 'detail-title', text: row.name }),
        node('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      node('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { drawer.close(); } })
    ));
    drawer.appendChild(node('section', { class: 'detail-section' },
      node('h3', { text: 'Implied value' }),
      node('div', { class: 'equation' },
        node('div', null, node('span', { text: 'TVL' }), node('b', { class: 'num', text: money(row.tvl_usd) })),
        node('div', null, node('span', { text: 'Seven-day growth' }), node('b', { class: 'num', text: pct(row.change_7d) })),
        node('div', null, node('span', { text: 'Age with no token' }), node('b', { class: 'num', text: ageLabel(row.age_days) })),
        node('div', null, node('span', { text: 'Chains' }), node('b', { class: 'num', text: String(row.chains ? row.chains.length : 0) })),
        node('div', null, node('span', { text: 'Growth multiplier' }), node('b', { class: 'num', text: String(row.growth_multiplier) })),
        node('div', null, node('span', { text: 'Maturity multiplier' }), node('b', { class: 'num', text: String(row.maturity_multiplier) })),
        node('div', null, node('span', { text: 'Breadth multiplier' }), node('b', { class: 'num', text: String(row.breadth_multiplier) })),
        node('div', null, node('span', { text: 'Implied value' }), node('b', { class: 'num', text: money(row.implied_value_usd) }))
      ),
      node('p', { class: 'sub', text: 'Model ' + RADAR.model_version + ': the same function scores every protocol. The page recomputes this row as ' + money(recompute(row, RADAR.model)) + (recompute(row, RADAR.model) === row.implied_value_usd ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') + ' This is an estimate, not a price.' })
    ));
    drawer.appendChild(node('section', { class: 'detail-section' },
      node('h3', { text: 'Farm plan — 8 steps' }),
      node('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return node('li', null, node('b', { text: action }), node('span', { class: 'cost', text: tail }));
      }))
    ));
    if (typeof drawer.showModal === 'function') {
      if (!drawer.open) drawer.showModal();
    } else {
      drawer.setAttribute('open', '');
    }
  }

  function paint() {
    mount.textContent = '';
    var shell = node('div', { class: 'shell' });
    shell.appendChild(topBar());
    shell.appendChild(intro());
    shell.appendChild(statStrip());
    shell.appendChild(heroStrip());
    shell.appendChild(filterBar());
    shell.appendChild(ui.view === 'pre-token' ? boardView() : liveView());
    if (ui.view === 'pre-token') shell.appendChild(howPanel());
    shell.appendChild(node('p', { class: 'foot', text: 'Token Radar ranks protocols by an implied value from the 2026-11-14 DefiLlama snapshot. A protocol is shown as pre-token when its record carries no token; that is the record, never proof it has none. Implied value is a model, not a price, and no row is a promise that a token will launch.' }));
    mount.appendChild(shell);
    mount.setAttribute('aria-busy', 'false');
    if (!drawer.isConnected) mount.appendChild(drawer);
    if (ui.picked) showDetail(ui.picked);
  }

  loadHash();
  paint();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && drawer.open) drawer.close();
  });
})();
