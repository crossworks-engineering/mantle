/**
 * @mantle/client-types — wire-shape (JSON) types for the HTTP API, shared by the
 * client components that consume `/api/**` (TanStack Query) and the server code
 * that produces the responses.
 *
 * Pure types: ZERO runtime, ZERO dependencies. That's the whole point — a client
 * component can name a row shape without importing `@mantle/db` (which drags
 * `postgres` into the browser bundle). This is the single source of truth for the
 * frontend/backend contract as screens move to client data-fetching; the
 * server aliases its summary types to these so drift is a type error.
 *
 * This package is the CONTRACT package: subpath
 * modules (`version`, `turn-streaming`, `traces-format`, `types/*`, `lib/*`, …)
 * carry the small dependency-free constants and helpers both sides of the wire
 * share. This root index stays types-only; subpaths may hold runtime code but
 * must remain zero-dependency and browser-safe.
 *
 * Dates are ISO strings here — that's how they cross the wire (JSON has no Date).
 *
 * The 2548 lines this file used to hold are now ./dto/*, split by domain
 * (2026-09-02 audit, tier 3). It changed 102 times in 90 days as one file, so
 * every screen that added a DTO collided with every other. The re-exports below
 * are the whole file: the package's public surface is unchanged, and a new DTO
 * now touches one domain module instead of this one.
 */

