// Leaders of the other nations, and how they change hands: regular elections
// in republics, congresses and councils in communes, confederations and
// merchant leagues, and the rarer death, abdication or coup where rulers are
// not elected. A new leader brings their own temper, shaped by the nation's
// history with us and with its neighbours. No DOM access.
//
// State on the game object:
//   game.leaders[x]    { name, first, title, temper, since, age, terms, origin, regard, reason, neighbours{y: tension} }
//   game.memory[x]     a slow average of nation x's opinion of us: its long memory
//   game.pairMemory{}  "a-b" -> a slow average of the tension between two neighbours
//   game.deeds[x]      our recent dealings with x: [{ turn, action, value }]
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const pairKey = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);

  PN.LEADERS = {
    // How each kind of government changes leaders.
    //   every/change: a scheduled election or congress every `every` turns, which the incumbent loses with this chance
    //   termLimit:    terms after which they must stand down
    //   chance:       otherwise, chance each turn of an unscheduled change (death, abdication, coup...)
    //   ages:         age on taking office; rulers for life age a year every 4 turns and grow likelier to die
    RULE: {
      republic: { every: 8, change: 0.45, termLimit: 2, chance: 0.01, ages: [42, 64], how: 'election' },
      commune: { every: 10, change: 0.35, chance: 0.01, ages: [45, 68], how: 'congress' },
      confederation: { every: 10, change: 0.45, chance: 0.012, ages: [40, 66], how: 'council' },
      oligarchy: { every: 12, change: 0.4, chance: 0.01, ages: [48, 70], how: 'houses' },
      technocracy: { chance: 0.03, ages: [44, 66], how: 'appointment' },
      junta: { chance: 0.03, ages: [45, 62], how: 'coup' },
      monarchy: { chance: 0.006, ages: [22, 55], how: 'succession', life: true },
      empire: { chance: 0.006, ages: [25, 55], how: 'succession', life: true },
      theocracy: { chance: 0.008, ages: [55, 75], how: 'conclave', life: true },
    },
    DEATH_AGE: 62, // rulers for life: each year past this adds to the chance of dying
    DEATH_PER_YEAR: 0.0025,
    UNREST_AT: 50, // above this unrest, any leader may be forced out...
    UNREST_CHANCE: 0.03, // ...with this extra chance each turn
    UNREST_LOSS: 0.4, // and elections go against the incumbent by this much at unrest 100
    // Temper: how a new leader treats old grievances and old friendships.
    TEMPER: {
      hawk: { label: 'hardliner' },
      moderate: { label: 'pragmatist' },
      dove: { label: 'conciliator' },
    },
    // Governments that tend to produce one temper or another (weights: hawk, moderate, dove).
    TEMPER_WEIGHTS: {
      junta: [5, 3, 1], empire: [4, 3, 1], monarchy: [2, 4, 2], theocracy: [3, 4, 2], republic: [2, 5, 3],
      commune: [3, 4, 2], confederation: [2, 4, 3], oligarchy: [1, 5, 2], technocracy: [1, 6, 2],
    },
    HISTORY_PULL: 0.6, // how far a bad (or good) history tilts the choice toward a hardliner (or a friend)
    REGARD_MAX: 30,
    TENSION_MAX: 15,
    FORGIVE: 0.5, // share of a war grudge a conciliator lets go of on taking office
    HARDEN: 1.3, // a hardliner nurses the grudge
    MEMORY_RATE: 0.08, // how fast the long memory follows the present
    SUCCESSOR_KEEPS: 0.6, // chance an heir shares the late ruler's temper
  };

  const L = PN.LEADERS;
  const FIRST = {
    m: ['Aldric', 'Bastian', 'Cassius', 'Dorian', 'Edric', 'Florian', 'Gareth', 'Hadrian', 'Ivo', 'Joran', 'Kasimir', 'Leopold', 'Matthias', 'Nikolai', 'Osric', 'Pavel', 'Rurik', 'Severin', 'Tobias', 'Ulrich', 'Viktor', 'Wendel', 'Anselm', 'Benedek'],
    f: ['Adela', 'Brigida', 'Celestine', 'Dagny', 'Elisabeth', 'Freya', 'Greta', 'Helena', 'Ilse', 'Jadwiga', 'Katarina', 'Liesel', 'Margit', 'Nadia', 'Ottilie', 'Petra', 'Rosamund', 'Sabine', 'Theda', 'Ursula', 'Vesna', 'Wilhelmina', 'Ysolde', 'Zofia'],
  };
  const SURNAME_START = ['Al', 'Bar', 'Bel', 'Cor', 'Dal', 'Dor', 'Fal', 'Gal', 'Hal', 'Kar', 'Kel', 'Lor', 'Mar', 'Mor', 'Nor', 'Os', 'Ral', 'Sar', 'Tor', 'Val', 'Ver', 'Vol', 'Zar', 'Brann', 'Drav', 'Krell', 'Styr', 'Wend'];
  const SURNAME_END = ['ani', 'ard', 'ek', 'enko', 'ev', 'ich', 'in', 'is', 'mann', 'ov', 'sky', 'stein', 'ston', 'vic', 'ow', 'esco', 'ard', 'ius', 'ander', 'ez'];
  const TITLES = {
    republic: ['President', 'President'], commune: ['Chairman', 'Chairwoman'], confederation: ['High Chief', 'High Chief'],
    oligarchy: ['Doge', 'Dogaressa'], technocracy: ['Director', 'Director'], junta: ['General', 'General'],
    monarchy: ['King', 'Queen'], empire: ['Emperor', 'Empress'], theocracy: ['High Priest', 'High Priestess'],
  };
  const ROMAN = ['', '', ' II', ' III', ' IV', ' V', ' VI', ' VII', ' VIII', ' IX', ' X'];

  // A new person to lead nation x.
  function person(world, game, x, rng, heirOf) {
    const gov = world.nations[x].government;
    const female = rng() < 0.5;
    const first = rng.pick(FIRST[female ? 'f' : 'm']);
    const R = L.RULE[gov];
    const title = TITLES[gov][female ? 1 : 0];
    let name;
    if (R.life && gov !== 'theocracy') {
      // Monarchs go by regnal names: the third Ysolde to reign here is Ysolde III.
      const reigned = (game.pastLeaders || []).filter((p) => p.nation === x && p.first === first && p.regnal).length + (game.leaders && game.leaders[x] && game.leaders[x].first === first ? 1 : 0);
      name = first + ROMAN[Math.min(ROMAN.length - 1, reigned + 1)];
    } else {
      name = first + ' ' + (heirOf ? heirOf.surname : rng.pick(SURNAME_START) + rng.pick(SURNAME_END));
    }
    const surname = name.split(' ').slice(1).join(' ');
    return { first, name, surname, title, female, regnal: !!(R.life && gov !== 'theocracy'), age: Math.round(rng.range(R.ages[0], R.ages[1])) };
  }

  const leaderName = (l) => l.title + ' ' + l.name;
  PN.leaderName = leaderName;

  // ---- History: what a nation remembers of us and of its neighbours ----
  const DEED_TEXT = {
    aid: 'our gifts of aid', relief: 'our relief convoys', mediate: 'our peacemaking', settle: 'our compensation', exchange: 'our cultural exchange',
    embassy: 'our embassy', nonAggression: 'our non-aggression treaty', tradePact: 'our trade agreement', alliance: 'our alliance',
    guarantee: 'our guarantee of their borders', cedeKin: 'the land we ceded them', returnLand: 'the land we returned', renounceClaim: 'our renounced claim',
    peace: 'the peace we made', deescalate: 'our stand-down', liftEmbargo: 'our lifted embargo',
    embargo: 'our embargo', callEmbargo: 'our campaign to isolate them', denounce: 'our denunciations', declareWar: 'our war on them', spy: 'our spying',
    exercises: 'our military exercises', closeEmbassy: 'our closed embassy', endAlliance: 'our broken alliance', endTradePact: 'our cancelled trade agreement',
    union: 'our offer of union', endNonAggression: 'our abandoned treaty', endGuarantee: 'our withdrawn guarantee', reviveClaim: 'our revived claim', demandReturn: 'our demands over the land they took', dropUltimatum: 'our ultimatum', tariff: 'our tariffs', borders: 'our border policy',
  };

  // Called by PN.diplo for every action we take (see diplomacy.js).
  PN.recordDeed = function (game, x, action, value) {
    if (!game.deeds || !value || Math.abs(value) < 2) return;
    const list = (game.deeds[x] = game.deeds[x] || []);
    list.push({ turn: game.turn, action, value: Math.round(value) });
    if (list.length > 12) list.splice(0, list.length - 12);
  };

  // How nation x's history with us reads: a score (negative = bitter) and the
  // memory that weighs most, in words.
  PN.historyWith = function (world, game, x) {
    const grudge = (game.grudge && game.grudge[x]) || 0;
    const memory = game.memory ? game.memory[x] : game.opinion[x];
    const deeds = (game.deeds && game.deeds[x]) || [];
    let balance = 0;
    for (const d of deeds) balance += d.value * Math.max(0.3, 1 - (game.turn - d.turn) / 40);
    const score = Math.round(clamp(memory * 0.6 + balance * 0.5 - grudge * 0.7, -100, 100));
    let worst = null;
    let best = null;
    for (const d of deeds) {
      if (d.value < 0 && (!worst || d.value < worst.value)) worst = d;
      if (d.value > 0 && (!best || d.value > best.value)) best = d;
    }
    const text = (d) => DEED_TEXT[d.action] || 'our dealings with them';
    const bitter = grudge >= 10 ? 'the war we fought' : worst ? text(worst) : memory < -15 ? 'years of cold relations' : null;
    const fond = best ? text(best) : memory > 15 ? 'years of good relations' : null;
    return { score, bitter, fond };
  };

  // ---- A new leader takes office ----
  function rollTemper(gov, history, rng, heir) {
    if (heir && rng() < L.SUCCESSOR_KEEPS) return heir.temper;
    const w = L.TEMPER_WEIGHTS[gov].slice();
    // Bitter memories favour hardliners and friendly ones conciliators.
    const pull = clamp(history / 50, -1, 1) * L.HISTORY_PULL;
    if (pull < 0) { w[0] *= 1 - pull * 3; w[2] *= 1 + pull; } else { w[2] *= 1 + pull * 3; w[0] *= 1 - pull; }
    const total = w[0] + w[1] + w[2];
    const r = rng() * total;
    return r < w[0] ? 'hawk' : r < w[0] + w[1] ? 'moderate' : 'dove';
  }

  // What the new leader thinks of us, given the history: { regard, reason }.
  function regardFor(temper, h, who) {
    const s = h.score;
    let regard = 0;
    let reason = '';
    if (temper === 'hawk') {
      if (s < 0) { regard = -(10 + -s * 0.35); reason = who + ', a hardliner, will not forget ' + (h.bitter || 'past wrongs'); } else { regard = -5; reason = who + ', a hardliner, trusts no foreign power'; }
    } else if (temper === 'dove') {
      if (s < 0) { regard = 6 + -s * 0.15; reason = who + ' wants a fresh start' + (h.bitter ? ' after ' + h.bitter : ''); } else { regard = 6 + s * 0.15; reason = who + ' values ' + (h.fond || 'friendship with us'); }
    } else {
      regard = s * 0.12;
      reason = regard > 0 ? who + ' builds on ' + (h.fond || 'good relations') : who + ' remembers ' + (h.bitter || 'our past dealings');
    }
    regard = Math.round(clamp(regard, -L.REGARD_MAX, L.REGARD_MAX));
    if (Math.abs(regard) < 2) regard = 0;
    return { regard, reason: regard ? reason : '' };
  }

  // How the new leader sets out toward each neighbour: extra tension (positive = worse).
  function neighbourStance(world, game, x, temper) {
    const out = {};
    for (const y of world.nations[x].neighbors) {
      if (y === game.player) continue; // our relations go through opinion instead
      const m = game.pairMemory[pairKey(x, y)];
      if (m === undefined) continue;
      let t = 0;
      if (temper === 'hawk') t = m >= 50 ? 6 + (m - 50) * 0.3 : 2;
      else if (temper === 'dove') t = -(4 + Math.max(0, m - 40) * 0.15);
      else t = (m - 45) * 0.1;
      t = Math.round(clamp(t, -L.TENSION_MAX, L.TENSION_MAX));
      if (t) out[y] = t;
    }
    return out;
  }

  // Install a leader in nation x. origin: 'founding' | 'election' | 'succession' | 'coup' | 'revolution' | ...
  // Returns { leader, before } where before is the opinion baseline before the change.
  function install(world, game, x, rng, origin, heir) {
    const X = world.nations[x];
    const old = game.leaders[x];
    const p = person(world, game, x, rng, heir && X.government !== 'republic' ? heir : null);
    const h = PN.historyWith(world, game, x);
    const temper = origin === 'founding' ? rollTemper(X.government, 0, rng, null) : rollTemper(X.government, h.score, rng, heir);
    const leader = Object.assign(p, { temper, since: game.turn, terms: 1, origin, nextVote: game.turn + (L.RULE[X.government].every || 0), regard: 0, reason: '', neighbours: {} });
    if (origin === 'founding') {
      // Leaders already in office when the game begins: elections fall due at staggered times.
      if (L.RULE[X.government].every) leader.nextVote = game.turn + 1 + rng.int(L.RULE[X.government].every);
    } else if (origin !== 'revolution') {
      Object.assign(leader, regardFor(temper, h, leaderName(leader)));
      leader.neighbours = neighbourStance(world, game, x, temper);
    } else {
      leader.neighbours = neighbourStance(world, game, x, temper); // a new regime's feelings toward us are its own (see covert.js)
    }
    if (old) {
      if (!game.pastLeaders) game.pastLeaders = [];
      game.pastLeaders.push({ nation: x, name: old.name, first: old.first, title: old.title, regnal: old.regnal, since: old.since, until: game.turn });
      if (game.pastLeaders.length > 80) game.pastLeaders.splice(0, game.pastLeaders.length - 80);
    }
    // The grudge of an old war: let go by a conciliator, nursed by a hardliner.
    if (game.grudge && game.grudge[x] > 0 && origin !== 'founding') {
      if (temper === 'dove') game.grudge[x] = Math.round(game.grudge[x] * (1 - L.FORGIVE));
      if (temper === 'hawk') game.grudge[x] = Math.round(game.grudge[x] * L.HARDEN);
    }
    game.leaders[x] = leader;
    return leader;
  }

  PN.initLeaders = function (world, game) {
    game.leaders = game.leaders || [];
    game.memory = game.memory || world.nations.map((n) => (game.opinion ? game.opinion[n.id] : 0));
    game.pairMemory = game.pairMemory || Object.assign({}, game.tension);
    game.deeds = game.deeds || world.nations.map(() => []);
    for (const n of world.nations) {
      if (n.id === game.player || game.leaders[n.id]) continue;
      install(world, game, n.id, PN.makeRng(world.seed + '|leader0|' + n.id), 'founding', null);
    }
  };

  // ---- Effects ----
  // An opinion factor for our relations with x (see diplomacy.js).
  PN.leaderFactors = function (world, game, x) {
    const l = game.leaders && game.leaders[x];
    return l && l.regard ? [{ label: l.reason || leaderName(l), value: l.regard }] : [];
  };

  // Extra tension between neighbours a and b from their leaders' tempers (see game.js).
  PN.leaderTension = function (game, a, b) {
    if (!game.leaders) return 0;
    const la = game.leaders[a];
    const lb = game.leaders[b];
    return ((la && la.neighbours[b]) || 0) + ((lb && lb.neighbours[a]) || 0);
  };

  // When the next scheduled vote (if any) falls due.
  PN.nextVote = function (world, game, x) {
    const l = game.leaders && game.leaders[x];
    const R = L.RULE[world.nations[x].government];
    return l && R.every ? Math.max(0, l.nextVote - game.turn) : null;
  };

  const ageNow = (game, l) => l.age + Math.floor((game.turn - l.since) / 4);

  // ---- Each turn ----
  PN.leaderTurn = function (world, game, rng, log) {
    const P = game.player;
    // The long memory follows the present, slowly.
    for (const n of world.nations) if (n.id !== P) game.memory[n.id] += (game.opinion[n.id] - game.memory[n.id]) * L.MEMORY_RATE;
    for (const key in game.tension) game.pairMemory[key] = game.pairMemory[key] === undefined ? game.tension[key] : game.pairMemory[key] + (game.tension[key] - game.pairMemory[key]) * L.MEMORY_RATE;

    for (const X of world.nations) {
      const x = X.id;
      if (x === P || PN.gone(world, x)) continue; // joined another nation (see union.js)
      const l = game.leaders[x];
      if (!l) { install(world, game, x, rng, 'founding', null); continue; }
      const gov = X.government;
      const R = L.RULE[gov];
      const unrest = game.unrest[x];
      let event = null; // { kind, text } what happens this turn

      if (R.every && game.turn >= l.nextVote) {
        // A scheduled vote: an election, party congress or council.
        const limit = R.termLimit && l.terms >= R.termLimit;
        const lose = limit || rng() < R.change + (unrest / 100) * L.UNREST_LOSS;
        if (lose) event = { kind: R.how, limit };
        else {
          l.terms++;
          l.nextVote = game.turn + R.every;
          if (gov === 'republic') log('leader', [x], X.name + ' Re-elects ' + leaderName(l), X.name + ' returns ' + leaderName(l) + ' for a ' + (l.terms === 2 ? 'second' : l.terms === 3 ? 'third' : 'further') + ' term. Little changes in its dealings with the world.');
        }
      } else {
        // Unscheduled: death or abdication for rulers for life, a coup or resignation elsewhere.
        let natural = R.chance;
        if (R.life) natural += Math.max(0, ageNow(game, l) - L.DEATH_AGE) * L.DEATH_PER_YEAR;
        const forced = unrest >= L.UNREST_AT ? L.UNREST_CHANCE * (unrest / 100) : 0;
        const r = rng();
        if (r < natural) event = { kind: R.how === 'election' || R.how === 'congress' || R.how === 'council' || R.how === 'houses' ? 'resigns' : R.how };
        else if (r < natural + forced) event = { kind: 'ousted' };
      }
      if (!event) continue;

      const before = PN.opinionBaseline(world, game, x);
      const heir = event.kind === 'succession' ? l : null;
      const old = Object.assign({}, l);
      const nl = install(world, game, x, rng, event.kind, heir);
      // Part of the change in feeling toward us is felt at once; the rest follows over the coming turns.
      const after = PN.opinionBaseline(world, game, x);
      const d = after - before;
      if (d) game.opinion[x] = clamp(Math.round(game.opinion[x] + d * PN.DIPLOMACY.IMMEDIATE), -100, 100);
      log('leader', [x], headline(X, old, nl, event), story(world, game, X, old, nl, event, d));
    }
  };

  // A revolution (see covert.js) puts its own leader in.
  PN.revolutionLeader = function (world, game, x) {
    if (!game.leaders || x === game.player) return null;
    return install(world, game, x, PN.makeRng(world.seed + '|leader-rev|' + game.turn + '|' + x), 'revolution', null);
  };

  function headline(X, old, nl, e) {
    const was = old.title + ' ' + old.name;
    switch (e.kind) {
      case 'election': return leaderName(nl) + ' Wins ' + X.name + ' Election';
      case 'congress': return X.name + "'s Party Congress Elevates " + nl.name;
      case 'council': return X.name + ' Clans Choose ' + nl.name + ' as High Chief';
      case 'houses': return X.name + "'s Trading Houses Name " + nl.name + ' ' + nl.title;
      case 'succession': return was + ' of ' + X.name + ' Dies; ' + nl.title + ' ' + nl.name + ' Takes the Throne';
      case 'conclave': return was + ' Dies; ' + X.name + ' Anoints ' + nl.title + ' ' + nl.name;
      case 'coup': return 'Coup in ' + X.name + ': ' + nl.title + ' ' + nl.name + ' Seizes Power';
      case 'appointment': return X.name + ' Appoints ' + nl.name + ' as ' + nl.title;
      case 'ousted': return was + ' Ousted Amid Unrest in ' + X.name;
      default: return was + ' Steps Down in ' + X.name;
    }
  }

  function story(world, game, X, old, nl, e, d) {
    const was = old.title + ' ' + old.name;
    const opening = {
      election: e.limit ? 'With ' + was + ' barred from another term, voters in ' + X.name + ' elect ' + leaderName(nl) + '.' : 'Voters in ' + X.name + ' turn out ' + was + ' and elect ' + leaderName(nl) + '.',
      congress: 'The party congress replaces ' + was + ' with ' + leaderName(nl) + '.',
      council: 'The council of clans sets ' + was + ' aside and chooses ' + nl.name + '.',
      houses: 'The great trading houses withdraw their support from ' + was + ' and name ' + nl.name + ' in their place.',
      succession: was + ' dies after ' + Math.max(1, game.turn - old.since) + ' turns on the throne, and ' + leaderName(nl) + ' is crowned.',
      conclave: was + ' dies, and the clergy elevate ' + leaderName(nl) + '.',
      coup: 'Officers loyal to ' + nl.name + ' surround the ministries and depose ' + was + '.',
      appointment: was + ' is retired, and the directorate appoints ' + leaderName(nl) + '.',
      ousted: 'Unrest drives ' + was + ' from office; ' + leaderName(nl) + ' takes charge.',
      resigns: was + ' resigns, and ' + leaderName(nl) + ' takes over.',
    }[e.kind] || leaderName(nl) + ' takes office.';
    const temper = ' ' + nl.name + ' is known as a ' + L.TEMPER[nl.temper].label + '.';
    // What the new leader thinks of us, then the net change from the old one.
    let us = nl.reason ? ' ' + nl.reason + '.' : '';
    if (!d) us += ' Little should change in their dealings with us.';
    else if (nl.regard && Math.sign(d) !== Math.sign(nl.regard)) us += ' Still, after ' + was + ', relations with us should ' + (d > 0 ? 'warm' : 'cool') + ' a little (' + (d > 0 ? '+' : '−') + Math.abs(d) + ').';
    else us += ' Relations with us ' + (d > 0 ? 'should warm' : 'are likely to cool') + ' (' + (d > 0 ? '+' : '−') + Math.abs(d) + ').';
    const ys = Object.keys(nl.neighbours).map(Number);
    const hard = ys.filter((y) => nl.neighbours[y] > 0).map((y) => world.nations[y].name);
    const soft = ys.filter((y) => nl.neighbours[y] < 0).map((y) => world.nations[y].name);
    const nb = (hard.length ? ' Expect a harder line toward ' + hard.join(', ') + '.' : '') + (soft.length ? ' Neighbours ' + soft.join(', ') + ' may find ' + X.name + ' easier to live with.' : '');
    return opening + temper + us + nb;
  }
})((globalThis.PN = globalThis.PN || {}));
