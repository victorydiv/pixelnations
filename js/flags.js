// National flags. Each nation's pattern and colours are dealt when the map is
// made (from their own seed, so the rest of the world is unaffected); the
// emblem is drawn from its government at the time, so a coup or an imposed
// government changes the emblem but not the flag it sits on.
(function (PN) {
  'use strict';

  // Heraldic metals and colours. Metals go next to colours (never metal on
  // metal or colour on colour), which keeps every flag readable.
  const METALS = { white: '#f4efe2', gold: '#e2b33a' };
  const TINCTURES = {
    red: '#b8282e',
    navy: '#1f3866',
    blue: '#2f6db3',
    green: '#2b7a4b',
    black: '#24211d',
    maroon: '#74202e',
    purple: '#5a3a80',
    orange: '#d1652a',
    sky: '#6aa6d6',
    teal: '#1f7272',
  };
  // A nation's flag usually carries the colour family it has on the map.
  const MAP_HUE = ['red', 'orange', null, 'green', 'purple', 'maroon', 'maroon'];

  const LAYOUTS = ['h2', 'h3', 'h3', 'v3', 'v3', 'nordic', 'canton', 'hoist', 'hoist', 'diag', 'saltire', 'border', 'disc', 'quarter'];

  const tinctureNames = Object.keys(TINCTURES);
  const metalNames = Object.keys(METALS);
  const hex = (name) => METALS[name] || TINCTURES[name];
  const isMetal = (name) => name in METALS;

  function makeFlag(rng, nation) {
    const layout = rng.pick(LAYOUTS);
    const hue = MAP_HUE[nation.color];
    const t0 = hue && rng() < 0.6 ? hue : rng.pick(tinctureNames);
    const t1 = rng.pick(tinctureNames.filter((t) => t !== t0));
    const m = rng() < 0.65 ? 'white' : 'gold';
    // Colours in the order each layout uses them: tincture, metal, tincture.
    const colors = [t0, m, t1];
    const flag = { layout, colors, stripes: 0, wide: false, inner: false, plainField: false };
    if (layout === 'h3' || layout === 'v3') flag.wide = rng() < 0.3;
    if (layout === 'h3' || layout === 'v3' || layout === 'h2') {
      // Sometimes metal at the edges instead of the middle.
      if (layout !== 'h2' && rng() < 0.3) flag.colors = [m, t0, m === 'white' ? 'gold' : 'white'];
      if (layout === 'h2' && rng() < 0.5) flag.colors = [m, t0, t1];
    }
    if (layout === 'nordic') flag.inner = rng() < 0.45;
    if (layout === 'canton') {
      flag.stripes = rng() < 0.4 ? 0 : rng.pick([5, 7, 9, 11]);
      flag.plainField = !flag.stripes;
    }
    if (layout === 'hoist') flag.stripes = rng.pick([2, 3]);
    if (layout === 'diag') flag.inner = rng() < 0.6;
    if (layout === 'disc') flag.plainField = rng() < 0.6;
    return flag;
  }

  // A distinct flag for every nation.
  PN.makeFlags = function (world) {
    const rng = PN.makeRng(world.seed + ':flags');
    const seen = new Set();
    for (const n of world.nations) {
      let flag;
      for (let tries = 0; tries < 50; tries++) {
        flag = makeFlag(rng, n);
        const key = flag.layout + ':' + flag.colors.join(',') + ':' + flag.stripes + flag.wide + flag.inner;
        if (!seen.has(key)) {
          seen.add(key);
          break;
        }
      }
      n.flag = flag;
    }
  };

  // A flag for a nation born in play (see independence.js), unlike any other's.
  PN.makeFlagFor = function (world, nation, rng) {
    const key = (f) => f.layout + ':' + f.colors.join(',') + ':' + f.stripes + f.wide + f.inner;
    const seen = new Set(world.nations.filter((n) => n !== nation && n.flag).map((n) => key(n.flag)));
    let flag;
    for (let tries = 0; tries < 50; tries++) {
      flag = makeFlag(rng, nation);
      if (!seen.has(key(flag))) break;
    }
    return flag;
  };

  // ---- Emblems, one per government ----
  // Each is drawn centred on (x, y) at size s (about its radius), in one colour.

  function starPath(ctx, x, y, r, points, inner) {
    ctx.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / points;
      const rr = i % 2 ? r * inner : r;
      ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath();
  }

  const EMBLEMS = {
    monarchy(ctx, x, y, s) {
      // A crown: a band with three points, each tipped with a pearl.
      ctx.beginPath();
      ctx.moveTo(x - s, y + s * 0.6);
      ctx.lineTo(x - s, y - s * 0.35);
      ctx.lineTo(x - s * 0.5, y + s * 0.1);
      ctx.lineTo(x, y - s * 0.6);
      ctx.lineTo(x + s * 0.5, y + s * 0.1);
      ctx.lineTo(x + s, y - s * 0.35);
      ctx.lineTo(x + s, y + s * 0.6);
      ctx.closePath();
      ctx.fill();
      for (const [px, py] of [[-s, -s * 0.45], [0, -s * 0.72], [s, -s * 0.45]]) {
        ctx.beginPath();
        ctx.arc(x + px, y + py, s * 0.17, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    republic(ctx, x, y, s) {
      starPath(ctx, x, y, s, 5, 0.42);
      ctx.fill();
    },
    theocracy(ctx, x, y, s) {
      // A radiant sun.
      ctx.beginPath();
      ctx.arc(x, y, s * 0.42, 0, Math.PI * 2);
      ctx.fill();
      starPath(ctx, x, y, s, 12, 0.55);
      ctx.fill();
    },
    commune(ctx, x, y, s) {
      // A cogwheel.
      ctx.beginPath();
      const teeth = 8;
      for (let i = 0; i < teeth * 4; i++) {
        const a = (i * Math.PI * 2) / (teeth * 4);
        const rr = i % 4 < 2 ? s : s * 0.74;
        ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.moveTo(x + s * 0.34, y);
      ctx.arc(x, y, s * 0.34, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
    },
    junta(ctx, x, y, s) {
      // Crossed swords.
      for (const dir of [1, -1]) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(dir * Math.PI / 4);
        ctx.fillRect(-s * 0.09, -s * 1.05, s * 0.18, s * 1.5);
        ctx.fillRect(-s * 0.36, s * 0.42, s * 0.72, s * 0.14);
        ctx.fillRect(-s * 0.08, s * 0.56, s * 0.16, s * 0.34);
        ctx.restore();
      }
    },
    oligarchy(ctx, x, y, s) {
      // A coin: a ring around a square hole's worth of metal.
      ctx.beginPath();
      ctx.arc(x, y, s * 0.92, 0, Math.PI * 2);
      ctx.moveTo(x + s * 0.7, y);
      ctx.arc(x, y, s * 0.7, 0, Math.PI * 2, true);
      ctx.fill('evenodd');
      ctx.fillRect(x - s * 0.36, y - s * 0.36, s * 0.72, s * 0.72);
    },
    empire(ctx, x, y, s) {
      starPath(ctx, x, y, s * 1.05, 8, 0.5);
      ctx.fill();
    },
    confederation(ctx, x, y, s) {
      // Three clans, bound together.
      const pts = [[0, -0.52], [-0.55, 0.42], [0.55, 0.42]];
      ctx.lineWidth = s * 0.16;
      ctx.beginPath();
      for (const [px, py] of pts) ctx.lineTo(x + px * s, y + py * s);
      ctx.closePath();
      ctx.stroke();
      for (const [px, py] of pts) {
        ctx.beginPath();
        ctx.arc(x + px * s, y + py * s, s * 0.3, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    technocracy(ctx, x, y, s) {
      // A hexagon with a point at its heart.
      ctx.lineWidth = s * 0.2;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = Math.PI / 6 + (i * Math.PI) / 3;
        ctx.lineTo(x + Math.cos(a) * s * 0.85, y + Math.sin(a) * s * 0.85);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, s * 0.26, 0, Math.PI * 2);
      ctx.fill();
    },
  };

  // The colour an emblem takes against the colour behind it.
  function contrast(flag, behind) {
    if (isMetal(behind)) return hex(flag.colors.find((c) => !isMetal(c) && c !== behind) || 'black');
    return hex(flag.colors.find((c) => isMetal(c)) || 'white');
  }

  // Draws a nation's flag into the rectangle (x, y, w, h).
  PN.drawFlag = function (ctx, nation, x, y, w, h) {
    const flag = nation.flag;
    if (!flag) return;
    const [a, b, c] = flag.colors;
    const A = hex(a);
    const B = hex(b);
    const C = hex(c);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    const fill = (col, rx, ry, rw, rh) => {
      ctx.fillStyle = col;
      ctx.fillRect(x + rx, y + ry, rw, rh);
    };
    const poly = (col, pts) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      for (const [px, py] of pts) ctx.lineTo(x + px, y + py);
      ctx.closePath();
      ctx.fill();
    };
    // Where the emblem goes, what is behind it, and whether it sits on a disc.
    let ex = w / 2;
    let ey = h / 2;
    let es = h * 0.24;
    let behind = b;
    let disc = null;

    switch (flag.layout) {
      case 'h2':
        fill(A, 0, 0, w, h / 2);
        fill(B, 0, h / 2, w, h / 2 + 1);
        disc = isMetal(a) ? c : 'white';
        break;
      case 'h3': {
        const mid = flag.wide ? h / 2 : h / 3;
        const edge = (h - mid) / 2;
        fill(A, 0, 0, w, edge + 1);
        fill(B, 0, edge, w, mid + 1);
        fill(C, 0, edge + mid, w, edge + 1);
        es = mid * (flag.wide ? 0.4 : 0.62);
        break;
      }
      case 'v3': {
        const mid = flag.wide ? w / 2 : w / 3;
        const edge = (w - mid) / 2;
        fill(A, 0, 0, edge + 1, h);
        fill(B, edge, 0, mid + 1, h);
        fill(C, edge + mid, 0, edge + 1, h);
        es = Math.min(mid * 0.4, h * 0.26);
        break;
      }
      case 'nordic': {
        const t = h * 0.22;
        const cx = w * 0.36;
        fill(A, 0, 0, w, h);
        fill(B, cx - t / 2, 0, t, h);
        fill(B, 0, h / 2 - t / 2, w, t);
        if (flag.inner) {
          fill(C, cx - t / 4, 0, t / 2, h);
          fill(C, 0, h / 2 - t / 4, w, t / 2);
        }
        ex = (cx - t / 2) / 2;
        ey = (h / 2 - t / 2) / 2;
        es = Math.min(ex, ey) * 0.7;
        behind = a;
        break;
      }
      case 'canton': {
        if (flag.stripes) {
          const sh = h / flag.stripes;
          for (let i = 0; i < flag.stripes; i++) fill(i % 2 ? B : A, 0, i * sh, w, sh + 1);
        } else {
          fill(A, 0, 0, w, h);
        }
        const cw = w * 0.42;
        const ch = flag.stripes ? (h / flag.stripes) * Math.ceil(flag.stripes / 2) : h / 2;
        fill(flag.stripes ? C : B, 0, 0, cw, ch);
        ex = cw / 2;
        ey = ch / 2;
        es = Math.min(cw, ch) * 0.3;
        behind = flag.stripes ? c : b;
        break;
      }
      case 'hoist': {
        const n = flag.stripes;
        const sh = h / n;
        const bands = n === 2 ? [B, A] : [A, B, A];
        for (let i = 0; i < n; i++) fill(bands[i], 0, i * sh, w, sh + 1);
        poly(C, [[0, 0], [w * 0.42, h / 2], [0, h]]);
        ex = w * 0.13;
        es = h * 0.15;
        behind = c;
        break;
      }
      case 'diag':
        poly(A, [[0, 0], [w, 0], [0, h]]);
        poly(flag.inner ? C : B, [[w, 0], [w, h], [0, h]]);
        if (flag.inner) {
          ctx.strokeStyle = B;
          ctx.lineWidth = h * 0.2;
          ctx.beginPath();
          ctx.moveTo(x - w * 0.1, y + h * 1.1);
          ctx.lineTo(x + w * 1.1, y - h * 0.1);
          ctx.stroke();
        }
        ex = w * 0.24;
        ey = h * 0.3;
        es = h * 0.17;
        behind = a;
        break;
      case 'saltire':
        fill(A, 0, 0, w, h);
        ctx.strokeStyle = B;
        ctx.lineWidth = h * 0.2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y + h);
        ctx.moveTo(x + w, y);
        ctx.lineTo(x, y + h);
        ctx.stroke();
        disc = a;
        es = h * 0.2;
        break;
      case 'border': {
        const t = h * 0.13;
        fill(B, 0, 0, w, h);
        fill(A, t, t, w - t * 2, h - t * 2);
        behind = a;
        break;
      }
      case 'disc':
        if (flag.plainField) fill(A, 0, 0, w, h);
        else {
          fill(A, 0, 0, w, h / 2);
          fill(C, 0, h / 2, w, h / 2 + 1);
        }
        ctx.fillStyle = B;
        ctx.beginPath();
        ctx.arc(x + w / 2, y + h / 2, h * 0.32, 0, Math.PI * 2);
        ctx.fill();
        es = h * 0.2;
        break;
      case 'quarter':
        fill(A, 0, 0, w / 2, h / 2);
        fill(B, w / 2, 0, w / 2, h / 2);
        fill(B, 0, h / 2, w / 2, h / 2);
        fill(A, w / 2, h / 2, w / 2, h / 2);
        disc = c;
        es = h * 0.2;
        break;
    }

    if (disc) {
      ctx.fillStyle = hex(disc);
      ctx.beginPath();
      ctx.arc(x + ex, y + ey, es * 1.4, 0, Math.PI * 2);
      ctx.fill();
      behind = disc;
    }
    const col = contrast(flag, behind);
    ctx.fillStyle = col;
    ctx.strokeStyle = col;
    (EMBLEMS[nation.government] || EMBLEMS.republic)(ctx, x + ex, y + ey, es);
    ctx.restore();
  };

  // A flag as a small canvas for the page (sharp on high-density screens).
  PN.flagCanvas = function (nation, w, h) {
    const canvas = document.createElement('canvas');
    const dpr = Math.max(1, Math.ceil(globalThis.devicePixelRatio || 1));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.className = 'flag';
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    PN.drawFlag(ctx, nation, 0, 0, w, h);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Flag of ' + nation.name);
    return canvas;
  };
})((globalThis.PN = globalThis.PN || {}));