export * from './dto/agent-graph';
export * from './dto/auth';
export * from './sso-label';
export * from './dto/agents';
export * from './dto/comms';
export * from './dto/heartbeats';
export * from './dto/turns';
export * from './dto/rows';
export * from './dto/views';
export * from './dto/recall';
export * from './dto/services';
export * from './dto/box-status';
export * from './dto/model-check';
export * from './dto/update-notice';
export * from './dto/fleet-default-model';
export * from './dto/fleet-key-status';
export * from './dto/present-checks';
export * from './task-files';
export * from './task-submissions';
// Types only; ACCESS_LEVELS (runtime) is the `@mantle/client-types/dto/access` subpath.
export type {
  AccessItemView,
  AccessLevel,
  AccessLinkView,
  AccessLoweredView,
  AccessNodeUpdate,
  AccessNodeView,
  AccessSharedVia,
  AccessReadThrough,
  ClientOldLinkAbove,
  ClientReport,
  ClientReportAck,
  ClientReportAckResponse,
  ClientReportItem,
  ClientReportRef,
  MemberItemAuthor,
  SharedLinkRow,
  RetiredClientLinkRow,
} from './dto/access';
export type {
  AdminPrivateListRow,
  AdminSpaceItem,
  AdminSpaceItemRow,
  AdminSpaceList,
  AdminTakenFrom,
  MemberAcceptedItem,
  MemberAcceptedPage,
  MemberAcceptedRow,
  MemberChatMessage,
  MemberChatThread,
  MemberItemFilter,
  MemberItemPill,
  MemberItemRow,
  MemberItemSource,
  MemberItemsPage,
  MemberLibraryItem,
  MemberLibraryKind,
  MemberLibraryPage,
  MemberLibraryRow,
  MemberReviewState,
  MemberSpaceFile,
  MemberSpaceItem,
  MemberSpaceItemBody,
  MemberSpaceItemRow,
  MemberSpaceItemState,
  MemberSpaceList,
  MemberSpaceSharing,
} from './dto/member';
export type {
  AppLauncherFolder,
  MemberAppCard,
  MemberAppList,
  MemberChatArchiveMessage,
  MemberChatPortalThread,
  MemberChatRow,
  MemberChatsResponse,
  MemberHomeApp,
  MemberHomeData,
  WorkspaceHomeData,
} from './dto/member-apps';
export type {
  MemberInviteAccepted,
  MemberInviteCreated,
  MemberInviteList,
  MemberInvitePreview,
  MemberInviteRow,
  MemberInviteState,
} from './dto/member-invites';
export type { MemberMcpClient, MemberMcpConnector, MemberMcpView } from './dto/member-mcp';
export type {
  MessengerAuthorKind,
  MessengerAvatar,
  MessengerConversation,
  MessengerConversationKind,
  MessengerCreateRequest,
  MessengerCreateResponse,
  MessengerDirectoryEntry,
  MessengerDirectoryResponse,
  MessengerFavouriteKind,
  MessengerListResponse,
  MessengerListRow,
  MessengerMention,
  MessengerDeskKind,
  MessengerDeskStatus,
  MessengerMessage,
  MessengerMessageStatus,
  MessengerMessagesResponse,
  MessengerParticipant,
  MessengerParticipantKind,
  MessengerPatchRequest,
  MessengerPreview,
  MessengerReaction,
  MessengerRowKind,
  MessengerSendRequest,
  MessengerSendResponse,
  MessengerStreamEvent,
  MessengerUnreadResponse,
} from './dto/messenger';
export type {
  PeopleListResponse,
  PeoplePresenceResponse,
  PersonAvatar,
  PersonCard,
  PersonPresence,
  PersonPresenceEntry,
  PersonPresenceState,
  PersonResponse,
  PersonStatus,
} from './dto/people';
export type {
  BulkDeleteCascadeResponse,
  BulkDeleteFilesResponse,
  BulkDeleteRefusal,
  FileCascadeDeleteResponse,
  FileDeleteRefusalReason,
  FileDerivedCounts,
} from './dto/file-deletes';
export type {
  FileHistoryResponse,
  FileHistoryRights,
  FileRestoreResponse,
  FileVersion,
  FileVersionTrigger,
  UploadClashResponse,
  UploadExistingFile,
  UploadSkippedResponse,
} from './dto/file-history';
export type {
  PageHistoryResponse,
  PageRestoreResponse,
  PageVersion,
  PageVersionResponse,
} from './dto/page-history';
export type {
  DataFileRow,
  DataFileState,
  DataFilesResponse,
  FileDatabaseLinks,
  FileDatabaseListed,
  FileDatabaseReadBy,
  FileDatabaseResponse,
  FileDatabaseTab,
} from './dto/file-databases';
export type {
  FileDerivedItem,
  FileIngest,
  FileJob,
  FileJobWait,
  FileProcessing,
  FileProcessingExtraction,
  FileStatus,
  FileReadBy,
  FilePipelineRead,
  FileReindexBody,
  FileReindexSkip,
  FileReindexAnswer,
  FileStaleState,
  FileStaleAnswer,
  ArchiveEntryRefusal,
  ArchiveExtractAnswer,
  ArchiveExtractStateName,
  ArchiveExtractView,
} from './dto/file-status';
export { FILE_DERIVED_MAX } from './dto/file-status';
export { FILE_REINDEX_MAX, FILE_STALE_MAX } from './dto/file-status';
export type {
  PipelineList,
  PipelineOptionSpec,
  PipelineRereadBody,
  PipelineProblemCode,
  PipelineRow,
  PipelineRunAnswer,
  PipelineRunBody,
  PipelineRunSkip,
  PipelineSetBody,
  PipelineTestBody,
  PipelineInstallAnswer,
  PipelineInstallBody,
  PipelinePackage,
  PipelinePackageFile,
  PipelineTestResult,
  PipelineVersionCount,
} from './dto/pipelines';

export type { MemberItemKind, ClientItemKind, ClientItemFilter } from './member-kinds';
export type {
  LoginKind,
  LoginRefused,
  LoginRefusedReason,
  PasswordResetRefused,
  SystemUserTargetRefused,
} from './dto/logins';
// Inbound API keys (0232). Types at the root; the runtime ACCESS_KEY_AREAS
// is the `@mantle/client-types/dto/access-keys` subpath.
export type {
  AccessKeyAccess,
  AccessKeyArea,
  AccessKeyCreateInput,
  AccessKeyCreated,
  AccessKeyList,
  AccessKeyRole,
  AccessKeyScopeRefusal,
  AccessKeyStatus,
  AccessKeyView,
  ApiV1Whoami,
} from './dto/access-keys';
export type {
  ClientCodeAvailability,
  ClientCodeRequested,
  ClientCodeSignIn,
  ClientSigninSenderCandidate,
  ClientSigninSender,
  ClientSigninSenderPreview,
  ClientSenderRefusedReason,
  ClientItemSource,
  ClientItemRow,
  ClientAcceptedItem,
  ClientAcceptedBase,
} from './dto/client';

