/**
 * A key reaches email only with the Search area (access matrix M4). The
 * attachments of synced mail are file nodes, so for a key limited to Files
 * the Files routes (/api/v1/files aliases them) leave them out of the
 * recent list and a folder list, and answer 404 for one by id, its bytes
 * and its processing included. A session, an all-areas key and a key with Search see them as
 * before. The lookup itself is pinned by
 * packages/files/src/email-attachments.db.test.ts.
 */
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessKeyGrant } from '@/lib/access-keys';
import { runWithRequestContext } from '@/server/request-context';

const OWNER = '11111111-1111-4111-8111-111111111111';
const PLAIN = '22222222-2222-4222-8222-222222222222';
const MAIL = '33333333-3333-4333-8333-333333333333';

// The caps (W6b fix round 1) read the database: passed through here.
vi.mock('@/lib/list-workspaces', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/list-workspaces')>()),
  capped: vi.fn(async (rows: unknown[]) => rows),
  cappedOne: vi.fn(async (row: unknown) => row),
}));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getOwnerOr401: vi.fn(async () => ({ id: OWNER })),
  // The reader a converted handler calls (A4 step 3b): the same stand-in.
  ownerCaller: vi.fn(() => ({ id: OWNER })),
  // The asset callers the pipeline answers (A4 hand batch B).
  ownerAssetCaller: vi.fn(() => ({ id: OWNER })),
  // The byte route serves every login since W7e: here an Admin user.
  readerAssetCaller: vi.fn(() => ({ user: { id: OWNER }, member: null })),
  ownerCallerAtRead: vi.fn(async () => ({ id: OWNER })),
}));

const row = (id: string) => ({
  id,
  filename: `${id.slice(0, 4)}.pdf`,
  updatedAt: '2026-10-01',
  extraction: { state: 'indexed' as const },
});

vi.mock('@mantle/files', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reachesEmailAttachment: vi.fn(
    async (_o: string, ref: { path?: string }) => ref.path === 'inbox.a.attachments',
  ),
  emailAttachmentIds: vi.fn(
    async (_o: string, ids: string[]) => new Set(ids.filter((i) => i === MAIL)),
  ),
  // The Data files list (?data=1): on HTTP a key's areas are not in the
  // caller's facts, so the route's own email rule must hold here too.
  listDataFiles: vi.fn(async () => ({ files: [row(PLAIN), row(MAIL)], truncated: false })),
}));

// No own pipeline on this box: the registry's one read of the own rows
// needs no database here.
vi.mock('@mantle/content/pipeline-state', async (orig) => ({
  ...(await orig<typeof import('@mantle/content/pipeline-state')>()),
  ownManifests: async () => [],
  // Off nowhere: the status's read of the off lists needs no database here.
  offListsOf: async () => new Map(),
}));

vi.mock('@/lib/files', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ensureFilesRootBranch: vi.fn(async () => {}),
  upsertFile: vi.fn(async () => ({ id: PLAIN, filename: 'a.md', mimeType: 'text/markdown' })),
  listRecentFiles: vi.fn(async () => [row(PLAIN), row(MAIL)]),
  listFiles: vi.fn(async () => [row(PLAIN), row(MAIL)]),
  fileById: vi.fn(async ({ fileId }: { fileId: string }) => row(fileId)),
  openFileById: vi.fn(async ({ fileId }: { fileId: string }) => ({
    row: { ...row(fileId), mimeType: 'application/pdf' },
    size: 4,
    stream: Readable.from([Buffer.from('%PDF')]),
  })),
}));

const key = (areas: AccessKeyGrant['areas']) =>
  ({ id: 'k1', loginId: OWNER, access: 'read', areas }) as unknown as AccessKeyGrant;

/** Run a handler as the request the gate would hand it. */
function as<T>(grant: AccessKeyGrant | undefined, url: string, fn: (req: Request) => Promise<T>) {
  const req = new Request(url);
  return runWithRequestContext(
    { req, path: new URL(url).pathname, method: 'GET', ...(grant ? { accessKey: grant } : {}) },
    () => fn(req),
  );
}

