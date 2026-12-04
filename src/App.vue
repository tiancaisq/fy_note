<script setup lang="ts">
import { onMounted } from 'vue';
import { Loader2 } from 'lucide-vue-next';
import type { NoteFormat } from './types';
import { useAuth } from './composables/useAuth';
import LoginModal from './components/LoginModal.vue';
import StandaloneNotePage from './components/StandaloneNotePage.vue';
import WorkspaceApp from './components/WorkspaceApp.vue';

function parseRouteMode(): {
  isStandalone: boolean;
  noteId?: string;
  newNoteFormat?: NoteFormat;
  newNoteFolderId?: string;
} {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawNew = (params.get('newNote') || '').trim().toLowerCase();
    if (rawNew === 'markdown' || rawNew === 'mindmap' || rawNew === 'drawio') {
      return {
        isStandalone: true,
        newNoteFormat: rawNew as NoteFormat,
        newNoteFolderId: params.get('folderId') || undefined,
      };
    }

    const noteId =
      params.get('noteId') ||
      params.get('note') ||
      (window.location.hash.startsWith('#note-') ? window.location.hash.substring(1) : null);
    if (noteId && noteId.trim()) {
      return {
        isStandalone: true,
        noteId: noteId.trim(),
      };
    }
  } catch {
    // fallback to workspace
  }
  return { isStandalone: false };
}

const routeMode = parseRouteMode();
const { isCheckingAuth, isLoginModalOpen, checkAuthStatus } = useAuth();

onMounted(() => {
  checkAuthStatus();
});
</script>

<template>
  <!-- Initial Session Verification State -->
  <div
    v-if="isCheckingAuth"
    class="h-screen w-screen flex flex-col items-center justify-center bg-[#f8fafc] gap-3 text-slate-500 antialiased"
  >
    <Loader2 class="w-6 h-6 text-blue-600 animate-spin" />
    <p class="text-xs font-medium text-slate-500">正在初始化工作区...</p>
  </div>

  <!-- Application Views (Accessible in both Guest Local-Cache and Authenticated Cloud modes) -->
  <template v-else>
    <StandaloneNotePage
      v-if="routeMode.isStandalone"
      :note-id="routeMode.noteId"
      :new-note-format="routeMode.newNoteFormat"
      :new-note-folder-id="routeMode.newNoteFolderId"
    />
    <WorkspaceApp v-else />

    <!-- Global Login / Register Modal -->
    <LoginModal v-if="isLoginModalOpen" />
  </template>
</template>
