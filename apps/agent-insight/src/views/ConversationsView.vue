<script setup lang="ts">
// 合併「提問歷史」與「Session 產出」：左欄依專案列出對話，右欄為單一時間軸與變更檔案
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { Conversation, ProjectRef, SessionItem, TimelineMessage, ToolCallItem } from '../shared/conversation'
import type { RangeKey } from '../shared/stats'
import { errorMessage, unwrap } from '../result'
import { agentFilter, agentParam } from '../agent-filter'
import RangeTabs from '../components/RangeTabs.vue'
import SourceTag from '../components/SourceTag.vue'
import { useReloadOnDbReady } from '../composables'
import { fmtCompact, fmtDateTime, fmtInt, projectName } from '../format'

const CATEGORIES = ['Research', 'Coding', 'Debugging', 'Architecture Design', 'Documentation', 'Data Analysis', 'Testing', 'Project Planning', 'Problem Solving', 'Unclassified']
const PAGE = 100
const MESSAGE_PAGE = 200

const route = useRoute()
const router = useRouter()

const query = ref('')
const submitted = ref('')
const range = ref<RangeKey>('all')
const category = ref('')
const projectId = ref<number | ''>('')
const limit = ref(PAGE)

const projects = ref<ProjectRef[]>([])
const sessions = ref<SessionItem[]>([])
const loadedList = ref(false)
const error = ref('')

const conversation = ref<Conversation | null>(null)
const detailError = ref('')
const loadingDetail = ref(false)
const shownMessages = ref(MESSAGE_PAGE)
/** 已展開的區塊（工具呼叫、執行結果、thinking）；預設全部收合 */
const open = ref(new Set<string>())

const selectedId = computed(() => (typeof route.query.session === 'string' ? route.query.session : ''))

async function loadList() {
  try {
    projects.value = unwrap(await window.api.listProjects())
    sessions.value = unwrap(
      await window.api.listSessions({
        range: range.value,
        limit: limit.value,
        ...(submitted.value ? { q: submitted.value } : {}),
        ...(category.value ? { category: category.value } : {}),
        ...(projectId.value === '' ? {} : { projectId: projectId.value }),
        ...agentParam()
      })
    )
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loadedList.value = true
  }
}

let requested = ''
async function loadDetail() {
  const id = selectedId.value
  requested = id
  detailError.value = ''
  if (!id) {
    conversation.value = null
    return
  }
  loadingDetail.value = true
  try {
    const result = unwrap(await window.api.getConversation(id))
    if (requested !== id) return // 已改選其他對話
    conversation.value = result
    if (!result) detailError.value = 'Session not found.'
  } catch (e) {
    conversation.value = null
    detailError.value = errorMessage(e)
  } finally {
    loadingDetail.value = false
  }
}

const select = (id: string) => router.replace({ path: '/conversations', query: { session: id } })

function submit() {
  submitted.value = query.value.trim()
  limit.value = PAGE
  void loadList()
}
function clear() {
  query.value = ''
  submit()
}
function more() {
  limit.value += PAGE
  void loadList()
}

watch([range, category, projectId, agentFilter], () => {
  limit.value = PAGE
  void loadList()
})
watch(selectedId, () => {
  open.value = new Set()
  shownMessages.value = MESSAGE_PAGE
  conversation.value = null
  void loadDetail()
})
async function setCategory(value: string | null) {
  const id = selectedId.value
  try {
    unwrap(await window.api.setCategory(id, value))
  } catch (e) {
    detailError.value = errorMessage(e)
    return
  }
  await reload()
}
const reload = async () => {
  await loadList()
  await loadDetail() // 重新載入時保留展開狀態
}
useReloadOnDbReady(reload)
onMounted(reload)

/** 依專案分組；專案順序依最近一筆對話 */
const groups = computed(() => {
  const map = new Map<number, { id: number; name: string; path: string | null; items: SessionItem[] }>()
  for (const s of sessions.value) {
    let g = map.get(s.projectId)
    if (!g) map.set(s.projectId, (g = { id: s.projectId, name: projectName(s), path: s.displayPath, items: [] }))
    g.items.push(s)
  }
  return [...map.values()]
})

