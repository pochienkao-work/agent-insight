<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routes } from './router'
import type { Gate } from './shared/types'
import type { UserInfo } from './shared/conversation'
import { errorMessage, unwrap } from './result'
import { unlockAdmin } from './admin-lock'
import AgentSwitcher from './components/AgentSwitcher.vue'
import { agentFilter } from './agent-filter'
import { SOURCE_NOTES } from './shared/sources'

const route = useRoute()
const router = useRouter()
// 設定頁（hidden）改由使用者選單進入
const navItems = routes.filter((r) => r.meta?.label && !r.meta?.hidden)
// 24x24 線條 icon 的 path（鍵對應 router 的 meta.icon）
const NAV_ICONS: Record<string, string> = {
  dashboard: 'M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z',
  folder: 'M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.6 3.9A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z',
  zap: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
  history: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h8',
  sliders: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'
}

const COLLAPSE_KEY = 'agent-insight:sidebar-collapsed'
const collapsed = ref(false)
try {
  collapsed.value = localStorage.getItem(COLLAPSE_KEY) === '1'
} catch {
  /* 無法讀取時維持展開 */
}
function toggleSidebar() {
  collapsed.value = !collapsed.value
  try {
    localStorage.setItem(COLLAPSE_KEY, collapsed.value ? '1' : '0')
  } catch {
    /* 無法儲存時僅本次有效 */
  }
}

const gate = ref<Gate | null>(null)
let off: (() => void) | undefined

const banner = computed(() => {
  const g = gate.value
  if (!g) return null
  if (g.state === 'unconfigured') return { kind: 'error', text: `Setup is incomplete; collection has stopped. Ask your administrator to configure this app. (${g.message})` }
  if (g.state === 'token_invalid') return { kind: 'error', text: 'The API token is invalid, expired, or does not match this device; collection has stopped. Ask your administrator to issue a new one.' }
  if (g.state === 'unverified') return { kind: 'error', text: 'The configuration has not been verified with the Ingest Service yet, so nothing is being collected. Check your network or contact your administrator.' }
  if (g.state === 'offline') return { kind: 'warn', text: 'Cannot reach the Ingest Service: collecting offline. Records are kept locally and uploaded automatically once the connection is back.' }
  return null
})

async function retry() {
  gate.value = await window.api.retryGate()
}

// ---- 使用者選單（左下角）：基本資料 ----
const menuOpen = ref(false)
const showProfile = ref(false)
const info = ref<UserInfo | null>(null)
const infoError = ref('')

async function openProfile() {
  menuOpen.value = false
  showProfile.value = true
  infoError.value = ''
  try {
    info.value = unwrap(await window.api.getUserInfo())
  } catch (e) {
    infoError.value = errorMessage(e)
  }
}
function closeProfile() {
  showProfile.value = false
}
function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  menuOpen.value = false
  showProfile.value = false
  closeUnlock()
}
function onDocClick(e: MouseEvent) {
  if (!(e.target as HTMLElement | null)?.closest?.('.user')) menuOpen.value = false
}

// ---- 使用者選單：設定（需管理者密碼） ----
const showUnlock = ref(false)
const unlockPw = ref('')
const unlockError = ref('')
const unlockBusy = ref(false)
const unlockInput = ref<HTMLInputElement | null>(null)

async function openSettings() {
  menuOpen.value = false
  unlockPw.value = ''
  unlockError.value = ''
  showUnlock.value = true
  await nextTick()
  unlockInput.value?.focus()
}
function closeUnlock() {
  showUnlock.value = false
  unlockPw.value = ''
}
async function submitUnlock() {
  if (unlockBusy.value) return
  unlockBusy.value = true
  unlockError.value = ''
  try {
    const ok = unwrap(await window.api.verifyAdminPassword(unlockPw.value))
    if (!ok) {
      unlockError.value = 'Incorrect password'
      unlockPw.value = ''
      return
    }
    unlockAdmin()
    closeUnlock()
    await router.push('/settings')
  } catch (e) {
    unlockError.value = errorMessage(e)
  } finally {
    unlockBusy.value = false
  }
}

