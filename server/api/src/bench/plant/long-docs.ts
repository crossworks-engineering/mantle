/**
 * The two long documents of the plant set. Each is well over 24,000
 * characters, and each holds one planted answer after character 8,000 and one
 * after character 24,000 (plant.test.ts proves the offsets). The extractor
 * reads the first 8,000 characters of a body, and its step before that cuts at
 * 24,000: an answer past those marks reaches memory only as a passage.
 *
 * All content is invented. Saltbush Refinery does not exist.
 *
 * The bulk is checklists built from fixed lists, as a real procedure's
 * appendix is. Nothing here reads the clock or a random number.
 */

/** A boilerplate block that several procedures carry word for word. Exact
 *  copies of one passage in many documents are the duplicate cases. */
export const GENERAL_PRECAUTIONS = [
  'General precautions for breaking containment.',
  'Before a flange is broken on a hydrocarbon line, the line must be isolated, drained and proven',
  'free of pressure at a bleed point that the operator can see. Wear a face shield over safety',
  'glasses, chemical resistant gauntlets and a flame retardant coverall. Keep a charged fire hose',
  'and a 9 kg dry powder extinguisher within 10 metres of the work. Loosen the bolts that are far',
  'from you first, and stand upwind. If liquid continues to flow after 2 minutes, close the flange',
  'again and tell the shift supervisor. Do not use a steel hammer on a line that held light',
  'hydrocarbon: use a brass hammer. A gas test must show less than 1 percent of the lower explosive',
  'limit before a spark-producing tool is used.',
].join(' ');

const pad2 = (n: number) => String(n).padStart(2, '0');
const pad3 = (n: number) => String(n).padStart(3, '0');

const AREAS = [
  'feed surge area',
  'reactor structure, level 1',
  'reactor structure, level 3',
  'heater deck',
  'compressor house',
  'high pressure separator plinth',
  'stripper base',
  'amine absorber platform',
  'product cooler bank',
  'battery limit manifold',
];
const ROLES = ['field operator', 'panel operator', 'shift supervisor', 'unit engineer'];
const POSITIONS = [
  'closed and locked',
  'open',
  'closed',
  'open and car-sealed',
  'throttled to 30 percent',
];

/** Appendix-style valve list: one line for each valve, all different. */
function valveLineUp(prefix: string, unit: number, from: number, count: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const n = from + i;
    lines.push(
      `${prefix}-${pad3(n)}. Valve HV-${unit}-${pad3(100 + n * 3)}: ${POSITIONS[n % POSITIONS.length]}. ` +
        `Location: ${AREAS[(n * 7) % AREAS.length]}. Checked by the ${ROLES[n % ROLES.length]}. ` +
        `Tag the valve with a start-up label and write the time on sheet ${prefix}-${pad2((n % 6) + 1)}.`,
    );
  }
  return lines;
}

const INSTRUMENT_KINDS: Array<[string, string, string]> = [
  ['FAL', 'low flow', 'm3/h'],
  ['PAH', 'high pressure', 'barg'],
  ['TAH', 'high temperature', 'deg C'],
  ['LAL', 'low level', 'percent'],
  ['LAH', 'high level', 'percent'],
  ['PAL', 'low pressure', 'barg'],
  ['TAL', 'low temperature', 'deg C'],
];
const SERVICES = [
  'crude charge header',
  'desalter outlet',
  'preheat train outlet',
  'heater pass 1',
  'heater pass 2',
  'heater pass 3',
  'heater pass 4',
  'column flash zone',
  'column overhead',
  'reflux drum',
  'kerosene draw',
  'diesel draw',
  'residue rundown',
  'sour water drum',
  'stripping steam header',
];

/** Alarm schedule lines: tag, service, setting, action. All different. */
function alarmSchedule(unit: number, from: number, count: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const n = from + i;
    const [code, what, unitOfMeasure] = INSTRUMENT_KINDS[n % INSTRUMENT_KINDS.length]!;
    const setting = ((n * 37) % 180) + 12;
    lines.push(
      `${code}-${unit}${pad2(n)}: ${what} on the ${SERVICES[(n * 4) % SERVICES.length]}, set at ` +
        `${setting} ${unitOfMeasure}. Action: the ${ROLES[(n + 1) % 2]} confirms the reading at the ` +
        `local gauge and corrects the cause in ${(n % 4) * 5 + 5} minutes, or reduces charge.`,
    );
  }
  return lines;
}

const SAMPLE_POINTS = [
  'desalted crude',
  'desalter brine',
  'overhead naphtha',
  'kerosene rundown',
  'diesel rundown',
  'atmospheric residue',
  'sour water',
  'heater fuel gas',
  'column overhead gas',
  'stripped kerosene',
];
const SAMPLE_TESTS = [
  'salt content',
  'water by distillation',
  'density at 15 deg C',
  'flash point',
  'final boiling point',
  'sulphur',
  'pH',
  'chloride',
  'colour',
  'viscosity at 50 deg C',
];

