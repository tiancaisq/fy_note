import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import {
  Folder,
  Note,
  Bookmark,
  BookmarkCategory,
  ViewType,
  SortField,
  SortOrder,
  FilterOptions,
  BreadcrumbItem,
  SearchResultItem,
  BookmarkSearchResultItem,
} from '../types';
import { exportToXMind } from '../utils/xmind';
import { parseFreeMindXml } from '../utils/freemind';
import { compareFolders, normalizeFolderOrders, reorderFolder } from '../utils/folderSort';
import {
  normalizeBookmarkUrl,
  extractBookmarkHost,
  deriveTitleFromUrl,
  getDefaultFaviconUrl,
  fetchTargetSiteMetadata,
} from '../utils/bookmarkHelpers';
import { useAuth } from './useAuth';
import {
  storageGetWorkspace as apiGetWorkspace,
  storageGetNoteDetail as apiGetNoteDetail,
  storageCreateNote as apiCreateNote,
  storageUpdateNote as apiUpdateNote,
  storageDuplicateNote as apiDuplicateNote,
  storageDeleteNote as apiDeleteNote,
  storageBatchNotes as apiBatchNotes,
  storageEmptyTrash as apiEmptyTrash,
  storageSearchWorkspace as apiSearchWorkspace,
  storageExportFullBackup as apiExportFullBackup,
  storageSaveFolders as apiSaveFolders,
  storageDeleteFolder as apiDeleteFolder,
  storageSaveFrequentFolders as apiSaveFrequentFolders,
  storageSaveBookmarks as apiSaveBookmarks,
  storageDeleteBookmark as apiDeleteBookmark,
  storageBatchBookmarks as apiBatchBookmarks,
  storageReorderBookmarks as apiReorderBookmarks,
  storageSaveBookmarkCategories as apiSaveBookmarkCategories,
  storageDeleteBookmarkCategory as apiDeleteBookmarkCategory,
  storageSaveUserSetting as apiSaveUserSetting,
} from '../utils/workspaceStorage';

function normalizeBookmarkCategoryOrders(list: BookmarkCategory[]): BookmarkCategory[] {
  const validIds = new Set(list.map((c) => c.id));
  const grouped = new Map<string, BookmarkCategory[]>();

  list.forEach((raw) => {
    const parentId =
      raw.parentId && validIds.has(raw.parentId) && raw.parentId !== raw.id ? raw.parentId : null;
    const key = parentId || '__root__';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push({
      ...raw,
      parentId,
      isOpen: raw.isOpen !== undefined ? Boolean(raw.isOpen) : true,
    });
  });

  const result: BookmarkCategory[] = [];
  grouped.forEach((siblings) => {
    siblings
      .sort(
        (a, b) =>
          (a.order ?? 0) - (b.order ?? 0) || (a.createdAt || '').localeCompare(b.createdAt || '')
      )
      .forEach((cat, idx) => {
        result.push({ ...cat, order: idx + 1 });
      });
  });
  return result;
}