// ---- 回到頂端：右側內容往下捲動（離開頂端）就顯示 ----
const contentEl = ref<HTMLElement | null>(null)
const showTop = ref(false)
function onContentScroll() {
  const el = contentEl.value
  showTop.value = !!el && el.scrollTop > 0
}
function scrollToTop() {
  contentEl.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

const showSwitcher = computed(() => route.name !== 'settings')

onMounted(async () => {
  off = window.api.onGate((g) => (gate.value = g))
  gate.value = await window.api.getGate()
  document.addEventListener('keydown', onKey)
  document.addEventListener('click', onDocClick)
})
onUnmounted(() => {
  off?.()
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('click', onDocClick)
})
</script>

<template>
  <div class="layout">
    <aside class="sidebar" :class="{ collapsed }" data-testid="sidebar">
      <div class="brand-row">
        <h1 class="brand"><img src="./assets/brand.svg" alt="" class="brand-icon" />Agent Insight</h1>
        <button
          class="collapse-btn"
          data-testid="sidebar-toggle"
          :title="collapsed ? 'Expand menu' : 'Collapse menu'"
          :aria-label="collapsed ? 'Expand menu' : 'Collapse menu'"
          :aria-expanded="!collapsed"
          @click="toggleSidebar"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
            <path :d="collapsed ? 'M14 9l3 3-3 3' : 'M17 9l-3 3 3 3'" />
          </svg>
        </button>
      </div>
      <nav>
        <router-link v-for="item in navItems" :key="item.path" :to="item.path" :title="item.meta?.label as string">
          <svg class="nav-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="NAV_ICONS[item.meta?.icon as string] ?? NAV_ICONS.dashboard" />
          </svg>
          <span class="nav-label">{{ item.meta?.label }}</span>
        </router-link>
      </nav>

      <div class="user">
        <ul v-if="menuOpen" class="user-menu" role="menu" data-testid="user-menu">
          <li role="none">
            <button role="menuitem" class="menu-item" data-testid="user-settings" @click="openSettings">Settings</button>
          </li>
          <li role="none">
            <button role="menuitem" class="menu-item" data-testid="user-profile" @click="openProfile">Profile</button>
          </li>
        </ul>
        <button
          class="user-btn"
          data-testid="user-button"
          title="User"
          aria-haspopup="menu"
          :aria-expanded="menuOpen"
          @click="menuOpen = !menuOpen"
        >
          <svg class="nav-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="NAV_ICONS.user" />
          </svg>
          <span class="nav-label">User</span>
        </button>
      </div>
    </aside>
    <main ref="contentEl" class="content" @scroll.passive="onContentScroll">
      <div v-if="banner" class="banner" :class="banner.kind" data-testid="gate-banner">
        {{ banner.text }}
        <button v-if="!gate?.canCollect || gate?.state === 'offline'" class="btn" @click="retry">Verify again</button>
      </div>
      <div v-if="showSwitcher" class="topbar">
        <AgentSwitcher />
        <div v-if="agentFilter !== 'all' && SOURCE_NOTES[agentFilter]" class="muted small" data-testid="source-note">{{ SOURCE_NOTES[agentFilter] }}</div>
      </div>
      <router-view />
    </main>
    <button
      v-if="showTop"
      class="back-to-top"
      data-testid="back-to-top"
      title="Back to top"
      aria-label="Back to top"
      @click="scrollToTop"
    >
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 19V5 M5 12l7-7 7 7" />
      </svg>
    </button>

    <div v-if="showUnlock" class="modal-backdrop" data-testid="unlock-backdrop" @click.self="closeUnlock">
      <form class="modal card" role="dialog" aria-modal="true" aria-labelledby="unlock-title" data-testid="unlock-dialog" @submit.prevent="submitUnlock">
        <h3 id="unlock-title">Enter administrator password</h3>
        <p class="muted small">An administrator password is required to open Settings.</p>
        <input
          ref="unlockInput"
          v-model="unlockPw"
          type="password"
          autocomplete="off"
          class="unlock-input"
          data-testid="unlock-password"
          aria-label="Administrator password"
        />
        <div v-if="unlockError" class="msg error" role="alert" data-testid="unlock-error">{{ unlockError }}</div>
        <div class="actions">
          <button type="button" class="btn" data-testid="unlock-cancel" @click="closeUnlock">Cancel</button>
          <button type="submit" class="btn primary" :disabled="unlockBusy" data-testid="unlock-submit">OK</button>
        </div>
      </form>
    </div>

    <div v-if="showProfile" class="modal-backdrop" data-testid="profile-backdrop" @click.self="closeProfile">
      <div class="modal card" role="dialog" aria-modal="true" aria-labelledby="profile-title" data-testid="profile-dialog">
        <h3 id="profile-title">Profile</h3>
        <div v-if="infoError" class="banner warn">{{ infoError }}</div>
        <dl v-else-if="info" class="kv" data-testid="profile-info">
          <dt>Computer name</dt><dd data-testid="profile-hostname">{{ info.hostname }}</dd>
          <dt>User account</dt><dd data-testid="profile-user">{{ info.osUser }}</dd>
          <dt>App version</dt><dd data-testid="profile-version">v{{ info.version }}</dd>
          <dt>Data storage</dt><dd>Local SQLite (sensitive data is masked before writing)</dd>
        </dl>
        <div v-else class="muted">Loading…</div>
        <p class="muted small">Data from this computer and account is identified by these values. Only your own data is shown.</p>
        <div class="actions"><button class="btn primary" data-testid="profile-close" @click="closeProfile">Close</button></div>
      </div>
    </div>
  </div>
</template>
