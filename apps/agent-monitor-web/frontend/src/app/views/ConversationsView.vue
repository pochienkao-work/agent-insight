<script setup lang="ts">
// 合併「提問歷史」與「Session 產出」：左欄依專案列出 Session，右欄依時間順序呈現每一回合與檔案變更
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { ProjectStat, RangeKey, SessionDetail, SessionMessage, SessionOutputs, SessionSummary } from '../../shared/stats'
import { errorMessage } from '../api'
import { dataApi } from '../data'
import { scopeKey } from '../scope-filter'
import { isAdmin } from '../session'
import { agentFilter, agentParam } from '../agent-filter'
import RangeTabs from '../components/RangeTabs.vue'
import SourceTag from '../components/SourceTag.vue'
import { fmtCompact, fmtDateTime, fmtInt, projectName } from '../format'

const PAGE = 100
const MESSAGE_PAGE = 200
const MATCH_CONTEXT = 20 // 跳到尚未顯示的命中訊息時，一併顯示的後續訊息數

const route = useRoute()
const router = useRouter()

const query = ref('')
const submitted = ref('') // 已送出的關鍵字（輸入中不即時查詢）
const range = ref<RangeKey>('all')
const projectId = ref<number | ''>('')

const projects = ref<ProjectStat[]>([])
const sessions = ref<SessionSummary[]>([])
const listQuery = ref('') // 目前清單對應的關鍵字
const hasMore = ref(false)
const loadedList = ref(false)
const loadingList = ref(false)
const error = ref('')

const detail = ref<SessionDetail | null>(null)
const outputs = ref<SessionOutputs | null>(null)
const detailError = ref('')
const outputError = ref('')
const shownMessages = ref(MESSAGE_PAGE)
const openCalls = ref(new Set<string>())
const matchIndex = ref(0)
const detailEl = ref<HTMLElement | null>(null)

const selectedId = computed(() => (typeof route.query.session === 'string' ? route.query.session : ''))
const select = (id: string) => router.replace({ path: '/conversations', query: { session: id } })

// ---- 清單 ----

let listRequest = 0
async function loadList(append = false) {
  const request = ++listRequest
  const q = submitted.value
  loadingList.value = true
  try {
    const rows = await dataApi.sessions({
      range: range.value,
      limit: PAGE,
      offset: append ? sessions.value.length : 0,
      ...(q ? { q } : {}),
      ...(projectId.value === '' ? {} : { projectId: projectId.value }),
      ...agentParam()
    })
    if (request !== listRequest) return // 條件已改變，丟棄晚到的結果
    // 載入期間有新資料寫入時，下一批可能與前一批重疊
    const seen = new Set(append ? sessions.value.map((s) => s.sessionId) : [])
    sessions.value = [...(append ? sessions.value : []), ...rows.filter((s) => !seen.has(s.sessionId))]
    hasMore.value = rows.length >= PAGE
    listQuery.value = q
    error.value = ''
  } catch (e) {
    if (request === listRequest) error.value = errorMessage(e)
  } finally {
    if (request === listRequest) {
      loadingList.value = false
      loadedList.value = true
    }
  }
}

async function loadProjects() {
  try {
    projects.value = await dataApi.projects('all', agentParam().source)
  } catch {
    projects.value = [] // 只影響專案下拉；清單本身的錯誤另行顯示
  }
}

/** 依專案分組；清單已依最後活動時間排序，所以專案順序即最近活動順序 */
const groups = computed(() => {
  const map = new Map<number, { id: number; name: string; path: string | null; items: SessionSummary[] }>()
  for (const s of sessions.value) {
    let g = map.get(s.projectId)
    if (!g) map.set(s.projectId, (g = { id: s.projectId, name: projectName(s), path: s.displayPath, items: [] }))
    g.items.push(s)
  }
  return [...map.values()]
})

const emptyText = computed(() => {
  if (listQuery.value) return '沒有符合的內容。'
  if (range.value !== 'all' || projectId.value !== '') return '這個條件下沒有對話紀錄。'
  return '還沒有任何對話紀錄。資料由各電腦上的 AgentMonitor 定時回報，尚未回報前不會出現在這裡。'
})

