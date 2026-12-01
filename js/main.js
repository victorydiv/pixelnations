// UI wiring: controls, map interaction, nation/people lists and detail panel.
(function (PN) {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const canvas = $('map');
  const renderer = PN.createRenderer(canvas);
  const detail = PN.createDetailRenderer(canvas);
  const state = {
    world: null,
    game: null, // null while exploring; set once the player picks a nation
    selected: -1, // nation id
    selectedGroup: -1, // ethnic group id (highlighted in peoples mode)
    zoom: -1, // nation id being viewed close up, or -1 for the whole continent
    tool: null, // 'army' | 'naval' | 'air' | 'aa' | 'extract' while building in the close-up
    view: null, // the part of the map shown in the close-up: { x0, y0, w, h } in cells
    deploy: null, // id of the unit being placed on the map, if any
    replayTurn: null, // turn being shown by the border replay, or null
    ownerOverride: null, // the map as it stood on that turn
    hover: -1,
    mode: 'political',
    showTension: true,
    showEthnic: true,
    sideTab: 'nation', // sidebar tab: 'nation' | 'log' | 'world'
    detailTab: null, // section of the nation panel (see detailTabs)
    logSeen: 0, // turn the dispatches were last looked at
  };

  const CITY_KIND = { capital: 'Capital', city: 'City', town: 'Town' };
  const RELATION_LABEL = { enemy: 'Natural enemy', kindred: 'Kindred', neutral: 'Neutral' };
  const pct = (v) => (v * 100 >= 10 ? Math.round(v * 100) : (v * 100).toFixed(1)) + '%';

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const k in attrs || {}) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'style') node.style.cssText = attrs[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
      else node.setAttribute(k, attrs[k]);
    }
    for (const c of children || []) if (c) node.appendChild(c);
    return node;
  }

  const swatch = (nation) => el('span', { class: 'swatch', style: 'background:' + PN.PALETTE[nation.color] });
  const flag = (nation, w = 21, h = 14) => PN.flagCanvas(nation, w, h);
  const groupSwatch = (group) => el('span', { class: 'swatch round', style: 'background:' + PN.ETHNIC_PALETTE[group.color] });

  const UNREST_LABEL = { calm: 'Calm', restless: 'Restless', volatile: 'Volatile', explosive: 'Explosive' };
  // Unrest changes during play; before a game starts it is the nation's built-in level.
  const unrestOf = (nation) => (state.game ? state.game.unrest[nation.id] : nation.unrest);
  function unrestTag(nation) {
    const value = unrestOf(nation);
    const level = PN.unrestLevel(value);
    return el('span', { class: 'tag unrest-' + level, title: 'Unrest ' + value + ' / 100', text: UNREST_LABEL[level] + ' ' + value });
  }

  function randomSeed() {
    const a = ['amber', 'iron', 'salt', 'ember', 'frost', 'gilded', 'hollow', 'ivory', 'jade', 'storm', 'umber', 'velvet'];
    const b = ['coast', 'crown', 'march', 'reach', 'vale', 'throne', 'banner', 'harbor', 'steppe', 'delta', 'spire', 'frontier'];
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    return pick(a) + '-' + pick(b) + '-' + Math.floor(Math.random() * 900 + 100);
  }

  function generate() {
    const seed = $('seed').value.trim() || randomSeed();
    $('seed').value = seed;
    const nationCount = parseInt($('count').value, 10);
    state.world = PN.generateWorld({ seed, nationCount });
    state.tool = null;
    state.game = loadGame(); // resume a game saved for this seed, if there is one
    state.logSeen = state.game ? state.game.turn : 0;
    lastPaper = state.game && state.game.turn > 1 ? { turn: state.game.turn - 1, opening: false } : null;
    paperReady(null);
    state.selected = -1;
    state.selectedGroup = -1;
    state.zoom = -1;
    state.hover = -1;
    history.replaceState(null, '', '#seed=' + encodeURIComponent(seed) + '&n=' + nationCount);
    $('continent').textContent = 'The continent of ' + state.world.continentName;
    renderAll();
  }

  function setMode(mode) {
    state.mode = mode;
    for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === mode;
  }

  function select(id) {
    state.selected = id === state.selected ? -1 : id;
    if (state.selected >= 0 && state.sideTab !== 'nation') setSideTab('nation');
    if (state.zoom >= 0) {
      // the close-up follows the selection
      state.zoom = state.selected;
      state.view = state.zoom >= 0 ? PN.detailView(state.world, state.zoom) : null;
    }
    renderAll();
  }

  // ---- The game: choosing a nation, taking turns, saving ----
  // A game is saved in the browser per seed + nation count; the world itself
  // is rebuilt from the seed on every load.
  const gameKey = () => 'pixelnations:game:' + state.world.seed + ':' + $('count').value;
  const isPlayer = (id) => !!state.game && state.game.player === id;
  const signed = (v) => (v >= 0 ? '+' : '−') + Math.abs(v);

  function saveGame() {
    try {
      localStorage.setItem(gameKey(), JSON.stringify(PN.saveGame(state.world, state.game)));
    } catch (err) { /* storage unavailable: the game just won't survive a reload */ }
  }

  function loadGame() {
    try {
      return PN.loadGame(state.world, JSON.parse(localStorage.getItem(gameKey())));
    } catch (err) {
      return null;
    }
  }

  function playAs(id) {
    state.game = PN.newGame(state.world, id);
    state.selected = id;
    state.logSeen = 1;
    if (state.sideTab !== 'nation') setSideTab('nation');
    saveGame();
    renderAll();
    paperReady({ turn: 1, opening: true });
  }

  function endTurn() {
    if (!state.game || state.anim) return;
    PN.endTurn(state.world, state.game);
    saveGame();
    renderAll();
    // The new turn's paper (the news of the last) waits as an icon on the map
    // while the turn's marches and battles play back (fx.js); then any units
    // in contact with the enemy come up for orders.
    paperReady({ turn: state.game.turn - 1, opening: false });
    playTurnFx(() => chooseRegime(() => showOffers(() => showOrders(false))));
  }

  // ---- A beaten nation's new government ----
  // Each nation that surrendered to us waits for us to decide how it is governed
  // from now on (see surrender.js). One dialog per nation, in turn; then `then`.
  function chooseRegime(then) {
    const world = state.world;
    const game = state.game;
    const next = game && (game.pendingRegime || []).find((p) => !PN.gone(world, p.nation));
    if (!next) {
      if (game) game.pendingRegime = [];
      if (then) then();
      return;
    }
    const X = world.nations[next.nation];
    const ours = world.nations[game.player].government;
    $('regime-title').textContent = X.name + ' Surrenders';
    $('regime-hint').textContent = X.name + ' has given up ' + (X.capital0 && X.capital0.cell !== X.capital.cell ? X.capital0.name + ' to us and now governs from ' + X.capital.name : 'the war')
      + '. As the victor, we decide what kind of government it will have. How it gets on with us follows from the choice.';
    const body = $('regime-body');
    body.textContent = '';
    const pick = (government) => {
      PN.imposeRegime(world, game, next.nation, government);
      $('regime').close();
      saveGame();
      renderAll();
      chooseRegime(then);
    };
    const option = (government, keep) => {
      const g = PN.GOVERNMENTS[government];
      const rel = PN.relation(government, ours);
      const tag = rel.type === 'kindred' ? 'Kindred to us' : rel.type === 'enemy' ? 'Our natural enemy' : 'Neutral toward us';
      return el('button', { type: 'button', class: 'regime-option' + (keep ? ' keep' : ''), onclick: () => pick(keep ? null : government), title: rel.reason || '' }, [
        el('strong', { text: keep ? 'Leave its ' + g.name.toLowerCase() + ' in place' : 'Install ' + (/^[aeiou]/i.test(g.name) ? 'an ' : 'a ') + g.name }),
        el('span', { class: 'tag tag-' + rel.type, text: tag }),
        el('small', { text: g.desc }),
      ]);
    };
    body.appendChild(option(X.government, true));
    for (const government of Object.keys(PN.GOVERNMENTS)) if (government !== X.government) body.appendChild(option(government, false));
    if (!$('regime').open) $('regime').showModal();
    body.scrollTop = 0;
  }

  // ---- Offers from abroad ----
  // New proposals from other nations (see pacts.js), shown once after the
  // turn. Unanswered ones stay on the nation's right-click menu until they lapse.
  let offersThen = null;
  function showOffers(then) {
    const world = state.world;
    const game = state.game;
    const fresh = game ? Object.keys(game.offers || {}).map(Number).filter((x) => game.offers[x].fresh) : [];
    if (!fresh.length) { if (then) then(); return; }
    for (const x of fresh) game.offers[x].fresh = false;
    saveGame();
    const body = $('offers-body');
    body.textContent = '';
    for (const x of fresh) {
      const s = PN.offerSummary(world, game, x);
      if (!s) continue;
      const card = el('div', { class: 'offer' }, [
        flag(world.nations[x]),
        el('strong', { text: s.title }),
        el('p', { text: s.text }),
        el('small', { text: 'They see us as ' + PN.opinionLabel(game.opinion[x]).toLowerCase() + ' (' + signed(game.opinion[x]) + '). The offer stands until turn ' + s.expires + '; turning it down costs ' + Math.abs(PN.PACTS.DECLINED) + ' of their opinion.' }),
      ]);
      const answer = (action) => {
        if (!PN.diplo(world, game, action, x)) return;
        saveGame();
        renderAll();
        card.classList.add('answered');
        actions.replaceChildren(el('span', { class: 'hint', text: action === 'acceptOffer' ? 'Accepted' : 'Declined' }));
        if (!fresh.some((k) => game.offers[k])) $('offers-close').textContent = 'Continue';
      };
      const actions = el('div', { class: 'offer-actions' }, [
        el('button', { type: 'button', class: 'primary', text: 'Accept', onclick: () => answer('acceptOffer') }),
        el('button', { type: 'button', text: 'Decline', onclick: () => answer('declineOffer') }),
      ]);
      card.appendChild(actions);
      body.appendChild(card);
    }
    $('offers-close').textContent = 'Decide later';
    offersThen = then || null;
    if (!$('offers').open) $('offers').showModal();
  }

  // The unread paper, if any, shown as a little newspaper in the map's corner.
  let unreadPaper = null;
  function paperReady(paper) {
    unreadPaper = paper;
    const icon = $('paper-icon');
    icon.hidden = !paper;
    if (paper) {
      // Restart the arrival animation for each new edition.
      icon.style.animation = 'none';
      void icon.offsetWidth;
      icon.style.animation = '';
      lastPaper = paper; // "Read the paper" in Dispatches offers it too
      $('reread').hidden = false;
    }
  }

  // ---- Turn animation ----
  let animDone = null;
  let animSkipClick = false;

  function playTurnFx(done) {
    const fx = PN.lastFx;
    PN.lastFx = null;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const player = reduce ? null : PN.createFxPlayer(state.world, fx, canSee);
    if (!player) return done();
    state.anim = player;
    animDone = done;
    $('end-turn').disabled = true;
    const start = performance.now();
    const step = (now) => {
      if (state.anim !== player) return;
      player.t = Math.max(0, now - start); // a frame's timestamp can predate `start`
      if (player.t >= player.duration) return finishTurnFx();
      try { paint(); } catch (err) { console.error(err); return finishTurnFx(); } // never let a drawing fault hold up the turn
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function finishTurnFx() {
    if (!state.anim) return;
    state.anim = null;
    $('end-turn').disabled = false;
    paint();
    const done = animDone;
    animDone = null;
    if (done) done();
  }

  // ---- Starting over ----
  const CHOOSE_ON_MAP = 'map';
  const RANDOM_NATION = 'random';

  function openNewGame() {
    const world = state.world;
    $('ng-warning').hidden = !state.game;
    $('ng-quit').hidden = !state.game;
    $('ng-same-label').textContent = 'This continent (' + world.continentName + ', ' + (world.nationCount0 || world.nations.length) + ' nations)';
    $('ng-count').value = $('count').value;
    $('ng-count-value').textContent = $('count').value;
    $('ng-seed').value = '';
    document.querySelector('input[name="ng-map"][value="same"]').checked = true;
    syncNewGame();
    $('ng-nation').value = CHOOSE_ON_MAP; // don't carry over last time's choice
    $('newgame').showModal();
  }

  // The nation list only makes sense for a continent we can already see.
  function syncNewGame() {
    const map = document.querySelector('input[name="ng-map"]:checked').value;
    $('ng-count-field').classList.toggle('off', map === 'same');
    $('ng-count').disabled = map === 'same';
    const select = $('ng-nation');
    const keep = select.value;
    select.textContent = '';
    select.appendChild(el('option', { value: CHOOSE_ON_MAP, text: map === 'same' ? 'Choose on the map' : 'Choose on the map once it is drawn' }));
    select.appendChild(el('option', { value: RANDOM_NATION, text: 'A random nation' }));
    if (map === 'same') {
      // Only the nations the continent was made with: any born in play go with the old game.
      for (const n of state.world.nations.slice(0, state.world.nationCount0 || state.world.nations.length).sort((a, b) => a.name.localeCompare(b.name))) {
        select.appendChild(el('option', { value: n.id, text: n.fullName + ' — ' + PN.GOVERNMENTS[n.government].name }));
      }
    }
    select.value = [...select.options].some((o) => o.value === keep) ? keep : CHOOSE_ON_MAP;
  }

  function startNewGame() {
    const map = document.querySelector('input[name="ng-map"]:checked').value;
    const pick = $('ng-nation').value;
    if (map === 'seed' && !$('ng-seed').value.trim()) { $('ng-seed').focus(); return; }
    if (map !== 'same') {
      const seed = map === 'seed' ? $('ng-seed').value.trim() : randomSeed();
      const count = $('ng-count').value;
      // A game already saved on that continent would otherwise be resumed.
      const key = 'pixelnations:game:' + seed + ':' + count;
      let saved = null;
      try { saved = localStorage.getItem(key); } catch (err) { /* no storage */ }
      if (saved && (seed !== state.world.seed || count !== $('count').value || !state.game) && !confirm('You have a saved game on the continent "' + seed + '". Start over and lose it?')) return;
      quitGame();
      try { localStorage.removeItem(key); } catch (err) { /* nothing to remove */ }
      $('seed').value = seed;
      $('count').value = count;
      $('count-value').textContent = count;
      $('newgame').close();
      generate();
    } else {
      quitGame();
      $('newgame').close();
    }
    const nations = state.world.nations;
    if (pick === RANDOM_NATION) playAs(nations[Math.floor(Math.random() * (state.world.nationCount0 || nations.length))].id);
    else if (pick !== CHOOSE_ON_MAP) playAs(+pick);
    else renderAll(); // the HUD now says to click a nation and choose "Play as"
  }

  // End the current game (if any) and return to exploring this continent.
  function quitGame() {
    if (!state.game) return;
    try { localStorage.removeItem(gameKey()); } catch (err) { /* nothing to remove */ }
    state.game = null;
    state.tool = null;
    lastPaper = null;
    paperReady(null);
    state.world.bases = [];
    state.world.units = [];
    state.world.extractors = [];
    if (state.replayTurn !== null) stopReplay();
    PN.resetBattleState(state.world); // give back captured ground and rebuild bridges
    renderAll();
  }

  // ---- The newspaper ----
  // Shown as each turn begins, reporting what happened during the turn before.
  // `opening` is the first edition, printed the moment the player takes charge.
  const PAPER_TITLES = ['Herald', 'Gazette', 'Courier', 'Chronicle', 'Observer', 'Dispatch', 'Standard', 'Post'];
  const NEWS_ORDER = { start: 0, union: 0, secession: 1, war: 1, covert: 1, reform: 1, disaster: 1, leader: 2, money: 2, trade: 3, diplomacy: 3, intel: 4, unrest: 5, tension: 6, military: 7 };
  let lastPaper = null;

  function showPaper(turn, opening) {
    const game = state.game;
    const world = state.world;
    if (!game) return;
    lastPaper = { turn, opening };
    const me = world.nations[game.player];
    const mine = (e) => e.nations.indexOf(me.id) !== -1;
    const news = game.log
      .filter((e) => e.turn === turn && (e.kind === 'start') === opening)
      .sort((a, b) => (mine(a) ? 0 : 1) - (mine(b) ? 0 : 1) || NEWS_ORDER[a.kind] - NEWS_ORDER[b.kind]);
    // Every story gets a black-and-white wire photo (see newsphotos.js): the lead a
    // large one under its headline, the first few others a thumbnail beside the text.
    let thumbs = 6;
    const photo = (e, size) => {
      const p = PN.newsPhoto(e, size);
      return el('figure', { class: 'news-photo ' + size }, [p.canvas, el('figcaption', { text: p.caption + (size === 'lead' ? ' (Wire photo)' : '') })]);
    };
    const article = (e, tag) => {
      const lead = tag === 'h2';
      const pic = lead ? photo(e, 'lead') : thumbs-- > 0 ? photo(e, 'thumb') : null;
      return el('article', { class: 'news-' + e.kind }, lead
        ? [el(tag, { text: e.headline || e.text }), pic, e.headline ? el('p', { text: e.text }) : null]
        : [pic, el(tag, { text: e.headline || e.text }), e.headline ? el('p', { text: e.text }) : null]);
    };

    const body = $('paper-body');
    body.textContent = '';
    body.appendChild(el('div', { class: 'masthead', text: 'The ' + me.capital.name + ' ' + PAPER_TITLES[me.id % PAPER_TITLES.length] }));
    body.appendChild(el('div', { class: 'dateline' }, [
      el('span', { text: opening ? 'First edition' : 'News of turn ' + turn }),
      el('span', { text: me.fullName }),
      el('span', { text: 'Continent of ' + world.continentName }),
    ]));

    if (news.length) {
      body.appendChild(el('div', { class: 'lead' }, [article(news[0], 'h2')]));
    } else {
      body.appendChild(el('div', { class: 'lead' }, [el('article', {}, [el('h2', { text: 'All Quiet Across ' + world.continentName }), el('p', { text: 'No riots, no incidents, no new works. Editors struggle to fill the page.' })])]));
    }
    const home = news.slice(1).filter(mine);
    const abroad = news.slice(1).filter((e) => !mine(e));
    const columns = el('div', { class: 'columns' });
    if (home.length) columns.appendChild(el('section', {}, [el('h3', { text: 'At home' })].concat(home.map((e) => article(e, 'h4')))));
    if (abroad.length) columns.appendChild(el('section', {}, [el('h3', { text: 'Abroad' })].concat(abroad.map((e) => article(e, 'h4')))));
    if (home.length || abroad.length) body.appendChild(columns);

    const b = PN.budget(world, game, me.id);
    const forces = world.units.filter((un) => un.nation === me.id).length;
    body.appendChild(el('div', { class: 'ledger' }, [
      el('strong', { text: 'The ledger' }),
      el('span', { text: 'Treasury ' + game.treasury[me.id].toLocaleString() }),
      el('span', { text: signed(b.net) + ' per turn' }),
      el('span', { text: 'Unrest ' + game.unrest[me.id] + ' (' + UNREST_LABEL[PN.unrestLevel(game.unrest[me.id])].toLowerCase() + ')' }),
      el('span', { text: forces + (forces === 1 ? ' unit' : ' units') + ' under arms' }),
      el('span', { text: 'World standing ' + signed(game.standing) + ' (' + PN.standingLabel(game.standing).toLowerCase() + (game.standing !== game.standingPrev && !opening ? ', ' + (game.standing > game.standingPrev ? 'up ' : 'down ') + Math.abs(game.standing - game.standingPrev) : '') + ')' }),
    ]));

    const dialog = $('paper');
    if (!dialog.open) dialog.showModal();
    body.scrollTop = 0;
    $('paper-close').focus();
  }

  // The strip above the map: whose turn it is and how the player is doing.
  function renderHud() {
    const game = state.game;
    document.body.classList.toggle('playing', !!game);
    for (const id of ['seed', 'reroll', 'count']) $(id).disabled = !!game;
    $('controls').querySelector('.primary').disabled = !!game;
    const info = $('hud-info');
    info.textContent = '';
    if (!game) {
      $('replay-open').hidden = true;
      info.appendChild(el('span', { class: 'bar-hint', text: 'Exploring. Click a nation, then choose “Play as” to start a game.' }));
      return;
    }
    const n = state.world.nations[game.player];
    const b = PN.budget(state.world, game, n.id);
    info.appendChild(el('strong', { class: 'turn', text: 'Turn ' + game.turn }));
    info.appendChild(el('button', { type: 'button', class: 'hud-nation', onclick: () => { if (state.selected !== n.id) select(n.id); }, title: 'Show your nation' }, [flag(n), el('span', { text: n.fullName })]));
    info.appendChild(el('span', { class: 'stat' }, [el('small', { text: 'Treasury' }), el('span', { text: game.treasury[n.id].toLocaleString() + '  (' + signed(b.net) + ' per turn)' })]));
    info.appendChild(el('span', { class: 'stat', title: 'Natural resource sales last turn (included in the treasury, not in the per-turn figure)' }, [el('small', { text: 'Resources' }), el('span', { text: '+' + (game.lastSales[n.id] || 0) + ' last turn' })]));
    info.appendChild(el('span', { class: 'stat' }, [el('small', { text: 'Unrest' }), unrestTag(n)]));
    info.appendChild(el('span', { class: 'stat', title: 'The average of what every other nation thinks of you' }, [el('small', { text: 'World standing' }), opinionTag(game.standing, PN.standingLabel(game.standing))]));
    const wars = Object.keys(game.war).map((id) => state.world.nations[id].name);
    $('replay-open').hidden = !game.borderLog.length;
    if (wars.length) info.appendChild(el('button', { type: 'button', class: 'mini', onclick: () => showOrders('manual'), text: 'Field orders', title: 'Review every unit in contact with the enemy' }));
    info.appendChild(el('button', {
      type: 'button', class: 'mini' + (game.autoCommand ? ' on' : ''), text: 'Auto-command: ' + (game.autoCommand ? 'on' : 'off'),
      title: 'When on, in wartime your garrisoned units take the field and every unit without a direct order picks its own targets: enemy forces nearby, then cities, bridges, bases, roads and coastline. A unit you give a direct order keeps it until you set it back to Auto.',
      onclick: () => { game.autoCommand = !game.autoCommand; saveGame(); renderAll(); },
    }));
    if (wars.length) info.appendChild(el('span', { class: 'stat' }, [el('small', { text: 'At war with' }), el('span', { class: 'tag tag-enemy', text: wars.join(', ') })]));
    const mine = state.world.units.filter((un) => un.nation === n.id);
    const count = (branch) => mine.filter((un) => un.branch === branch).length;
    info.appendChild(el('span', { class: 'stat' }, [el('small', { text: 'Forces' }), el('span', { text: count('army') + ' div · ' + count('naval') + ' fleets · ' + count('air') + ' wings' })]));
  }

  // Dispatches: what happened, newest turn first.
  function renderLog() {
    const game = state.game;
    const list = $('log');
    list.textContent = '';
    if (!game) return;
    let lastTurn = -1;
    for (const e of game.log.slice(-40).reverse()) {
      if (e.turn !== lastTurn) {
        list.appendChild(el('li', { class: 'log-turn', text: 'Turn ' + e.turn }));
        lastTurn = e.turn;
      }
      list.appendChild(el('li', { class: 'log-' + e.kind + (e.nations.indexOf(game.player) !== -1 ? ' mine' : ''), text: e.text }));
    }
    $('reread').hidden = !lastPaper;
  }

  // ---- Military bases ----
  function setTool(kind) {
    if (!isPlayer(state.zoom)) return;
    state.deploy = null;
    state.tool = state.tool === kind ? null : kind;
    canvas.style.cursor = 'default';
    $('tooltip').hidden = true;
    paint();
  }

  // ---- Diplomacy ----
  function opinionTag(value, label) {
    const tone = value <= -15 ? 'enemy' : value >= 15 ? 'kindred' : 'neutral';
    return el('span', { class: 'tag tag-' + tone, text: label + ' ' + signed(value) });
  }

  function diplo(action, target, arg) {
    if (action === 'union' && !confirm('Invite ' + state.world.nations[target].name + ' to join us? About ' + Math.round(PN.unionCase(state.world, state.game, target).chance * 100) + '% chance they accept.')) return;
    if (action === 'declareWar' && !confirm('Declare war on ' + state.world.nations[target].name + '? Embassies close, trade stops, and other nations will judge you for it.')) return;
    if (!PN.diplo(state.world, state.game, action, target, arg)) return;
    saveGame();
    renderAll();
    chooseRegime(); // a peace we won may leave a government to choose
  }

  // One diplomatic action as a right-click menu item: greyed with the reason
  // if unavailable. A short hint also shows as the item's note.
  function diploItem(label, action, target, arg, hint, note) {
    const verdict = PN.canDiplo(state.world, state.game, action, target, arg);
    const first = (hint || '').split(' · ')[0];
    return { label, hint, note: note !== undefined ? note : first.length <= 60 ? first : '', off: verdict.ok ? null : verdict.reason, run: () => diplo(action, target, arg) };
  }

  // Low | Standard | High style choice for a standing policy, as menu items.
  function policyItems(action, target, options, current) {
    return Object.keys(options).map((key) => {
      const o = options[key];
      const effect = 'trade ×' + o.trade + ' · their opinion ' + signed(o.opinion);
      if (key === current) return { label: o.label, on: true, note: 'current · ' + effect, run: () => {} };
      return diploItem(o.label, action, target, key, effect + (o.calm ? ' · eases unrest at home by ' + o.calm + ' if they back a minority of ours' : ''), effect);
    });
  }

  function agreementChips(id) {
    const pol = state.game.policy[id];
    const chips = [];
    if (state.game.war[id]) chips.push(['At war · score ' + signed(state.game.war[id].score), 'enemy']);
    if (PN.hasIntel(state.game, id)) chips.push(['Spy intelligence', 'neutral']);
    if (PN.covertRunning(state.game, id)) chips.push(['Covert operation', 'enemy']);
    if (pol.guarantee !== null && pol.guarantee !== undefined) chips.push(['Guaranteed vs ' + state.world.nations[pol.guarantee].name, 'kindred']);
    if (pol.exchange) chips.push(['Cultural exchange', 'kindred']);
    if ((state.game.talks[id] || 0) >= state.game.turn) chips.push(['In talks', 'neutral']);
    if (state.game.renounced[id]) chips.push(['Claim renounced', 'neutral']);
    if (pol.alliance) chips.push(['Allied', 'kindred']);
    if (pol.nonAggression) chips.push(['Non-aggression treaty', 'kindred']);
    if (pol.tradePact) chips.push(['Trade agreement', 'kindred']);
    if (pol.embassy) chips.push(['Embassy', 'neutral']);
    if (pol.embargo) chips.push(['Our embargo' + (pol.coalition.length ? ' +' + pol.coalition.length : ''), 'enemy']);
    if (state.game.embargoedBy[id]) chips.push(['Embargoes us', 'enemy']);
    return chips.map(([text, tone]) => el('span', { class: 'tag tag-' + tone, text }));
  }

  function peaceText(n) {
    const terms = PN.peaceTerms(state.world, state.game, n.id);
    const back = terms.reclaim ? ' and ' + (terms.kind === 'victory' ? 'we take back ' + terms.reclaim + ' cells of our land' : 'they take back ' + terms.reclaim + ' cells of theirs') : '';
    return terms.kind === 'victory' ? 'they would pay us ' + terms.amount + back : terms.kind === 'defeat' ? 'we would pay them ' + terms.amount + back : terms.kind === 'white' ? 'no terms either way' : 'they will not talk yet';
  }

  function warStatus(n) {
    const game = state.game;
    return el('span', { class: 'war-status' }, [
      el('span', { text: 'War score ' + signed(game.war[n.id].score) + ' · turn ' + (game.turn - game.war[n.id].since + 1) + ' of the war · peace now: ' + peaceText(n) }),
    ]);
  }

  // Demands on behalf of allies who lost land to this nation (rules in ultimatum.js).
  function ultimatumItems(n) {
    const world = state.world;
    const game = state.game;
    const U = PN.ULTIMATUM;
    const out = [];
    const u = game.ultimatums[n.id];
    const cb = game.casusBelli[n.id];
    if (u) {
      out.push(diploItem('Drop ultimatum', 'dropUltimatum', n.id, null, world.nations[u.ally].name + ' ' + U.ALLY_LET_DOWN + ' · everyone else ' + U.OTHERS_LET_DOWN, 'it runs to turn ' + u.deadline));
    } else if (cb) {
      out.push(diploItem('Let the ultimatum go', 'dropUltimatum', n.id, null, world.nations[cb.ally].name + ' ' + U.ALLY_LET_DOWN + ' · everyone else ' + U.OTHERS_LET_DOWN, 'war by turn ' + cb.until + ' would count as provoked'));
    }
    for (const w of PN.alliesWronged(world, game, n.id)) {
      if (u || cb) break;
      const Y = world.nations[w.ally];
      const chance = Math.round(PN.returnChance(world, game, n.id, w.ally) * 100);
      out.push(diploItem('Demand return of ' + Y.name + "'s land", 'demandReturn', n.id, w.ally,
        'Our ally ' + Y.name + ' lost ' + w.cells.length + ' cells to them in war · about ' + chance + '% chance they hand it back now (better the stronger we and ' + Y.name + ' are beside them) · if not, an ultimatum: ' + U.ULTIMATUM_TURNS + ' turns to comply, then war on them counts as provoked and ' + Y.name + ' joins it · their opinion ' + U.DEMAND_OPINION + ', tension +' + U.DEMAND_TENSION, 'about ' + chance + '% chance they hand it back'));
    }
    return out;
  }

  // Where an ultimatum stands, for the Diplomacy tab.
  function ultimatumStatus(n) {
    const world = state.world;
    const game = state.game;
    const u = game.ultimatums[n.id];
    const cb = game.casusBelli[n.id];
    if (u) return 'Our ultimatum over ' + world.nations[u.ally].name + "'s land runs to turn " + u.deadline + '. Massing forces on their border makes them likelier to give in.';
    if (cb) return 'They ignored our ultimatum. Declare war by turn ' + cb.until + ' and it counts as provoked, with ' + world.nations[cb.ally].name + ' fighting beside us.';
    return '';
  }

  // Ways to win back a nation that has turned against us (rules in peacemaking.js).
  // Only the options that apply to this nation are shown.
  function reconcileItems(n) {
    const world = state.world;
    const game = state.game;
    const K = PN.PEACE;
    const pol = game.policy[n.id];
    const out = [];
    const pctOf = (p) => Math.round(p * 100) + '%';
    if (game.opinion[n.id] < 0 && !game.war[n.id]) {
      const mediators = PN.mediators(world, game, n.id).slice(0, 3);
      if (mediators.length) {
        for (const m of mediators) out.push(diploItem('Talks via ' + world.nations[m.id].name + ' · ' + K.MEDIATE_COST, 'mediate', n.id, m.id, pctOf(m.chance) + ' chance: their opinion +' + K.MEDIATE_GAIN + ', tension ' + K.MEDIATE_TENSION + ', any embargo of theirs lifted and none imposed for ' + K.TALKS_TURNS + ' turns', pctOf(m.chance) + ' chance · their opinion +' + K.MEDIATE_GAIN));
      } else {
        out.push({ label: 'Talks via a go-between', off: 'No go-between: we need a nation that likes us (' + K.MEDIATOR_AT + '+) and is no rival of theirs', run: () => {} });
      }
    }
    for (const amount of Object.keys(K.RELIEF)) {
      out.push(diploItem('Disaster relief · ' + amount, 'relief', n.id, +amount, 'Humanitarian aid, let through even under embargo · their opinion +' + PN.reliefGain(game, n.id, amount) + ' (more the worse their unrest' + (PN.disasterAidBonus(game, n.id) > 1 ? ', doubled after the disaster that just struck them' : '') + ') · eases their unrest', 'their opinion +' + PN.reliefGain(game, n.id, amount) + ' · eases their unrest'));
    }
    if ((game.grudge[n.id] || 0) > 0) out.push(diploItem('Settle grievances · ' + PN.settleCost(game, n.id), 'settle', n.id, null, 'Pay compensation to wipe out their grudge (' + game.grudge[n.id] + ') · their opinion +' + K.SETTLE_GAIN));
    out.push(pol.exchange
      ? diploItem('End exchange', 'endExchange', n.id, null, 'Currently worth ' + signed(PN.exchangeWarmth(game, n.id)) + ' to their opinion')
      : diploItem('Cultural exchange', 'exchange', n.id, null, K.EXCHANGE_UPKEEP + ' per turn · their opinion grows +1 every ' + K.EXCHANGE_TURNS_PER_POINT + ' turns, up to +' + K.EXCHANGE_MAX + ' · they accept unless below ' + K.EXCHANGE_ACCEPT));
    if (game.renounced[n.id]) out.push(diploItem('Revive our claim', 'reviveClaim', n.id, null, 'Their opinion ' + K.REVIVE));
    else if (world.claimOn[game.player][n.id]) out.push(diploItem('Renounce our claim', 'renounceClaim', n.id, null, 'Give up our claim on their ' + world.groups[world.nations[game.player].majority].name + ' lands · eases their wariness and border tension · unrest at home +' + K.RENOUNCE_PRIDE + ', and +' + K.RENOUNCE_UNREST + ' while it stands'));
    const kin = PN.kinLand(world, game, n.id);
    if (kin.length >= K.CEDE_MIN_CELLS && !game.war[n.id]) out.push(diploItem('Cede ' + world.groups[n.majority].name + ' lands', 'cedeKin', n.id, null, 'Hand over ' + kin.length + ' cells of ours by their border where their people live · their opinion +' + PN.cedeOpinion(kin.length) + ' · unrest at home +' + K.CEDE_PRIDE));
    const taken = PN.capturedFrom(world, game, n.id);
    if (taken.length && !game.war[n.id]) out.push(diploItem('Return conquered land', 'returnLand', n.id, null, 'Give back ' + taken.length + ' cells we took from them in war · their opinion +' + PN.cedeOpinion(taken.length) + ' · others approve · unrest at home +' + K.RETURN_PRIDE));
    if (pol.guarantee !== null && pol.guarantee !== undefined) {
      out.push(diploItem('Withdraw guarantee', 'endGuarantee', n.id, null, 'Their opinion ' + K.GUARANTEE_BREAK + ' · everyone else ' + K.GUARANTEE_BREAK_OTHERS));
    } else {
      for (const y of PN.guaranteeTargets(world, game, n.id)) out.push(diploItem('Guarantee vs ' + world.nations[y].name, 'guarantee', n.id, y, 'Promise to defend them against their rival ' + world.nations[y].name + ' · their opinion +' + K.GUARANTEE + ' · ' + world.nations[y].name + ' ' + K.GUARANTEE_AGAINST + ', and our tension with it +' + K.GUARANTEE_TENSION));
    }
    return out;
  }

  // At home: self-rule for our minorities, and changing our own government.
  function domesticPanel() {
    const world = state.world;
    const game = state.game;
    const K = PN.PEACE;
    const me = world.nations[game.player];
    const group = (title, children) => el('div', { class: 'diplo-row' }, [el('small', { text: title })].concat(children));
    const rows = [];
    for (const m of PN.autonomyCandidates(world, game)) {
      const name = world.groups[m.id].name;
      const kin = world.nations.filter((x) => x.id !== me.id && x.majority === m.id).map((x) => x.name);
      const on = !!game.autonomy[m.id];
      const button = el('button', {
        type: 'button',
        text: (on ? 'Revoke' : 'Grant') + ' autonomy',
        title: on ? 'Their kin abroad ' + K.AUTONOMY_REVOKE + ' · unrest at home +' + K.AUTONOMY_REVOKE_UNREST
          : 'We give up ' + Math.round(K.AUTONOMY_TAX * 100) + '% of the taxes from their ' + Math.round(m.share * 100) + '% of the land · eases the unrest they cause' + (kin.length ? ' · pleases ' + kin.join(', ') : ''),
        onclick: () => { if (PN.setAutonomy(world, game, m.id, !on)) { saveGame(); renderAll(); } },
      });
      rows.push(group(name + ' (' + Math.round(m.share * 100) + '%)', [on ? el('span', { class: 'tag tag-kindred', text: 'Self-governing' }) : null, button].filter(Boolean)));
    }
    if (!rows.length) rows.push(el('p', { class: 'hint', text: 'No minority of ours is large enough to be granted self-rule.' }));

    const govs = Object.keys(PN.GOVERNMENTS).filter((g) => g !== me.government);
    const pick = govs.indexOf(state.reformPick) === -1 ? govs[0] : state.reformPick;
    const preview = PN.reformPreview(world, game, pick);
    const verdict = PN.canReform(world, game, pick);
    const select = el('select', { onchange: (e) => { state.reformPick = e.target.value; renderAll(); } },
      govs.map((g) => { const o = el('option', { value: g, text: PN.GOVERNMENTS[g].name }); if (g === pick) o.selected = true; return o; }));
    const go = el('button', {
      type: 'button',
      text: 'Proclaim · ' + K.REFORM_COST,
      title: 'Unrest at home +' + K.REFORM_UNREST + ' · nations governed as we are now feel abandoned (' + K.REFORM_BETRAYAL + ') · our minorities may look elsewhere if we stop governing their way' + (verdict.ok ? '' : '\n' + verdict.reason),
      onclick: () => { if (confirm('Change our government to ' + PN.GOVERNMENTS[pick].name + '?') && PN.reform(world, game, pick)) { saveGame(); renderAll(); } },
    });
    go.disabled = !verdict.ok;
    rows.push(group('Government', [el('span', { class: 'covert' }, [select, go, el('span', { class: 'hint', text: preview.gain + ' nations would warm to us, ' + preview.loss + ' would cool' })])]));
    return el('div', { class: 'diplomacy' }, rows);
  }

  // ---- Natural disasters (rules in disasters.js) ----
  const disasterCode = (type) => el('span', { class: 'disaster-code', style: 'background:' + PN.DISASTERS[type].color, text: PN.DISASTERS[type].code });

  // What a nation's land is prone to, what has struck it lately, and (for us) relief.
  function hazardsSection(n) {
    const world = state.world;
    const game = state.game;
    const D = PN.DISASTER;
    const out = [];
    const profile = PN.hazardProfile(world, n.id);
    if (!profile.length) out.push(el('p', { class: 'hint', text: 'Little to fear: no kind of natural disaster is likely here.' }));
    else {
      out.push(el('div', { class: 'hazards' }, profile.map((h) => {
        const T = PN.DISASTERS[h.type];
        return el('span', { class: 'hazard-chip ' + h.level, title: T.plural + ' strike ' + T.why + '. Here, about once every ' + h.every + ' turns.' }, [el('i', { style: 'background:' + T.color }), el('span', { text: T.plural + ' · 1 in ' + h.every })]);
      })));
    }
    if (!game) return out;
    if (game.rebuild[n.id] > 0 && (isPlayer(n.id) || knowsMoney(n.id))) {
      out.push(el('p', { class: 'hint', text: 'Rebuilding: ' + game.rebuild[n.id] + ' still to pay, ' + (game.treasury[n.id] <= 0 ? 'stalled while the treasury is empty' : PN.rebuildCost(game, n.id) + ' this turn') + '.' }));
    }
    const struck = game.disasters.filter((d) => game.turn - d.turn <= 12 && d.hits.some((h) => h.nation === n.id)).reverse();
    if (!struck.length) return out;
    out.push(el('ul', { class: 'rows' }, struck.map((d) => {
      const h = d.hits.find((x) => x.nation === n.id);
      const bits = [D.MAG_LABEL[d.mag] + ' (' + d.scale + ')', 'turn ' + d.turn];
      if (h.lost) bits.push(h.lost.toLocaleString() + ' people lost');
      if (h.works) bits.push(h.works + (h.works === 1 ? ' extractor' : ' extractors') + ' knocked out');
      if (h.bridges) bits.push(h.bridges + (h.bridges === 1 ? ' bridge' : ' bridges') + ' lost');
      bits.push('damage ' + h.damage);
      if (h.relieved) bits.push(h.aided ? 'relieved with our aid' : 'relief under way');
      const row = [disasterCode(d.type), el('span', { class: 'row-name' }, [el('span', { text: d.title }), el('small', { text: bits.join(' · ') })])];
      const fresh = game.turn - d.turn <= D.RELIEF_WINDOW;
      if (isPlayer(n.id) && fresh && !h.relieved) {
        const v = PN.canRelieve(world, game, d.id);
        const b = el('button', {
          type: 'button', class: 'mini', text: 'Fund relief · ' + PN.reliefCost(d),
          title: 'Shelter, food and clearing the wreckage: unrest −' + Math.round(h.unrest / 2) + ' at once, the lingering distress lifts, and the displaced come home faster for ' + D.RECOVERY_TURNS + ' turns. Can be sent for ' + (D.RELIEF_WINDOW - (game.turn - d.turn) + 1) + ' more turns.' + (v.ok ? '' : '\n' + v.reason),
          onclick: () => act(() => PN.relieve(world, game, d.id)),
        });
        b.disabled = !v.ok;
        row.push(b);
      } else if (!isPlayer(n.id) && fresh && !h.aided) {
        row.push(el('span', { class: 'tag tag-kindred', title: 'Relief we send now (Diplomacy, under Reconcile) counts ' + D.AID_BONUS + '× in their eyes and does the work of their own relief effort', text: 'Aid welcome' }));
      }
      return el('li', { class: 'row static' }, row);
    })));
    return out;
  }

  // ---- Natural resources (rules in resources.js) ----
  const HOARD = 1e9; // "keep everything" (saves can't hold Infinity)
  const resChip = (r) => el('span', { class: 'res-chip', style: 'background:' + PN.RESOURCES[r].color, text: PN.RESOURCES[r].code });
  const money1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
  function act(fn) { if (fn()) { saveGame(); renderAll(); } }

  // Buying from and selling to one other nation, and supply contracts with it:
  // a right-click menu section per resource.
  function tradeSections(n) {
    const world = state.world;
    const game = state.game;
    const blocked = PN.canTradeWith(world, game, n.id);
    if (blocked) return [{ title: 'Trade', items: [{ label: 'No trade', off: blocked, run: () => {} }] }];
    const out = [];
    for (const r of PN.RESOURCE_IDS) {
      const R = PN.RESOURCES[r];
      const want = PN.want(world, game, n.id, r);
      const canSell = PN.canSellTo(world, game, n.id, r);
      const canBuy = PN.canBuyFrom(world, game, n.id, r);
      const contract = game.contracts.find((c) => c.to === n.id && c.type === r);
      if (!want && !contract && !canBuy) continue;
      const items = [];
      if (want) {
        items.push({
          label: 'Sell ' + (canSell ? canSell + ' ' : '') + '@ ' + money1(PN.sellPrice(game, n.id, r)),
          note: 'they need ' + want + ' a turn · we hold ' + Math.floor(game.stock[game.player][r]),
          hint: 'They will take up to ' + Math.floor(game.appetite[n.id][r]) + ' now',
          off: canSell ? null : 'We have none they will take',
          run: () => act(() => PN.sellTo(world, game, n.id, r, canSell)),
        });
        if (!contract) {
          const terms = PN.contractTerms(world, game, n.id, r);
          items.push({
            label: 'Supply deal · ' + terms.qty + ' a turn',
            note: terms.turns + ' turns at ' + terms.price + ' a unit · their opinion +' + PN.TRADE.CONTRACT_OPINION,
            hint: 'A fixed price for the whole deal. Falling short angers them',
            off: verdictOff(PN.canContract(world, game, n.id, r)),
            run: () => act(() => PN.signContract(world, game, n.id, r)),
          });
        }
      }
      if (canBuy) {
        const qty = Math.min(10, canBuy);
        items.push({ label: 'Buy ' + qty + ' @ ' + money1(PN.buyPrice(game, n.id, r)), note: 'they have ' + Math.floor(game.stock[n.id][r]) + ' to spare', run: () => act(() => PN.buyFrom(world, game, n.id, r, qty)) });
      }
      out.push({ title: R.name + (contract ? ' · we supply ' + contract.qty + ' a turn' : ''), items });
    }
    if (!out.length) out.push({ title: 'Trade', items: [{ label: 'Nothing to trade', off: 'They need nothing we could supply, and have nothing spare', run: () => {} }] });
    return out;
  }

  // What trade there is with them, for the Diplomacy tab.
  function tradeInfo(n) {
    const world = state.world;
    const game = state.game;
    const blocked = PN.canTradeWith(world, game, n.id);
    if (blocked) return [el('span', { class: 'hint', text: blocked })];
    const rows = [];
    for (const r of PN.RESOURCE_IDS) {
      const want = PN.want(world, game, n.id, r);
      const canBuy = PN.canBuyFrom(world, game, n.id, r);
      const contract = game.contracts.find((c) => c.to === n.id && c.type === r);
      const said = [];
      if (contract) said.push('we supply ' + contract.qty + ' a turn');
      if (want) said.push('they need ' + want + ' a turn @ ' + money1(PN.sellPrice(game, n.id, r)));
      if (canBuy) said.push(Math.floor(game.stock[n.id][r]) + ' for sale @ ' + money1(PN.buyPrice(game, n.id, r)));
      if (said.length) rows.push(el('div', { class: 'trade-line' }, [resChip(r), el('span', { class: 'hint', text: said.join(' · ') })]));
    }
    if (!rows.length) rows.push(el('span', { class: 'hint', text: 'Nothing to trade: they need nothing we could supply, and have nothing spare' }));
    return rows;
  }

  function resourcesSection(n) {
    const world = state.world;
    const game = state.game;
    const box = [];
    const deposits = world.deposits.filter((d) => d.cells.some((c) => world.owner[c] === n.id));
    const works = world.extractors.filter((e) => e.nation === n.id);
    if (!deposits.length) box.push(el('p', { class: 'hint', text: 'No natural resources within its borders.' }));
    else {
      box.push(el('ul', { class: 'rows' }, deposits.map((d) => {
        const used = PN.extractorsOn(world, d.id);
        const left = game ? Math.floor(game.reserves[d.id]) : d.max;
        return el('li', { class: 'row static' }, [
          resChip(d.type),
          el('span', { class: 'row-name' }, [
            el('span', { text: PN.RESOURCES[d.type].name + ' · ' + d.cells.length + ' cells' }),
            el('small', { text: (left < 1 ? 'Worked out' : left + ' in the ground') + ' · ' + used.length + ' of ' + PN.extractorSlots(d) + (PN.extractorSlots(d) === 1 ? ' working' : ' workings') + (PN.RESOURCES[d.type].regrow ? ' · regrows' : '') }),
          ]),
        ]);
      })));
    }
    if (works.length) {
      box.push(el('ul', { class: 'rows' }, works.map((e) => el('li', { class: 'row static' }, [
        el('span', { class: 'extract-mark', style: 'background:' + PN.RESOURCES[e.type].color }),
        el('span', { class: 'row-name' }, [
          el('span', { text: e.name }),
          el('small', { text: PN.EXTRACTORS[e.type].label + ' · ' + (e.building > 0 ? 'ready in ' + e.building + (e.building === 1 ? ' turn' : ' turns') : game ? PN.extractorOutput(world, game, e) + ' a turn' : '') + ' · upkeep ' + PN.EXTRACTORS[e.type].upkeep }),
        ]),
        isPlayer(n.id) ? el('button', { type: 'button', class: 'remove', title: 'Close the ' + e.name + ' (no refund)', 'aria-label': 'Close ' + e.name, onclick: () => { PN.removeExtractor(world, e.id); saveGame(); renderAll(); }, text: '×' }) : null,
      ]))));
    } else if (isPlayer(n.id) && deposits.length) {
      box.push(el('p', { class: 'hint', text: 'Zoom in and use “+ Extractor” on a deposit to start harvesting it.' }));
    }
    if (!game) return box;

    if (isPlayer(n.id)) {
      // Our stockpile and the world market.
      const prod = PN.production(world, game, n.id);
      const table = el('table', { class: 'stock' }, [el('tr', {}, ['', 'Stock', 'Per turn', 'Market', 'Each turn', ''].map((h) => el('th', { text: h })))]);
      for (const r of PN.RESOURCE_IDS) {
        const stock = Math.floor(game.stock[n.id][r]);
        const p = PN.marketPrice(game, r);
        const keep = el('select', { title: 'What happens to this resource at the end of each turn, after supply deals are met', onchange: (e) => { game.keep[r] = +e.target.value; saveGame(); renderAll(); } },
          [[0, 'Sell all'], [20, 'Keep 20'], [50, 'Keep 50'], [HOARD, 'Hoard']].map(([v, t]) => { const o = el('option', { value: v, text: t }); if (game.keep[r] === v) o.selected = true; return o; }));
        const sellAll = el('button', { type: 'button', class: 'mini', text: 'Sell now', title: 'Sell all ' + stock + ' on the world market for about ' + PN.marketQuote(game, r, stock) + ' (big sales push the price down)', onclick: () => act(() => { const m = PN.sellToMarket(world, game, n.id, r, stock); game.sales[n.id] += m; return m; }) });
        sellAll.disabled = !stock;
        table.appendChild(el('tr', {}, [
          el('td', {}, [resChip(r), el('span', { text: ' ' + PN.RESOURCES[r].name })]),
          el('td', { text: String(stock) }),
          el('td', { text: prod[r] ? '+' + prod[r] : '—' }),
          el('td', { text: money1(p), title: 'Base price ' + PN.RESOURCES[r].price + ' · falls when the market is flooded, rises for oil and iron in wartime' }),
          el('td', {}, [keep]),
          el('td', {}, [sellAll]),
        ]));
      }
      box.push(el('h4', { text: 'Stockpile and world market' }));
      box.push(table);
      if (game.contracts.length) {
        box.push(el('h4', { text: 'Supply deals' }));
        box.push(el('ul', { class: 'rows' }, game.contracts.map((c) => el('li', { class: 'row static' }, [
          resChip(c.type),
          el('span', { class: 'row-name' }, [
            el('span', { text: world.nations[c.to].name + ': ' + c.qty + ' a turn @ ' + c.price }),
            el('small', { text: c.turnsLeft + (c.turnsLeft === 1 ? ' turn' : ' turns') + ' left' + (c.missed ? ' · last delivery short!' : '') }),
          ]),
          el('button', { type: 'button', class: 'remove', title: 'Break the deal (their opinion ' + PN.TRADE.CONTRACT_BREAK + ')', 'aria-label': 'Break deal', onclick: () => act(() => PN.cancelContract(world, game, c.id)), text: '×' }),
        ]))));
      }
    } else if (knows(n.id) || game.policy[n.id].embassy) {
      const held = PN.RESOURCE_IDS.filter((r) => game.stock[n.id][r] >= 1);
      if (held.length) box.push(el('p', { class: 'hint', text: 'Stockpile: ' + held.map((r) => Math.floor(game.stock[n.id][r]) + ' ' + PN.RESOURCES[r].name.toLowerCase()).join(', ') }));
    }
    return box;
  }

  // Fomenting revolution (rules in covert.js): the operation under way, for the Diplomacy tab.
  function covertStatus(n) {
    const world = state.world;
    const game = state.game;
    const running = PN.covertRunning(game, n.id);
    if (!running) return null;
    const aim = running.kind === 'revolt' ? PN.GOVERNMENTS[running.backing].name.toLowerCase() + ' revolution' : 'arming the ' + world.groups[running.backing].name;
    return el('span', { class: 'covert' }, [
      el('span', { text: 'Operation ' + PN.covertName(running) + ' · ' + aim + ' · comes to a head in ' + running.turnsLeft + (running.turnsLeft === 1 ? ' turn' : ' turns') + ' · ' + PN.COVERT.UPKEEP + ' per turn' }),
      el('span', { class: 'hint', text: Math.round(PN.exposeChance(world, game, n.id) * 100) + '% chance each turn of being exposed · ' + PN.covertOddsText(game, n.id, PN.covertOdds(world, game, n.id, running.kind, running.backing)) }),
    ]);
  }

  // ...and the faction or people to back, for the right-click menu.
  function covertItems(n) {
    const world = state.world;
    const game = state.game;
    const C = PN.COVERT;
    const running = PN.covertRunning(game, n.id);
    if (running) return [{ label: 'Call off Operation ' + PN.covertName(running), note: 'the money spent is lost', run: () => act(() => PN.abortCovert(world, game, n.id)) }];
    const options = PN.covertOptions(world, game, n.id);
    if (!options.length) return [{ label: 'Back a revolution', off: 'No faction or people here to back', run: () => {} }];
    const exposure = Math.round(PN.exposeChance(world, game, n.id) * 100) + '% a turn of exposure';
    return options.map((o) => ({
      label: o.label,
      note: PN.covertOddsText(game, n.id, o.odds) + ' · ' + exposure,
      hint: o.note + '\nCosts ' + C.COST + ' now and ' + C.UPKEEP + ' per turn for ' + C.TURNS + ' turns. Raises their unrest while it runs. If exposed, they and the rest of the world turn on us. Even success may not go our way',
      off: verdictOff(PN.canCovert(world, game, n.id, o.kind, o.backing)),
      run: () => act(() => PN.launchCovert(world, game, n.id, o.kind, o.backing)),
    }));
  }

  // Inviting a neighbour to join us (rules in union.js): the offer, and the
  // case for it as they see it, grouped by ideals, peoples, goals and trust.
  const UNION_GROUPS = { ideals: 'Ideals', peoples: 'Peoples', goals: 'Shared goals', trust: 'Trust' };
  function unionItem(n) {
    const world = state.world;
    const game = state.game;
    if (world.nations[game.player].neighbors.indexOf(n.id) === -1) return null;
    const k = PN.unionCase(world, game, n.id);
    const cost = PN.unionCost(world, n.id);
    return diploItem('Propose union · ' + cost, 'union', n.id, null,
      'Invite ' + n.name + ' to join us. If they accept, their land, cities, forces, bases and treasury become ours · a refusal costs ' + Math.round(cost / 4) + ', sours them a little (' + PN.UNION.REFUSED + ') and we must wait ' + PN.UNION.COOLDOWN + ' turns to ask again',
      k.chance ? Math.round(k.chance * 100) + '% chance they accept' : 'case ' + k.total + ' of ' + PN.UNION.ACCEPT + ' needed');
  }

  function unionInfo(n) {
    const world = state.world;
    const game = state.game;
    if (world.nations[game.player].neighbors.indexOf(n.id) === -1) return [el('span', { class: 'hint', text: 'Only a neighbour can join us' })];
    const k = PN.unionCase(world, game, n.id);
    const rows = [];
    for (const g of Object.keys(UNION_GROUPS)) {
      const fs = k.factors.filter((f) => f.group === g);
      if (!fs.length) continue;
      rows.push(el('li', { class: 'group' }, [el('span', { text: UNION_GROUPS[g] })]));
      for (const f of fs) rows.push(el('li', {}, [el('span', { text: f.label }), el('strong', { class: f.value < 0 ? 'neg' : 'pos', text: signed(f.value) })]));
    }
    rows.push(el('li', { class: 'total' }, [el('span', { text: 'The case for union (needs ' + PN.UNION.ACCEPT + ')' }), el('strong', { text: signed(k.total) })]));
    const blocked = k.blockers.filter((b) => !/^Not enough in common/.test(b));
    if (blocked.length) rows.push(el('li', { class: 'blockers' }, [el('span', { text: 'Standing in the way: ' + blocked.join('; ') })]));
    return [
      el('span', { class: 'hint', text: k.chance ? Math.round(k.chance * 100) + '% chance they accept' : k.total >= PN.UNION.ACCEPT ? 'Not possible yet' : 'Case ' + k.total + ' of ' + PN.UNION.ACCEPT + ' needed' }),
      el('details', { class: 'why union-case' }, [el('summary', { text: 'Would they join us?' }), el('ul', {}, rows)]),
    ];
  }

  // The agreements one nation has made with the others (see pacts.js).
  function pactsText(n) {
    const world = state.world;
    const game = state.game;
    const names = (kind) => PN.aiPartners(game, n.id, kind).filter((o) => !PN.gone(world, o)).map((o) => world.nations[o].name);
    const allies = names('alliance');
    const trade = names('trade');
    if (!allies.length && !trade.length) return 'No agreements with other nations';
    return [allies.length ? 'Allied with ' + allies.join(', ') : '', trade.length ? 'trades with ' + trade.join(', ') : ''].filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase());
  }

  // Where we stand with one other nation. What we can do about it is on the
  // map's right-click menu.
  function diplomacyPanel(n) {
    const game = state.game;
    const D = PN.DIPLOMACY;
    const pol = game.policy[n.id];
    const op = game.opinion[n.id];
    const settles = PN.opinionBaseline(state.world, game, n.id);
    const group = (title, children) => el('div', { class: 'diplo-row' }, [el('small', { text: title })].concat(children));
    return el('div', { class: 'diplomacy' }, [
      el('div', { class: 'diplo-row' }, [
        el('small', { text: 'Sees us as' }),
        opinionTag(op, PN.opinionLabel(op)),
        el('span', { class: 'hint', text: settles === op ? 'steady' : 'heading for ' + signed(settles) }),
      ]),
      el('div', { class: 'chips' }, agreementChips(n.id)),
      el('details', { class: 'why' }, [
        el('summary', { text: 'Why they feel this way' }),
        el('ul', {}, PN.opinionFactors(state.world, game, n.id).map((f) =>
          el('li', {}, [el('span', { text: f.label }), el('strong', { class: f.value < 0 ? 'neg' : 'pos', text: signed(f.value) })])
        ).concat([el('li', { class: 'total' }, [el('span', { text: 'Settles at' }), el('strong', { text: signed(settles) })])])),
      ]),
      el('p', { class: 'hint diplo-howto', text: 'Right-click ' + n.name + ' on the map for every diplomatic action: embassy, aid, treaties, trade, amends, pressure, covert work and war.' }),
      group('Tariffs', [el('span', { text: D.TARIFFS[pol.tariff].label })]),
      group('Border', [el('span', { text: D.BORDERS[pol.borders].label })]),
      group('Trade income', [el('span', { text: '+' + PN.tradeWith(state.world, game, n.id) + ' per turn' })]),
      group('Resources', [el('div', { class: 'trade-lines' }, tradeInfo(n))]),
      group('Union', unionInfo(n)),
      game.offers && game.offers[n.id] ? group('Their offer', [el('span', { class: 'hint', text: PN.offerSummary(state.world, game, n.id).title + ', until turn ' + game.offers[n.id].expires + '. Right-click them to answer.' })]) : null,
      group('Their pacts', [el('span', { class: 'hint', text: pactsText(n) })]),
      ultimatumStatus(n) ? group('Ultimatum', [el('span', { class: 'hint', text: ultimatumStatus(n) })]) : null,
      covertStatus(n) ? group('Revolution', [covertStatus(n)]) : null,
      game.war[n.id] ? group('War', [warStatus(n)]) : null,
    ]);
  }

  // The player's own nation: how each of the others sees them.
  function relationsSummary() {
    const world = state.world;
    const others = world.nations.filter((o) => !isPlayer(o.id) && !PN.gone(world, o.id)).sort((a, b) => state.game.opinion[b.id] - state.game.opinion[a.id]);
    return el('ul', { class: 'rows' }, others.map((o) =>
      el('li', {}, [
        el('button', { type: 'button', class: 'row', onclick: () => select(o.id) }, [
          flag(o),
          el('span', { class: 'row-name' }, [el('span', { text: o.name }), el('span', { class: 'chips' }, agreementChips(o.id))]),
          opinionTag(state.game.opinion[o.id], PN.opinionLabel(state.game.opinion[o.id])),
        ]),
      ])
    ));
  }

  // ---- What the player knows ----
  // Another nation's treasury and budget need an embassy or a spy; the units
  // in its bases need a spy. Its units in the field are seen only when they
  // are close to our border (or with a spy's help).
  const knows = (id) => !state.game || isPlayer(id) || PN.hasIntel(state.game, id);
  const knowsMoney = (id) => knows(id) || state.game.policy[id].embassy;
  const canSee = (un) => knows(un.nation) || (un.near || []).some((n) => n.id === state.game.player)
    // Armies fighting on enemy soil in other nations' wars are in the news, and on the map.
    || (un.pos !== null && un.pos !== undefined && un.nation !== state.game.player && PN.hostile(state.game, un.nation, state.world.owner[un.pos]) && state.world.owner[un.pos] !== state.game.player)
    || (un.pos !== null && un.pos !== undefined && PN.hostile(state.game, un.nation, state.game.player) && state.world.units.some((mine) => mine.nation === state.game.player && mine.pos !== null && mine.pos !== undefined
      && Math.pow((mine.pos % state.world.W) - (un.pos % state.world.W), 2) + Math.pow(((mine.pos / state.world.W) | 0) - ((un.pos / state.world.W) | 0), 2) <= 64));
  state.canSee = canSee;

  // ---- Deployment ----
  // Pick up a unit to place it: the next click on the close-up sets it down.
  function startDeploy(unitId) {
    state.tool = null;
    state.deploy = state.deploy === unitId ? null : unitId;
    canvas.style.cursor = 'default';
    if ($('orders').open) $('orders').close();
    if (state.deploy && state.zoom < 0) zoomTo(state.game.player); // any close-up will do: war may take us abroad
    else renderAll();
  }

  // ---- Standing orders ----
  const inField = (un) => un.pos !== null && un.pos !== undefined;
  const atWarNow = () => !!state.game && Object.keys(state.game.war).length > 0;
  const stars = (un) => '★'.repeat(PN.unitLevel(un));

  function giveOrder(unitId, order) {
    const world = state.world;
    const un = world.units.find((x) => x.id === unitId);
    if (!un) return;
    let blow = false;
    if (order === 'retreat') {
      const bridges = PN.bridgesOnRetreat(world, state.game, un);
      if (bridges) blow = confirm('The way back to base crosses ' + bridges + (bridges === 1 ? ' bridge' : ' bridges') + '.\n\nDemolish ' + (bridges === 1 ? 'it' : 'them') + ' behind the ' + un.name + '? Pursuers will have to ford the river, and so will anyone else, until someone rebuilds ' + (bridges === 1 ? 'it' : 'them') + '.\n\nOK = demolish, Cancel = leave standing.');
    }
    if (order === 'surrender' && !confirm('Surrender the ' + un.name + '? The unit will be lost for good.')) return;
    if (!PN.setOrder(world, state.game, unitId, order, blow)) return;
    if (state.deploy === unitId) state.deploy = null;
    saveGame();
    renderAll();
    if ($('orders').open) showOrders(true);
  }

  function unitStatus(un) {
    if (un.type === 'bomber') {
      const c = missionCity(un);
      const auto = un.order === 'auto' || (!un.manual && state.game.autoCommand);
      if (c && un.stats.strength < PN.AUTO.RETREAT_BELOW) return 'Repairing at base · resumes raids on ' + c.name + ' at ' + PN.AUTO.RETREAT_BELOW + '% strength';
      return c ? 'Raiding ' + c.name + ' from ' + (state.world.bases.find((b) => b.id === un.base) || { name: 'base' }).name + (un.rebased === state.game.turn ? ' · settling in, flies next turn' : '')
        : un.rebased === state.game.turn ? 'Just relocated · ready next turn' : auto && atWarNow() ? 'Will choose its own targets' : 'At base · no target';
    }
    const o = un.order;
    const contacts = PN.contacts(state.world, state.game, un).length;
    const t = un.objective;
    const selfRun = o === 'auto' || (!o && !un.manual && state.game.autoCommand && atWarNow());
    let s = selfRun ? (un.branch === 'air' ? 'Flying support where it is needed' : t && o === 'auto' ? (t.kind === 'enemy' ? 'Closing with ' : t.kind === 'front' ? 'Pushing on ' : 'Making for ') + t.name : atWarNow() ? 'Will choose its own target' : 'Will direct itself in wartime')
      : !o || o === 'hold' ? 'Holding position' : o === 'advance' ? 'Advancing' : o === 'retreat' ? 'Retreating to base' + (un.demolish ? ', blowing bridges' : '') : 'Marching to its destination';
    if (un.demand) s += ' · will call for surrender';
    if (contacts) s += ' · ' + contacts + (contacts === 1 ? ' enemy unit' : ' enemy units') + ' close by';
    else if (un.near.length) s += ' · ' + nearText(un.near);
    return s;
  }

  // Advance / Hold / Retreat, plus the surrender options when the enemy is near.
  function orderButtons(un) {
    const contacts = PN.contacts(state.world, state.game, un).length > 0;
    const current = !un.order && !un.manual && state.game.autoCommand && atWarNow() ? 'auto' : !un.order || un.order === 'hold' ? 'hold' : typeof un.order === 'string' ? un.order : 'move';
    const make = (order, label, title, enabled) => {
      const b = el('button', { type: 'button', class: 'mini' + (current === order && !(order === 'hold' && un.demand) ? ' on' : ''), onclick: () => giveOrder(un.id, order), text: label, title });
      b.disabled = !enabled;
      return b;
    };
    return el('div', { class: 'orders' }, [
      make('auto', 'Auto', 'Let the unit direct itself in wartime: it closes with enemy forces nearby, otherwise makes for enemy cities, bridges, bases, roads and coastline, pulls back to refit below ' + PN.AUTO.RETREAT_BELOW + '% strength and returns at ' + PN.AUTO.REDEPLOY_AT + '%', true),
      make('advance', 'Advance', atWarNow() ? 'Seek out the nearest enemy unit, or failing that the nearest enemy city, taking ground on the way' : 'Only in wartime', atWarNow() && un.branch !== 'air'),
      make('hold', 'Hold', 'Stay put and fight whatever comes within reach', true),
      make('retreat', 'Retreat', 'March back to base. A retreating unit does not fight back, and is easier to hit', un.branch !== 'air'),
      contacts ? make('demand', 'Ask for surrender', 'Call on the nearest enemy to give up instead of attacking it this turn. It yields only if it is at ' + PN.BATTLE.SURRENDER_STRENGTH + '% strength or less and we are at least twice as strong', true) : null,
      contacts ? make('surrender', 'Surrender', 'Give this unit up. It is lost', true) : null,
    ]);
  }

  // After each turn's movement: every unit of ours with the enemy close by,
  // what happened to it, and what it should do next.
  function showOrders(keepOpen) {
    const world = state.world;
    const game = state.game;
    if (!game) return;
    const engaged = world.units.filter((un) => un.nation === game.player && inField(un) && (PN.contacts(world, game, un).length || (un.report || []).length));
    const dialog = $('orders');
    if (!engaged.length) { if (dialog.open) dialog.close(); if (keepOpen === 'manual') alert('None of our units are in contact with the enemy.'); return; }
    const body = $('orders-body');
    body.textContent = '';
    for (const un of engaged) {
      const foes = PN.contacts(world, game, un);
      body.appendChild(el('section', { class: 'order-card' }, [
        el('h4', {}, [el('span', { class: 'unit-type ' + un.branch, text: PN.UNIT_TYPES[un.type].name }), el('span', { text: un.name + ' ' + stars(un) }), el('small', { text: un.stats.strength + '% strength · ' + (un.xp || 0) + ' XP', title: 'Level ' + PN.unitLevel(un) + ': ' + PN.levelText(un) })]),
        (un.report || []).length ? el('ul', { class: 'rolls' }, un.report.map((line) => el('li', { text: line }))) : null,
        foes.length ? el('p', { class: 'foes', text: 'Facing: ' + foes.map((f) => world.nations[f.unit.nation].name + "'s " + (canSee(f.unit) ? f.unit.name + ' (' + f.unit.stats.strength + '%)' : 'unit') + ', ' + Math.max(1, Math.round(f.dist)) + (Math.round(f.dist) <= 1 ? ' cell away' : ' cells away')).join('; ') }) : el('p', { class: 'foes', text: 'No enemy in sight now.' }),
        el('p', { class: 'hint', text: unitStatus(un) }),
        orderButtons(un),
      ]));
    }
    if (!dialog.open) dialog.showModal();
  }

  // ---- Border replay ----
  let replayTimer = null;
  function setReplayTurn(turn) {
    state.replayTurn = turn;
    state.ownerOverride = PN.ownerAt(state.world, state.game, turn);
    $('replay-slider').value = turn;
    const changed = state.game.borderLog.filter((e) => e.turn === turn).reduce((sum, e) => sum + e.cells.length, 0);
    $('replay-label').textContent = 'End of turn ' + turn + (changed ? ' · ' + changed + ' cells changed hands' : '');
    paint();
  }
  function startReplay() {
    const log = state.game.borderLog;
    if (!log.length) return;
    if (state.zoom >= 0) zoomOut();
    setMode('political');
    const slider = $('replay-slider');
    slider.min = log[0].turn - 1;
    slider.max = state.game.turn - 1;
    document.body.classList.add('replaying');
    $('replay-open').textContent = 'Close replay';
    setReplayTurn(+slider.min);
  }
  function stopReplay() {
    clearInterval(replayTimer);
    replayTimer = null;
    state.replayTurn = null;
    state.ownerOverride = null;
    document.body.classList.remove('replaying');
    $('replay-open').textContent = 'Replay border changes';
    $('replay-play').textContent = 'Play';
    paint();
  }
  function toggleReplayPlay() {
    if (replayTimer) { clearInterval(replayTimer); replayTimer = null; $('replay-play').textContent = 'Play'; return; }
    const slider = $('replay-slider');
    if (state.replayTurn >= +slider.max) setReplayTurn(+slider.min);
    $('replay-play').textContent = 'Pause';
    replayTimer = setInterval(() => {
      if (state.replayTurn >= +slider.max) { toggleReplayPlay(); return; }
      setReplayTurn(state.replayTurn + 1);
    }, 600);
  }

  // "3 cells from Karania" for each nation a spot is close to.
  function nearText(near) {
    return near.map((n) => n.dist + (n.dist === 1 ? ' cell' : ' cells') + ' from ' + state.world.nations[n.id].name).join(' · ');
  }

  function unitNear(pos) {
    const reach = Math.max(0.9, pos.span / 60);
    let best = null;
    let bestD = reach * reach;
    for (const un of state.world.units) {
      if (un.pos === null || un.pos === undefined || !canSee(un)) continue;
      const d = Math.pow((un.pos % state.world.W) + 0.5 - pos.x, 2) + Math.pow(((un.pos / state.world.W) | 0) + 0.5 - pos.y, 2);
      if (d < bestD) { bestD = d; best = un; }
    }
    return best;
  }

  function train(baseId, type) {
    if (!PN.train(state.world, state.game, baseId, type)) return;
    saveGame();
    renderAll();
  }

  function disband(unitId) {
    PN.disband(state.world, unitId);
    saveGame();
    renderAll();
  }

  const statLine = (stats) => Object.keys(PN.STAT_LABELS).map((k) => PN.STAT_LABELS[k] + ' ' + stats[k]).join(' · ');

  // One base in the nation panel: its units and what it is training. Orders
  // and training are on the map's right-click menu.
  function baseCard(b) {
    const world = state.world;
    const kind = PN.BASE_KINDS[b.kind];
    const known = knows(b.nation);
    const units = known ? PN.unitsAt(world, b.id) : [];
    const card = el('li', { class: 'base' }, [
      el('div', { class: 'row static' }, [
        el('span', { class: 'base-mark ' + b.kind }),
        el('span', { class: 'row-name' }, [el('span', { text: b.name }), el('small', { text: kind.label + ' · ' + (b.kind === 'aa' ? 'fires on enemy aircraft within ' + PN.AIR.AA_RANGE + ' cells' : known ? units.length + ' of ' + kind.capacity + ' units' : 'strength unknown — send a spy') })]),
      ]),
    ]);
    for (const un of units) {
      card.appendChild(
        el('div', { class: 'unit', title: statLine(un.stats) + ' · level ' + PN.unitLevel(un) + ' (' + (un.xp || 0) + ' XP): ' + PN.levelText(un) }, [
          el('span', { class: 'unit-type ' + un.branch, text: PN.UNIT_TYPES[un.type].name }),
          el('span', { class: 'row-name' }, [
            el('span', { text: un.name + ' ' + stars(un) + (un.stats.strength < 100 ? ' (' + un.stats.strength + '% strength)' : '') }),
            PN.unitLevel(un) ? el('small', { text: 'Veteran: ' + PN.levelText(un) }) : null,
            inField(un) || un.type === 'bomber' ? el('small', { text: unitStatus(un) }) : null,
          ]),
        ])
      );
    }
    if (b.producing && known) {
      const t = PN.UNIT_TYPES[b.producing.type];
      card.appendChild(el('div', { class: 'unit training' }, [
        el('span', { class: 'unit-type ' + t.branch, text: t.name }),
        el('span', { class: 'row-name', text: 'In training — ready in ' + b.producing.turnsLeft + (b.producing.turnsLeft === 1 ? ' turn' : ' turns') }),
      ]));
    }
    return card;
  }

  function renderUnitTypes() {
    const table = $('unit-types');
    const stats = Object.keys(PN.STAT_LABELS);
    table.appendChild(el('tr', {}, [el('th', { text: 'Unit' })].concat(stats.map((k) => el('th', { text: PN.STAT_LABELS[k].slice(0, 3), title: PN.STAT_LABELS[k] })), [el('th', { text: 'Cost' }), el('th', { text: 'Turns', title: 'Turns to train' }), el('th', { text: 'Keep', title: 'Upkeep per turn' })])));
    for (const type in PN.UNIT_TYPES) {
      const t = PN.UNIT_TYPES[type];
      table.appendChild(el('tr', { title: t.desc }, [el('td', {}, [el('span', { class: 'unit-type ' + t.branch, text: t.name }), el('small', { text: ' ' + PN.FORMATION[t.branch] })])].concat(stats.map((k) => el('td', { text: String(t.stats[k]) })), [el('td', { text: String(t.cost) }), el('td', { text: String(t.turns) }), el('td', { text: String(t.upkeep) })])));
    }
  }

  function buildAt(nation, kind, cell) {
    const base = PN.build(state.world, state.game, nation, kind, cell);
    if (!base) return false;
    state.game.log.push({ turn: state.game.turn, kind: 'military', nations: [state.game.player], headline: base.name + ' Opens', text: 'You build the ' + base.name + '.' });
    saveGame();
    renderAll();
    return true;
  }

  function buildExtractorAt(nation, cell) {
    const ex = PN.buildExtractor(state.world, state.game, nation, cell);
    if (!ex) return false;
    state.game.log.push({ turn: state.game.turn, kind: 'trade', nations: [state.game.player], headline: 'Work Begins on the ' + ex.name, text: 'Construction starts on the ' + ex.name + '. It will be working in ' + ex.building + ' turns.' });
    saveGame();
    renderAll();
    return true;
  }

  // ---- Aircraft ----
  function rebase(unitId, baseId) {
    const un = state.world.units.find((x) => x.id === unitId);
    if (!PN.rebase(state.world, state.game, unitId, baseId)) return;
    const to = state.world.bases.find((b) => b.id === baseId);
    state.game.log.push({ turn: state.game.turn, kind: 'military', nations: [state.game.player], headline: un.name + ' Moves to ' + to.name, text: 'The ' + un.name + ' flies to its new home at ' + to.name + ', ready for action next turn.' });
    if (state.deploy === unitId) state.deploy = null;
    saveGame();
    renderAll();
  }

  // Send a bomber against a city, or (cell === null) call off its raids.
  function bomb(unitId, cell) {
    if (!PN.setMission(state.world, state.game, unitId, cell)) return;
    if (state.deploy === unitId) { state.deploy = null; canvas.style.cursor = 'default'; $('tooltip').hidden = true; }
    saveGame();
    renderAll();
  }

  const missionCity = (un) => (un.mission === null || un.mission === undefined ? null : state.world.cities.find((c) => c.cell === un.mission) || null);

  function removeBase(id) {
    PN.demolish(state.world, state.game, id);
    saveGame();
    renderAll();
  }

  function extractorNear(pos) {
    const reach = Math.max(0.9, pos.span / 60);
    let best = null;
    let bestD = reach * reach;
    for (const e of state.world.extractors || []) {
      const d = (e.x + 0.5 - pos.x) * (e.x + 0.5 - pos.x) + (e.y + 0.5 - pos.y) * (e.y + 0.5 - pos.y);
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  }

  function baseNear(pos) {
    const reach = Math.max(0.9, pos.span / 60);
    let best = null;
    let bestD = reach * reach;
    for (const b of state.world.bases) {
      const d = (b.x + 0.5 - pos.x) * (b.x + 0.5 - pos.x) + (b.y + 0.5 - pos.y) * (b.y + 0.5 - pos.y);
      if (d < bestD) { bestD = d; best = b; }
    }
    return best;
  }

  function positionTip(evt) {
    const tip = $('tooltip');
    const frame = canvas.parentElement.getBoundingClientRect();
    tip.hidden = false;
    const left = Math.min(evt.clientX - frame.left + 14, frame.width - tip.offsetWidth - 6);
    tip.style.left = Math.max(6, left) + 'px';
    tip.style.top = evt.clientY - frame.top + 16 + 'px';
  }

  function zoomTo(id) {
    state.selected = id;
    state.zoom = id;
    state.view = PN.detailView(state.world, id);
    $('tooltip').hidden = true;
    renderAll();
  }

  function zoomOut() {
    state.zoom = -1;
    state.tool = null;
    state.deploy = null;
    $('tooltip').hidden = true;
    renderAll();
  }

  // Draw whichever map is showing: the continent, or one nation close up.
  function paint() {
    const zoomed = state.zoom >= 0;
    if (zoomed) detail.draw(state.world, state.zoom, state.view, state.game, { deploy: state.deploy, tool: state.tool, canSee, knows, anim: state.anim, flash: state.flash });
    else renderer.draw(state.world, state);
    const placing = state.deploy ? state.world.units.find((un) => un.id === state.deploy) : null;
    $('zoom-hint').textContent = placing ? 'Click where the ' + placing.name + ' should go · Esc to cancel' : 'Drag to move · scroll to zoom · right-click for orders and building · Esc to return';
    document.body.classList.toggle('zoomed', zoomed);
    $('zoom-title').textContent = zoomed ? state.world.nations[state.zoom].fullName : '';
    document.body.classList.toggle('mode-resources', state.mode === 'resources');
    document.body.classList.toggle('mode-hazards', state.mode === 'hazards');
  }

  // Show a spot on the map: zoom in on the nation that holds it, centre the
  // close-up on it and pulse a ring there for a few seconds.
  const FLASH_MS = 3000;
  function flashSpot(nation, x, y) {
    if (state.zoom !== nation) zoomTo(nation);
    const w = Math.min(state.view.w, 48);
    const h = (w * state.view.h) / state.view.w;
    setView(x + 0.5 - w / 2, y + 0.5 - h / 2, w);
    const start = performance.now();
    const flash = { x, y, t: 0 };
    state.flash = flash;
    const step = (now) => {
      if (state.flash !== flash || state.zoom !== nation) return;
      flash.t = Math.min(1, Math.max(0, now - start) / FLASH_MS);
      if (flash.t >= 1) state.flash = null;
      if (!state.anim) paint();
      if (state.flash) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // Highlight one people on the map (switches to the peoples view).
  function selectGroup(id) {
    state.selectedGroup = id === state.selectedGroup ? -1 : id;
    if (state.selectedGroup >= 0) setMode('peoples');
    renderAll();
  }

  function renderAll() {
    paint();
    renderHud();
    renderLog();
    renderList();
    renderPeoples();
    renderDetail();
    renderLogBadge();
    renderWars();
  }

  function renderList() {
    const list = $('nations');
    list.textContent = '';
    const sorted = state.world.nations.slice().sort((a, b) => b.area - a.area);
    for (const n of sorted) {
      const joined = state.game && PN.gone(state.world, n.id) ? PN.unionOf(state.game, n.id) : null;
      if (joined) {
        list.appendChild(el('li', {}, [el('button', { type: 'button', class: 'row joined' + (n.id === state.selected ? ' active' : ''), onclick: () => select(n.id) }, [
          flag(n),
          el('span', { class: 'row-name' }, [el('span', { text: n.fullName }), el('small', { text: 'Joined ' + (joined.into === state.game.player ? 'us' : state.world.nations[joined.into].name) + ' on turn ' + joined.turn })]),
        ])]));
        continue;
      }
      list.appendChild(
        el('li', {}, [
          el('button', { type: 'button', class: 'row' + (n.id === state.selected ? ' active' : ''), onclick: () => select(n.id) }, [
            flag(n),
            el('span', { class: 'row-name' }, [
              el('span', { text: n.fullName }),
              el('small', { text: PN.GOVERNMENTS[n.government].name + (isPlayer(n.id) ? ' · you' : state.game ? ' · sees you ' + signed(state.game.opinion[n.id]) : '') }),
            ]),
            unrestTag(n),
          ]),
        ])
      );
    }
  }

  function renderPeoples() {
    const world = state.world;
    const list = $('peoples');
    list.textContent = '';
    const sorted = world.groups.slice().sort((a, b) => b.area - a.area);
    for (const g of sorted) {
      const status = g.majorityIn.length
        ? 'Rule ' + g.majorityIn.map((id) => world.nations[id].name).join(', ')
        : 'Stateless';
      const spread = g.nations.length === 1 ? 'one nation' : g.nations.length + ' nations';
      list.appendChild(
        el('li', {}, [
          el('button', { type: 'button', class: 'row' + (g.id === state.selectedGroup ? ' active' : ''), onclick: () => selectGroup(g.id) }, [
            groupSwatch(g),
            el('span', { class: 'row-name' }, [
              el('span', { text: 'The ' + g.name }),
              el('small', { text: status + ' · live in ' + spread }),
            ]),
            el('span', { class: 'row-gov', text: pct(g.share) }),
          ]),
        ])
      );
    }
  }

  function claimNote(claim, prefix) {
    if (!claim) return null;
    return el('small', { class: 'claim', text: prefix + state.world.groups[claim.people].name + ' lands (' + pct(claim.share) + ' of ' + state.world.nations[claim.target].name + ')' });
  }

  // What a people's position inside a nation means for that nation.
  function peopleStatus(nation, entry) {
    const world = state.world;
    if (entry.id === nation.majority) return 'Ruling people';
    const m = nation.minorities.find((x) => x.id === entry.id);
    const names = (ids) => ids.map((id) => world.nations[id].name).join(', ');
    if (m.kind === 'irredentist') return 'Kin rule ' + names(m.sponsors) + ' across the border';
    if (m.kind === 'diaspora') return 'Kin rule distant ' + world.nations[world.groups[entry.id].homeland].name;
    return 'Stateless — no homeland anywhere';
  }

  function tensionNote(a, b) {
    if (!state.game) return null;
    const t = PN.tension(state.game, a.id, b.id);
    if (t === undefined) return null; // not neighbours
    return el('small', { class: t >= PN.RULES.INCIDENT_AT ? 'claim' : '', text: 'Tension ' + t + ' / 100' });
  }

  function relationRow(sel, other) {
    const rel = PN.relation(sel.government, other.government);
    return el('li', {}, [
      el('button', { type: 'button', class: 'row', onclick: () => select(other.id) }, [
        flag(other),
        el('span', { class: 'row-name' }, [
          el('span', { text: other.fullName }),
          el('small', { text: PN.GOVERNMENTS[other.government].name + (rel.type === 'enemy' ? ' · ' + rel.reason : '') }),
          claimNote(state.world.claimOn[sel.id][other.id], 'We claim their '),
          claimNote(state.world.claimOn[other.id][sel.id], 'They claim our '),
          tensionNote(sel, other),
        ]),
        el('span', { class: 'tag tag-' + rel.type, text: RELATION_LABEL[rel.type] }),
      ]),
    ]);
  }

  // One people inside the selected nation, with where else they live.
  function peopleRow(nation, entry) {
    const world = state.world;
    const g = world.groups[entry.id];
    // During a game: could this people break away, and to whom?
    const risk = state.game ? PN.secessionOptions(world, state.game, nation.id).find((o) => o.people === entry.id) : null;
    const riskNote = !risk ? null : el('small', { class: risk.chance ? 'claim' : '', text:
      (risk.chance ? 'May secede to ' : 'Would look to ') + world.nations[risk.to].name
      + (risk.reason === 'kin' ? ' (their kin rule it)' : ' (governed as their tradition holds: ' + PN.GOVERNMENTS[g.tradition].name.toLowerCase() + ')')
      + (risk.chance ? ' · ' + (risk.chance * 100).toFixed(1) + '% a turn' : ' if unrest reaches ' + PN.REVOLT.UNREST_AT) });
    return el('li', {}, [
      el('button', { type: 'button', class: 'row' + (g.id === state.selectedGroup ? ' active' : ''), onclick: () => selectGroup(g.id) }, [
        groupSwatch(g),
        el('span', { class: 'row-name' }, [
          el('span', { text: g.name }),
          el('small', { class: entry.id === nation.majority ? '' : 'kind-' + nation.minorities.find((x) => x.id === entry.id).kind, text: peopleStatus(nation, entry) }),
          riskNote,
        ]),
        el('span', { class: 'row-gov', text: pct(entry.share) }),
      ]),
    ]);
  }

  function renderDetail() {
    const box = $('detail');
    const old = box.querySelector('.subpanel');
    const keepScroll = old && old.dataset.key === state.selected + ':' + state.detailTab ? old.scrollTop : 0;
    box.textContent = '';
    const world = state.world;
    if (state.selected < 0) {
      box.appendChild(el('p', { class: 'hint', text: 'Click a nation on the map to see its government, peoples, neighbours and natural enemies.' }));
      return;
    }
    const n = world.nations[state.selected];
    const gov = PN.GOVERNMENTS[n.government];
    box.appendChild(el('h2', {}, [flag(n, 42, 28), el('span', { text: n.fullName })]));
    const joined = state.game && PN.gone(world, n.id) ? PN.unionOf(state.game, n.id) : null;
    if (joined) {
      const into = world.nations[joined.into];
      box.appendChild(el('p', { class: 'hint', text: 'No longer a nation: on turn ' + joined.turn + ' it joined ' + (joined.into === state.game.player ? 'us' : into.name) + ' in peaceful union. ' + n.capital.name + ' and its other cities are now part of the ' + into.fullName + '.' }));
      return;
    }
    box.appendChild(el('p', { class: 'gov' }, [el('strong', { text: gov.name }), el('span', { text: ' — ' + gov.desc })]));
    box.appendChild(
      el('dl', {}, [
        el('dt', { text: 'Capital' }),
        el('dd', { text: n.capital.name }),
        el('dt', { text: 'Territory' }),
        el('dd', { text: (n.share * 100).toFixed(1) + '% of the continent' }),
        el('dt', { text: 'Unrest' }),
        el('dd', {}, [unrestTag(n)]),
      ].concat(leaderLine(n), warLine(n)))
    );

    const game = state.game;
    if (game && !knowsMoney(n.id)) {
      box.appendChild(el('dl', { class: 'economy' }, [el('dt', { text: 'Population' }), el('dd', { text: PN.population(n).toLocaleString() }), el('dt', { text: 'Treasury' }), el('dd', { class: 'hint', text: 'Unknown — open an embassy or send a spy' })]));
    } else if (game) {
      const b = PN.budget(world, game, n.id);
      box.appendChild(
        el('dl', { class: 'economy' }, [
          el('dt', { text: 'Population' }),
          el('dd', { text: PN.population(n).toLocaleString() }),
          el('dt', { text: 'Treasury' }),
          el('dd', { text: game.treasury[n.id].toLocaleString() }),
          el('dt', { text: 'Per turn' }),
          el('dd', { text: signed(b.net) + '  (taxes ' + b.taxes + (b.unrestLoss ? ', unrest −' + b.unrestLoss : '') + (b.upkeep - b.industry ? ', forces −' + (b.upkeep - b.industry) : '') + (b.industry ? ', extractors −' + b.industry : '') + (b.trade ? ', trade +' + b.trade : '') + (b.embassies ? ', embassies −' + b.embassies : '') + (b.embargoLoss ? ', embargo −' + b.embargoLoss : '') + (b.covert ? ', covert −' + b.covert : '') + (b.exchange ? ', exchanges −' + b.exchange : '') + (b.autonomy ? ', autonomy −' + b.autonomy : '') + (b.rebuild ? ', rebuilding −' + b.rebuild : '') + ')' }),
        ])
      );
    } else {
      box.appendChild(el('button', { type: 'button', class: 'primary play', onclick: () => playAs(n.id), text: 'Play as ' + n.name }));
    }

    // Everything else about the nation, a section at a time.
    const tabs = detailTabs(n);
    const current = tabs.some((t) => t.id === state.detailTab) ? state.detailTab : tabs[0].id;
    box.appendChild(tabBar(tabs, current, (id) => { state.detailTab = id; remember('detailTab', id); renderDetail(); }, 'detail-tabs'));
    const panel = el('div', { class: 'subpanel', role: 'tabpanel', tabindex: '0' });
    panel.dataset.key = n.id + ':' + current;
    box.appendChild(panel);
    DETAIL_SECTIONS[current](n, (node) => panel.appendChild(node));
    panel.scrollTop = keepScroll;
  }

  // Who leads a nation (during a game), their temper, and when they next face a vote.
  const TEMPER_TAG = { hawk: 'tag-enemy', moderate: 'tag-neutral', dove: 'tag-kindred' };
  function leaderLine(n) {
    const game = state.game;
    const l = game && game.leaders && game.leaders[n.id];
    if (!l) return [];
    const world = state.world;
    const vote = PN.nextVote(world, game, n.id);
    const how = { republic: 'election', commune: 'party congress', confederation: 'clan council', oligarchy: 'vote of the houses' }[n.government];
    const tensions = Object.keys(l.neighbours).map((y) => world.nations[y].name + ' ' + (l.neighbours[y] > 0 ? '+' : '−') + Math.abs(l.neighbours[y])).join(', ');
    const temper = PN.LEADERS.TEMPER[l.temper].label;
    return [
      el('dt', { text: 'Leader' }),
      el('dd', { class: 'leader' }, [
        el('span', { text: PN.leaderName(l) }),
        el('span', { class: 'tag ' + TEMPER_TAG[l.temper], title: { hawk: 'Nurses old grievances and takes a hard line with rivals', moderate: 'Weighs past dealings coolly, for good or ill', dove: 'Inclined to let old wrongs go and seek better terms' }[l.temper], text: temper.charAt(0).toUpperCase() + temper.slice(1) }),
        el('small', { text: 'In office since turn ' + l.since + (l.terms > 1 ? ' · term ' + l.terms : '') + (vote !== null ? ' · next ' + how + (vote === 0 ? ' this turn' : ' in ' + vote + (vote === 1 ? ' turn' : ' turns')) : '') + (l.regard ? ' · toward us ' + (l.regard > 0 ? '+' : '−') + Math.abs(l.regard) : '') + (tensions ? ' · tension with ' + tensions : '') }),
      ]),
    ];
  }

  // Wars a nation is fighting, who started them and who is winning.
  function warLine(n) {
    const game = state.game;
    if (!game) return [];
    const world = state.world;
    const wars = PN.wars(game).filter((w) => w.a === n.id || w.b === n.id);
    if (!wars.length) return [];
    return [el('dt', { text: 'At war' }), el('dd', { class: 'wars' }, wars.map((w) => {
      const other = w.a === n.id ? w.b : w.a;
      const view = w.a === n.id ? w.war.score : -w.war.score; // from this nation's side
      const started = w.mine ? (w.war.theyStarted ? w.b : w.a) : w.a;
      return el('span', { class: 'war-entry' }, [
        el('span', { class: 'tag tag-enemy', text: other === game.player ? 'With us' : world.nations[other].name }),
        el('small', { text: (started === n.id ? (n.id === game.player ? 'we attacked' : n.name + ' attacked') : 'attacked ' + (n.id === game.player ? 'us' : n.name)) + ' on turn ' + w.war.since + ' · ' + (view > 0 ? 'winning' : view < 0 ? 'losing' : 'undecided') + ' (' + (view > 0 ? '+' : '') + view + ')' }),
      ]);
    }))];
  }

  // Every war on the continent (World tab).
  function renderWars() {
    const list = $('wars');
    list.textContent = '';
    const game = state.game;
    const wars = game ? PN.wars(game) : [];
    $('wars-card').hidden = !wars.length;
    const world = state.world;
    for (const w of wars) {
      const A = world.nations[w.a];
      const Bn = world.nations[w.b];
      const attacker = w.mine && !w.war.theyStarted ? A : w.mine ? Bn : A;
      const defender = attacker === A ? Bn : A;
      const lead = w.war.score === 0 ? 'Undecided' : (w.war.score > 0 ? A : Bn).id === game.player ? 'We are winning' : (w.war.score > 0 ? A : Bn).name + ' is winning';
      list.appendChild(el('li', {}, [
        el('button', { type: 'button', class: 'row', onclick: () => select(defender.id === game.player ? attacker.id : defender.id) }, [
          flag(attacker),
          el('span', { class: 'row-name' }, [
            el('span', { text: (attacker.id === game.player ? 'We' : attacker.name) + ' → ' + (defender.id === game.player ? 'us' : defender.name) }),
            el('small', { text: 'Since turn ' + w.war.since + ' · ' + lead + ' (' + Math.abs(w.war.score) + ')' }),
          ]),
          flag(defender),
        ]),
      ]));
    }
  }

  // The nation panel's sections. A tab shows only when it has something to say.
  function detailTabs(n) {
    const world = state.world;
    const game = state.game;
    const mine = isPlayer(n.id);
    const tabs = [];
    if (game) tabs.push({ id: 'diplomacy', label: mine ? 'Standing' : 'Diplomacy' });
    if (mine) tabs.push({ id: 'government', label: 'Government' });
    const relief = mine ? PN.reliefNeeded(game, n.id).length : 0;
    tabs.push({ id: 'economy', label: 'Economy', badge: relief ? '!' : '', badgeTitle: 'Disaster relief can be sent' });
    const ruins = game ? PN.lostBridges(world, game, n.id).filter((l) => !l.works).length : 0;
    tabs.push({ id: 'military', label: 'Military', badge: mine && ruins ? String(ruins) : '', badgeTitle: ruins + ' destroyed ' + (ruins === 1 ? 'bridge' : 'bridges') + ' to rebuild' });
    tabs.push({ id: 'peoples', label: 'Peoples' });
    return tabs;
  }

  const DETAIL_SECTIONS = {
    diplomacy(n, add) {
      add(el('h3', { text: isPlayer(n.id) ? 'How the world sees us' : 'Diplomacy' }));
      add(isPlayer(n.id) ? relationsSummary() : diplomacyPanel(n));
    },

    government(n, add) {
      add(el('h3', { text: 'At home' }));
      add(domesticPanel());
    },

    economy(n, add) {
      const world = state.world;
      add(el('h3', { text: 'Cities and towns' }));
      add(el('ul', { class: 'rows' }, n.cities.map((c) =>
        el('li', { class: 'row static' }, [
          el('span', { class: 'city-mark ' + c.kind }),
          el('span', { class: 'row-name' }, [
            el('span', { text: c.name }),
            el('small', { text: CITY_KIND[c.kind] + ' · mostly ' + world.groups[c.people].name }),
          ]),
          el('span', { class: 'row-gov', text: c.population.toLocaleString() }),
        ])
      )));
      add(el('h3', { text: 'Natural resources' }));
      for (const node of resourcesSection(n)) add(node);
      add(el('h3', { text: 'Natural hazards' }));
      for (const node of hazardsSection(n)) add(node);
    },

    military(n, add) {
      const world = state.world;
      add(el('h3', { text: 'Military bases' }));
      const bases = world.bases.filter((b) => b.nation === n.id);
      if (bases.length) {
        if (isPlayer(n.id)) add(el('p', { class: 'hint', text: 'Right-click a base or unit on the close-up map to train, deploy, give orders, relocate or disband.' }));
        add(el('ul', { class: 'rows bases' }, bases.map(baseCard)));
      } else {
        const hint = !isPlayer(n.id) ? 'None.' : state.zoom === n.id ? 'None yet. Right-click a site on the map to build there.' : 'None yet. Zoom in on our land and right-click a site to build army, naval and air bases and AA batteries.';
        add(el('p', { class: 'hint', text: hint }));
      }
      // Bridges lost to war or disaster on this nation's ground, and rebuilding them.
      const lostBridges = state.game ? PN.lostBridges(world, state.game, n.id) : [];
      if (!lostBridges.length) return;
      add(el('h3', { text: 'Destroyed bridges' }));
      add(el('ul', { class: 'rows' }, lostBridges.map((l) => {
        const row = [el('span', { class: 'bridge-ruin' }), el('span', { class: 'row-name' }, [
          el('span', { text: l.name.charAt(0).toUpperCase() + l.name.slice(1) }),
          el('small', { text: l.works ? 'Being rebuilt · ' + l.works.turnsLeft + (l.works.turnsLeft === 1 ? ' turn' : ' turns') + ' to go' : 'Traffic and troops must ford the river · rebuilding takes ' + l.turns + ' turns' + (isPlayer(n.id) ? ' · click to show it, then right-click the site to rebuild' : ' · click to show it') }),
        ])];
        return el('li', { class: 'row', title: 'Show this bridge on the map', onclick: () => flashSpot(n.id, l.bridge.x, l.bridge.y) }, row);
      })));
    },

    peoples(n, add) {
      const world = state.world;
      add(el('h3', { text: 'Peoples' }));
      add(el('div', { class: 'bar' }, n.peoples.map((p) =>
        el('span', { style: 'width:' + p.share * 100 + '%;background:' + PN.ETHNIC_PALETTE[world.groups[p.id].color], title: world.groups[p.id].name + ' ' + pct(p.share) })
      )));
      add(el('ul', { class: 'rows' }, n.peoples.filter((p) => p.share >= 0.01).map((p) => peopleRow(n, p))));
      if (n.born) add(el('p', { class: 'hint', text: 'Broke away from ' + world.nations[n.born.parent].name + ' on turn ' + n.born.turn + '.' }));
      // Land cut off from the rest of the nation by another's (see independence.js).
      const pockets = state.game ? PN.independenceRisks(world, state.game, n.id) : [];
      if (pockets.length) {
        add(el('h3', { text: 'Cut-off territory' }));
        add(el('ul', { class: 'rows' }, pockets.map((r) => {
          const p = r.pocket;
          const where = p.cities.length ? 'Around ' + p.cities[0].name : p.cells.length + ' cells by ' + p.borders.map((o) => world.nations[o].name).join(' and ');
          const why = r.chance ? (r.chance * 100).toFixed(1) + '% a turn to declare independence' + (r.reasons.length ? ' · ' + r.reasons.join(' · ') : '') : 'Will not break away: ' + r.blocked;
          return el('li', { class: 'row static' }, [
            el('span', { class: 'row-name' }, [el('span', { text: where }), el('small', { class: r.chance ? 'claim' : '', text: why })]),
            el('span', { class: 'row-gov', text: p.cells.length + ' cells' }),
          ]);
        })));
      }
      add(el('h3', { text: 'Neighbours' }));
      if (n.neighbors.length) add(el('ul', { class: 'rows' }, n.neighbors.map((id) => relationRow(n, world.nations[id]))));
      else add(el('p', { class: 'hint', text: 'No land borders.' }));
      const distant = world.nations.filter((o) => o.id !== n.id && n.neighbors.indexOf(o.id) === -1 && world.enemy[n.id][o.id]);
      if (distant.length) {
        add(el('h3', { text: 'Distant natural enemies' }));
        add(el('ul', { class: 'rows' }, distant.map((o) => relationRow(n, o))));
      }
    },
  };

  // A row of tabs. tabs: [{ id, label, badge?, badgeTitle? }]
  function tabBar(tabs, current, pick, cls) {
    const bar = el('div', { class: 'tabs ' + cls, role: 'tablist' }, tabs.map((t) => el('button', {
      type: 'button', role: 'tab', class: 'tab' + (t.id === current ? ' active' : ''), 'aria-selected': t.id === current ? 'true' : 'false', tabindex: t.id === current ? '0' : '-1',
      onclick: () => pick(t.id),
    }, [el('span', { text: t.label }), t.badge ? el('span', { class: 'tab-badge', title: t.badgeTitle || '', text: t.badge }) : null])));
    bar.addEventListener('keydown', arrowKeys);
    return bar;
  }

  // Left/right arrows move between tabs, as in any tab strip.
  function arrowKeys(evt) {
    if (evt.key !== 'ArrowLeft' && evt.key !== 'ArrowRight') return;
    const tabs = [...evt.currentTarget.querySelectorAll('[role="tab"]')];
    const k = tabs.indexOf(document.activeElement);
    if (k < 0) return;
    const next = tabs[(k + (evt.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    next.click();
    const again = [...document.querySelectorAll('.' + [...evt.currentTarget.classList].join('.') + ' [role="tab"]')][tabs.indexOf(next)];
    (again || next).focus();
    evt.preventDefault();
  }

  // ---- Sidebar tabs: the nation, the dispatches, and the world at large ----
  function remember(key, value) { try { localStorage.setItem('pixelnations:' + key, value); } catch (err) { /* no storage */ } }
  function recall(key) { try { return localStorage.getItem('pixelnations:' + key); } catch (err) { return null; } }

  function setSideTab(id) {
    state.sideTab = id;
    remember('sideTab', id);
    for (const b of document.querySelectorAll('.side-tabs [role="tab"]')) {
      const on = b.dataset.tab === id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    }
    for (const p of document.querySelectorAll('aside > .tab-panel')) p.hidden = p.id !== 'tab-' + id;
    if (id === 'log') { state.logSeen = state.game ? state.game.turn : 0; renderLogBadge(); }
  }

  // How many dispatches about us arrived since the Dispatches tab was last opened.
  function renderLogBadge() {
    const badge = $('log-badge');
    const game = state.game;
    const fresh = game && state.sideTab !== 'log' ? game.log.filter((e) => e.turn >= (state.logSeen || 0) && e.turn < game.turn && e.nations.indexOf(game.player) !== -1).length : 0;
    badge.hidden = !fresh;
    badge.textContent = fresh > 99 ? '99+' : String(fresh);
  }
  function renderRivalries() {
    const list = $('rivalries');
    for (const [a, b, reason] of PN.RIVALRIES) {
      list.appendChild(
        el('li', {}, [
          el('strong', { text: PN.GOVERNMENTS[a].name + ' vs ' + PN.GOVERNMENTS[b].name }),
          el('span', { text: reason }),
        ])
      );
    }
  }

  // Pointer position in map-cell coordinates, whichever view is showing.
  function worldPos(evt) {
    const rect = canvas.getBoundingClientRect();
    const w = state.world;
    const v = state.zoom >= 0 ? state.view : { x0: 0, y0: 0, w: w.W, h: w.H };
    return { x: v.x0 + ((evt.clientX - rect.left) / rect.width) * v.w, y: v.y0 + ((evt.clientY - rect.top) / rect.height) * v.h, span: v.w };
  }

  // Map cell index under the pointer, or -1 if outside the map.
  function cellAt(evt) {
    const w = state.world;
    const p = worldPos(evt);
    if (state.zoom >= 0) return PN.detailCell(w, p.x, p.y); // matches the close-up's finer coastlines
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    if (x < 0 || y < 0 || x >= w.W || y >= w.H) return -1;
    return y * w.W + x;
  }

  function cityNear(pos) {
    const reach = Math.max(0.8, pos.span / 70);
    let best = null;
    let bestD = reach * reach;
    for (const c of state.world.cities) {
      const d = (c.x + 0.5 - pos.x) * (c.x + 0.5 - pos.x) + (c.y + 0.5 - pos.y) * (c.y + 0.5 - pos.y);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  canvas.addEventListener('mousemove', (evt) => {
    if (drag && dragged) return;
    const world = state.world;
    const zoomed = state.zoom >= 0;
    const pos = worldPos(evt);
    const cell = cellAt(evt);
    const id = cell >= 0 ? world.owner[cell] : -1;
    const tip = $('tooltip');
    if (id !== state.hover) {
      state.hover = id;
      if (!zoomed) paint();
      canvas.style.cursor = id >= 0 ? 'pointer' : 'default';
    }
    if (zoomed && state.deploy && world.units.find((x) => x.id === state.deploy && x.type === 'bomber')) {
      // Choosing a bomber's target: any enemy city in range.
      const un = world.units.find((x) => x.id === state.deploy);
      const city = cityNear(pos);
      const verdict = city ? PN.canBomb(world, state.game, un.id, city.cell) : { ok: false, reason: 'Click an enemy city within ' + un.stats.range + ' cells of ' + world.bases.find((b) => b.id === un.base).name };
      canvas.style.cursor = verdict.ok ? 'crosshair' : city ? 'not-allowed' : 'default';
      tip.textContent = '';
      tip.appendChild(el('strong', { text: un.name + (city ? ' → ' + city.name : '') }));
      tip.appendChild(el('span', { text: verdict.ok ? 'Click to bomb ' + city.name + ' every turn until called off' : verdict.reason }));
      if (verdict.ok) tip.appendChild(el('span', { class: 'tag tag-' + (verdict.guns ? 'enemy' : 'kindred'), text: verdict.guns ? verdict.guns + (verdict.guns === 1 ? ' AA battery guards' : ' AA batteries guard') + ' its sky' : 'No AA guns cover it' }));
      positionTip(evt);
      return;
    }
    if (zoomed && state.deploy) {
      // Placing a unit: say whether it may go here, and who will notice.
      const un = world.units.find((x) => x.id === state.deploy);
      const verdict = PN.canDeploy(world, state.game, state.deploy, cell);
      canvas.style.cursor = verdict.ok ? 'crosshair' : 'not-allowed';
      tip.textContent = '';
      tip.appendChild(el('strong', { text: un.name }));
      tip.appendChild(el('span', { text: verdict.ok ? (un.branch === 'air' ? 'Click to patrol here' : 'Click to send it here · covers about ' + Math.round(PN.unitSpeed(un) * PN.BATTLE.MOVE_SCALE) + ' cells a turn') : verdict.reason }));
      for (const nb of verdict.ok ? verdict.near : []) {
        const ally = state.game.policy[nb.id].alliance;
        tip.appendChild(el('span', { class: 'tag tag-' + (ally ? 'kindred' : 'enemy'), text: nb.dist + (nb.dist === 1 ? ' cell' : ' cells') + ' from ' + world.nations[nb.id].name + (ally ? ' — our ally will welcome it' : ' — they will take it as a threat') }));
      }
      positionTip(evt);
      return;
    }
    const unitHere = zoomed ? unitNear(pos) : null;
    if (unitHere) {
      tip.textContent = '';
      tip.appendChild(el('strong', { text: unitHere.name }));
      tip.appendChild(el('span', { text: PN.UNIT_TYPES[unitHere.type].name + ' ' + PN.FORMATION[unitHere.branch] + ' of ' + world.nations[unitHere.nation].name }));
      tip.appendChild(el('span', { text: statLine(unitHere.stats) + ' · level ' + PN.unitLevel(unitHere) + ' ' + stars(unitHere) }));
      if (PN.unitLevel(unitHere)) tip.appendChild(el('span', { text: 'Veteran: ' + PN.levelText(unitHere) }));
      if (unitHere.near.length) tip.appendChild(el('span', { text: nearText(unitHere.near) }));
      if (isPlayer(unitHere.nation)) tip.appendChild(el('span', { text: 'Click to move it' }));
      positionTip(evt);
      return;
    }
    if (zoomed && state.tool === 'extract') {
      // Placing an extractor: the deposit under the pointer decides what kind.
      const verdict = PN.canBuildExtractor(world, state.game, state.zoom, cell);
      const dep = PN.depositOf(world, cell);
      canvas.style.cursor = verdict.ok ? 'crosshair' : 'not-allowed';
      tip.textContent = '';
      tip.appendChild(el('strong', { text: dep ? PN.EXTRACTORS[dep.type].label : 'Extractor' }));
      if (dep) {
        const E = PN.EXTRACTORS[dep.type];
        tip.appendChild(el('span', { text: E.output + ' ' + PN.RESOURCES[dep.type].name.toLowerCase() + ' a turn (≈' + Math.round(E.output * PN.marketPrice(state.game, dep.type)) + ' at market) · upkeep ' + E.upkeep + ' · ready in ' + E.turns + ' turns' }));
      }
      tip.appendChild(el('span', { text: verdict.ok ? 'Click to build here for ' + PN.EXTRACTORS[dep.type].cost : verdict.reason }));
      positionTip(evt);
      return;
    }
    if (zoomed && state.tool) {
      // Placing a base: say whether this spot is allowed, and why not.
      const verdict = PN.canBuild(world, state.game, state.zoom, state.tool, cell);
      canvas.style.cursor = verdict.ok ? 'crosshair' : 'not-allowed';
      tip.textContent = '';
      tip.appendChild(el('strong', { text: PN.BASE_KINDS[state.tool].label }));
      tip.appendChild(el('span', { text: verdict.ok ? 'Click to build here for ' + PN.RULES.BASE_COST[state.tool] : verdict.reason }));
      positionTip(evt);
      return;
    }
    const works = zoomed ? extractorNear(pos) : null;
    if (works) {
      tip.textContent = '';
      tip.appendChild(el('strong', { text: works.name }));
      tip.appendChild(el('span', { text: PN.EXTRACTORS[works.type].label + ' of ' + world.nations[works.nation].name }));
      tip.appendChild(el('span', { text: works.building > 0 ? 'Under construction — ' + works.building + (works.building === 1 ? ' turn' : ' turns') + ' to go' : state.game ? PN.extractorOutput(world, state.game, works) + ' ' + PN.RESOURCES[works.type].name.toLowerCase() + ' a turn · ' + Math.floor(state.game.reserves[works.deposit]) + ' left in the ground' : '' }));
      positionTip(evt);
      return;
    }
    const base = zoomed ? baseNear(pos) : null;
    if (base) {
      tip.textContent = '';
      tip.appendChild(el('strong', { text: base.name }));
      tip.appendChild(el('span', { text: PN.BASE_KINDS[base.kind].label + ' of ' + world.nations[base.nation].name }));
      for (const un of PN.unitsAt(world, base.id)) tip.appendChild(el('span', { text: un.name }));
      if (base.producing) tip.appendChild(el('span', { text: 'Training: ' + PN.UNIT_TYPES[base.producing.type].name + ' (' + base.producing.turnsLeft + ' turns)' }));
      positionTip(evt);
      return;
    }
    if (id < 0) {
      tip.hidden = true;
      return;
    }
    const n = world.nations[id];
    tip.textContent = '';
    const city = zoomed ? cityNear(pos) : null;
    if (city) {
      tip.appendChild(el('strong', { text: city.name }));
      tip.appendChild(el('span', { text: CITY_KIND[city.kind] + ' of ' + world.nations[city.nation].name }));
      tip.appendChild(el('span', { text: 'Population ' + city.population.toLocaleString() + ' · mostly ' + world.groups[city.people].name }));
    } else {
      tip.appendChild(el('strong', { class: 'tip-nation' }, [flag(n, 18, 12), el('span', { text: n.fullName })]));
      tip.appendChild(el('span', { text: PN.GOVERNMENTS[n.government].name }));
      tip.appendChild(el('span', { text: 'Local people: ' + world.groups[world.ethnic[cell]].name }));
      const dep = PN.depositOf(world, cell);
      if (dep) tip.appendChild(el('span', { class: 'tag tag-neutral', text: PN.RESOURCES[dep.type].name + ' deposit · ' + dep.cells.length + ' cells' + (state.game ? ' · ' + Math.floor(state.game.reserves[dep.id]) + ' left' : '') + ' · ' + PN.extractorsOn(world, dep.id).length + ' of ' + PN.extractorSlots(dep) + ' workings' }));
      if (state.mode === 'hazards') {
        const hz = PN.hazardsAt(world, cell);
        tip.appendChild(el('span', { text: hz.length ? 'Risk: ' + hz.slice(0, 3).map((h) => PN.DISASTERS[h.type].plural.toLowerCase() + ' (' + h.level + ')').join(', ') : 'No great natural hazard here' }));
        const volcano = world.volcanoes.find((v) => Math.abs(v.x - (cell % world.W)) <= 2 && Math.abs(v.y - ((cell / world.W) | 0)) <= 2);
        if (volcano) tip.appendChild(el('span', { text: volcano.name + ', an active volcano' }));
      }
      const struck = state.game ? PN.recentDisasters(state.game).find((d) => d.cells.indexOf(cell) !== -1) : null;
      if (struck) tip.appendChild(el('span', { class: 'tag tag-enemy', text: 'Struck by ' + struck.ref + ' on turn ' + struck.turn }));
      const ruin = zoomed && state.game ? PN.lostBridges(world, state.game).find((l) => Math.abs(l.bridge.x - (cell % world.W)) <= 1 && Math.abs(l.bridge.y - ((cell / world.W) | 0)) <= 1) : null;
      if (ruin) tip.appendChild(el('span', { class: 'tag tag-enemy', text: ruin.works ? 'Bridge being rebuilt · ' + ruin.works.turnsLeft + ' turns to go' : 'Destroyed bridge' + (isPlayer(ruin.owner) ? ' · rebuild it from our nation panel' : '') }));
      if (zoomed) tip.appendChild(el('span', { text: PN.TERRAIN(world.height[cell]) + (world.river[cell] ? ' · river' : '') + (world.road[cell] === 2 ? ' · highway' : world.road[cell] === 1 ? ' · road' : '') }));
      if (state.selected >= 0 && state.selected !== id) {
        const rel = PN.relation(world.nations[state.selected].government, n.government);
        tip.appendChild(el('span', { class: 'tag tag-' + rel.type, text: RELATION_LABEL[rel.type] }));
      }
    }
    const frame = canvas.parentElement.getBoundingClientRect();
    tip.hidden = false;
    const left = Math.min(evt.clientX - frame.left + 14, frame.width - tip.offsetWidth - 6);
    tip.style.left = Math.max(6, left) + 'px';
    tip.style.top = evt.clientY - frame.top + 16 + 'px';
  });

  canvas.addEventListener('mouseleave', () => {
    $('tooltip').hidden = true;
    if (state.hover !== -1) {
      state.hover = -1;
      paint();
    }
  });

  // ---- Moving around the close-up: drag to pan, wheel to zoom, arrows to nudge ----
  let drag = null;
  let dragged = false; // true if the last press moved far enough to count as a pan
  let repaintQueued = false;

  function queuePaint() {
    if (repaintQueued) return;
    repaintQueued = true;
    requestAnimationFrame(() => {
      repaintQueued = false;
      if (state.zoom >= 0) paint();
    });
  }

  // Keep the view's centre over the nation, and the zoom within sensible limits.
  function setView(x0, y0, w) {
    const home = PN.detailView(state.world, state.zoom);
    w = Math.max(18, Math.min(home.w * 1.6, w));
    const h = (w * home.h) / home.w;
    const cx = Math.max(home.x0, Math.min(home.x0 + home.w, x0 + w / 2));
    const cy = Math.max(home.y0, Math.min(home.y0 + home.h, y0 + h / 2));
    state.view = { x0: cx - w / 2, y0: cy - h / 2, w, h };
    queuePaint();
  }

  // A press on the map (or Esc) during a turn's animation skips to the end of it.
  canvas.parentNode.addEventListener('mousedown', (evt) => {
    if (!state.anim || evt.target.closest('#paper-icon')) return;
    evt.stopPropagation();
    evt.preventDefault();
    animSkipClick = true;
    finishTurnFx();
  }, true);
  canvas.parentNode.addEventListener('click', (evt) => {
    if (!animSkipClick) return;
    animSkipClick = false;
    evt.stopPropagation();
  }, true);
  document.addEventListener('keydown', (evt) => {
    if (!state.anim || evt.key !== 'Escape') return;
    evt.preventDefault();
    evt.stopImmediatePropagation();
    finishTurnFx();
  }, true);

  canvas.addEventListener('mousedown', (evt) => {
    dragged = false;
    if (state.zoom < 0 || evt.button !== 0) return;
    drag = { x: evt.clientX, y: evt.clientY, view: state.view };
  });
  window.addEventListener('mousemove', (evt) => {
    if (!drag) return;
    const dx = evt.clientX - drag.x;
    const dy = evt.clientY - drag.y;
    if (!dragged && Math.abs(dx) + Math.abs(dy) < 5) return;
    dragged = true;
    $('tooltip').hidden = true;
    canvas.style.cursor = 'grabbing';
    const rect = canvas.getBoundingClientRect();
    setView(drag.view.x0 - (dx / rect.width) * drag.view.w, drag.view.y0 - (dy / rect.height) * drag.view.h, drag.view.w);
  });
  window.addEventListener('mouseup', () => {
    if (drag && dragged) canvas.style.cursor = 'default';
    drag = null;
  });
  canvas.addEventListener('wheel', (evt) => {
    if (state.zoom < 0) return;
    evt.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const fx = (evt.clientX - rect.left) / rect.width;
    const fy = (evt.clientY - rect.top) / rect.height;
    const v = state.view;
    const home = PN.detailView(state.world, state.zoom);
    const w = Math.max(18, Math.min(home.w * 1.6, v.w * (evt.deltaY > 0 ? 1.15 : 1 / 1.15)));
    const h = (w * v.h) / v.w;
    // Zoom about the pointer: the spot under it stays put.
    setView(v.x0 + fx * (v.w - w), v.y0 + fy * (v.h - h), w);
  }, { passive: false });
  document.addEventListener('keydown', (evt) => {
    if (state.zoom < 0 || /^(INPUT|TEXTAREA|SELECT)$/.test(evt.target.tagName)) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[evt.key];
    if (!step) return;
    evt.preventDefault();
    setView(state.view.x0 + step[0] * state.view.w * 0.12, state.view.y0 + step[1] * state.view.h * 0.12, state.view.w);
  });

  canvas.addEventListener('click', (evt) => {
    if (dragged) return; // that was a pan, not a click
    const cell = cellAt(evt);
    const id = cell >= 0 ? state.world.owner[cell] : -1;
    if (state.zoom >= 0) {
      if (state.deploy) {
        const holding = state.world.units.find((x) => x.id === state.deploy);
        if (holding && holding.type === 'bomber') {
          const city = cityNear(worldPos(evt));
          if (city) bomb(holding.id, city.cell);
          return;
        }
        if (PN.deploy(state.world, state.game, state.deploy, cell)) {
          state.deploy = null;
          canvas.style.cursor = 'default';
          $('tooltip').hidden = true;
          saveGame();
          renderAll();
        }
        return;
      }
      const picked = state.tool ? null : unitNear(worldPos(evt));
      if (picked && isPlayer(picked.nation)) {
        startDeploy(picked.id); // clicking one of our counters picks it up
        return;
      }
      if (state.tool === 'extract') {
        buildExtractorAt(state.zoom, cell);
        return;
      }
      if (state.tool) {
        buildAt(state.zoom, state.tool, cell);
        return;
      }
      // While zoomed in, clicking a neighbour travels to it.
      if (id >= 0 && id !== state.zoom) zoomTo(id);
      return;
    }
    if (id >= 0) select(id);
    else if (state.selected >= 0) select(state.selected);
  });

  canvas.addEventListener('dblclick', (evt) => {
    if (dragged) return;
    const cell = cellAt(evt);
    const id = cell >= 0 ? state.world.owner[cell] : -1;
    if (id >= 0 && state.zoom < 0) zoomTo(id);
  });

  // ---- Right-click menu ----
  // Whatever can be done with what is under the pointer: our units and bases,
  // an enemy city (bombing), the ground itself (building), and the nation it
  // belongs to (diplomacy). Unavailable actions are listed, greyed, with why.
  const menu = $('ctx-menu');
  document.body.appendChild(menu); // floats over the whole page, not clipped to the map

  // Submenus fly out beside the item that opens them, one level after another.
  const flyouts = []; // [{ panel, from }], outermost first; the root menu is level 0
  let hoverTimer = 0;
  const inMenu = (node) => !!(node && node.closest && node.closest('.ctx-menu'));
  const PAD = 6;

  // Close every submenu deeper than `level`.
  function closeFlyouts(level) {
    while (flyouts.length > level) {
      const f = flyouts.pop();
      f.panel.remove();
      f.from.classList.remove('open');
      f.from.setAttribute('aria-expanded', 'false');
    }
  }

  function closeMenu() {
    clearTimeout(hoverTimer);
    closeFlyouts(0);
    if (menu.hidden) return;
    menu.hidden = true;
    menu.textContent = '';
  }

  // Hovering switches submenus after a moment, so the pointer can cut across
  // other items on its way into one that is open.
  function onHover(fn) {
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(fn, 140);
  }

  // sections: [{ title, items: [{ label, run, note, off (reason it can't be done), on, hint, sub (sections) }] }]
  function fillMenu(panel, sections, level) {
    panel.dataset.level = level;
    for (const sec of sections) {
      if (!sec || !sec.items.length) continue;
      panel.appendChild(el('div', { class: 'ctx-head', text: sec.title }));
      for (const it of sec.items) {
        if (!it) continue;
        const item = el('button', { type: 'button', role: 'menuitem', class: 'ctx-item' + (it.on ? ' on' : '') + (it.off ? ' off' : '') + (it.sub ? ' has-sub' : ''), title: it.hint || '' }, [
          el('span', { text: it.label }),
          it.off || it.note ? el('small', { text: it.off || it.note }) : null,
        ]);
        if (it.sub) {
          item.setAttribute('aria-haspopup', 'menu');
          item.setAttribute('aria-expanded', 'false');
          item.addEventListener('click', (evt) => {
            clearTimeout(hoverTimer);
            const sub = openFlyout(item, it.sub, level);
            if (evt.detail === 0) focusFirst(sub); // opened from the keyboard
          });
          item.addEventListener('mouseenter', () => onHover(() => openFlyout(item, it.sub, level)));
        } else {
          if (it.off) item.setAttribute('aria-disabled', 'true');
          else item.addEventListener('click', () => { closeMenu(); it.run(); });
          item.addEventListener('mouseenter', () => onHover(() => closeFlyouts(level)));
        }
        panel.appendChild(item);
      }
    }
  }

  function focusFirst(panel) {
    const first = panel && panel.querySelector('.ctx-item:not(.off)');
    if (first) first.focus({ preventScroll: true });
  }

  function popIn(panel, origin) {
    panel.style.transformOrigin = origin;
    panel.classList.remove('pop');
    void panel.offsetWidth;
    panel.classList.add('pop');
  }

  // Open the submenu of `item` (which sits in the menu at `level`) to its side.
  function openFlyout(item, sections, level) {
    const open = flyouts[level];
    if (open && open.from === item) return open.panel;
    closeFlyouts(level);
    const panel = el('div', { class: 'ctx-menu ctx-sub', role: 'menu', 'aria-label': item.firstChild.textContent });
    fillMenu(panel, sections, level + 1);
    panel.addEventListener('keydown', menuKeys);
    panel.addEventListener('mouseenter', () => clearTimeout(hoverTimer));
    document.body.appendChild(panel);
    flyouts.push({ panel, from: item });
    item.classList.add('open');
    item.setAttribute('aria-expanded', 'true');
    // Beside its parent menu: to the right, or to the left where the window runs out.
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    panel.style.maxHeight = vh - PAD * 2 + 'px';
    const parent = item.closest('.ctx-menu').getBoundingClientRect();
    const row = item.getBoundingClientRect();
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    const left = parent.right + w + PAD > vw && parent.left - w >= PAD;
    panel.style.left = Math.max(PAD, left ? parent.left - w + 3 : Math.min(parent.right - 3, vw - w - PAD)) + 'px';
    panel.style.top = Math.max(PAD, Math.min(row.top - 5, vh - h - PAD)) + 'px';
    popIn(panel, (left ? 'right' : 'left') + ' top');
    return panel;
  }

  function openMenu(evt, sections) {
    closeMenu();
    fillMenu(menu, sections, 0);
    if (!menu.children.length) return;
    menu.hidden = false;
    $('tooltip').hidden = true;
    // Float from the pointer: open down and to the right of it, flipping
    // left or up where the window runs out, and grow out of that corner.
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    menu.style.maxHeight = vh - PAD * 2 + 'px';
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const left = evt.clientX + w + PAD > vw && evt.clientX - w >= PAD;
    const up = evt.clientY + h + PAD > vh && evt.clientY - h >= PAD;
    const x = left ? evt.clientX - w : Math.min(evt.clientX, vw - w - PAD);
    const y = up ? evt.clientY - h : Math.min(evt.clientY, vh - h - PAD);
    menu.style.left = Math.max(PAD, x) + 'px';
    menu.style.top = Math.max(PAD, y) + 'px';
    popIn(menu, (left ? 'right' : 'left') + ' ' + (up ? 'bottom' : 'top'));
    focusFirst(menu);
  }

  // Arrow keys within a menu; right opens a submenu, left goes back out of one.
  function menuKeys(evt) {
    const panel = evt.currentTarget;
    const level = +panel.dataset.level;
    const items = [...panel.querySelectorAll('.ctx-item:not(.off)')];
    const i = items.indexOf(document.activeElement);
    if (evt.key === 'Escape') {
      evt.preventDefault();
      evt.stopPropagation();
      closeMenu();
      canvas.focus();
    } else if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
      evt.preventDefault();
      const next = items[(i + (evt.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
      if (next) next.focus();
    } else if (evt.key === 'ArrowRight' && document.activeElement.classList.contains('has-sub')) {
      evt.preventDefault();
      document.activeElement.click();
    } else if (evt.key === 'ArrowLeft' && level > 0) {
      evt.preventDefault();
      const from = flyouts[level - 1].from;
      closeFlyouts(level - 1);
      from.focus();
    }
  }

  const verdictOff = (v) => (v.ok ? null : v.reason);

  // An item that opens a submenu of sections; left out if they would all be empty.
  function subMenu(label, sections, note) {
    const live = sections.filter((sec) => sec && sec.items.length);
    return live.length ? { label, note, sub: live } : null;
  }

  // Orders for one of our units on the map.
  function unitMenu(un) {
    const world = state.world;
    const game = state.game;
    const war = atWarNow();
    const contacts = PN.contacts(world, game, un).length > 0;
    const current = !un.order && !un.manual && game.autoCommand && war ? 'auto' : !un.order || un.order === 'hold' ? 'hold' : typeof un.order === 'string' ? un.order : 'move';
    const order = (o, label, hint, off) => ({ label, hint, off, on: current === o, run: () => giveOrder(un.id, o) });
    const items = [
      { label: un.branch === 'air' ? 'Move patrol…' : 'Move…', note: 'then click where it should go', run: () => startDeploy(un.id) },
      order('auto', 'Auto', 'Let it direct itself in wartime'),
      un.branch !== 'air' ? order('advance', 'Advance', 'Push on with the front', war ? null : 'Only in wartime') : null,
      order('hold', 'Hold', 'Stay put and fight whatever comes within reach'),
      un.branch === 'air' ? { label: 'Return to base', run: () => act(() => { PN.recall(world, un.id); return true; }) } : order('retreat', 'Retreat to base', 'A retreating unit does not fight back'),
      contacts ? order('demand', 'Ask for surrender', 'Instead of attacking, call on the nearest enemy to give up') : null,
      contacts ? order('surrender', 'Surrender', 'Give this unit up for good') : null,
    ].filter(Boolean);
    const sections = [{ title: un.name + ' · ' + un.stats.strength + '%', items }];
    if (un.branch === 'air') sections.push(relocateMenu(un));
    sections.push({ title: '', items: [{ label: 'Disband the ' + un.name, run: () => { if (confirm('Disband the ' + un.name + '?')) disband(un.id); } }] });
    return sections;
  }

  function relocateMenu(un) {
    const others = state.world.bases.filter((b) => b.kind === 'air' && b.nation === un.nation && b.id !== un.base);
    return { title: 'Relocate the ' + un.name + ' to', items: others.map((b) => ({ label: b.name, off: verdictOff(PN.canRebase(state.world, state.game, un.id, b.id)), note: 'ready again next turn', run: () => rebase(un.id, b.id) })) };
  }

  // One of our bases: training, and what each unit stationed there can do.
  function baseMenu(b) {
    const world = state.world;
    const game = state.game;
    const kind = PN.BASE_KINDS[b.kind];
    const sections = [];
    const items = [];
    if (kind.capacity && PN.unitsAt(world, b.id).length < kind.capacity) {
      for (const type of PN.unitTypesFor(b.kind)) {
        const t = PN.UNIT_TYPES[type];
        items.push({ label: 'Train ' + t.name + ' · ' + t.cost, note: t.turns + ' turns · upkeep ' + t.upkeep, hint: t.desc, off: verdictOff(PN.canTrain(world, game, b.id, type)), run: () => train(b.id, type) });
      }
    }
    if (b.producing) items.push({ label: 'Training ' + PN.UNIT_TYPES[b.producing.type].name, off: 'ready in ' + b.producing.turnsLeft + (b.producing.turnsLeft === 1 ? ' turn' : ' turns'), run: () => {} });
    items.push({ label: 'Abandon ' + b.name, note: b.kind === 'aa' ? 'no refund' : 'its units are disbanded', run: () => { if (confirm('Abandon the ' + b.name + (kind.capacity ? ' and disband its units?' : '?'))) removeBase(b.id); } });
    sections.push({ title: b.name, items });
    for (const un of PN.unitsAt(world, b.id)) {
      if (inField(un)) continue; // on the map: right-click the unit itself
      const u2 = [];
      if (un.type === 'bomber') {
        const c = missionCity(un);
        u2.push({ label: c ? 'New target…' : 'Bomb a city…', note: 'then click an enemy city within ' + un.stats.range + ' cells', off: atWarNow() ? null : 'Only in wartime', run: () => startDeploy(un.id) });
        if (c) u2.push({ label: 'Call off raids on ' + c.name, run: () => bomb(un.id, null) });
        u2.push({ label: 'Auto', hint: 'Choose its own targets in wartime', on: un.order === 'auto', run: () => giveOrder(un.id, 'auto') });
      } else u2.push({ label: 'Deploy…', note: 'then click where it should go', run: () => startDeploy(un.id) });
      if (un.branch === 'air') for (const it of relocateMenu(un).items) u2.push(Object.assign({}, it, { label: 'Relocate to ' + it.label }));
      u2.push({ label: 'Disband', run: () => { if (confirm('Disband the ' + un.name + '?')) disband(un.id); } });
      sections.push({ title: un.name + ' · ' + un.stats.strength + '%' + (un.type === 'bomber' ? ' · ' + unitStatus(un) : ''), items: u2 });
    }
    return sections;
  }

  // An enemy city: send our bombers against it.
  function cityMenu(city) {
    const world = state.world;
    const game = state.game;
    if (!PN.hostile(game, game.player, world.owner[city.cell])) return null;
    const bombers = world.units.filter((u) => u.nation === game.player && u.type === 'bomber');
    if (!bombers.length) return null;
    const guns = PN.aaCovering(world, game, city.cell, game.player).length;
    return {
      title: 'Bomb ' + city.name + (guns ? ' · ' + guns + ' AA ' + (guns === 1 ? 'battery' : 'batteries') : ''),
      items: bombers.map((u) => u.mission === city.cell
        ? { label: 'Call off the ' + u.name, note: 'raiding it now', on: true, run: () => bomb(u.id, null) }
        : { label: 'Send the ' + u.name, note: missionCity(u) ? 'now raiding ' + missionCity(u).name : u.stats.strength + '% strength', off: verdictOff(PN.canBomb(world, game, u.id, city.cell)), run: () => bomb(u.id, city.cell) }),
    };
  }

  // The ground under the pointer: put down what is in hand, or build here.
  function hereMenu(cell) {
    const world = state.world;
    const game = state.game;
    const P = game.player;
    const items = [];
    if (state.deploy !== null) {
      const un = world.units.find((x) => x.id === state.deploy);
      if (un && un.type !== 'bomber') items.push({ label: 'Send the ' + un.name + ' here', off: verdictOff(PN.canDeploy(world, game, un.id, cell)), run: () => { if (PN.deploy(world, game, un.id, cell)) { state.deploy = null; saveGame(); renderAll(); } } });
      if (un) items.push({ label: 'Cancel', note: 'put the ' + un.name + ' down', run: () => startDeploy(un.id) });
    }
    if (cell >= 0 && state.zoom === P) {
      // On our land, every kind of base, greyed with the reason where it cannot
      // stand; out on the water, only a naval base.
      const BUILD_HINT = {
        army: 'Trains and supplies divisions',
        air: 'Trains fighters and bombers',
        aa: 'Must stand within ' + PN.AIR.AA_CITY + ' cells of one of our cities',
        naval: 'Goes in coastal water off our shore',
      };
      const ours = world.owner[cell] === P;
      for (const kind of ['army', 'air', 'aa', 'naval']) {
        const place = PN.canPlaceBase(world, kind, P, cell);
        if (!place.ok && (kind === 'naval' ? ours : !ours)) continue;
        items.push({
          label: 'Build ' + (kind === 'aa' ? 'AA battery' : PN.BASE_KINDS[kind].label.toLowerCase()) + ' · ' + PN.RULES.BASE_COST[kind],
          note: place.ok ? (kind === 'aa' ? 'fires on enemy aircraft within ' + PN.AIR.AA_RANGE + ' cells · ' : '') + 'upkeep ' + PN.RULES.BASE_UPKEEP[kind] : '',
          hint: BUILD_HINT[kind],
          off: verdictOff(PN.canBuild(world, game, P, kind, cell)),
          run: () => buildAt(P, kind, cell),
        });
      }
      const dep = PN.depositOf(world, cell);
      if (dep && world.owner[cell] === P) {
        const v = PN.canBuildExtractor(world, game, P, cell);
        items.push({ label: 'Build ' + PN.EXTRACTORS[dep.type].label.toLowerCase() + ' · ' + PN.EXTRACTORS[dep.type].cost, off: verdictOff(v), run: () => buildExtractorAt(P, cell) });
      }
    }
    if (cell >= 0) {
      const ruin = PN.lostBridges(world, game, P).find((l) => !l.works && Math.abs(l.bridge.x - (cell % world.W)) <= 1 && Math.abs(l.bridge.y - ((cell / world.W) | 0)) <= 1);
      if (ruin) items.push({ label: 'Rebuild ' + ruin.name + ' · ' + ruin.cost, note: ruin.turns + ' turns', off: verdictOff(PN.canRebuildBridge(world, game, P, ruin.key)), run: () => act(() => PN.rebuildBridge(world, game, P, ruin.key)) });
    }
    return { title: 'Here', items };
  }

  // A nation: look closer, and the everyday diplomatic moves.
  function nationMenu(id) {
    const world = state.world;
    const game = state.game;
    const n = world.nations[id];
    const items = [
      { label: 'Show ' + n.name + ' in the panel', run: () => { select(id); setSideTab('nation'); } },
      state.zoom === id ? { label: 'Back to the continent', run: zoomOut } : { label: 'Zoom in on ' + n.name, run: () => zoomTo(id) },
    ];
    const sections = [{ title: n.fullName, items }];
    if (!game || isPlayer(id)) return sections;
    const pol = game.policy[id];
    const D = PN.DIPLOMACY;
    const dip = (label, action, arg, hint, note) => diploItem(label, action, id, arg, hint, note);
    const panel = () => { select(id); setSideTab('nation'); state.detailTab = 'diplomacy'; renderDetail(); };
    const relations = [
      pol.embassy
        ? dip('Recall ambassador', 'closeEmbassy', null, 'Closes the embassy and ends every agreement with them')
        : dip('Open embassy · ' + D.EMBASSY_COST, 'embassy', null, 'Needed for treaties, alliances and exercises · upkeep ' + D.EMBASSY_UPKEEP + ' per turn', 'their opinion ' + signed(D.OPINION.embassy)),
      ...Object.keys(D.AID).map((amount) => dip('Send aid · ' + amount, 'aid', +amount, 'A gift from our treasury · their friends approve, their rivals do not', 'their opinion +' + D.AID[amount])),
      dip('Joint exercises · ' + D.EXERCISE_COST, 'exercises', null, 'Rivals of either of us are alarmed', 'their opinion +8'),
    ];
    const agreements = [
      pol.nonAggression ? dip('Tear up non-aggression treaty', 'endNonAggression', null, 'Everyone thinks less of a broken word') : dip('Propose non-aggression treaty', 'nonAggression', null, 'Lowers border tension', 'their opinion ' + signed(D.OPINION.nonAggression)),
      pol.tradePact ? dip('Cancel trade deal', 'endTradePact') : dip('Propose trade deal', 'tradePact', null, 'Doubles trade between us', 'their opinion ' + signed(D.OPINION.tradePact)),
      pol.alliance ? dip('Leave alliance', 'endAlliance') : dip('Propose alliance', 'alliance', null, 'Their friends warm to us, their rivals cool', 'their opinion ' + signed(D.OPINION.alliance)),
      unionItem(n),
    ].filter(Boolean);
    const pressure = [
      dip('Denounce', 'denounce', null, 'Their rivals approve · raises border tension', 'their opinion −15'),
      pol.embargo ? dip('Lift embargo', 'liftEmbargo') : dip('Embargo', 'embargo', null, 'Ends all trade with them and costs them revenue', 'their opinion ' + signed(D.OPINION.embargo)),
      dip('Call for embargo', 'callEmbargo', null, 'Ask nations that like us, and do not like them, to join our embargo'),
      dip('Demand de-escalation', 'deescalate', null, 'Tell them to pull their troops off our border. They comply if they are not hostile, or if we have more force there than they do; a refusal makes things worse'),
    ].concat(ultimatumItems(n));
    const surrenderCase = game.war[id] ? PN.surrenderCase(world, game, id) : null;
    const war = game.war[id]
      ? subMenu('War', [{ title: 'War · score ' + signed(game.war[id].score), items: [
        dip('Sue for peace', 'peace', null, 'Peace now: ' + peaceText(n), peaceText(n)),
        dip('Demand surrender', 'demandSurrender', null, surrenderCase.blocker ? null
          : 'If they accept: the war ends in our victory, they pay reparations, give back our land and give up their capital' + (n.cities.length ? '' : '. With no city left, all their land becomes ours')
            + (surrenderCase.factors.length ? ' · ' + surrenderCase.factors.join(' · ') : '') + ' · if they refuse, we can ask again in ' + PN.SURRENDER.DEMAND_COOLDOWN + ' turns',
          surrenderCase.blocker ? undefined : 'about ' + Math.round(surrenderCase.chance * 100) + '% chance they accept'),
      ] }], 'score ' + signed(game.war[id].score))
      : dip('Declare war', 'declareWar', null, 'Their friends will turn on us and their rivals will cheer', PN.warProvoked(world, game, id) ? 'others will see it as provoked' : 'others will call us the aggressor');
    const offer = game.offers && game.offers[id];
    if (offer) {
      const s = PN.offerSummary(world, game, id);
      sections.push({
        title: 'Their offer · until turn ' + offer.expires,
        items: [
          dip('Accept ' + (offer.kind === 'alliance' ? 'their alliance' : 'their trade agreement'), 'acceptOffer', null, s.text, offer.kind === 'alliance' ? 'with a non-aggression treaty' : 'trade doubles'),
          dip('Decline', 'declineOffer', null, 'They will think a little less of us', 'their opinion ' + signed(PN.PACTS.DECLINED)),
        ],
      });
    }
    sections.push({
      title: 'Diplomacy · sees us as ' + PN.opinionLabel(game.opinion[id]).toLowerCase() + ' ' + signed(game.opinion[id]),
      items: [
        subMenu('Relations', [{ title: 'Goodwill', items: relations }, { title: 'Agreements', items: agreements }], pol.embassy ? 'embassy open' : 'no embassy'),
        subMenu('Tariffs and border', [{ title: 'Tariffs', items: policyItems('tariff', id, D.TARIFFS, pol.tariff) }, { title: 'Border', items: policyItems('borders', id, D.BORDERS, pol.borders) }], D.TARIFFS[pol.tariff].label.toLowerCase() + ' tariffs · ' + D.BORDERS[pol.borders].label.toLowerCase() + ' border'),
        subMenu('Trade', tradeSections(n), '+' + PN.tradeWith(world, game, id) + ' per turn'),
        subMenu('Make amends', [{ title: 'Make amends', items: reconcileItems(n) }]),
        subMenu('Pressure', [{ title: 'Pressure', items: pressure }]),
        subMenu('Covert', [
          { title: 'Intelligence', items: [dip('Send spy · ' + PN.WAR.SPY_COST, 'spy', null, 'Reveals their treasury, forces and intentions for ' + PN.WAR.SPY_INTEL_TURNS + ' turns', Math.round(PN.WAR.SPY_CAUGHT * 100) + '% chance of being caught')] },
          { title: PN.covertRunning(game, id) ? 'Operation under way' : 'Back a revolution · ' + PN.COVERT.COST + ' + ' + PN.COVERT.UPKEEP + ' a turn', items: covertItems(n) },
        ]),
        war,
        { label: 'Why they feel this way…', note: 'in the Diplomacy tab', run: panel },
      ].filter(Boolean),
    });
    return sections;
  }

  canvas.addEventListener('contextmenu', (evt) => {
    evt.preventDefault();
    if (state.anim || state.replayTurn !== null || !state.world) return;
    const world = state.world;
    const game = state.game;
    const cell = cellAt(evt);
    const pos = worldPos(evt);
    const owner = cell >= 0 ? world.owner[cell] : -1;
    let sections = [];
    if (game && state.zoom >= 0) {
      const un = unitNear(pos);
      if (un && isPlayer(un.nation)) sections = sections.concat(unitMenu(un));
      const base = un ? null : baseNear(pos);
      if (base && isPlayer(base.nation)) sections = sections.concat(baseMenu(base));
      const city = cityNear(pos);
      if (city) sections.push(cityMenu(city));
      sections.push(hereMenu(cell));
    }
    if (owner >= 0) sections = sections.concat(nationMenu(owner));
    openMenu(evt, sections);
  });
  // Anything else closes it.
  window.addEventListener('mousedown', (evt) => { if (!inMenu(evt.target)) closeMenu(); }, true);
  canvas.addEventListener('wheel', closeMenu, { passive: true });
  window.addEventListener('blur', closeMenu);
  window.addEventListener('resize', closeMenu);
  window.addEventListener('scroll', (evt) => { if (!inMenu(evt.target)) closeMenu(); }, true);
  menu.addEventListener('keydown', menuKeys);
  menu.addEventListener('mouseenter', () => clearTimeout(hoverTimer));

  $('zoom-out').addEventListener('click', zoomOut);
  document.addEventListener('keydown', (evt) => {
    if (evt.key === 'Escape' && !menu.hidden) { closeMenu(); return; }
    if (evt.key !== 'Escape' || state.zoom < 0 || $('paper').open || $('newgame').open) return;
    if (state.deploy) startDeploy(state.deploy); // first Esc puts down whatever is in hand
    else if (state.tool) setTool(state.tool);
    else zoomOut();
  });

  $('end-turn').addEventListener('click', endTurn);
  $('paper-close').addEventListener('click', () => $('paper').close());
  $('paper-icon').addEventListener('click', () => {
    const paper = unreadPaper;
    if (!paper) return;
    paperReady(null);
    showPaper(paper.turn, paper.opening);
  });
  $('orders-close').addEventListener('click', () => $('orders').close());
  $('offers-close').addEventListener('click', () => $('offers').close());
  $('offers').addEventListener('close', () => { const then = offersThen; offersThen = null; if (then) then(); });
  $('replay-open').addEventListener('click', () => (state.replayTurn === null ? startReplay() : stopReplay()));
  $('replay-slider').addEventListener('input', () => setReplayTurn(+$('replay-slider').value));
  $('replay-play').addEventListener('click', toggleReplayPlay);
  // Clicking the dimmed area around the paper also puts it down.
  $('paper').addEventListener('click', (evt) => { if (evt.target === $('paper')) $('paper').close(); });
  $('reread').addEventListener('click', () => {
    if (!lastPaper) return;
    if (unreadPaper && unreadPaper.turn === lastPaper.turn) paperReady(null); // reading it here counts too
    showPaper(lastPaper.turn, lastPaper.opening);
  });
  $('new-game').addEventListener('click', openNewGame);
  $('ng-cancel').addEventListener('click', () => $('newgame').close());
  $('ng-quit').addEventListener('click', () => {
    if (!confirm('End this game? Your progress on this continent will be lost.')) return;
    quitGame();
    $('newgame').close();
  });
  $('ng-form').addEventListener('submit', (evt) => { evt.preventDefault(); startNewGame(); });
  for (const radio of document.querySelectorAll('input[name="ng-map"]')) radio.addEventListener('change', syncNewGame);
  $('ng-seed').addEventListener('input', () => { document.querySelector('input[name="ng-map"][value="seed"]').checked = true; syncNewGame(); });
  $('ng-count').addEventListener('input', () => { $('ng-count-value').textContent = $('ng-count').value; });

  $('controls').addEventListener('submit', (evt) => {
    evt.preventDefault();
    generate();
  });
  $('reroll').addEventListener('click', () => {
    $('seed').value = randomSeed();
    generate();
  });
  $('count').addEventListener('input', () => {
    $('count-value').textContent = $('count').value;
  });
  $('count').addEventListener('change', generate);
  $('tension').addEventListener('change', () => {
    state.showTension = $('tension').checked;
    paint();
  });
  $('ethnic').addEventListener('change', () => {
    state.showEthnic = $('ethnic').checked;
    paint();
  });
  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.addEventListener('change', () => {
      state.mode = radio.value;
      paint();
    });
  }

  // Restore seed / nation count from the URL so maps can be shared and reloaded.
  const params = new URLSearchParams(location.hash.slice(1));
  $('seed').value = params.get('seed') || randomSeed();
  const n = parseInt(params.get('n'), 10);
  if (n >= 4 && n <= 16) $('count').value = n;
  $('count-value').textContent = $('count').value;
  if (['peoples', 'claims', 'relations', 'standing'].indexOf(params.get('view')) !== -1) setMode(params.get('view'));
  const preselect = parseInt(params.get('sel'), 10);

  for (const b of document.querySelectorAll('.side-tabs [role="tab"]')) b.addEventListener('click', () => setSideTab(b.dataset.tab));
  document.querySelector('.side-tabs').addEventListener('keydown', arrowKeys);
  state.detailTab = recall('detailTab');
  setSideTab(['nation', 'log', 'world'].indexOf(recall('sideTab')) !== -1 ? recall('sideTab') : 'nation');

  renderRivalries();
  renderUnitTypes();
  generate();
  if (preselect >= 0 && preselect < state.world.nations.length) select(preselect);
  const prezoom = parseInt(params.get('zoom'), 10);
  if (prezoom >= 0 && prezoom < state.world.nations.length) zoomTo(prezoom);
  if (params.get('paper') && lastPaper) showPaper(lastPaper.turn, false);
  if (params.get('orders')) showOrders(false);
  chooseRegime(); // a choice left unmade when the game was saved
  // The choice must be made: Esc doesn't dismiss it.
  $('regime').addEventListener('cancel', (evt) => evt.preventDefault());
})(globalThis.PN);
