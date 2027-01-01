<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { adminApi, coachAdminApi } from '../admin-api'
import { errorMessage } from '../api'
import { coachApi } from '../coach-api'
import { fmtDateTime } from '../format'
import type { CoachEvidenceSource, ReviewSampleItem, ReviewSummary } from '../../shared/web'

const items = ref<ReviewSampleItem[]>([])
const remaining = ref(0)
const summary = ref<ReviewSummary | null>(null)
const error = ref('')
const actionError = ref('')
const notice = ref('')
const busy = ref(false)
const loaded = ref(false)

const behavior = ref('')
const detector = ref('')
const n = ref(10)
const seed = ref(1)

const open = ref<ReviewSampleItem | null>(null)
const src = ref<CoachEvidenceSource | null>(null)
const srcError = ref('')
const note = ref('')

const DETECTOR_LABEL: Record<string, string> = { rule: '規則', 'rule+llm': '規則＋LLM', llm: 'LLM' }
const VERDICT_LABEL = { correct: '正確', incorrect: '誤判', unclear: '無法判斷' } as const
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`)

async function loadSummary() {
  summary.value = await coachAdminApi.reviewSummary()
}
async function loadSample() {
  const r = await coachAdminApi.reviewSample({ behavior: behavior.value || undefined, detector: detector.value || undefined, n: n.value, seed: seed.value })
  items.value = r.items
  remaining.value = r.remaining
  if (open.value && !r.items.some((i) => i.evidenceId === open.value!.evidenceId)) open.value = null
}
async function load() {
  try {
    await Promise.all([loadSample(), loadSummary()])
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
}
onMounted(load)
void adminApi

async function show(item: ReviewSampleItem) {
  open.value = item
  src.value = null
  srcError.value = ''
  note.value = ''
  try {
    src.value = await coachApi.evidenceSource(item.evidenceId, item.userId)
  } catch (e) {
    srcError.value = errorMessage(e)
  }
}

async function judge(verdict: 'correct' | 'incorrect' | 'unclear') {
  const it = open.value
  if (!it || busy.value) return
  busy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    await coachAdminApi.submitReview(it.evidenceId, verdict, note.value.trim())
    notice.value = `已記錄：${VERDICT_LABEL[verdict]}`
    open.value = null
    src.value = null
    await load()
  } catch (e) {
    actionError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <h2 class="page-title">人工抽樣審閱</h2>
  <p class="muted lead">
    用抽樣檢查證據是否真的符合行為定義，作為 PoC 與偵測層級（A／B／C）校準的依據。抽樣是確定性的（同一個 seed 得到同一組），已審閱過的不會再出現。
    <strong>這裡只能衡量精確度</strong>（被判為出現的是否真的出現），無法得知召回率（沒被抓到的看不到）。查看來源會留下存取紀錄。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>
  <div v-if="actionError" class="msg error" role="alert" data-testid="action-error">{{ actionError }}</div>

  <div class="card block">
    <form class="filters" data-testid="sample-form" @submit.prevent="loadSample">
      <label>行為 <input v-model="behavior" placeholder="例如 task_planning（留空＝全部）" data-testid="s-behavior" /></label>
      <label>偵測方式
        <select v-model="detector" data-testid="s-detector">
          <option value="">全部</option><option value="rule">規則</option><option value="rule+llm">規則＋LLM</option><option value="llm">LLM</option>
        </select>
      </label>
      <label>筆數 <input v-model.number="n" type="number" min="1" max="100" class="num" data-testid="s-n" /></label>
      <label>seed <input v-model.number="seed" type="number" min="0" class="num" data-testid="s-seed" /></label>
      <button type="submit" class="btn primary" data-testid="s-draw">抽樣</button>
      <span class="muted small" data-testid="remaining">尚未審閱 {{ remaining }} 筆</span>
    </form>
  </div>

  <div class="cols">
    <div class="card block">
      <table v-if="items.length" class="table" data-testid="sample-table">
        <thead><tr><th>對象</th><th>行為</th><th>觀察</th><th class="r">信心</th><th>方式／規則</th></tr></thead>
        <tbody>
          <tr v-for="i in items" :key="i.evidenceId" :class="{ sel: open?.evidenceId === i.evidenceId }" :data-testid="`sample-${i.evidenceId}`" @click="show(i)">
            <td><code>{{ i.subjectCode }}</code></td><td>{{ i.label }}</td><td>{{ i.observation }}</td>
            <td class="r">{{ Math.round(i.confidence * 100) }}%</td><td class="small">{{ DETECTOR_LABEL[i.detector] }}<span v-if="i.ruleKey"> / <code>{{ i.ruleKey }}</code></span></td>
          </tr>
        </tbody>
      </table>
      <div v-else-if="loaded" class="muted" data-testid="sample-empty">沒有可抽的證據（尚無批次，或條件下的證據都已審閱）。</div>
    </div>

    <aside class="card block" data-testid="review-panel">
      <h3>審閱</h3>
      <div v-if="!open" class="muted">點選左側一筆，查看來源後判定。</div>
      <template v-else>
        <p class="obs">{{ open.observation }}</p>
        <p class="muted small">{{ open.label }}｜信心 {{ Math.round(open.confidence * 100) }}%｜{{ DETECTOR_LABEL[open.detector] }}</p>
        <div v-if="srcError" class="msg error" data-testid="source-error">{{ srcError }}</div>
        <template v-else-if="src">
          <pre v-if="src.message" class="msgtext" data-testid="source-text">{{ src.message.text || '（這則訊息沒有文字內容）' }}</pre>
          <div v-else class="muted" data-testid="no-message">這筆是整個工作階段的概況，沒有單一原始訊息。</div>
          <ul v-if="src.tools.length" class="small">
            <li v-for="t in src.tools" :key="t.toolUseId" :class="{ ev: t.isEvidence }">{{ t.name }}<span v-if="t.skill">（{{ t.skill }}）</span><span v-if="t.isEvidence">　← 證據依據</span></li>
          </ul>
        </template>
        <div v-else class="muted">載入來源…</div>
        <input v-model="note" class="note" maxlength="500" placeholder="備註（選填，不要貼對話內容）" data-testid="note" />
        <div class="verdicts">
          <button class="btn primary" :disabled="busy" data-testid="v-correct" @click="judge('correct')">正確</button>
          <button class="btn" :disabled="busy" data-testid="v-incorrect" @click="judge('incorrect')">誤判</button>
          <button class="btn" :disabled="busy" data-testid="v-unclear" @click="judge('unclear')">無法判斷</button>
        </div>
      </template>
    </aside>
  </div>

  <div v-if="summary" class="card block">
    <h3>審閱統計</h3>
    <p class="muted small" data-testid="limits">{{ summary.limits }}</p>
    <table v-if="summary.groups.length" class="table" data-testid="summary-table">
      <thead><tr><th>行為</th><th>方式</th><th class="r">已審閱</th><th class="r">正確</th><th class="r">誤判</th><th class="r">無法判斷</th><th class="r">精確度</th><th>建議</th></tr></thead>
      <tbody>
        <tr v-for="g in summary.groups" :key="g.behavior + g.detector" :data-testid="`group-${g.behavior}-${g.detector}`">
          <td>{{ g.label }}</td><td>{{ DETECTOR_LABEL[g.detector] }}</td><td class="r">{{ g.reviewed }}</td><td class="r">{{ g.correct }}</td>
          <td class="r">{{ g.incorrect }}</td><td class="r">{{ g.unclear }}</td>
          <td class="r">{{ pct(g.precision) }}<span v-if="!g.sufficient" class="tag warn" title="樣本不足">樣本少</span></td>
          <td class="small">{{ g.suggestion ?? '—' }}</td>
        </tr>
      </tbody>
    </table>
    <div v-else class="muted" data-testid="summary-empty">尚無審閱紀錄。</div>
    <template v-if="summary.agreement && (Object.keys(summary.agreement.B ?? {}).length || Object.keys(summary.agreement.C ?? {}).length)">
      <h4>規則與 LLM 的一致程度（最新批次）</h4>
      <table class="table" data-testid="agreement-table">
        <thead><tr><th>層級</th><th>行為</th><th>內容</th></tr></thead>
        <tbody>
          <tr v-for="(v, k) in summary.agreement.B ?? {}" :key="'B' + k"><td>B</td><td><code>{{ k }}</code></td><td>候選 {{ v.candidates }}，LLM 確認 {{ v.confirmed }}（{{ v.candidates ? Math.round((v.confirmed / v.candidates) * 100) : 0 }}%）</td></tr>
          <tr v-for="(v, k) in summary.agreement.C ?? {}" :key="'C' + k"><td>C</td><td><code>{{ k }}</code></td><td>{{ v.sessions }} 個任務：LLM 判為出現 {{ v.llm }}、後備規則命中 {{ v.rule }}、兩者皆有 {{ v.both }}</td></tr>
        </tbody>
      </table>
    </template>
    <p v-if="summary.run" class="muted small">批次 #{{ summary.run.id }}（規則 v{{ summary.run.ruleVersion }}，{{ fmtDateTime(summary.run.startedAt) }}）</p>
  </div>
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.filters { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; }
.filters label { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.num { width: 76px; }
.cols { display: grid; grid-template-columns: minmax(0, 3fr) minmax(280px, 2fr); gap: 12px; align-items: start; }
@media (max-width: 1000px) { .cols { grid-template-columns: 1fr; } }
.table tr[data-testid^='sample-'] { cursor: pointer; }
.table tr.sel td { background: var(--accent-soft); }
.obs { font-weight: 600; margin: 0 0 4px; }
.msgtext { white-space: pre-wrap; word-break: break-word; background: var(--accent-soft); padding: 8px; border-radius: 6px; max-height: 280px; overflow: auto; font-size: 13px; }
.note { width: 100%; margin: 8px 0; }
.verdicts { display: flex; gap: 8px; }
li.ev { font-weight: 600; }
code { font-size: 12px; }
</style>
