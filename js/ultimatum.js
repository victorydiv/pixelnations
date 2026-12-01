// Standing up for an ally: demand that the nation holding land our ally lost
// in war hand it back, or face the consequences. No DOM access.
//
//   demandReturn (action on the holder X, arg = our ally Y)
//     X weighs our strength and Y's against its own, and its opinion of us.
//     Yes: the land goes back to Y. No: we issue an ultimatum.
//   An ultimatum runs ULTIMATUM_TURNS; X may still back down each turn, more
//   readily with our forces massed on its border. When it expires, we have
//   ACT_TURNS to act: war on X is then seen abroad as provoked, and Y joins it.
//   Letting the moment pass costs us Y's trust.
//
// State on the game object:
//   game.ultimatums[x]  { ally, issued, deadline } an ultimatum to nation x
//   game.casusBelli[x]  { ally, until } an expired ultimatum we may enforce by war
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const pairKey = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);
  const kit = PN.diploKit;

  PN.ULTIMATUM = {
    ULTIMATUM_TURNS: 3,
    ACT_TURNS: 6, // after it expires, we have this long to enforce it
    COOLDOWN: 8, // before the same demand can be made again after it is settled
    BASE: 0.1, // chance they hand the land back at once...
    PER_ODDS: 0.3, // ...plus this per unit our side's strength outweighs theirs
    PER_OPINION: 0.004, // ...plus this per point of their opinion of us
    PER_CELL: 0.002, // ...less this per cell at stake
    MAX: 0.85,
    RELENT: 0.35, // each turn of an ultimatum, the share of that chance they relent with...
    RELENT_PRESSURE: 0.08, // ...plus this per point of our forces on their border
    DEMAND_OPINION: -10, // the holder resents being told
    DEMAND_TENSION: 15,
    ALLY_GRATEFUL: 15, // our ally, when the land comes back
    ALLY_BACKED: 6, // our ally, at seeing us take up its cause
    ALLY_LET_DOWN: -20, // our ally, when we let an expired ultimatum go
    OTHERS_LET_DOWN: -3, // everyone else, at an empty threat
    YIELD_OPINION: -8, // the holder, when it gives in
  };

  PN.initUltimatums = function (game) {
    game.ultimatums = game.ultimatums || {};
    game.casusBelli = game.casusBelli || {};
  };

  // Cells nation `victim` lost to `holder` in war that `holder` still has.
  PN.heldFrom = function (world, game, holder, victim) {
    const cells = new Set();
    for (const e of game.borderLog || []) {
      if (e.from !== victim || e.to !== holder) continue;
      if (e.cause && e.cause !== 'cutoff' && e.cause !== 'surrender') continue; // given up in peace, not taken
      for (const c of e.cells) if (world.owner[c] === holder) cells.add(c);
    }
    return [...cells];
  };

  // Our allies with land held by nation x: [{ ally, cells }].
  PN.alliesWronged = function (world, game, x) {
    const out = [];
    for (const y of world.nations) {
      if (y.id === game.player || y.id === x || PN.gone(world, y.id) || !game.policy[y.id].alliance) continue;
      const cells = PN.heldFrom(world, game, x, y.id);
      if (cells.length) out.push({ ally: y.id, cells });
    }
    return out;
  };

  // How likely x is to hand back ally y's land when asked.
  PN.returnChance = function (world, game, x, y) {
    const U = PN.ULTIMATUM;
    const ours = PN.warPower(world, game.player) + PN.warPower(world, y);
    const odds = (ours + 10) / (PN.warPower(world, x) + 10); // evens when neither side has much under arms
    const cells = PN.heldFrom(world, game, x, y).length;
    return clamp(U.BASE + U.PER_ODDS * (odds - 1) + U.PER_OPINION * game.opinion[x] - U.PER_CELL * cells, 0.02, U.MAX);
  };

  // x gives y its land back. Returns the cities that went with it.
  function giveBack(world, game, x, y) {
    const cells = PN.heldFrom(world, game, x, y);
    return { cells: cells.length, cities: PN.transferLand(world, game, x, y, cells, 'cession') };
  }

  const landText = (got) => got.cells + ' cells' + (got.cities.length ? ', with ' + got.cities.join(', ') + ',' : '');

  Object.assign(kit.ACTIONS, {
    demandReturn: {
      check(c) {
        const Y = c.world.nations[c.arg];
        if (!Y || !c.game.policy[c.arg] || !c.game.policy[c.arg].alliance) return 'Only on behalf of an ally';
        if (!PN.heldFrom(c.world, c.game, c.X.id, c.arg).length) return c.X.name + ' holds no land taken from ' + Y.name + ' in war';
        if (c.game.war[c.X.id]) return 'We are already at war with ' + c.X.name;
        if (PN.hostile(c.game, c.X.id, c.arg)) return c.X.name + ' and ' + Y.name + ' are still at war';
        if (c.game.ultimatums[c.X.id]) return 'Our ultimatum to ' + c.X.name + ' already stands';
        if (c.game.casusBelli[c.X.id]) return 'Our ultimatum has expired: enforce it, or let it go';
        return kit.cooling(c, 'demandReturn:' + c.arg);
      },
      run(c) {
        const U = PN.ULTIMATUM;
        const { world, game, X, P } = c;
        const Y = world.nations[c.arg];
        const chance = PN.returnChance(world, game, X.id, Y.id);
        const rng = PN.makeRng(world.seed + '|demand|' + game.turn + '|' + X.id + '|' + Y.id);
        game.cooldown['demandReturn:' + Y.id + ':' + X.id] = game.turn + U.COOLDOWN;
        const deltas = [];
        if (rng() < chance) {
          const got = giveBack(world, game, X.id, Y.id);
          kit.bump(game, deltas, X.id, U.YIELD_OPINION);
          kit.bump(game, deltas, Y.id, U.ALLY_GRATEFUL);
          return { headline: X.name + ' Returns ' + Y.name + "'s Land", text: 'Faced with our demand, ' + X.name + ' hands ' + landText(got) + ' back to our ally ' + Y.name + '.', deltas };
        }
        kit.bump(game, deltas, X.id, U.DEMAND_OPINION);
        kit.bump(game, deltas, Y.id, U.ALLY_BACKED); // glad to see us take up its cause
        const key = pairKey(P, X.id);
        if (game.tension[key] !== undefined) game.tension[key] = clamp(game.tension[key] + U.DEMAND_TENSION, 0, 100);
        game.ultimatums[X.id] = { ally: Y.id, issued: game.turn, deadline: game.turn + U.ULTIMATUM_TURNS };
        return { kind: 'tension', headline: 'Ultimatum to ' + X.name, text: X.name + ' refuses to hand back the land it took from our ally ' + Y.name + '. We give it until turn ' + (game.turn + U.ULTIMATUM_TURNS) + ' to think again, or face the consequences.', deltas };
      },
    },
    dropUltimatum: {
      check: (c) => (c.game.ultimatums[c.X.id] || c.game.casusBelli[c.X.id] ? null : 'No ultimatum stands'),
      run(c) {
        const { world, game, X } = c;
        const u = game.ultimatums[X.id] || game.casusBelli[X.id];
        delete game.ultimatums[X.id];
        delete game.casusBelli[X.id];
        return letDown(world, game, X.id, u.ally, 'We let our ultimatum to ' + X.name + ' drop.');
      },
    },
  });

  function letDown(world, game, x, y, opening) {
    const U = PN.ULTIMATUM;
    const deltas = [];
    kit.bump(game, deltas, y, U.ALLY_LET_DOWN);
    for (const z of world.nations) if (z.id !== game.player && z.id !== x && z.id !== y && !PN.gone(world, z.id)) kit.bump(game, deltas, z.id, U.OTHERS_LET_DOWN);
    return { headline: world.nations[y].name + ' Doubts Our Word', text: opening + ' ' + world.nations[x].name + ' keeps the land it took from ' + world.nations[y].name + ', and our ally wonders what our promises are worth.', deltas };
  }

  // Going to war over an expired ultimatum: the ally marches with us.
  const declareWar = kit.ACTIONS.declareWar;
  const baseRun = declareWar.run;
  declareWar.run = function (c) {
    const cb = c.game.casusBelli[c.X.id];
    const result = baseRun(c);
    if (!cb) return result;
    delete c.game.casusBelli[c.X.id];
    const Y = c.world.nations[cb.ally];
    if (PN.gone(c.world, Y.id) || !c.game.policy[Y.id].alliance || PN.hostile(c.game, Y.id, c.X.id)) return result;
    const key = pairKey(Y.id, c.X.id);
    c.game.aiWars[key] = { a: Y.id, b: c.X.id, since: c.game.turn, score: 0 };
    if (c.game.tension[key] !== undefined) c.game.tension[key] = 100;
    // Our ally is glad of it: added to its entry in the war's reactions, if it has one.
    const gain = PN.ULTIMATUM.ALLY_GRATEFUL;
    c.game.opinion[Y.id] = clamp(c.game.opinion[Y.id] + gain, -100, 100);
    const seen = result.deltas.find((d) => d.id === Y.id);
    if (seen) seen.delta += gain;
    else result.deltas.push({ id: Y.id, delta: gain });
    result.headline = 'We Go to War to Free ' + Y.name + "'s Land";
    result.text += ' Our ultimatum ignored, we march to win back what ' + c.X.name + ' took from ' + Y.name + ', and our ally joins us in the field.';
    return result;
  };

  // Each turn: an ultimatum may be heeded, expire, or (once expired) lapse.
  PN.ultimatumTurn = function (world, game, rng, log) {
    const U = PN.ULTIMATUM;
    const P = game.player;
    PN.initUltimatums(game);
    const push = (r) => log(r.kind || 'diplomacy', [P].concat(r.nations || []), r.headline, r.text + ' ' + kit.reactions(world, r.deltas));
    for (const key of Object.keys(game.ultimatums)) {
      const x = +key;
      const u = game.ultimatums[x];
      const X = world.nations[x];
      const Y = world.nations[u.ally];
      // Moot if the alliance is over, either side is gone, or the land is back.
      if (PN.gone(world, x) || PN.gone(world, u.ally) || !game.policy[u.ally].alliance || game.war[x] || !PN.heldFrom(world, game, x, u.ally).length) { delete game.ultimatums[x]; continue; }
      const pressure = PN.pressure(world, P, x).points;
      const relent = PN.returnChance(world, game, x, u.ally) * U.RELENT + U.RELENT_PRESSURE * pressure;
      if (rng() < relent) {
        delete game.ultimatums[x];
        const got = giveBack(world, game, x, u.ally);
        const deltas = [];
        kit.bump(game, deltas, u.ally, U.ALLY_GRATEFUL);
        kit.bump(game, deltas, x, U.YIELD_OPINION);
        push({ nations: [x, u.ally], headline: X.name + ' Bows to Our Ultimatum', text: X.name + ' backs down and returns ' + landText(got) + ' to our ally ' + Y.name + (pressure ? ', with our forces watching from across its border.' : '.'), deltas });
        continue;
      }
      if (game.turn >= u.deadline) {
        delete game.ultimatums[x];
        game.casusBelli[x] = { ally: u.ally, until: game.turn + U.ACT_TURNS };
        log('tension', [P, x, u.ally], 'Ultimatum to ' + X.name + ' Expires', X.name + ' has ignored our ultimatum and still holds ' + Y.name + "'s land. If we go to war over it by turn " + (game.turn + U.ACT_TURNS) + ', the world will call it provoked and ' + Y.name + ' will fight beside us. If we do nothing, ' + Y.name + ' will remember.');
      }
    }
    for (const key of Object.keys(game.casusBelli)) {
      const x = +key;
      const cb = game.casusBelli[x];
      if (PN.gone(world, x) || PN.gone(world, cb.ally) || !game.policy[cb.ally].alliance) { delete game.casusBelli[x]; continue; }
      if (!PN.heldFrom(world, game, x, cb.ally).length) { delete game.casusBelli[x]; continue; } // returned anyway
      if (game.turn < cb.until) continue;
      delete game.casusBelli[x];
      const r = letDown(world, game, x, cb.ally, 'Our ultimatum to ' + world.nations[x].name + ' comes to nothing.');
      push(Object.assign(r, { nations: [x, cb.ally] }));
    }
  };
})((globalThis.PN = globalThis.PN || {}));
