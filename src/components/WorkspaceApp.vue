<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { RefreshCw, AlertCircle } from 'lucide-vue-next';
import { useNotes } from '../composables/useNotes';
import { useAuth } from '../composables/useAuth';
import Header from './Header.vue';
import Sidebar from './Sidebar.vue';
import NoteList from './NoteList.vue';
import ImportModal from './ImportModal.vue';
import BackupImportModal from './BackupImportModal.vue';
import LocalSyncModal from './LocalSyncModal.vue';
import MoveModal from './MoveModal.vue';
import NewFolderModal from './NewFolderModal.vue';
import RenameNoteModal from './RenameNoteModal.vue';
import ShortcutsModal from './ShortcutsModal.vue';
import ConfirmModal from './ConfirmModal.vue';
import TimelineView from './TimelineView.vue';
import BookmarksView from './BookmarksView.vue';
import { Folder, Note, Bookmark, BookmarkCategory, BookmarkSearchResultItem } from '../types';
import type { BackupImportResult } from '../utils/serverApi';

const {
  isLoadingWorkspace,
  isRefreshing,
  workspaceError,
  reloadWorkspace,
  userSettings,
  updateUserSetting,
  folders,
  notes,
  bookmarks,
  bookmarkCategories,
  bookmarksCount,
  currentView,
  activeFolderId,
  activeFolder,
  searchQuery,
  isSearching,
  sortField,
  sortOrder,
  filterOptions,
  displayedNotes,
  breadcrumbItems,
  globalSearchResults,
  isImportModalOpen,
  isNewFolderModalOpen,
  targetParentFolderForNew,
  isMoveModalOpen,
  noteToMove,
  notesToMove,
  isRenameNoteModalOpen,
  noteToRename,
  toastMessage,
  // helpers & counts
  frequentFolders,
  isFolderFrequent,
  toggleFrequentFolder,
  addFrequentFolder,
  removeFrequentFolder,
  reorderFrequentFolders,
  getFolderFullPath,
  getFolderAncestors,
  getAllDescendantFolderIds,
  getFolderNoteCount,
  starredNotesCount,
  deletedNotesCount,
  // methods
  showToast,
  selectFolder,
  selectView,
  handleBreadcrumbClick,
  createNewNote,
  createNewMindMap,
  createNewDrawioDiagram,
  openNoteInNewTab,
  updateNote,
  toggleStar,
  moveToTrash,
  restoreFromTrash,
  permanentlyDeleteNote,
  emptyTrash,
  createFolder,
  deleteFolder,
  renameFolder,
  moveFolder,
  toggleFolderCollapse,
  openMoveModal,
  openBatchMoveModal,
  moveNoteToFolder,
  batchMoveNotesToFolder,
  batchToggleStar,
  batchMoveToTrash,
  batchRestoreFromTrash,
  batchPermanentlyDelete,
  batchExportNotes,
  duplicateNote,
  exportNoteAsMarkdown,
  exportAllNotesBackupFromServer,
  importMarkdownFile,
  importMindMapFile,
  importDrawioFile,
  navigateToNoteFromSearch,
  createBookmark,
  updateBookmark,
  toggleBookmarkPin,
  deleteBookmark,
  batchDeleteBookmarks,
  batchMoveBookmarks,
  batchToggleBookmarkPin,
  moveBookmarkToCategory,
  reorderBookmarks,
  toggleBookmarkCategoryCollapse,
  createBookmarkCategory,
  updateBookmarkCategory,
  deleteBookmarkCategory,
} = useNotes();

const {
  currentUser,
  isAuthenticated,
  isLocalSyncModalOpen,
  localCacheSummary,
  openLoginModal,
  openLocalSyncModal,
  closeLocalSyncModal,
  refreshLocalCacheSummary,
  logoutAccount,
} = useAuth();

// Persisted UI preferences (server-side when logged in, local cache when guest)
const isSidebarCollapsed = computed<boolean>(() => userSettings.value.sidebar_collapsed === 'true');
const bookmarkSortModeSetting = computed<string>(
  () => userSettings.value.bookmark_sort_mode || 'custom'
);

