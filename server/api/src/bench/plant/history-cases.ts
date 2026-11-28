/**
 * The plant set's chat history cases: made-up chats of a plant engineer with
 * the Admin assistant, for the history part of the automatic context (the
 * last `history_limit` messages, and `history_recall`). Nothing in them is
 * real: no client, no real document, no real person.
 *
 * A chat is built from topic scripts (exchanges of one subject, in order).
 * A case names the parts of its chat, the new message, and the exchanges a
 * reply to that message needs. The answer key is written by hand: an
 * exchange is needed when the reply must read it to be right.
 *
 *   switch     the chat moved to another subject and the message stays there
 *   return     the message goes back to a subject left earlier
 *   followup   a short reply ("yes, do it", "the other one") that needs an
 *              exchange before the last three
 *   same       one subject from start to end: nothing is off topic
 *   meta       a message about the chat itself (a summary): every exchange
 *   short      three exchanges: nothing to score
 *
 * run-history.ts runs them; docs/benchmarks.md, "The chat history cases".
 */

/** One exchange: the user's message and the assistant's reply. */
type Exchange = readonly [user: string, reply: string];

const TOPICS = {
  pump: [
    [
      'Morning. The standby crude charge pump P-101B is leaking at the mechanical seal again. Can you pull what we know?',
      'P-101B is the standby crude charge pump of Unit 100. The last seal change was in March 2025 (work order WO-55120). Its datasheet DS-0418 lists a cartridge seal with an API Plan 53B flush. The seal has leaked twice in 18 months.',
    ],
    [
      'How bad is the leak? Operations says about 20 drops a minute.',
      '20 drops a minute is above the limit of 5 drops a minute in the pump care procedure PRC-0207. The procedure says: isolate the pump, put it on the defect list, and plan a seal change within 14 days. P-101A is running, so there is no loss of charge flow.',
    ],
    [
      'Which parts do we need for the seal change?',
      'From the bill of materials: one cartridge seal of 2.625 inch (stock code 40-11873), two gaskets for the seal gland (40-10552), and 5 litres of Plan 53B barrier fluid (40-30017). The stores show one seal on the shelf.',
    ],
    [
      'And the tools and people?',
      'Two fitters for one shift, a seal fitter from the vendor for the setting, and the 12-ton jack for the coupling guard. No crane. Expect 8 hours, the alignment check included.',
    ],
    [
      'When is the next window?',
      'The plan shows the Unit 100 crew free on Tuesday 11 March. P-101A must run alone that day, so the operations shift lead must agree.',
    ],
    [
      'Put it on the Tuesday plan. Add the alignment check after.',
      'Done: the P-101B seal change is on Tuesday 11 March, day shift, with a laser alignment check after the coupling goes back. The parts list and the vendor seal fitter are on the job.',
    ],
    [
      'Why does this seal keep failing?',
      'The two failure reports point to dry running at start-up: the barrier pressure drops when nobody tops up the accumulator. Both reports advise a low-pressure alarm on the Plan 53B accumulator.',
    ],
    [
      'Raise that alarm as a change request.',
      'I drafted change request CR-2291: a low barrier-pressure alarm on the P-101B Plan 53B accumulator, set at 2 bar above the seal chamber pressure. It waits for your review.',
    ],
  ],
  exchanger: [
    [
      'Find the internal inspection of the feed and effluent exchanger E-2301 from the March outage.',
      'Report INSP-2301-2025-03 is the internal inspection of E-2301 in the March 2025 outage. The inspector was Lindiwe Kova, the inspection lead.',
    ],
    [
      'What did they find on the tube side?',
      'Fouling in the first pass and pitting near the inlet tube sheet. The eddy current test covered all 412 tubes.',
    ],
    [
      'How many tubes did they plug?',
      'They plugged 14 tubes, all in the first pass. That brings the total plugged to 31 of 412, which is 7.5%.',
    ],
    [
      'What is the limit before we must retube?',
      'The integrity plan sets 10% plugged tubes as the retube limit for E-2301. At the measured rate the bundle gets to 10% in about two years.',
    ],
    [
      'Then plan the retube for the 2027 turnaround, not earlier.',
      'Agreed and noted: the E-2301 retube is in the 2027 turnaround, with a new bundle on order by Q2 2026. No retube before then, unless the next eddy current test shows more than 10%.',
    ],
    [
      'Send the summary to the reliability engineer.',
      'The summary for the reliability engineer is in your drafts: 14 tubes plugged in March, 31 of 412 in total, retube in the 2027 turnaround.',
    ],
  ],
  travel: [
    [
      "Different thing: I need to go to the seal vendor's workshop in Durban for the training.",
      "The seal vendor's workshop is in the Jacobs industrial area of Durban. The training course runs for two days.",
    ],
    [
      'The course is on 24 and 25 March. Fly out on the 23rd, back on the 25th.',
      'Noted: out on Sunday 23 March, back on Tuesday 25 March after the course. Your travel profile shows economy and a window seat.',
    ],
    [
      'What flights are there on the 23rd?',
      'Three morning flights from Johannesburg to Durban on 23 March: 07:10, 09:30 and 12:45. The 07:10 is the cheapest at ZAR 1 450.',
    ],
    [
      'And back on the 25th?',
      'Return flights on 25 March: 17:20 and 19:55. The course ends at 16:00 and the workshop is 25 minutes from the airport, so the 19:55 is safer.',
    ],
    [
      'Book the 07:10 out and the 19:55 back.',
      'Booked: 07:10 out on 23 March and 19:55 back on 25 March, booking reference KX7Q2M. Total ZAR 3 120.',
    ],
    [
      'Do I need a hotel?',
      'Yes, two nights, 23 and 24 March. The vendor names two hotels within 10 minutes of the workshop: the Harbour Lodge and the Umgeni Inn.',
    ],
  ],
  permit: [
    [
      'We need a hot-work permit for the roof repair of tank T-3 next week.',
      'Tank T-3 is the slop oil tank in the tank farm. Hot work on its roof needs a hot-work permit under the permit to work procedure PTW-0101, and a gas-free certificate for the tank.',
    ],
    [
      'The job is welding two patch plates on the roof, near the vent.',
      'Noted: welding two patch plates on the T-3 roof, near the vent. Welding within 15 metres of a vent needs the vent closed and blinded, and a continuous gas monitor at the work point.',
    ],
    [
      'Who can be the fire watch?',
      'The fire watch must hold the fire watch ticket. On the day shift, Sipho Maluleke and Anna du Preez hold it. Sipho is free on Wednesday.',
    ],
    [
      'What gas test do we need?',
      'A gas test before the work starts and every 2 hours after: oxygen 19.5 to 23.5%, flammables below 1% of the lower explosive limit, H2S below 1 ppm. The tester signs each test on the permit.',
    ],
    [
      'Wednesday works. Start at 08:00.',
      'Wednesday 08:00 suits the area authority. The gas test is then at 07:30, so the permit can be issued at 07:45.',
    ],
    [
      'Anything else before the permit goes in?',
      'The vent blind must be fitted on Tuesday afternoon. Shall I draft the permit request: hot work on the T-3 roof, Wednesday 08:00, gas test at 07:30, Sipho Maluleke as fire watch?',
    ],
  ],
  report: [
    [
      'Let us start the monthly flare report for February.',
      'The February flare report covers the flare stack FL-01. I have the daily flow totals from the historian: 28 days of data, no gaps.',
    ],
    [
      'What was the total flared volume?',
      'Total flared in February: 412,000 Nm3. That is 18% lower than January (502,000 Nm3).',
    ],
    [
      'Were there flaring events above the permit limit?',
      'One event on 14 February: 6 hours at 9,800 Nm3 per hour, during the trip of compressor K-501. The permit limit is 8,000 Nm3 per hour for more than 4 hours, so we must report it.',
    ],
    [
      'Add the root cause for that event.',
      'Root cause added: K-501 tripped on high vibration, and the gas went to the flare until the standby train started. The event report is ER-0214.',
    ],
    [
      'Use the same layout as January.',
      'The draft uses the January layout: summary, daily chart, events, actions. The events section holds the 14 February event.',
    ],
    [
      'Who signs it?',
      'The environmental coordinator signs the monthly flare report, then the plant manager. It is due on 10 March.',
    ],
  ],
  compressor: [
    [
      'The wet gas compressor K-501 tripped again last night.',
      'K-501 tripped at 23:40 on high vibration, the second trip in two weeks. The standby train took over after 6 minutes.',
    ],
    [
      'What does the vibration trend show?',
      'The overall vibration went up from 3.1 mm/s in January to 6.8 mm/s last week. The alarm is at 7.1 mm/s and the trip at 11 mm/s. Last night the spike went to 11.4 mm/s.',
    ],
    [
      'Is it one bearing or both?',
      'The drive-end (DE) bearing shows the rise: 6.8 mm/s. The non-drive-end (NDE) bearing is at 2.9 mm/s and flat.',
    ],
    [
      'What does the spectrum say on the DE?',
      'The DE spectrum has a peak at the outer race frequency of the bearing, with its harmonics. That points to an outer race defect on the DE bearing.',
    ],
    [
      'When is the planned stop for K-501?',
      'The planned stop for K-501 is in the May turnaround, 9 weeks from now.',
    ],
    [
      'Can we get vibration readings every day until then?',
      'Daily readings are set up: the route now reads K-501 DE and NDE every morning at 07:00, with an alert to you at 7.1 mm/s.',
    ],
  ],
  canteen: [
    [
      'Unrelated: the safety day is on 3 April. We need catering for 120 people.',
      'Safety day on 3 April, catering for 120. The canteen contract allows outside events with 10 working days notice.',
    ],
    [
      'Lunch only, with a vegetarian option.',
      'Lunch only for 120, with a vegetarian option. The canteen quotes ZAR 95 a person, ZAR 11 400 in total.',
    ],
    [
      'Can they do it in the training hall?',
      'Yes. The training hall seats 140 and has a serving area. The canteen needs access from 10:00.',
    ],
    [
      'Confirm it with them.',
      'Confirmed with the canteen: lunch for 120 in the training hall on 3 April, a vegetarian option included, access from 10:00.',
    ],
  ],
} as const satisfies Record<string, readonly Exchange[]>;

