/**
 * The corpus of the plant set: every document of a made-up refinery, Saltbush
 * Refinery, as the kinds a real box holds. All of it is invented: no client,
 * no real document, no real person.
 *
 *   page-item      a procedure or a change record, with markdown headings
 *   note-item      a shift log, a mail, minutes
 *   file-item      a report or a datasheet as a parsed Word file gives it:
 *                  plain text, no headings
 *   table-item     a Table with rows (the equipment list, the drawing register)
 *   file-database  a file with a file database (the line list)
 *
 * Two workspaces: `plant` holds the plant's documents, `contracts` holds
 * three commercial documents that a plant member may not read.
 *
 * What is planted here on purpose, for the cases in cases.ts:
 *  - sibling reports whose BODY never names the equipment or the month (the
 *    title does): the thickness surveys and the monthly reports;
 *  - exact copies of one passage in several documents: the safety bulletin
 *    and its two copies, and the E-2301 report and its "FINAL" copy;
 *  - tags and document numbers with close neighbours.
 */
import {
  DRAWINGS,
  LINES,
  MONTHLY,
  PUMPS,
  RELIEF_TESTS,
  SURVEYS,
  UNIT_100_STATIC,
  type Monthly,
  type Pump,
  type ReliefTest,
  type Survey,
} from './equipment';
import {
  GENERAL_PRECAUTIONS,
  OM_100_TITLE,
  SOP_2300_007_TITLE,
  om100,
  sop2300007,
} from './long-docs';

export type PlantWorkspace = 'plant' | 'contracts';
export type PlantKind = 'page-item' | 'note-item' | 'file-item' | 'table-item' | 'file-database';

export type PlantGrid = {
  name: string;
  columns: string[];
  rows: Array<Array<string | number>>;
};

export type PlantDoc = {
  /** A fixed key: cases name their gold documents by it. */
  key: string;
  kind: PlantKind;
  workspace: PlantWorkspace;
  /** Unique in the corpus. A file's title is its file name. */
  title: string;
  /** The text. For a table it is the description; for a filedb it is the
   *  short text a reader leaves on the file. */
  body: string;
  /** The rows of a table or of a file database. */
  grid?: PlantGrid;
};

// ─── Built from the equipment rows ──────────────────────────────────────────

/** A pump datasheet. `over` gives an older revision its own values. */
export function datasheetText(
  p: Pump,
  over: { rev?: string; flow?: number; impeller?: number; note?: string } = {},
): string {
  const rev = over.rev ?? p.rev;
  const impeller = over.impeller ?? 300 + ((p.flow * 7) % 140);
  return [
    `PUMP DATASHEET ${p.datasheet} REVISION ${rev}`,
    `Saltbush Refinery, Unit 100. Tag: ${p.tag}. Service: ${p.service}.`,
    `Operating conditions. Rated flow: ${over.flow ?? p.flow} m3/h. Differential head: ${p.head} m. Pumping temperature: 45 deg C.`,
    `Construction. Casing design pressure: ${p.designPressure} barg. Design temperature: ${p.designTemp} deg C. Impeller diameter: ${impeller} mm.`,
    `Mechanical seal. Arrangement: ${p.seal}. Flush plan: ${p.plan}.`,
    `Driver. Electric motor, ${p.motor} kW.`,
    `Revision note. ${over.note ?? 'First issue for record.'}`,
  ].join('\n');
}

export const DS_0417_REV_C_NOTE =
  'Revision C: the impeller was trimmed from 412 mm to 398 mm, and the rated flow changed from 440 to 410 m3/h.';

/** A thickness survey. The body never names the vessel. */
export function surveyText(s: Survey): string {
  return [
    `THICKNESS SURVEY REPORT ${s.report}`,
    'Saltbush Refinery, Unit 1100. Ultrasonic thickness survey of the vessel shell and heads, made from the outside with the vessel in service.',
    'Method. A 5 MHz twin crystal probe was used on a 150 mm grid. The instrument was checked on a step block before and after the survey.',
    `Results. Nominal shell thickness: ${s.nominal} mm. Shell course 1: minimum measured ${s.course1} mm. Shell course 2: minimum measured ${s.course2} mm. Shell course 3: minimum measured ${s.course3} mm.`,
    `Assessment. The calculated corrosion rate is ${s.rate} mm in a year. The remaining life is ${s.life} years at this rate.`,
    s.concern ?? 'No action is required. The next survey is due in 5 years.',
    'Surveyed by the inspection contractor and reviewed by the pressure equipment group.',
  ].join('\n');
}

