// Draws the world as a political map: flat nation fills, thin borders,
// banded ocean, and labels on top. The "peoples" mode fills by ethnic group
// instead, keeping national borders so you can see where peoples are divided.
(function (PN) {
  'use strict';

  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

  const OCEAN = [hex('#c2dff0'), hex('#b3d5ec'), hex('#a5cbe6')];
  const BORDER = hex('#6b5f52');
  const BORDER_STRONG = hex('#2b2620');
  const TENSE = hex('#c0281c');
  const SELECT = hex('#1f1b16');
  const BLACK = [0, 0, 0];
  const WHITE = [255, 255, 255];
  const PAPER = hex('#f1ede3');

  PN.RELATION_COLORS = { enemy: '#e07a6a', kindred: '#8fc98a', neutral: '#d9d2c2' };

  PN.createRenderer = function (canvas) {
    const ctx = canvas.getContext('2d');
    const off = document.createElement('canvas');
    const octx = off.getContext('2d');

    function nationFill(world, nation, st) {
      const own = hex(PN.PALETTE[nation.color]);
      if (st.mode !== 'relations' || st.selected < 0 || nation.id === st.selected) return own;
      const sel = world.nations[st.selected];
      const rel = PN.relation(sel.government, nation.government).type;
      const c = hex(PN.RELATION_COLORS[rel]);
      // Nations that don't share a border with the selection are washed out.
      return sel.neighbors.indexOf(nation.id) === -1 ? mix(c, PAPER, 0.55) : c;
    }

    // How each nation sees the player: red for hostile through green for friendly.
    function standingFill(nation, game) {
      if (nation.id === game.player) return hex(PN.PALETTE[nation.color]);
      const op = game.opinion[nation.id];
      const t = Math.min(1, Math.abs(op) / 70);
      return mix(hex('#ded8ca'), hex(op < 0 ? '#d4503f' : '#5fae5c'), t);
    }

    function groupFill(group, st) {
      const c = mix(hex(PN.ETHNIC_PALETTE[group.color]), WHITE, 0.25);
      return st.selectedGroup >= 0 && st.selectedGroup !== group.id ? mix(c, PAPER, 0.78) : c;
    }

    function draw(world, st) {
      const { W, H, land, ethnic, coastDist, nations, groups } = world;
      const owner = st.ownerOverride || world.owner; // the border replay shows an earlier map
      const scale = 3 * Math.min(2, Math.ceil(window.devicePixelRatio || 1));
      if (canvas.width !== W * scale || canvas.height !== H * scale) {
        canvas.width = W * scale;
        canvas.height = H * scale;
      }
      off.width = W;
      off.height = H;

      const peoples = st.mode === 'peoples';
      const regionOf = peoples ? ethnic : owner;
      const standing = st.mode === 'standing' && st.game;
      const resources = st.mode === 'resources';
      const hazards = st.mode === 'hazards';
      const fills = peoples ? groups.map((g) => groupFill(g, st))
        : standing ? nations.map((n) => standingFill(n, st.game))
        : resources || hazards ? nations.map((n) => mix(hex(PN.PALETTE[n.color]), PAPER, 0.65)) // washed out under the deposits or hazards
        : nations.map((n) => nationFill(world, n, st));
      const depositFill = PN.RESOURCE_IDS.map((r) => hex(PN.RESOURCES[r].color));
      const depositIndex = world.deposits.map((d) => PN.RESOURCE_IDS.indexOf(d.type));
      const coasts = fills.map((c) => mix(c, BLACK, 0.3));
      const dots = fills.map((c) => mix(c, BLACK, 0.42));
      const claimsMode = st.mode === 'claims';
      const overlay = !peoples && !claimsMode && st.showEthnic;
      const sel = st.selected;
      const selMajority = sel >= 0 ? nations[sel].majority : -1;
      const hz = hazards ? hazardLayer(world) : null;
      // Ground taken in wars still being fought, striped in the colour of the nation it was taken from.
      const occupied = new Map();
      if (st.game && st.game.borderLog && !st.ownerOverride) {
        for (const w of PN.wars(st.game)) {
          for (const e of st.game.borderLog) {
            if (e.turn < w.war.since || !((e.from === w.a && e.to === w.b) || (e.from === w.b && e.to === w.a))) continue;
            for (const c of e.cells) if (owner[c] === e.to) occupied.set(c, e.from);
          }
        }
      }
      const hazardFill = PN.DISASTER_IDS.map((t) => hex(PN.DISASTERS[t].color));
      const struck = new Map(); // cell -> disaster type index, for recent disasters
      if (hazards) for (const dis of PN.recentDisasters(st.game)) for (const c of dis.cells) struck.set(c, PN.DISASTER_IDS.indexOf(dis.type));

      const img = octx.createImageData(W, H);
      const d = img.data;
      for (let i = 0; i < W * H; i++) {
        let c;
        if (!land[i]) {
          c = OCEAN[coastDist[i] <= 2 ? 0 : coastDist[i] <= 6 ? 1 : 2];
        } else {
          const o = owner[i];
          const l = owner[i - 1];
          const r = owner[i + 1];
          const u = owner[i - W];
          const dn = owner[i + W];
          const region = regionOf[i];
          if (o === st.selected && (l !== o || r !== o || u !== o || dn !== o)) {
            c = SELECT;
          } else if ((r !== o && r >= 0) || (dn !== o && dn >= 0)) {
            // Borders are drawn on one side only so they stay one cell thick.
            if (peoples) c = BORDER_STRONG;
            else {
              const tense = st.showTension && ((r >= 0 && world.enemy[o][r]) || (dn >= 0 && world.enemy[o][dn]));
              c = tense ? TENSE : BORDER;
            }
          } else if (l < 0 || r < 0 || u < 0 || dn < 0) {
            c = coasts[region];
          } else {
            c = fills[region];
            if (claimsMode) {
              // Claimed land is striped in the claimant's colour. With a nation
              // selected, only claims it makes or faces are shown.
              const g = ethnic[i];
              let claimant;
              if (sel < 0 || o === sel) claimant = world.claimantOf[o][g];
              else claimant = world.claimOn[sel][o] && g === selMajority ? sel : -1;
              if (claimant >= 0 && ((i % W) + ((i / W) | 0)) % 4 < 2) c = fills[claimant];
            } else if (resources) {
              const dep = world.depositAt[i];
              if (dep >= 0) c = depositFill[depositIndex[dep]];
            } else if (hazards) {
              // The worst hazard on each cell, stronger colour for higher risk;
              // ground struck recently is cross-hatched in the disaster's colour.
              if (hz.value[i] >= 0.15) c = mix(c, hazardFill[hz.type[i]], 0.2 + 0.6 * hz.value[i]);
              if (struck.has(i) && ((i % W) + ((i / W) | 0)) % 3 === 0) c = mix(hazardFill[struck.get(i)], BLACK, 0.35);
            } else if (overlay) {
              // Dotted line wherever one people's homeland meets another's.
              const g = ethnic[i];
              const gr = ethnic[i + 1];
              const gd = ethnic[i + W];
              if (((gr !== g && gr >= 0) || (gd !== g && gd >= 0)) && ((i % W) + ((i / W) | 0)) % 2 === 0) c = dots[region];
            }
            if (occupied.has(i) && !peoples && ((i % W) + ((i / W) | 0)) % 3 === 0) c = mix(fills[occupied.get(i)] || c, BLACK, 0.15);
            if (o === st.hover) c = mix(c, WHITE, 0.3);
          }
        }
        const p = i * 4;
        d[p] = c[0];
        d[p + 1] = c[1];
        d[p + 2] = c[2];
        d[p + 3] = 255;
      }
      octx.putImageData(img, 0, 0);

      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, 0, 0, W * scale, H * scale);

      // Capitals
      for (const n of nations) {
        if (!n.area) continue; // joined another nation
        const x = (n.capital.x + 0.5) * scale;
        const y = (n.capital.y + 0.5) * scale;
        const s = scale * 0.5;
        ctx.fillStyle = '#fff';
        ctx.fillRect(x - s * 2, y - s * 2, s * 4, s * 4);
        ctx.fillStyle = '#2b2620';
        ctx.fillRect(x - s * 1.2, y - s * 1.2, s * 2.4, s * 2.4);
      }

      // Military bases: olive for army, navy for naval, sky blue for air.
      for (const b of world.bases) {
        const s = scale * 1.1;
        ctx.fillStyle = '#fff';
        ctx.fillRect((b.x + 0.5) * scale - s - scale * 0.35, (b.y + 0.5) * scale - s - scale * 0.35, s * 2 + scale * 0.7, s * 2 + scale * 0.7);
        ctx.fillStyle = { army: '#56653a', naval: '#23466e', air: '#3f8fb5', aa: '#8a3228' }[b.kind];
        ctx.fillRect((b.x + 0.5) * scale - s, (b.y + 0.5) * scale - s, s * 2, s * 2);
      }

      // Extractors, in resources mode: a white-edged square in the resource's colour.
      if (resources) {
        for (const e of world.extractors || []) {
          const s = scale * 0.9;
          ctx.fillStyle = '#fff';
          ctx.fillRect((e.x + 0.5) * scale - s - scale * 0.35, (e.y + 0.5) * scale - s - scale * 0.35, s * 2 + scale * 0.7, s * 2 + scale * 0.7);
          ctx.fillStyle = PN.RESOURCES[e.type].color;
          ctx.fillRect((e.x + 0.5) * scale - s, (e.y + 0.5) * scale - s, s * 2, s * 2);
        }
      }

      // Volcanoes (in hazards mode), and where recent disasters struck: everything
      // from the last ten turns in hazards mode, otherwise just last turn's.
      if (hazards) {
        for (const v of world.volcanoes) {
          const x = (v.x + 0.5) * scale;
          const y = (v.y + 0.5) * scale;
          const s = scale * 2.2;
          ctx.beginPath();
          ctx.moveTo(x, y - s);
          ctx.lineTo(x + s, y + s * 0.8);
          ctx.lineTo(x - s, y + s * 0.8);
          ctx.closePath();
          ctx.fillStyle = PN.DISASTERS.volcano.color;
          ctx.fill();
          ctx.lineWidth = scale * 0.5;
          ctx.strokeStyle = '#fff';
          ctx.stroke();
        }
      }
      if (st.game && st.game.disasters) {
        for (const dis of st.game.disasters) {
          if (hazards ? !dis.cells : dis.turn !== st.game.turn - 1) continue;
          const x = (dis.x + 0.5) * scale;
          const y = (dis.y + 0.5) * scale;
          const r = scale * (2.6 + dis.mag * 0.8);
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = PN.DISASTERS[dis.type].color;
          ctx.fill();
          ctx.lineWidth = scale * 0.6;
          ctx.strokeStyle = '#fff';
          ctx.stroke();
          ctx.fillStyle = '#fff';
          ctx.font = '700 ' + r * 1.1 + 'px "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(PN.DISASTERS[dis.type].code, x, y + scale * 0.1);
        }
      }

      // Deployed units: small dots in the branch colour.
      // While a turn is being played back (fx.js), units are drawn where the animation has them.
      const shown = st.anim ? st.anim.units()
        : world.units.filter((un) => un.pos !== null && un.pos !== undefined).map((un) => ({ un, x: un.pos % W, y: (un.pos / W) | 0, alpha: 1 }));
      for (const { un, x: cx, y: cy, alpha } of shown) {
        if (st.canSee && !st.canSee(un)) continue;
        const ux = (cx + 0.5) * scale;
        const uy = (cy + 0.5) * scale;
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.arc(ux, uy, scale * 1.15, 0, Math.PI * 2);
        ctx.fillStyle = { army: '#56653a', naval: '#23466e', air: '#3f8fb5' }[un.branch];
        ctx.fill();
        ctx.lineWidth = scale * 0.4;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (st.anim) st.anim.overlay(ctx, (x, y) => [x * scale, y * scale], scale * 3);

      // Labels: nation names, or the names of peoples in peoples mode.
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      for (const item of peoples ? groups : nations) {
        if (peoples && st.selectedGroup >= 0 && st.selectedGroup !== item.id) continue;
        if (!item.area) continue; // a nation that has joined another, or a people with no land
        const text = item.name.toUpperCase();
        const maxWidth = Math.max(item.label.run * 0.92, 24) * scale;
        let size = Math.max(3.4, Math.min(8.5, item.label.depth * 0.95)) * scale;
        const setFont = () => {
          ctx.font = (peoples ? 'italic 700 ' : '700 ') + size + 'px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
          ctx.letterSpacing = size * 0.14 + 'px';
        };
        setFont();
        while (ctx.measureText(text).width > maxWidth && size > 3.4 * scale) {
          size -= 0.4 * scale;
          setFont();
        }
        const width = ctx.measureText(text).width;
        const x = (item.label.x + 0.5) * scale;
        let y = (item.label.y + 0.5) * scale;
        // Keep the label off any capital marker and the flag flying over it:
        // move it just above the flag or just below the marker, whichever is nearer.
        for (const n of nations) {
          if (!n.area) continue;
          const cx = (n.capital.x + 0.5) * scale;
          const cy = (n.capital.y + 0.5) * scale;
          const top = cy - scale * 8.2;
          const bottom = cy + scale * 2;
          const half = size * 0.55;
          if (x + width / 2 > cx - scale * 2 && x - width / 2 < cx + scale * 8 && y + half > top && y - half < bottom) {
            const above = top - half;
            const below = bottom + half;
            y = Math.abs(above - y) < Math.abs(below - y) && above - half > 0 ? above : below;
            break;
          }
        }
        ctx.lineWidth = size * 0.3;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
        ctx.strokeText(text, x, y);
        ctx.fillStyle = '#2b2620';
        ctx.fillText(text, x, y);
      }
      ctx.letterSpacing = '0px';

      // Each capital flies its nation's flag, drawn last so no label covers it.
      for (const n of nations) {
        if (!n.area || !n.flag) continue;
        const px = (n.capital.x + 0.5) * scale + scale * 1.4;
        const py = (n.capital.y + 0.5) * scale - scale * 1.2;
        const fw = scale * 6;
        const fh = scale * 4;
        const top = py - scale * 6.5;
        ctx.lineWidth = scale * 0.45;
        ctx.strokeStyle = '#2b2620';
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px, top - scale * 0.3);
        ctx.stroke();
        PN.drawFlag(ctx, n, px, top, fw, fh);
        ctx.lineWidth = scale * 0.35;
        ctx.strokeRect(px, top, fw, fh);
      }
    }

    // Each cell's worst hazard (type index and risk), worked out once per world.
    function hazardLayer(world) {
      if (world.hazardLayer) return world.hazardLayer;
      const N = world.W * world.H;
      const type = new Uint8Array(N);
      const value = new Float32Array(N);
      PN.DISASTER_IDS.forEach((t, k) => {
        const risk = world.hazard[t].risk;
        for (let i = 0; i < N; i++) if (risk[i] > value[i]) { value[i] = risk[i]; type[i] = k; }
      });
      return (world.hazardLayer = { type, value });
    }

    return { draw };
  };
})((globalThis.PN = globalThis.PN || {}));
