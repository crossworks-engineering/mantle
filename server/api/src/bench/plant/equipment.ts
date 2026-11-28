/**
 * The made-up equipment of the plant set, as data. The datasheets, the
 * equipment list, the survey reports and the monthly reports are all built
 * from these rows, and the cases read their gold values from the same rows,
 * so a gold answer cannot drift from the document that holds it.
 *
 * The tags have close neighbours on purpose (P-101, P-101A, P-101B; DS-0417
 * and DS-0471; PSV-118 and PSV-118A): an exact lookup must tell them apart.
 * All of it is invented.
 */

export type Pump = {
  tag: string;
  service: string;
  datasheet: string;
  rev: string;
  /** m3/h */
  flow: number;
  /** m */
  head: number;
  /** barg */
  designPressure: number;
  /** deg C */
  designTemp: number;
  seal: 'single' | 'dual unpressurised' | 'dual pressurised';
  plan: string;
  /** kW */
  motor: number;
  sour: boolean;
};

export const PUMPS: readonly Pump[] = [
  {
    tag: 'P-101',
    service: 'crude charge (original single pump, out of service since 2019)',
    datasheet: 'DS-0401',
    rev: 'A',
    flow: 520,
    head: 260,
    designPressure: 28,
    designTemp: 180,
    seal: 'single',
    plan: 'API Plan 11',
    motor: 500,
    sour: false,
  },
  {
    tag: 'P-101A',
    service: 'crude charge',
    datasheet: 'DS-0417',
    rev: 'C',
    flow: 410,
    head: 285,
    designPressure: 32,
    designTemp: 200,
    seal: 'dual pressurised',
    plan: 'API Plan 53B',
    motor: 450,
    sour: false,
  },
  {
    tag: 'P-101B',
    service: 'crude charge',
    datasheet: 'DS-0418',
    rev: 'A',
    flow: 395,
    head: 285,
    designPressure: 32,
    designTemp: 200,
    seal: 'dual pressurised',
    plan: 'API Plan 53B',
    motor: 450,
    sour: false,
  },
  {
    tag: 'P-102A',
    service: 'desalter wash water',
    datasheet: 'DS-0421',
    rev: 'B',
    flow: 48,
    head: 140,
    designPressure: 16,
    designTemp: 120,
    seal: 'single',
    plan: 'API Plan 11',
    motor: 37,
    sour: false,
  },
  {
    tag: 'P-102B',
    service: 'desalter wash water',
    datasheet: 'DS-0422',
    rev: 'A',
    flow: 46,
    head: 140,
    designPressure: 16,
    designTemp: 120,
    seal: 'single',
    plan: 'API Plan 11',
    motor: 37,
    sour: false,
  },
  {
    tag: 'P-103A',
    service: 'atmospheric residue',
    datasheet: 'DS-0431',
    rev: 'B',
    flow: 210,
    head: 190,
    designPressure: 40,
    designTemp: 370,
    seal: 'dual pressurised',
    plan: 'API Plan 54',
    motor: 160,
    sour: false,
  },
  {
    tag: 'P-103B',
    service: 'atmospheric residue',
    datasheet: 'DS-0432',
    rev: 'A',
    flow: 205,
    head: 190,
    designPressure: 40,
    designTemp: 370,
    seal: 'dual pressurised',
    plan: 'API Plan 54',
    motor: 160,
    sour: false,
  },
  {
    tag: 'P-104',
    service: 'kerosene product',
    datasheet: 'DS-0440',
    rev: 'A',
    flow: 95,
    head: 120,
    designPressure: 18,
    designTemp: 190,
    seal: 'dual unpressurised',
    plan: 'API Plan 52',
    motor: 55,
    sour: false,
  },
  {
    tag: 'P-105A',
    service: 'sour water',
    datasheet: 'DS-0451',
    rev: 'A',
    flow: 22,
    head: 80,
    designPressure: 12,
    designTemp: 90,
    seal: 'dual unpressurised',
    plan: 'API Plan 52',
    motor: 15,
    sour: true,
  },
  {
    tag: 'P-105B',
    service: 'sour water',
    datasheet: 'DS-0452',
    rev: 'A',
    flow: 21,
    head: 80,
    designPressure: 12,
    designTemp: 90,
    seal: 'dual unpressurised',
    plan: 'API Plan 52',
    motor: 15,
    sour: true,
  },
  {
    tag: 'P-110A',
    service: 'overhead reflux',
    datasheet: 'DS-0471',
    rev: 'A',
    flow: 130,
    head: 110,
    designPressure: 14,
    designTemp: 110,
    seal: 'single',
    plan: 'API Plan 11',
    motor: 75,
    sour: true,
  },
  {
    tag: 'P-110B',
    service: 'overhead reflux',
    datasheet: 'DS-0472',
    rev: 'A',
    flow: 128,
    head: 110,
    designPressure: 14,
    designTemp: 110,
    seal: 'single',
    plan: 'API Plan 11',
    motor: 75,
    sour: true,
  },
];

