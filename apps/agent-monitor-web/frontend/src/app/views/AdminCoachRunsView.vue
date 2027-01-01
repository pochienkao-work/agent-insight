<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { adminApi, coachAdminApi } from '../admin-api'
import { errorMessage } from '../api'
import { fmtDateTime, fmtInt } from '../format'
import AiRunFailureDialog from '../components/AiRunFailureDialog.vue'
import type { AdminUser, AiAnalysisAdminView, AiAnalysisFailures, AiAnalysisRun, CoachRun, CoachSchedule, CoachTeam, KpiReport, SnapshotInfo } from '../../shared/web'

const runs = ref<CoachRun[]>([])
const schedule = ref<CoachSchedule | null>(null)
const volume = ref<Record<string, { rows: number; bytes: number }>>({})
const error = ref('')
const actionError = ref('')
const notice = ref('')
const busy = ref(false)
const loaded = ref(false)

const from = ref('')
const to = ref('')
const enabled = ref(true)
const hour = ref(3)

const STATUS_LABEL: Record<CoachRun['status'], string> = { running: '執行中', succeeded: '成功', failed: '失敗', superseded: '已被新結果取代' }
const hasRunning = () => runs.value.some((r) => r.status === 'running')
const aiRunning = () => !!ai.value?.running
const anyRunning = () => hasRunning() || aiRunning()