function toggleSidebar() {
  updateUserSetting('sidebar_collapsed', String(!isSidebarCollapsed.value));
}

function handleBookmarkSortModeChange(mode: string) {
  updateUserSetting('bookmark_sort_mode', mode);
}

// Confirmation Modal State for Secondary Confirmations
interface ConfirmDialogState {
  isOpen: boolean;
  title: string;
  message: string;
  subMessage?: string;
  confirmText?: string;
  cancelText?: string;
  dangerLevel?: 'danger' | 'warning' | 'info';
  itemType?: 'note' | 'folder' | 'trash' | 'bookmark' | 'bookmarkCategory';
  itemName?: string;
  itemFormat?: 'markdown' | 'mindmap' | string;
  noteCount?: number;
  subFolderCount?: number;
  onConfirm: () => void;
}

const confirmDialog = ref<ConfirmDialogState>({
  isOpen: false,
  title: '',
  message: '',
  onConfirm: () => {},
});

function handlePromptMoveToTrash(noteId: string) {
  const note = notes.value.find((n) => n.id === noteId);
  if (!note) return;
  confirmDialog.value = {
    isOpen: true,
    title: '移入回收站',
    message: `确定要将笔记《${note.title || '无标题笔记'}》移入回收站吗？`,
    subMessage: '移入回收站后，文件将不再出现在当前列表中，但您可以随时在“我的回收站”中查看或还原。',
    confirmText: '移入回收站',
    cancelText: '取消',
    dangerLevel: 'warning',
    itemType: 'note',
    itemName: note.title || '无标题笔记',
    itemFormat: note.format || note.type || 'markdown',
    onConfirm: () => {
      moveToTrash(noteId);
      confirmDialog.value.isOpen = false;
    },
  };
}

function handlePromptPermanentlyDelete(noteId: string) {
  const note = notes.value.find((n) => n.id === noteId);
  if (!note) return;
  confirmDialog.value = {
    isOpen: true,
    title: '彻底删除笔记',
    message: `确定要彻底删除笔记《${note.title || '无标题笔记'}》吗？`,
    subMessage: isAuthenticated.value
      ? '此操作不可撤销，该笔记及其正文内容将从服务器数据库中永久清除且无法找回。'
      : '此操作不可撤销，该笔记及其正文内容将从当前浏览器本地缓存中永久清除且无法找回。',
    confirmText: '彻底删除',
    cancelText: '取消',
    dangerLevel: 'danger',
    itemType: 'note',
    itemName: note.title || '无标题笔记',
    itemFormat: note.format || note.type || 'markdown',
    onConfirm: () => {
      permanentlyDeleteNote(noteId);
      confirmDialog.value.isOpen = false;
    },
  };
}

function handlePromptBatchMoveToTrash(noteIds: string[]) {
  if (!noteIds.length) return;
  confirmDialog.value = {
    isOpen: true,
    title: '批量移入回收站',
    message: `确定要将选中的 ${noteIds.length} 篇笔记移入回收站吗？`,
    subMessage: '移入回收站后，文件将不再出现在当前列表中，但您可以随时在“我的回收站”中查看或还原。',
    confirmText: '移入回收站',
    cancelText: '取消',
    dangerLevel: 'warning',
    itemType: 'note',
    noteCount: noteIds.length,
    onConfirm: () => {
      batchMoveToTrash(noteIds);
      confirmDialog.value.isOpen = false;
    },
  };
}

function handlePromptBatchPermanentlyDelete(noteIds: string[]) {
  if (!noteIds.length) return;
  confirmDialog.value = {
    isOpen: true,
    title: '批量彻底删除',
    message: `确定要彻底删除选中的 ${noteIds.length} 篇笔记吗？`,
    subMessage: isAuthenticated.value
      ? '此操作不可撤销，选中的所有笔记及其正文内容将从服务器数据库中永久清除且无法找回。'
      : '此操作不可撤销，选中的所有笔记及其正文内容将从当前浏览器本地缓存中永久清除且无法找回。',
    confirmText: '彻底删除',
    cancelText: '取消',
    dangerLevel: 'danger',
    itemType: 'note',
    noteCount: noteIds.length,
    onConfirm: () => {
      batchPermanentlyDelete(noteIds);
      confirmDialog.value.isOpen = false;
    },
  };
}

