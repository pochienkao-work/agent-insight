<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { adminApi } from '../admin-api'
import { errorMessage } from '../api'
import { coachApi } from '../coach-api'
import { fmtDateTime } from '../format'
import { isAdmin } from '../session'
import type { AdminUser, CoachPlan, CoachRecommendation, CoachRecommendations } from '../../shared/web'

const users = ref<AdminUser[]>([])
const subject = ref('')
const recs = ref<CoachRecommendations | null>(null)
const plan = ref<CoachPlan | null>(null)
const error = ref('')
const actionError = ref('')
const notice = ref('')
const busy = ref(false)
const loaded = ref(false)
const noteFor = ref<string | null>(null)
const note = ref('')

const subjectId = computed(() => (isAdmin.value ? Number(subject.value) || undefined : undefined))
const ready = computed(() => !isAdmin.value || subject.value !== '')
/** 計畫與回饋只有本人能改；管理員檢視他人時唯讀 */
const readonly = computed(() => isAdmin.value)

const PRIORITY_LABEL = { high: '優先處理', medium: '建議處理', low: '可以留意' } as const
const STATUS_LABEL = { todo: '待處理', doing: '進行中', done: '已完成' } as const
const RATING_LABEL = { adopted: '我會採用', useless: '沒有幫助', inaccurate: '不準確' } as const

