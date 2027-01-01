<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { routes, type NavSection } from './router'
import { currentUser, isAdmin, logout } from './session'
import AgentSwitcher from './components/AgentSwitcher.vue'
import { agentFilter } from './agent-filter'
import { SOURCE_NOTES } from '../shared/sources'
import ScopeFilter from './components/ScopeFilter.vue'

const route = useRoute()
const router = useRouter()

// 24x24 線條 icon 的 path（鍵對應 router 的 meta.icon）
const NAV_ICONS: Record<string, string> = {
  dashboard: 'M3 3h7v9H3z M14 3h7v5h-7z M14 12h7v9h-7z M3 16h7v5H3z',
  folder: 'M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9L9.6 3.9A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z',
  zap: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
  history: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h8',
  monitor: 'M3 4h18v12H3z M8 20h8 M12 16v4',
  key: 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8z M15.5 7.5l3 3L22 7l-3-3',
  chart: 'M4 20V10 M10 20V4 M16 20v-7 M22 20H2',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M23 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7 M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'
}

const SECTION_TITLES: Record<NavSection, string> = { data: '查詢', coach: '協作教練', account: '我的帳號', admin: '系統管理', admin_coach: '協作教練管理' }

const sections = computed(() => {
  // 'account'（我的電腦、變更密碼）已移到左下角使用者選單，不在左側選單顯示
  const order: NavSection[] = ['data', 'coach', 'admin', 'admin_coach']
  return order
    .filter((s) => !s.startsWith('admin') || isAdmin.value)
    .map((s) => ({
      key: s,
      title: SECTION_TITLES[s],
      items: routes.filter((r) => r.meta?.label && r.meta?.section === s && (!r.meta?.admin || isAdmin.value))
    }))
})

const showLayout = computed(() => !!currentUser.value && !route.meta.public)
const showSwitcher = computed(() => !!route.meta.agentFilter)
const sourceNote = computed(() => (agentFilter.value === 'all' ? '' : (SOURCE_NOTES[agentFilter.value] ?? '')))

// ---- 選單分群收合（記在瀏覽器） ----
const GROUPS_KEY = 'amw:nav-groups-closed'
const closedGroups = ref<string[]>([])
try {
  const raw = JSON.parse(localStorage.getItem(GROUPS_KEY) ?? '[]')
  if (Array.isArray(raw)) closedGroups.value = raw.filter((x): x is string => typeof x === 'string')
} catch {
  /* 無法讀取時全部展開 */
}
const groupOpen = (s: { key: string }) => !closedGroups.value.includes(s.key)
function toggleGroup(s: { key: string }) {
  closedGroups.value = closedGroups.value.includes(s.key) ? closedGroups.value.filter((k) => k !== s.key) : [...closedGroups.value, s.key]
  try {
    localStorage.setItem(GROUPS_KEY, JSON.stringify(closedGroups.value))
  } catch {
    /* 無法儲存時僅本次有效 */
  }
}

const COLLAPSE_KEY = 'amw:sidebar-collapsed'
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

// ---- 左下角使用者選單 ----
const menuOpen = ref(false)
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') menuOpen.value = false
}
function onDocClick(e: MouseEvent) {
  if (!(e.target as HTMLElement | null)?.closest?.('.user')) menuOpen.value = false
}
async function doLogout() {
  menuOpen.value = false
  await logout()
  await router.replace({ name: 'login' })
}
async function goMyComputer() {
  menuOpen.value = false
  await router.push({ name: 'my-computer' })
}
async function goPassword() {
  menuOpen.value = false
  await router.push({ name: 'password' })
}
onMounted(() => {
  document.addEventListener('keydown', onKey)
  document.addEventListener('click', onDocClick)
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKey)
  document.removeEventListener('click', onDocClick)
})

