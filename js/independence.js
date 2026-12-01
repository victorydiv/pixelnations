// Independence: a small piece of a nation cut off from the rest of it by
// another nation's land may declare itself a nation of its own. No DOM access.
//
// A pocket qualifies if it is a separate stretch of the nation's land that
// shares a border with some other nation, holds a town or city, and is small
// next to the nation it belongs to. Whether it breaks away depends on how
// restless its parent is, how foreign the people there are to their rulers,
// whether the parent has troops on the spot, and whether the parent is
// distracted by war or humbled by defeat.
//
// A new nation is appended to world.nations (its id is the next free one),
// and every per-nation table in the game grows to match. The world is rebuilt
// from its seed on load, so the nations born in play are saved and re-created:
//   game.born  [{ id, turn, parent, name, fullName, government, color, flag, capital, majority }]
(function (PN) {
  'use strict';

  PN.INDEPENDENCE = {
    MIN_CELLS: 8, // a pocket smaller than this is too small to stand alone
    MAX_SHARE: 0.25, // ...and one bigger than this share of its parent is not a "small" piece
    BASE: 0.03, // chance per turn, before the factors below
    UNREST_FROM: 25, // the parent's unrest counts above this
    FOREIGN: 1.5, // weight of the share of the pocket's land not of the ruling people
    GARRISON: 0.2, // multiplier while the parent has troops or a base there
    WAR: 1.5, // ...while the parent is at war
    DEFEAT: 1.5, // ...for a while after the parent surrendered
    DEFEAT_TURNS: 10,
    MIN_SCORE: 0.35, // below this (unrest and foreignness together) a pocket stays loyal
    MAX: 0.15,
    START_UNREST: 15, // a newborn nation is hopeful
    GRUDGE_ON_PLAYER: 20, // a nation that broke away from us remembers it
    TENSION: 70, // between the new nation and the one it left
    PARENT_CALM: 5, // the parent's unrest eases with a troublesome region gone
  };

  const dist = (world, a, b) => Math.hypot((a % world.W) - (b % world.W), ((a / world.W) | 0) - ((b / world.W) | 0));

  // ---- Pockets ----
  // Each stretch of nation a's land, apart from the one holding its capital,
  // that borders another nation's land: [{ cells, cities, borders }].
  PN.pockets = function (world, a) {
    const { W, H, land, owner } = world;
    const A = world.nations[a];
    if (!A.area) return [];
    const seen = new Uint8Array(W * H);
    const out = [];
    for (let s = 0; s < W * H; s++) {
      if (seen[s] || !land[s] || owner[s] !== a) continue;
      const cells = [s];
      seen[s] = 1;
      const borders = new Set();
      for (let k = 0; k < cells.length; k++) {
        const i = cells[k];
        for (const nb of [i - 1, i + 1, i - W, i + W]) {
          if (nb < 0 || nb >= W * H || !land[nb]) continue;
          if (owner[nb] === a) { if (!seen[nb]) { seen[nb] = 1; cells.push(nb); } } else borders.add(owner[nb]);
        }
      }
      if (cells.includes(A.capital.cell) || !borders.size) continue; // the heartland, or an island
      const set = new Set(cells);
      out.push({ cells, cities: world.cities.filter((c) => set.has(c.cell)).sort((x, y) => (y.population || 0) - (x.population || 0)), borders: [...borders] });
    }
    return out;
  };

  // How likely each of nation a's pockets is to break away this turn, and why.
  PN.independenceRisks = function (world, game, a) {
    const I = PN.INDEPENDENCE;
    const A = world.nations[a];
    const out = [];
    for (const p of PN.pockets(world, a)) {
      const r = { pocket: p, chance: 0, reasons: [], blocked: null };
      out.push(r);
      if (p.cells.length < I.MIN_CELLS) { r.blocked = 'too small to stand alone'; continue; }
      if (p.cells.length > A.area * I.MAX_SHARE) { r.blocked = 'too large a part of ' + A.name; continue; }
      if (!p.cities.length) { r.blocked = 'no town to govern from'; continue; }
      const unrest = Math.max(0, game.unrest[a] - I.UNREST_FROM) / (100 - I.UNREST_FROM);
      const foreign = p.cells.filter((c) => world.ethnic[c] !== A.majority).length / p.cells.length;
      const score = unrest + foreign * I.FOREIGN;
      if (unrest > 0) r.reasons.push('unrest in ' + A.name);
      if (foreign >= 0.2) r.reasons.push(Math.round(foreign * 100) + '% of its people are not ' + world.groups[A.majority].name);
      if (score < I.MIN_SCORE) { r.blocked = 'content under ' + A.name; continue; }
      let chance = I.BASE * score;
      const set = new Set(p.cells);
      const near = (cell) => set.has(cell) || [cell - 1, cell + 1, cell - world.W, cell + world.W].some((c) => set.has(c));
      const garrison = world.bases.some((b) => b.nation === a && b.kind === 'army' && near(b.cell)) || world.units.some((u) => u.nation === a && u.branch === 'army' && u.pos !== null && u.pos !== undefined && near(u.pos));
      if (garrison) { chance *= I.GARRISON; r.reasons.push('held down by our troops'.replace('our', A.id === game.player ? 'our' : 'its')); }
      if (PN.atWar(game, a)) { chance *= I.WAR; r.reasons.push(A.name + ' is at war'); }
      const beaten = (game.borderLog || []).some((e) => e.from === a && e.cause === 'surrender' && game.turn - e.turn <= I.DEFEAT_TURNS);
      if (beaten) { chance *= I.DEFEAT; r.reasons.push(A.name + ' was recently defeated'); }
      r.chance = Math.min(I.MAX, chance);
    }
    return out;
  };

  // ---- Growing the game's tables for a new nation ----
  function blank(v) { const o = {}; for (const r of PN.RESOURCE_IDS) o[r] = v; return o; }
  const PER_NATION = {
    treasury: () => 0, unrest: () => 0, grudge: () => 0, intel: () => 0, standDown: () => 0,
    policy: () => PN.newPolicy(), embargoedBy: () => false, opinion: () => 0, pressureFelt: () => 0,
    rebuild: () => 0, recovery: () => 0, memory: () => 0, deeds: () => [], renounced: () => false, talks: () => 0,
    stock: () => blank(0), appetite: () => blank(0), sales: () => 0, lastSales: () => 0, dealTurn: () => 0,
  };
  function growTables(world, game) {
    const n = world.nations.length;
    for (const k in PER_NATION) {
      const arr = game[k];
      if (!Array.isArray(arr)) continue;
      while (arr.length < n) arr.push(PER_NATION[k]());
    }
    if (game.market) game.market.depth = n / PN.TRADE.MARKET_NATIONS;
  }

  function refreshEnemies(world) {
    world.enemy = world.nations.map((a) => world.nations.map((b) => PN.relation(a.government, b.government).type === 'enemy'));
  }

  // Add a nation record (from game.born) to the world, without land yet.
  function addNation(world, rec) {
    const capital = Object.assign({}, rec.capital);
    const n = {
      id: rec.id, name: rec.name, fullName: rec.fullName, government: rec.government, color: rec.color, flag: rec.flag,
      capital, capital0: Object.assign({}, capital), government0: rec.government, fullName0: rec.fullName,
      area: 0, share: 0, neighbors: [], borderLength: new Map(), label: { x: capital.x, y: capital.y, depth: 0, run: 1 },
      cities: [], peoples: [], minorities: [], majority: rec.majority, cohesion: 0, unrest: 0, born: { turn: rec.turn, parent: rec.parent },
    };
    world.nations[rec.id] = n;
    return n;
  }

  // ---- New game and loading ----
  // Back to the nations the world was made with.
  PN.resetIndependence = function (world) {
    if (world.nationCount0 === undefined) world.nationCount0 = world.nations.length;
    if (world.nations.length !== world.nationCount0) {
      world.nations.length = world.nationCount0;
      refreshEnemies(world);
    }
  };
  // Re-create a loaded game's new nations (before its borders are restored).
  PN.restoreIndependence = function (world, born) {
    PN.resetIndependence(world);
    for (const rec of born || []) addNation(world, rec);
    refreshEnemies(world);
    PN.refreshPeoples(world);
  };
  PN.initIndependence = function (game) {
    game.born = game.born || [];
  };

  // ---- Breaking away ----
  PN.declareIndependence = function (world, game, a, pocket, rng, log) {
    const I = PN.INDEPENDENCE;
    const P = game.player;
    const A = world.nations[a];
    const id = world.nations.length;
    // Its people: whoever holds most of the pocket.
    const tally = new Map();
    for (const c of pocket.cells) tally.set(world.ethnic[c], (tally.get(world.ethnic[c]) || 0) + 1);
    const people = [...tally.entries()].sort((x, y) => y[1] - x[1])[0][0];
    // Its government: the way its people traditionally rule themselves, if that
    // isn't the regime they are escaping; otherwise anything but.
    const govIds = Object.keys(PN.GOVERNMENTS);
    let government = world.groups[people].tradition;
    if (!government || government === A.government) government = rng.pick(govIds.filter((g) => g !== A.government));
    const namer = PN.makeNamer(rng);
    const name = namer.nation();
    const city = pocket.cities[0];
    const capital = { x: city.cell % world.W, y: (city.cell / world.W) | 0, cell: city.cell, name: city.name };
    // A map colour unlike those of the nations around it.
    const used = new Set(pocket.borders.concat([a]).map((o) => world.nations[o].color));
    const free = PN.PALETTE.map((_, k) => k).filter((k) => !used.has(k));
    const color = free.length ? rng.pick(free) : rng.int(PN.PALETTE.length);
    const rec = { id, turn: game.turn, parent: a, name, fullName: namer.fullName(name, government), government, color, flag: null, capital, majority: people };
    const n = addNation(world, rec);
    n.flag = rec.flag = PN.makeFlagFor(world, n, rng);
    refreshEnemies(world);
    PN.refreshPeoples(world); // claims and the like, sized for one more nation
    growTables(world, game);
    game.born.push(rec);

    PN.transferLand(world, game, a, id, pocket.cells, 'independence'); // redraws the map and its peoples

    // Its first days.
    game.treasury[id] = PN.taxes(world, id) * PN.RULES.START_TREASURY_TURNS;
    game.unrest[id] = I.START_UNREST;
    game.unrest[a] = Math.max(0, game.unrest[a] - I.PARENT_CALM);
    if (a === P) game.grudge[id] = I.GRUDGE_ON_PLAYER;
    game.opinion[id] = PN.opinionBaseline(world, game, id);
    game.memory[id] = game.opinion[id];
    const key = Math.min(a, id) + '-' + Math.max(a, id);
    game.tension[key] = Math.max(game.tension[key] || 0, I.TENSION);
    PN.initLeaders(world, game); // its first leader

    const whose = a === P ? 'our' : A.name + "'s";
    const cities = pocket.cities.map((c) => c.name);
    log('secession', [id, a], capital.name + ' Declares Independence from ' + (a === P ? 'Us' : A.name),
      'Cut off from the rest of ' + (a === P ? 'our nation' : A.name) + ', ' + whose + ' territory around ' + capital.name + ' proclaims itself the ' + n.fullName + ', a ' + PN.GOVERNMENTS[government].name.toLowerCase() + ' of the ' + world.groups[people].name + '. '
      + (a === P ? 'We lose ' : A.name + ' loses ') + pocket.cells.length + ' cells' + (cities.length > 1 ? ', with ' + cities.join(', ') : '') + '.');
    return n;
  };

  // Each turn, every nation's cut-off pockets may break away (one a turn per nation).
  PN.independenceTurn = function (world, game, rng, log) {
    PN.initIndependence(game);
    const count = world.nations.length;
    for (let a = 0; a < count; a++) {
      if (PN.gone(world, a)) continue;
      for (const r of PN.independenceRisks(world, game, a)) {
        if (!r.chance || rng() >= r.chance) continue;
        PN.declareIndependence(world, game, a, r.pocket, rng, log);
        break;
      }
    }
  };
})((globalThis.PN = globalThis.PN || {}));
