<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted } from 'vue';
import { RefreshCw, AlertCircle, ArrowLeft } from 'lucide-vue-next';
import type { Note, NoteFormat } from '../types';
import {
  storageGetNoteDetail as apiGetNoteDetail,
  storageCreateNote as apiCreateNote,
  storageUpdateNote as apiUpdateNote,
} from '../utils/workspaceStorage';
import { createDefaultDrawioXml } from '../utils/drawioTemplates';
import { exportToXMind } from '../utils/xmind';
import NoteEditor from './NoteEditor.vue';
import MindMapEditor from './MindMapEditor.vue';
import DrawioEditor from './DrawioEditor.vue';

const props = defineProps<{
  noteId?: string;
  newNoteFormat?: NoteFormat;
  newNoteFolderId?: string;
}>();

const note = ref<Note | null>(null);
const isLoading = ref<boolean>(true);
const errorMessage = ref<string | null>(null);
const toastMessage = ref<string | null>(null);

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingUpdates: Partial<Note> | null = null;
let eventChannel: BroadcastChannel | null = null;

try {
  if (typeof BroadcastChannel !== 'undefined') {
    eventChannel = new BroadcastChannel('fengye-notes-events');
  }
} catch {
  eventChannel = null;
}

function notifyWorkspaceChanged(type: 'created' | 'updated', id: string) {
  try {
    eventChannel?.postMessage({ type, noteId: id, timestamp: Date.now() });
  } catch {
    // ignore
  }
}

function showToast(msg: string) {
  toastMessage.value = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastMessage.value = null;
  }, 2600);
}

function formatDateTime(d = new Date()) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function syncDocumentTitle(title?: string) {
  document.title = `${(title || '').trim() || '无标题笔记'} - 枫叶云笔记`;
}

watch(
  () => note.value?.title,
  (nextTitle) => {
    if (note.value) {
      syncDocumentTitle(nextTitle);
    }
  }
);

function buildDefaultContent(format: NoteFormat): {
  title: string;
  content: string;
  tags: string[];
} {
  if (format === 'mindmap') {
    const title = '无标题思维导图';
    const defaultMindMapJson = {
      root: {
        data: { text: title, expandState: 'expand' },
        children: [
          {
            data: { text: '分支主题 1', priority: 1 },
            children: [{ data: { text: '子主题 1.1' } }, { data: { text: '子主题 1.2' } }],
          },
          {
            data: { text: '分支主题 2', priority: 2 },
            children: [{ data: { text: '子主题 2.1' } }],
          },
          {
            data: { text: '分支主题 3', priority: 3 },
            children: [{ data: { text: '子主题 3.1' } }],
          },
        ],
      },
      template: 'default',
      theme: 'fresh-green',
    };
    return {
      title,
      content: JSON.stringify(defaultMindMapJson, null, 2),
      tags: ['思维导图'],
    };
  }

  if (format === 'drawio') {
    const title = '无标题图表';
    return {
      title,
      content: createDefaultDrawioXml(title, 'flowchart'),
      tags: ['Draw.io', '流程图'],
    };
  }

  const title = '无标题笔记';
  return {
    title,
    content: `# ${title}\n\n在这里开始编写你的笔记内容...\n`,
    tags: [],
  };
}

async function initStandaloneNote() {
  isLoading.value = true;
  errorMessage.value = null;

  try {
    if (props.newNoteFormat) {
      const defaults = buildDefaultContent(props.newNoteFormat);
      const created = await apiCreateNote({
        title: defaults.title,
        content: defaults.content,
        folderId: props.newNoteFolderId || '',
        format: props.newNoteFormat,
        tags: defaults.tags,
      });
      note.value = { ...created, contentLoaded: true };
      syncDocumentTitle(created.title);

      // Replace URL with ?noteId=... so refreshing reloads the same note instead of creating duplicates
      const nextUrl = `${window.location.pathname}?noteId=${encodeURIComponent(created.id)}`;
      window.history.replaceState({}, '', nextUrl);
      notifyWorkspaceChanged('created', created.id);
    } else if (props.noteId) {
      const detail = await apiGetNoteDetail(props.noteId);
      if (detail.isDeleted) {
        errorMessage.value = '该笔记已在回收站中，请先在工作区还原后再打开。';
        note.value = null;
      } else {
        note.value = { ...detail, contentLoaded: true };
        syncDocumentTitle(detail.title);
      }
    } else {
      errorMessage.value = '未指定要打开的笔记 ID';
    }
  } catch (err: any) {
    errorMessage.value = err?.message || '加载笔记失败，请检查服务器连接';
    note.value = null;
  } finally {
    isLoading.value = false;
  }
}

async function flushPendingSave(useKeepalive = false) {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!pendingUpdates || !note.value) return;

  const targetId = note.value.id;
  const payload = pendingUpdates;
  pendingUpdates = null;

  try {
    const updated = await apiUpdateNote(
      targetId,
      {
        title: payload.title,
        folderId: payload.folderId,
        format: payload.format,
        isStarred: payload.isStarred,
        isDeleted: payload.isDeleted,
        tags: payload.tags,
        content: payload.content,
        previewSvg: payload.previewSvg,
      },
      { keepalive: useKeepalive }
    );
    if (note.value && note.value.id === targetId) {
      note.value = {
        ...note.value,
        ...updated,
        content: updated.content !== undefined ? updated.content : note.value.content,
        contentLoaded: true,
      };
    }
    notifyWorkspaceChanged('updated', targetId);
  } catch (err: any) {
    if (!useKeepalive) {
      showToast(err?.message || '保存笔记失败');
    }
  }
}

