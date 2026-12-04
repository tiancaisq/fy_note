<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import {
  X,
  Eye,
  EyeOff,
  Lock,
  User as UserIcon,
  AlertCircle,
  Loader2,
  ArrowRight,
  ShieldCheck,
  Cloud,
} from 'lucide-vue-next';
import { useAuth } from '../composables/useAuth';

const {
  isInitialized,
  authCheckError,
  loginModalInitialMode,
  localCacheSummary,
  checkAuthStatus,
  setupInitialAdmin,
  loginWithPassword,
  registerAccount,
  closeLoginModal,
} = useAuth();

type AuthMode = 'setup' | 'login' | 'register';

const mode = ref<AuthMode>(
  isInitialized.value ? loginModalInitialMode.value : 'setup'
);
const username = ref<string>(isInitialized.value ? '' : 'admin');
const displayName = ref<string>('');
const password = ref<string>('');
const confirmPassword = ref<string>('');
const showPassword = ref<boolean>(false);
const showConfirmPassword = ref<boolean>(false);
const isSubmitting = ref<boolean>(false);
const errorMessage = ref<string>('');
const usernameInputRef = ref<HTMLInputElement | null>(null);

watch(isInitialized, (inited) => {
  if (!inited) {
    mode.value = 'setup';
    if (!username.value) username.value = 'admin';
  } else if (mode.value === 'setup') {
    mode.value = loginModalInitialMode.value || 'login';
  }
});

watch(loginModalInitialMode, (next) => {
  if (isInitialized.value) {
    mode.value = next;
  }
});

function switchMode(nextMode: 'login' | 'register') {
  if (mode.value === nextMode || isSubmitting.value) return;
  mode.value = nextMode;
  errorMessage.value = '';
  password.value = '';
  confirmPassword.value = '';
}

function handleClose() {
  if (isSubmitting.value) return;
  closeLoginModal();
}

function handleKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && !isSubmitting.value) {
    e.stopPropagation();
    closeLoginModal();
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown, true);
  requestAnimationFrame(() => {
    usernameInputRef.value?.focus();
  });
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown, true);
});

const formHeading = computed(() => {
  if (mode.value === 'setup') return '初始化管理员账号';
  if (mode.value === 'register') return '注册云端账号';
  return '登录枫叶云笔记';
});

const formSubheading = computed(() => {
  if (mode.value === 'setup') {
    return '首次使用请设置管理员账号与密码，完成后将自动接入服务端云同步。';
  }
  if (mode.value === 'register') {
    return '创建独立云端账号，多端保存笔记目录、思维导图与网站书签。';
  }
  return '登录后可使用云端持久化存储与跨设备同步。';
});

const submitLabel = computed(() => {
  if (mode.value === 'setup') return '创建管理员并登录';
  if (mode.value === 'register') return '注册并登录';
  return '登录云端账号';
});