/** A monthly operating report. The body never names the month. */
export function monthlyText(m: Monthly): string {
  return [
    'UNIT 2300 DIESEL HYDROTREATER. MONTHLY OPERATING REPORT.',
    `Feed processed this month: ${m.feed} cubic metres in ${m.days} days on stream.`,
    `Reactor inlet temperature at month end: ${m.inlet} deg C.`,
    `Average product sulphur: ${m.sulphur} parts per million against a limit of 10.`,
    `Events. ${m.note}`,
    'Catalyst. The deactivation rate stays inside the forecast of the supplier.',
  ].join('\n');
}

export function reliefTestText(r: ReliefTest): string {
  return [
    `RELIEF VALVE BENCH TEST CERTIFICATE ${r.cert}`,
    `Valve tag: ${r.tag}. Tested in the Saltbush Refinery workshop.`,
    `Set pressure: ${r.set} barg. As found lift pressure: ${r.found} barg.`,
    r.result,
  ].join('\n');
}

export const surveyTitle = (s: Survey) => `${s.report} ${s.tag} Thickness Survey.docx`;
export const monthlyTitle = (m: Monthly) =>
  `Unit 2300 Monthly Operating Report, ${m.month} 2025.docx`;

// ─── Written by hand ────────────────────────────────────────────────────────

export const INSP_2301_2025_03 = [
  'INSPECTION REPORT INSP-2301-2025-03',
  'Saltbush Refinery, Unit 2300. Internal inspection of the feed and effluent exchanger E-2301 during the March 2025 outage.',
  'Scope. The tube bundle was pulled and cleaned with high pressure water. All tubes were tested by eddy current.',
  'Findings. 14 tubes were plugged. The worst tube wall loss was 42 percent, on row 3 at the shell inlet. The floating head gasket face had pitting 1.5 mm deep. The shell was in good condition.',
  'Recommendation. Retube rows 1 to 4 at the 2026 turnaround. Machine the floating head gasket face.',
  'Signed: Thabiso Renoster, inspection lead.',
].join('\n');

const INSP_2301_2024_11 = [
  'INSPECTION REPORT INSP-2301-2024-11',
  'Saltbush Refinery, Unit 2300. External inspection of the feed and effluent exchanger E-2301, in service.',
  'Scope. The insulation was removed at the shell inlet nozzle and at both saddles.',
  'Findings. Corrosion under insulation was found on the lower saddle, with a wall loss of 1.8 mm. The nozzle welds were sound. The earthing strap was broken.',
  'Recommendation. Blast and paint the saddle area. Fit a new earthing strap. Inspect again in 2 years.',
  'Signed: Carla Windpomp, inspector.',
].join('\n');

const SOP_100_014 = [
  '# SOP-100-014 Crude Charge Pump Changeover',
  '',
  '## Purpose',
  'This procedure changes the running crude charge pump from P-101A to P-101B, or back, with no upset to the crude charge.',
  '',
  '## Safety',
  GENERAL_PRECAUTIONS,
  '',
  '## Steps',
  '1. Tell the panel operator that the changeover starts.',
  '2. Check the seal pot of the standby pump: the barrier pressure must be 4 bar above the seal chamber pressure.',
  '3. Start the standby pump P-101B on its minimum flow line. The minimum flow is 180 m3/h.',
  '4. Let the standby pump run for 15 minutes and check the bearing temperatures.',
  '5. Open the discharge valve of P-101B slowly while the panel operator watches the charge flow.',
  '6. Close the discharge valve of P-101A and stop it. Leave it on warm standby.',
  '7. Write the changeover in the shift log.',
].join('\n');

const SOP_100_041 = [
  '# SOP-100-041 Desalter Wash Water Pump Changeover',
  '',
  '## Purpose',
  'This procedure changes the running desalter wash water pump from P-102A to P-102B, or back.',
  '',
  '## Safety',
  GENERAL_PRECAUTIONS,
  '',
  '## Steps',
  '1. Tell the panel operator that the changeover starts.',
  '2. Prime the standby pump P-102B and vent the casing.',
  '3. Start P-102B on its minimum flow line. The minimum flow is 12 m3/h.',
  '4. Open the discharge valve of P-102B and close the discharge valve of P-102A.',
  '5. Stop P-102A. Check that the wash water flow is steady at 5 percent of the crude rate.',
].join('\n');

