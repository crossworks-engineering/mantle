/**
 * dwg_render: asks the parser for one `view`, hands the picture back for the
 * model, and saves nothing. Every wrong call says what to do instead, and a
 * window with nothing in it is an answer, not an error.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => ({
  fileById: vi.fn(),
  parserDwgCrop: vi.fn(),
  readFileById: vi.fn(),
}));
// The real CAD list (slug.ts), so a new CAD format is tested as it ships.
vi.mock('@mantle/files', async () => {
  const { isCadExt } = await vi.importActual<typeof import('@mantle/files')>('@mantle/files');
  return { ...files, isCadExt };
});
vi.mock('@mantle/files/parser-cad', () => ({ parserDwgCrop: files.parserDwgCrop }));

import { APP_BYTES_MAX } from '../../app-bytes';
import { dwg_render } from './builtins-dwg-render';
import type { ToolHandlerContext } from '../../types';

const ctx: ToolHandlerContext = { ownerId: 'o1' };
const FILE_ID = '11111111-1111-4111-8111-111111111111';
const row = (extension: string, sizeBytes = 2) => ({
  id: FILE_ID,
  filename: `sheet.${extension}`,
  extension,
  sizeBytes,
});
const FRAME = {
  full: [0, 0, 9000, 500],
  sheet: [-10, -10, 810, 510],
  offSheet: [{ window: [8900, 100, 9000, 140], entities: 2 }],
  framed: true,
};
const crop = (over: Record<string, unknown> = {}) => ({
  ok: true,
  value: {
    converter: 'ezdwg',
    crops: [
      {
        id: 'view',
        part: 0,
        of: 1,
        window: [-10, -10, 810, 510],
        width: 2000,
        height: 1268,
        textPx: 9.5,
        png: Buffer.from('picture'),
        ...over,
      },
    ],
    overview: null,
    capped: [],
    frame: FRAME,
  },
});

const call = (input: Record<string, unknown>) =>
  dwg_render.handler({ file_id: FILE_ID, ...input }, ctx);

beforeEach(() => {
  files.parserDwgCrop.mockReset().mockResolvedValue(crop());
  files.fileById.mockReset().mockResolvedValue(row('dwg'));
  files.readFileById.mockReset().mockResolvedValue({ row: row('dwg'), bytes: Buffer.from('AC') });
});

describe('dwg_render', () => {
  it('draws the sheet when no window is named, and returns the picture', async () => {
    const r = await call({});
    expect(files.parserDwgCrop).toHaveBeenCalledWith(Buffer.from('AC'), {
      items: [{ id: 'view', kind: 'view', edge: 2000 }],
      overview: false,
    });
    expect(r).toMatchObject({
      ok: true,
      output: {
        file_id: FILE_ID,
        filename: 'sheet.dwg',
        window: [-10, -10, 810, 510],
        width: 2000,
        smallest_text_px: 9.5,
        sheet: FRAME.sheet,
        full_extents: FRAME.full,
        off_sheet: FRAME.offSheet,
      },
      modelImages: [{ mimeType: 'image/png', base64: Buffer.from('picture').toString('base64') }],
    });
  });

  it('hands a window, full and an edge to the parser', async () => {
    await call({ window: [1, 2, 3, 4], edge: 800 });
    expect(files.parserDwgCrop.mock.calls[0]![1].items[0]).toEqual({
      id: 'view',
      kind: 'view',
      edge: 800,
      window: [1, 2, 3, 4],
    });
    await call({ full: true });
    expect(files.parserDwgCrop.mock.calls[1]![1].items[0]).toEqual({
      id: 'view',
      kind: 'view',
      edge: 2000,
      full: true,
    });
  });

  it.each(['DXF', 'dgn'])('draws a %s too, whatever the case of its extension', async (ext) => {
    files.fileById.mockResolvedValue(row(ext));
    expect((await call({})).ok).toBe(true);
  });

  it('says when the picture draws pattern hatches as outlines only', async () => {
    const partial = crop();
    files.parserDwgCrop.mockResolvedValueOnce({
      ...partial,
      value: { ...partial.value, hatchesOutlined: 2 },
    });
    const r = await call({});
    expect(r).toMatchObject({
      ok: true,
      output: {
        partly_drawn:
          'This picture may be partly drawn: 2 pattern hatches in the drawing are drawn as outlines only (too many dashes to draw).',
      },
    });
    const whole = await call({});
    expect(whole.ok && 'output' in whole && whole.output).not.toHaveProperty('partly_drawn');
  });

  it('says a blank window is blank and sends no picture', async () => {
    files.parserDwgCrop.mockResolvedValue(crop({ blank: true }));
    const r = await call({ window: [3000, 3000, 3100, 3100] });
    expect(r.ok).toBe(true);
    expect(r).not.toHaveProperty('modelImages');
    expect(JSON.stringify(r)).toContain('Nothing is drawn in this window');
  });

  it('does not point at a frame it does not have', async () => {
    const blank = crop({ blank: true });
    files.parserDwgCrop.mockResolvedValue({
      ...blank,
      value: { ...blank.value, frame: undefined },
    });
    const r = await call({ window: [0, 0, 10, 10] });
    expect(JSON.stringify(r)).toContain('model space may be empty');
    // The frame is also missing when its entities could not be read.
    expect(JSON.stringify(r)).toContain('could not be read');
  });

  it.each([
    [{ window: [1, 2, 3] }, 'four numbers'],
    [{ window: [1, 2, 'x', 4] }, 'four numbers'],
    [{ window: [1, 2, null, 4] }, 'four numbers'],
    [{ window: [-1e308, 0, 1e308, 1] }, 'four numbers'],
    [{ window: [5, 2, 3, 4] }, 'x1 above x0'],
    [{ window: [1, 9, 3, 4] }, 'y1 above y0'],
    [{ window: [1, 2, 3, 4], full: true }, 'pass one of them'],
    [{ edge: 10 }, 'edge must be a whole number'],
    [{ edge: 1000.5 }, 'edge must be a whole number'],
  ])('refuses %j and says how to fix it', async (input, words) => {
    const r = await call(input);
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toContain(words);
    expect(files.fileById).not.toHaveBeenCalled();
  });

  it('points at the lookup for an unknown file', async () => {
    files.fileById.mockResolvedValue(null);
    expect(await call({})).toMatchObject({
      ok: false,
      error: expect.stringContaining('file_list'),
    });
  });

  it('refuses a file that is not a drawing and does not ask the parser', async () => {
    files.fileById.mockResolvedValue(row('pdf'));
    expect(await call({})).toMatchObject({
      ok: false,
      error: expect.stringContaining('sheet.pdf is not one'),
    });
    expect(files.readFileById).not.toHaveBeenCalled();
    expect(files.parserDwgCrop).not.toHaveBeenCalled();
  });

  it('refuses a very large file before it loads the bytes', async () => {
    files.fileById.mockResolvedValue(row('dwg', 65 * 1024 * 1024));
    expect(await call({})).toMatchObject({
      ok: false,
      error: expect.stringContaining('too large to draw'),
    });
    expect(files.readFileById).not.toHaveBeenCalled();
  });

  it('turns a burst away before it reads a byte, and frees the slots after', async () => {
    let open!: () => void;
    const held = new Promise<void>((r) => (open = r));
    files.parserDwgCrop.mockImplementation(async () => {
      await held;
      return crop();
    });
    const first = [call({}), call({})];
    await vi.waitFor(() => expect(files.parserDwgCrop).toHaveBeenCalledTimes(2));
    expect(await call({})).toMatchObject({
      ok: false,
      error: expect.stringContaining('call again in a moment'),
    });
    expect(files.readFileById).toHaveBeenCalledTimes(2);
    open();
    await Promise.all(first);
    expect((await call({})).ok).toBe(true);
  });

  it('frees its slot when the read throws', async () => {
    files.readFileById.mockRejectedValue(new Error('disk'));
    await expect(call({})).rejects.toThrow('disk');
    await expect(call({})).rejects.toThrow('disk');
    await expect(call({})).rejects.toThrow('disk');
    files.readFileById.mockResolvedValue({ row: row('dwg'), bytes: Buffer.from('AC') });
    expect((await call({})).ok).toBe(true);
  });

  it('tells a retryable failure from a verdict', async () => {
    files.parserDwgCrop.mockResolvedValue({
      ok: false,
      code: 'busy',
      message: 'busy',
      retryable: true,
      terminal: false,
    });
    expect(await call({})).toMatchObject({
      ok: false,
      error: expect.stringContaining('call again in a moment'),
    });
    files.parserDwgCrop.mockResolvedValue({
      ok: false,
      code: 'timeout',
      message: 'ran past its limit',
      retryable: true,
      terminal: false,
    });
    expect(await call({})).toMatchObject({
      ok: false,
      error: expect.stringContaining('ran past its limit'),
    });
    files.parserDwgCrop.mockResolvedValue({
      ok: false,
      code: 'failed',
      message: 'no converter produced a parseable DXF',
      retryable: false,
      terminal: false,
    });
    expect(await call({})).toMatchObject({
      ok: false,
      error: expect.stringContaining('no converter produced a parseable DXF'),
    });
  });

  it('says when the parser sent no picture back', async () => {
    files.parserDwgCrop.mockResolvedValue({
      ok: true,
      value: {
        converter: 'ezdwg',
        crops: [],
        overview: null,
        capped: ["1 crops left out: the answer's picture budget is spent"],
        frame: FRAME,
      },
    });
    expect(await call({})).toMatchObject({
      ok: false,
      error: expect.stringContaining('smaller `edge`'),
    });
  });

  describe('bytes', () => {
    const app = { ...ctx, caller: { entry: 'app' } } as unknown as ToolHandlerContext;
    const asApp = (input: Record<string, unknown>) =>
      dwg_render.handler({ file_id: FILE_ID, ...input }, app);

    it('hands an app the picture in its output, and no model image', async () => {
      const r = await asApp({ bytes: true, window: [1, 2, 3, 4] });
      expect(r).toMatchObject({
        ok: true,
        output: {
          mime_type: 'image/png',
          content_base64: Buffer.from('picture').toString('base64'),
          window: [-10, -10, 810, 510],
          off_sheet: FRAME.offSheet,
        },
      });
      expect(r).not.toHaveProperty('modelImages');
    });

    it.each([
      ['an agent', ctx],
      ['an MCP client', { ...ctx, caller: { entry: 'mcp' } } as unknown as ToolHandlerContext],
    ])('refuses %s before it reads the file', async (_who, who) => {
      const r = await dwg_render.handler({ file_id: FILE_ID, bytes: true }, who);
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining('show_image') });
      expect(files.readFileById).not.toHaveBeenCalled();
    });

    it('sends a blank window no bytes', async () => {
      files.parserDwgCrop.mockResolvedValue(crop({ blank: true }));
      const r = await asApp({ bytes: true });
      expect(JSON.stringify(r)).not.toContain('content_base64');
    });

    it('refuses a picture past the cap', async () => {
      files.parserDwgCrop.mockResolvedValue(crop({ png: Buffer.alloc(APP_BYTES_MAX + 1) }));
      expect(await asApp({ bytes: true })).toMatchObject({
        ok: false,
        error: expect.stringContaining('past the 16.0 MB'),
      });
    });
  });

  it('needs a file id', async () => {
    expect(await dwg_render.handler({}, ctx)).toMatchObject({ ok: false });
    expect(files.fileById).not.toHaveBeenCalled();
  });

  it('is a read that names its file, fenced as data', () => {
    expect(dwg_render.policy).toMatchObject({
      effect: 'read',
      spends: 'none',
      matrix: { action: 'read', param: 'file_id', kinds: ['file'] },
      outside: { untrusted: true },
    });
  });
});