function sampleSchedule(count: number): string[] {
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    lines.push(
      `Sample point SP-1${pad2(i + 1)} (${SAMPLE_POINTS[i % SAMPLE_POINTS.length]}): test ` +
        `${SAMPLE_TESTS[(i * 3) % SAMPLE_TESTS.length]} every ${[4, 8, 12, 24][i % 4]} hours. ` +
        `Use bottle type ${['A', 'B', 'C'][i % 3]} and send the sample to the laboratory in ` +
        `${(i % 3) * 15 + 30} minutes. Limit: see table ${(i % 5) + 3} of the quality plan.`,
    );
  }
  return lines;
}

/** Planted answers. cases.ts and plant.test.ts read these, so a case's gold
 *  text and the document cannot drift apart. */
export const LONG_NEEDLES = {
  /** SOP-2300-007, after character 8,000. */
  leakTest:
    'Raise the reactor loop to 35 barg with nitrogen and hold for 60 minutes. The test passes when the pressure falls by no more than 0.5 bar in that time.',
  /** SOP-2300-007, after character 24,000. */
  holdPoint7:
    'Hold point HP-7: the shift superintendent must sign before the recycle gas compressor K-2301 is loaded above 60 percent.',
  /** OM-100, after character 8,000. */
  pumpTrip:
    'PALL-1012 trips the running crude charge pump when the suction pressure falls to 1.2 barg for 5 seconds.',
  /** OM-100, after character 24,000. */
  powerFailure:
    'On a total power failure, the first action is to close the heater H-101 fuel gas at hand switch HS-1090, and the second is to open the snuffing steam to the firebox.',
} as const;

export const SOP_2300_007_TITLE = 'SOP-2300-007 Unit 2300 Diesel Hydrotreater Start-up Procedure';

/** A long procedure as a parsed file gives it: plain text, numbered section
 *  lines, no markdown headings. */
