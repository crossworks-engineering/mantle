/**
 * MCP `file_read` gives a file's readable text (the memory audit of 2026-11-28): it
 * runs the builtin, as the in-brain agent's read does, and hands the raw
 * bytes over only when `bytes: true` asks for them, and only for a file
 * that fits. Before, every PDF, Word or Excel file came back as base64
 * with no size cap.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  file: null as { row: { isText: boolean; filename: string }; bytes: Buffer } | null,
  rowSize: null as number | null,
}));

const reads = vi.hoisted(() => ({ n: 0 }));
vi.mock('@mantle/files', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The row's size, as stored (`rowSize`), or the size of the bytes.
  fileById: vi.fn(async () =>
    h.file ? { sizeBytes: h.rowSize ?? h.file.bytes.length, filename: h.file.row.filename } : null,
  ),
  readFileById: vi.fn(async () => {
    reads.n += 1;
    return h.file;
  }),
}));
vi.mock('@mantle/tools', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fileDbNote: vi.fn(async () => null),
}));

import { MCP_FILE_BYTES_MAX, mcpDefinition } from './mcp-defs';
import type { McpRegisterContext } from './register/context';

type Reply = { content: Array<{ type: string; text: string }>; isError?: boolean };
const FILE = '0c7d9a52-64f1-4b0f-8f39-2a1b5c7e9d10';

function fileRead() {
  const calls: Array<{ slug: string; args: Record<string, unknown> }> = [];
  let body: ((args: Record<string, unknown>) => Promise<unknown>) | null = null;
  let shape: Record<string, unknown> = {};
  const ctx = {
    ownerId: 'o1',
    jsonReply: (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] }),
    callBuiltin: async (def: { slug: string }, args: Record<string, unknown>) => {
      calls.push({ slug: def.slug, args });
      return { content: [{ type: 'text', text: '{"content":"the text"}' }] };
    },
    registerDefinition: (
      _slug: string,
      _description: string,
      s: Record<string, unknown>,
      fn: (args: Record<string, unknown>) => Promise<unknown>,
    ) => {
      shape = s;
      body = fn;
    },
  } as unknown as McpRegisterContext;
  mcpDefinition('file_read')!.register(ctx);
  return {
    calls,
    shape,
    call: body! as unknown as (args: Record<string, unknown>) => Promise<Reply>,
  };
}

describe('MCP file_read', () => {
  beforeEach(() => {
    h.file = null;
    h.rowSize = null;
    reads.n = 0;
  });

  it('reads the text through the builtin, and never the bytes, by default', async () => {
    h.file = { row: { isText: false, filename: 'spec.pdf' }, bytes: Buffer.from('%PDF-1.7') };
    const t = fileRead();
    const reply = await t.call({ file_id: FILE });
    expect(t.calls).toEqual([{ slug: 'file_read', args: { file_id: FILE, full: undefined } }]);
    expect(reply.content[0]!.text).toBe('{"content":"the text"}');
    expect(reply.content[0]!.text).not.toContain('content_base64');
    await t.call({ file_id: FILE, full: true });
    expect(t.calls[1]).toEqual({ slug: 'file_read', args: { file_id: FILE, full: true } });
  });

  it('keeps the name and file_id, and adds full and bytes', () => {
    expect(Object.keys(fileRead().shape).sort()).toEqual(['bytes', 'file_id', 'full']);
  });

  it('hands the raw bytes over only on bytes: true', async () => {
    h.file = { row: { isText: false, filename: 'spec.pdf' }, bytes: Buffer.from('%PDF-1.7') };
    const t = fileRead();
    const reply = await t.call({ file_id: FILE, bytes: true });
    expect(t.calls).toEqual([]);
    expect(JSON.parse(reply.content[0]!.text).content_base64).toBe(
      Buffer.from('%PDF-1.7').toString('base64'),
    );
  });

  it('refuses a file past the raw limit whole, by the size on its row, and never loads it', async () => {
    h.file = { row: { isText: false, filename: 'big.bin' }, bytes: Buffer.from('x') };
    h.rowSize = MCP_FILE_BYTES_MAX + 1;
    const reply = await fileRead().call({ file_id: FILE, bytes: true });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toContain('file_sql');
    expect(reply.content[0]!.text).not.toContain('content_base64');
    expect(reads.n).toBe(0);
  });

  it('refuses it by the size of the bytes too, when the row is stale', async () => {
    h.file = {
      row: { isText: false, filename: 'big.bin' },
      bytes: Buffer.alloc(MCP_FILE_BYTES_MAX + 1),
    };
    h.rowSize = 10;
    const reply = await fileRead().call({ file_id: FILE, bytes: true });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).not.toContain('content_base64');
  });

  it('a missing file says what to do next', async () => {
    const reply = await fileRead().call({ file_id: FILE, bytes: true });
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toContain('file_list');
  });
});
