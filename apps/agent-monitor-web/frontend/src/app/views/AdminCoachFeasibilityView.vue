<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { coachAdminApi } from '../admin-api'
import { errorMessage } from '../api'
import { fmtDateTime, fmtInt } from '../format'
import type { Detectability, FeasibilityOverview } from '../../shared/web'

const data = ref<FeasibilityOverview | null>(null)
const error = ref('')
const loaded = ref(false)

onMounted(async () => {
  try {
    data.value = await coachAdminApi.feasibility()
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
})

const SOURCE_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', copilot: 'Copilot' }
const LEVEL_LABEL: Record<string, string> = { A: 'A 規則', B: 'B 規則＋LLM', C: 'C LLM', off: '不偵測' }
const SYMBOL: Record<Detectability, string> = { yes: '✅', partial: '⚠️', no: '❌' }
const pct = (c: number | null) => (c === null ? '—' : `${Math.round(c * 100)}%`)
const CATEGORY_STATUS: Record<string, string> = {
  sufficient: '資料充足', insufficient: '資料不足', unavailable: '來源不支援', none: '沒有任務', observed: '本期有觀察到', not_observed: '本期未觀察到'
}
const sourceLabel = (s: string) => SOURCE_LABEL[s] ?? s
const threshold = computed(() => Math.round((data.value?.params.coverage_threshold ?? 0.5) * 100))
</script>

<template>
  <h2 class="page-title">資料可行性矩陣</h2>
  <p class="muted lead">
    各種行為能不能從現有紀錄推得，以及實際有多少 session 具備所需欄位。
    <strong>靜態判斷</strong>說明該來源「有沒有那種資料」；<strong>Coverage</strong>是最新一次批次中具備所需欄位的 session 比例。
    Coverage 低於 {{ threshold }}%、任務數不足，或來源根本沒有該類資料時，只會顯示「資料不足」，不會給分。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

  <template v-if="data">
    <div class="banner info" data-testid="run-info">
      <template v-if="data.run">
        資料來自批次 #{{ data.run.id }}（規則 v{{ data.run.ruleVersion }}，{{ fmtDateTime(data.run.startedAt) }}）；
        任務數：
        <span v-for="s in data.sources" :key="s" class="src">{{ sourceLabel(s) }} {{ fmtInt(data.tasksBySource[s] ?? 0) }}</span>
      </template>
      <template v-else>尚未執行過分析批次，下表只有靜態判斷；請到「分析批次管理」執行一次。</template>
    </div>

    <div class="card block">
      <table class="table matrix" data-testid="matrix">
        <thead>
          <tr>
            <th>行為</th>
            <th>偵測層級</th>
            <th v-for="s in data.sources" :key="s">{{ sourceLabel(s) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="b in data.behaviors" :key="b.key" :data-testid="`row-${b.key}`">
            <td>
              {{ b.label }}
              <div v-if="b.note" class="muted small">{{ b.note }}</div>
            </td>
            <td><span class="tag">{{ LEVEL_LABEL[b.level] }}</span></td>
            <td v-for="s in data.sources" :key="s" :data-testid="`cell-${b.key}-${s}`">
              <span :title="data.legend[b.sources[s].static]">{{ SYMBOL[b.sources[s].static] }}</span>
              <span class="cov" :class="{ low: b.sources[s].coverage !== null && b.sources[s].coverage! * 100 < threshold }">{{ pct(b.sources[s].coverage) }}</span>
              <div v-if="b.sources[s].total" class="muted small">{{ fmtInt(b.sources[s].observable) }}／{{ fmtInt(b.sources[s].total) }}</div>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="muted small">
        ✅ 可偵測　⚠️ 部分　❌ 不可。偵測層級＝規則集 <code>detection_mode</code> 的初值：A 只用規則、B 規則篩候選後由 LLM 確認、C 以 LLM 判讀。
        「結果驗證」無法判定測試是否通過，信心上限 0.6。
      </p>
    </div>

    <div v-if="data.dataCategories?.length" class="card block" data-testid="data-categories">
      <h3>各 Agent 的資料類別採集狀況</h3>
      <p class="muted small">
        「<strong>完整度類</strong>」（用量、回應文字）每個 session 理應都有，比例偏低代表資料缺漏，會顯示「資料不足」。
        「<strong>能力類</strong>」（Tool Call、檔案路徑、Skill、測試事件）視使用情境才會出現，比例偏低<strong>不代表缺漏</strong>，
        只說明來源支不支援、本期有沒有觀察到，<strong>不會用來扣分</strong>。資料沒有記錄，不代表使用者沒有做。
      </p>
      <table class="table matrix" data-testid="category-matrix">
        <thead>
          <tr>
            <th>資料類別</th>
            <th v-for="s in data.sources" :key="s">{{ sourceLabel(s) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in data.dataCategories" :key="c.key" :data-testid="`cat-row-${c.key}`">
            <td>
              {{ c.label }}
              <span class="tag">{{ c.kind === 'completeness' ? '完整度' : '能力' }}</span>
              <div v-if="c.note" class="muted small">{{ c.note }}</div>
            </td>
            <td v-for="s in data.sources" :key="s" :data-testid="`cat-cell-${c.key}-${s}`">
              <span :title="data.legend[c.sources[s].staticDetectability ?? 'no']">{{ SYMBOL[c.sources[s].staticDetectability ?? 'no'] }}</span>
              <span class="cov" :class="{ low: c.kind === 'completeness' && c.sources[s].status === 'insufficient' }">{{ CATEGORY_STATUS[c.sources[s].status] }}</span>
              <div v-if="c.sources[s].totalSessions" class="muted small">{{ fmtInt(c.sources[s].observableSessions) }}／{{ fmtInt(c.sources[s].totalSessions) }}（{{ pct(c.sources[s].coverage) }}）</div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
  <div v-else-if="loaded && !error" class="muted">沒有資料。</div>
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; overflow-x: auto; }
.src { margin-right: 10px; }
.matrix td, .matrix th { vertical-align: top; }
.cov { margin-left: 6px; font-variant-numeric: tabular-nums; }
.cov.low { color: var(--danger, #c0392b); }
code { font-size: 12px; }
</style>
