// The zoomed-in view of one nation: shaded relief, rivers, roads and cities.
// The continent grid is too coarse to enlarge directly, so coastlines and
// borders are re-sampled with a little noise to give them finer detail.
(function (PN) {
  'use strict';

  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  const RW = 480; // raster size; drawn enlarged so the pixels stay chunky
  const RH = 300;
  const OCEAN = [hex('#c2dff0'), hex('#b3d5ec'), hex('#a5cbe6')];
  const PAPER = hex('#f1ede3');
  const BLACK = [0, 0, 0];
  const BORDER = hex('#6b5f52');
  const BORDER_FOCUS = hex('#2b2620');
  // Height -> colour: green lowlands, tan hills, brown mountains, pale peaks.
  const RAMP = [[0, hex('#b4d49c')], [0.2, hex('#c9dba3')], [0.34, hex('#e2d9a2')], [0.5, hex('#d9bb86')], [0.68, hex('#b08865')], [0.85, hex('#9a7a66')], [1, hex('#f2efea')]];

  function ramp(h) {
    for (let k = 1; k < RAMP.length; k++) {
      if (h <= RAMP[k][0]) return mix(RAMP[k - 1][1], RAMP[k][1], (h - RAMP[k - 1][0]) / (RAMP[k][0] - RAMP[k - 1][0]));
    }
    return RAMP[RAMP.length - 1][1];
  }

  // The part of the world shown when zoomed on a nation, in map cells.
  PN.detailView = function (world, id) {
    const b = world.nations[id].bbox;
    const pad = 4;
    let x0 = b.x0 - pad;
    let y0 = b.y0 - pad;
    let w = b.x1 - b.x0 + 1 + pad * 2;
    let h = b.y1 - b.y0 + 1 + pad * 2;
    const aspect = RW / RH;
    if (w < 40) { x0 -= (40 - w) / 2; w = 40; }
    if (w / h < aspect) { x0 -= (h * aspect - w) / 2; w = h * aspect; }
    else { y0 -= (w / aspect - h) / 2; h = w / aspect; }
    return { x0, y0, w, h };
  };

  // Which map cell a point in the close-up belongs to. The sample point is
  // nudged by noise so coasts and borders pick up fine wiggles; clicks use
  // the same function so they land on what is drawn. Returns -1 off the map.
  PN.detailCell = function (world, wx, wy) {
    const noise = world.noise;
    const cx = Math.floor(wx + (noise.fbm(wx * 0.9 + 13.1, wy * 0.9 + 7.7, 2) - 0.5) * 1.5);
    const cy = Math.floor(wy + (noise.fbm(wx * 0.9 + 91.3, wy * 0.9 + 47.9, 2) - 0.5) * 1.5);
    return cx >= 0 && cy >= 0 && cx < world.W && cy < world.H ? cy * world.W + cx : -1;
  };

  // Stable per-cell offset so lines through cell centres don't look gridded.
  function jitter(cell, salt) {
    let h = Math.imul(cell ^ salt, 2654435761);
    h ^= h >>> 15;
    h = Math.imul(h, 2246822519);
    h ^= h >>> 13;
    return ((h >>> 0) / 4294967296 - 0.5) * 0.6;
  }

  // Chaikin corner-cutting: rounds a cell-to-cell path into a curve.
  function smooth(pts, rounds) {
    for (let r = 0; r < rounds && pts.length > 2; r++) {
      const out = [pts[0]];
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k];
        const b = pts[k + 1];
        out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
      }
      out.push(pts[pts.length - 1]);
      pts = out;
    }
    return pts;
  }

  PN.createDetailRenderer = function (canvas) {
    const ctx = canvas.getContext('2d');
    const off = document.createElement('canvas');
    off.width = RW;
    off.height = RH;
    const octx = off.getContext('2d');
    let cached = null; // which world + nation the offscreen raster currently holds

    function bilerp(arr, W, H, x, y) {
      const xi = clamp(Math.floor(x), 0, W - 2);
      const yi = clamp(Math.floor(y), 0, H - 2);
      const tx = clamp(x - xi, 0, 1);
      const ty = clamp(y - yi, 0, 1);
      const i = yi * W + xi;
      return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - ty) + (arr[i + W] * (1 - tx) + arr[i + W + 1] * tx) * ty;
    }

    function raster(world, id, view) {
      const { W, H, land, owner, height, coastDist, noise, nations } = world;
      const own = new Int16Array(RW * RH);
      const hgt = new Float32Array(RW * RH);
      const sea = new Float32Array(RW * RH);
      for (let py = 0; py < RH; py++) {
        for (let px = 0; px < RW; px++) {
          const wx = view.x0 + ((px + 0.5) / RW) * view.w;
          const wy = view.y0 + ((py + 0.5) / RH) * view.h;
          const cell = PN.detailCell(world, wx, wy);
          const p = py * RW + px;
          const inside = cell >= 0;
          own[p] = inside && land[cell] ? owner[cell] : -1;
          if (own[p] >= 0) hgt[p] = clamp(bilerp(height, W, H, wx - 0.5, wy - 0.5) + (noise.fbm(wx * 0.5 + 50, wy * 0.5 + 90, 3) - 0.5) * 0.05, 0, 1);
          else sea[p] = inside ? bilerp(coastDist, W, H, wx - 0.5, wy - 0.5) : 99;
        }
      }

      const pale = nations.map((n) => mix(hex(PN.PALETTE[n.color]), PAPER, 0.5));
      const relief = 4 * (RW / view.w); // hillshade strength, independent of zoom level
      const img = octx.createImageData(RW, RH);
      const d = img.data;
      for (let py = 0; py < RH; py++) {
        for (let px = 0; px < RW; px++) {
          const p = py * RW + px;
          const o = own[p];
          let c;
          if (o < 0) {
            c = OCEAN[sea[p] <= 2 ? 0 : sea[p] <= 6 ? 1 : 2];
          } else {
            const l = px > 0 ? own[p - 1] : o;
            const r = px < RW - 1 ? own[p + 1] : o;
            const u = py > 0 ? own[p - RW] : o;
            const dn = py < RH - 1 ? own[p + RW] : o;
            if ((r !== o && r >= 0) || (dn !== o && dn >= 0)) {
              c = o === id || r === id || dn === id ? BORDER_FOCUS : BORDER;
            } else {
              // Light from the north-west: slopes facing it are brightened.
              const nw = px > 0 && py > 0 && own[p - RW - 1] >= 0 ? hgt[p - RW - 1] : hgt[p];
              const se = px < RW - 1 && py < RH - 1 && own[p + RW + 1] >= 0 ? hgt[p + RW + 1] : hgt[p];
              const shade = clamp((se - nw) * relief, -0.3, 0.22);
              c = o === id ? ramp(hgt[p]) : pale[o];
              const k = 1 + shade * (o === id ? 1 : 0.3);
              c = [Math.min(255, c[0] * k), Math.min(255, c[1] * k), Math.min(255, c[2] * k)];
              if (l < 0 || r < 0 || u < 0 || dn < 0) c = mix(c, BLACK, 0.35);
            }
          }
          const q = p * 4;
          d[q] = c[0];
          d[q + 1] = c[1];
          d[q + 2] = c[2];
          d[q + 3] = 255;
        }
      }
      octx.putImageData(img, 0, 0);
    }

    // view is optional: the default frames the whole nation.
    // ui.deploy: id of the unit the player is currently placing, if any.
    function draw(world, id, view, game, ui) {
      const { W, nations } = world;
      view = view || PN.detailView(world, id);
      if (!cached || cached.world !== world || cached.id !== id || cached.version !== world.territoryVersion || cached.x0 !== view.x0 || cached.y0 !== view.y0 || cached.w !== view.w) {
        raster(world, id, view);
        cached = { world, id, x0: view.x0, y0: view.y0, w: view.w, version: world.territoryVersion };
      }
      const cw = canvas.width;
      const ch = canvas.height;
      const u = cw / 960; // 1 on ordinary screens, 2 on high-density ones
      const ppc = cw / view.w; // canvas pixels per map cell
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, 0, 0, cw, ch);

      const X = (wx) => ((wx - view.x0) / view.w) * cw;
      const Y = (wy) => ((wy - view.y0) / view.h) * ch;
      const visible = (cell) => {
        const x = cell % W;
        const y = (cell / W) | 0;
        return x > view.x0 - 2 && x < view.x0 + view.w + 2 && y > view.y0 - 2 && y < view.y0 + view.h + 2;
      };
      const points = (cells, salt, pin) =>
        smooth(cells.map((c) => {
          const fixed = pin && pin.has(c); // roads meet settlements exactly
          return [X((c % W) + 0.5 + (fixed ? 0 : jitter(c, salt))), Y(((c / W) | 0) + 0.5 + (fixed ? 0 : jitter(c, salt + 7)))];
        }), 2);
      const trace = (pts) => {
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0], pts[k][1]);
      };
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      // Rivers widen as they collect water on the way to the sea.
      // Rivers and roads both pass exactly through the centre of a bridge cell.
      const bridgeCells = new Set();
      for (const b of world.bridges) for (const c of b.pins) bridgeCells.add(c);
      ctx.strokeStyle = '#5b9bd0';
      for (const r of world.rivers) {
        if (!r.cells.some(visible)) continue;
        const pts = points(r.cells, 11, bridgeCells);
        const n = r.cells.length;
        for (let k = 0; k < pts.length - 1; k++) {
          const cell = r.cells[Math.min(n - 2, Math.round((k / (pts.length - 1)) * (n - 1)))];
          const f = Math.max(1, world.flux[cell] / PN.RIVER_MIN_FLUX);
          ctx.lineWidth = Math.max(1.3 * u, ppc * clamp(0.09 + 0.07 * Math.log2(f), 0.09, 0.42));
          ctx.beginPath();
          ctx.moveTo(pts[k][0], pts[k][1]);
          ctx.lineTo(pts[k + 1][0], pts[k + 1][1]);
          ctx.stroke();
        }
      }

      // Roads: lesser roads first so highways sit on top.
      const pinned = new Set(world.cities.map((c) => c.cell));
      for (const c of bridgeCells) pinned.add(c);
      for (const kind of ['road', 'highway']) {
        for (const r of world.roads) {
          if (r.kind !== kind || r.cells.length < 2 || !r.cells.some(visible)) continue;
          const pts = points(r.cells, 23, pinned);
          trace(pts);
          if (kind === 'highway') {
            ctx.strokeStyle = '#6e2417';
            ctx.lineWidth = clamp(ppc * 0.2, 3, 5.5) * u;
            ctx.stroke();
            ctx.strokeStyle = '#e8644a';
            ctx.lineWidth = clamp(ppc * 0.11, 1.6, 3) * u;
            ctx.stroke();
          } else {
            ctx.strokeStyle = 'rgba(74, 62, 50, 0.85)';
            ctx.lineWidth = clamp(ppc * 0.07, 1.1, 2) * u;
            ctx.stroke();
          }
        }
      }

      // Bridges: a pale deck with a rail either side, flared at the ends.
      for (const b of world.bridges) {
        if (!visible(b.cell)) continue;
        const highway = b.kind === 'highway';
        const half = clamp(ppc * 0.34, 6 * u, 11 * u);
        const gap = (highway ? clamp(ppc * 0.2, 3, 5.5) * u : 2 * u) / 2 + 2.2 * u;
        const flare = 3 * u;
        ctx.save();
        ctx.translate(X(b.x + 0.5), Y(b.y + 0.5));
        ctx.rotate(Math.atan2(b.dy, b.dx));
        ctx.fillStyle = '#f6f1e6';
        ctx.fillRect(-half, -gap, half * 2, gap * 2);
        ctx.lineCap = 'butt';
        ctx.beginPath();
        ctx.moveTo(-half, 0);
        ctx.lineTo(half, 0);
        if (highway) {
          ctx.strokeStyle = '#6e2417';
          ctx.lineWidth = clamp(ppc * 0.2, 3, 5.5) * u;
          ctx.stroke();
          ctx.strokeStyle = '#e8644a';
          ctx.lineWidth = clamp(ppc * 0.11, 1.6, 3) * u;
          ctx.stroke();
        } else {
          ctx.strokeStyle = 'rgba(74, 62, 50, 0.85)';
          ctx.lineWidth = clamp(ppc * 0.07, 1.1, 2) * u;
          ctx.stroke();
        }
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#2b2620';
        ctx.lineWidth = 1.7 * u;
        for (const s of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(-half - flare, s * (gap + flare));
          ctx.lineTo(-half, s * gap);
          ctx.lineTo(half, s * gap);
          ctx.lineTo(half + flare, s * (gap + flare));
          ctx.stroke();
        }
        ctx.restore();
      }

      // Destroyed bridges: two broken stubs over the river, outlined in gold while being rebuilt.
      for (const l of PN.lostBridges(world, game)) {
        const b = l.bridge;
        if (!visible(b.cell)) continue;
        const half = clamp(ppc * 0.34, 6 * u, 11 * u);
        ctx.save();
        ctx.translate(X(b.x + 0.5), Y(b.y + 0.5));
        ctx.rotate(Math.atan2(b.dy, b.dx));
        ctx.lineCap = 'butt';
        ctx.strokeStyle = '#7a6a58';
        ctx.lineWidth = 3.2 * u;
        for (const s of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(s * half, 0);
          ctx.lineTo(s * half * 0.5, 0);
          ctx.lineTo(s * half * 0.35, s * 1.8 * u);
          ctx.stroke();
        }
        if (l.works) {
          ctx.setLineDash([3 * u, 2 * u]);
          ctx.strokeStyle = '#c9980f';
          ctx.lineWidth = 1.5 * u;
          ctx.strokeRect(-half - 2 * u, -5 * u, half * 2 + 4 * u, 10 * u);
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      // Resource deposits: speckled in the resource's colour, greyed once worked out.
      const depleted = (d) => game && game.reserves && game.reserves[d.id] < 1;
      for (const d of world.deposits) {
        if (!d.cells.some(visible)) continue;
        ctx.fillStyle = depleted(d) ? 'rgba(120, 110, 100, 0.35)' : PN.RESOURCES[d.type].color;
        ctx.globalAlpha = depleted(d) ? 1 : 0.5;
        const s = clamp(ppc * 0.16, 1.5 * u, 4 * u);
        for (const c of d.cells) {
          const cx = X((c % W) + 0.5 + jitter(c, 41) * 0.8);
          const cy = Y(((c / W) | 0) + 0.5 + jitter(c, 43) * 0.8);
          ctx.fillRect(cx - s, cy - s, s * 2, s * 2);
        }
        ctx.globalAlpha = 1;
      }

      // Neighbouring nations, named faintly for context.
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const n of nations) {
        if (n.id === id || !n.area) continue;
        const x = X(n.label.x + 0.5);
        const y = Y(n.label.y + 0.5);
        if (x < 40 * u || y < 20 * u || x > cw - 40 * u || y > ch - 20 * u) continue;
        ctx.font = '700 ' + 17 * u + 'px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
        ctx.letterSpacing = 3 * u + 'px';
        ctx.fillStyle = 'rgba(43, 38, 32, 0.38)';
        ctx.fillText(n.name.toUpperCase(), x, y);
      }
      ctx.letterSpacing = '0px';

      // Labels try the right, left, above and below of their marker, and are
      // skipped if every spot is taken.
      const boxes = [];
      const clash = (b) => boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
      function label(x, y, r, text, font, size, color) {
        ctx.font = font;
        const tw = ctx.measureText(text).width;
        const gap = r + 5 * u;
        const spots = [[x + gap, y, 'left'], [x - gap, y, 'right'], [x, y - gap - size * 0.4, 'center'], [x, y + gap + size * 0.4, 'center']];
        for (const [lx, ly, align] of spots) {
          const left = align === 'left' ? lx : align === 'right' ? lx - tw : lx - tw / 2;
          const box = [left - 2 * u, ly - size * 0.6, left + tw + 2 * u, ly + size * 0.6];
          if (box[0] < 0 || box[2] > cw || box[1] < 0 || box[3] > ch || clash(box)) continue;
          boxes.push(box);
          ctx.textAlign = align;
          ctx.lineWidth = size * 0.28;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
          ctx.strokeText(text, lx, ly);
          ctx.fillStyle = color;
          ctx.fillText(text, lx, ly);
          return;
        }
      }
      const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';
      ctx.textBaseline = 'middle';

      // Embassies: the player's flag flying beside the host's capital.
      if (game) {
        for (const n of nations) {
          if (n.id === game.player || !game.policy[n.id].embassy || !visible(n.capital.cell)) continue;
          const fx = X(n.capital.x + 0.5) - 13 * u;
          const fy = Y(n.capital.y + 0.5) + 6 * u;
          ctx.lineWidth = 1.6 * u;
          ctx.strokeStyle = '#2b2620';
          ctx.beginPath();
          ctx.moveTo(fx, fy);
          ctx.lineTo(fx, fy - 17 * u);
          ctx.stroke();
          PN.drawFlag(ctx, nations[game.player], fx, fy - 17 * u, 10.5 * u, 7 * u);
          ctx.lineWidth = 1.1 * u;
          ctx.strokeRect(fx, fy - 17 * u, 10.5 * u, 7 * u);
          boxes.push([fx - 2 * u, fy - 19 * u, fx + 12 * u, fy + 2 * u]);
        }
      }

      // Markers first (so no label is drawn across one), then labels.
      const rank = { capital: 0, city: 1, town: 2 };
      const shown = world.cities
        .filter((c) => visible(c.cell))
        .sort((a, b) => (a.nation === id ? 0 : 1) - (b.nation === id ? 0 : 1) || rank[a.kind] - rank[b.kind] || b.population - a.population);
      const bases = world.bases.filter((b) => visible(b.cell));
      const cityRadius = (c) => (c.kind === 'capital' ? 5.5 : c.kind === 'city' ? 4.2 : 2.8) * u;
      const baseRadius = 6.5 * u;

      for (const c of shown) {
        const x = X(c.x + 0.5);
        const y = Y(c.y + 0.5);
        const r = cityRadius(c);
        ctx.lineWidth = 1.6 * u;
        ctx.strokeStyle = '#2b2620';
        ctx.fillStyle = '#fff';
        if (c.kind === 'capital') {
          ctx.fillRect(x - r, y - r, r * 2, r * 2);
          ctx.strokeRect(x - r, y - r, r * 2, r * 2);
          ctx.fillStyle = '#2b2620';
          ctx.fillRect(x - r * 0.45, y - r * 0.45, r * 0.9, r * 0.9);
          // The nation's flag on a pole beside it.
          const owner = nations[c.nation];
          if (owner && owner.flag) {
            const px = x + r + 2 * u;
            const top = y - r - 16 * u;
            ctx.beginPath();
            ctx.moveTo(px, y + r);
            ctx.lineTo(px, top - 1 * u);
            ctx.stroke();
            PN.drawFlag(ctx, owner, px, top, 15 * u, 10 * u);
            ctx.lineWidth = 1.1 * u;
            ctx.strokeRect(px, top, 15 * u, 10 * u);
            boxes.push([px - 1 * u, top - 2 * u, px + 17 * u, top + 11 * u]);
          }
        } else {
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = c.kind === 'city' ? '#fff' : '#2b2620';
          ctx.fill();
          ctx.stroke();
        }
        boxes.push([x - r - 2 * u, y - r - 2 * u, x + r + 2 * u, y + r + 2 * u]);
      }

      for (const b of bases) {
        const x = X(b.x + 0.5);
        const y = Y(b.y + 0.5);
        const r = baseRadius;
        ctx.lineWidth = 1.6 * u;
        ctx.strokeStyle = '#fff';
        if (b.kind === 'army') {
          // Olive block with crossed lines (the classic infantry map symbol).
          ctx.fillStyle = '#56653a';
          ctx.fillRect(x - r * 1.25, y - r * 0.85, r * 2.5, r * 1.7);
          ctx.beginPath();
          ctx.moveTo(x - r * 1.25, y - r * 0.85);
          ctx.lineTo(x + r * 1.25, y + r * 0.85);
          ctx.moveTo(x + r * 1.25, y - r * 0.85);
          ctx.lineTo(x - r * 1.25, y + r * 0.85);
          ctx.stroke();
          ctx.strokeStyle = '#2b2620';
          ctx.strokeRect(x - r * 1.25, y - r * 0.85, r * 2.5, r * 1.7);
        } else if (b.kind === 'air') {
          // Sky-blue delta wing.
          ctx.fillStyle = '#3f8fb5';
          ctx.beginPath();
          ctx.moveTo(x, y - r * 1.25);
          ctx.lineTo(x + r * 1.3, y + r * 0.95);
          ctx.lineTo(x, y + r * 0.45);
          ctx.lineTo(x - r * 1.3, y + r * 0.95);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#2b2620';
          ctx.stroke();
        } else if (b.kind === 'aa') {
          // Brick-red diamond with a gun barrel pointing skyward, and (for
          // our own, or while placing one) the reach of its guns.
          if (game && (b.nation === game.player) && ui && (ui.tool === 'aa' || ui.showGuns)) {
            ctx.setLineDash([5 * u, 5 * u]);
            ctx.lineWidth = 1.4 * u;
            ctx.strokeStyle = 'rgba(138, 50, 40, 0.65)';
            ctx.beginPath();
            ctx.arc(x, y, PN.AIR.AA_RANGE * ppc, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.lineWidth = 1.6 * u;
          }
          ctx.fillStyle = '#8a3228';
          ctx.beginPath();
          ctx.moveTo(x, y - r * 1.2);
          ctx.lineTo(x + r * 1.2, y);
          ctx.lineTo(x, y + r * 1.2);
          ctx.lineTo(x - r * 1.2, y);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#2b2620';
          ctx.stroke();
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 2 * u;
          ctx.beginPath();
          ctx.moveTo(x - r * 0.35, y + r * 0.4);
          ctx.lineTo(x + r * 0.45, y - r * 0.5);
          ctx.stroke();
          ctx.fillStyle = '#fff';
          ctx.fillRect(x - r * 0.5, y + r * 0.25, r * 0.6, r * 0.35);
        } else {
          // Navy disc with an anchor.
          ctx.fillStyle = '#23466e';
          ctx.beginPath();
          ctx.arc(x, y, r * 1.15, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(x, y - r * 0.7);
          ctx.lineTo(x, y + r * 0.65);
          ctx.moveTo(x - r * 0.4, y - r * 0.3);
          ctx.lineTo(x + r * 0.4, y - r * 0.3);
          ctx.moveTo(x - r * 0.65, y + r * 0.1);
          ctx.quadraticCurveTo(x - r * 0.55, y + r * 0.7, x, y + r * 0.65);
          ctx.quadraticCurveTo(x + r * 0.55, y + r * 0.7, x + r * 0.65, y + r * 0.1);
          ctx.stroke();
          ctx.strokeStyle = '#2b2620';
          ctx.beginPath();
          ctx.arc(x, y, r * 1.15, 0, Math.PI * 2);
          ctx.stroke();
        }
        // One pip per unit stationed here; a hollow pip is still in training.
        const here = world.units.filter((un) => un.base === b.id).length;
        const known = !ui || !ui.knows || ui.knows(b.nation); // foreign strength is hidden without intelligence
        const pips = known ? here + (b.producing ? 1 : 0) : 0;
        const pw = 4.2 * u;
        for (let k = 0; k < pips; k++) {
          const px = x - (pips * (pw + 1.5 * u) - 1.5 * u) / 2 + k * (pw + 1.5 * u);
          const py = y + r * 1.35;
          ctx.lineWidth = 1.2 * u;
          ctx.strokeStyle = '#2b2620';
          ctx.fillStyle = k < here ? '#2b2620' : '#fff';
          ctx.fillRect(px, py, pw, pw);
          ctx.strokeRect(px, py, pw, pw);
        }
        boxes.push([x - r * 1.4, y - r * 1.3, x + r * 1.4, y + r * 1.3 + (pips ? pw + 3 * u : 0)]);
      }

      // Deposit badges (where nothing has been built yet) and extractors.
      const badge = (x, y, R, solid) => {
        ctx.font = '700 ' + 9.5 * u + 'px ' + FONT;
        const tw = Math.max(ctx.measureText(R.code).width + 6 * u, 13 * u);
        const h = 13 * u;
        ctx.fillStyle = solid ? R.color : 'rgba(255, 255, 255, 0.88)';
        ctx.fillRect(x - tw / 2, y - h / 2, tw, h);
        ctx.lineWidth = (solid ? 1.6 : 1.2) * u;
        ctx.strokeStyle = solid ? '#2b2620' : R.color;
        ctx.strokeRect(x - tw / 2, y - h / 2, tw, h);
        ctx.fillStyle = solid ? '#fff' : R.color;
        ctx.textAlign = 'center';
        ctx.fillText(R.code, x, y + 0.5 * u);
        return [x - tw / 2 - 2 * u, y - h / 2 - 2 * u, x + tw / 2 + 2 * u, y + h / 2 + 2 * u];
      };
      const extractors = (world.extractors || []).filter((e) => visible(e.cell));
      for (const d of world.deposits) {
        if (!visible(d.cell) || extractors.some((e) => e.deposit === d.id) || depleted(d)) continue;
        boxes.push(badge(X(d.x + 0.5), Y(d.y + 0.5), PN.RESOURCES[d.type], false));
      }
      for (const e of extractors) {
        const x = X(e.x + 0.5);
        const y = Y(e.y + 0.5);
        const box = badge(x, y, PN.RESOURCES[e.type], true);
        // Owner's colour as a stripe underneath; dashed while still being built.
        ctx.fillStyle = PN.PALETTE[nations[e.nation].color];
        ctx.fillRect(box[0] + 2 * u, box[3] - 1 * u, box[2] - box[0] - 4 * u, 3 * u);
        if (e.building > 0) {
          ctx.setLineDash([3 * u, 3 * u]);
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.4 * u;
          ctx.strokeRect(box[0] + 1 * u, box[1] + 1 * u, box[2] - box[0] - 2 * u, box[3] - box[1] - 2 * u);
          ctx.setLineDash([]);
        }
        boxes.push([box[0], box[1], box[2], box[3] + 3 * u]);
      }

      // Deployed units: a counter in the branch colour, edged in the nation's.
      const placing = ui && ui.deploy ? world.units.find((un) => un.id === ui.deploy) : null;
      if (placing) {
        // Show how far the unit being placed may go from its base.
        const base = world.bases.find((b) => b.id === placing.base);
        const reach = placing.branch === 'naval' ? placing.stats.speed * PN.DEPLOY.NAVAL_REACH : placing.branch === 'air' ? placing.stats.range : 0;
        if (reach) {
          ctx.setLineDash([6 * u, 5 * u]);
          ctx.lineWidth = 1.6 * u;
          ctx.strokeStyle = 'rgba(43, 38, 32, 0.7)';
          ctx.beginPath();
          ctx.arc(X(base.x + 0.5), Y(base.y + 0.5), reach * ppc, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      const BRANCH = { army: '#56653a', naval: '#23466e', air: '#3f8fb5' };
      // While a turn is being played back (fx.js), units are drawn where the animation has them.
      const anim = ui && ui.anim;
      const shownUnits = anim ? anim.units()
        : world.units.filter((un) => un.pos !== null && un.pos !== undefined).map((un) => ({ un, x: un.pos % W, y: (un.pos / W) | 0, alpha: 1 }));
      for (const { un, x: cx, y: cy, alpha } of shownUnits) {
        if (!visible(Math.round(cy) * W + Math.round(cx)) || (ui && ui.canSee && !ui.canSee(un))) continue;
        const x = X(cx + 0.5);
        const y = Y(cy + 0.5);
        ctx.globalAlpha = alpha;
        const w2 = 13 * u;
        const h2 = 8 * u;
        ctx.fillStyle = PN.PALETTE[nations[un.nation].color];
        ctx.fillRect(x - w2 - 2.5 * u, y - h2 - 2.5 * u, w2 * 2 + 5 * u, h2 * 2 + 5 * u);
        ctx.fillStyle = BRANCH[un.branch];
        ctx.fillRect(x - w2, y - h2, w2 * 2, h2 * 2);
        ctx.lineWidth = (placing && placing.id === un.id ? 3 : 1.4) * u;
        ctx.strokeStyle = placing && placing.id === un.id ? '#fff' : '#2b2620';
        ctx.strokeRect(x - w2 - 2.5 * u, y - h2 - 2.5 * u, w2 * 2 + 5 * u, h2 * 2 + 5 * u);
        ctx.font = '700 ' + 10.5 * u + 'px ' + FONT;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#fff';
        ctx.fillText(PN.UNIT_TYPES[un.type].code, x, y + 0.5 * u);
        // Strength bar under the counter, and a pip per experience level above it.
        const full = w2 * 2 + 5 * u;
        ctx.fillStyle = '#2b2620';
        ctx.fillRect(x - full / 2, y + h2 + 4 * u, full, 3.5 * u);
        ctx.fillStyle = un.stats.strength > 60 ? '#6fbf5f' : un.stats.strength > 30 ? '#e9b949' : '#e0503f';
        ctx.fillRect(x - full / 2, y + h2 + 4 * u, (full * un.stats.strength) / 100, 3.5 * u);
        for (let k = 0; k < PN.unitLevel(un); k++) {
          ctx.fillStyle = '#f4d35e';
          ctx.fillRect(x - full / 2 + k * 5.5 * u, y - h2 - 8 * u, 4 * u, 4 * u);
          ctx.strokeStyle = '#2b2620';
          ctx.lineWidth = u;
          ctx.strokeRect(x - full / 2 + k * 5.5 * u, y - h2 - 8 * u, 4 * u, 4 * u);
        }
        // Where our own units have been told to go.
        if (game && un.nation === game.player && un.order && un.order.type === 'move') {
          ctx.setLineDash([4 * u, 4 * u]);
          ctx.lineWidth = 1.6 * u;
          ctx.strokeStyle = 'rgba(43, 38, 32, 0.75)';
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(X((un.order.dest % W) + 0.5), Y(((un.order.dest / W) | 0) + 0.5));
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.globalAlpha = 1;
        boxes.push([x - w2 - 4 * u, y - h2 - 4 * u, x + w2 + 4 * u, y + h2 + 4 * u]);
      }
      // Our bombers' targets: a dashed line from base to city.
      if (game && !anim) {
        for (const un of world.units) {
          if (un.nation !== game.player || un.mission === null || un.mission === undefined) continue;
          const base = world.bases.find((b) => b.id === un.base);
          if (!base) continue;
          const tx = X((un.mission % W) + 0.5);
          const ty = Y(((un.mission / W) | 0) + 0.5);
          ctx.setLineDash([7 * u, 5 * u]);
          ctx.lineWidth = 1.8 * u;
          ctx.strokeStyle = 'rgba(160, 40, 30, 0.75)';
          ctx.beginPath();
          ctx.moveTo(X(base.x + 0.5), Y(base.y + 0.5));
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.setLineDash([]);
          // Crosshairs over the target.
          ctx.beginPath();
          ctx.arc(tx, ty, 9 * u, 0, Math.PI * 2);
          ctx.moveTo(tx - 13 * u, ty);
          ctx.lineTo(tx + 13 * u, ty);
          ctx.moveTo(tx, ty - 13 * u);
          ctx.lineTo(tx, ty + 13 * u);
          ctx.stroke();
        }
      }
      if (anim) anim.overlay(ctx, (x, y) => [X(x), Y(y)], 30 * u);

      for (const c of shown) {
        const size = (c.kind === 'capital' ? 14.5 : c.kind === 'city' ? 12.5 : 11) * u;
        label(X(c.x + 0.5), Y(c.y + 0.5), cityRadius(c), c.kind === 'capital' ? c.name.toUpperCase() : c.name,
          (c.kind === 'town' ? '500 ' : '700 ') + size + 'px ' + FONT, size, c.nation === id ? '#2b2620' : 'rgba(43, 38, 32, 0.6)');
      }
      for (const b of bases) {
        const size = 11 * u;
        label(X(b.x + 0.5), Y(b.y + 0.5), baseRadius * 1.3, b.name, 'italic 600 ' + size + 'px ' + FONT, size, { army: '#3b4726', naval: '#1b3655', air: '#1f5d7a', aa: '#6e2a22' }[b.kind]);
      }
      for (const e of extractors) {
        if (e.nation !== id) continue; // only the focus nation's workings are named, to keep the map legible
        const size = 10.5 * u;
        label(X(e.x + 0.5), Y(e.y + 0.5), 9 * u, e.name, 'italic 600 ' + size + 'px ' + FONT, size, '#4a4137');
      }

      // A spot the player asked to be shown (ui.flash = { x, y, t } with t in 0..1): pulsing rings.
      const flash = ui && ui.flash;
      if (flash) {
        const fx = X(flash.x + 0.5);
        const fy = Y(flash.y + 0.5);
        const fade = 1 - Math.max(0, flash.t - 0.75) / 0.25;
        ctx.save();
        for (let k = 0; k < 2; k++) {
          const p = (flash.t * 3 + k * 0.5) % 1;
          ctx.globalAlpha = (1 - p) * fade;
          ctx.strokeStyle = '#d4301c';
          ctx.lineWidth = 3 * u;
          ctx.beginPath();
          ctx.arc(fx, fy, (10 + p * 34) * u, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = fade;
        ctx.strokeStyle = '#d4301c';
        ctx.lineWidth = 2.5 * u;
        ctx.beginPath();
        ctx.arc(fx, fy, 14 * u, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    return { draw };
  };
})((globalThis.PN = globalThis.PN || {}));