function submit() {
  submitted.value = query.value.trim()
  void loadList()
}
function clear() {
  query.value = ''
  submit()
}

// ---- 對話內容 ----

let detailRequest = 0
async function loadDetail() {
  const request = ++detailRequest
  const id = selectedId.value
  detail.value = null
  outputs.value = null
  detailError.value = ''
  outputError.value = ''
  shownMessages.value = MESSAGE_PAGE
  openCalls.value = new Set()
  matchIndex.value = 0
  if (!id) return
  const [d, o] = await Promise.allSettled([dataApi.sessionDetail(id), dataApi.sessionOutputs(id)])
  if (request !== detailRequest) return // 已改選其他對話
  if (d.status === 'rejected') {
    detailError.value = errorMessage(d.reason)
    return
  }
  if (!d.value) {
    detailError.value = '找不到這個 session。'
    return
  }
  detail.value = d.value
  if (o.status === 'fulfilled') outputs.value = o.value
  else outputError.value = errorMessage(o.reason)
  if (matches.value.length) await goToMatch(0)
}

interface Turn {
  key: number
  /** 第一則提問之前的回覆（例如匯入不完整）沒有提問 */
  messages: SessionMessage[]
  files: string[]
}

const turns = computed(() => {
  const out: Turn[] = []
  for (const m of detail.value?.messages ?? []) {
    if (m.role === 'user' || !out.length) out.push({ key: m.messageId, messages: [], files: [] })
    const turn = out[out.length - 1]
    turn.messages.push(m)
    for (const t of m.toolCalls ?? []) if (t.filePath && !turn.files.includes(t.filePath)) turn.files.push(t.filePath)
  }
  return out
})

/** 分批顯示：以訊息數為單位（單一回合也可能很長） */
const visibleTurns = computed(() => {
  let left = shownMessages.value
  const out: (Turn & { complete: boolean })[] = []
  for (const t of turns.value) {
    if (left <= 0) break
    out.push({ ...t, messages: t.messages.slice(0, left), complete: t.messages.length <= left })
    left -= t.messages.length
  }
  return out
})

const totalMessages = computed(() => detail.value?.messages.length ?? 0)

const matches = computed(() => {
  const needle = submitted.value.toLowerCase()
  if (!needle) return []
  return (detail.value?.messages ?? []).filter((m) => m.text.toLowerCase().includes(needle)).map((m) => m.messageId)
})
const currentMatch = computed(() => matches.value[matchIndex.value] ?? null)

async function goToMatch(index: number) {
  const count = matches.value.length
  if (!count) return
  matchIndex.value = (index + count) % count
  const id = matches.value[matchIndex.value]
  const position = detail.value?.messages.findIndex((m) => m.messageId === id) ?? 0
  if (position >= shownMessages.value) shownMessages.value = position + 1 + MATCH_CONTEXT
  await nextTick()
  detailEl.value?.querySelector(`[data-message="${id}"]`)?.scrollIntoView?.({ block: 'center' })
}

const callKeys = computed(() => visibleTurns.value.flatMap((t) => t.messages.flatMap((m) => (m.toolCalls ?? []).map((_, i) => `${m.messageId}:${i}`))))
const allOpen = computed(() => callKeys.value.length > 0 && callKeys.value.every((k) => openCalls.value.has(k)))
function toggle(key: string) {
  const next = new Set(openCalls.value)
  if (!next.delete(key)) next.add(key)
  openCalls.value = next
}
function toggleAll() {
  openCalls.value = allOpen.value ? new Set() : new Set(callKeys.value)
}

// ---- 事件 ----

watch([range, projectId], () => void loadList())
watch(selectedId, loadDetail)
// 關鍵字改變時目前對話的命中位置也跟著改變
watch(submitted, async () => {
  matchIndex.value = 0
  if (matches.value.length) await goToMatch(0)
})
watch([agentFilter, scopeKey], async () => {
  projectId.value = ''
  void loadProjects()
  await loadList()
  // 切換來源或使用者範圍後，原本選取的對話不在清單內就清除，避免左右兩欄不一致
  if (selectedId.value && !sessions.value.some((s) => s.sessionId === selectedId.value)) await router.replace({ path: '/conversations' })
})

