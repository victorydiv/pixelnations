// Procedural names for nations, capitals and the continent.
(function (PN) {
  'use strict';

  const STARTS = [
    'Al', 'Ar', 'Bel', 'Bor', 'Cal', 'Cor', 'Dal', 'Dor', 'El', 'Er', 'Fal', 'Gal', 'Hel', 'Is',
    'Kar', 'Kel', 'Lor', 'Mar', 'Mor', 'Nor', 'Or', 'Os', 'Pel', 'Ral', 'Sar', 'Sel', 'Tar', 'Tor',
    'Ul', 'Val', 'Ver', 'Vol', 'Zan', 'Zar', 'Thal', 'Bryn', 'Drav', 'Gryn', 'Krav', 'Styr', 'Quel',
    'Hald', 'Mund', 'Ost', 'Vesk', 'Lyr', 'Cym', 'Tham',
  ];
  const MIDS = [
    'an', 'en', 'in', 'on', 'ar', 'er', 'or', 'ad', 'ed', 'id', 'av', 'ev', 'ov', 'am', 'em', 'im',
    'and', 'end', 'ith', 'eth', 'ost', 'ist', 'al', 'el', 'ol',
  ];
  const VOWEL_ENDS = ['ia', 'ia', 'ia', 'a', 'ar', 'or', 'en', 'on', 'is', 'os', 'um', 'ovia', 'ania', 'aria', 'esh', 'ath', 'ea'];
  const HARD_ENDS = ['mark', 'land', 'gard', 'heim', 'stan', 'reach', 'mere', 'wald'];
  const CITY_ENDS = ['burg', 'grad', 'port', 'ford', 'haven', 'polis', 'ton', 'stad', 'mouth', 'keep', 'gate', 'holm', 'bridge'];

  const PEOPLE_ENDS = ['i', 'ari', 'ani', 'esh', 'ish', 'ek', 'ar', 'an', 'en', 'iri', 'ovi', 'ites', 'ings', 'ai'];

  function tidy(s) {
    return s.charAt(0) + s.slice(1).toLowerCase();
  }

  function awkward(s) {
    const l = s.toLowerCase();
    return /(..)\1/.test(l) || /(.)\1\1/.test(l) || /[^aeiouy]{4}/.test(l) || s.length > 11 || s.length < 4;
  }

  PN.makeNamer = function (rng) {
    const used = new Set();

    function unique(build) {
      for (let tries = 0; tries < 200; tries++) {
        const s = tidy(build());
        if (!awkward(s) && !used.has(s)) {
          used.add(s);
          return s;
        }
      }
      // Practically unreachable; keeps names unique even if it happens.
      const s = tidy(build()) + 'a';
      used.add(s);
      return s;
    }

    function nation() {
      return unique(() => {
        const start = rng.pick(STARTS);
        if (rng() < 0.55) return start + rng.pick(MIDS) + rng.pick(VOWEL_ENDS);
        return start + (rng() < 0.7 ? rng.pick(VOWEL_ENDS) : rng.pick(HARD_ENDS));
      });
    }

    function city() {
      return unique(() => {
        const start = rng.pick(STARTS);
        return start + (rng() < 0.5 ? rng.pick(MIDS) : '') + rng.pick(CITY_ENDS);
      });
    }

    // Ethnonyms: "the Kareni", "the Valish".
    function people() {
      return unique(() => rng.pick(STARTS) + (rng() < 0.4 ? rng.pick(MIDS) : '') + rng.pick(PEOPLE_ENDS));
    }

    // "Valdoria" -> "Valdorian". Names without a natural adjective return null.
    function adjective(name) {
      if (/a$/.test(name)) return name + 'n';
      return null;
    }

    function fullName(name, government) {
      const adj = adjective(name);
      const formats = PN.GOVERNMENTS[government].formats.filter((f) => adj || f.indexOf('{a}') === -1);
      return rng.pick(formats).replace('{n}', name).replace('{a}', adj);
    }

    return { nation, city, people, adjective, fullName };
  };
})((globalThis.PN = globalThis.PN || {}));