export function useNotes() {
  const { isAuthenticated, currentUser } = useAuth();

  // Dual-mode state: Server SQL DB when authenticated, browser localStorage cache when guest
  const isLoadingWorkspace = ref<boolean>(true);
  const isRefreshing = ref<boolean>(false);
  const workspaceError = ref<string | null>(null);

  const folders = ref<Folder[]>([]);
  const notes = ref<Note[]>([]);
  const bookmarks = ref<Bookmark[]>([]);
  const bookmarkCategories = ref<BookmarkCategory[]>([]);
  const frequentFolderIds = ref<string[]>([]);
  const userSettings = ref<Record<string, string>>({});

  // Track which notes are currently fetching full content from `note_contents`
  const loadingNoteIds = ref<Set<string>>(new Set());
  const inFlightContentFetches = new Map<string, Promise<Note | null>>();

  // Debounced per-note content save timers so rapid typing batches cleanly into PUT /api/notes/:id
  const pendingNoteUpdates = new Map<string, Partial<Note>>();
  const noteSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // View & Navigation state
  const currentView = ref<ViewType>('folder');
  const activeFolderId = ref<string>('');
  const searchQuery = ref<string>('');

  // Sort & Filter
  const sortField = ref<SortField>('createdAt');
  const sortOrder = ref<SortOrder>('desc');
  const filterOptions = ref<FilterOptions>({
    starredOnly: false,
    format: 'all',
  });

  // Modals state
  const isImportModalOpen = ref<boolean>(false);
  const isNewFolderModalOpen = ref<boolean>(false);
  const targetParentFolderForNew = ref<Folder | null>(null);
  const isMoveModalOpen = ref<boolean>(false);
  const noteToMove = ref<Note | null>(null);
  const notesToMove = ref<Note[]>([]);
  const isRenameNoteModalOpen = ref<boolean>(false);
  const noteToRename = ref<Note | null>(null);

  // Toast feedback
  const toastMessage = ref<string | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  function showToast(msg: string) {
    toastMessage.value = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage.value = null;
    }, 2800);
  }

  function formatDateTime(d = new Date()) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function setNoteLoading(noteId: string, loading: boolean) {
    const next = new Set(loadingNoteIds.value);
    if (loading) next.add(noteId);
    else next.delete(noteId);
    loadingNoteIds.value = next;
  }

  function isNoteLoading(noteId: string): boolean {
    return loadingNoteIds.value.has(noteId);
  }

  // Load fresh workspace metadata from server (notes never include full content)
  async function loadWorkspaceFromServer(silent = false) {
    if (!silent) {
      isLoadingWorkspace.value = folders.value.length === 0 && notes.value.length === 0;
    }
    isRefreshing.value = true;
    workspaceError.value = null;

    try {
      const data = await apiGetWorkspace();
      folders.value = normalizeFolderOrders(data.folders || []);
      frequentFolderIds.value = Array.isArray(data.frequentFolderIds) ? data.frequentFolderIds : [];
      bookmarkCategories.value = normalizeBookmarkCategoryOrders(data.bookmarkCategories || []);
      bookmarks.value = Array.isArray(data.bookmarks) ? data.bookmarks : [];
      userSettings.value = data.settings || {};
      notes.value = (data.notes || []).map((meta) => ({
        ...meta,
        contentLoaded: isAuthenticated.value ? false : Boolean(meta.contentLoaded),
      }));

      // Ensure activeFolderId points to a valid folder
      if (!activeFolderId.value || !folders.value.some((f) => f.id === activeFolderId.value)) {
        const firstRoot = folders.value.find((f) => !f.parentId) || folders.value[0];
        activeFolderId.value = firstRoot?.id || '';
      }
    } catch (err: any) {
      workspaceError.value = err?.message || '无法连接服务器，请检查服务状态';
      if (!silent) {
        showToast(workspaceError.value || '加载工作区数据失败');
      }
    } finally {
      isLoadingWorkspace.value = false;
      isRefreshing.value = false;
    }
  }

  async function reloadWorkspace() {
    await flushAllPendingNoteSaves();
    await loadWorkspaceFromServer(false);
    if (!workspaceError.value) {
      showToast(isAuthenticated.value ? '已从服务器刷新最新数据' : '已刷新本地缓存数据');
    }
  }

  // On-demand lazy loader for a single note's content from `note_contents`
  async function loadNoteContent(noteId: string, force = false): Promise<Note | null> {
    const existing = notes.value.find((n) => n.id === noteId);
    if (existing && existing.contentLoaded && !force) {
      return existing;
    }

    const existingPromise = inFlightContentFetches.get(noteId);
    if (existingPromise && !force) {
      return existingPromise;
    }

    const promise = (async () => {
      setNoteLoading(noteId, true);
      try {
        const detail = await apiGetNoteDetail(noteId);
        const idx = notes.value.findIndex((n) => n.id === noteId);
        if (idx !== -1) {
          notes.value[idx] = {
            ...notes.value[idx],
            ...detail,
            contentLoaded: true,
          };
          return notes.value[idx];
        } else {
          const full = { ...detail, contentLoaded: true };
          notes.value.unshift(full);
          return full;
        }
      } catch (err: any) {
        showToast(err?.message || '加载笔记正文失败');
        return null;
      } finally {
        setNoteLoading(noteId, false);
        inFlightContentFetches.delete(noteId);
      }
    })();

    inFlightContentFetches.set(noteId, promise);
    return promise;
  }

  async function updateUserSetting(key: string, value: string) {
    userSettings.value = { ...userSettings.value, [key]: value };
    try {
      await apiSaveUserSetting(key, value);
    } catch (err) {
      console.warn('Failed to save user setting on server:', err);
    }
  }

  let eventChannel: BroadcastChannel | null = null;
  let lastAutoRefreshAt = 0;

  function triggerSilentRefresh() {
    const now = Date.now();
    if (now - lastAutoRefreshAt < 1200) return;
    lastAutoRefreshAt = now;
    loadWorkspaceFromServer(true);
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      triggerSilentRefresh();
    }
  }

  function handleWindowStorage(e: StorageEvent) {
    if (!isAuthenticated.value && e.key === 'fengye_guest_workspace_v1') {
      loadWorkspaceFromServer(true);
    }
  }

  function clearPendingNoteSaveTimers() {
    noteSaveTimers.forEach((timer) => clearTimeout(timer));
    noteSaveTimers.clear();
    pendingNoteUpdates.clear();
    inFlightContentFetches.clear();
  }

  // Strictly isolate workspace state whenever auth identity changes (guest <-> logged-in user)
  watch(
    () => currentUser.value?.id || '',
    async (nextUid, prevUid) => {
      if (nextUid === prevUid) return;
      clearPendingNoteSaveTimers();
      folders.value = [];
      notes.value = [];
      bookmarks.value = [];
      bookmarkCategories.value = [];
      frequentFolderIds.value = [];
      userSettings.value = {};
      serverSearchNotes.value = [];
      serverSearchBookmarks.value = [];
      activeFolderId.value = '';
      workspaceError.value = null;
      await loadWorkspaceFromServer(false);
    }
  );

  onMounted(async () => {
    await loadWorkspaceFromServer(false);
    lastAutoRefreshAt = Date.now();

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        eventChannel = new BroadcastChannel('fengye-notes-events');
        eventChannel.onmessage = (event: MessageEvent) => {
          const msgType = event?.data?.type;
          if (msgType === 'auth-login' || msgType === 'auth-logout') return;
          triggerSilentRefresh();
        };
      }
    } catch {
      eventChannel = null;
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('storage', handleWindowStorage);
  });

  onUnmounted(() => {
    flushAllPendingNoteSaves();
    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
    if (searchAbortController) searchAbortController.abort();
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('storage', handleWindowStorage);
    try {
      eventChannel?.close();
    } catch {
      // ignore
    }
  });

  // ==========================================
  // Folder Hierarchy Helpers
  // ==========================================
  const firstRootFolderId = computed<string>(() => {
    const root = folders.value.find((f) => !f.parentId);
    return root?.id || folders.value[0]?.id || '';
  });

  const activeFolder = computed(() => {
    const found = folders.value.find((f) => f.id === activeFolderId.value);
    if (found) return found;
    const root = folders.value.find((f) => !f.parentId);
    return root || folders.value[0] || null;
  });

  function getFolderAncestors(folderId: string): Folder[] {
    const ancestors: Folder[] = [];
    const validIds = new Set(folders.value.map((f) => f.id));
    const firstId = firstRootFolderId.value;
    const visited = new Set<string>();

    let curr = folders.value.find((f) => f.id === folderId);
    if (!curr) {
      if (firstId) {
        const firstF = folders.value.find((f) => f.id === firstId);
        if (firstF) return [firstF];
      }
      return [];
    }

    while (curr && !visited.has(curr.id)) {
      visited.add(curr.id);
      ancestors.unshift(curr);
      if (curr.parentId) {
        if (validIds.has(curr.parentId)) {
          curr = folders.value.find((f) => f.id === curr!.parentId);
        } else {
          if (firstId && curr.id !== firstId) {
            const firstFolderObj = folders.value.find((f) => f.id === firstId);
            if (firstFolderObj && !visited.has(firstFolderObj.id)) {
              ancestors.unshift(firstFolderObj);
            }
          }
          break;
        }
      } else {
        break;
      }
    }
    return ancestors;
  }

  function getFolderFullPath(folderId: string): string {
    const validIds = new Set(folders.value.map((f) => f.id));
    const firstId = firstRootFolderId.value;
    if (!folderId || !validIds.has(folderId)) {
      if (firstId) {
        const firstF = folders.value.find((f) => f.id === firstId);
        return ['我的笔记', firstF?.name || ''].filter(Boolean).join(' > ');
      }
      return '我的笔记';
    }
    const ancestors = getFolderAncestors(folderId);
    if (ancestors.length === 0) return '我的笔记';
    return ['我的笔记', ...ancestors.map((a) => a.name)].join(' > ');
  }

  function getSubFolders(parentId: string | null = null): Folder[] {
    const validIds = new Set(folders.value.map((f) => f.id));
    const firstId = firstRootFolderId.value;

    if (!parentId) {
      return folders.value.filter((f) => !f.parentId).sort(compareFolders);
    }

    return folders.value
      .filter((f) => {
        if (f.parentId === parentId) return true;
        if (parentId === firstId && f.parentId && !validIds.has(f.parentId) && f.id !== firstId) {
          return true;
        }
        return false;
      })
      .sort(compareFolders);
  }

  function getAllDescendantFolderIds(folderId: string): string[] {
    const directChildren = getSubFolders(folderId);
    let ids: string[] = directChildren.map((c) => c.id);
    directChildren.forEach((c) => {
      ids = ids.concat(getAllDescendantFolderIds(c.id));
    });
    return ids;
  }

  const getFolderNoteCount = (folderId: string) => {
    const firstId = firstRootFolderId.value;
    const validIds = new Set(folders.value.map((f) => f.id));
    const allFolderIds = [folderId, ...getAllDescendantFolderIds(folderId)];

    return notes.value.filter((n) => {
      if (n.isDeleted) return false;
      if (allFolderIds.includes(n.folderId)) return true;
      if (folderId === firstId && (!n.folderId || !validIds.has(n.folderId))) {
        return true;
      }
      return false;
    }).length;
  };

  const getDirectFolderNoteCount = (folderId: string) => {
    const firstId = firstRootFolderId.value;
    const validIds = new Set(folders.value.map((f) => f.id));

    return notes.value.filter((n) => {
      if (n.isDeleted) return false;
      if (n.folderId === folderId) return true;
      if (folderId === firstId && (!n.folderId || !validIds.has(n.folderId))) {
        return true;
      }
      return false;
    }).length;
  };

  const starredNotesCount = computed(() => notes.value.filter((n) => n.isStarred && !n.isDeleted).length);
  const deletedNotesCount = computed(() => notes.value.filter((n) => n.isDeleted).length);
  const bookmarksCount = computed(() => bookmarks.value.length);

  function getBookmarkCategoryName(categoryId: string): string {
    if (!categoryId) return '未分类';
    const found = bookmarkCategories.value.find((c) => c.id === categoryId);
    return found ? found.name : '未分类';
  }

  // ==========================================
  // Frequent Folders (Server-Persisted)
  // ==========================================
  const frequentFolders = computed<Folder[]>(() => {
    return frequentFolderIds.value
      .map((id) => folders.value.find((f) => f.id === id))
      .filter((f): f is Folder => Boolean(f));
  });

  function isFolderFrequent(folderId: string): boolean {
    return frequentFolderIds.value.includes(folderId);
  }

  async function persistFrequentFolders() {
    try {
      const saved = await apiSaveFrequentFolders(frequentFolderIds.value);
      frequentFolderIds.value = saved;
    } catch (err: any) {
      showToast(err?.message || '保存常用目录失败');
    }
  }

  function toggleFrequentFolder(folderId: string) {
    const idx = frequentFolderIds.value.indexOf(folderId);
    const targetFolder = folders.value.find((f) => f.id === folderId);
    if (idx !== -1) {
      frequentFolderIds.value.splice(idx, 1);
      showToast(`已从常用目录移除 "${targetFolder?.name || '文件夹'}"`);
    } else {
      frequentFolderIds.value.push(folderId);
      showToast(`已将 "${targetFolder?.name || '文件夹'}" 固定到常用目录`);
    }
    persistFrequentFolders();
  }

  function addFrequentFolder(folderId: string) {
    if (frequentFolderIds.value.includes(folderId)) return;
    const targetFolder = folders.value.find((f) => f.id === folderId);
    frequentFolderIds.value.push(folderId);
    showToast(`已将 "${targetFolder?.name || '文件夹'}" 固定到常用目录`);
    persistFrequentFolders();
  }

  function removeFrequentFolder(folderId: string) {
    const idx = frequentFolderIds.value.indexOf(folderId);
    if (idx === -1) return;
    const targetFolder = folders.value.find((f) => f.id === folderId);
    frequentFolderIds.value.splice(idx, 1);
    showToast(`已从常用目录移除 "${targetFolder?.name || '文件夹'}"`);
    persistFrequentFolders();
  }

  function reorderFrequentFolders(fromIndex: number, toIndex: number) {
    if (
      fromIndex < 0 ||
      fromIndex >= frequentFolderIds.value.length ||
      toIndex < 0 ||
      toIndex >= frequentFolderIds.value.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const next = [...frequentFolderIds.value];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    frequentFolderIds.value = next;
    persistFrequentFolders();
  }

  // ==========================================
  // Breadcrumbs & Filtered Note List
  // ==========================================
  const breadcrumbItems = computed<BreadcrumbItem[]>(() => {
    if (currentView.value === 'starred') {
      return [
        { id: 'root', label: '我的笔记', clickable: true, view: 'folder' },
        { id: 'starred', label: '标星文件', clickable: false },
      ];
    }
    if (currentView.value === 'trash') {
      return [
        { id: 'root', label: '我的笔记', clickable: true, view: 'folder' },
        { id: 'trash', label: '回收站', clickable: false },
      ];
    }
    if (currentView.value === 'timeline') {
      return [
        { id: 'root', label: '我的笔记', clickable: true, view: 'folder' },
        { id: 'timeline', label: '时间线', clickable: false },
      ];
    }
    if (currentView.value === 'bookmarks') {
      return [
        { id: 'root', label: '我的笔记', clickable: true, view: 'folder' },
        { id: 'bookmarks', label: '网站书签', clickable: false },
      ];
    }

    const items: BreadcrumbItem[] = [
      { id: 'root', label: '我的笔记', clickable: true, view: 'folder' },
    ];
    if (activeFolderId.value) {
      const ancestors = getFolderAncestors(activeFolderId.value);
      ancestors.forEach((folder, idx) => {
        items.push({
          id: folder.id,
          label: folder.name,
          folderId: folder.id,
          clickable: idx < ancestors.length - 1,
        });
      });
    }
    return items;
  });

  const displayedNotes = computed(() => {
    let list = notes.value;
    const firstId = firstRootFolderId.value;
    const validFolderIds = new Set(folders.value.map((f) => f.id));

    if (currentView.value === 'trash') {
      list = list.filter((n) => n.isDeleted);
    } else if (currentView.value === 'starred') {
      list = list.filter((n) => !n.isDeleted && n.isStarred);
    } else if (currentView.value === 'folder') {
      const targetId = activeFolderId.value || firstId;
      list = list.filter((n) => {
        if (n.isDeleted) return false;
        if (n.folderId === targetId) return true;
        if (targetId === firstId && (!n.folderId || !validFolderIds.has(n.folderId))) {
          return true;
        }
        return false;
      });
    } else {
      list = list.filter((n) => !n.isDeleted);
    }

    if (filterOptions.value.starredOnly && currentView.value !== 'trash') {
      list = list.filter((n) => n.isStarred);
    }

    if (filterOptions.value.format && filterOptions.value.format !== 'all') {
      list = list.filter((n) => (n.format || n.type || 'markdown') === filterOptions.value.format);
    }

    if (filterOptions.value.tag) {
      const tag = filterOptions.value.tag;
      list = list.filter((n) => n.tags.includes(tag));
    }

    return [...list].sort((a, b) => {
      const field = sortField.value;
      const dir = sortOrder.value === 'asc' ? 1 : -1;
      if (field === 'title') {
        return a.title.localeCompare(b.title, 'zh-CN') * dir;
      }
      const valA = a[field] || '';
      const valB = b[field] || '';
      return valA.localeCompare(valB) * dir;
    });
  });

  // ==========================================
  // Server-Side Full-Text SQL Search (Zero client content download!)
  // ==========================================
  const isSearching = ref<boolean>(false);
  const serverSearchNotes = ref<Array<{ note: Note; matchedContentSnippet?: string }>>([]);
  const serverSearchBookmarks = ref<Bookmark[]>([]);
  let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let searchAbortController: AbortController | null = null;

  watch(searchQuery, (raw) => {
    const q = (raw || '').trim();
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (searchAbortController) {
      searchAbortController.abort();
      searchAbortController = null;
    }

    if (!q) {
      serverSearchNotes.value = [];
      serverSearchBookmarks.value = [];
      isSearching.value = false;
      return;
    }

    isSearching.value = true;
    searchDebounceTimer = setTimeout(async () => {
      const controller = new AbortController();
      searchAbortController = controller;
      try {
        const res = await apiSearchWorkspace(q, controller.signal);
        if (controller.signal.aborted) return;
        serverSearchNotes.value = res.notes || [];
        serverSearchBookmarks.value = res.bookmarks || [];
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          console.warn('Server search failed:', err);
        }
      } finally {
        if (!controller.signal.aborted) {
          isSearching.value = false;
        }
      }
    }, 220);
  });

  const globalSearchResults = computed(() => {
    const q = searchQuery.value.trim();
    if (!q) {
      return {
        currentFolderMatches: [] as SearchResultItem[],
        otherMatches: [] as SearchResultItem[],
        bookmarkMatches: [] as BookmarkSearchResultItem[],
        totalCount: 0,
      };
    }

    const currentFolderSubIds = activeFolderId.value
      ? new Set([activeFolderId.value, ...getAllDescendantFolderIds(activeFolderId.value)])
      : new Set<string>();

    const currentFolderMatches: SearchResultItem[] = [];
    const otherMatches: SearchResultItem[] = [];

    for (const hit of serverSearchNotes.value) {
      const isCurrentFolder =
        currentView.value === 'folder' && currentFolderSubIds.has(hit.note.folderId);
      const item: SearchResultItem = {
        note: hit.note,
        folderPath: getFolderFullPath(hit.note.folderId),
        isCurrentFolder,
        matchedContentSnippet: hit.matchedContentSnippet,
      };
      if (isCurrentFolder) currentFolderMatches.push(item);
      else otherMatches.push(item);
    }

    const bookmarkMatches: BookmarkSearchResultItem[] = serverSearchBookmarks.value.map((bm) => ({
      bookmark: bm,
      categoryName: getBookmarkCategoryName(bm.categoryId),
      host: extractBookmarkHost(bm.url),
    }));

    return {
      currentFolderMatches,
      otherMatches,
      bookmarkMatches,
      totalCount: currentFolderMatches.length + otherMatches.length + bookmarkMatches.length,
    };
  });

  // ==========================================
  // Navigation Actions
  // ==========================================
  function selectFolder(folderId: string) {
    activeFolderId.value = folderId;
    currentView.value = 'folder';
  }

  function selectView(view: ViewType) {
    currentView.value = view;
  }

  function handleBreadcrumbClick(item: BreadcrumbItem) {
    if (!item.clickable) return;
    if (item.folderId) {
      selectFolder(item.folderId);
    } else if (item.view) {
      if (item.view === 'folder' && firstRootFolderId.value) {
        selectFolder(firstRootFolderId.value);
      } else {
        selectView(item.view);
      }
    }
  }

  async function resolveTargetFolderId(folderId?: string): Promise<string> {
    if (folderId && folders.value.some((f) => f.id === folderId)) {
      return folderId;
    }
    if (activeFolderId.value && folders.value.some((f) => f.id === activeFolderId.value)) {
      return activeFolderId.value;
    }
    if (firstRootFolderId.value) {
      return firstRootFolderId.value;
    }
    if (folders.value.length > 0) {
      return folders.value[0].id;
    }

    // Create default root folder on server if none exist
    const nowStr = formatDateTime();
    const defaultFolder: Folder = {
      id: 'folder-' + Date.now(),
      name: '我的笔记',
      parentId: null,
      order: 1,
      isOpen: true,
      createdAt: nowStr,
      updatedAt: nowStr,
      updatedAtMs: Date.now(),
    };
    const saved = await apiSaveFolders([defaultFolder]);
    const finalFolder = saved[0] || defaultFolder;
    folders.value.push(finalFolder);
    activeFolderId.value = finalFolder.id;
    return finalFolder.id;
  }

  // ==========================================
  // Notes Open / Create (Directly in New Browser Tab)
  // ==========================================
  function openUrlInNewBrowserTab(targetUrl: string) {
    const a = document.createElement('a');
    a.href = targetUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function getNoteOpenUrl(noteId: string): string {
    const origin = window.location.origin;
    const pathname = window.location.pathname;
    return `${origin}${pathname}?noteId=${encodeURIComponent(noteId)}`;
  }

  function getNewNoteOpenUrl(format: 'markdown' | 'mindmap' | 'drawio', folderId?: string): string {
    const origin = window.location.origin;
    const pathname = window.location.pathname;
    const resolvedFolderId =
      (folderId && folders.value.some((f) => f.id === folderId) ? folderId : '') ||
      (activeFolderId.value && folders.value.some((f) => f.id === activeFolderId.value)
        ? activeFolderId.value
        : '') ||
      firstRootFolderId.value ||
      folders.value[0]?.id ||
      '';
    const params = new URLSearchParams({ newNote: format });
    if (resolvedFolderId) {
      params.set('folderId', resolvedFolderId);
    }
    return `${origin}${pathname}?${params.toString()}`;
  }

  function openNoteInNewTab(note: Note) {
    if (!note || note.isDeleted) return;
    openUrlInNewBrowserTab(getNoteOpenUrl(note.id));
  }

  function createNewNote(_title = '无标题笔记', folderId?: string) {
    openUrlInNewBrowserTab(getNewNoteOpenUrl('markdown', folderId));
  }

  function createNewMindMap(_title = '无标题思维导图', folderId?: string) {
    openUrlInNewBrowserTab(getNewNoteOpenUrl('mindmap', folderId));
  }

  function createNewDrawioDiagram(
    _title = '无标题图表',
    folderId?: string,
    _templateId = 'flowchart'
  ) {
    openUrlInNewBrowserTab(getNewNoteOpenUrl('drawio', folderId));
  }

  async function flushPendingNoteSave(noteId: string) {
    const timer = noteSaveTimers.get(noteId);
    if (timer) {
      clearTimeout(timer);
      noteSaveTimers.delete(noteId);
    }
    const pending = pendingNoteUpdates.get(noteId);
    if (!pending) return;
    pendingNoteUpdates.delete(noteId);

    try {
      const updated = await apiUpdateNote(noteId, {
        title: pending.title,
        folderId: pending.folderId,
        format: pending.format,
        isStarred: pending.isStarred,
        isDeleted: pending.isDeleted,
        tags: pending.tags,
        content: pending.content,
        previewSvg: pending.previewSvg,
      });
      const idx = notes.value.findIndex((n) => n.id === noteId);
      if (idx !== -1) {
        const cur = notes.value[idx];
        notes.value[idx] = {
          ...cur,
          ...updated,
          content: updated.content !== undefined ? updated.content : cur.content,
          contentLoaded: cur.contentLoaded || updated.contentLoaded,
        };
      }
    } catch (err: any) {
      showToast(err?.message || '保存笔记到服务器失败');
    }
  }

  async function flushAllPendingNoteSaves() {
    const ids = Array.from(pendingNoteUpdates.keys());
    await Promise.all(ids.map((id) => flushPendingNoteSave(id)));
  }

  function updateNote(id: string, updates: Partial<Note>) {
    const idx = notes.value.findIndex((n) => n.id === id);
    if (idx === -1) return;

    const nowStr = formatDateTime();
    const nowMs = Date.now();
    notes.value[idx] = {
      ...notes.value[idx],
      ...updates,
      updatedAt: nowStr,
      updatedAtMs: nowMs,
    };

    // Merge updates for debounced server save
    const prev = pendingNoteUpdates.get(id) || {};
    pendingNoteUpdates.set(id, { ...prev, ...updates });

    const existingTimer = noteSaveTimers.get(id);
    if (existingTimer) clearTimeout(existingTimer);

    const hasContentChange = updates.content !== undefined;
    const delayMs = hasContentChange ? 450 : 80;
    noteSaveTimers.set(
      id,
      setTimeout(() => {
        flushPendingNoteSave(id);
      }, delayMs)
    );
  }

  async function toggleStar(noteId: string) {
    const note = notes.value.find((n) => n.id === noteId);
    if (!note) return;
    const nextStarred = !note.isStarred;
    note.isStarred = nextStarred;
    try {
      const updated = await apiUpdateNote(noteId, { isStarred: nextStarred });
      Object.assign(note, {
        isStarred: updated.isStarred,
        updatedAt: updated.updatedAt,
        updatedAtMs: updated.updatedAtMs,
      });
      showToast(nextStarred ? '已添加标星' : '已取消标星');
    } catch (err: any) {
      note.isStarred = !nextStarred;
      showToast(err?.message || '更新标星状态失败');
    }
  }

  async function moveToTrash(noteId: string) {
    const note = notes.value.find((n) => n.id === noteId);
    if (!note) return;
    await flushPendingNoteSave(noteId);
    try {
      await apiDeleteNote(noteId, false);
      const now = formatDateTime();
      note.isDeleted = true;
      note.deletedAt = now;
      note.updatedAt = now;
      note.updatedAtMs = Date.now();
      showToast('已移入回收站');
    } catch (err: any) {
      showToast(err?.message || '移入回收站失败');
    }
  }

  async function restoreFromTrash(noteId: string) {
    const note = notes.value.find((n) => n.id === noteId);
    if (!note) return;
    try {
      const updated = await apiUpdateNote(noteId, { isDeleted: false });
      note.isDeleted = false;
      note.deletedAt = undefined;
      note.updatedAt = updated.updatedAt;
      note.updatedAtMs = updated.updatedAtMs;
      showToast('已成功还原笔记');
    } catch (err: any) {
      showToast(err?.message || '还原笔记失败');
    }
  }

  async function permanentlyDeleteNote(noteId: string) {
    try {
      await apiDeleteNote(noteId, true);
      notes.value = notes.value.filter((n) => n.id !== noteId);
      showToast('笔记已彻底删除');
    } catch (err: any) {
      showToast(err?.message || '彻底删除笔记失败');
    }
  }

  async function emptyTrash() {
    const trashCount = notes.value.filter((n) => n.isDeleted).length;
    if (trashCount === 0) {
      showToast('回收站为空');
      return;
    }
    try {
      await apiEmptyTrash();
      notes.value = notes.value.filter((n) => !n.isDeleted);
      showToast('回收站已清空');
    } catch (err: any) {
      showToast(err?.message || '清空回收站失败');
    }
  }

  // ==========================================
  // Folders CRUD (Pure Server-Driven)
  // ==========================================
  async function createFolder(name: string, parentId: string | null = null) {
    const trimmed = (name || '').trim();
    if (!trimmed) return;
    const targetParentId = parentId || null;
    const siblings = folders.value.filter((f) => (f.parentId || null) === targetParentId);
    const maxOrder = siblings.reduce(
      (max, f) => Math.max(max, typeof f.order === 'number' ? f.order : 0),
      0
    );
    const nowStr = formatDateTime();
    const nowMs = Date.now();

    const newFolder: Folder = {
      id: 'folder-' + nowMs,
      name: trimmed,
      parentId: targetParentId,
      order: maxOrder + 1,
      isOpen: true,
      createdAt: nowStr,
      updatedAt: nowStr,
      updatedAtMs: nowMs,
    };

    try {
      const saved = await apiSaveFolders([newFolder]);
      const created = saved[0] || newFolder;
      folders.value.push(created);
      normalizeFolderOrders(folders.value);
      if (targetParentId) {
        const parent = folders.value.find((f) => f.id === targetParentId);
        if (parent) parent.isOpen = true;
      }
      activeFolderId.value = created.id;
      currentView.value = 'folder';
      showToast(targetParentId ? `子文件夹 "${trimmed}" 创建成功` : `文件夹 "${trimmed}" 创建成功`);
    } catch (err: any) {
      showToast(err?.message || '创建文件夹失败');
    }
  }

  async function deleteFolder(folderId: string) {
    const folder = folders.value.find((f) => f.id === folderId);
    if (!folder) return;

    try {
      const res = await apiDeleteFolder(folderId);
      const deletedSet = new Set(res.deletedFolderIds || [folderId]);
      const trashedSet = new Set(res.trashedNoteIds || []);
      const now = formatDateTime();
      const nowMs = Date.now();

      notes.value.forEach((n) => {
        if (deletedSet.has(n.folderId) || trashedSet.has(n.id)) {
          n.isDeleted = true;
          n.deletedAt = n.deletedAt || now;
          n.updatedAt = now;
          n.updatedAtMs = nowMs;
        }
      });

      folders.value = normalizeFolderOrders(folders.value.filter((f) => !deletedSet.has(f.id)));
      frequentFolderIds.value = frequentFolderIds.value.filter((id) => !deletedSet.has(id));
      if (deletedSet.has(activeFolderId.value)) {
        activeFolderId.value = folders.value[0]?.id || '';
      }
      showToast(`文件夹 "${folder.name}" 及其子内容已删除`);
    } catch (err: any) {
      showToast(err?.message || '删除文件夹失败');
    }
  }

  async function renameFolder(folderId: string, newName: string) {
    const folder = folders.value.find((f) => f.id === folderId);
    const trimmed = (newName || '').trim();
    if (!folder || !trimmed) return;
    const prevName = folder.name;
    folder.name = trimmed;
    try {
      await apiSaveFolders([folder]);
      showToast('文件夹重命名成功');
    } catch (err: any) {
      folder.name = prevName;
      showToast(err?.message || '重命名文件夹失败');
    }
  }

  async function moveFolder(
    draggedFolderId: string,
    targetParentId: string | null,
    position: 'inside' | 'before' | 'after' = 'inside',
    targetFolderId?: string
  ) {
    const draggedFolder = folders.value.find((f) => f.id === draggedFolderId);
    if (!draggedFolder) return;

    const oldParentId = draggedFolder.parentId || null;
    const result = reorderFolder(
      folders.value,
      draggedFolderId,
      targetParentId,
      position,
      targetFolderId
    );

    if (!result.success) {
      if (result.message) showToast(result.message);
      return;
    }

    const affectedIds = result.affectedFolderIds || [draggedFolderId];
    const affectedFolders = folders.value.filter((f) => affectedIds.includes(f.id));

    if (position === 'inside' && targetParentId) {
      const parent = folders.value.find((f) => f.id === targetParentId);
      if (parent) parent.isOpen = true;
    }

    try {
      await apiSaveFolders(affectedFolders);
      if (position === 'inside') {
        if (targetParentId) {
          const parent = folders.value.find((f) => f.id === targetParentId);
          if (oldParentId !== targetParentId) {
            showToast(`已将 "${draggedFolder.name}" 移动至 "${parent?.name || '文件夹'}"`);
          }
        } else if (oldParentId !== null) {
          showToast(`已将 "${draggedFolder.name}" 移动至根目录`);
        }
      } else {
        showToast(`已调整文件夹 "${draggedFolder.name}" 顺序`);
      }
    } catch (err: any) {
      showToast(err?.message || '更新文件夹排序失败');
      loadWorkspaceFromServer(true);
    }
  }

  function toggleFolderCollapse(folderId: string) {
    const folder = folders.value.find((f) => f.id === folderId);
    if (!folder) return;
    folder.isOpen = !folder.isOpen;
    apiSaveFolders([{ id: folder.id, isOpen: folder.isOpen }]).catch(() => {});
  }

  // ==========================================
  // Move, Batch, Duplicate, Export, Import
  // ==========================================
  function openMoveModal(note: Note) {
    noteToMove.value = note;
    notesToMove.value = [note];
    isMoveModalOpen.value = true;
  }

  function openBatchMoveModal(selectedNotes: Note[]) {
    if (!selectedNotes.length) return;
    noteToMove.value = selectedNotes[0] || null;
    notesToMove.value = selectedNotes;
    isMoveModalOpen.value = true;
  }

  async function moveNoteToFolder(noteId: string, targetFolderId: string) {
    const note = notes.value.find((n) => n.id === noteId);
    if (!note) return;
    try {
      const updated = await apiUpdateNote(noteId, { folderId: targetFolderId });
      note.folderId = targetFolderId;
      note.updatedAt = updated.updatedAt;
      note.updatedAtMs = updated.updatedAtMs;
      isMoveModalOpen.value = false;
      const targetF = folders.value.find((f) => f.id === targetFolderId);
      showToast(`已将笔记移动到 "${targetF?.name || '文件夹'}"`);
    } catch (err: any) {
      showToast(err?.message || '移动笔记失败');
    }
  }

  async function batchMoveNotesToFolder(noteIds: string[], targetFolderId: string) {
    if (!noteIds.length) return;
    try {
      const res = await apiBatchNotes({
        operation: 'move',
        noteIds,
        folderId: targetFolderId,
      });
      const idSet = new Set(noteIds);
      notes.value.forEach((n) => {
        if (idSet.has(n.id)) {
          n.folderId = targetFolderId;
          if (res.updatedAt) n.updatedAt = res.updatedAt;
          if (res.updatedAtMs) n.updatedAtMs = res.updatedAtMs;
        }
      });
      isMoveModalOpen.value = false;
      const targetF = folders.value.find((f) => f.id === targetFolderId);
      showToast(`已将 ${noteIds.length} 篇笔记移动到 "${targetF?.name || '文件夹'}"`);
    } catch (err: any) {
      showToast(err?.message || '批量移动笔记失败');
    }
  }

  async function batchToggleStar(noteIds: string[], forceState?: boolean) {
    if (!noteIds.length) return;
    const targetNotes = notes.value.filter((n) => noteIds.includes(n.id));
    if (!targetNotes.length) return;
    const shouldStar =
      forceState !== undefined ? forceState : targetNotes.some((n) => !n.isStarred);
    try {
      const res = await apiBatchNotes({
        operation: 'star',
        noteIds,
        isStarred: shouldStar,
      });
      targetNotes.forEach((n) => {
        n.isStarred = shouldStar;
        if (res.updatedAt) n.updatedAt = res.updatedAt;
        if (res.updatedAtMs) n.updatedAtMs = res.updatedAtMs;
      });
      showToast(
        shouldStar
          ? `已为 ${targetNotes.length} 篇笔记添加标星`
          : `已取消 ${targetNotes.length} 篇笔记的标星`
      );
    } catch (err: any) {
      showToast(err?.message || '批量更新标星失败');
    }
  }

  async function batchMoveToTrash(noteIds: string[]) {
    if (!noteIds.length) return;
    try {
      const res = await apiBatchNotes({ operation: 'trash', noteIds });
      const idSet = new Set(noteIds);
      const now = res.updatedAt || formatDateTime();
      notes.value.forEach((n) => {
        if (idSet.has(n.id)) {
          n.isDeleted = true;
          n.deletedAt = now;
          n.updatedAt = now;
          n.updatedAtMs = res.updatedAtMs || Date.now();
        }
      });
      showToast(`已将 ${noteIds.length} 篇笔记移入回收站`);
    } catch (err: any) {
      showToast(err?.message || '批量移入回收站失败');
    }
  }

  async function batchRestoreFromTrash(noteIds: string[]) {
    if (!noteIds.length) return;
    try {
      const res = await apiBatchNotes({ operation: 'restore', noteIds });
      const idSet = new Set(noteIds);
      notes.value.forEach((n) => {
        if (idSet.has(n.id)) {
          n.isDeleted = false;
          n.deletedAt = undefined;
          if (res.updatedAt) n.updatedAt = res.updatedAt;
          if (res.updatedAtMs) n.updatedAtMs = res.updatedAtMs;
        }
      });
      showToast(`已成功还原 ${noteIds.length} 篇笔记`);
    } catch (err: any) {
      showToast(err?.message || '批量还原笔记失败');
    }
  }

  async function batchPermanentlyDelete(noteIds: string[]) {
    if (!noteIds.length) return;
    try {
      await apiBatchNotes({ operation: 'permanent_delete', noteIds });
      const idSet = new Set(noteIds);
      notes.value = notes.value.filter((n) => !idSet.has(n.id));
      showToast(`已彻底删除 ${noteIds.length} 篇笔记`);
    } catch (err: any) {
      showToast(err?.message || '批量彻底删除失败');
    }
  }

  async function duplicateNote(note: Note) {
    try {
      const copy = await apiDuplicateNote(note.id);
      notes.value.unshift({ ...copy, contentLoaded: true });
      showToast('已创建笔记副本');
    } catch (err: any) {
      showToast(err?.message || '创建笔记副本失败');
    }
  }

  // On-demand fetch note content before exporting if not loaded yet
  async function exportNoteAsMarkdown(note: Note) {
    let fullNote = note;
    if (!fullNote.contentLoaded || fullNote.content === undefined) {
      const loaded = await loadNoteContent(note.id);
      if (!loaded) return;
      fullNote = loaded;
    }

    const content = fullNote.content || '';
    if (fullNote.format === 'mindmap' || fullNote.type === 'mindmap') {
      try {
        const mindData = JSON.parse(content);
        await exportToXMind(mindData, fullNote.title || '思维导图');
        showToast('XMind 文件已导出');
      } catch {
        const blob = new Blob([content], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${fullNote.title || '思维导图'}.km`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast('思维导图文件已导出');
      }
    } else if (fullNote.format === 'drawio' || fullNote.type === 'drawio') {
      const blob = new Blob([content], { type: 'application/xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fullNote.title || '图表'}.drawio`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('Draw.io 图表文件已导出');
    } else {
      const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fullNote.title || '未命名笔记'}.md`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('Markdown 文件已导出');
    }
  }

  async function batchExportNotes(notesToExport: Note[]) {
    if (!notesToExport.length) return;
    showToast(`正在从服务器导出 ${notesToExport.length} 篇笔记...`);
    for (const note of notesToExport) {
      await exportNoteAsMarkdown(note);
      await new Promise((r) => setTimeout(r, 200));
    }
    showToast(`成功导出 ${notesToExport.length} 篇文件`);
  }

  async function exportAllNotesBackupFromServer() {
    try {
      const isCloud = isAuthenticated.value;
      showToast(isCloud ? '正在从服务器打包全量备份...' : '正在打包本地缓存全量备份...');
      const backup = await apiExportFullBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = isCloud
        ? `枫叶云笔记_服务端全量备份_${new Date().toISOString().slice(0, 10)}.json`
        : `枫叶云笔记_本地缓存备份_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast(isCloud ? '服务端全量笔记与书签备份文件已导出' : '本地缓存全量备份文件已导出');
    } catch (err: any) {
      showToast(err?.message || '导出全量备份失败');
    }
  }

  async function importMarkdownFile(filename: string, content: string, targetFolderId?: string) {
    const folder = await resolveTargetFolderId(targetFolderId);
    const title = filename.replace(/\.(md|txt|markdown)$/i, '') || '导入的笔记';
    const created = await apiCreateNote({
      title,
      content,
      folderId: folder,
      format: 'markdown',
      tags: ['导入'],
    });
    notes.value.unshift({ ...created, contentLoaded: true });
    return created;
  }

  async function importMindMapFile(filename: string, content: string, targetFolderId?: string) {
    const folder = await resolveTargetFolderId(targetFolderId);
    const title = filename.replace(/\.(xmind|km|mm|json)$/i, '') || '导入的思维导图';
    let processedContent = content;
    const trimmed = (content || '').trim();
    if (trimmed.startsWith('<') && (trimmed.includes('<map') || trimmed.includes('<node'))) {
      try {
        const parsed = parseFreeMindXml(trimmed);
        processedContent = JSON.stringify(parsed, null, 2);
      } catch (err) {
        console.warn('Failed to parse FreeMind XML, storing raw content', err);
      }
    }
    const created = await apiCreateNote({
      title,
      content: processedContent,
      folderId: folder,
      format: 'mindmap',
      tags: ['思维导图', '导入'],
    });
    notes.value.unshift({ ...created, contentLoaded: true });
    return created;
  }

  async function importDrawioFile(filename: string, content: string, targetFolderId?: string) {
    const folder = await resolveTargetFolderId(targetFolderId);
    const title =
      filename.replace(/\.(drawio|xml|drawio\.xml|drawio\.svg|drawio\.png)$/i, '') || '导入的图表';
    const created = await apiCreateNote({
      title,
      content,
      folderId: folder,
      format: 'drawio',
      tags: ['Draw.io', '导入'],
    });
    notes.value.unshift({ ...created, contentLoaded: true });
    return created;
  }

  function navigateToNoteFromSearch(item: SearchResultItem) {
    openNoteInNewTab(item.note);
    searchQuery.value = '';
  }

  // ==========================================
  // Website Bookmarks & Categories CRUD (Pure Server-Driven)
  // ==========================================
  function enrichBookmarkIconInBackground(
    bookmarkId: string,
    targetUrl: string,
    currentIconUrl?: string
  ) {
    const defaultIcon = getDefaultFaviconUrl(targetUrl);
    if (currentIconUrl && currentIconUrl !== defaultIcon) return;

    fetchTargetSiteMetadata(targetUrl)
      .then((meta) => {
        if (!meta.iconUrl || meta.iconUrl === currentIconUrl) return;
        const target = bookmarks.value.find((b) => b.id === bookmarkId);
        if (!target || target.url !== targetUrl) return;
        target.iconUrl = meta.iconUrl;
        apiSaveBookmarks([{ id: target.id, iconUrl: meta.iconUrl }]).catch(() => {});
      })
      .catch(() => {});
  }

  function createBookmark(input: {
    title?: string;
    url: string;
    description?: string;
    categoryId?: string;
    tags?: string[];
    isPinned?: boolean;
    iconUrl?: string;
  }): { success: boolean; bookmark?: Bookmark; error?: string } {
    const normalized = normalizeBookmarkUrl(input.url);
    if (!normalized.valid) {
      showToast(normalized.error || '网址格式无效');
      return { success: false, error: normalized.error };
    }

    const now = formatDateTime();
    const nowMs = Date.now();
    const validCatId =
      input.categoryId && bookmarkCategories.value.some((c) => c.id === input.categoryId)
        ? input.categoryId
        : '';
    const resolvedIcon =
      (input.iconUrl || '').trim() || getDefaultFaviconUrl(normalized.url) || undefined;

    const minOrder = bookmarks.value.reduce(
      (min, b) => (typeof b.order === 'number' ? Math.min(min, b.order) : min),
      0
    );

    const newBookmark: Bookmark = {
      id: 'bm-' + nowMs + '-' + Math.random().toString(36).substring(2, 6),
      title: (input.title || '').trim() || deriveTitleFromUrl(normalized.url),
      url: normalized.url,
      description: (input.description || '').trim(),
      categoryId: validCatId,
      tags: [],
      isPinned: Boolean(input.isPinned),
      order: bookmarks.value.length > 0 ? minOrder - 1 : 0,
      iconUrl: resolvedIcon,
      createdAt: now,
      updatedAt: now,
      updatedAtMs: nowMs,
    };

    bookmarks.value.unshift(newBookmark);
    apiSaveBookmarks([newBookmark])
      .then(() => {
        showToast(`书签「${newBookmark.title}」已添加`);
        enrichBookmarkIconInBackground(newBookmark.id, newBookmark.url, newBookmark.iconUrl);
      })
      .catch((err: any) => {
        bookmarks.value = bookmarks.value.filter((b) => b.id !== newBookmark.id);
        showToast(err?.message || '添加书签失败');
      });

    return { success: true, bookmark: newBookmark };
  }

  function updateBookmark(
    id: string,
    updates: Partial<Bookmark>
  ): { success: boolean; error?: string } {
    const bm = bookmarks.value.find((b) => b.id === id);
    if (!bm) return { success: false, error: '书签不存在' };

    let urlChanged = false;
    if (updates.url !== undefined) {
      const normalized = normalizeBookmarkUrl(updates.url);
      if (!normalized.valid) {
        showToast(normalized.error || '网址格式无效');
        return { success: false, error: normalized.error };
      }
      if (bm.url !== normalized.url) urlChanged = true;
      bm.url = normalized.url;
    }

    if (updates.title !== undefined) {
      bm.title = updates.title.trim() || deriveTitleFromUrl(bm.url);
    }
    if (updates.description !== undefined) {
      bm.description = updates.description.trim();
    }
    if (updates.categoryId !== undefined) {
      bm.categoryId =
        updates.categoryId && bookmarkCategories.value.some((c) => c.id === updates.categoryId)
          ? updates.categoryId
          : '';
    }
    if (updates.isPinned !== undefined) {
      bm.isPinned = Boolean(updates.isPinned);
    }
    if (updates.iconUrl !== undefined) {
      bm.iconUrl = updates.iconUrl.trim() || getDefaultFaviconUrl(bm.url) || undefined;
    } else if (urlChanged) {
      bm.iconUrl = getDefaultFaviconUrl(bm.url) || undefined;
    }

    bm.updatedAt = formatDateTime();
    bm.updatedAtMs = Date.now();

    apiSaveBookmarks([bm])
      .then(() => {
        showToast('书签已更新');
        if (urlChanged || !bm.iconUrl) {
          enrichBookmarkIconInBackground(bm.id, bm.url, bm.iconUrl);
        }
      })
      .catch((err: any) => {
        showToast(err?.message || '更新书签失败');
        loadWorkspaceFromServer(true);
      });

    return { success: true };
  }

  async function toggleBookmarkPin(id: string) {
    const bm = bookmarks.value.find((b) => b.id === id);
    if (!bm) return;
    bm.isPinned = !bm.isPinned;
    bm.updatedAt = formatDateTime();
    bm.updatedAtMs = Date.now();
    try {
      await apiSaveBookmarks([{ id: bm.id, isPinned: bm.isPinned }]);
      showToast(bm.isPinned ? `已置顶「${bm.title}」` : `已取消置顶「${bm.title}」`);
    } catch (err: any) {
      bm.isPinned = !bm.isPinned;
      showToast(err?.message || '更新置顶状态失败');
    }
  }

  async function deleteBookmark(id: string) {
    const target = bookmarks.value.find((b) => b.id === id);
    if (!target) return;
    try {
      await apiDeleteBookmark(id);
      bookmarks.value = bookmarks.value.filter((b) => b.id !== id);
      showToast(`书签「${target.title}」已彻底删除`);
    } catch (err: any) {
      showToast(err?.message || '删除书签失败');
    }
  }

  async function batchDeleteBookmarks(ids: string[]) {
    if (!ids.length) return;
    try {
      await apiBatchBookmarks({ operation: 'delete', bookmarkIds: ids });
      const idSet = new Set(ids);
      bookmarks.value = bookmarks.value.filter((b) => !idSet.has(b.id));
      showToast(`已彻底删除 ${ids.length} 条书签`);
    } catch (err: any) {
      showToast(err?.message || '批量删除书签失败');
    }
  }

  async function batchMoveBookmarks(ids: string[], targetCategoryId: string) {
    if (!ids.length) return;
    const validCatId =
      targetCategoryId && bookmarkCategories.value.some((c) => c.id === targetCategoryId)
        ? targetCategoryId
        : '';
    try {
      await apiBatchBookmarks({
        operation: 'move',
        bookmarkIds: ids,
        categoryId: validCatId,
      });
      const idSet = new Set(ids);
      const now = formatDateTime();
      const nowMs = Date.now();
      bookmarks.value.forEach((bm) => {
        if (idSet.has(bm.id)) {
          bm.categoryId = validCatId;
          bm.updatedAt = now;
          bm.updatedAtMs = nowMs;
        }
      });
      showToast(`已将 ${ids.length} 条书签移至「${getBookmarkCategoryName(validCatId)}」`);
    } catch (err: any) {
      showToast(err?.message || '批量移动书签失败');
    }
  }

  async function batchToggleBookmarkPin(ids: string[], forcePinned?: boolean) {
    if (!ids.length) return;
    const idSet = new Set(ids);
    const targets = bookmarks.value.filter((b) => idSet.has(b.id));
    if (!targets.length) return;
    const nextPinned =
      forcePinned !== undefined ? forcePinned : targets.some((b) => !b.isPinned);
    try {
      await apiBatchBookmarks({
        operation: 'pin',
        bookmarkIds: ids,
        isPinned: nextPinned,
      });
      const now = formatDateTime();
      const nowMs = Date.now();
      targets.forEach((bm) => {
        bm.isPinned = nextPinned;
        bm.updatedAt = now;
        bm.updatedAtMs = nowMs;
      });
      showToast(
        nextPinned ? `已置顶 ${targets.length} 条书签` : `已取消 ${targets.length} 条书签的置顶`
      );
    } catch (err: any) {
      showToast(err?.message || '批量更新置顶失败');
    }
  }

  function getAllDescendantBookmarkCategoryIds(categoryId: string): string[] {
    const result: string[] = [];
    const visited = new Set<string>([categoryId]);
    const queue: string[] = [categoryId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const c of bookmarkCategories.value) {
        if (c.parentId === current && !visited.has(c.id)) {
          visited.add(c.id);
          result.push(c.id);
          queue.push(c.id);
        }
      }
    }
    return result;
  }

  async function moveBookmarkToCategory(bookmarkId: string, targetCategoryId: string) {
    const bm = bookmarks.value.find((b) => b.id === bookmarkId);
    if (!bm) return;
    const validCatId =
      targetCategoryId && bookmarkCategories.value.some((c) => c.id === targetCategoryId)
        ? targetCategoryId
        : '';
    if (bm.categoryId === validCatId) return;
    const prevCat = bm.categoryId;
    bm.categoryId = validCatId;
    bm.updatedAt = formatDateTime();
    bm.updatedAtMs = Date.now();
    try {
      await apiSaveBookmarks([{ id: bm.id, categoryId: validCatId }]);
      showToast(
        `已将「${bm.title}」移至「${validCatId ? getBookmarkCategoryName(validCatId) : '根目录'}」`
      );
    } catch (err: any) {
      bm.categoryId = prevCat;
      showToast(err?.message || '移动书签失败');
    }
  }

  async function reorderBookmarks(
    orderedIds: string[],
    options?: { draggedId?: string; targetPinned?: boolean }
  ) {
    if (!orderedIds.length) return;
    const bmMap = new Map<string, Bookmark>();
    bookmarks.value.forEach((b) => bmMap.set(b.id, b));

    const validOrdered = orderedIds
      .map((id) => bmMap.get(id))
      .filter((b): b is Bookmark => Boolean(b));
    if (validOrdered.length < 2) return;

    const allSorted = [...bookmarks.value].sort((a, b) => {
      const orderA = typeof a.order === 'number' ? a.order : Number.MAX_SAFE_INTEGER;
      const orderB = typeof b.order === 'number' ? b.order : Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
      return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
    });

    const displayedIdSet = new Set(validOrdered.map((b) => b.id));
    let replaceCursor = 0;
    const nextGlobalList = allSorted.map((b) =>
      displayedIdSet.has(b.id) ? validOrdered[replaceCursor++] : b
    );

    const now = formatDateTime();
    const nowMs = Date.now();
    const ordersToPersist: Array<{ id: string; order: number; isPinned?: boolean }> = [];

    nextGlobalList.forEach((bm, index) => {
      const nextOrder = index + 1;
      let changed = false;
      let pinChanged = false;
      if (bm.order !== nextOrder) {
        bm.order = nextOrder;
        changed = true;
      }
      if (
        options?.draggedId &&
        bm.id === options.draggedId &&
        options.targetPinned !== undefined &&
        bm.isPinned !== options.targetPinned
      ) {
        bm.isPinned = options.targetPinned;
        changed = true;
        pinChanged = true;
      }
      if (changed) {
        bm.updatedAt = now;
        bm.updatedAtMs = nowMs;
        ordersToPersist.push(
          pinChanged ? { id: bm.id, order: nextOrder, isPinned: bm.isPinned } : { id: bm.id, order: nextOrder }
        );
      }
    });

    if (ordersToPersist.length > 0) {
      bookmarks.value = [...nextGlobalList];
      try {
        await apiReorderBookmarks(ordersToPersist);
      } catch (err: any) {
        showToast(err?.message || '保存书签排序失败');
        loadWorkspaceFromServer(true);
      }
    }
  }

  function toggleBookmarkCategoryCollapse(id: string) {
    const cat = bookmarkCategories.value.find((c) => c.id === id);
    if (!cat) return;
    cat.isOpen = cat.isOpen === false ? true : false;
    apiSaveBookmarkCategories([{ id: cat.id, isOpen: cat.isOpen }]).catch(() => {});
  }

  function createBookmarkCategory(
    name: string,
    color?: string | null,
    parentId?: string | null
  ): BookmarkCategory | null {
    const trimmed = (name || '').trim();
    if (!trimmed) return null;
    const now = formatDateTime();
    const nowMs = Date.now();
    const validParentId =
      parentId && bookmarkCategories.value.some((c) => c.id === parentId) ? parentId : null;
    const siblings = bookmarkCategories.value.filter((c) => (c.parentId || null) === validParentId);
    const maxOrder = siblings.reduce((m, c) => Math.max(m, c.order || 0), 0);
    const newCat: BookmarkCategory = {
      id: 'bm-cat-' + nowMs + '-' + Math.random().toString(36).substring(2, 5),
      name: trimmed,
      parentId: validParentId,
      isOpen: true,
      order: maxOrder + 1,
      color: color || '#2563eb',
      createdAt: now,
      updatedAt: now,
      updatedAtMs: nowMs,
    };

    const nextList = [...bookmarkCategories.value];
    if (validParentId) {
      const parent = nextList.find((c) => c.id === validParentId);
      if (parent) parent.isOpen = true;
    }
    bookmarkCategories.value = normalizeBookmarkCategoryOrders([...nextList, newCat]);

    apiSaveBookmarkCategories([newCat])
      .then(() => showToast(`书签目录「${trimmed}」已创建`))
      .catch((err: any) => {
        showToast(err?.message || '创建书签目录失败');
        loadWorkspaceFromServer(true);
      });
    return newCat;
  }

  async function updateBookmarkCategory(
    id: string,
    updates: { name?: string; color?: string | null; parentId?: string | null }
  ) {
    const cat = bookmarkCategories.value.find((c) => c.id === id);
    if (!cat) return;
    if (updates.name !== undefined && updates.name.trim()) {
      cat.name = updates.name.trim();
    }
    if (updates.color !== undefined) {
      cat.color = updates.color;
    }
    if (updates.parentId !== undefined) {
      const descendants = new Set([id, ...getAllDescendantBookmarkCategoryIds(id)]);
      const nextParent =
        updates.parentId &&
        !descendants.has(updates.parentId) &&
        bookmarkCategories.value.some((c) => c.id === updates.parentId)
          ? updates.parentId
          : null;
      cat.parentId = nextParent;
    }
    cat.updatedAt = formatDateTime();
    cat.updatedAtMs = Date.now();
    bookmarkCategories.value = normalizeBookmarkCategoryOrders(bookmarkCategories.value);

    try {
      await apiSaveBookmarkCategories([cat]);
      showToast('书签目录已更新');
    } catch (err: any) {
      showToast(err?.message || '更新书签目录失败');
      loadWorkspaceFromServer(true);
    }
  }

  async function deleteBookmarkCategory(id: string) {
    const cat = bookmarkCategories.value.find((c) => c.id === id);
    if (!cat) return;

    try {
      const res = await apiDeleteBookmarkCategory(id);
      const idsToDelete = new Set<string>(res.deletedCategoryIds || [id]);
      const fallbackCategoryId = res.fallbackCategoryId || '';
      const now = formatDateTime();
      const nowMs = Date.now();
      let movedCount = 0;

      bookmarks.value.forEach((bm) => {
        if (idsToDelete.has(bm.categoryId)) {
          bm.categoryId = fallbackCategoryId;
          bm.updatedAt = now;
          bm.updatedAtMs = nowMs;
          movedCount++;
        }
      });

      bookmarkCategories.value = normalizeBookmarkCategoryOrders(
        bookmarkCategories.value.filter((c) => !idsToDelete.has(c.id))
      );

      const targetLabel = fallbackCategoryId ? getBookmarkCategoryName(fallbackCategoryId) : '根目录';
      showToast(
        movedCount > 0
          ? `目录「${cat.name}」已删除，${movedCount} 条书签已移至「${targetLabel}」`
          : `目录「${cat.name}」已删除`
      );
    } catch (err: any) {
      showToast(err?.message || '删除书签目录失败');
    }
  }

  return {
    // Loading & Server State
    isLoadingWorkspace,
    isRefreshing,
    workspaceError,
    reloadWorkspace,
    isNoteLoading,
    loadNoteContent,
    userSettings,
    updateUserSetting,
    // Core Data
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
    // Modals & Toast
    isImportModalOpen,
    isNewFolderModalOpen,
    targetParentFolderForNew,
    isMoveModalOpen,
    noteToMove,
    notesToMove,
    isRenameNoteModalOpen,
    noteToRename,
    toastMessage,
    // Helpers & Counts
    frequentFolders,
    isFolderFrequent,
    toggleFrequentFolder,
    addFrequentFolder,
    removeFrequentFolder,
    reorderFrequentFolders,
    getFolderFullPath,
    getFolderAncestors,
    getSubFolders,
    getAllDescendantFolderIds,
    getFolderNoteCount,
    getDirectFolderNoteCount,
    starredNotesCount,
    deletedNotesCount,
    // Actions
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
  };
}
