<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { RangeKey, SearchResult, SessionDetail, SessionSummary } from '../../shared/stats'
import { errorMessage } from '../api'
import { dataApi } from '../data'
import { scopeKey } from '../scope-filter'
import { isAdmin } from '../session'
import { agentFilter, agentParam } from '../agent-filter'
import RangeTabs from '../components/RangeTabs.vue'
import SourceTag from '../components/SourceTag.vue'
import { fmtCompact, fmtDateTime, fmtInt, projectName } from '../format'

const PAGE = 20

const query = ref('')
const submitted = ref('') // 已送出的關鍵字（輸入中不即時查詢）
const range = ref<RangeKey>('all')
const page = ref(0)
const result = ref<SearchResult | null>(null)
// 目前畫面上這份結果對應的關鍵字與頁碼（避免輸入或換頁後、新結果尚未回來時，標題與標示不一致）
const shown = ref({ q: '', page: 0 })
const searching = ref(false)
const error = ref('')

const detail = ref<SessionDetail | null>(null)
const detailError = ref('')
const highlightId = ref<number | null>(null)

async function search() {
  searching.value = true
  const q = submitted.value
  const p = page.value
  try {
    result.value = await dataApi.search({ q, limit: PAGE, offset: p * PAGE, range: range.value, ...agentParam() })
    shown.value = { q, page: p }
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    searching.value = false
  }
}

function submit() {
  submitted.value = query.value.trim()
  page.value = 0
  void search()
}

function clear() {
  query.value = ''
  submit()
}

async function openSession(sessionId: string, messageId?: number) {
  detailError.value = ''
  try {
    detail.value = await dataApi.sessionDetail(sessionId)
    highlightId.value = messageId ?? null
    if (!detail.value) detailError.value = '找不到這個 session。'
    else if (messageId) {
      await new Promise((r) => setTimeout(r, 0))
      document.getElementById(`msg-${messageId}`)?.scrollIntoView?.({ block: 'center' })
    }
  } catch (e) {
    detailError.value = errorMessage(e)
  }
}

const pages = computed(() => Math.max(1, Math.ceil((result.value?.total ?? 0) / PAGE)))

watch(range, () => {
  page.value = 0
  void search()
})
watch(page, () => void search())
watch([agentFilter, scopeKey], () => {
  page.value = 0
  detail.value = null
  void search()
})

onMounted(search)

const roleLabel = (r: string) => (r === 'user' ? '提問' : 'AI 回應')

/** 把關鍵字在片段中標出來（不使用 v-html，避免把對話內容當成 HTML） */
function parts(text: string, q: string): { text: string; hit: boolean }[] {
  if (!q) return [{ text, hit: false }]
  const out: { text: string; hit: boolean }[] = []
  const lower = text.toLowerCase()
  const needle = q.toLowerCase()
  let i = 0
  for (;;) {
    const j = lower.indexOf(needle, i)
    if (j < 0) break
    if (j > i) out.push({ text: text.slice(i, j), hit: false })
    out.push({ text: text.slice(j, j + needle.length), hit: true })
    i = j + needle.length
  }
  if (i < text.length) out.push({ text: text.slice(i), hit: false })
  return out
}

const summary = (s: SessionSummary) => `${s.messages} 則訊息・${s.hasTokens === false ? '無 token 資料' : fmtCompact(s.tokens) + ' token'}`
</script>

