/**
 * The item tree, brain side (docs/folder-tree.md): one navigation for every
 * workspace kind. Reads (a folder's page, search, the reader's marks) and
 * writes (folders and moves), with the kind differences kept in one place.
 */
export { READER_TREE_KINDS, TREE_LIVE_KINDS, isTreeLiveKind } from './kinds';
export { ensureKindRoot } from './node-ops';
export { reconcileAppMarks, reconcileAppNav } from './apps-nav';
export {
  NOTES_ASSISTANT_PATH,
  NOTES_AUTO_FILED_PATH,
  ensureNotesAssistantFolder,
  reconcileNotesAutoFiled,
} from './notes-auto-filed';
export { decodeTreeCursor, encodeTreeCursor, type TreeCursor } from './cursor';
export {
  itemsElsewhereIn,
  listTreeFolders,
  listTreeTags,
  loadTreeFolder,
  hasCustomOrder,
  treeFallbackSort,
  searchTree,
  treeCrumbsFor,
  treeFolderById,
  treeItemOrderKey,
  treePageLimit,
  type TreeSearchCover,
} from './read';
export {
  TREE_MARKS_LIST_MAX,
  listTreeMarks,
  recordItemOpened,
  setItemPinned,
  type PinResult,
} from './marks';
export {
  TREE_CHANGED_CHANNEL,
  FOLDER_SHARE_GONE,
  TreeError,
  notifyTreeChanged,
  createTreeFolder,
  deleteTreeFolder,
  moveTreeItems,
  updateTreeFolder,
  mayOrderFolder,
  placeTreeItem,
  TOP_LEVEL_ORDER_REFUSED,
  TreeOrderRefusal,
  type TreeFolderPatch,
  type TreeWriteOpts,
  type TreeMoveResult,
} from './write';
export {
  TreeVisibilityError,
  liftDiff,
  moveFolderDiff,
  moveItemsDiff,
  shareDiff,
  type VisibilityDiff,
} from './visibility';
export { guardFileTo, guardFolderTo, type ConfirmOpts } from './files-guard';
export { navFavoriteItemId, navFavoriteItemsFor } from './favorites';
