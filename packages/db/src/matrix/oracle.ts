/**
 * The access oracle: what
 * docs/workspaces.md says a login may do with an item, written from the guide
 * alone. It imports NOTHING from the kind registry, the access matrix or the
 * SQL, so the grid that checks the database against it tests two independent
 * readings of the guide, not one reading twice.
 *
 * Two actions (read, create) at SQL level (expectedReadCreate) and the
 * writes (expectedWrite); the full oracle, expectedAccess, is
 * ./guide-oracle.ts (13 actions, 4 placements, every actor kind, the
 * surfaces). These serve the read and write grids and read the guide
 * through it: expectedReadCreate is expectedAccess's read
 * and create, and expectedWrite takes a caller's standing and the rules of
 * "Items and grants" from guide-oracle.ts (guideStanding, GUIDE_RULES), so
 * the guide's seat rules and kinds are written once.
 *
 * The fixture it speaks of (sql-grid.db.test.ts builds it): every item has
 * its home in workspace H, a grant with Write on to workspace W and a grant
 * with Write off to workspace R. In a folder, the folder F carries those
 * grants and the item takes them from F. Nothing is granted to Admin or Team.
 */

import {
  GUIDE_RULES,
  GUIDE_WORKSPACE_KINDS,
  expectedAccess,
  guideStanding,
  type GuidePlacement,
} from './guide-oracle';

/** Who asks, relative to the fixture. */
export type OracleRole =
  /** The brain's first login: an Admin user, special only where the guide
   *  says (house style, persona, Telegram as owner, work with no login). */
  | 'owner'
  /** A user of the Admin workspace (every area): management, not reading. */
  | 'admin'
  /** A Moderator of the item's home workspace H. */
  | 'homeModerator'
  /** A user (no Moderator tick) of W, which holds a grant with Write on. */
  | 'writeGrant'
  /** A Moderator of R, which holds a grant with Write off (the guide
   *  oracle's seat; a Moderator of a workspace that holds the item, 0383). */
  | 'readGrant'
  /** In none of the item's workspaces. */
  | 'outsider';

export const ORACLE_ROLES: readonly OracleRole[] = [
  'owner',
  'admin',
  'homeModerator',
  'writeGrant',
  'readGrant',
  'outsider',
];

/** What is asked: read and create. */
export type OracleAction = 'read' | 'create';

/** Where the item is (read) or is made (create). */
export type OraclePlacement = 'root' | 'folder';

export type OracleContext = {
  /** The way in: the SQL level only. */
  surface: 'sql';
  placement: OraclePlacement;
};

/** Where a create lands, in the fixture's terms. */
export type OracleLanding = 'home' | 'private' | 'admin';

export type OracleAnswer =
  { allow: true; lands?: OracleLanding } | { allow: false; why: string } | { na: string };

/** The guide's class of `kind` ("Kinds", docs/workspaces.md): the
 * workspace kinds as guide-oracle.ts lists them; Telegram messages are a
 * class of their own; every other kind lives in Admin only. */
export function guideKindClass(kind: string): 'workspace' | 'conversation' | 'admin_only' {
  if (GUIDE_WORKSPACE_KINDS.includes(kind)) return 'workspace';
  return kind === 'telegram_message' ? 'conversation' : 'admin_only';
}

/** The workspace kinds as the guide lists them. */
export function guideWorkspaceKinds(): string[] {
  return [...GUIDE_WORKSPACE_KINDS];
}

/** `role`'s standing on the fixture's item (guide-oracle.ts): the read and
 *  write fixtures grant as the full fixture's root and folder placements. */
const standingOf = (role: OracleWriteRole, placement: OraclePlacement = 'root') =>
  guideStanding(role, placement satisfies GuidePlacement);

/**
 * What the guide says `role` may do with `kind` here.
 *
 * read: the item (in F or at the kind's root) is read by the users of the
 * workspaces it is granted to.
 *
 * create, with no current workspace named (the home rule):
 *  - in folder F: "To place an item in folder F you may add to F"; it lands
 *    in F's home ("when you make it in a folder you may edit: the folder's
 *    home") and takes F's grants;
 *  - at the root: "your private workspace. An Admin user has no private
 *    fallback: the item lands in Admin."
 */