export const pump = (tag: string): Pump => {
  const p = PUMPS.find((x) => x.tag === tag);
  if (!p) throw new Error(`plant set: no pump ${tag}`);
  return p;
};

export type StaticItem = {
  tag: string;
  description: string;
  type: 'exchanger' | 'vessel' | 'heater' | 'relief valve';
  designPressure: number;
  designTemp: number;
  sour: boolean;
  nextInspection: string;
};

/** The rest of Unit 100: with the pumps, the rows of the equipment list. */
export const UNIT_100_STATIC: readonly StaticItem[] = [
  {
    tag: 'E-101',
    description: 'Crude preheat exchanger 1',
    type: 'exchanger',
    designPressure: 30,
    designTemp: 220,
    sour: false,
    nextInspection: '2027-04',
  },
  {
    tag: 'E-105',
    description: 'Crude and residue exchanger',
    type: 'exchanger',
    designPressure: 40,
    designTemp: 380,
    sour: false,
    nextInspection: '2026-09',
  },
  {
    tag: 'E-110',
    description: 'Overhead condenser',
    type: 'exchanger',
    designPressure: 8,
    designTemp: 150,
    sour: true,
    nextInspection: '2026-02',
  },
  {
    tag: 'V-101',
    description: 'Desalter',
    type: 'vessel',
    designPressure: 22,
    designTemp: 160,
    sour: false,
    nextInspection: '2028-05',
  },
  {
    tag: 'V-102',
    description: 'Overhead accumulator',
    type: 'vessel',
    designPressure: 6,
    designTemp: 120,
    sour: true,
    nextInspection: '2026-02',
  },
  {
    tag: 'V-103',
    description: 'Sour water flash drum',
    type: 'vessel',
    designPressure: 5,
    designTemp: 110,
    sour: true,
    nextInspection: '2026-08',
  },
  {
    tag: 'V-104',
    description: 'Flare knock-out drum',
    type: 'vessel',
    designPressure: 7,
    designTemp: 200,
    sour: true,
    nextInspection: '2027-11',
  },
  {
    tag: 'V-105',
    description: 'Kerosene coalescer',
    type: 'vessel',
    designPressure: 12,
    designTemp: 150,
    sour: false,
    nextInspection: '2029-01',
  },
  {
    tag: 'H-101',
    description: 'Crude charge heater',
    type: 'heater',
    designPressure: 45,
    designTemp: 420,
    sour: false,
    nextInspection: '2026-10',
  },
  {
    tag: 'PSV-118',
    description: 'Relief valve on the overhead accumulator V-102',
    type: 'relief valve',
    designPressure: 6,
    designTemp: 120,
    sour: true,
    nextInspection: '2026-06',
  },
  {
    tag: 'PSV-118A',
    description: 'Relief valve on the overhead accumulator V-102, spare position',
    type: 'relief valve',
    designPressure: 6,
    designTemp: 120,
    sour: true,
    nextInspection: '2026-06',
  },
];

/** Unit 1100 vessels with a thickness survey. The survey report's BODY never
 *  names the vessel: only the title does. These are the title cases. */
export type Survey = {
  tag: string;
  report: string;
  /** mm */
  nominal: number;
  course1: number;
  course2: number;
  course3: number;
  /** mm in a year */
  rate: number;
  /** years */
  life: number;
  concern: string | null;
};

