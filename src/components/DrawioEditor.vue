<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue';
import {
  X,
  Download,
  Maximize2,
  Minimize2,
  Sparkles,
  Check,
  CheckCheck,
  LayoutGrid,
  ChevronDown,
  RefreshCw,
  Eye,
  FileCode2,
  Tag as TagIcon,
  Palette,
  Layers,
  FileDown,
  AlertCircle,
  HelpCircle,
  Undo2,
  Redo2,
  Sliders,
  FileImage
} from 'lucide-vue-next';
import { Note } from '../types';
import DrawioIcon from './icons/DrawioIcon.vue';
import {
  DRAWIO_TEMPLATES,
  DrawioTemplateInfo,
  createDefaultDrawioXml,
  extractDrawioXml,
  extractDrawioTextNodes,
  generateFallbackSvgPreview
} from '../utils/drawioTemplates';

const props = withDefaults(
  defineProps<{
    note: Note;
    isActive?: boolean;
  }>(),
  {
    isActive: true,
  }
);

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'updateNote', id: string, updates: Partial<Note>): void;
}>();

// Local state
const localTitle = ref(props.note.title || '无标题图表');
const localTags = ref<string[]>([...(props.note.tags || [])]);
const newTagInput = ref('');
const isFullscreen = ref(false);
const saveStatus = ref<'saved' | 'saving' | 'ready'>('saved');
const lastSavedTime = ref<string>('');

// Draw.io UI and Configuration options
const drawioUiTheme = ref<'atlas' | 'min' | 'sketch' | 'kennedy'>('atlas');
const isDarkMode = ref(false);
const isGridEnabled = ref(true);

// Editor View Modes: 'iframe' (Embedded Draw.io app) or 'xml' (Raw XML Source view) or 'preview' (SVG Preview)
const activeViewTab = ref<'editor' | 'xml' | 'preview'>('editor');

// Templates modal / dropdown
const isTemplateModalOpen = ref(false);
const selectedTemplateToApply = ref<DrawioTemplateInfo | null>(null);

let isMouseDownOnTemplateBackdrop = false;

function handleTemplateBackdropMouseDown(e: MouseEvent) {
  isMouseDownOnTemplateBackdrop = e.target === e.currentTarget;
}

function handleTemplateBackdropClick(e: MouseEvent) {
  if (isMouseDownOnTemplateBackdrop && e.target === e.currentTarget) {
    isTemplateModalOpen.value = false;
  }
  isMouseDownOnTemplateBackdrop = false;
}

// Export dropdown
const isExportMenuOpen = ref(false);
const exportMenuRef = ref<HTMLElement | null>(null);

// UI Styles dropdown
const isUiThemeMenuOpen = ref(false);
const uiThemeMenuRef = ref<HTMLElement | null>(null);

// Iframe reference & state
const iframeRef = ref<HTMLIFrameElement | null>(null);
const isIframeLoaded = ref(false);
const isIframeReady = ref(false);
const iframeError = ref(false);
const iframeErrorMessage = ref('');
let iframeInitTimeout: any = null;

// Current XML Content
const currentXml = ref<string>(extractDrawioXml(props.note.content || ''));
const rawXmlDraft = ref<string>(currentXml.value);

// Build Draw.io Embed URL
const drawioEmbedUrl = computed(() => {
  const params = new URLSearchParams({
    embed: '1',
    ui: drawioUiTheme.value,
    spin: '1',
    proto: 'json',
    configure: '1',
    noSaveBtn: '1',
    saveAndExit: '0',
    lang: 'zh',
    libraries: '1',
    dark: isDarkMode.value ? '1' : '0',
  });
  return `https://embed.diagrams.net/?${params.toString()}`;
});

// Format timestamp helper
function formatCurrentTime() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// PostMessage Sender to Draw.io
function postToDrawio(msg: any) {
  if (iframeRef.value && iframeRef.value.contentWindow) {
    try {
      iframeRef.value.contentWindow.postMessage(JSON.stringify(msg), '*');
    } catch (e) {
      console.warn('Failed to postMessage to Draw.io iframe', e);
    }
  }
}