const messages = computed(() => conversation.value?.messages.slice(0, shownMessages.value) ?? [])
const allKeys = computed(() =>
  messages.value.flatMap((m) => [
    ...m.toolCalls.flatMap((t) => [`t:${t.toolUseId}`, `r:${t.toolUseId}`]),
    ...(m.thinking.length ? [`h:${m.messageId}`] : [])
  ])
)
const allOpen = computed(() => allKeys.value.length > 0 && allKeys.value.every((k) => open.value.has(k)))
function toggle(key: string) {
  const next = new Set(open.value)
  if (!next.delete(key)) next.add(key)
  open.value = next
}
function toggleAll() {
  open.value = allOpen.value ? new Set() : new Set(allKeys.value)
}

function roleLabel(m: TimelineMessage): string {
  if (m.role === 'assistant') return 'Agent reply'
  return conversation.value?.session.isSubagent ? 'Delegated task' : 'Prompt'
}
/** 子 Agent 名稱是儲存／上報的資料值（中文），只在顯示時轉為英文 */
const agentLabel = (name: string) => name.replace(/^子 Agent：/, 'Sub-agent: ').replace(/^子 Agent$/, 'Sub-agent')

/** 沒有結果時要說明原因，不能讓人以為工具沒有輸出 */
function resultText(t: ToolCallItem): string {
  if (t.hasResult) return t.result ?? 'Retention period exceeded; content removed.'
  return conversation.value?.keepToolResults
    ? 'No data: recorded before saving was enabled, or the source did not provide a result.'
    : 'Not saved: "Save tool results" is turned off.'
}

function split(path: string): { dir: string; name: string } {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return i < 0 ? { dir: '', name: path } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) }
}
const tokensOf = (s: SessionItem) => (s.hasTokens ? `${fmtCompact(s.tokens)} tokens` : 'No token data')
/** 說明類別怎麼來的；規則結果一律屬低信心 */
function categoryNote(s: SessionItem): string {
  if (s.categoryMethod === 'manual') return 'Set manually'
  if (s.categoryConfidence == null) return 'Rules could not classify'
  return `Rule-based · low confidence ${Math.round(s.categoryConfidence * 100)}% · not for judging capability`
}
</script>