const SOP_1100_003 = [
  '# SOP-1100-003 Vessel Entry Preparation',
  '',
  '## Purpose',
  'This procedure makes a Unit 1100 vessel safe before a person goes inside.',
  '',
  '## Steps',
  '1. Isolate every line to the vessel with a blind. A closed valve is not an isolation.',
  '2. Drain the vessel to the closed drain and then to the oily water sewer.',
  '3. Steam the vessel for 8 hours with the top vent open.',
  '4. Cool the vessel with air movers until the wall is below 40 deg C.',
  '5. Test the atmosphere at the top, the middle and the bottom: oxygen 20.9 percent, flammable gas below 1 percent of the lower explosive limit, hydrogen sulphide below 5 parts per million.',
  '6. A standby person stays at the manway for the whole entry and keeps the entry log.',
].join('\n');

const SOP_GEN_020 = [
  '# SOP-GEN-020 Hot Work Permit',
  '',
  '## Purpose',
  'Welding, grinding and flame cutting in a process area need a hot work permit.',
  '',
  '## Who signs',
  'The area authority signs the hot work permit after the gas test. The permit is valid for one shift only. The fire watch signs the permit when the work stops and stays for 30 minutes after it.',
  '',
  '## Conditions',
  'Drains inside 15 metres are covered. A gas test is repeated each 2 hours. Work stops at once when a gas alarm sounds.',
].join('\n');

const MOC_2025_031 = [
  '# MOC-2025-031 Relocation of PSV-118',
  '',
  '## Change',
  'This change moves relief valve PSV-118 from the top of the overhead accumulator V-102 to the vapour outlet line, 2 metres after the vessel nozzle. The inlet line is shorter, so the inlet pressure loss falls below 3 percent of the set pressure.',
  '',
  '## Approval',
  'Approved by the technical manager on 19 May 2025. Drawing DWG-100-PID-0112 is revised to revision 2.',
].join('\n');

const MOC_2025_013 = [
  '# MOC-2025-013 Change of Corrosion Inhibitor in the Unit 100 Overhead',
  '',
  '## Change',
  'This change replaces the filming amine in the Unit 100 overhead line with a new product at 6 parts per million. The injection quill is not changed.',
  '',
  '## Approval',
  'Approved by the process engineering manager on 3 February 2025.',
].join('\n');

const FILLER_NOTES: Array<[string, string, string]> = [
  [
    'boiler-pumps',
    'Unit 500 boiler feed water pumps: weekly changeover',
    'Boiler feed water pump P-501B was put on line and P-501A on standby. Discharge pressure 62 barg. No leak at the gland. Next changeover on Monday.',
  ],
  [
    'cooling-tower',
    'Cooling tower CT-501 chemical dosing log, week 31',
    'Cooling tower CT-501: biocide dosed at 40 litres on Tuesday. Conductivity 1,850 microsiemens. The blowdown valve was opened to 20 percent. The fan on cell 3 has a noisy gearbox.',
  ],
  [
    'canteen',
    'Canteen notice: new opening hours',
    'From the first of the month the canteen opens at 05:30 for the day shift and closes at 19:30. The night shift meal is collected from the gate house.',
  ],
  [
    'training',
    'Training reminder: confined space refresher',
    'The confined space refresher course runs each Thursday in the training centre. Each operator must attend one session before the end of the quarter.',
  ],
  [
    'laboratory',
    'Laboratory notice: sample bottle shortage',
    'Type B sample bottles are short until the next delivery. Return empty bottles to the laboratory at the end of each shift.',
  ],
  [
    'leave-roster',
    'Leave roster note for August',
    'Two panel operators are on leave in the second week of August. The relief panel operator covers shift C. No change to the field roster.',
  ],
  [
    'fire-pump',
    'Fire water pump P-901 weekly test record',
    'Diesel fire water pump P-901 started on the first attempt and ran for 30 minutes. Discharge pressure 10.4 barg. Fuel tank at 85 percent.',
  ],
  [
    'tank-dips',
    'Tank farm A dip record note',
    'Crude tank TK-11 dipped at 14.2 metres at 06:00. Water bottom 12 centimetres. The tank was put on settling for 8 hours before it feeds Unit 100.',
  ],
];

