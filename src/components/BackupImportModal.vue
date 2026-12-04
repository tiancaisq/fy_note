<script setup lang="ts">
import { ref, computed } from 'vue';
import {
  X,
  Upload,
  FileJson,
  AlertTriangle,
  AlertCircle,
  Loader2,
  DatabaseBackup,
  RefreshCw,
} from 'lucide-vue-next';
import { apiImportFullBackup, type BackupImportResult } from '../utils/serverApi';

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'imported', result: BackupImportResult): void;
}>();

interface ParsedBackupPreview {
  fileName: string;
  fileSize: number;
  sourceVersion: string;
  isLegacy: boolean;
  exportedAt: string;
  foldersCount: number;
  notesCount: number;
  trashedNotesCount: number;
  mindmapCount: number;
  drawioCount: number;
  bookmarkCategoriesCount: number;
  bookmarksCount: number;
  frequentFoldersCount: number;
}

const MAX_FILE_BYTES = 48 * 1024 * 1024; // 48MB (matches Express 50mb JSON limit)

const fileInputRef = ref<HTMLInputElement | null>(null);
const isDragging = ref(false);
const parseError = ref('');
const submitError = ref('');
const isSubmitting = ref(false);

const parsedPayload = ref<any>(null);
const preview = ref<ParsedBackupPreview | null>(null);
const importMode = ref<'merge' | 'replace'>('merge');
const confirmReplaceChecked = ref(false);

const canSubmit = computed(() => {
  if (!parsedPayload.value || !preview.value || isSubmitting.value) return false;
  if (importMode.value === 'replace' && !confirmReplaceChecked.value) return false;
  return true;
});

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function detectNoteFormat(n: any): string {
  const raw = String(n?.format || n?.type || '').trim().toLowerCase();
  if (raw === 'mindmap' || raw === 'km' || raw === 'xmind') return 'mindmap';
  if (raw === 'drawio' || raw === 'diagram') return 'drawio';
  const content = typeof n?.content === 'string' ? n.content.trim() : '';
  if (content.startsWith('{') && content.includes('"root"')) return 'mindmap';
  if (content.startsWith('<mxfile') || content.startsWith('<mxGraphModel')) return 'drawio';
  return 'markdown';
}

function inspectBackupPayload(raw: any, fileName: string, fileSize: number): ParsedBackupPreview {
  if (!raw || typeof raw !== 'object') {
    throw new Error('备份文件格式无效，顶层必须是 JSON 对象或笔记数组');
  }

  let root: any = raw;
  let unwrappedLegacyArray = false;
  if (Array.isArray(raw)) {
    root = { version: 'legacy-array', notes: raw };
    unwrappedLegacyArray = true;
  } else if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
    const inner = raw.data;
    if (
      Array.isArray(inner.notes) ||
      Array.isArray(inner.folders) ||
      Array.isArray(inner.bookmarks)
    ) {
      root = inner;
    }
  }

  const folders = Array.isArray(root.folders) ? root.folders : [];
  const notes = Array.isArray(root.notes) ? root.notes : [];
  const bookmarkCategories = Array.isArray(root.bookmarkCategories)
    ? root.bookmarkCategories
    : Array.isArray(root.bookmark_categories)
    ? root.bookmark_categories
    : [];
  const bookmarks = Array.isArray(root.bookmarks) ? root.bookmarks : [];

  if (
    folders.length === 0 &&
    notes.length === 0 &&
    bookmarkCategories.length === 0 &&
    bookmarks.length === 0
  ) {
    throw new Error('文件中未检测到可导入的目录、笔记或书签数据，请确认选择了正确的备份文件');
  }

  const rawVersion = String(root.version || '').trim();
  const isV4 = /^4\./.test(rawVersion);
  const sourceVersion = rawVersion
    ? rawVersion
    : unwrappedLegacyArray
    ? '旧版纯笔记数组'
    : bookmarkCategories.length > 0 || bookmarks.length > 0
    ? '旧版备份 (v3)'
    : '旧版备份 (v1/v2)';

  const exportedAtRaw = root.exportedAt || root.exported_at || root.timestamp || '';
  let exportedAt = '';
  if (exportedAtRaw) {
    const d = new Date(exportedAtRaw);
    exportedAt = Number.isNaN(d.getTime())
      ? String(exportedAtRaw)
      : d.toLocaleString('zh-CN', { hour12: false });
  }

  let trashedNotesCount = 0;
  let mindmapCount = 0;
  let drawioCount = 0;
  for (const n of notes) {
    if (!n || typeof n !== 'object') continue;
    if (n.isDeleted === true || n.isDeleted === 1 || n.is_deleted === 1 || n.is_deleted === true) {
      trashedNotesCount++;
    }
    const fmt = detectNoteFormat(n);
    if (fmt === 'mindmap') mindmapCount++;
    else if (fmt === 'drawio') drawioCount++;
  }

  let frequentFoldersCount = 0;
  if (Array.isArray(root.frequentFolderIds)) {
    frequentFoldersCount = root.frequentFolderIds.length;
  } else if (Array.isArray(root.frequent_folder_ids)) {
    frequentFoldersCount = root.frequent_folder_ids.length;
  } else if (Array.isArray(root.frequentFolders)) {
    frequentFoldersCount = root.frequentFolders.length;
  } else {
    frequentFoldersCount = folders.filter(
      (f: any) => f && (f.isFrequent === true || f.isFrequent === 1 || f.is_frequent === 1)
    ).length;
  }

  return {
    fileName,
    fileSize,
    sourceVersion,
    isLegacy: !isV4,
    exportedAt,
    foldersCount: folders.length,
    notesCount: notes.length,
    trashedNotesCount,
    mindmapCount,
    drawioCount,
    bookmarkCategoriesCount: bookmarkCategories.length,
    bookmarksCount: bookmarks.length,
    frequentFoldersCount,
  };
}