function handlePromptDeleteFolder(folderId: string) {
  const folder = folders.value.find((f) => f.id === folderId);
  if (!folder) return;

  const allDescendants = getAllDescendantFolderIds(folderId);
  const totalNotes = getFolderNoteCount(folderId);

  confirmDialog.value = {
    isOpen: true,
    title: '删除文件夹',
    message: `确定要删除文件夹「${folder.name}」吗？`,
    subMessage: `该操作会将此文件夹${allDescendants.length > 0 ? `及其 ${allDescendants.length} 个子文件夹` : ''}中的所有笔记（共 ${totalNotes} 篇）全部移入回收站。`,
    confirmText: '确认删除',
    cancelText: '取消',
    dangerLevel: 'danger',
    itemType: 'folder',
    itemName: folder.name,
    noteCount: totalNotes,
    subFolderCount: allDescendants.length,
    onConfirm: () => {
      deleteFolder(folderId);
      confirmDialog.value.isOpen = false;
    },
  };
}

function handlePromptEmptyTrash() {
  const trashNotes = notes.value.filter((n) => n.isDeleted);
  if (trashNotes.length === 0) {
    showToast('回收站为空');
    return;
  }

  confirmDialog.value = {
    isOpen: true,
    title: '清空回收站',
    message: '确定要清空回收站中的所有内容吗？',
    subMessage: `回收站内的全部 ${trashNotes.length} 篇笔记将被彻底删除，此操作不可撤销且无法恢复。`,
    confirmText: '清空回收站',
    cancelText: '取消',
    dangerLevel: 'danger',
    itemType: 'trash',
    noteCount: trashNotes.length,
    onConfirm: () => {
      emptyTrash();
      confirmDialog.value.isOpen = false;
    },
  };
}

function handlePromptDeleteBookmark(bm: Bookmark) {
  confirmDialog.value = {
    isOpen: true,
    title: '彻底删除书签',
    message: `确定要删除网站书签「${bm.title}」吗？`,
    subMessage: '书签删除后将直接永久移除，不会进入回收站，且无法恢复。',
    confirmText: '确认直接删除',
    cancelText: '取消',
    dangerLevel: 'danger',
    itemType: 'bookmark',
    itemName: bm.title,
    noteCount: 1,
    onConfirm: () => {
      deleteBookmark(bm.id);
      confirmDialog.value.isOpen = false;
    },
  };
}

function handlePromptBatchDeleteBookmarks(ids: string[]) {
  if (!ids.length) return;
  confirmDialog.value = {
    isOpen: true,
    title: '批量直接删除书签',
    message: `确定要直接删除选中的 ${ids.length} 条网站书签吗？`,
    subMessage: '选中的所有书签将被直接永久移除，不会进入回收站，且无法恢复。',
    confirmText: '确认直接删除',
    cancelText: '取消',
    dangerLevel: 'danger',
    itemType: 'bookmark',
    itemName: `已选中的 ${ids.length} 条网站书签`,
    noteCount: ids.length,
    onConfirm: () => {
      batchDeleteBookmarks(ids);
      confirmDialog.value.isOpen = false;
    },
  };
}

function handlePromptDeleteBookmarkCategory(
  cat: BookmarkCategory,
  bookmarkCount: number,
  subFolderCount = 0
) {
  const hasParent = Boolean(cat.parentId);
  const targetLabel = hasParent ? '上级目录' : '根目录';
  const subParts: string[] = [];
  if (subFolderCount > 0) {
    subParts.push(`该目录下的 ${subFolderCount} 个子目录也将一并直接删除（不进入回收站）`);
  } else {
    subParts.push('目录删除后将直接永久移除，不会进入回收站');
  }
  if (bookmarkCount > 0) {
    subParts.push(`其中的 ${bookmarkCount} 条书签不会丢失，将自动移至${targetLabel}中保留`);
  }

  confirmDialog.value = {
    isOpen: true,
    title: '删除书签目录',
    message: `确定要删除目录「${cat.name}」吗？`,
    subMessage: `${subParts.join('；')}。`,
    confirmText: '确认直接删除',
    cancelText: '取消',
    dangerLevel: 'danger',
    itemType: 'bookmarkCategory',
    itemName: cat.name,
    noteCount: bookmarkCount,
    subFolderCount,
    onConfirm: () => {
      deleteBookmarkCategory(cat.id);
      confirmDialog.value.isOpen = false;
    },
  };
}

