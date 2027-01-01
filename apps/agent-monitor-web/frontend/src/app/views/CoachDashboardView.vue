<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { adminApi, coachAdminApi } from '../admin-api'
import { errorMessage } from '../api'
import { coachApi } from '../coach-api'
import { fmtDateTime } from '../format'
import { CARD_HELP } from '../coach-card-help'
import AnalysisResultButton from '../components/AnalysisResultButton.vue'
import AnalysisResultDialog from '../components/AnalysisResultDialog.vue'
import CardInfoButton from '../components/CardInfoButton.vue'
import CardInfoDialog from '../components/CardInfoDialog.vue'
import { isAdmin } from '../session'
import type { AdminUser, AiAnalysisResult, AiCardKey, AiCardResult, CoachDashboard, CoachTeam, DashboardBlock, GroupDashboard, TrendPoint } from '../../shared/web'

type Mode = 'user' | 'team' | 'organization'
const mode = ref<Mode>('user')
const users = ref<AdminUser[]>([])
const teams = ref<CoachTeam[]>([])
const subject = ref('')
const teamId = ref('')
const personal = ref<CoachDashboard | null>(null)
const group = ref<GroupDashboard | null>(null)
const error = ref('')
const notice = ref('')
const loaded = ref(false)
const busy = ref(false)
const envSimulated = ref(false)

const BEHAVIOR: Record<string, string> = {
  problem_definition: '問題定義', context_building: '背景建立', decomposition: '問題拆解', critical_thinking: '批判檢視', decision_making: '決策',
  requirement_refinement: '需求修正', task_planning: '任務規劃', result_verification: '結果驗證', rework: '返工', skill_invocation: 'Skill 運用', delegation: '委派'
}
const PRIORITY: Record<string, string> = { high: '優先處理', medium: '建議處理', low: '可以留意' }
const SOURCE: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', copilot: 'Copilot' }
const STATUS: Record<string, string> = { ok: '', insufficient: '資料不足', none: '沒有資料' }
const CATEGORY_STATUS: Record<string, string> = {
  sufficient: '資料充足', insufficient: '資料不足', unavailable: '來源不支援', none: '沒有任務', observed: '本期有觀察到', not_observed: '本期未觀察到'
}

