// World generation: continent shape -> nation territories -> governments,
// names and map colours. No DOM access, so it also runs under Node for tests.
(function (PN) {
  'use strict';

  PN.PALETTE = ['#e58b7b', '#f0b878', '#f1de8a', '#a9d18e', '#b8a5d6', '#cdb891', '#e3a6cf'];
  PN.ETHNIC_PALETTE = ['#c8553d', '#e09f3e', '#d9c75b', '#7fa650', '#3f8f7a', '#4f78b0', '#6d63b5', '#a85fa8', '#d4788f', '#8c6b4f', '#5d7a8c', '#9aa54a'];

  // ---- Ethnic tension tuning ----
  // Unrest (0-100) = 100 x sum over minorities of (share of the nation's land x weight).
  PN.UNREST_WEIGHT = {
    irredentist: 1.0, // kin rule a neighbouring nation
    separatist: 0.8, // the people has no state of its own anywhere
    diaspora: 0.5, // kin rule a nation that doesn't border this one
  };
  // Applied to irredentist minorities whose kin-state is also a natural enemy.
  PN.UNREST_ENEMY_MULTIPLIER = 1.5;
  // A neighbour claims its kin's land once they hold this share of the target, or this many cells.
  PN.CLAIM_MIN_SHARE = 0.03;
  PN.CLAIM_MIN_CELLS = 40;

  PN.unrestLevel = (v) => (v < 15 ? 'calm' : v < 30 ? 'restless' : v < 50 ? 'volatile' : 'explosive');

  class MinHeap {
    constructor() {
      this.a = [];
    }
    get size() {
      return this.a.length;
    }
    push(item) {
      const a = this.a;
      let i = a.length;
      a.push(item);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (a[p][0] <= item[0]) break;
        a[i] = a[p];
        i = p;
      }
      a[i] = item;
    }
    pop() {
      const a = this.a;
      const top = a[0];
      const last = a.pop();
      const n = a.length;
      if (n > 0) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1;
          if (c >= n) break;
          if (c + 1 < n && a[c + 1][0] < a[c][0]) c++;
          if (a[c][0] >= last[0]) break;
          a[i] = a[c];
          i = c;
        }
        a[i] = last;
      }
      return top;
    }
  }

  PN.MinHeap = MinHeap;

  // Label 4-connected regions of cells where mask[i] === want.
  function components(mask, want, W, H) {
    const N = W * H;
    const id = new Int32Array(N).fill(-1);
    const sizes = [];
    const stack = [];
    for (let s = 0; s < N; s++) {
      if (mask[s] !== want || id[s] !== -1) continue;
      const c = sizes.length;
      let size = 0;
      id[s] = c;
      stack.push(s);
      while (stack.length) {
        const i = stack.pop();
        size++;
        const x = i % W;
        if (x > 0 && mask[i - 1] === want && id[i - 1] === -1) { id[i - 1] = c; stack.push(i - 1); }
        if (x < W - 1 && mask[i + 1] === want && id[i + 1] === -1) { id[i + 1] = c; stack.push(i + 1); }
        if (i >= W && mask[i - W] === want && id[i - W] === -1) { id[i - W] = c; stack.push(i - W); }
        if (i < N - W && mask[i + W] === want && id[i + W] === -1) { id[i + W] = c; stack.push(i + W); }
      }
      sizes.push(size);
    }
    return { id, sizes };
  }

  // Assign each node a colour in [0, k) so that no two adjacent nodes match.
  // Prefers the least-used colours so the palette is spread evenly.
  PN.colorGraph = function (adj, k, rng) {
    const n = adj.length;
    const colors = new Array(n).fill(-1);
    const usage = new Array(k).fill(0);
    const order = [];
    for (let i = 0; i < n; i++) order.push(i);
    order.sort((a, b) => adj[b].length - adj[a].length);

    function solve(i) {
      if (i === n) return true;
      const v = order[i];
      const banned = new Set(adj[v].map((u) => colors[u]));
      const options = [];
      for (let c = 0; c < k; c++) if (!banned.has(c)) options.push(c);
      rng.shuffle(options);
      options.sort((a, b) => usage[a] - usage[b]);
      for (const c of options) {
        colors[v] = c;
        usage[c]++;
        if (solve(i + 1)) return true;
        usage[c]--;
      }
      colors[v] = -1;
      return false;
    }

    return solve(0) ? colors : null;
  };

  function buildLand(rng, noise, W, H) {
    const N = W * H;
    const elev = new Float32Array(N);
    const ox = rng.range(0, 1000);
    const oy = rng.range(0, 1000);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const nx = (x / (W - 1)) * 2 - 1;
        const ny = (y / (H - 1)) * 2 - 1;
        // Warp the radial falloff so the continent isn't a plain blob.
        const wx = nx + 0.4 * (noise.fbm(x / 70 + ox + 31.7, y / 70 + oy + 11.3, 3) - 0.5);
        const wy = ny + 0.4 * (noise.fbm(x / 70 + ox + 77.1, y / 70 + oy + 53.9, 3) - 0.5);
        let e = noise.fbm(x / 55 + ox, y / 55 + oy, 5) - 0.9 * (wx * wx + wy * wy);
        if (Math.min(x, y, W - 1 - x, H - 1 - y) < 4) e = -9;
        elev[y * W + x] = e;
      }
    }

    const sorted = Float32Array.from(elev).sort();
    const seaLevel = sorted[Math.floor(N * (1 - rng.range(0.34, 0.44)))];
    const land = new Uint8Array(N);
    for (let i = 0; i < N; i++) land[i] = elev[i] > seaLevel ? 1 : 0;

    // Fill in puddle-sized lakes; larger ones stay as inland seas.
    const water = components(land, 0, W, H);
    const ocean = water.id[0];
    for (let i = 0; i < N; i++) {
      if (!land[i] && water.id[i] !== ocean && water.sizes[water.id[i]] < 20) land[i] = 1;
    }

    // Drop speck islands, and find the mainland (largest landmass).
    const lands = components(land, 1, W, H);
    let mainland = 0;
    for (let c = 1; c < lands.sizes.length; c++) if (lands.sizes[c] > lands.sizes[mainland]) mainland = c;
    const isMainland = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (!land[i]) continue;
      if (lands.sizes[lands.id[i]] < 12) land[i] = 0;
      else if (lands.id[i] === mainland) isMainland[i] = 1;
    }
    // Terrain height (0-1) for land: a gentle rise inland, with ridged noise
    // laid over it to form mountain ranges. Coasts stay low.
    const height = new Float32Array(N);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!land[i]) continue;
        const inland = Math.max(0, Math.min(1, (elev[i] - seaLevel) / 0.4));
        // Ridges are thin lines in the noise; a broad mask decides which
        // parts of the continent are mountain country at all.
        const ridge = Math.max(0, 1 - Math.abs(noise.fbm(x / 45 + ox + 400, y / 45 + oy + 400, 4) - 0.5) / 0.13);
        const m = Math.max(0, Math.min(1, (noise.fbm(x / 80 + ox + 800, y / 80 + oy + 800, 2) - 0.42) / 0.2));
        height[i] = Math.min(1, (0.28 * inland + 0.72 * Math.pow(ridge, 1.4) * m * m * (3 - 2 * m)) * Math.min(1, inland * 4));
      }
    }
    return { land, isMainland, height };
  }

  // Work out, from who owns and who lives on each cell: every nation's
  // peoples, ruling people and cohesion; every people's spread and homeland;
  // minorities, built-in unrest, and territorial claims. Run when the world is
  // made and again whenever land changes hands.
  PN.refreshPeoples = function (world) {
    const { W, H, land, owner, ethnic, nations, groups, enemy } = world;
    const groupCount = groups.length;
    const tally = nations.map(() => new Array(groupCount).fill(0)); // [nation][group] = cells
    const groupArea = new Array(groupCount).fill(0);
    const nationArea = nations.map(() => 0);
    let landTotal = 0;
    for (let i = 0; i < W * H; i++) {
      if (!land[i]) continue;
      tally[owner[i]][ethnic[i]]++;
      groupArea[ethnic[i]]++;
      nationArea[owner[i]]++;
      landTotal++;
    }

    for (const n of nations) {
      // A nation that has joined another (see union.js) has no land and no
      // peoples; it keeps the ruling people it had, for the record.
      if (!nationArea[n.id]) { n.peoples = []; n.cohesion = 0; continue; }
      // share = fraction of this nation's land that the people live on
      n.peoples = tally[n.id]
        .map((cells, id) => ({ id, share: cells / nationArea[n.id] }))
        .filter((p) => p.share > 0)
        .sort((a, b) => b.share - a.share);
      n.majority = n.peoples[0].id; // the ruling people
      n.cohesion = n.peoples[0].share; // 1 = one people, low = fractured
    }

    for (const g of groups) {
      const cells = groupArea[g.id];
      g.area = cells;
      g.share = cells / landTotal;
      // share = fraction of this people living in that nation
      g.nations = nations
        .map((n) => ({ id: n.id, share: tally[n.id][g.id] / cells }))
        .filter((p) => p.share > 0)
        .sort((a, b) => b.share - a.share);
      g.majorityIn = nations.filter((n) => nationArea[n.id] && n.majority === g.id).map((n) => n.id);
      // Homeland: the nation ruled by this people that holds most of them.
      const home = g.nations.find((p) => nations[p.id].majority === g.id);
      g.homeland = home ? home.id : -1;
    }

    // A nation is "ruled" by its largest people. Every other people living
    // there is a minority, and what kind of trouble it causes depends on
    // whether it has kin in power next door.
    const claims = [];
    // claimantOf[target][people] = the nation with the strongest claim on that people's land in target
    const claimantOf = nations.map(() => new Array(groupCount).fill(-1));
    // claimOn[claimant][target] = the claim object, or null
    const claimOn = nations.map(() => new Array(nations.length).fill(null));

    for (const target of nations) {
      target.minorities = [];
      let pressure = 0;
      for (const p of target.peoples) {
        if (p.id === target.majority) continue;
        // Neighbours ruled by this minority's kin (longest shared border first).
        const sponsors = target.neighbors.filter((id) => nations[id].majority === p.id);
        let kind;
        if (sponsors.length) kind = 'irredentist'; // kin rule across the border
        else if (groups[p.id].homeland >= 0) kind = 'diaspora'; // kin rule somewhere, but far away
        else kind = 'separatist'; // no state anywhere
        let weight = PN.UNREST_WEIGHT[kind];
        if (kind === 'irredentist' && sponsors.some((id) => enemy[target.id][id])) weight *= PN.UNREST_ENEMY_MULTIPLIER;
        pressure += p.share * weight;
        target.minorities.push({ id: p.id, share: p.share, kind, sponsors });

        const cells = tally[target.id][p.id];
        if (sponsors.length && (p.share >= PN.CLAIM_MIN_SHARE || cells >= PN.CLAIM_MIN_CELLS)) {
          sponsors.forEach((id, k) => {
            const claim = { claimant: id, target: target.id, people: p.id, cells, share: p.share };
            claims.push(claim);
            claimOn[id][target.id] = claim;
            if (k === 0) claimantOf[target.id][p.id] = id;
          });
        }
      }
      target.unrest = Math.min(100, Math.round(pressure * 100));
    }
    for (const n of nations) {
      n.claims = claims.filter((c) => c.claimant === n.id).sort((a, b) => b.cells - a.cells);
      n.claimedBy = claims.filter((c) => c.target === n.id).sort((a, b) => b.cells - a.cells);
    }
    world.claims = claims;
    world.claimantOf = claimantOf;
    world.claimOn = claimOn;
  };

  PN.generateWorld = function (opts) {
    const W = opts.width || 320;
    const H = opts.height || 200;
    const N = W * H;
    const seed = String(opts.seed);
    const rng = PN.makeRng(seed);
    const noise = PN.makeNoise(rng);

    const { land, isMainland, height } = buildLand(rng, noise, W, H);

    const mainCells = [];
    for (let i = 0; i < N; i++) if (isMainland[i]) mainCells.push(i);
    const count = Math.max(2, Math.min(opts.nationCount || 10, Math.floor(mainCells.length / 150)));

    // Best-candidate sampling: starting points that are spread out but not gridded.
    function pickSeeds(n) {
      const seeds = [rng.pick(mainCells)];
      while (seeds.length < n) {
        let best = -1;
        let bestD = -1;
        for (let s = 0; s < 40; s++) {
          const c = rng.pick(mainCells);
          const cx = c % W;
          const cy = (c / W) | 0;
          let d = Infinity;
          for (const k of seeds) {
            const dx = cx - (k % W);
            const dy = cy - ((k / W) | 0);
            d = Math.min(d, dx * dx + dy * dy);
          }
          if (d > bestD) { bestD = d; best = c; }
        }
        seeds.push(best);
      }
      return seeds;
    }

    // Every region floods outward from its seed at once. Rough terrain is
    // expensive to cross, which is what makes the boundaries wander. Each call
    // uses its own terrain field, so nations and peoples don't line up.
    function flood(seeds, freq) {
      const own = new Int16Array(N).fill(-1);
      const bestCost = new Float32Array(N).fill(Infinity);
      const rate = seeds.map(() => rng.range(0.7, 1.4));
      const rx = rng.range(0, 1000);
      const ry = rng.range(0, 1000);
      const heap = new MinHeap();
      seeds.forEach((c, o) => { bestCost[c] = 0; heap.push([0, c, o]); });
      while (heap.size) {
        const [cost, i, o] = heap.pop();
        if (own[i] !== -1) continue;
        own[i] = o;
        const x = i % W;
        const y = (i / W) | 0;
        const nbs = [i - 1, i + 1, i - W, i + W];
        for (let k = 0; k < 4; k++) {
          const nb = nbs[k];
          if (!isMainland[nb] || own[nb] !== -1) continue;
          const r = noise.fbm((x + (k === 0 ? -1 : k === 1 ? 1 : 0)) / freq + rx, (y + (k === 2 ? -1 : k === 3 ? 1 : 0)) / freq + ry, 3);
          const nc = cost + (1 + 6 * r * r) * rate[o];
          if (nc < bestCost[nb]) { bestCost[nb] = nc; heap.push([nc, nb, o]); }
        }
      }
      return own;
    }

    // Offshore islands go to whichever region's coast is nearest by sea.
    // Returns each water cell's distance from land (used for ocean shading).
    function spreadToIslands(own) {
      const reach = Int16Array.from(own);
      const coastDist = new Uint8Array(N);
      const queue = new Int32Array(N);
      const steps = new Int32Array(N);
      let head = 0;
      let tail = 0;
      for (let i = 0; i < N; i++) if (own[i] !== -1) queue[tail++] = i;
      while (head < tail) {
        const i = queue[head++];
        const x = i % W;
        const nbs = [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i >= W ? i - W : -1, i < N - W ? i + W : -1];
        for (const nb of nbs) {
          if (nb < 0 || reach[nb] !== -1) continue;
          reach[nb] = reach[i];
          if (land[nb]) own[nb] = reach[i];
          steps[nb] = land[nb] ? 0 : steps[i] + 1;
          coastDist[nb] = Math.min(255, steps[nb]);
          queue[tail++] = nb;
        }
      }
      return coastDist;
    }

    // Label placement: the point in each region furthest from its own edge,
    // plus how much horizontal room there is at that point.
    function labels(own, n) {
      const depth = new Uint16Array(N);
      const queue = new Int32Array(N);
      let head = 0;
      let tail = 0;
      for (let i = 0; i < N; i++) {
        if (!land[i]) continue;
        const o = own[i];
        if (own[i - 1] !== o || own[i + 1] !== o || own[i - W] !== o || own[i + W] !== o) {
          depth[i] = 1;
          queue[tail++] = i;
        }
      }
      const anchor = [];
      for (let k = 0; k < n; k++) anchor.push({ cell: 0, depth: 0 });
      while (head < tail) {
        const i = queue[head++];
        const o = own[i];
        if (depth[i] > anchor[o].depth) anchor[o] = { cell: i, depth: depth[i] };
        for (const nb of [i - 1, i + 1, i - W, i + W]) {
          if (land[nb] && own[nb] === o && depth[nb] === 0) {
            depth[nb] = depth[i] + 1;
            queue[tail++] = nb;
          }
        }
      }
      return anchor.map((a, id) => {
        let left = a.cell;
        let right = a.cell;
        while (own[left - 1] === id) left--;
        while (own[right + 1] === id) right++;
        return { x: ((left + right) / 2) % W, y: (a.cell / W) | 0, depth: a.depth, run: right - left + 1 };
      });
    }

    // ---- Nations ----
    const capitals = pickSeeds(count);
    const owner = flood(capitals, 14);
    const coastDist = spreadToIslands(owner);

    // Who borders whom (land borders only), and how long each border is.
    const borderLen = capitals.map(() => new Map());
    const area = new Array(count).fill(0);
    let landTotal = 0;
    for (let i = 0; i < N; i++) {
      if (!land[i]) continue;
      const o = owner[i];
      area[o]++;
      landTotal++;
      for (const nb of [i + 1, i + W]) {
        if (!land[nb] || owner[nb] === o) continue;
        const p = owner[nb];
        borderLen[o].set(p, (borderLen[o].get(p) || 0) + 1);
        borderLen[p].set(o, (borderLen[p].get(o) || 0) + 1);
      }
    }
    const adj = borderLen.map((m) => [...m.keys()].sort((a, b) => m.get(b) - m.get(a)));
    const nationLabels = labels(owner, count);

    // Governments: dealt from a shuffled deck so the continent gets variety,
    // redealt if it happens to produce a map with no hostile borders at all.
    const govIds = Object.keys(PN.GOVERNMENTS);
    const wanted = Math.max(1, Math.floor(count / 4));
    let governments = [];
    for (let attempt = 0; attempt < 40; attempt++) {
      const deck = [];
      while (deck.length < count) deck.push(...rng.shuffle(govIds.slice()));
      governments = deck.slice(0, count);
      let hostile = 0;
      for (let a = 0; a < count; a++) {
        for (const b of adj[a]) {
          if (b > a && PN.relation(governments[a], governments[b]).type === 'enemy') hostile++;
        }
      }
      if (hostile >= wanted) break;
    }

    const colors = PN.colorGraph(adj, PN.PALETTE.length, rng);
    const namer = PN.makeNamer(rng);
    const continentName = namer.nation();

    const nations = capitals.map((cap, id) => {
      const name = namer.nation();
      return {
        id,
        name,
        fullName: namer.fullName(name, governments[id]),
        government: governments[id],
        color: colors[id],
        capital: { x: cap % W, y: (cap / W) | 0, name: namer.city() },
        area: area[id],
        share: area[id] / landTotal,
        neighbors: adj[id],
        borderLength: borderLen[id],
        label: nationLabels[id],
      };
    });

    // Each nation's flag, from its own seed (see flags.js).
    PN.makeFlags({ seed, nations });

    const enemy = nations.map((a) => nations.map((b) => PN.relation(a.government, b.government).type === 'enemy'));

    // ---- Peoples ----
    // Ethnic homelands are grown the same way as nations but from different
    // starting points and over different terrain, so they cut across borders.
    // There are fewer peoples than nations, so some are bound to be divided.
    const groupCount = Math.min(PN.ETHNIC_PALETTE.length, Math.max(3, Math.round(count * 0.75)));
    const ethnic = flood(pickSeeds(groupCount), 22);
    spreadToIslands(ethnic);
    const groupLabels = labels(ethnic, groupCount);

    const groups = [];
    for (let id = 0; id < groupCount; id++) groups.push({ id, name: namer.people(), color: id, label: groupLabels[id] });

    const world = { seed, W, H, land, height, noise, owner, ethnic, coastDist, nations, groups, enemy, continentName };
    // Who lives where, and what follows from it: minorities, unrest, claims.
    PN.refreshPeoples(world);
    // Rivers, cities and roads (adds them to the world and its nations).
    PN.buildInfrastructure(world, rng, namer);
    // Each people's political tradition: how its homeland is governed, or for
    // a stateless people, a way of its own. Restless minorities are drawn to
    // neighbours governed that way (see revolt.js).
    for (const g of groups) g.tradition = g.homeland >= 0 ? nations[g.homeland].government : rng.pick(govIds);
    // Natural resources, from their own seed so the rest of the map is unaffected (see resources.js).
    PN.placeResources(world);
    // Where earthquakes, eruptions, storms, floods and fires strike (see disasters.js).
    PN.placeHazards(world);
    return world;
  };
})((globalThis.PN = globalThis.PN || {}));