export function expectedReadCreate(
  context: OracleContext,
  role: OracleRole,
  kind: string,
  action: OracleAction,
): OracleAnswer {
  if (context.surface !== 'sql') return { na: `surface ${context.surface} not in the oracle yet` };
  if (guideKindClass(kind) !== 'workspace') {
    return { na: 'the grid covers the workspace kinds (A1)' };
  }
  // A login by hand, as expectedAccess reads the guide; F's home is H.
  const a = expectedAccess(
    { surface: 'sql', placement: context.placement, actor: 'login' },
    role,
    kind,
    action,
  );
  if ('na' in a || !a.allow) return a;
  if (action === 'read') return { allow: true };
  const lands = a.lands === 'H' ? 'home' : a.lands;
  if (lands !== 'home' && lands !== 'private' && lands !== 'admin') {
    throw new Error(`expectedReadCreate: ${role} lands in ${String(a.lands)}`);
  }
  return { allow: true, lands };
}

// ── Folder counts ───────────────────────────────────────────────────────────

/**
 * The folder-count fixture: a folder homed in workspace H and granted to
 * workspace S. Inside it, three notes (they take the folder's grants);
 * "Remove from this workspace" marks S "Removed here" on two of them
 * ('oneOfThree') or on all three and on a subfolder ('noneShared').
 */
export type FolderCountCase = 'noneShared' | 'oneOfThree';

/** Who opens the folder: a user of S only; an Admin user who is also a
 *  user of S; an Admin user who is a user of H and S. */
export type FolderCountCaller = 'member' | 'adminUser' | 'adminUserInHome';

/** The scope: all the caller's workspaces, or S or H picked in the
 *  switcher. An MCP call has no switcher: all its workspaces. */
export type FolderCountScope = 'all' | 'S' | 'H';

/** The folder shows with these counts, or the pick is refused. */
export type FolderCountAnswer =
  { shows: true; items: number; folders: number } | { refused: string };

/** The workspaces each caller is a user of, by the fixture's names. */
const FOLDER_COUNT_CALLERS: Readonly<Record<FolderCountCaller, readonly string[]>> = {
  member: ['S'],
  adminUser: ['Admin', 'S'],
  adminUserInHome: ['Admin', 'H', 'S'],
};

/** What each case holds: per child, the workspaces it is granted to (and
 *  not "Removed here"). The folder itself is granted to H and S. */
const FOLDER_COUNT_CONTENTS: Readonly<
  Record<FolderCountCase, { items: readonly string[][]; folders: readonly string[][] }>
> = {
  oneOfThree: { items: [['H', 'S'], ['H'], ['H']], folders: [] },
  noneShared: { items: [['H'], ['H'], ['H']], folders: [['H']] },
};

/**
 * What the guide says the folder shows ("A folder's counts are yours",
 * docs/workspaces.md, Folders):
 *  - an item is read by the users of the workspaces it is granted to;
 *    "Being an Admin user is management, not reading";
 *  - the item count is what the caller reads, and with a picked workspace
 *    what that workspace reads too;
 *  - the folder count is the folders the caller reads; the pick does not
 *    narrow it;
 *  - a folder the caller reads shows, even with nothing in it to read;
 *  - "You pick only a workspace you are in, Admin users too" (the
 *    workspaces section of the guide).
 */
export function expectedFolderCount(
  c: FolderCountCase,
  caller: FolderCountCaller,
  scope: FolderCountScope,
): FolderCountAnswer {
  const mine = FOLDER_COUNT_CALLERS[caller];
  if (scope !== 'all' && !mine.includes(scope)) {
    return { refused: 'not a workspace of the caller' };
  }
  const reads = (ws: readonly string[]) => ws.some((w) => mine.includes(w));
  const box = FOLDER_COUNT_CONTENTS[c];
  return {
    shows: true,
    items: box.items.filter((ws) => reads(ws) && (scope === 'all' || ws.includes(scope))).length,
    folders: box.folders.filter(reads).length,
  };
}

// ── Writes ──────────────────────────────────────────────────────────────────

/**
 * The write grid's logins: the six above, and two Admin users who are also
 * users of a workspace the item is granted to (W, with Write on; R, with
 * Write off), so the rules that ask "an Admin user" meet one who reads the
 * item ("Being an Admin user is management, not reading").
 */
export type OracleWriteRole = OracleRole | 'adminWriteGrant' | 'adminReadGrant';

export const ORACLE_WRITE_ROLES: readonly OracleWriteRole[] = [
  ...ORACLE_ROLES,
  'adminWriteGrant',
  'adminReadGrant',
];

/** Who a statement runs as (docs/actors.md, the actor kinds). */
export type OracleActor = 'login' | 'login-ro' | 'assistant' | 'link' | 'peer' | 'system';

