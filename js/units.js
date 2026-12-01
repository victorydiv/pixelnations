// Unit types. Every unit belongs to a branch, and each branch is trained at
// its own kind of base: army divisions at army bases, fleets at naval bases,
// wings at air bases.
//
// A unit copies its type's stats when it is created (unit.stats), so later
// systems can improve individual units without touching these base values.
(function (PN) {
  'use strict';

  // What one unit of each branch is called.
  PN.FORMATION = { army: 'Division', naval: 'Fleet', air: 'Wing' };

  PN.STAT_LABELS = {
    strength: 'Strength', // how much punishment it can take
    attack: 'Attack',
    defense: 'Defense',
    speed: 'Speed', // map cells per turn
    range: 'Range', // map cells it can strike across
  };

  // code: the short label on the unit's map counter.
  // cost: paid up front. turns: time to train. upkeep: paid every turn.
  PN.UNIT_TYPES = {
    infantry: {
      code: 'INF', name: 'Infantry', branch: 'army', cost: 20, turns: 2, upkeep: 1,
      desc: 'Cheap, stubborn in defense, and the only thing that truly holds ground.',
      stats: { strength: 100, attack: 4, defense: 6, speed: 2, range: 1 },
    },
    armor: {
      code: 'ARM', name: 'Armor', branch: 'army', cost: 40, turns: 3, upkeep: 2,
      desc: 'Fast, hard-hitting tanks. Strong on the attack, costly to keep.',
      stats: { strength: 100, attack: 8, defense: 5, speed: 4, range: 1 },
    },
    artillery: {
      code: 'ART', name: 'Artillery', branch: 'army', cost: 30, turns: 2, upkeep: 2,
      desc: 'Strikes from a distance but folds quickly if caught.',
      stats: { strength: 100, attack: 7, defense: 2, speed: 2, range: 3 },
    },
    fighter: {
      code: 'FTR', name: 'Fighter', branch: 'air', cost: 35, turns: 2, upkeep: 2,
      desc: 'Hunts aircraft, strafes troops and ships, and intercepts bombers. Can fly over enemy ground, but cannot take or hold it.',
      stats: { strength: 100, attack: 6, defense: 5, speed: 12, range: 10 },
    },
    bomber: {
      code: 'BMR', name: 'Bomber', branch: 'air', cost: 50, turns: 3, upkeep: 3,
      desc: 'Bombs enemy cities from far behind the lines: kills and scatters their people, drains their treasury and stirs unrest. Attacks nothing else. Easy prey for fighters and AA batteries.',
      stats: { strength: 100, attack: 9, defense: 2, speed: 9, range: 60 },
    },
    destroyer: {
      code: 'DD', name: 'Destroyer', branch: 'naval', cost: 45, turns: 3, upkeep: 2,
      desc: 'The workhorse surface fleet: patrols, escorts and blockades.',
      stats: { strength: 100, attack: 6, defense: 5, speed: 6, range: 2 },
    },
    submarine: {
      code: 'SUB', name: 'Submarine', branch: 'naval', cost: 40, turns: 3, upkeep: 2,
      desc: 'Hunts shipping unseen. Deadly first strike, fragile once found.',
      stats: { strength: 100, attack: 7, defense: 3, speed: 5, range: 2 },
    },
    carrier: {
      code: 'CV', name: 'Carrier', branch: 'naval', cost: 90, turns: 5, upkeep: 4,
      desc: 'A floating airfield that projects power far beyond the coast.',
      stats: { strength: 100, attack: 4, defense: 7, speed: 5, range: 12 },
    },
  };

  // Unit type ids that a base of the given kind can train.
  PN.unitTypesFor = (baseKind) => Object.keys(PN.UNIT_TYPES).filter((t) => PN.UNIT_TYPES[t].branch === baseKind);

  // "1st Infantry Division", "3rd Destroyer Fleet", "2nd Bomber Wing"
  PN.unitName = function (type, ordinal) {
    const t = PN.UNIT_TYPES[type];
    const tens = ordinal % 100;
    const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][ordinal % 10] || 'th';
    return ordinal + suffix + ' ' + t.name + ' ' + PN.FORMATION[t.branch];
  };
})((globalThis.PN = globalThis.PN || {}));