// ---- 回到頂端 ----
const contentEl = ref<HTMLElement | null>(null)
const showTop = ref(false)
function onContentScroll() {
  const el = contentEl.value
  showTop.value = !!el && el.scrollTop > 0
}
function scrollToTop() {
  contentEl.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

const roleLabel = computed(() => (isAdmin.value ? '系統管理者' : '一般使用者'))
const userName = computed(() => currentUser.value?.displayName || currentUser.value?.account || '')
</script>

<template>
  <router-view v-if="!showLayout" />
  <div v-else class="layout">
    <aside class="sidebar" :class="{ collapsed }" data-testid="sidebar">
      <div class="brand-row">
        <h1 class="brand">Agent Coaching</h1>
        <button
          class="collapse-btn"
          data-testid="sidebar-toggle"
          :title="collapsed ? '展開選單' : '縮合選單'"
          :aria-label="collapsed ? '展開選單' : '縮合選單'"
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
      <nav data-testid="nav">
        <template v-for="s in sections" :key="s.key">
          <button
            type="button"
            class="nav-section"
            :class="{ closed: !groupOpen(s) }"
            :data-testid="`nav-section-${s.key}`"
            :aria-expanded="groupOpen(s)"
            :title="groupOpen(s) ? '收合群組' : '展開群組'"
            @click="toggleGroup(s)"
          >
            <svg class="chev" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
            <span>{{ s.title }}</span>
          </button>
          <router-link v-for="item in s.items" v-show="groupOpen(s) || collapsed" :key="item.path" :to="item.path" :title="item.meta?.label as string" :data-testid="`nav-${String(item.name)}`">
            <svg class="nav-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path :d="NAV_ICONS[item.meta?.icon as string] ?? NAV_ICONS.dashboard" />
            </svg>
            <span class="nav-label">{{ item.meta?.label }}</span>
          </router-link>
        </template>
      </nav>

      <div class="user">
        <ul v-if="menuOpen" class="user-menu" role="menu" data-testid="user-menu">
          <li role="none"><button role="menuitem" class="menu-item" data-testid="user-my-computer" @click="goMyComputer">我的電腦</button></li>
          <li role="none"><button role="menuitem" class="menu-item" data-testid="user-password" @click="goPassword">變更密碼</button></li>
          <li role="none"><button role="menuitem" class="menu-item" data-testid="user-logout" @click="doLogout">登出</button></li>
        </ul>
        <button class="user-btn" data-testid="user-button" :title="`${userName}（${roleLabel}）`" aria-haspopup="menu" :aria-expanded="menuOpen" @click="menuOpen = !menuOpen">
          <svg class="nav-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="NAV_ICONS.user" />
          </svg>
          <span class="nav-label user-text">
            <span class="user-name" data-testid="user-name">{{ userName }}</span>
            <span class="user-role muted" data-testid="user-role">{{ roleLabel }}</span>
          </span>
        </button>
      </div>
    </aside>
    <main ref="contentEl" class="content" @scroll.passive="onContentScroll">
      <div v-if="currentUser?.defaultPassword" class="banner warn" data-testid="default-password-banner">
        您目前使用的是預設密碼，為了安全請盡快<router-link :to="{ name: 'password' }">變更密碼</router-link>。
      </div>
      <div v-if="showSwitcher && !isAdmin && !currentUser?.machines.length" class="banner info" data-testid="no-machine-banner">
        您尚未對應任何電腦與帳號，因此沒有可查詢的資料。請聯絡系統管理者設定。
      </div>
      <div v-if="showSwitcher" class="topbar">
        <AgentSwitcher />
        <div v-if="sourceNote" class="muted small" data-testid="source-note">{{ sourceNote }}</div>
        <ScopeFilter v-if="isAdmin" />
      </div>
      <router-view />
    </main>
    <button v-if="showTop" class="back-to-top" data-testid="back-to-top" title="回到頁面頂端" aria-label="回到頁面頂端" @click="scrollToTop">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 19V5 M5 12l7-7 7 7" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.nav-section {
  display: flex; align-items: center; gap: 6px; width: 100%; margin: 0; border: 0; background: transparent; text-align: start; cursor: pointer;
  padding: 12px 14px 4px; font-size: 15px; font-weight: 700; color: var(--text); font-family: inherit;
}
.nav-section:hover { color: var(--accent-text); }
.nav-section:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); border-radius: var(--radius); }
.nav-section .chev { flex: none; transition: transform 0.15s; }
.nav-section.closed .chev { transform: rotate(-90deg); }
.sidebar.collapsed .nav-section { display: none; }
.user-text { display: flex; flex-direction: column; line-height: 1.25; min-width: 0; }
.user-name { overflow: hidden; text-overflow: ellipsis; color: var(--text); font-weight: 600; }
.user-role { font-size: 11px; }
.banner a { margin-left: 4px; }
</style>