export const ORACLE_ACTORS: readonly OracleActor[] = [
  'login',
  'login-ro',
  'assistant',
  'link',
  'peer',
  'system',
];

/** What a write does to the fixture's item. */
export type OracleWriteAction =
  /** Make a new item of the kind where the fixture's item is. */
  | 'create'
  /** Make a new item in the folder carrying values only the brain sets (a
   *  summary, an embedding): they are dropped for a login. */
  | 'createDerived'
  /** Change its content (its title). */
  | 'edit'
  /** Move it on a board (its rank alone). */
  | 'rank'
  /** Set a value only the brain derives (a summary). */
  | 'derived'
  /** Delete it. */
  | 'delete'
  /** Delete its content row (a page's, a drawing's, a table's). */
  | 'deleteContent'
  /** Open a public link to it. */
  | 'openLink'
  /** Close its public link. */
  | 'closeLink'
  /** Delete its public link's row. */
  | 'deleteLink'
  /** Change an app's code (its draft). */
  | 'appCode'
  /** Make an app's code row (a new app's). */
  | 'appCreate'
  /** Lower an app's tool level to team (the author ceiling). */
  | 'appLower'
  /** Set an app's MCP access switch. */
  | 'appSwitch'
  /** Write an app's data. */
  | 'appData'
  /** Write the data of an app whose Informational switch is on. */
  | 'appDataInformational'
  /** Delete an app's data row. */
  | 'appDataDelete'
  /** Change a Recall map's card. */
  | 'recallCard'
  /** Add a card to a Recall map. */
  | 'recallCardNew'
  /** Delete a Recall map's card. */
  | 'recallCardDelete'
  /** Change an item's history row (an app version, a table snapshot). */
  | 'history'
  /** Add a history row. */
  | 'historyNew'
  /** Delete a history row. */
  | 'historyDelete';

export const ORACLE_WRITE_ACTIONS: readonly OracleWriteAction[] = [
  'create',
  'createDerived',
  'edit',
  'rank',
  'derived',
  'delete',
  'deleteContent',
  'openLink',
  'closeLink',
  'deleteLink',
  'appCode',
  'appCreate',
  'appLower',
  'appSwitch',
  'appData',
  'appDataInformational',
  'appDataDelete',
  'recallCard',
  'recallCardNew',
  'recallCardDelete',
  'history',
  'historyNew',
  'historyDelete',
];

/** The kinds an action applies to (the item has the row it changes). */
function actionApplies(kind: string, action: OracleWriteAction): boolean {
  switch (action) {
    case 'deleteContent':
      return kind === 'page' || kind === 'draw' || kind === 'table' || kind === 'present';
    case 'appCode':
    case 'appCreate':
    case 'appLower':
    case 'appSwitch':
    case 'appData':
    case 'appDataInformational':
    case 'appDataDelete':
      return kind === 'app';
    case 'recallCard':
    case 'recallCardNew':
    case 'recallCardDelete':
      return kind === 'recall';
    case 'history':
    case 'historyNew':
    case 'historyDelete':
      return kind === 'app' || kind === 'table';
    default:
      return true;
  }
}

function readsForWrite(role: OracleWriteRole): boolean {
  return standingOf(role).reads;
}

function editsForWrite(role: OracleWriteRole, kind?: string): boolean {
  return GUIDE_RULES.edit(standingOf(role), kind);
}

function adminForWrite(role: OracleWriteRole): boolean {
  return standingOf(role).admin;
}

/**
 * What the guide (docs/workspaces.md, "Items and grants" and "Apps";
 * docs/actors.md, the actor kinds; the owner's decisions D4 to D6) says a
 * write may do, at SQL level, in the fixture of expectedReadCreate:
 *  - a read key, an assistant with no user, a public link and a peer write
 *    nothing; system work writes what its reason needs;
 *  - a login changes only an item it reads ("An item the caller may not
 *    read answers not found");
 *  - edit its content, its board rank: Moderator of its home, or a grant
 *    with Write on (the rank: or of its folder; in the fixture the folder's
 *    grants are the item's);
 *  - a value only the brain derives (a summary): nobody but the brain;
 *  - delete it (and its content row): Moderator of its home;
 *  - open, change or close its link: be able to edit it, an app: Moderator
 *    of its home; close any public link: an Admin user with the users area;
 *  - an app's code: a Moderator of its home; its switches: Admin users
 *    only, on an app they may edit (the switch is a change of the app); its
 *    data: edit, and while Informational is on nobody outside Admin;
 *  - a Recall card, an item's history row: edit of the item.
 */
