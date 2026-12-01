// Government types and the ideological rivalries between them.
// To add a government: add an entry here, then list who it clashes with in RIVALRIES.
(function (PN) {
  'use strict';

  // formats: {n} = nation name, {a} = adjective form (only used when the name has one).
  PN.GOVERNMENTS = {
    monarchy: {
      name: 'Monarchy',
      desc: 'A hereditary crown rules by bloodline and oath.',
      formats: ['Kingdom of {n}', 'Grand Duchy of {n}', 'Principality of {n}', '{a} Crown'],
    },
    republic: {
      name: 'Republic',
      desc: 'Elected assemblies govern in the name of the citizens.',
      formats: ['Republic of {n}', '{a} Republic', 'Free State of {n}', 'Commonwealth of {n}'],
    },
    theocracy: {
      name: 'Theocracy',
      desc: 'The clergy rule, and doctrine is law.',
      formats: ['Holy See of {n}', 'Sacred Dominion of {n}', '{a} Hierocracy', 'Temple State of {n}'],
    },
    commune: {
      name: 'Commune',
      desc: 'Property is held in common and councils of workers decide.',
      formats: ["People's Commune of {n}", "{a} People's Union", "Workers' State of {n}"],
    },
    junta: {
      name: 'Military Junta',
      desc: 'Generals hold power and the army is the state.',
      formats: ['Marshalate of {n}', '{a} Stratocracy', 'Military Directorate of {n}'],
    },
    oligarchy: {
      name: 'Merchant Oligarchy',
      desc: 'A handful of trading houses buy the offices and set the laws.',
      formats: ['Merchant League of {n}', 'Serene Republic of {n}', '{a} Trade Syndicate'],
    },
    empire: {
      name: 'Empire',
      desc: 'An expansionist throne that claims the right to rule its neighbours.',
      formats: ['Empire of {n}', '{a} Empire', 'Imperium of {n}'],
    },
    confederation: {
      name: 'Tribal Confederation',
      desc: 'Free clans bound loosely by custom, council and kinship.',
      formats: ['{a} Confederation', 'Free Clans of {n}', 'United Tribes of {n}'],
    },
    technocracy: {
      name: 'Technocracy',
      desc: 'Engineers and scholars govern by measurement and plan.',
      formats: ['{a} Technate', 'Scholarium of {n}', 'Directorate of {n}'],
    },
  };

  // Symmetric: each pair are natural enemies, with the reason shown in the UI.
  PN.RIVALRIES = [
    ['monarchy', 'republic', 'Crown against ballot'],
    ['monarchy', 'commune', 'Nobility against levellers'],
    ['theocracy', 'technocracy', 'Faith against reason'],
    ['theocracy', 'commune', 'Altar against the godless'],
    ['junta', 'republic', 'Barracks against parliament'],
    ['junta', 'confederation', 'Discipline against the unruled'],
    ['oligarchy', 'commune', 'Capital against labour'],
    ['empire', 'confederation', 'Conquest against free peoples'],
    ['empire', 'republic', 'Subjects against citizens'],
    ['technocracy', 'monarchy', 'Merit against birthright'],
  ];

  const rivalryIndex = {};
  for (const [a, b, reason] of PN.RIVALRIES) {
    rivalryIndex[a + '|' + b] = reason;
    rivalryIndex[b + '|' + a] = reason;
  }

  // Relation between two government ids:
  //   enemy   - ideologically opposed
  //   kindred - same system of government
  //   neutral - no built-in feeling either way
  PN.relation = function (govA, govB) {
    if (govA === govB) return { type: 'kindred', reason: 'Shared system of government' };
    const reason = rivalryIndex[govA + '|' + govB];
    if (reason) return { type: 'enemy', reason };
    return { type: 'neutral', reason: '' };
  };
})((globalThis.PN = globalThis.PN || {}));
