import { ref, computed } from 'vue';
import {
  type AuthUser,
  apiGetAuthStatus,
  apiSetupAdmin,
  apiLogin,
  apiRegister,
  apiLogout,
  setSessionToken,
  setUnauthorizedHandler,
} from '../utils/serverApi';
import { getLocalCacheSummary, type LocalCacheSummary } from '../utils/localCacheStore';

const currentUser = ref<AuthUser | null>(null);
const isInitialized = ref<boolean>(true);
const envAdminConfigured = ref<boolean>(false);
const isCheckingAuth = ref<boolean>(true);
const authCheckError = ref<string | null>(null);

// Modal visibility states for optional login & post-login local-to-cloud sync prompt
const isLoginModalOpen = ref<boolean>(false);
const loginModalInitialMode = ref<'login' | 'register'>('login');
const isLocalSyncModalOpen = ref<boolean>(false);
const localCacheSummary = ref<LocalCacheSummary>(getLocalCacheSummary());

let authChannel: BroadcastChannel | null = null;
let initializedListeners = false;

export function isAuthenticatedSession(): boolean {
  return Boolean(currentUser.value);
}

export function refreshLocalCacheSummary(): LocalCacheSummary {
  const summary = getLocalCacheSummary();
  localCacheSummary.value = summary;
  return summary;
}

export function openLoginModal(mode: 'login' | 'register' = 'login'): void {
  loginModalInitialMode.value = mode;
  isLoginModalOpen.value = true;
}

export function closeLoginModal(): void {
  isLoginModalOpen.value = false;
}

export function openLocalSyncModal(): void {
  refreshLocalCacheSummary();
  if (isAuthenticatedSession() && localCacheSummary.value.hasData) {
    isLocalSyncModalOpen.value = true;
  }
}

export function closeLocalSyncModal(): void {
  isLocalSyncModalOpen.value = false;
}

function broadcastAuthEvent(type: 'auth-login' | 'auth-logout') {
  try {
    authChannel?.postMessage({ type, timestamp: Date.now() });
  } catch {
    // ignore channel errors
  }
}

function handlePostLoginSuccess() {
  isLoginModalOpen.value = false;
  const summary = refreshLocalCacheSummary();
  if (summary.hasData) {
    isLocalSyncModalOpen.value = true;
  }
  broadcastAuthEvent('auth-login');
}

function initAuthListeners() {
  if (initializedListeners) return;
  initializedListeners = true;

  setUnauthorizedHandler(() => {
    currentUser.value = null;
    isLocalSyncModalOpen.value = false;
    refreshLocalCacheSummary();
  });

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      authChannel = new BroadcastChannel('fengye-notes-events');
      authChannel.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'auth-logout') {
          setSessionToken(null);
          currentUser.value = null;
          isLocalSyncModalOpen.value = false;
          refreshLocalCacheSummary();
        } else if (msg.type === 'auth-login' && !currentUser.value) {
          checkAuthStatus();
        }
      };
    }
  } catch {
    authChannel = null;
  }
}

export async function checkAuthStatus(): Promise<void> {
  initAuthListeners();
  isCheckingAuth.value = true;
  authCheckError.value = null;

  try {
    const status = await apiGetAuthStatus();
    isInitialized.value = status.initialized;
    envAdminConfigured.value = status.envAdminConfigured;
    currentUser.value = status.authenticated ? status.user : null;
  } catch (err: any) {
    authCheckError.value = err?.message || '无法连接至认证服务，当前已进入本地缓存模式';
    currentUser.value = null;
  } finally {
    refreshLocalCacheSummary();
    isCheckingAuth.value = false;
  }
}

export async function setupInitialAdmin(payload: {
  username: string;
  password: string;
  displayName?: string;
}): Promise<AuthUser> {
  const res = await apiSetupAdmin(payload);
  isInitialized.value = true;
  currentUser.value = res.user;
  handlePostLoginSuccess();
  return res.user;
}

export async function loginWithPassword(payload: {
  username: string;
  password: string;
}): Promise<AuthUser> {
  const res = await apiLogin(payload);
  currentUser.value = res.user;
  handlePostLoginSuccess();
  return res.user;
}

export async function registerAccount(payload: {
  username: string;
  password: string;
  displayName?: string;
}): Promise<AuthUser> {
  const res = await apiRegister(payload);
  isInitialized.value = true;
  currentUser.value = res.user;
  handlePostLoginSuccess();
  return res.user;
}

export async function logoutAccount(): Promise<void> {
  try {
    await apiLogout();
  } catch {
    // Clear local session state even if network request fails
  } finally {
    setSessionToken(null);
    currentUser.value = null;
    isLocalSyncModalOpen.value = false;
    refreshLocalCacheSummary();
    broadcastAuthEvent('auth-logout');
  }
}

export function useAuth() {
  initAuthListeners();
  const isAuthenticated = computed(() => Boolean(currentUser.value));

  return {
    currentUser,
    isAuthenticated,
    isInitialized,
    envAdminConfigured,
    isCheckingAuth,
    authCheckError,
    isLoginModalOpen,
    loginModalInitialMode,
    isLocalSyncModalOpen,
    localCacheSummary,
    checkAuthStatus,
    setupInitialAdmin,
    loginWithPassword,
    registerAccount,
    logoutAccount,
    openLoginModal,
    closeLoginModal,
    openLocalSyncModal,
    closeLocalSyncModal,
    refreshLocalCacheSummary,
  };
}