export function sop2300007(): string {
  return [
    'SALTBUSH REFINERY. OPERATING PROCEDURE SOP-2300-007, REVISION 6.',
    'UNIT 2300 DIESEL HYDROTREATER. START-UP AFTER A TURNAROUND.',
    '',
    '1. Purpose and scope',
    'This procedure gives the steps to start Unit 2300 after a turnaround in which the reactor R-2301 was opened and the catalyst was changed. It starts when the mechanical completion certificate is signed and ends when the diesel product is on specification and routed to tank. It does not apply to a restart after a short trip: use SOP-2300-009 for that. It does not apply to the amine regeneration section, which belongs to Unit 2400.',
    '',
    '2. References',
    'Process and instrument drawings DWG-2300-PID-0001 to DWG-2300-PID-0019. Catalyst supplier loading report. Line list LL-2300. Heater light-off procedure SOP-2300-011. Leak test record form F-2300-04. The cause and effect chart CE-2300-01. The unit operating manual OM-2300.',
    '',
    '3. Definitions',
    'Cold circulation: start-up oil moves through the reactor loop with the heater off. Dry-out: the period in which water leaves the new catalyst. Sulphiding: the conversion of the catalyst metals from the oxide form to the active sulphide form. Breakthrough: the moment hydrogen sulphide appears in the recycle gas. Start-up oil: straight run diesel with a final boiling point below 360 deg C and no cracked stock in it.',
    '',
    '4. Responsibilities',
    'The unit engineer owns this procedure and attends each hold point. The shift supervisor runs the start-up and signs each section when it is complete. The panel operator makes all controller changes and keeps the start-up log. The field operators line up valves and report readings. The catalyst supplier representative advises during dry-out and sulphiding, and has no authority to operate equipment.',
    '',
    '5. Safety precautions',
    'Hydrogen and hydrogen sulphide are present during this procedure. Each person in the unit carries a personal hydrogen sulphide monitor. Two escape sets are at each level of the reactor structure. The wind sock on the heater stack must be visible from the control room camera.',
    GENERAL_PRECAUTIONS,
    '',
    '6. Pre start-up checks',
    'The checks below are made in order. A check that fails stops the start-up until the unit engineer accepts a correction in writing.',
    ...[
      'All turnaround blinds are removed and the blind list is signed off.',
      'All relief valves are in place, with their inlet and outlet block valves open and car-sealed.',
      'The flare header is in service and the knock-out drum level is below 20 percent.',
      'Instrument air is at 6.5 barg or more at the unit battery limit.',
      'The emergency depressuring valve is stroke tested from the control room.',
      'The heater H-2301 firebox is inspected and the inspection doors are closed.',
      'The recycle gas compressor K-2301 lube oil system has run for 4 hours.',
      'The fire water ring main is at 10 barg and the monitors at the reactor are tested.',
      'The gas detectors in the compressor house are tested with test gas.',
      'The control system start-up overrides are listed and each has an owner.',
      'The reactor bed thermocouples all read within 3 deg C of each other.',
      'The high pressure separator level instruments agree within 5 percent.',
      'Wash water pumps are ready and the wash water tank is above 60 percent.',
      'The laboratory is told the expected time of the first samples.',
    ].map((t, i) => `6.${i + 1} ${t}`),
    '',
    '7. Utilities line-up',
    'Put cooling water through the product coolers and the compressor oil coolers. Open the steam supply to the stripper reboiler up to the control valve. Drain condensate at each low point until the steam is dry. Start the instrument air dryer on its automatic cycle. Commission the nitrogen header to the unit and prove its oxygen content is below 0.5 percent.',
    ...valveLineUp('U', 2300, 1, 34),
    '',
    '8. Nitrogen purge and leak test',
    'Purge the reactor loop with nitrogen until the oxygen at the high pressure separator vent is below 0.5 percent on two readings 15 minutes apart.',
    LONG_NEEDLES.leakTest,
    'Soap test every flange that was opened in the turnaround. A flange that leaks is tightened once. If it leaks again, depressure the loop and change the gasket. Write each tested flange on form F-2300-04.',
    '',
    '9. Cold circulation',
    'Fill the feed surge drum with start-up oil to 60 percent. Start a feed pump on minimum flow. Send oil through the feed and effluent exchanger E-2301, the heater and the reactor to the high pressure separator, and return it to the feed surge drum. Raise the circulation to 60 percent of the design charge. Circulate for 2 hours and drain water from each low point.',
    ...valveLineUp('C', 2300, 35, 30),
    '',
    '10. Heater light-off',
    'Light the heater H-2301 by SOP-2300-011. Start with two pilots and one main burner on each side. Keep the firebox draught at minus 2.5 millimetres of water. Do not raise the heater outlet temperature by more than 25 deg C in one hour.',
    '',
    '11. Reactor heat-up and dry-out',
    'Raise the reactor inlet temperature at 25 deg C in one hour to 150 deg C. Hold at 150 deg C for 4 hours, or until the water drained at the high pressure separator boot is less than 5 litres in one hour. During the hold the recycle gas compressor runs at 40 percent load. Record the water drained each hour.',
    ...valveLineUp('D', 2300, 65, 28),
    '',
    '12. Catalyst sulphiding',
    'Start the injection of the sulphiding agent at the feed pump suction when the reactor inlet is at 180 deg C. Raise the inlet temperature to 230 deg C and hold there until breakthrough: hydrogen sulphide above 3,000 parts per million in the recycle gas. Then raise the inlet at 15 deg C in one hour to 315 deg C and hold for 6 hours. Do not let a bed temperature rise more than 20 deg C above the inlet. Drain the sour water at the boot each 30 minutes during this section.',
    ...valveLineUp('S', 2300, 93, 30),
    '',
    '13. Introduction of feed',
    'Reduce the reactor inlet to 290 deg C. Replace the start-up oil with straight run feed in steps of 25 percent each 2 hours. Do not process cracked stock in the first 72 hours. Start the wash water injection at 4 percent of the feed rate.',
    '',
    'Appendix A. Final valve line-up before feed',
    ...valveLineUp('A', 2300, 123, 46),
    '',
    'Appendix B. Hold points',
    'A hold point stops the start-up until the named person signs the start-up log.',
    'Hold point HP-1: the unit engineer signs the blind list before the nitrogen purge.',
    'Hold point HP-2: the shift supervisor signs the leak test record before oil enters the loop.',
    'Hold point HP-3: the unit engineer signs before the first heater burner is lit.',
    'Hold point HP-4: the catalyst supplier representative agrees in writing that the dry-out is complete.',
    'Hold point HP-5: the shift supervisor signs before the sulphiding agent pump is started.',
    'Hold point HP-6: the laboratory confirms breakthrough by a second sample.',
    LONG_NEEDLES.holdPoint7,
    'Hold point HP-8: the unit engineer signs before cracked stock is processed.',
    '',
    'Appendix C. Records',
    'Keep the start-up log, the leak test record, the dry-out water record and the sulphiding record for 5 years. Send a copy of the sulphiding record to the catalyst supplier in 14 days.',
  ].join('\n');
}

export const OM_100_TITLE = 'OM-100 Unit 100 Crude Distillation Operating Manual';

/** A long manual as a page: markdown headings, so its passages carry a
 *  heading path. */
