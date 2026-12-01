// Peacemaking: ways to win round a nation that has turned against us,
// including those that will no longer talk to us directly. No DOM access.
//
// Actions toward another nation (carried out through PN.diplo):
//   mediate        a third nation both sides trust carries our message
//   relief         humanitarian aid; gets through embargoes, counts for more in a crisis
//   settle         pay to put an old grievance (a war, an exposed plot) to rest
//   exchange       cultural exchange: cheap, slow, works even when relations are bad
//   renounceClaim  give up our claim on land of theirs where our people live
//   cedeKin        hand over our land where their people live
//   returnLand     give back ground we took from them in war
//   guarantee      promise to defend them against a rival we share
// At home (see PN.setAutonomy, PN.reform):
//   autonomy       self-rule for a minority of ours, which pleases its kin abroad
//   reform         change our own system of government
//
// State on the game object:
//   game.autonomy[peopleId]  true while that people governs itself within our borders
//   game.renounced[id]       true once we have renounced our claim on nation id
//   game.talks[id]           last turn of mediated talks with nation id (no new embargo meanwhile)
// and on each policy (see PN.newPolicy): guarantee, exchange, exchangeSince.
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const pairKey = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);

  PN.PEACE = {
    MEDIATE_COST: 20,
    MEDIATOR_AT: 15, // a mediator must think at least this well of us...
    MEDIATE_GAIN: 12, // ...and if talks go well, their opinion of us rises this much
    MEDIATE_TENSION: -10,
    TALKS_TURNS: 6, // no new embargo from them for this long after successful talks
    RELIEF: { 25: 4, 50: 8 }, // amount -> opinion gained in calm times...
    RELIEF_CRISIS: 50, // ...doubled at this much unrest, tripled at twice it
    RELIEF_CALM: 3, // unrest the relief eases
    SETTLE_PER_GRUDGE: 4, // cost of settling a grievance, per point of grudge
    SETTLE_MIN: 20,
    SETTLE_GAIN: 5, // goodwill on top of the grudge being lifted
    EXCHANGE_UPKEEP: 3,
    EXCHANGE_ACCEPT: -70, // they refuse an exchange below this opinion
    EXCHANGE_TURNS_PER_POINT: 2, // warmth grows by 1 every this many turns...
    EXCHANGE_MAX: 15, // ...up to this
    RENOUNCE_EASE: 0.6, // share of their wariness of our kin among them that goes away
    RENOUNCE_PRIDE: 6, // unrest at home when we renounce a claim...
    RENOUNCE_UNREST: 2, // ...and lasting, per renounced claim
    REVIVE: -15, // their opinion if we take the renunciation back
    CEDE_GAIN: 10, // their opinion when we hand over land...
    CEDE_PER_CELL: 0.1, // ...plus this per cell
    CEDE_MAX: 30,
    CEDE_PRIDE: 10, // unrest at home when we give land away
    RETURN_PRIDE: 5, // ...less for land that was never ours to begin with
    CEDE_MIN_CELLS: 5,
    GUARANTEE: 15, // their opinion while we guarantee their borders
    GUARANTEE_AGAINST: -15, // the nation we guarantee them against
    GUARANTEE_TENSION: 10, // and our border tension with that nation
    GUARANTEE_BREAK: -20, // withdrawing a guarantee: them...
    GUARANTEE_BREAK_OTHERS: -4, // ...and everyone else
    AUTONOMY_TAX: 0.5, // share of the taxes from that people we give up
    AUTONOMY_CALM: 0.5, // share of the unrest that people causes that goes away
    AUTONOMY_EASE: 0.5, // share of their kin's resentment that goes away
    AUTONOMY_REVOKE: -12, // their kin abroad, if we take it back...
    AUTONOMY_REVOKE_UNREST: 10, // ...and unrest at home
    REFORM_COST: 100,
    REFORM_UNREST: 25,
    REFORM_COOLDOWN: 15,
    REFORM_BETRAYAL: -6, // nations governed as we were feel abandoned
  };

  PN.initPeace = function (world, game) {
    game.autonomy = game.autonomy || world.groups.map(() => false);
    game.renounced = game.renounced || world.nations.map(() => false);
    game.talks = game.talks || world.nations.map(() => 0);
  };

  // ---- Lasting effects (used by game.js and diplomacy.js) ----
  PN.exchangeWarmth = (game, x) => Math.min(PN.PEACE.EXCHANGE_MAX, Math.floor((game.turn - game.policy[x].exchangeSince) / PN.PEACE.EXCHANGE_TURNS_PER_POINT));

  // Taxes we forgo to self-governing peoples.
  PN.autonomyCost = function (world, game, taxes) {
    if (!game.autonomy) return 0;
    let cost = 0;
    for (const m of world.nations[game.player].minorities) if (game.autonomy[m.id]) cost += taxes * m.share * PN.PEACE.AUTONOMY_TAX;
    return Math.round(cost);
  };

  // Unrest at home: eased by autonomy, raised by claims we have given up.
  PN.peaceUnrest = function (world, game) {
    const K = PN.PEACE;
    let t = 0;
    for (const m of world.nations[game.player].minorities) if (game.autonomy[m.id]) t -= m.share * PN.UNREST_WEIGHT[m.kind] * 100 * K.AUTONOMY_CALM;
    for (const n of world.nations) if (game.renounced[n.id]) t += K.RENOUNCE_UNREST;
    return Math.round(t);
  };

  // ---- Who can do what ----
  // Nations that could carry our message to x, best first: { id, chance }.
  PN.mediators = function (world, game, x) {
    const K = PN.PEACE;
    const out = [];
    for (const y of world.nations) {
      if (y.id === x || y.id === game.player || game.war[y.id] || PN.gone(world, y.id)) continue;
      if (game.opinion[y.id] < K.MEDIATOR_AT || PN.areRivals(world, y.id, x)) continue;
      const chance = clamp(0.35 + PN.structuralOpinion(world, x, y.id) / 100 + (game.opinion[y.id] - K.MEDIATOR_AT) / 100, 0.15, 0.9);
      out.push({ id: y.id, chance });
    }
    return out.sort((a, b) => b.chance - a.chance);
  };

  // Counts for more in a crisis, and more again just after a natural disaster (see disasters.js).
  PN.reliefGain = (game, x, amount) => Math.round(PN.PEACE.RELIEF[amount] * (1 + game.unrest[x] / PN.PEACE.RELIEF_CRISIS) * PN.disasterAidBonus(game, x));
  PN.settleCost = (game, x) => Math.max(PN.PEACE.SETTLE_MIN, Math.round((game.grudge[x] || 0) * PN.PEACE.SETTLE_PER_GRUDGE));

  // Our land, by their border, where their ruling people live.
  PN.kinLand = function (world, game, x) {
    const X = world.nations[x];
    if (X.majority === world.nations[game.player].majority) return [];
    return PN.landRegion(world, game.player, X.majority, x);
  };

  // Ground we took from x in war and still hold.
  PN.capturedFrom = function (world, game, x) {
    const cells = new Set();
    for (const e of game.borderLog) {
      if (e.from !== x || e.to !== game.player || (e.cause && e.cause !== 'cutoff')) continue;
      for (const c of e.cells) if (world.owner[c] === game.player) cells.add(c);
    }
    return [...cells];
  };

  // Nations we could guarantee x against: rivals of theirs that are no friends of ours.
  PN.guaranteeTargets = function (world, game, x) {
    return world.nations.filter((y) => y.id !== x && y.id !== game.player && !PN.gone(world, y.id) && PN.areRivals(world, x, y.id)
      && (PN.areRivals(world, game.player, y.id) || game.opinion[y.id] <= -15 || game.war[y.id])).map((y) => y.id);
  };

  // ---- Actions toward another nation ----
  const kit = PN.diploKit;
  const { shift, bump, cost, cooling, warring, others } = kit;
  const tension = (c, d) => { const k = pairKey(c.P, c.X.id); if (c.game.tension[k] !== undefined) c.game.tension[k] = clamp(c.game.tension[k] + d, 0, 100); };
  const cedeOpinion = (cells) => Math.min(PN.PEACE.CEDE_MAX, Math.round(PN.PEACE.CEDE_GAIN + cells * PN.PEACE.CEDE_PER_CELL));
  PN.cedeOpinion = cedeOpinion;

  Object.assign(kit.ACTIONS, {
    mediate: {
      check(c) {
        const K = PN.PEACE;
        if (warring(c)) return warring(c) + ' — sue for peace instead';
        if (c.op >= 0) return 'Relations are not bad enough to need a go-between';
        if (!PN.mediators(c.world, c.game, c.X.id).some((m) => m.id === c.arg)) return 'That nation will not mediate: it must think well of us (' + K.MEDIATOR_AT + '+) and not be their rival';
        return cooling(c, 'mediate') || cost(c, K.MEDIATE_COST);
      },
      run(c) {
        const K = PN.PEACE;
        const Y = c.world.nations[c.arg];
        const deltas = [];
        const chance = PN.mediators(c.world, c.game, c.X.id).find((m) => m.id === c.arg).chance;
        const rng = PN.makeRng(c.world.seed + '|mediate|' + c.game.turn + '|' + c.X.id);
        c.game.treasury[c.P] -= K.MEDIATE_COST;
        c.game.cooldown['mediate:' + c.X.id] = c.game.turn + PN.DIPLOMACY.COOLDOWN;
        if (rng() >= chance) {
          bump(c.game, deltas, c.X.id, -2);
          bump(c.game, deltas, Y.id, -2);
          return { headline: 'Talks with ' + c.X.name + ' Founder in ' + Y.capital.name, text: Y.name + ' carries our message to ' + c.X.name + ', which sends it back unread.', deltas };
        }
        bump(c.game, deltas, c.X.id, K.MEDIATE_GAIN);
        bump(c.game, deltas, Y.id, 3); // credit for the peacemaker
        tension(c, K.MEDIATE_TENSION);
        c.game.talks[c.X.id] = c.game.turn + K.TALKS_TURNS;
        const lifted = c.game.embargoedBy[c.X.id];
        if (lifted) c.game.embargoedBy[c.X.id] = false;
        return { headline: Y.name + ' Brokers Talks with ' + c.X.name, text: 'Meeting in ' + Y.capital.name + ', our envoys and those of ' + c.X.name + ' find more common ground than either expected.' + (lifted ? ' ' + c.X.name + ' lifts its embargo while the talks continue.' : '') + ' For ' + K.TALKS_TURNS + ' turns it will not impose a new one.', deltas };
      },
    },
    relief: {
      check: (c) => (PN.PEACE.RELIEF[c.arg] === undefined ? 'Unknown amount' : warring(c) || cooling(c, 'relief') || cost(c, c.arg)),
      run(c) {
        const deltas = [];
        const gain = PN.reliefGain(c.game, c.X.id, c.arg);
        const crisis = c.game.unrest[c.X.id] >= PN.PEACE.RELIEF_CRISIS;
        const disaster = PN.disasterAid(c.game, c.X.id); // our aid does the work of their own relief effort
        c.game.treasury[c.P] -= c.arg;
        c.game.treasury[c.X.id] += c.arg;
        c.game.unrest[c.X.id] = clamp(c.game.unrest[c.X.id] - PN.PEACE.RELIEF_CALM, 0, 100);
        c.game.cooldown['relief:' + c.X.id] = c.game.turn + 2;
        bump(c.game, deltas, c.X.id, gain);
        for (const y of others(c)) bump(c.game, deltas, y.id, 1);
        return { headline: 'Relief Convoys Reach ' + c.X.name, text: 'Food and medicine worth ' + c.arg + ' cross into ' + c.X.name + (disaster ? ' in the wake of ' + disaster.ref : crisis ? ', arriving in its hour of need' : '') + (c.game.embargoedBy[c.X.id] ? ' — let through despite its embargo' : '') + '.', deltas };
      },
    },
    settle: {
      check: (c) => ((c.game.grudge[c.X.id] || 0) <= 0 ? 'They hold no grievance against us' : warring(c) || cost(c, PN.settleCost(c.game, c.X.id))),
      run(c) {
        const amount = PN.settleCost(c.game, c.X.id);
        c.game.treasury[c.P] -= amount;
        c.game.treasury[c.X.id] += amount;
        const deltas = shift(c.world, c.game, () => { c.game.grudge[c.X.id] = 0; });
        bump(c.game, deltas, c.X.id, PN.PEACE.SETTLE_GAIN);
        return { headline: 'Old Wounds with ' + c.X.name + ' Settled', text: 'We pay ' + c.X.name + ' ' + amount + ' in compensation and express our regret for past wrongs. The matter is closed.', deltas };
      },
    },
    exchange: {
      check: (c) => (c.pol.exchange ? 'Already under way' : warring(c) || (c.op < PN.PEACE.EXCHANGE_ACCEPT ? c.X.name + ' will not host our students and artists while its opinion of us is below ' + PN.PEACE.EXCHANGE_ACCEPT : null)),
      run(c) {
        c.pol.exchange = true;
        c.pol.exchangeSince = c.game.turn;
        return { headline: 'Students and Artists Cross to ' + c.X.name, text: 'A cultural exchange with ' + c.X.name + ' begins. Its effect will be slow, but it will grow.', deltas: [] };
      },
    },
    endExchange: {
      check: (c) => (c.pol.exchange ? null : 'No exchange to end'),
      run(c) {
        const deltas = shift(c.world, c.game, () => { c.pol.exchange = false; });
        bump(c.game, deltas, c.X.id, -5);
        return { headline: 'Cultural Exchange with ' + c.X.name + ' Ends', text: 'Our students come home from ' + c.X.name + '.', deltas };
      },
    },
    renounceClaim: {
      check: (c) => (c.game.renounced[c.X.id] ? 'Already renounced' : !c.world.claimOn[c.P][c.X.id] ? 'We have no claim on their land' : null),
      run(c) {
        const people = c.world.groups[c.world.nations[c.P].majority].name;
        const deltas = shift(c.world, c.game, () => { c.game.renounced[c.X.id] = true; });
        c.game.unrest[c.P] = clamp(c.game.unrest[c.P] + PN.PEACE.RENOUNCE_PRIDE, 0, 100);
        return { headline: 'We Renounce All Claim to ' + c.X.name + "'s " + people + ' Lands', text: 'Our government declares that the ' + people + ' of ' + c.X.name + ' are its citizens, not ours. At home, many call it a betrayal.', deltas };
      },
    },
    reviveClaim: {
      check: (c) => (c.game.renounced[c.X.id] ? null : 'We have not renounced a claim on them'),
      run(c) {
        const deltas = shift(c.world, c.game, () => { c.game.renounced[c.X.id] = false; });
        bump(c.game, deltas, c.X.id, PN.PEACE.REVIVE);
        return { headline: 'Claim on ' + c.X.name + ' Revived', text: 'We take back our renunciation and press our claim on ' + c.X.name + ' once more.', deltas };
      },
    },
    cedeKin: {
      check(c) {
        if (warring(c)) return warring(c);
        const cells = PN.kinLand(c.world, c.game, c.X.id);
        return cells.length < PN.PEACE.CEDE_MIN_CELLS ? 'None of their people live on our side of the border with them' : null;
      },
      run(c) {
        const cells = PN.kinLand(c.world, c.game, c.X.id);
        const people = c.world.groups[c.X.majority].name;
        const deltas = shift(c.world, c.game, () => { c.cities = PN.transferLand(c.world, c.game, c.P, c.X.id, cells, 'cession'); });
        bump(c.game, deltas, c.X.id, cedeOpinion(cells.length));
        tension(c, -15);
        c.game.unrest[c.P] = clamp(c.game.unrest[c.P] + PN.PEACE.CEDE_PRIDE, 0, 100);
        return { headline: 'We Cede the ' + people + ' Lands to ' + c.X.name, text: cells.length + ' cells' + (c.cities.length ? ', with ' + c.cities.join(', ') + ',' : '') + ' pass peacefully to ' + c.X.name + ', where the ' + people + ' rule. At home, the loss is bitterly felt.', deltas };
      },
    },
    returnLand: {
      check: (c) => warring(c) || (PN.capturedFrom(c.world, c.game, c.X.id).length ? null : 'We hold none of their land taken in war'),
      run(c) {
        const cells = PN.capturedFrom(c.world, c.game, c.X.id);
        const deltas = shift(c.world, c.game, () => { c.cities = PN.transferLand(c.world, c.game, c.P, c.X.id, cells, 'cession'); });
        bump(c.game, deltas, c.X.id, cedeOpinion(cells.length));
        for (const y of others(c)) bump(c.game, deltas, y.id, 2); // a rare show of restraint
        tension(c, -15);
        c.game.unrest[c.P] = clamp(c.game.unrest[c.P] + PN.PEACE.RETURN_PRIDE, 0, 100);
        return { headline: 'Conquered Land Returned to ' + c.X.name, text: 'We hand back ' + cells.length + ' cells taken from ' + c.X.name + ' in war' + (c.cities.length ? ', with ' + c.cities.join(', ') : '') + '. Veterans grumble that they bled for nothing.', deltas };
      },
    },
    guarantee: {
      check: (c) => warring(c) || (c.pol.guarantee !== null && c.pol.guarantee !== undefined ? 'We already guarantee their borders' : PN.guaranteeTargets(c.world, c.game, c.X.id).indexOf(c.arg) === -1 ? 'Only against a rival of theirs that is no friend of ours' : null),
      run(c) {
        const Y = c.world.nations[c.arg];
        const deltas = shift(c.world, c.game, () => { c.pol.guarantee = Y.id; });
        return { headline: 'We Guarantee ' + c.X.name + ' Against ' + Y.name, text: 'We declare that any attack by ' + Y.name + ' on ' + c.X.name + ' will be treated as an attack on us. ' + Y.name + ' takes it as the threat it is.', deltas };
      },
    },
    endGuarantee: {
      check: (c) => (c.pol.guarantee === null || c.pol.guarantee === undefined ? 'We give them no guarantee' : null),
      run(c) {
        const Y = c.world.nations[c.pol.guarantee];
        const deltas = shift(c.world, c.game, () => { c.pol.guarantee = null; });
        bump(c.game, deltas, c.X.id, PN.PEACE.GUARANTEE_BREAK);
        for (const y of others(c)) if (y.id !== Y.id) bump(c.game, deltas, y.id, PN.PEACE.GUARANTEE_BREAK_OTHERS);
        return { headline: 'We Abandon ' + c.X.name + ' to ' + Y.name, text: 'Our guarantee of ' + c.X.name + "'s borders is withdrawn. What is our word worth, ask the other capitals.", deltas };
      },
    },
  });

  // ---- At home ----
  function homeShift(world, game, change) {
    return kit.shift(world, game, change);
  }
  function report(world, game, kind, headline, text, deltas) {
    game.log.push({ turn: game.turn, kind, nations: [game.player], headline, text: text + ' ' + kit.reactions(world, deltas) });
  }

  // Peoples of ours that could be granted self-rule.
  PN.autonomyCandidates = (world, game) => world.nations[game.player].minorities.filter((m) => m.share >= PN.ETHNIC.MIN_SHARE);

  PN.setAutonomy = function (world, game, people, on) {
    const K = PN.PEACE;
    const P = game.player;
    if (!PN.autonomyCandidates(world, game).some((m) => m.id === people) || !!game.autonomy[people] === on) return false;
    const name = world.groups[people].name;
    const deltas = homeShift(world, game, () => { game.autonomy[people] = on; });
    if (on) {
      report(world, game, 'diplomacy', 'Self-Rule for the ' + name, 'The ' + name + ' of ' + world.nations[P].name + ' will govern their own affairs, keeping much of the taxes they raise.', deltas);
    } else {
      for (const n of world.nations) if (n.id !== P && n.majority === people) { game.opinion[n.id] = clamp(game.opinion[n.id] + K.AUTONOMY_REVOKE, -100, 100); deltas.push({ id: n.id, delta: K.AUTONOMY_REVOKE }); }
      game.unrest[P] = clamp(game.unrest[P] + K.AUTONOMY_REVOKE_UNREST, 0, 100);
      report(world, game, 'unrest', name + ' Self-Rule Revoked', 'We take back the autonomy of the ' + name + ', who do not take it quietly.', deltas);
    }
    return true;
  };

  PN.canReform = function (world, game, government) {
    const K = PN.PEACE;
    if (!PN.GOVERNMENTS[government] || government === world.nations[game.player].government) return { ok: false, reason: 'Choose a different system of government' };
    const ready = game.cooldown.reform || 0;
    if (ready > game.turn) return { ok: false, reason: 'The country needs time to settle: possible again on turn ' + ready };
    if (game.treasury[game.player] < K.REFORM_COST) return { ok: false, reason: 'Costs ' + K.REFORM_COST + ' — the treasury holds ' + game.treasury[game.player] };
    return { ok: true };
  };

  // What our relations would look like under another government: settled
  // opinion of each nation now and after.
  PN.reformPreview = function (world, game, government) {
    const P = world.nations[game.player];
    const old = P.government;
    const before = world.nations.map((x) => (x.id === game.player ? 0 : PN.opinionBaseline(world, game, x.id)));
    // Only how each nation sees *us* changes, and that part is never cached.
    P.government = government;
    const after = world.nations.map((x) => (x.id === game.player ? 0 : PN.opinionBaseline(world, game, x.id)));
    P.government = old;
    let gain = 0;
    let loss = 0;
    for (const x of world.nations) {
      if (x.id === game.player || PN.gone(world, x.id)) continue;
      const d = after[x.id] - before[x.id];
      if (d > 0) gain++;
      if (d < 0) loss++;
    }
    return { gain, loss };
  };

  PN.reform = function (world, game, government) {
    const K = PN.PEACE;
    if (!PN.canReform(world, game, government).ok) return false;
    const P = game.player;
    const old = world.nations[P].government;
    game.treasury[P] -= K.REFORM_COST;
    game.cooldown.reform = game.turn + K.REFORM_COOLDOWN;
    const deltas = homeShift(world, game, () => PN.changeRegime(world, game, P, government));
    for (const n of world.nations) if (n.id !== P && n.government === old) { game.opinion[n.id] = clamp(game.opinion[n.id] + K.REFORM_BETRAYAL, -100, 100); deltas.push({ id: n.id, delta: K.REFORM_BETRAYAL }); }
    game.unrest[P] = clamp(game.unrest[P] + K.REFORM_UNREST, 0, 100);
    report(world, game, 'reform', 'The ' + world.nations[P].fullName + ' Is Proclaimed',
      'Our ' + PN.GOVERNMENTS[old].name.toLowerCase() + ' gives way to a ' + PN.GOVERNMENTS[government].name.toLowerCase() + '. The upheaval costs ' + K.REFORM_COST + ' and leaves the country unsettled.', deltas);
    return true;
  };
})((globalThis.PN = globalThis.PN || {}));