onMounted(() => {
  void loadProjects()
  void loadList()
  void loadDetail()
})

// ---- 顯示 ----

const roleLabel = (m: SessionMessage) => {
  if (m.role === 'assistant') return 'AI 回應'
  return detail.value?.session.isSubagent ? '派工內容' : '提問'
}
const tokensOf = (s: SessionSummary) => (s.hasTokens === false ? '無 token 資料' : `${fmtCompact(s.tokens)} token`)
const ownerOf = (p: { hostname?: string; osUser?: string }) => `${p.hostname}／${p.osUser}`

/** 檔名與所在資料夾，方便閱讀 */
function split(path: string): { dir: string; name: string } {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return i < 0 ? { dir: '', name: path } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) }
}

/** 把關鍵字在文字中標出來（不使用 v-html，避免把對話內容當成 HTML） */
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
</script>

<template>
  <section>
    <div class="head">
      <h2 class="page-title">對話紀錄</h2>
      <RangeTabs v-model="range" />
    </div>

    <form class="filters" @submit.prevent="submit">
      <input v-model="query" type="search" maxlength="200" placeholder="搜尋標題、提問與 AI 回應的內容…" data-testid="search-input" />
      <button class="btn primary" type="submit" data-testid="search-button" :disabled="loadingList">搜尋</button>
      <button v-if="submitted" class="btn" type="button" data-testid="search-clear" @click="clear">清除</button>
      <select v-model="projectId" data-testid="project-filter" aria-label="專案">
        <option value="">全部專案</option>
        <option v-for="p in projects" :key="p.projectId" :value="p.projectId">
          {{ projectName(p) }}（{{ p.sessions }}）{{ isAdmin ? ` ${ownerOf(p)}` : '' }}
        </option>
      </select>
    </form>

    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <div class="columns">
      <div class="card list">
        <div v-if="loadedList && !sessions.length" class="muted" data-testid="empty-hint">{{ emptyText }}</div>
        <div v-for="g in groups" :key="g.id" class="group" data-testid="project-group">
          <h3 :title="g.path ?? ''">{{ g.name }}<span class="muted small">　{{ g.items.length }}</span></h3>
          <ul data-testid="session-list">
            <li v-for="s in g.items" :key="s.sessionId">
              <button class="session" :class="{ active: s.sessionId === selectedId }" :data-testid="`session-${s.sessionId}`" @click="select(s.sessionId)">
                <span class="title"><SourceTag v-if="s.source" :source="s.source" />　{{ s.title ?? '（未命名）' }}</span>
                <span class="muted small">
                  {{ fmtDateTime(s.lastTs) }}<template v-if="isAdmin">・{{ ownerOf(s) }}</template>
                  <template v-if="s.isSubagent">・<span class="tag">子 Agent</span></template>
                </span>
                <span class="muted small">{{ fmtInt(s.messages) }} 則・{{ tokensOf(s) }}・變更 {{ s.changedFiles }} 個檔案</span>
                <span v-if="listQuery" class="small hit" data-testid="match">
                  <template v-if="s.matchCount">
                    符合 {{ fmtInt(s.matchCount) }} 則：<template v-for="(p, i) in parts(s.snippet ?? '', listQuery)" :key="i"><mark v-if="p.hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template></template>
                  </template>
                  <template v-else>標題符合</template>
                </span>
              </button>
            </li>
          </ul>
        </div>
        <button v-if="hasMore" class="btn" data-testid="load-more" :disabled="loadingList" @click="loadList(true)">載入更多</button>
      </div>

      <div ref="detailEl" class="card detail" data-testid="detail">
        <div v-if="detailError" class="banner warn">{{ detailError }}</div>
        <div v-else-if="!selectedId" class="muted">選擇左側的 session，可依時間順序檢視提問、AI 回應、工具呼叫與變更的檔案。</div>
        <div v-else-if="!detail" class="muted">載入中…</div>
        <template v-else>
          <h3>{{ detail.session.title ?? '（未命名）' }}</h3>
          <div class="muted small">
            <SourceTag v-if="detail.session.source" :source="detail.session.source" />　{{ projectName(detail.session) }}・{{ fmtDateTime(detail.session.firstTs) }} –
            {{ fmtDateTime(detail.session.lastTs) }}・{{ tokensOf(detail.session) }}
          </div>

          <div v-if="detail.session.isSubagent" class="small links" data-testid="subagent-info">
            <span class="tag">子 Agent</span>
            <span v-if="detail.session.agentName" class="muted">{{ detail.session.agentName }}</span>
            <button v-if="detail.parent" class="btn ghost" data-testid="parent-link" @click="select(detail.parent.sessionId)">主對話：{{ detail.parent.title ?? '（未命名）' }} →</button>
            <span v-else class="muted">主對話尚未匯入</span>
          </div>
          <div v-if="detail.children?.length" class="small links" data-testid="child-links">
            <span class="muted">子 Agent 對話：</span>
            <button v-for="(c, i) in detail.children" :key="c.sessionId" class="btn ghost" data-testid="child-link" @click="select(c.sessionId)">{{ c.agentName || '子 Agent' }} {{ i + 1 }} →</button>
          </div>

          <div v-if="outputError" class="banner warn" data-testid="output-error">無法載入檔案變更：{{ outputError }}</div>
          <details v-else-if="outputs" class="files" data-testid="files-card" :open="outputs.files.length <= 8">
            <summary>變更的檔案（{{ outputs.files.length }}）</summary>
            <div v-if="detail.session.source && detail.session.source !== 'claude-code'" class="muted small" data-testid="source-note">
              這個 Agent 的檔案變更目前無法由紀錄推算（只支援 Claude 的 Edit／Write 工具），所以清單可能是空的。
            </div>
            <div class="muted small" data-testid="estimate-note">
              由 Edit、Write 等工具呼叫<strong>推算</strong>，<strong>不含</strong> Bash 指令（如重新命名、執行腳本）產生或修改的檔案，也不代表檔案目前還存在。
            </div>
            <table v-if="outputs.files.length" class="table" data-testid="file-table">
              <thead><tr><th>檔案</th><th>工具</th><th class="r">次數</th><th>最後變更</th></tr></thead>
              <tbody>
                <tr v-for="f in outputs.files" :key="f.filePath">
                  <td :title="f.filePath"><span class="muted path">{{ split(f.filePath).dir }}</span><strong>{{ split(f.filePath).name }}</strong></td>
                  <td>{{ f.tools.join('、') }}</td>
                  <td class="r">{{ f.changes }}</td>
                  <td>{{ fmtDateTime(f.lastTs) }}</td>
                </tr>
              </tbody>
            </table>
            <div v-else class="muted" data-testid="no-files">這個 session 沒有透過 Edit 或 Write 變更檔案。</div>
          </details>

          <div class="toolbar">
            <span class="muted small">{{ fmtInt(totalMessages) }} 則訊息・未保存工具執行結果與 Agent 思考內容</span>
            <span class="actions">
              <span v-if="matches.length" class="small" data-testid="match-nav">
                整個對話命中 {{ matchIndex + 1 }} / {{ matches.length }}
                <button class="btn" data-testid="match-prev" @click="goToMatch(matchIndex - 1)">上一筆</button>
                <button class="btn" data-testid="match-next" @click="goToMatch(matchIndex + 1)">下一筆</button>
              </span>
              <button v-if="callKeys.length" class="btn" data-testid="toggle-all" @click="toggleAll">{{ allOpen ? '全部收合' : '展開所有工具呼叫' }}</button>
            </span>
          </div>

          <div class="turns">
            <div v-for="turn in visibleTurns" :key="turn.key" class="turn" data-testid="turn">
              <article
                v-for="m in turn.messages"
                :key="m.messageId"
                class="msg"
                :class="[m.role, { focus: m.messageId === currentMatch }]"
                :data-message="m.messageId"
                data-testid="detail-msg"
              >
                <div class="small muted">
                  {{ roleLabel(m) }}・{{ fmtDateTime(m.ts) }}
                  <template v-if="m.model">・{{ m.model }}</template>
                  <template v-if="m.skill">・SKILL：{{ m.skill }}</template>
                  <template v-if="m.sidechain">・subagent</template>
                </div>
                <pre v-if="m.text" class="text"><template v-for="(p, i) in parts(m.text, submitted)" :key="i"><mark v-if="p.hit">{{ p.text }}</mark><template v-else>{{ p.text }}</template></template></pre>
                <div v-else-if="!m.toolCalls?.length" class="small muted">（沒有文字內容）</div>
                <ol v-if="m.toolCalls?.length" class="calls" data-testid="tool-timeline">
                  <li v-for="(t, i) in m.toolCalls" :key="i" data-testid="tool-call">
                    <button class="fold" :aria-expanded="openCalls.has(`${m.messageId}:${i}`)" data-testid="tool-toggle" @click="toggle(`${m.messageId}:${i}`)">
                      {{ openCalls.has(`${m.messageId}:${i}`) ? '▾' : '▸' }} <strong>{{ t.name }}</strong>
                      <span v-if="t.skillName" class="muted">・SKILL：{{ t.skillName }}</span>
                      <span v-if="t.filePath" class="muted">・{{ t.filePath }}</span>
                    </button>
                    <pre v-if="openCalls.has(`${m.messageId}:${i}`)" class="cmd" data-testid="tool-input">{{ t.input ?? '—' }}</pre>
                  </li>
                </ol>
              </article>
              <div v-if="turn.complete && turn.files.length" class="small turn-files" data-testid="turn-files">
                <span class="muted">本回合變更：</span>
                <span v-for="f in turn.files" :key="f" class="tag" :title="f">{{ split(f).name }}</span>
              </div>
            </div>
          </div>
          <button v-if="totalMessages > shownMessages" class="btn" data-testid="more-messages" @click="shownMessages += MESSAGE_PAGE">
            顯示更多訊息（還有 {{ fmtInt(totalMessages - shownMessages) }} 則）
          </button>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.head .page-title { margin: 0; }