<template>
  <section>
    <div class="head">
      <h2 class="page-title">Conversations</h2>
      <RangeTabs v-model="range" />
    </div>

    <form class="filters" @submit.prevent="submit">
      <input v-model="query" type="search" placeholder="Search titles, prompts, and replies…" data-testid="search-input" />
      <button class="btn primary" type="submit" data-testid="search-button">Search</button>
      <button v-if="submitted" class="btn" type="button" data-testid="search-clear" @click="clear">Clear</button>
      <select v-model="projectId" data-testid="project-filter" aria-label="Project">
        <option value="">All projects</option>
        <option v-for="p in projects" :key="p.projectId" :value="p.projectId">{{ projectName(p) }} ({{ p.sessions }})</option>
      </select>
      <select v-model="category" data-testid="category-filter" aria-label="Task category">
        <option value="">All categories</option>
        <option v-for="c in CATEGORIES" :key="c" :value="c">{{ c }}</option>
      </select>
    </form>

    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <div class="columns">
      <div class="card list">
        <div v-if="loadedList && !sessions.length" class="muted" data-testid="empty-hint">No matching conversations.</div>
        <div v-for="g in groups" :key="g.id" class="group" data-testid="project-group">
          <h3 :title="g.path ?? ''">{{ g.name }}<span class="muted small">　{{ g.items.length }}</span></h3>
          <ul>
            <li v-for="s in g.items" :key="s.sessionId">
              <button class="session" :class="{ active: s.sessionId === selectedId }" :data-testid="`session-${s.sessionId}`" @click="select(s.sessionId)">
                <span class="title"><SourceTag :source="s.source" />　{{ s.title ?? '(Untitled)' }}</span>
                <span class="muted small">
                  {{ fmtDateTime(s.lastTs) }} · {{ s.category }}{{ s.categoryMethod === 'manual' ? ' (manual)' : '' }}
                  <template v-if="s.isSubagent"> · <span class="tag">sidechain</span></template>
                </span>
                <span class="muted small">{{ fmtInt(s.messages) }} messages · {{ tokensOf(s) }} · {{ s.changedFiles }} files changed</span>
              </button>
            </li>
          </ul>
        </div>
        <button v-if="sessions.length >= limit && limit < 1000" class="btn" data-testid="load-more" @click="more">Load more</button>
        <div v-else-if="sessions.length >= 1000" class="muted small">Showing at most 1,000 items. Use the filters to narrow the results.</div>
      </div>

      <div class="card detail" data-testid="detail">
        <div v-if="detailError" class="banner warn">{{ detailError }}</div>
        <div v-else-if="!selectedId" class="muted">Select a conversation on the left to see prompts, replies, tool calls, and changed files.</div>
        <div v-else-if="!conversation" class="muted">{{ loadingDetail ? 'Loading…' : '' }}</div>
        <template v-else>
          <h3>{{ conversation.session.title ?? '(Untitled)' }}</h3>
          <div class="muted small">
            <SourceTag :source="conversation.session.source" />　{{ projectName(conversation.session) }} · {{ fmtDateTime(conversation.session.firstTs) }} –
            {{ fmtDateTime(conversation.session.lastTs) }} · {{ tokensOf(conversation.session) }}
          </div>
          <div class="small category" data-testid="category">
            <label>
              Task category:
              <select :value="conversation.session.category" data-testid="category-select" @change="setCategory(($event.target as HTMLSelectElement).value)">
                <option v-for="c in CATEGORIES" :key="c" :value="c">{{ c }}</option>
              </select>
            </label>
            <span class="muted">{{ categoryNote(conversation.session) }}</span>
            <button v-if="conversation.session.categoryMethod === 'manual'" class="btn ghost" data-testid="category-auto" @click="setCategory(null)">Revert to automatic</button>
          </div>

          <div v-if="conversation.session.isSubagent" class="small links" data-testid="subagent-info">
            <span class="tag">sidechain · sub-agent</span>
            <span v-if="conversation.session.agentName" class="muted">{{ agentLabel(conversation.session.agentName) }}</span>
            <button v-if="conversation.parent" class="btn ghost" data-testid="parent-link" @click="select(conversation.parent.sessionId)">
              Main conversation: {{ conversation.parent.title ?? '(Untitled)' }} →
            </button>
            <span v-else class="muted">Main conversation not imported yet</span>
          </div>
          <div v-if="conversation.children.length" class="small links" data-testid="child-links">
            <span class="muted">Sub-agent conversations:</span>
            <button v-for="(c, i) in conversation.children" :key="c.sessionId" class="btn ghost" data-testid="child-link" @click="select(c.sessionId)">
              {{ c.agentName ? agentLabel(c.agentName) : 'Sub-agent' }} {{ i + 1 }} →
            </button>
          </div>

          <details class="files" data-testid="files-card" :open="conversation.files.length > 0 && conversation.files.length <= 8">
            <summary>Changed files ({{ conversation.files.length }})</summary>
            <div class="muted small">Inferred from tool calls. Files created or modified by commands (e.g. renames, scripts) are not included, and a listed file may no longer exist.</div>
            <table v-if="conversation.files.length" class="table">
              <thead><tr><th>File</th><th>Tools</th><th class="r">Changes</th><th>Last changed</th></tr></thead>
              <tbody>
                <tr v-for="f in conversation.files" :key="f.filePath">
                  <td :title="f.filePath"><span class="muted path">{{ split(f.filePath).dir }}</span><strong>{{ split(f.filePath).name }}</strong></td>
                  <td>{{ f.tools }}</td>
                  <td class="r">{{ f.changes }}</td>
                  <td>{{ fmtDateTime(f.lastTs) }}</td>
                </tr>
              </tbody>
            </table>
          </details>

          <div class="toolbar">
            <span class="muted small">{{ fmtInt(conversation.messages.length) }} messages</span>
            <button v-if="allKeys.length" class="btn" data-testid="toggle-all" @click="toggleAll">{{ allOpen ? 'Collapse all' : 'Expand all' }}</button>
          </div>

          <div class="msgs">
            <article v-for="m in messages" :key="m.messageId" class="turn" :class="m.role" data-testid="detail-msg">
              <div class="small muted">
                {{ roleLabel(m) }} · {{ fmtDateTime(m.ts) }}
                <template v-if="m.model"> · {{ m.model }}</template>
                <template v-if="m.skill"> · SKILL: {{ m.skill }}</template>
                <template v-if="m.sidechain"> · <span class="tag">sidechain</span></template>
              </div>

              <div v-if="m.thinking.length" class="block">
                <button class="fold" :aria-expanded="open.has(`h:${m.messageId}`)" data-testid="thinking-toggle" @click="toggle(`h:${m.messageId}`)">
                  {{ open.has(`h:${m.messageId}`) ? '▾' : '▸' }} thinking
                </button>
                <template v-if="open.has(`h:${m.messageId}`)">
                  <template v-for="(h, i) in m.thinking" :key="i">
                    <span v-if="h.content && h.truncated" class="tag warn" data-testid="truncated">Truncated</span>
                    <pre class="mono" data-testid="thinking-content">{{ h.content ?? 'Retention period exceeded; content removed.' }}</pre>
                  </template>
                </template>
              </div>
              <div v-else-if="m.thinkingState === 'not_provided'" class="small muted" data-testid="thinking-none">thinking: no data (not provided by the source)</div>
              <div v-else-if="m.thinkingState === 'expired'" class="small muted">thinking: retention period exceeded; content removed</div>

              <pre v-if="m.text" class="text" data-testid="msg-text">{{ m.text }}</pre>
              <div v-else-if="!m.toolCalls.length" class="small muted">(No text content)</div>

              <ol v-if="m.toolCalls.length" class="calls" data-testid="tool-timeline">
                <li v-for="t in m.toolCalls" :key="t.toolUseId">
                  <button class="fold" :aria-expanded="open.has(`t:${t.toolUseId}`)" data-testid="tool-toggle" @click="toggle(`t:${t.toolUseId}`)">
                    {{ open.has(`t:${t.toolUseId}`) ? '▾' : '▸' }} <strong>{{ t.name }}</strong>
                    <span v-if="t.skillName" class="muted"> · SKILL: {{ t.skillName }}</span>
                    <span v-if="t.filePath" class="muted"> · {{ t.filePath }}</span>
                    <span v-if="t.isError" class="tag warn">Failed</span>
                  </button>
                  <div v-if="open.has(`t:${t.toolUseId}`)" class="call-body">
                    <div class="small muted">Arguments</div>
                    <pre class="mono" data-testid="tool-input">{{ t.input ?? 'No data' }}</pre>
                    <button class="fold" :aria-expanded="open.has(`r:${t.toolUseId}`)" data-testid="result-toggle" @click="toggle(`r:${t.toolUseId}`)">
                      {{ open.has(`r:${t.toolUseId}`) ? '▾' : '▸' }} Result
                    </button>
                    <template v-if="open.has(`r:${t.toolUseId}`)">
                      <span v-if="t.result && t.truncated" class="tag warn" data-testid="truncated">Truncated</span>
                      <pre class="mono" data-testid="tool-result">{{ resultText(t) }}</pre>
                    </template>
                  </div>
                </li>
              </ol>
            </article>
          </div>
          <button v-if="conversation.messages.length > shownMessages" class="btn" data-testid="more-messages" @click="shownMessages += MESSAGE_PAGE">
            Show more messages ({{ fmtInt(conversation.messages.length - shownMessages) }} remaining)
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
.filters select { max-width: 240px; }
.columns { display: grid; grid-template-columns: minmax(260px, 32%) minmax(0, 1fr); gap: 12px; align-items: start; }
.list, .detail { position: sticky; top: 0; max-height: calc(100vh - 80px); overflow: auto; }
.small { font-size: 12px; }
.group h3 { margin: 4px 0; font-size: 13px; }
.group ul { list-style: none; margin: 0 0 10px; padding: 0; }
.session { display: flex; flex-direction: column; gap: 2px; width: 100%; text-align: left; padding: 8px 10px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.session:hover { background: var(--hover); }
.session.active { border-color: var(--accent); background: var(--accent-soft); }
.title { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
.category { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
.links { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
.files { margin: 10px 0; border: 1px solid var(--border); border-radius: var(--radius); padding: 8px 10px; }
.files summary { cursor: pointer; font-weight: 600; font-size: 13px; }
.files table { display: block; max-height: 220px; overflow: auto; margin-top: 6px; }
.files th, .files .r { white-space: nowrap; }
.path { overflow-wrap: anywhere; }
.toolbar { display: flex; justify-content: space-between; align-items: center; margin: 8px 0; }
.msgs { display: flex; flex-direction: column; gap: 12px; }
.turn { border-left: 3px solid var(--border); padding: 4px 10px; }
.turn.user { border-left-color: var(--accent); background: var(--accent-soft); border-radius: 0 var(--radius) var(--radius) 0; }
.turn.assistant { border-left-color: var(--chart); }
.text { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 14px; margin: 4px 0 0; }
.mono { white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, Consolas, monospace; font-size: 12px; margin: 2px 0 6px; max-height: 260px; overflow: auto; color: var(--muted); }
.calls { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.fold { border: 0; background: transparent; color: inherit; font: inherit; font-size: 12px; cursor: pointer; text-align: left; padding: 2px 0; overflow-wrap: anywhere; }
.fold:hover { color: var(--accent-text); }
.call-body { padding-left: 16px; }
.block { margin-top: 4px; }
</style>
