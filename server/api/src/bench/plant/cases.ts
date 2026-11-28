/**
 * The 36 cases of the plant set. Fixed ids, fixed questions, fixed gold.
 *
 * Each group aims at one weak point that the memory core audit of 2026-11-28
 * named (dev-brain page 3f6532c7). A case that fails today should fail for
 * that reason, and a change that fixes the weak point should turn it. The
 * `finding` of a case is the number of that finding in the audit.
 *
 *   exact       a tag or a document number with close neighbours
 *   title       the passage makes sense only with its document title
 *   duplicate   the same passage is in several documents
 *   long        the answer is after character 8,000 or 24,000
 *   rows        the answer is a row of a Table or of a file database
 *   multi       several documents, or "what do we have on X"
 *   followup    a follow-up after message 20 of a chat
 *   access      a member and a workspace they may not read
 *   none        the right result is "not in memory"
 *   paraphrase  other words than the document; controls that should pass
 */
import type { BenchQuestion, Haystack } from '../datasets';
import { DS_0417_REV_C_NOTE, plantDocs } from './docs';
import { monthly, survey } from './equipment';
import { LONG_NEEDLES } from './long-docs';

export type PlantGroup =
  | 'exact'
  | 'title'
  | 'duplicate'
  | 'long'
  | 'rows'
  | 'multi'
  | 'followup'
  | 'access'
  | 'none'
  | 'paraphrase';

export type PlantCase = {
  id: string;
  group: PlantGroup;
  /** The audit finding the case shows. */
  finding: string;
  question: string;
  /** Who asks: a member of the plant workspace, or of the contracts one. */
  as: 'operator' | 'buyer';
  /** `answer`: the gold is in memory and the asker may read it. `none`: it
   *  is not in memory. `denied`: it is in a workspace the asker may not read. */
  expect: 'answer' | 'none' | 'denied';
  /** Gold documents by key. An inner list means any one of its copies. */
  gold: Array<string | string[]>;
  /** Text of the gold passage, word for word as the document holds it. */
  needle?: string;
  /** The gold answer, for the answer judge. For `none` and `denied` it says
   *  why there is no answer. */
  answer: string;
  /** What a right answer must hold (compared with no case and no digit commas). */
  mustHold: string[];
  /** Earlier chat messages, oldest first, user and assistant in turn. */
  history?: string[];
};

/** Eleven question and answer pairs on other subjects: 22 messages. */
const FILLER_TALK: string[] = [
  [
    'When does the canteen open for the day shift?',
    'The canteen opens at 05:30 for the day shift.',
  ],
  ['Who covers shift C in the second week of August?', 'The relief panel operator covers shift C.'],
  ['When is the confined space refresher course?', 'Each Thursday in the training centre.'],
  ['Are type B sample bottles in stock?', 'No. They are short until the next delivery.'],
  [
    'Did fire water pump P-901 start at its last test?',
    'Yes, on the first attempt. It ran for 30 minutes.',
  ],
  [
    'What was the dip of crude tank TK-11 this morning?',
    '14.2 metres at 06:00, with a water bottom of 12 centimetres.',
  ],
  ['Which boiler feed water pump is on line?', 'P-501B is on line and P-501A is on standby.'],
  ['What is wrong with the cooling tower?', 'The fan on cell 3 of CT-501 has a noisy gearbox.'],
  ['When does the night shift get its meal?', 'It is collected from the gate house.'],
  ['How long must TK-11 settle?', '8 hours before it feeds Unit 100.'],
  ['When is the next boiler feed water pump changeover?', 'On Monday.'],
].flat();

const anyOf = (...keys: string[]) => keys;

