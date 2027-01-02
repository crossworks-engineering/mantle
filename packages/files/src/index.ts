export {
  folderSlugOf,
  slugifyFolder,
  sanitizeFilename,
  dashToLtree,
  ltreeToDash,
  extOf,
  mimeForExt,
  TEXT_EXTS,
  ANYDOC_EXTS,
  MARKUP_EXTS,
  LEGACY_SHEET_EXTS,
  INGESTABLE_EXTS,
  MEDIA_EXTS,
  PREVIEWABLE_MARKDOWN_EXTS,
  EXPORT_REQUIRED_EXTS,
  exportHintForExt,
  MPP_EXTS,
  MPP_EXPORT_HINT,
  parserRouteForExt,
  isVisionImage,
  CAD_EXTS,
  CAD_NAME_PATTERN,
  isCadExt,
  isDrawingExt,
  isEnterpriseDrawingExt,
  extractWeightOfExt,
  extractWeightOfFile,
  BOOK_HEAVY_MIN_BYTES,
  BOOK_HEAVY_MIN_PAGES,
  SOME_FILES_EXTS,
  type CadExt,
  type ExtractWeight,
  type ParserRoute,
} from './slug';

export { isHeic, transcodeImageForVision } from './transcode';

export { parseDocumentBytes } from './parse';

// The text of a file no reader takes: name, type, size, archive entry names.
export {
  defaultFileText,
  isDefaultFileText,
  archiveNames,
  type ArchiveListing,
} from './default-text';

// "Extract contents" of an archive: only a person's ask, never on upload
// (docs/files.md, "Archives").
export {
  ARCHIVE_EXTRACT_KEY,
  ARCHIVE_EXTRACT_STALE_MS,
  archiveExtractBusy,
  archiveExtractOf,
  archiveExtractStatus,
  isExtractableArchiveName,
  runArchiveExtract,
  startArchiveExtract,
  type ArchiveExtractRefusal,
  type ArchiveExtractStamp,
  type ArchiveExtractStarted,
  type ArchiveExtractState,
} from './archive-extract';
export {
  ARCHIVE_EXTRACT_MAX_FILES,
  ARCHIVE_LIMITS,
  archiveKindOfHead,
  EXTRACTABLE_ARCHIVE_EXTS,
  SEALED_ARCHIVE_EXTS,
  type ArchiveKind,
  type ArchiveLimits,
  type EntryRefusal,
} from './archive-read';

// The one client for the parser service (server/parser): every untrusted
// file the brain reads goes through it.
export {
  ParserError,
  isParserError,
  isParserUnavailable,
  parserText,
  parserImages,
  parserGrid,
  parserRasterizePdf,
  parserPdfPageCount,
  parserPdfSplit,
  type PdfWindow,
  parserPdfDrawing,
  parserPdfPieces,
  parserPdfUnlock,
  parserThumbnail,
  parserImageForVision,
  parserExtractAudio,
  parserHealth,
  parserCopies,
  parserFailureKey,
  parserPipelineRun,
  type ParserPipelineStep,
  resetParserFailures,
  withParserScope,
  type ParserErrorCode,
  type ParserFailureCount,
  type ParserFailureLedger,
  type ParserResult,
  type ParserHealth,
  type ParserGrid,
  type PdfPasswordResult,
} from './parser-client';
export { PARSER_COUNTED_CODES } from './parser-wire';
export { keptReaderRun, memoReaderRun, readerRunKey, READER_MEMO_MAX } from './reader-memo';
// Types only: the crop call (parserDwgCrop) is ee code and loads through
// '@mantle/files/parser-cad', so the base index never pulls it in.
export type {
  DwgCrop,
  DwgCropItem,
  DwgCropSpec,
  DwgCrops,
  DwgFrame,
  DgnFacts,
  DwgRender,
  DwgViewItem,
  DwgViewSpec,
  DwgWindow,
} from './ee/parser-cad';

export { MAX_UPLOAD_BYTES, maxStreamedUploadBytes } from './limits';

export {
  emailAttachmentFolders,
  emailAttachmentIds,
  reachesEmailAttachment,
} from './email-attachments';