/** The whole corpus, in a fixed order. */
export function plantDocs(): PlantDoc[] {
  const docs: PlantDoc[] = [];
  const add = (
    key: string,
    kind: PlantKind,
    title: string,
    body: string,
    extra: { workspace?: PlantWorkspace; grid?: PlantGrid } = {},
  ) =>
    docs.push({
      key,
      kind,
      workspace: extra.workspace ?? 'plant',
      title,
      body,
      ...(extra.grid ? { grid: extra.grid } : {}),
    });

  // Long documents.
  add('sop-2300-007', 'file-item', `${SOP_2300_007_TITLE}.docx`, sop2300007());
  add('om-100', 'page-item', OM_100_TITLE, om100());

  // Procedures and change records.
  add('sop-100-014', 'page-item', 'SOP-100-014 Crude Charge Pump Changeover', SOP_100_014);
  add('sop-100-041', 'page-item', 'SOP-100-041 Desalter Wash Water Pump Changeover', SOP_100_041);
  add('sop-1100-003', 'page-item', 'SOP-1100-003 Vessel Entry Preparation', SOP_1100_003);
  add('sop-gen-020', 'page-item', 'SOP-GEN-020 Hot Work Permit', SOP_GEN_020);
  add('moc-2025-031', 'page-item', 'MOC-2025-031 Relocation of PSV-118', MOC_2025_031);
  add(
    'moc-2025-013',
    'page-item',
    'MOC-2025-013 Change of Corrosion Inhibitor in the Unit 100 Overhead',
    MOC_2025_013,
  );

  // One passage, three exact copies.
  add('sb-07', 'page-item', 'SB-07 Safety Bulletin: Breaking Containment', GENERAL_PRECAUTIONS);
  add(
    'sb-07-handout',
    'note-item',
    'Toolbox talk handout: breaking containment',
    GENERAL_PRECAUTIONS,
  );
  add(
    'sb-07-print',
    'file-item',
    'SB-07 breaking containment (print copy).docx',
    GENERAL_PRECAUTIONS,
  );

  // Datasheets: one for each pump, and the old revision of DS-0417.
  for (const p of PUMPS) {
    const isA = p.tag === 'P-101A';
    add(
      `ds-${p.tag.toLowerCase()}`,
      'file-item',
      `${p.datasheet} rev ${p.rev} Pump Datasheet ${p.tag}.docx`,
      datasheetText(p, isA ? { impeller: 398, note: DS_0417_REV_C_NOTE } : {}),
    );
  }
  const p101a = PUMPS.find((p) => p.tag === 'P-101A')!;
  add(
    'ds-p-101a-rev-b',
    'file-item',
    'DS-0417 rev B Pump Datasheet P-101A (superseded).docx',
    datasheetText(p101a, {
      rev: 'B',
      flow: 440,
      impeller: 412,
      note: 'Revision B: motor changed to 450 kW.',
    }),
  );

  // Inspection: E-2301 (with an exact copy), the surveys, the relief valves.
  add(
    'insp-2301-2025-03',
    'file-item',
    'INSP-2301-2025-03 E-2301 Internal Inspection.docx',
    INSP_2301_2025_03,
  );
  add(
    'insp-2301-2025-03-copy',
    'file-item',
    'E-2301 internal inspection report FINAL.docx',
    INSP_2301_2025_03,
  );
  add(
    'insp-2301-2024-11',
    'file-item',
    'INSP-2301-2024-11 E-2301 External Inspection.docx',
    INSP_2301_2024_11,
  );
  for (const s of SURVEYS)
    add(
      `survey-${s.tag.toLowerCase().replace('/', '-')}`,
      'file-item',
      surveyTitle(s),
      surveyText(s),
    );
  for (const r of RELIEF_TESTS)
    add(
      `rv-${r.tag.toLowerCase()}`,
      'file-item',
      `${r.cert} Bench Test Certificate ${r.tag}.docx`,
      reliefTestText(r),
    );

  // Monthly reports.
  for (const m of MONTHLY)
    add(`monthly-${m.month.toLowerCase()}`, 'file-item', monthlyTitle(m), monthlyText(m));

  // Mail, logs and minutes.
  add(
    'shift-log-p-101b',
    'note-item',
    'Night shift log 14 July 2025, Unit 100',
    '02:10 P-101B tripped on low seal pot level. Barrier fluid was found on the plinth under the outboard seal. P-101A was started and took the crude charge at 02:14 with no loss of feed. A work order was raised for the P-101B outboard seal. 04:30 the suction strainer of P-101A showed 0.3 bar and was left in service.',
  );
  add(
    'review-pump-trips',
    'note-item',
    'Reliability review: crude charge pump trips, June to August 2025',
    'The crude charge pumps tripped 7 times on low suction pressure between June and August 2025. Cause: wax blocked the suction strainers on cold nights, because the electric tracing on the strainers was switched off after a breaker fault. Actions: the tracing breaker was replaced, a strainer pressure drop alarm was added at 0.4 bar, and a winter check was added to the operating manual OM-100.',
  );
  add(
    'mail-p-101a-vibration',
    'note-item',
    'Mail: P-101A vibration trend',
    'From the reliability engineer to the Unit 100 supervisor. The drive end bearing vibration of P-101A went from 2.8 to 6.1 millimetres in a second in 3 weeks. The alarm is at 7.1. Please plan a bearing change at the next pump changeover and keep P-101B on line until then.',
  );
  add(
    'mail-e-2301-bundle',
    'note-item',
    'Mail: E-2301 bundle pull scope for the 2026 turnaround',
    'From the turnaround planner. The scope for E-2301 is: pull the bundle, retube rows 1 to 4, machine the floating head gasket face and fit a new gasket. The bundle weighs 31 tonnes. The work needs 9 days and a large crane on the east side.',
  );
  add(
    'minutes-13',
    'note-item',
    'Minutes: Unit 2300 turnaround planning meeting no. 13',
    'Decision: hire the 250 tonne crawler crane for the E-2301 bundle pull, for 9 days. Decision: the scaffold for the reactor structure starts 2 weeks before the outage. Open point: the route of the crane over the cable trench needs a civil check.',
  );
  add(
    'minutes-14',
    'note-item',
    'Minutes: Unit 2300 turnaround planning meeting no. 14',
    'Decision: the catalyst order is placed before 30 September. Decision: the amine absorber internals are inspected by camera and not by entry. Open point: the nitrogen supply for the catalyst change is not confirmed.',
  );
  for (const [key, title, body] of FILLER_NOTES) add(key, 'note-item', title, body);

  // Rows.
  add(
    'equip-100',
    'table-item',
    'Unit 100 Equipment List',
    'The master list of the equipment in Unit 100 Crude Distillation: pumps, exchangers, vessels, the heater and relief valves.',
    {
      grid: {
        name: 'Equipment',
        columns: [
          'Tag',
          'Description',
          'Type',
          'Design pressure barg',
          'Design temperature deg C',
          'Seal arrangement',
          'Sour service',
          'Datasheet',
          'Next inspection',
        ],
        rows: [
          ...PUMPS.map((p) => [
            p.tag,
            `Pump, ${p.service}`,
            'pump',
            p.designPressure,
            p.designTemp,
            p.seal,
            p.sour ? 'yes' : 'no',
            p.datasheet,
            '',
          ]),
          ...UNIT_100_STATIC.map((e) => [
            e.tag,
            e.description,
            e.type,
            e.designPressure,
            e.designTemp,
            '',
            e.sour ? 'yes' : 'no',
            '',
            e.nextInspection,
          ]),
        ],
      },
    },
  );
  add(
    'dwg-100',
    'table-item',
    'Unit 100 Drawing Register',
    'The register of the Unit 100 drawings with the current revision of each.',
    {
      grid: {
        name: 'Drawings',
        columns: ['Number', 'Title', 'Revision', 'Status'],
        rows: DRAWINGS.map((d) => [d.number, d.title, d.rev, d.status]),
      },
    },
  );
  add(
    'll-2300',
    'file-database',
    'LL-2300 Unit 2300 Line List.accdb',
    'LL-2300, the Unit 2300 line list. An Access database with one table, Lines.',
    {
      grid: {
        name: 'Lines',
        columns: [
          'Line number',
          'Size inch',
          'From',
          'To',
          'Pipe spec',
          'Design pressure barg',
          'Heat traced',
        ],
        rows: LINES.map((l) => [
          l.line,
          l.size,
          l.from,
          l.to,
          l.spec,
          l.designPressure,
          l.heatTraced ? 'yes' : 'no',
        ]),
      },
    },
  );

  // The contracts workspace: a plant member may not read these.
  const contracts = { workspace: 'contracts' as const };
  add(
    'ct-0042',
    'page-item',
    'CT-0042 Pump Overhaul Services Contract',
    '# CT-0042 Pump Overhaul Services Contract\n\n## Rates\nDay rate for a mechanical fitter: 6,850 rand. Day rate for a machinist: 7,400 rand. Call-out fee: 3,200 rand.\n\n## Term\nThe contract ends on 31 December 2026. Either party may end it with 90 days of notice.',
    contracts,
  );
  add(
    'ct-0051',
    'page-item',
    'CT-0051 Catalyst Supply Agreement Unit 2300',
    '# CT-0051 Catalyst Supply Agreement Unit 2300\n\n## Price\nThe price of the hydrotreating catalyst is 412 rand for each kilogram, for 86 tonnes.\n\n## Delivery\nDelivery is 12 weeks after the order. The supplier takes back the spent catalyst.',
    contracts,
  );
  add(
    'mail-ct-0042-renewal',
    'note-item',
    'Mail: CT-0042 renewal position',
    'For the renewal of the pump overhaul contract we accept an increase of up to 6 percent on the fitter day rate. We ask for a fixed call-out fee for 2 years. Do not share this position with the contractor.',
    contracts,
  );
  return docs;
}
