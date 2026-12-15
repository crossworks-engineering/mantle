/**
 * GET /api/shell: the chrome of the one (app) shell, for EVERY login. An
 * admin, a member and a client get the same shape; `role` says which. The
 * brand (site name, theme, fonts, logo) is the brain's; the face (avatar,
 * photo, starred screens) is the login's own. /api/member/shell and
 * /api/client/shell answer 410 code gone.
 */
import type { TreeKind } from '../tree';
import type { AppTint } from '../app-nav';
import type { LoginRole } from '../role-names';
import type { ShellWorkspace, WorkspaceArea } from './workspaces';

/** Who is signed in, by role (LOGIN_ROLES, ../role-names). */
export type ShellRole = LoginRole;

/** What this brain can do, so a client branches on capability, not version. */
export type ShellFeatures = {
  recallV2: boolean;
  /** The tree's custom order: the `custom` sort, `ordered` and `mayOrder` on
   *  a folder page, POST /api/tree/:kind/place. Absent from a brain before it. */
  treeCustomOrder?: boolean;
  /** The Sync service is on. False: hide Email, Contacts and the account
   *  screens (Settings > Accounts, Microsoft, Calendars). Absent from a brain
   *  before it: hide nothing. */
  sync?: boolean;
  /** The edition switches, on or off, by key (mantle docs/editions.md,
   *  "Edition switches"). An edition screen shows only when its key is
   *  true. Absent from a brain before it, and empty on a base box: show no
   *  edition screen. */
  edition?: Record<string, boolean>;
};

export type Shell = {
  role: ShellRole;
  /** The login at the keyboard (the actor), never the anchor account. */
  loginId: string;
  /** Whether this login is the brain's owner (its anchor login): only the
   *  owner's app deletes are purged after 30 days; anyone else's stay in the
   *  trash until the owner deletes them for good. */
  isOwner: boolean;
  /** Always true for a member or a client: onboarding is an admin's. */
  onboarded: boolean;
  features: ShellFeatures;
  /** The generated avatar, from the login's own seed; null = initials. */
  avatar: { style: string; seed: string; parts: unknown } | null;
  /** The uploaded profile photo's cache-buster; null = none. */
  avatarPhotoVersion: string | null;
  /** Items waiting for the admin's approval. Always 0 for a member or a client. */
  pendingApprovals: number;
  /** The login's live workspaces (the switcher). */
  workspaces: ShellWorkspace[];
  /** The Admin areas the login holds. Always [] for a member or a client. */
  areas: WorkspaceArea[];
  /** Append as `?at=` to byte srcs an <img> cannot send a bearer with.
   *  Absent when it could not be minted. */
  assetToken?: string;
  /** The streamed upload cap, in bytes. */
  maxUploadBytes: number;
  /** The box has MANTLE_NO_AUTO_TABLES: an upload in Files makes no Table, so
   *  the upload dock may say a Table comes from Import on the Tables screen.
   *  Absent from a brain before it: no hint. */
  noAutoTables?: boolean;
  displayName: string | null;
  email: string | null;
  /** The login's starred screens. [] when none. An entry is a screen's
   *  href, or `/n/<id>` for a workspace item. */
  navFavorites: string[];
  /** The `/n/<id>` entries of navFavorites that the login can open now,
   *  with what the rail shows. An entry not here is hidden (deleted, or no
   *  longer read). Absent from a brain before it: screens only. */
  navFavoriteItems?: NavFavoriteItem[];
  /** The kinds served as the item tree: the admin tree (/api/tree/:kind) for
   *  an admin, the reader tree for a member or a client. */
  treeKinds: TreeKind[];
  siteName: string | null;
  peerName: string | null;
  colorTheme: string | null;
  fontLogo: string | null;
  fontTitle: string | null;
  fontUi: string | null;
  fontProse: string | null;
  fontSize: string | null;
  fontLogoSize: string | null;
  fontTitleSize: string | null;
  fontProseSize: string | null;
  logoVersion: string | null;
  logoDarkVersion: string | null;
  /** The settings pack's product name (docs/editions.md): the client's name
   *  where the box has no site name. Absent from a brain before the field. */
  productName?: string | null;
};

/** One favorite workspace item, as the rail shows it. */
export type NavFavoriteItem = {
  /** The stored entry: `/n/<id>`. */
  href: string;
  id: string;
  kind: TreeKind;
  title: string;
  /** An emoji or `lucide:<name>`; null = the kind's icon. */
  icon: string | null;
  color: AppTint | null;
};
