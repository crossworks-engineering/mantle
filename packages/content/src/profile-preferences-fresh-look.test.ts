import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The brain projection of the fresh-install look, end to end through
 * loadProfilePreferences: what a stored row reads as. The DB is stubbed to
 * return one preferences row, so this pins the projection, not SQL.
 */
const state = vi.hoisted(() => ({
  row: undefined as { preferences: Record<string, unknown> } | undefined,
  inserted: [] as unknown[],
}));

vi.mock('@mantle/db', () => {
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => (state.row ? [state.row] : []),
  };
  const db = {
    select: () => chain,
    insert: () => ({
      values: (v: unknown) => {
        state.inserted.push(v);
        return { onConflictDoNothing: async () => undefined };
      },
    }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return {
    db,
    profiles: { preferences: 'preferences', userId: 'user_id' },
    resolveSingleOwnerId: async () => null,
    // No scope here (W7a: an Admin scope reads the owner's row by a reason).
    currentWorkspaceScope: () => null,
    adminOrSystemScope: async () => true,
    asSystem: <T>(fn: () => Promise<T>) => fn(),
    // No narrow exit here: a full-route spot runs its work as it is.
    onFullSystemRoute: <T>(_spot: string, fn: () => PromiseLike<T>) => Promise.resolve(fn()),
  };
});

const { loadProfilePreferences } = await import('./profile-preferences');

const NEAT = '{"v":1,"seed":55361,"tone":"auto","speed":2}';

beforeEach(() => {
  state.row = undefined;
  state.inserted = [];
});

describe('loadProfilePreferences: the fresh-install look', () => {
  it('a new memory core reads and stores the default look', async () => {
    const prefs = await loadProfilePreferences('u1');
    expect(prefs.colorTheme).toBe('jackdaw');
    expect(prefs.avatarStyle).toBe('lorelei');
    expect(prefs.neatBackground).toBe(NEAT);
    // shareNeat is default-on: only an explicit false hides it on shares.
    expect(prefs.shareNeat).not.toBe(false);
    const seeded = (state.inserted[0] as { preferences: Record<string, unknown> }).preferences;
    expect(seeded).toMatchObject({
      colorTheme: 'jackdaw',
      avatarStyle: 'lorelei',
      neatBackground: NEAT,
    });
  });

  it('an existing row that never chose reads as the default look', async () => {
    state.row = { preferences: { timezone: 'Africa/Johannesburg' } };
    const prefs = await loadProfilePreferences('u1');
    expect(prefs.colorTheme).toBe('jackdaw');
    expect(prefs.avatarStyle).toBe('lorelei');
    expect(prefs.neatBackground).toBe(NEAT);
    // Read-time only: nothing is written to an existing row.
    expect(state.inserted).toEqual([]);
  });

  it('keeps every choice already made, including the old defaults', async () => {
    const mine = '{"v":1,"seed":7,"tone":"darker","speed":0}';
    state.row = {
      preferences: { colorTheme: 'clean-slate', avatarStyle: 'thumbs', neatBackground: mine },
    };
    const prefs = await loadProfilePreferences('u1');
    expect(prefs.colorTheme).toBe('clean-slate');
    expect(prefs.avatarStyle).toBe('thumbs');
    expect(prefs.neatBackground).toBe(mine);
  });

  it('keeps a background switched off', async () => {
    state.row = { preferences: { neatBackground: '' } };
    expect((await loadProfilePreferences('u1')).neatBackground).toBeUndefined();
  });

  it('keeps a Drift v2 background as stored, and reads an unknown one as off', async () => {
    const v2 =
      '{"v":2,"seed":9,"tone":"auto","speed":2,"style":"dunes","pal":"brand","str":0.55,"scale":1,"warp":0.5,"soft":0.6,"light":0.5,"grain":0.12,"angle":0}';
    state.row = { preferences: { neatBackground: v2 } };
    expect((await loadProfilePreferences('u1')).neatBackground).toBe(v2);
    state.row = { preferences: { neatBackground: '{"v":9,"seed":1}' } };
    expect((await loadProfilePreferences('u1')).neatBackground).toBeUndefined();
    state.row = { preferences: { neatBackground: '{broken' } };
    expect((await loadProfilePreferences('u1')).neatBackground).toBeUndefined();
  });
});