export function expectedWrite(
  context: { surface: 'sql'; placement: OraclePlacement; actor: OracleActor },
  role: OracleWriteRole,
  kind: string,
  action: OracleWriteAction,
): OracleAnswer {
  if (guideKindClass(kind) !== 'workspace') return { na: 'the grid covers the workspace kinds' };
  if (!actionApplies(kind, action)) return { na: `${action} is not a change of a ${kind}` };
  if (action === 'createDerived' && context.placement !== 'folder') {
    return { na: 'made in the folder only (a login at the root: expectedReadCreate)' };
  }
  switch (context.actor) {
    case 'system':
      return { allow: true };
    case 'login-ro':
    case 'assistant':
    case 'link':
    case 'peer':
      return { allow: false, why: 'this caller only reads' };
    default:
      break;
  }
  // A login's create is the read and create grid's (expectedReadCreate, with
  // where it lands): here only the other actor kinds make one.
  if (action === 'create') return { na: "a login's create: expectedReadCreate (sql-grid)" };
  if (!readsForWrite(role)) return { allow: false, why: 'not found: it does not read the item' };
  const standing = standingOf(role, context.placement);
  const deny = (why: string): OracleAnswer => ({ allow: false, why });
  switch (action) {
    case 'rank':
      // "Its board rank: ... or of its folder": a folder's order is the
      // folder's, so a holder's Moderator orders an app in it (0383, owner
      // page d7313c67: an app's own acts stay its home's).
      return editsForWrite(role, kind) ||
        (context.placement === 'folder' && editsForWrite(role, 'branch'))
        ? { allow: true }
        : deny('may not edit it');
    case 'edit':
    case 'recallCard':
    case 'recallCardNew':
    case 'recallCardDelete':
    case 'history':
    case 'historyNew':
    case 'historyDelete':
    case 'appData':
    case 'appLower':
      return editsForWrite(role, kind) ? { allow: true } : deny('may not edit it');
    case 'createDerived':
      // "To place an item in folder F you may add to F"; what only the brain
      // sets is dropped (the cell checks it).
      return GUIDE_RULES.add(standing) ? { allow: true } : deny('may not add to the folder');
    case 'appDataInformational':
      return editsForWrite(role, kind) && adminForWrite(role)
        ? { allow: true }
        : deny('Informational: nobody outside Admin writes its data');
    case 'derived':
      return deny('only the memory core sets that value');
    case 'delete':
      // "Delete it: Moderator of its home" (an app too: a delete is an
      // archive), or an Admin user (owner's word, 2026-11-18).
      return GUIDE_RULES.delete(standing) ? { allow: true } : deny('not a Moderator of its home');
    case 'deleteContent':
    case 'appDataDelete':
      // Its content row, an app's data row: the delete rule, and the row is
      // the item's content, so its write check asks edit of the item too
      // (a home Moderator has both; an Admin user who only reads the item
      // has manage and not edit).
      return GUIDE_RULES.delete(standing) && editsForWrite(role, kind)
        ? { allow: true }
        : deny('not a Moderator of its home');
    case 'appCode':
    case 'appCreate':
      return GUIDE_RULES.appCode(standing) ? { allow: true } : deny('not a Moderator of its home');
    case 'openLink':
      return GUIDE_RULES.link(kind, standing) ? { allow: true } : deny('may not open its link');
    case 'closeLink':
    case 'deleteLink':
      return GUIDE_RULES.link(kind, standing) || adminForWrite(role)
        ? { allow: true }
        : deny('may not close its link');
    case 'appSwitch':
      return adminForWrite(role) && editsForWrite(role, kind)
        ? { allow: true }
        : deny('an Admin user sets it');
  }
}

/**
 * The detail a refusal must carry, where the guide decides it (the mapper
 * reads it): a caller that only reads, `ro_actor`; an
 * Informational app's data for a user who may edit the app, `read_only`.
 * Null: any refusal (a detail of the edit check, or a check before it).
 */
export function expectedRefusalDetail(
  actor: OracleActor,
  role: OracleWriteRole,
  action: OracleWriteAction,
): 'ro_actor' | 'read_only' | null {
  if (['login-ro', 'assistant', 'link', 'peer'].includes(actor)) return 'ro_actor';
  if (
    actor === 'login' &&
    action === 'appDataInformational' &&
    editsForWrite(role, 'app') &&
    !adminForWrite(role)
  ) {
    return 'read_only';
  }
  return null;
}