async function load() {
  try {
    const [r, s, v] = await Promise.all([coachAdminApi.runs(30), coachAdminApi.schedule(), coachAdminApi.dataVolume()])
    runs.value = r
    schedule.value = s
    volume.value = v
    enabled.value = s.enabled
    hour.value = s.hour
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
  // 快照與 KPI 是輔助資訊：失敗不影響批次管理本身
  try {
    ;[snaps.value, kpi.value] = await Promise.all([coachAdminApi.snapshots(), coachAdminApi.kpi()])
  } catch {
    /* ignore */
  }
  await loadAi()
}

// ---- 協作總覽 AI 分析 ----
const ai = ref<AiAnalysisAdminView | null>(null)
const aiTier = ref<'local' | 'cloud'>('local')
const aiWithBatch = ref(false)
const aiIndEnabled = ref(false)
const aiIndHour = ref(4)
const aiUsers = ref<AdminUser[]>([])
const aiTeams = ref<CoachTeam[]>([])
const aiTargetMode = ref<'user' | 'team'>('user')
const aiUserId = ref('')
const aiTeamId = ref('')
let aiFormLoaded = false

async function loadAi() {
  // AI 分析是輔助區塊：失敗不影響批次管理本身
  try {
    const v = await coachAdminApi.aiAnalysis()
    ai.value = v
    if (!aiFormLoaded) {
      applyAiSettings(v)
      aiFormLoaded = true
      try {
        ;[aiUsers.value, aiTeams.value] = await Promise.all([adminApi.users(), coachAdminApi.teams()])
      } catch {
        /* 選單載入失敗時只是沒有指定對象可選 */
      }
    }
  } catch {
    /* ignore */
  }
}
function applyAiSettings(v: AiAnalysisAdminView) {
  aiTier.value = v.settings.tier
  aiWithBatch.value = v.settings.withBatch
  aiIndEnabled.value = v.settings.independent.enabled
  aiIndHour.value = v.settings.independent.hour
}
// 只提醒、不阻擋：獨立排程應晚於每日批次至少 1 小時（編輯當下即時提醒；儲存後以後端提醒為準）
const aiLiveWarning = computed(() => {
  const b = ai.value?.batchSchedule
  if (!b || !aiIndEnabled.value || Number(aiIndHour.value) >= b.hour + 1) return ''
  return `獨立排程（${aiIndHour.value} 點）應晚於每日分析批次（${b.hour} 點）至少 1 小時，建議設為 ${Math.min(b.hour + 1, 23)} 點之後，否則可能分析到舊的批次結果。`
})
// 表單與已儲存設定一致時顯示後端提醒（含批次未啟用等情形）；編輯中則顯示即時提醒
const aiDirty = computed(() => {
  const st = ai.value?.settings
  return !!st && (st.independent.enabled !== aiIndEnabled.value || st.independent.hour !== Number(aiIndHour.value) || st.withBatch !== aiWithBatch.value)
})
const aiWarnings = computed(() => (aiDirty.value ? (aiLiveWarning.value ? [aiLiveWarning.value] : []) : (ai.value?.warnings ?? [])))
const aiBlocked = computed(() => busy.value || aiRunning() || !ai.value?.llm.usable)
const AI_TRIGGER: Record<AiAnalysisRun['trigger'], string> = { manual_all: '手動（全部）', manual_selected: '手動（指定）', with_batch: '隨每日批次', independent: '獨立排程' }
const AI_STATUS: Record<AiAnalysisRun['status'], string> = { running: '執行中', succeeded: '成功', partial: '部分失敗', failed: '失敗' }
const aiScope = (r: AiAnalysisRun) => (r.scope.all ? '全部使用者' : r.scope.teamId ? `團隊 #${r.scope.teamId}` : `${r.scope.userIds?.length ?? 0} 位使用者`)
// 失敗狀態可點開：顯示整批錯誤與各使用者的失敗原因
const failRun = ref<AiAnalysisRun | null>(null)
const failData = ref<AiAnalysisFailures | null>(null)
const failLoading = ref(false)
const failError = ref('')
async function openFailures(r: AiAnalysisRun) {
  failRun.value = r
  failData.value = null
  failError.value = ''
  failLoading.value = true
  try {
    failData.value = await coachAdminApi.aiAnalysisFailures(r.id)
  } catch (e) {
    failError.value = errorMessage(e)
  } finally {
    failLoading.value = false
  }
}
const saveAi = () =>
  run(async () => {
    const v = await coachAdminApi.saveAiAnalysis({ tier: aiTier.value, withBatch: aiWithBatch.value, independent: { enabled: aiIndEnabled.value, hour: Number(aiIndHour.value) } })
    ai.value = v
    applyAiSettings(v)
    return '已更新協作總覽 AI 分析設定'
  }, '')
const runAiAll = () => run(() => coachAdminApi.runAiAnalysis({ mode: 'all' }), '已開始協作總覽 AI 分析（全部使用者）')
function runAiSelected() {
  if (aiTargetMode.value === 'user') {
    if (!aiUserId.value) {
      actionError.value = '請先選擇要分析的使用者'
      return
    }
    return run(() => coachAdminApi.runAiAnalysis({ mode: 'selected', userIds: [Number(aiUserId.value)] }), '已開始協作總覽 AI 分析（指定使用者）')
  }
  if (!aiTeamId.value) {
    actionError.value = '請先選擇要分析的團隊'
    return
  }
  return run(() => coachAdminApi.runAiAnalysis({ mode: 'selected', teamId: Number(aiTeamId.value) }), '已開始協作總覽 AI 分析（指定團隊）')
}

const snaps = ref<SnapshotInfo[]>([])
const kpi = ref<KpiReport | null>(null)
const snapMonth = ref('')
function createSnapshot() {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(snapMonth.value)) {
    actionError.value = '月份格式必須是 YYYY-MM'
    return
  }
  return run(async () => {
    const r = await coachAdminApi.createSnapshot(snapMonth.value)
    return `${r.month} 快照：新增 ${r.created} 位、已存在略過 ${r.skippedExisting} 位`
  }, '')
}

// 有批次執行中時每 3 秒更新一次，結束後停止
let timer: ReturnType<typeof setInterval> | null = null
function poll() {
  if (timer) return
  timer = setInterval(async () => {
    await load()
    if (!anyRunning() && timer) {
      clearInterval(timer)
      timer = null
    }
  }, 3000)
}
onMounted(async () => {
  await load()
  if (anyRunning()) poll()
})
onUnmounted(() => timer && clearInterval(timer))

async function run(action: () => Promise<unknown>, done: string) {
  if (busy.value) return
  busy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    const res = await action()
    notice.value = typeof res === 'string' ? res : done
    await load()
    if (anyRunning()) poll()
  } catch (e) {
    actionError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}

function trigger() {
  if (!from.value !== !to.value) {
    actionError.value = '資料期間請同時填寫起訖，或兩者都留空（預設近 30 天）'
    return
  }
  const period = from.value && to.value ? { periodFrom: new Date(from.value).toISOString(), periodTo: new Date(to.value).toISOString() } : undefined
  return run(() => coachAdminApi.triggerRun(period), '已開始分析批次')
}
const rerun = (r: CoachRun) => run(() => coachAdminApi.rerun(r.id), `已重跑批次 #${r.id}`)
const saveSchedule = () => run(() => coachAdminApi.setSchedule(enabled.value, Number(hour.value)), '已更新排程設定')