export {
  filesRoot,
  isFilesPath,
  notAFilesFolder,
  diskPathForLtree,
  diskPathForFile,
  isSafeDiskBasename,
  ltreeForDiskPath,
  FILES_ROOT_LABEL,
  FILES_MAX_FOLDER_DEPTH,
  filesFolderDepth,
  assertFilesFolderDepth,
  clampFilesFolderPath,
} from './paths';

export { fileTooLargeToRead, readFileNodeBytes, loadFileHead } from './file-read';
export { isHtmlBytes, sheetBytesExt } from './sheet-sniff';
export type { FileReadNode, LoadedFileBytes } from './file-read';
export {
  filesRootMounted,
  FILE_DB_NONE_WORDS,
  fileDbNameExists,
  fileDbPaths,
  fileDbRowsPath,
  removeFileDbRows,
  fileDbSqlitePath,
  fileDbsDir,
  fileDbsWritable,
  fileIdsWithDatabase,
  fileSha256Of,
  fileDbWordOf,
  isFileSha256,
  listFileDbFolder,
  readFileDbNone,
  readFileDbNoneStamp,
  readWindowStage,
  removeFileDbEntry,
  removeFileDbNames,
  removeFileDbNamesAfterCommit,
  removeFileDbNone,
  removeOtherFileDbNames,
  removeOtherWindowStages,
  removeWindowStage,
  writeFileDbNone,
  writeWindowStage,
} from './file-dbs';
export type { FileDbNoneWord } from './file-dbs';
export { doclangFileOf, type DoclangFileOf } from './doclang-file-of';
export { doclangPartSql, isDoclangOwnNode } from './doclang-part';
// A missing file database: one rule for the coverage check and the build
// of the missing ones (pipeline_reread `missing`).
export {
  dbExpected,
  fileDbKeyOf,
  fileReadStateKeys,
  fileRowsOfTypes,
  fileWasRead,
  heldDatabaseKeys,
  missesDatabase,
  type FileDbFolder,
  type ReadStateFile,
} from './file-db-missing';
// The pipeline contract and the built-in readers that make a file's
// database (docs/pipelines.md).
export {
  FILE_TABS_WRITE,
  PIPELINE_DESCRIPTION_MAX,
  PIPELINE_API,
  PIPELINE_ASK_FIELDS_MAX,
  PIPELINE_ASK_FIELD_NAME_MAX,
  PIPELINE_ASK_FORM_COLUMNS,
  PIPELINE_ASK_FORM_KINDS,
  PIPELINE_ASK_FORM_ROWS_MAX,
  PIPELINE_ASK_FORM_TEXT_MAX,
  PIPELINE_FORM_PAGES_MAX,
  PIPELINE_ASK_HINT_MAX,
  PIPELINE_ASK_KEY_MAX_CHARS,
  PIPELINE_ASK_LIST_CLASSES,
  PIPELINE_ASK_LIST_MAX,
  PIPELINE_ASK_LIST_TEXT_MAX,
  PIPELINE_ASK_PAGE_MAX,
  PIPELINE_PAGE_NUMBER_MAX,
  PIPELINE_ASK_PICTURE_MAX_BYTES,
  PIPELINE_MANIFEST_FILE,
  PIPELINE_PACKAGE_FILES_MAX,
  PIPELINE_PACKAGE_MAX_BYTES,
  PIPELINE_STEPS_MAX,
  PIPELINE_WINDOW_DEFAULT,
  PIPELINE_WINDOW_MB_MAX,
  PIPELINE_WINDOW_PAGES_MAX,
  PAGES_TAB,
  PAGE_ASK_KEY_PREFIX,
  PAGE_COLUMN,
  PAGE_TEXT_COLUMN,
  VISION_WORKER,
  type PictureAskInput,
  type PipelineAskField,
  type PipelineAskFormKind,
  type PipelineAskFormRow,
  type PipelineAskListClass,
  type PipelineAskListItem,
  type PipelineAskOutput,
  type PipelinePackage,
  type PipelinePackageFile,
  type PipelineCall,
  type PipelineCallAnswer,
  type PipelineInput,
  type PipelineKind,
  type PipelineManifest,
  type PipelineOptionSpec,
  type PipelineRuntime,
  type PipelineSource,
  type PipelineStamp,
  type PipelineStart,
  type PipelineStepRequest,
  type PipelineStepResult,
  type ShapeId,
} from './pipelines/contract';
export {
  BUILTIN_PIPELINES,
  EDITION_PIPELINES,
  builtinsOn,
  PIPELINE_STAMP_KEYS,
  afterMatches,
  asksMaxOf,
  dbExtsOf,
  defaultState,
  isAfterPipeline,
  isAgent,
  isReader,
  isRouter,
  pipelineStampOf,
  readerFor,
  readersByExt,
  roleOf,
  routerFor,
  versionBelow,
  type AfterId,
  type PipelineRole,
  type AfterPipeline,
  type BuiltinId,
  type BuiltinPipeline,
  type ReaderId,
  type RouterPipeline,
  type ReaderPipeline,
} from './pipelines/builtin';
export {
  checkManifest,
  PIPELINE_ID,
  PIPELINE_TIME_MAX_MS,
  type ManifestCheck,
} from './pipelines/manifest-check';
export { checkPackage, packageHash, type PackageCheck } from './pipelines/package-check';
export { DRAFT_WORD, PIPELINE_DRAFTS, ownPackageDir, pipelinesDir } from './pipelines/own-folder';
export {
  afterEntryOf,
  afterEntryIn,
  afterIsCurrent,
  pipelineReadOf,
  readerIsCurrent,
  stampOfMeta,
  withAfterEntry,
  withoutAfterEntry,
  type FileDbSeen,
} from './pipelines/stamp';
export type { SiteProfile } from './pdf-tags';
export { checkOptions, effectiveOptions, optionsHash } from './pipelines/options';
export {
  AFTER_CELL_MAX_CHARS,
  neededOf,
  SHAPES,
  shapesOf,
  type Shape,
  type ShapeTab,
} from './pipelines/shapes';
// The runner of packaged pipelines (docs/pipelines.md, "The runner").
export {
  PIPELINE_KIT,
  PIPELINE_CALLS_MAX,
  PIPELINE_KIND_MAX_CHARS,
  PIPELINE_STATE_MAX_BYTES,
  type FileTabsWriteInput,
  type PipelineStep,
  type StepJob,
} from './pipelines/contract';
export { checkStepResult } from './pipelines/step-check';
export { askPartDoneOf, type AskPart, type AskPartDone } from './pipelines/ask-part';
export { bodyCutLine, tabHeadLine, tabRowLine, tabRowsOf } from './pipelines/tabs-body';
export {
  extractorRefusesFile,
  fileDataExt,
  fileDataListKeys,
  fileDataRefusal,
  fileDataRefusals,
  fileDataRow,
  fileDataRows,
  fileDataRowsIn,
  keyWithoutSearch,
  tableFileFilter,
  tableNamingFile,
  withDataView,
  type FileDataRefusal,
  type FileDataRow,
} from './file-data';
export {
  DATA_FILES_MAX,
  DATA_FILES_UNDER,
  listDataFiles,
  fileDbStateOf,
  withFileStatus,
  type DataFileRow,
  type DataFileState,
} from './file-db-list';
export {
  fileStatusOf,
  ingestOf,
  type FileIngest,
  type FileJob,
  type FileStatus,
} from './file-status';
export {
  READER_VERSIONS,
  anyPipelineOff,
  currentReaderVersion,
  pipelineReadStampOf,
  pipelineVersionsOf,
  readByOf,
  readByStampOf,
  readStampsOf,
  readerKeyOf,
  staleOf,
  type InstalledPipeline,
  type PipelineReadStamp,
  type PipelineVersions,
  type ReadByStamp,
  type ReaderKey,
} from './read-stamp';
export {
  STALE_LIST_DEFAULT,
  STALE_LIST_MAX,
  STALE_LIST_STATES,
  listFilesNeedingAttention,
  parseStaleCursor,
  type StaleListState,
} from './ops/stale';