<template>
  <section>
    <div class="head">
      <h2 class="page-title">提問歷史</h2>
      <RangeTabs v-model="range" />
    </div>

    <form class="searchbar" @submit.prevent="submit">
      <input v-model="query" type="search" placeholder="搜尋提問與 AI 回應的內容…" data-testid="search-input" />
      <button class="btn primary" type="submit" data-testid="search-button" :disabled="searching">搜尋</button>
      <button v-if="submitted" class="btn" type="button" data-testid="search-clear" @click="clear">清除</button>
    </form>

    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <div class="layout" v-if="result">
      <div class="list">
        <div class="muted small count" data-testid="result-count">
          {{ shown.q ? `「${shown.q}」共 ${fmtInt(result.total)} 則符合` : `最近的訊息（共 ${fmtInt(result.total)} 則）` }}
        </div>

        <div v-if="!result.hits.length" class="card muted" data-testid="empty-hint">
          {{ shown.q ? '沒有符合的內容。' : '還沒有任何對話紀錄。資料由各電腦上的 AgentMonitor 定時回報，尚未回報前不會出現在這裡。' }}
        </div>

        <ul class="hits">
          <li
            v-for="h in result.hits"
            :key="h.messageId"
            class="card hit"
            :class="{ active: highlightId === h.messageId }"
            data-testid="hit"
            @click="openSession(h.sessionId, h.messageId)"
          >
            <div class="meta small">
              <SourceTag v-if="h.source" :source="h.source" />
              <span class="tag" :class="h.role">{{ roleLabel(h.role) }}</span>
              <span>{{ projectName(h) }}</span>
              <span v-if="isAdmin" class="muted">・{{ h.hostname }}／{{ h.osUser }}</span>
              <span class="muted">・{{ h.sessionTitle ?? '（未命名）' }}</span>
              <span class="muted right">{{ fmtDateTime(h.ts) }}</span>
            </div>
            <div class="snippet">
              <template v-for="(p, i) in parts(h.snippet, shown.q)" :key="i">
                <mark v-if="p.hit">{{ p.text }}</mark>
                <template v-else>{{ p.text }}</template>
              </template>
            </div>
          </li>
        </ul>

        <div class="pager" v-if="pages > 1">
          <button class="btn" :disabled="searching || shown.page === 0" data-testid="prev" @click="page = shown.page - 1">上一頁</button>
          <span class="muted small">第 {{ shown.page + 1 }} / {{ pages }} 頁</span>
          <button class="btn" :disabled="searching || shown.page + 1 >= pages" data-testid="next" @click="page = shown.page + 1">下一頁</button>
        </div>
      </div>

      <div class="detail card" data-testid="detail">
        <div v-if="detailError" class="banner warn">{{ detailError }}</div>
        <div v-else-if="!detail" class="muted">選擇左側的一則訊息，可檢視該 session 的完整對話。</div>
        <template v-else>
          <h3>{{ detail.session.title ?? '（未命名）' }}</h3>
          <div class="muted small">
            <SourceTag v-if="detail.session.source" :source="detail.session.source" />　
            {{ projectName(detail.session) }}・{{ fmtDateTime(detail.session.firstTs) }} 起・{{ summary(detail.session) }}
            <router-link :to="{ path: '/outputs', query: { session: detail.session.sessionId } }">　檢視產出 →</router-link>
          </div>
          <div v-if="detail.session.isSubagent" class="small links" data-testid="subagent-info">
            <span class="tag">子 Agent</span>
            <span v-if="detail.session.agentName" class="muted">{{ detail.session.agentName }}</span>
            <button v-if="detail.parent" class="btn ghost" data-testid="parent-link" @click="openSession(detail.parent.sessionId)">主對話：{{ detail.parent.title ?? '（未命名）' }} →</button>
            <span v-else class="muted">主對話尚未匯入</span>
          </div>
          <div v-if="detail.children?.length" class="small links" data-testid="child-links">
            <span class="muted">子 Agent 對話：</span>
            <button v-for="(c, i) in detail.children" :key="c.sessionId" class="btn ghost" data-testid="child-link" @click="openSession(c.sessionId)">{{ c.agentName || '子 Agent' }} {{ i + 1 }} →</button>
          </div>
          <div class="msgs">
            <div
              v-for="m in detail.messages"
              :id="`msg-${m.messageId}`"
              :key="m.messageId"
              class="msg"
              :class="[m.role, { focus: m.messageId === highlightId }]"
              data-testid="detail-msg"
            >
              <div class="small muted">
                {{ detail.session.isSubagent && m.role === 'user' ? '派工內容' : roleLabel(m.role) }}・{{ fmtDateTime(m.ts) }}
                <template v-if="m.model">・{{ m.model }}</template>
                <template v-if="m.skill">・SKILL：{{ m.skill }}</template>
                <template v-if="m.sidechain">・subagent</template>
              </div>
              <pre class="text">{{ m.text || '（沒有文字內容，僅工具呼叫）' }}</pre>
              <ol v-if="m.toolCalls?.length" class="actions-list" data-testid="tool-timeline">
                <li v-for="(t, i) in m.toolCalls" :key="i" data-testid="tool-call">
                  <div class="small">
                    <strong>{{ t.name }}</strong>
                    <span v-if="t.skillName" class="muted">・SKILL：{{ t.skillName }}</span>
                    <span v-if="t.filePath" class="muted">・{{ t.filePath }}</span>
                  </div>
                  <pre class="cmd">{{ t.input ?? '—' }}</pre>
                </li>
              </ol>
            </div>
          </div>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.head .page-title { margin: 0; }
.searchbar { display: flex; gap: 8px; margin-bottom: 12px; }
.searchbar input { flex: 1; padding: 8px 12px; }
.layout { display: grid; grid-template-columns: minmax(300px, 40%) 1fr; gap: 12px; align-items: start; }
.small { font-size: 12px; }
.count { margin-bottom: 8px; }
.hits { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.hit { cursor: pointer; padding: 10px 12px; }
.hit:hover { box-shadow: 0 0 0 1px var(--accent-ring), var(--shadow-card); }
.hit.active { box-shadow: 0 0 0 2px var(--accent), var(--shadow-card); }
.meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-bottom: 4px; }
.meta .right { margin-left: auto; }

.tag.user { background: var(--accent-soft-2); }
.tag.assistant { background: color-mix(in srgb, var(--success) 22%, transparent); }
.snippet { font-size: 14px; line-height: 1.5; word-break: break-word; }
mark { background: var(--mark-bg); color: var(--mark-text); border-radius: 2px; padding: 0 1px; }
.pager { display: flex; justify-content: center; align-items: center; gap: 12px; margin-top: 12px; }
.detail { position: sticky; top: 0; max-height: calc(100vh - 120px); overflow: auto; }
.msg { border-left: 3px solid var(--border); padding: 4px 10px; }
.msgs { margin-top: 12px; display: flex; flex-direction: column; gap: 10px; }
.msg.user { border-left-color: var(--accent); }
.msg.assistant { border-left-color: var(--success); }
.msg.focus { background: color-mix(in srgb, var(--warn) 22%, transparent); }
.links { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
.actions-list { margin: 6px 0 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
.cmd { white-space: pre-wrap; word-break: break-all; font-family: ui-monospace, Consolas, monospace; font-size: 12px; margin: 2px 0 0; max-height: 120px; overflow: auto; color: var(--muted); }
.text { white-space: pre-wrap; word-break: break-word; font: inherit; font-size: 14px; margin: 4px 0 0; }
</style>
