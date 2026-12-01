// Diplomacy: what other nations think of the player, the policies the player
// sets toward each of them, and how the world reacts. No DOM access.
//
// State added to the game object:
//   game.opinion[id]     how nation `id` sees the player, -100..100
//   game.policy[id]      the player's stance toward nation `id` (see newPolicy)
//   game.embargoedBy[id] true while nation `id` embargoes the player
//   game.cooldown{}      "action:id" -> first turn the action is allowed again
//   game.standing        the world's average opinion of the player
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const signed = (v) => (v >= 0 ? '+' : '−') + Math.abs(v);

  PN.DIPLOMACY = {
    EMBASSY_COST: 30,
    EMBASSY_UPKEEP: 1, // per embassy per turn
    EXERCISE_COST: 25,
    AID: { 25: 5, 50: 9, 100: 15 }, // gift -> opinion gained with the recipient
    COOLDOWN: 4, // turns before exercises, denunciations or a rallying call can be repeated
    // The other nation agrees only if its opinion of the player is at least this.
    ACCEPT: { embassy: -40, nonAggression: 0, tradePact: 10, exercises: 20, alliance: 40 },
    // Lasting effect of each standing policy on that nation's opinion.
    OPINION: { embassy: 10, nonAggression: 10, tradePact: 10, alliance: 20, embargo: -30 },
    // trade: multiplier on the player's trade income with that nation.
    TARIFFS: {
      low: { label: 'Low', trade: 0.7, opinion: 8 },
      standard: { label: 'Standard', trade: 1, opinion: 0 },
      high: { label: 'High', trade: 1.3, opinion: -12 },
    },
    // calm: unrest removed at home if that nation backs a minority of ours.
    BORDERS: {
      open: { label: 'Open', trade: 1, opinion: 0, calm: 0 },
      restricted: { label: 'Restricted', trade: 0.8, opinion: -8, calm: 3 },
      closed: { label: 'Closed', trade: 0, opinion: -20, calm: 6 },
    },
    // How third parties feel about our dealings with someone they like or loathe.
    ALLY_OF_RIVAL: -10,
    ALLY_OF_FRIEND: 5,
    EMBARGO_OF_RIVAL: 8,
    EMBARGO_OF_FRIEND: -8,
    TRADE_NEIGHBOUR: 0.05, // trade income as a share of the smaller economy
    TRADE_DISTANT: 0.02,
    EMBARGO_DAMAGE: 0.04, // share of taxes the target loses per embargoing nation
    DRIFT: 0.15, // how fast opinion moves toward where policy says it should be
    IMMEDIATE: 0.4, // share of a policy's lasting effect that is felt at once
    // Other nations act on their own once opinion crosses these lines.
    AI_EMBARGO_AT: -60,
    AI_LIFT_AT: -35,
    AI_LEAVE: { alliance: 15, tradePact: -15, nonAggression: -30, embassy: -60 },
  };

  PN.newPolicy = () => ({
    embassy: false,
    tariff: 'standard',
    borders: 'open',
    embargo: false,
    coalition: [], // nations that joined our embargo of this one
    nonAggression: false,
    tradePact: false,
    alliance: false,
    guarantee: null, // nation we have promised to defend them against (see peacemaking.js)
    exchange: false, // cultural exchange...
    exchangeSince: 0, // ...and the turn it began
  });

  PN.opinionLabel = (v) => (v <= -50 ? 'Hostile' : v <= -15 ? 'Cold' : v < 15 ? 'Neutral' : v < 45 ? 'Warm' : 'Friendly');
  PN.standingLabel = (v) => (v <= -40 ? 'Pariah' : v <= -12 ? 'Distrusted' : v < 12 ? 'Unremarkable' : v < 35 ? 'Respected' : 'Admired');

  // ---- Peoples in international relations ----
  // A nation's ruling people colours how it sees every other nation.
  PN.ETHNIC = {
    KIN_BASE: 10, // two nations ruled by the same people...
    KIN_COHESION: 25, // ...plus this, scaled by how dominant that people is in the less united of the two
    KIN_ABROAD_BASE: 5, // resentment when our ruling people live under another nation's rule...
    KIN_ABROAD_PER_SHARE: 80, // ...growing with the share of that nation they make up
    KIN_ABROAD_MAX: 25,
    FIFTH_COLUMN_SCALE: 1, // wariness of a neighbour whose people are a minority of ours (same formula)
    FIFTH_COLUMN_DISTANT: 0.4, // ...much less if they don't border us
    MIN_SHARE: 0.02, // minorities smaller than this are ignored
    DIVIDED_KIN: { open: 0, restricted: -4, closed: -8 }, // extra offence when a border policy cuts a people off from its kin
  };

  // Share of nation `host` made up of the given people, if they are a minority there.
  function minorityShare(host, people) {
    if (host.majority === people) return 0;
    const entry = host.peoples.find((p) => p.id === people);
    return entry && entry.share >= PN.ETHNIC.MIN_SHARE ? entry.share : 0;
  }
  const kinWeight = (share) => Math.round(Math.min(PN.ETHNIC.KIN_ABROAD_MAX, PN.ETHNIC.KIN_ABROAD_BASE + share * PN.ETHNIC.KIN_ABROAD_PER_SHARE));
  const pctText = (share) => Math.round(share * 100) + '%';

  // Why nation a is disposed toward nation b as it is, before anyone does
  // anything: a list of { label, value } covering government and peoples.
  PN.structuralFactors = function (world, a, b) {
    const E = PN.ETHNIC;
    const A = world.nations[a];
    const B = world.nations[b];
    const out = [];
    const rel = PN.relation(A.government, B.government);
    if (rel.type === 'enemy') out.push({ label: 'Rival systems of government (' + rel.reason.toLowerCase() + ')', value: -35 });
    if (rel.type === 'kindred') out.push({ label: 'Same system of government', value: 20 });

    const people = (id) => world.groups[id].name;
    if (A.majority === B.majority) {
      // Kinship counts for more the more thoroughly that people dominates both nations.
      out.push({ label: 'Both ruled by the ' + people(A.majority), value: Math.round(E.KIN_BASE + E.KIN_COHESION * Math.min(A.cohesion, B.cohesion)) });
    } else {
      const abroad = minorityShare(B, A.majority); // a's people living under b
      if (abroad) out.push({ label: 'Their ' + people(A.majority) + ' kin live under ' + B.name + "'s rule (" + pctText(abroad) + ' of it)', value: -kinWeight(abroad) });
      const within = minorityShare(A, B.majority); // b's people living under a
      if (within) {
        const near = A.neighbors.indexOf(b) !== -1;
        out.push({ label: 'Wary of ' + B.name + "'s " + people(B.majority) + ' kin inside their borders (' + pctText(within) + ')', value: -Math.round(kinWeight(within) * (near ? E.FIFTH_COLUMN_SCALE : E.FIFTH_COLUMN_DISTANT)) });
      }
    }
    return out;
  };

  const structuralCache = new WeakMap(); // per world, rebuilt whenever land changes hands
  PN.structuralOpinion = function (world, a, b) {
    let table = structuralCache.get(world);
    if (!table || table.version !== world.territoryVersion) structuralCache.set(world, (table = { version: world.territoryVersion }));
    const key = a + '>' + b;
    if (table[key] === undefined) table[key] = PN.structuralFactors(world, a, b).reduce((sum, f) => sum + f.value, 0);
    return table[key];
  };
  const friends = (world, a, b) => a !== b && PN.structuralOpinion(world, a, b) >= 20;
  const rivals = (world, a, b) => a !== b && PN.structuralOpinion(world, a, b) <= -20;
  PN.areFriends = friends;
  PN.areRivals = rivals;

  // Everything that decides where nation x's opinion of the player settles:
  // a list of { label, value }.
  PN.opinionFactors = function (world, game, x) {
    const D = PN.DIPLOMACY;
    const P = game.player;
    const X = world.nations[x];
    const pol = game.policy[x];
    const out = PN.structuralFactors(world, x, P);
    if (game.war[x]) out.push({ label: 'We are at war', value: PN.WAR.WAR_OPINION });
    if (game.grudge[x] > 0) out.push({ label: 'Memory of our war', value: -game.grudge[x] });
    const LABEL = { embassy: 'Our embassy', nonAggression: 'Non-aggression treaty', tradePact: 'Trade agreement', alliance: 'Alliance', embargo: 'Our embargo' };
    for (const k in LABEL) if (pol[k]) out.push({ label: LABEL[k], value: D.OPINION[k] });
    if (D.TARIFFS[pol.tariff].opinion) out.push({ label: D.TARIFFS[pol.tariff].label + ' tariffs', value: D.TARIFFS[pol.tariff].opinion });
    if (D.BORDERS[pol.borders].opinion) out.push({ label: D.BORDERS[pol.borders].label + ' border', value: D.BORDERS[pol.borders].opinion });
    // Shutting the border on a nation whose people live among us divides families.
    const divided = PN.ETHNIC.DIVIDED_KIN[pol.borders];
    if (divided && minorityShare(world.nations[P], X.majority)) out.push({ label: 'Border cuts the ' + world.groups[X.majority].name + ' off from their kin', value: divided });
    // Our forces near their border: a threat, or a comfort to an ally.
    const forces = PN.deployOpinion(world, game, x);
    if (forces) {
      const count = PN.pressure(world, P, x).units;
      out.push({ label: (count === 1 ? 'One of our units' : count + ' of our units') + (forces > 0 ? ' guarding their border' : ' massed on their border'), value: forces });
    }
    // Peacemaking (see peacemaking.js).
    const K = PN.PEACE;
    const people = (id) => world.groups[id].name;
    const ours = world.nations[P];
    if (game.autonomy && X.majority !== ours.majority) {
      const share = minorityShare(ours, X.majority);
      if (share && game.autonomy[X.majority]) out.push({ label: 'Autonomy for the ' + people(X.majority) + ' in our land', value: Math.round(kinWeight(share) * K.AUTONOMY_EASE) });
    }
    if (game.renounced && game.renounced[x] && X.majority !== ours.majority) {
      const share = minorityShare(X, ours.majority);
      if (share) out.push({ label: 'We renounced our claim on their ' + people(ours.majority) + ' lands', value: Math.round(kinWeight(share) * K.RENOUNCE_EASE) });
    }
    if (pol.guarantee !== null && pol.guarantee !== undefined) out.push({ label: 'We guarantee their borders against ' + world.nations[pol.guarantee].name, value: K.GUARANTEE });
    for (const y of world.nations) {
      if (y.id !== x && game.policy[y.id].guarantee === x) out.push({ label: 'We guarantee ' + y.name + "'s borders against them", value: K.GUARANTEE_AGAINST });
    }
    out.push(...PN.resourceFactors(world, game, x)); // supply contracts (see resources.js)
    out.push(...PN.leaderFactors(world, game, x)); // their leader's view of us (see leaders.js)
    if (pol.exchange) out.push({ label: 'Cultural exchange (' + (game.turn - pol.exchangeSince) + ' turns)', value: PN.exchangeWarmth(game, x) });
    for (const y of world.nations) {
      if (y.id === x || y.id === P) continue;
      const py = game.policy[y.id];
      const tie = rivals(world, x, y.id) ? 'rival' : friends(world, x, y.id) ? 'friend' : null;
      if (!tie) continue;
      if (game.war[y.id]) out.push({ label: 'We are at war with their ' + tie + ' ' + y.name, value: tie === 'rival' ? PN.WAR.WAR_ON_RIVAL : PN.WAR.WAR_ON_FRIEND });
      if (py.alliance) out.push({ label: 'We are allied with their ' + tie + ' ' + y.name, value: tie === 'rival' ? D.ALLY_OF_RIVAL : D.ALLY_OF_FRIEND });
      if (py.embargo) out.push({ label: 'We embargo their ' + tie + ' ' + y.name, value: tie === 'rival' ? D.EMBARGO_OF_RIVAL : D.EMBARGO_OF_FRIEND });
    }
    return out;
  };

  PN.opinionBaseline = function (world, game, x) {
    return clamp(PN.opinionFactors(world, game, x).reduce((sum, f) => sum + f.value, 0), -100, 100);
  };

  PN.standing = function (world, game) {
    let sum = 0;
    let n = 0;
    for (const x of world.nations) if (x.id !== game.player && !PN.gone(world, x.id)) { sum += game.opinion[x.id]; n++; }
    return n ? Math.round(sum / n) : 0;
  };

  // War, grudges, spy intelligence and stand-down promises (see war.js).
  PN.initWarState = function (world, game) {
    game.war = game.war || {};
    game.grudge = game.grudge || world.nations.map(() => 0);
    game.intel = game.intel || world.nations.map(() => 0);
    game.standDown = game.standDown || world.nations.map(() => 0);
    game.borderLog = game.borderLog || []; // every change of territory (see battle.js)
    game.demolished = game.demolished || [];
    game.bridgeWorks = game.bridgeWorks || []; // bridges being rebuilt (see battle.js)
    game.aiWars = game.aiWars || {}; // wars between other nations (see war.js)
    game.truce = game.truce || {};
  };

  PN.initDiplomacy = function (world, game) {
    PN.initWarState(world, game); // opinions depend on it
    game.policy = world.nations.map(() => PN.newPolicy());
    game.embargoedBy = world.nations.map(() => false);
    game.cooldown = {};
    game.opinion = world.nations.map((x) => (x.id === game.player ? 0 : PN.opinionBaseline(world, game, x.id)));
    game.standing = PN.standing(world, game);
    game.standingPrev = game.standing;
    game.pressureFelt = world.nations.map(() => 0); // opinion effect of our border forces, as last noticed
    PN.initPeace(world, game);
  };

  // ---- Money ----
  // The player's trade income from one nation.
  PN.tradeWith = function (world, game, x) {
    const D = PN.DIPLOMACY;
    const P = game.player;
    const pol = game.policy[x];
    if (pol.embargo || game.embargoedBy[x]) return 0;
    const share = world.nations[P].neighbors.indexOf(x) !== -1 ? D.TRADE_NEIGHBOUR : D.TRADE_DISTANT;
    const volume = share * Math.min(PN.taxes(world, P), PN.taxes(world, x)) * (pol.tradePact ? 2 : 1);
    return Math.round(volume * D.TARIFFS[pol.tariff].trade * D.BORDERS[pol.borders].trade);
  };

  // Diplomacy's part of a nation's budget (see PN.budget in game.js).
  PN.diplomacyBudget = function (world, game, id, taxes) {
    const D = PN.DIPLOMACY;
    const out = { trade: 0, embassies: 0, embargoLoss: 0, exchange: 0, autonomy: 0 };
    if (id === game.player) {
      for (const x of world.nations) {
        if (x.id === id) continue;
        out.trade += PN.tradeWith(world, game, x.id);
        if (game.policy[x.id].embassy) out.embassies += D.EMBASSY_UPKEEP;
        if (game.policy[x.id].exchange) out.exchange += PN.PEACE.EXCHANGE_UPKEEP;
      }
      out.autonomy = PN.autonomyCost(world, game, taxes);
    } else {
      const pol = game.policy[id];
      if (pol.tradePact) out.trade = PN.tradeWith(world, game, id); // a pact pays both sides
      if (game.pacts) out.trade += PN.pactTrade(world, game, id); // agreements with the others (see pacts.js)
      if (pol.embargo) out.embargoLoss = Math.round(taxes * D.EMBARGO_DAMAGE * (1 + pol.coalition.length));
    }
    return out;
  };

  // Unrest eased at home by keeping out agitators from nations that back our minorities.
  PN.borderCalm = function (world, game) {
    let calm = 0;
    for (const m of world.nations[game.player].minorities) {
      for (const s of m.sponsors) calm += PN.DIPLOMACY.BORDERS[game.policy[s].borders].calm;
    }
    return calm;
  };

  // How the player's policy toward x shifts tension on their shared border.
  PN.tensionShift = function (game, x) {
    const pol = game.policy[x];
    if (game.war[x]) return 100;
    const guarded = game.policy.some((p) => p.guarantee === x) ? PN.PEACE.GUARANTEE_TENSION : 0; // we stand behind their rival
    return guarded + (pol.alliance ? -25 : pol.nonAggression ? -15 : 0) + (pol.embargo ? 15 : 0) + (game.embargoedBy[x] ? 10 : 0) + (pol.borders === 'closed' ? 10 : 0);
  };

  // ---- Reactions ----
  // A one-off change to how nation x sees the player.
  function bump(game, deltas, x, d) {
    if (!d || x === game.player) return;
    game.opinion[x] = clamp(game.opinion[x] + d, -100, 100);
    deltas.push({ id: x, delta: d });
  }

  // Change policy inside `change`, then work out who cares: every nation whose
  // settled opinion of us moved feels part of that shift immediately, and
  // drifts the rest of the way over the following turns.
  function shift(world, game, change) {
    const others = world.nations.filter((x) => x.id !== game.player);
    const before = others.map((x) => PN.opinionBaseline(world, game, x.id));
    change();
    const deltas = [];
    others.forEach((x, k) => {
      const d = PN.opinionBaseline(world, game, x.id) - before[k];
      if (!d) return;
      game.opinion[x.id] = clamp(Math.round(game.opinion[x.id] + d * PN.DIPLOMACY.IMMEDIATE), -100, 100);
      deltas.push({ id: x.id, delta: d });
    });
    return deltas;
  }

  // "Karania approves (+8); Haldania objects (−6)."
  function reactions(world, deltas) {
    const felt = deltas.filter((d) => Math.abs(d.delta) >= 2 && !PN.gone(world, d.id)).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    if (!felt.length) return 'The rest of the world takes little notice.';
    const words = (d) => (d >= 12 ? 'is delighted' : d > 0 ? 'approves' : d <= -12 ? 'is furious' : 'objects');
    const shown = felt.slice(0, 5).map((d) => world.nations[d.id].name + ' ' + words(d.delta) + ' (' + signed(d.delta) + ')');
    return shown.join('; ') + (felt.length > 5 ? '; and ' + (felt.length - 5) + ' more take note.' : '.');
  }

  // ---- Actions the player can take toward nation X ----
  // check(c) returns a reason the action is unavailable, or null.
  // run(c) carries it out and returns { headline, text, deltas }.
  // c = { world, game, P, X (nation), pol, op (X's opinion of us), arg }
  const needs = (c, key, what) => (c.op < PN.DIPLOMACY.ACCEPT[key] ? c.X.name + ' will not agree to ' + what + ' until its opinion of us reaches ' + PN.DIPLOMACY.ACCEPT[key] + ' (now ' + c.op + ')' : null);
  const cost = (c, amount) => (c.game.treasury[c.P] < amount ? 'Costs ' + amount + ' — the treasury holds ' + c.game.treasury[c.P] : null);
  const cooling = (c, key) => ((c.game.cooldown[key + ':' + c.X.id] || 0) > c.game.turn ? 'Available again on turn ' + c.game.cooldown[key + ':' + c.X.id] : null);
  const warring = (c) => (c.game.war[c.X.id] ? 'Not while we are at war with ' + c.X.name : null);
  const atOdds = (c) => warring(c) || (c.pol.embargo ? 'Not while we embargo ' + c.X.name : c.game.embargoedBy[c.X.id] ? 'Not while ' + c.X.name + ' embargoes us' : null);
  const others = (c) => c.world.nations.filter((y) => y.id !== c.P && y.id !== c.X.id && !PN.gone(c.world, y.id));

  const ACTIONS = {
    embassy: {
      check: (c) => (c.pol.embassy ? 'We already have an embassy there' : atOdds(c) || needs(c, 'embassy', 'host an embassy') || cost(c, PN.DIPLOMACY.EMBASSY_COST)),
      run(c) {
        c.game.treasury[c.P] -= PN.DIPLOMACY.EMBASSY_COST;
        const deltas = shift(c.world, c.game, () => { c.pol.embassy = true; });
        return { headline: 'Embassy Opens in ' + c.X.capital.name, text: 'Our ambassador presents credentials in ' + c.X.capital.name + ', capital of ' + c.X.name + '.', deltas };
      },
    },
    closeEmbassy: {
      check: (c) => (c.pol.embassy ? null : 'We have no embassy there'),
      run(c) {
        const deltas = shift(c.world, c.game, () => { c.pol.embassy = c.pol.nonAggression = c.pol.tradePact = c.pol.alliance = false; });
        bump(c.game, deltas, c.X.id, -6);
        return { headline: 'Ambassador Recalled from ' + c.X.capital.name, text: 'Our embassy in ' + c.X.name + ' closes, and every agreement between us lapses with it.', deltas };
      },
    },
    aid: {
      check: (c) => (PN.DIPLOMACY.AID[c.arg] === undefined ? 'Unknown amount' : atOdds(c) || cooling(c, 'aid') || cost(c, c.arg)),
      run(c) {
        const deltas = [];
        c.game.treasury[c.P] -= c.arg;
        c.game.treasury[c.X.id] += c.arg;
        c.game.cooldown['aid:' + c.X.id] = c.game.turn + 1;
        bump(c.game, deltas, c.X.id, PN.DIPLOMACY.AID[c.arg]);
        for (const y of others(c)) bump(c.game, deltas, y.id, friends(c.world, y.id, c.X.id) ? 3 : rivals(c.world, y.id, c.X.id) ? -3 : 1);
        return { headline: 'Aid Worth ' + c.arg + ' Sent to ' + c.X.name, text: 'A gift of ' + c.arg + ' leaves our treasury for ' + c.X.name + '.', deltas };
      },
    },
    exercises: {
      check: (c) => (c.pol.embassy ? atOdds(c) || cooling(c, 'exercises') || needs(c, 'exercises', 'joint exercises') || cost(c, PN.DIPLOMACY.EXERCISE_COST) : 'Requires an embassy'),
      run(c) {
        const deltas = [];
        c.game.treasury[c.P] -= PN.DIPLOMACY.EXERCISE_COST;
        c.game.cooldown['exercises:' + c.X.id] = c.game.turn + PN.DIPLOMACY.COOLDOWN;
        bump(c.game, deltas, c.X.id, 8);
        for (const y of others(c)) {
          if (rivals(c.world, y.id, c.X.id) || rivals(c.world, y.id, c.P)) {
            bump(c.game, deltas, y.id, -6);
            const key = Math.min(y.id, c.P) + '-' + Math.max(y.id, c.P);
            if (c.game.tension[key] !== undefined) c.game.tension[key] = clamp(c.game.tension[key] + 5, 0, 100);
          } else if (friends(c.world, y.id, c.X.id)) bump(c.game, deltas, y.id, 2);
        }
        return { headline: 'Joint Exercises Held with ' + c.X.name, text: 'Our forces drill alongside those of ' + c.X.name + ', in full view of the neighbours.', deltas };
      },
    },
    nonAggression: {
      check: (c) => (c.pol.nonAggression ? 'Already signed' : !c.pol.embassy ? 'Requires an embassy' : atOdds(c) || needs(c, 'nonAggression', 'a treaty')),
      run: (c) => ({ headline: 'Non-Aggression Treaty Signed with ' + c.X.name, text: 'We and ' + c.X.name + ' pledge not to take up arms against one another.', deltas: shift(c.world, c.game, () => { c.pol.nonAggression = true; }) }),
    },
    endNonAggression: {
      check: (c) => (c.pol.nonAggression ? null : 'No treaty to end'),
      run(c) {
        const deltas = shift(c.world, c.game, () => { c.pol.nonAggression = c.pol.alliance = false; });
        bump(c.game, deltas, c.X.id, -10);
        for (const y of others(c)) bump(c.game, deltas, y.id, -4); // nobody trusts a broken word
        return { headline: 'Treaty with ' + c.X.name + ' Torn Up', text: 'We renounce our non-aggression treaty with ' + c.X.name + '. Other capitals wonder what our word is worth.', deltas };
      },
    },
    tradePact: {
      check: (c) => (c.pol.tradePact ? 'Already signed' : !c.pol.embassy ? 'Requires an embassy' : c.pol.borders === 'closed' ? 'Not while the border is closed' : atOdds(c) || needs(c, 'tradePact', 'a trade agreement')),
      run: (c) => ({ headline: 'Trade Agreement Signed with ' + c.X.name, text: 'Trade with ' + c.X.name + ' doubles under a new agreement, to the profit of both.', deltas: shift(c.world, c.game, () => { c.pol.tradePact = true; }) }),
    },
    endTradePact: {
      check: (c) => (c.pol.tradePact ? null : 'No agreement to end'),
      run(c) {
        const deltas = shift(c.world, c.game, () => { c.pol.tradePact = false; });
        bump(c.game, deltas, c.X.id, -5);
        return { headline: 'Trade Agreement with ' + c.X.name + ' Cancelled', text: 'We withdraw from our trade agreement with ' + c.X.name + '.', deltas };
      },
    },
    alliance: {
      check: (c) => (c.pol.alliance ? 'Already allied' : !c.pol.embassy ? 'Requires an embassy' : !c.pol.nonAggression ? 'Requires a non-aggression treaty first' : atOdds(c) || needs(c, 'alliance', 'an alliance')),
      run: (c) => ({ headline: 'Alliance Forged with ' + c.X.name, text: 'We and ' + c.X.name + ' are now allies. Their friends warm to us; their rivals take note.', deltas: shift(c.world, c.game, () => { c.pol.alliance = true; }) }),
    },
    endAlliance: {
      check: (c) => (c.pol.alliance ? null : 'No alliance to end'),
      run(c) {
        const deltas = shift(c.world, c.game, () => { c.pol.alliance = false; });
        bump(c.game, deltas, c.X.id, -15);
        for (const y of others(c)) bump(c.game, deltas, y.id, -3);
        return { headline: 'Alliance with ' + c.X.name + ' Dissolved', text: 'We walk away from our alliance with ' + c.X.name + '.', deltas };
      },
    },
    embargo: {
      check: (c) => (c.pol.embargo ? 'Already under our embargo' : c.pol.alliance ? 'End the alliance first' : null),
      run: (c) => ({ headline: 'Embargo Declared on ' + c.X.name, text: 'All trade with ' + c.X.name + ' is forbidden, and any trade agreement is void.', deltas: shift(c.world, c.game, () => { c.pol.embargo = true; c.pol.tradePact = false; }) }),
    },
    liftEmbargo: {
      check: (c) => warring(c) || (c.pol.embargo ? null : 'No embargo to lift'),
      run: (c) => ({ headline: 'Embargo on ' + c.X.name + ' Lifted', text: 'Trade with ' + c.X.name + ' may resume.', deltas: shift(c.world, c.game, () => { c.pol.embargo = false; c.pol.coalition = []; }) }),
    },
    callEmbargo: {
      check: (c) => (c.pol.embargo ? cooling(c, 'call') : 'Declare our own embargo first'),
      run(c) {
        const deltas = [];
        const joined = [];
        c.game.cooldown['call:' + c.X.id] = c.game.turn + PN.DIPLOMACY.COOLDOWN;
        for (const y of others(c)) {
          if (c.pol.coalition.indexOf(y.id) !== -1) continue;
          // They join if they like us and have no love for the target.
          if (c.game.opinion[y.id] >= 15 && PN.structuralOpinion(c.world, y.id, c.X.id) <= 0) {
            c.pol.coalition.push(y.id);
            joined.push(y.name);
          } else if (friends(c.world, y.id, c.X.id)) bump(c.game, deltas, y.id, -5); // resents being leaned on
        }
        bump(c.game, deltas, c.X.id, -5 * joined.length - 3);
        return joined.length
          ? { headline: (joined.length === 1 ? joined[0] + ' Joins' : joined.length + ' Nations Join') + ' Embargo on ' + c.X.name, text: 'Answering our call, ' + joined.join(', ') + (joined.length === 1 ? ' cuts' : ' cut') + ' off trade with ' + c.X.name + '.', deltas }
          : { headline: 'Call for Embargo on ' + c.X.name + ' Falls Flat', text: 'No other nation is willing to join our embargo of ' + c.X.name + '.', deltas };
      },
    },
    denounce: {
      check: (c) => warring(c) || (c.pol.alliance ? 'We cannot denounce an ally' : cooling(c, 'denounce')),
      run(c) {
        const deltas = [];
        c.game.cooldown['denounce:' + c.X.id] = c.game.turn + PN.DIPLOMACY.COOLDOWN;
        bump(c.game, deltas, c.X.id, -15);
        for (const y of others(c)) bump(c.game, deltas, y.id, rivals(c.world, y.id, c.X.id) ? 5 : friends(c.world, y.id, c.X.id) ? -4 : 0);
        const key = Math.min(c.X.id, c.P) + '-' + Math.max(c.X.id, c.P);
        if (c.game.tension[key] !== undefined) c.game.tension[key] = clamp(c.game.tension[key] + 10, 0, 100);
        return { headline: 'Government Denounces ' + c.X.name, text: 'In a speech carried across the continent, we condemn the conduct of ' + c.X.name + '.', deltas };
      },
    },
    tariff: {
      check: (c) => (!PN.DIPLOMACY.TARIFFS[c.arg] ? 'Unknown tariff' : c.pol.tariff === c.arg ? 'Already in force' : null),
      run(c) {
        const T = PN.DIPLOMACY.TARIFFS;
        const raised = T[c.arg].trade > T[c.pol.tariff].trade;
        const deltas = shift(c.world, c.game, () => { c.pol.tariff = c.arg; });
        return { headline: 'Tariffs on ' + c.X.name + ' Goods ' + (raised ? 'Raised' : 'Cut'), text: 'Duties on goods from ' + c.X.name + ' are now ' + T[c.arg].label.toLowerCase() + '.', deltas };
      },
    },
    borders: {
      check: (c) => warring(c) || (!PN.DIPLOMACY.BORDERS[c.arg] ? 'Unknown setting' : c.pol.borders === c.arg ? 'Already in force' : c.arg === 'closed' && c.pol.alliance ? 'We cannot close the border to an ally' : null),
      run(c) {
        const deltas = shift(c.world, c.game, () => { c.pol.borders = c.arg; if (c.arg === 'closed') c.pol.tradePact = false; });
        const what = { open: 'Reopened', restricted: 'Restricted', closed: 'Closed' }[c.arg];
        return { headline: 'Border with ' + c.X.name + ' ' + what, text: 'Travellers from ' + c.X.name + ' now find our border ' + PN.DIPLOMACY.BORDERS[c.arg].label.toLowerCase() + '.', deltas };
      },
    },
  };

  // ---- Confrontation: demands, spies, war and peace (rules in war.js) ----
  Object.assign(ACTIONS, {
    deescalate: {
      check: (c) => warring(c) || cooling(c, 'deescalate') || (PN.pressure(c.world, c.X.id, c.P).units || (PN.tension(c.game, c.P, c.X.id) || 0) >= 50 ? null : 'Nothing to de-escalate: no troops of theirs near our border, and tension is below 50'),
      run(c) {
        const deltas = [];
        const key = Math.min(c.X.id, c.P) + '-' + Math.max(c.X.id, c.P);
        const shiftTension = (d) => { if (c.game.tension[key] !== undefined) c.game.tension[key] = clamp(c.game.tension[key] + d, 0, 100); };
        c.game.cooldown['deescalate:' + c.X.id] = c.game.turn + PN.DIPLOMACY.COOLDOWN;
        if (PN.wouldDeescalate(c.world, c.game, c.X.id)) {
          let pulled = 0;
          for (const un of c.world.units) {
            if (un.nation === c.X.id && un.pos !== null && un.pos !== undefined && un.near.some((n) => n.id === c.P)) { PN.recall(c.world, un.id); pulled++; }
          }
          c.game.standDown[c.X.id] = c.game.turn + PN.WAR.STAND_DOWN_TURNS;
          shiftTension(-15);
          bump(c.game, deltas, c.X.id, -3); // they resent being told
          for (const y of others(c)) bump(c.game, deltas, y.id, rivals(c.world, y.id, c.X.id) ? 2 : 0);
          return { headline: c.X.name + ' Backs Down at Our Demand', text: c.X.name + ' agrees to lower the temperature' + (pulled ? ', pulling ' + pulled + (pulled === 1 ? ' unit' : ' units') + ' back from our border' : '') + ' and promises to keep its troops away for ' + PN.WAR.STAND_DOWN_TURNS + ' turns.', deltas };
        }
        shiftTension(8);
        bump(c.game, deltas, c.X.id, -8);
        return { headline: c.X.name + ' Rejects Our Demand to Stand Down', text: c.X.name + ' dismisses our demand out of hand, and the border grows tenser for it.', deltas };
      },
    },
    spy: {
      check: (c) => cooling(c, 'spy') || cost(c, PN.WAR.SPY_COST),
      run(c) {
        const deltas = [];
        const rng = PN.makeRng(c.world.seed + '|spy|' + c.game.turn + '|' + c.X.id);
        c.game.treasury[c.P] -= PN.WAR.SPY_COST;
        c.game.cooldown['spy:' + c.X.id] = c.game.turn + 2;
        if (rng() < PN.WAR.SPY_CAUGHT) {
          bump(c.game, deltas, c.X.id, -15);
          for (const y of others(c)) bump(c.game, deltas, y.id, friends(c.world, y.id, c.X.id) ? -4 : -1);
          const key = Math.min(c.X.id, c.P) + '-' + Math.max(c.X.id, c.P);
          if (c.game.tension[key] !== undefined) c.game.tension[key] = clamp(c.game.tension[key] + 8, 0, 100);
          return { headline: 'Our Spy Caught in ' + c.X.capital.name, text: 'An agent of ours is paraded before the press in ' + c.X.capital.name + '. We learn nothing, and ' + c.X.name + ' is outraged.', deltas };
        }
        c.game.intel[c.X.id] = c.game.turn + PN.WAR.SPY_INTEL_TURNS;
        return { kind: 'intel', quiet: true, headline: 'Agents Report from ' + c.X.capital.name, text: PN.spyReport(c.world, c.game, c.X.id) + ' Our view of their treasury and forces holds for ' + PN.WAR.SPY_INTEL_TURNS + ' turns.', deltas };
      },
    },
    declareWar: {
      check: (c) => (c.game.war[c.X.id] ? 'We are already at war' : c.pol.alliance ? 'End the alliance first' : c.pol.nonAggression ? 'Tear up the non-aggression treaty first' : null),
      run(c) {
        const provoked = PN.warProvoked(c.world, c.game, c.X.id);
        const deltas = shift(c.world, c.game, () => {
          c.game.war[c.X.id] = { since: c.game.turn, score: 0 };
          c.pol.embassy = c.pol.tradePact = c.pol.exchange = false;
          c.pol.guarantee = null;
          c.pol.embargo = true;
          c.pol.borders = 'closed';
          c.game.embargoedBy[c.X.id] = true;
          c.game.grudge[c.X.id] = 0;
        });
        for (const y of others(c)) {
          if (!friends(c.world, y.id, c.X.id) && !rivals(c.world, y.id, c.X.id)) bump(c.game, deltas, y.id, provoked ? PN.WAR.AGGRESSOR_PROVOKED : PN.WAR.AGGRESSOR);
        }
        const key = Math.min(c.X.id, c.P) + '-' + Math.max(c.X.id, c.P);
        if (c.game.tension[key] !== undefined) c.game.tension[key] = 100;
        return { kind: 'war', headline: 'War Declared on ' + c.X.name, text: 'We are at war with ' + c.X.name + '. Embassies close, borders shut and all trade stops.' + (provoked ? ' Many abroad concede we were provoked.' : ' Abroad, we are named the aggressor.'), deltas };
      },
    },
    peace: {
      check(c) {
        if (!c.game.war[c.X.id]) return 'We are not at war';
        const terms = PN.peaceTerms(c.world, c.game, c.X.id);
        return terms.kind ? null : c.X.name + ' will not talk yet: the war is undecided. Try again in ' + terms.wait + (terms.wait === 1 ? ' turn' : ' turns') + ', or win it';
      },
      run(c) {
        const terms = PN.peaceTerms(c.world, c.game, c.X.id);
        const deltas = shift(c.world, c.game, () => PN.makePeace(c.world, c.game, c.X.id, terms));
        const back = PN.reclaimText(terms.reclaimed);
        const text = terms.kind === 'victory' ? c.X.name + ' accepts defeat and pays us ' + terms.amount + ' in reparations.' + (back ? ' We take back ' + back + ' of our land that it had seized.' : '')
          : terms.kind === 'defeat' ? 'We accept defeat and pay ' + c.X.name + ' ' + terms.amount + ' in reparations.' + (back ? ' ' + c.X.name + ' takes back ' + back + ' of its land that we had seized.' : '')
          : 'Neither side has won. The guns fall silent with nothing settled.';
        return { kind: 'war', headline: 'Peace with ' + c.X.name, text, deltas };
      },
    },
  });

  // For other files that add actions (see peacemaking.js).
  PN.diploKit = { ACTIONS, shift, bump, reactions, needs, cost, cooling, warring, atOdds, others, minorityShare, kinWeight };

  function context(world, game, target, arg) {
    return { world, game, P: game.player, X: world.nations[target], pol: game.policy[target], op: game.opinion[target], arg };
  }

  PN.canDiplo = function (world, game, action, target, arg) {
    if (!ACTIONS[action] || !world.nations[target] || target === game.player) return { ok: false, reason: 'Not possible' };
    if (PN.gone(world, target)) return { ok: false, reason: world.nations[target].name + ' is no longer a nation' };
    const reason = ACTIONS[action].check(context(world, game, target, arg));
    return reason ? { ok: false, reason } : { ok: true };
  };

  // Carries out the action and reports it (with the world's reaction) in the log.
  PN.diplo = function (world, game, action, target, arg) {
    if (!PN.canDiplo(world, game, action, target, arg).ok) return false;
    const result = ACTIONS[action].run(context(world, game, target, arg));
    // Remembered by the target, and weighed by whoever leads it next (see leaders.js).
    const felt = (result.deltas || []).filter((d) => d.id === target).reduce((s, d) => s + d.delta, 0);
    PN.recordDeed(game, target, action, felt);
    // `quiet` results (a spy who got away with it) cause no reaction abroad.
    game.log.push({ turn: game.turn, kind: result.kind || 'diplomacy', nations: [game.player, target], headline: result.headline, text: result.text + (result.quiet ? '' : ' ' + reactions(world, result.deltas)) });
    return true;
  };

  // ---- Each turn ----
  // Opinions drift toward where policy puts them, and other nations act on
  // how they have come to feel about the player.
  PN.diplomacyTurn = function (world, game, rng, log) {
    const D = PN.DIPLOMACY;
    const P = game.player;
    for (const x of world.nations) {
      if (x.id === P || PN.gone(world, x.id)) continue;
      const id = x.id;
      const pol = game.policy[id];

      // They notice when our forces arrive at, or leave, their border.
      const felt = PN.deployOpinion(world, game, id);
      const before = game.pressureFelt[id] || 0;
      if (felt !== before) {
        const change = felt - before;
        const count = PN.pressure(world, P, id).units;
        game.opinion[id] = clamp(Math.round(game.opinion[id] + change * D.IMMEDIATE), -100, 100);
        game.pressureFelt[id] = felt;
        const effect = ' (' + signed(change) + ' to its opinion of us).';
        if (felt > 0 && change > 0) log('diplomacy', [P, id], x.name + ' Welcomes Our Forces at Its Border', 'Our ally ' + x.name + ' is reassured by the ' + count + ' of our units standing near its frontier' + effect);
        else if (change < 0 && felt < 0) log('diplomacy', [P, id], 'Our Forces Mass on the ' + x.name + ' Border', x.name + ' counts ' + count + ' of our units within reach of its frontier and takes it as a threat' + effect);
        else log('diplomacy', [P, id], 'Forces Pull Back from the ' + x.name + ' Border', count ? x.name + ' notes fewer of our units near its frontier' + effect : x.name + ' notes that our units have left its frontier' + effect);
      }

      const target = PN.opinionBaseline(world, game, id);
      game.opinion[id] = clamp(Math.round(game.opinion[id] + (target - game.opinion[id]) * D.DRIFT + rng.range(-1, 1)), -100, 100);
      const op = game.opinion[id];

      const talking = (game.talks && game.talks[id] || 0) >= game.turn; // mediated talks hold off a new embargo
      if (!game.embargoedBy[id] && op <= D.AI_EMBARGO_AT && !talking) {
        game.embargoedBy[id] = true;
        pol.tradePact = false;
        log('diplomacy', [id, P], x.name + ' Slaps Embargo on Us', x.name + ', its opinion of us at ' + op + ', forbids all trade with our nation.');
      } else if (game.embargoedBy[id] && op >= D.AI_LIFT_AT) {
        game.embargoedBy[id] = false;
        log('diplomacy', [id, P], x.name + ' Lifts Its Embargo', 'Relations have thawed enough for ' + x.name + ' to resume trade with us.');
      }
      if (pol.embassy && op < D.AI_LEAVE.embassy) {
        pol.embassy = pol.nonAggression = pol.tradePact = pol.alliance = false;
        log('diplomacy', [id, P], x.name + ' Expels Our Ambassador', 'Our embassy in ' + x.capital.name + ' is shut, and every agreement with ' + x.name + ' is void.');
      } else {
        if (pol.alliance && op < D.AI_LEAVE.alliance) {
          pol.alliance = false;
          log('diplomacy', [id, P], x.name + ' Walks Out of Alliance', x.name + ' no longer trusts us enough to stand as our ally.');
        }
        if (pol.tradePact && op < D.AI_LEAVE.tradePact) {
          pol.tradePact = false;
          log('diplomacy', [id, P], x.name + ' Cancels Trade Agreement', 'Souring relations end our trade agreement with ' + x.name + '.');
        }
        if (pol.nonAggression && op < D.AI_LEAVE.nonAggression) {
          pol.nonAggression = false;
          log('diplomacy', [id, P], x.name + ' Renounces Treaty', x.name + ' declares our non-aggression treaty a dead letter.');
        }
      }
    }
    // Partners in our embargoes drop out if they fall out with us.
    for (const x of world.nations) {
      const pol = game.policy[x.id];
      const stay = pol.coalition.filter((y) => game.opinion[y] >= 0);
      for (const y of pol.coalition) {
        if (stay.indexOf(y) === -1) log('diplomacy', [y, P], world.nations[y].name + ' Quits Embargo on ' + x.name, world.nations[y].name + ' resumes trade with ' + x.name + ', against our wishes.');
      }
      pol.coalition = stay;
    }
    game.standingPrev = game.standing;
    game.standing = PN.standing(world, game);
  };
})((globalThis.PN = globalThis.PN || {}));