// Save logic
function saveDiagram(newXml?: string) {
  const xmlToSave = newXml || currentXml.value;
  currentXml.value = xmlToSave;
  rawXmlDraft.value = xmlToSave;

  saveStatus.value = 'saving';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const nowStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  lastSavedTime.value = formatCurrentTime();

  // Extract text labels for search indexing
  const textNodes = extractDrawioTextNodes(xmlToSave);
  const fallbackSvg = generateFallbackSvgPreview(localTitle.value, textNodes);

  emit('updateNote', props.note.id, {
    title: localTitle.value,
    content: xmlToSave,
    tags: localTags.value,
    updatedAt: nowStr,
    previewSvg: props.note.previewSvg || fallbackSvg,
  });

  setTimeout(() => {
    saveStatus.value = 'saved';
  }, 350);

  // Request SVG export to update preview thumbnail
  if (isIframeReady.value) {
    postToDrawio({ action: 'export', format: 'xmlsvg', spin: '0' });
  }
}

// Handle Draw.io postMessage protocol
function handleWindowMessage(event: MessageEvent) {
  // Only accept messages from this editor's own Draw.io iframe
  if (iframeRef.value?.contentWindow && event.source !== iframeRef.value.contentWindow) {
    return;
  }
  // Only accept string data from postMessage
  if (typeof event.data !== 'string') return;

  try {
    const msg = JSON.parse(event.data);
    if (!msg || !msg.event) return;

    // 1. Initial configuration request from Draw.io
    if (msg.event === 'configure') {
      postToDrawio({
        action: 'configure',
        config: {
          defaultFonts: ['PingFang SC', 'Microsoft YaHei', 'Segoe UI', 'Helvetica Neue', 'Arial', 'sans-serif'],
          defaultCustomShapes: [],
          enableCustomLibraries: true,
          compressXml: false,
        },
      });
      return;
    }

    // 2. Init Event: Draw.io is loaded and waiting for document XML
    if (msg.event === 'init') {
      isIframeLoaded.value = true;
      isIframeReady.value = true;
      iframeError.value = false;
      if (iframeInitTimeout) clearTimeout(iframeInitTimeout);

      // Send the current diagram XML to draw.io
      postToDrawio({
        action: 'load',
        autosave: 1,
        xml: currentXml.value,
        title: localTitle.value,
      });

      // Request SVG preview
      setTimeout(() => {
        postToDrawio({ action: 'export', format: 'xmlsvg', spin: '0' });
      }, 500);
      return;
    }

    // 3. Save Event: User clicked Save button inside Draw.io
    if (msg.event === 'save') {
      if (msg.xml) {
        saveDiagram(msg.xml);
      }
      return;
    }

    // 4. Autosave Event: Draw.io autosaved changes
    if (msg.event === 'autosave') {
      if (msg.xml) {
        currentXml.value = msg.xml;
        rawXmlDraft.value = msg.xml;
        saveDiagram(msg.xml);
      }
      return;
    }

    // 5. Export Event: Received exported format data
    if (msg.event === 'export') {
      if (msg.format === 'xmlsvg' || msg.format === 'svg') {
        if (msg.data && msg.data.startsWith('data:image/svg+xml')) {
          try {
            const svgContent = decodeURIComponent(msg.data.split(',')[1]);
            emit('updateNote', props.note.id, {
              previewSvg: svgContent,
            });
          } catch {}
        }
      } else if (msg.message && msg.message.format) {
        handleDownloadExportedData(msg.data, msg.message.format);
      }
      return;
    }

    // 6. Exit Event
    if (msg.event === 'exit') {
      saveDiagram();
      emit('close');
      return;
    }
  } catch (err) {
    // Ignore non-JSON messages from other browser extensions
  }
}