export {
  ensureRoot,
  ensureDir,
  readFile,
  deleteFile,
  renameFile,
  renameFolder,
  setFolderAside,
  isDiskChaff,
  strayFilesIn,
  diskNamesIn,
  untrackedFilesOnDisk,
  spoolUpload,
  discardSpooled,
  sweepSpool,
  sweepStagedLeftovers,
  STAGED_LEFTOVER_NAME,
  STAGED_LEFTOVER_MIN_AGE_MS,
  spoolDir,
  UploadTooLargeError,
  type SpooledUpload,
} from './disk';

export { scanDiskForMissingFiles, type DiskScan } from './disk-scan';

export {
  SpacesRootUnavailableError,
  spacesRoot,
  spaceThumbsDir,
  spacesRootAvailable,
  spaceDir,
  spaceFilePath,
  foldedFilePath,
  spaceSpoolDir,
  adoptSpooledIntoSpace,
  openSpaceFile,
  readSpaceFile,
  removeSpaceFile,
} from './space-disk';

export {
  DOCS_ROOT_LABEL,
  CHANGELOG_COLLECTION_KEY,
  docsRoot,
  effectiveBrainDepth,
  collectionRoot,
  ltreeForDocPath,
  listMarkdownRelPaths,
  readMarkdownFile,
  isHiddenDocRelPath,
  upsertDocFromDisk,
  deleteDocByRelPath,
  diffDocSets,
  reconcileCollection,
  reconcileEnabledCollections,
  purgeCollection,
  ensureDefaultCollections,
  builtinDocCollections,
  listDocCollections,
  setCollectionEnabled,
  createDocCollection,
  type DiskDoc,
  type ReconcileResult,
} from './docs';

