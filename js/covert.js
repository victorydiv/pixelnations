// Covert operations: the player's agents foment revolution inside another
// nation. No DOM access.
//
// An operation is either
//   - a revolt: we bankroll a faction that wants to remake the government in
//     a chosen image (backing = a government id), or
//   - an uprising: we arm one of the nation's minority peoples so they break
//     away (backing = a people id). Where their land goes is not ours to say:
//     they join whichever neighbour they feel closest to (see revolt.js).
//
// It runs for several turns, costing money every turn and stirring unrest,
// and may be exposed at any point. When it comes to a head it succeeds or
// fails — and success is not always what we paid for: revolutions get
// hijacked, collapse into civil war, or spread to our own minorities.
//
// State on the game object:
//   game.covert[]   running operations { id, target, kind, backing, since, turnsLeft }
//   game.regimes[]  every change of government { turn, nation, government, fullName }
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const pairKey = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);

  PN.COVERT = {
    COST: 80, // paid when the operation is launched...
    UPKEEP: 10, // ...and this every turn while it runs
    TURNS: 3, // turns before it comes to a head
    MAX_RUNNING: 2, // operations the player can run at once
    COOLDOWN: 5, // turns before another operation against the same nation
    AGITATION: 5, // unrest added to the target each turn the operation runs
    // Chance per turn that the operation is uncovered.
    EXPOSE_BASE: 0.05,
    EXPOSE_PER_GARRISON: 0.02, // per army base of theirs (up to 3)
    EXPOSE_EMBASSY: -0.02, // an embassy gives our agents cover
    EXPOSE_HOSTILE: 0.03, // a hostile government is watching us closely
    FAIL_EXPOSED: 0.35, // chance a failed rising is traced back to us
    // Chance it succeeds when it comes to a head.
    SUCCESS_BASE: 0.1,
    SUCCESS_PER_UNREST: 0.006, // unrest 50 -> +30%
    SUCCESS_PER_GARRISON: -0.05,
    SUCCESS_INTEL: 0.1, // our spies know where to push
    SUCCESS_TRADITION: 0.15, // revolt: the ruling people already lean that way
    SUCCESS_KIN: 0.1, // uprising: the rebels are our own people
    SUCCESS_PER_SHARE: 0.6, // uprising: bigger minorities rise more readily
    SUCCESS_MIN: 0.05,
    SUCCESS_MAX: 0.85,
    // How a successful revolt turns out (shares of 1).
    REVOLT_FATES: { installed: 0.55, hijacked: 0.25, civilWar: 0.2 },
    UPRISING_SPREAD: 0.3, // chance a successful uprising inflames the same people inside our borders
    LEAK: 0.25, // chance the world learns who was behind a success
    // Consequences.
    GRATITUDE: 25, // the regime we installed, toward us
    HIJACK_OPINION: -10, // the regime that stole our revolution
    EXPOSED_OPINION: -30, // the target, when our agents are caught
    EXPOSED_GRUDGE: 15, // ...a memory that fades like a war's
    EXPOSED_OTHERS: -4, // everyone else: nobody trusts a nation that does this
    EXPOSED_SAME_REGIME: -8, // ...worse for those governed like the target
    EXPOSED_TENSION: 20,
    RALLY: -12, // a failed plot rallies the target behind its government
    NEW_REGIME_CALM: -20, // unrest after a new government takes over
    CIVIL_WAR_UNREST: 30,
    CIVIL_WAR_COST: 2, // turns of the target's taxes lost to civil war
    REFUGEE_UNREST: 6, // our unrest, if we border a nation in civil war
    SPREAD_UNREST: 10, // our unrest, if an uprising spreads to our own minority
    INSURGENCY_UNREST: 20, // a rising with nowhere to go becomes an insurgency
  };

  PN.initCovert = function (game) {
    game.covert = game.covert || [];
    game.regimes = game.regimes || [];
    game.nextCovertId = game.nextCovertId || 1;
  };

  // ---- Governments that change in play ----
  // Remember each nation's government as generated, and put it back.
  PN.resetRegimes = function (world) {
    for (const n of world.nations) {
      if (n.government0 === undefined) { n.government0 = n.government; n.fullName0 = n.fullName; }
      n.government = n.government0;
      n.fullName = n.fullName0;
    }
    refreshEnemies(world);
  };

  // Reapply a loaded game's changes of government (before the map is refreshed).
  PN.restoreRegimes = function (world, game) {
    for (const r of game.regimes) {
      world.nations[r.nation].government = r.government;
      world.nations[r.nation].fullName = r.fullName;
    }
    refreshEnemies(world);
  };

  function refreshEnemies(world) {
    world.enemy = world.nations.map((a) => world.nations.map((b) => PN.relation(a.government, b.government).type === 'enemy'));
  }

  // A new government for nation x, by revolution or (for the player) reform.
  PN.changeRegime = changeRegime;
  function changeRegime(world, game, x, government) {
    const X = world.nations[x];
    const rng = PN.makeRng(world.seed + '|regime|' + game.turn + '|' + x);
    const fullName = PN.makeNamer(rng).fullName(X.name, government);
    X.government = government;
    X.fullName = fullName;
    game.regimes.push({ turn: game.turn, nation: x, government, fullName });
    if (PN.revolutionLeader) PN.revolutionLeader(world, game, x); // the new regime's own leader (see leaders.js)
    refreshEnemies(world);
    PN.refreshTerritory(world, game); // unrest, claims and every opinion follow from the new government
  }
  function revolution(world, game, x, government) {
    changeRegime(world, game, x, government);
    game.unrest[x] = clamp(game.unrest[x] + PN.COVERT.NEW_REGIME_CALM, 0, 100);
  }

  // ---- What the player can attempt ----
  const govName = (g) => PN.GOVERNMENTS[g].name;
  const garrisons = (world, x) => Math.min(3, world.bases.filter((b) => b.nation === x && b.kind === 'army').length);

  // Every operation the player could mount against nation x, with what we
  // expect of it: { kind, backing, label, odds, note }.
  PN.covertOptions = function (world, game, x) {
    const X = world.nations[x];
    const P = world.nations[game.player];
    const out = [];
    for (const g of Object.keys(PN.GOVERNMENTS)) {
      if (g === X.government) continue;
      const rel = PN.relation(g, P.government).type;
      out.push({
        kind: 'revolt', backing: g, label: 'Back a ' + govName(g).toLowerCase() + ' revolution',
        odds: PN.covertOdds(world, game, x, 'revolt', g),
        note: rel === 'kindred' ? 'They would govern as we do' : rel === 'enemy' ? 'Beware: a ' + govName(g).toLowerCase() + ' would be our natural enemy' : 'No natural friend or enemy of ours',
      });
    }
    for (const m of X.minorities) {
      if (m.share < PN.REVOLT.MIN_SHARE) continue;
      const people = world.groups[m.id].name;
      const dest = PN.secessionOptions(world, game, x).find((o) => o.people === m.id);
      out.push({
        kind: 'uprising', backing: m.id, label: 'Arm the ' + people + ' (' + Math.round(m.share * 100) + '%)',
        odds: PN.covertOdds(world, game, x, 'uprising', m.id),
        note: !dest ? 'No neighbour would take them in: at best an insurgency'
          : dest.to === game.player ? 'Their land would come to us'
          : 'Their land would go to ' + world.nations[dest.to].name + (PN.areRivals(world, game.player, dest.to) ? ', a rival of ours' : ''),
      });
    }
    return out;
  };

  // Chance the operation succeeds if it is not exposed first.
  PN.covertOdds = function (world, game, x, kind, backing) {
    const C = PN.COVERT;
    const X = world.nations[x];
    let p = C.SUCCESS_BASE + game.unrest[x] * C.SUCCESS_PER_UNREST + garrisons(world, x) * C.SUCCESS_PER_GARRISON;
    if (PN.hasIntel(game, x)) p += C.SUCCESS_INTEL;
    if (kind === 'revolt' && world.groups[X.majority].tradition === backing) p += C.SUCCESS_TRADITION;
    if (kind === 'uprising') {
      const m = X.minorities.find((o) => o.id === backing);
      p += (m ? m.share : 0) * C.SUCCESS_PER_SHARE;
      if (world.nations[game.player].majority === backing) p += C.SUCCESS_KIN;
    }
    return clamp(p, C.SUCCESS_MIN, C.SUCCESS_MAX);
  };

  PN.exposeChance = function (world, game, x) {
    const C = PN.COVERT;
    let p = C.EXPOSE_BASE + garrisons(world, x) * C.EXPOSE_PER_GARRISON;
    if (game.policy[x].embassy) p += C.EXPOSE_EMBASSY;
    if (game.opinion[x] <= -50) p += C.EXPOSE_HOSTILE;
    return clamp(p, 0.02, 0.5);
  };

  // Odds as the player hears them: exact with spies in place, a rough word otherwise.
  PN.covertOddsText = function (game, x, odds) {
    if (PN.hasIntel(game, x)) return Math.round(odds * 100) + '% chance of success';
    return (odds < 0.25 ? 'poor' : odds < 0.45 ? 'fair' : odds < 0.65 ? 'good' : 'excellent') + ' odds (send a spy for a firmer estimate)';
  };

  PN.covertRunning = (game, x) => game.covert.find((op) => op.target === x) || null;

  PN.canCovert = function (world, game, x, kind, backing) {
    const C = PN.COVERT;
    const no = (reason) => ({ ok: false, reason });
    const X = world.nations[x];
    if (!X || x === game.player) return no('Not possible');
    if (game.policy[x].alliance) return no('We do not plot against an ally');
    if (PN.covertRunning(game, x)) return no('An operation is already under way in ' + X.name);
    if (game.covert.length >= C.MAX_RUNNING) return no('Our agents are stretched: at most ' + C.MAX_RUNNING + ' operations at once');
    const ready = game.cooldown['covert:' + x] || 0;
    if (ready > game.turn) return no('Our networks in ' + X.name + ' are burned until turn ' + ready);
    if (!PN.covertOptions(world, game, x).some((o) => o.kind === kind && o.backing === backing)) return no('No such operation');
    if (game.treasury[game.player] < C.COST) return no('Costs ' + C.COST + ' — the treasury holds ' + game.treasury[game.player]);
    return { ok: true };
  };

  PN.launchCovert = function (world, game, x, kind, backing) {
    if (!PN.canCovert(world, game, x, kind, backing).ok) return false;
    game.treasury[game.player] -= PN.COVERT.COST;
    const op = { id: game.nextCovertId++, target: x, kind, backing, since: game.turn, turnsLeft: PN.COVERT.TURNS };
    game.covert.push(op);
    game.log.push({ turn: game.turn, kind: 'covert', nations: [game.player, x], headline: 'Operation ' + opName(op) + ' Begins', text: 'Our agents slip into ' + world.nations[x].name + ' to ' + aim(world, op) + '. It will come to a head in ' + PN.COVERT.TURNS + ' turns, at ' + PN.COVERT.UPKEEP + ' a turn.' });
    return true;
  };

  PN.abortCovert = function (world, game, x) {
    const op = PN.covertRunning(game, x);
    if (!op) return false;
    game.covert = game.covert.filter((o) => o !== op);
    game.cooldown['covert:' + x] = game.turn + 1;
    game.log.push({ turn: game.turn, kind: 'covert', nations: [game.player, x], headline: 'Operation ' + opName(op) + ' Called Off', text: 'Our agents are recalled from ' + world.nations[x].name + ' before anything comes of their work.' });
    return true;
  };

  // The player's running cost of operations (see PN.budget).
  PN.covertUpkeep = (game, id) => (id === game.player && game.covert ? game.covert.length * PN.COVERT.UPKEEP : 0);

  // ---- Telling the story ----
  const CODENAMES = ['Nightjar', 'Ember', 'Lantern', 'Thistle', 'Undertow', 'Kestrel', 'Grey Tide', 'Saltpetre', 'Foxglove', 'Long Winter', 'Tinder', 'Quiet Bell'];
  function opName(op) { return CODENAMES[(op.id * 7 + op.target) % CODENAMES.length]; }
  PN.covertName = opName;

  function aim(world, op) {
    return op.kind === 'revolt'
      ? 'bankroll a ' + govName(op.backing).toLowerCase() + ' revolution'
      : 'arm the ' + world.groups[op.backing].name + ' and raise them against their rulers';
  }

  // ---- Each turn ----
  PN.covertTurn = function (world, game, rng, log) {
    const C = PN.COVERT;
    const P = game.player;
    for (const op of game.covert.slice()) {
      const x = op.target;
      const X = world.nations[x];
      // An ally now, or a war over: the operation can carry on regardless —
      // except that a nation we've since allied with is off limits.
      if (game.policy[x].alliance) { finish(op); continue; }
      game.unrest[x] = clamp(game.unrest[x] + C.AGITATION, 0, 100);
      if (rng() < PN.exposeChance(world, game, x)) { exposed(op, 'Our agents are rounded up in ' + X.capital.name + ' before the plan can ripen.'); continue; }
      if (--op.turnsLeft > 0) continue;
      const odds = PN.covertOdds(world, game, x, op.kind, op.backing);
      if (rng() < odds) (op.kind === 'revolt' ? revoltSucceeds : uprisingSucceeds)(op);
      else if (rng() < C.FAIL_EXPOSED) exposed(op, 'The rising fails, and those taken alive name their paymasters.');
      else fizzles(op);
    }

    function finish(op) {
      game.covert = game.covert.filter((o) => o !== op);
      game.cooldown['covert:' + op.target] = game.turn + C.COOLDOWN;
    }

    function bump(x, d) { if (x !== P) game.opinion[x] = clamp(Math.round(game.opinion[x] + d), -100, 100); }
    function tension(x, d) { const k = pairKey(P, x); if (game.tension[k] !== undefined) game.tension[k] = clamp(game.tension[k] + d, 0, 100); }

    // The world learns we were behind it.
    function scandal(x, oldGovernment) {
      bump(x, C.EXPOSED_OPINION);
      game.grudge[x] = (game.grudge[x] || 0) + C.EXPOSED_GRUDGE;
      tension(x, C.EXPOSED_TENSION);
      for (const y of world.nations) {
        if (y.id === P || y.id === x) continue;
        bump(y.id, y.government === oldGovernment ? C.EXPOSED_SAME_REGIME : C.EXPOSED_OTHERS);
      }
    }

    function exposed(op, how) {
      const X = world.nations[op.target];
      finish(op);
      scandal(op.target, X.government);
      game.unrest[op.target] = clamp(game.unrest[op.target] + C.RALLY, 0, 100);
      log('covert', [P, op.target], 'Foreign Plot Unmasked in ' + X.name, how + ' ' + X.name + ' accuses us before the world of trying to ' + aim(world, op) + '. Its people rally behind their government, and every capital on the continent wonders whether it is next.');
    }

    function fizzles(op) {
      const X = world.nations[op.target];
      finish(op);
      game.unrest[op.target] = clamp(game.unrest[op.target] + C.RALLY / 2, 0, 100);
      log('covert', [P, op.target], 'Operation ' + opName(op) + ' Comes to Nothing', 'The rising we prepared in ' + X.name + ' never catches fire. Our agents slip home unrecognised; the money is gone.');
    }

    // A success might still be traced back to us.
    function leak(x, oldGovernment) {
      if (rng() >= C.LEAK) return '';
      scandal(x, oldGovernment);
      return ' But the trail leads back to us: abroad, we are named as the hand behind it.';
    }

    function revoltSucceeds(op) {
      const x = op.target;
      const X = world.nations[x];
      const old = X.government;
      finish(op);
      const roll = rng();
      const F = C.REVOLT_FATES;
      if (roll < F.installed) {
        revolution(world, game, x, op.backing);
        const wasWar = !!game.war[x];
        if (wasWar) PN.makePeace(world, game, x, { kind: 'white', amount: 0 });
        game.grudge[x] = 0; // the new rulers don't hold the old regime's quarrels against us
        bump(x, C.GRATITUDE);
        const told = leak(x, old);
        log('covert', [P, x], 'Revolution in ' + X.name + ': ' + govName(op.backing) + ' Proclaimed',
          'The ' + govName(old).toLowerCase() + ' of ' + X.name + ' falls. The new ' + X.fullName + ' owes its existence to our gold, and knows it.'
          + (wasWar ? ' Its first act is to make peace with us.' : '') + told);
      } else if (roll < F.installed + F.hijacked) {
        const gov = hijacker(old, op.backing);
        revolution(world, game, x, gov);
        bump(x, C.HIJACK_OPINION);
        const told = leak(x, old);
        const rel = PN.relation(gov, world.nations[P].government).type;
        log('covert', [P, x], govName(gov) + ' Seizes Power in ' + X.name,
          'The revolution we paid for in ' + X.name + ' is stolen at the last: ' + (gov === 'junta' ? 'the generals step in to "restore order"' : 'a ' + govName(gov).toLowerCase() + ' faction outmanoeuvres our allies') + ', and the ' + X.fullName + ' is proclaimed.'
          + (rel === 'enemy' ? ' Its new masters are our natural enemies.' : '') + ' Our friends in the movement are shot or exiled.' + told);
      } else {
        civilWar(op, old);
      }
    }

    // Who steals a revolution: generals most often, and often enough someone we can't stand.
    function hijacker(old, backed) {
      const mine = world.nations[P].government;
      const pool = [];
      for (const g of Object.keys(PN.GOVERNMENTS)) {
        if (g === old || g === backed) continue;
        const w = (g === 'junta' ? 3 : 1) + (PN.relation(g, mine).type === 'enemy' ? 2 : 0);
        for (let i = 0; i < w; i++) pool.push(g);
      }
      return rng.pick(pool);
    }

    function civilWar(op, old) {
      const x = op.target;
      const X = world.nations[x];
      const loss = PN.taxes(world, x) * C.CIVIL_WAR_COST;
      game.treasury[x] -= loss;
      game.unrest[x] = clamp(game.unrest[x] + C.CIVIL_WAR_UNREST, 0, 100);
      const refugees = world.nations[P].neighbors.indexOf(x) !== -1;
      if (refugees) game.unrest[P] = clamp(game.unrest[P] + C.REFUGEE_UNREST, 0, 100);
      const told = leak(x, old);
      log('covert', [P, x], 'Civil War Engulfs ' + X.name,
        'The revolution we kindled in ' + X.name + ' neither wins nor dies. Factions fight street by street, costing ' + X.name + ' ' + loss + ' and leaving the government standing but shaken.'
        + (refugees ? ' Refugees stream across our border, stirring unrest at home.' : '') + ' Its restless minorities may seize the moment.' + told);
      // With the centre weakened, any minority with somewhere to go may break away now.
      const options = PN.secessionOptions(world, game, x);
      if (options.length) PN.secede(world, game, x, rng.pick(options), log);
    }

    function uprisingSucceeds(op) {
      const x = op.target;
      const X = world.nations[x];
      const people = world.groups[op.backing];
      finish(op);
      const dest = PN.secessionOptions(world, game, x).find((o) => o.people === op.backing);
      if (dest) {
        PN.secede(world, game, x, dest, log);
        const told = leak(x, X.government);
        const gainer = dest.to === P ? null : world.nations[dest.to];
        log('covert', [P, x], 'Our Hand in the ' + people.name + ' Rising',
          'Our weapons did their work: the ' + people.name + ' have broken free of ' + X.name + '.'
          + (gainer ? ' It is ' + gainer.name + ', not we, that takes their land' + (PN.areRivals(world, P, gainer.id) ? ' — a rival grown stronger at our expense.' : '.') : ' Their land is ours.') + told);
      } else {
        game.unrest[x] = clamp(game.unrest[x] + C.INSURGENCY_UNREST, 0, 100);
        game.treasury[x] -= PN.taxes(world, x);
        const told = leak(x, X.government);
        log('covert', [P, x], people.name + ' Insurgency Grips ' + X.name,
          'The ' + people.name + ' take up the arms we gave them, but with no neighbour willing to receive them the rising becomes a long, bloody insurgency inside ' + X.name + '.' + told);
      }
      // The fire may jump the border into our own minorities.
      const ours = world.nations[P].minorities.find((m) => m.id === op.backing);
      if (ours && rng() < C.UPRISING_SPREAD) {
        game.unrest[P] = clamp(game.unrest[P] + C.SPREAD_UNREST, 0, 100);
        log('covert', [P], 'Unrest Spreads to Our Own ' + people.name, 'Emboldened by their kin in ' + X.name + ', the ' + people.name + ' within our own borders grow restless. The guns we sent have a way of travelling.');
      }
    }
  };
})((globalThis.PN = globalThis.PN || {}));