.filters { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.filters input { flex: 1; min-width: 200px; padding: 8px 12px; }
.filters select { max-width: 280px; }
.columns { display: grid; grid-template-columns: minmax(260px, 32%) minmax(0, 1fr); gap: 12px; align-items: start; }
.list, .detail { position: sticky; top: 0; max-height: calc(100vh - 120px); overflow: auto; }
.small { font-size: 12px; }
.group h3 { margin: 4px 0; font-size: 13px; }
.group ul { list-style: none; margin: 0 0 10px; padding: 0; }
.session { display: flex; flex-direction: column; gap: 2px; width: 100%; text-align: left; padding: 8px 10px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.session:hover { background: var(--hover); }
.session.active { border-color: var(--accent); background: var(--accent-soft); }
.title { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
.hit { overflow-wrap: anywhere; }
mark { background: var(--mark-bg); color: var(--mark-text); border-radius: 2px; padding: 0 1px; }
.links { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
.files { margin: 10px 0; border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; }
.files summary { cursor: pointer; font-weight: 600; font-size: 13px; }
.files table { display: block; max-height: 220px; overflow: auto; margin-top: 6px; }
.files th, .files .r { white-space: nowrap; }
.path { overflow-wrap: anywhere; }
.toolbar { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin: 8px 0; }
.actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.turns { display: flex; flex-direction: column; gap: 14px; }
.turn { display: flex; flex-direction: column; gap: 8px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
.turn:last-child { border-bottom: 0; }
.msg { border-left: 3px solid var(--border); padding: 4px 10px; }
.msg.user { border-left-color: var(--accent); background: var(--accent-soft); border-radius: 0 6px 6px 0; }
.msg.assistant { border-left-color: var(--success); margin-left: 12px; }
.msg.focus { background: color-mix(in srgb, var(--warn) 22%, transparent); }
.text { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 14px; margin: 4px 0 0; }
.calls { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.fold { border: 0; background: transparent; color: inherit; font: inherit; font-size: 12px; cursor: pointer; text-align: left; padding: 2px 0; overflow-wrap: anywhere; }
.fold:hover { color: var(--accent-text); }
.cmd { white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, Consolas, monospace; font-size: 12px; margin: 2px 0 6px 16px; max-height: 260px; overflow: auto; color: var(--muted); }
.turn-files { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-left: 15px; }
</style>
