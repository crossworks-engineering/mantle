import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The bytes one extract reads are shared by its passes and leave with it. */
const h = vi.hoisted(() => ({
  reads: [] as string[],
  passes: async (_nodeId: string): Promise<void> => {},
}));
vi.mock('@mantle/files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mantle/files')>()),
  readFileNodeBytes: async (node: { id: string }) => {
    h.reads.push(node.id);
    return { bytes: Buffer.from('x'), filename: 'a.bin', ext: 'bin', mime: 'text/plain' };
  },
}));
// The gates stand in for all the passes: they read, then refuse or throw.
vi.mock('./gates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./gates')>()),
  admitForExtraction: async (nodeId: string) => {
    await h.passes(nodeId);
    return { proceed: false };
  },
}));

import { extractNode } from '../extractor';
import { loadFileBytes } from './file-bytes';

const load = (id: string) =>
  loadFileBytes({ id, data: { sha256: 'aa' } } as unknown as Parameters<typeof loadFileBytes>[0]);

beforeEach(() => {
  h.reads.length = 0;
});

describe('the file bytes of an extract', () => {
  it('are read once for all its passes, and again by the next extract', async () => {
    h.passes = async (id) => {
      expect(await load(id)).toBe(await load(id));
    };
    await extractNode('n1', 'o');
    expect(h.reads).toEqual(['n1']);
    await extractNode('n1', 'o');
    expect(h.reads).toEqual(['n1', 'n1']);
  });

  it('leave after an extract that failed too, and only its own', async () => {
    await load('other');
    h.passes = async (id) => {
      await load(id);
      throw new Error('a pass failed');
    };
    await expect(extractNode('n2', 'o')).rejects.toThrow('a pass failed');
    await load('n2');
    await load('other');
    expect(h.reads).toEqual(['other', 'n2', 'n2']);
  });
});
