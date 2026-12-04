<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import {
  Search,
  User,
  RefreshCw,
  Download,
  Upload,
  Folder as FolderIcon,
  Clock,
  Sparkles,
  X,
  Keyboard,
  Bookmark,
  ExternalLink,
  Database,
  DatabaseBackup,
  LogOut,
  LogIn,
  CloudUpload,
  HardDrive
} from 'lucide-vue-next';
import { SearchResultItem, BookmarkSearchResultItem } from '../types';
import type { AuthUser } from '../utils/serverApi';
import FileFormatIcon from './icons/FileFormatIcon.vue';
import BookmarkIconBadge from './BookmarkIconBadge.vue';

const props = defineProps<{
  searchQuery: string;
  notesCount: number;
  bookmarksCount?: number;
  searchResults: {
    currentFolderMatches: SearchResultItem[];
    otherMatches: SearchResultItem[];
    bookmarkMatches?: BookmarkSearchResultItem[];
    totalCount: number;
  };
  isSearching?: boolean;
  isRefreshing?: boolean;
  activeFolderName?: string;
  currentUser?: AuthUser | null;
  isAuthenticated?: boolean;
  hasLocalCache?: boolean;
  localCacheNotesCount?: number;
}>();

const emit = defineEmits<{
  (e: 'update:searchQuery', val: string): void;
  (e: 'openImport'): void;
  (e: 'openImportBackup'): void;
  (e: 'exportAll'): void;
  (e: 'emptyTrash'): void;
  (e: 'selectSearchResult', item: SearchResultItem): void;
  (e: 'selectBookmarkSearchResult', item: BookmarkSearchResultItem): void;
  (e: 'openShortcuts'): void;
  (e: 'refresh'): void;
  (e: 'logout'): void;
  (e: 'openLogin'): void;
  (e: 'openLocalSync'): void;
}>();

const isUserMenuOpen = ref(false);
const isSearchDropdownOpen = ref(false);
const searchContainerRef = ref<HTMLElement | null>(null);
const searchInputRef = ref<HTMLInputElement | null>(null);
const userMenuContainerRef = ref<HTMLElement | null>(null);

function handleSearchInput(e: Event) {
  const target = e.target as HTMLInputElement;
  emit('update:searchQuery', target.value);
  isSearchDropdownOpen.value = !!target.value.trim();
}

function handleSearchFocus() {
  if (props.searchQuery.trim()) {
    isSearchDropdownOpen.value = true;
  }
}

function clearSearch() {
  emit('update:searchQuery', '');
  isSearchDropdownOpen.value = false;
  searchInputRef.value?.focus();
}

function selectResult(item: SearchResultItem) {
  emit('selectSearchResult', item);
  isSearchDropdownOpen.value = false;
}

function selectBookmarkResult(item: BookmarkSearchResultItem) {
  emit('selectBookmarkSearchResult', item);
  isSearchDropdownOpen.value = false;
}

function focusSearch() {
  searchInputRef.value?.focus();
  searchInputRef.value?.select();
}

defineExpose({
  focusSearch,
});

function handleClickOutside(e: MouseEvent) {
  const target = e.target as Node;
  if (searchContainerRef.value && !searchContainerRef.value.contains(target)) {
    isSearchDropdownOpen.value = false;
  }
  if (userMenuContainerRef.value && !userMenuContainerRef.value.contains(target)) {
    isUserMenuOpen.value = false;
  }
}

function handleKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    isSearchDropdownOpen.value = false;
    isUserMenuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener('click', handleClickOutside);
  document.addEventListener('keydown', handleKeyDown);
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
  document.removeEventListener('keydown', handleKeyDown);
});

interface HighlightPart {
  text: string;
  highlight: boolean;
}

