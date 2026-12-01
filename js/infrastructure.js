// The detail layer of the world: rivers, cities and towns, and the roads
// between them. Built once per world, after nations and peoples exist.
(function (PN) {
  'use strict';

  // A cell becomes a river once this much upstream rainfall drains through it.
  PN.RIVER_MIN_FLUX = 80;
  PN.TERRAIN = (h) => (h < 0.22 ? 'Lowlands' : h < 0.48 ? 'Hills' : 'Mountains');

  const NB8 = [[-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1], [-1, -1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [1, 1, 1.414]];

  // Rivers: flood inland from the coast, lowest ground first, so every land
  // cell learns which neighbour it drains into. Rainfall is then passed
  // downstream, and the cells carrying the most water are the rivers.
  function buildRivers(world) {
    const { W, H, land, height, noise } = world;
    const N = W * H;
    const off = NB8.map(([dx, dy]) => dy * W + dx);
    const down = new Int32Array(N).fill(-1);
    const seen = new Uint8Array(N);
    const order = [];
    const heap = new PN.MinHeap();

    for (let i = 0; i < N; i++) {
      if (land[i]) continue;
      seen[i] = 1;
      const x = i % W;
      const y = (i / W) | 0;
      if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
      for (const o of off) {
        if (land[i + o]) { heap.push([0, i]); break; }
      }
    }
    while (heap.size) {
      const [level, i] = heap.pop();
      for (let k = 0; k < 8; k++) {
        const nb = i + off[k];
        if (seen[nb]) continue;
        seen[nb] = 1;
        down[nb] = i;
        order.push(nb);
        // On flat or enclosed ground the water level creeps up by a random
        // amount per cell, so streams wander and merge instead of running in
        // parallel lines.
        const h = height[nb] + 0.02 * noise.noise((nb % W) / 4 + 900, ((nb / W) | 0) / 4 + 900);
        let r = Math.imul(nb, 2654435761);
        r ^= r >>> 15;
        r = Math.imul(r, 2246822519);
        r ^= r >>> 13;
        heap.push([Math.max(level + (0.0004 + 0.004 * ((r >>> 0) / 4294967296)) * NB8[k][2], h), nb]);
      }
    }

    const flux = new Float32Array(N);
    for (const i of order) flux[i] = 0.4 + 1.2 * noise.fbm((i % W) / 50 + 700, ((i / W) | 0) / 50 + 700, 2);
    for (let k = order.length - 1; k >= 0; k--) {
      const i = order[k];
      if (land[down[i]]) flux[down[i]] += flux[i];
    }

    const river = new Uint8Array(N);
    const hasUpstream = new Uint8Array(N);
    for (const i of order) if (flux[i] >= PN.RIVER_MIN_FLUX) river[i] = 1;
    for (const i of order) if (river[i] && river[down[i]]) hasUpstream[down[i]] = 1;

    // Trace each river from its source to the sea, or to the river it joins.
    const rivers = [];
    const taken = new Uint8Array(N);
    for (const s of order) {
      if (!river[s] || hasUpstream[s]) continue;
      const cells = [s];
      taken[s] = 1;
      let c = down[s];
      for (;;) {
        cells.push(c);
        if (!land[c] || taken[c]) break;
        taken[c] = 1;
        c = down[c];
      }
      rivers.push({ cells });
    }

    world.down = down; // the cell each land cell drains into
    world.flux = flux;
    world.river = river;
    world.rivers = rivers;
  }

  const roundPop = (v) => {
    const mag = Math.pow(10, Math.max(0, Math.floor(Math.log10(v)) - 1));
    return Math.round(v / mag) * mag;
  };

  // Cities and towns: spread out within each nation, favouring rivers,
  // coasts and low ground.
  function buildSettlements(world, rng, namer) {
    const { W, H, land, owner, ethnic, height, river, nations } = world;
    const cellsOf = nations.map(() => []);
    for (let i = 0; i < W * H; i++) if (land[i]) cellsOf[owner[i]].push(i);

    const all = [];
    const make = (nation, cell, kind, name, population) => {
      const city = { name, kind, nation: nation.id, cell, x: cell % W, y: (cell / W) | 0, population, people: ethnic[cell] };
      nation.cities.push(city);
      all.push(city);
      return city;
    };

    for (const n of nations) {
      n.cities = [];
      n.capital.cell = n.capital.y * W + n.capital.x;
      let x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (const c of cellsOf[n.id]) {
        const x = c % W;
        const y = (c / W) | 0;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      n.bbox = { x0, y0, x1, y1 };
      n.capital.population = roundPop(n.area * rng.range(250, 500));
      make(n, n.capital.cell, 'capital', n.capital.name, n.capital.population);
    }

    function place(n, kind) {
      const cells = cellsOf[n.id];
      let best = -1;
      let bestScore = 0;
      for (let s = 0; s < 40; s++) {
        const c = rng.pick(cells);
        const x = c % W;
        const y = (c / W) | 0;
        let d = Infinity;
        for (const o of all) d = Math.min(d, (o.x - x) * (o.x - x) + (o.y - y) * (o.y - y));
        if (d < 16) continue; // never closer than 4 cells to another settlement
        const nearRiver = river[c] || river[c - 1] || river[c + 1] || river[c - W] || river[c + W];
        const coastal = !land[c - 1] || !land[c + 1] || !land[c - W] || !land[c + W];
        const score = Math.sqrt(d) * (1 - 0.8 * height[c]) * (nearRiver ? 1.6 : 1) * (coastal ? 1.4 : 1);
        if (score > bestScore) { bestScore = score; best = c; }
      }
      if (best < 0) return;
      const population = kind === 'city' ? roundPop(n.capital.population * rng.range(0.15, 0.5)) : roundPop(rng.range(4000, 30000));
      make(n, best, kind, namer.city(), population);
    }

    for (const n of nations) {
      const cities = Math.max(0, Math.min(4, Math.round(n.area / 450)));
      const towns = Math.max(1, Math.min(7, Math.round(n.area / 220)));
      for (let k = 0; k < cities; k++) place(n, 'city');
      for (let k = 0; k < towns; k++) place(n, 'town');
      const rank = { capital: 0, city: 1, town: 2 };
      n.cities.sort((a, b) => rank[a.kind] - rank[b.kind] || b.population - a.population);
    }
    world.cities = all;
  }

  // Roads: each nation's network grows out from its capital, always linking
  // the cheapest unconnected settlement next. Highways join cities; lesser
  // roads reach towns. Neighbouring nations' networks are then joined up.
  function buildRoads(world) {
    const { W, H, land, owner, height, river, down, nations } = world;
    const N = W * H;
    const off = NB8.map(([dx, dy]) => dy * W + dx);
    const dist = new Float64Array(N); // must match the heap's precision exactly
    const prev = new Int32Array(N);
    const road = new Uint8Array(N); // 0 none, 1 road, 2 highway
    const roads = [];

    // Cheapest path from any source cell to the first cell matching isTarget.
    function route(sources, isTarget, allowed) {
      dist.fill(Infinity);
      const heap = new PN.MinHeap();
      for (const s of sources) {
        if (dist[s] === 0) continue;
        dist[s] = 0;
        prev[s] = -1;
        heap.push([0, s]);
      }
      while (heap.size) {
        const [d, i] = heap.pop();
        if (d > dist[i]) continue;
        if (isTarget(i)) {
          const path = [];
          for (let c = i; c !== -1; c = prev[c]) path.push(c);
          return path.reverse();
        }
        for (let k = 0; k < 8; k++) {
          const nb = i + off[k];
          if (!allowed(nb)) continue;
          // Roads avoid climbing, avoid high ground, pay to bridge a river,
          // and happily follow a road that is already there.
          let step = NB8[k][2] * (1 + 30 * Math.abs(height[nb] - height[i]) + 4 * height[nb]);
          if (river[nb] && !river[i]) step += 4;
          if (road[nb]) step *= 0.3;
          const nd = d + step;
          if (nd < dist[nb]) { dist[nb] = nd; prev[nb] = i; heap.push([nd, nb]); }
        }
      }
      return null;
    }

    function add(path, kind) {
      const level = kind === 'highway' ? 2 : 1;
      for (const c of path) if (road[c] < level) road[c] = level;
      roads.push({ cells: path, kind });
    }

    const network = nations.map((n) => [n.capital.cell]);
    for (const n of nations) {
      const inside = (c) => land[c] === 1 && owner[c] === n.id;
      for (const kind of ['city', 'town']) {
        const pending = new Set(n.cities.filter((c) => c.kind === kind).map((c) => c.cell));
        while (pending.size) {
          const path = route(network[n.id], (c) => pending.has(c), inside);
          if (!path) break; // the rest are on islands
          pending.delete(path[path.length - 1]);
          add(path, kind === 'city' ? 'highway' : 'road');
          for (const c of path) network[n.id].push(c);
        }
      }
    }

    for (const a of nations) {
      for (const bId of a.neighbors) {
        if (bId < a.id || a.borderLength.get(bId) < 6) continue;
        const path = route(network[a.id], (c) => road[c] > 0 && owner[c] === bId, (c) => land[c] === 1 && (owner[c] === a.id || owner[c] === bId));
        if (path) add(path, 'highway');
      }
    }

    // Bridges: wherever a road crosses a river (one per crossing, at its middle).
    const bridges = [];
    const bridge = new Uint8Array(N);
    const corners = new Set();
    for (const r of roads) {
      const p = r.cells;
      let k = 0;
      while (k < p.length) {
        if (!river[p[k]]) { k++; continue; }
        let e = k;
        while (e + 1 < p.length && river[p[e + 1]]) e++;
        if (k > 0 && e < p.length - 1) {
          const mid = p[(k + e) >> 1];
          if (!bridge[mid]) {
            bridge[mid] = 1;
            const a = p[k - 1];
            const b = p[e + 1];
            // dx/dy: the direction the road is travelling as it crosses
            bridges.push({ cell: mid, x: mid % W, y: (mid / W) | 0, dx: (b % W) - (a % W), dy: ((b / W) | 0) - ((a / W) | 0), kind: r.kind, pins: [mid] });
          }
        }
        k = e + 1;
      }
      // A diagonal road step can pass between two diagonally-linked river
      // cells without entering either; that is a crossing too, at the corner.
      for (let k = 0; k + 1 < p.length; k++) {
        const a = p[k];
        const b = p[k + 1];
        const dx = (b % W) - (a % W);
        const dy = ((b / W) | 0) - ((a / W) | 0);
        if (!dx || !dy || river[a] || river[b]) continue;
        const c1 = a + dx;
        const c2 = a + dy * W;
        if (!river[c1] || !river[c2] || (down[c1] !== c2 && down[c2] !== c1)) continue;
        const key = Math.min(c1, c2) + ':' + Math.max(c1, c2);
        if (corners.has(key)) continue;
        corners.add(key);
        bridges.push({ cell: a, x: (a % W) + dx / 2, y: ((a / W) | 0) + dy / 2, dx, dy, kind: r.kind, pins: [a, b, c1, c2] });
      }
    }

    world.road = road;
    world.roads = roads;
    world.bridge = bridge;
    world.bridges = bridges;
  }

  // Water connected to the open sea (as opposed to inland lakes).
  function buildOcean(world) {
    const { W, H, land } = world;
    const N = W * H;
    const ocean = new Uint8Array(N);
    const stack = [0];
    ocean[0] = 1;
    while (stack.length) {
      const i = stack.pop();
      const x = i % W;
      for (const nb of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i >= W ? i - W : -1, i < N - W ? i + W : -1]) {
        if (nb >= 0 && !land[nb] && !ocean[nb]) { ocean[nb] = 1; stack.push(nb); }
      }
    }
    world.ocean = ocean;
  }

  PN.buildInfrastructure = function (world, rng, namer) {
    buildOcean(world);
    world.bases = []; // military installations, added during play (see military.js)
    world.nextBaseId = 1;
    world.units = []; // divisions, fleets and wings, each stationed at a base
    world.nextUnitId = 1;
    buildRivers(world);
    buildSettlements(world, rng, namer);
    buildRoads(world);
  };
})((globalThis.PN = globalThis.PN || {}));