const SURVEY_TAGS = [
  'V-1101/A',
  'V-1101/B',
  'V-1102',
  'V-1103',
  'V-1104',
  'V-1105',
  'V-1106',
  'V-1107',
  'V-1108',
  'V-1109',
  'V-1110',
];

const SURVEY_CONCERNS: Record<string, string> = {
  'V-1101/A':
    'Action required: shell course 2 is 0.4 mm above the minimum required thickness. Fit a repair plate at the next opportunity and survey again in 6 months.',
  'V-1104':
    'Action required: pitting to 2.1 mm deep was found at the 6 o clock position under the inlet nozzle. Engineering must assess the vessel for fitness for service before the next run.',
};

export const SURVEYS: readonly Survey[] = SURVEY_TAGS.map((tag, i) => ({
  tag,
  report: `INSP-1100-2025-${String(i + 21).padStart(2, '0')}`,
  nominal: 14,
  course1: Number((13.4 - i * 0.07).toFixed(2)),
  course2: Number((12.9 - i * 0.13).toFixed(2)),
  course3: Number((13.1 - i * 0.05).toFixed(2)),
  rate: Number((0.08 + i * 0.013).toFixed(3)),
  life: 31 - i * 2,
  concern: SURVEY_CONCERNS[tag] ?? null,
}));

export const survey = (tag: string): Survey => {
  const s = SURVEYS.find((x) => x.tag === tag);
  if (!s) throw new Error(`plant set: no survey for ${tag}`);
  return s;
};

/** Unit 2300 monthly operating reports for 2025. The BODY never names the
 *  month: only the title does. */
