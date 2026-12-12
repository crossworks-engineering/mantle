/**
 * The ocr-rescan cost estimate (lib/maintenance/ocr-rescan.ts). Pure: the
 * dry run's number is what an operator approves spend on, so its arithmetic
 * and its "unknown" cases are pinned here. The read is the Scan reader's,
 * every page, with no page cap; vision only for a page mostly a figure.
 */
import { describe, expect, it } from 'vitest';
import {
  estimateOcrCost,
  SCAN_READER_PAGE_TOKENS,
  SCAN_READER_PAGE_TOKENS_MAX,
  type ModelPrice,
} from './ocr-rescan';

const tokens = { in: 1000, out: 500, source: 'test' };
const dear: ModelPrice = { inPerM: 2, outPerM: 12, source: 'live catalog' };
/** The Scan reader's model: $0.10 in and $0.50 out per million tokens. */
const scanPrice: ModelPrice = { inPerM: 0.1, outPerM: 0.5, source: 'live catalog' };
/** One page of the read at that price: 3,000 in and 1,300 out. */
const PAGE_USD = (3000 * 0.1 + 1300 * 0.5) / 1e6;
/** The most one page bills: 6,000 in and the answer cap, 8,000, out. */
const PAGE_USD_MAX = (6000 * 0.1 + 8000 * 0.5) / 1e6;

describe('estimateOcrCost', () => {
  it('expects one Scan reader call a page, every page, with no cap', () => {
    const e = estimateOcrCost({
      pagesPerDoc: [1, 3, 400],
      tokens,
      scanReader: true,
      scanPrice,
      visionPrice: dear,
    });
    expect(SCAN_READER_PAGE_TOKENS).toEqual({ in: 3000, out: 1300 });
    expect(SCAN_READER_PAGE_TOKENS_MAX).toEqual({ in: 6000, out: 8000 });
    expect(e.scan?.calls).toBe(404);
    expect(e.scan?.usd).toBeCloseTo(404 * PAGE_USD);
    expect(e.expectedUsd).toBeCloseTo(404 * PAGE_USD);
    // About $0.95 per 1,000 pages with the shipped model.
    expect(PAGE_USD * 1000).toBeCloseTo(0.95);
    // Worst: every answer at its cap and every page a figure, one vision
    // call more a page: 404 x (0.0046 + (1000 x 2 + 500 x 12) / 1e6).
    expect(e.worstUsd).toBeCloseTo(404 * (PAGE_USD_MAX + 0.008));
  });

  it('says nothing is read with no Scan reader', () => {
    const e = estimateOcrCost({
      pagesPerDoc: [2],
      tokens,
      scanReader: false,
      scanPrice,
      visionPrice: dear,
    });
    expect(e).toEqual({ scan: null, expectedUsd: null, worstUsd: null });
  });

  it('says the worst case is unknown, never zero, when vision has no price', () => {
    const e = estimateOcrCost({
      pagesPerDoc: [2],
      tokens,
      scanReader: true,
      scanPrice,
      visionPrice: null,
    });
    expect(e.expectedUsd).toBeCloseTo(2 * PAGE_USD);
    expect(e.worstUsd).toBeNull();
  });

  it("says the price is unknown, never zero, when the Scan reader's model has no price", () => {
    const e = estimateOcrCost({
      pagesPerDoc: [2, 3],
      tokens,
      scanReader: true,
      scanPrice: null,
      visionPrice: dear,
    });
    expect(e.scan).toEqual({ calls: 5, usd: null });
    expect(e.expectedUsd).toBeNull();
    expect(e.worstUsd).toBeNull();
  });
});