export {
  emptyDerivedCounts,
  derivedBucketForType,
  derivedCountsOf,
  derivedKindSql,
  describeDerivedCounts,
  type DerivedCounts,
} from './derived-counts';

export {
  AUTO_FILED_PATH,
  AUTO_FILED_SLUG,
  AUTO_FILED_SOURCES,
  autoFiledFolderPath,
  autoFiledMonth,
  autoFiledSourcePath,
  ensureAutoFiledFolder,
  ensureExtractedImagesFolder,
  reconcileAutoFiled,
  type AutoFiledReport,
  type AutoFiledSource,
} from './auto-filed';

export { exportFolder, saveExport, type SavedExport } from './export-home';
export {
  isPngBytes,
  listScreenshots,
  PNG_HEADER_BYTES,
  pngDimensions,
  saveScreenshotFile,
  screenshotById,
  screenshotFilename,
  screenshotTooLarge,
  SCREENSHOT_MAX_BYTES,
  SCREENSHOT_MAX_PIXELS,
  SCREENSHOT_MAX_SIDE,
  SCREENSHOT_TAG,
  type SavedScreenshot,
  type Screenshot,
  type ScreenshotSummary,
} from './screenshots';

export {
  ensureFilesRootBranch,
  createFolder,
  ensureFolderPath,
  EXTRACTED_IMAGES_SLUG,
  updateFolderDescription,
  updateFolderLook,
  deleteFolder,
  renameFolderById,
  renamedFolderPath,
  FOLDER_NAME_MAX,
  folderDisplayName,
  listFolders,
  listAllFolders,
  listFoldersWithTrail,
  listAllFoldersWithTrail,
  folderById,
  folderByPath,
  upsertFile,
  readFileById,
  openFileById,
  BYTE_DERIVED_DATA_KEYS,
  keptReadCuts,
  deleteFileById,
  fileDeleteBlock,
  type FileDeleteBlock,
  renameFileById,
  bulkDeleteFiles,
  bulkDeleteGate,
  bulkRefusalOf,
  type BulkDeleteRefusal,
  listFiles,
  listFilesPage,
  FOLDER_FILES_PAGE_MAX,
  listRecentFiles,
  listFilesByExtraction,
  fileById,
  filesByIds,
  syncFileFromDisk,
  deleteFileByPath,
  fileNameTaken,
  FileNameTakenError,
  callerMayEditFolder,
  type FolderRow,
  type FileRow,
} from './ops';
// The files store's overwrite steps (flipThenPlace), for the
// broker's DB tests to drive a race between two writers.
export { overwriteSteps } from './ops/files';
// A drawing check's crop (circuit_verify's evidence files): outside the
// ops barrel's pinned surface.
export { DRAWING_CHECK_PROVENANCE, isDrawingCheckCrop } from './ops/files';
// File history (docs/files.md, "File history"): the versions new bytes keep.
export { FileNameClashError, type FileNameClash } from './ops/files';
export {
  assertMayModerateFile,
  deleteFileVersion,
  FILE_HISTORY_DIR,
  FILE_HISTORY_ORPHAN_DAYS,
  FILE_VERSION_RIGHT_MESSAGE,
  fileHistoryRoot,
  fileVersion,
  fileVersionCounts,
  historyActorNow,
  listFileVersions,
  mayModerateFile,
  purgeOrphanFileHistory,
  withVersions,
  type FileVersion,
  type FileVersionTrigger,
} from './file-history';
export { restoreFileVersion } from './file-history-restore';
export {
  ownIndexingMode,
  privateFileIds,
  privateByFlags,
  flaggedFolders,
  resolveEffectiveIndexing,
  metadataSpineText,
  setIndexingMode,
  type IndexingMode,
  type IndexingSetting,
  type EffectiveIndexing,
} from './indexing';
export {
  isThumbable,
  thumbnailFor,
  deleteThumbnailsFor,
  thumbsRoot,
  THUMB_MAX_DIM,
  VIEW_MAX_DIM,
  imageTypeOf,
} from './thumbnail';
export {
  moveFileById,
  type MoveGuard,
  moveFolderById,
  copyFileById,
  copyFolderById,
  COPY_MAX_FILES,
} from './move-copy';

