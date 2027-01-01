<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { adminApi } from '../admin-api'
import { errorMessage } from '../api'
import { coachApi } from '../coach-api'
import { fmtDateTime, fmtInt } from '../format'
import { isAdmin } from '../session'
import type { AdminUser, CoachEvidenceItem, CoachEvidenceList, CoachEvidenceSource } from '../../shared/web'

const PAGE = 25
const route = useRoute()

const users = ref<AdminUser[]>([])
const subject = ref<string>('') // 管理員選擇的使用者 id；空字串＝尚未選擇
const data = ref<CoachEvidenceList | null>(null)
const error = ref('')
const loading = ref(false)
const loaded = ref(false)

const behavior = ref(typeof route.query.behavior === 'string' ? route.query.behavior : '')
const source = ref('')
const detector = ref('')
const minConfidence = ref('')
const from = ref('')
const to = ref('')
const page = ref(0)

const selected = ref<CoachEvidenceItem | null>(null)
const src = ref<CoachEvidenceSource | null>(null)
const srcError = ref('')
const srcLoading = ref(false)

const SOURCE_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', copilot: 'Copilot' }
const DETECTOR_LABEL: Record<string, string> = { rule: '規則', 'rule+llm': '規則＋LLM', llm: 'LLM' }
const TYPE_LABEL: Record<string, string> = {
  user_text: '使用者訊息', assistant_text: '回應文字', tool_call: '工具呼叫', skill: 'Skill', message_meta: '訊息屬性', session_pattern: '整體概況'
}

const subjectId = computed(() => (isAdmin.value ? Number(subject.value) || undefined : undefined))
const ready = computed(() => !isAdmin.value || subject.value !== '')

const behaviorOptions = computed(() => Object.entries(data.value?.facets.behavior ?? {}))
const sourceOptions = computed(() => Object.entries(data.value?.facets.source ?? {}))
const detectorOptions = computed(() => Object.entries(data.value?.facets.detector ?? {}))
const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / PAGE)))
const behaviorLabels = computed(() => {
  const m: Record<string, string> = {}
  for (const i of data.value?.items ?? []) m[i.behavior] = i.label
  return m
})

function dateIso(d: string, endOfDay: boolean): string | undefined {
  if (!d) return undefined
  const t = new Date(`${d}T00:00:00`)
  if (endOfDay) t.setDate(t.getDate() + 1)
  return t.toISOString()
}

async function load() {
  if (!ready.value) return
  loading.value = true
  try {
    data.value = await coachApi.evidence(
      {
        behavior: behavior.value || undefined,
        source: source.value || undefined,
        detector: detector.value || undefined,
        minConfidence: minConfidence.value === '' ? undefined : Number(minConfidence.value),
        from: dateIso(from.value, false),
        to: dateIso(to.value, true),
        limit: PAGE,
        offset: page.value * PAGE
      },
      subjectId.value
    )
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
    loaded.value = true
  }
}

onMounted(async () => {
  if (isAdmin.value) {
    try {
      users.value = await adminApi.users()
    } catch (e) {
      error.value = errorMessage(e)
    }
    loaded.value = true
  } else {
    await load()
  }
})

function applyFilters() {
  page.value = 0
  selected.value = null
  src.value = null
  return load()
}
function resetFilters() {
  behavior.value = source.value = detector.value = minConfidence.value = from.value = to.value = ''
  return applyFilters()
}
function go(p: number) {
  page.value = Math.min(Math.max(0, p), pages.value - 1)
  return load()
}

async function open(item: CoachEvidenceItem) {
  selected.value = item
  src.value = null
  srcError.value = ''
  srcLoading.value = true
  try {
    src.value = await coachApi.evidenceSource(item.id, subjectId.value)
  } catch (e) {
    srcError.value = errorMessage(e)
  } finally {
    srcLoading.value = false
  }
}
const conf = (c: number) => `${Math.round(c * 100)}%`
const confClass = (c: number) => (c >= 0.7 ? 'hi' : c >= 0.4 ? 'mid' : 'lo')
</script>

