// The game itself: who the player is, what a turn does, and what things cost.
// Everything here is rules and state; nothing touches the DOM. A game is a
// plain object that sits alongside the generated world:
//   { player, turn, treasury[nationId], unrest[nationId], tension{"a-b"}, log[], unitCount{} }
// Bases live in world.bases and units in world.units (see military.js, units.js).
(function (PN) {
  'use strict';

  PN.RULES = {
    BASE_COST: { army: 60, naval: 90, air: 80, aa: 45 },
    BASE_UPKEEP: { army: 4, naval: 6, air: 5, aa: 2 }, // per turn; units cost extra (see units.js)
    TAX_BASE: 10, // every nation collects this much per turn...
    TAX_PER_PERSON: 1 / 40000, // ...plus this per city-dweller
    START_TREASURY_TURNS: 3, // nations start with this many turns of taxes banked
    UNREST_TAX_LOSS: 0.5, // share of taxes lost at unrest 100 (scales linearly)
    GARRISON_CALM: 4, // unrest removed by each army base...
    GARRISON_MAX: 3, // ...for up to this many bases
    DEBT_UNREST: 10, // unrest added while the treasury is in the red
    UNREST_DRIFT: 0.3, // how fast unrest moves toward its target each turn
    RIOT_AT: 50, // riots can break out at or above this unrest
    RIOT_CHANCE: 0.25,
    RIOT_COST: 0.2, // share of one turn's taxes lost to a riot
    TENSION_BASE: 20, // resting tension between any two neighbours
    TENSION_ENEMY: 30, // added if their governments are natural enemies
    TENSION_KINDRED: -10, // added if they share a system of government
    TENSION_CLAIM_MAX: 20, // added per territorial claim (scaled by its size)
    TENSION_DRIFT: 0.2,
    INCIDENT_AT: 60, // border incidents can happen at or above this tension
    INCIDENT_CHANCE: 0.2,
    INCIDENT_TENSION: 8, // each incident makes things worse
  };

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const pairKey = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);

  PN.population = (nation) => nation.cities.reduce((sum, c) => sum + c.population, 0);

  // Where tension between two neighbours settles if nothing disturbs it.
  // Pass the game to include the player's treaties, embargoes and closed borders.
  PN.tensionBaseline = function (world, a, b, game) {
    const R = PN.RULES;
    const rel = PN.relation(world.nations[a].government, world.nations[b].government).type;
    let t = R.TENSION_BASE + (rel === 'enemy' ? R.TENSION_ENEMY : rel === 'kindred' ? R.TENSION_KINDRED : 0);
    for (const claim of [world.claimOn[a][b], world.claimOn[b][a]]) {
      // A claim the player has publicly renounced no longer strains the border.
      if (claim && !(game && game.renounced && claim.claimant === game.player && game.renounced[claim.target])) t += Math.min(R.TENSION_CLAIM_MAX, claim.share * 100);
    }
    if (game && game.policy && (a === game.player || b === game.player)) t += PN.tensionShift(game, a === game.player ? b : a);
    // Forces massed on either side of the border (allies don't alarm each other).
    const allied = game && game.policy && (a === game.player || b === game.player) && game.policy[a === game.player ? b : a].alliance;
    if (!allied) t += PN.deployTension(world, a, b);
    if (game && game.pacts) t += PN.pactTension(game, a, b); // trade agreements and alliances between other nations (see pacts.js)
    if (game && game.leaders) t += PN.leaderTension(game, a, b); // new leaders' tempers toward their neighbours (see leaders.js)
    return clamp(Math.round(t), 0, 100);
  };

  PN.tension = (game, a, b) => game.tension[pairKey(a, b)];

  PN.taxes = (world, id) => Math.round(PN.RULES.TAX_BASE + PN.population(world.nations[id]) * PN.RULES.TAX_PER_PERSON);

  // One nation's money for the coming turn.
  PN.budget = function (world, game, id) {
    const R = PN.RULES;
    const taxes = PN.taxes(world, id);
    const unrestLoss = Math.round(taxes * R.UNREST_TAX_LOSS * (game.unrest[id] / 100));
    let baseUpkeep = 0;
    let unitUpkeep = 0;
    for (const b of world.bases) if (b.nation === id) baseUpkeep += R.BASE_UPKEEP[b.kind];
    for (const u of world.units) if (u.nation === id) unitUpkeep += PN.UNIT_TYPES[u.type].upkeep;
    const covert = PN.covertUpkeep(game, id); // agents in the field (see covert.js)
    const industry = PN.industryUpkeep(world, id); // mines, derricks and forestry (see resources.js)
    const upkeep = baseUpkeep + unitUpkeep + industry;
    // Trade, embassies and embargo damage (see diplomacy.js).
    const d = game.policy ? PN.diplomacyBudget(world, game, id, taxes) : { trade: 0, embassies: 0, embargoLoss: 0, exchange: 0, autonomy: 0 };
    const rebuild = PN.rebuildCost(game, id); // repairing disaster damage (see disasters.js)
    return {
      taxes, unrestLoss, baseUpkeep, unitUpkeep, industry, upkeep,
      trade: d.trade, embassies: d.embassies, embargoLoss: d.embargoLoss, covert, exchange: d.exchange, autonomy: d.autonomy, rebuild,
      net: taxes - unrestLoss - upkeep + d.trade - d.embassies - d.embargoLoss - covert - d.exchange - d.autonomy - rebuild,
    };
  };

  // Where a nation's unrest is heading: its built-in ethnic pressure, eased
  // by garrisons and worsened by debt.
  PN.unrestTarget = function (world, game, id) {
    const R = PN.RULES;
    const garrisons = world.bases.filter((b) => b.nation === id && b.kind === 'army').length;
    let t = world.nations[id].unrest - R.GARRISON_CALM * Math.min(R.GARRISON_MAX, garrisons) + (game.treasury[id] < 0 ? R.DEBT_UNREST : 0);
    if (id === game.player && game.policy) t -= PN.borderCalm(world, game); // tight borders keep agitators out
    if (id === game.player && game.autonomy) t += PN.peaceUnrest(world, game); // autonomy calms, renounced claims rankle
    if (game.war && PN.atWar(game, id)) t += PN.WAR.UNREST; // war weariness
    if (game.disasters) t += PN.disasterUnrest(game, id); // distress after a disaster
    return clamp(t, 0, 100);
  };

  PN.newGame = function (world, playerId) {
    PN.resetIndependence(world); // only the nations the world was made with (see independence.js)
    PN.resetBattleState(world); // borders and bridges back to how the world was made
    const game = { player: playerId, turn: 1, treasury: [], unrest: [], tension: {}, log: [], unitCount: {}, autoCommand: true };
    world.units = [];
    world.nextUnitId = 1;
    for (const n of world.nations) {
      game.unrest[n.id] = n.unrest;
      game.treasury[n.id] = 0;
    }
    for (const n of world.nations) {
      game.treasury[n.id] = PN.budget(world, game, n.id).taxes * PN.RULES.START_TREASURY_TURNS;
      for (const o of n.neighbors) if (o > n.id) game.tension[pairKey(n.id, o)] = PN.tensionBaseline(world, n.id, o);
    }
    world.bases = [];
    world.nextBaseId = 1;
    world.extractors = [];
    world.nextExtractorId = 1;
    PN.initResources(world, game);
    PN.initDiplomacy(world, game);
    PN.initCovert(game);
    PN.initDisasters(world, game);
    PN.initLeaders(world, game);
    PN.initUnions(game);
    PN.initSurrender(game);
    PN.initUltimatums(game);
    PN.initPacts(game);
    PN.initIndependence(game);
    game.log.push({ turn: 1, kind: 'start', nations: [playerId], headline: 'New Hand at the Helm in ' + world.nations[playerId].name, text: 'You take charge of the ' + world.nations[playerId].fullName + '.' });
    return game;
  };

  // A site must be legal (see military.js) and the nation must be able to pay.
  PN.canBuild = function (world, game, nationId, kind, cell) {
    const site = PN.canPlaceBase(world, kind, nationId, cell);
    if (!site.ok) return site;
    const cost = PN.RULES.BASE_COST[kind];
    if (game.treasury[nationId] < cost) return { ok: false, reason: 'Costs ' + cost + ' — the treasury holds ' + game.treasury[nationId] };
    return { ok: true };
  };

  PN.build = function (world, game, nationId, kind, cell) {
    if (!PN.canBuild(world, game, nationId, kind, cell).ok) return null;
    const base = PN.placeBase(world, kind, nationId, cell);
    game.treasury[nationId] -= PN.RULES.BASE_COST[kind];
    return base;
  };

  PN.demolish = function (world, game, baseId) {
    PN.removeBase(world, baseId); // no refund; its units go too
  };

  // ---- Units ----
  PN.unitsAt = (world, baseId) => world.units.filter((u) => u.base === baseId);

  // A base trains one unit at a time, and holds only so many.
  PN.canTrain = function (world, game, baseId, type) {
    const no = (reason) => ({ ok: false, reason });
    const base = world.bases.find((b) => b.id === baseId);
    const t = PN.UNIT_TYPES[type];
    if (!base || !t) return no('No such base or unit type');
    if (t.branch !== base.kind) return no(t.name + ' cannot be trained at ' + PN.BASE_KINDS[base.kind].label.toLowerCase() + 's');
    if (base.producing) return no('Already training a unit here');
    if (PN.unitsAt(world, baseId).length >= PN.BASE_KINDS[base.kind].capacity) return no('This base is full');
    if (game.treasury[base.nation] < t.cost) return no('Costs ' + t.cost + ' — the treasury holds ' + game.treasury[base.nation]);
    return { ok: true };
  };

  PN.train = function (world, game, baseId, type) {
    if (!PN.canTrain(world, game, baseId, type).ok) return false;
    const base = world.bases.find((b) => b.id === baseId);
    game.treasury[base.nation] -= PN.UNIT_TYPES[type].cost;
    base.producing = { type, turnsLeft: PN.UNIT_TYPES[type].turns };
    return true;
  };

  PN.disband = function (world, unitId) {
    world.units = world.units.filter((u) => u.id !== unitId);
  };

  // Training finishes: the unit joins its base with a copy of its type's stats.
  function muster(world, game, base) {
    const type = base.producing.type;
    const key = base.nation + ':' + type;
    game.unitCount[key] = (game.unitCount[key] || 0) + 1;
    const unit = {
      id: world.nextUnitId++,
      type,
      branch: PN.UNIT_TYPES[type].branch,
      nation: base.nation,
      base: base.id,
      name: PN.unitName(type, game.unitCount[key]),
      stats: Object.assign({}, PN.UNIT_TYPES[type].stats),
      pos: null, // at its base until deployed (see deploy.js)
      near: [],
      order: null, // standing order once in the field (see battle.js)
      xp: 0,
      report: [],
    };
    world.units.push(unit);
    base.producing = null;
    return unit;
  }

  // ---- Wary neighbours ----
  // A computer-run nation on the player's border expects that it may be
  // attacked, and arms to match: it aims for a share of the player's
  // fighting strength that rises with tension, ill will and troops massed
  // on its frontier, and digs in with garrisons, forward bases and AA guns.
  PN.WARY = {
    BASE: 0.5, // share of the player's strength a calm neighbour keeps...
    TENSION: 0.4, // ...plus this much more at tension 100
    DISLIKE: 0.3, // ...and at opinion -100
    PRESSURE: 0.03, // ...and per point of our forces on its border
    PRESSURE_MAX: 0.3,
    PACT: -0.15, // a non-aggression treaty reassures it
    WAR: 1.2, // at war with us: everything it can muster
    MAX: 1.25,
    TRAIN_MARGIN: 1.15, // keeps this many times a unit's cost in hand
    EXTRA_BASES: 3, // bases it may add beyond its peacetime limit
    GUARD_SHARE: 0.5, // share of its divisions it posts on our border
  };

  // Fighting strength of everything a nation has, including units in training.
  const BRANCH_WEIGHT = { army: 1, air: 0.8, naval: 0.6 };
  PN.militaryPower = function (world, nation) {
    let p = 0;
    for (const u of world.units) if (u.nation === nation) p += (u.stats.attack + u.stats.defense) * (u.stats.strength / 100) * BRANCH_WEIGHT[u.branch] * (1 + PN.LEVEL.FRONT * PN.unitLevel(u)); // veterans count for more
    for (const b of world.bases) {
      if (b.nation !== nation || !b.producing) continue;
      const t = PN.UNIT_TYPES[b.producing.type];
      p += (t.stats.attack + t.stats.defense) * BRANCH_WEIGHT[t.branch];
    }
    return Math.round(p);
  };

  // How nation n sizes up the player next door, or null if it doesn't border
  // the player or is allied with them.
  //   ratio  share of the player's strength it wants
  //   target, power  the strength it wants and the strength it has
  //   short  true while it is below target
  PN.wariness = function (world, game, id) {
    const W = PN.WARY;
    const P = game.player;
    if (id === P || P === undefined || P < 0 || PN.gone(world, P) || PN.gone(world, id)) return null;
    if (!world.nations[id].neighbors.includes(P)) return null;
    const policy = game.policy ? game.policy[id] : null;
    if (policy && policy.alliance) return null;
    let ratio;
    if (game.war && game.war[id]) ratio = W.WAR;
    else {
      ratio = W.BASE + W.TENSION * (PN.tension(game, id, P) || 0) / 100;
      if (game.opinion) ratio += W.DISLIKE * Math.max(0, -game.opinion[id]) / 100;
      if (world.units.length) ratio += Math.min(W.PRESSURE_MAX, W.PRESSURE * PN.pressure(world, P, id).points);
      if (policy && policy.nonAggression) ratio += W.PACT;
      ratio = Math.min(W.MAX, ratio);
    }
    const target = Math.round(PN.militaryPower(world, P) * ratio);
    const power = PN.militaryPower(world, id);
    return { ratio, target, power, short: power < target };
  };

  // Its cities, nearest the player's capital first.
  function citiesFacing(world, game, n) {
    const cap = world.nations[game.player].capital;
    const sites = n.cities.length ? n.cities.slice() : n.capital ? [n.capital] : [];
    if (!cap) return sites;
    return sites.sort((a, b) => Math.hypot(a.x - cap.x, a.y - cap.y) - Math.hypot(b.x - cap.x, b.y - cap.y));
  }
  PN.citiesFacing = citiesFacing;

  // What it trains: a wary nation leans on infantry to hold ground and
  // fighters to meet bombers.
  const DEFENSIVE_MIX = {
    army: [['infantry', 0.5], ['artillery', 0.25], ['armor', 0.25]],
    air: [['fighter', 0.7], ['bomber', 0.3]],
    naval: [['destroyer', 0.5], ['submarine', 0.35], ['carrier', 0.15]],
  };
  function pickWeighted(rng, list) {
    let r = rng();
    for (const [v, w] of list) if ((r -= w) <= 0) return v;
    return list[list.length - 1][0];
  }

  // Computer-run nations fill their bases a unit at a time when flush; a
  // wary neighbour short of its target trains whenever it can pay for it.
  function aiTrain(world, game, n, rng, wary) {
    const urgent = wary && wary.short;
    if (!urgent && rng() > 0.4) return;
    const open = world.bases.filter((b) => b.nation === n.id && b.kind !== 'aa' && !b.producing && PN.unitsAt(world, b.id).length < PN.BASE_KINDS[b.kind].capacity);
    if (!open.length) return;
    if (!urgent) {
      const base = rng.pick(open);
      const type = rng.pick(PN.unitTypesFor(base.kind));
      if (game.treasury[n.id] >= PN.UNIT_TYPES[type].cost * 1.5) PN.train(world, game, base.id, type);
      return;
    }
    // Ground forces first: they are what stops an invasion.
    const base = open.find((b) => b.kind === 'army') || rng.pick(open);
    const type = pickWeighted(rng, DEFENSIVE_MIX[base.kind]);
    const t = PN.UNIT_TYPES[type];
    const net = PN.budget(world, game, n.id).net;
    if (game.treasury[n.id] >= t.cost * PN.WARY.TRAIN_MARGIN && net - t.upkeep >= 0) PN.train(world, game, base.id, type);
  }

  // An AA battery over the first of these cities without one.
  function aiBattery(world, game, n, rng, cities) {
    const R = PN.AIR.AA_CITY;
    const guns = world.bases.filter((b) => b.nation === n.id && b.kind === 'aa');
    const bare = cities.filter((c) => !guns.some((g) => Math.hypot(g.x - c.x, g.y - c.y) <= R));
    for (const c of bare.slice(0, 4)) {
      const spots = [];
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) if (dx * dx + dy * dy <= R * R) spots.push((c.y + dy) * world.W + c.x + dx);
      for (const cell of rng.shuffle(spots)) {
        if (!PN.canPlaceBase(world, 'aa', n.id, cell).ok) continue;
        const base = PN.build(world, game, n.id, 'aa', cell);
        if (base) return base;
      }
    }
    return null;
  }

  // Computer-run nations slowly fortify themselves when they can afford it.
  // A wary neighbour builds more, and builds facing the player.
  function aiBuild(world, game, n, rng, wary) {
    const mine = world.bases.filter((b) => b.nation === n.id);
    const guns = mine.filter((b) => b.kind === 'aa');
    const net = PN.budget(world, game, n.id).net;
    const afford = (kind, margin) => game.treasury[n.id] >= PN.RULES.BASE_COST[kind] * margin && net - PN.RULES.BASE_UPKEEP[kind] >= 0;
    // In wartime, guns for the sky over its biggest unguarded cities. A wary
    // neighbour guards the cities facing the player once the player has aircraft.
    const atWar = world.nations.some((o) => PN.hostile(game, n.id, o.id));
    // Troops come first: guns only once it is most of the way to the strength it wants.
    const playerAir = wary && wary.power >= wary.target * 0.6 && world.units.some((u) => u.nation === game.player && u.branch === 'air');
    if ((atWar || playerAir) && guns.length < Math.min(3, n.cities.length) && rng() < (wary ? 0.4 : 0.3) && afford('aa', wary ? 1.3 : 1.5)) {
      const cities = wary ? citiesFacing(world, game, n) : n.cities.slice().sort((a, b) => b.population - a.population);
      const base = aiBattery(world, game, n, rng, cities);
      if (base) return { base, wary: !!(wary && wary.short) };
    }
    // A wary nation short of strength with every barracks full adds bases.
    const training = mine.filter((b) => b.kind !== 'aa');
    const full = training.every((b) => b.producing || PN.unitsAt(world, b.id).length >= PN.BASE_KINDS[b.kind].capacity);
    const urgent = wary && wary.short && full;
    let limit = Math.min(4, 1 + Math.floor(n.area / 800)) + guns.length; // batteries don't count against the bases it wants
    if (urgent) limit += PN.WARY.EXTRA_BASES;
    if (mine.length >= limit || rng() > (urgent ? 0.6 : 0.35)) return null;
    // An army base first, then whichever kind it has fewest of. A wary nation
    // wants a second garrison before anything else, and a navy only if the
    // player has one.
    const count = (kind) => mine.filter((b) => b.kind === kind).length;
    let kind = 'army';
    if (count('army')) {
      let kinds = ['army', 'air', 'naval'];
      if (wary) kinds = world.units.some((u) => u.nation === game.player && u.branch === 'naval') ? kinds : ['army', 'air'];
      kind = rng.shuffle(kinds).sort((a, b) => count(a) - count(b))[0];
      if (wary && count('army') < 2) kind = 'army';
    }
    if (!afford(kind, urgent ? 1.2 : 1.5)) return null;
    // A nation stripped of its cities (by war or surrender) builds around its capital.
    let sites = n.cities.length ? n.cities : n.capital ? [n.capital] : [];
    if (wary && kind !== 'naval') sites = citiesFacing(world, game, n).slice(0, 2);
    if (!sites.length) return null;
    for (let tries = 0; tries < 50; tries++) {
      const c = rng.pick(sites);
      const cell = (c.y + rng.int(11) - 5) * world.W + c.x + rng.int(11) - 5;
      const base = PN.build(world, game, n.id, kind, cell);
      if (base) return { base, wary: !!(wary && wary.short) };
    }
    return null;
  }

  // The news when a neighbour starts arming against us (at most every so often).
  function noteWariness(world, game, n, wary, log) {
    if (!wary || !wary.short || wary.target < 20) return;
    game.waryNews = game.waryNews || {};
    const last = game.waryNews[n.id];
    if (last !== undefined && game.turn - last < 15) return;
    game.waryNews[n.id] = game.turn;
    log('military', [n.id, game.player], n.name + ' Arms Against Us', 'Alarmed by our forces, ' + n.name + ' expects an attack and is raising troops and fortifying its side of the border to match us.');
  }

  // Advance the world by one turn. Events are appended to game.log.
  PN.endTurn = function (world, game) {
    const R = PN.RULES;
    // Seeded per turn, so a saved game replays the same way after a reload.
    const rng = PN.makeRng(world.seed + '|turn|' + game.turn);
    // headline: how the newspaper announces it; text: the plain account.
    const log = (kind, nations, headline, text) => game.log.push({ turn: game.turn, kind, nations, headline, text });

    for (const n of world.nations) {
      const id = n.id;
      if (PN.gone(world, id)) continue; // joined another nation (see union.js)
      // Units in training get a turn closer, and join their base when ready.
      for (const base of world.bases) {
        if (base.nation !== id || !base.producing || --base.producing.turnsLeft > 0) continue;
        const unit = muster(world, game, base);
        if (id === game.player) log('military', [id], unit.name + ' Reports for Duty', 'The ' + unit.name + ' is ready at ' + base.name + '.');
      }

      const budget = PN.budget(world, game, id);
      game.treasury[id] += budget.net;
      PN.paidRebuild(game, id, budget.rebuild);

      // Unpaid forces melt away: each turn spent in debt costs the newest
      // unit, or a base once there are no units left.
      if (game.treasury[id] < 0) {
        const units = world.units.filter((u) => u.nation === id);
        const bases = world.bases.filter((b) => b.nation === id);
        if (units.length) {
          const lost = units[units.length - 1];
          PN.disband(world, lost.id);
          log('money', [id], 'Unpaid ' + lost.name + ' Disbands', n.name + ' cannot pay its forces: the ' + lost.name + ' disbands.');
        } else if (bases.length) {
          const lost = bases[bases.length - 1];
          PN.removeBase(world, lost.id);
          log('money', [id], n.name + ' Abandons ' + lost.name, n.name + ' cannot pay its forces: ' + lost.name + ' is abandoned.');
        }
      }

      const target = PN.unrestTarget(world, game, id);
      game.unrest[id] = clamp(Math.round(game.unrest[id] + (target - game.unrest[id]) * R.UNREST_DRIFT + rng.range(-2, 2)), 0, 100);

      if (game.unrest[id] >= R.RIOT_AT && rng() < R.RIOT_CHANCE) {
        const loss = Math.round(budget.taxes * R.RIOT_COST);
        game.treasury[id] -= loss;
        const city = (n.cities.length ? rng.pick(n.cities) : n.capital).name;
        log('unrest', [id], 'Riots Rock ' + city, 'Riots in ' + city + ' cost ' + n.name + ' ' + loss + ' in lost revenue.');
      }

      if (id !== game.player) {
        const wary = PN.wariness(world, game, id);
        noteWariness(world, game, n, wary, log);
        const built = aiBuild(world, game, n, rng, wary);
        if (built && built.wary) log('military', [id, game.player], n.name + ' Fortifies Against Us', 'Wary of our forces, ' + n.name + ' builds the ' + built.base.name + '.');
        else if (built) log('military', [id], n.name + ' Opens ' + built.base.name, n.name + ' builds the ' + built.base.name + '.');
        aiTrain(world, game, n, rng, wary);
        PN.aiDeploy(world, game, n, rng, log);
        PN.aiGuard(world, game, n, rng, wary, log);
      }
    }

    for (const n of world.nations) {
      for (const o of n.neighbors) {
        if (o < n.id) continue;
        const key = pairKey(n.id, o);
        let t = game.tension[key];
        t += (PN.tensionBaseline(world, n.id, o, game) - t) * R.TENSION_DRIFT + rng.range(-5, 5);
        if (t >= R.INCIDENT_AT && rng() < R.INCIDENT_CHANCE) {
          t += R.INCIDENT_TENSION;
          log('tension', [n.id, o], 'Shots Fired on ' + n.name + '–' + world.nations[o].name + ' Border', 'Border incident between ' + n.name + ' and ' + world.nations[o].name + '.');
        }
        game.tension[key] = clamp(Math.round(t), 0, 100);
      }
    }

    PN.covertTurn(world, game, rng, log);
    PN.revoltTurn(world, game, rng, log);
    PN.independenceTurn(world, game, PN.makeRng(world.seed + '|independence|' + game.turn), log); // cut-off pockets break away (see independence.js)
    PN.resourceTurn(world, game, PN.makeRng(world.seed + '|resources|' + game.turn), log);
    PN.disasterTurn(world, game, PN.makeRng(world.seed + '|disasters|' + game.turn), log);
    PN.invasionTurn(world, game, PN.makeRng(world.seed + '|invasion|' + game.turn), log);
    PN.warTurn(world, game, rng, log);
    PN.bridgeTurn(world, game, PN.makeRng(world.seed + '|bridges|' + game.turn), log);
    PN.leaderTurn(world, game, PN.makeRng(world.seed + '|leaders|' + game.turn), log);
    PN.diplomacyTurn(world, game, rng, log);
    PN.pactTurn(world, game, PN.makeRng(world.seed + '|pacts|' + game.turn), log); // deals other nations make (see pacts.js)
    PN.ultimatumTurn(world, game, PN.makeRng(world.seed + '|ultimatum|' + game.turn), log); // demands made for our allies (see ultimatum.js)

    game.turn++;
    if (game.log.length > 300) game.log = game.log.slice(-300);
  };

  // ---- Saving ----
  // The world is rebuilt from its seed, so a save only holds what play changed.
  PN.saveGame = function (world, game) {
    return {
      version: 3,
      player: game.player,
      turn: game.turn,
      treasury: game.treasury,
      unrest: game.unrest,
      tension: game.tension,
      log: game.log.slice(-120),
      bases: world.bases.map((b) => ({ id: b.id, kind: b.kind, nation: b.nation, cell: b.cell, name: b.name, producing: b.producing })),
      nextBaseId: world.nextBaseId,
      units: world.units,
      nextUnitId: world.nextUnitId,
      unitCount: game.unitCount,
      opinion: game.opinion,
      policy: game.policy,
      embargoedBy: game.embargoedBy,
      cooldown: game.cooldown,
      standing: game.standing,
      standingPrev: game.standingPrev,
      pressureFelt: game.pressureFelt,
      war: game.war,
      grudge: game.grudge,
      intel: game.intel,
      standDown: game.standDown,
      borderLog: game.borderLog,
      demolished: game.demolished,
      bridgeWorks: game.bridgeWorks,
      aiWars: game.aiWars,
      truce: game.truce,
      autoCommand: game.autoCommand,
      covert: game.covert,
      regimes: game.regimes,
      autonomy: game.autonomy,
      renounced: game.renounced,
      talks: game.talks,
      extractors: world.extractors,
      nextExtractorId: world.nextExtractorId,
      reserves: game.reserves,
      stock: game.stock,
      keep: game.keep,
      market: game.market,
      appetite: game.appetite,
      contracts: game.contracts,
      nextContractId: game.nextContractId,
      sales: game.sales,
      lastSales: game.lastSales,
      dealTurn: game.dealTurn,
      nextCovertId: game.nextCovertId,
      disasters: game.disasters,
      nextDisasterId: game.nextDisasterId,
      popLoss: game.popLoss,
      rebuild: game.rebuild,
      recovery: game.recovery,
      stormCount: game.stormCount,
      leaders: game.leaders,
      pastLeaders: game.pastLeaders,
      memory: game.memory,
      pairMemory: game.pairMemory,
      deeds: game.deeds,
      unions: game.unions,
      capitalMoves: game.capitalMoves,
      pendingRegime: game.pendingRegime,
      ultimatums: game.ultimatums,
      casusBelli: game.casusBelli,
      pacts: game.pacts,
      offers: game.offers,
      offerCool: game.offerCool,
      born: game.born,
    };
  };

  // Returns the game, or null if the save doesn't fit this world.
  PN.loadGame = function (world, data) {
    if (!data || [1, 2, 3].indexOf(data.version) === -1) return null;
    PN.restoreIndependence(world, data.born); // nations born in play (see independence.js)
    if (!world.nations[data.player] || data.treasury.length !== world.nations.length) { PN.resetIndependence(world); return null; }
    PN.resetBattleState(world);
    world.bases = data.bases.map((b) => Object.assign({ x: b.cell % world.W, y: (b.cell / world.W) | 0, producing: null }, b));
    world.nextBaseId = data.nextBaseId;
    world.units = data.units || []; // version 1 saves predate units
    world.nextUnitId = data.nextUnitId || 1;
    const game = { player: data.player, turn: data.turn, treasury: data.treasury, unrest: data.unrest, tension: data.tension, log: data.log, unitCount: data.unitCount || {}, autoCommand: data.autoCommand !== false };
    for (const k of ['war', 'grudge', 'intel', 'standDown', 'borderLog', 'demolished', 'bridgeWorks', 'aiWars', 'truce', 'covert', 'regimes', 'nextCovertId', 'autonomy', 'renounced', 'talks', 'reserves', 'stock', 'keep', 'market', 'appetite', 'contracts', 'nextContractId', 'sales', 'lastSales', 'dealTurn', 'disasters', 'nextDisasterId', 'popLoss', 'rebuild', 'recovery', 'stormCount', 'leaders', 'pastLeaders', 'memory', 'pairMemory', 'deeds', 'unions', 'capitalMoves', 'pendingRegime', 'ultimatums', 'casusBelli', 'pacts', 'offers', 'offerCool', 'born']) if (data[k]) game[k] = data[k];
    world.extractors = data.extractors || []; // saves from before resources
    world.nextExtractorId = data.nextExtractorId || 1;
    PN.initResources(world, game);
    PN.initWarState(world, game); // fills in anything an older save lacks
    PN.initCovert(game);
    if (data.policy) {
      for (const k of ['opinion', 'policy', 'embargoedBy', 'cooldown', 'standing', 'standingPrev']) game[k] = data[k];
    } else {
      PN.initDiplomacy(world, game); // saves from before diplomacy existed
    }
    PN.initPeace(world, game); // fills in anything an older save lacks
    PN.initDisasters(world, game); // ...and puts disaster losses back on the cities
    PN.initLeaders(world, game); // saves from before leaders get a set already in office
    PN.initUnions(game);
    PN.initSurrender(game);
    PN.initUltimatums(game);
    PN.initPacts(game);
    PN.initIndependence(game);
    game.pressureFelt = data.pressureFelt || world.nations.map(() => 0);
    for (const un of world.units) {
      if (un.pos === undefined) { un.pos = null; un.near = []; } // saves from before deployment
      if (un.xp === undefined) { un.xp = 0; un.order = null; } // ...and from before field combat
      un.report = un.report || [];
    }
    PN.restoreBattleState(world, game); // captured ground and blown bridges
    return game;
  };
})((globalThis.PN = globalThis.PN || {}));
