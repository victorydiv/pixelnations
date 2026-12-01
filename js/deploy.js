// Deployment: sending units out from their bases, and the pressure that
// forces near a border put on the nation across it. No DOM access.
//
// A unit at its base has unit.pos === null. A deployed unit has:
//   unit.pos   the map cell it holds (or patrols, for a wing)
//   unit.near  [{ id, dist }] foreign nations whose territory is within
//              BORDER_RANGE cells, nearest first (worked out when it deploys)
(function (PN) {
  'use strict';

  PN.DEPLOY = {
    BORDER_RANGE: 6, // a unit this many cells from a nation's land is "on its border"
    CLOSE_RANGE: 3, // ...and counts double within this
    NAVAL_REACH: 3, // a fleet may sail this many times its speed (in cells) from its base
    // Pressure points -> effects. One unit contributes (attack / 6), doubled at close range.
    OPINION_PER_POINT: 4,
    OPINION_MAX: 25, // most opinion a nation can lose over forces on its border
    ALLY_PER_POINT: 1.5,
    ALLY_MAX: 8, // an ally is reassured instead
    TENSION_PER_POINT: 5,
    TENSION_MAX: 30,
    AI_DEPLOY_TENSION: 55, // other nations move troops up once a border is this tense
    AI_DEPLOY_CHANCE: 0.3,
  };

  // Foreign nations with land within BORDER_RANGE cells of a cell, nearest first.
  PN.nationsNear = function (world, cell, own) {
    const { W, H, land, owner } = world;
    const R = PN.DEPLOY.BORDER_RANGE;
    const cx = cell % W;
    const cy = (cell / W) | 0;
    const best = {};
    for (let y = Math.max(0, cy - R); y <= Math.min(H - 1, cy + R); y++) {
      for (let x = Math.max(0, cx - R); x <= Math.min(W - 1, cx + R); x++) {
        const i = y * W + x;
        if (!land[i] || owner[i] === own) continue;
        const d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
        if (d <= R && (best[owner[i]] === undefined || d < best[owner[i]])) best[owner[i]] = d;
      }
    }
    return Object.keys(best).map((id) => ({ id: +id, dist: Math.max(1, Math.round(best[id])) })).sort((a, b) => a.dist - b.dist);
  };

  // Where may this unit go?
  //   Divisions: any passable land in their own nation.
  //   Fleets: open sea within reach of their home base.
  //   Wings: a patrol point within their range of base, not over foreign soil.
  // Returns { ok, reason } and, when ok, `near` (see top of file).
  PN.canDeploy = function (world, game, unitId, cell) {
    const { W, H, land, owner } = world;
    const no = (reason) => ({ ok: false, reason });
    const unit = world.units.find((u) => u.id === unitId);
    if (!unit) return no('No such unit');
    if (cell < 0 || cell >= W * H) return no('Outside the map');
    // Aircraft share the sky with each other, not with the ground below.
    if (world.units.some((u) => u.pos === cell && u.id !== unitId && (u.branch === 'air') === (unit.branch === 'air'))) return no('Another unit already holds this spot');
    const base = world.bases.find((b) => b.id === unit.base);
    const dist = Math.sqrt(Math.pow((cell % W) - base.x, 2) + Math.pow(((cell / W) | 0) - base.y, 2));

    if (unit.branch === 'army') {
      if (!land[cell]) return no('Divisions cannot deploy at sea');
      if (owner[cell] !== unit.nation && !PN.hostile(game, owner[cell], unit.nation)) return no('Divisions can only enter ' + world.nations[unit.nation].name + ' or a nation we are at war with');
      if (owner[cell] !== unit.nation && PN.beyondFront(world, game, unit.nation, cell)) return no('Too far behind enemy lines: divisions can only go ' + PN.BATTLE.FRONT_DEPTH + ' cells past the front');
      if (!PN.isNavigableLand(world, cell)) return no(world.river[cell] ? 'Cannot deploy in a river' : 'Too mountainous to hold');
    } else if (unit.branch === 'naval') {
      if (land[cell]) return no('Fleets deploy at sea');
      if (!world.ocean[cell]) return no('This water does not reach the open sea');
      const reach = unit.stats.speed * PN.DEPLOY.NAVAL_REACH;
      if (dist > reach) return no('Too far from ' + base.name + ' (' + Math.round(dist) + ' cells; this fleet can reach ' + reach + ')');
    } else {
      if (unit.type === 'bomber') return no('Bombers fly from their base: right-click an enemy city to bomb it');
      if (unit.rebased === game.turn) return no('Just flown in to ' + base.name + ': ready next turn');
      if (land[cell] && owner[cell] !== unit.nation && !PN.hostile(game, owner[cell], unit.nation)) return no('Wings cannot patrol the airspace of nations we are not at war with');
      if (dist > unit.stats.range) return no('Beyond range of ' + base.name + ' (' + Math.round(dist) + ' cells; range ' + unit.stats.range + ')');
    }
    return { ok: true, near: PN.nationsNear(world, cell, unit.nation) };
  };

  PN.deploy = function (world, game, unitId, cell) {
    const verdict = PN.canDeploy(world, game, unitId, cell);
    if (!verdict.ok) return false;
    const unit = world.units.find((u) => u.id === unitId);
    // Wings are re-tasked at once. Divisions and fleets are given a
    // destination and travel there over the coming turns (see battle.js),
    // setting out from their base if they were in garrison.
    if (unit.branch === 'air') {
      unit.pos = cell;
      unit.near = verdict.near;
      unit.order = null;
      return true;
    }
    if (unit.pos === null || unit.pos === undefined) {
      const base = world.bases.find((b) => b.id === unit.base);
      const start = PN.freeCellNear(world, game, unit, base.cell);
      if (start === null) return false;
      unit.pos = start;
      unit.manual = false; // fresh from garrison: free to direct itself once it arrives
      unit.near = PN.nationsNear(world, start, unit.nation);
    }
    unit.order = unit.pos === cell ? null : { type: 'move', dest: cell };
    return true;
  };

  PN.recall = function (world, unitId) {
    const unit = world.units.find((u) => u.id === unitId);
    if (!unit) return;
    unit.pos = null;
    unit.near = [];
    unit.order = null;
    unit.mission = null;
  };

  // ---- Aircraft ----
  // Wings fly from air bases. They can be moved to another of their nation's
  // air bases within ferry range, and are grounded for the rest of that turn.
  // Bombers never patrol: they are given a city to bomb (unit.mission, a city
  // cell) and raid it every turn from their base (see battle.js) until called
  // off. AA batteries (BASE_KINDS.aa) fire on enemy aircraft over the city
  // they guard.
  PN.AIR = {
    FERRY: 3, // a wing can relocate this many times its range
    AA_CITY: 3, // a battery must stand within this many cells of one of its nation's cities
    AA_RANGE: 5, // ...and fires on enemy aircraft within this many cells
    AA_ATTACK: 5,
    INTERCEPT: 6, // fighters on patrol this close to a raided city go up after the bombers
    INTERCEPTORS: 2, // most fighters that can get at one bomber
    BOMB_CITY_DEFENSE: 2, // added to HIT_BASE for a bomber's run on a city
    POP_HIT: 0.05, // share of a city's people killed or scattered by a full-strength raid that hits
    TREASURY_HIT: 8, // damage to the victim's treasury per raid that hits (scaled by strength)
    UNREST_HIT: 3,
    SCORE_RAID: 2, // war score per raid that hits
  };

  const cellDist = (W, a, b) => Math.hypot((a % W) - (b % W), ((a / W) | 0) - ((b / W) | 0));

  // Air bases a wing could move to now, with the reason each is or isn't allowed.
  PN.canRebase = function (world, game, unitId, baseId) {
    const no = (reason) => ({ ok: false, reason });
    const unit = world.units.find((u) => u.id === unitId);
    const to = world.bases.find((b) => b.id === baseId);
    if (!unit || !to) return no('No such unit or base');
    if (unit.branch !== 'air') return no('Only aircraft can relocate');
    if (to.kind !== 'air' || to.nation !== unit.nation) return no('Not one of our air bases');
    if (to.id === unit.base) return no('Already based here');
    if (unit.rebased === game.turn) return no('Already relocated this turn');
    if (PN.unitsAt(world, to.id).length + (to.producing ? 1 : 0) >= PN.BASE_KINDS.air.capacity) return no(to.name + ' is full');
    const from = world.bases.find((b) => b.id === unit.base);
    const reach = unit.stats.range * PN.AIR.FERRY;
    const d = from ? cellDist(world.W, from.cell, to.cell) : 0;
    if (d > reach) return no('Beyond ferry range (' + Math.round(d) + ' cells; this wing can fly ' + reach + ')');
    return { ok: true, dist: d };
  };

  PN.rebase = function (world, game, unitId, baseId) {
    if (!PN.canRebase(world, game, unitId, baseId).ok) return false;
    const unit = world.units.find((u) => u.id === unitId);
    PN.recall(world, unitId);
    unit.base = baseId;
    unit.rebased = game.turn;
    unit.objective = null;
    return true;
  };

  // Can this bomber be sent against the city at cityCell?
  PN.canBomb = function (world, game, unitId, cityCell) {
    const no = (reason) => ({ ok: false, reason });
    const unit = world.units.find((u) => u.id === unitId);
    const city = world.cities.find((c) => c.cell === cityCell);
    if (!unit || !city) return no('No such unit or city');
    if (unit.type !== 'bomber') return no('Only bombers attack cities');
    const victim = world.owner[city.cell];
    if (!PN.hostile(game, unit.nation, victim)) return no(victim === unit.nation ? 'One of our own cities' : 'We are not at war with ' + world.nations[victim].name);
    const base = world.bases.find((b) => b.id === unit.base);
    const d = base ? cellDist(world.W, base.cell, city.cell) : Infinity;
    if (d > unit.stats.range) return no(city.name + ' is beyond range of ' + (base ? base.name : 'its base') + ' (' + Math.round(d) + ' cells; range ' + unit.stats.range + ')');
    return { ok: true, dist: d, guns: PN.aaCovering(world, game, city.cell, unit.nation).length };
  };

  // Send a bomber against a city (or call it off with cityCell === null).
  PN.setMission = function (world, game, unitId, cityCell) {
    const unit = world.units.find((u) => u.id === unitId);
    if (!unit) return false;
    if (cityCell === null) { unit.mission = null; unit.order = null; return true; }
    if (!PN.canBomb(world, game, unitId, cityCell).ok) return false;
    unit.pos = null;
    unit.near = [];
    unit.mission = cityCell;
    unit.order = null;
    unit.manual = true;
    return true;
  };

  // Enemy cities a bomber can reach from its base, nearest first.
  PN.bombTargets = function (world, game, unit) {
    const base = world.bases.find((b) => b.id === unit.base);
    if (!base || unit.type !== 'bomber') return [];
    return world.cities
      .filter((c) => PN.hostile(game, unit.nation, world.owner[c.cell]) && cellDist(world.W, base.cell, c.cell) <= unit.stats.range)
      .map((c) => ({ city: c, dist: cellDist(world.W, base.cell, c.cell) }))
      .sort((a, b) => a.dist - b.dist);
  };

  // AA batteries hostile to `nation` whose guns reach this cell.
  PN.aaCovering = function (world, game, cell, nation) {
    return world.bases.filter((b) => b.kind === 'aa' && PN.hostile(game, b.nation, nation) && cellDist(world.W, b.cell, cell) <= PN.AIR.AA_RANGE);
  };

  // How hard nation `from` is leaning on nation `onto` with deployed forces.
  PN.pressure = function (world, from, onto) {
    let points = 0;
    let units = 0;
    for (const u of world.units) {
      if (u.nation !== from || u.pos === null || u.pos === undefined) continue;
      const n = u.near.find((x) => x.id === onto);
      if (!n) continue;
      units++;
      points += (n.dist <= PN.DEPLOY.CLOSE_RANGE ? 2 : 1) * (u.stats.attack / 6);
    }
    return { points, units };
  };

  // What the player's forces on nation x's border do to x's opinion of the
  // player: an affront, unless x is an ally, who is glad of the protection.
  PN.deployOpinion = function (world, game, x) {
    const D = PN.DEPLOY;
    const p = PN.pressure(world, game.player, x).points;
    if (!p) return 0;
    return game.policy[x].alliance ? Math.min(D.ALLY_MAX, Math.round(p * D.ALLY_PER_POINT)) : -Math.min(D.OPINION_MAX, Math.round(p * D.OPINION_PER_POINT));
  };

  // Tension added to a border by forces massed on either side of it.
  PN.deployTension = function (world, a, b) {
    const D = PN.DEPLOY;
    const points = PN.pressure(world, a, b).points + PN.pressure(world, b, a).points;
    return Math.min(D.TENSION_MAX, Math.round(points * D.TENSION_PER_POINT));
  };

  // Cells of nation a that touch nation b, worked out once per world.
  const borderCache = new WeakMap();
  function borderCells(world, a, b) {
    let table = borderCache.get(world);
    if (!table || table.version !== world.territoryVersion) {
      table = { version: world.territoryVersion };
      const { W, H, land, owner } = world;
      for (let i = 0; i < W * H; i++) {
        if (!land[i]) continue;
        for (const nb of [i - 1, i + 1, i - W, i + W]) {
          if (land[nb] && owner[nb] !== owner[i]) (table[owner[i] + '>' + owner[nb]] = table[owner[i] + '>' + owner[nb]] || []).push(i);
        }
      }
      borderCache.set(world, table);
    }
    return table[a + '>' + b] || [];
  }

  // Computer-run nations move an idle division up to their tensest border.
  PN.aiDeploy = function (world, game, n, rng, log) {
    const D = PN.DEPLOY;
    if (game.war[n.id]) return; // at war with the player: battle.js commands its divisions
    if (rng() > D.AI_DEPLOY_CHANCE) return;
    let target = -1;
    let worst = D.AI_DEPLOY_TENSION;
    for (const o of n.neighbors) {
      if (o === game.player && game.standDown[n.id] > game.turn) continue; // promised to keep away
      const t = PN.tension(game, n.id, o);
      if (t >= worst) { worst = t; target = o; }
    }
    if (target < 0) return;
    const unit = world.units.find((u) => u.nation === n.id && u.branch === 'army' && (u.pos === null || u.pos === undefined));
    const cells = borderCells(world, n.id, target);
    if (!unit || !cells.length) return;
    for (let tries = 0; tries < 20; tries++) {
      if (!PN.deploy(world, game, unit.id, rng.pick(cells))) continue;
      if (target === game.player) {
        log('tension', [n.id, target], n.name + ' Moves Troops to Our Border', 'The ' + unit.name + ' of ' + n.name + ' takes up positions on our frontier.');
      }
      return;
    }
  };
  // A wary neighbour (see PN.wariness in game.js) posts part of its army in
  // the towns facing the player, where divisions dig in and defend best, or
  // on the border itself if it has no town near it.
  PN.aiGuard = function (world, game, n, rng, wary, log) {
    const P = game.player;
    if (!wary || game.war[n.id] || game.standDown[n.id] > game.turn) return;
    if (rng() > 0.5) return;
    const army = world.units.filter((u) => u.nation === n.id && u.branch === 'army');
    const posted = army.filter((u) => u.pos !== null && u.pos !== undefined && (u.guard || u.near.some((x) => x.id === P))).length;
    if (posted >= Math.ceil(army.length * PN.WARY.GUARD_SHARE * Math.min(1, wary.ratio))) return;
    const idle = army.filter((u) => u.pos === null || u.pos === undefined);
    const unit = idle.find((u) => u.type === 'infantry') || idle[0];
    const border = borderCells(world, n.id, P);
    if (!unit || !border.length) return;
    const W = world.W;
    const step = Math.max(1, Math.floor(border.length / 60)); // a sample of the border is plenty
    const away = (c) => {
      let best = Infinity;
      for (let i = 0; i < border.length; i += step) best = Math.min(best, Math.hypot((border[i] % W) - c.x, ((border[i] / W) | 0) - c.y));
      return best;
    };
    const towns = n.cities.map((c) => ({ c, d: away(c) })).filter((t) => t.d <= PN.DEPLOY.BORDER_RANGE).sort((a, b) => a.d - b.d).map((t) => t.c);
    const spots = [];
    for (const c of towns.slice(0, 3)) {
      spots.push(c.y * W + c.x);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx || dy) spots.push((c.y + dy) * W + c.x + dx);
    }
    for (let i = 0; i < 20; i++) spots.push(rng.pick(border));
    for (const cell of spots) {
      if (cell < 0 || cell >= W * world.H || world.owner[cell] !== n.id) continue;
      if (world.units.some((u) => u.order && u.order.dest === cell)) continue; // another division is already headed there
      if (PN.deploy(world, game, unit.id, cell)) { unit.guard = true; return unit; }
    }
    return null;
  };
})((globalThis.PN = globalThis.PN || {}));
