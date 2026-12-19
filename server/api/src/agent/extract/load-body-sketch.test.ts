/**
 * The sketch read of a scanned drawing inside `loadExtractableBody` (M3 audit
 * round 1, finding M3-1). The read is paid for one time for a file and its
 * bytes (a copy of the file is another file), so its text is stored on the
 * node at once: a retry of the extract (the extraction model failed after
 * this point) finds the text there and runs no whole-page read on top. A
 * PDF with a text layer keeps its own text with
 * the scan's text after it; a sketch read that gave no text ends as any
 * blank scan does.
 *
 * The sketch read, the OCR pass, the file bytes and tracing are stubbed; the
 * branching under test is real.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  recordSkippedTrace: vi.fn(),
  // Pass-through: the trace's row is not what is under test, its kind is.
  startTrace: vi.fn(async (_init: unknown, fn: () => Promise<unknown>) => fn()),
  ocrIngestPdfNode: vi.fn(),
  loadFileBytes: vi.fn(),
  tryUnlockPdf: vi.fn(),
  documentWorkerPrefersNative: vi.fn(),
  parseDocumentBytes: vi.fn(),
  sketchIngestPdfNode: vi.fn(),
  sketchPagesLeftOn: vi.fn(async () => false),
  scanWaitsForDesktopOn: vi.fn(async (): Promise<string | null> => null),
  notifyPipelineRun: vi.fn(async () => {}),
}));

vi.mock('@mantle/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/db')>();
  return {
    ...actual,
    db: { ...actual.db, select: vi.fn(), update: vi.fn() },
    notifyPipelineRun: h.notifyPipelineRun,
  };
});
vi.mock('@mantle/tracing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/tracing')>();
  return {
    ...actual,
    recordSkippedTrace: h.recordSkippedTrace,
    startTrace: h.startTrace,
    // Pass-through: the steps' bookkeeping isn't what's under test.
    step: vi.fn(async (_spec: unknown, fn: (handle: unknown) => unknown) =>
      fn({ setMeta: () => {} }),
    ),
  };
});
vi.mock('@mantle/runtime/agent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/runtime/agent')>();
  return { ...actual, documentWorkerPrefersNative: h.documentWorkerPrefersNative };
});
vi.mock('@mantle/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantle/files')>();
  return { ...actual, parseDocumentBytes: h.parseDocumentBytes };
});
vi.mock('./file-bytes', () => ({
  loadFileBytes: h.loadFileBytes,
  tryUnlockPdf: h.tryUnlockPdf,
}));
vi.mock('./images', () => ({
  ocrIngestPdfNode: h.ocrIngestPdfNode,
  nativeReadPdfNode: vi.fn(async () => ({ text: null })),
  composeImageBody: vi.fn(),
  visionIngestImageNode: vi.fn(),
}));

vi.mock('./pdf-sketch', () => ({
  sketchIngestPdfNode: h.sketchIngestPdfNode,
  sketchPagesLeftOn: h.sketchPagesLeftOn,
  scanWaitsForDesktopOn: h.scanWaitsForDesktopOn,
}));

import { loadExtractableBody } from './load-body';

const WORKER = { id: 'w1', slug: 'extractor', params: {}, apiKeyId: null };
const SKETCH = 'U2-E-12A heat exchanger, 4"-P-1001-A1A to FIC-101, made up';

function pdfNode(data: Record<string, unknown> = {}) {
  return {
    id: 'n1',
    ownerId: 'o1',
    type: 'file',
    title: 'scan.pdf',
    tags: [],
    data: { filename: 'scan.pdf', mimeType: 'application/pdf', ...data },
    embedding: null,
    parentId: null,
  } as unknown as Parameters<typeof loadExtractableBody>[0];
}

async function run(data: Record<string, unknown> = {}) {
  return await loadExtractableBody(pdfNode(data), 'o1', WORKER as never, {
    filename: 'scan.pdf',
    mimeType: 'application/pdf',
    ...data,
  });
}

/** What the store step wrote: the `set` calls of `db.update`. */
const sets: unknown[] = [];

beforeEach(async () => {
  vi.clearAllMocks();
  sets.length = 0;
  h.recordSkippedTrace.mockResolvedValue(undefined);
  h.loadFileBytes.mockResolvedValue(null);
  h.tryUnlockPdf.mockResolvedValue(null);
  h.documentWorkerPrefersNative.mockResolvedValue(false);
  h.sketchIngestPdfNode.mockResolvedValue(null);
  h.sketchPagesLeftOn.mockResolvedValue(false);
  h.scanWaitsForDesktopOn.mockResolvedValue(null);
  h.notifyPipelineRun.mockClear();
  const { db } = await import('@mantle/db');
  vi.mocked(db.update).mockReturnValue({
    set: (v: unknown) => {
      sets.push(v);
      return { where: async () => undefined };
    },
  } as never);
});