// Types only at the root; the runtime constants (APP_TINTS, limits) are the
// `@mantle/client-types/app-nav` subpath.
export type {
  AppNav,
  AppNavApp,
  AppNavEntry,
  AppNavFolder,
  AppNavItem,
  AppNavResponse,
  AppOpenStat,
  AppTint,
} from './app-nav';

// Types only at the root; the runtime constants (the reserved parameter names)
// are the `@mantle/client-types/app-viewer` subpath.
export type { AppViewer, AppViewerKind } from './app-viewer';

// Types only at the root; the runtime constants (kinds, specs, limits) are the
// `@mantle/client-types/tree` subpath.
export type {
  ClientTreeFolder,
  ClientTreeFolderPage,
  ClientTreeItem,
  ClientTreeSearchResult,
  TreeCrumb,
  TreeFolder,
  TreeFolderPage,
  TreeItem,
  TreeItemState,
  TreeKind,
  TreeKindSpec,
  TreeMarkList,
  TreeMarkView,
  TreeSearchResult,
  TreeShareLevel,
  TreeSort,
  TreeVisibilityChange,
  TreeVisibilityRefusal,
  TreeWorkspaceChange,
} from './tree';
// Role and actor names. Types only; the lists (LOGIN_ROLES,
// HISTORY_ACTORS, RECALL_ACTOR_KINDS) are the `@mantle/client-types/role-names`
// subpath. RecallActorKind comes through ./dto/recall.
export type { HistoryActor, LoginRole } from './role-names';
// Types only; WORKSPACE_AREAS (runtime) is the `@mantle/client-types/dto/workspaces` subpath.
export type {
  AuthWhoami,
  PasswordErrorCode,
  PasswordRule,
  ShellWorkspace,
  ShellWorkspaces,
  Workspace,
  WorkspaceArchivePreview,
  WorkspaceArchiveResponse,
  WorkspaceArea,
  WorkspaceConnectorKind,
  WorkspaceConnectorOption,
  WorkspaceConnectorOptionsResponse,
  WorkspaceCreateBody,
  WorkspaceDetailResponse,
  WorkspaceError,
  WorkspaceErrorCode,
  WorkspaceKind,
  WorkspaceLandingApp,
  WorkspaceListResponse,
  WorkspaceLook,
  WorkspacePatchBody,
  WorkspaceResource,
  WorkspaceResourceAddBody,
  WorkspaceResourceKind,
  WorkspaceResourcePatchBody,
  WorkspaceUser,
  WorkspaceUserAddBody,
  WorkspaceUserPatchBody,
  WorkspaceUserSearchHit,
  WorkspaceUserSearchResponse,
  WorkspaceUsersResponse,
} from './dto/workspaces';
// GET /api/shell: the one shell, for every login.
export type { NavFavoriteItem, Shell, ShellFeatures, ShellRole } from './dto/shell';
// GET and PUT /api/profile/home-desk: the login's Desk, compare-and-set.
export type { HomeDesk, HomeDeskItem, HomeDeskPutBody, HomeDeskState } from './dto/home-desk';
export type {
  GrantAddBody,
  GrantEmbed,
  GrantEmbedSkip,
  GrantEmbedsBody,
  GrantEmbedsResponse,
  GrantError,
  GrantErrorCode,
  GrantMoveBody,
  GrantMoveContentsPreview,
  GrantMoveLeftAlone,
  GrantMovePreviewResponse,
  GrantMoveResponse,
  GrantPatchBody,
  GrantPreviewResponse,
  GrantRow,
  GrantServedRef,
  GrantWorkspaceRef,
  GrantsResponse,
  GrantsWriteResponse,
  ListChips,
  ItemCaps,
  ListWorkspace,
  ListWsEcho,
} from './dto/grants';
// Search across workspaces.
export type {
  ElsewhereCount,
  HitWorkspace,
  HitWorkspaceField,
  SearchApiResponse,
  SearchChunkHit,
  SearchNodeHit,
} from './dto/workspace-hits';