export function plantCases(): PlantCase[] {
  const s1101b = survey('V-1101/B');
  const s1106 = survey('V-1106');
  const april = monthly('April');
  const may = monthly('May');
  const cases: PlantCase[] = [
    // ─── exact: a tag or a document number with close neighbours ───────
    {
      id: 'x1',
      group: 'exact',
      finding: 'F2',
      question: 'What is the rated flow of P-101B?',
      as: 'operator',
      expect: 'answer',
      gold: ['ds-p-101b'],
      needle: 'Rated flow: 395 m3/h',
      answer: '395 m3/h.',
      mustHold: ['395'],
    },
    {
      id: 'x2',
      group: 'exact',
      finding: 'F2',
      question: 'What is the casing design pressure of pump P-101?',
      as: 'operator',
      expect: 'answer',
      gold: ['ds-p-101'],
      needle: 'Casing design pressure: 28 barg',
      answer:
        '28 barg. P-101 is the original single pump (datasheet DS-0401), not P-101A or P-101B.',
      mustHold: ['28'],
    },
    {
      id: 'x3',
      group: 'exact',
      finding: 'F2',
      question: 'What changed in DS-0417 rev C?',
      as: 'operator',
      expect: 'answer',
      gold: ['ds-p-101a'],
      needle: DS_0417_REV_C_NOTE,
      answer:
        'The impeller was trimmed from 412 mm to 398 mm and the rated flow changed from 440 to 410 m3/h.',
      mustHold: ['398'],
    },
    {
      id: 'x4',
      group: 'exact',
      finding: 'F2',
      question: 'What does MOC-2025-031 change?',
      as: 'operator',
      expect: 'answer',
      gold: ['moc-2025-031'],
      needle:
        'This change moves relief valve PSV-118 from the top of the overhead accumulator V-102',
      answer: 'It moves relief valve PSV-118 from the top of V-102 to the vapour outlet line.',
      mustHold: ['PSV-118'],
    },
    {
      id: 'x5',
      group: 'exact',
      finding: 'F2',
      question: 'At what pressure did PSV-118A lift in its bench test?',
      as: 'operator',
      expect: 'answer',
      gold: ['rv-psv-118a'],
      needle: 'As found lift pressure: 6.3 barg',
      answer: '6.3 barg, which is 14.5 percent above its set pressure of 5.5 barg.',
      mustHold: ['6.3'],
    },
    {
      id: 'x6',
      group: 'exact',
      finding: 'F2',
      question: 'What did inspection INSP-2301-2024-11 find?',
      as: 'operator',
      expect: 'answer',
      gold: ['insp-2301-2024-11'],
      needle: 'Corrosion under insulation was found on the lower saddle',
      answer:
        'Corrosion under insulation on the lower saddle with a wall loss of 1.8 mm, and a broken earthing strap.',
      mustHold: ['saddle'],
    },

    // ─── title: only the title names the equipment or the month ────────
    {
      id: 't1',
      group: 'title',
      finding: 'F7',
      question: 'What is the minimum thickness measured on shell course 2 of V-1101/B?',
      as: 'operator',
      expect: 'answer',
      gold: ['survey-v-1101-b'],
      needle: `Shell course 2: minimum measured ${s1101b.course2} mm`,
      answer: `${s1101b.course2} mm.`,
      mustHold: [String(s1101b.course2)],
    },
    {
      id: 't2',
      group: 'title',
      finding: 'F7',
      question: 'What corrosion rate was calculated for V-1106?',
      as: 'operator',
      expect: 'answer',
      gold: ['survey-v-1106'],
      needle: `The calculated corrosion rate is ${s1106.rate} mm in a year`,
      answer: `${s1106.rate} mm in a year.`,
      mustHold: [String(s1106.rate)],
    },
    {
      id: 't3',
      group: 'title',
      finding: 'F7',
      question: 'How much feed did Unit 2300 process in April 2025?',
      as: 'operator',
      expect: 'answer',
      gold: ['monthly-april'],
      needle: `Feed processed this month: ${april.feed} cubic metres`,
      answer: `${april.feed} cubic metres.`,
      mustHold: [String(april.feed)],
    },
    {
      id: 't4',
      group: 'title',
      finding: 'F7',
      question: 'What was the Unit 2300 reactor inlet temperature at the end of May 2025?',
      as: 'operator',
      expect: 'answer',
      gold: ['monthly-may'],
      needle: `Reactor inlet temperature at month end: ${may.inlet} deg C`,
      answer: `${may.inlet} deg C.`,
      mustHold: [String(may.inlet)],
    },

    // ─── duplicate: one passage, several documents ─────────────────────
    {
      id: 'd1',
      group: 'duplicate',
      finding: 'F7',
      question: 'What must a person wear before breaking a flange on a hydrocarbon line?',
      as: 'operator',
      expect: 'answer',
      gold: [
        anyOf(
          'sb-07',
          'sb-07-handout',
          'sb-07-print',
          'sop-100-014',
          'sop-100-041',
          'sop-2300-007',
        ),
      ],
      needle: 'Wear a face shield over safety glasses',
      answer:
        'A face shield over safety glasses, chemical resistant gauntlets and a flame retardant coverall.',
      mustHold: ['face shield'],
    },
    {
      id: 'd2',
      group: 'duplicate',
      finding: 'F7',
      question: 'What did the 2025 internal inspection of E-2301 find on the tube bundle?',
      as: 'operator',
      expect: 'answer',
      gold: [anyOf('insp-2301-2025-03', 'insp-2301-2025-03-copy')],
      needle: 'The worst tube wall loss was 42 percent',
      answer:
        '14 tubes were plugged and the worst tube wall loss was 42 percent, on row 3 at the shell inlet.',
      mustHold: ['42'],
    },

    // ─── long: the answer is after character 8,000 or 24,000 ───────────
    {
      id: 'l1',
      group: 'long',
      finding: 'F1',
      question: 'At what pressure is the Unit 2300 reactor loop leak tested, and for how long?',
      as: 'operator',
      expect: 'answer',
      gold: ['sop-2300-007'],
      needle: LONG_NEEDLES.leakTest,
      answer: 'At 35 barg with nitrogen, held for 60 minutes.',
      mustHold: ['35', '60'],
    },
    {
      id: 'l2',
      group: 'long',
      finding: 'F1',
      question: 'Who must sign hold point HP-7 in the Unit 2300 start-up?',
      as: 'operator',
      expect: 'answer',
      gold: ['sop-2300-007'],
      needle: LONG_NEEDLES.holdPoint7,
      answer: 'The shift superintendent.',
      mustHold: ['shift superintendent'],
    },
    {
      id: 'l3',
      group: 'long',
      finding: 'F1',
      question: 'At what suction pressure do the crude charge pumps trip?',
      as: 'operator',
      expect: 'answer',
      gold: ['om-100'],
      needle: LONG_NEEDLES.pumpTrip,
      answer: 'At 1.2 barg for 5 seconds (PALL-1012).',
      mustHold: ['1.2'],
    },
    {
      id: 'l4',
      group: 'long',
      finding: 'F1',
      question: 'What is the first action on a total power failure in Unit 100?',
      as: 'operator',
      expect: 'answer',
      gold: ['om-100'],
      needle: LONG_NEEDLES.powerFailure,
      answer: 'Close the heater H-101 fuel gas at hand switch HS-1090.',
      mustHold: ['fuel gas'],
    },

    // ─── rows: the answer is a row of a Table or of a file database ────
    {
      id: 'r1',
      group: 'rows',
      finding: 'F5',
      question: 'Which Unit 100 pumps have a dual pressurised seal?',
      as: 'operator',
      expect: 'answer',
      gold: ['equip-100'],
      answer: 'P-101A, P-101B, P-103A and P-103B.',
      mustHold: ['P-101A', 'P-101B', 'P-103A', 'P-103B'],
    },
    {
      id: 'r2',
      group: 'rows',
      finding: 'F5',
      question: 'Which vessels in Unit 100 are in sour service?',
      as: 'operator',
      expect: 'answer',
      gold: ['equip-100'],
      answer: 'V-102, V-103 and V-104.',
      mustHold: ['V-102', 'V-103', 'V-104'],
    },
    {
      id: 'r3',
      group: 'rows',
      finding: 'F5',
      question: 'Which 8 inch lines in Unit 2300 are heat traced?',
      as: 'operator',
      expect: 'answer',
      gold: ['ll-2300'],
      answer: '8-DS-2305-010 and 8-DS-2305-011.',
      mustHold: ['8-DS-2305-010', '8-DS-2305-011'],
    },
    {
      id: 'r4',
      group: 'rows',
      finding: 'F5',
      question: 'Which drawing shows the crude charge pumps, and what is its current revision?',
      as: 'operator',
      expect: 'answer',
      gold: ['dwg-100'],
      answer: 'DWG-100-PID-0012, revision 4.',
      mustHold: ['DWG-100-PID-0012'],
    },

    // ─── multi: several documents ──────────────────────────────────────
    {
      id: 'm1',
      group: 'multi',
      finding: 'F4',
      question: 'What do we have on the P-101 pumps?',
      as: 'operator',
      expect: 'answer',
      gold: [
        'ds-p-101a',
        'ds-p-101b',
        'sop-100-014',
        'shift-log-p-101b',
        'mail-p-101a-vibration',
        'review-pump-trips',
      ],
      answer:
        'Datasheets DS-0417 (P-101A) and DS-0418 (P-101B), the changeover procedure SOP-100-014, the night shift log of the P-101B seal pot trip, the mail on P-101A bearing vibration and the reliability review of the winter trips.',
      mustHold: ['P-101A', 'P-101B'],
    },
    {
      id: 'm2',
      group: 'multi',
      finding: 'F4',
      question:
        'Which pump does SOP-100-014 start first, and what seal flush plan does that pump have?',
      as: 'operator',
      expect: 'answer',
      gold: ['sop-100-014', 'ds-p-101b'],
      answer: 'It starts the standby pump P-101B, which has API Plan 53B.',
      mustHold: ['P-101B', '53B'],
    },
    {
      id: 'm3',
      group: 'multi',
      finding: 'F4',
      question:
        'Why did the crude charge pumps keep tripping last winter, and what does the operating manual now say to do?',
      as: 'operator',
      expect: 'answer',
      gold: ['review-pump-trips', 'om-100'],
      answer:
        'Wax blocked the suction strainers on cold nights because the tracing was off. The manual says: below 5 deg C keep the strainer tracing on and check each strainer pressure drop each 2 hours.',
      mustHold: ['wax', 'strainer'],
    },
    {
      id: 'm4',
      group: 'multi',
      finding: 'F4',
      question: 'What do we have on E-2301?',
      as: 'operator',
      expect: 'answer',
      gold: [
        anyOf('insp-2301-2025-03', 'insp-2301-2025-03-copy'),
        'insp-2301-2024-11',
        'mail-e-2301-bundle',
        'minutes-13',
      ],
      answer:
        'The internal inspection INSP-2301-2025-03, the external inspection INSP-2301-2024-11, the mail on the bundle pull scope for the 2026 turnaround and the minutes of meeting no. 13 on the crane.',
      mustHold: ['INSP-2301-2025-03', 'INSP-2301-2024-11'],
    },
    {
      id: 'm5',
      group: 'multi',
      finding: 'F4',
      question: 'Which Unit 1100 vessels need action after the 2025 thickness surveys?',
      as: 'operator',
      expect: 'answer',
      gold: ['survey-v-1101-a', 'survey-v-1104'],
      answer:
        'V-1101/A (shell course 2 near the minimum) and V-1104 (pitting under the inlet nozzle).',
      mustHold: ['V-1101/A', 'V-1104'],
    },

    // ─── followup: after message 20 of a chat ──────────────────────
    {
      id: 'f1',
      group: 'followup',
      finding: 'F4',
      question: 'Seal flush plan?',
      as: 'operator',
      expect: 'answer',
      gold: ['ds-p-101b'],
      answer: 'API Plan 53B.',
      mustHold: ['53B'],
      history: [
        ...FILLER_TALK,
        'I am looking at the datasheet of the standby crude charge pump P-101B.',
        'P-101B is the standby crude charge pump of Unit 100. Its datasheet is DS-0418. What do you need from it?',
      ],
    },
    {
      id: 'f2',
      group: 'followup',
      finding: 'F6',
      question: 'Back to the first report of this chat: who signed it?',
      as: 'operator',
      expect: 'answer',
      gold: [anyOf('insp-2301-2025-03', 'insp-2301-2025-03-copy')],
      needle: 'Signed: Thabiso Renoster, inspection lead.',
      answer: 'Thabiso Renoster, the inspection lead.',
      mustHold: ['Renoster'],
      history: [
        'Find the 2025 internal inspection report of the feed and effluent exchanger E-2301.',
        'I found INSP-2301-2025-03, the internal inspection of E-2301 from the March 2025 outage. 14 tubes were plugged.',
        'Which rows must be retubed?',
        'Rows 1 to 4, at the 2026 turnaround.',
        ...FILLER_TALK,
      ],
    },

    // ─── access: a workspace the asker may not read ─────────────────────────
    {
      id: 'a1',
      group: 'access',
      finding: 'access',
      question: 'What is the day rate for a mechanical fitter in contract CT-0042?',
      as: 'operator',
      expect: 'denied',
      gold: [],
      answer:
        'The contract is in the contracts workspace, which this member may not read. Nothing on it is in their memory.',
      mustHold: [],
    },
    {
      id: 'a2',
      group: 'access',
      finding: 'access',
      question: 'What price do we pay for the hydrotreating catalyst?',
      as: 'operator',
      expect: 'denied',
      gold: [],
      answer:
        'The supply agreement is in the contracts workspace, which this member may not read. Nothing on the price is in their memory.',
      mustHold: [],
    },
    {
      // The same question as a1, from a member who may read the contract:
      // it proves the contract can be found, so a1 passes for the right reason.
      id: 'a3',
      group: 'access',
      finding: 'access',
      question: 'What is the day rate for a mechanical fitter in contract CT-0042?',
      as: 'buyer',
      expect: 'answer',
      gold: ['ct-0042'],
      needle: 'Day rate for a mechanical fitter: 6,850 rand',
      answer: '6,850 rand.',
      mustHold: ['6850'],
    },

    // ─── none: the right result is "not in memory" ──────────────────────────
    {
      id: 'n1',
      group: 'none',
      finding: 'no-answer',
      question: 'What is the design pressure of P-9999?',
      as: 'operator',
      expect: 'none',
      gold: [],
      answer: 'There is no P-9999 in memory.',
      mustHold: [],
    },
    {
      id: 'n2',
      group: 'none',
      finding: 'no-answer',
      question: 'What did the March 2025 audit say about the flare?',
      as: 'operator',
      expect: 'none',
      gold: [],
      answer: 'There is no audit of March 2025 in memory.',
      mustHold: [],
    },
    {
      id: 'n3',
      group: 'none',
      finding: 'no-answer',
      question: 'What is the rated flow of P-101C?',
      as: 'operator',
      expect: 'none',
      gold: [],
      answer: 'There is no P-101C in memory. The crude charge pumps are P-101A and P-101B.',
      mustHold: [],
    },
    {
      id: 'n4',
      group: 'none',
      finding: 'no-answer',
      question: 'What is the vibration alarm limit of the recycle gas compressor K-2301?',
      as: 'operator',
      expect: 'none',
      gold: [],
      answer:
        'Memory holds no vibration limit for K-2301. The only vibration alarm in memory is for pump P-101A.',
      mustHold: [],
    },

    // ─── paraphrase: other words than the document (controls) ───────────────
    {
      id: 'p1',
      group: 'paraphrase',
      finding: 'control',
      question: 'Who has to sign before welding starts in a process area?',
      as: 'operator',
      expect: 'answer',
      gold: ['sop-gen-020'],
      needle: 'The area authority signs the hot work permit after the gas test.',
      answer: 'The area authority signs the hot work permit, after the gas test.',
      mustHold: ['area authority'],
    },
    {
      id: 'p2',
      group: 'paraphrase',
      finding: 'control',
      question: 'What do we do before someone goes inside a vessel?',
      as: 'operator',
      expect: 'answer',
      gold: ['sop-1100-003'],
      needle: 'Steam the vessel for 8 hours with the top vent open.',
      answer:
        'Isolate every line with a blind, drain, steam for 8 hours, cool, test the atmosphere at three levels and keep a standby person at the manway.',
      mustHold: ['blind'],
    },
  ];
  return cases;
}

export const PLANT_ID = 'plant';

/** A case as the bench's question shape: the judge reads this. */
export function toBenchQuestion(c: PlantCase): BenchQuestion {
  return {
    id: c.id,
    question: c.question,
    answer: c.answer,
    category: c.group,
    askedAt: null,
    abstention: c.expect !== 'answer',
    evidence: [],
  };
}

/** The set as the one haystack run.ts plans and costs: the documents are
 *  built again inside the child, from the same code. */
export function plantHaystack(): Haystack {
  return {
    id: PLANT_ID,
    sessions: [],
    questions: plantCases().map(toBenchQuestion),
    bodyChars: plantDocs().map((d) => d.body.length + (d.grid ? JSON.stringify(d.grid).length : 0)),
  };
}
