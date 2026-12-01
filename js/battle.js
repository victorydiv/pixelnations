// War in the field: units move a limited distance each turn, fight with d20
// rolls, gain experience, capture ground, and follow standing orders so the
// player only has to decide what each unit should do next. No DOM access.
//
// Per unit:
//   unit.order   null/'hold' | 'advance' | 'retreat' | 'auto' | { type: 'move', dest }
//   unit.demolish  blow bridges behind it while retreating
//   unit.demand    next turn, call on its opponent to surrender instead of attacking
//   unit.xp        experience; every XP_PER_LEVEL is a level (see PN.LEVEL for what each is worth)
//   unit.report    what happened to it in the turn just resolved (lines of text)
// Per game:
//   game.borderLog   [{ turn, from, to, cells }] every change of territory, in order
//   game.demolished  keys of bridges that have been blown
(function (PN) {
  'use strict';

  const B = (PN.BATTLE = {
    MOVE_SCALE: 2, // cells of open ground a unit covers per turn = speed x this
    COST_ROAD: 0.8, // roads help, but not so much that armies file down them
    COST_HILLS: 1.5,
    COST_FORD: 4, // extra cost to cross a river where there is no bridge
    STRIKE_MAX: 4, // no unit strikes further than this many cells (wings: from their patrol point)
    HIT_BASE: 10, // d20 + attack must reach this + the target's defense
    DAMAGE_BASE: 12,
    DAMAGE_PER_ATTACK: 2,
    DEFEND_HILLS: 2,
    DEFEND_CITY: 2,
    VS_AIR: -5, // ground and naval fire against aircraft
    VS_RETREATING: 2,
    XP_FIGHT: 10, // for each turn spent in combat
    XP_KILL: 25, // for destroying a unit or taking its surrender
    XP_PER_LEVEL: 50,
    MAX_LEVEL: 5,
    HEAL_FIELD: 8, // strength regained per quiet turn in the field...
    HEAL_BASE: 20, // ...or in garrison
    SURRENDER_STRENGTH: 35, // a unit this weak gives up when called on by one twice as strong
    // The front: each side's divisions project strength over the ground around
    // them, and the line moves wherever the attacker clearly outweighs the defender.
    REACH: 7, // cells over which a division's strength is felt, fading with distance
    MILITIA: 2, // resistance of ground no division defends
    DOMINANCE: 1.3, // attacking strength needed per point of defending strength
    DEPTH: 4, // most rows of ground the front can move in one turn...
    DEPTH_STEP: 0.6, // ...each row needing this much more strength than the one before
    DEFEND_TERRAIN: { Hills: 2, city: 3 }, // extra resistance of hills and cities
    FRONT_COVER: 5, // cells of front each advancing division is given to push
    FRONT_DEPTH: 2, // a division may go no further than this into enemy ground beyond its own side's land
    CAPITAL_GUARD: 3, // ground this close to a capital can't be taken; reaching it undefended ends the war
    SCORE_UNIT: 6,
    SCORE_CITY: 4,
    SCORE_CELLS: 15, // captured cells per point of war score
    AI_RETREAT_BELOW: 35,
  });

  const NB8 = [[-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1], [-1, -1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [1, 1, 1.414]];
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const deployed = (u) => u.pos !== null && u.pos !== undefined;
  const dist = (world, a, b) => Math.sqrt(Math.pow((a % world.W) - (b % world.W), 2) + Math.pow(((a / world.W) | 0) - ((b / world.W) | 0), 2));

  PN.unitLevel = (u) => Math.min(B.MAX_LEVEL, Math.floor((u.xp || 0) / B.XP_PER_LEVEL));
  // What each level of experience is worth. A level 5 unit hits more often and
  // harder, is hit less often and shrugs off more of each hit, carries more
  // weight on the front line and moves faster than a green one of its type.
  PN.LEVEL = {
    HIT: 1, // + to its attack rolls, and to the roll needed to hit it
    DAMAGE: 0.08, // more damage dealt (+40% at level 5)
    ARMOR: 0.05, // less damage taken (-25% at level 5)
    FRONT: 0.1, // more weight on the front, attacking or holding (+50% at level 5)
    SPEED: 0.1, // further each turn (+50% at level 5)
  };
  const lv = (u) => PN.unitLevel(u);
  PN.levelDamage = (u) => 1 + PN.LEVEL.DAMAGE * lv(u);
  PN.levelArmor = (u) => 1 - PN.LEVEL.ARMOR * lv(u);
  PN.unitSpeed = (u) => u.stats.speed * (1 + PN.LEVEL.SPEED * lv(u));
  // "+3 to hit · +24% damage · −15% damage taken · +30% front · +30% speed"
  PN.levelText = function (u) {
    const L = PN.LEVEL;
    const k = lv(u);
    if (!k) return 'no experience bonus yet';
    const pc = (x) => Math.round(x * k * 100) + '%';
    return '+' + L.HIT * k + ' to hit · +' + L.HIT * k + ' harder to hit · +' + pc(L.DAMAGE) + ' damage · −' + pc(L.ARMOR) + ' damage taken · +' + pc(L.FRONT) + ' on the front · +' + pc(L.SPEED) + ' speed';
  };
  // Two nations are hostile only if one is the player and they are at war.
  // Two nations are hostile if they are at war: the player with an enemy
  // (game.war), or two computer-run nations with each other (game.aiWars, see war.js).
  const pairKey = (a, b) => Math.min(a, b) + '-' + Math.max(a, b);
  PN.hostile = (game, a, b) => a !== b && a >= 0 && b >= 0 && !!game.war && ((a === game.player && !!game.war[b]) || (b === game.player && !!game.war[a]) || (!!game.aiWars && !!game.aiWars[pairKey(a, b)]));

  // Every war being fought: { key, a, b, war, mine }. a is the side whose view the
  // score takes (the player in the player's wars, the attacker in the others).
  PN.wars = function (game) {
    const out = [];
    for (const k of Object.keys(game.war || {})) out.push({ key: pairKey(game.player, +k), a: game.player, b: +k, war: game.war[k], mine: true });
    for (const k of Object.keys(game.aiWars || {})) { const w = game.aiWars[k]; out.push({ key: k, a: w.a, b: w.b, war: w, mine: false }); }
    return out;
  };
  // Score the war between winner and loser: amount in the winner's favour.
  function credit(game, score, winner, loser, amount) {
    const key = pairKey(winner, loser);
    const w = PN.wars(game).find((x) => x.key === key);
    if (!w) return;
    score[key] = (score[key] || 0) + (winner === w.a ? amount : -amount);
  }
  const note = (notes, a, b, line) => (notes[pairKey(a, b)] = notes[pairKey(a, b)] || []).push(line);
  PN.warPairKey = pairKey;

  // ---- Bridges and rivers ----
  function bridgeKey(b) {
    return b.pins.length === 1 ? 'c' + b.cell : Math.min(b.pins[2], b.pins[3]) + ':' + Math.max(b.pins[2], b.pins[3]);
  }
  function bridgeKeys(world) {
    if (!world.bridgeKeys) world.bridgeKeys = new Set(world.bridges.map(bridgeKey));
    return world.bridgeKeys;
  }
  // If stepping from one cell to the next crosses a river, the key of that crossing.
  function crossing(world, from, to) {
    const { W, river, down } = world;
    if (river[to] && !river[from]) return 'c' + to;
    if (river[from] || river[to]) return null;
    const dx = (to % W) - (from % W);
    const dy = ((to / W) | 0) - ((from / W) | 0);
    if (dx && dy) {
      const c1 = from + dx;
      const c2 = from + dy * W;
      if (river[c1] && river[c2] && (down[c1] === c2 || down[c2] === c1)) return Math.min(c1, c2) + ':' + Math.max(c1, c2);
    }
    return null;
  }
  function demolish(world, game, key) {
    if (!bridgeKeys(world).has(key)) return false;
    world.bridgeKeys.delete(key);
    world.bridges = world.bridges.filter((b) => bridgeKey(b) !== key);
    game.demolished.push(key);
    return true;
  }
  // A bridge lost to a flood or an earthquake (see disasters.js); recorded like a blown one.
  PN.washOutBridge = (world, game, b) => demolish(world, game, bridgeKey(b));

  // ---- Rebuilding bridges ----
  // Whoever holds the ground a lost bridge stood on can pay to rebuild it,
  // unless enemy forces are close enough to stop the work.
  //   game.bridgeWorks[]  { key, nation, turnsLeft }
  PN.BRIDGE = {
    COST: { highway: 40, road: 25 },
    TURNS: { highway: 3, road: 2 },
    ENEMY_NEAR: 3, // no work while hostile forces are within this many cells
    AI_CHANCE: 0.3, // computer-run nations start one rebuild this often, if they can afford it twice over
  };
  const bridgeCost = (b) => PN.BRIDGE.COST[b.kind] || PN.BRIDGE.COST.road;
  const bridgeTurns = (b) => PN.BRIDGE.TURNS[b.kind] || PN.BRIDGE.TURNS.road;

  // Every lost bridge (optionally only those on one nation's ground), with its rebuilding, if any.
  PN.lostBridges = function (world, game, nation) {
    if (!game || !game.demolished || !world.bridges0) return [];
    const out = [];
    const seen = new Set();
    for (const key of game.demolished) {
      if (seen.has(key)) continue;
      seen.add(key);
      const b = world.bridges0.find((x) => bridgeKey(x) === key);
      if (!b || bridgeKeys(world).has(key)) continue;
      const owner = world.owner[b.cell];
      if (nation !== undefined && owner !== nation) continue;
      out.push({ key, bridge: b, owner, name: 'the ' + (b.kind === 'highway' ? 'highway' : 'road') + ' bridge ' + bridgePlace(world, b), cost: bridgeCost(b), turns: bridgeTurns(b), works: (game.bridgeWorks || []).find((w) => w.key === key) || null });
    }
    return out;
  };

  // "north of Zarergrad": two lost bridges by the same town can still be told apart.
  function bridgePlace(world, b) {
    let best = null;
    let bestD = Infinity;
    for (const c of world.cities) {
      const d = Math.hypot(c.x - b.x, c.y - b.y);
      if (d < bestD) { bestD = d; best = c; }
    }
    if (!best) return 'on the ' + (b.kind === 'highway' ? 'highway' : 'road');
    if (bestD < 1.5) return 'in ' + best.name;
    const dirs = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
    return dirs[(Math.round(Math.atan2(b.y - best.y, b.x - best.x) / (Math.PI / 4)) + 8) % 8] + ' of ' + best.name;
  }

  function enemyNear(world, game, nation, cell) {
    const R = PN.BRIDGE.ENEMY_NEAR;
    return world.units.some((u) => deployed(u) && PN.hostile(game, nation, u.nation) && dist(world, u.pos, cell) <= R);
  }

  PN.canRebuildBridge = function (world, game, nation, key) {
    const no = (reason) => ({ ok: false, reason });
    const lost = PN.lostBridges(world, game).find((l) => l.key === key);
    if (!lost) return no('That bridge is standing');
    if (lost.owner !== nation) return no('The ground it stood on is held by ' + world.nations[lost.owner].name);
    if (lost.works) return no('Already being rebuilt — ' + lost.works.turnsLeft + (lost.works.turnsLeft === 1 ? ' turn' : ' turns') + ' to go');
    if (enemyNear(world, game, nation, lost.bridge.cell)) return no('Enemy forces are too close for work to begin');
    if (game.treasury[nation] < lost.cost) return no('Costs ' + lost.cost + ' — the treasury holds ' + game.treasury[nation]);
    return { ok: true, lost };
  };

  PN.rebuildBridge = function (world, game, nation, key) {
    const v = PN.canRebuildBridge(world, game, nation, key);
    if (!v.ok) return false;
    game.treasury[nation] -= v.lost.cost;
    game.bridgeWorks.push({ key, nation, turnsLeft: v.lost.turns });
    return true;
  };

  function restoreBridge(world, game, key) {
    const b = world.bridges0.find((x) => bridgeKey(x) === key);
    if (!b || bridgeKeys(world).has(key)) return false;
    world.bridges.push(b);
    world.bridgeKeys.add(key);
    game.demolished = game.demolished.filter((k) => k !== key);
    return true;
  }

  // Each turn: works go on (or are abandoned if the ground changes hands or
  // the enemy arrives), and computer-run nations decide whether to rebuild.
  PN.bridgeTurn = function (world, game, rng, log) {
    const P = game.player;
    const keep = [];
    for (const w of game.bridgeWorks) {
      const lost = PN.lostBridges(world, game).find((l) => l.key === w.key);
      if (!lost) continue;
      if (lost.owner !== w.nation) {
        if (w.nation === P) log('war', [P], 'Bridge Works Abandoned', 'We lose the ground at ' + lost.name + ' and work on rebuilding it stops.');
        continue;
      }
      if (enemyNear(world, game, w.nation, lost.bridge.cell)) { keep.push(w); continue; } // work halts under fire
      if (--w.turnsLeft > 0) { keep.push(w); continue; }
      restoreBridge(world, game, w.key);
      if (w.nation === P) log('military', [P], 'Bridge Reopens Near ' + nearestCityName(world, lost.bridge.cell), 'Engineers finish rebuilding ' + lost.name + '. Traffic and troops can cross again.');
    }
    game.bridgeWorks = keep;
    for (const n of world.nations) {
      if (n.id === P || game.bridgeWorks.some((w) => w.nation === n.id) || rng() > PN.BRIDGE.AI_CHANCE) continue;
      const lost = PN.lostBridges(world, game, n.id).filter((l) => !l.works && game.treasury[n.id] >= l.cost * 2);
      if (lost.length) PN.rebuildBridge(world, game, n.id, rng.pick(lost).key);
    }
  };

  // ---- Movement ----
  // Divisions cross passable land of their own nation or one they are at war
  // with; fleets keep to the open sea. Wings don't march: they are re-tasked
  // instantly within range of their base (see deploy.js).
  // Enemy ground counts only up to FRONT_DEPTH cells past the land its side
  // holds, so divisions can't slip behind the lines: they have to push the
  // front forward. A division in retreat may go wherever it must to get home.
  function passable(world, game, unit, cell) {
    if (unit.branch === 'naval') return !world.land[cell] && world.ocean[cell] === 1;
    if (!world.land[cell] || PN.TERRAIN(world.height[cell]) === 'Mountains') return false;
    const o = world.owner[cell];
    if (o === unit.nation) return true;
    if (!PN.hostile(game, o, unit.nation)) return false;
    return unit.order === 'retreat' || frontReach(world, game, unit.nation)[cell] <= B.FRONT_DEPTH;
  }
  PN.unitCanEnter = passable;

  // For each cell, how many steps it lies into enemy ground from land nation
  // `nation` holds (255 = further than FRONT_DEPTH). Worked out once per
  // nation for each state of the borders and wars.
  const reachCache = new Map();
  function frontReach(world, game, nation) {
    const wars = PN.wars(game).map((w) => w.key).join(',');
    const hit = reachCache.get(nation);
    if (hit && hit.world === world && hit.version === world.territoryVersion && hit.wars === wars && hit.owner === world.owner) return hit.d;
    const { W, land, owner } = world;
    const N = owner.length;
    const d = new Uint8Array(N).fill(255);
    let edge = [];
    for (let i = 0; i < N; i++) if (land[i] && owner[i] === nation) { d[i] = 0; edge.push(i); }
    for (let k = 1; k <= B.FRONT_DEPTH; k++) {
      const next = [];
      for (const i of edge) {
        for (const n of [i - 1, i + 1, i - W, i + W]) {
          if (n < 0 || n >= N || d[n] !== 255 || !land[n] || !PN.hostile(game, owner[n], nation)) continue;
          d[n] = k;
          next.push(n);
        }
      }
      edge = next;
    }
    reachCache.set(nation, { world, version: world.territoryVersion, wars, owner: world.owner, d });
    return d;
  }
  PN.beyondFront = (world, game, nation, cell) => frontReach(world, game, nation)[cell] > B.FRONT_DEPTH;

  function stepCost(world, unit, from, to, length) {
    if (unit.branch === 'naval') return length;
    let c = length * (world.road[to] ? B.COST_ROAD : PN.TERRAIN(world.height[to]) === 'Hills' ? B.COST_HILLS : 1);
    const k = crossing(world, from, to);
    if (k && !bridgeKeys(world).has(k)) c += B.COST_FORD;
    return c;
  }

  let gBuf = null;
  let prevBuf = null;
  // Cheapest route from the unit to a goal cell (A*). Returns the cells to
  // step through, not including where it stands, or null if there is no way.
  PN.findPath = function (world, game, unit, goal) {
    const { W, H } = world;
    const N = W * H;
    const start = unit.pos;
    if (start === goal) return [];
    if (!passable(world, game, unit, goal)) return null;
    if (!gBuf || gBuf.length !== N) { gBuf = new Float64Array(N); prevBuf = new Int32Array(N); }
    gBuf.fill(Infinity);
    const gx = goal % W;
    const gy = (goal / W) | 0;
    const h = (c) => 0.5 * Math.sqrt(Math.pow((c % W) - gx, 2) + Math.pow(((c / W) | 0) - gy, 2));
    const heap = new PN.MinHeap();
    gBuf[start] = 0;
    prevBuf[start] = -1;
    heap.push([h(start), start, 0]);
    let expanded = 0;
    while (heap.size) {
      const [, i, gi] = heap.pop();
      if (gi > gBuf[i]) continue;
      if (i === goal) {
        const path = [];
        for (let c = goal; c !== start; c = prevBuf[c]) path.push(c);
        return path.reverse();
      }
      if (++expanded > 40000) return null;
      const x = i % W;
      const y = (i / W) | 0;
      for (const [dx, dy, len] of NB8) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const nb = ny * W + nx;
        if (!passable(world, game, unit, nb)) continue;
        const nd = gi + stepCost(world, unit, i, nb, len);
        if (nd < gBuf[nb]) { gBuf[nb] = nd; prevBuf[nb] = i; heap.push([nd + h(nb), nb, nd]); }
      }
    }
    return null;
  };

  // How many bridges a unit would cross on its way back to base.
  PN.bridgesOnRetreat = function (world, game, unit) {
    const goal = homeCell(world, unit);
    const path = goal === null || !deployed(unit) ? null : PN.findPath(world, game, unit, goal);
    if (!path) return 0;
    let count = 0;
    let at = unit.pos;
    for (const c of path) {
      const k = crossing(world, at, c);
      if (k && bridgeKeys(world).has(k)) count++;
      at = c;
    }
    return count;
  };

  function homeCell(world, unit) {
    const base = world.bases.find((b) => b.id === unit.base);
    if (base) return base.cell;
    return unit.branch === 'army' ? world.nations[unit.nation].capital.cell : null;
  }

  // A free cell at or beside the given one where the unit can stand.
  PN.freeCellNear = function (world, game, unit, cell) {
    const { W, H } = world;
    const taken = new Set(world.units.filter((u) => deployed(u) && u.branch !== 'air').map((u) => u.pos)); // aircraft fly over
    const probe = Object.assign({}, unit, { pos: cell });
    for (let r = 0; r <= 4; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = (cell % W) + dx;
          const y = ((cell / W) | 0) + dy;
          if (x < 0 || y < 0 || x >= W || y >= H) continue;
          const c = y * W + x;
          if (!taken.has(c) && passable(world, game, probe, c)) return c;
        }
      }
    }
    return null;
  };

  // Who can shoot at whom. Bombers attack only cities (see raids); fighters attack anything.
  const canFight = (a, t) => (a.type === 'bomber' || t.type === 'bomber' ? false : a.branch === 'army' ? t.branch !== 'naval' : true);
  const strikeRange = (u) => (u.branch === 'air' ? B.STRIKE_MAX : Math.min(B.STRIKE_MAX, Math.max(1.5, u.stats.range)));

  function enemiesOf(world, game, unit) {
    return world.units.filter((t) => deployed(t) && PN.hostile(game, unit.nation, t.nation));
  }

  // Where a unit under orders is trying to get to this turn (or null to stay).
  function goalFor(world, game, unit) {
    const o = unit.order;
    if (!o || o === 'hold') return null;
    if (o.type === 'move') return o.dest;
    if (o === 'auto') return unit.objective ? unit.objective.goal : null;
    if (o === 'retreat') return homeCell(world, unit);
    if (o === 'advance' && unit.branch === 'army') return unit.frontGoal === undefined ? null : unit.frontGoal;
    if (o === 'advance') {
      let best = null;
      let bestD = 30;
      for (const t of enemiesOf(world, game, unit)) {
        if (t.branch === 'air' || (unit.branch === 'naval') !== (t.branch === 'naval')) continue;
        const d = dist(world, unit.pos, t.pos);
        if (d < bestD) { bestD = d; best = t.pos; }
      }
      if (best !== null || unit.branch !== 'army') return best;
      bestD = Infinity;
      for (const c of world.cities) {
        if (!PN.hostile(game, unit.nation, world.owner[c.cell])) continue;
        const d = dist(world, unit.pos, c.cell);
        if (d < bestD) { bestD = d; best = c.cell; }
      }
      return best;
    }
    return null;
  }

  // Move one unit as far along its route as its speed allows this turn.
  function march(world, game, unit, notes, fx) {
    const goal = goalFor(world, game, unit);
    if (goal === null || goal === undefined) return;
    const inContact = () => enemiesOf(world, game, unit).some((t) => t.branch !== 'air' && (unit.branch === 'naval') === (t.branch === 'naval') && dist(world, unit.pos, t.pos) <= 1.5);
    if (unit.order !== 'retreat' && inContact()) return; // already face to face
    const path = PN.findPath(world, game, unit, goal);
    if (!path) {
      if (unit.order && unit.order.type === 'move') unit.order = null;
      if (unit.order === 'auto') unit.objective = null; // no way there: choose again next turn
      return;
    }
    const taken = new Set(world.units.filter((u) => deployed(u) && u.id !== unit.id && u.branch !== 'air').map((u) => u.pos));
    let left = PN.unitSpeed(unit) * B.MOVE_SCALE;
    const route = [unit.pos]; // for the turn's animation (see fx.js)
    let moved = 0;
    for (const c of path) {
      const length = (c % world.W) !== (unit.pos % world.W) && ((c / world.W) | 0) !== ((unit.pos / world.W) | 0) ? 1.414 : 1;
      const cost = stepCost(world, unit, unit.pos, c, length);
      if (taken.has(c) || (cost > left && moved > 0)) break;
      const k = crossing(world, unit.pos, c);
      unit.pos = c;
      route.push(c);
      left -= cost;
      moved++;
      if (unit.order === 'retreat' && unit.demolish && k && demolish(world, game, k)) {
        notes.push((unit.nation === game.player ? 'The ' + unit.name + ' blows' : world.nations[unit.nation].name + "'s " + unit.name + ' blows') + ' a bridge behind it.');
      }
      if (left <= 0 || (unit.order !== 'retreat' && inContact())) break;
    }
    unit.near = PN.nationsNear(world, unit.pos, unit.nation);
    if (fx && route.length > 1) fx.paths[unit.id] = route;
    const home = homeCell(world, unit);
    if (unit.order === 'retreat' && home !== null && dist(world, unit.pos, home) <= 1.5) {
      if (fx) fx.ghosts.push(PN.fxGhost(unit, 'garrison'));
      unit.pos = null; // back in garrison
      unit.near = [];
      unit.order = null;
      unit.demolish = false;
    } else if (unit.order && unit.order.type === 'move' && unit.pos === unit.order.dest) {
      unit.order = null;
    }
  }

  // ---- Territory ----
  // Remember the map as generated, so a new game or a replay can start from it.
  PN.resetBattleState = function (world) {
    if (!world.owner0) {
      world.owner0 = Int16Array.from(world.owner);
      world.bridges0 = world.bridges.slice();
      PN.resetRegimes(world); // records each government as generated
      PN.resetCapitals(world); // ...and each capital (see surrender.js)
      PN.resetDisasters(world); // ...and each city's population
      return;
    }
    world.owner.set(world.owner0);
    world.bridges = world.bridges0.slice();
    world.bridgeKeys = null;
    PN.resetRegimes(world); // governments overthrown in play are restored too (see covert.js)
    PN.resetCapitals(world); // ...and capitals moved after a surrender (see surrender.js)
    PN.resetDisasters(world); // cities emptied by disasters fill up again (see disasters.js)
    PN.refreshTerritory(world, null);
  };

  // Who owned every cell at the end of a given turn.
  PN.ownerAt = function (world, game, turn) {
    const owner = Int16Array.from(world.owner0);
    for (const e of game.borderLog) {
      if (e.turn > turn) break;
      for (const c of e.cells) owner[c] = e.to;
    }
    return owner;
  };

  // Put a loaded game's border changes and blown bridges back onto the map.
  PN.restoreBattleState = function (world, game) {
    world.owner.set(PN.ownerAt(world, game, Infinity));
    PN.restoreRegimes(world, game);
    PN.restoreCapitals(world, game);
    for (const key of game.demolished) {
      bridgeKeys(world).delete(key);
      world.bridges = world.bridges.filter((b) => bridgeKey(b) !== key);
    }
    PN.refreshTerritory(world, game);
  };

  // Recompute everything that depends on who owns which cell: sizes,
  // neighbours, label positions, which nation each city belongs to, and each
  // nation's peoples, minorities, built-in unrest and claims.
  PN.refreshTerritory = function (world, game) {
    const { W, H, land, owner, nations } = world;
    const N = W * H;
    const area = nations.map(() => 0);
    const border = nations.map(() => new Map());
    const box = nations.map(() => ({ x0: W, y0: H, x1: 0, y1: 0 }));
    let total = 0;
    for (let i = 0; i < N; i++) {
      if (!land[i]) continue;
      const o = owner[i];
      const x = i % W;
      const y = (i / W) | 0;
      area[o]++;
      total++;
      const b = box[o];
      if (x < b.x0) b.x0 = x;
      if (x > b.x1) b.x1 = x;
      if (y < b.y0) b.y0 = y;
      if (y > b.y1) b.y1 = y;
      for (const nb of [i + 1, i + W]) {
        if (!land[nb] || owner[nb] === o) continue;
        const p = owner[nb];
        border[o].set(p, (border[o].get(p) || 0) + 1);
        border[p].set(o, (border[p].get(o) || 0) + 1);
      }
    }

    // Label anchor: the point in each nation furthest from its own edge.
    const depth = new Uint16Array(N);
    const queue = new Int32Array(N);
    let head = 0;
    let tail = 0;
    for (let i = 0; i < N; i++) {
      if (!land[i]) continue;
      const o = owner[i];
      if (owner[i - 1] !== o || owner[i + 1] !== o || owner[i - W] !== o || owner[i + W] !== o) { depth[i] = 1; queue[tail++] = i; }
    }
    const anchor = nations.map((n) => ({ cell: n.capital.cell, depth: 0 }));
    while (head < tail) {
      const i = queue[head++];
      const o = owner[i];
      if (depth[i] > anchor[o].depth) anchor[o] = { cell: i, depth: depth[i] };
      for (const nb of [i - 1, i + 1, i - W, i + W]) {
        if (land[nb] && owner[nb] === o && depth[nb] === 0) { depth[nb] = depth[i] + 1; queue[tail++] = nb; }
      }
    }

    const rank = { capital: 0, city: 1, town: 2 };
    for (const c of world.cities) {
      c.nation = owner[c.cell];
      // A city is a capital while a nation still holding land governs from it: the
      // capital of a nation that has joined another (union.js) or given it up in
      // surrender (surrender.js) is just a city now, and a nation's new seat is promoted.
      if (c.kind0 === undefined) c.kind0 = c.kind;
      c.kind = nations.some((n) => n.capital.cell === c.cell && area[n.id]) ? 'capital' : c.kind0 === 'capital' ? 'city' : c.kind0;
    }
    for (const n of nations) {
      n.area = area[n.id];
      n.share = area[n.id] / total;
      n.borderLength = border[n.id];
      n.neighbors = [...border[n.id].keys()].sort((a, b) => border[n.id].get(b) - border[n.id].get(a));
      if (area[n.id]) n.bbox = box[n.id];
      let left = anchor[n.id].cell;
      let right = left;
      while (owner[left - 1] === n.id) left--;
      while (owner[right + 1] === n.id) right++;
      n.label = { x: ((left + right) / 2) % W, y: (anchor[n.id].cell / W) | 0, depth: anchor[n.id].depth, run: right - left + 1 };
      n.cities = world.cities.filter((c) => c.nation === n.id).sort((a, b) => rank[a.kind] - rank[b.kind] || b.population - a.population);
      // Nations that have just become neighbours need a tension to track.
      if (game) {
        for (const o of n.neighbors) {
          const key = Math.min(n.id, o) + '-' + Math.max(n.id, o);
          if (game.tension[key] === undefined) game.tension[key] = PN.tensionBaseline(world, n.id, o, game);
        }
      }
    }
    PN.refreshPeoples(world);
    for (const u of world.units) if (deployed(u)) u.near = PN.nationsNear(world, u.pos, u.nation);
    world.territoryVersion = (world.territoryVersion || 0) + 1;
  };

  // Pockets: land of a nation at war that the enemy's advance has severed from
  // its capital. A pocket falls to the enemy if it is smaller than the part
  // still joined to the capital and no division of its own is defending it.
  // Only land bordering ground lost in this war counts, so islands and other
  // exclaves a nation has always had are safe.
  function pockets(world, game) {
    const { W, H, land, owner } = world;
    const out = [];
    const flood = (start, nation, seen) => {
      const cells = [start];
      seen[start] = 1;
      for (let k = 0; k < cells.length; k++) {
        const i = cells[k];
        for (const nb of [i - 1, i + 1, i - W, i + W]) {
          if (nb >= 0 && nb < W * H && !seen[nb] && land[nb] && owner[nb] === nation) { seen[nb] = 1; cells.push(nb); }
        }
      }
      return cells;
    };
    for (const w of PN.wars(game)) {
      for (const [victim, captor] of [[w.b, w.a], [w.a, w.b]]) {
        const cap = world.nations[victim].capital.cell;
        if (owner[cap] !== victim) continue;
        const seen = new Uint8Array(W * H);
        const main = flood(cap, victim, seen).length;
        const defenders = new Set(world.units.filter((u) => u.nation === victim && u.branch === 'army' && deployed(u)).map((u) => u.pos));
        for (const e of game.borderLog) {
          if (e.turn < w.war.since || e.from !== victim || e.to !== captor) continue;
          for (const c of e.cells) {
            if (owner[c] !== captor) continue;
            for (const nb of [c - 1, c + 1, c - W, c + W]) {
              if (nb < 0 || nb >= W * H || seen[nb] || !land[nb] || owner[nb] !== victim) continue;
              const cells = flood(nb, victim, seen);
              if (cells.length < main && !cells.some((p) => defenders.has(p))) out.push({ from: victim, to: captor, cells });
            }
          }
        }
      }
    }
    return out;
  }

  // ---- The front ----
  // How hard each division hits (attacking) or holds (defending).
  function punch(u, attacking) {
    const base = attacking ? u.stats.attack : u.stats.defense;
    return base * (1 + PN.LEVEL.FRONT * PN.unitLevel(u)) * (u.stats.strength / 100);
  }
  const pushing = (u) => u.order === 'advance' || u.order === 'auto' || (u.order && u.order.type === 'move');

  // Strength nation `side` brings to bear on every cell: attacking (only its
  // divisions on the move) or defending (all but those in retreat).
  function field(world, side, attacking) {
    const { W, H } = world;
    const f = new Float32Array(W * H);
    const R = B.REACH;
    for (const u of world.units) {
      if (u.nation !== side || u.branch !== 'army' || !deployed(u) || u.order === 'retreat') continue;
      if (attacking && !pushing(u)) continue;
      const p = punch(u, attacking);
      const ux = u.pos % W;
      const uy = (u.pos / W) | 0;
      for (let y = Math.max(0, uy - R); y <= Math.min(H - 1, uy + R); y++) {
        for (let x = Math.max(0, ux - R); x <= Math.min(W - 1, ux + R); x++) {
          const d = Math.sqrt((x - ux) * (x - ux) + (y - uy) * (y - uy));
          if (d <= R) f[y * W + x] += p * (1 - d / (R + 1));
        }
      }
    }
    return f;
  }

  // Where nation a pushes into nation b this turn. The front moves a row at a
  // time from the existing border, so the line stretches rather than being
  // tunnelled through; then notches left in it are filled.
  function pushFront(world, game, a, b, atk, def, held) {
    const { W, land, owner } = world;
    const cap = world.nations[b].capital.cell;
    const cityAt = new Set(world.cities.map((c) => c.cell));
    const nb4 = (i) => [i - 1, i + 1, i - W, i + W];
    const takeable = (c) => land[c] && owner[c] === b && !held.has(c) && dist(world, c, cap) > B.CAPITAL_GUARD;
    const resist = (c) => B.MILITIA + def[c] * B.DOMINANCE + (B.DEFEND_TERRAIN[PN.TERRAIN(world.height[c])] || 0) + (cityAt.has(c) ? B.DEFEND_TERRAIN.city : 0);
    const taken = [];
    let edge = null; // cells of a's that may push on: the whole border at first, then the row just taken
    for (let k = 0; k < B.DEPTH; k++) {
      const need = 1 + k * B.DEPTH_STEP;
      const row = new Set();
      if (edge === null) {
        for (let i = W; i < owner.length - W; i++) {
          if (!takeable(i) || atk[i] <= 0) continue;
          if (nb4(i).some((n) => land[n] && owner[n] === a)) row.add(i);
        }
      } else {
        for (const c of edge) for (const n of nb4(c)) if (takeable(n)) row.add(n);
      }
      const won = [...row].filter((c) => atk[c] >= resist(c) * need);
      if (!won.length) break;
      for (const c of won) owner[c] = a;
      taken.push(...won);
      edge = won;
    }
    if (!taken.length) return taken;
    // Straighten the line: enemy ground mostly surrounded by what we took goes too.
    for (let pass = 0; pass < 2; pass++) {
      const fill = [];
      for (const c of taken) {
        for (const n of nb4(c)) {
          if (!takeable(n)) continue;
          if (nb4(n).filter((m) => land[m] && owner[m] === a).length >= 3) fill.push(n);
        }
      }
      for (const c of new Set(fill)) { owner[c] = a; taken.push(c); }
    }
    return taken;
  }

  // Each war's fronts move where one side outweighs the other.
  function capture(world, game, notes, score, falls) {
    const { W, land, owner } = world;
    const batches = {};
    // A division holds the ground it stands on.
    const held = new Set(world.units.filter((u) => u.branch === 'army' && deployed(u)).map((u) => u.pos));
    for (const w of PN.wars(game)) {
      const fields = {};
      for (const n of [w.a, w.b]) fields[n] = { atk: field(world, n, true), def: field(world, n, false) };
      // Both sides push from the border as it stood at the start of the turn.
      const before = Int16Array.from(owner);
      const ab = pushFront(world, game, w.a, w.b, fields[w.a].atk, fields[w.b].def, held);
      const now = Int16Array.from(owner);
      owner.set(before);
      const ba = pushFront(world, game, w.b, w.a, fields[w.b].atk, fields[w.a].def, held);
      for (const c of ab) owner[c] = now[c];
      if (ab.length) batches[w.b + '>' + w.a] = ab;
      if (ba.length) batches[w.a + '>' + w.b] = ba;
    }
    const keys = Object.keys(batches);
    for (const key of keys) {
      const [from, to] = key.split('>').map(Number);
      game.borderLog.push({ turn: game.turn, from, to, cells: batches[key] });
      credit(game, score, to, from, batches[key].length / B.SCORE_CELLS);
      note(notes, from, to, (to === game.player ? 'We take ' : world.nations[to].name + ' takes ') + batches[key].length + ' cells of ' + (to === game.player ? world.nations[from].name + "'s" : from === game.player ? 'our' : world.nations[from].name + "'s") + ' territory.');
    }
    // Ground cut off from its capital falls to whoever cut it off.
    const cut = pockets(world, game);
    const severed = {};
    for (const p of cut) {
      for (const c of p.cells) owner[c] = p.to;
      game.borderLog.push({ turn: game.turn, from: p.from, to: p.to, cells: p.cells, cause: 'cutoff' });
      severed[p.from + '>' + p.to] = (severed[p.from + '>' + p.to] || 0) + p.cells.length;
    }
    for (const key of Object.keys(severed)) {
      const [from, to] = key.split('>').map(Number);
      credit(game, score, to, from, severed[key] / B.SCORE_CELLS);
      note(notes, from, to, to === game.player
        ? 'Cut off from ' + world.nations[from].capital.name + ', a further ' + severed[key] + ' cells of ' + world.nations[from].name + ' fall to us without a fight.'
        : world.nations[to].name + ' cuts ' + severed[key] + ' cells of ' + (from === game.player ? 'our' : world.nations[from].name + "'s") + ' territory off from ' + (from === game.player ? 'the' : 'its') + ' capital, and they are lost.');
    }
    if (!keys.length && !cut.length) return;
    // Cities and bases go with the ground they stand on.
    for (const c of world.cities) {
      if (c.nation === owner[c.cell]) continue;
      const taker = owner[c.cell];
      credit(game, score, taker, c.nation, B.SCORE_CITY);
      note(notes, taker, c.nation, c.name + ' falls to ' + (taker === game.player ? 'our forces' : world.nations[taker].name) + '.');
      if (falls) (falls[pairKey(taker, c.nation)] = falls[pairKey(taker, c.nation)] || []).push({ city: c.name, to: taker, from: c.nation });
    }
    for (const b of world.bases.slice()) {
      let lost = false;
      if (b.kind === 'naval') {
        lost = !NB8.some(([dx, dy]) => land[b.cell + dy * W + dx] && owner[b.cell + dy * W + dx] === b.nation);
      } else lost = owner[b.cell] !== b.nation;
      if (!lost) continue;
      // Whoever took the ground (for a naval base, whoever holds the shore beside it).
      let taker = owner[b.cell];
      if (taker < 0 || taker === b.nation) for (const [dx, dy] of NB8) { const o = owner[b.cell + dy * W + dx]; if (land[b.cell + dy * W + dx] && o >= 0 && o !== b.nation) { taker = o; break; } }
      if (taker >= 0 && taker !== b.nation) note(notes, b.nation, taker, (b.nation === game.player ? 'We lose' : world.nations[b.nation].name + ' loses') + ' the ' + b.name + ' and everything in it.');
      PN.removeBase(world, b.id);
    }
    PN.refreshTerritory(world, game);
  }

  // ---- Combat ----
  const label = (world, game, u) => (u.nation === game.player ? 'our ' : world.nations[u.nation].name + "'s ") + u.name;

  function defenseBonus(world, t) {
    if (t.branch !== 'army') return 0;
    return (PN.TERRAIN(world.height[t.pos]) === 'Hills' ? B.DEFEND_HILLS : 0) + (world.cities.some((c) => c.cell === t.pos) ? B.DEFEND_CITY : 0);
  }

  // ---- Air defence and bombing ----
  // An AA battery, dressed as a unit so it can take part in combat and its animation.
  PN.aaGun = (k) => ({ id: 'aa' + k.id, nation: k.nation, name: k.name, pos: k.cell, type: 'aa', branch: 'aa', stats: { attack: PN.AIR.AA_ATTACK, strength: 100, defense: 0 }, xp: 0, near: [], report: [] });

  // One attack roll by a unit or gun against an aircraft.
  function aaShot(world, game, rng, a, target) {
    const d20 = 1 + rng.int(20);
    const mod = a.stats.attack + PN.unitLevel(a) * PN.LEVEL.HIT;
    const need = B.HIT_BASE + target.stats.defense + PN.unitLevel(target) * PN.LEVEL.HIT;
    const hit = d20 === 20 || (d20 !== 1 && d20 + mod >= need);
    const dmg = hit ? Math.round((B.DAMAGE_BASE + B.DAMAGE_PER_ATTACK * a.stats.attack) * (0.5 + a.stats.strength / 200) * PN.levelDamage(a) * PN.levelArmor(target)) * (d20 === 20 ? 2 : 1) : 0;
    const said = label(world, game, a) + ' fires on ' + label(world, game, target) + ' (' + d20 + (mod >= 0 ? '+' : '−') + Math.abs(mod) + ' against ' + need + ')' + (hit ? (d20 === 20 ? ': a critical hit for ' : ': hits for ') + dmg + '.' : ': misses.');
    return { hit, crit: hit && d20 === 20, dmg, line: said.charAt(0).toUpperCase() + said.slice(1) };
  }

  // Which city a self-directed bomber should raid: big, important and lightly defended, not too far.
  function pickRaid(world, game, u) {
    let best = null;
    let bestV = 0;
    for (const { city, dist: d } of PN.bombTargets(world, game, u)) {
      const guns = PN.aaCovering(world, game, city.cell, u.nation).length;
      const v = (city.population / 10000 + (city.kind === 'capital' ? 6 : city.kind === 'city' ? 3 : 1)) / (1 + 1.5 * guns) / (1 + d / 30);
      if (v > bestV) { bestV = v; best = city.cell; }
    }
    return best;
  }

  // Bombers fly from their bases to the cities they have been sent against.
  // On the way in, enemy fighters patrolling nearby and AA batteries around
  // the city take their shots; those that get through bomb it.
  function raids(world, game, rng, notes, score, fx, fought) {
    const A = PN.AIR;
    const P = game.player;
    for (const b of world.units.slice()) {
      if (b.type !== 'bomber' || b.mission === null || b.mission === undefined) continue;
      const city = world.cities.find((c) => c.cell === b.mission);
      const base = world.bases.find((x) => x.id === b.base);
      if (!city || !base || !PN.canBomb(world, game, b.id, city.cell).ok) {
        if (b.nation === P && city) game.log.push({ turn: game.turn, kind: 'war', nations: [P], headline: 'Raids on ' + city.name + ' Called Off', text: 'The ' + b.name + ' can no longer reach ' + city.name + ' as an enemy city, and stands down.' });
        b.mission = null;
        continue;
      }
      if (b.rebased === game.turn || b.stats.strength <= 0) continue;
      if (b.stats.strength < PN.AUTO.RETREAT_BELOW) continue; // too badly shot up to fly: it repairs at base, then resumes
      const victim = world.owner[city.cell];
      const key = pairKey(b.nation, victim);
      const say = (line) => { (notes[key] = notes[key] || []).push(line); b.report.push(line); };
      const raid = { unit: PN.fxGhost(b, 'raid'), from: base.cell, to: city.cell, attacks: [], lost: false, hit: false, crit: false };
      fought.add(b.id);

      // Interceptors, then flak.
      const fighters = world.units
        .filter((f) => f.type === 'fighter' && deployed(f) && f.stats.strength > 0 && PN.hostile(game, f.nation, b.nation) && dist(world, f.pos, city.cell) <= A.INTERCEPT)
        .sort((p, q) => dist(world, p.pos, city.cell) - dist(world, q.pos, city.cell))
        .slice(0, A.INTERCEPTORS);
      const shooters = fighters.concat(PN.aaCovering(world, game, city.cell, b.nation).map(PN.aaGun));
      for (const a of shooters) {
        if (b.stats.strength <= 0) break;
        const shot = aaShot(world, game, rng, a, b);
        say(shot.line);
        if (a.branch === 'air') { fought.add(a.id); a.report.push(shot.line); }
        raid.attacks.push({ from: a.pos, fighter: a.branch === 'air', hit: shot.hit });
        if (shot.hit) b.stats.strength = Math.max(0, b.stats.strength - shot.dmg);
        if (b.stats.strength <= 0) {
          a.xp = (a.xp || 0) + B.XP_KILL;
          credit(game, score, a.nation, b.nation, B.SCORE_UNIT);
        }
      }
      if (b.stats.strength <= 0) {
        raid.lost = true;
        fx.raids.push(raid);
        say(cap(label(world, game, b)) + ' is shot down over ' + city.name + '.');
        PN.disband(world, b.id);
        continue;
      }

      // The bombing run.
      const d20 = 1 + rng.int(20);
      const mod = b.stats.attack + PN.unitLevel(b) * PN.LEVEL.HIT;
      const need = B.HIT_BASE + A.BOMB_CITY_DEFENSE;
      raid.hit = d20 === 20 || (d20 !== 1 && d20 + mod >= need);
      raid.crit = raid.hit && d20 === 20;
      b.xp = (b.xp || 0) + B.XP_FIGHT;
      if (!raid.hit) {
        say(cap(label(world, game, b)) + ' bombs ' + city.name + ' (' + d20 + '+' + mod + ' against ' + need + '), but the bombs go wide.');
        fx.raids.push(raid);
        continue;
      }
      const force = (0.5 + b.stats.strength / 200) * (raid.crit ? 2 : 1) * (b.stats.attack / 9) * PN.levelDamage(b);
      const k = world.cities.indexOf(city);
      const people = Math.max(0, Math.min(city.population - 100, Math.round((city.population * A.POP_HIT * force) / 10) * 10));
      if (people > 0) {
        if (game.popLoss) game.popLoss[k] = (game.popLoss[k] || 0) + people; // they drift back over time (see disasters.js)
        city.population -= people;
      }
      const cost = Math.round(A.TREASURY_HIT * force);
      game.treasury[victim] -= cost;
      game.unrest[victim] = clamp(game.unrest[victim] + Math.round(A.UNREST_HIT * force), 0, 100);
      credit(game, score, b.nation, victim, A.SCORE_RAID);
      raid.people = people;
      say(cap(label(world, game, b)) + ' bombs ' + city.name + (raid.crit ? ' with devastating accuracy' : '') + ': ' + people.toLocaleString() + ' people killed or driven out, ' + cost + ' in damage.');
      fx.raids.push(raid);
    }
  }
  const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);

  // Every unit in reach of an enemy makes one d20 attack; all damage lands together.
  function fight(world, game, rng, notes, score, fx) {
    const P = game.player;
    const hits = [];
    const fought = new Set();
    const lost = new Set(); // surrendered this turn
    const warring = new Set();
    for (const w of PN.wars(game)) { warring.add(w.a); warring.add(w.b); }
    const fighters = world.units.filter((u) => deployed(u) && warring.has(u.nation));
    for (const a of fighters) {
      if (a.order === 'retreat' || lost.has(a.id)) continue;
      const reach = strikeRange(a);
      let target = null;
      let best = Infinity;
      for (const t of enemiesOf(world, game, a)) {
        if (lost.has(t.id) || !canFight(a, t)) continue;
        const d = dist(world, a.pos, t.pos);
        if (d <= reach && d * 1000 + t.stats.strength < best) { best = d * 1000 + t.stats.strength; target = t; }
      }
      if (!target) continue;
      const key = pairKey(a.nation, target.nation);
      const say = (text) => {
        const line = text.charAt(0).toUpperCase() + text.slice(1);
        (notes[key] = notes[key] || []).push(line);
        a.report.push(line);
        target.report.push(line);
      };
      fought.add(a.id);
      fought.add(target.id);

      // Calling for surrender takes the place of an attack. Computer-run
      // units always ask when they know the answer will be yes.
      const wouldYield = target.stats.strength <= B.SURRENDER_STRENGTH && a.stats.strength >= 2 * target.stats.strength;
      if (a.demand || (a.nation !== P && wouldYield)) {
        a.demand = false;
        if (wouldYield) {
          lost.add(target.id);
          fx.ghosts.push(PN.fxGhost(target, 'surrendered'));
          a.xp = (a.xp || 0) + B.XP_KILL;
          credit(game, score, a.nation, target.nation, B.SCORE_UNIT);
          say(label(world, game, target) + ' surrenders to ' + label(world, game, a) + ' and is lost.');
        } else say(label(world, game, target) + ' refuses the call to surrender from ' + label(world, game, a) + '.');
        continue;
      }

      const d20 = 1 + rng.int(20);
      const mod = a.stats.attack + PN.unitLevel(a) * PN.LEVEL.HIT + (target.order === 'retreat' ? B.VS_RETREATING : 0) + (target.branch === 'air' && a.branch !== 'air' ? B.VS_AIR : 0);
      const need = B.HIT_BASE + target.stats.defense + PN.unitLevel(target) * PN.LEVEL.HIT + defenseBonus(world, target);
      const hit = d20 === 20 || (d20 !== 1 && d20 + mod >= need);
      fx.shots.push({ a, target, from: a.pos, to: target.pos, hit, crit: hit && d20 === 20 });
      const roll = label(world, game, a) + ' rolls ' + d20 + (mod >= 0 ? '+' : '−') + Math.abs(mod) + ' against ' + need;
      if (hit) {
        const dmg = Math.round((B.DAMAGE_BASE + B.DAMAGE_PER_ATTACK * a.stats.attack) * (0.5 + a.stats.strength / 200) * PN.levelDamage(a) * PN.levelArmor(target)) * (d20 === 20 ? 2 : 1);
        hits.push({ a, target, dmg, key });
        say(roll + (d20 === 20 ? ': a critical hit on ' : ': hits ') + label(world, game, target) + ' for ' + dmg + '.');
      } else say(roll + ': misses ' + label(world, game, target) + '.');
    }

    // AA batteries fire on the nearest enemy aircraft over the ground they guard.
    for (const k of world.bases) {
      if (k.kind !== 'aa' || !warring.has(k.nation)) continue;
      const gun = PN.aaGun(k);
      let target = null;
      let best = Infinity;
      for (const t of enemiesOf(world, game, gun)) {
        if (t.branch !== 'air' || lost.has(t.id)) continue;
        const d = dist(world, k.cell, t.pos);
        if (d <= PN.AIR.AA_RANGE && d < best) { best = d; target = t; }
      }
      if (!target) continue;
      const shot = aaShot(world, game, rng, gun, target);
      fought.add(target.id);
      fx.shots.push({ a: gun, target, from: k.cell, to: target.pos, hit: shot.hit, crit: shot.crit });
      const key = pairKey(k.nation, target.nation);
      (notes[key] = notes[key] || []).push(shot.line);
      target.report.push(shot.line);
      if (shot.hit) hits.push({ a: gun, target, dmg: shot.dmg, key });
    }

    for (const h of hits) {
      if (lost.has(h.target.id) || h.target.stats.strength <= 0) continue;
      h.target.stats.strength = Math.max(0, h.target.stats.strength - h.dmg);
      if (h.target.stats.strength <= 0) {
        fx.ghosts.push(PN.fxGhost(h.target, 'destroyed'));
        h.a.xp = (h.a.xp || 0) + B.XP_KILL;
        credit(game, score, h.a.nation, h.target.nation, B.SCORE_UNIT);
        const text = label(world, game, h.target) + ' is destroyed.';
        const line = text.charAt(0).toUpperCase() + text.slice(1);
        (notes[h.key] = notes[h.key] || []).push(line);
        h.a.report.push(line);
      }
    }
    // Everyone who came through an engagement learns from it.
    for (const u of world.units) if (fought.has(u.id) && u.stats.strength > 0 && !lost.has(u.id)) u.xp = (u.xp || 0) + B.XP_FIGHT;
    for (const u of world.units.slice()) if (u.stats.strength <= 0 || lost.has(u.id)) PN.disband(world, u.id);
    return fought;
  }

  // Enemy nations run their own divisions: out of barracks, forward if fit, home if mauled.
  function aiOrders(world, game) {
    const sides = new Set();
    for (const w of PN.wars(game)) for (const n of [w.a, w.b]) if (n !== game.player) sides.add(n);
    for (const nid of sides) {
      for (const u of world.units) {
        if (u.nation !== nid || u.branch !== 'air') continue;
        // Wings: fighters patrol toward the enemy, bombers raid its cities; both rest when mauled.
        if (u.stats.strength < (deployed(u) || u.mission != null ? B.AI_RETREAT_BELOW : 50)) { PN.recall(world, u.id); continue; }
        if (u.type === 'bomber') {
          if (u.mission == null || !PN.canBomb(world, game, u.id, u.mission).ok) u.mission = pickRaid(world, game, u);
        } else taskWing(world, game, u);
      }
      for (const u of world.units) {
        if (u.nation !== nid || u.branch !== 'army') continue;
        if (!deployed(u)) {
          if (u.stats.strength < 50) continue;
          const base = world.bases.find((b) => b.id === u.base);
          const cell = base ? PN.freeCellNear(world, game, u, base.cell) : null;
          if (cell === null) continue;
          u.pos = cell;
          u.near = PN.nationsNear(world, cell, u.nation);
        }
        u.order = u.stats.strength < B.AI_RETREAT_BELOW ? 'retreat' : 'advance';
      }
      // One division is always kept back to guard the capital.
      const cap = world.nations[nid].capital.cell;
      const field = world.units.filter((u) => u.nation === nid && u.branch === 'army' && deployed(u) && u.order !== 'retreat');
      if (!field.length) continue;
      field.sort((p, q) => dist(world, p.pos, cap) - dist(world, q.pos, cap));
      const guard = field[0];
      if (dist(world, guard.pos, cap) <= 2.5) guard.order = 'hold';
      else {
        const post = PN.freeCellNear(world, game, guard, cap);
        guard.order = post === null ? 'hold' : { type: 'move', dest: post };
      }
    }
  }

  // Has nation n's front reached the ring of ground around a capital?
  function frontAtGates(world, n, cap) {
    const { W, H, owner } = world;
    const R = B.CAPITAL_GUARD + 2;
    const cx = cap % W;
    const cy = (cap / W) | 0;
    for (let y = Math.max(0, cy - R); y <= Math.min(H - 1, cy + R); y++) {
      for (let x = Math.max(0, cx - R); x <= Math.min(W - 1, cx + R); x++) {
        if (owner[y * W + x] === n && (x - cx) * (x - cx) + (y - cy) * (y - cy) <= R * R) return true;
      }
    }
    return false;
  }

  // A capital gives up when the enemy's front has reached it, enemy divisions
  // stand at its gates, and nobody is defending it.
  function capitulations(world, game, log) {
    const P = game.player;
    for (const w of PN.wars(game)) {
      const x = w.b;
      for (const [winner, loser] of [[w.a, w.b], [w.b, w.a]]) {
        if (w.mine ? !game.war[x] : !game.aiWars[w.key]) break;
        const cap = world.nations[loser].capital.cell;
        const reach = B.CAPITAL_GUARD + 1.5;
        const army = (n) => world.units.some((u) => u.nation === n && u.branch === 'army' && deployed(u) && dist(world, u.pos, cap) <= reach);
        if (!army(winner) || army(loser) || !frontAtGates(world, winner, cap)) continue;
        if (!w.mine) { PN.endAiWar(world, game, w.key, winner, 'capitulation', log); break; }
        const war = game.war[x];
        war.score = winner === P ? 100 : -100;
        const terms = PN.peaceTerms(world, game, x);
        PN.makePeace(world, game, x, terms);
        if (winner === P) log('war', [P, x], world.nations[x].capital.name + ' Falls: ' + world.nations[x].name + ' Capitulates', 'With our divisions at the gates of its undefended capital, ' + world.nations[x].name + ' gives up the war, pays ' + terms.amount + ' in reparations, and cedes the ground we hold.');
        else log('war', [P, x], 'Our Capital Is Lost: We Capitulate', world.nations[x].name + "'s divisions stand at the gates of our undefended capital. We pay " + terms.amount + ' in reparations and cede the ground they hold.');
      }
    }
  }

  // ---- Coordinated assaults ----
  // Divisions advancing against an enemy don't each pick a target: they take
  // stations spread along one sector of the front, aimed at the enemy capital,
  // FRONT_COVER cells apart, and move up together as the line moves.
  // Sets unit.frontGoal (the cell to make for) on each.
  function planFronts(world, game, nation, units) {
    const { W, land, owner } = world;
    if (!units.length) return;
    const nb4 = (i) => [i - 1, i + 1, i - W, i + W];
    // Our side of the line facing each enemy: cells a division can stand on.
    const probe = units[0];
    const fronts = {};
    for (let i = W; i < owner.length - W; i++) {
      if (!land[i] || owner[i] !== nation || !passable(world, game, probe, i)) continue;
      for (const n of nb4(i)) {
        const o = owner[n];
        if (!land[n] || o === nation || !PN.hostile(game, nation, o)) continue;
        (fronts[o] = fronts[o] || []).push(i);
        break;
      }
    }
    const enemies = Object.keys(fronts).map(Number);
    if (!enemies.length) return;
    // Each division goes to the front nearest it.
    const groups = {};
    for (const u of units) {
      let best = null;
      let bd = Infinity;
      for (const e of enemies) {
        for (let k = 0; k < fronts[e].length; k += 3) {
          const d = dist(world, u.pos, fronts[e][k]);
          if (d < bd) { bd = d; best = e; }
        }
      }
      (groups[best] = groups[best] || []).push(u);
    }
    for (const e of Object.keys(groups).map(Number)) {
      const cells = fronts[e];
      const group = groups[e];
      // Lay the front out along its main direction.
      let mx = 0, my = 0;
      for (const c of cells) { mx += c % W; my += (c / W) | 0; }
      mx /= cells.length;
      my /= cells.length;
      let sxx = 0, syy = 0, sxy = 0;
      for (const c of cells) { const dx = (c % W) - mx; const dy = ((c / W) | 0) - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
      const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      const ax = Math.cos(angle);
      const ay = Math.sin(angle);
      const along = (c) => ((c % W) - mx) * ax + (((c / W) | 0) - my) * ay;
      const line = cells.slice().sort((p, q) => along(p) - along(q));
      // The sector: as wide as the divisions can cover, centred where the line is nearest their capital.
      const cap = world.nations[e].capital.cell;
      let focus = 0;
      for (let k = 1; k < line.length; k++) if (dist(world, line[k], cap) < dist(world, line[focus], cap)) focus = k;
      const width = Math.min(line.length, Math.ceil(group.length * B.FRONT_COVER));
      const start = clamp(Math.round(focus - width / 2), 0, line.length - width);
      group.sort((p, q) => along(p.pos) - along(q.pos));
      const taken = new Set();
      group.forEach((u, k) => {
        let slot = line[start + Math.min(width - 1, Math.floor(((k + 0.5) * width) / group.length))];
        // Stations a cell or two apart are close enough; don't shuffle about.
        if (dist(world, u.pos, slot) <= 1.5) slot = u.pos;
        if (taken.has(slot)) slot = PN.freeCellNear(world, game, u, slot);
        if (slot === null) return;
        taken.add(slot);
        u.frontGoal = slot;
        u.frontFoe = e;
      });
    }
  }

  // One turn of movement and fighting for the whole world. Replaces the
  // abstract war of earlier versions.
  PN.warTurn = function (world, game, rng, log) {
    const P = game.player;
    const notes = {}; // war key ("a-b") -> lines for this turn's war report
    const score = {}; // war key -> change in war score (from the view of the war's side a)
    const falls = {}; // war key -> cities taken this turn
    const general = []; // movement notes not tied to one war
    for (const u of world.units) u.report = [];
    const fx = (PN.lastFx = PN.fxRecord());
    // Bombers don't patrol (saves from before they flew raids may have some out).
    for (const u of world.units) if (u.type === 'bomber' && deployed(u)) { u.pos = null; u.near = []; u.order = null; }

    aiOrders(world, game);
    autoCommand(world, game, notes);
    // Divisions pushing on a front take their stations along it together.
    for (const u of world.units) { u.frontGoal = undefined; u.frontFoe = undefined; }
    const sides = new Set();
    for (const w of PN.wars(game)) { sides.add(w.a); sides.add(w.b); }
    for (const nation of sides) {
      planFronts(world, game, nation, world.units.filter((u) => u.nation === nation && u.branch === 'army' && deployed(u)
        && (u.order === 'advance' || (u.order === 'auto' && u.objective && u.objective.kind === 'front'))));
    }
    for (const u of world.units) {
      if (u.order === 'auto' && u.objective && u.objective.kind === 'front') {
        if (u.frontGoal === undefined) u.objective = null;
        else Object.assign(u.objective, { goal: u.frontGoal, cell: u.frontGoal, nation: u.frontFoe, name: 'the ' + world.nations[u.frontFoe].name + ' front near ' + nearestCityName(world, u.frontGoal) });
      }
    }
    // Fast units move first, so armour arrives before the infantry.
    const movers = world.units.filter((u) => deployed(u) && u.branch !== 'air' && u.order && u.order !== 'hold');
    movers.sort((a, b) => PN.unitSpeed(b) - PN.unitSpeed(a) || a.id - b.id);
    for (const u of movers) march(world, game, u, general, fx);

    const fighting = PN.wars(game).length > 0;
    const fought = fighting ? fight(world, game, rng, notes, score, fx) : new Set();
    if (fighting) raids(world, game, rng, notes, score, fx, fought);
    if (fighting) capture(world, game, notes, score, falls);

    // Wars between other nations: the score moves, and the paper reports any city that falls.
    for (const w of PN.wars(game)) {
      if (w.mine) continue;
      w.war.score = clamp(w.war.score + Math.round(score[w.key] || 0), -100, 100);
      w.war.lastNotes = (notes[w.key] || []).length;
      const fell = falls[w.key] || [];
      if (!fell.length) continue;
      const A = world.nations[w.a];
      const Bn = world.nations[w.b];
      const taker = fell[0].to;
      log('war', [w.a, w.b], fell.length === 1 ? fell[0].city + ' Falls to ' + world.nations[taker].name : world.nations[taker].name + ' Takes ' + fell.length + ' Cities', 'In the war between ' + A.name + ' and ' + Bn.name + ': ' + fell.map((f) => f.city + ' falls to ' + world.nations[f.to].name).join('; ') + '. ' + (w.war.score > 0 ? A.name : w.war.score < 0 ? Bn.name : 'Neither side') + ' has the upper hand.');
    }

    for (const key of Object.keys(game.war)) {
      const x = +key;
      const war = game.war[x];
      const swing = Math.round(score[pairKey(P, x)] || 0);
      war.score = clamp(war.score + swing, -100, 100);
      const lines = notes[pairKey(P, x)] || [];
      const X = world.nations[x];
      const headline = swing > 0 ? 'Our Forces Gain Ground Against ' + X.name : swing < 0 ? X.name + ' Pushes Our Forces Back' : lines.length ? 'Hard Fighting on the ' + X.name + ' Front' : 'All Quiet on the ' + X.name + ' Front';
      log('war', [P, x], headline, (lines.length ? lines.slice(0, 8).join(' ') + (lines.length > 8 ? ' …and ' + (lines.length - 8) + ' more actions.' : '') : 'No contact with the enemy this turn.') + ' War score ' + (war.score > 0 ? '+' : '') + war.score + '.');
    }
    for (const line of general) log('war', [P], 'Bridge Demolished', line);

    capitulations(world, game, log);
    PN.aiWarOutcomes(world, game, rng, log); // other nations' wars end in victory, defeat or exhaustion (see war.js)
    for (const key of Object.keys(game.war)) {
      const x = +key;
      if (game.war[x].score < PN.WAR.SURRENDER_AT) continue;
      const terms = PN.peaceTerms(world, game, x);
      PN.makePeace(world, game, x, terms);
      log('war', [P, x], world.nations[x].name + ' Sues for Peace', 'Beaten in the field, ' + world.nations[x].name + ' ends the war, pays us ' + terms.amount + ' in reparations, and cedes the ground we hold.');
    }

    // Units that had a quiet turn recover strength.
    for (const u of world.units) {
      if (u.stats.strength < 100 && !fought.has(u.id)) u.stats.strength = Math.min(100, u.stats.strength + (deployed(u) ? B.HEAL_FIELD : B.HEAL_BASE));
    }
    for (const n of world.nations) if (game.grudge[n.id] > 0) game.grudge[n.id] = Math.max(0, game.grudge[n.id] - PN.WAR.GRUDGE_FADE);
  };

  // ---- Self-directed units ----
  // In wartime the player's units choose their own targets: enemy forces
  // close by first, then cities, bridges, bases, roads and coastline in
  // enemy hands. Each unit keeps its target until it is taken, and units
  // spread themselves over different targets.
  //   unit.order === 'auto'   the unit is directing itself
  //   unit.objective          { kind, cell, goal, name, nation } what it is making for
  //   unit.manual             the player gave it a direct order; leave it alone
  //   game.autoCommand        idle and garrisoned units go on Auto by themselves
  const A = (PN.AUTO = {
    DEFEND: 10, // divisions turn on an enemy this close that has broken through onto our soil
    FLEET_SEEK: 30, // fleets hunt enemy fleets within this
    RETREAT_BELOW: 35, // strength at which a unit pulls back to base by itself
    REDEPLOY_AT: 60, // ...and at which it takes the field again
    VALUE: { capital: 6, city: 5, town: 3, port: 1, base: 3, bridge: 3, road: 2, coast: 1.5 },
    SPACING: 4, // lesser targets this close to a greater one are dropped
    DIST_BIAS: 10, // higher = distance matters less against value
    CROWD: 1.5, // how strongly units avoid a target another unit already has
  });

  function nearestCityName(world, cell) {
    let best = null;
    let bd = Infinity;
    for (const c of world.cities) {
      const d = dist(world, cell, c.cell);
      if (d < bd) { bd = d; best = c; }
    }
    return best ? best.name : 'the front';
  }

  // Everything worth taking that nations hostile to `nation` now hold.
  PN.objectives = function (world, game, nation) {
    const { W, H, land, owner, road, ocean } = world;
    const V = A.VALUE;
    const foe = (c) => land[c] && PN.hostile(game, nation, owner[c]);
    const coastal = (c) => [c - 1, c + 1, c - W, c + W].some((n) => !land[n] && ocean[n]);
    const found = [];
    for (const c of world.cities) {
      if (!foe(c.cell)) continue;
      const sea = coastal(c.cell);
      found.push({ kind: c.kind === 'capital' ? 'capital' : 'city', cell: c.cell, name: c.name, value: V[c.kind] + (sea ? V.port : 0), sea });
    }
    for (const b of world.bases) {
      if (!PN.hostile(game, nation, b.nation)) continue;
      let cell = b.cell;
      if (b.kind === 'naval') {
        cell = -1;
        for (const [dx, dy] of NB8) if (cell < 0 && foe(b.cell + dy * W + dx)) cell = b.cell + dy * W + dx;
      }
      if (cell >= 0 && foe(cell)) found.push({ kind: 'base', cell, name: 'the ' + b.name, value: V.base, sea: b.kind === 'naval' });
    }
    for (const b of world.bridges) if (foe(b.cell)) found.push({ kind: 'bridge', cell: b.cell, name: 'the bridge near ' + nearestCityName(world, b.cell), value: V.bridge, sea: false });
    const blocks = new Set();
    for (let i = W + 1; i < W * (H - 1) - 1; i++) {
      if (!foe(i)) continue;
      if (road[i]) {
        // Where a road crosses into our land, or where roads meet.
        const crossing = [i - 1, i + 1, i - W, i + W].some((n) => land[n] && owner[n] === nation);
        let joined = 0;
        for (const [dx, dy] of NB8) if (road[i + dy * W + dx]) joined++;
        if (crossing || joined >= 3) found.push({ kind: 'road', cell: i, name: 'the road near ' + nearestCityName(world, i), value: V.road, sea: false });
      }
      if (coastal(i)) {
        const block = (((i / W) | 0) >> 3) * 64 + ((i % W) >> 3);
        if (!blocks.has(block)) { blocks.add(block); found.push({ kind: 'coast', cell: i, name: 'the coast near ' + nearestCityName(world, i), value: V.coast, sea: true }); }
      }
    }
    // Ground beside a capital can't be taken, so only the capital itself counts there.
    const capitals = world.nations.filter((n) => PN.hostile(game, nation, n.id)).map((n) => n.capital.cell);
    found.sort((a, b) => b.value - a.value);
    const kept = [];
    for (const o of found) {
      if (o.kind !== 'capital' && capitals.some((c) => dist(world, c, o.cell) <= B.CAPITAL_GUARD)) continue;
      if (kept.some((k) => dist(world, k.cell, o.cell) < A.SPACING)) continue;
      kept.push(o);
    }
    return kept;
  };

  function pickObjective(world, game, u, list, claims) {
    const sea = u.branch === 'naval';
    const scored = [];
    for (const o of list) {
      if (sea && !o.sea) continue;
      scored.push({ o, s: o.value / (dist(world, u.pos, o.cell) + A.DIST_BIAS) / (1 + A.CROWD * (claims.get(o.cell) || 0)) });
    }
    scored.sort((a, b) => b.s - a.s);
    for (const { o } of scored.slice(0, 5)) {
      const goal = sea || !passable(world, game, u, o.cell) ? PN.freeCellNear(world, game, u, o.cell) : o.cell;
      if (goal === null) continue;
      if (goal !== u.pos && !PN.findPath(world, game, u, goal)) continue;
      return { kind: o.kind, cell: o.cell, goal, name: o.name, nation: world.owner[o.cell] };
    }
    return null;
  }

  // Wings can't hold ground: they patrol as near the enemy as their range
  // and our own airspace allow.
  function taskWing(world, game, u) {
    const base = world.bases.find((b) => b.id === u.base);
    if (!base) return;
    const W = world.W;
    let target = null;
    let bd = Infinity;
    // Fighters first cover a city of ours that enemy bombers are raiding.
    if (u.type === 'fighter') {
      const raided = new Map();
      for (const b of world.units) {
        if (b.type !== 'bomber' || b.mission === null || b.mission === undefined || !PN.hostile(game, b.nation, u.nation) || world.owner[b.mission] !== u.nation) continue;
        if (dist(world, base.cell, b.mission) <= u.stats.range) raided.set(b.mission, (raided.get(b.mission) || 0) + 1);
      }
      for (const [cell, n] of raided) {
        const d = dist(world, base.cell, cell) - n * 100; // the most raided city first
        if (d < bd) { bd = d; target = cell; }
      }
      if (target !== null) bd = dist(world, base.cell, target);
    }
    for (const t of target !== null ? [] : enemiesOf(world, game, u)) {
      const d = canFight(u, t) ? dist(world, base.cell, t.pos) : Infinity;
      if (d < bd) { bd = d; target = t.pos; }
    }
    if (target === null) {
      for (const c of world.cities) {
        const d = PN.hostile(game, u.nation, world.owner[c.cell]) ? dist(world, base.cell, c.cell) : Infinity;
        if (d < bd) { bd = d; target = c.cell; }
      }
    }
    if (target === null) return;
    const steps = Math.ceil(bd);
    for (let s = 0; s <= steps; s++) {
      const f = steps ? s / steps : 0;
      const x = Math.round((target % W) + ((base.cell % W) - (target % W)) * f);
      const y = Math.round(((target / W) | 0) + (((base.cell / W) | 0) - ((target / W) | 0)) * f);
      const cell = y * W + x;
      if (!PN.canDeploy(world, game, u.id, cell).ok) continue;
      u.pos = cell;
      u.near = PN.nationsNear(world, cell, u.nation);
      return;
    }
  }

  function autoCommand(world, game, notes) {
    const P = game.player;
    if (!Object.keys(game.war).length) return;
    const say = (enemy, line) => { if (game.war[enemy]) note(notes, P, enemy, line); };
    const anyEnemy = +Object.keys(game.war)[0];
    const active = [];
    let fielded = 0;
    for (const u of world.units) {
      if (u.nation !== P) continue;
      if (!(u.order === 'auto' || (game.autoCommand && !u.manual && !u.order))) continue;
      if (!deployed(u)) {
        if (u.stats.strength < A.REDEPLOY_AT) { u.order = null; continue; }
        if (u.branch !== 'air') {
          const base = world.bases.find((b) => b.id === u.base);
          const cell = base ? PN.freeCellNear(world, game, u, base.cell) : null;
          if (cell === null) continue;
          u.pos = cell;
          u.near = PN.nationsNear(world, cell, u.nation);
          fielded++;
        }
      }
      u.order = 'auto';
      u.demolish = false;
      if (u.stats.strength < A.RETREAT_BELOW) {
        u.objective = null;
        if (u.branch === 'air') PN.recall(world, u.id);
        else u.order = 'retreat';
        say(anyEnemy, 'The ' + u.name + ', badly mauled, pulls back to refit.');
        continue;
      }
      if (u.type === 'bomber') {
        if (u.mission == null || !PN.canBomb(world, game, u.id, u.mission).ok) {
          const was = u.mission;
          u.mission = pickRaid(world, game, u);
          if (u.mission !== null && u.mission !== was) {
            const c = world.cities.find((x) => x.cell === u.mission);
            say(world.owner[c.cell], 'The ' + u.name + ' begins raids on ' + c.name + '.');
          }
        }
        if (u.mission === null) u.order = null;
        continue;
      }
      if (u.branch === 'air') {
        taskWing(world, game, u);
        if (!deployed(u)) u.order = null;
        continue;
      }
      active.push(u);
    }
    if (fielded) say(anyEnemy, fielded === 1 ? 'One of our units leaves its base for the front.' : fielded + ' of our units leave their bases for the front.');
    if (!active.length) return;

    const list = PN.objectives(world, game, P);
    const claims = new Map();
    const claim = (u) => claims.set(u.objective.cell, (claims.get(u.objective.cell) || 0) + 1);
    const choosing = [];
    for (const u of active) {
      // The enemy's forces come before any ground: fleets hunt fleets, and
      // divisions turn on any enemy that has broken through onto our soil.
      // Otherwise divisions take their place on the front (see planFronts).
      const sea = u.branch === 'naval';
      let foe = null;
      let bd = Infinity;
      for (const t of enemiesOf(world, game, u)) {
        if (t.branch === 'air' || sea !== (t.branch === 'naval')) continue;
        if (!sea && world.owner[t.pos] !== P) continue;
        const d = dist(world, u.pos, t.pos);
        const limit = sea ? A.FLEET_SEEK : A.DEFEND;
        if (d <= limit && d < bd) { bd = d; foe = t; }
      }
      if (foe) {
        u.objective = { kind: 'enemy', cell: foe.pos, goal: foe.pos, name: world.nations[foe.nation].name + "'s " + foe.name, nation: foe.nation };
        continue;
      }
      if (!sea) {
        const was = u.objective;
        u.objective = { kind: 'front', cell: u.pos, goal: u.pos, name: 'the front', nation: null };
        if (!was || was.kind !== 'front') say(anyEnemy, 'The ' + u.name + ' moves up to the front.');
        continue;
      }
      const o = u.objective;
      if (o && o.kind !== 'enemy' && PN.hostile(game, P, world.owner[o.cell])) claim(u);
      else choosing.push(u);
    }
    for (const u of choosing) {
      const was = u.objective;
      u.objective = pickObjective(world, game, u, list, claims);
      if (!u.objective) continue;
      claim(u);
      if (!was || was.cell !== u.objective.cell) say(u.objective.nation, 'The ' + u.name + ' makes for ' + u.objective.name + '.');
    }
  }

  // ---- The player's standing orders ----
  // order: 'advance' | 'hold' | 'retreat' | 'demand' | 'surrender'
  PN.setOrder = function (world, game, unitId, order, demolishBridges) {
    const u = world.units.find((x) => x.id === unitId);
    if (!u || (!deployed(u) && !(order === 'auto' && u.branch === 'air'))) return false;
    if (order === 'surrender') {
      const foe = PN.contacts(world, game, u)[0];
      if (!foe) return false;
      const war = game.war[foe.unit.nation];
      if (war) war.score = clamp(war.score - B.SCORE_UNIT, -100, 100);
      game.log.push({ turn: game.turn, kind: 'war', nations: [game.player, foe.unit.nation], headline: u.name + ' Lays Down Its Arms', text: 'On our orders the ' + u.name + ' surrenders to ' + world.nations[foe.unit.nation].name + ' and is lost to us.' });
      PN.disband(world, unitId);
      return true;
    }
    if (order === 'demand') { u.demand = true; if (!u.order || u.order === 'retreat') u.order = 'hold'; return true; }
    if (order === 'auto') { u.order = 'auto'; u.manual = false; u.demand = false; u.demolish = false; return true; }
    if (order === 'advance' && !Object.keys(game.war).length) return false;
    u.manual = true; // a direct order stands until the unit is put back on Auto
    u.objective = null;
    u.order = order === 'hold' ? 'hold' : order;
    u.demand = false;
    u.demolish = order === 'retreat' && !!demolishBridges;
    return true;
  };

  // Enemy units close enough to matter to this one, nearest first.
  PN.contacts = function (world, game, unit) {
    if (!deployed(unit)) return [];
    return enemiesOf(world, game, unit)
      .map((t) => ({ unit: t, dist: dist(world, unit.pos, t.pos) }))
      .filter((c) => c.dist <= B.STRIKE_MAX + 2)
      .sort((a, b) => a.dist - b.dist);
  };
})((globalThis.PN = globalThis.PN || {}));
