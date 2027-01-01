<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { SessionOutputs, SessionSummary } from '../../shared/stats'
import { errorMessage } from '../api'
import { dataApi } from '../data'
import { scopeKey } from '../scope-filter'
import { isAdmin } from '../session'
import { agentArgs, agentFilter, agentParam } from '../agent-filter'
import SourceTag from '../components/SourceTag.vue'
import { fmtCompact, fmtDateTime, projectName } from '../format'

const route = useRoute()
const router = useRouter()

const sessions = ref<SessionSummary[]>([])
const outputs = ref<SessionOutputs | null>(null)
const error = ref('')
const outputError = ref('')
const loadedList = ref(false)

const selectedId = computed(() => (typeof route.query.session === 'string' ? route.query.session : ''))

async function loadList() {
  try {
    sessions.value = await dataApi.sessions({ limit: 100, range: 'all', ...agentParam() })
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loadedList.value = true
  }
}

async function loadOutputs() {
  outputs.value = null
  outputError.value = ''
  if (!selectedId.value) return
  try {
    outputs.value = await dataApi.sessionOutputs(selectedId.value)
    if (!outputs.value) outputError.value = '找不到這個 session。'
  } catch (e) {
    outputError.value = errorMessage(e)
  }
}

const select = (id: string) => router.replace({ path: '/outputs', query: { session: id } })

onMounted(async () => {
  await loadList()
  await loadOutputs()
})
watch(selectedId, loadOutputs)
watch([agentFilter, scopeKey], async () => {
  await loadList()
})

/** 檔名與所在資料夾，方便閱讀 */
function split(path: string): { dir: string; name: string } {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
  return i < 0 ? { dir: '', name: path } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) }
}
</script>

<template>
  <section>
    <h2 class="page-title">Session 產出</h2>
    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <div class="layout">
      <div class="card list">
        <h3>Session</h3>
        <div v-if="loadedList && !sessions.length" class="muted" data-testid="empty-hint">
          還沒有任何 session。資料由各電腦上的 AgentMonitor 定時回報，尚未回報前不會出現在這裡。
        </div>
        <ul v-else class="sessions" data-testid="session-list">
          <li
            v-for="s in sessions"
            :key="s.sessionId"
            :class="{ active: s.sessionId === selectedId }"
            :data-testid="`session-${s.sessionId}`"
            @click="select(s.sessionId)"
          >
            <div class="title"><SourceTag v-if="s.source" :source="s.source" />　{{ s.title ?? '（未命名）' }}</div>
            <div class="muted small">
              {{ projectName(s) }}・{{ fmtDateTime(s.lastTs) }}<template v-if="isAdmin">・{{ s.hostname }}／{{ s.osUser }}</template>
            </div>
            <div class="muted small">
              {{ s.messages }} 則・{{ s.hasTokens === false ? '無 token 資料' : fmtCompact(s.tokens) + ' token' }}・變更 {{ s.changedFiles }} 個檔案
            </div>
          </li>
        </ul>
      </div>

      <div class="card result" data-testid="outputs">
        <div v-if="outputError" class="banner warn">{{ outputError }}</div>
        <div v-else-if="!selectedId" class="muted">選擇左側的 session，可檢視它產出了哪些檔案。</div>
        <div v-else-if="!outputs" class="muted">載入中…</div>
        <template v-else>
          <h3>{{ outputs.session.title ?? '（未命名）' }}</h3>
          <div class="muted small">
            {{ projectName(outputs.session) }}・{{ fmtDateTime(outputs.session.firstTs) }} – {{ fmtDateTime(outputs.session.lastTs) }}
            <router-link :to="{ path: '/history' }">　到提問歷史搜尋 →</router-link>
          </div>

          <div v-if="outputs.session.source && outputs.session.source !== 'claude-code'" class="banner info" data-testid="source-note">
            <SourceTag :source="outputs.session.source" />　這個 Agent 的檔案變更目前無法由紀錄推算（只支援 Claude 的 Edit／Write 工具），所以下方可能是空的。
          </div>
          <div class="banner info" data-testid="estimate-note">
            以下是由 Edit、Write 等工具呼叫<strong>推算</strong>出的檔案變更，<strong>不含</strong> Bash 指令（如重新命名、執行腳本）產生或修改的檔案，
            也不代表檔案目前還存在。
          </div>

          <table class="table" v-if="outputs.files.length" data-testid="file-table">
            <thead><tr><th>檔案</th><th>工具</th><th class="r">次數</th><th>最後變更</th></tr></thead>
            <tbody>
              <tr v-for="f in outputs.files" :key="f.filePath">
                <td :title="f.filePath"><span class="muted dir">{{ split(f.filePath).dir }}</span><strong>{{ split(f.filePath).name }}</strong></td>
                <td>{{ f.tools.join('、') }}</td>
                <td class="r">{{ f.changes }}</td>
                <td>{{ fmtDateTime(f.lastTs) }}</td>
              </tr>
            </tbody>
          </table>
          <div v-else class="muted" data-testid="no-files">這個 session 沒有透過 Edit 或 Write 變更檔案。</div>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.layout { display: grid; grid-template-columns: minmax(260px, 34%) 1fr; gap: 12px; align-items: start; }
.small { font-size: 12px; }
.sessions { list-style: none; margin: 0; padding: 0; max-height: calc(100vh - 160px); overflow: auto; }
.sessions li { padding: 8px 10px; border-radius: 6px; cursor: pointer; border: 1px solid transparent; }
.sessions li:hover { background: color-mix(in srgb, var(--accent) 8%, transparent); }
.sessions li.active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.title { font-weight: 600; font-size: 14px; }
.dir { word-break: break-all; }
</style>
