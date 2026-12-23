import { describe, expect, it } from 'vitest';
import { ExtractCeiling } from './extract-lanes';
import { guardRead, READ_HELD, READ_STOPS_MAX, type ReadStopDeps } from './extract-read-stops';

/** The count as the node keeps it, and what the guard did. */
function ledger(start: Record<string, number> = {}) {
  const n = new Map(Object.entries(start));
  const held: string[] = [];
  const deps: ReadStopDeps = {
    stopsOf: async (id) => (id.startsWith('page') ? null : (n.get(id) ?? 0)),
    begins: async (id) => void n.set(id, (n.get(id) ?? 0) + 1),
    ends: async (id) => void n.delete(id),
    hold: async (id) => void held.push(id),
    log: () => {},
  };
  return { n, held, deps };
}

/** The places of one life of the process: a restart has new ones. */
const places = () => ({ under: new ExtractCeiling(2), line: new ExtractCeiling(1) });

describe('guardRead: a file whose read stops the runner goes on hold', () => {
  it('a read that never ends begins READ_STOPS_MAX times and no more, whatever sends it again', async () => {
    const { n, held, deps } = ledger();
    let began = 0;
    // Ten lives of the runner. In each the read begins and the process dies
    // in it: the work never ends, so its count is never taken out.
    for (let life = 0; life < 10; life += 1) {
      const out = guardRead('book', places(), deps, () => {
        began += 1;
        return new Promise<void>(() => {});
      });
      if (life >= READ_STOPS_MAX) expect(await out).toBe(READ_HELD);
      else await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(began).toBe(READ_STOPS_MAX);
    expect(n.get('book')).toBe(READ_STOPS_MAX);
    expect(held).toHaveLength(10 - READ_STOPS_MAX);
  });

  it('a read that ends takes its count out, done or failed', async () => {
    const { n, deps } = ledger({ doc: 1 });
    await expect(guardRead('doc', places(), deps, async () => 'read')).resolves.toBe('read');
    expect(n.has('doc')).toBe(false);
    await expect(
      guardRead('doc', places(), deps, async () => {
        expect(n.get('doc')).toBe(1);
        throw new Error('the provider failed');
      }),
    ).rejects.toThrow('the provider failed');
    expect(n.has('doc')).toBe(false);
  });

  it('a node with no count (no file, no bytes) is read as before, under its ceiling', async () => {
    const { n, held, deps } = ledger();
    await expect(guardRead('page-1', places(), deps, async () => 'read')).resolves.toBe('read');
    expect(n.size).toBe(0);
    expect(held).toEqual([]);
  });

  it('reads cut off before run one at a time, and one that waits is not counted', async () => {
    // Two files were in flight when the runner stopped: one of them did it.
    const { n, deps } = ledger({ culprit: 1, bystander: 1 });
    const p = places();
    const running: string[] = [];
    let endCulprit = () => {};
    const culprit = guardRead('culprit', p, deps, () => {
      running.push('culprit');
      return new Promise<void>((resolve) => (endCulprit = resolve));
    });
    const bystander = guardRead('bystander', p, deps, async () => {
      running.push('bystander');
    });
    // A file never cut off does not wait for them.
    await guardRead('fresh', p, deps, async () => void running.push('fresh'));
    expect(running).toEqual(['culprit', 'fresh']);
    // Were the runner to stop now, only the one that runs has one more.
    expect(n.get('culprit')).toBe(2);
    expect(n.get('bystander')).toBe(1);
    endCulprit();
    await Promise.all([culprit, bystander]);
    expect(running).toEqual(['culprit', 'fresh', 'bystander']);
    expect(n.size).toBe(0);
  });

  it('a count that cannot be taken out fails no read', async () => {
    const { deps } = ledger();
    const said: string[] = [];
    const out = guardRead(
      'doc',
      places(),
      {
        ...deps,
        ends: async () => {
          throw new Error('the database is away');
        },
        log: (msg) => void said.push(msg),
      },
      async () => 'read',
    );
    await expect(out).resolves.toBe('read');
    expect(said).toHaveLength(1);
  });
});