function handleUpdateNote(id: string, updates: Partial<Note>) {
  if (!note.value || note.value.id !== id) return;

  const nowStr = formatDateTime();
  const nowMs = Date.now();
  note.value = {
    ...note.value,
    ...updates,
    updatedAt: nowStr,
    updatedAtMs: nowMs,
  };

  pendingUpdates = { ...(pendingUpdates || {}), ...updates };

  if (saveTimer) clearTimeout(saveTimer);
  const hasContentChange = updates.content !== undefined;
  const delayMs = hasContentChange ? 450 : 100;
  saveTimer = setTimeout(() => {
    flushPendingSave(false);
  }, delayMs);
}

async function handleExportNote(target: Note) {
  await flushPendingSave(false);
  const current = note.value || target;

  if (current.format === 'mindmap' || current.type === 'mindmap') {
    try {
      await exportToXMind(current.title || '无标题思维导图', current.content || '');
      showToast('已导出为 XMind 思维导图 (.xmind)');
    } catch {
      showToast('导出 XMind 文件失败');
    }
    return;
  }

  if (current.format === 'drawio' || current.type === 'drawio') {
    const blob = new Blob([current.content || ''], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${current.title || '无标题图表'}.drawio`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出为 Draw.io 图表文件 (.drawio)');
    return;
  }

  const blob = new Blob([current.content || ''], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${current.title || '无标题笔记'}.md`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('已导出为 Markdown 文件');
}

async function handleCloseEditor() {
  await flushPendingSave(true);
  window.close();
}

function handlePageHide() {
  flushPendingSave(true);
}

function handleVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    flushPendingSave(true);
  }
}

onMounted(() => {
  initStandaloneNote();
  window.addEventListener('pagehide', handlePageHide);
  document.addEventListener('visibilitychange', handleVisibilityChange);
});

onUnmounted(() => {
  flushPendingSave(true);
  window.removeEventListener('pagehide', handlePageHide);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  if (toastTimer) clearTimeout(toastTimer);
  try {
    eventChannel?.close();
  } catch {
    // ignore
  }
});
</script>

<template>
  <div id="standalone-note-page" class="h-screen w-screen flex flex-col bg-white overflow-hidden text-slate-800 font-sans antialiased">
    <!-- Loading State -->
    <div
      v-if="isLoading"
      class="flex-1 flex flex-col items-center justify-center bg-slate-50/40 gap-3 text-slate-500"
    >
      <RefreshCw class="w-6 h-6 text-blue-500 animate-spin" />
      <p class="text-sm font-medium text-slate-600">
        {{ newNoteFormat ? '正在创建新笔记...' : '正在加载笔记内容...' }}
      </p>
    </div>

    <!-- Error / Not Found State -->
    <div
      v-else-if="errorMessage || !note"
      class="flex-1 flex flex-col items-center justify-center bg-slate-50/50 gap-3 px-6 text-center"
    >
      <div class="w-12 h-12 rounded-full bg-rose-50 text-rose-500 flex items-center justify-center">
        <AlertCircle class="w-6 h-6" />
      </div>
      <p class="text-sm font-semibold text-slate-800">无法打开笔记</p>
      <p class="text-xs text-slate-500 max-w-md">{{ errorMessage || '未找到该笔记或已被删除' }}</p>
      <div class="mt-2 flex items-center gap-2.5">
        <button
          @click="initStandaloneNote"
          class="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-lg shadow-sm transition-colors cursor-pointer flex items-center gap-1.5"
        >
          <RefreshCw class="w-3.5 h-3.5" />
          <span>重新加载</span>
        </button>
        <a
          href="/"
          class="px-4 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5"
        >
          <ArrowLeft class="w-3.5 h-3.5" />
          <span>返回工作区</span>
        </a>
      </div>
    </div>

    <!-- Pure Note Editor View (No Header / No Sidebar / No Tab Bar) -->
    <template v-else>
      <DrawioEditor
        v-if="note.format === 'drawio' || note.type === 'drawio'"
        :is-active="true"
        :note="note"
        @close="handleCloseEditor"
        @update-note="handleUpdateNote"
      />

      <MindMapEditor
        v-else-if="note.format === 'mindmap' || note.type === 'mindmap'"
        :is-active="true"
        :note="note"
        @close="handleCloseEditor"
        @update-note="handleUpdateNote"
      />

      <NoteEditor
        v-else
        :is-active="true"
        :note="note"
        mode="split"
        @close="handleCloseEditor"
        @update-note="handleUpdateNote"
        @export-note="handleExportNote"
      />
    </template>

    <!-- Toast Feedback -->
    <div
      v-if="toastMessage"
      id="standalone-note-toast"
      class="fixed bottom-6 right-6 z-50 bg-slate-900 text-white px-4 py-2 rounded-lg shadow-xl text-xs font-medium flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-150"
    >
      <span class="w-2 h-2 rounded-full bg-emerald-400"></span>
      <span>{{ toastMessage }}</span>
    </div>
  </div>
</template>