// Safely split raw text into matched/unmatched segments (trimmed query, no HTML-entity corruption or v-html)
function getHighlightParts(text: string, query: string): HighlightPart[] {
  const raw = String(text || '');
  const q = String(query || '').trim();
  if (!raw || !q) return [{ text: raw, highlight: false }];

  const escapedQuery = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escapedQuery})`, 'gi');
  const parts = raw.split(regex);
  const lowerQ = q.toLowerCase();

  return parts
    .filter((p) => p.length > 0)
    .map((p) => ({
      text: p,
      highlight: p.toLowerCase() === lowerQ,
    }));
}
</script>

<template>
  <header id="app-header" class="h-14 bg-white border-b border-gray-100 px-4 flex items-center justify-between shrink-0 select-none z-30 relative">
    <!-- Brand Logo and Title -->
    <div id="brand-logo-container" class="flex items-center gap-2.5 w-[216px] shrink-0">
      <div class="w-8 h-8 rounded-lg bg-gradient-to-tr from-blue-600 to-indigo-500 flex items-center justify-center shadow-sm text-white shrink-0">
        <svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2C11.5 4.5 9 6.5 6.5 7C7 9.5 5 12 2 12C4.5 12.5 6.5 15 7 17.5C9.5 17 12 19 12 22C12.5 19.5 15 17.5 17.5 17C17 14.5 19 12 22 12C19.5 11.5 17.5 9 17 6.5C14.5 7 12 5 12 2Z" />
        </svg>
      </div>
      <h1 class="text-base font-bold text-gray-900 tracking-tight flex items-center gap-1.5 whitespace-nowrap">
        枫叶云笔记
        <span class="text-[10px] font-medium text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">v4.0</span>
      </h1>
    </div>

    <!-- Center Server-Side Global Search Bar -->
    <div id="search-bar-container" ref="searchContainerRef" class="flex-1 max-w-xl mx-4 relative">
      <div class="relative flex items-center">
        <Search class="w-4 h-4 text-gray-400 absolute left-3.5 pointer-events-none" />
        <input
          id="global-search-input"
          ref="searchInputRef"
          type="text"
          :value="searchQuery"
          @input="handleSearchInput"
          @focus="handleSearchFocus"
          :placeholder="isAuthenticated ? '服务端全文搜索笔记标题、正文、标签或书签...' : '搜索本地缓存笔记标题、正文、标签或书签...'"
          class="w-full h-8.5 pl-9 pr-8 bg-[#f5f6f8] text-sm text-gray-800 placeholder-gray-400 rounded-lg border border-transparent focus:border-blue-300 focus:bg-white focus:ring-2 focus:ring-blue-100 transition-all outline-none"
        />

        <!-- Right Clear / Loading indicator -->
        <div v-if="searchQuery" class="absolute right-2.5 flex items-center gap-1.5">
          <RefreshCw v-if="isSearching" class="w-3.5 h-3.5 text-blue-500 animate-spin" />
          <button
            @click="clearSearch"
            id="clear-search-btn"
            class="text-xs text-gray-400 hover:text-gray-600 bg-gray-200 hover:bg-gray-300 rounded-full w-4 h-4 flex items-center justify-center cursor-pointer"
            title="清空搜索"
          >
            <X class="w-3 h-3" />
          </button>
        </div>
      </div>

      <!-- Global Search Results Dropdown -->
      <div
        v-if="isSearchDropdownOpen && searchQuery.trim()"
        id="search-dropdown-menu"
        class="absolute left-0 right-0 top-11 bg-white rounded-xl shadow-2xl border border-gray-200 max-h-[70vh] overflow-y-auto z-50 animate-in fade-in duration-100 divide-y divide-gray-100"
      >
        <div class="px-4 py-2 bg-gray-50/80 flex items-center justify-between text-xs text-gray-500">
          <span v-if="isSearching">{{ isAuthenticated ? '正在从服务器检索...' : '正在检索本地缓存...' }}</span>
          <span v-else>
            共找到 <strong class="text-blue-600 font-semibold tabular-nums">{{ searchResults.totalCount }}</strong> 条匹配结果
          </span>
          <span class="text-[11px] text-gray-400">{{ isAuthenticated ? '服务端实时检索' : '本地缓存检索' }}</span>
        </div>

        <!-- Empty Results -->
        <div v-if="!isSearching && searchResults.totalCount === 0" class="py-10 text-center text-gray-400 text-xs">
          <p>未找到包含「{{ searchQuery }}」的相关笔记或书签</p>
          <p class="mt-1 text-[11px] text-gray-400">试试搜索其它关键词、域名或标签</p>
        </div>

        <!-- Group 1: Current Folder Matches -->
        <div v-if="searchResults.currentFolderMatches.length > 0" class="py-2">
          <div class="px-4 py-1 flex items-center justify-between text-xs font-semibold text-blue-600 bg-blue-50/50">
            <span class="flex items-center gap-1.5">
              <FolderIcon class="w-3.5 h-3.5 text-blue-600" />
              当前文件夹匹配 ({{ activeFolderName || '当前目录' }})
            </span>
            <span class="text-[11px] bg-blue-100 text-blue-700 px-1.5 py-0.2 rounded font-normal">
              {{ searchResults.currentFolderMatches.length }} 篇
            </span>
          </div>

          <div class="divide-y divide-gray-50">
            <div
              v-for="item in searchResults.currentFolderMatches"
              :key="'curr-' + item.note.id"
              @click="selectResult(item)"
              class="px-4 py-2.5 hover:bg-blue-50/40 cursor-pointer transition-colors group"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 truncate">
                  <FileFormatIcon :format="item.note.format || item.note.type" size="xs" />
                  <span class="text-sm font-medium text-gray-800 group-hover:text-blue-600 truncate">
                    <template v-for="(part, idx) in getHighlightParts(item.note.title, searchQuery)" :key="idx">
                      <mark v-if="part.highlight" class="bg-amber-200 text-amber-900 px-0.5 rounded font-semibold">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </span>
                </div>
                <div class="flex items-center gap-1 shrink-0 text-xs text-gray-400">
                  <Clock class="w-3 h-3 text-gray-400" />
                  <span>{{ item.note.updatedAt || item.note.createdAt }}</span>
                </div>
              </div>

              <p
                v-if="item.matchedContentSnippet"
                class="text-xs text-gray-500 line-clamp-2 break-words leading-relaxed mt-1 pl-7 font-mono"
              >
                <template v-for="(part, idx) in getHighlightParts(item.matchedContentSnippet, searchQuery)" :key="idx">
                  <mark v-if="part.highlight" class="bg-amber-200 text-amber-900 px-0.5 rounded font-semibold">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </p>

              <div class="mt-1.5 pl-7 flex items-center gap-1.5 text-[11px] text-gray-400">
                <FolderIcon class="w-3 h-3 text-amber-500" />
                <span class="text-gray-600 font-medium truncate">{{ item.folderPath }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Group 2: Other Folders Matches -->
        <div v-if="searchResults.otherMatches.length > 0" class="py-2">
          <div class="px-4 py-1 flex items-center justify-between text-xs font-semibold text-gray-600 bg-gray-50/70">
            <span class="flex items-center gap-1.5">
              <Sparkles class="w-3.5 h-3.5 text-gray-500" />
              其他文件夹匹配 (知识库全域)
            </span>
            <span class="text-[11px] bg-gray-200 text-gray-600 px-1.5 py-0.2 rounded font-normal">
              {{ searchResults.otherMatches.length }} 篇
            </span>
          </div>

          <div class="divide-y divide-gray-50">
            <div
              v-for="item in searchResults.otherMatches"
              :key="'other-' + item.note.id"
              @click="selectResult(item)"
              class="px-4 py-2.5 hover:bg-gray-50 cursor-pointer transition-colors group"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 truncate">
                  <FileFormatIcon :format="item.note.format || item.note.type" size="xs" />
                  <span class="text-sm font-medium text-gray-800 group-hover:text-blue-600 truncate">
                    <template v-for="(part, idx) in getHighlightParts(item.note.title, searchQuery)" :key="idx">
                      <mark v-if="part.highlight" class="bg-amber-200 text-amber-900 px-0.5 rounded font-semibold">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </span>
                </div>
                <div class="flex items-center gap-1 shrink-0 text-xs text-gray-400">
                  <Clock class="w-3 h-3 text-gray-400" />
                  <span>{{ item.note.updatedAt || item.note.createdAt }}</span>
                </div>
              </div>

              <p
                v-if="item.matchedContentSnippet"
                class="text-xs text-gray-500 line-clamp-2 break-words leading-relaxed mt-1 pl-7 font-mono"
              >
                <template v-for="(part, idx) in getHighlightParts(item.matchedContentSnippet, searchQuery)" :key="idx">
                  <mark v-if="part.highlight" class="bg-amber-200 text-amber-900 px-0.5 rounded font-semibold">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </p>

              <div class="mt-1.5 pl-7 flex items-center gap-1.5 text-[11px] text-gray-400">
                <FolderIcon class="w-3 h-3 text-amber-500" />
                <span class="text-gray-600 font-medium truncate">{{ item.folderPath }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Group 3: Matching Website Bookmarks -->
        <div v-if="searchResults.bookmarkMatches && searchResults.bookmarkMatches.length > 0" class="py-2">
          <div class="px-4 py-1 flex items-center justify-between text-xs font-semibold text-indigo-600 bg-indigo-50/50">
            <span class="flex items-center gap-1.5">
              <Bookmark class="w-3.5 h-3.5 text-indigo-600" />
              匹配网站书签
            </span>
            <span class="text-[11px] bg-indigo-100 text-indigo-700 px-1.5 py-0.2 rounded font-normal tabular-nums">
              {{ searchResults.bookmarkMatches.length }} 条
            </span>
          </div>

          <div class="divide-y divide-gray-50">
            <div
              v-for="bmItem in searchResults.bookmarkMatches"
              :key="'bm-' + bmItem.bookmark.id"
              @click="selectBookmarkResult(bmItem)"
              class="px-4 py-2.5 hover:bg-indigo-50/40 cursor-pointer transition-colors group flex items-center justify-between gap-3"
            >
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2 min-w-0">
                  <BookmarkIconBadge
                    :url="bmItem.bookmark.url"
                    :title="bmItem.bookmark.title"
                    :icon-url="bmItem.bookmark.iconUrl"
                    size="xs"
                  />
                  <span class="text-sm font-medium text-gray-800 group-hover:text-blue-600 truncate">
                    <template v-for="(part, idx) in getHighlightParts(bmItem.bookmark.title, searchQuery)" :key="idx">
                      <mark v-if="part.highlight" class="bg-amber-200 text-amber-900 px-0.5 rounded font-semibold">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </span>
                </div>
                <div class="mt-1 pl-5.5 text-[11px] text-gray-400 truncate">
                  <span class="font-mono text-gray-500">
                    <template v-for="(part, idx) in getHighlightParts(bmItem.host, searchQuery)" :key="idx">
                      <mark v-if="part.highlight" class="bg-amber-200 text-amber-900 px-0.5 rounded font-semibold">{{ part.text }}</mark>
                      <template v-else>{{ part.text }}</template>
                    </template>
                  </span>
                  <span> · {{ bmItem.categoryName }}</span>
                </div>
              </div>

              <a
                :href="bmItem.bookmark.url"
                target="_blank"
                rel="noopener noreferrer"
                @click.stop
                class="px-2 py-1 text-[11px] text-blue-600 hover:bg-blue-50 border border-blue-100 rounded-md flex items-center gap-1 shrink-0 transition-colors"
                title="直接打开网站"
              >
                <ExternalLink class="w-3 h-3" />
                <span>访问</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Right Quick Actions -->
    <div id="header-right-actions" class="flex items-center gap-2 sm:gap-2.5 shrink-0 relative">
      <button
        id="btn-shortcuts-guide"
        @click="emit('openShortcuts')"
        class="flex items-center gap-1 text-xs text-gray-500 hover:text-blue-600 hover:bg-blue-50 px-2 py-1 rounded-md transition-colors cursor-pointer"
        title="编辑器快捷键指南"
      >
        <Keyboard class="w-3.5 h-3.5" />
        <span class="hidden md:inline">快捷键</span>
      </button>

      <button
        id="btn-refresh-server"
        @click="emit('refresh')"
        :disabled="isRefreshing"
        class="flex items-center gap-1 text-xs text-gray-600 hover:text-blue-600 hover:bg-blue-50 px-2.5 py-1 rounded-md border border-gray-200/80 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
        :title="isAuthenticated ? '从服务器重新拉取最新数据' : '重新读取浏览器本地缓存'"
      >
        <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin text-blue-500': isRefreshing }" />
        <span class="hidden sm:inline">刷新</span>
      </button>

      <!-- Guest Mode Login Trigger -->
      <button
        v-if="!isAuthenticated"
        id="btn-header-login"
        type="button"
        @click="emit('openLogin')"
        class="flex items-center gap-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 px-3 py-1.5 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
        title="登录云端账号以同步笔记"
      >
        <LogIn class="w-3.5 h-3.5" />
        <span>登录</span>
      </button>

      <!-- User Profile Dropdown -->
      <div ref="userMenuContainerRef" class="relative">
        <button
          id="user-profile-menu-btn"
          @click="isUserMenuOpen = !isUserMenuOpen"
          class="w-8 h-8 rounded-full flex items-center justify-center transition-colors border cursor-pointer relative"
          :class="
            isAuthenticated
              ? 'bg-blue-50 hover:bg-blue-100 text-blue-600 border-blue-200'
              : 'bg-slate-100 hover:bg-slate-200 text-slate-500 border-slate-200'
          "
          :title="isAuthenticated ? '账号与云端数据' : '本地缓存与工具'"
        >
          <User class="w-4 h-4" />
        </button>

        <div
          v-if="isUserMenuOpen"
          id="user-profile-dropdown"
          class="absolute right-0 mt-2 w-64 bg-white rounded-xl shadow-xl border border-gray-100 py-2 z-50 animate-in fade-in zoom-in-95 duration-100"
          @click.stop
        >
          <div class="px-4 py-2.5 border-b border-gray-100">
            <template v-if="isAuthenticated && currentUser">
              <div class="mb-2 pb-2 border-b border-gray-100">
                <div class="text-sm font-semibold text-gray-900 truncate">
                  {{ currentUser.displayName || currentUser.username }}
                </div>
                <div class="text-[11px] text-gray-400 truncate">
                  @{{ currentUser.username }}
                  <span aria-hidden="true"> · </span>
                  <span>{{ currentUser.role === 'admin' ? '管理员' : '成员' }}</span>
                </div>
              </div>
              <div class="flex items-center gap-1.5 text-xs font-semibold text-gray-800">
                <Database class="w-3.5 h-3.5 text-blue-600" />
                <span>服务端数据库直连</span>
              </div>
            </template>
            <template v-else>
              <div class="flex items-center gap-1.5 text-xs font-semibold text-gray-800">
                <HardDrive class="w-3.5 h-3.5 text-amber-600" />
                <span>本地缓存模式（未登录）</span>
              </div>
              <p class="mt-1 text-[11px] text-gray-400 leading-relaxed">
                数据仅保存在当前浏览器本地缓存，登录后可自动同步至云端。
              </p>
            </template>

            <div class="mt-2 flex items-center justify-between text-xs text-gray-500">
              <span>笔记总数</span>
              <span class="font-medium text-blue-600 tabular-nums">{{ notesCount }} 篇</span>
            </div>
            <div v-if="bookmarksCount !== undefined" class="mt-1 flex items-center justify-between text-xs text-gray-500">
              <span>网站书签</span>
              <span class="font-medium text-indigo-600 tabular-nums">{{ bookmarksCount }} 条</span>
            </div>
          </div>

          <div class="py-1 text-sm text-gray-700">
            <template v-if="!isAuthenticated">
              <button
                @click="emit('openLogin'); isUserMenuOpen = false;"
                id="user-menu-login-btn"
                class="w-full px-4 py-2 text-left text-blue-600 font-medium hover:bg-blue-50 flex items-center gap-2.5 cursor-pointer"
              >
                <LogIn class="w-4 h-4 text-blue-600" />
                <span>登录 / 注册云端账号</span>
              </button>
              <div class="my-1 border-t border-gray-100"></div>
            </template>

            <template v-else-if="hasLocalCache">
              <button
                @click="emit('openLocalSync'); isUserMenuOpen = false;"
                id="user-menu-sync-local-btn"
                class="w-full px-4 py-2 text-left text-blue-600 font-medium hover:bg-blue-50 flex items-center justify-between gap-2 cursor-pointer"
              >
                <span class="flex items-center gap-2.5">
                  <CloudUpload class="w-4 h-4 text-blue-600" />
                  <span>同步本地缓存到云端</span>
                </span>
                <span
                  v-if="localCacheNotesCount && localCacheNotesCount > 0"
                  class="text-[11px] text-blue-600 tabular-nums"
                >
                  {{ localCacheNotesCount }} 篇
                </span>
              </button>
              <div class="my-1 border-t border-gray-100"></div>
            </template>

            <button
              @click="emit('openShortcuts'); isUserMenuOpen = false;"
              class="w-full px-4 py-2 text-left hover:bg-gray-50 flex items-center gap-2.5 cursor-pointer"
            >
              <Keyboard class="w-4 h-4 text-gray-400" />
              <span>编辑器快捷键</span>
            </button>
            <button
              @click="emit('openImport'); isUserMenuOpen = false;"
              id="user-menu-import-btn"
              class="w-full px-4 py-2 text-left hover:bg-gray-50 flex items-center gap-2.5 cursor-pointer"
            >
              <Upload class="w-4 h-4 text-gray-400" />
              <span>导入笔记文件</span>
            </button>
            <button
              @click="emit('exportAll'); isUserMenuOpen = false;"
              id="user-menu-export-btn"
              class="w-full px-4 py-2 text-left hover:bg-gray-50 flex items-center gap-2.5 cursor-pointer"
            >
              <Download class="w-4 h-4 text-gray-400" />
              <span>{{ isAuthenticated ? '导出服务端全量备份' : '导出本地全量备份' }}</span>
            </button>
            <button
              v-if="isAuthenticated"
              @click="emit('openImportBackup'); isUserMenuOpen = false;"
              id="user-menu-import-backup-btn"
              class="w-full px-4 py-2 text-left hover:bg-gray-50 flex items-center gap-2.5 cursor-pointer"
            >
              <DatabaseBackup class="w-4 h-4 text-gray-400" />
              <span>导入服务端全量备份</span>
            </button>
            <template v-if="isAuthenticated">
              <div class="my-1 border-t border-gray-100"></div>
              <button
                @click="emit('logout'); isUserMenuOpen = false;"
                id="user-menu-logout-btn"
                class="w-full px-4 py-2 text-left text-rose-600 hover:bg-rose-50 flex items-center gap-2.5 cursor-pointer"
              >
                <LogOut class="w-4 h-4 text-rose-500" />
                <span>退出登录</span>
              </button>
            </template>
          </div>
        </div>
      </div>
    </div>
  </header>
</template>