export function om100(): string {
  return [
    '# OM-100 Unit 100 Crude Distillation Operating Manual',
    '',
    'Saltbush Refinery. Revision 11. This manual describes Unit 100 and how it is operated in normal service.',
    '',
    '## 1. Unit description',
    'Unit 100 distils 9,500 cubic metres of crude oil each day into naphtha, kerosene, diesel and atmospheric residue. The crude comes from tank farm A through the crude charge pumps. It is heated in the preheat train, washed in the desalter V-101, heated again and then fired in the heater H-101. The hot crude enters the flash zone of the atmospheric column C-101.',
    '',
    '## 2. Feed and products',
    'The design feed is the Karee blend, a waxy medium crude with a density of 862 kilograms in a cubic metre. Naphtha goes to Unit 1100. Kerosene goes to the coalescer V-105 and then to tank. Diesel goes to Unit 2300. Atmospheric residue goes to the fuel oil pool or to the vacuum unit.',
    '',
    '## 3. Crude charge system',
    'Two crude charge pumps, P-101A and P-101B, take suction from the tank farm header. One pump runs and the other is on warm standby. The original single pump, P-101, was taken out of service in 2019 and its plinth is empty. Change the running pump by SOP-100-014. Each pump has a minimum flow line back to the suction header.',
    '',
    '## 4. Desalter',
    'The desalter V-101 removes salt and water from the crude. Wash water from the pumps P-102A and P-102B is injected ahead of the mix valve at 5 percent of the crude rate. The mix valve pressure drop is 0.8 bar. The desalter runs at 135 deg C and 11 barg. The brine leaves under interface level control.',
    '',
    '## 5. Preheat train',
    'The cold preheat train has four exchangers, E-101 to E-104, before the desalter. The hot train has five exchangers, E-105 to E-109, after it. The crude leaves the hot train at 265 deg C. A fouled train shows as a lower heater inlet temperature and a higher fuel gas flow.',
    '',
    '## 6. Heater',
    'The heater H-101 has four passes. Each pass has a flow controller. The outlet temperature is 358 deg C in normal service. The heater has 16 burners that fire fuel gas. The stack oxygen is kept at 3 percent.',
    '',
    '## 7. Operating limits',
    'The alarm settings below are the limits of normal operation. A setting is changed only through a management of change record.',
    ...alarmSchedule(10, 13, 44),
    '',
    '## 8. Trip schedule',
    'A trip acts with no operator action. Do not override a trip in normal operation.',
    LONG_NEEDLES.pumpTrip,
    'The standby pump starts on the same signal if its selector is in automatic. A second trip in 10 minutes locks both pumps out until the shift supervisor resets the lock at the local panel.',
    'TAHH-1040 closes the fuel gas to the heater when a pass outlet reaches 385 deg C. FALL-1031 to FALL-1034 close the fuel gas when a pass flow falls below 30 percent of its design flow for 10 seconds. LAHH-1061 closes the feed valve to the desalter when the interface level reaches 85 percent.',
    '',
    '## 9. Column and side strippers',
    'The column C-101 has 42 trays. Kerosene is drawn at tray 28 and diesel at tray 18. Each draw has a side stripper with stripping steam. The column top pressure is 1.1 barg. The top temperature is 118 deg C and is controlled by the reflux flow.',
    ...alarmSchedule(11, 1, 40),
    '',
    '## 10. Sampling',
    'The samples below are taken in normal operation. An off-specification result is told to the shift supervisor at once.',
    ...sampleSchedule(46),
    '',
    '## 11. Overhead system',
    'The column overhead is condensed in E-110 and collected in the accumulator V-102. Sour water leaves the boot to the flash drum V-103. A corrosion inhibitor and a neutraliser are injected into the overhead line. Keep the boot water pH between 5.5 and 6.5.',
    ...alarmSchedule(12, 5, 36),
    '',
    '## 12. Winter operation',
    'The Karee blend has a wax appearance temperature of 31 deg C. When the ambient temperature is below 5 deg C, keep the electric tracing on the crude suction strainers switched on, and check each strainer pressure drop each 2 hours. A strainer pressure drop above 0.4 bar is cleaned on that shift.',
    '',
    '## 13. Emergency procedures',
    LONG_NEEDLES.powerFailure,
    'Then close the crude charge pump discharge valves by hand, because the pumps can turn backwards. Tell the tank farm to close the crude header valve. When power is back, do not restart a pump until the heater passes have been steamed out for 20 minutes.',
    'On a loss of instrument air, the heater fuel gas valve closes and the pass flow valves open. On a loss of cooling water, reduce charge to 50 percent and watch the column top pressure.',
    '',
    '## 14. Shutdown',
    'A normal shutdown reduces charge to 60 percent, then cuts the heater outlet temperature at 30 deg C in one hour. Pump the column down through the residue rundown. Steam out the heater passes to the column when the outlet is below 200 deg C.',
  ].join('\n');
}