const ready = computed(() => !isAdmin.value || mode.value === 'organization' || (mode.value === 'user' ? subject.value !== '' : teamId.value !== ''))
const subjectId = computed(() => (isAdmin.value && mode.value === 'user' ? Number(subject.value) || undefined : undefined))
const simulated = computed(() => envSimulated.value || !!meta.value?.simulated)
const meta = computed(() => (mode.value === 'user' ? personal.value?.meta : group.value?.meta) ?? null)
const blockOf = (k: string): DashboardBlock | undefined => personal.value?.blocks.find((b) => b.key === k)
const STATE_LABEL: Record<string, string> = { improving: '朝期望方向變化', flat: '沒有明顯變化', declining: '朝相反方向變化', insufficient: '資料不足' }
const evoMonths = computed(() => {
  const series: Record<string, TrendPoint[]> = blockOf('behavior_evolution')?.series ?? {}
  return [...new Set(Object.values(series).flatMap((pts) => pts.map((p) => p.month)))].sort()
})
// 協作總覽 AI 分析結果（個人模式；取不到時視為尚無結果，不影響 dashboard）
const aiResult = ref<AiAnalysisResult | null>(null)
const aiKey = ref('')
const AI_FALLBACK: AiCardResult = { state: 'none', reason: '目前無法取得分析結果，請稍後再試' }
const aiOf = (k: string): AiCardResult => aiResult.value?.cards[k as AiCardKey] ?? AI_FALLBACK
const aiLabel = (k: string) => CARD_HELP[k]?.title ?? k
// 卡片當時資料不足的說明（分數為 null 時，點開分析結果也一併說明）
const cardNoteOf = (k: string): string | null => {
  const b = blockOf(k)
  if (!b) return null
  const empty = k === 'collaboration_score' ? b.overall === null || b.overall === undefined : ['thinking', 'working', 'agent_collaboration'].includes(k) ? b.score === null || b.score === undefined : false
  return b.insufficient || (empty ? '資料不足' : null)
}
// 說明對話框：一次只開一張卡片的說明
const helpKey = ref('')
const help = computed(() => (helpKey.value ? CARD_HELP[helpKey.value] ?? null : null))
// 「尚未校準」警語：以 icon 取代文字標籤，點選後顯示；點外面或按 Esc 關閉
const CALIBRATION_TIP = '分數尚未校準：是依可觀察的互動紀錄推得的暫行指標，不代表個人能力，不得單獨作為考核、績效排名或懲處的依據；資料沒有記錄，不等於沒有做。'
const calTipOpen = ref(false)
const calTipEl = ref<HTMLElement | null>(null)
const onDocClick = (e: MouseEvent) => {
  if (calTipOpen.value && !calTipEl.value?.contains(e.target as Node)) calTipOpen.value = false
}
const onDocKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape') calTipOpen.value = false
}
onMounted(() => {
  document.addEventListener('click', onDocClick)
  document.addEventListener('keydown', onDocKey)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  document.removeEventListener('keydown', onDocKey)
})
const evoPoint = (pts: TrendPoint[], m: string) => pts.find((p) => p.month === m)
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`)
const num = (v: number | null | undefined) => (v === null || v === undefined ? '—' : String(v))

async function load() {
  if (!ready.value) return
  try {
    if (mode.value === 'user') {
      personal.value = await coachApi.dashboard(subjectId.value)
      group.value = null
      aiResult.value = await coachApi.aiAnalysis(subjectId.value).catch(() => null)
    } else {
      group.value = await coachApi.groupDashboard(mode.value, mode.value === 'team' ? Number(teamId.value) : undefined)
      personal.value = null
      aiResult.value = null
    }
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
}
onMounted(async () => {
  coachApi.env().then((e) => (envSimulated.value = e.simulated)).catch(() => {})
  if (isAdmin.value) {
    try {
      ;[users.value, teams.value] = await Promise.all([adminApi.users(), coachAdminApi.teams()])
    } catch (e) {
      error.value = errorMessage(e)
    }
    loaded.value = true
  } else {
    await load()
  }
})
function setMode(m: Mode) {
  mode.value = m
  personal.value = group.value = null
  aiResult.value = null
  return load()
}
async function makeReport() {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  try {
    const body = isAdmin.value
      ? mode.value === 'user' ? { type: 'individual' as const, userId: Number(subject.value) } : mode.value === 'team' ? { type: 'team' as const, teamId: Number(teamId.value) } : { type: 'organization' as const }
      : null
    const r = body ? await coachApi.createReport(body) : await coachApi.createMyReport()
    notice.value = `已產生報告 #${r.id}，請到「報告」頁匯出`
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
const dist = (d: Record<string, number | string>) => Object.entries(d).map(([k, v]) => `${k}：${v}`).join('　')
</script>