const ctxOf = (id: string) => ({ params: Promise.resolve({ id }) });

async function ids(res: Response): Promise<string[]> {
  return ((await res.json()) as { files: { id: string }[] }).files.map((f) => f.id);
}

beforeEach(() => vi.clearAllMocks());

describe('Files routes and a key without the Search area', () => {
  it('leave attachments out of the recent list and a folder list', async () => {
    const { GET } = await import('./files/route');
    const filesOnly = key(['files']);
    expect(await ids(await as(filesOnly, 'http://x/api/v1/files?recent=1', GET))).toEqual([PLAIN]);
    expect(await ids(await as(filesOnly, 'http://x/api/v1/files?parent=inbox.a', GET))).toEqual([
      PLAIN,
    ]);
  });

  it('leave attachments out of the Data files list', async () => {
    const { GET } = await import('./files/route');
    expect(await ids(await as(key(['files']), 'http://x/api/v1/files?data=1', GET))).toEqual([
      PLAIN,
    ]);
    for (const grant of [undefined, key(null), key(['files', 'search'])]) {
      expect(await ids(await as(grant, 'http://x/api/v1/files?data=1', GET))).toEqual([
        PLAIN,
        MAIL,
      ]);
    }
  });

  it('answer 404 for an attachment by id, metadata and bytes', async () => {
    const { GET } = await import('./files/[id]/route');
    const filesOnly = key(['files']);
    const meta = await as(filesOnly, `http://x/api/v1/files/${MAIL}`, (r) => GET(r, ctxOf(MAIL)));
    expect(meta.status).toBe(404);
    const raw = await as(filesOnly, `http://x/api/v1/files/${MAIL}?raw=1`, (r) =>
      GET(r, ctxOf(MAIL)),
    );
    expect(raw.status).toBe(404);
    const plain = await as(filesOnly, `http://x/api/v1/files/${PLAIN}?raw=1`, (r) =>
      GET(r, ctxOf(PLAIN)),
    );
    expect(plain.status).toBe(200);
    const processing = (await import('./files/[id]/processing/route')).GET;
    const proc = await as(filesOnly, `http://x/api/v1/files/${MAIL}/processing`, (r) =>
      processing(r, ctxOf(MAIL)),
    );
    expect(proc.status).toBe(404);
  });

  it('leave a session, an all-areas key and a Search key as before', async () => {
    const list = (await import('./files/route')).GET;
    const one = (await import('./files/[id]/route')).GET;
    for (const grant of [undefined, key(null), key(['files', 'search'])]) {
      expect(await ids(await as(grant, 'http://x/api/v1/files?recent=1', list))).toEqual([
        PLAIN,
        MAIL,
      ]);
      const res = await as(grant, `http://x/api/v1/files/${MAIL}?raw=1`, (r) =>
        one(r, ctxOf(MAIL)),
      );
      expect(res.status).toBe(200);
    }
  });

  it('refuse an upload into an attachments folder for a Files-only key', async () => {
    const { POST } = await import('./files/route');
    const post = (grant: AccessKeyGrant | undefined, parentPath: string) => {
      const url = 'http://x/api/v1/files';
      const req = new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ parentPath, filename: 'a.md', content: 'x' }),
      });
      return runWithRequestContext(
        { req, path: '/api/v1/files', method: 'POST', ...(grant ? { accessKey: grant } : {}) },
        () => POST(req),
      );
    };
    expect((await post(key(['files']), 'inbox.a.attachments')).status).toBe(403);
    expect((await post(key(['files']), 'files.work')).status).toBe(200);
    expect((await post(undefined, 'inbox.a.attachments')).status).toBe(200);
    expect((await post(key(['files', 'search']), 'inbox.a.attachments')).status).toBe(200);
  });
});
