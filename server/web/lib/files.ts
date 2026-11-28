/**
 * Web's view onto the shared file ops in `@mantle/files`. Kept as a
 * thin re-export so the API routes can import from `@/lib/files` (the
 * project convention) while the actual implementation lives in the
 * workspace package so server/mcp can call the same functions.
 */

export {
  ensureFilesRootBranch,
  createFolder,
  updateFolderDescription,
  updateFolderLook,
  renameFolderById,
  deleteFolder,
  listFolders,
  listAllFolders,
  listFoldersWithTrail,
  listAllFoldersWithTrail,
  folderById,
  folderByPath,
  upsertFile,
  readFileById,
  openFileById,
  deleteFileById,
  renameFileById,
  bulkDeleteFiles,
  bulkDeleteGate,
  bulkRefusalOf,
  listFiles,
  listFilesPage,
  FOLDER_FILES_PAGE_MAX,
  listRecentFiles,
  fileById,
  setIndexingMode,
  ltreeToDash,
  type FolderRow,
  type FileRow,
} from '@mantle/files';
