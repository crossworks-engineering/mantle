/**
 * The parser copies (./parser-client.ts, PARSER_EXTRA_COPIES): a box with
 * extra copies has the PARSER_URL host stand for every copy, and this
 * process sends each attempt to the copy with the fewest of its own
 * exchanges. What is pinned:
 *  - no extra copies (the default): no lookup, the URL as it is, the cap
 *    PARSER_CLIENT_CONCURRENCY (exactly as before copies);
 *  - three copies: three jobs at once go one to each copy, a fourth waits
 *    for this process's cap (at least one per copy) and then goes to the
 *    copy that came free;
 *  - one address, a failed lookup, an address or an https URL: the URL as
 *    it is.
 * The lookup and the fetch are stand-ins: no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup, default: { lookup } }));

import { parserCopies, parserText } from './parser-client';

/** Each request the stand-in fetch took: its URL, and how to answer it. */
type Sent = { url: string; answer: () => void };
let sent: Sent[] = [];
const realFetch = globalThis.fetch;

function answerOk(): Response {
  const body = JSON.stringify({ text: 'ok', images: [], candidates: 0, rejected: 0 });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
  });
}

beforeEach(() => {
  sent = [];
  lookup.mockReset();
  globalThis.fetch = ((url: string | URL, init?: RequestInit) =>
    new Promise<Response>((resolve) => {
      // Read the body, as a parser would, so nothing is left streaming.
      void new Response(init?.body ?? null).arrayBuffer();
      sent.push({ url: String(url), answer: () => resolve(answerOk()) });
    })) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
});

let seq = 0;
function doc(): Buffer {
  seq += 1;
  return Buffer.from(`copies test document ${seq}`);
}

/** Wait until the stand-in fetch has taken `n` requests. */
async function sentCount(n: number): Promise<void> {
  for (let i = 0; i < 200 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 5));
  expect(sent.length).toBe(n);
}

describe('the parser copies', () => {
  it('without extra copies: no lookup, the URL as it is, the cap as before', async () => {
    vi.stubEnv('PARSER_URL', 'http://parser-default.test:8095/');
    vi.stubEnv('PARSER_EXTRA_COPIES', '');
    vi.stubEnv('PARSER_CLIENT_CONCURRENCY', '2');
    expect(parserCopies()).toBe(1);
    const jobs = [parserText(doc(), 'docx'), parserText(doc(), 'docx'), parserText(doc(), 'docx')];
    await sentCount(2);
    await new Promise((r) => setTimeout(r, 50));
    // The third waits for this process's cap of 2.
    expect(sent).toHaveLength(2);
    expect(sent.map((s) => s.url)).toEqual([
      'http://parser-default.test:8095/text',
      'http://parser-default.test:8095/text',
    ]);
    sent[0]!.answer();
    await sentCount(3);
    expect(sent[2]!.url).toBe('http://parser-default.test:8095/text');
    sent[1]!.answer();
    sent[2]!.answer();
    expect(await Promise.all(jobs)).toEqual(['ok', 'ok', 'ok']);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('three copies: one job to each, a fourth waits and goes to the copy that came free', async () => {
    vi.stubEnv('PARSER_URL', 'http://parser-three.test:8095');
    vi.stubEnv('PARSER_EXTRA_COPIES', '2');
    vi.stubEnv('PARSER_CLIENT_CONCURRENCY', '2');
    lookup.mockResolvedValue([
      { address: '10.9.0.3', family: 4 },
      { address: '10.9.0.1', family: 4 },
      { address: '10.9.0.2', family: 4 },
    ]);
    expect(parserCopies()).toBe(3);
    const jobs = [0, 1, 2, 3].map(() => parserText(doc(), 'docx'));
    await sentCount(3);
    await new Promise((r) => setTimeout(r, 50));
    // The cap is at least the copies (3), not PARSER_CLIENT_CONCURRENCY (2).
    expect(sent).toHaveLength(3);
    expect(sent.map((s) => s.url).sort()).toEqual([
      'http://10.9.0.1:8095/text',
      'http://10.9.0.2:8095/text',
      'http://10.9.0.3:8095/text',
    ]);
    expect(lookup).toHaveBeenCalledWith('parser-three.test', { all: true, family: 4 });
    const freed = sent[1]!;
    freed.answer();
    await sentCount(4);
    expect(sent[3]!.url).toBe(freed.url);
    for (const s of [sent[0]!, sent[2]!, sent[3]!]) s.answer();
    expect(await Promise.all(jobs)).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  it('one address, a failed lookup, an address or https: the URL as it is', async () => {
    vi.stubEnv('PARSER_EXTRA_COPIES', '2');
    vi.stubEnv('PARSER_URL', 'http://parser-one.test:8095');
    lookup.mockResolvedValue([{ address: '10.9.1.1', family: 4 }]);
    const one = parserText(doc(), 'docx');
    await sentCount(1);
    expect(sent[0]!.url).toBe('http://parser-one.test:8095/text');
    sent[0]!.answer();
    expect(await one).toBe('ok');

    vi.stubEnv('PARSER_URL', 'http://parser-none.test:8095');
    lookup.mockRejectedValue(Object.assign(new Error('no such host'), { code: 'ENOTFOUND' }));
    const none = parserText(doc(), 'docx');
    await sentCount(2);
    expect(sent[1]!.url).toBe('http://parser-none.test:8095/text');
    sent[1]!.answer();
    expect(await none).toBe('ok');

    // An address as the host (the dev parser on 127.0.0.1): no lookup.
    lookup.mockClear();
    vi.stubEnv('PARSER_URL', 'http://127.0.0.1:8095');
    const local = parserText(doc(), 'docx');
    await sentCount(3);
    expect(sent[2]!.url).toBe('http://127.0.0.1:8095/text');
    sent[2]!.answer();
    expect(await local).toBe('ok');

    // An https URL keeps its name (TLS checks it): no lookup.
    vi.stubEnv('PARSER_URL', 'https://parser-tls.test:8095');
    const tls = parserText(doc(), 'docx');
    await sentCount(4);
    expect(sent[3]!.url).toBe('https://parser-tls.test:8095/text');
    sent[3]!.answer();
    expect(await tls).toBe('ok');
    expect(lookup).not.toHaveBeenCalled();
  });
});
