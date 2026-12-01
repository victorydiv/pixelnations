// War, peace and intelligence. No DOM access.
//
// This file covers declaring and ending wars and what spies learn; the
// fighting itself (movement, combat, captured ground) is in battle.js. A
// running "war score" records who is winning, and the war ends in a peace
// whose terms depend on that score. Captured ground stays with whoever holds it.
//
// State on the game object:
//   game.war[id]       { since, score } while the player is at war with nation id
//                      (score > 0 means the player is winning)
//   game.grudge[id]    opinion penalty left over from a past war, fading each turn
//   game.intel[id]     last turn for which the player has spy intelligence on nation id
//   game.standDown[id] turn until which nation id keeps its troops off the player's border
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  PN.WAR = {
    RESERVE_WEIGHT: 0.25, // units away from the front fight at this share of their attack
    DAMAGE: 4, // strength removed per point of attacking power, before defense
    SCORE_PER_DAMAGE: 0.1,
    SCORE_SWING_MAX: 15, // most the war score can move in one turn
    UNOPPOSED: 10, // score gained per turn against an enemy with no forces left
    VICTORY_AT: 25, // war score at which the loser will accept the winner's terms
    WHITE_PEACE_AFTER: 5, // turns before an undecided war can end with no terms
    SURRENDER_AT: 60, // the enemy sues for peace by itself at this score
    REPARATIONS: 0.25, // share of the loser's treasury paid to the winner
    UNREST: 8, // added to a nation's unrest while it is at war
    GRUDGE: 30, // opinion penalty after the peace...
    GRUDGE_FADE: 2, // ...shrinking by this each turn
    RECOVERY: 10, // strength regained per turn by units of nations at peace
    WAR_OPINION: -60, // how the enemy feels about being at war with us
    WAR_ON_FRIEND: -20, // third parties: we are fighting their friend...
    WAR_ON_RIVAL: 10, // ...or their rival
    AGGRESSOR: -8, // everyone else, when we strike first
    AGGRESSOR_PROVOKED: -3, // ...or when the enemy had it coming
    SPY_COST: 40,
    SPY_CAUGHT: 0.3,
    SPY_INTEL_TURNS: 5,
    STAND_DOWN_TURNS: 6,
  };

  PN.atWar = (game, id) => !!game.war && (id === game.player ? Object.keys(game.war).length > 0 : !!game.war[id] || Object.keys(game.aiWars || {}).some((k) => game.aiWars[k].a === id || game.aiWars[k].b === id));
  PN.hasIntel = (game, id) => (game.intel[id] || 0) >= game.turn;

  // Would nation x pull its troops back if the player demanded it?
  // Yes if it isn't hostile, or if the player has more force at that border.
  PN.wouldDeescalate = function (world, game, x) {
    return game.opinion[x] >= -20 || PN.pressure(world, game.player, x).points > PN.pressure(world, x, game.player).points;
  };

  // A war was "provoked" if the enemy was already leaning on us.
  PN.warProvoked = function (world, game, x) {
    if (game.casusBelli && game.casusBelli[x]) return true; // they ignored our ultimatum (see ultimatum.js)
    return game.embargoedBy[x] || PN.pressure(world, x, game.player).units > 0 || (PN.tension(game, game.player, x) || 0) >= 70;
  };

  // Whose each cell rightfully is: its owner when the world was made, changed
  // only by land handed over in peace (cession, union, secession, a reclaim),
  // never by conquest or a surrender forced at the end of a war.
  const PEACEFUL = { cession: 1, union: 1, secession: 1, reclaimed: 1 };
  function rightfulOwners(world, game) {
    const rightful = new Map();
    for (const e of game.borderLog || []) {
      if (!PEACEFUL[e.cause]) continue;
      for (const c of e.cells) rightful.set(c, e.to);
    }
    return (c) => (rightful.has(c) ? rightful.get(c) : world.owner0 ? world.owner0[c] : -1);
  }

  // Land of the winner's that the loser of a war holds, however it got there:
  // the winner takes it all back at the peace. The loser's capital and the
  // ground right around it stay put (surrender settles those, see surrender.js).
  PN.reclaimable = function (world, game, winner, loser) {
    const cap = world.nations[loser].capital;
    const W = world.W;
    const owner = rightfulOwners(world, game);
    const cells = [];
    for (let c = 0; c < world.owner.length; c++) {
      if (world.owner[c] !== loser || !world.land[c] || owner(c) !== winner) continue;
      if (cap && Math.hypot((c % W) - cap.x, ((c / W) | 0) - cap.y) <= 3) continue;
      cells.push(c);
    }
    return cells;
  };
  // Hand it back. Returns { cells, cities } (cities by name).
  PN.reclaimLand = function (world, game, winner, loser) {
    const cells = PN.reclaimable(world, game, winner, loser);
    if (!cells.length) return { cells: 0, cities: [] };
    return { cells: cells.length, cities: PN.transferLand(world, game, loser, winner, cells, 'reclaimed') };
  };
  // "40 cells of our land, with Brynford and Osk"
  PN.reclaimText = function (r) {
    if (!r || !r.cells) return '';
    const c = r.cities;
    return r.cells + (r.cells === 1 ? ' cell' : ' cells') + (c.length ? ', with ' + (c.length === 1 ? c[0] : c.slice(0, -1).join(', ') + ' and ' + c[c.length - 1]) : '');
  };

  // What peace with nation x would look like right now.
  //   kind: 'victory' (they pay us), 'defeat' (we pay them), 'white' (no terms), or null (they refuse)
  PN.peaceTerms = function (world, game, x) {
    const W = PN.WAR;
    const war = game.war[x];
    const turns = game.turn - war.since;
    // reclaim: cells of the winner's that the loser holds, which go back with the peace
    if (war.score >= W.VICTORY_AT) return { kind: 'victory', amount: Math.max(0, Math.round(game.treasury[x] * W.REPARATIONS)), reclaim: PN.reclaimable(world, game, game.player, x).length };
    if (war.score <= -W.VICTORY_AT) return { kind: 'defeat', amount: Math.max(0, Math.round(game.treasury[game.player] * W.REPARATIONS)), reclaim: PN.reclaimable(world, game, x, game.player).length };
    if (turns >= W.WHITE_PEACE_AFTER) return { kind: 'white', amount: 0 };
    return { kind: null, amount: 0, wait: W.WHITE_PEACE_AFTER - turns };
  };

  // End the war with nation x on the given terms.
  PN.makePeace = function (world, game, x, terms) {
    const P = game.player;
    const pol = game.policy[x];
    if (terms.kind === 'victory') { game.treasury[x] -= terms.amount; game.treasury[P] += terms.amount; }
    if (terms.kind === 'defeat') { game.treasury[P] -= terms.amount; game.treasury[x] += terms.amount; }
    delete game.war[x];
    // The armies stand down; any division left on foreign soil goes home.
    for (const u of world.units) {
      if (u.nation !== P && u.nation !== x) continue;
      u.order = null;
      u.objective = null;
      u.manual = false;
      u.demand = false;
      if (u.branch === 'army' && u.pos !== null && u.pos !== undefined && world.owner[u.pos] === (u.nation === P ? x : P)) { u.pos = null; u.near = []; }
    }
    pol.embargo = false;
    pol.coalition = [];
    pol.borders = 'restricted';
    game.embargoedBy[x] = false;
    game.grudge[x] = PN.WAR.GRUDGE;
    const key = Math.min(P, x) + '-' + Math.max(P, x);
    if (game.tension[key] !== undefined) game.tension[key] = 60;
    // The winner takes back whatever of its land the loser holds; then the
    // loser gives up its capital, and the winner chooses its government (see surrender.js).
    if (terms.kind === 'victory') { terms.reclaimed = PN.reclaimLand(world, game, P, x); PN.surrender(world, game, P, x); }
    if (terms.kind === 'defeat') { terms.reclaimed = PN.reclaimLand(world, game, x, P); PN.surrender(world, game, x, P); }
  };

  // The fighting itself is in battle.js (PN.warTurn).

  // ---- Invasions: aggressive nations attack neighbours they are hostile to ----
  //   game.aiWars["a-b"]  { a, b, since, score } a war between two computer-run nations;
  //                       a attacked, and score > 0 means a is winning
  //   game.truce["a-b"]   turn before which the pair will not fight again
  PN.INVASION = {
    CHANCE: 0.035, // chance each turn that a ready, hostile aggressor strikes (before the factors below)
    AGGRESSION: { empire: 1, junta: 0.9, theocracy: 0.45, commune: 0.45, monarchy: 0.4, confederation: 0.3, technocracy: 0.25, oligarchy: 0.2, republic: 0.15 },
    TEMPER: { hawk: 2, moderate: 1, dove: 0.25 }, // the leader's temper (see leaders.js)
    HOSTILE_TENSION: 65, // two neighbours this tense are hostile...
    HOSTILE_OPINION: -50, // ...as is a nation this cold toward us
    CLAIM: 1.5, // extra weight when they claim the target's land (their people live there)
    RIVALS: 0.5, // extra weight for natural enemies
    ODDS: 1.3, // the aggressor's forces must outweigh the target's by this much
    MIN_DIVISIONS: 2,
    MAX_WARS: 2, // wars between other nations at any one time
    TRUCE: 15, // turns after a peace before the same pair fight again
    WIN_AT: 50, // war score at which the losing side gives up
    WHITE_AFTER: 10, // wars at least this old may end with nothing settled...
    WHITE_CHANCE: 0.12, // ...this often each turn
    REPARATIONS: 0.25,
    VICTIM_SYMPATHY: 4, // others warm to us when we are the one attacked
  };

  // Fighting strength: divisions and wings, weighted by attack, defense and condition.
  PN.warPower = function (world, nation) {
    let p = 0;
    for (const u of world.units) if (u.nation === nation && u.branch !== 'naval') p += (u.stats.attack + u.stats.defense) * (u.stats.strength / 100) * (u.branch === 'army' ? 1 : 0.6) * (1 + PN.LEVEL.FRONT * PN.unitLevel(u));
    return p;
  };
  const divisions = (world, nation) => world.units.filter((u) => u.nation === nation && u.branch === 'army').length;

  // How likely nation a is to attack neighbour b this turn, and why (null if it won't).
  PN.invasionRisk = function (world, game, a, b) {
    const I = PN.INVASION;
    const P = game.player;
    if (a === b || a === P) return null;
    const key = Math.min(a, b) + '-' + Math.max(a, b);
    const A = world.nations[a];
    if (A.neighbors.indexOf(b) === -1) return null; // armies march; only neighbours are invaded
    if (PN.hostile(game, a, b) || (game.truce && game.truce[key] > game.turn)) return null;
    if (b === P) {
      const pol = game.policy[a];
      if (game.opinion[a] > I.HOSTILE_OPINION || pol.alliance || pol.nonAggression || (game.standDown[a] || 0) >= game.turn) return null;
    } else if ((game.tension[key] || 0) < I.HOSTILE_TENSION) return null;
    if (game.pacts && PN.aiAllied(game, a, b)) return null; // allies don't invade each other
    if (divisions(world, a) < I.MIN_DIVISIONS) return null;
    // The target's allies on the aggressor's border count too (see pacts.js).
    const odds = PN.warPower(world, a) / Math.max(1, PN.warPower(world, b) + (game.pacts ? PN.allyDeterrence(world, game, a, b) : 0));
    if (odds < I.ODDS) return null;
    const leader = game.leaders && game.leaders[a];
    const claim = world.claimOn[a][b];
    let p = I.CHANCE * (I.AGGRESSION[A.government] || 0.3) * (leader ? I.TEMPER[leader.temper] : 1);
    p *= 1 + (claim ? I.CLAIM : 0) + (world.enemy[a][b] ? I.RIVALS : 0);
    p *= Math.min(2, odds / I.ODDS);
    return { chance: Math.min(0.5, p), claim, odds, leader };
  };

  // Why a war began, for the newspaper.
  function casusBelli(world, game, a, b, risk) {
    const A = world.nations[a];
    const B = world.nations[b];
    const bits = [];
    if (risk.claim) bits.push('claiming to free its ' + world.groups[risk.claim.people].name + ' kin under ' + (b === game.player ? 'our' : B.name + "'s") + ' rule');
    else if (world.enemy[a][b]) bits.push('denouncing ' + (b === game.player ? 'us' : B.name) + ' as an enemy of its ' + PN.GOVERNMENTS[A.government].name.toLowerCase());
    if (risk.leader && risk.leader.temper === 'hawk') bits.push(PN.leaderName(risk.leader) + ', a hardliner, gave the order');
    return bits.length ? ' ' + bits.join('; ').replace(/^./, (c) => c.toUpperCase()) + '.' : '';
  }

  PN.invasionTurn = function (world, game, rng, log) {
    const I = PN.INVASION;
    const P = game.player;
    game.aiWars = game.aiWars || {};
    game.truce = game.truce || {};
    for (const A of rng.shuffle(world.nations.slice())) {
      const a = A.id;
      if (a === P || PN.atWar(game, a)) continue; // one war at a time
      for (const b of rng.shuffle(A.neighbors.slice())) {
        if (b !== P && Object.keys(game.aiWars).length >= I.MAX_WARS) continue;
        const risk = PN.invasionRisk(world, game, a, b);
        if (!risk || rng() >= risk.chance) continue;
        if (b === P) invadePlayer(world, game, a, risk, log);
        else {
          const key = Math.min(a, b) + '-' + Math.max(a, b);
          game.aiWars[key] = { a, b, since: game.turn, score: 0 };
          if (game.tension[key] !== undefined) game.tension[key] = 100;
          const ally = game.policy[b].alliance ? ' ' + world.nations[b].name + ' is our ally.' : game.policy[b].guarantee === a ? ' We guaranteed ' + world.nations[b].name + "'s borders against " + A.name + '.' : '';
          log('war', [a, b], A.name + ' Invades ' + world.nations[b].name, A.name + "'s divisions cross into " + world.nations[b].name + '.' + casusBelli(world, game, a, b, risk) + ally);
          if (game.pacts) { game.aiWars[key].allyCalled = true; PN.callAllies(world, game, a, b, log); } // its allies answer (see pacts.js)
        }
        break;
      }
    }
  };

  // A neighbour declares war on us.
  function invadePlayer(world, game, x, risk, log) {
    const P = game.player;
    const X = world.nations[x];
    const K = PN.diploKit;
    const deltas = K.shift(world, game, () => {
      game.war[x] = { since: game.turn, score: 0, theyStarted: true };
      const pol = game.policy[x];
      pol.embassy = pol.tradePact = pol.exchange = false;
      pol.guarantee = null;
      pol.borders = 'closed';
      game.embargoedBy[x] = true;
      game.grudge[x] = 0;
    });
    for (const y of world.nations) if (y.id !== P && y.id !== x && !PN.areFriends(world, y.id, x)) K.bump(game, deltas, y.id, PN.INVASION.VICTIM_SYMPATHY);
    const key = Math.min(P, x) + '-' + Math.max(P, x);
    if (game.tension[key] !== undefined) game.tension[key] = 100;
    log('war', [P, x], X.name + ' Invades!', X.name + ' declares war on us and its divisions cross the border.' + casusBelli(world, game, x, P, risk) + ' Abroad, many take our side.');
  }

  // End a war between two other nations. winner: a nation id, or null for a peace with nothing settled.
  PN.endAiWar = function (world, game, key, winner, how, log) {
    const w = game.aiWars[key];
    if (!w) return;
    const loser = winner === null ? null : winner === w.a ? w.b : w.a;
    let amount = 0;
    if (winner !== null) {
      amount = Math.max(0, Math.round(game.treasury[loser] * PN.INVASION.REPARATIONS));
      game.treasury[loser] -= amount;
      game.treasury[winner] += amount;
    }
    delete game.aiWars[key];
    game.truce[key] = game.turn + PN.INVASION.TRUCE;
    if (game.tension[key] !== undefined) game.tension[key] = 60;
    for (const u of world.units) {
      if (u.nation !== w.a && u.nation !== w.b) continue;
      u.order = null;
      u.objective = null;
      if (u.branch === 'army' && u.pos !== null && u.pos !== undefined && world.owner[u.pos] === (u.nation === w.a ? w.b : w.a)) { u.pos = null; u.near = []; }
    }
    // What changed hands in the war: land each side holds of the other's at the end.
    let gained = 0;
    for (const e of game.borderLog) if (e.turn >= w.since && ((e.from === w.a && e.to === w.b) || (e.from === w.b && e.to === w.a))) gained += e.cells.filter((c) => world.owner[c] === e.to).length * (e.to === (winner === null ? w.a : winner) ? 1 : -1);
    const A = world.nations[w.a];
    const Bn = world.nations[w.b];
    if (winner === null) {
      log('war', [w.a, w.b], A.name + ' and ' + Bn.name + ' Make Peace', 'Exhausted after ' + (game.turn - w.since) + ' turns, ' + A.name + ' and ' + Bn.name + ' lay down their arms with nothing settled.' + (gained > 0 ? ' ' + A.name + ' keeps the ground it took.' : gained < 0 ? ' ' + Bn.name + ' keeps the ground it took.' : ''));
      return;
    }
    const W = world.nations[winner];
    const Lo = world.nations[loser];
    const back = PN.reclaimText(PN.reclaimLand(world, game, winner, loser));
    const opening = how === 'capitulation' ? Lo.capital.name + ' Falls: ' + Lo.name + ' Capitulates to ' + W.name : Lo.name + ' Sues for Peace with ' + W.name;
    log('war', [w.a, w.b], opening, (how === 'capitulation' ? 'With ' + W.name + "'s divisions at the gates of its undefended capital, " + Lo.name + ' gives up.' : 'Beaten in the field, ' + Lo.name + ' asks ' + W.name + ' for terms.') + ' It pays ' + amount + ' in reparations' + (gained > 0 ? ' and cedes the ground ' + W.name + ' holds' : '') + (back ? ', and hands back ' + back + ' it had taken from ' + W.name : '') + '.');
    PN.surrender(world, game, winner, loser); // its capital, and its government (see surrender.js)
  };

  // Each turn, after the fighting: a war between other nations may be decided or simply peter out.
  PN.aiWarOutcomes = function (world, game, rng, log) {
    const I = PN.INVASION;
    for (const key of Object.keys(game.aiWars || {})) {
      const w = game.aiWars[key];
      if (w.score >= I.WIN_AT) PN.endAiWar(world, game, key, w.a, 'surrender', log);
      else if (w.score <= -I.WIN_AT) PN.endAiWar(world, game, key, w.b, 'surrender', log);
      else if (game.turn - w.since >= I.WHITE_AFTER && rng() < I.WHITE_CHANCE) PN.endAiWar(world, game, key, null, 'white', log);
    }
  };

  // What a successful spy learns, as a paragraph for the newspaper.
  PN.spyReport = function (world, game, x) {
    const X = world.nations[x];
    const b = PN.budget(world, game, x);
    const units = world.units.filter((u) => u.nation === x);
    const count = (branch) => units.filter((u) => u.branch === branch).length;
    const near = PN.pressure(world, x, game.player).units;
    const settles = PN.opinionBaseline(world, game, x);
    const mood = settles > game.opinion[x] ? 'warming toward us' : settles < game.opinion[x] ? 'hardening against us' : 'unmoved';
    return 'Treasury ' + game.treasury[x] + ', ' + (b.net >= 0 ? '+' : '−') + Math.abs(b.net) + ' per turn. '
      + 'Forces: ' + count('army') + ' divisions, ' + count('naval') + ' fleets, ' + count('air') + ' wings'
      + (near ? ', ' + near + ' of them within reach of our border. ' : ', none near our border. ')
      + 'The government is ' + mood + '. '
      + (near || (PN.tension(game, game.player, x) || 0) >= 50 ? 'If pressed to de-escalate, our agents expect it to ' + (PN.wouldDeescalate(world, game, x) ? 'back down.' : 'refuse.') : '');
  };
})((globalThis.PN = globalThis.PN || {}));
