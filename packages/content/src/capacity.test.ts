import { describe, expect, it } from 'vitest';
import { CAPACITY_POLICY, capacityZone, computeCapacity, retrievalFromRunNote } from './capacity';

describe('capacityZone', () => {
  const limits = { watch: 10, split: 20 };
  it('is green below watch', () => {
    expect(capacityZone(0, limits)).toBe('green');
    expect(capacityZone(9, limits)).toBe('green');
  });
  it('is watch from the watch threshold (inclusive)', () => {
    expect(capacityZone(10, limits)).toBe('watch');
    expect(capacityZone(19, limits)).toBe('watch');
  });
  it('is split from the split threshold (inclusive) and beyond', () => {
    expect(capacityZone(20, limits)).toBe('split');
    expect(capacityZone(1000, limits)).toBe('split');
  });
});

describe('computeCapacity', () => {
  it('reports both axes against the published policy', () => {
    const c = computeCapacity(3_000, 37_500);
    expect(c.docs).toMatchObject({ count: 3_000, ...CAPACITY_POLICY.docs, zone: 'green' });
    expect(c.chunkVectors).toMatchObject({
      count: 37_500,
      ...CAPACITY_POLICY.chunkVectors,
      zone: 'green',
    });
    expect(c.zone).toBe('green');
    expect(c.pctOfSplit).toBe(15); // docs 3% vs chunks 15%, worst = 15
  });

  it('headline zone is the WORST axis (chunk-heavy corpora hit vectors first)', () => {
    const c = computeCapacity(4_000, 150_000); // docs green, chunks watch
    expect(c.docs.zone).toBe('green');
    expect(c.chunkVectors.zone).toBe('watch');
    expect(c.zone).toBe('watch');
    expect(c.pctOfSplit).toBe(60);
  });

  it('worst axis drives pctOfSplit even when zones agree', () => {
    const c = computeCapacity(5_000, 75_000); // 5% vs 30%
    expect(c.pctOfSplit).toBe(30);
    expect(computeCapacity(35_000, 75_000).pctOfSplit).toBe(35); // 35% vs 30%
  });

  it('the document axis: watch from 40 000, split from 100 000 (measured 2026-12-14)', () => {
    expect(CAPACITY_POLICY.docs).toEqual({ watch: 40_000, split: 100_000 });
    // The two sizes that had split advice under the old 10k / 20k line.
    expect(computeCapacity(24_900, 0).zone).toBe('green');
    expect(computeCapacity(32_741, 0).zone).toBe('green');
    expect(computeCapacity(39_999, 0).docs.zone).toBe('green');
    expect(computeCapacity(40_000, 0).docs.zone).toBe('watch');
    expect(computeCapacity(99_999, 0).docs.zone).toBe('watch');
    expect(computeCapacity(100_000, 0).docs.zone).toBe('split');
  });

  it('split zone and >100% when the split point is passed', () => {
    const c = computeCapacity(125_000, 25_000);
    expect(c.docs.zone).toBe('split');
    expect(c.zone).toBe('split');
    expect(c.pctOfSplit).toBe(125);
  });

  it('zero corpus is green at 0%', () => {
    const c = computeCapacity(0, 0);
    expect(c.zone).toBe('green');
    expect(c.pctOfSplit).toBe(0);
  });
});

describe('retrievalFromRunNote', () => {
  const at = new Date('2026-10-03T12:00:00Z');
  it('reads the passage (chunks) arm of a recall_eval run note', () => {
    const content = JSON.stringify({
      casesUsed: 12,
      search: { recallAt10: 0.9, mrr: 0.8 },
      chunks: { recallAt10: 0.75, mrr: 0.5 },
    });
    expect(retrievalFromRunNote(content, at)).toEqual({
      at: '2026-10-03T12:00:00.000Z',
      cases: 12,
      recallAt10: 0.75,
      mrr: 0.5,
    });
  });
  it('is null for missing, hand-edited or foreign content', () => {
    expect(retrievalFromRunNote(undefined, at)).toBeNull();
    expect(retrievalFromRunNote('not json', at)).toBeNull();
    expect(retrievalFromRunNote(JSON.stringify({ chunks: {} }), at)).toBeNull();
  });
});