async function load() {
  if (!ready.value) return
  try {
    const [r, p] = await Promise.all([coachApi.recommendations(subjectId.value), coachApi.plan(subjectId.value)])
    recs.value = r
    plan.value = p
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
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

async function run(action: () => Promise<unknown>, done: string) {
  if (busy.value) return
  busy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    await action()
    notice.value = done
    await load()
  } catch (e) {
    actionError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
const setStatus = (area: string, status: 'todo' | 'doing' | 'done') => run(() => coachApi.setPlanStatus(area, status), `已標記為${STATUS_LABEL[status]}`)
function feedback(r: CoachRecommendation, rating: 'adopted' | 'useless' | 'inaccurate') {
  const text = noteFor.value === r.area ? note.value.trim() : ''
  return run(() => coachApi.setFeedback(r.area, rating, text), `已記錄回饋：${RATING_LABEL[rating]}（不影響任何分數）`).then(() => {
    if (noteFor.value === r.area) noteFor.value = null
  })
}
const conf = (c: number) => `${Math.round(c * 100)}%`
const evidenceQuery = (r: CoachRecommendation) => {
  const e = r.evidence.find((x) => x.type === 'rate') as { explorer?: { behavior: string } } | undefined
  return e?.explorer ? { behavior: e.explorer.behavior } : null
}
const money = (v: number) => `${v.toFixed(2)} USD`
</script>

<template>
  <h2 class="page-title">改善教練</h2>
  <p class="muted lead">
    這裡的建議都建立在可觀察的紀錄上：<strong>觀察事實</strong>（由程式以數字產生）→ <strong>分析判斷</strong> → <strong>建議行動</strong>。
    沒有足夠可靠資料的領域不會下結論，會在下方說明原因。建議不影響任何人的分數，也不是考核依據。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>
  <div v-if="actionError" class="msg error" role="alert" data-testid="action-error">{{ actionError }}</div>

  <div v-if="isAdmin" class="card block">
    <label class="pick">檢視對象
      <select v-model="subject" data-testid="subject-select" @change="load">
        <option value="">選擇使用者…</option>
        <option v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.displayName || u.account }}（{{ u.account }}）</option>
      </select>
    </label>
    <span class="muted small">管理員檢視他人資料會留下存取紀錄；計畫與回饋只有本人能修改。</span>
  </div>
  <div v-if="!ready" class="muted" data-testid="pick-hint">請先選擇要檢視的使用者。</div>

  <template v-else-if="recs">
    <div v-if="!recs.run" class="banner info" data-testid="no-run">尚未執行過分析批次，因此還沒有建議。</div>
    <p v-else class="muted small" data-testid="run-info">依據批次 #{{ recs.run.id }}（規則 v{{ recs.run.ruleVersion }}，{{ fmtDateTime(recs.run.startedAt) }}）｜對象代號 <code>{{ recs.subjectCode }}</code></p>

    <!-- 個人改善計畫 -->
    <div v-if="plan" class="card block" data-testid="plan">
      <h3>個人改善計畫
        <span class="muted small" data-testid="progress">已完成 {{ plan.progress.done }} / {{ plan.progress.total }}</span>
      </h3>
      <div v-if="plan.progress.total === 0" class="muted" data-testid="plan-empty">目前沒有需要改善的項目。</div>
      <div v-else class="phases">
        <section v-for="ph in plan.phases" :key="ph.phase" class="phase" :class="{ focus: plan.focusPhase === ph.phase }" :data-testid="`phase-${ph.phase}`">
          <h4>第 {{ ph.phase }} 階段：{{ ph.label }}<span v-if="plan.focusPhase === ph.phase" class="tag">目前重點</span></h4>
          <div v-if="!ph.items.length" class="muted small">這個階段目前沒有項目。</div>
          <ul>
            <li v-for="i in ph.items" :key="i.area" :class="{ inactive: !i.active && i.status !== 'done' }" :data-testid="`plan-${i.area}`">
              <span class="st" :class="i.status">{{ STATUS_LABEL[i.status] }}</span>
              <strong>{{ i.title }}</strong>
              <span v-if="!i.active && i.status !== 'done'" class="muted small">（最新批次已不需要）</span>
              <span class="small muted">{{ PRIORITY_LABEL[i.priority] }}</span>
              <span v-if="!readonly" class="ops">
                <button v-for="s in (['todo', 'doing', 'done'] as const)" :key="s" class="btn" :disabled="busy || i.status === s" :data-testid="`set-${i.area}-${s}`" @click="setStatus(i.area, s)">{{ STATUS_LABEL[s] }}</button>
              </span>
            </li>
          </ul>
        </section>
      </div>
    </div>

    <!-- 建議 -->
    <div v-for="r in recs.recommendations" :key="r.area" class="card block rec" :class="r.priority" :data-testid="`rec-${r.area}`">
      <h3>
        {{ r.label }}
        <span class="tag" :class="{ warn: r.priority === 'high' }">{{ PRIORITY_LABEL[r.priority] }}</span>
        <span class="muted small">第 {{ r.phase }} 階段・{{ r.phaseLabel }}</span>
        <span class="muted small" :title="r.basis === 'fact' ? '依據欄位事實' : '依據 LLM 判讀的行為比率'">信心 {{ conf(r.confidence) }}</span>
        <span v-if="r.planStatus" class="muted small">計畫：{{ STATUS_LABEL[r.planStatus] }}</span>
      </h3>
      <dl>
        <dt>觀察事實</dt><dd data-testid="observation">{{ r.observation }}</dd>
        <dt>分析判斷</dt><dd data-testid="judgement">{{ r.judgement }}</dd>
        <dt>建議行動</dt><dd class="action" data-testid="action">{{ r.action }}</dd>
      </dl>
      <div v-if="r.estimate" class="estimate" data-testid="estimate">
        <strong>估算（不是帳單）</strong>：目前約 {{ money(r.estimate.currentCost) }}，若調整可能節省約 {{ money(r.estimate.estimatedSavings) }}。
        <ul class="small"><li v-for="a in r.estimate.assumptions" :key="a">{{ a }}</li></ul>
      </div>
      <p class="small muted">
        證據：
        <router-link v-if="evidenceQuery(r)" :to="{ name: 'coach-evidence', query: evidenceQuery(r)! }" data-testid="evidence-link">在「行為證據」查看相關紀錄</router-link>
        <span v-else>{{ r.evidence.map((e) => String(e.type)).join('、') }}</span>
        <span v-if="r.generatedBy === 'llm'">｜建議文字由 LLM 依上述事實改寫（觀察事實未被改動）</span>
      </p>
      <div v-if="!readonly" class="fb" :data-testid="`fb-${r.area}`">
        <span class="small muted">這項建議對你…</span>
        <button v-for="(label, k) in RATING_LABEL" :key="k" class="btn" :class="{ primary: r.feedback?.rating === k }" :disabled="busy" :data-testid="`fb-${r.area}-${k}`" @click="feedback(r, k)">{{ label }}</button>
        <button class="btn" data-testid="fb-note-toggle" @click="noteFor = noteFor === r.area ? null : r.area">加註</button>
        <input v-if="noteFor === r.area" v-model="note" maxlength="500" placeholder="備註（選填，不要貼對話內容）" data-testid="fb-note" />
        <span v-if="r.feedback" class="small muted">已回饋：{{ RATING_LABEL[r.feedback.rating] }}</span>
      </div>
    </div>

    <div v-if="recs.run && !recs.recommendations.length" class="card block muted" data-testid="rec-empty">目前沒有需要提出的建議（或資料不足以下結論，原因見下方）。</div>

    <div v-if="recs.notEvaluated.length" class="card block" data-testid="not-evaluated">
      <h3>尚未評估的領域</h3>
      <p class="muted small">資料不足時不下結論——資料沒有記錄，不等於沒有做。</p>
      <ul><li v-for="n in recs.notEvaluated" :key="n.area"><strong>{{ n.label }}</strong>：{{ n.reason }}</li></ul>
    </div>

    <p class="muted small disclaimer" data-testid="disclaimer">{{ recs.disclaimer }}</p>
  </template>
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.pick { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; margin-right: 12px; }
.phases { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.phase { border: 1px solid var(--border, #ddd); border-radius: 6px; padding: 8px 12px; }
.phase.focus { border-color: var(--accent, #3b82f6); }
.phase h4 { margin: 0 0 6px; }
.phase ul { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.phase li.inactive { opacity: 0.6; }
.st { display: inline-block; min-width: 54px; text-align: center; font-size: 11px; padding: 0 6px; border-radius: 999px; background: #eee; margin-right: 6px; }
.st.doing { background: #fdf0c8; }
.st.done { background: #d9f2e1; }
.ops { display: block; margin-top: 4px; }
.ops .btn { padding: 2px 8px; margin-right: 4px; }
.rec.high { border-left: 4px solid #c0392b; }
.rec.medium { border-left: 4px solid #e0a800; }
dl { display: grid; grid-template-columns: 90px 1fr; gap: 6px 12px; margin: 8px 0; }
dt { font-weight: 600; color: var(--muted); }
dd { margin: 0; white-space: pre-wrap; }
.estimate { background: var(--accent-soft); padding: 8px 12px; border-radius: 6px; margin: 8px 0; }
.fb { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
.fb .btn { padding: 3px 10px; }
.disclaimer { margin-top: 16px; }
code { font-size: 12px; }
</style>
