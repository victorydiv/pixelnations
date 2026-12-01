// Secession: when a nation is restless enough, one of its minority peoples
// may rise up and take its land across the border to a neighbour it feels
// closer to. No DOM access.
//
// A people will only join a neighbour that is either
//   - ruled by the same people (shared background), or
//   - governed the way that people traditionally governs itself (shared
//     beliefs: see group.tradition, set when the world is generated).
(function (PN) {
  'use strict';

  PN.REVOLT = {
    UNREST_AT: 45, // no revolts while the nation's unrest is below this
    CHANCE_PER_UNREST: 0.0012, // chance per turn = (unrest - 40) x this...
    KIN_MULTIPLIER: 1.5, // ...times this when the neighbour is ruled by the same people
    MIN_SHARE: 0.05, // the people must make up at least this share of the nation
    MIN_CELLS: 30, // and the land that would leave must be at least this big
    CAPITAL_GUARD: 3, // land this close to the capital never secedes
    CALM: 15, // unrest drops by this once the rebels have gone
    TENSION: 20, // added to tension between the two nations
    OPINION: -15, // how the losing nation feels about a player who takes its rebels in
  };

  const dist = (world, a, b) => Math.sqrt(Math.pow((a % world.W) - (b % world.W), 2) + Math.pow(((a / world.W) | 0) - ((b / world.W) | 0), 2));

  // The land of people g inside nation a that is joined to the border with b.
  function region(world, a, g, b) {
    const { W, H, land, owner, ethnic } = world;
    const cap = world.nations[a].capital.cell;
    const seen = new Uint8Array(W * H);
    const stack = [];
    const mine = (c) => land[c] && owner[c] === a && ethnic[c] === g && dist(world, c, cap) > PN.REVOLT.CAPITAL_GUARD;
    for (let i = W; i < W * (H - 1); i++) {
      if (!mine(i)) continue;
      if (owner[i - 1] === b || owner[i + 1] === b || owner[i - W] === b || owner[i + W] === b) { seen[i] = 1; stack.push(i); }
    }
    const cells = [];
    while (stack.length) {
      const i = stack.pop();
      cells.push(i);
      for (const nb of [i - 1, i + 1, i - W, i + W]) {
        if (!seen[nb] && mine(nb)) { seen[nb] = 1; stack.push(nb); }
      }
    }
    return cells;
  }

  // For each minority of nation a that could break away: where it would go,
  // why, how much land would leave, and the chance of it happening this turn.
  PN.secessionOptions = function (world, game, a) {
    const R = PN.REVOLT;
    const A = world.nations[a];
    const unrest = game.unrest[a];
    const out = [];
    for (const m of A.minorities) {
      if (m.share < R.MIN_SHARE) continue;
      let best = null;
      for (const b of A.neighbors) {
        const B = world.nations[b];
        const reason = B.majority === m.id ? 'kin' : B.government === world.groups[m.id].tradition ? 'beliefs' : null;
        if (!reason) continue;
        const cells = region(world, a, m.id, b);
        if (cells.length < R.MIN_CELLS || cells.length > A.area - 100) continue;
        // Kin come first; between equals, the neighbour touching more of their land.
        if (!best || (reason === 'kin' && best.reason !== 'kin') || (reason === best.reason && cells.length > best.cells.length)) best = { people: m.id, to: b, reason, cells };
      }
      if (!best) continue;
      best.chance = unrest < R.UNREST_AT ? 0 : (unrest - 40) * R.CHANCE_PER_UNREST * (best.reason === 'kin' ? R.KIN_MULTIPLIER : 1);
      out.push(best);
    }
    return out;
  };

  PN.landRegion = region; // land a people holds by a border (used when ceding land, see peacemaking.js)

  // Hand land from nation a to nation b peacefully. Returns the names of the
  // cities that went with it.
  PN.transferLand = function (world, game, a, b, cells, cause) {
    const taken = new Set(cells);
    const cities = world.cities.filter((c) => taken.has(c.cell)).map((c) => c.name);
    for (const c of cells) world.owner[c] = b;
    game.borderLog.push({ turn: game.turn, from: a, to: b, cells, cause });
    // The old nation's installations and troops don't go with the land.
    for (const base of world.bases.slice()) {
      const gone = base.kind === 'naval'
        ? base.nation === a && ![-1, 1, -world.W, world.W, -world.W - 1, -world.W + 1, world.W - 1, world.W + 1].some((d) => world.land[base.cell + d] && world.owner[base.cell + d] === a)
        : base.nation === a && taken.has(base.cell);
      if (gone) PN.removeBase(world, base.id);
    }
    for (const u of world.units) {
      if (u.nation === a && u.branch === 'army' && u.pos !== null && u.pos !== undefined && taken.has(u.pos)) { u.pos = null; u.near = []; u.order = null; }
    }
    PN.refreshTerritory(world, game);
    return cities;
  };

  function secede(world, game, a, option, log) {
    const R = PN.REVOLT;
    const A = world.nations[a];
    const B = world.nations[option.to];
    const people = world.groups[option.people];
    const cities = PN.transferLand(world, game, a, option.to, option.cells, 'secession');

    game.unrest[a] = Math.max(0, game.unrest[a] - R.CALM);
    const key = Math.min(a, option.to) + '-' + Math.max(a, option.to);
    if (game.tension[key] !== undefined) game.tension[key] = Math.min(100, game.tension[key] + R.TENSION);
    if (option.to === game.player) game.opinion[a] = Math.max(-100, game.opinion[a] + R.OPINION);

    const why = option.reason === 'kin' ? 'their kin across the border' : 'whose ' + PN.GOVERNMENTS[B.government].name.toLowerCase() + ' matches their own traditions';
    const us = a === game.player ? ' We lose ' : option.to === game.player ? ' We gain ' : ' ' + A.name + ' loses ';
    log('secession', [a, option.to], 'The ' + people.name + ' of ' + A.name + ' Secede to ' + B.name,
      'After long unrest, the ' + people.name + ' lands of ' + A.name + ' break away and join ' + B.name + ', ' + why + '.' + us + option.cells.length + ' cells'
      + (cities.length ? ', with ' + cities.join(', ') : '') + '.' + (option.to === game.player ? ' ' + A.name + ' blames us for taking them in.' : ''));
  }

  PN.secede = secede; // covert uprisings force one (see covert.js)

  // Each turn, every restless nation risks losing one of its minorities.
  PN.revoltTurn = function (world, game, rng, log) {
    for (const A of world.nations) {
      if (game.unrest[A.id] < PN.REVOLT.UNREST_AT) continue;
      for (const option of PN.secessionOptions(world, game, A.id)) {
        if (rng() >= option.chance) continue;
        secede(world, game, A.id, option, log);
        break; // one secession per nation per turn
      }
    }
  };
})((globalThis.PN = globalThis.PN || {}));
