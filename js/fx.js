// Turn animations: units sliding along the routes they marched, shots flying
// between them, and pixel-art explosions where they land. battle.js records
// what happened during a turn (PN.lastFx); main.js plays it back on whichever
// map is showing before the newspaper comes out. Nothing here changes the game.
(function (PN) {
  'use strict';

  const T = (PN.FX = {
    MOVE: 900, // ms for every unit to cover this turn's route
    SHOT_GAP: 110, // ms between shots, at most (they bunch up when there are many)
    SHOTS_SPAN: 1100, // ...and all shots start within this long
    FLIGHT: 240, // ms a round takes to reach its target
    HIT: 420, // ms a hit's explosion lasts
    BOOM: 750, // ms a destroyed unit's explosion lasts
    FADE: 350, // ms for units leaving the map (garrison, surrender) to fade out
    RAID: 1900, // ms for a bomber's round trip
    RAID_GAP: 140, // ms between bombers setting out
    TAIL: 150,
  });

  // ---- Recording (called from battle.js) ----
  PN.fxRecord = () => ({ paths: {}, shots: [], ghosts: [], raids: [] });

  // A copy of a unit as it stood, for drawing after it has left the map.
  PN.fxGhost = (u, fate) => Object.assign({}, u, { stats: Object.assign({}, u.stats), near: (u.near || []).slice(), fate });

  // ---- Sprites ----
  // Explosion frames are drawn once into small canvases, pixel by pixel, and
  // scaled up without smoothing so they match the map's chunky look.
  const SIZE = 24;
  const FRAMES = 9;
  const FIRE = ['#fff7d6', '#ffd23f', '#ff8a1f', '#d9381e', '#4a4038', '#7a7068'];
  const DUST = ['#f3ead8', '#d8c9aa', '#b8a888', '#9a8b70', '#7d725f', '#a39a8a'];

  function noise(x, y, k) {
    let h = (x * 374761393 + y * 668265263 + k * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function sheet(palette) {
    const frames = [];
    const c = SIZE / 2;
    for (let f = 0; f < FRAMES; f++) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = SIZE;
      const g = cv.getContext('2d');
      const q = f / (FRAMES - 1);
      const R = 3 + 8.5 * Math.sqrt(q);
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const d = Math.hypot(x + 0.5 - c, y + 0.5 - c) + (noise(x, y, 1) - 0.5) * 3.2;
          if (d > R) continue;
          if (q > 0.45 && d < R * (q - 0.35) * 1.1) continue; // the centre burns out into a ring
          if (noise(x, y, 2) < q - 0.6) continue; // and the smoke breaks up
          const heat = 1 - d / R - q * 1.15;
          const k = heat > 0.55 ? 0 : heat > 0.3 ? 1 : heat > 0.08 ? 2 : heat > -0.15 ? 3 : heat > -0.5 ? 4 : 5;
          g.fillStyle = palette[k];
          g.fillRect(x, y, 1, 1);
        }
      }
      frames.push(cv);
    }
    return frames;
  }

  let sprites = null;
  const getSprites = () => sprites || (sprites = { fire: sheet(FIRE), dust: sheet(DUST) });

  // Draw one explosion: kind 'fire' or 'dust', q from 0 (start) to 1 (gone), size in canvas px.
  function blast(ctx, kind, x, y, q, size) {
    if (q < 0 || q >= 1) return;
    const frame = getSprites()[kind][Math.min(FRAMES - 1, Math.floor(q * FRAMES))];
    const s = Math.max(1, Math.round((size / SIZE) * 2) / 2) * SIZE; // whole or half-pixel steps keep the pixels square-ish
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(frame, Math.round(x - s / 2), Math.round(y - s / 2), s, s);
  }

  // ---- Playback ----
  // fx: what PN.lastFx recorded. canSee(unit): whether the player may see it.
  // Returns null when there is nothing worth showing.
  PN.createFxPlayer = function (world, fx, canSee) {
    if (!fx) return null;
    const W = world.W;
    const see = (u) => !canSee || canSee(u);
    const xy = (cell) => ({ x: cell % W, y: (cell / W) | 0 });

    const paths = {};
    for (const id of Object.keys(fx.paths)) paths[id] = fx.paths[id].map(xy);
    const ghosts = fx.ghosts.filter(see);
    const visibleMove = world.units.concat(ghosts).some((u) => paths[u.id] && see(u));
    const move = visibleMove ? T.MOVE : 0;

    const shots = fx.shots.filter((s) => see(s.a) || see(s.target));
    const gap = shots.length ? Math.min(T.SHOT_GAP, T.SHOTS_SPAN / shots.length) : 0;
    const landed = {}; // unit id -> when the last round to hit it lands
    shots.forEach((s, i) => {
      s.start = move + i * gap;
      s.lands = s.start + T.FLIGHT;
      s.p0 = xy(s.from);
      s.p1 = xy(s.to);
      // Scatter where the round lands so several hits on one unit don't stack.
      s.jx = (noise(i, s.to, 3) - 0.5) * 0.9;
      s.jy = (noise(i, s.to, 4) - 0.5) * 0.9;
      s.lob = s.a.type === 'artillery' || s.a.branch === 'naval' ? Math.hypot(s.p1.x - s.p0.x, s.p1.y - s.p0.y) * 0.35 + 0.6 : 0;
      if (s.hit) landed[s.target.id] = Math.max(landed[s.target.id] || 0, s.lands);
    });
    let end = move;
    for (const s of shots) end = Math.max(end, s.lands + (s.hit ? T.HIT : T.HIT * 0.8));
    for (const g of ghosts) {
      g.leaves = g.fate === 'destroyed' ? landed[g.id] || move : g.fate === 'surrendered' ? move + 200 : move;
      end = Math.max(end, g.leaves + (g.fate === 'destroyed' ? T.BOOM : T.FADE));
    }
    // Bombing raids: out from the base, through the flak, over the city, and home.
    const raids = (fx.raids || []).filter((r) => see(r.unit) || see({ nation: world.owner[r.to], near: [], pos: r.to }));
    raids.forEach((r, i) => {
      r.start = move + i * T.RAID_GAP;
      r.p0 = xy(r.from);
      r.p1 = xy(r.to);
      r.color = PN.PALETTE ? PN.PALETTE[world.nations[r.unit.nation].color] : '#fff';
      end = Math.max(end, r.start + T.RAID + (r.lost ? T.BOOM : 0));
    });
    if (!move && !shots.length && !ghosts.length && !raids.length) return null;

    const player = { t: 0, duration: end + T.TAIL };

    // Where a unit is drawn at time t, in fractional map cells.
    function where(u, t) {
      const p = paths[u.id];
      if (!p || !p.length) return xy(u.pos);
      if (p.length < 2) return p[0]; // a route of one cell: it held its ground
      const k = Math.min(1, Math.max(0, t / T.MOVE) || 0) * (p.length - 1);
      const i = Math.max(0, Math.min(p.length - 2, Math.floor(k)));
      const f = k - i;
      // Ease each step a little so the march reads as hops from cell to cell.
      const e = f * f * (3 - 2 * f);
      return { x: p[i].x + (p[i + 1].x - p[i].x) * e, y: p[i].y + (p[i + 1].y - p[i].y) * e };
    }

    // Units to draw now: { un, x, y, alpha }.
    player.units = function () {
      const t = player.t;
      const out = [];
      for (const u of world.units) {
        if (u.pos === null || u.pos === undefined) continue;
        out.push(Object.assign({ un: u, alpha: 1 }, where(u, t)));
      }
      for (const g of ghosts) {
        let alpha = 1;
        if (t >= g.leaves) {
          if (g.fate === 'destroyed') continue; // the explosion takes its place
          alpha = 1 - (t - g.leaves) / T.FADE;
          if (alpha <= 0) continue;
        }
        out.push(Object.assign({ un: g, alpha }, where(g, t)));
      }
      return out;
    };

    // Where a raiding bomber is at fraction f of its trip (out until 0.42, over the target until 0.58, then home).
    const OUT = 0.42;
    const BACK = 0.58;
    function raidAt(r, f) {
      const q = f < OUT ? f / OUT : f < BACK ? 1 : 1 - (f - BACK) / (1 - BACK);
      const e = q * q * (3 - 2 * q);
      // A small loop over the target while the bombs fall.
      const circle = f >= OUT && f < BACK ? (f - OUT) / (BACK - OUT) : 0;
      const ox = circle ? Math.sin(circle * Math.PI) * 0.8 : 0;
      return { x: r.p0.x + (r.p1.x - r.p0.x) * e + ox + 0.5, y: r.p0.y + (r.p1.y - r.p0.y) * e + 0.5, heading: Math.atan2(r.p1.y - r.p0.y, r.p1.x - r.p0.x) + (f >= BACK ? Math.PI : 0) };
    }

    // A bomber seen from above, nose to the right.
    const PLANE = ['...##....', '...##....', '#..###...', '#########', '#..###...', '...##....', '...##....'];
    function drawPlane(ctx, x, y, heading, size, color) {
      const p = Math.max(1, Math.round(size / 14));
      ctx.save();
      ctx.translate(Math.round(x), Math.round(y));
      ctx.rotate(heading);
      for (const [dx, dy, fill, alpha] of [[p * 2, p * 3, '#000', 0.22], [0, 0, '#2b2620', 1]]) {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = fill;
        PLANE.forEach((row, j) => {
          for (let i = 0; i < row.length; i++) if (row[i] === '#') ctx.fillRect((i - 4.5) * p + dx, (j - 3.5) * p + dy, p, p);
        });
      }
      // Wing roundels in the nation's colour.
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.fillRect(-1.5 * p, -3.5 * p, p, p);
      ctx.fillRect(-1.5 * p, 2.5 * p, p, p);
      ctx.restore();
    }

    function drawRaids(ctx, px, size, t) {
      for (const r of raids) {
        const f = (t - r.start) / T.RAID;
        if (f < 0) continue;
        const lostAt = OUT * 0.97;
        // Flak and interceptors' fire, bunched on the way in.
        r.attacks.forEach((a, i) => {
          const fa = 0.22 + (0.18 * (i + 0.5)) / Math.max(1, r.attacks.length);
          const qa = (f - fa) * T.RAID / (a.hit ? T.HIT : T.HIT * 0.8);
          const at = raidAt(r, fa);
          const [x, y] = px(at.x + (noise(i, r.to, 5) - 0.5) * 1.2, at.y + (noise(i, r.to, 6) - 0.5) * 1.2);
          if (a.fighter && f >= fa - 0.06 && f < fa) {
            // A fighter's tracer streaking up at the bomber.
            const [x0, y0] = px((a.from % W) + 0.5, ((a.from / W) | 0) + 0.5);
            const k = (f - (fa - 0.06)) / 0.06;
            ctx.fillStyle = '#ffe066';
            ctx.fillRect(Math.round(x0 + (x - x0) * k - 1), Math.round(y0 + (y - y0) * k - 1), 3, 3);
          }
          blast(ctx, a.hit ? 'fire' : 'dust', x, y, qa, size * (a.hit ? 0.75 : 0.5));
        });
        if (r.lost && f >= lostAt) {
          const at = raidAt(r, lostAt);
          const [x, y] = px(at.x, at.y);
          const q = ((f - lostAt) * T.RAID) / T.BOOM;
          blast(ctx, 'fire', x, y, q, size * 1.8);
          blast(ctx, 'fire', x - size * 0.3, y + size * 0.25, q - 0.2, size * 1.1);
          continue;
        }
        // Bombs walking across the city.
        if (!r.lost) {
          for (let k = 0; k < 4; k++) {
            const fb = OUT + 0.03 + k * 0.035;
            const qb = ((f - fb) * T.RAID) / T.HIT;
            const [x, y] = px(r.p1.x + 0.5 + (noise(k, r.to, 7) - 0.5) * 2.4, r.p1.y + 0.5 + (noise(k, r.to, 8) - 0.5) * 2.4);
            blast(ctx, r.hit ? 'fire' : 'dust', x, y, qb, size * (r.hit ? (r.crit ? 1.4 : 1.05) : 0.7));
          }
        }
        if (f >= 1) continue;
        const at = raidAt(r, f);
        const [x, y] = px(at.x, at.y);
        drawPlane(ctx, x, y, at.heading, size, r.color);
      }
    }

    // Shots and explosions, over the units. px(x, y) turns map cells (cell
    // corner) into canvas px; size is roughly a unit counter's width in px.
    player.overlay = function (ctx, px, size) {
      const t = player.t;
      ctx.save();
      for (const s of shots) {
        const q = (t - s.start) / T.FLIGHT;
        if (q < 0) continue;
        const [x0, y0] = px(s.p0.x + 0.5, s.p0.y + 0.5);
        const [x1, y1] = px(s.p1.x + 0.5 + s.jx, s.p1.y + 0.5 + s.jy);
        const cell = px(1, 1)[0] - px(0, 0)[0];
        const dot = Math.max(2, Math.round(size / 9));
        if (q < 1) {
          // Muzzle flash, then the round itself with a short fading trail.
          if (q < 0.3) {
            ctx.fillStyle = '#fff3b0';
            ctx.fillRect(Math.round(x0 - dot * 1.5), Math.round(y0 - dot * 1.5), dot * 3, dot * 3);
          }
          for (let k = 3; k >= 0; k--) {
            const qq = Math.max(0, q - k * 0.07);
            const lift = s.lob * cell * 4 * qq * (1 - qq);
            const x = x0 + (x1 - x0) * qq;
            const y = y0 + (y1 - y0) * qq - lift;
            ctx.globalAlpha = 1 - k * 0.25;
            ctx.fillStyle = k === 0 ? (s.crit ? '#ffffff' : '#ffe066') : '#ff9a3c';
            ctx.fillRect(Math.round(x - dot / 2), Math.round(y - dot / 2), dot, dot);
          }
          ctx.globalAlpha = 1;
        } else {
          const qe = (t - s.lands) / (s.hit ? T.HIT : T.HIT * 0.8);
          blast(ctx, s.hit ? 'fire' : 'dust', x1, y1, qe, size * (s.hit ? (s.crit ? 1.5 : 1.05) : 0.7));
        }
      }
      for (const g of ghosts) {
        if (g.fate === 'destroyed') {
          const p = where(g, t);
          const [x, y] = px(p.x + 0.5, p.y + 0.5);
          const q = (t - g.leaves) / T.BOOM;
          blast(ctx, 'fire', x, y, q, size * 2.2);
          // A second, later burst so the big one rolls rather than pops.
          blast(ctx, 'fire', x + size * 0.35, y - size * 0.3, (t - g.leaves - 160) / T.BOOM, size * 1.4);
        } else if (g.fate === 'surrendered') {
          const p = where(g, t);
          const [x, y] = px(p.x + 0.5, p.y + 0.5);
          const q = (t - g.leaves) / T.FADE;
          if (q >= 0 && q < 1.6) {
            // A little white flag over the unit as it gives up.
            const u = Math.max(1, Math.round(size / 14));
            ctx.globalAlpha = Math.min(1, 1.6 - q);
            ctx.fillStyle = '#2b2620';
            ctx.fillRect(Math.round(x - size * 0.45), Math.round(y - size * 0.9), u, Math.round(size * 0.7));
            ctx.fillStyle = '#fff';
            ctx.fillRect(Math.round(x - size * 0.45) + u, Math.round(y - size * 0.9), u * 5, u * 4);
            ctx.globalAlpha = 1;
          }
        }
      }
      drawRaids(ctx, px, size, t);
      ctx.restore();
    };

    return player;
  };
})((globalThis.PN = globalThis.PN || {}));
