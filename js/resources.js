// Natural resources: deposits in the ground, extractors that work them, each
// nation's stockpile, a world market, and trade between nations. No DOM access.
//
// Deposits are laid down with the world (from their own seed, so they never
// change the rest of the map) and are common knowledge: geology is no secret.
//   world.deposits[]    { id, type, cells, cell, x, y, max }
//   world.depositAt     Int16Array: deposit id on each cell, or -1
//   world.extractors[]  { id, nation, deposit, cell, x, y, type, name, building }
// State on the game object:
//   game.reserves[depositId]  what is left in the ground (forests regrow)
//   game.stock[nation][type]  each nation's stockpile
//   game.keep[type]           the player sells anything above this each turn (Infinity: hoard)
//   game.market               { drift{type}, glut{type} }: the world price
//   game.appetite[nation][type] how much a nation will buy from us right now
//   game.contracts[]          supply contracts { id, to, type, qty, price, turnsLeft, missed }
//   game.sales[nation]        money from resources last turn
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  // where(h, moist, coast): can this resource lie here? h = height, moist = 0..1, coast = cells from the sea.
  // count: deposits per 1000 cells of land. perCell: units in the ground per cell.
  // glut: units dumped on the market that would halve its price.
  // want: what a mid-sized nation without its own supply will buy each turn.
  PN.RESOURCES = {
    timber: { name: 'Timber', color: '#3f7d3a', price: 2.5,glut: 70, perCell: 10, regrow: 0.04, count: 1.3, size: [10, 26], want: 4, where: (h, m) => h < 0.45 && m > 0.56 },
    coal: { name: 'Coal', color: '#3b3632', price: 3, glut: 55, perCell: 14, count: 0.6, size: [6, 15], want: 4, where: (h) => h > 0.18 && h < 0.5 },
    iron: { name: 'Iron ore', color: '#a04a2c', price: 4, glut: 45, perCell: 12, count: 0.5, size: [5, 12], want: 3, where: (h) => h > 0.3 && h < 0.8 },
    oil: { name: 'Oil', color: '#5b3a6e', price: 6, glut: 40, perCell: 12, count: 0.45, size: [5, 14], want: 3, where: (h, m, coast) => h < 0.24 && (coast <= 6 || m < 0.42) },
    gold: { name: 'Gold', color: '#c9980f', price: 12, glut: 16, perCell: 5, count: 0.15, size: [2, 5], want: 1, where: (h) => h > 0.35 && h < 0.85 },
    uranium: { name: 'Uranium', color: '#6fae1f', price: 15, glut: 12, perCell: 4, count: 0.12, size: [2, 5], want: 1, where: (h) => h > 0.45 },
  };
  PN.RESOURCE_IDS = Object.keys(PN.RESOURCES);
  const CODES = { timber: 'Tb', coal: 'C', iron: 'Fe', oil: 'Oil', gold: 'Au', uranium: 'U' }; // map badges
  for (const r of PN.RESOURCE_IDS) PN.RESOURCES[r].code = CODES[r];

  // The works that harvest each resource.
  PN.EXTRACTORS = {
    timber: { label: 'Forestry company', suffix: 'Timber Co.', cost: 30, upkeep: 1, output: 4, turns: 2 },
    coal: { label: 'Coal mine', suffix: 'Colliery', cost: 45, upkeep: 2, output: 3, turns: 2 },
    iron: { label: 'Iron mine', suffix: 'Ironworks', cost: 45, upkeep: 2, output: 2, turns: 2 },
    oil: { label: 'Oil derrick', suffix: 'Oil Field', cost: 70, upkeep: 3, output: 2, turns: 2 },
    gold: { label: 'Gold mine', suffix: 'Gold Mine', cost: 80, upkeep: 3, output: 1, turns: 3 },
    uranium: { label: 'Uranium mine', suffix: 'Uranium Mine', cost: 100, upkeep: 4, output: 1, turns: 3 },
  };

  PN.TRADE = {
    CELLS_PER_EXTRACTOR: 8, // a deposit supports one extractor per this many cells
    DEFAULT_KEEP: 20, // the player stockpiles this much of each before selling (1e9 = hoard everything)
    AI_KEEP: 20, // computer-run nations hold this much for sale to others
    PRICE_MIN: 0.4, // the market price never falls below this share of its base...
    DRIFT_MIN: 0.7, // ...and wanders between these, before gluts
    DRIFT_MAX: 1.4,
    GLUT_DECAY: 0.6, // share of a glut still weighing on the price next turn
    MARKET_NATIONS: 4, // each resource's glut is sized for this many nations; more nations, deeper market
    WAR_PREMIUM: 1.25, // oil and iron while the player is at war
    SELL_PREMIUM: 1.25, // a nation that lacks a resource pays this times the market price
    BUY_MARKUP: 1.1, // and one with a stock to spare charges this
    FRIEND_DISCOUNT: 0.05, // better terms both ways with friends (opinion 15+)
    TRADE_MIN_OPINION: -40, // below this they won't trade with us at all
    APPETITE_TURNS: 4, // a nation's unmet need builds up for this many turns
    SPEND_SHARE: 0.5, // most of its treasury a nation will spend in one purchase
    CONTRACT_TURNS: 10,
    CONTRACT_PREMIUM: 1.15, // fixed price, set at signing
    CONTRACT_MIN_OPINION: 0,
    CONTRACT_OPINION: 3, // lasting goodwill per contract we keep
    CONTRACT_MISS: -3, // opinion each turn we fall short...
    CONTRACT_BREAK: -8, // ...and when a contract collapses (two misses in a row)
    DEAL_OPINION: 1, // a sale of at least DEAL_MIN units warms them, once a turn
    DEAL_MIN: 5,
    // Governments with a taste for certain goods buy more of them.
    TASTE: { technocracy: { uranium: 2 }, empire: { uranium: 2, iron: 1.5 }, junta: { uranium: 2, oil: 1.5 }, oligarchy: { gold: 2 }, monarchy: { gold: 1.5 }, commune: { coal: 1.5, iron: 1.5 } },
  };

  // How wet the ground is, 0..1 (forests where wet, fires where dry; see disasters.js).
  PN.moistureAt = (world, i) => world.noise.fbm((i % world.W) * 0.07 + 311, ((i / world.W) | 0) * 0.07 + 733, 3);

  // ---- Laying down deposits ----
  PN.placeResources = function (world) {
    const { W, H, land, height, coastDist } = world;
    const rng = PN.makeRng(world.seed + '|resources');
    const depositAt = new Int16Array(W * H).fill(-1);
    const cityCell = new Set(world.cities.map((c) => c.cell));
    const moist = (i) => PN.moistureAt(world, i);
    const fits = (type, i) => land[i] && depositAt[i] < 0 && !cityCell.has(i) && !world.river[i] && PN.RESOURCES[type].where(height[i], moist(i), coastDist[i]);
    let landCells = 0;
    for (let i = 0; i < W * H; i++) if (land[i]) landCells++;
    const deposits = [];

    function grow(type, seed) {
      const R = PN.RESOURCES[type];
      const target = R.size[0] + rng.int(R.size[1] - R.size[0] + 1);
      const cells = [seed];
      depositAt[seed] = deposits.length;
      const frontier = [seed];
      while (cells.length < target && frontier.length) {
        const k = rng.int(frontier.length);
        const c = frontier[k];
        const open = [c - 1, c + 1, c - W, c + W].filter((nb) => nb >= 0 && nb < W * H && fits(type, nb));
        if (!open.length) { frontier.splice(k, 1); continue; }
        const nb = rng.pick(open);
        depositAt[nb] = deposits.length;
        cells.push(nb);
        frontier.push(nb);
      }
      deposits.push({ id: deposits.length, type, cells, cell: seed, x: seed % W, y: (seed / W) | 0, max: cells.length * R.perCell });
    }

    function scatter(type, wanted, near) {
      for (let made = 0, tries = 0; made < wanted && tries < wanted * 400; tries++) {
        const i = near ? rng.pick(near) : rng.int(W * H);
        if (!fits(type, i)) continue;
        grow(type, i);
        made++;
      }
    }

    for (const type of PN.RESOURCE_IDS) {
      const expected = (landCells / 1000) * PN.RESOURCES[type].count;
      scatter(type, Math.floor(expected) + (rng() < expected % 1 ? 1 : 0));
    }
    world.depositAt = depositAt;
    world.deposits = deposits;
    // Every nation gets at least something to work: a forest if it can, otherwise coal.
    for (const n of world.nations) {
      if (deposits.some((d) => world.owner[d.cell] === n.id)) continue;
      const mine = [];
      for (let i = 0; i < W * H; i++) if (land[i] && world.owner[i] === n.id) mine.push(i);
      if (!mine.length) continue;
      const before = deposits.length;
      scatter('timber', 1, mine);
      if (deposits.length === before) scatter('coal', 1, mine);
      if (deposits.length === before) { // fall back to any free cell of theirs
        const free = mine.filter((i) => depositAt[i] < 0 && !cityCell.has(i) && !world.river[i]);
        if (free.length) grow('timber', rng.pick(free));
      }
    }
    world.extractors = world.extractors || [];
    world.nextExtractorId = world.nextExtractorId || 1;
  };

  PN.initResources = function (world, game) {
    game.reserves = game.reserves || world.deposits.map((d) => d.max);
    game.stock = game.stock || world.nations.map(() => blank(0));
    game.keep = game.keep || blank(PN.TRADE.DEFAULT_KEEP);
    game.market = game.market || { drift: blank(1), glut: blank(0) };
    game.market.depth = world.nations.length / PN.TRADE.MARKET_NATIONS;
    game.appetite = game.appetite || world.nations.map(() => blank(0));
    game.contracts = game.contracts || [];
    game.nextContractId = game.nextContractId || 1;
    game.sales = game.sales || world.nations.map(() => 0); // this turn so far
    game.lastSales = game.lastSales || world.nations.map(() => 0); // the whole of last turn
    game.dealTurn = game.dealTurn || world.nations.map(() => 0);
  };
  function blank(v) { const o = {}; for (const r of PN.RESOURCE_IDS) o[r] = v; return o; }

  // ---- Extractors ----
  PN.depositOf = (world, cell) => (cell >= 0 && world.depositAt && world.depositAt[cell] >= 0 ? world.deposits[world.depositAt[cell]] : null);
  PN.extractorsOn = (world, depositId) => world.extractors.filter((e) => e.deposit === depositId);
  PN.extractorSlots = (d) => Math.max(1, Math.round(d.cells.length / PN.TRADE.CELLS_PER_EXTRACTOR));

  PN.canBuildExtractor = function (world, game, nation, cell) {
    const no = (reason) => ({ ok: false, reason });
    const d = PN.depositOf(world, cell);
    if (!d) return no('No resource deposit here');
    const X = PN.EXTRACTORS[d.type];
    if (world.owner[cell] !== nation) return no('Not ' + world.nations[nation].name + ' territory');
    if (world.extractors.some((e) => e.cell === cell) || world.bases.some((b) => b.cell === cell)) return no('Something is already built here');
    if (PN.extractorsOn(world, d.id).length >= PN.extractorSlots(d)) return no('This ' + PN.RESOURCES[d.type].name.toLowerCase() + ' deposit supports only ' + PN.extractorSlots(d) + (PN.extractorSlots(d) === 1 ? ' working' : ' workings'));
    if (game.reserves[d.id] < 1) return no('This deposit is exhausted');
    if (game.treasury[nation] < X.cost) return no('Costs ' + X.cost + ' — the treasury holds ' + game.treasury[nation]);
    return { ok: true, deposit: d };
  };

  function extractorName(world, nation, cell, type) {
    const x = cell % world.W;
    const y = (cell / world.W) | 0;
    let nearest = world.nations[nation].capital;
    let best = Infinity;
    for (const c of world.nations[nation].cities) {
      const dd = (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y);
      if (dd < best) { best = dd; nearest = c; }
    }
    const stem = nearest.name + ' ' + PN.EXTRACTORS[type].suffix;
    const numerals = ['', ' II', ' III', ' IV', ' V', ' VI'];
    for (let k = 0; ; k++) {
      const name = stem + (numerals[k] !== undefined ? numerals[k] : ' ' + (k + 1));
      if (!world.extractors.some((e) => e.name === name)) return name;
    }
  }

  PN.buildExtractor = function (world, game, nation, cell) {
    const v = PN.canBuildExtractor(world, game, nation, cell);
    if (!v.ok) return null;
    const type = v.deposit.type;
    game.treasury[nation] -= PN.EXTRACTORS[type].cost;
    const ex = { id: world.nextExtractorId++, nation, deposit: v.deposit.id, cell, x: cell % world.W, y: (cell / world.W) | 0, type, name: extractorName(world, nation, cell, type), building: PN.EXTRACTORS[type].turns };
    world.extractors.push(ex);
    return ex;
  };

  PN.removeExtractor = function (world, id) {
    world.extractors = world.extractors.filter((e) => e.id !== id);
  };

  // What one extractor brings up next turn.
  PN.extractorOutput = (world, game, ex) => (ex.building > 0 ? 0 : Math.min(PN.EXTRACTORS[ex.type].output, Math.floor(game.reserves[ex.deposit])));

  PN.production = function (world, game, nation) {
    const out = blank(0);
    for (const ex of world.extractors) if (ex.nation === nation) out[ex.type] += PN.extractorOutput(world, game, ex);
    return out;
  };

  PN.industryUpkeep = function (world, nation) {
    let u = 0;
    for (const ex of world.extractors || []) if (ex.nation === nation) u += PN.EXTRACTORS[ex.type].upkeep;
    return u;
  };

  // ---- The world market ----
  PN.marketPrice = function (game, type) {
    const R = PN.RESOURCES[type];
    const T = PN.TRADE;
    const war = (type === 'oil' || type === 'iron') && PN.atWar(game, game.player) ? T.WAR_PREMIUM : 1;
    const depth = R.glut * (game.market.depth || 1); // a bigger world absorbs more before prices sag
    return R.price * game.market.drift[type] * war * Math.max(T.PRICE_MIN, 1 - game.market.glut[type] / (2 * depth));
  };

  // What selling qty would fetch: the price sinks as the market fills.
  PN.marketQuote = function (game, type, qty) {
    if (qty <= 0) return 0;
    const before = game.market.glut[type];
    game.market.glut[type] = before + qty / 2;
    const p = PN.marketPrice(game, type);
    game.market.glut[type] = before;
    return Math.round(qty * p);
  };

  PN.sellToMarket = function (world, game, nation, type, qty) {
    qty = Math.min(qty, Math.floor(game.stock[nation][type]));
    if (qty <= 0) return 0;
    const money = PN.marketQuote(game, type, qty);
    game.stock[nation][type] -= qty;
    game.market.glut[type] += qty;
    game.treasury[nation] += money;
    return money;
  };

  // ---- Trade with other nations ----
  // How much of each resource nation x wants each turn: what it can't produce itself.
  PN.want = function (world, game, x, type) {
    if (PN.production(world, game, x)[type] > 0) return 0;
    const size = clamp(PN.taxes(world, x) / 30, 0.5, 2);
    const taste = (PN.TRADE.TASTE[world.nations[x].government] || {})[type] || 1;
    const contracted = game.contracts.filter((c) => c.to === x && c.type === type).reduce((s, c) => s + c.qty, 0);
    return Math.max(0, Math.round(PN.RESOURCES[type].want * size * taste) - contracted);
  };

  PN.canTradeWith = function (world, game, x) {
    const pol = game.policy[x];
    if (game.war[x]) return 'We are at war with ' + world.nations[x].name;
    if (pol.embargo) return 'Not while we embargo ' + world.nations[x].name;
    if (game.embargoedBy[x]) return 'Not while ' + world.nations[x].name + ' embargoes us';
    if (game.opinion[x] < PN.TRADE.TRADE_MIN_OPINION) return world.nations[x].name + ' will not trade with us below opinion ' + PN.TRADE.TRADE_MIN_OPINION;
    return null;
  };

  const friendly = (game, x) => game.opinion[x] >= 15;
  PN.sellPrice = (game, x, type) => PN.marketPrice(game, type) * (PN.TRADE.SELL_PREMIUM + (friendly(game, x) ? PN.TRADE.FRIEND_DISCOUNT : 0));
  PN.buyPrice = (game, x, type) => PN.marketPrice(game, type) * (PN.TRADE.BUY_MARKUP - (friendly(game, x) ? PN.TRADE.FRIEND_DISCOUNT : 0));

  // How many units nation x will take from us now, given its need and its purse.
  PN.canSellTo = function (world, game, x, type) {
    const price = PN.sellPrice(game, x, type);
    const purse = Math.floor(Math.max(0, game.treasury[x]) * PN.TRADE.SPEND_SHARE / price);
    return Math.max(0, Math.min(Math.floor(game.appetite[x][type]), purse, Math.floor(game.stock[game.player][type])));
  };
  PN.canBuyFrom = function (world, game, x, type) {
    const price = PN.buyPrice(game, x, type);
    return Math.max(0, Math.min(Math.floor(game.stock[x][type]), Math.floor(Math.max(0, game.treasury[game.player]) / price)));
  };

  function deal(game, x, qty) {
    if (qty >= PN.TRADE.DEAL_MIN && game.dealTurn[x] !== game.turn) {
      game.dealTurn[x] = game.turn;
      game.opinion[x] = clamp(game.opinion[x] + PN.TRADE.DEAL_OPINION, -100, 100);
    }
  }

  PN.sellTo = function (world, game, x, type, qty) {
    if (PN.canTradeWith(world, game, x)) return 0;
    qty = Math.min(qty, PN.canSellTo(world, game, x, type));
    if (qty <= 0) return 0;
    const money = Math.round(qty * PN.sellPrice(game, x, type));
    const P = game.player;
    game.stock[P][type] -= qty; // they use it up rather than stockpile it
    game.appetite[x][type] -= qty;
    game.treasury[P] += money;
    game.treasury[x] -= money;
    game.sales[P] += money;
    deal(game, x, qty);
    game.log.push({ turn: game.turn, kind: 'trade', nations: [P, x], headline: PN.RESOURCES[type].name + ' Sold to ' + world.nations[x].name, text: 'We sell ' + qty + ' ' + PN.RESOURCES[type].name.toLowerCase() + ' to ' + world.nations[x].name + ' for ' + money + '.' });
    return money;
  };

  PN.buyFrom = function (world, game, x, type, qty) {
    if (PN.canTradeWith(world, game, x)) return 0;
    qty = Math.min(qty, PN.canBuyFrom(world, game, x, type));
    if (qty <= 0) return 0;
    const money = Math.round(qty * PN.buyPrice(game, x, type));
    const P = game.player;
    game.stock[x][type] -= qty;
    game.stock[P][type] += qty;
    game.treasury[P] -= money;
    game.treasury[x] += money;
    deal(game, x, qty);
    game.log.push({ turn: game.turn, kind: 'trade', nations: [P, x], headline: PN.RESOURCES[type].name + ' Bought from ' + world.nations[x].name, text: 'We buy ' + qty + ' ' + PN.RESOURCES[type].name.toLowerCase() + ' from ' + world.nations[x].name + ' for ' + money + '.' });
    return money;
  };

  // ---- Supply contracts: a fixed amount every turn at a fixed price ----
  PN.contractTerms = function (world, game, x, type) {
    const qty = PN.want(world, game, x, type);
    return { qty, price: Math.round(PN.marketPrice(game, type) * PN.TRADE.CONTRACT_PREMIUM * 10) / 10, turns: PN.TRADE.CONTRACT_TURNS };
  };

  PN.canContract = function (world, game, x, type) {
    const no = (reason) => ({ ok: false, reason });
    const blocked = PN.canTradeWith(world, game, x);
    if (blocked) return no(blocked);
    if (game.contracts.some((c) => c.to === x && c.type === type)) return no('We already supply them');
    if (game.opinion[x] < PN.TRADE.CONTRACT_MIN_OPINION) return no(world.nations[x].name + ' will not sign a contract with us below opinion ' + PN.TRADE.CONTRACT_MIN_OPINION);
    if (PN.contractTerms(world, game, x, type).qty < 1) return no(world.nations[x].name + ' does not need any');
    return { ok: true };
  };

  PN.signContract = function (world, game, x, type) {
    if (!PN.canContract(world, game, x, type).ok) return false;
    const t = PN.contractTerms(world, game, x, type);
    game.contracts.push({ id: game.nextContractId++, to: x, type, qty: t.qty, price: t.price, turnsLeft: t.turns, missed: 0 });
    game.opinion[x] = clamp(game.opinion[x] + PN.TRADE.CONTRACT_OPINION, -100, 100);
    game.log.push({ turn: game.turn, kind: 'trade', nations: [game.player, x], headline: 'Supply Deal Signed with ' + world.nations[x].name, text: 'We will deliver ' + t.qty + ' ' + PN.RESOURCES[type].name.toLowerCase() + ' a turn to ' + world.nations[x].name + ' for ' + t.turns + ' turns, at ' + t.price + ' a unit.' });
    return true;
  };

  PN.cancelContract = function (world, game, id) {
    const c = game.contracts.find((k) => k.id === id);
    if (!c) return false;
    game.contracts = game.contracts.filter((k) => k !== c);
    game.opinion[c.to] = clamp(game.opinion[c.to] + PN.TRADE.CONTRACT_BREAK, -100, 100);
    game.log.push({ turn: game.turn, kind: 'trade', nations: [game.player, c.to], headline: 'We Break Our Supply Deal with ' + world.nations[c.to].name, text: 'Deliveries of ' + PN.RESOURCES[c.type].name.toLowerCase() + ' to ' + world.nations[c.to].name + ' stop. They will remember it.' });
    return true;
  };

  // Lasting goodwill from contracts we are keeping (see diplomacy.js).
  PN.resourceFactors = function (world, game, x) {
    if (!game.contracts) return [];
    return game.contracts.filter((c) => c.to === x).map((c) => ({ label: 'We supply them ' + PN.RESOURCES[c.type].name.toLowerCase(), value: PN.TRADE.CONTRACT_OPINION }));
  };

  // ---- Each turn ----
  PN.resourceTurn = function (world, game, rng, log) {
    const T = PN.TRADE;
    const P = game.player;
    // game.sales already holds what we sold by hand this turn; the turn's
    // own sales are added below, reported, and then the count starts afresh.

    // Workings on land that has changed hands belong to the new owner.
    for (const ex of world.extractors) {
      const owner = world.owner[ex.cell];
      if (owner === ex.nation) continue;
      const was = ex.nation;
      ex.nation = owner;
      if (was === P || owner === P) log('trade', [owner, was], world.nations[owner].name + ' Takes Over the ' + ex.name, 'The ' + ex.name + ' now works for ' + world.nations[owner].name + (was === P ? ', not us.' : '.'));
    }

    // Computer-run nations open workings on their own deposits when they can afford to.
    for (const n of world.nations) {
      if (n.id === P || rng() > 0.25) continue;
      const options = world.deposits.filter((d) => world.owner[d.cell] === n.id && game.reserves[d.id] > 0 && PN.extractorsOn(world, d.id).length < PN.extractorSlots(d) && game.treasury[n.id] >= PN.EXTRACTORS[d.type].cost * 2);
      if (!options.length) continue;
      const d = rng.pick(options);
      const free = d.cells.filter((c) => world.owner[c] === n.id && PN.canBuildExtractor(world, game, n.id, c).ok);
      if (free.length) PN.buildExtractor(world, game, n.id, rng.pick(free));
    }

    // Construction, then the harvest.
    for (const ex of world.extractors) {
      if (ex.building > 0) {
        if (--ex.building === 0) {
          if (ex.nation === P) log('trade', [P], ex.repairing ? ex.name + ' Back in Production' : ex.name + ' Opens', ex.repairing ? 'Repairs are finished and the ' + ex.name + ' is working again.' : 'The ' + ex.name + ' begins work.');
          ex.repairing = false; // knocked out by a disaster (see disasters.js)
        }
        continue;
      }
      const got = PN.extractorOutput(world, game, ex);
      game.reserves[ex.deposit] -= got;
      game.stock[ex.nation][ex.type] += got;
      if (got > 0 && game.reserves[ex.deposit] < 1 && !PN.RESOURCES[ex.type].regrow && ex.nation === P) log('trade', [P], ex.name + ' Runs Dry', 'The ' + ex.name + ' has worked out its deposit.');
    }
    // Forests grow back.
    for (const d of world.deposits) {
      const R = PN.RESOURCES[d.type];
      if (R.regrow) game.reserves[d.id] = Math.min(d.max, game.reserves[d.id] + d.max * R.regrow);
    }

    // Our supply contracts.
    for (const c of game.contracts.slice()) {
      const X = world.nations[c.to];
      const name = PN.RESOURCES[c.type].name.toLowerCase();
      const blocked = PN.canTradeWith(world, game, c.to);
      if (blocked) {
        game.contracts = game.contracts.filter((k) => k !== c);
        log('trade', [P, c.to], 'Supply Deal with ' + X.name + ' Void', 'Our contract to supply ' + X.name + ' with ' + name + ' lapses. ' + blocked + '.');
        continue;
      }
      const sent = Math.min(c.qty, Math.floor(game.stock[P][c.type]));
      const money = Math.round(sent * c.price);
      game.stock[P][c.type] -= sent;
      game.treasury[P] += money;
      game.treasury[c.to] -= money;
      game.sales[P] += money;
      if (sent < c.qty) {
        c.missed++;
        game.opinion[c.to] = clamp(game.opinion[c.to] + T.CONTRACT_MISS, -100, 100);
        if (c.missed >= 2) {
          game.contracts = game.contracts.filter((k) => k !== c);
          game.opinion[c.to] = clamp(game.opinion[c.to] + T.CONTRACT_BREAK, -100, 100);
          log('trade', [P, c.to], X.name + ' Cancels Our Supply Deal', 'We have failed twice to deliver the ' + name + ' we promised. ' + X.name + ' tears up the contract.');
          continue;
        }
        log('trade', [P, c.to], 'Short Delivery to ' + X.name, 'We send only ' + sent + ' of the ' + c.qty + ' ' + name + ' promised to ' + X.name + '.');
      } else c.missed = 0;
      if (--c.turnsLeft <= 0) {
        game.contracts = game.contracts.filter((k) => k !== c);
        log('trade', [P, c.to], 'Supply Deal with ' + X.name + ' Completed', 'The last ' + name + ' under our contract reaches ' + X.name + '. It can be renewed.');
      }
    }

    // Everyone sells their surplus on the world market.
    for (const n of world.nations) {
      for (const r of PN.RESOURCE_IDS) {
        const keep = n.id === P ? game.keep[r] : T.AI_KEEP;
        const surplus = Math.floor(game.stock[n.id][r] - keep);
        if (surplus > 0) game.sales[n.id] += PN.sellToMarket(world, game, n.id, r, surplus);
      }
    }
    if (game.sales[P]) log('trade', [P], 'Resource Sales Bring In ' + game.sales[P], 'Sales of our natural resources earn ' + game.sales[P] + ' this turn.');
    game.lastSales = game.sales.slice();
    for (let i = 0; i < game.sales.length; i++) game.sales[i] = 0;

    // Needs build up; the market recovers and wanders.
    for (const n of world.nations) {
      if (n.id === P) continue;
      for (const r of PN.RESOURCE_IDS) {
        const w = PN.want(world, game, n.id, r);
        game.appetite[n.id][r] = Math.min(w * T.APPETITE_TURNS, game.appetite[n.id][r] + w);
      }
    }
    for (const r of PN.RESOURCE_IDS) {
      game.market.glut[r] *= T.GLUT_DECAY;
      const d = game.market.drift[r];
      game.market.drift[r] = clamp(d + (1 - d) * 0.1 + rng.range(-0.06, 0.06), T.DRIFT_MIN, T.DRIFT_MAX);
    }
  };
})((globalThis.PN = globalThis.PN || {}));
