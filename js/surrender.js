// What a beaten nation gives up when it surrenders: its capital and the land
// around it go to the winner, its government moves to its next-largest city,
// and the winner decides what kind of government it has from now on. A
// computer-run winner installs one like its own; when the player wins, they
// choose (game.pendingRegime, answered through PN.imposeRegime). No DOM access.
//
//   game.capitalMoves   [{ turn, nation, x, y, cell, name }] capitals moved in play
//   game.pendingRegime  [{ nation, turn }] beaten nations awaiting the player's choice
(function (PN) {
  'use strict';

  PN.SURRENDER = {
    CEDE_RADIUS: 5, // land this close to the beaten nation's capital is handed over
    CEDE_MAX_SHARE: 0.4, // ...but never more than this share of what it has left
    REGIME_UNREST: 15, // unrest in a nation that has a government imposed on it
    // Demanding a surrender (the 'demandSurrender' action):
    DEMAND_LOST: 0.7, // weight of the share of its land it has lost
    DEMAND_ODDS: 0.25, // ...of how far our forces outweigh its own (full at 4 to 1)
    DEMAND_SCORE: 0.004, // ...per point of war score in our favour
    DEMAND_CAPITAL: 0.1, // ...if it has already lost its first capital
    DEMAND_MAX: 0.9,
    DEMAND_LOSING: -10, // at this war score or worse (they are winning) they won't hear of it
    DEMAND_COOLDOWN: 3, // turns before asking again after a refusal
    DEMAND_OPINION: -5, // a refusal sours them a little more
    TEMPER: { hawk: 0.7, moderate: 1, dove: 1.3 }, // their leader's temper
  };

  const dist = (world, a, b) => Math.hypot((a % world.W) - (b % world.W), ((a / world.W) | 0) - ((b / world.W) | 0));
  const govName = (g) => PN.GOVERNMENTS[g].name;
  const article = (word) => (/^[aeiou]/i.test(word) ? 'an ' : 'a ') + word;

  PN.initSurrender = function (game) {
    game.capitalMoves = game.capitalMoves || [];
    game.pendingRegime = game.pendingRegime || [];
  };

  // ---- Capitals that move in play ----
  // Remember each capital as generated, and put it back (new game, or before a load).
  PN.resetCapitals = function (world) {
    for (const n of world.nations) {
      if (!n.capital0) n.capital0 = Object.assign({}, n.capital);
      n.capital = Object.assign({}, n.capital0);
    }
  };

  // Reapply a loaded game's moved capitals (before the map is refreshed).
  PN.restoreCapitals = function (world, game) {
    for (const m of game.capitalMoves || []) world.nations[m.nation].capital = { x: m.x, y: m.y, cell: m.cell, name: m.name };
  };

  function moveCapital(world, game, x) {
    const X = world.nations[x];
    // The biggest city it still holds; failing that, the heart of what is left.
    const city = X.cities.filter((c) => c.cell !== X.capital.cell).sort((a, b) => (b.population || 0) - (a.population || 0))[0];
    let cap;
    if (city) cap = { x: city.cell % world.W, y: (city.cell / world.W) | 0, cell: city.cell, name: city.name };
    else {
      const rng = PN.makeRng(world.seed + '|capital|' + game.turn + '|' + x);
      const cell = Math.round(X.label.y) * world.W + Math.round(X.label.x);
      const home = world.owner[cell] === x ? cell : world.owner.findIndex((o, i) => o === x && world.land[i]);
      cap = { x: home % world.W, y: (home / world.W) | 0, cell: home, name: PN.makeNamer(rng).city() };
    }
    X.capital = cap;
    game.capitalMoves.push(Object.assign({ turn: game.turn, nation: x }, cap));
    return cap;
  }

  // Nation `loser` surrenders to nation `winner`. Call once the war itself is over.
  PN.surrender = function (world, game, winner, loser) {
    const S = PN.SURRENDER;
    PN.initSurrender(game);
    const P = game.player;
    const Wn = world.nations[winner];
    const L = world.nations[loser];
    if (PN.gone(world, loser)) return;
    const log = (headline, text) => game.log.push({ turn: game.turn, kind: 'war', nations: [winner, loser], headline, text });

    // The capital and the land around it.
    const oldCap = L.capital;
    const near = [];
    for (let i = 0; i < world.owner.length; i++) {
      if (world.land[i] && world.owner[i] === loser) {
        const d = dist(world, i, oldCap.cell);
        if (d <= S.CEDE_RADIUS) near.push({ i, d });
      }
    }
    near.sort((a, b) => a.d - b.d);
    const cells = near.slice(0, Math.floor(L.area * S.CEDE_MAX_SHARE)).map((c) => c.i);
    let capitalLost = false;
    if (cells.length && cells[0] === oldCap.cell) {
      PN.transferLand(world, game, loser, winner, cells, 'surrender');
      if (!PN.gone(world, loser) && (loser === P || L.cities.length)) { // with no city left it is annexed below
        const cap = moveCapital(world, game, loser);
        PN.refreshTerritory(world, game); // the old capital is just a city now; the new one is promoted
        capitalLost = true;
        const whose = loser === P ? 'Our' : L.name + "'s";
        log(oldCap.name + ' Handed to ' + (winner === P ? 'Us' : Wn.name),
          (loser === P ? 'Under the terms of our surrender we give up ' + oldCap.name + ' and ' + cells.length + ' cells around it to ' + Wn.name + '. '
            : 'Under the terms of its surrender, ' + L.name + ' gives up ' + oldCap.name + ' and ' + cells.length + ' cells around it to ' + (winner === P ? 'us' : Wn.name) + '. ')
          + whose + ' government withdraws to ' + cap.name + ', the new capital.');
      }
    }

    // A nation with no city left to govern from is finished: the rest of its land goes to the winner.
    if (loser !== P && !PN.gone(world, loser) && !L.cities.length) {
      annex(world, game, winner, loser, log);
      return;
    }

    // The new government.
    if (winner === P) {
      game.pendingRegime = game.pendingRegime.filter((p) => p.nation !== loser).concat({ nation: loser, turn: game.turn });
    } else if (L.government !== Wn.government) {
      imposeRegime(world, game, winner, loser, Wn.government, log);
    }
  };

  // Everything nation x still holds goes to the winner, and x is no more.
  function annex(world, game, winner, x, log) {
    const P = game.player;
    const X = world.nations[x];
    const Wn = world.nations[winner];
    // Its remaining forces lay down their arms; its bases are given up.
    for (const b of world.bases.slice()) if (b.nation === x) PN.removeBase(world, b.id);
    const disbanded = world.units.filter((u) => u.nation === x).length;
    world.units = world.units.filter((u) => u.nation !== x);
    for (const e of world.extractors || []) if (e.nation === x) e.nation = winner;
    if (game.stock) for (const r of PN.RESOURCE_IDS) { game.stock[winner][r] += game.stock[x][r]; game.stock[x][r] = 0; }
    game.treasury[winner] += Math.max(0, game.treasury[x]);
    game.treasury[x] = 0;
    const cells = [];
    for (let i = 0; i < world.owner.length; i++) if (world.land[i] && world.owner[i] === x) cells.push(i);
    PN.transferLand(world, game, x, winner, cells, 'surrender');
    // Every war, tie and dealing with it ends.
    delete game.war[x];
    for (const key of Object.keys(game.aiWars || {})) { const w = game.aiWars[key]; if (w.a === x || w.b === x) delete game.aiWars[key]; }
    for (const key of Object.keys(game.pacts || {})) if (key.split('-').map(Number).includes(x)) delete game.pacts[key];
    if (game.offers) delete game.offers[x];
    game.policy[x] = PN.newPolicy();
    game.embargoedBy[x] = false;
    game.grudge[x] = 0;
    for (const pol of game.policy) {
      pol.coalition = pol.coalition.filter((y) => y !== x);
      if (pol.guarantee === x) pol.guarantee = null;
    }
    if (game.covert) game.covert = game.covert.filter((op) => op.target !== x);
    if (game.contracts) game.contracts = game.contracts.filter((c) => c.to !== x);
    for (const t of [game.ultimatums, game.casusBelli]) if (t) for (const k of Object.keys(t)) if (+k === x || t[k].ally === x) delete t[k];
    game.pendingRegime = game.pendingRegime.filter((p) => p.nation !== x);
    log(X.name + ' Ceases to Exist',
      'With no city left to govern from, ' + X.name + ' gives up its last ' + cells.length + ' cells to ' + (winner === P ? 'us' : Wn.name) + '.'
      + (disbanded ? ' Its remaining ' + disbanded + (disbanded === 1 ? ' unit lays' : ' units lay') + ' down their arms.' : '') + ' The ' + X.fullName + ' is no more.');
  }

  // ---- Demanding surrender ----
  // How likely nation x is to give up when we demand it, and why.
  PN.surrenderCase = function (world, game, x) {
    const S = PN.SURRENDER;
    const P = game.player;
    const X = world.nations[x];
    const war = game.war[x];
    if (!war) return { chance: 0, factors: [], blocker: 'We are not at war' };
    if (war.score <= S.DEMAND_LOSING) return { chance: 0, factors: [], blocker: X.name + ' is winning this war' };
    if (!X.cities.length) return { chance: 1, factors: ['it has no city left'], blocker: null };
    if (!world.area0) { world.area0 = new Array(world.nations.length).fill(0); for (let i = 0; i < world.owner0.length; i++) if (world.land[i] && world.owner0[i] >= 0) world.area0[world.owner0[i]]++; }
    const start = world.area0[x] || X.area;
    const lost = Math.max(0, 1 - X.area / Math.max(1, start));
    const odds = PN.warPower(world, P) / Math.max(1, PN.warPower(world, x));
    const factors = [];
    let p = 0;
    if (lost > 0.05) { p += lost * S.DEMAND_LOST; factors.push('it has lost ' + Math.round(lost * 100) + '% of its land'); }
    if (odds > 1) { p += Math.min(1, (odds - 1) / 3) * S.DEMAND_ODDS; factors.push('our forces outweigh its own ' + (odds >= 10 ? 'many times over' : odds.toFixed(1) + ' to 1')); }
    if (war.score > 0) { p += war.score * S.DEMAND_SCORE; factors.push('war score ' + (war.score > 0 ? '+' : '') + war.score); }
    if (X.capital0 && X.capital.cell !== X.capital0.cell) { p += S.DEMAND_CAPITAL; factors.push('it has lost ' + X.capital0.name); }
    const leader = game.leaders && game.leaders[x];
    if (leader && S.TEMPER[leader.temper] !== 1) { p *= S.TEMPER[leader.temper]; factors.push('its leader is a ' + leader.temper); }
    return { chance: Math.max(0, Math.min(S.DEMAND_MAX, p)), factors, blocker: null };
  };

  const kit = PN.diploKit;
  kit.ACTIONS.demandSurrender = {
    check(c) {
      const k = PN.surrenderCase(c.world, c.game, c.X.id);
      return k.blocker || kit.cooling(c, 'surrender');
    },
    run(c) {
      const { world, game, X } = c;
      const S = PN.SURRENDER;
      const k = PN.surrenderCase(world, game, X.id);
      const rng = PN.makeRng(world.seed + '|surrender|' + game.turn + '|' + X.id);
      if (rng() >= k.chance) {
        game.cooldown['surrender:' + X.id] = game.turn + S.DEMAND_COOLDOWN;
        game.opinion[X.id] = Math.max(-100, game.opinion[X.id] + S.DEMAND_OPINION);
        return { kind: 'war', headline: X.name + ' Refuses to Surrender', text: X.name + ' rejects our demand and fights on. We can demand again on turn ' + (game.turn + S.DEMAND_COOLDOWN) + '.', deltas: [] };
      }
      const name = X.name;
      const cap = X.capital.name;
      game.war[X.id].score = Math.max(game.war[X.id].score, PN.WAR.VICTORY_AT);
      const terms = PN.peaceTerms(world, game, X.id);
      const deltas = kit.shift(world, game, () => PN.makePeace(world, game, X.id, terms));
      const back = PN.reclaimText(terms.reclaimed);
      const gone = PN.gone(world, X.id);
      return {
        kind: 'war', headline: name + ' Surrenders',
        text: 'Its cause lost' + (k.factors.length ? ' (' + k.factors.join(', ') + ')' : '') + ', ' + name + ' accepts our demand and surrenders. It pays ' + terms.amount + ' in reparations'
          + (back ? ', hands back ' + back + ' of our land' : '')
          + (gone ? ', and, with no city left to govern from, gives up all its remaining land: ' + name + ' is no more.' : ', and gives up ' + cap + '.'),
        deltas,
      };
    },
  };

  function imposeRegime(world, game, winner, loser, government, log) {
    const P = game.player;
    const L = world.nations[loser];
    const Wn = world.nations[winner];
    const old = L.government;
    PN.changeRegime(world, game, loser, government); // see covert.js
    game.unrest[loser] = Math.max(0, Math.min(100, game.unrest[loser] + PN.SURRENDER.REGIME_UNREST));
    const what = article(govName(government).toLowerCase());
    if (loser === P) log(Wn.name + ' Imposes ' + govName(government) + ' on Us', 'The victors dissolve our ' + govName(old).toLowerCase() + ' and install ' + what + ' in its place: we are now the ' + L.fullName + '. Many at home resent it.');
    else if (winner === P) log('We Install ' + article(govName(government)) + ' in ' + L.name, 'At our direction ' + L.name + "'s " + govName(old).toLowerCase() + ' gives way to ' + what + '. It is now the ' + L.fullName + '.');
    else log(Wn.name + ' Installs ' + article(govName(government)) + ' in ' + L.name, 'The victorious ' + Wn.name + ' replaces ' + L.name + "'s " + govName(old).toLowerCase() + ' with ' + what + ', the ' + L.fullName + '.');
  }

  // The player's choice for a nation that surrendered to them: a government
  // id, or null to leave the one it has.
  PN.imposeRegime = function (world, game, loser, government) {
    PN.initSurrender(game);
    game.pendingRegime = game.pendingRegime.filter((p) => p.nation !== loser);
    const L = world.nations[loser];
    if (PN.gone(world, loser) || !government || government === L.government || !PN.GOVERNMENTS[government]) return false;
    const P = game.player;
    imposeRegime(world, game, P, loser, government, (headline, text) => game.log.push({ turn: game.turn, kind: 'war', nations: [P, loser], headline, text }));
    return true;
  };
})((globalThis.PN = globalThis.PN || {}));
