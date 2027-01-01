<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { HourlyStats, RangeKey, SkillStats } from '../../shared/stats'
import { errorMessage, unwrap } from '../api'
import { agentArgs, agentFilter } from '../agent-filter'
import { hourOfDayProfile, pickHourMetric } from '../charts'
import Heatmap from '../components/Heatmap.vue'
import HourlyChart from '../components/HourlyChart.vue'
import RangeTabs from '../components/RangeTabs.vue'
import ShareList, { type ShareItem } from '../components/ShareList.vue'
import SourceTag from '../components/SourceTag.vue'
import { useReloadOnDbReady } from '../composables'
import { fmtCompact, fmtInt, fmtPercent } from '../format'

const range = ref<RangeKey>('7d')
const skills = ref<SkillStats | null>(null)
const hourly = ref<HourlyStats | null>(null)
const metric = ref<'messages' | 'tokens'>('messages')
const error = ref('')

async function load() {
  try {
    const [s, h] = await Promise.all([
      window.api.getSkillStats(range.value, ...agentArgs()),
      window.api.getHourlyStats(range.value, ...agentArgs())
    ])
    skills.value = unwrap(s)
    hourly.value = unwrap(h)
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  }
}
useReloadOnDbReady(load)
onMounted(load)
watch([range, agentFilter], load)

/** Codex、Gemini 沒有逐則回應的 SKILL 歸屬，以 SKILL.md 被讀取／啟用的次數推估（沒有 token） */
const reads = computed(() => skills.value?.basis === 'reads')
const skillItems = computed<ShareItem[]>(() =>
  (skills.value?.rows ?? []).map((r) => ({
    key: r.skill ?? '(none)',
    name: r.skill ?? '（未使用 SKILL）',
    ratio: r.share,
    value: reads.value ? `${fmtPercent(r.share)}　${fmtInt(r.messages)} 次` : `${fmtPercent(r.share)}　${fmtInt(r.messages)} 則　${fmtCompact(r.tokens)} token`,
    muted: r.skill === null
  }))
)
const hourMetric = computed(() => pickHourMetric(hourly.value?.series ?? []))
const profile = computed(() => hourOfDayProfile(hourly.value?.heatmap ?? [], hourMetric.value))
/** 目前 Agent 對應的主要概念：SKILL（Claude、「全部」，以及有 SKILL 紀錄的 Codex、Gemini）、工具呼叫（沒有 SKILL 紀錄的 Codex）、只有次數與時段（Gemini、Copilot） */
const concept = computed(() => skills.value?.concept ?? 'skill')
const title = computed(() => (concept.value === 'tool' ? '工具與時段' : concept.value === 'activity' ? '提問與時段' : 'SKILL 與時段'))
const tools = computed(() => skills.value?.tools ?? [])
const noData = computed(() => (concept.value === 'skill' ? (skills.value?.totalMessages ?? 0) === 0 : concept.value === 'tool' ? tools.value.length === 0 : !(hourly.value?.series.length)))
</script>

<template>
  <section>
    <div class="head">
      <h2 class="page-title" data-testid="page-title">{{ title }}</h2>
      <RangeTabs v-model="range" />
    </div>
    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <template v-if="skills && hourly">
      <div v-if="noData" class="banner info" data-testid="empty-hint">這段期間沒有使用紀錄。</div>

      <div class="card block" v-if="concept === 'skill'">
        <h3>SKILL 使用比重</h3>
        <p class="muted small" v-if="reads" data-testid="reads-note">
          這個 Agent 的紀錄沒有 SKILL 欄位，改以讀取 SKILL.md（或啟用 SKILL 的工具呼叫）的次數推估；占比以全部讀取次數為分母，不含 token，
          且「讀取」不一定代表實際依該 SKILL 執行。
        </p>
        <p class="muted small" v-else>
          依 Claude 的 AI 回應被歸屬到的 SKILL 計算（占比以 Claude 的全部 AI 回應為分母，總和為 100%）；「未使用 SKILL」是沒有啟用任何 SKILL 時的回應。
          <template v-if="agentFilter === 'all'">占比只含 Claude；Codex、Gemini、Antigravity 的 SKILL 讀取次數列於下方「SKILL 被呼叫次數」，Copilot 沒有 SKILL 概念。</template>
        </p>
        <ShareList :items="skillItems" empty="尚無資料" />
      </div>

      <div class="card block" v-if="concept === 'activity'" data-testid="activity-note">
        <h3>使用概況</h3>
        <p class="muted small">
          這個 Agent 的紀錄只有提問次數與時間，沒有 SKILL、工具或 token 的概念；請見下方的時段分布。
        </p>
      </div>

      <div class="card block" v-if="concept !== 'activity' && tools.length" data-testid="tool-table-card">
        <h3>{{ concept === 'tool' ? '工具呼叫' : '各 Agent 的工具呼叫' }}</h3>
        <table class="table" data-testid="tool-table">
          <thead><tr><th>Agent</th><th>工具</th><th class="r">呼叫次數</th><th class="r">使用的 AI 回應數</th></tr></thead>
          <tbody>
            <tr v-for="t in tools.slice(0, 30)" :key="t.source + t.name">
              <td><SourceTag :source="t.source" /></td>
              <td>{{ t.name }}</td>
              <td class="r">{{ t.calls }}</td>
              <td class="r">{{ t.messages }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="card block" v-if="concept === 'skill' && skills.invocations.length">
        <h3>SKILL 被呼叫次數</h3>
        <table class="table" data-testid="invocation-table">
          <thead><tr><th>SKILL</th><th class="r">斜線指令</th><th class="r">Skill 工具／讀取 SKILL.md</th><th class="r">合計</th></tr></thead>
          <tbody>
            <tr v-for="i in skills.invocations" :key="i.skill">
              <td>{{ i.skill }}</td>
              <td class="r">{{ i.slashCommands }}</td>
              <td class="r">{{ i.toolCalls }}</td>
              <td class="r">{{ i.slashCommands + i.toolCalls }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="card block">
        <h3>一天中的時段分布（本機時間，{{ hourMetric === 'activity' ? '次數' : 'token' }}）</h3>
        <HourlyChart :bars="profile" :unit="hourMetric === 'activity' ? '次' : undefined" />
      </div>

      <div class="card block">
        <div class="row-between">
          <h3>每週時段熱度（星期 × 小時，{{ hourly.timezone }}）</h3>
          <select v-model="metric" data-testid="heat-metric">
            <option value="messages">AI 回應數</option>
            <option value="tokens">token 用量</option>
          </select>
        </div>
        <Heatmap :cells="hourly.heatmap" :metric="metric" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.head .page-title { margin: 0; }
.block { margin-bottom: 12px; }
.row-between { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.small { font-size: 13px; margin: 0 0 8px; }
</style>
