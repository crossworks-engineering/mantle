export * from './schema/index';
export * from './app-build-rules';
export {
  type Actor,
  type ActorMiss,
  type ActorCheckMode,
  type WriteMode,
  loginActor,
  systemActor,
  systemUnder,
  writeModeOf,
  actorSetting,
  runAsActor,
  runAsSystem,
  runWithoutActor,
  runInActorSlot,
  runReadPathWrite,
  READ_PATH_WRITES,
  type ReadPathWrite,
  currentActor,
  actorCheckMode,
  takeActorMisses,
  takeWriteRoleGaps,
  ActorMissingError,
  SYSTEM_REASON_RE,
} from './actor';
export { adminUserSql } from './admin-user';
export {
  sharedReadsSql,
  sharedReadsAliasSql,
  sharedWorkspacesSql,
  holderWorkspacesSql,
  holderReadsSql,
} from './grant-reads';
export {
  GRANT_DRIFT_SQL,
  WORKSPACES_CHECK_SQL,
  parseWorkspacesCheck,
  runWorkspacesCheck,
  workspacesCheckFindings,
  type WorkspacesCheck,
} from './workspaces-check';
export {
  db,
  systemDb,
  isWriteSql,
  executeWrite,
  executeAsMigrator,
  NotAWriteError,
  type Db,
} from './gateway/handles';
export { closeDb, systemPoolRole, openLoginWritePool } from './gateway/pools';
export {
  bootOidcRow,
  loadOidcRow,
  OIDC_ROW_REREAD_MS,
  rereadOidcRow,
  watchOidcRow,
} from './sso-row';
export {
  withSystemTx,
  NestedSystemTxError,
  systemPoolTxInScope,
  type SystemPoolScope,
  brokerLockTx,
} from './gateway/system-tx';
export {
  withViewer,
  viewerScopeFor,
  loginScopeFor,
  loginScopeColumns,
  seedLoginScope,
} from './gateway/viewer-scope';
export { withScope, withTurnScope, ScopeLostError, readTransaction } from './gateway/scope';
export {
  scopeHoldsAdmin,
  scopeHasArea,
  loginHasArea,
  loginAreas,
  loginHoldsAdmin,
  systemUserTargetRefused,
  moderatorSeatsNow,
  loginActorNow,
} from './gateway/scope-answers';
export {
  withHeads,
  withSubtreeHeads,
  withNodeInsertHeads,
  withNodeMoveHeads,
  withNodeDeleteHeads,
  withWriterHeads,
  folderHeadIds,
  headsOrSpace,
  withSpaceRows,
  onSpaceRows,
  lockMoreHeads,
  withDeadlockRetry,
} from './gateway/heads';
export { afterOuterRollback, afterOuterCommit, inOpenTransaction } from './gateway/role-tx';
export { ACTOR_CHECK_DRIFT_SQL, EDIT_CHECK_DRIFT_SQL } from './gateway/check-mode';
export { adminOrSystemScope } from './gateway/scope-answers';
export { callerHasArea, callerHasAreaBound } from './gateway/caller-area';
export { appRunMoveChangesReaders } from './app-run-move';
export {
  appHeldBeyondAdmin,
  appRunWriter,
  inAppRunWrite,
  type AppRunWriter,
} from './gateway/viewer-scope';
export { CHECK_FLOOR_SQL, checkFloorWarning, type CheckFloorRow } from './check-floor';
export { readSql, NotReadSqlError } from './read-sql';
export { readOnlyTransaction } from './read-only-tx';
export {
  currentScope,
  isSystemScope,
  SCOPE_AREAS,
  type ScopeArea,
  currentWorkspaceScope,
  scopeLeftForSystem,
  systemWork,
  withoutLeftScope,
  currentTurnStamp,
  withTurnStamp,
  isUnscoped,
  inTurnScope,
  inScopeTransaction,
  currentSpaceScope,
  readsDrafts,
  asSystem,
  AS_SYSTEM_TURN_REASONS,
  AS_SYSTEM_OTHER_REASONS,
  TurnScopeExitError,
  type AsSystemReason,
  onFullSystemRoute,
  FULL_ROUTE_SPOTS,
  type FullRouteSpot,
  WORKSPACE_SYSTEM_REASONS,
  type WorkspaceSystemReason,
  SYSTEM_DB_MODULES,
  assertSystemDbCaller,
  afterCommit,
  afterRollback,
  viewerRoleName,
  type SpaceScope,
  type ScopeKind,
  type WorkspaceScope,
  type ViewerFor,
  type CurrentScope,
  type TurnStamp,
  runInRequestSlot,
  withRequestScopeMemo,
  hasRequestSlot,
  enterRequestScope,
  noteRequestSystem,
  setRequestActor,
  requestWriteScope,
  withSystemPoolInWriteScope,
  noteRequestCreateHome,
  withCreateHome,
  currentCreateHome,
  type CreateHome,
  noteRequestSystemWrite,
  requestSystemWrites,
  noteRequestOwnRule,
  noteOwnRuleSystemRead,
  ownRuleSystemReads,
  currentRequestOutcome,
  currentRequestMode,
  narrowsWorkspaceScope,
  type RequestScopeMode,
  type RequestOutcome,
} from './viewer';
export { systemStep, type StepItems, type SystemStep } from './system-step';
export { firstOwnerSwitch, type FirstOwnerSwitchRow } from './first-owner-exit';
export { nameTaken, snapshotBytesUsed, type TakenName } from './brain-answers';
export {
  folderTrail,
  folderTrailSql,
  textArraySql,
  trailForCaller,
  type TrailAsk,
  type TrailFolder,
} from './folder-trail';
export { ensureViewerRoles } from './viewer-roles';
export {
  assistantWorkspaceIds,
  claimElevatedPendingCall,
  elevatedCallWorkspace,
  elevatedPendingCall,
  liveWorkspaceIds,
  pendingCallToDecide,
  rejectElevatedPendingCall,
} from './pending-elevated';
export {
  insertConversationRow,
  settleConversationRow,
  supersedeConversationTurn,
  threadLoginFor,
  ThreadLoginMismatchError,
  type ConversationExecutor,
  type ConversationOutcome,
} from './conversation-writes';
export {
  decidePendingCall,
  parkPendingCall,
  revertPendingCall,
  settlePendingCall,
  unclaimPendingCall,
  type PendingSettle,
} from './pending-calls';
export {
  registerCallAudit,
  startCallAudit,
  stopCallAudit,
  callAuditStarted,
  callAuditsSettled,
  markCallAudited,
  auditAct,
  type AuditedCall,
  type AuditRowParts,
  type CallAuditSpec,
  type CallAuditRow,
} from './call-audit';
export {
  recordMcpCall,
  noteMcpCallLost,
  setMcpCallWriter,
  mcpCallLogStats,
  mcpCallsSettled,
  listMcpCalls,
  MCP_SESSION_GAP_MINUTES,
  MCP_SESSION_DUE_CHANNEL,
  MCP_SESSION_DIGEST_VIAS,
  opensNewMcpSession,
  MCP_CALL_LOG_MAX_IN_FLIGHT,
  type McpCallEntry,
  type McpCallFilter,
} from './mcp-call-log';
export {
  queryAuditTrail,
  queryAuditLog,
  queryMcpTrail,
  AUDIT_PAGE_SIZE,
  type AuditTrailSource,
  type AuditQueryParams,
  type AuditRowDto,
  type McpTrailRowDto,
  type AuditQueryResult,
} from './audit-trail';
export {
  UI_RESULT_CHANNEL,
  openUiCall,
  readUiCall,
  answerUiCall,
  uiAnswerMiss,
  expireTurnUiCalls,
  clearTurnUiCalls,
  UI_CALLS_RETENTION_HOURS,
  type OpenUiCall,
  type UiAnswer,
  type UiAnswerOutcome,
} from './ui-calls';
export {
  GATEWAY_SLUG_RE,
  GATEWAY_METHODS,
  checkGatewayService,
  upstreamRefusal,
  pathPrefixRefusal,
  listGatewayServices,
  getGatewayService,
  saveGatewayService,
  setGatewayService,
  type GatewayMethod,
  type GatewayServiceInput,
  type GatewayServicePatch,
  type GatewayServiceValues,
} from './service-gateway';
export {
  GATEWAY_CALLS_RETENTION_DAYS,
  GATEWAY_CALL_BATCH_MAX,
  gatewayCallBatch,
  insertGatewayCalls,
  reapGatewayCalls,
  listGatewayCalls,
  gatewayCallCounts,
  type GatewayCallEntry,
} from './service-gateway-calls';
export {
  SERVICE_STATE_SERVICE_RE,
  SERVICE_STATE_KEY_RE,
  SERVICE_STATE_MAX_BYTES,
  SERVICE_STATE_LIST_MAX,
  getServiceState,
  listServiceState,
  putServiceState,
  deleteServiceState,
} from './service-state';
export {
  SYNC_ITEMS_PAGE_MAX,
  type SyncItem,
  listSyncItems,
  getSyncItem,
  putSyncItem,
  deleteSyncItems,
  deleteSyncSource,
  syncItemsUseNode,
} from './sync-items';
export {
  READ_ONLY_CALLER_ERROR,
  GateNotReadyError,
  PreRunSideEffectError,
  assertGateReady,
  currentCaller,
  enterCall,
  gateCallRefusal,
  gateCheck,
  gateLists,
  hasPolicySource,
  lookupPolicy,
  registerNarrower,
  registerPolicySource,
  registerPreRunCheck,
  AccessError,
  mapAccessError,
  readOnlySetView,
  type AccessRefusal,
  type AdminView,
  type CallInput,
  type CallerVia,
  type CreateHomeRule,
  type GateCaller,
  type GatePolicy,
  type GateResult,
  type Narrower,
  type NarrowerName,
  type PolicyRef,
  type PolicyScope,
  type PolicySource,
  type PreRunCheck,
  type PreRunCheckName,
} from './gate';
export {
  createHomeIntent,
  landedIn,
  type CreateAsk,
  type CreateFallback,
  type CreateHomeRefusal,
} from './create-home';
export { copyFileRows, createPartOfFile } from './part-of-file';

