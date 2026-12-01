// Natural disasters: earthquakes, volcanic eruptions, tsunamis, hurricanes,
// tornadoes, floods and wildfires. Each strikes where the land invites it:
// quakes along fault lines and young mountains, eruptions at the volcanoes,
// tsunamis on coasts facing undersea faults, hurricanes off the warm southern
// seas, tornadoes on the flat inland plains, floods along the big rivers, and
// wildfires in dry forest. No DOM access.
//
// The hazard maps are laid down with the world (from their own seed, so they
// never change the rest of the map):
//   world.volcanoes[]        { id, cell, x, y, name, activity }
//   world.hazard[type]       { risk: Float32Array 0..1 per cell (for the map),
//                              cells, cum, total: where events start (weighted) }
//   city.population0         population as generated
// State on the game object:
//   game.disasters[]   { id, turn, type, mag, cell, x, y, name, scale, cells[], hits[] }
//                      hit: { nation, lost, damage, unrest, distress, works, units, bridges, burned, cities[], relieved, aided }
//   game.popLoss[k]    people lost (dead or fled) from world.cities[k], slowly returning
//   game.rebuild[n]    reconstruction still to pay for, paid off through the budget
//   game.recovery[n]   turns of faster recovery left after a relief effort
(function (PN) {
  'use strict';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // rate: chance each turn that one strikes somewhere on the continent.
  // lethal: share of a city's people lost at the heart of a moderate one.
  // damage: turns of the nation's taxes it costs to rebuild (moderate, fully exposed).
  // knock: chance an extractor in its path is knocked out. bridges: chance a bridge is lost.
  PN.DISASTERS = {
    earthquake: { name: 'Earthquake', plural: 'Earthquakes', color: '#8d5524', code: 'Q', rate: 0.1, lethal: 0.05, damage: 0.8, knock: 0.9, bridges: 0.25, why: 'along fault lines and in young mountains' },
    volcano: { name: 'Volcanic eruption', plural: 'Volcanic eruptions', color: '#d7301f', code: 'V', rate: 0.05, lethal: 0.09, damage: 0.6, knock: 1, bridges: 0.15, why: 'around active volcanoes' },
    tsunami: { name: 'Tsunami', plural: 'Tsunamis', color: '#2b5c9e', code: 'Ts', rate: 0.04, lethal: 0.08, damage: 0.8, knock: 1, bridges: 0.3, why: 'on low coasts facing undersea faults' },
    hurricane: { name: 'Hurricane', plural: 'Hurricanes', color: '#7a4fc4', code: 'H', rate: 0.1, lethal: 0.025, damage: 0.7, knock: 0.7, bridges: 0.1, why: 'on coasts of the warm southern seas' },
    tornado: { name: 'Tornado', plural: 'Tornadoes', color: '#5f6b7a', code: 'T', rate: 0.12, lethal: 0.03, damage: 0.35, knock: 0.8, bridges: 0, why: 'on the flat inland plains' },
    flood: { name: 'Flood', plural: 'Floods', color: '#2fa3c7', code: 'F', rate: 0.18, lethal: 0.015, damage: 0.45, knock: 0.6, bridges: 0.35, why: 'along big rivers and their floodplains' },
    wildfire: { name: 'Wildfire', plural: 'Wildfires', color: '#e8891c', code: 'W', rate: 0.16, lethal: 0.008, damage: 0.3, knock: 1, bridges: 0, why: 'in dry forest, worst in the warm south' },
  };
  PN.DISASTER_IDS = Object.keys(PN.DISASTERS);

  PN.DISASTER = {
    MAG_CHANCE: [0.6, 0.3, 0.1], // moderate, severe, catastrophic
    MAG_LABEL: ['Moderate', 'Severe', 'Catastrophic'],
    MAG_FACTOR: [1, 2, 3.5],
    MAX_CITY_LOSS: 0.35, // no city loses more than this share of its people at once
    RECOVER: 0.06, // share of the lost population that returns each turn...
    RECOVER_RELIEVED: 0.15, // ...while a relief effort is under way
    RECOVERY_TURNS: 6, // how long a relief effort speeds recovery
    UNREST: [4, 9, 18], // unrest at once, scaled by how hard the nation was hit...
    DISTRESS_FADE: 0.8, // ...and the same again pressing on unrest, fading each turn
    REBUILD_SHARE: 0.15, // share of the reconstruction bill paid each turn
    REBUILD_MIN: 3,
    REPAIR_TURNS: [1, 2, 4], // turns an extractor is out of action
    UNIT_HIT: [10, 22, 40], // strength lost by units caught in it
    TRAINING_DELAY: [1, 2, 3],
    MARKET_SHOCK: 0.05, // the world price of a resource rises this much per extractor knocked out
    RELIEF_COST: [15, 30, 60], // our own relief effort
    RELIEF_WINDOW: 4, // turns after a disaster in which relief can still be sent
    AID_BONUS: 2, // relief we send a stricken nation counts this many times over
    AID_OPINION: 20, // nations at least this fond of us may send aid when we are struck...
    AID_CHANCE: 0.5,
    AID_AMOUNT: [8, 15, 25],
    AI_RELIEF_CHANCE: 0.6, // computer-run nations fund their own relief this often, if they can afford it
    KEEP: 40, // disasters remembered
    SHOW_TURNS: 10, // a disaster's footprint stays on the map this long
  };

  const NB4 = (W, i) => [i - 1, i + 1, i - W, i + W];
  const STORM_NAMES = ['Abel', 'Bryony', 'Cosmo', 'Delphine', 'Ewan', 'Fenna', 'Gideon', 'Hester', 'Ivo', 'Juno', 'Kester', 'Lorna', 'Magnus', 'Nerys', 'Orrin', 'Petra', 'Quentin', 'Rowena', 'Silas', 'Tamsin', 'Ulric', 'Vesna', 'Wystan', 'Yara', 'Zeke'];

  // ---- Laying down the hazards ----
  PN.placeHazards = function (world) {
    const { W, H, land, height, ocean, river, flux, coastDist, noise } = world;
    const N = W * H;
    const rng = PN.makeRng(world.seed + '|hazards');
    for (const c of world.cities) c.population0 = c.population;

    // How far each land cell is from the sea (1 = on the shore).
    const inland = new Uint8Array(N);
    const queue = new Int32Array(N);
    let head = 0;
    let tail = 0;
    for (let i = 0; i < N; i++) {
      if (land[i] && NB4(W, i).some((nb) => nb >= 0 && nb < N && !land[nb])) { inland[i] = 1; queue[tail++] = i; }
    }
    while (head < tail) {
      const i = queue[head++];
      for (const nb of NB4(W, i)) if (nb >= 0 && nb < N && land[nb] && !inland[nb]) { inland[nb] = Math.min(255, inland[i] + 1); queue[tail++] = nb; }
    }
    world.inland = inland;

    // Fault lines: thin lines in a noise field, only in some parts of the
    // continent. Young mountains are restless too.
    const ox = rng.range(0, 1000);
    const oy = rng.range(0, 1000);
    const fault = new Float32Array(N);
    const seismic = new Float32Array(N);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const line = Math.max(0, 1 - Math.abs(noise.fbm(x / 65 + ox, y / 65 + oy, 3) - 0.5) / 0.03);
        const zone = smooth(0.42, 0.58, noise.fbm(x / 110 + ox + 50, y / 110 + oy + 50, 2));
        fault[i] = line * zone;
        seismic[i] = land[i] ? Math.max(fault[i], 0.6 * smooth(0.55, 0.9, height[i])) : fault[i];
      }
    }

    // Volcanoes: high, restless ground, well apart.
    const candidates = [];
    let landCells = 0;
    for (let i = 0; i < N; i++) {
      if (!land[i]) continue;
      landCells++;
      if (height[i] > 0.5 && seismic[i] > 0.3) candidates.push({ i, score: seismic[i] * height[i] + rng.range(0, 0.4) });
    }
    candidates.sort((a, b) => b.score - a.score);
    const wanted = Math.round((landCells / 5000) * rng.range(0.6, 1.5));
    const namer = PN.makeNamer(rng);
    const volcanoes = [];
    for (const c of candidates) {
      if (volcanoes.length >= wanted) break;
      const x = c.i % W;
      const y = (c.i / W) | 0;
      if (volcanoes.some((v) => (v.x - x) * (v.x - x) + (v.y - y) * (v.y - y) < 18 * 18)) continue;
      volcanoes.push({ id: volcanoes.length, cell: c.i, x, y, name: 'Mount ' + namer.city(), activity: rng.range(0.3, 1) });
    }
    world.volcanoes = volcanoes;

    const moist = (i) => PN.moistureAt(world, i);
    const lat = (i) => ((i / W) | 0) / (H - 1); // 0 in the north, 1 in the south
    const warm = (i) => smooth(0.35, 0.95, lat(i));
    const make = () => ({ risk: new Float32Array(N), src: new Float32Array(N) });
    const hz = {};
    for (const t of PN.DISASTER_IDS) hz[t] = make();

    let maxFlux = 1;
    for (let i = 0; i < N; i++) if (river[i] && flux[i] > maxFlux) maxFlux = flux[i];

    for (let i = 0; i < N; i++) {
      if (!land[i]) {
        // Tsunamis start at undersea faults in the open sea, not far offshore.
        if (ocean[i] && coastDist[i] >= 2 && coastDist[i] <= 14) hz.tsunami.src[i] = fault[i];
        continue;
      }
      const h = height[i];
      const m = moist(i);
      hz.earthquake.src[i] = hz.earthquake.risk[i] = seismic[i];
      // Hurricanes make landfall on the open coast, more often the further south.
      const openCoast = NB4(W, i).some((nb) => ocean[nb]);
      if (openCoast) hz.hurricane.src[i] = warm(i);
      if (inland[i] <= 10) hz.hurricane.risk[i] = warm(i) * (1 - (inland[i] - 1) / 11) * (h < 0.6 ? 1 : 0.4);
      // Tornadoes: flat, open plains far from the sea, in the middle latitudes.
      const band = Math.exp(-Math.pow((lat(i) - 0.55) / 0.22, 2));
      hz.tornado.src[i] = hz.tornado.risk[i] = (h < 0.3 ? 1 - h / 0.6 : 0) * smooth(4, 16, inland[i]) * band * smooth(0.3, 0.42, m) * (1 - smooth(0.62, 0.75, m));
      // Wildfires: forest, the drier and warmer the worse; forests worked for timber too.
      const forest = smooth(0.42, 0.5, m) * (h < 0.7 ? 1 : 0);
      const dry = 0.35 + clamp((0.75 - m) / 0.3, 0, 1);
      const timber = world.depositAt[i] >= 0 && world.deposits[world.depositAt[i]].type === 'timber' ? 1.5 : 1;
      hz.wildfire.src[i] = hz.wildfire.risk[i] = forest * dry * (0.5 + lat(i)) * timber;
      // Floods: big rivers on low ground, and the floodplain beside them.
      if (river[i]) {
        const f = (Math.log(flux[i]) / Math.log(maxFlux)) * Math.pow(1 - h, 2);
        hz.flood.src[i] = f;
        const x = i % W;
        const y = (i / W) | 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const j = (y + dy) * W + x + dx;
            if (j < 0 || j >= N || !land[j] || height[j] > 0.4) continue;
            const v = f * (Math.max(Math.abs(dx), Math.abs(dy)) <= 1 ? 1 : 0.6);
            if (v > hz.flood.risk[j]) hz.flood.risk[j] = v;
          }
        }
      }
    }

    // Volcanoes threaten the land around them.
    for (const v of volcanoes) {
      hz.volcano.src[v.cell] = v.activity;
      const R = 10;
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          const d = Math.sqrt(dx * dx + dy * dy);
          const x = v.x + dx;
          const y = v.y + dy;
          if (d > R || x < 0 || y < 0 || x >= W || y >= H || !land[y * W + x]) continue;
          const j = y * W + x;
          hz.volcano.risk[j] = Math.max(hz.volcano.risk[j], v.activity * (1 - d / (R + 1)));
        }
      }
    }

    // Tsunami risk on land: low shores within reach of an undersea fault.
    const B = 8;
    const bw = Math.ceil(W / B);
    const bh = Math.ceil(H / B);
    const block = new Float32Array(bw * bh);
    for (let i = 0; i < N; i++) {
      const s = hz.tsunami.src[i];
      if (s) { const k = (((i / W) | 0) / B | 0) * bw + ((i % W) / B | 0); if (s > block[k]) block[k] = s; }
    }
    for (let i = 0; i < N; i++) {
      if (!land[i] || inland[i] > 4 || height[i] > 0.35) continue;
      const bx = (i % W) / B | 0;
      const by = ((i / W) | 0) / B | 0;
      let near = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const x = bx + dx;
        const y = by + dy;
        if (x >= 0 && y >= 0 && x < bw && y < bh) near = Math.max(near, block[y * bw + x]);
      }
      hz.tsunami.risk[i] = near * (1 - (inland[i] - 1) / 4);
    }

    // Sampling tables for where each kind starts, and the risk maps scaled 0..1 for display.
    world.hazard = {};
    for (const t of PN.DISASTER_IDS) {
      const { src, risk } = hz[t];
      const cells = [];
      const cum = [];
      let total = 0;
      for (let i = 0; i < N; i++) if (src[i] > 0.02) { total += src[i]; cells.push(i); cum.push(total); }
      const positive = [];
      for (let i = 0; i < N; i++) if (land[i] && risk[i] > 0.02) positive.push(risk[i]);
      positive.sort((a, b) => a - b);
      const top = positive.length ? positive[Math.floor(positive.length * 0.95)] : 1;
      for (let i = 0; i < N; i++) risk[i] = land[i] ? Math.min(1, risk[i] / top) : 0;
      world.hazard[t] = { risk, cells: Int32Array.from(cells), cum: Float64Array.from(cum), total };
    }
    world.hazardCache = null;
  };

  // ---- Who is at risk of what ----
  // For one nation: for each kind of disaster, roughly how many turns pass between
  // strikes. Only kinds that strike at least once in a few hundred turns are listed.
  PN.hazardProfile = function (world, nation) {
    const version = world.territoryVersion || 0;
    if (!world.hazardCache || world.hazardCache.version !== version) {
      const sums = {};
      for (const t of PN.DISASTER_IDS) {
        const risk = world.hazard[t].risk;
        const per = world.nations.map(() => 0);
        let all = 0;
        for (let i = 0; i < risk.length; i++) {
          if (!risk[i]) continue;
          all += risk[i];
          per[world.owner[i]] += risk[i];
        }
        sums[t] = per.map((v) => (all ? v / all : 0));
      }
      world.hazardCache = { version, sums };
    }
    const out = [];
    for (const t of PN.DISASTER_IDS) {
      const perHundred = PN.DISASTERS[t].rate * 100 * world.hazardCache.sums[t][nation] * (world.hazard[t].total ? 1 : 0);
      if (perHundred < 0.4) continue;
      out.push({ type: t, every: Math.max(2, Math.round(100 / perHundred)), level: perHundred >= 5 ? 'high' : perHundred >= 2 ? 'moderate' : 'low' });
    }
    return out.sort((a, b) => a.every - b.every);
  };

  // The worst hazards on one cell, strongest first (for the map tooltip).
  PN.hazardsAt = function (world, cell) {
    const out = [];
    for (const t of PN.DISASTER_IDS) {
      const r = world.hazard[t].risk[cell];
      if (r >= 0.15) out.push({ type: t, level: r >= 0.6 ? 'high' : r >= 0.3 ? 'moderate' : 'low', risk: r });
    }
    return out.sort((a, b) => b.risk - a.risk);
  };

  // ---- Game state ----
  PN.resetDisasters = function (world) {
    for (const c of world.cities) {
      if (c.population0 === undefined) c.population0 = c.population;
      else c.population = c.population0;
    }
  };

  PN.initDisasters = function (world, game) {
    game.disasters = game.disasters || [];
    game.nextDisasterId = game.nextDisasterId || 1;
    game.popLoss = game.popLoss && game.popLoss.length === world.cities.length ? game.popLoss : world.cities.map(() => 0);
    game.rebuild = game.rebuild || world.nations.map(() => 0);
    game.recovery = game.recovery || world.nations.map(() => 0);
    game.stormCount = game.stormCount || 0;
    world.cities.forEach((c, k) => { c.population = c.population0 - game.popLoss[k]; });
  };

  // What a nation pays toward rebuilding this turn (nothing while it is broke).
  PN.rebuildCost = function (game, id) {
    const owed = game.rebuild ? game.rebuild[id] : 0;
    if (!owed || game.treasury[id] <= 0) return 0;
    return Math.min(owed, Math.max(PN.DISASTER.REBUILD_MIN, Math.ceil(owed * PN.DISASTER.REBUILD_SHARE)));
  };
  PN.paidRebuild = function (game, id, amount) {
    if (amount && game.rebuild) game.rebuild[id] = Math.max(0, game.rebuild[id] - amount);
  };

  // Lingering distress from recent disasters, added to where unrest is heading.
  PN.disasterUnrest = function (game, id) {
    let t = 0;
    for (const d of game.disasters || []) for (const h of d.hits) if (h.nation === id) t += h.distress;
    return Math.round(t);
  };

  const recent = (game, d) => game.turn - d.turn <= PN.DISASTER.RELIEF_WINDOW;
  const hitOf = (d, nation) => d.hits.find((h) => h.nation === nation);

  // Disasters that struck a nation recently enough to still need relief.
  PN.reliefNeeded = function (game, nation) {
    return (game.disasters || []).filter((d) => recent(game, d) && hitOf(d, nation) && !hitOf(d, nation).relieved);
  };
  PN.reliefCost = (d) => PN.DISASTER.RELIEF_COST[d.mag];

  PN.canRelieve = function (world, game, id) {
    const d = (game.disasters || []).find((x) => x.id === id);
    const h = d && hitOf(d, game.player);
    if (!h) return { ok: false, reason: 'We were not struck' };
    if (h.relieved) return { ok: false, reason: 'Relief is already under way' };
    if (!recent(game, d)) return { ok: false, reason: 'Too late: the moment has passed' };
    const cost = PN.reliefCost(d);
    if (game.treasury[game.player] < cost) return { ok: false, reason: 'Costs ' + cost + ' — the treasury holds ' + game.treasury[game.player] };
    return { ok: true, cost };
  };

  function relieve(game, h) {
    if (h.relieved) return;
    h.relieved = true;
    game.unrest[h.nation] = clamp(game.unrest[h.nation] - Math.round(h.unrest / 2), 0, 100);
    h.distress = 0;
    game.recovery[h.nation] = Math.max(game.recovery[h.nation], PN.DISASTER.RECOVERY_TURNS);
  }

  // Our own relief effort after a disaster at home.
  PN.relieve = function (world, game, id) {
    const v = PN.canRelieve(world, game, id);
    if (!v.ok) return false;
    const d = game.disasters.find((x) => x.id === id);
    game.treasury[game.player] -= v.cost;
    relieve(game, hitOf(d, game.player));
    game.log.push({ turn: game.turn, kind: 'disaster', nations: [game.player], headline: 'Relief Effort Launched After ' + d.title, text: 'We spend ' + v.cost + ' on shelter, food and clearing the wreckage after ' + d.ref + '. Tempers cool, and those who fled begin to come home.' });
    return true;
  };

  // Relief we send another nation counts for more after a disaster (see peacemaking.js).
  PN.disasterAidBonus = function (game, x) {
    return (game.disasters || []).some((d) => recent(game, d) && hitOf(d, x) && !hitOf(d, x).aided) ? PN.DISASTER.AID_BONUS : 1;
  };
  // Our aid arrives: it does the work of their relief effort if they haven't
  // mounted one. Returns the disaster it answers, or null.
  PN.disasterAid = function (game, x) {
    const d = (game.disasters || []).slice().reverse().find((r) => recent(game, r) && hitOf(r, x) && !hitOf(r, x).aided);
    if (!d) return null;
    const h = hitOf(d, x);
    h.aided = true;
    relieve(game, h);
    return d;
  };

  // ---- Where it strikes ----
  function sample(h, r) {
    const target = r * h.total;
    let lo = 0;
    let hi = h.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (h.cum[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return h.cells[lo];
  }

  // The cells a disaster reaches, each with how hard it is hit (0..1).
  // Water cells are included where ships and naval bases would suffer.
  function footprint(world, rng, type, cell, mag) {
    const { W, H, land, height, river, inland, coastDist } = world;
    const N = W * H;
    const fp = new Map();
    const cx = cell % W;
    const cy = (cell / W) | 0;
    const disc = (R, test) => {
      for (let dy = -Math.ceil(R); dy <= R; dy++) {
        for (let dx = -Math.ceil(R); dx <= R; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= W || y >= H) continue;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d > R) continue;
          const i = y * W + x;
          const s = test(i, d / R);
          if (s > 0.05) fp.set(i, Math.min(1, s));
        }
      }
    };
    if (type === 'earthquake') {
      disc([5, 8, 12][mag], (i, f) => (land[i] ? 1 - 0.85 * f : 0));
    } else if (type === 'volcano') {
      disc([3, 6, 10][mag], (i, f) => (land[i] ? 1 - 0.8 * f : 0));
    } else if (type === 'tsunami') {
      const reach = [2, 3, 5][mag];
      disc([10, 16, 24][mag], (i, f) => (land[i] ? (inland[i] <= reach ? (1 - 0.7 * f) * (1 - (inland[i] - 1) / (reach + 1)) : 0) : coastDist[i] <= 2 ? 1 - f : 0));
    } else if (type === 'hurricane') {
      const reach = [6, 10, 15][mag];
      disc([8, 12, 17][mag], (i, f) => (land[i] ? (inland[i] <= reach ? (1 - 0.7 * f) * (1 - (inland[i] - 1) / (reach + 2)) : 0) : coastDist[i] <= 3 ? 1 - f : 0));
    } else if (type === 'tornado') {
      // A track, usually running south-west to north-east.
      const len = [6, 12, 20][mag];
      const width = mag === 2 ? 1.4 : 0.9;
      const a = -Math.PI / 4 + rng.range(-0.6, 0.6);
      const ex = Math.cos(a);
      const ey = Math.sin(a);
      for (let k = 0; k <= len; k += 0.5) {
        const px = cx + ex * k;
        const py = cy + ey * k;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const x = Math.round(px) + dx;
          const y = Math.round(py) + dy;
          if (x < 0 || y < 0 || x >= W || y >= H) continue;
          const i = y * W + x;
          if (land[i] && Math.hypot(x - px, y - py) <= width) fp.set(i, 1);
        }
      }
    } else if (type === 'flood') {
      // Up and down the river from where it bursts its banks, then out over the low ground.
      const len = [10, 20, 35][mag];
      const plain = [1, 2, 3][mag];
      const dist = new Map([[cell, 0]]);
      const q = [cell];
      while (q.length) {
        const i = q.shift();
        const d = dist.get(i);
        if (d >= len) continue;
        const x = i % W;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy * W + dx;
          if ((!dx && !dy) || j < 0 || j >= N || Math.abs((j % W) - x) > 1 || !river[j] || dist.has(j)) continue;
          dist.set(j, d + 1);
          q.push(j);
        }
      }
      for (const [i, d] of dist) {
        const s = 1 - 0.5 * (d / len);
        const x = i % W;
        const y = (i / W) | 0;
        for (let dy = -plain; dy <= plain; dy++) for (let dx = -plain; dx <= plain; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          const j = yy * W + xx;
          if (!land[j] || (j !== i && height[j] > 0.35 + 0.05 * mag)) continue;
          const v = s * (j === i ? 1 : 0.75 - 0.15 * Math.max(Math.abs(dx), Math.abs(dy)));
          if (v > (fp.get(j) || 0)) fp.set(j, v);
        }
      }
    } else if (type === 'wildfire') {
      // Spreads through whatever will burn, most readily through dry forest.
      const size = [15, 40, 90][mag];
      const fire = world.hazard.wildfire.risk;
      const front = [cell];
      fp.set(cell, 1);
      for (let tries = 0; fp.size < size && front.length && tries < size * 30; tries++) {
        const k = rng.int(front.length);
        const i = front[k];
        const open = NB4(W, i).filter((j) => j >= 0 && j < N && land[j] && !fp.has(j) && fire[j] > 0.05);
        if (!open.length) { front.splice(k, 1); continue; }
        const j = rng.pick(open);
        if (rng() > 0.35 + fire[j]) continue;
        fp.set(j, 1);
        front.push(j);
      }
    }
    return fp;
  }

  // ---- Naming and describing ----
  function nearestCity(world, cell) {
    const x = cell % world.W;
    const y = (cell / world.W) | 0;
    let best = null;
    let bestD = Infinity;
    for (const c of world.cities) {
      const d = (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  function describe(world, game, rng, type, cell, mag) {
    const city = nearestCity(world, cell);
    const place = city ? city.name : world.continentName;
    const where = world.land[cell] ? world.nations[world.owner[cell]].name : city ? world.nations[city.nation].name : world.continentName;
    switch (type) {
      case 'earthquake': {
        const m = (5.6 + mag + rng.range(0, 0.9)).toFixed(1);
        return { title: place + ' Earthquake', ref: 'the ' + place + ' earthquake', scale: 'magnitude ' + m, headline: (mag === 2 ? 'Great Earthquake Devastates ' : 'Earthquake Strikes ') + place, lead: 'A magnitude ' + m + ' earthquake strikes near ' + place + ', in ' + where + '.' };
      }
      case 'volcano': {
        const v = world.volcanoes.find((x) => x.cell === cell) || { name: 'Mount ' + place };
        const vei = [2 + rng.int(2), 4, 5 + rng.int(2)][mag];
        return { title: 'Eruption of ' + v.name, ref: 'the eruption of ' + v.name, scale: 'VEI ' + vei, headline: v.name + (mag === 2 ? ' Explodes — Ash Buries ' + where : ' Erupts'), lead: v.name + ', in ' + where + ', ' + ['erupts, spilling lava down its flanks', 'erupts violently, raining ash and rock for miles', 'tears itself apart in a cataclysmic eruption'][mag] + ' (VEI ' + vei + ').' };
      }
      case 'tsunami': {
        const m = [3 + rng.int(4), 8 + rng.int(7), 20 + rng.int(11)][mag];
        return { title: place + ' Tsunami', ref: 'the ' + place + ' tsunami', scale: m + '-metre waves', headline: 'Tsunami Slams the Coast Near ' + place, lead: 'An undersea quake off ' + where + ' sends ' + m + '-metre waves crashing ashore near ' + place + '.' };
      }
      case 'hurricane': {
        const name = STORM_NAMES[game.stormCount++ % STORM_NAMES.length];
        const cat = [1 + rng.int(2), 3 + rng.int(2), 5][mag];
        return { title: 'Hurricane ' + name, ref: 'Hurricane ' + name, scale: 'Category ' + cat, headline: 'Hurricane ' + name + ' Batters ' + place, lead: 'Hurricane ' + name + ', a Category ' + cat + ' storm, makes landfall near ' + place + ', in ' + where + '.' };
      }
      case 'tornado': {
        const ef = [1 + rng.int(2), 3 + rng.int(2), 5][mag];
        return { title: place + ' Tornado', ref: 'the ' + place + ' tornado', scale: 'EF' + ef, headline: 'Tornado Tears Through the Country Near ' + place, lead: 'An EF' + ef + ' tornado cuts a path across the plains near ' + place + ', in ' + where + '.' };
      }
      case 'flood':
        return { title: place + ' Flood', ref: 'the ' + place + ' floods', scale: ['flooding', 'severe flooding', 'the flood of the century'][mag], headline: (mag === 2 ? 'Flood of the Century Drowns ' : 'Floods Swamp ') + place, lead: 'The river bursts its banks near ' + place + ', in ' + where + (mag === 2 ? ', in the worst flooding in living memory.' : '.') };
      default:
        return { title: place + ' Wildfire', ref: 'the ' + place + ' wildfire', scale: ['wildfire', 'major wildfire', 'firestorm'][mag], headline: (mag === 2 ? 'Firestorm Engulfs Forests Near ' : 'Wildfire Rages Near ') + place, lead: (mag === 2 ? 'A firestorm' : 'A wildfire') + ' sweeps through the forests near ' + place + ', in ' + where + '.' };
    }
  }

  const listOf = (items) => (items.length <= 2 ? items.join(' and ') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1]);

  // ---- Striking ----
  function strike(world, game, rng, log, type, cell, mag) {
    const T = PN.DISASTERS[type];
    const D = PN.DISASTER;
    const fp = footprint(world, rng, type, cell, mag);
    const hits = new Map();
    const hitFor = (n) => {
      if (!hits.has(n)) hits.set(n, { nation: n, weight: 0, lost: 0, cities: [], works: [], units: 0, bridges: 0, burned: 0, damage: 0, unrest: 0, distress: 0, relieved: false, aided: false });
      return hits.get(n);
    };
    for (const [c, s] of fp) if (world.land[c]) hitFor(world.owner[c]).weight += s;
    if (!hits.size) return null; // a tsunami that found no shore

    const story = describe(world, game, rng, type, cell, mag);
    const popBefore = world.nations.map((n) => PN.population(n));

    // People: lost to the disaster itself or fled from the wreckage.
    world.cities.forEach((city, k) => {
      let s = fp.get(city.cell) || 0;
      for (const nb of NB4(world.W, city.cell)) s = Math.max(s, (fp.get(nb) || 0) * 0.7);
      if (!s || !world.land[city.cell]) return;
      const share = Math.min(D.MAX_CITY_LOSS, T.lethal * D.MAG_FACTOR[mag] * s * rng.range(0.6, 1.4));
      const lost = Math.min(city.population - 100, Math.round((city.population * share) / 10) * 10);
      if (lost <= 0) return;
      game.popLoss[k] += lost;
      city.population -= lost;
      const h = hitFor(city.nation);
      h.lost += lost;
      h.cities.push(city.name);
    });

    // Mines, derricks and forestry companies in its path stop work for repairs.
    for (const ex of world.extractors) {
      const s = fp.get(ex.cell);
      if (!s || (type === 'wildfire' && ex.type !== 'timber')) continue;
      if (rng() >= T.knock * s * (0.6 + 0.2 * mag)) continue;
      ex.building = Math.max(ex.building, D.REPAIR_TURNS[mag]);
      ex.repairing = true;
      hitFor(ex.nation).works.push(ex.name);
      game.market.drift[ex.type] = Math.min(PN.TRADE.DRIFT_MAX, game.market.drift[ex.type] + D.MARKET_SHOCK);
    }

    // Fire burns standing timber.
    if (type === 'wildfire') {
      const burned = new Map();
      for (const c of fp.keys()) {
        const dep = world.depositAt[c];
        if (dep >= 0 && world.deposits[dep].type === 'timber') burned.set(dep, (burned.get(dep) || 0) + 1);
      }
      for (const [dep, cells] of burned) {
        const before = game.reserves[dep];
        game.reserves[dep] = Math.max(0, before - cells * PN.RESOURCES.timber.perCell * 0.7);
        hitFor(world.owner[world.deposits[dep].cell]).burned += Math.round(before - game.reserves[dep]);
      }
    }

    // Forces caught in it, in the field or at their bases.
    const baseAt = new Map(world.bases.map((b) => [b.id, b]));
    for (const u of world.units) {
      const at = u.pos !== null && u.pos !== undefined ? u.pos : baseAt.has(u.base) ? baseAt.get(u.base).cell : -1;
      const s = fp.get(at);
      if (!s) continue;
      const dmg = Math.round(D.UNIT_HIT[mag] * s);
      if (dmg < 3) continue;
      u.stats.strength = Math.max(5, u.stats.strength - dmg);
      hitFor(u.nation).units++;
    }
    for (const b of world.bases) if (b.producing && fp.has(b.cell)) b.producing.turnsLeft += D.TRAINING_DELAY[mag];

    // Bridges swept away or shaken down.
    if (T.bridges && game.demolished) {
      for (const b of world.bridges.slice()) {
        const s = fp.get(b.cell);
        if (s && rng() < T.bridges * s * (1 + mag) && PN.washOutBridge(world, game, b)) hitFor(world.owner[b.cell]).bridges++;
      }
    }

    // The bill, and the public mood.
    for (const h of hits.values()) {
      const n = world.nations[h.nation];
      const exposure = Math.min(1, h.weight / Math.max(40, n.area * 0.08) + (10 * h.lost) / Math.max(1, popBefore[h.nation]));
      h.damage = Math.round(PN.taxes(world, h.nation) * T.damage * D.MAG_FACTOR[mag] * (0.1 + exposure));
      h.unrest = Math.round(D.UNREST[mag] * (0.4 + exposure));
      h.distress = h.unrest;
      game.rebuild[h.nation] += h.damage;
      game.unrest[h.nation] = clamp(game.unrest[h.nation] + h.unrest, 0, 100);
    }

    const rec = {
      id: game.nextDisasterId++, turn: game.turn, type, mag, cell, x: cell % world.W, y: (cell / world.W) | 0,
      title: story.title, ref: story.ref, scale: story.scale,
      cells: [...fp.keys()].filter((c) => world.land[c]),
      hits: [...hits.values()].filter((h) => h.weight || h.lost || h.works.length || h.units).map((h) => ({ nation: h.nation, lost: h.lost, damage: h.damage, unrest: h.unrest, distress: h.distress, works: h.works.length, units: h.units, bridges: h.bridges, burned: h.burned, cities: h.cities, relieved: false, aided: false })),
    };
    game.disasters.push(rec);
    if (game.disasters.length > D.KEEP) game.disasters = game.disasters.slice(-D.KEEP);

    // The news.
    const parts = [story.lead];
    for (const h of hits.values()) {
      const n = world.nations[h.nation];
      const bits = [];
      if (h.lost) bits.push(h.lost.toLocaleString() + ' people killed or driven from their homes in ' + listOf(h.cities));
      if (h.works.length) bits.push(listOf(h.works.map((w) => 'the ' + w)) + (h.works.length === 1 ? ' is' : ' are') + ' knocked out of action');
      if (h.burned) bits.push(h.burned + ' timber lost to the flames');
      if (h.units) bits.push(h.units + (h.units === 1 ? ' unit' : ' units') + ' caught in it');
      if (h.bridges) bits.push(h.bridges + (h.bridges === 1 ? ' bridge' : ' bridges') + ' swept away');
      bits.push('rebuilding will cost ' + h.damage);
      parts.push(n.name + ': ' + bits.join('; ') + '.');
    }
    log('disaster', [...hits.keys()], story.headline, parts.join(' '));

    // Computer-run nations fund their own relief if they can.
    for (const h of rec.hits) {
      if (h.nation === game.player) continue;
      const cost = D.RELIEF_COST[mag];
      if (rng() < D.AI_RELIEF_CHANCE && game.treasury[h.nation] >= cost * 2) {
        game.treasury[h.nation] -= cost;
        relieve(game, h);
      }
    }

    // Friends abroad may send help when we are hard hit.
    const mine = hitOf(rec, game.player);
    if (mine && (mag >= 1 || mine.damage >= 15) && game.opinion) {
      for (const X of world.nations) {
        if (X.id === game.player || PN.gone(world, X.id) || (game.war && game.war[X.id]) || game.opinion[X.id] < D.AID_OPINION || rng() > D.AID_CHANCE) continue;
        const amount = D.AID_AMOUNT[mag];
        if (game.treasury[X.id] < amount * 2) continue;
        game.treasury[X.id] -= amount;
        game.treasury[game.player] += amount;
        log('diplomacy', [game.player, X.id], X.name + ' Sends Aid After ' + rec.title, X.name + ' sends ' + amount + ' in emergency aid to help us recover from ' + rec.ref + '.');
      }
    }
    return rec;
  }

  // Test hook and debugging aid: strike a given kind of disaster at a cell.
  PN.strikeDisaster = (world, game, type, cell, mag, rng) => strike(world, game, rng || PN.makeRng('strike|' + cell + '|' + game.turn), (kind, nations, headline, text) => game.log.push({ turn: game.turn, kind, nations, headline, text }), type, cell, mag);

  // ---- Each turn ----
  PN.disasterTurn = function (world, game, rng, log) {
    const D = PN.DISASTER;
    // Recovery from earlier disasters: people come home, distress fades.
    world.cities.forEach((city, k) => {
      const loss = game.popLoss[k];
      if (!loss) return;
      const share = game.recovery[city.nation] > 0 ? D.RECOVER_RELIEVED : D.RECOVER;
      const back = Math.min(loss, Math.max(10, Math.round((loss * share) / 10) * 10));
      game.popLoss[k] -= back;
      city.population += back;
    });
    for (const n of world.nations) if (game.recovery[n.id] > 0) game.recovery[n.id]--;
    for (const d of game.disasters) {
      for (const h of d.hits) h.distress = h.distress * D.DISTRESS_FADE < 0.5 ? 0 : Math.round(h.distress * D.DISTRESS_FADE * 10) / 10;
      if (d.cells && game.turn - d.turn >= D.SHOW_TURNS) delete d.cells; // keep saves small
    }

    // New disasters: at most one of each kind a turn, somewhere on the continent.
    for (const type of PN.DISASTER_IDS) {
      const h = world.hazard[type];
      if (!h.total || rng() >= PN.DISASTERS[type].rate) continue;
      const cell = sample(h, rng());
      const r = rng();
      const mag = r < D.MAG_CHANCE[0] ? 0 : r < D.MAG_CHANCE[0] + D.MAG_CHANCE[1] ? 1 : 2;
      strike(world, game, rng, log, type, cell, mag);
    }
  };

  // Disasters still showing on the map.
  PN.recentDisasters = (game) => (game && game.disasters ? game.disasters.filter((d) => d.cells && game.turn - d.turn <= PN.DISASTER.SHOW_TURNS) : []);
})((globalThis.PN = globalThis.PN || {}));