describe('loadExtractableBody: the sketch read of a scanned drawing', () => {
  it('a scan: the sketch text is the body, stored at once, and no whole-page read runs', async () => {
    h.sketchIngestPdfNode.mockResolvedValue({ text: SKETCH });
    const res = await run();
    expect(res).toEqual({ ok: true, rawBody: SKETCH });
    expect(h.ocrIngestPdfNode).not.toHaveBeenCalled();
    // Stored before the extraction model runs: one write, the text with it.
    expect(sets).toHaveLength(1);
  });

  it('a retry after the extract failed: the stored text is the body, no read runs again', async () => {
    // The first pass stored the text, and the database holds the mark: the
    // sketch read gives null now.
    const res = await run({ text: SKETCH, ocr: true });
    expect(res).toEqual({ ok: true, rawBody: SKETCH });
    expect(h.ocrIngestPdfNode).not.toHaveBeenCalled();
    expect(h.loadFileBytes).not.toHaveBeenCalled();
    expect(sets).toHaveLength(0);
  });

  it('a PDF with a text layer keeps its text, with the scan text after it', async () => {
    h.loadFileBytes.mockResolvedValue({
      bytes: Buffer.from('%PDF-1.7'),
      ext: 'pdf',
      filename: 'scan.pdf',
    });
    h.parseDocumentBytes.mockResolvedValue('Title block text of the sheet, revision B, made up');
    h.sketchIngestPdfNode.mockResolvedValue({ text: SKETCH });
    const res = await run();
    expect(res.ok).toBe(true);
    const body = (res as { rawBody: string }).rawBody;
    expect(body.indexOf('Title block text')).toBe(0);
    expect(body).toContain(SKETCH);
    expect(h.ocrIngestPdfNode).not.toHaveBeenCalled();
    expect(sets).toHaveLength(1);
  });

  it('a sketch read with no text ends as a blank scan: no_text_layer, no whole-page read', async () => {
    h.sketchIngestPdfNode.mockResolvedValue({ text: '' });
    const res = await run();
    expect(res.ok).toBe(false);
    expect(h.ocrIngestPdfNode).not.toHaveBeenCalled();
    const call = h.recordSkippedTrace.mock.calls[0]?.[0] as { disposition?: string } | undefined;
    expect(call?.disposition).toBe('no_text_layer');
    // Terminal, as any blank scan: the node is stamped, not queued again.
    expect(sets).toHaveLength(1);
  });

  it('a read again whose sketch read cannot run now fails the job: no whole-page read in its place', async () => {
    // The database holds a sketch read that left pages; the read again
    // dropped the text, and the sketch read gave null (no vision worker now).
    h.sketchPagesLeftOn.mockResolvedValue(true);
    await expect(run()).rejects.toThrow(/scan read of this drawing could not run now/);
    expect(h.ocrIngestPdfNode).not.toHaveBeenCalled();
    expect(sets).toHaveLength(0);
    // It fails in an `extractor_run` trace on the node: the trace the sweep
    // reads, so the queue's retries are the end and no new job comes by
    // itself (runtime-drain.db.test.ts has the sweep's half).
    expect(h.startTrace).toHaveBeenCalledTimes(1);
    expect(h.startTrace.mock.calls[0]?.[0]).toMatchObject({
      kind: 'extractor_run',
      subjectId: 'n1',
      subjectKind: 'node',
    });
  });

  it('the error says the cause the sketch read gave, or that its database could not be read', async () => {
    h.sketchPagesLeftOn.mockResolvedValue(true);
    // With no cause given: the database could not be read.
    await expect(run()).rejects.toThrow(/could not run now \(its database could not be read\);/);
    // The cause the sketch read gave (a read of the pages poorer than the
    // stored one, as a box showed for a PDF of 238 MB).
    h.sketchIngestPdfNode.mockImplementation(
      async (_node: unknown, _owner: unknown, notNow?: (why: string) => void) => {
        notNow?.('this read of its pages is poorer than the stored one');
        return null;
      },
    );
    const err = await run().then(
      () => null,
      (e: Error) => e,
    );
    expect(err?.message).toMatch(
      /could not run now \(this read of its pages is poorer than the stored one\);/,
    );
    expect(err?.message).not.toMatch(/no vision worker|reader off|parser busy/);
  });

  it('the same with a text layer: no text-layer read in place of the sketch read', async () => {
    h.loadFileBytes.mockResolvedValue({
      bytes: Buffer.from('%PDF-1.7'),
      ext: 'pdf',
      filename: 'scan.pdf',
    });
    h.parseDocumentBytes.mockResolvedValue('Title block text of the sheet, revision B, made up');
    h.sketchPagesLeftOn.mockResolvedValue(true);
    await expect(run()).rejects.toThrow(/scan read of this drawing could not run now/);
    expect(h.ocrIngestPdfNode).not.toHaveBeenCalled();
    expect(sets).toHaveLength(0);
  });

  it('a first read, with no sketch read on record, goes on as before', async () => {
    h.sketchPagesLeftOn.mockResolvedValue(false);
    h.ocrIngestPdfNode.mockResolvedValue({
      text: 'whole-page text of a made-up scan, long enough',
      encrypted: false,
      bytesMissing: false,
      rasterizeError: null,
      ran: true,
    });
    const res = await run();
    expect(res.ok).toBe(true);
    expect(h.ocrIngestPdfNode).toHaveBeenCalledTimes(1);
    // No failed extract trace: that is the scan read's failure only.
    expect(h.startTrace).not.toHaveBeenCalled();
  });

  it('a scan whose pages wait for a desktop agent pays for no scan read, and stops with its word', async () => {
    h.scanWaitsForDesktopOn.mockResolvedValue('pdf-page-read');
    const res = await run();
    expect(res.ok).toBe(false);
    expect(h.ocrIngestPdfNode).not.toHaveBeenCalled();
    expect(h.recordSkippedTrace).toHaveBeenCalledTimes(1);
    expect(
      (h.recordSkippedTrace.mock.calls[0] as unknown as [{ disposition: string }])[0].disposition,
    ).toBe('scan_waits_for_desktop');
    // No run of the office Agent may be on its way (a read again): one is asked.
    expect(h.notifyPipelineRun).toHaveBeenCalledWith(expect.any(String), 'pdf-page-read');
  });

  it('a scan that stopped for a desktop agent before asks no second run', async () => {
    h.scanWaitsForDesktopOn.mockResolvedValue('pdf-page-read');
    const res = await run({ extract_skipped: { reason: 'scan_waits_for_desktop' } });
    expect(res.ok).toBe(false);
    expect(h.notifyPipelineRun).not.toHaveBeenCalled();
  });

  it('a scan that waits for a desktop agent does not fail on the pages a sketch read left', async () => {
    h.scanWaitsForDesktopOn.mockResolvedValue('pdf-page-read');
    h.sketchPagesLeftOn.mockResolvedValue(true);
    const res = await run();
    expect(res.ok).toBe(false);
    expect(h.startTrace).not.toHaveBeenCalled();
  });

  it("a scan that waits for a desktop agent takes the Agents' text once they wrote some", async () => {
    h.scanWaitsForDesktopOn.mockResolvedValue('pdf-page-read');
    const res = await run({ agent_text: { 'pdf-page-read': SKETCH, 'pdf-sheet-read': '' } });
    expect(res.ok).toBe(true);
    expect(h.ocrIngestPdfNode).not.toHaveBeenCalled();
    expect(h.recordSkippedTrace).not.toHaveBeenCalled();
  });

  it("a read of every scan page takes off the read before's scan_pages cut; a read in part keeps its own", async () => {
    const { PgDialect } = await import('drizzle-orm/pg-core');
    const { noteReadCut, withReadCutSink } = await import('@mantle/files/read-cut-sink');
    const rendered = () => new PgDialect().sqlToQuery((sets[0] as { data: never }).data).sql;
    h.sketchIngestPdfNode.mockResolvedValue({ text: SKETCH });
    await run();
    expect(rendered()).toContain(`#- '{read_cut,scan_pages}'`);
    sets.length = 0;
    h.sketchIngestPdfNode.mockImplementation(async () => {
      noteReadCut('scan_pages', { what: 'pages', read: 3, total: 12 });
      return { text: SKETCH };
    });
    // The extractor's sink of the read (extractNode opens it).
    await withReadCutSink(() => run());
    expect(rendered()).not.toContain('#-');
    expect(rendered()).toContain('read_cut');
  });
});
