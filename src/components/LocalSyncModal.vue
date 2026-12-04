<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import {
  X,
  CloudUpload,
  AlertCircle,
  Loader2,
  Trash2,
} from 'lucide-vue-next';
import { apiImportFullBackup, type BackupImportResult } from '../utils/serverApi';
import {
  clearLocalCache,
  exportLocalCacheAsBackupPayload,
  type LocalCacheSummary,
} from '../utils/localCacheStore';

const props = defineProps<{
  summary: LocalCacheSummary;
  accountName?: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'synced', result: BackupImportResult, clearedLocal: boolean): void;
  (e: 'cleared'): void;
}>();

const clearAfterSync = ref<boolean>(true);
const isSubmitting = ref<boolean>(false);
const errorMessage = ref<string>('');
const confirmClearStep = ref<boolean>(false);

const totalNotesCount = computed(
  () => props.summary.notesCount + props.summary.trashedNotesCount
);

function handleClose() {
  if (isSubmitting.value) return;
  emit('close');
}

function handleKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && !isSubmitting.value) {
    e.stopPropagation();
    emit('close');
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown, true);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown, true);
});

async function handleSyncToCloud() {
  if (isSubmitting.value) return;
  errorMessage.value = '';
  isSubmitting.value = true;

  try {
    const payload = exportLocalCacheAsBackupPayload();
    const result = await apiImportFullBackup(payload, 'merge');
    let clearedLocal = false;
    if (clearAfterSync.value) {
      clearLocalCache();
      clearedLocal = true;
    }
    emit('synced', result, clearedLocal);
    emit('close');
  } catch (err: any) {
    errorMessage.value = err?.message || '同步本地缓存到云端失败，请稍后重试';
  } finally {
    isSubmitting.value = false;
  }
}

function handleClearLocalCache() {
  if (isSubmitting.value) return;
  if (!confirmClearStep.value) {
    confirmClearStep.value = true;
    return;
  }
  clearLocalCache();
  emit('cleared');
  emit('close');
}
</script>

<template>
  <div
    id="local-sync-modal-backdrop"
    class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
    @click.self="handleClose"
  >
    <div
      id="local-sync-modal"
      class="w-full max-w-md bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="local-sync-modal-title"
    >
      <!-- Header -->
      <div class="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
        <div class="flex items-start gap-3">
          <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
            <CloudUpload class="w-5 h-5" />
          </div>
          <div>
            <h2 id="local-sync-modal-title" class="text-base font-semibold text-slate-900">
              检测到本地缓存数据
            </h2>
            <p class="text-xs text-slate-500 mt-0.5 leading-relaxed">
              是否将未登录期间保存在浏览器中的笔记与书签同步到
              <span v-if="accountName" class="font-medium text-slate-700">{{ accountName }}</span>
              <span v-else>当前云端账号</span>？
            </p>
          </div>
        </div>
        <button
          type="button"
          @click="handleClose"
          :disabled="isSubmitting"
          class="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-md transition-colors cursor-pointer disabled:opacity-40"
          title="暂不同步"
          aria-label="关闭同步提示"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- Body -->
      <div class="p-5 space-y-4 overflow-y-auto">
        <!-- 4-column Summary Stats -->
        <div class="grid grid-cols-4 gap-2">
          <div class="px-3 py-2.5 rounded-lg border border-slate-200/80 bg-white">
            <div class="text-[11px] text-slate-500">笔记目录</div>
            <div class="text-base font-semibold text-slate-900 tabular-nums mt-0.5">
              {{ summary.foldersCount }}
            </div>
          </div>
          <div class="px-3 py-2.5 rounded-lg border border-slate-200/80 bg-white">
            <div class="text-[11px] text-slate-500">本地笔记</div>
            <div class="text-base font-semibold text-blue-600 tabular-nums mt-0.5">
              {{ totalNotesCount }}
            </div>
          </div>
          <div class="px-3 py-2.5 rounded-lg border border-slate-200/80 bg-white">
            <div class="text-[11px] text-slate-500">书签目录</div>
            <div class="text-base font-semibold text-slate-900 tabular-nums mt-0.5">
              {{ summary.bookmarkCategoriesCount }}
            </div>
          </div>
          <div class="px-3 py-2.5 rounded-lg border border-slate-200/80 bg-white">
            <div class="text-[11px] text-slate-500">网站书签</div>
            <div class="text-base font-semibold text-indigo-600 tabular-nums mt-0.5">
              {{ summary.bookmarksCount }}
            </div>
          </div>
        </div>

        <!-- Merge Strategy Note -->
        <div class="rounded-lg bg-slate-50 border border-slate-200/70 px-3.5 py-2.5 text-xs text-slate-600 leading-relaxed space-y-1">
          <p>
            同步采用<strong class="font-medium text-slate-800">安全合并</strong>策略：会将本地缓存中的目录、笔记正文与书签合并写入云端数据库，不会覆盖或删除您云端账号中已有的数据。
          </p>
          <p v-if="summary.trashedNotesCount > 0" class="text-slate-500 tabular-nums">
            其中包含 {{ summary.trashedNotesCount }} 篇位于回收站的本地笔记，也将一并保留状态同步。
          </p>
        </div>

        <!-- Clear Local Cache Option -->
        <label class="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
          <input
            id="local-sync-clear-checkbox"
            type="checkbox"
            v-model="clearAfterSync"
            :disabled="isSubmitting"
            class="rounded accent-blue-600"
          />
          <span>同步完成后清空当前浏览器本地缓存（避免下次重复提示）</span>
        </label>

        <!-- Error Banner -->
        <div
          v-if="errorMessage"
          role="alert"
          class="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
        >
          <AlertCircle class="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
          <span class="leading-relaxed">{{ errorMessage }}</span>
        </div>
      </div>

      <!-- Footer -->
      <div class="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-2">
        <button
          id="btn-discard-local-cache"
          type="button"
          @click="handleClearLocalCache"
          :disabled="isSubmitting"
          class="text-xs font-medium px-2 py-1 rounded-md transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-40"
          :class="
            confirmClearStep
              ? 'text-rose-700 bg-rose-100 hover:bg-rose-200'
              : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
          "
        >
          <Trash2 class="w-3.5 h-3.5" />
          <span>{{ confirmClearStep ? '再次点击确认清空' : '清空本地缓存' }}</span>
        </button>

        <div class="flex items-center gap-2">
          <button
            id="btn-skip-local-sync"
            type="button"
            @click="handleClose"
            :disabled="isSubmitting"
            class="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-800 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          >
            暂不同步
          </button>
          <button
            id="btn-confirm-local-sync"
            type="button"
            @click="handleSyncToCloud"
            :disabled="isSubmitting"
            class="px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Loader2 v-if="isSubmitting" class="w-3.5 h-3.5 animate-spin" />
            <span>{{ isSubmitting ? '正在同步到云端...' : '立即同步到云端' }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