<template>
  <h2 class="page-title">行為證據</h2>
  <p class="muted lead">
    每一個行為結論都由證據支持。這裡列出系統「觀察到」的行為跡象、它的信心值與偵測方式，並可跳到對應的原始訊息（已遮罩）。
    <strong>資料沒有記錄，不代表沒有做</strong>；信心值是這筆觀察有多可信，不是表現好壞。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

  <div v-if="isAdmin" class="card block">
    <label class="pick">檢視對象
      <select v-model="subject" data-testid="subject-select" @change="applyFilters">
        <option value="">選擇使用者…</option>
        <option v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.displayName || u.account }}（{{ u.account }}）</option>
      </select>
    </label>
    <span class="muted small">管理員檢視他人資料會留下存取紀錄。</span>
  </div>

  <div v-if="!ready" class="muted" data-testid="pick-hint">請先選擇要檢視的使用者。</div>

  <template v-else>
    <div v-if="data && !data.run && loaded" class="banner info" data-testid="no-run">尚未執行過分析批次，因此還沒有證據。</div>

    <div class="card block">
      <form class="filters" data-testid="filters" @submit.prevent="applyFilters">
        <label>行為
          <select v-model="behavior" data-testid="f-behavior">
            <option value="">全部</option>
            <option v-for="[k, n] in behaviorOptions" :key="k" :value="k">{{ behaviorLabels[k] ?? k }}（{{ n }}）</option>
            <option v-if="behavior && !behaviorOptions.some(([k]) => k === behavior)" :value="behavior">{{ behavior }}（0）</option>
          </select>
        </label>
        <label>Agent
          <select v-model="source" data-testid="f-source">
            <option value="">全部</option>
            <option v-for="[k, n] in sourceOptions" :key="k" :value="k">{{ SOURCE_LABEL[k] ?? k }}（{{ n }}）</option>
          </select>
        </label>
        <label>偵測方式
          <select v-model="detector" data-testid="f-detector">
            <option value="">全部</option>
            <option v-for="[k, n] in detectorOptions" :key="k" :value="k">{{ DETECTOR_LABEL[k] ?? k }}（{{ n }}）</option>
          </select>
        </label>
        <label>最低信心
          <select v-model="minConfidence" data-testid="f-conf">
            <option value="">不限</option><option value="0.4">40%</option><option value="0.6">60%</option><option value="0.8">80%</option>
          </select>
        </label>
        <label>從 <input v-model="from" type="date" data-testid="f-from" /></label>
        <label>到（含） <input v-model="to" type="date" data-testid="f-to" /></label>
        <button type="submit" class="btn primary" :disabled="loading" data-testid="f-apply">套用</button>
        <button type="button" class="btn" data-testid="f-reset" @click="resetFilters">清除</button>
      </form>
    </div>

    <div class="cols">
      <div class="card block list">
        <div class="muted small" data-testid="summary">
          <template v-if="data">共 {{ fmtInt(data.total) }} 筆<span v-if="data.run">（批次 #{{ data.run.id }}，規則 v{{ data.run.ruleVersion }}）</span>｜對象代號 <code>{{ data.subjectCode }}</code></template>
        </div>
        <table v-if="data && data.items.length" class="table" data-testid="evidence-table">
          <thead><tr><th>時間</th><th>行為</th><th>觀察</th><th>Agent</th><th class="r">信心</th><th>方式</th></tr></thead>
          <tbody>
            <tr v-for="i in data.items" :key="i.id" :class="{ sel: selected?.id === i.id }" :data-testid="`ev-${i.id}`" @click="open(i)">
              <td class="small">{{ fmtDateTime(i.ts) }}</td>
              <td>{{ i.label }}<div class="muted small">{{ TYPE_LABEL[i.evidenceType] }}</div></td>
              <td>{{ i.observation }}</td>
              <td class="small">{{ SOURCE_LABEL[i.source] ?? i.source }}</td>
              <td class="r"><span class="conf" :class="confClass(i.confidence)" data-testid="conf">{{ conf(i.confidence) }}</span></td>
              <td class="small">{{ DETECTOR_LABEL[i.detector] ?? i.detector }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else-if="loaded && !loading && data?.run" class="muted" data-testid="empty">沒有符合條件的證據。可能是條件太嚴格，也可能是這段期間的資料不足以判斷（資料沒有記錄不等於沒有做）。</div>

        <div v-if="data && data.total > PAGE" class="pager" data-testid="pager">
          <button class="btn" :disabled="page === 0 || loading" data-testid="prev" @click="go(page - 1)">上一頁</button>
          <span>{{ page + 1 }} / {{ pages }}</span>
          <button class="btn" :disabled="page >= pages - 1 || loading" data-testid="next" @click="go(page + 1)">下一頁</button>
        </div>
      </div>

      <aside class="card block detail" data-testid="source-panel">
        <h3>原始訊息</h3>
        <div v-if="!selected" class="muted">點選左側一筆證據，查看它依據的原始訊息。</div>
        <template v-else>
          <p class="obs">{{ selected.observation }}</p>
          <p class="muted small">信心 {{ conf(selected.confidence) }}｜{{ DETECTOR_LABEL[selected.detector] }}<span v-if="selected.ruleKey">｜規則 <code>{{ selected.ruleKey }}</code></span></p>
          <div v-if="srcLoading" class="muted">載入中…</div>
          <div v-else-if="srcError" class="msg error" data-testid="source-error">{{ srcError }}</div>
          <template v-else-if="src">
            <div v-if="!src.message" class="muted" data-testid="no-message">這筆證據是整個工作階段的概況，沒有單一原始訊息。</div>
            <template v-else>
              <div class="meta small">
                {{ src.message.role === 'user' ? '使用者' : 'Agent' }}｜{{ fmtDateTime(src.message.ts) }}
                <span v-if="src.message.model">｜{{ src.message.model }}</span>
                <span v-if="src.message.skill">｜Skill：{{ src.message.skill }}</span>
                <span v-if="src.message.command">｜/{{ src.message.command }}</span>
              </div>
              <pre class="msgtext" data-testid="source-text">{{ src.message.text || '（這則訊息沒有文字內容）' }}</pre>
              <div v-if="src.message.truncated" class="muted small">內容過長，只顯示前面一部分。</div>
            </template>
            <div v-if="src.tools.length" class="tools" data-testid="source-tools">
              <strong class="small">這則訊息的工具呼叫</strong>
              <ul>
                <li v-for="t in src.tools" :key="t.toolUseId" :class="{ ev: t.isEvidence }">
                  {{ t.name }}<span v-if="t.skill">（{{ t.skill }}）</span><span v-if="t.filePath" class="muted small"> {{ t.filePath }}</span>
                  <span v-if="t.isEvidence" class="tag">證據依據</span>
                </li>
              </ul>
              <p class="muted small">資料只記錄工具名稱，沒有指令內容與執行結果。</p>
            </div>
            <div v-if="src.context.length" class="ctx" data-testid="source-context">
              <strong class="small">前後文（簡短）</strong>
              <div v-for="c in src.context" :key="c.id" class="ctxrow small"><span class="muted">{{ c.role === 'user' ? '使用者' : 'Agent' }}</span> {{ c.text || '（無文字）' }}</div>
            </div>
          </template>
        </template>
      </aside>
    </div>
  </template>
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.pick { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; margin-right: 12px; }
.filters { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; }
.filters label { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.cols { display: grid; grid-template-columns: minmax(0, 3fr) minmax(280px, 2fr); gap: 12px; align-items: start; }
@media (max-width: 1000px) { .cols { grid-template-columns: 1fr; } }
.table tr[data-testid^='ev-'] { cursor: pointer; }
.table tr.sel td { background: var(--accent-soft); }
.conf { font-variant-numeric: tabular-nums; padding: 0 6px; border-radius: 999px; font-size: 12px; }
.conf.hi { background: #d9f2e1; color: #17653a; }
.conf.mid { background: #fdf0c8; color: #7a5a00; }
.conf.lo { background: #eee; color: #555; }
.pager { display: flex; align-items: center; gap: 12px; margin-top: 10px; }
.obs { font-weight: 600; margin: 0 0 4px; }
.msgtext { white-space: pre-wrap; word-break: break-word; background: var(--accent-soft); padding: 8px; border-radius: 6px; max-height: 340px; overflow: auto; font-size: 13px; }
.tools ul { margin: 4px 0; padding-left: 18px; }
.tools li.ev { font-weight: 600; }
.ctxrow { padding: 2px 0; border-bottom: 1px dashed var(--border, #ddd); }
code { font-size: 12px; }
</style>
