// Seeded randomness + value noise. Everything in world generation flows from
// one seed string, so the same seed always produces the same continent.
(function (PN) {
  'use strict';

  function hashSeed(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(a) {
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  PN.makeRng = function (seed) {
    const r = mulberry32(hashSeed(String(seed)));
    r.int = (n) => Math.floor(r() * n);
    r.range = (a, b) => a + r() * (b - a);
    r.pick = (arr) => arr[r.int(arr.length)];
    r.shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = r.int(i + 1);
        const t = arr[i];
        arr[i] = arr[j];
        arr[j] = t;
      }
      return arr;
    };
    return r;
  };

  // 2D value noise in [0, 1] with fractal (fbm) layering.
  PN.makeNoise = function (rng) {
    const perm = new Uint8Array(512);
    const vals = new Float32Array(256);
    const p = [];
    for (let i = 0; i < 256; i++) {
      p.push(i);
      vals[i] = rng();
    }
    rng.shuffle(p);
    for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

    const lattice = (x, y) => vals[perm[(x & 255) + perm[y & 255]]];
    const smooth = (t) => t * t * (3 - 2 * t);

    function noise(x, y) {
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const tx = smooth(x - xi);
      const ty = smooth(y - yi);
      const a = lattice(xi, yi);
      const b = lattice(xi + 1, yi);
      const c = lattice(xi, yi + 1);
      const d = lattice(xi + 1, yi + 1);
      return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    }

    function fbm(x, y, octaves) {
      let sum = 0;
      let amp = 1;
      let norm = 0;
      for (let o = 0; o < octaves; o++) {
        sum += amp * noise(x, y);
        norm += amp;
        amp *= 0.5;
        x = x * 2 + 17.3;
        y = y * 2 + 9.1;
      }
      return sum / norm;
    }

    return { noise, fbm };
  };
})((globalThis.PN = globalThis.PN || {}));