const period = (r: CoachRun) => `${fmtDateTime(r.periodFrom).slice(0, 10)} ～ ${fmtDateTime(r.periodTo).slice(0, 10)}`
const duration = (ms: number | null) => (ms === null ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} 秒`)
const kb = (b: number) => (b < 1024 * 1024 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`)
</script>

<template>
  <h2 class="page-title">分析批次管理</h2>
  <p class="muted lead">
    分析批次讀取 AgentMonitor 的資料（唯讀），依規則版本計算任務、Coverage 與 Skill 統計，結果寫入 Web 自己的資料表。
    同一資料期間與規則版本重跑，結果會一致；重跑成功後會取代舊結果。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>
  <div v-if="actionError" class="msg error" role="alert" data-testid="action-error">{{ actionError }}</div>

  <div class="card block">
    <h3>手動執行</h3>
    <form class="addrow" data-testid="run-form" @submit.prevent="trigger">
      <label>起 <input v-model="from" type="date" data-testid="run-from" /></label>
      <label>迄（不含） <input v-model="to" type="date" data-testid="run-to" /></label>
      <button type="submit" class="btn primary" :disabled="busy || hasRunning()" data-testid="run-start">開始分析</button>
      <span class="muted small">期間留空＝近 30 天（含今天）。同一時間只會有一個批次執行。</span>
    </form>
  </div>

  <div class="card block">
    <h3>排程</h3>
    <form v-if="schedule" class="addrow" data-testid="schedule-form" @submit.prevent="saveSchedule">
      <label><input v-model="enabled" type="checkbox" data-testid="schedule-enabled" /> 每日自動執行</label>
      <label>時間 <input v-model.number="hour" type="number" min="0" max="23" class="num" data-testid="schedule-hour" /> 點（{{ schedule.timezone }}）</label>
      <button type="submit" class="btn" :disabled="busy" data-testid="schedule-save">儲存</button>
      <span v-if="!schedule.schedulerRunning" class="tag warn" data-testid="scheduler-off">此環境未啟動排程執行緒（AMW_COACH_SCHEDULER=false）</span>
    </form>
  </div>

  <div class="card block" data-testid="ai-card">
    <h3>協作總覽 AI 分析</h3>
    <p class="muted small">
      以 LLM 對每位使用者「協作總覽」六張卡片當時的內容各給一份改善意見；結果顯示在協作總覽頁各卡片標題右側的「分析結果」圖示。
      送給 LLM 的內容不含姓名與帳號（只用對象代號）；只保存 LLM 產出的意見，每次執行都新增一版。LLM 連線、模型與雲端開關在「LLM 設定」頁。
    </p>
    <template v-if="ai">
      <form class="aiform" data-testid="ai-form" @submit.prevent="saveAi">
        <div class="addrow">
          <span class="lbl">LLM 層級</span>
          <label><input v-model="aiTier" type="radio" value="local" data-testid="ai-tier-local" /> 本機／內網</label>
          <label><input v-model="aiTier" type="radio" value="cloud" data-testid="ai-tier-cloud" /> 雲端</label>
          <span v-if="ai.llm.message" class="tag warn" data-testid="ai-llm-note">{{ ai.llm.message }}</span>
        </div>
        <div class="addrow">
          <label><input v-model="aiWithBatch" type="checkbox" data-testid="ai-with-batch" /> 隨每日分析批次自動執行（批次成功後接著分析）</label>
        </div>
        <div class="addrow">
          <label><input v-model="aiIndEnabled" type="checkbox" data-testid="ai-ind-enabled" /> 獨立排程</label>
          <label>時間 <input v-model.number="aiIndHour" type="number" min="0" max="23" class="num" data-testid="ai-ind-hour" /> 點（{{ ai.batchSchedule.timezone }}）</label>
          <span class="muted small">每日分析批次排在 {{ ai.batchSchedule.hour }} 點{{ ai.batchSchedule.enabled ? '' : '（目前未啟用）' }}；獨立排程建議晚於它至少 1 小時。</span>
        </div>
        <div v-for="w in aiWarnings" :key="w" class="banner warn small" role="status" data-testid="ai-warning">{{ w }}</div>
        <div class="addrow"><button type="submit" class="btn" :disabled="busy" data-testid="ai-save">儲存</button></div>
      </form>

      <div class="addrow aimanual" data-testid="ai-manual">
        <span class="lbl">手動執行</span>
        <button type="button" class="btn primary" :disabled="aiBlocked" data-testid="ai-run-all" @click="runAiAll">分析全部使用者</button>
        <span class="muted small">或指定：</span>
        <select v-model="aiTargetMode" data-testid="ai-target-mode"><option value="user">使用者</option><option value="team">團隊</option></select>
        <select v-if="aiTargetMode === 'user'" v-model="aiUserId" data-testid="ai-user-select">
          <option value="">選擇使用者…</option>
          <option v-for="u in aiUsers" :key="u.id" :value="String(u.id)">{{ u.displayName || u.account }}（{{ u.account }}）</option>
        </select>
        <select v-else v-model="aiTeamId" data-testid="ai-team-select">
          <option value="">選擇團隊…</option>
          <option v-for="t in aiTeams" :key="t.id" :value="String(t.id)">{{ t.name }}（{{ t.currentMembers }} 人）</option>
        </select>
        <button type="button" class="btn" :disabled="aiBlocked" data-testid="ai-run-selected" @click="runAiSelected">分析指定對象</button>
        <span v-if="aiRunning()" class="tag" data-testid="ai-running">執行中：{{ ai.running!.succeeded + ai.running!.failed }} / {{ ai.running!.total }}</span>
      </div>

      <table v-if="ai.runs.length" class="table" data-testid="ai-run-table">
        <thead><tr><th>#</th><th>觸發</th><th>對象</th><th>層級</th><th>狀態</th><th class="r">成功</th><th class="r">失敗</th><th>開始</th><th>結束</th></tr></thead>
        <tbody>
          <tr v-for="r in ai.runs" :key="r.id" :data-testid="`ai-run-${r.id}`">
            <td>{{ r.id }}</td><td>{{ AI_TRIGGER[r.trigger] }}<span v-if="r.triggeredBy !== 'system'" class="muted small">（{{ r.triggeredBy }}）</span></td>
            <td>{{ aiScope(r) }}</td><td>{{ r.tier === 'cloud' ? '雲端' : '本機／內網' }}</td>
            <td>
              <button v-if="r.status === 'failed' || r.status === 'partial'" type="button" class="tag warn tag-link" :data-testid="`ai-run-fail-${r.id}`" :title="`查看 #${r.id} 的失敗原因`" aria-haspopup="dialog" @click="openFailures(r)">{{ AI_STATUS[r.status] }}</button>
              <span v-else class="tag">{{ AI_STATUS[r.status] }}</span>
            </td>
            <td class="r">{{ r.succeeded }} / {{ r.total }}</td><td class="r">{{ r.failed }}</td>
            <td>{{ fmtDateTime(r.startedAt) }}</td><td>{{ r.finishedAt ? fmtDateTime(r.finishedAt) : '—' }}</td>
          </tr>
        </tbody>
      </table>
      <div v-else class="muted small" data-testid="ai-run-empty">尚未執行過協作總覽 AI 分析。</div>
    </template>
  </div>

  <div class="card block">
    <h3>批次紀錄</h3>
    <table v-if="runs.length" class="table" data-testid="run-table">
      <thead><tr><th>#</th><th>觸發</th><th>資料期間</th><th>規則</th><th>狀態</th><th class="r">任務</th><th class="r">使用者</th><th class="r">未對應 session</th><th>開始</th><th class="r">耗時</th><th class="r">操作</th></tr></thead>
      <tbody>
        <tr v-for="r in runs" :key="r.id" :data-testid="`run-row-${r.id}`">
          <td>{{ r.id }}<span v-if="r.rerunOf" class="muted small">（重跑 #{{ r.rerunOf }}）</span></td>
          <td>{{ r.trigger === 'schedule' ? '排程' : r.trigger === 'snapshot' ? '月度快照' : `手動（${r.triggeredBy}）` }}</td>
          <td>{{ period(r) }}</td>
          <td>v{{ r.ruleVersion }}</td>
          <td>
            <span class="tag" :class="{ warn: r.status === 'failed' }">{{ STATUS_LABEL[r.status] }}</span>
            <div v-if="r.error" class="err small" data-testid="run-error">{{ r.error }}</div>
          </td>
          <td class="r">{{ fmtInt(r.stats.tasks ?? 0) }}</td>
          <td class="r">{{ fmtInt(r.stats.users ?? 0) }}</td>
          <td class="r">{{ fmtInt(r.stats.unmappedSessions ?? 0) }}</td>
          <td>{{ fmtDateTime(r.startedAt) }}</td>
          <td class="r">{{ duration(r.durationMs) }}</td>
          <td class="r">
            <button v-if="r.status !== 'running'" class="btn" :disabled="busy || hasRunning()" data-testid="run-rerun" @click="rerun(r)">重跑</button>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="loaded" class="muted" data-testid="run-empty">還沒有任何批次。</div>
  </div>

  <div class="card block" data-testid="snapshot-card">
    <h3>月度快照</h3>
    <p class="muted small">快照把已結束月份的分數、指標與覆蓋率固化下來，之後不可修改，供成長趨勢使用。規則版本不同的快照不可直接比較。每月由排程自動建立上個月，也可在此補建。</p>
    <form class="addrow" data-testid="snapshot-form" @submit.prevent="createSnapshot">
      <label>月份 <input v-model="snapMonth" type="month" data-testid="snapshot-month" /></label>
      <button type="submit" class="btn" :disabled="busy || hasRunning()" data-testid="snapshot-create">建立快照</button>
    </form>
    <table v-if="snaps.length" class="table" data-testid="snapshot-table">
      <thead><tr><th>月份</th><th>規則</th><th class="r">使用者</th><th>建立</th><th>建立者</th></tr></thead>
      <tbody><tr v-for="s in snaps" :key="`${s.month}-${s.ruleVersion}`"><td>{{ s.month }}</td><td>v{{ s.ruleVersion }}</td><td class="r">{{ s.users }}</td><td>{{ fmtDateTime(s.createdAt) }}</td><td>{{ s.createdBy }}</td></tr></tbody>
    </table>
    <div v-else class="muted small" data-testid="snapshot-empty">尚無快照。</div>
  </div>

  <div v-if="kpi && kpi.kpis.length" class="card block" data-testid="kpi-card">
    <h3>MVP 指標量測</h3>
    <p class="muted small" data-testid="kpi-note">{{ kpi.note }}</p>
    <table class="table" data-testid="kpi-table">
      <thead><tr><th>指標</th><th>目標</th><th>目前</th><th>狀態</th><th>說明</th></tr></thead>
      <tbody>
        <tr v-for="k in kpi.kpis" :key="k.key" :data-testid="`kpi-${k.key}`">
          <td>{{ k.label }}</td><td>{{ k.target }}</td><td>{{ k.actual ?? '—' }}</td>
          <td><span class="tag" :class="{ warn: !k.met }">{{ k.met ? '達標' : '未達標' }}</span></td>
          <td class="small muted">{{ k.note }}<span v-if="k.denominator !== null">（分母 {{ k.denominator }}）</span></td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="card block">
    <h3>資料量</h3>
    <p class="muted small">證據與分數依規格持續保留，下表供觀察成長。</p>
    <table v-if="Object.keys(volume).length" class="table" data-testid="volume-table">
      <thead><tr><th>資料表</th><th class="r">筆數</th><th class="r">大小</th></tr></thead>
      <tbody>
        <tr v-for="(v, name) in volume" :key="name"><td><code>{{ name }}</code></td><td class="r">{{ fmtInt(v.rows) }}</td><td class="r">{{ kb(v.bytes) }}</td></tr>
      </tbody>
    </table>
  </div>

  <AiRunFailureDialog v-if="failRun" :run="failRun" :data="failData" :loading="failLoading" :error="failError" @close="failRun = null" />
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.addrow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.num { width: 64px; }
.aiform { display: grid; gap: 8px; margin-bottom: 10px; }
.aimanual { margin-bottom: 10px; }
.lbl { font-weight: 600; font-size: 13px; }
.tag-link { border: 0; cursor: pointer; text-decoration: underline; font-family: inherit; }
.tag-link:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
.err { color: var(--danger, #c0392b); max-width: 360px; word-break: break-word; }
.table .btn { padding: 3px 10px; }
code { font-size: 12px; }
</style>