function resetSelection() {
  parsedPayload.value = null;
  preview.value = null;
  parseError.value = '';
  submitError.value = '';
  confirmReplaceChecked.value = false;
  if (fileInputRef.value) {
    fileInputRef.value.value = '';
  }
}

async function processFile(file: File) {
  parseError.value = '';
  submitError.value = '';
  confirmReplaceChecked.value = false;

  if (!file.name.toLowerCase().endsWith('.json') && file.type !== 'application/json') {
    parseError.value = '请选择 .json 格式的全量备份文件';
    return;
  }

  if (file.size > MAX_FILE_BYTES) {
    parseError.value = '备份文件体积超过 48MB 上限，请拆分后再试';
    return;
  }

  try {
    const text = await file.text();
    const cleanedText = text.replace(/^\uFEFF/, '').trim();
    if (!cleanedText) {
      parseError.value = '所选备份文件内容为空';
      return;
    }
    const json = JSON.parse(cleanedText);
    const info = inspectBackupPayload(json, file.name, file.size);
    parsedPayload.value = json;
    preview.value = info;
  } catch (err: any) {
    parsedPayload.value = null;
    preview.value = null;
    if (err instanceof SyntaxError) {
      parseError.value = 'JSON 语法解析失败，文件可能已损坏或不是有效的备份文件';
    } else {
      parseError.value = err?.message || '解析备份文件失败';
    }
  }
}

function handleFileChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    processFile(file);
  }
}

function handleDrop(e: DragEvent) {
  isDragging.value = false;
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    processFile(file);
  }
}

function handleClose() {
  if (isSubmitting.value) return;
  emit('close');
}