async function handleSubmit() {
  if (isSubmitting.value) return;
  errorMessage.value = '';

  const trimmedUser = username.value.trim();
  if (!trimmedUser) {
    errorMessage.value = '请输入用户名';
    return;
  }
  if (!password.value) {
    errorMessage.value = '请输入密码';
    return;
  }

  if (mode.value === 'setup' || mode.value === 'register') {
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(trimmedUser)) {
      errorMessage.value = '用户名需为 3~32 位字母、数字、下划线或点号';
      return;
    }
    if (password.value.length < 6) {
      errorMessage.value = '密码长度至少需要 6 个字符';
      return;
    }
    if (password.value !== confirmPassword.value) {
      errorMessage.value = '两次输入的密码不一致，请重新确认';
      return;
    }
  }

  isSubmitting.value = true;
  try {
    if (mode.value === 'setup') {
      await setupInitialAdmin({
        username: trimmedUser,
        password: password.value,
        displayName: displayName.value.trim() || trimmedUser,
      });
    } else if (mode.value === 'register') {
      await registerAccount({
        username: trimmedUser,
        password: password.value,
        displayName: displayName.value.trim() || trimmedUser,
      });
    } else {
      await loginWithPassword({
        username: trimmedUser,
        password: password.value,
      });
    }
  } catch (err: any) {
    errorMessage.value = err?.message || '操作失败，请检查输入信息后重试';
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <div
    id="login-modal-backdrop"
    class="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
    @click.self="handleClose"
  >
    <div
      id="login-modal"
      class="w-full max-w-[420px] bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-modal-title"
    >
      <!-- Header -->
      <div class="px-6 pt-5 pb-4 border-b border-slate-100 flex items-start justify-between gap-4">
        <div class="flex items-start gap-3 min-w-0">
          <div class="w-9 h-9 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 mt-0.5">
            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path
                d="M12 2C11.5 4.5 9 6.5 6.5 7C7 9.5 5 12 2 12C4.5 12.5 6.5 15 7 17.5C9.5 17 12 19 12 22C12.5 19.5 15 17.5 17.5 17C17 14.5 19 12 22 12C19.5 11.5 17.5 9 17 6.5C14.5 7 12 5 12 2Z"
              />
            </svg>
          </div>
          <div class="min-w-0">
            <h2 id="login-modal-title" class="text-base font-semibold tracking-tight text-slate-900">
              {{ formHeading }}
            </h2>
            <p class="text-xs leading-relaxed text-slate-500 mt-0.5">
              {{ formSubheading }}
            </p>
          </div>
        </div>
        <button
          id="btn-close-login-modal"
          type="button"
          @click="handleClose"
          :disabled="isSubmitting"
          class="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-md transition-colors cursor-pointer disabled:opacity-40 shrink-0"
          title="关闭，继续使用本地缓存模式"
          aria-label="关闭登录弹框"
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- Body -->
      <div class="px-6 py-5 overflow-y-auto space-y-4">
        <!-- Segmented Switcher (when initialized) -->
        <div
          v-if="isInitialized"
          class="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg"
          role="tablist"
          aria-label="登录或注册"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="mode === 'login'"
            @click="switchMode('login')"
            :class="[
              'py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap',
              mode === 'login'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900',
            ]"
          >
            账号登录
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="mode === 'register'"
            @click="switchMode('register')"
            :class="[
              'py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap',
              mode === 'register'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900',
            ]"
          >
            注册新账号
          </button>
        </div>

        <!-- First-Run Setup Notice -->
        <div
          v-else
          class="flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg bg-blue-50/80 border border-blue-100 text-xs text-blue-800"
        >
          <ShieldCheck class="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
          <span class="leading-relaxed">
            检测到当前服务尚未设置管理员账号，请先完成初始化以启用云端存储。
          </span>
        </div>

        <!-- Local Cache Sync Hint (when guest already has cached data) -->
        <div
          v-if="localCacheSummary.hasData"
          class="flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs text-slate-600"
        >
          <Cloud class="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
          <span class="leading-relaxed">
            当前浏览器已缓存
            <strong class="text-slate-900 font-semibold tabular-nums">
              {{ localCacheSummary.notesCount + localCacheSummary.trashedNotesCount }}
            </strong>
            篇笔记与
            <strong class="text-slate-900 font-semibold tabular-nums">
              {{ localCacheSummary.bookmarksCount }}
            </strong>
            条书签，登录成功后将自动提示是否同步至云端。
          </span>
        </div>

        <!-- Connection Error Fallback -->
        <div
          v-if="authCheckError"
          class="flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200/80 text-xs text-rose-700"
          role="alert"
        >
          <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div class="flex-1 space-y-1">
            <p class="leading-relaxed">{{ authCheckError }}</p>
            <button
              type="button"
              @click="checkAuthStatus"
              class="font-medium text-rose-800 underline underline-offset-2 hover:text-rose-950 cursor-pointer"
            >
              重新检测服务端连接
            </button>
          </div>
        </div>

        <!-- Inline Validation / Auth Error -->
        <div
          v-if="errorMessage"
          id="login-error-alert"
          class="flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200/80 text-xs text-rose-700"
          role="alert"
        >
          <AlertCircle class="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span class="leading-relaxed">{{ errorMessage }}</span>
        </div>

        <!-- Auth Form -->
        <form @submit.prevent="handleSubmit" class="space-y-3.5" novalidate>
          <!-- Username -->
          <div class="space-y-1.5">
            <label for="auth-username" class="block text-xs font-medium text-slate-700">
              用户名
            </label>
            <div class="relative">
              <UserIcon class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref="usernameInputRef"
                id="auth-username"
                v-model="username"
                type="text"
                autocomplete="username"
                :placeholder="mode === 'login' ? '请输入用户名' : '3~32 位字母、数字或下划线'"
                class="w-full h-10 pl-9 pr-3 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 transition-colors"
              />
            </div>
          </div>

          <!-- Optional Display Name (Setup / Register only) -->
          <div v-if="mode === 'setup' || mode === 'register'" class="space-y-1.5">
            <label for="auth-display-name" class="block text-xs font-medium text-slate-700">
              显示名称 <span class="text-slate-400 font-normal">（可选）</span>
            </label>
            <input
              id="auth-display-name"
              v-model="displayName"
              type="text"
              autocomplete="nickname"
              placeholder="例如：我的个人空间"
              class="w-full h-10 px-3 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 transition-colors"
            />
          </div>

          <!-- Password -->
          <div class="space-y-1.5">
            <label for="auth-password" class="block text-xs font-medium text-slate-700">
              密码
            </label>
            <div class="relative">
              <Lock class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="auth-password"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
                :placeholder="mode === 'login' ? '请输入登录密码' : '至少 6 位字符'"
                class="w-full h-10 pl-9 pr-10 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 transition-colors"
              />
              <button
                type="button"
                @click="showPassword = !showPassword"
                :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                class="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded cursor-pointer"
              >
                <EyeOff v-if="showPassword" class="w-4 h-4" />
                <Eye v-else class="w-4 h-4" />
              </button>
            </div>
          </div>

          <!-- Confirm Password (Setup / Register only) -->
          <div v-if="mode === 'setup' || mode === 'register'" class="space-y-1.5">
            <label for="auth-confirm-password" class="block text-xs font-medium text-slate-700">
              确认密码
            </label>
            <div class="relative">
              <Lock class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="auth-confirm-password"
                v-model="confirmPassword"
                :type="showConfirmPassword ? 'text' : 'password'"
                autocomplete="new-password"
                placeholder="请再次输入密码"
                class="w-full h-10 pl-9 pr-10 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 transition-colors"
              />
              <button
                type="button"
                @click="showConfirmPassword = !showConfirmPassword"
                :aria-label="showConfirmPassword ? '隐藏确认密码' : '显示确认密码'"
                class="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded cursor-pointer"
              >
                <EyeOff v-if="showConfirmPassword" class="w-4 h-4" />
                <Eye v-else class="w-4 h-4" />
              </button>
            </div>
          </div>

          <!-- Primary CTA -->
          <button
            id="btn-auth-submit"
            type="submit"
            :disabled="isSubmitting"
            class="w-full h-10 mt-1 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            <Loader2 v-if="isSubmitting" class="w-4 h-4 animate-spin" />
            <span>{{ isSubmitting ? '正在验证...' : submitLabel }}</span>
            <ArrowRight v-if="!isSubmitting" class="w-4 h-4" />
          </button>
        </form>
      </div>

      <!-- Quiet Footer -->
      <div class="px-6 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
        <span>未登录时数据仅保存在当前浏览器本地缓存</span>
        <button
          type="button"
          @click="handleClose"
          :disabled="isSubmitting"
          class="text-slate-600 hover:text-slate-900 font-medium cursor-pointer shrink-0 ml-3 disabled:opacity-40"
        >
          稍后再说
        </button>
      </div>
    </div>
  </div>
</template>