export type Monthly = {
  month: string;
  /** m3 processed */
  feed: number;
  /** deg C at month end */
  inlet: number;
  days: number;
  /** product sulphur, parts per million */
  sulphur: number;
  note: string;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August'];
const MONTH_NOTES = [
  'The unit ran with no trip.',
  'One trip of the feed pump on low suction pressure, 3 hours of lost production.',
  'The unit ran with no trip.',
  'The wash water injection was out of service for 2 days for a nozzle change.',
  'The unit ran with no trip.',
  'The recycle gas compressor was down for 6 days for a seal change.',
  'The unit ran with no trip.',
  'One flaring event of 40 minutes when the stripper pressure controller failed.',
];

export const MONTHLY: readonly Monthly[] = MONTHS.map((month, i) => ({
  month,
  feed: 58400 + ((i * 7919) % 6100),
  inlet: 338 + i * 2,
  days: i === 5 ? 24 : 28 + (i % 3),
  sulphur: 7 + ((i * 5) % 4),
  note: MONTH_NOTES[i]!,
}));

export const monthly = (month: string): Monthly => {
  const m = MONTHLY.find((x) => x.month === month);
  if (!m) throw new Error(`plant set: no monthly report for ${month}`);
  return m;
};

/** Relief valve bench test certificates. */
export type ReliefTest = { tag: string; cert: string; set: number; found: number; result: string };

export const RELIEF_TESTS: readonly ReliefTest[] = [
  {
    tag: 'PSV-118',
    cert: 'RV-2025-118',
    set: 5.5,
    found: 5.6,
    result: 'Passed as found. No parts changed.',
  },
  {
    tag: 'PSV-118A',
    cert: 'RV-2025-119',
    set: 5.5,
    found: 6.3,
    result:
      'Failed as found: the valve lifted 14.5 percent above the set pressure. The spring was changed and the valve was set again at 5.5 barg.',
  },
  {
    tag: 'PSV-181',
    cert: 'RV-2025-131',
    set: 12.0,
    found: 12.1,
    result: 'Passed as found. The seat was lapped.',
  },
  {
    tag: 'PSV-119',
    cert: 'RV-2025-120',
    set: 7.0,
    found: 6.8,
    result: 'Passed as found. No parts changed.',
  },
];

export const reliefTest = (tag: string): ReliefTest => {
  const r = RELIEF_TESTS.find((x) => x.tag === tag);
  if (!r) throw new Error(`plant set: no relief test for ${tag}`);
  return r;
};

/** The Unit 2300 line list, held as a file database (see docs.ts). */
export type Line = {
  line: string;
  size: number;
  from: string;
  to: string;
  spec: string;
  designPressure: number;
  heatTraced: boolean;
};

export const LINES: readonly Line[] = [
  {
    line: '6-HC-2301-014',
    size: 6,
    from: 'E-2301 shell outlet',
    to: 'H-2301 inlet',
    spec: 'B31A',
    designPressure: 68,
    heatTraced: false,
  },
  {
    line: '6-HC-2301-041',
    size: 6,
    from: 'feed surge drum',
    to: 'feed pump suction',
    spec: 'A11B',
    designPressure: 12,
    heatTraced: false,
  },
  {
    line: '8-HC-2302-003',
    size: 8,
    from: 'R-2301 outlet',
    to: 'E-2301 tube inlet',
    spec: 'B31A',
    designPressure: 68,
    heatTraced: false,
  },
  {
    line: '10-HG-2303-001',
    size: 10,
    from: 'K-2301 discharge',
    to: 'E-2301 shell inlet',
    spec: 'B31H',
    designPressure: 72,
    heatTraced: false,
  },
  {
    line: '8-DS-2305-010',
    size: 8,
    from: 'stripper bottoms',
    to: 'product cooler',
    spec: 'A11B',
    designPressure: 14,
    heatTraced: true,
  },
  {
    line: '8-DS-2305-011',
    size: 8,
    from: 'product cooler',
    to: 'battery limit',
    spec: 'A11B',
    designPressure: 14,
    heatTraced: true,
  },
  {
    line: '4-DS-2305-012',
    size: 4,
    from: 'product cooler',
    to: 'off-specification header',
    spec: 'A11B',
    designPressure: 14,
    heatTraced: true,
  },
  {
    line: '4-SW-2310-002',
    size: 4,
    from: 'high pressure separator boot',
    to: 'sour water header',
    spec: 'S21N',
    designPressure: 20,
    heatTraced: false,
  },
  {
    line: '3-WW-2311-001',
    size: 3,
    from: 'wash water pump',
    to: 'injection point',
    spec: 'A11B',
    designPressure: 80,
    heatTraced: false,
  },
  {
    line: '8-FL-2320-004',
    size: 8,
    from: 'PSV-2301 outlet',
    to: 'flare header',
    spec: 'A11L',
    designPressure: 7,
    heatTraced: false,
  },
  {
    line: '2-AM-2330-006',
    size: 2,
    from: 'lean amine header',
    to: 'amine absorber',
    spec: 'A11S',
    designPressure: 30,
    heatTraced: true,
  },
  {
    line: '6-HG-2303-007',
    size: 6,
    from: 'make-up hydrogen header',
    to: 'K-2301 suction',
    spec: 'B31H',
    designPressure: 40,
    heatTraced: false,
  },
];

/** The Unit 100 drawing register, held as a Table. */
export type Drawing = { number: string; title: string; rev: number; status: string };

export const DRAWINGS: readonly Drawing[] = [
  {
    number: 'DWG-100-PID-0011',
    title: 'Crude receipt from tank farm A',
    rev: 3,
    status: 'as built',
  },
  {
    number: 'DWG-100-PID-0012',
    title: 'Crude charge pumps P-101A and P-101B',
    rev: 4,
    status: 'as built',
  },
  {
    number: 'DWG-100-PID-0021',
    title: 'Desalter V-101 and wash water pumps',
    rev: 6,
    status: 'as built',
  },
  {
    number: 'DWG-100-PID-0112',
    title: 'Overhead accumulator V-102 and relief valves',
    rev: 2,
    status: 'issued for change MOC-2025-031',
  },
  { number: 'DWG-100-PID-0031', title: 'Crude charge heater H-101', rev: 5, status: 'as built' },
  { number: 'DWG-100-PID-0041', title: 'Atmospheric column C-101', rev: 7, status: 'as built' },
  {
    number: 'DWG-100-ISO-0120',
    title: 'Crude charge pump suction piping',
    rev: 1,
    status: 'as built',
  },
  { number: 'DWG-100-GA-0002', title: 'Unit 100 plot plan', rev: 9, status: 'as built' },
];