const bookmarkInitialCategoryId = ref<string>('all');
const highlightedBookmarkId = ref<string>('');
let highlightTimer: ReturnType<typeof setTimeout> | null = null;

function handleSelectBookmarkSearchResult(item: BookmarkSearchResultItem) {
  bookmarkInitialCategoryId.value = item.bookmark.categoryId || 'all';
  highlightedBookmarkId.value = item.bookmark.id;
  if (highlightTimer) clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => {
    highlightedBookmarkId.value = '';
  }, 2400);
  selectView('bookmarks');
  searchQuery.value = '';
}

// Folder edit / new modal state
const editingFolder = ref<Folder | null>(null);
const isShortcutsModalOpen = ref(false);
const isImportBackupModalOpen = ref(false);

function handleOpenNewFolder(parentFolder?: Folder) {
  editingFolder.value = null;
  targetParentFolderForNew.value = parentFolder || null;
  isNewFolderModalOpen.value = true;
}

function handleOpenRenameFolder(folder: Folder) {
  editingFolder.value = folder;
  targetParentFolderForNew.value = null;
  isNewFolderModalOpen.value = true;
}

function handleFolderSubmit(name: string, parentId?: string | null) {
  if (editingFolder.value) {
    renameFolder(editingFolder.value.id, name);
  } else {
    createFolder(name, parentId);
  }
}

function handleRenameNote(note: Note) {
  noteToRename.value = note;
  isRenameNoteModalOpen.value = true;
}

function handleRenameNoteSubmit(noteId: string, newTitle: string) {
  updateNote(noteId, { title: newTitle });
  showToast('笔记名称已更新');
}

async function handleBatchImport(
  files: { name: string; content: string; folderId: string; format?: string }[]
) {
  let successCount = 0;
  for (const f of files) {
    try {
      if (f.format === 'drawio' || f.name.match(/\.(drawio|drawio\.xml|drawio\.svg|drawio\.png)$/i)) {
        await importDrawioFile(f.name, f.content, f.folderId);
      } else if (f.format === 'mindmap' || f.name.match(/\.(xmind|km|mm)$/i)) {
        await importMindMapFile(f.name, f.content, f.folderId);
      } else {
        await importMarkdownFile(f.name, f.content, f.folderId);
      }
      successCount++;
    } catch (err) {
      console.error('Import failed for file:', f.name, err);
    }
  }
  showToast(
    isAuthenticated.value
      ? `成功导入 ${successCount} 个文件至服务器`
      : `成功导入 ${successCount} 个文件至本地缓存`
  );
}

function handleOpenImportBackup() {
  if (!isAuthenticated.value) {
    openLoginModal('login');
    showToast('请先登录云端账号后再导入服务端全量备份');
    return;
  }
  isImportBackupModalOpen.value = true;
}

async function handleFullBackupImported(result: BackupImportResult) {
  await reloadWorkspace();
  const modeLabel = result.mode === 'replace' ? '覆盖导入完成' : '合并导入完成';
  const parts: string[] = [];
  if (result.foldersCount > 0) parts.push(`${result.foldersCount} 个目录`);
  if (result.notesCount > 0) parts.push(`${result.notesCount} 篇笔记`);
  if (result.bookmarksCount > 0) parts.push(`${result.bookmarksCount} 条书签`);
  const summary = parts.length > 0 ? `：已导入 ${parts.join('、')}` : '';
  const skippedSuffix =
    result.skippedBookmarksCount > 0
      ? `（跳过 ${result.skippedBookmarksCount} 条无效链接书签）`
      : '';
  showToast(`${modeLabel}${summary}${skippedSuffix}`);
}

