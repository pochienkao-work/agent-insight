<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { coachAdminApi } from '../admin-api'
import { errorMessage } from '../api'
import { fmtDateTime, fmtInt } from '../format'
import type { CoachEvidenceSummary, CoachLLM, CoachLLMCall, CoachRuleSetDetail, CoachRuleSetSummary, DetectionMode } from '../../shared/web'

const sets = ref<CoachRuleSetSummary[]>([])
const detail = ref<CoachRuleSetDetail | null>(null)
const llm = ref<CoachLLM | null>(null)
const calls = ref<CoachLLMCall[]>([])
const summary = ref<CoachEvidenceSummary | null>(null)
const error = ref('')
const actionError = ref('')
const notice = ref('')
const busy = ref(false)
const loaded = ref(false)

// 新版本草稿
const draftName = ref('')
const draftModes = ref<Record<string, DetectionMode>>({})
const draftMinTasks = ref<number | null>(null)
const draftThreshold = ref<number | null>(null)

// LLM 表單（編輯副本）
const form = ref<CoachLLM | null>(null)

const MODE_LABEL: Record<DetectionMode, string> = { rule: 'A 規則', rule_then_llm: 'B 規則＋LLM 確認', llm: 'C LLM 判讀', off: '不偵測' }
const PURPOSE_LABEL: Record<string, string> = {
  task_category: '任務分類', behavior_confirm: '行為確認（B 層）', behavior_judge: '行為判讀（C 層）', recommendation: '改善建議文字', skill_draft: 'Skill 草稿', collab_analysis: '協作總覽 AI 分析'
}
const DETECTOR_LABEL: Record<string, string> = { rule: '規則', 'rule+llm': '規則＋LLM', llm: 'LLM' }

const active = computed(() => sets.value.find((s) => s.isActive) ?? null)
const draftChanged = computed(() => Object.keys(draftModes.value).length > 0 || draftMinTasks.value !== null || draftThreshold.value !== null)

async function loadDetail(id: number) {
  detail.value = await coachAdminApi.ruleSet(id)
  draftModes.value = {}
  draftMinTasks.value = null
  draftThreshold.value = null
}

