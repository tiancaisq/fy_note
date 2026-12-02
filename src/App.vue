<script setup lang="ts">
import type { NoteFormat } from './types';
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
</script>

<template>
  <StandaloneNotePage
    v-if="routeMode.isStandalone"
    :note-id="routeMode.noteId"
    :new-note-format="routeMode.newNoteFormat"
    :new-note-folder-id="routeMode.newNoteFolderId"
  />
  <WorkspaceApp v-else />
</template>
