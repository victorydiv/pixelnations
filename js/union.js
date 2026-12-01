// Peaceful union: inviting a neighbour to join our nation. No DOM access.
//
// A nation weighs the offer on four counts (see PN.unionCase):
//   ideals   how it is governed beside how we are, and what its rulers would give up
//   peoples  whether the same people rule both, or live on both sides of the border
//   goals    enemies and threats we have in common, and the ties we have already built
//   trust    its opinion of us, old grievances, troubles at home, and its size beside ours
// If the case is strong enough it may accept. Its land, cities, forces, bases,
// workings, stockpile and treasury then become ours, and it leaves the map.
//
// A nation that has joined another owns no land (nation.area === 0); every
// turn-by-turn system skips such nations (see PN.gone).
//
// State on the game object:
//   game.unions[]  { nation, into, turn } every union so far
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const pairKey = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);

  PN.UNION = {
    MIN_OPINION: 40, // they will not even discuss it below this
    ACCEPT: 40, // the case must reach this before they will consider it...
    BASE_CHANCE: 0.35, // ...and are this likely to say yes at exactly that...
    PER_POINT: 0.0125, // ...rising by this for each point over it...
    MAX_CHANCE: 0.9, // ...up to this
    COST: 40, // talks, ceremonies and integration...
    COST_PER_TAX: 2, // ...plus this times their taxes
    COOLDOWN: 10, // turns before asking again after a refusal
    REFUSED: -6, // their opinion after turning us down
    // Ideals
    SAME_GOVERNMENT: 20,
    TRADITION: 10, // we are governed as their ruling people traditionally govern themselves
    // Rulers who would give up power to join us.
    SOVEREIGN: { empire: -25, monarchy: -15, theocracy: -10, junta: -10 },
    TEMPER: { dove: 5, moderate: 0, hawk: -10 },
    // Peoples
    SAME_PEOPLE: 15, // both ruled by the same people...
    SAME_PEOPLE_COHESION: 15, // ...plus this, scaled by how dominant that people is in both
    KIN_PER_SHARE: 100, // their people among us, or ours among them, per share of the land
    KIN_MAX: 15,
    STRANGERS: -10, // no people in common at all
    // Shared goals
    COMMON_THREAT: 8, // a hostile neighbour of theirs that is hostile to us too...
    COMMON_RIVAL: 5, // ...or a natural enemy of both
    COMMON_MAX: 20,
    THREAT_TENSION: 50,
    GUARANTEE: 10,
    ALLIANCE: 10,
    TRADE_PACT: 5,
    // Trust
    OPINION_FROM: 40, // opinion above this counts in favour...
    OPINION_DIV: 2, // ...one point per this many
    UNREST_FROM: 40, // a troubled nation looks for a firmer hand
    UNREST_DIV: 4,
    SIZE: 20, // a nation as big as us counts this much against
    // What happens when they join
    UNREST: 6, // unrest at home while the new provinces settle in...
    UNREST_KIN: 2, // ...less if the same people rule both
    ALARM: -6, // nations hostile to us, at our growing strength
    WELCOME: 3, // friends of both
  };

  PN.initUnions = function (game) {
    game.unions = game.unions || [];
  };

  // True once a nation has joined another and holds no land.
  PN.gone = (world, id) => !world.nations[id].area;
  PN.unionOf = (game, id) => (game.unions || []).find((u) => u.nation === id) || null;

  PN.unionCost = (world, x) => PN.UNION.COST + PN.UNION.COST_PER_TAX * PN.taxes(world, x);

  // Neighbours of x that x is wary of and that are no friends of ours either.
  function commonEnemies(world, game, x) {
    const U = PN.UNION;
    const P = game.player;
    const out = [];
    for (const y of world.nations) {
      if (y.id === P || y.id === x || PN.gone(world, y.id)) continue;
      const theirFoe = (PN.tension(game, x, y.id) || 0) >= U.THREAT_TENSION || PN.hostile(game, x, y.id);
      const ourFoe = PN.areRivals(world, P, y.id) || game.opinion[y.id] <= -15 || (PN.tension(game, P, y.id) || 0) >= U.THREAT_TENSION || !!game.war[y.id];
      if (theirFoe && ourFoe) out.push({ id: y.id, value: U.COMMON_THREAT });
      else if (PN.areRivals(world, x, y.id) && PN.areRivals(world, P, y.id)) out.push({ id: y.id, value: U.COMMON_RIVAL });
    }
    return out.sort((a, b) => b.value - a.value);
  }

  // The case for nation x joining us: what stands in the way outright
  // (blockers), what counts for and against (factors, each with a group),
  // the total, and the chance they say yes.
  PN.unionCase = function (world, game, x) {
    const U = PN.UNION;
    const P = game.player;
    const X = world.nations[x];
    const ours = world.nations[P];
    const pol = game.policy[x];
    const people = (id) => world.groups[id].name;
    const pct = (s) => Math.round(s * 100) + '%';
    const blockers = [];
    const factors = [];
    const add = (group, label, value) => { if (value) factors.push({ group, label, value: Math.round(value) }); };

    if (PN.gone(world, x)) return { blockers: [X.name + ' is no longer a nation'], factors, total: 0, chance: 0 };
    if (ours.neighbors.indexOf(x) === -1) blockers.push('Only a neighbour on our borders can join us');
    if (game.war[x]) blockers.push('Not while we are at war with them');
    else if (PN.atWar(game, x)) blockers.push(X.name + ' is fighting a war');
    if (!pol.embassy) blockers.push('Requires an embassy');
    if (X.area > ours.area) blockers.push(X.name + ' is larger than we are, and would sooner lead than follow');
    if (game.opinion[x] < U.MIN_OPINION) blockers.push(X.name + ' will not discuss it until its opinion of us reaches ' + U.MIN_OPINION + ' (now ' + game.opinion[x] + ')');

    // Ideals
    const rel = PN.relation(X.government, ours.government);
    if (rel.type === 'enemy') blockers.push('Our systems of government are natural enemies (' + rel.reason.toLowerCase() + ')');
    if (rel.type === 'kindred') add('ideals', 'A shared system of government', U.SAME_GOVERNMENT);
    if (world.groups[X.majority].tradition === ours.government && X.government !== ours.government) add('ideals', 'Our ' + PN.GOVERNMENTS[ours.government].name.toLowerCase() + ', the traditional way of the ' + people(X.majority), U.TRADITION);
    const leader = game.leaders && game.leaders[x];
    if (U.SOVEREIGN[X.government]) add('ideals', (leader ? PN.leaderName(leader) + "'s" : "Their ruler's") + ' reluctance to give up ' + (X.government === 'junta' ? 'command of the state' : X.government === 'theocracy' ? 'the rule of the clergy' : 'the throne'), U.SOVEREIGN[X.government]);
    if (leader && U.TEMPER[leader.temper]) add('ideals', 'A ' + PN.LEADERS.TEMPER[leader.temper].label + ' as their leader', U.TEMPER[leader.temper]);

    // Peoples
    const before = factors.length;
    if (X.majority === ours.majority) {
      add('peoples', 'The ' + people(X.majority) + ', who rule both nations', U.SAME_PEOPLE + U.SAME_PEOPLE_COHESION * Math.min(X.cohesion, ours.cohesion));
    } else {
      const theirsAmongUs = PN.diploKit.minorityShare(ours, X.majority);
      if (theirsAmongUs) add('peoples', 'Their ' + people(X.majority) + ' kin among us (' + pct(theirsAmongUs) + ' of our land)', Math.min(U.KIN_MAX, theirsAmongUs * U.KIN_PER_SHARE));
      const oursAmongThem = PN.diploKit.minorityShare(X, ours.majority);
      if (oursAmongThem) add('peoples', 'Our ' + people(ours.majority) + ' kin among them (' + pct(oursAmongThem) + ' of their land)', Math.min(U.KIN_MAX, oursAmongThem * U.KIN_PER_SHARE));
    }
    if (factors.length === before) add('peoples', 'No people in common', U.STRANGERS);

    // Shared goals
    const foes = commonEnemies(world, game, x);
    if (foes.length) add('goals', 'Common enemies: ' + foes.slice(0, 3).map((f) => world.nations[f.id].name).join(', ') + (foes.length > 3 ? ' and more' : ''), Math.min(U.COMMON_MAX, foes.reduce((s, f) => s + f.value, 0)));
    if (pol.guarantee !== null && pol.guarantee !== undefined) add('goals', 'Our guarantee of their borders', U.GUARANTEE);
    if (pol.alliance) add('goals', 'Our alliance', U.ALLIANCE);
    if (pol.tradePact) add('goals', 'Our trade agreement', U.TRADE_PACT);

    // Trust
    add('trust', 'Their opinion of us (' + game.opinion[x] + ')', (game.opinion[x] - U.OPINION_FROM) / U.OPINION_DIV);
    if (game.grudge[x] > 0) add('trust', 'Memory of our war', -game.grudge[x]);
    if (game.unrest[x] > U.UNREST_FROM) add('trust', 'Troubles at home (unrest ' + game.unrest[x] + ')', (game.unrest[x] - U.UNREST_FROM) / U.UNREST_DIV);
    add('trust', 'Their size beside ours (' + pct(X.area / ours.area) + ')', -U.SIZE * Math.min(1, X.area / ours.area));

    const total = factors.reduce((s, f) => s + f.value, 0);
    if (total < U.ACCEPT) blockers.push('Not enough in common: the case stands at ' + total + ', and must reach ' + U.ACCEPT);
    const chance = blockers.length ? 0 : clamp(U.BASE_CHANCE + (total - U.ACCEPT) * U.PER_POINT, 0, U.MAX_CHANCE);
    return { blockers, factors, total, chance };
  };

  // Everything of x's becomes ours. Called inside diploKit.shift, so the
  // change in how every other nation sees us is worked out around it.
  function absorb(world, game, x) {
    const P = game.player;
    const X = world.nations[x];
    // Forces, bases and workings change flags before the land moves, so they keep their places.
    for (const b of world.bases) if (b.nation === x) b.nation = P;
    for (const u of world.units) if (u.nation === x) { u.nation = P; u.name += ' (' + X.name + ')'; u.order = null; }
    for (const e of world.extractors) if (e.nation === x) e.nation = P;
    for (const r of PN.RESOURCE_IDS) { game.stock[P][r] += game.stock[x][r]; game.stock[x][r] = 0; }
    game.treasury[P] += game.treasury[x];
    game.treasury[x] = 0;
    if (game.rebuild) { game.rebuild[P] += game.rebuild[x]; game.rebuild[x] = 0; }
    const cells = [];
    for (let i = 0; i < world.owner.length; i++) if (world.land[i] && world.owner[i] === x) cells.push(i);
    const cities = PN.transferLand(world, game, x, P, cells, 'union');
    // Every tie with them ends; nobody else's dealings with them matter any more.
    game.policy[x] = PN.newPolicy();
    game.embargoedBy[x] = false;
    game.renounced[x] = false;
    game.grudge[x] = 0;
    for (const pol of game.policy) {
      pol.coalition = pol.coalition.filter((y) => y !== x);
      if (pol.guarantee === x) pol.guarantee = null;
    }
    game.covert = game.covert.filter((op) => op.target !== x);
    game.contracts = game.contracts.filter((c) => c.to !== x);
    game.unions.push({ nation: x, into: P, turn: game.turn });
    return { cells: cells.length, cities };
  }

  // ---- The proposal (carried out through PN.diplo) ----
  const kit = PN.diploKit;
  kit.ACTIONS.union = {
    check(c) {
      const k = PN.unionCase(c.world, c.game, c.X.id);
      return k.blockers[0] || kit.cooling(c, 'union') || kit.cost(c, PN.unionCost(c.world, c.X.id));
    },
    run(c) {
      const U = PN.UNION;
      const { world, game, X } = c;
      const P = c.P;
      const k = PN.unionCase(world, game, X.id);
      const cost = PN.unionCost(world, X.id);
      const leader = game.leaders && game.leaders[X.id];
      const who = leader ? PN.leaderName(leader) : 'The government of ' + X.name;
      const rng = PN.makeRng(world.seed + '|union|' + game.turn + '|' + X.id);
      if (rng() >= k.chance) {
        const deltas = [];
        game.treasury[P] -= Math.round(cost / 4); // the talks themselves
        game.cooldown['union:' + X.id] = game.turn + U.COOLDOWN;
        kit.bump(game, deltas, X.id, U.REFUSED);
        const against = k.factors.filter((f) => f.value < 0).sort((a, b) => a.value - b.value)[0];
        return { kind: 'union', headline: X.name + ' Rejects Union with Us', text: who + ' thanks us for the offer and declines it' + (against ? ', pointing to ' + against.label.charAt(0).toLowerCase() + against.label.slice(1) : '') + '. We may ask again after turn ' + game.cooldown['union:' + X.id] + '.', deltas };
      }
      game.treasury[P] -= cost;
      const kin = X.majority === world.nations[P].majority;
      const ourFoes = world.nations.filter((y) => y.id !== P && y.id !== X.id && !PN.gone(world, y.id) && (PN.areRivals(world, y.id, P) || PN.hostile(game, y.id, P) || game.opinion[y.id] <= -15));
      const friendsOfBoth = world.nations.filter((y) => y.id !== P && y.id !== X.id && !PN.gone(world, y.id) && PN.areFriends(world, y.id, X.id) && game.opinion[y.id] >= 15);
      let got;
      const deltas = kit.shift(world, game, () => { got = absorb(world, game, X.id); });
      for (const y of ourFoes) kit.bump(game, deltas, y.id, U.ALARM);
      for (const y of friendsOfBoth) if (ourFoes.indexOf(y) === -1) kit.bump(game, deltas, y.id, U.WELCOME);
      for (const y of world.nations[P].neighbors) {
        const key = pairKey(P, y);
        if (game.tension[key] !== undefined && ourFoes.some((f) => f.id === y)) game.tension[key] = clamp(game.tension[key] + 5, 0, 100);
      }
      game.unrest[P] = clamp(game.unrest[P] + (kin ? U.UNREST_KIN : U.UNREST), 0, 100);
      const why = k.factors.filter((f) => f.value > 0 && f.group !== 'trust').sort((a, b) => b.value - a.value).slice(0, 2).map((f) => f.label.charAt(0).toLowerCase() + f.label.slice(1));
      return {
        kind: 'union',
        headline: X.name + ' Joins Us in Peaceful Union',
        text: who + ' signs the act of union in ' + X.capital.name + (why.length ? ', citing ' + why.join(' and ') : '') + '. '
          + got.cells + ' cells' + (got.cities.length ? ', with ' + got.cities.join(', ') + ',' : '') + ' become ours, along with its forces and treasury. '
          + 'Integration costs ' + cost + (kin ? '.' : ', and the new provinces will take time to settle.'),
        deltas,
      };
    },
  };
})((globalThis.PN = globalThis.PN || {}));