export type { PdfDrawing, PdfDrawingPage } from './pdf-drawing';
export {
  BOOK_MIN_PAGES,
  IMAGE_PAGE_COVER,
  PDF_KINDS,
  PAGE_KINDS,
  bookOf,
  type PdfKind,
  type PageKind,
  type PageFacts,
} from './pdf-kind';
export {
  CLOCK_COLUMNS,
  PDF_KIND_RULES_VERSION,
  pdfDrawingSheets,
  pdfFileTabOf,
  pdfKindAskFrom,
  pdfKindAskOf,
  pdfKindNote,
  pdfReadPoorer,
  pagesNotReadWhole,
  type PdfDrawingSheets,
  type PdfKindAsk,
  type PdfKindDecision,
} from './pdf-drawing-sheets';
export {
  PAGE_KIND_COLUMNS,
  PAGE_KIND_FROM,
  PAGE_KINDS_NOTE,
  PDF_PAGE_PICTURE,
  PDF_PAGE_PICTURE_BELOW,
  PDF_FORM_KIND,
  PDF_PAGE_ROUTES,
  PDF_PAGE_SAMPLE_MAX_CHARS,
  PDF_PAGE_WINDOW,
  pageKindsAt,
  pageKindsOfRows,
  pageLaneOfKind,
  pageRouteOfKind,
  pdfFrameKindOf,
  pagePictureName,
  pdfPageAskOf,
  pagesWithRows,
  withPageKinds,
  type PdfPageAsk,
  type PdfPageKind,
  type PdfPageLane,
  type PdfPageRoute,
} from './pdf-page-kinds';
export {
  SKETCH_BATCH_PAGES,
  SKETCH_KINDS,
  SKETCH_MAX_PAGES,
  SKETCH_PAGE_CLASSES,
  SKETCH_PROMPT,
  SKETCH_READ_AGAIN,
  SKETCH_TIME_SHARE,
  parsePieceAnswer,
  sketchMarkdown,
  sketchPageNone,
  sketchPageRead,
  sketchPagesNotRead,
  sketchPagesOf,
  type SketchPagePieces,
  type SketchPageRead,
  type SketchRead,
} from './pdf-sketch';
export { TITLE_BLOCK_MM, titleBlockOf, type TitleBlockMm } from './pdf-rows';
export { PDF_MAX_BYTES } from './parser-wire';
export { MAX_EMBEDDED_IMAGES_CEILING, MAX_EMBEDDED_IMAGES_PER_DOC } from './embedded-images';
export { filePreviewsOrNone, pictureOfCurrentBytesSql, type FilePreview } from './file-preview';
export {
  EXTRACTION_STATES,
  extractionOf,
  picturesLeftOut,
  picturesPartsOf,
  picturesStampOf,
  type ExtractionState,
  type FileExtraction,
  type PicturesPart,
  type PicturesParts,
} from './extraction-status';
