// Deals that other nations make on their own: trade agreements and alliances
// between computer-run nations, and the same offered to the player. No DOM access.
//
//   Between other nations: pairs that get on, and are not at each other's
//   throats, sign trade agreements (income for both, a calmer border). Pairs
//   that get on and fear the same third nation (perhaps us) ally. An ally of a
//   nation that is invaded joins the war if it borders the aggressor, and an
//   aggressor counts its target's allies before it strikes.
//
//   To the player: a nation that thinks well of us and has an embassy from us
//   may offer a trade agreement; one that thinks very well of us and shares
//   an enemy with us may offer an alliance (a non-aggression treaty with it).
//   We accept or decline (PN.diplo 'acceptOffer' / 'declineOffer'); an offer
//   left unanswered lapses.
//
// State on the game object:
//   game.pacts["a-b"]  { trade, alliance } the turn each was signed (0 if not)
//   game.offers[x]     { kind, turn, expires } nation x's open offer to us
//   game.offerCool[x]  turn before which x will not offer again
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const pairKey = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);
  const kit = PN.diploKit;

  PN.PACTS = {
    // Between other nations
    TRADE_CHANCE: 0.04, // each turn, for a pair that qualifies
    TRADE_MIN: 0, // how well they must get on (see PN.pairRegard)
    TRADE_BREAK: -15,
    TRADE_TENSION: 50, // no deal across a border this tense...
    TRADE_TENSION_BREAK: 65, // ...and a deal lapses above this
    TRADE_MAX: 3, // partners per nation
    TRADE_TENSION_EASE: 8, // a trade agreement calms a border this much
    ALLY_CHANCE: 0.06,
    ALLY_MIN: 15,
    ALLY_BREAK: 0,
    ALLY_TENSION: 40,
    ALLY_TENSION_BREAK: 55,
    ALLY_MAX: 2,
    ALLY_TENSION_EASE: 20,
    ALLY_DETER: 0.6, // share of an ally's strength an aggressor reckons with
    THREAT_TENSION: 50, // a neighbour this tense is a threat
    THREAT_OPINION: -30, // as is the player, to a nation this cold toward us
    // To the player
    OFFER_TRADE_AT: 25, // their opinion of us
    OFFER_TRADE_CHANCE: 0.06,
    OFFER_ALLY_AT: 50,
    OFFER_ALLY_CHANCE: 0.08,
    OFFER_TURNS: 3, // an offer stands this long
    OFFER_COOLDOWN: 12, // turns before a nation offers again after a refusal
    DECLINED: -5, // their opinion, when we turn them down...
    LAPSED: -2, // ...or never answer
    AT_WAR_WITH_ALLY: -20, // a nation's opinion while we fight its ally
    ALLY_OF_ALLY: 5, // ...and while we are allied with its ally
  };

  PN.initPacts = function (game) {
    game.pacts = game.pacts || {};
    game.offers = game.offers || {};
    game.offerCool = game.offerCool || {};
  };

  const pact = (game, a, b) => (game.pacts && game.pacts[pairKey(a, b)]) || null;
  PN.aiAllied = (game, a, b) => { const p = pact(game, a, b); return !!(p && p.alliance); };
  PN.aiTrading = (game, a, b) => { const p = pact(game, a, b); return !!(p && p.trade); };
  // Partners of a computer-run nation among the others, by kind ('alliance' or 'trade').
  PN.aiPartners = function (game, id, kind) {
    const out = [];
    for (const key in game.pacts || {}) {
      if (!game.pacts[key][kind]) continue;
      const [a, b] = key.split('-').map(Number);
      if (a === id) out.push(b);
      else if (b === id) out.push(a);
    }
    return out;
  };

  // How well two other nations get on: their natural regard for each other,
  // soured by tension on a shared border.
  PN.pairRegard = function (world, game, a, b) {
    let r = (PN.structuralOpinion(world, a, b) + PN.structuralOpinion(world, b, a)) / 2;
    const t = game.tension[pairKey(a, b)];
    if (t !== undefined) r -= Math.max(0, t - PN.RULES.TENSION_BASE) * 0.8;
    return Math.round(r);
  };

  // Does nation a fear nation c?
  function threatens(world, game, a, c) {
    const K = PN.PACTS;
    if (a === c || PN.gone(world, c)) return false;
    if (c === game.player) return !!game.war[a] || game.opinion[a] <= K.THREAT_OPINION || (PN.tension(game, a, c) || 0) >= K.THREAT_TENSION;
    if (PN.hostile(game, a, c)) return true;
    const t = game.tension[pairKey(a, c)];
    return (t !== undefined && t >= K.THREAT_TENSION) || (PN.areRivals(world, a, c) && world.nations[a].neighbors.includes(c));
  }
  // The player as seen from our side: who do we fear or fight?
  function playerThreat(world, game, c) {
    if (PN.gone(world, c)) return false;
    return !!game.war[c] || game.opinion[c] <= -40 || (PN.tension(game, game.player, c) || 0) >= PN.PACTS.THREAT_TENSION || PN.hostile(game, game.player, c);
  }
  // A nation both fear, or null.
  function commonThreat(world, game, a, b) {
    const P = game.player;
    for (const c of world.nations) {
      if (c.id === a || c.id === b || PN.gone(world, c.id)) continue;
      const fearA = a === P ? playerThreat(world, game, c.id) : threatens(world, game, a, c.id);
      if (!fearA) continue;
      const fearB = b === P ? playerThreat(world, game, c.id) : threatens(world, game, b, c.id);
      if (fearB) return c.id;
    }
    return null;
  }
  PN.commonThreat = commonThreat;

  // How much calmer a border between two other nations is for their pacts (see tensionBaseline).
  PN.pactTension = function (game, a, b) {
    const p = pact(game, a, b);
    if (!p) return 0;
    return -(p.alliance ? PN.PACTS.ALLY_TENSION_EASE : 0) - (p.trade ? PN.PACTS.TRADE_TENSION_EASE : 0);
  };

  // A computer-run nation's income from its trade agreements with the others.
  PN.pactTrade = function (world, game, id) {
    const D = PN.DIPLOMACY;
    let sum = 0;
    for (const o of PN.aiPartners(game, id, 'trade')) {
      if (PN.gone(world, o)) continue;
      const share = world.nations[id].neighbors.includes(o) ? D.TRADE_NEIGHBOUR : D.TRADE_DISTANT;
      sum += share * Math.min(PN.taxes(world, id), PN.taxes(world, o));
    }
    return Math.round(sum);
  };

  // Strength a would-be aggressor must reckon with from b's allies.
  PN.allyDeterrence = function (world, game, aggressor, b) {
    let p = 0;
    for (const o of PN.aiPartners(game, b, 'alliance')) {
      if (o === aggressor || PN.gone(world, o) || PN.atWar(game, o)) continue;
      if (world.nations[o].neighbors.includes(aggressor)) p += PN.warPower(world, o) * PN.PACTS.ALLY_DETER;
    }
    return p;
  };

  // ---- Allies answer the call ----
  // Other nations allied to b that border the aggressor a join b's war.
  function callAllies(world, game, a, b, log) {
    const P = game.player;
    const joined = [];
    for (const o of PN.aiPartners(game, b, 'alliance')) {
      if (o === a || PN.gone(world, o) || !world.nations[o].neighbors.includes(a) || PN.hostile(game, o, a)) continue;
      if (PN.aiAllied(game, o, a)) continue; // allied to both: it sits this one out
      if (a === P) {
        const pol = game.policy[o];
        if (pol.alliance || pol.nonAggression) continue; // it has a treaty with us too
        kit.shift(world, game, () => {
          game.war[o] = { since: game.turn, score: 0, theyStarted: true, joined: b };
          pol.embassy = pol.tradePact = pol.exchange = false;
          pol.guarantee = null;
          pol.borders = 'closed';
          game.embargoedBy[o] = true;
          game.grudge[o] = 0;
        });
        const key = pairKey(P, o);
        if (game.tension[key] !== undefined) game.tension[key] = 100;
        delete game.offers[o];
        log('war', [o, P], world.nations[o].name + ' Joins the War Against Us', 'Standing by its ally ' + world.nations[b].name + ', ' + world.nations[o].name + ' declares war on us.');
      } else {
        const key = pairKey(o, a);
        game.aiWars[key] = { a: o, b: a, since: game.turn, score: 0 };
        if (game.tension[key] !== undefined) game.tension[key] = 100;
        log('war', [o, a], world.nations[o].name + ' Comes to ' + world.nations[b].name + "'s Aid", world.nations[o].name + ' honours its alliance and declares war on ' + world.nations[a].name + '.');
      }
      joined.push(o);
    }
    return joined;
  }
  PN.callAllies = callAllies;

  // We declare war: the target's allies may join it.
  const declareWar = kit.ACTIONS.declareWar;
  const baseDeclare = declareWar.run;
  declareWar.run = function (c) {
    const result = baseDeclare(c);
    const joined = callAllies(c.world, c.game, c.P, c.X.id, () => {}) // reported in the war's own story.map((o) => c.world.nations[o].name);
    if (joined.length) result.text += ' ' + joined.join(' and ') + (joined.length === 1 ? ', its ally, joins the war against us.' : ', its allies, join the war against us.');
    return result;
  };

  // ---- Offers to the player ----
  const OFFER_TEXT = {
    tradePact: 'a trade agreement',
    alliance: 'an alliance',
  };

  // What nation x might offer us now, and why, or null.
  PN.offerFor = function (world, game, x) {
    const K = PN.PACTS;
    const pol = game.policy[x];
    const op = game.opinion[x];
    if (game.war[x] || pol.embargo || game.embargoedBy[x] || !pol.embassy) return null;
    if (!pol.alliance && op >= K.OFFER_ALLY_AT && PN.aiPartners(game, x, 'alliance').length < K.ALLY_MAX) {
      const foe = commonThreat(world, game, x, game.player);
      if (foe !== null) return { kind: 'alliance', foe };
    }
    if (!pol.tradePact && op >= K.OFFER_TRADE_AT && pol.borders !== 'closed') return { kind: 'tradePact' };
    return null;
  };

  function offerTurn(world, game, rng, log) {
    const K = PN.PACTS;
    const P = game.player;
    for (const x of world.nations) {
      const id = x.id;
      if (id === P) continue;
      const open = game.offers[id];
      if (open) {
        // Lapses, or is overtaken by events.
        const still = PN.offerFor(world, game, id);
        if (PN.gone(world, id) || !still || still.kind !== open.kind) {
          delete game.offers[id];
        } else if (game.turn >= open.expires) {
          delete game.offers[id];
          game.offerCool[id] = game.turn + K.OFFER_COOLDOWN;
          game.opinion[id] = clamp(game.opinion[id] + K.LAPSED, -100, 100);
          log('diplomacy', [id, P], x.name + ' Withdraws Its Offer', 'With no answer from us, ' + x.name + ' withdraws its offer of ' + OFFER_TEXT[open.kind] + ' (' + K.LAPSED + ' to its opinion of us).');
        }
        continue;
      }
      if (PN.gone(world, id) || (game.offerCool[id] || 0) > game.turn) continue;
      const offer = PN.offerFor(world, game, id);
      if (!offer) continue;
      const chance = offer.kind === 'alliance' ? K.OFFER_ALLY_CHANCE : K.OFFER_TRADE_CHANCE + (game.opinion[id] - K.OFFER_TRADE_AT) / 1000;
      if (rng() >= chance) continue;
      game.offers[id] = { kind: offer.kind, turn: game.turn, expires: game.turn + K.OFFER_TURNS, foe: offer.foe === undefined ? null : offer.foe, fresh: true };
      const why = offer.kind === 'alliance'
        ? x.name + ' fears ' + (offer.foe === P ? 'no one more than' : world.nations[offer.foe].name + ' as much as we do') + ', and proposes an alliance with us, a non-aggression treaty included.'
        : x.name + ' proposes a trade agreement: trade between us would double, to the profit of both.';
      log('diplomacy', [id, P], x.name + ' Proposes ' + (offer.kind === 'alliance' ? 'an Alliance' : 'a Trade Agreement'), why + ' The offer stands for ' + K.OFFER_TURNS + ' turns.');
    }
  }

  // What accepting would bring, for the dialog.
  PN.offerSummary = function (world, game, x) {
    const o = game.offers[x];
    if (!o) return null;
    const X = world.nations[x];
    if (o.kind === 'tradePact') {
      const now = PN.tradeWith(world, game, x);
      const pol = game.policy[x];
      pol.tradePact = true;
      const after = PN.tradeWith(world, game, x);
      pol.tradePact = false;
      return { title: X.name + ' proposes a trade agreement', text: 'Trade with ' + X.name + ' would double: ' + now + ' a turn now, ' + after + ' under the agreement. ' + X.name + ' profits too, and its opinion of us rises.', expires: o.expires };
    }
    const foe = o.foe !== null && o.foe !== undefined && o.foe !== game.player ? world.nations[o.foe].name : null;
    return {
      title: X.name + ' proposes an alliance',
      text: (foe ? 'Like us, ' + X.name + ' fears ' + foe + '. ' : '') + 'We would sign a non-aggression treaty and stand together: its friends would warm to us, its rivals would not, and it would expect us at its side.',
      expires: o.expires,
    };
  };

  const A = kit.ACTIONS;
  A.acceptOffer = {
    check: (c) => (!c.game.offers[c.X.id] ? 'No offer from ' + c.X.name : c.game.war[c.X.id] ? 'We are at war' : null),
    run(c) {
      const o = c.game.offers[c.X.id];
      delete c.game.offers[c.X.id];
      if (o.kind === 'tradePact') {
        const deltas = kit.shift(c.world, c.game, () => { c.pol.tradePact = true; });
        return { headline: 'Trade Agreement Signed with ' + c.X.name, text: 'We accept ' + c.X.name + "'s offer: trade between us doubles, to the profit of both.", deltas };
      }
      const deltas = kit.shift(c.world, c.game, () => { c.pol.nonAggression = true; c.pol.alliance = true; });
      return { headline: 'Alliance Forged with ' + c.X.name, text: 'We accept ' + c.X.name + "'s offer of an alliance. Their friends warm to us; their rivals take note.", deltas };
    },
  };
  A.declineOffer = {
    check: (c) => (!c.game.offers[c.X.id] ? 'No offer from ' + c.X.name : null),
    run(c) {
      const o = c.game.offers[c.X.id];
      delete c.game.offers[c.X.id];
      c.game.offerCool[c.X.id] = c.game.turn + PN.PACTS.OFFER_COOLDOWN;
      const deltas = [];
      kit.bump(c.game, deltas, c.X.id, PN.PACTS.DECLINED);
      return { headline: 'We Turn Down ' + c.X.name, text: 'We decline ' + c.X.name + "'s offer of " + OFFER_TEXT[o.kind] + '.', deltas };
    },
  };

  // ---- How the others feel about our part in their alliances ----
  const baseFactors = PN.opinionFactors;
  PN.opinionFactors = function (world, game, x) {
    const out = baseFactors(world, game, x);
    if (!game.pacts) return out;
    for (const o of PN.aiPartners(game, x, 'alliance')) {
      if (PN.gone(world, o)) continue;
      if (game.war[o]) out.push({ label: 'We are at war with their ally ' + world.nations[o].name, value: PN.PACTS.AT_WAR_WITH_ALLY });
      else if (game.policy[o].alliance) out.push({ label: 'We are allied with their ally ' + world.nations[o].name, value: PN.PACTS.ALLY_OF_ALLY });
    }
    return out;
  };

  // ---- Each turn ----
  PN.pactTurn = function (world, game, rng, log) {
    const K = PN.PACTS;
    const P = game.player;
    PN.initPacts(game);
    const live = world.nations.filter((n) => n.id !== P && !PN.gone(world, n.id)).map((n) => n.id);
    const name = (id) => world.nations[id].name;

    // Pacts that no longer hold.
    for (const key of Object.keys(game.pacts)) {
      const p = game.pacts[key];
      const [a, b] = key.split('-').map(Number);
      if (PN.gone(world, a) || PN.gone(world, b) || a === P || b === P) { delete game.pacts[key]; continue; }
      const regard = PN.pairRegard(world, game, a, b);
      const t = game.tension[key];
      const fighting = PN.hostile(game, a, b);
      if (p.alliance && (fighting || regard < K.ALLY_BREAK || (t !== undefined && t >= K.ALLY_TENSION_BREAK))) {
        p.alliance = 0;
        log('diplomacy', [a, b], 'Alliance Between ' + name(a) + ' and ' + name(b) + ' Collapses', fighting ? 'At war with each other, ' + name(a) + ' and ' + name(b) + ' are allies no more.' : 'Relations between ' + name(a) + ' and ' + name(b) + ' have soured too far for their alliance to hold.');
      }
      if (p.trade && (fighting || regard < K.TRADE_BREAK || (t !== undefined && t >= K.TRADE_TENSION_BREAK))) {
        p.trade = 0;
        log('diplomacy', [a, b], name(a) + ' and ' + name(b) + ' End Trade Agreement', 'Worsening relations end the trade agreement between ' + name(a) + ' and ' + name(b) + '.');
      }
      if (!p.trade && !p.alliance) delete game.pacts[key];
    }

    // New pacts: neighbours, or nations with much in common.
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const a = live[i];
        const b = live[j];
        if (PN.hostile(game, a, b)) continue;
        const key = pairKey(a, b);
        const p = game.pacts[key] || { trade: 0, alliance: 0 };
        const near = world.nations[a].neighbors.includes(b);
        const regard = PN.pairRegard(world, game, a, b);
        const t = game.tension[key] === undefined ? PN.RULES.TENSION_BASE : game.tension[key];
        if (!p.trade && (near || regard >= 20) && regard >= K.TRADE_MIN && t < K.TRADE_TENSION
          && PN.aiPartners(game, a, 'trade').length < K.TRADE_MAX && PN.aiPartners(game, b, 'trade').length < K.TRADE_MAX && rng() < K.TRADE_CHANCE) {
          p.trade = game.turn;
          game.pacts[key] = p;
          log('diplomacy', [a, b], name(a) + ' and ' + name(b) + ' Sign Trade Agreement', name(a) + ' and ' + name(b) + ' agree to open their markets to each other.');
        }
        if (!p.alliance && regard >= K.ALLY_MIN && t < K.ALLY_TENSION
          && PN.aiPartners(game, a, 'alliance').length < K.ALLY_MAX && PN.aiPartners(game, b, 'alliance').length < K.ALLY_MAX) {
          const foe = commonThreat(world, game, a, b);
          if (foe !== null && rng() < K.ALLY_CHANCE) {
            p.alliance = game.turn;
            game.pacts[key] = p;
            const against = foe === P ? 'us' : name(foe);
            log('diplomacy', foe === P ? [a, b, P] : [a, b], name(a) + ' and ' + name(b) + ' Form Alliance' + (foe === P ? ' Against Us' : ''), 'United by their fear of ' + against + ', ' + name(a) + ' and ' + name(b) + ' pledge to defend each other.');
          }
        }
      }
    }

    offerTurn(world, game, rng, log);
  };
})((globalThis.PN = globalThis.PN || {}));