async function handleLocalSynced(result: BackupImportResult, clearedLocal: boolean) {
  refreshLocalCacheSummary();
  await reloadWorkspace();
  const parts: string[] = [];
  if (result.foldersCount > 0) parts.push(`${result.foldersCount} 个目录`);
  if (result.notesCount > 0) parts.push(`${result.notesCount} 篇笔记`);
  if (result.bookmarksCount > 0) parts.push(`${result.bookmarksCount} 条书签`);
  const summary = parts.length > 0 ? `：已合并 ${parts.join('、')}` : '';
  const suffix = clearedLocal ? '，本地缓存已清理' : '';
  showToast(`本地数据已同步至云端${summary}${suffix}`);
}

function handleLocalCacheCleared() {
  refreshLocalCacheSummary();
  showToast('已清空当前浏览器本地缓存');
}

// Escape key closes open application modals
function handleGlobalKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (isShortcutsModalOpen.value) {
      isShortcutsModalOpen.value = false;
    } else if (isImportBackupModalOpen.value) {
      isImportBackupModalOpen.value = false;
    } else if (isImportModalOpen.value) {
      isImportModalOpen.value = false;
    } else if (isMoveModalOpen.value) {
      isMoveModalOpen.value = false;
    } else if (isNewFolderModalOpen.value) {
      isNewFolderModalOpen.value = false;
    } else if (isRenameNoteModalOpen.value) {
      isRenameNoteModalOpen.value = false;
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeyDown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleGlobalKeyDown);
  if (highlightTimer) clearTimeout(highlightTimer);
});
</script>

