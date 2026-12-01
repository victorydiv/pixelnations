// Military installations: where they may be built, and adding/removing them.
// Bases live in world.bases; nothing here touches the DOM.
(function (PN) {
  'use strict';

  PN.BASE_KINDS = {
    // capacity: how many units the base can hold (including one in training)
    army: { label: 'Army base', suffix: 'Garrison', capacity: 4 },
    naval: { label: 'Naval base', suffix: 'Naval Station', capacity: 3 },
    air: { label: 'Air base', suffix: 'Airfield', capacity: 3 },
    aa: { label: 'AA battery', suffix: 'Flak Battery', capacity: 0 }, // trains nothing: guns that guard a city's sky
  };

  const NB8 = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];

  // Land an army can actually operate from: not mountains, not a river bed.
  PN.isNavigableLand = function (world, cell) {
    return world.land[cell] === 1 && PN.TERRAIN(world.height[cell]) !== 'Mountains' && !world.river[cell];
  };

  // Can `nationId` build a base of this kind on this cell?
  // Returns { ok: true } or { ok: false, reason }.
  PN.canPlaceBase = function (world, kind, nationId, cell) {
    const { W, H, land, owner } = world;
    const no = (reason) => ({ ok: false, reason });
    if (cell < 0 || cell >= W * H) return no('Outside the map');
    if (world.bases.some((b) => b.cell === cell)) return no('There is already a base here');
    if ((world.extractors || []).some((e) => e.cell === cell)) return no('A mine or works already stands here');

    if (kind === 'army' || kind === 'air') {
      if (!land[cell]) return no(PN.BASE_KINDS[kind].label + 's must be built on land');
      if (owner[cell] !== nationId) return no('Not ' + world.nations[nationId].name + ' territory');
      if (PN.TERRAIN(world.height[cell]) === 'Mountains') return no('Too mountainous to build on');
      if (world.river[cell]) return no('Cannot build in a river');
      if (world.cities.some((c) => c.cell === cell)) return no('A settlement already stands here');
      if (kind === 'air' && PN.TERRAIN(world.height[cell]) !== 'Lowlands') return no('Runways need flat lowland');
      return { ok: true };
    }

    if (kind === 'aa') {
      if (!land[cell]) return no('AA batteries must be built on land');
      if (owner[cell] !== nationId) return no('Not ' + world.nations[nationId].name + ' territory');
      if (PN.TERRAIN(world.height[cell]) === 'Mountains') return no('Too mountainous to build on');
      if (world.river[cell]) return no('Cannot build in a river');
      if (world.cities.some((c) => c.cell === cell)) return no('A settlement already stands here');
      const x = cell % W;
      const y = (cell / W) | 0;
      const R = PN.AIR.AA_CITY;
      if (!world.nations[nationId].cities.some((c) => (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y) <= R * R)) return no('AA batteries guard cities: build within ' + R + ' cells of one');
      return { ok: true };
    }

    if (kind === 'naval') {
      if (land[cell]) return no('Naval bases must be built on water');
      if (!world.ocean[cell]) return no('This water does not reach the open sea');
      const x = cell % W;
      const y = (cell / W) | 0;
      if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) return no('Too far from shore');
      let ownShore = false;
      let anyShore = false;
      for (const [dx, dy] of NB8) {
        const nb = cell + dy * W + dx;
        if (!land[nb]) continue;
        anyShore = true;
        if (owner[nb] === nationId) ownShore = true;
      }
      if (!anyShore) return no('Too far from shore');
      if (!ownShore) return no('Must sit against ' + world.nations[nationId].name + "'s own coast");
      return { ok: true };
    }

    return no('Unknown base type');
  };

  // Named after the nearest settlement of the owning nation.
  function baseName(world, kind, nationId, cell) {
    const x = cell % world.W;
    const y = (cell / world.W) | 0;
    let nearest = null;
    let best = Infinity;
    for (const c of world.nations[nationId].cities.length ? world.nations[nationId].cities : [world.nations[nationId].capital]) {
      const d = (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y);
      if (d < best) { best = d; nearest = c; }
    }
    const stem = nearest.name + ' ' + PN.BASE_KINDS[kind].suffix;
    const numerals = ['', ' II', ' III', ' IV', ' V', ' VI', ' VII', ' VIII'];
    for (let k = 0; ; k++) {
      const name = stem + (numerals[k] !== undefined ? numerals[k] : ' ' + (k + 1));
      if (!world.bases.some((b) => b.name === name)) return name;
    }
  }

  // Builds the base if allowed. Returns the base, or null if the site is invalid.
  PN.placeBase = function (world, kind, nationId, cell) {
    if (!PN.canPlaceBase(world, kind, nationId, cell).ok) return null;
    const base = {
      id: world.nextBaseId++,
      kind,
      nation: nationId,
      cell,
      x: cell % world.W,
      y: (cell / world.W) | 0,
      name: baseName(world, kind, nationId, cell),
      producing: null, // { type, turnsLeft } while a unit is in training
    };
    world.bases.push(base);
    return base;
  };

  PN.removeBase = function (world, id) {
    world.bases = world.bases.filter((b) => b.id !== id);
    world.units = world.units.filter((u) => u.base !== id); // its units are disbanded with it
  };
})((globalThis.PN = globalThis.PN || {}));
