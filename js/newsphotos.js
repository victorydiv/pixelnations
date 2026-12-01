// News photos: small black-and-white "wire photos" for the newspaper. Each is
// drawn on a canvas to suit the story (an earthquake, a riot, a handshake...),
// then given film grain, contrast and a vignette. No image files are needed,
// and the same story always gets the same picture.
(function (PN) {
  'use strict';

  // Which picture suits a story. Headlines are checked first, then (for rules
  // tied to the story's kind) its text, then the kind's default.
  // [kind or null for any, pattern or null for the default, scene]
  const RULES = [
    ['disaster', /relief effort/i, 'relief'],
    ['disaster', /earthquake/i, 'rubble'],
    ['disaster', /erupt|explodes|\bash\b/i, 'volcano'],
    ['disaster', /tsunami/i, 'wave'],
    ['disaster', /hurricane/i, 'storm'],
    ['disaster', /tornado/i, 'tornado'],
    ['disaster', /flood/i, 'flood'],
    ['disaster', /fire/i, 'fire'],
    ['union', /rejects|declines/i, 'podium'],
    ['union', null, 'rally'],
    [null, /bridge/i, 'bridge'],
    [null, /\baid\b|relief/i, 'convoy'],
    ['war', /peace|armistice|surrender|terms|ceasefire|truce/i, 'handshake'],
    ['military', /fleet/i, 'warship'],
    ['military', /wing/i, 'aircraft'],
    ['military', /\bopens\b|\bbase\b|abandons/i, 'base'],
    ['trade', /timber|forest/i, 'logging'],
    ['trade', /\boil\b|derrick/i, 'derrick'],
    ['trade', /mine|colliery|ironworks|coal|iron|gold|uranium/i, 'mine'],
    ['covert', /civil war|fighting/i, 'battle'],
    ['covert', /rising|uprising|insurg|revolution|unrest|crowd|coup/i, 'rally'],
    ['diplomacy', /embargo|sanction/i, 'embargo'],
    ['diplomacy', /embass/i, 'embassy'],
    ['diplomacy', /declares war|\bwar\b/i, 'battle'],
    ['war', null, 'battle'],
    ['military', null, 'troops'],
    ['trade', null, 'docks'],
    ['money', null, 'bank'],
    ['unrest', null, 'riot'],
    ['secession', null, 'rally'],
    ['covert', null, 'spy'],
    ['intel', null, 'spy'],
    ['reform', null, 'podium'],
    ['start', null, 'podium'],
    ['tension', null, 'border'],
    ['leader', /coup|seizes|ousted/i, 'troops'],
    ['leader', /election|re-elects|wins/i, 'ballot'],
    ['leader', null, 'podium'],
    ['diplomacy', null, 'handshake'],
  ];

  PN.newsScene = function (e) {
    const kindOk = (r) => r[0] === null || r[0] === e.kind;
    for (const r of RULES) if (r[1] && kindOk(r) && r[1].test(e.headline || '')) return r[2];
    for (const r of RULES) if (r[1] && r[0] === e.kind && r[1].test(e.text || '')) return r[2];
    const d = RULES.find((r) => !r[1] && r[0] === e.kind);
    return d ? d[2] : 'handshake';
  };

  const CAPTIONS = {
    rubble: ['Rescuers dig through the rubble.', 'Survivors pick through what is left of their street.', 'Whole blocks were reduced to rubble.'],
    volcano: ['Ash pours from the summit.', 'The eruption seen from the valley below.', 'A column of ash rises over the town.'],
    wave: ['The wave strikes the harbour front.', 'Water surges over the sea wall.'],
    storm: ['Palms bend before the storm.', 'The storm comes ashore.', 'Wind and rain lash the coast.'],
    tornado: ['The funnel crosses open farmland.', 'A twister touches down on the plains.'],
    flood: ['Rooftops are all that show above the water.', 'Residents are ferried to safety by boat.'],
    fire: ['Flames race through the forest.', 'Smoke darkens the sky over the hills.'],
    relief: ['A relief camp for the homeless.', 'Tents go up for the displaced.'],
    convoy: ['Aid trucks on the road.', 'A relief convoy sets out.'],
    bridge: ['The river crossing.', 'Engineers at the crossing.'],
    handshake: ['Envoys shake hands for the cameras.', 'A handshake at the ministry.', 'Delegates meet in the capital.'],
    battle: ['Armour moves up to the front.', 'Smoke hangs over the line.', 'Tanks advance under fire.'],
    troops: ['Troops on the march.', 'A column of infantry passes through town.'],
    warship: ['The fleet at sea.', 'A warship puts out from harbour.'],
    aircraft: ['Aircraft in formation.', 'A flight passes overhead.'],
    base: ['The new garrison.', 'Behind the wire.'],
    logging: ['Timber stacked for shipment.', 'Felling in the forests.'],
    derrick: ['Derricks on the oil field.', 'The oil field at work.'],
    mine: ['The pithead.', 'Miners at the shaft.'],
    docks: ['Cargo on the quay.', 'Cranes at work in the harbour.'],
    bank: ['The treasury building.', 'Queues outside the national bank.'],
    riot: ['Protesters fill the street.', 'Crowds clash with police.', 'Placards in the main square.'],
    rally: ['Flags in the square.', 'The crowd will not go home.'],
    spy: ['A figure in the shadows.', 'Night in the capital.'],
    podium: ['An address to the nation.', 'The crowd hears the new government.'],
    border: ['The frontier post.', 'Guards watch the border.'],
    embargo: ['Ships lie idle in port.', 'The harbour gates stay shut.'],
    embassy: ['The embassy.', 'The legation building.'],
    ballot: ['Voters queue at a polling station.', 'Counting the ballots.', 'Supporters celebrate the result.'],
  };

  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  // ---- Drawing kit ----
  // Everything is drawn in shades of grey; v is 0 (black) .. 255 (white).
  function kit(ctx, w, h, rng) {
    const grey = (v, a) => { v = Math.max(0, Math.min(255, Math.round(v))); return a === undefined ? 'rgb(' + v + ',' + v + ',' + v + ')' : 'rgba(' + v + ',' + v + ',' + v + ',' + a + ')'; };
    const k = {
      w, h, rng, grey,
      fill(v, a) { ctx.fillStyle = grey(v, a); },
      lin(x0, y0, x1, y1, stops) {
        const g = ctx.createLinearGradient && ctx.createLinearGradient(x0, y0, x1, y1);
        if (!g || !g.addColorStop) return grey(stops[0][1]);
        for (const [at, v, a] of stops) g.addColorStop(at, grey(v, a));
        return g;
      },
      sky(top, bottom, y1) { ctx.fillStyle = k.lin(0, 0, 0, y1 || h, [[0, top], [1, bottom]]); ctx.fillRect(0, 0, w, y1 || h); },
      rect(x, y, rw, rh, v, a) { k.fill(v, a); ctx.fillRect(x, y, rw, rh); },
      poly(pts, v, a) {
        k.fill(v, a);
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        ctx.fill();
      },
      circle(x, y, r, v, a) { k.fill(v, a); ctx.beginPath(); ctx.arc(x, y, Math.max(0.1, r), 0, Math.PI * 2); ctx.fill(); },
      ellipse(x, y, rx, ry, v, a) { k.fill(v, a); ctx.beginPath(); ctx.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, Math.PI * 2); ctx.fill(); },
      line(x0, y0, x1, y1, v, lw, a) { ctx.strokeStyle = grey(v, a); ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); },
      // Rolling ground from y, filled to the bottom.
      hills(y, amp, v, waves) {
        const pts = [[0, h]];
        const ph = rng() * 6;
        for (let x = 0; x <= w; x += w / 24) pts.push([x, y + Math.sin(x / w * (waves || 3) * Math.PI + ph) * amp + (rng() - 0.5) * amp * 0.3]);
        pts.push([w, h]);
        k.poly(pts, v);
      },
      // A row of buildings standing on y.
      skyline(y, v, minH, maxH, windows) {
        let x = -rng() * 20;
        while (x < w) {
          const bw = w * (0.05 + rng() * 0.09);
          const bh = h * (minH + rng() * (maxH - minH));
          k.rect(x, y - bh, bw, bh, v);
          if (rng() < 0.3) k.rect(x + bw * 0.3, y - bh - h * 0.04, bw * 0.15, h * 0.04, v); // chimney or water tank
          if (windows) {
            for (let wy = y - bh + 4; wy < y - 6; wy += 7) for (let wx = x + 3; wx < x + bw - 4; wx += 6) if (rng() < 0.5) k.rect(wx, wy, 2.5, 3, Math.min(255, v + 45));
          }
          x += bw + rng() * 3;
        }
      },
      // A standing figure, feet at (x, y), s tall.
      person(x, y, s, v, opts) {
        const o = opts || {};
        k.circle(x, y - s * 0.88, s * 0.1, v);
        if (o.hat) k.rect(x - s * 0.13, y - s * 0.99, s * 0.26, s * 0.05, v);
        if (o.helmet) k.ellipse(x, y - s * 0.92, s * 0.13, s * 0.08, v);
        k.poly([[x - s * 0.16, y - s * 0.76], [x + s * 0.16, y - s * 0.76], [x + (o.coat ? 0.2 : 0.12) * s, y - s * (o.coat ? 0.18 : 0.4)], [x - (o.coat ? 0.2 : 0.12) * s, y - s * (o.coat ? 0.18 : 0.4)]], v);
        k.line(x - s * 0.06, y - s * 0.42, x - s * 0.08, y, v, s * 0.09);
        k.line(x + s * 0.06, y - s * 0.42, x + s * 0.08, y, v, s * 0.09);
        if (o.rifle) k.line(x + s * 0.14, y - s * 0.95, x + s * 0.2, y - s * 0.4, v, s * 0.04);
        if (o.sign) { k.line(x + s * 0.1, y - s * 0.7, x + s * 0.12, y - s * 1.35, v, s * 0.04); k.rect(x - s * 0.15, y - s * 1.6, s * 0.55, s * 0.3, Math.min(255, v + 170)); }
        if (o.flag) { k.line(x + s * 0.1, y - s * 0.7, x + s * 0.12, y - s * 1.6, v, s * 0.04); k.poly([[x + s * 0.12, y - s * 1.6], [x + s * 0.6, y - s * 1.5 + (rng() - 0.5) * s * 0.1], [x + s * 0.12, y - s * 1.3]], rng() < 0.5 ? v : Math.min(255, v + 120)); }
      },
      // A crowd between rows y0 (far) and y1 (near), figures growing nearer the camera.
      crowd(y0, y1, n, vFar, vNear, s0, s1, opts) {
        const rows = [];
        for (let i = 0; i < n; i++) rows.push(rng());
        rows.sort((a, b) => a - b);
        for (const t of rows) {
          const o = {};
          if (opts && opts.sign && rng() < opts.sign) o.sign = true;
          if (opts && opts.flag && rng() < opts.flag) o.flag = true;
          for (const key of ['helmet', 'rifle', 'hat']) if (opts && opts[key]) o[key] = true;
          k.person(rng() * w, y0 + (y1 - y0) * t, s0 + (s1 - s0) * t, Math.round(vFar + (vNear - vFar) * t), o);
        }
      },
      // A conifer.
      tree(x, y, s, v) {
        k.rect(x - s * 0.03, y - s * 0.2, s * 0.06, s * 0.2, v);
        for (let i = 0; i < 3; i++) k.poly([[x, y - s * (1 - i * 0.22)], [x + s * (0.18 + i * 0.07), y - s * (0.45 - i * 0.12)], [x - s * (0.18 + i * 0.07), y - s * (0.45 - i * 0.12)]], v);
      },
      // Billowing smoke or cloud: overlapping soft circles.
      smoke(x, y, r, v, n, spread, rise) {
        for (let i = 0; i < n; i++) {
          const t = i / n;
          k.circle(x + (rng() - 0.5) * spread * (0.4 + t), y - rise * t + (rng() - 0.5) * r * 0.5, r * (0.6 + t * 0.9 + rng() * 0.3), v + (rng() - 0.5) * 30, 0.55);
        }
      },
      // A lattice tower (derrick, crane, headframe): legs plus cross-bracing.
      lattice(x, y, bw, th, v, lw) {
        k.line(x - bw / 2, y, x - bw * 0.1, y - th, v, lw);
        k.line(x + bw / 2, y, x + bw * 0.1, y - th, v, lw);
        for (let i = 0; i < 6; i++) {
          const t0 = i / 6;
          const t1 = (i + 1) / 6;
          const wa = bw / 2 - (bw * 0.4) * t0;
          const wb = bw / 2 - (bw * 0.4) * t1;
          k.line(x - wa, y - th * t0, x + wb, y - th * t1, v, lw * 0.6);
          k.line(x + wa, y - th * t0, x - wb, y - th * t1, v, lw * 0.6);
          k.line(x - wb, y - th * t1, x + wb, y - th * t1, v, lw * 0.6);
        }
      },
      tank(x, y, s, v) {
        k.poly([[x - s, y], [x + s, y], [x + s * 1.15, y - s * 0.3], [x - s * 1.15, y - s * 0.3]], v);
        for (let i = -3; i <= 3; i++) k.circle(x + i * s * 0.28, y - s * 0.12, s * 0.12, Math.min(255, v + 30));
        k.rect(x - s * 0.95, y - s * 0.55, s * 1.9, s * 0.27, v);
        k.poly([[x - s * 0.45, y - s * 0.55], [x + s * 0.35, y - s * 0.55], [x + s * 0.25, y - s * 0.85], [x - s * 0.35, y - s * 0.85]], v);
        k.line(x + s * 0.3, y - s * 0.72, x + s * 1.4, y - s * 0.8, v, s * 0.09);
      },
      truck(x, y, s, v) {
        k.rect(x - s, y - s * 0.75, s * 1.4, s * 0.6, v);
        k.poly([[x + s * 0.42, y - s * 0.15], [x + s, y - s * 0.15], [x + s, y - s * 0.4], [x + s * 0.75, y - s * 0.6], [x + s * 0.42, y - s * 0.6]], v);
        k.circle(x - s * 0.6, y - s * 0.1, s * 0.16, 20);
        k.circle(x + s * 0.7, y - s * 0.1, s * 0.16, 20);
      },
      ship(x, y, s, v) {
        k.poly([[x - s, y - s * 0.15], [x + s * 1.1, y - s * 0.15], [x + s * 0.9, y + s * 0.08], [x - s * 0.85, y + s * 0.08]], v);
        k.rect(x - s * 0.35, y - s * 0.45, s * 0.6, s * 0.3, v);
        k.rect(x - s * 0.15, y - s * 0.62, s * 0.25, s * 0.17, v);
        k.rect(x - s * 0.02, y - s * 0.85, s * 0.04, s * 0.25, v);
        k.rect(x + s * 0.45, y - s * 0.27, s * 0.18, s * 0.12, v);
        k.line(x + s * 0.55, y - s * 0.22, x + s * 0.85, y - s * 0.26, v, s * 0.04);
        k.rect(x - s * 0.7, y - s * 0.27, s * 0.18, s * 0.12, v);
      },
      plane(x, y, s, v) {
        k.ellipse(x, y, s, s * 0.12, v);
        k.poly([[x - s * 0.1, y], [x + s * 0.25, y], [x - s * 0.15, y + s * 0.75], [x - s * 0.35, y + s * 0.75]], v);
        k.poly([[x - s * 0.1, y], [x + s * 0.25, y], [x - s * 0.15, y - s * 0.75], [x - s * 0.35, y - s * 0.75]], v);
        k.poly([[x - s * 0.8, y], [x - s * 0.95, y - s * 0.3], [x - s * 1.0, y]], v);
      },
      // Classical front: steps, columns and a pediment.
      facade(x, y, fw, fh, v, flag) {
        k.rect(x - fw * 0.55, y - fh * 0.08, fw * 1.1, fh * 0.08, v + 20);
        k.rect(x - fw * 0.5, y - fh * 0.75, fw, fh * 0.67, v - 50);
        const cols = 6;
        for (let i = 0; i < cols; i++) k.rect(x - fw * 0.46 + i * (fw * 0.92 / (cols - 1)) - fw * 0.025, y - fh * 0.75, fw * 0.05, fh * 0.67, v + 30);
        k.rect(x - fw * 0.52, y - fh * 0.82, fw * 1.04, fh * 0.07, v + 15);
        k.poly([[x - fw * 0.54, y - fh * 0.82], [x + fw * 0.54, y - fh * 0.82], [x, y - fh]], v + 5);
        if (flag) { k.line(x, y - fh, x, y - fh * 1.35, 40, 2); k.poly([[x, y - fh * 1.35], [x + fw * 0.2, y - fh * 1.3], [x, y - fh * 1.22]], 60); }
      },
      water(y, v) {
        k.rect(0, y, w, h - y, v);
        for (let i = 0; i < 40; i++) {
          const yy = y + rng() * (h - y);
          const xx = rng() * w;
          k.line(xx, yy, xx + 6 + rng() * 14 * (yy / h), yy, Math.min(255, v + 40), 1, 0.7);
        }
      },
      ctx,
    };
    return k;
  }

  // ---- The scenes ----
  const SCENES = {
    rubble(k) {
      k.sky(205, 175, k.h * 0.7);
      k.skyline(k.h * 0.62, 150, 0.15, 0.35, true);
      k.smoke(k.w * 0.5, k.h * 0.55, k.h * 0.18, 190, 14, k.w * 0.9, 0); // dust
      k.rect(0, k.h * 0.6, k.w, k.h * 0.4, 120);
      // Broken walls with jagged tops.
      for (let i = 0; i < 4; i++) {
        const x = k.w * (0.05 + i * 0.25 + k.rng() * 0.08);
        const bw = k.w * 0.14;
        const top = k.h * (0.25 + k.rng() * 0.2);
        const pts = [[x, k.h * 0.75], [x, top]];
        for (let j = 1; j <= 5; j++) pts.push([x + (bw * j) / 5, top + k.rng() * k.h * 0.25]);
        pts.push([x + bw, k.h * 0.75]);
        k.poly(pts, 70 + k.rng() * 30);
        for (let wy = top + 10; wy < k.h * 0.7; wy += 12) k.rect(x + bw * 0.2, wy, bw * 0.15, 6, 30);
      }
      // The heap.
      for (let i = 0; i < 70; i++) {
        const x = k.rng() * k.w;
        const y = k.h * (0.72 + k.rng() * 0.28);
        const s = 3 + k.rng() * 10;
        k.poly([[x, y], [x + s, y - s * 0.4], [x + s * 1.3, y + s * 0.3], [x + s * 0.2, y + s * 0.5]], 40 + k.rng() * 120);
      }
      for (let i = 0; i < 4; i++) k.person(k.w * (0.2 + k.rng() * 0.6), k.h * (0.78 + k.rng() * 0.1), k.h * 0.17, 25, { helmet: true });
    },
    volcano(k) {
      k.sky(185, 225);
      const x = k.w * (0.4 + k.rng() * 0.2);
      // The ash column: dark at the vent, spreading into a broad cloud.
      for (let i = 0; i < 24; i++) {
        const t = i / 23;
        k.circle(x + (k.rng() - 0.5) * k.w * 0.1 * (1 + t * 3) + t * k.w * 0.08, k.h * (0.3 - t * 0.32), k.h * (0.06 + t * 0.13), 45 + t * 55 + k.rng() * 20, 0.75);
      }
      k.poly([[x - k.w * 0.6, k.h], [x - k.w * 0.06, k.h * 0.32], [x + k.w * 0.06, k.h * 0.32], [x + k.w * 0.6, k.h]], 70);
      for (let i = 0; i < 5; i++) { const dx = (k.rng() - 0.5) * k.w * 0.08; k.line(x + dx, k.h * 0.34, x + dx * 3 + (k.rng() - 0.5) * k.w * 0.16, k.h * (0.55 + k.rng() * 0.3), 215, 1.5 + k.rng() * 2, 0.75); }
      k.skyline(k.h, 20, 0.05, 0.12, false);
    },
    wave(k) {
      k.sky(165, 205, k.h * 0.62);
      k.skyline(k.h * 0.62, 120, 0.04, 0.1, false); // the far shore
      k.water(k.h * 0.62, 120);
      const cx = k.w * (0.3 + k.rng() * 0.12);
      // A dark wall of water rearing up from the left, its face lighter, curling at the top.
      k.poly([[0, k.h], [0, k.h * 0.2], [cx * 0.6, k.h * 0.1], [cx, k.h * 0.12], [cx + k.w * 0.14, k.h * 0.22], [cx + k.w * 0.12, k.h * 0.32], [cx + k.w * 0.05, k.h * 0.3], [cx + k.w * 0.18, k.h * 0.62], [cx + k.w * 0.34, k.h * 0.9], [cx + k.w * 0.34, k.h]], 40);
      k.poly([[cx + k.w * 0.05, k.h * 0.3], [cx + k.w * 0.12, k.h * 0.32], [cx + k.w * 0.22, k.h * 0.62], [cx + k.w * 0.36, k.h * 0.9], [cx + k.w * 0.3, k.h * 0.9], [cx + k.w * 0.16, k.h * 0.62]], 95);
      for (let i = 0; i < 70; i++) { const t = k.rng(); k.circle(cx * (0.2 + t * 0.95) + (k.rng() - 0.3) * 14, k.h * (0.1 + (t > 0.8 ? (t - 0.8) * 0.9 : 0)) + (k.rng() - 0.5) * 12, 1 + k.rng() * 3, 240, 0.9); }
      for (let i = 0; i < 30; i++) k.circle(cx + k.w * (0.2 + k.rng() * 0.2), k.h * (0.55 + k.rng() * 0.4), 1.5 + k.rng() * 3.5, 230, 0.85);
      // The harbour front about to be hit.
      let x = cx + k.w * 0.4;
      while (x < k.w) { const bw = k.w * (0.05 + k.rng() * 0.05); const bh = k.h * (0.15 + k.rng() * 0.15); k.rect(x, k.h * 0.92 - bh, bw, bh, 30); for (let wy = k.h * 0.92 - bh + 4; wy < k.h * 0.9; wy += 7) k.rect(x + 3, wy, bw - 6, 2, 90); x += bw + 2; }
      k.rect(cx + k.w * 0.34, k.h * 0.92, k.w, k.h * 0.08, 25);
    },    storm(k) {
      k.sky(55, 120);
      for (let i = 0; i < 5; i++) k.smoke(k.rng() * k.w, k.h * 0.12, k.h * 0.15, 70 + i * 8, 8, k.w * 0.5, 0);
      k.water(k.h * 0.72, 90);
      for (let i = 0; i < 90; i++) { const x = k.rng() * k.w * 1.3; const y = k.rng() * k.h; k.line(x, y, x - 10, y + 22, 200, 0.8, 0.45); }
      k.rect(0, k.h * 0.85, k.w, k.h * 0.15, 40);
      for (let i = 0; i < 3; i++) {
        // Palms bent over by the wind.
        const x = k.w * (0.15 + i * 0.3 + k.rng() * 0.1);
        const bend = k.w * (0.12 + k.rng() * 0.06);
        const top = [x - bend, k.h * (0.3 + k.rng() * 0.1)];
        k.ctx.strokeStyle = k.grey(20);
        k.ctx.lineWidth = 4;
        k.ctx.beginPath();
        k.ctx.moveTo(x, k.h * 0.86);
        k.ctx.quadraticCurveTo(x, top[1] + k.h * 0.2, top[0], top[1]);
        k.ctx.stroke();
        for (let f = 0; f < 6; f++) k.line(top[0], top[1], top[0] - k.w * (0.06 + k.rng() * 0.1), top[1] + (k.rng() - 0.3) * k.h * 0.18, 20, 2.5);
      }
    },
    tornado(k) {
      k.sky(70, 150, k.h * 0.75);
      k.smoke(k.w * 0.5, k.h * 0.05, k.h * 0.18, 60, 14, k.w * 1.2, 0);
      k.rect(0, k.h * 0.75, k.w, k.h * 0.25, 130);
      for (let i = 0; i < 12; i++) k.line(0, k.h * (0.78 + i * 0.02), k.w, k.h * (0.78 + i * 0.02), 110, 1, 0.6);
      const x = k.w * (0.4 + k.rng() * 0.3);
      for (let i = 0; i < 30; i++) {
        const t = i / 29;
        k.ellipse(x + Math.sin(t * 3) * k.w * 0.05 * t, k.h * (0.15 + t * 0.6), k.w * (0.16 - t * 0.14), k.h * 0.03, 55 + t * 15, 0.8);
      }
      for (let i = 0; i < 30; i++) k.rect(x + (k.rng() - 0.5) * k.w * 0.18, k.h * (0.62 + k.rng() * 0.14), 2, 2, 30);
      // A farmhouse and its fence.
      const fx = k.w * 0.12;
      k.rect(fx, k.h * 0.68, k.w * 0.12, k.h * 0.08, 35);
      k.poly([[fx - 4, k.h * 0.68], [fx + k.w * 0.06, k.h * 0.6], [fx + k.w * 0.12 + 4, k.h * 0.68]], 35);
      for (let i = 0; i < 14; i++) k.rect(k.w * (0.3 + i * 0.05), k.h * 0.82, 2, 10, 40);
      k.line(k.w * 0.3, k.h * 0.84, k.w, k.h * 0.84, 40, 1.2);
    },
    flood(k) {
      k.sky(150, 205, k.h * 0.5);
      k.hills(k.h * 0.45, k.h * 0.04, 110);
      k.water(k.h * 0.52, 150);
      for (let i = 0; i < 5; i++) {
        const x = k.w * (0.05 + i * 0.2 + k.rng() * 0.05);
        const y = k.h * (0.6 + k.rng() * 0.2);
        const s = k.w * (0.08 + k.rng() * 0.04);
        k.rect(x, y - s * 0.25, s, s * 0.25, 60);
        k.poly([[x - 3, y - s * 0.25], [x + s / 2, y - s * 0.7], [x + s + 3, y - s * 0.25]], 35);
        k.line(x - 4, y + 1, x + s + 4, y + 1, 230, 1.2, 0.8);
      }
      for (let i = 0; i < 3; i++) { const x = k.rng() * k.w; k.tree(x, k.h * 0.62, k.h * 0.25, 45); }
      const bx = k.w * (0.55 + k.rng() * 0.2);
      k.poly([[bx - 26, k.h * 0.86], [bx + 26, k.h * 0.86], [bx + 20, k.h * 0.91], [bx - 20, k.h * 0.91]], 30);
      for (let i = -1; i <= 1; i++) k.person(bx + i * 12, k.h * 0.87, k.h * 0.12, 25);
    },
    fire(k) {
      k.sky(35, 215, k.h * 0.7);
      k.smoke(k.w * 0.55, k.h * 0.45, k.h * 0.15, 70, 22, k.w * 0.6, k.h * 0.45);
      for (let i = 0; i < 26; i++) {
        const x = (i / 25) * k.w + (k.rng() - 0.5) * 10;
        const y = k.h * (0.62 + Math.sin(i / 4) * 0.04);
        const fh = k.h * (0.08 + k.rng() * 0.18);
        k.poly([[x - 8, y], [x - 3, y - fh * 0.6], [x, y - fh], [x + 4, y - fh * 0.5], [x + 9, y]], 235, 0.85);
      }
      for (let i = 0; i < 18; i++) k.tree(k.rng() * k.w, k.h * (0.66 + k.rng() * 0.08), k.h * (0.25 + k.rng() * 0.2), 15);
      k.rect(0, k.h * 0.74, k.w, k.h * 0.26, 18);
    },
    relief(k) {
      k.sky(180, 215, k.h * 0.5);
      k.hills(k.h * 0.48, k.h * 0.05, 140);
      k.rect(0, k.h * 0.55, k.w, k.h * 0.45, 165);
      for (let r = 0; r < 3; r++) for (let i = 0; i < 6; i++) {
        const s = k.w * (0.06 + r * 0.03);
        const x = k.w * (i / 5) + (r % 2) * s * 0.6 - s / 2;
        const y = k.h * (0.6 + r * 0.14);
        k.poly([[x, y], [x + s / 2, y - s * 0.55], [x + s, y]], 225 - r * 15);
        k.poly([[x + s * 0.4, y], [x + s / 2, y - s * 0.3], [x + s * 0.6, y]], 60);
      }
      for (let i = 0; i < 5; i++) k.rect(k.w * (0.1 + k.rng() * 0.8), k.h * 0.9, 14, 10, 90);
      k.crowd(k.h * 0.75, k.h * 0.98, 7, 70, 30, k.h * 0.12, k.h * 0.22);
    },
    convoy(k) {
      k.sky(170, 220, k.h * 0.5);
      k.hills(k.h * 0.45, k.h * 0.05, 120);
      k.rect(0, k.h * 0.5, k.w, k.h * 0.5, 150);
      k.poly([[k.w * 0.45, k.h * 0.5], [k.w * 0.55, k.h * 0.5], [k.w * 1.1, k.h], [-k.w * 0.1, k.h]], 95);
      for (let i = 0; i < 4; i++) {
        const t = i / 3;
        const s = k.w * (0.04 + t * 0.14);
        k.truck(k.w * (0.5 - t * 0.12), k.h * (0.55 + t * 0.4), s, 40 - t * 15);
        k.rect(k.w * (0.5 - t * 0.12) - s * 0.55, k.h * (0.55 + t * 0.4) - s * 0.62, s * 0.4, s * 0.34, 230);
      }
    },
    bridge(k, e) {
      k.sky(175, 215, k.h * 0.5);
      k.hills(k.h * 0.45, k.h * 0.06, 120);
      k.water(k.h * 0.6, 120);
      k.rect(0, k.h * 0.5, k.w, k.h * 0.1, 110);
      const broken = !/reopen|rebuilt|back/i.test(e.headline || '');
      const y = k.h * 0.45;
      for (let i = 0; i < 4; i++) k.rect(k.w * (0.12 + i * 0.25), y, k.w * 0.04, k.h * 0.3, 70);
      if (broken) {
        k.rect(0, y - 6, k.w * 0.42, 7, 40);
        k.poly([[k.w * 0.42, y - 6], [k.w * 0.5, y + k.h * 0.2], [k.w * 0.47, y + k.h * 0.22], [k.w * 0.4, y + 1]], 45);
        k.rect(k.w * 0.62, y - 6, k.w * 0.38, 7, 40);
        k.poly([[k.w * 0.62, y - 6], [k.w * 0.56, y + k.h * 0.18], [k.w * 0.59, y + k.h * 0.2], [k.w * 0.64, y + 1]], 45);
        k.smoke(k.w * 0.52, k.h * 0.3, k.h * 0.1, 120, 8, k.w * 0.2, k.h * 0.15);
      } else {
        k.rect(0, y - 6, k.w, 7, 40);
        for (let i = 0; i < 20; i++) k.line(k.w * i / 20, y - 6, k.w * i / 20, y - 14, 40, 1);
        k.line(0, y - 14, k.w, y - 14, 40, 1.5);
        k.truck(k.w * 0.4, y - 6, k.w * 0.05, 30);
      }
    },
    handshake(k) {
      k.rect(0, 0, k.w, k.h, 175);
      k.facade(k.w * 0.5, k.h * 0.75, k.w * 0.95, k.h * 0.75, 190, false);
      for (const fx of [0.12, 0.88]) {
        k.line(k.w * fx, k.h * 0.2, k.w * fx, k.h * 0.95, 40, 2);
        k.poly([[k.w * fx, k.h * 0.2], [k.w * fx + (fx < 0.5 ? 1 : -1) * k.w * 0.08, k.h * 0.22], [k.w * fx + (fx < 0.5 ? 1 : -1) * k.w * 0.07, k.h * 0.55], [k.w * fx, k.h * 0.5]], fx < 0.5 ? 70 : 150);
      }
      const s = k.h * 0.62;
      k.person(k.w * 0.4, k.h * 0.98, s, 25);
      k.person(k.w * 0.6, k.h * 0.98, s, 35);
      k.line(k.w * 0.4 + s * 0.12, k.h * 0.98 - s * 0.62, k.w * 0.5, k.h * 0.98 - s * 0.5, 25, s * 0.07);
      k.line(k.w * 0.6 - s * 0.12, k.h * 0.98 - s * 0.62, k.w * 0.5, k.h * 0.98 - s * 0.5, 35, s * 0.07);
      k.circle(k.w * 0.5, k.h * 0.98 - s * 0.5, s * 0.05, 210);
      for (let i = 0; i < 3; i++) k.circle(k.w * (0.15 + k.rng() * 0.7), k.h * (0.2 + k.rng() * 0.3), 3, 255, 0.9); // camera flashes
    },
    battle(k) {
      k.sky(120, 180, k.h * 0.6);
      for (let i = 0; i < 4; i++) k.smoke(k.rng() * k.w, k.h * 0.5, k.h * 0.12, 80 + k.rng() * 60, 10, k.w * 0.3, k.h * 0.3);
      k.hills(k.h * 0.58, k.h * 0.04, 90);
      for (let i = 0; i < 3; i++) k.circle(k.rng() * k.w, k.h * (0.5 + k.rng() * 0.1), 6 + k.rng() * 8, 240, 0.9);
      k.rect(0, k.h * 0.75, k.w, k.h * 0.25, 70);
      k.tank(k.w * (0.35 + k.rng() * 0.2), k.h * 0.88, k.w * 0.17, 25);
      k.tank(k.w * 0.82, k.h * 0.7, k.w * 0.07, 50);
      k.crowd(k.h * 0.72, k.h * 0.98, 5, 50, 20, k.h * 0.1, k.h * 0.18, { helmet: true, rifle: true });
    },
    troops(k) {
      k.sky(185, 220, k.h * 0.5);
      k.skyline(k.h * 0.55, 140, 0.15, 0.35, true);
      k.rect(0, k.h * 0.55, k.w, k.h * 0.45, 150);
      for (let r = 0; r < 7; r++) {
        const t = r / 6;
        const s = k.h * (0.12 + t * 0.32);
        for (let c = 0; c < 4; c++) k.person(k.w * (0.3 + c * 0.13 * (0.5 + t)) + t * k.w * 0.05, k.h * (0.58 + t * 0.4), s, 90 - t * 70, { helmet: true, rifle: true });
      }
    },
    warship(k) {
      k.sky(160, 215, k.h * 0.6);
      k.smoke(k.w * 0.75, k.h * 0.15, k.h * 0.1, 200, 8, k.w * 0.3, 0);
      k.water(k.h * 0.6, 110);
      k.ship(k.w * 0.5, k.h * 0.68, k.w * 0.38, 40);
      k.ship(k.w * 0.15, k.h * 0.61, k.w * 0.08, 90);
      for (let i = 0; i < 20; i++) k.line(k.w * (0.12 + k.rng() * 0.15), k.h * (0.7 + k.rng() * 0.04), k.w * (0.05 + k.rng() * 0.08), k.h * (0.72 + k.rng() * 0.05), 225, 1, 0.8); // wake
    },
    aircraft(k) {
      k.sky(140, 220);
      for (let i = 0; i < 3; i++) k.smoke(k.rng() * k.w, k.h * (0.6 + k.rng() * 0.3), k.h * 0.12, 230, 8, k.w * 0.4, 0);
      const s = k.w * 0.14;
      k.plane(k.w * 0.55, k.h * 0.4, s, 35);
      k.plane(k.w * 0.35, k.h * 0.25, s * 0.75, 45);
      k.plane(k.w * 0.35, k.h * 0.6, s * 0.75, 45);
    },
    base(k) {
      k.sky(180, 215, k.h * 0.55);
      k.rect(0, k.h * 0.55, k.w, k.h * 0.45, 140);
      for (let i = 0; i < 3; i++) { const x = k.w * (0.1 + i * 0.28); k.rect(x, k.h * 0.45, k.w * 0.22, k.h * 0.12, 90); k.poly([[x - 3, k.h * 0.45], [x + k.w * 0.11, k.h * 0.38], [x + k.w * 0.22 + 3, k.h * 0.45]], 60); }
      k.lattice(k.w * 0.9, k.h * 0.58, k.w * 0.07, k.h * 0.4, 40, 2);
      k.rect(k.w * 0.86, k.h * 0.14, k.w * 0.08, k.h * 0.06, 40);
      k.line(k.w * 0.5, k.h * 0.58, k.w * 0.5, k.h * 0.12, 30, 2);
      k.poly([[k.w * 0.5, k.h * 0.12], [k.w * 0.6, k.h * 0.14], [k.w * 0.5, k.h * 0.2]], 60);
      for (let i = 0; i <= 12; i++) k.rect(k.w * i / 12, k.h * 0.7, 3, k.h * 0.18, 30);
      for (let j = 0; j < 4; j++) k.line(0, k.h * (0.72 + j * 0.045), k.w, k.h * (0.72 + j * 0.045), 30, 1);
    },
    logging(k) {
      k.sky(185, 220, k.h * 0.5);
      for (let i = 0; i < 26; i++) k.tree(k.rng() * k.w, k.h * (0.5 + k.rng() * 0.1), k.h * (0.3 + k.rng() * 0.15), 50 + k.rng() * 30);
      k.rect(0, k.h * 0.6, k.w, k.h * 0.4, 130);
      for (let r = 0; r < 4; r++) for (let i = 0; i < 9 - r; i++) {
        const x = k.w * 0.1 + i * k.h * 0.1 + r * k.h * 0.05;
        const y = k.h * 0.92 - r * k.h * 0.09;
        k.circle(x, y, k.h * 0.048, 70);
        k.circle(x, y, k.h * 0.034, 175);
      }
      k.truck(k.w * 0.82, k.h * 0.9, k.w * 0.12, 35);
    },
    derrick(k) {
      k.sky(165, 225, k.h * 0.68);
      k.rect(0, k.h * 0.68, k.w, k.h * 0.32, 150);
      for (let i = 0; i < 3; i++) k.lattice(k.w * (0.2 + i * 0.3), k.h * (0.72 + i * 0.02), k.w * (0.12 - i * 0.02), k.h * (0.62 - i * 0.15), 35, 2);
      // A pumpjack and storage tanks.
      const px = k.w * 0.75;
      k.poly([[px - 10, k.h * 0.88], [px + 10, k.h * 0.88], [px, k.h * 0.72]], 35);
      k.line(px - k.w * 0.1, k.h * 0.7, px + k.w * 0.1, k.h * 0.75, 35, 4);
      k.rect(px + k.w * 0.09, k.h * 0.72, 6, k.h * 0.12, 35);
      k.rect(k.w * 0.85, k.h * 0.76, k.w * 0.12, k.h * 0.12, 90);
      k.ellipse(k.w * 0.91, k.h * 0.76, k.w * 0.06, 4, 120);
    },
    mine(k) {
      k.sky(150, 205, k.h * 0.6);
      k.poly([[k.w * 0.55, k.h * 0.65], [k.w * 0.8, k.h * 0.3], [k.w * 1.1, k.h * 0.65]], 60); // spoil heap
      k.rect(0, k.h * 0.62, k.w, k.h * 0.38, 120);
      k.lattice(k.w * 0.3, k.h * 0.65, k.w * 0.16, k.h * 0.5, 30, 2.5);
      k.circle(k.w * 0.3, k.h * 0.17, k.w * 0.04, 30);
      k.circle(k.w * 0.3, k.h * 0.17, k.w * 0.025, 150);
      k.rect(k.w * 0.4, k.h * 0.45, k.w * 0.18, k.h * 0.2, 70);
      k.rect(k.w * 0.45, k.h * 0.25, k.w * 0.03, k.h * 0.2, 60);
      k.smoke(k.w * 0.465, k.h * 0.2, k.h * 0.05, 100, 6, k.w * 0.1, k.h * 0.2);
      k.line(0, k.h * 0.85, k.w, k.h * 0.85, 40, 2);
      k.line(0, k.h * 0.9, k.w, k.h * 0.9, 40, 2);
      for (let i = 0; i < 3; i++) k.rect(k.w * (0.1 + i * 0.12), k.h * 0.78, k.w * 0.1, k.h * 0.07, 35);
      k.crowd(k.h * 0.75, k.h * 0.95, 3, 40, 25, k.h * 0.15, k.h * 0.2, { helmet: true });
    },
    docks(k) {
      k.sky(180, 220, k.h * 0.6);
      k.water(k.h * 0.62, 110);
      k.ship(k.w * 0.5, k.h * 0.7, k.w * 0.35, 50);
      for (let i = 0; i < 8; i++) k.rect(k.w * (0.25 + i * 0.05), k.h * 0.58, k.w * 0.045, k.h * 0.05, 70 + (i % 3) * 40);
      for (let i = 0; i < 2; i++) {
        const x = k.w * (0.2 + i * 0.55);
        k.lattice(x, k.h * 0.75, k.w * 0.06, k.h * 0.55, 35, 2);
        k.line(x, k.h * 0.2, x + k.w * 0.25, k.h * 0.25, 35, 3);
        k.line(x + k.w * 0.2, k.h * 0.25, x + k.w * 0.2, k.h * 0.45, 35, 1);
      }
      k.rect(0, k.h * 0.88, k.w, k.h * 0.12, 60);
    },
    bank(k) {
      k.sky(190, 225, k.h * 0.8);
      k.facade(k.w * 0.5, k.h * 0.85, k.w * 0.8, k.h * 0.75, 185, false);
      k.rect(0, k.h * 0.85, k.w, k.h * 0.15, 150);
      k.crowd(k.h * 0.86, k.h * 0.98, 12, 60, 25, k.h * 0.12, k.h * 0.18, { hat: true });
    },
    embassy(k) {
      k.sky(170, 220, k.h * 0.8);
      k.facade(k.w * 0.5, k.h * 0.88, k.w * 0.7, k.h * 0.62, 180, true);
      k.rect(0, k.h * 0.88, k.w, k.h * 0.12, 140);
      for (let i = 0; i < 2; i++) k.tree(k.w * (0.06 + i * 0.86), k.h * 0.9, k.h * 0.5, 50);
    },
    riot(k) {
      k.sky(150, 190, k.h * 0.4);
      // A street running away from the camera.
      k.poly([[0, 0], [k.w * 0.35, k.h * 0.3], [k.w * 0.35, k.h * 0.55], [0, k.h]], 80);
      k.poly([[k.w, 0], [k.w * 0.65, k.h * 0.3], [k.w * 0.65, k.h * 0.55], [k.w, k.h]], 95);
      k.rect(k.w * 0.35, k.h * 0.3, k.w * 0.3, k.h * 0.25, 120);
      k.poly([[k.w * 0.35, k.h * 0.55], [k.w * 0.65, k.h * 0.55], [k.w, k.h], [0, k.h]], 140);
      k.smoke(k.w * 0.6, k.h * 0.4, k.h * 0.08, 190, 10, k.w * 0.3, k.h * 0.2);
      k.crowd(k.h * 0.55, k.h * 1.02, 45, 90, 15, k.h * 0.08, k.h * 0.4, { sign: 0.25 });
    },
    rally(k) {
      k.sky(165, 215, k.h * 0.55);
      k.rect(k.w * 0.45, k.h * 0.15, k.w * 0.1, k.h * 0.45, 110); // monument
      k.poly([[k.w * 0.45, k.h * 0.15], [k.w * 0.5, k.h * 0.05], [k.w * 0.55, k.h * 0.15]], 110);
      k.skyline(k.h * 0.6, 130, 0.08, 0.2, true);
      k.rect(0, k.h * 0.6, k.w, k.h * 0.4, 150);
      k.crowd(k.h * 0.6, k.h * 1.02, 55, 100, 20, k.h * 0.06, k.h * 0.32, { flag: 0.25 });
    },
    spy(k) {
      k.sky(15, 45);
      k.skyline(k.h * 0.7, 25, 0.3, 0.6, false);
      for (let i = 0; i < 12; i++) k.rect(k.rng() * k.w, k.h * (0.2 + k.rng() * 0.45), 3, 4, 150);
      k.rect(0, k.h * 0.7, k.w, k.h * 0.3, 35);
      const lx = k.w * 0.7;
      k.poly([[lx - 2, k.h * 0.12], [lx + 2, k.h * 0.12], [lx + k.w * 0.18, k.h * 0.95], [lx - k.w * 0.18, k.h * 0.95]], 200, 0.18);
      k.line(lx, k.h * 0.12, lx, k.h * 0.95, 10, 3);
      k.circle(lx, k.h * 0.12, 5, 240);
      k.ellipse(lx, k.h * 0.95, k.w * 0.16, k.h * 0.03, 150, 0.4); // the pool of light on the wet street
      k.person(k.w * 0.58, k.h * 0.96, k.h * 0.6, 8, { hat: true, coat: true });
    },
    podium(k) {
      k.rect(0, 0, k.w, k.h, 160);
      k.facade(k.w * 0.5, k.h * 0.7, k.w * 0.9, k.h * 0.7, 175, false);
      for (const fx of [0.2, 0.8]) k.poly([[k.w * (fx - 0.06), k.h * 0.05], [k.w * (fx + 0.06), k.h * 0.05], [k.w * (fx + 0.05), k.h * 0.55], [k.w * fx, k.h * 0.6], [k.w * (fx - 0.05), k.h * 0.55]], 70);
      k.rect(k.w * 0.38, k.h * 0.5, k.w * 0.24, k.h * 0.15, 60); // balcony
      k.person(k.w * 0.5, k.h * 0.52, k.h * 0.3, 20);
      k.line(k.w * 0.47, k.h * 0.5, k.w * 0.49, k.h * 0.36, 10, 1.5);
      k.line(k.w * 0.53, k.h * 0.5, k.w * 0.51, k.h * 0.36, 10, 1.5);
      for (let i = 0; i < 40; i++) k.circle(k.rng() * k.w, k.h * (0.8 + k.rng() * 0.25), k.h * (0.04 + k.rng() * 0.03), 20 + k.rng() * 40);
    },
    border(k) {
      k.sky(170, 215, k.h * 0.55);
      k.hills(k.h * 0.5, k.h * 0.05, 130);
      k.rect(0, k.h * 0.6, k.w, k.h * 0.4, 150);
      k.lattice(k.w * 0.82, k.h * 0.62, k.w * 0.08, k.h * 0.4, 40, 2);
      k.rect(k.w * 0.77, k.h * 0.16, k.w * 0.1, k.h * 0.08, 40);
      // The barrier pole, striped.
      for (let i = 0; i < 8; i++) k.rect(k.w * (0.2 + i * 0.05), k.h * 0.6, k.w * 0.05, 6, i % 2 ? 230 : 20);
      k.rect(k.w * 0.18, k.h * 0.58, 8, k.h * 0.22, 30);
      for (let i = 0; i <= 14; i++) k.rect(k.w * i / 14, k.h * 0.74, 3, k.h * 0.14, 30);
      for (let j = 0; j < 3; j++) for (let x = 0; x < k.w; x += 6) k.line(x, k.h * (0.76 + j * 0.04), x + 6, k.h * (0.76 + j * 0.04) + (x % 12 ? 2 : -2), 30, 1);
      k.person(k.w * 0.62, k.h * 0.82, k.h * 0.3, 25, { helmet: true, rifle: true });
    },
    ballot(k) {
      k.rect(0, 0, k.w, k.h, 170);
      k.rect(0, 0, k.w, k.h * 0.12, 120); // a banner over the hall
      for (let i = 0; i < 6; i++) k.rect(k.w * (0.08 + i * 0.15), k.h * 0.03, k.w * 0.1, k.h * 0.06, 220);
      k.rect(0, k.h * 0.7, k.w, k.h * 0.3, 135);
      // Booths with curtains, and the ballot box on its table.
      for (let i = 0; i < 3; i++) { const x = k.w * (0.08 + i * 0.16); k.rect(x, k.h * 0.25, k.w * 0.12, k.h * 0.45, 90); for (let f = 0; f < 5; f++) k.line(x + k.w * 0.012 + f * k.w * 0.024, k.h * 0.28, x + k.w * 0.012 + f * k.w * 0.024, k.h * 0.66, 70, 1.5); }
      k.rect(k.w * 0.6, k.h * 0.55, k.w * 0.3, k.h * 0.05, 50);
      k.rect(k.w * 0.68, k.h * 0.4, k.w * 0.14, k.h * 0.15, 215);
      k.rect(k.w * 0.72, k.h * 0.4, k.w * 0.06, 3, 40);
      k.rect(k.w * 0.735, k.h * 0.33, k.w * 0.03, k.h * 0.08, 245); // a ballot going in
      k.crowd(k.h * 0.75, k.h * 1.0, 9, 70, 25, k.h * 0.3, k.h * 0.5, { hat: true });
    },
    embargo(k) {
      SCENES.docks(k);
      for (let i = 0; i < 12; i++) k.rect(k.w * (i / 12), k.h * 0.86, k.w / 12, 8, i % 2 ? 235 : 15);
      k.rect(0, k.h * 0.82, 8, k.h * 0.18, 20);
    },
  };

  // Film grain, contrast and a darkened edge, all in pure greys.
  function develop(ctx, w, h, rng) {
    const g = ctx.createRadialGradient && ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75);
    if (g && g.addColorStop) {
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.5)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    const img = ctx.getImageData && ctx.getImageData(0, 0, w, h);
    if (!img || !img.data) return;
    const d = img.data;
    for (let p = 0; p < d.length; p += 4) {
      let v = d[p] * 0.3 + d[p + 1] * 0.59 + d[p + 2] * 0.11;
      v = (v - 128) * 1.18 + 128 + (rng() - 0.5) * 42;
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      d[p] = d[p + 1] = d[p + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
  }

  // A photo for one log entry: { canvas, caption }. size: 'lead' or 'thumb'.
  PN.newsPhoto = function (e, size) {
    const scene = PN.newsScene(e);
    const lead = size === 'lead';
    const w = lead ? 560 : 200;
    const h = lead ? 300 : 150;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.className = 'news-photo-img';
    canvas.setAttribute('role', 'img');
    const rng = PN.makeRng('photo|' + hash(e.turn + '|' + e.headline + '|' + e.kind));
    const caps = CAPTIONS[scene] || ['File photo.'];
    const caption = caps[Math.floor(rng() * caps.length)];
    canvas.setAttribute('aria-label', caption);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      if ('filter' in ctx) ctx.filter = 'blur(' + (lead ? 0.7 : 0.45) + 'px)'; // a little softness, like a press print
      ctx.save();
      // Draw slightly larger than the frame and crop, so no two pictures sit quite the same.
      const zoom = 1 + rng() * 0.12;
      ctx.translate(-w * (zoom - 1) * rng(), -h * (zoom - 1) * rng());
      ctx.scale(zoom, zoom);
      SCENES[scene](kit(ctx, w, h, rng), e);
      ctx.restore();
      if ('filter' in ctx) ctx.filter = 'none';
      develop(ctx, w, h, rng);
    }
    return { canvas, caption, scene };
  };
})((globalThis.PN = globalThis.PN || {}));