async function handleSubmit() {
  if (!canSubmit.value) return;
  submitError.value = '';
  isSubmitting.value = true;
  try {
    const result = await apiImportFullBackup(parsedPayload.value, importMode.value);
    emit('imported', result);
    emit('close');
  } catch (err: any) {
    submitError.value = err?.message || '服务端导入失败，请检查网络或备份文件后重试';
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <div
    id="backup-import-modal-backdrop"
    class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
    @click.self="handleClose"
  >
    <div
      id="backup-import-modal"
      class="w-full max-w-lg bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="backup-import-modal-title"
    >
      <!-- Header -->
      <div class="px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
        <div class="flex items-start gap-3">
          <div class="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
            <DatabaseBackup class="w-5 h-5" />
          </div>
          <div>
            <h2 id="backup-import-modal-title" class="text-base font-semibold text-slate-900">
              导入服务端全量备份
            </h2>
            <p class="text-xs text-slate-500 mt-0.5">
              支持当前 v4.0 备份文件，并自动兼容 v1/v2/v3 旧版本 JSON 数据备份
            </p>
          </div>
        </div>
        <button
          @click="handleClose"
          :disabled="isSubmitting"
          class="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-md transition-colors cursor-pointer disabled:opacity-40"
          title="关闭"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- Body -->
      <div class="p-5 space-y-4 overflow-y-auto">
        <input
          ref="fileInputRef"
          id="backup-import-file-input"
          type="file"
          accept=".json,application/json"
          class="hidden"
          @change="handleFileChange"
        />

        <!-- Dropzone (when no file loaded) -->
        <div
          v-if="!preview"
          id="backup-import-dropzone"
          @click="fileInputRef?.click()"
          @dragover.prevent="isDragging = true"
          @dragleave.prevent="isDragging = false"
          @drop.prevent="handleDrop"
          class="border-2 border-dashed rounded-xl px-5 py-8 text-center transition-colors cursor-pointer"
          :class="
            isDragging
              ? 'border-blue-500 bg-blue-50/60'
              : 'border-slate-200 hover:border-blue-400 hover:bg-slate-50/70'
          "
        >
          <div class="w-11 h-11 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
            <Upload class="w-5 h-5" />
          </div>
          <p class="text-sm font-medium text-slate-800">
            点击选择或拖拽全量备份 .json 文件至此
          </p>
          <p class="text-xs text-slate-400 mt-1.5">
            支持服务端导出的全量 JSON、旧版目录/笔记/书签备份及纯笔记数组（最大 48MB）
          </p>
        </div>

        <!-- Parsed File Summary & Live Stats -->
        <div v-else class="space-y-3.5">
          <div class="flex items-center justify-between gap-3 px-3.5 py-3 rounded-lg bg-slate-50 border border-slate-200/80">
            <div class="flex items-center gap-2.5 min-w-0">
              <FileJson class="w-5 h-5 text-blue-600 shrink-0" />
              <div class="min-w-0">
                <div class="text-sm font-medium text-slate-800 truncate">
                  {{ preview.fileName }}
                </div>
                <div class="text-[11px] text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                  <span class="tabular-nums">{{ formatFileSize(preview.fileSize) }}</span>
                  <span aria-hidden="true">·</span>
                  <span>来源版本：{{ preview.sourceVersion }}</span>
                  <template v-if="preview.exportedAt">
                    <span aria-hidden="true">·</span>
                    <span class="tabular-nums">导出于 {{ preview.exportedAt }}</span>
                  </template>
                </div>
              </div>
            </div>
            <button
              type="button"
              @click="resetSelection"
              :disabled="isSubmitting"
              class="shrink-0 text-xs font-medium text-slate-600 hover:text-blue-600 px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:border-blue-300 transition-colors cursor-pointer flex items-center gap-1 disabled:opacity-50"
            >
              <RefreshCw class="w-3 h-3" />
              <span>更换文件</span>
            </button>
          </div>

          <!-- Compact 4-column Stats -->
          <div class="grid grid-cols-4 gap-2">
            <div class="px-3 py-2.5 rounded-lg border border-slate-200/80 bg-white">
              <div class="text-[11px] text-slate-500">笔记目录</div>
              <div class="text-base font-semibold text-slate-900 tabular-nums mt-0.5">
                {{ preview.foldersCount }}
              </div>
            </div>
            <div class="px-3 py-2.5 rounded-lg border border-slate-200/80 bg-white">
              <div class="text-[11px] text-slate-500">笔记总数</div>
              <div class="text-base font-semibold text-blue-600 tabular-nums mt-0.5">
                {{ preview.notesCount }}
              </div>
            </div>
            <div class="px-3 py-2.5 rounded-lg border border-slate-200/80 bg-white">
              <div class="text-[11px] text-slate-500">书签目录</div>
              <div class="text-base font-semibold text-slate-900 tabular-nums mt-0.5">
                {{ preview.bookmarkCategoriesCount }}
              </div>
            </div>
            <div class="px-3 py-2.5 rounded-lg border border-slate-200/80 bg-white">
              <div class="text-[11px] text-slate-500">网站书签</div>
              <div class="text-base font-semibold text-indigo-600 tabular-nums mt-0.5">
                {{ preview.bookmarksCount }}
              </div>
            </div>
          </div>

          <!-- Extra breakdown / Legacy migration note -->
          <div
            v-if="preview.isLegacy || preview.mindmapCount > 0 || preview.drawioCount > 0 || preview.trashedNotesCount > 0"
            class="text-xs text-slate-600 bg-slate-50/90 border border-slate-200/70 rounded-lg px-3.5 py-2.5 space-y-1"
          >
            <div
              v-if="preview.mindmapCount > 0 || preview.drawioCount > 0 || preview.trashedNotesCount > 0"
              class="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-500"
            >
              <span v-if="preview.mindmapCount > 0" class="tabular-nums">思维导图 {{ preview.mindmapCount }} 篇</span>
              <span v-if="preview.drawioCount > 0" class="tabular-nums">流程图 {{ preview.drawioCount }} 篇</span>
              <span v-if="preview.frequentFoldersCount > 0" class="tabular-nums">常用目录 {{ preview.frequentFoldersCount }} 个</span>
              <span v-if="preview.trashedNotesCount > 0" class="tabular-nums">回收站笔记 {{ preview.trashedNotesCount }} 篇</span>
            </div>
            <p v-if="preview.isLegacy" class="text-blue-700 leading-relaxed">
              已识别为旧版本备份：导入时将自动兼容字段命名、识别脑图与流程图格式，并在服务端重建全文检索索引。
            </p>
          </div>

          <!-- Import Mode Selector -->
          <div class="space-y-2 pt-1">
            <div class="text-xs font-medium text-slate-700">导入方式</div>
            <div class="grid grid-cols-1 gap-2">
              <label
                class="flex items-start gap-3 p-3 rounded-lg border transition-colors cursor-pointer"
                :class="
                  importMode === 'merge'
                    ? 'border-blue-500 bg-blue-50/40'
                    : 'border-slate-200 hover:border-slate-300 bg-white'
                "
              >
                <input
                  type="radio"
                  name="backup-import-mode"
                  value="merge"
                  v-model="importMode"
                  class="mt-0.5 accent-blue-600"
                />
                <div class="min-w-0">
                  <div class="text-sm font-medium text-slate-900">合并导入（推荐）</div>
                  <p class="text-xs text-slate-500 mt-0.5 leading-relaxed">
                    保留当前账号中已有数据，按记录标识更新同 ID 内容并补充导入新增的目录、笔记与书签。
                  </p>
                </div>
              </label>

              <label
                class="flex items-start gap-3 p-3 rounded-lg border transition-colors cursor-pointer"
                :class="
                  importMode === 'replace'
                    ? 'border-rose-500 bg-rose-50/40'
                    : 'border-slate-200 hover:border-slate-300 bg-white'
                "
              >
                <input
                  type="radio"
                  name="backup-import-mode"
                  value="replace"
                  v-model="importMode"
                  class="mt-0.5 accent-rose-600"
                />
                <div class="min-w-0">
                  <div class="text-sm font-medium text-slate-900">覆盖导入</div>
                  <p class="text-xs text-slate-500 mt-0.5 leading-relaxed">
                    先清空当前账号在服务端的所有目录、笔记与书签，再完全按备份文件恢复数据。
                  </p>
                </div>
              </label>
            </div>
          </div>

          <!-- Replace mode safety confirmation -->
          <div
            v-if="importMode === 'replace'"
            class="rounded-lg border border-rose-200 bg-rose-50/70 p-3 space-y-2"
          >
            <div class="flex items-start gap-2 text-xs text-rose-700 leading-relaxed">
              <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <span>覆盖导入会清除当前账号在服务端已有的全部目录、笔记、标签与书签，操作不可撤销。建议先导出当前数据作为备份。</span>
            </div>
            <label class="flex items-center gap-2 text-xs font-medium text-rose-900 cursor-pointer select-none pl-6">
              <input
                id="backup-import-confirm-replace"
                type="checkbox"
                v-model="confirmReplaceChecked"
                class="rounded accent-rose-600"
              />
              <span>我已了解风险，确认清空当前账号数据并覆盖恢复</span>
            </label>
          </div>
        </div>

        <!-- Validation / API Error Banner -->
        <div
          v-if="parseError || submitError"
          role="alert"
          class="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700"
        >
          <AlertCircle class="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
          <span class="leading-relaxed">{{ parseError || submitError }}</span>
        </div>
      </div>

      <!-- Footer -->
      <div class="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2.5">
        <button
          type="button"
          @click="handleClose"
          :disabled="isSubmitting"
          class="px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-800 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
        >
          取消
        </button>
        <button
          id="backup-import-submit-btn"
          type="button"
          @click="handleSubmit"
          :disabled="!canSubmit"
          class="px-4 py-1.5 text-xs font-medium text-white rounded-lg shadow-sm transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          :class="
            importMode === 'replace'
              ? 'bg-rose-600 hover:bg-rose-700'
              : 'bg-blue-600 hover:bg-blue-700'
          "
        >
          <Loader2 v-if="isSubmitting" class="w-3.5 h-3.5 animate-spin" />
          <span>
            {{
              isSubmitting
                ? '正在写入服务器...'
                : importMode === 'replace'
                ? '确认覆盖导入'
                : '开始合并导入'
            }}
          </span>
        </button>
      </div>
    </div>
  </div>
</template>