<template>
  <div id="fengye-notes-app" class="h-screen w-screen flex flex-col bg-white overflow-hidden text-slate-800 font-sans antialiased">
    <!-- Top Header (Global Search + Refresh + Login / User Menu) -->
    <Header
      v-model:searchQuery="searchQuery"
      :notes-count="notes.filter((n) => !n.isDeleted).length"
      :bookmarks-count="bookmarksCount"
      :search-results="globalSearchResults"
      :is-searching="isSearching"
      :is-refreshing="isRefreshing"
      :active-folder-name="activeFolder?.name"
      :current-user="currentUser"
      :is-authenticated="isAuthenticated"
      :has-local-cache="localCacheSummary.hasData"
      :local-cache-notes-count="localCacheSummary.notesCount + localCacheSummary.trashedNotesCount"
      @select-search-result="navigateToNoteFromSearch"
      @select-bookmark-search-result="handleSelectBookmarkSearchResult"
      @open-import="isImportModalOpen = true"
      @open-import-backup="handleOpenImportBackup"
      @export-all="exportAllNotesBackupFromServer"
      @empty-trash="handlePromptEmptyTrash"
      @open-shortcuts="isShortcutsModalOpen = true"
      @refresh="reloadWorkspace"
      @logout="logoutAccount"
      @open-login="openLoginModal('login')"
      @open-local-sync="openLocalSyncModal()"
    />

    <!-- Initial Workspace Loading / Connection Error State -->
    <div
      v-if="isLoadingWorkspace"
      class="flex-1 flex flex-col items-center justify-center bg-slate-50/50 gap-3 text-slate-500"
    >
      <RefreshCw class="w-6 h-6 text-blue-500 animate-spin" />
      <p class="text-sm font-medium text-slate-600">
        {{ isAuthenticated ? '正在从服务器加载工作区数据...' : '正在加载本地缓存工作区...' }}
      </p>
    </div>

    <div
      v-else-if="workspaceError && folders.length === 0 && notes.length === 0"
      class="flex-1 flex flex-col items-center justify-center bg-slate-50/50 gap-3 px-6 text-center"
    >
      <div class="w-12 h-12 rounded-full bg-rose-50 text-rose-500 flex items-center justify-center">
        <AlertCircle class="w-6 h-6" />
      </div>
      <p class="text-sm font-semibold text-slate-800">服务器连接失败</p>
      <p class="text-xs text-slate-500 max-w-md">{{ workspaceError }}</p>
      <button
        @click="reloadWorkspace"
        class="mt-1 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg shadow-sm transition-colors cursor-pointer flex items-center gap-1.5"
      >
        <RefreshCw class="w-3.5 h-3.5" />
        <span>重新连接</span>
      </button>
    </div>

    <!-- Main Workspace: Sidebar + Content (Notes always open in a new browser tab) -->
    <div v-else class="flex-1 flex overflow-hidden">
      <!-- Left Sidebar -->
      <Sidebar
        :folders="folders"
        :frequent-folders="frequentFolders"
        :is-folder-frequent="isFolderFrequent"
        :get-folder-full-path="getFolderFullPath"
        :get-folder-ancestors="getFolderAncestors"
        :current-view="currentView"
        :active-folder-id="activeFolderId"
        :get-folder-note-count="getFolderNoteCount"
        :starred-count="starredNotesCount"
        :trash-count="deletedNotesCount"
        :bookmarks-count="bookmarksCount"
        :collapsed="isSidebarCollapsed"
        @select-folder="selectFolder"
        @select-view="selectView"
        @open-new-folder="handleOpenNewFolder"
        @rename-folder="handleOpenRenameFolder"
        @delete-folder="handlePromptDeleteFolder"
        @toggle-collapse="toggleFolderCollapse"
        @toggle-frequent-folder="toggleFrequentFolder"
        @add-frequent-folder="addFrequentFolder"
        @remove-frequent-folder="removeFrequentFolder"
        @reorder-frequent-folders="reorderFrequentFolders"
        @move-folder="moveFolder"
        @move-note="moveNoteToFolder"
        @toggle-sidebar="toggleSidebar"
      />

      <!-- Right Main Content Area -->
      <div class="flex-1 flex flex-col min-w-0 overflow-hidden bg-white">
        <TimelineView
          v-if="currentView === 'timeline'"
          :notes="notes"
          :folders="folders"
          :current-view="currentView"
          :breadcrumb-items="breadcrumbItems"
          :get-folder-full-path="getFolderFullPath"
          @open-note="openNoteInNewTab"
          @select-folder="selectFolder"
          @switch-to-table-view="selectView('folder')"
        />

        <BookmarksView
          v-else-if="currentView === 'bookmarks'"
          :bookmarks="bookmarks"
          :categories="bookmarkCategories"
          :initial-category-id="bookmarkInitialCategoryId"
          :highlighted-bookmark-id="highlightedBookmarkId"
          :initial-sort-mode="bookmarkSortModeSetting"
          @update-sort-mode="handleBookmarkSortModeChange"
          @create-bookmark="createBookmark"
          @update-bookmark="updateBookmark"
          @toggle-pin="toggleBookmarkPin"
          @move-bookmark="moveBookmarkToCategory"
          @reorder-bookmarks="reorderBookmarks"
          @request-delete-bookmark="handlePromptDeleteBookmark"
          @request-batch-delete-bookmarks="handlePromptBatchDeleteBookmarks"
          @batch-move-bookmarks="batchMoveBookmarks"
          @batch-toggle-pin="batchToggleBookmarkPin"
          @toggle-category-collapse="toggleBookmarkCategoryCollapse"
          @create-category="createBookmarkCategory"
          @update-category="updateBookmarkCategory"
          @request-delete-category="handlePromptDeleteBookmarkCategory"
          @copy-success="showToast"
        />

        <NoteList
          v-else
          :notes="displayedNotes"
          :breadcrumb-items="breadcrumbItems"
          :current-view="currentView"
          v-model:sort-field="sortField"
          v-model:sort-order="sortOrder"
          v-model:filter-options="filterOptions"
          @breadcrumb-click="handleBreadcrumbClick"
          @open-note="openNoteInNewTab"
          @create-new-note="createNewNote()"
          @create-new-mind-map="createNewMindMap()"
          @create-new-drawio="createNewDrawioDiagram()"
          @open-import="isImportModalOpen = true"
          @toggle-star="toggleStar"
          @move-to-trash="handlePromptMoveToTrash"
          @restore-from-trash="restoreFromTrash"
          @permanently-delete="handlePromptPermanentlyDelete"
          @empty-trash="handlePromptEmptyTrash"
          @open-move-modal="openMoveModal"
          @duplicate-note="duplicateNote"
          @export-note="exportNoteAsMarkdown"
          @rename-note="handleRenameNote"
          @batch-move="(selectedNotes) => openBatchMoveModal(selectedNotes)"
          @batch-toggle-star="(ids) => batchToggleStar(ids)"
          @batch-move-to-trash="handlePromptBatchMoveToTrash"
          @batch-restore-from-trash="batchRestoreFromTrash"
          @batch-permanently-delete="handlePromptBatchPermanentlyDelete"
          @batch-export="batchExportNotes"
        />
      </div>
    </div>

    <!-- Import Files Modal -->
    <ImportModal
      v-if="isImportModalOpen"
      :folders="folders"
      :active-folder-id="activeFolderId"
      @close="isImportModalOpen = false"
      @import-files="handleBatchImport"
    />

    <!-- Full Server Backup Import Modal (v4.0 & legacy v1/v2/v3 compatible) -->
    <BackupImportModal
      v-if="isAuthenticated && isImportBackupModalOpen"
      @close="isImportBackupModalOpen = false"
      @imported="handleFullBackupImported"
    />

    <!-- Post-Login Local Cache to Cloud Sync Confirmation Modal -->
    <LocalSyncModal
      v-if="isAuthenticated && isLocalSyncModalOpen && localCacheSummary.hasData"
      :summary="localCacheSummary"
      :account-name="currentUser?.displayName || currentUser?.username"
      @close="closeLocalSyncModal"
      @synced="handleLocalSynced"
      @cleared="handleLocalCacheCleared"
    />

    <!-- Move Note Modal -->
    <MoveModal
      v-if="isMoveModalOpen && (noteToMove || (notesToMove && notesToMove.length > 0))"
      :note="noteToMove"
      :notes="notesToMove"
      :folders="folders"
      @close="isMoveModalOpen = false"
      @move="moveNoteToFolder"
      @batch-move="batchMoveNotesToFolder"
      @create-folder="createFolder"
    />

    <!-- New / Rename Folder Modal -->
    <NewFolderModal
      v-if="isNewFolderModalOpen"
      :parent-folder="targetParentFolderForNew"
      :initial-name="editingFolder?.name"
      :is-edit="!!editingFolder"
      @close="isNewFolderModalOpen = false"
      @submit="handleFolderSubmit"
    />

    <!-- Rename Note Modal -->
    <RenameNoteModal
      v-if="isRenameNoteModalOpen && noteToRename"
      :note="noteToRename"
      @close="isRenameNoteModalOpen = false"
      @submit="handleRenameNoteSubmit"
    />

    <!-- Secondary Confirmation Dialog -->
    <ConfirmModal
      v-if="confirmDialog.isOpen"
      :title="confirmDialog.title"
      :message="confirmDialog.message"
      :sub-message="confirmDialog.subMessage"
      :confirm-text="confirmDialog.confirmText"
      :cancel-text="confirmDialog.cancelText"
      :danger-level="confirmDialog.dangerLevel"
      :item-type="confirmDialog.itemType"
      :item-name="confirmDialog.itemName"
      :item-format="confirmDialog.itemFormat"
      :note-count="confirmDialog.noteCount"
      :sub-folder-count="confirmDialog.subFolderCount"
      @close="confirmDialog.isOpen = false"
      @confirm="confirmDialog.onConfirm()"
    />

    <!-- Keyboard Shortcuts Guide Modal -->
    <ShortcutsModal
      v-if="isShortcutsModalOpen"
      @close="isShortcutsModalOpen = false"
    />

    <!-- Toast Notification Message -->
    <div
      v-if="toastMessage"
      id="global-toast"
      class="fixed bottom-6 right-6 z-50 bg-slate-900 text-white px-4 py-2 rounded-lg shadow-xl text-xs font-medium flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-150"
    >
      <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
      <span>{{ toastMessage }}</span>
    </div>
  </div>
</template>