// Download exported file
function handleDownloadExportedData(dataUri: string, format: string) {
  const filename = `${localTitle.value || 'Drawio图表'}.${format}`;
  const a = document.createElement('a');
  a.href = dataUri;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// Export actions
function triggerExport(format: 'drawio' | 'xml' | 'svg' | 'png') {
  isExportMenuOpen.value = false;

  if (format === 'drawio' || format === 'xml') {
    const blob = new Blob([currentXml.value], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${localTitle.value || '图表'}.${format === 'drawio' ? 'drawio' : 'xml'}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return;
  }

  if (isIframeReady.value) {
    postToDrawio({
      action: 'export',
      format: format,
      spin: '1',
    });
  } else {
    // Fallback export for SVG when iframe is not ready
    const textNodes = extractDrawioTextNodes(currentXml.value);
    const svgStr = generateFallbackSvgPreview(localTitle.value, textNodes);
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${localTitle.value || '图表'}.svg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}

// Apply selected template
function handleApplyTemplate(template: DrawioTemplateInfo) {
  currentXml.value = template.xml;
  rawXmlDraft.value = template.xml;
  saveDiagram(template.xml);

  if (isIframeReady.value) {
    postToDrawio({
      action: 'load',
      autosave: 1,
      xml: template.xml,
      title: localTitle.value,
    });
  }

  isTemplateModalOpen.value = false;
}

// Instant save title on input/blur
let titleSaveTimer: any = null;
function handleTitleInput() {
  saveStatus.value = 'saving';
  if (titleSaveTimer) clearTimeout(titleSaveTimer);
  titleSaveTimer = setTimeout(() => {
    titleSaveTimer = null;
    saveDiagram();
  }, 200);
}

function handleTitleBlur() {
  if (titleSaveTimer) {
    clearTimeout(titleSaveTimer);
    titleSaveTimer = null;
  }
  if (!localTitle.value.trim()) {
    localTitle.value = '无标题图表';
  }
  saveDiagram();
}

// Tag operations
function addTag() {
  const val = newTagInput.value.trim();
  if (val && !localTags.value.includes(val)) {
    localTags.value.push(val);
    newTagInput.value = '';
    saveDiagram();
  }
}

function removeTag(tag: string) {
  localTags.value = localTags.value.filter((t) => t !== tag);
  saveDiagram();
}

// Reload iframe in case of network freeze or error
function reloadIframe() {
  isIframeLoaded.value = false;
  isIframeReady.value = false;
  iframeError.value = false;

  if (iframeRef.value) {
    iframeRef.value.src = drawioEmbedUrl.value;
  }

  setupIframeTimeout();
}

function setupIframeTimeout() {
  if (iframeInitTimeout) clearTimeout(iframeInitTimeout);
  iframeInitTimeout = setTimeout(() => {
    if (!isIframeReady.value) {
      iframeError.value = true;
      iframeErrorMessage.value = '连接 Draw.io 服务耗时较长，请检查网络或切换至离线源码模式。';
    }
  }, 10000);
}

// Save raw XML changes from XML tab
function applyRawXmlChanges() {
  currentXml.value = rawXmlDraft.value;
  saveDiagram(rawXmlDraft.value);
  activeViewTab.value = 'editor';

  if (isIframeReady.value) {
    postToDrawio({
      action: 'load',
      autosave: 1,
      xml: rawXmlDraft.value,
      title: localTitle.value,
    });
  }
}

// Click outside handling for dropdowns
function handleClickOutside(e: MouseEvent) {
  const target = e.target as Node;
  if (exportMenuRef.value && !exportMenuRef.value.contains(target)) {
    isExportMenuOpen.value = false;
  }
  if (uiThemeMenuRef.value && !uiThemeMenuRef.value.contains(target)) {
    isUiThemeMenuOpen.value = false;
  }
}

// Keyboard shortcuts inside Drawio Editor
function handleKeyDown(e: KeyboardEvent) {
  if (props.isActive === false) return;
  const isMod = e.metaKey || e.ctrlKey;
  if (isMod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveDiagram();
  }
  if (e.key === 'Escape') {
    if (isTemplateModalOpen.value) {
      e.preventDefault();
      isTemplateModalOpen.value = false;
    } else if (isFullscreen.value) {
      e.preventDefault();
      isFullscreen.value = false;
    }
  }
}

watch(
  () => props.note.title,
  (newTitle) => {
    if (newTitle && newTitle !== localTitle.value) {
      localTitle.value = newTitle;
    }
  }
);

onMounted(() => {
  window.addEventListener('message', handleWindowMessage);
  window.addEventListener('click', handleClickOutside);
  window.addEventListener('keydown', handleKeyDown);
  lastSavedTime.value = formatCurrentTime();
  setupIframeTimeout();
});

onUnmounted(() => {
  if (titleSaveTimer) {
    clearTimeout(titleSaveTimer);
    titleSaveTimer = null;
    saveDiagram();
  }
  window.removeEventListener('message', handleWindowMessage);
  window.removeEventListener('click', handleClickOutside);
  window.removeEventListener('keydown', handleKeyDown);
  if (iframeInitTimeout) clearTimeout(iframeInitTimeout);
});
</script>

<template>
  <div
    :class="[
      'flex flex-col bg-white overflow-hidden select-none transition-all duration-150',
      isFullscreen
        ? 'fixed inset-0 z-50 w-screen h-screen'
        : 'w-full h-full'
    ]"
  >
      <!-- Main Canvas Workspace -->
      <main class="flex-1 relative bg-slate-50 overflow-hidden">
        <!-- 1. Visual Draw.io Iframe View -->
        <div v-show="activeViewTab === 'editor'" class="w-full h-full relative">
          <!-- Loading Overlay -->
          <div
            v-if="!isIframeReady && !iframeError"
            class="absolute inset-0 z-10 bg-white flex flex-col items-center justify-center gap-3 animate-in fade-in duration-200"
          >
            <div class="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center shadow-xs">
              <DrawioIcon size="md" />
            </div>
            <div class="flex items-center gap-2 text-sm font-semibold text-gray-700">
              <RefreshCw class="w-4 h-4 text-amber-500 animate-spin" />
              <span>正在加载 Draw.io 图表工作区...</span>
            </div>
            <p class="text-xs text-gray-400">基于 diagrams.net / draw.io 官方嵌入式架构</p>
          </div>

          <!-- Network Fallback Overlay if Draw.io fails to connect -->
          <div
            v-if="iframeError"
            class="absolute inset-0 z-10 bg-white/95 flex flex-col items-center justify-center p-6 text-center gap-3"
          >
            <div class="w-12 h-12 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center">
              <AlertCircle class="w-6 h-6" />
            </div>
            <h4 class="text-base font-bold text-gray-800">Draw.io 云端服务连接超时</h4>
            <p class="text-xs text-gray-500 max-w-md">
              {{ iframeErrorMessage || '可能由于网络波动或环境代理原因无法加载在线绘图界面。您可以切换至 XML 源码模式直接编辑，或重试连接。' }}
            </p>
            <div class="flex items-center gap-3 mt-2">
              <button
                @click="reloadIframe"
                class="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg shadow-sm transition-colors cursor-pointer"
              >
                重试连接
              </button>
              <button
                @click="activeViewTab = 'xml'"
                class="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                使用 XML 源码编辑
              </button>
              <button
                @click="activeViewTab = 'preview'"
                class="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                查看 SVG 预览
              </button>
            </div>
          </div>

          <!-- Draw.io Iframe -->
          <iframe
            ref="iframeRef"
            :src="drawioEmbedUrl"
            class="w-full h-full border-none"
            allow="fullscreen; clipboard-read; clipboard-write"
          ></iframe>
        </div>

        <!-- 2. Standalone SVG Preview View -->
        <div
          v-if="activeViewTab === 'preview'"
          class="w-full h-full flex flex-col items-center justify-center p-6 bg-slate-100 overflow-auto"
        >
          <div class="bg-white rounded-xl shadow-lg border border-gray-200 p-8 max-w-4xl w-full flex flex-col items-center gap-4">
            <div class="w-full flex items-center justify-between border-b border-gray-100 pb-3">
              <div class="flex items-center gap-2">
                <DrawioIcon size="sm" />
                <span class="text-sm font-bold text-gray-800">{{ localTitle }} - 矢量预览</span>
              </div>
              <div class="flex items-center gap-2">
                <button
                  @click="triggerExport('svg')"
                  class="px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-2xs cursor-pointer"
                >
                  下载 SVG
                </button>
                <button
                  @click="activeViewTab = 'editor'"
                  class="px-3 py-1.5 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg cursor-pointer"
                >
                  返回画布编辑
                </button>
              </div>
            </div>

            <!-- Render cached SVG if exists, otherwise fallback preview -->
            <div
              v-if="props.note.previewSvg"
              class="w-full max-h-[65vh] flex items-center justify-center overflow-auto p-4 bg-gray-50 rounded-lg border border-gray-100"
              v-html="props.note.previewSvg"
            ></div>
            <div
              v-else
              class="w-full max-h-[65vh] flex items-center justify-center p-4 bg-gray-50 rounded-lg border border-gray-100"
              v-html="generateFallbackSvgPreview(localTitle, extractDrawioTextNodes(currentXml))"
            ></div>
          </div>
        </div>

        <!-- 3. Raw XML Source View -->
        <div
          v-if="activeViewTab === 'xml'"
          class="w-full h-full flex flex-col p-4 bg-slate-900 text-slate-100 font-mono text-xs overflow-hidden"
        >
          <div class="flex items-center justify-between pb-3 border-b border-slate-700">
            <div class="flex items-center gap-2">
              <FileCode2 class="w-4 h-4 text-amber-400" />
              <span class="font-bold text-slate-200">Draw.io XML 结构源码</span>
              <span class="text-[10px] text-slate-400">({{ rawXmlDraft.length }} 字符)</span>
            </div>
            <div class="flex items-center gap-2">
              <button
                @click="applyRawXmlChanges"
                class="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-sans font-semibold rounded-lg shadow-2xs transition-colors cursor-pointer"
              >
                应用更改并返回画布
              </button>
            </div>
          </div>
          <textarea
            v-model="rawXmlDraft"
            class="flex-1 w-full mt-3 p-3 bg-slate-950 text-emerald-400 border border-slate-800 rounded-lg outline-none focus:border-amber-500 resize-none font-mono text-xs leading-relaxed"
            placeholder="在这里查看或编辑 Draw.io XML..."
            spellcheck="false"
          ></textarea>
        </div>
      </main>

    <!-- Template Selection Modal -->
    <div
      v-if="isTemplateModalOpen"
      id="drawio-template-modal"
      class="fixed inset-0 z-60 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
      @mousedown="handleTemplateBackdropMouseDown"
      @click="handleTemplateBackdropClick"
    >
      <div class="bg-white w-full max-w-2xl rounded-2xl shadow-2xl overflow-hidden border border-gray-100 flex flex-col max-h-[85vh]">
        <!-- Header -->
        <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between bg-gradient-to-r from-amber-50/50 to-orange-50/50">
          <div class="flex items-center gap-2.5">
            <div class="w-8 h-8 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center">
              <Sparkles class="w-4 h-4" />
            </div>
            <div>
              <h3 class="text-sm font-bold text-gray-900">选择 Draw.io 图表模板</h3>
              <p class="text-[11px] text-gray-500">选择预设工程图、流程图或架构设计模板快速开启绘制</p>
            </div>
          </div>
          <button @click="isTemplateModalOpen = false" class="text-gray-400 hover:text-gray-600 p-1 rounded-md cursor-pointer">
            <X class="w-4 h-4" />
          </button>
        </div>

        <!-- Templates Grid -->
        <div class="p-6 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div
            v-for="tpl in DRAWIO_TEMPLATES"
            :key="tpl.id"
            @click="selectedTemplateToApply = tpl"
            :class="[
              'p-4 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-3 text-left relative group',
              selectedTemplateToApply?.id === tpl.id
                ? 'border-amber-500 bg-amber-50/40 ring-1 ring-amber-400'
                : 'border-gray-200 hover:border-amber-300 hover:bg-gray-50/70'
            ]"
          >
            <div>
              <div class="flex items-center justify-between mb-1.5">
                <span class="text-xs font-bold text-gray-900 group-hover:text-amber-700 transition-colors">
                  {{ tpl.name }}
                </span>
                <span class="text-[10px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 font-medium">
                  {{ tpl.category }}
                </span>
              </div>
              <p class="text-[11px] text-gray-500 leading-relaxed">
                {{ tpl.description }}
              </p>
            </div>

            <div class="flex items-center justify-between pt-2 border-t border-gray-100">
              <span class="text-[10px] text-amber-600 font-medium">Draw.io XML 标准模板</span>
              <button
                @click.stop="handleApplyTemplate(tpl)"
                class="px-2.5 py-1 text-[11px] font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-md shadow-2xs cursor-pointer transition-colors"
              >
                应用模板
              </button>
            </div>
          </div>
        </div>

        <!-- Footer -->
        <div class="px-6 py-3 bg-gray-50 border-t border-gray-100 flex items-center justify-between text-xs text-gray-500">
          <span>提示：应用新模板将覆盖当前画布内容</span>
          <button
            @click="isTemplateModalOpen = false"
            class="px-4 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-800 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