<template>
  <h2 class="page-title">協作總覽</h2>
  <div v-if="simulated" class="banner warn" data-testid="simulated">模擬資料：此畫面使用示範／模擬資料，不代表真實使用者。</div>
  <p class="muted lead">
    依可觀察的互動紀錄推得的暫行指標。每個區塊都標示資料期間與覆蓋率；資料不足時只說明原因，不給分數。
    <strong>資料沒有記錄，不等於沒有做；分數尚未校準，不得單獨作為考核依據。</strong>
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }} <router-link :to="{ name: 'coach-reports' }">前往報告</router-link></div>

  <div v-if="isAdmin" class="card block" data-testid="switcher">
    <div class="tabs">
      <button v-for="m in (['user', 'team', 'organization'] as const)" :key="m" class="btn" :class="{ primary: mode === m }" :data-testid="`mode-${m}`" @click="setMode(m)">
        {{ m === 'user' ? '使用者' : m === 'team' ? '團隊' : '全體' }}
      </button>
    </div>
    <label v-if="mode === 'user'" class="pick">對象
      <select v-model="subject" data-testid="subject-select" @change="load">
        <option value="">選擇使用者…</option>
        <option v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.displayName || u.account }}（{{ u.account }}）</option>
      </select>
    </label>
    <label v-if="mode === 'team'" class="pick">團隊
      <select v-model="teamId" data-testid="team-select" @change="load">
        <option value="">選擇團隊…</option>
        <option v-for="t in teams" :key="t.id" :value="String(t.id)">{{ t.name }}（{{ t.currentMembers }} 人）</option>
      </select>
    </label>
    <span class="muted small">團隊與全體只顯示彙總；管理員檢視他人資料會留下存取紀錄。</span>
  </div>
  <div v-if="!ready" class="muted" data-testid="pick-hint">請先選擇要檢視的{{ mode === 'team' ? '團隊' : '使用者' }}。</div>

  <template v-else>
    <p v-if="meta" class="muted small" data-testid="meta">
      <template v-if="meta.period">資料期間 {{ fmtDateTime(meta.period.from).slice(0, 10) }} ～ {{ fmtDateTime(meta.period.to).slice(0, 10) }}</template>
      <template v-if="meta.run">｜批次 #{{ meta.run.id }}（規則 v{{ meta.ruleVersion }}）</template>
      <template v-if="personal">｜對象代號 <code>{{ personal.subjectCode }}</code></template>
      <span ref="calTipEl" class="cal-tip">
        <button type="button" class="cal-tip-btn" data-testid="calibration-tip" aria-label="分數尚未校準，點選查看說明" :aria-expanded="calTipOpen" aria-controls="cal-tip-pop" @click="calTipOpen = !calTipOpen">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3 2.5 20h19L12 3Z" />
            <path d="M12 10v4" />
            <path d="M12 17h.01" />
          </svg>
        </button>
        <span v-if="calTipOpen" id="cal-tip-pop" class="cal-tip-pop" role="tooltip" data-testid="calibration-tip-text">{{ CALIBRATION_TIP }}</span>
      </span>
      <button class="btn" :disabled="busy || (mode === 'user' && isAdmin && !subject)" data-testid="make-report" @click="makeReport">產生報告</button>
    </p>

    <!-- 個人：八大區塊 -->
    <template v-if="personal">
      <div v-if="personal.note" class="banner info" data-testid="note">{{ personal.note }}</div>
      <div class="grid" data-testid="blocks">
        <section v-if="blockOf('collaboration_score')" class="card block" data-testid="block-collaboration_score">
          <h3 class="has-info">AI 協作總覽<CardInfoButton label="AI 協作總覽" data-testid="info-collaboration_score" @open="helpKey = 'collaboration_score'" /><AnalysisResultButton label="AI 協作總覽" :state="aiOf('collaboration_score').state" data-testid="analysis-collaboration_score" @open="aiKey = 'collaboration_score'" /></h3>
          <template v-for="b in [blockOf('collaboration_score')!]" :key="b.key">
            <div class="big" data-testid="overall">{{ b.overall === null ? '資料不足' : b.overall }}</div>
            <p v-if="b.insufficient" class="muted small" data-testid="overall-reason">{{ b.insufficient }}</p>
            <p v-if="b.maturity?.status === 'ok'" data-testid="maturity"><strong>{{ b.maturity.level }}（{{ b.maturity.name }}）</strong><span class="muted small">　{{ b.maturity.reason || '' }}</span></p>
            <p v-else class="muted small" data-testid="maturity">成熟度：不評等（{{ b.maturity?.reason || '資料不足' }}）</p>
            <p v-if="b.workMode?.label" class="small">工作模式：{{ b.workMode.label }}</p>
            <ul class="small tend"><li v-for="t in b.tendencies" :key="t.key">{{ t.label }}：<strong>{{ t.level ?? '資料不足' }}</strong></li></ul>
          </template>
        </section>

        <section v-for="k in ['thinking', 'working']" :key="k" class="card block" :data-testid="`block-${k}`">
          <h3 class="has-info">{{ blockOf(k)?.title }}<CardInfoButton :label="CARD_HELP[k]?.title ?? k" :data-testid="`info-${k}`" @open="helpKey = k" /><AnalysisResultButton :label="aiLabel(k)" :state="aiOf(k).state" :data-testid="`analysis-${k}`" @open="aiKey = k" /></h3>
          <template v-if="blockOf(k)">
            <div class="big">{{ blockOf(k)!.score === null || blockOf(k)!.score === undefined ? '資料不足' : blockOf(k)!.score }}</div>
            <p class="small muted">有效覆蓋率 {{ pct(blockOf(k)!.coverage) }}｜任務 {{ num(blockOf(k)!.tasks) }}</p>
            <p v-if="blockOf(k)!.insufficient" class="small warn-text" data-testid="reason">{{ blockOf(k)!.insufficient }}</p>
            <table v-else-if="blockOf(k)!.components?.length" class="table small">
              <thead><tr><th>行為</th><th class="r">比率</th><th class="r">目標</th><th class="r">子分數</th></tr></thead>
              <tbody>
                <tr v-for="c in blockOf(k)!.components" :key="c.behavior">
                  <td>{{ BEHAVIOR[c.behavior] ?? c.behavior }}</td><td class="r">{{ pct(c.rate) }}</td><td class="r">{{ pct(c.target) }}</td><td class="r">{{ num(c.subScore) }}</td>
                </tr>
              </tbody>
            </table>
          </template>
        </section>

        <section v-if="blockOf('agent_collaboration')" class="card block" data-testid="block-agent_collaboration">
          <h3 class="has-info">Agent Collaboration<CardInfoButton label="Agent Collaboration" data-testid="info-agent_collaboration" @open="helpKey = 'agent_collaboration'" /><AnalysisResultButton label="Agent Collaboration" :state="aiOf('agent_collaboration').state" data-testid="analysis-agent_collaboration" @open="aiKey = 'agent_collaboration'" /></h3>
          <div class="big">{{ blockOf('agent_collaboration')!.score ?? '資料不足' }}</div>
          <p class="small muted">有效覆蓋率 {{ pct(blockOf('agent_collaboration')!.coverage) }}</p>
          <p v-if="blockOf('agent_collaboration')!.insufficient" class="small warn-text">{{ blockOf('agent_collaboration')!.insufficient }}</p>
          <ul v-if="blockOf('agent_collaboration')!.strategy?.agentDistribution" class="small">
            <li v-for="a in blockOf('agent_collaboration')!.strategy.agentDistribution" :key="a.source">{{ SOURCE[a.source] ?? a.source }}：{{ a.tasks }} 個任務（{{ pct(a.share) }}）</li>
          </ul>
        </section>

        <section v-if="blockOf('improvement_coach')" class="card block" data-testid="block-improvement_coach">
          <h3 class="has-info">AI Improvement Coach<CardInfoButton label="AI Improvement Coach" data-testid="info-improvement_coach" @open="helpKey = 'improvement_coach'" /><AnalysisResultButton label="AI Improvement Coach" :state="aiOf('improvement_coach').state" data-testid="analysis-improvement_coach" @open="aiKey = 'improvement_coach'" /></h3>
          <p class="small muted">改善計畫進度：{{ blockOf('improvement_coach')!.planProgress.done }} / {{ blockOf('improvement_coach')!.planProgress.total }}</p>
          <ul v-if="blockOf('improvement_coach')!.top.length" class="small">
            <li v-for="r in blockOf('improvement_coach')!.top" :key="r.area"><strong>{{ r.label }}</strong>（{{ PRIORITY[r.priority] }}）：{{ r.observation }}</li>
          </ul>
          <p v-else class="muted small">{{ blockOf('improvement_coach')!.insufficient }}</p>
          <p v-if="blockOf('improvement_coach')!.notEvaluated.length" class="small muted">尚未評估：{{ blockOf('improvement_coach')!.notEvaluated.map((n: { label: string }) => n.label).join('、') }}</p>
          <router-link :to="{ name: 'coach-improve' }" class="small">前往改善教練</router-link>
        </section>

        <section v-if="blockOf('behavior_evolution')" class="card block" data-testid="block-behavior_evolution">
          <h3 class="has-info">Behavior Evolution<CardInfoButton label="Behavior Evolution" data-testid="info-behavior_evolution" @open="helpKey = 'behavior_evolution'" /><AnalysisResultButton label="Behavior Evolution" :state="aiOf('behavior_evolution').state" data-testid="analysis-behavior_evolution" @open="aiKey = 'behavior_evolution'" /></h3>
          <p v-if="!blockOf('behavior_evolution')!.available" class="muted" data-testid="evolution">{{ blockOf('behavior_evolution')!.insufficient || blockOf('behavior_evolution')!.message }}</p>
          <div v-else data-testid="evolution">
            <ul class="answers" data-testid="evolution-answers">
              <li v-for="a in blockOf('behavior_evolution')!.answers" :key="a.key" :data-testid="`answer-${a.key}`" :data-state="a.state">
                <strong>{{ a.question }}</strong>
                <span class="tag" :class="{ warn: a.state === 'insufficient' }">{{ STATE_LABEL[a.state] }}</span>
                <div class="small muted">{{ a.text }}</div>
              </li>
            </ul>
            <table class="table" data-testid="evolution-table">
              <thead><tr><th>指標</th><th v-for="m in evoMonths" :key="m">{{ m }}</th></tr></thead>
              <tbody>
                <tr v-for="(pts, k) in blockOf('behavior_evolution')!.series" :key="k">
                  <td>{{ blockOf('behavior_evolution')!.labels[k] }}</td>
                  <td v-for="m in evoMonths" :key="m" :title="evoPoint(pts, m)?.note || ''">
                    {{ evoPoint(pts, m)?.value ?? '—' }}
                    <span v-if="evoPoint(pts, m)?.delta" class="small muted">（{{ evoPoint(pts, m)!.delta! > 0 ? '+' : '' }}{{ evoPoint(pts, m)!.delta }}）</span>
                    <span v-if="evoPoint(pts, m)?.note" class="tag warn small">{{ evoPoint(pts, m)!.note }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-for="n in blockOf('behavior_evolution')!.notes" :key="n" class="small muted">{{ n }}</p>
          </div>
        </section>

        <section v-if="blockOf('evidence_explorer')" class="card block" data-testid="block-evidence_explorer">
          <h3 class="has-info">Evidence Explorer<CardInfoButton label="Evidence Explorer" data-testid="info-evidence_explorer" @open="helpKey = 'evidence_explorer'" /></h3>
          <div class="big">{{ blockOf('evidence_explorer')!.total }}<span class="small muted"> 筆證據</span></div>
          <router-link :to="{ name: 'coach-evidence' }" class="small">瀏覽所有證據</router-link>
        </section>

        <section v-if="blockOf('observability_coverage')" class="card block" data-testid="block-observability_coverage">
          <h3 class="has-info">Observability Coverage<CardInfoButton label="Observability Coverage" data-testid="info-observability_coverage" @open="helpKey = 'observability_coverage'" /></h3>
          <ul class="small">
            <li v-for="(v, k) in blockOf('observability_coverage')!.dimensionCoverage" :key="k">{{ k === 'thinking' ? 'Thinking' : k === 'working' ? 'Working' : 'Collaboration' }}：有效覆蓋率 {{ pct(v) }}</li>
          </ul>
          <ul class="small">
            <li v-for="s in blockOf('observability_coverage')!.sources" :key="s.source">
              {{ SOURCE[s.source] ?? s.source }}：{{ s.tasks }} 個任務
              <ul v-if="s.dataCategories?.length" class="small" :data-testid="`cat-list-${s.source}`">
                <li v-for="d in s.dataCategories" :key="d.category" :data-testid="`cat-${s.source}-${d.category}`">
                  {{ d.label }}：{{ CATEGORY_STATUS[d.status] ?? d.status }}<template v-if="d.kind === 'completeness' && d.total">（{{ pct(d.coverage) }}）</template>
                </li>
              </ul>
            </li>
          </ul>
          <p class="muted small">資料類別中「能力類」（Tool Call、檔案路徑、Skill、測試事件）視使用情境才會出現，未觀察到不代表沒有做，不影響分數。</p>
          <p class="muted small">門檻：覆蓋率 {{ pct(blockOf('observability_coverage')!.params?.coverage_threshold) }}、最少 {{ blockOf('observability_coverage')!.params?.min_tasks }} 個任務；低於門檻只顯示「資料不足」。</p>
        </section>
      </div>
      <p class="muted small" data-testid="disclaimer">{{ personal.meta.disclaimer }}</p>
    </template>

    <!-- 團隊／全體：彙總 -->
    <template v-if="group">
      <h3 v-if="group.team" data-testid="team-name">{{ group.team.name }}（截至 {{ group.team.asOf }}）</h3>
      <p class="small" data-testid="headcount">成員 {{ group.aggregate.members }} 人，有資料 {{ group.aggregate.withData }} 人</p>
      <div v-if="group.aggregate.suppressed || group.note" class="banner info" data-testid="suppressed">{{ group.note || `人數不足（至少 ${group.minTeamSize} 人），不顯示彙總。` }}</div>
      <div v-else-if="group.aggregate.dimensions" class="grid" data-testid="aggregate">
        <section class="card block wide">
          <h3>維度彙總</h3>
          <table class="table small">
            <thead><tr><th>維度</th><th class="r">有分數</th><th class="r">資料不足</th><th class="r">平均</th><th class="r">中位數</th><th class="r">平均覆蓋率</th><th>分布</th></tr></thead>
            <tbody>
              <tr v-for="(d, k) in group.aggregate.dimensions" :key="k">
                <td>{{ d.label }}</td><td class="r">{{ d.scored }}</td><td class="r">{{ d.insufficient }}</td><td class="r">{{ num(d.mean) }}</td><td class="r">{{ num(d.median) }}</td>
                <td class="r">{{ pct(d.meanCoverage) }}</td><td>{{ dist(d.distribution) }}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <section class="card block"><h3>成熟度分布</h3><p class="small" data-testid="maturity-dist">{{ dist(group.aggregate.maturity ?? {}) }}</p></section>
        <section class="card block"><h3>建議領域（人數）</h3><ul class="small"><li v-for="r in group.aggregate.recommendationAreas" :key="r.area">{{ r.label }}：{{ r.members }}</li></ul></section>
        <section class="card block"><h3>各來源任務數</h3><ul class="small"><li v-for="(n, s) in group.aggregate.tasksBySource" :key="s">{{ SOURCE[s] ?? s }}：{{ n }}</li></ul></section>
        <section v-if="group.teams" class="card block"><h3>團隊</h3><ul class="small"><li v-for="t in group.teams" :key="t.name">{{ t.name }}：{{ t.members }} 人{{ t.reportable ? '' : '（人數不足，不單獨呈現）' }}</li></ul></section>
      </div>
      <p class="muted small" data-testid="disclaimer">{{ group.meta.disclaimer }}</p>
    </template>
  </template>

  <AnalysisResultDialog v-if="aiKey" :title="aiLabel(aiKey)" :result="aiOf(aiKey)" :notice="aiResult?.notice ?? '以上為 AI 依協作總覽當時內容產生的改善建議，僅供參考；分數尚未校準，不得單獨作為考核依據。'" :card-note="cardNoteOf(aiKey)" @close="aiKey = ''" />
  <CardInfoDialog v-if="help" :title="help.title" :purpose="help.purpose" :items="help.items" :notes="help.notes" @close="helpKey = ''" />
</template>

<style scoped>
.cal-tip { position: relative; display: inline-block; vertical-align: middle; margin: 0 6px; }
.cal-tip-btn { display: inline-grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: var(--warn-bg); color: var(--warn-text); cursor: pointer; }
.cal-tip-btn:hover { filter: brightness(0.95); }
.cal-tip-btn:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
.cal-tip-pop { position: absolute; z-index: 20; top: calc(100% + 6px); left: 0; width: max-content; max-width: min(320px, 80vw); padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--panel); color: var(--text); box-shadow: var(--shadow-card); font-size: 12px; line-height: 1.5; }
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.pick { display: inline-flex; align-items: center; gap: 8px; margin-left: 12px; font-size: 13px; font-weight: 600; }
.tabs { display: inline-flex; gap: 6px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; align-items: start; }
.wide { grid-column: 1 / -1; }
.big { font-size: 34px; font-weight: 700; line-height: 1.1; }
.tend { columns: 2; margin: 6px 0 0; padding-left: 18px; }
.warn-text { color: #a05a00; }
code { font-size: 12px; }
</style>