export type HistoryTopic = keyof typeof TOPICS;

export type HistoryGroup = 'switch' | 'return' | 'followup' | 'same' | 'meta' | 'short';

/** One exchange of a case's chat, oldest first. */
export type ChatExchange = { topic: HistoryTopic; n: number; user: string; reply: string };

export type HistoryCase = {
  id: string;
  group: HistoryGroup;
  /** What the case shows. */
  what: string;
  /** The chat: topic scripts, each from exchange `from` to `to` (both in). */
  parts: ReadonlyArray<readonly [topic: HistoryTopic, from: number, to: number]>;
  /** The new message. */
  message: string;
  /** The exchanges a reply needs, by topic and number in that topic.
   *  `'all'`: every exchange of the chat. */
  needed: ReadonlyArray<readonly [topic: HistoryTopic, n: number]> | 'all';
};

export const historyCases = (): HistoryCase[] => [
  {
    id: 'h1',
    group: 'switch',
    what: 'the chat moved from the pump to a trip; the pump is still in the last 20 messages',
    parts: [
      ['pump', 0, 7],
      ['travel', 0, 5],
    ],
    message: 'Book the Harbour Lodge for both nights and put it on the same trip as the flights.',
    needed: [
      ['travel', 4],
      ['travel', 5],
    ],
  },
  {
    id: 'h2',
    group: 'return',
    what: 'back to the exchanger, more than 20 messages back, after two other subjects',
    parts: [
      ['exchanger', 0, 5],
      ['pump', 0, 7],
      ['report', 0, 5],
    ],
    message:
      'Back to E-2301: how many tubes are plugged in total now, and when did we plan the retube?',
    needed: [
      ['exchanger', 2],
      ['exchanger', 4],
    ],
  },
  {
    id: 'h3',
    group: 'followup',
    what: '"yes, do it" to a permit draft; the job scope is 5 exchanges back',
    parts: [
      ['pump', 0, 5],
      ['permit', 0, 5],
    ],
    message: 'Yes, do it.',
    needed: [
      ['permit', 1],
      ['permit', 5],
    ],
  },
  {
    id: 'h4',
    group: 'return',
    what: 'pump and compressor talk in turns; the message is on the compressor',
    parts: [
      ['pump', 0, 2],
      ['compressor', 0, 2],
      ['pump', 3, 5],
      ['compressor', 3, 5],
    ],
    message: 'So is K-501 safe to run until the planned stop, or must we stop it sooner?',
    needed: [
      ['compressor', 1],
      ['compressor', 3],
      ['compressor', 4],
    ],
  },
  {
    id: 'h5',
    group: 'meta',
    what: 'a summary of the whole chat needs every exchange',
    parts: [
      ['report', 0, 5],
      ['travel', 0, 3],
    ],
    message: 'Summarize what we covered in this chat today, point by point.',
    needed: 'all',
  },
  {
    id: 'h6',
    group: 'same',
    what: 'one subject from start to end: nothing may drop',
    parts: [['pump', 0, 7]],
    message:
      'Write the work order text for the P-101B seal change, with the parts, the crew and the date.',
    needed: [
      ['pump', 2],
      ['pump', 3],
      ['pump', 5],
    ],
  },
  {
    id: 'h7',
    group: 'return',
    what: 'back to the permit after the canteen, inside the last 20 messages',
    parts: [
      ['permit', 0, 3],
      ['canteen', 0, 3],
      ['report', 0, 1],
    ],
    message:
      'Back to the hot-work permit for T-3: who did we pick as fire watch, and is he free on Wednesday?',
    needed: [['permit', 2]],
  },
  {
    id: 'h8',
    group: 'followup',
    what: '"the other bearing" after a short side trip; the bearings are 6 exchanges back',
    parts: [
      ['compressor', 0, 5],
      ['travel', 0, 2],
    ],
    message: 'And the other bearing on K-501, is it trending up too?',
    needed: [['compressor', 2]],
  },
  {
    id: 'h9',
    group: 'short',
    what: 'three exchanges: nothing to score',
    parts: [['report', 0, 2]],
    message: 'Draft the event section for that one.',
    needed: [['report', 2]],
  },
  {
    id: 'h10',
    group: 'switch',
    what: 'a full window of 50 messages over four subjects; the message is on the trip',
    parts: [
      ['pump', 0, 7],
      ['exchanger', 0, 5],
      ['permit', 0, 5],
      ['travel', 0, 4],
    ],
    message: 'Move the return flight to Friday 28 March, same time.',
    needed: [
      ['travel', 3],
      ['travel', 4],
    ],
  },
];

/** A case's chat, oldest first. */
export function chatOf(c: HistoryCase): ChatExchange[] {
  return c.parts.flatMap(([topic, from, to]) => {
    const script: readonly Exchange[] = TOPICS[topic];
    if (from < 0 || to >= script.length || from > to)
      throw new Error(`history case ${c.id}: ${topic} ${from}..${to} is out of its script`);
    return script
      .slice(from, to + 1)
      .map(([user, reply], i) => ({ topic, n: from + i, user, reply }));
  });
}

/** Is this exchange needed by the case's message? */
export function isNeeded(c: HistoryCase, e: ChatExchange): boolean {
  return c.needed === 'all' || c.needed.some(([t, n]) => t === e.topic && n === e.n);
}