export { draftColumn, draftAllowed } from './draft-read';
export {
  CONCURRENT_INDEXES,
  ensureConcurrentIndexes,
  type ConcurrentIndex,
  type ConcurrentIndexOutcome,
} from './concurrent-indexes';
export { ensureTsMatchLeakproof, tsMatchLeakproof, TS_MATCH_SIGNATURE } from './leakproof';
export {
  OWNER_ROLE,
  RUNTIME_ROLE,
  SYSTEM_ROLE,
  RUNTIME_DENIED_FUNCTIONS,
  RUNTIME_SYSTEM_FUNCTIONS,
  RUNTIME_LOCK_SQL,
  revokePgBossRoutines,
  grantPgBossReads,
  DB_ROLE_SQL,
  dbRoleMode,
  dbRoleNote,
  runtimeRoleOn,
  systemDatabaseUrl,
  type DbRoleMode,
  type DbRoleRow,
} from './runtime-role';
export {
  EMAIL_ATTACHMENTS_LABEL,
  EMAIL_ATTACHMENT_MARK,
  emailAttachmentFileSql,
  emailAttachmentSql,
} from './email-attachment';
export {
  ACCESS_MATRIX,
  WORKSPACE_NODE_TYPES,
  applyViewerGrants,
  type TableAccess,
} from './access-matrix';
export { narrowNeedsSpot } from './narrow-writes';
export { NARROW_TABLE_SPOTS, narrowSpotFor, onNarrowSpots } from './narrow-spots';
export { onLoginHoldSpot } from './login-hold';
export { clientHeldFromNarrow, loginHeldFromNarrow } from './gateway/scope-answers';
export { getDefaultWorker, getAgentTtsWorker, bumpWorkerUsage } from './ai-workers-resolve';
export {
  PROBED_SUBJECTS,
  PROVIDER_ALERT_VISIBLE_AFTER_MS,
  PROVIDER_SUBJECTS,
  EXTRACT_BUSY_JOBS,
  countDeadLetteredExtracts,
  countExtractBacklog,
  extractQueueBusy,
  extractQueueBusyOf,
  extractionQueueCounts,
  extractionQueueCountsOrNull,
  type ExtractionQueueCounts,
  extractJobsFor,
  fileJobsFor,
  extractJobWaitOf,
  desktopWaitingRuns,
  type DesktopWaitingRun,
  type ExtractJobWait,
  type ExtractJobState,
  type FileJobs,
  getProviderAlert,
  isAlertShown,
  isProbedSubject,
  listOpenProviderAlerts,
  listProviderAlerts,
  recordProviderFailure,
  recordProviderProbeFailure,
  requestProviderProbeNow,
  resolveProviderAlert,
  setProviderAlertPaused,
  type ProviderFailure,
  type ProviderSubject,
} from './provider-alerts';
export {
  closedRangeEndAfter,
  getChatThread,
  listChatThreads,
  openChatThread,
} from './chat-threads';
export { bumpAgentUsage } from './agents-resolve';
export {
  resolveContextRef,
  CONTEXT_KINDS,
  type ContextKind,
  type ContextRef,
  type ResolvedContextRef,
} from './context-ref-resolve';
export { notifyNodeIngested, notifyNodeIndexed } from './notify';
export {
  ARCHIVE_EXTRACT_CHANNEL,
  archiveExtractOfPayload,
  notifyArchiveExtract,
  PIPELINE_RUN_CHANNEL,
  SUMMARY_KEYS,
  changedFields,
  markContentChanged,
  notifyPipelineRun,
  pipelineRunOfPayload,
  resignalNode,
  type ContentTx,
} from './content-changed';
export {
  PUBLISHED_SUMMARY_MAX_CHARS,
  cleanSummaryText,
  newPublishedSummary,
  planPublishedSummary,
  publishedSummaryIs,
  readPublishedSummary,
  summaryHash,
  summaryToIndex,
  writePublishedSummary,
  type PublishedSummary,
  type PublishedSummaryPlan,
  type PublishedSummarySource,
} from './published-summary';
export {
  dropIndexWork,
  hasSummary,
  hasSummarySql,
  indexWorkIs,
  indexWorkSql,
  parseIndexWork,
  readIndexWork,
  stampHadVector,
} from './index-work';
export {
  FORUM_ARCHIVE_SOURCE,
  TEAM_REQUEST_SOURCE,
  CLIENT_REQUEST_SOURCE,
  REQUEST_SOURCES,
  isExtractExempt,
  extractExemptSql,
  unextractedNodeConds,
  noExtractSinceWriteSql,
  EXTRACT_SKIPPED_KEY,
  TERMINAL_EXTRACT_SKIPS,
  READ_FAILURE_SKIPS,
  FILE_READ_FAILED_CHANNEL,
  FILE_READ_PARTIAL_CHANNEL,
  NOT_READ_NO_MODEL,
  SCAN_WAITS_FOR_DESKTOP,
  extractSkippedStamp,
  extractSkippedSql,
  EXTRACT_PARKED_KEY,
  extractParkedStamp,
  extractParkedSql,
} from './extract-exempt';
export { backfillTerminalSkips, type TerminalSkipBackfill } from './extract-skip-backfill';
export { parkedExtractions, type ParkedExtractions } from './extract-parked';
export { MIGRATION_TAGS } from './migration-tags';
export { llmWorkAllowed } from './llm-guard';
export { OLDER_SUMMARY_LABEL, olderSummaryOf } from './mixed-summaries';
export {
  WRITE_RETRY_AFTER_MS,
  bestEffortWrite,
  forgetWriteRefusals,
  isWriteRefused,
} from './write-refused';
export {
  BUSY_MESSAGE,
  BusyError,
  POOL_BUSY_MESSAGE,
  PoolBusyError,
  busyMessage,
  SAVE_BUSY_MESSAGE,
  withBusyRetry,
  isBusy,
  isPoolBusy,
  isHeadsCheckError,
  isUuidCastError,
  isCheckViolation,
  isUniqueViolation,
  conflictOnUnique,
  isForeignKeyViolation,
  inputOnMissingRef,
  isScopeWriteRefusal,
  editRefusalDetail,
  isHiddenRowsRefusal,
  HIDDEN_ROWS_MESSAGE,
  type EditRefusalDetail,
  pgConstraint,
  pgErrorCode,
  isRefusedRight,
  wsRuleOf,
} from './pg-error';
export { loginDefinerCall, type LoginDefinerScope } from './login-definer';
export {
  snapshotCopyOf,
  isSnapshotCopy,
  assertNotSnapshotCopy,
  SnapshotCopyReadOnlyError,
  SNAPSHOT_COPY_READ_ONLY_MESSAGE,
  SNAPSHOT_COPY_NO_SHARE,
} from './snapshot-copy';
export {
  countUsers,
  resolveSingleOwnerId,
  isBrainOwnerId,
  waitForOwner,
  type WaitForOwnerOpts,
} from './resolve-owner';
export {
  noteRef,
  activeNotes,
  applyPersonaUpdate,
  capNotes,
  dedupeNewNotes,
  MAX_PERSONA_NOTES,
  type PersonaUpdate,
  type PersonaUpdateResult,
} from './persona-notes';
export {
  sql,
  eq,
  ne,
  and,
  or,
  not,
  isNull,
  isNotNull,
  inArray,
  gt,
  gte,
  lt,
  lte,
  like,
  ilike,
  desc,
  asc,
} from 'drizzle-orm';
export { carrySpaceRows, spaceFilesPath, SPACE_FILES_ROOT } from './space-carry';
export { takeShareReadLock, takeShareWriteLock } from './share-lock';
export { liveWorkspace, liveWorkspaceSql, liveWorkspaceText } from './workspace-live';
export {
  advisoryKeySql,
  advisoryXactLock,
  tryAdvisoryXactLock,
  type AdvisoryHash,
  type AdvisoryLockExec,
} from './advisory-lock';
export {
  itemReadByWorkspace,
  nodeAliasHomeIs,
  nodeAliasReadByAnyOf,
  nodeAliasReadByWorkspace,
  nodeAliasReadBy,
  nodeAliasScopeReads,
  nodeReadByWorkspace,
  scopeLacksAdmin,
  scopeReadsItem,
  scopeReadsNodes,
} from './scope-readable';
export {
  factReadsInScopeSql,
  heldBySql,
  holdsAllSql,
  itemHoldersSql,
  itemHoldersTextSql,
  itemHomeSql,
  mayEditInSql,
  mayEditSql,
  mayManageInSql,
  mayManageSql,
  mayModerateSql,
  mayMoveSql,
  mayReadInSql,
  missesAnySql,
  readsInScopeSql,
  snapshotHomeMeta,
  snapshotHomeSql,
  wsArraySql,
} from './item-acl';
export {
  assertItemMove,
  assertItemRight,
  assertManageOrAdmin,
  foldersReadOf,
  itemMoveVerdicts,
  itemWriteRefusal,
  itemWriteRefusalOf,
  itemWriteVerdicts,
  itemNotInScopeError,
  itemNoRightError,
  READ_ONLY_COPY_ERROR,
  type ItemCheckOpts,
  type ItemNeed,
  type ItemWriteRefusal,
} from './item-rights';
export { VAULT_PAIR_MAKER_NO_KEYS, vaultPairRunRefusal } from './vault-pair';
export { refuseHiddenRows } from './hidden-rows';
export {
  SQLITE_SIDECARS,
  STORE_FILE_COLUMNS,
  STORE_NAMES,
  STORE_REFUSED_MESSAGE,
  STORE_SWEEP_BUDGET,
  STORE_SWEEP_GRACE_MS,
  STORE_SWEEP_HOLD_FILE,
  STORE_SWEEP_HOLD_MS,
  STORE_SWEEP_STATE_FILE,
  STORE_TOMBSTONE_GRACE_MS,
  StoreRefusedError,
  flipNeverLanded,
  flipRolledBack,
  flipThenPlace,
  inFlipTransaction,
  isLegacyDraftName,
  markedBefore,
  oneRow,
  relativeTo,
  removeSqliteFile,
  revisionFiles,
  revisionNode,
  revisionTime,
  revisionToken,
  stageThenFlip,
  forgetTombstones,
  storeRows,
  storeTombstones,
  sweepOrphans,
  type RevisionStore,
  type SweptStore,
  type StoreName,
  type SweepOptions,
  type SweepReport,
  type SweepRow,
  type SweepSpec,
} from './store-broker';
// The structure items (gateway/structure-item.ts).
export {
  deleteStructureItems,
  insertStructureItem,
  STRUCTURE_KINDS,
  updateStructureItem,
  type StructureInsert,
  type StructureKind,
  type StructureUpdate,
} from './gateway/structure-item';
// The promotion and assistant delete definers (gateway/spot-definers.ts).
export {
  deleteAgentOnNarrow,
  settlePromotionOnNarrow,
  type AgentDeleteCounts,
} from './gateway/spot-definers';
// The acting-login spot (gateway/acting-login.ts).
export { atActingLogin } from './gateway/acting-login';
// The Control Center's own store is not here: it is an edition's, and it
// loads only on a CC (docs/editions.md, docs/control-center.md). Base keeps
// the making of a ban alone, for SCIM (@mantle/db/control-bans).