async function load() {
  try {
    const [s, l, c, e] = await Promise.all([coachAdminApi.ruleSets(), coachAdminApi.llm(), coachAdminApi.llmCalls(30), coachAdminApi.evidenceSummary()])
    sets.value = s
    llm.value = l
    form.value = JSON.parse(JSON.stringify(l)) as CoachLLM
    calls.value = c
    summary.value = e
    const target = detail.value && s.some((x) => x.id === detail.value!.id) ? detail.value.id : (s.find((x) => x.isActive) ?? s[0])?.id
    if (target !== undefined) await loadDetail(target)
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
}
onMounted(load)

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

function setMode(key: string, current: DetectionMode, mode: DetectionMode) {
  const next = { ...draftModes.value }
  if (mode === current) delete next[key]
  else next[key] = mode
  draftModes.value = next
}

function createVersion() {
  const d = detail.value
  if (!d) return
  const params: Record<string, number> = {}
  if (draftMinTasks.value !== null) params.min_tasks = Number(draftMinTasks.value)
  if (draftThreshold.value !== null) params.coverage_threshold = Number(draftThreshold.value)
  return run(
    () => coachAdminApi.createRuleSet({ baseId: d.id, name: draftName.value.trim(), modes: draftModes.value, params }),
    '已建立新版本（尚未啟用；啟用後的下一次批次才會使用）'
  ).then(() => {
    draftName.value = ''
  })
}
const activate = (s: CoachRuleSetSummary) => run(() => coachAdminApi.activateRuleSet(s.id), `已啟用 v${s.version}`)

function saveLLM() {
  const f = form.value
  if (!f) return
  return run(() => coachAdminApi.saveLLM({ enabled: f.enabled, allowCloud: f.allowCloud, purposes: f.purposes, tiers: f.tiers }), '已儲存 LLM 設定')
}
const isSensitive = (p: string) => !!llm.value?.sensitivePurposes.includes(p)
const tierNames = ['local', 'cloud'] as const
const TIER_LABEL = { local: '本機／內網', cloud: '雲端' }
</script>

<template>
  <h2 class="page-title">規則與 LLM 管理</h2>
  <p class="muted lead">
    每個行為有一個偵測模式：<strong>A</strong> 欄位即事實只用規則；<strong>B</strong> 規則先篩出候選、再由 LLM 確認；<strong>C</strong> 以 LLM 判讀（規則只是 LLM 不可用時的粗略後備）。
    規則集一旦被批次使用就<strong>不可修改</strong>，要調整請新增版本再啟用。LLM 預設全部停用；雲端另需明確允許，含對話片段的用途永遠不會送往雲端。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>
  <div v-if="actionError" class="msg error" role="alert" data-testid="action-error">{{ actionError }}</div>

  <!-- 規則集 -->
  <div class="card block">
    <h3>規則集版本</h3>
    <table v-if="sets.length" class="table" data-testid="ruleset-table">
      <thead><tr><th>版本</th><th>名稱</th><th>參數</th><th>建立</th><th>狀態</th><th class="r">操作</th></tr></thead>
      <tbody>
        <tr v-for="s in sets" :key="s.id" :class="{ sel: detail?.id === s.id }" :data-testid="`ruleset-row-${s.version}`">
          <td>v{{ s.version }}</td>
          <td>{{ s.name }}</td>
          <td class="small">門檻 {{ Math.round((s.params.coverage_threshold ?? 0.5) * 100) }}%／最少 {{ s.params.min_tasks ?? 5 }} 任務</td>
          <td class="small">{{ s.createdBy }}，{{ fmtDateTime(s.createdAt) }}</td>
          <td><span class="tag" :class="{ warn: !s.isActive }">{{ s.isActive ? '啟用中' : '未啟用' }}</span></td>
          <td class="r">
            <button class="btn" data-testid="ruleset-view" @click="loadDetail(s.id)">檢視</button>
            <button v-if="!s.isActive" class="btn" :disabled="busy" data-testid="ruleset-activate" @click="activate(s)">啟用</button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-if="detail" class="card block">
    <h3>v{{ detail.version }} 的行為與偵測模式<span v-if="detail.usedByRuns" class="muted small">（已被 {{ detail.usedByRuns }} 次批次使用，唯讀）</span></h3>
    <div v-if="!detail.hasBehaviorRules" class="muted" data-testid="no-rules">這個版本只有參數，沒有行為規則。</div>
    <table v-else class="table" data-testid="behavior-table">
      <thead><tr><th>行為</th><th>規則數</th><th>偵測模式</th><th>說明</th></tr></thead>
      <tbody>
        <tr v-for="b in detail.behaviors" :key="b.key" :data-testid="`behavior-${b.key}`">
          <td>{{ b.label }}<div class="muted small"><code>{{ b.key }}</code></div></td>
          <td>{{ b.rules.length }}</td>
          <td>
            <select
              :value="draftModes[b.key] ?? b.detectionMode"
              :aria-label="`${b.label} 的偵測模式`"
              data-testid="mode-select"
              @change="setMode(b.key, b.detectionMode, ($event.target as HTMLSelectElement).value as DetectionMode)"
            >
              <option v-for="(label, m) in MODE_LABEL" :key="m" :value="m">{{ label }}</option>
            </select>
            <span v-if="draftModes[b.key]" class="tag warn">已修改</span>
          </td>
          <td class="muted small">{{ b.definition }}</td>
        </tr>
      </tbody>
    </table>

    <form class="addrow" data-testid="version-form" @submit.prevent="createVersion">
      <input v-model="draftName" placeholder="新版本名稱（選填）" aria-label="新版本名稱" data-testid="version-name" />
      <label>最少任務數 <input v-model.number="draftMinTasks" type="number" min="1" class="num" :placeholder="String(detail.params.min_tasks ?? 5)" data-testid="version-mintasks" /></label>
      <label>Coverage 門檻 <input v-model.number="draftThreshold" type="number" min="0" max="1" step="0.05" class="num" :placeholder="String(detail.params.coverage_threshold ?? 0.5)" data-testid="version-threshold" /></label>
      <button type="submit" class="btn primary" :disabled="busy || !draftChanged" data-testid="version-create">以此版本為底新增版本</button>
      <span class="muted small">不會修改現有版本；新版本需另行啟用。</span>
    </form>
  </div>

  <!-- LLM -->
  <div v-if="form && llm" class="card block">
    <h3>LLM 設定</h3>
    <div v-if="!llm.enabled" class="banner info" data-testid="llm-off">LLM 目前<strong>停用</strong>：B／C 層會退回規則並計入 coverage 缺口，不會呼叫任何模型。</div>
    <form class="llm-form" data-testid="llm-form" @submit.prevent="saveLLM">
      <label class="row"><input v-model="form.enabled" type="checkbox" data-testid="llm-enabled" /> 啟用 LLM</label>
      <label class="row"><input v-model="form.allowCloud" type="checkbox" data-testid="llm-allow-cloud" /> 允許使用雲端（輸入僅限不含對話片段的摘要）</label>

      <table class="table" data-testid="purpose-table">
        <thead><tr><th>用途</th><th>去向</th><th>目前可用</th></tr></thead>
        <tbody>
          <tr v-for="(label, p) in PURPOSE_LABEL" :key="p" :data-testid="`purpose-${p}`">
            <td>{{ label }}<span v-if="isSensitive(p)" class="muted small">（含對話片段）</span></td>
            <td>
              <select v-model="form.purposes[p]" :disabled="isSensitive(p)" :aria-label="`${label} 的去向`" data-testid="purpose-tier">
                <option value="local">本機／內網</option>
                <option value="cloud" :disabled="isSensitive(p)">雲端</option>
              </select>
            </td>
            <td><span class="tag" :class="{ warn: !llm.availability[p] }">{{ llm.availability[p] ? '可用' : '不可用' }}</span></td>
          </tr>
        </tbody>
      </table>

      <div class="tiers">
        <fieldset v-for="t in tierNames" :key="t">
          <legend>{{ TIER_LABEL[t] }}</legend>
          <label>Base URL <input v-model="form.tiers[t].base_url" placeholder="http://localhost:11434/v1" :data-testid="`${t}-url`" /></label>
          <label>模型 <input v-model="form.tiers[t].model" placeholder="模型名稱" :data-testid="`${t}-model`" /></label>
          <label>金鑰環境變數名稱 <input v-model="form.tiers[t].api_key_env" placeholder="例如 COACH_LLM_KEY（不要貼金鑰）" :data-testid="`${t}-key-env`" /></label>
          <label>逾時（秒） <input v-model.number="form.tiers[t].timeout_s" type="number" min="1" max="600" class="num" /></label>
          <label>輸出上限 tokens <input v-model.number="form.tiers[t].max_tokens" type="number" min="16" max="8000" class="num" /></label>
        </fieldset>
      </div>
      <button type="submit" class="btn primary" :disabled="busy" data-testid="llm-save">儲存</button>
    </form>
    <p class="muted small" data-testid="llm-stats">
      近 24 小時：呼叫 {{ fmtInt(llm.last24h.calls) }} 次、失敗 {{ fmtInt(llm.last24h.errors) }}、輸出不合格 {{ fmtInt(llm.last24h.invalid) }}；
      tokens 輸入 {{ fmtInt(llm.last24h.tokensIn) }}／輸出 {{ fmtInt(llm.last24h.tokensOut) }}；快取結果 {{ fmtInt(llm.cachedResults) }} 筆。
      金鑰只從伺服器環境變數讀取，不會存入資料庫。
    </p>
  </div>

  <div class="card block">
    <h3>LLM 呼叫稽核（最近 30 筆）</h3>
    <p class="muted small">只記錄用途、模型、狀態、用量與耗時；不記錄輸入或輸出內容。</p>
    <table v-if="calls.length" class="table" data-testid="calls-table">
      <thead><tr><th>時間</th><th>用途</th><th>去向</th><th>模型</th><th>提示版本</th><th>狀態</th><th class="r">tokens</th><th class="r">耗時</th></tr></thead>
      <tbody>
        <tr v-for="c in calls" :key="c.id">
          <td>{{ fmtDateTime(c.at) }}</td><td>{{ PURPOSE_LABEL[c.purpose] ?? c.purpose }}</td><td>{{ c.tier === 'cloud' ? '雲端' : '本機／內網' }}</td>
          <td>{{ c.model }}</td><td class="small">{{ c.promptVersion }}</td>
          <td><span class="tag" :class="{ warn: c.status !== 'ok' }">{{ c.status }}</span><div v-if="c.error" class="small err">{{ c.error }}</div></td>
          <td class="r">{{ c.tokensIn ?? '—' }}／{{ c.tokensOut ?? '—' }}</td><td class="r">{{ c.latencyMs ?? '—' }} ms</td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="loaded" class="muted" data-testid="calls-empty">尚無 LLM 呼叫。</div>
  </div>

  <!-- 證據彙總 -->
  <div class="card block">
    <h3>最新批次的證據彙總</h3>
    <template v-if="summary?.run">
      <p class="muted small">批次 #{{ summary.run.id }}（規則 v{{ summary.run.ruleVersion }}）；彙總不含個人資料。</p>
      <table class="table" data-testid="evidence-table">
        <thead><tr><th>行為</th><th>偵測方式</th><th class="r">證據數</th><th class="r">平均信心</th></tr></thead>
        <tbody>
          <tr v-for="b in summary.behaviors" :key="b.behavior + b.detector">
            <td><code>{{ b.behavior }}</code></td><td>{{ DETECTOR_LABEL[b.detector] ?? b.detector }}</td><td class="r">{{ fmtInt(b.count) }}</td><td class="r">{{ b.avgConfidence.toFixed(2) }}</td>
          </tr>
        </tbody>
      </table>
      <h4>任務分類</h4>
      <div class="cats" data-testid="category-list"><span v-for="c in summary.categories" :key="c.category" class="chip">{{ c.category }} {{ fmtInt(c.count) }}</span></div>
    </template>
    <div v-else-if="loaded" class="muted" data-testid="evidence-empty">尚未有成功的分析批次。</div>
  </div>
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.addrow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 12px; }
.num { width: 76px; }
.table .btn { margin-left: 6px; padding: 3px 10px; }
.table tr.sel td { background: var(--accent-soft); }
.llm-form { display: flex; flex-direction: column; gap: 10px; }
.row { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.tiers { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; }
fieldset { border: 1px solid var(--border, #ddd); border-radius: 6px; padding: 8px 12px; display: flex; flex-direction: column; gap: 6px; }
fieldset label { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.err { color: var(--danger, #c0392b); max-width: 280px; word-break: break-word; }
.cats { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { display: inline-block; padding: 0 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-text); font-size: 12px; }
code { font-size: 12px; }
</style>
