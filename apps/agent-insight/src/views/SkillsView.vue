<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { HourlyStats, RangeKey, SkillStats } from '../shared/stats'
import { errorMessage, unwrap } from '../result'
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
    name: r.skill ?? '(No SKILL)',
    ratio: r.share,
    value: reads.value ? `${fmtPercent(r.share)}　${fmtInt(r.messages)} reads` : `${fmtPercent(r.share)}　${fmtInt(r.messages)} msgs　${fmtCompact(r.tokens)} tokens`,
    muted: r.skill === null
  }))
)
const hourMetric = computed(() => pickHourMetric(hourly.value?.series ?? []))
const profile = computed(() => hourOfDayProfile(hourly.value?.heatmap ?? [], hourMetric.value))
/** 目前 Agent 對應的主要概念：SKILL（Claude、「全部」，以及有 SKILL 紀錄的 Codex、Gemini）、工具呼叫（沒有 SKILL 紀錄的 Codex）、只有次數與時段（Gemini、Copilot） */
const concept = computed(() => skills.value?.concept ?? 'skill')
const title = computed(() => (concept.value === 'tool' ? 'Tools & Hours' : concept.value === 'activity' ? 'Prompts & Hours' : 'Skills & Hours'))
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
      <div v-if="noData" class="banner info" data-testid="empty-hint">No usage in this period.</div>

      <div class="card block" v-if="concept === 'skill'">
        <h3>SKILL usage share</h3>
        <p class="muted small" v-if="reads" data-testid="reads-note">
          This agent's records have no SKILL field, so usage is estimated from SKILL.md reads (or tool calls that activate a SKILL). Shares are relative to all reads and exclude tokens.
          A "read" does not necessarily mean the SKILL was actually followed.
        </p>
        <p class="muted small" v-else>
          Based on the SKILL each Claude response is attributed to (shares are relative to all Claude responses and total 100%). "No SKILL" covers responses with no SKILL active.
          <template v-if="agentFilter === 'all'">Shares cover Claude only. SKILL reads for Codex, Gemini, and Antigravity are listed under "SKILL invocations" below; Copilot has no SKILL concept.</template>
        </p>
        <!-- 長條欄為預設寬度的一半，其餘留給數值欄，避免超出卡片 -->
        <ShareList :items="skillItems" empty="No data" columns="minmax(80px, 24%) calc((76% - 15em - 20px) / 2) minmax(0, 1fr)" />
      </div>

      <div class="card block" v-if="concept === 'activity'" data-testid="activity-note">
        <h3>Usage summary</h3>
        <p class="muted small">
          This agent's records only contain prompt counts and times, with no SKILL, tool, or token concept. See the time-of-day distribution below.
        </p>
      </div>

      <div class="card block" v-if="concept !== 'activity' && tools.length" data-testid="tool-table-card">
        <h3>{{ concept === 'tool' ? 'Tool calls' : 'Tool calls by agent' }}</h3>
        <table class="table" data-testid="tool-table">
          <thead><tr><th>Agent</th><th>Tool</th><th class="r">Calls</th><th class="r">AI responses using it</th></tr></thead>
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
        <h3>SKILL invocations</h3>
        <table class="table" data-testid="invocation-table">
          <thead><tr><th>SKILL</th><th class="r">Slash commands</th><th class="r">Skill tool / SKILL.md reads</th><th class="r">Total</th></tr></thead>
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
        <h3>Time-of-day distribution (local time, {{ hourMetric === 'activity' ? 'count' : 'tokens' }})</h3>
        <HourlyChart :bars="profile" :unit="hourMetric === 'activity' ? 'times' : undefined" />
      </div>

      <div class="card block">
        <div class="row-between">
          <h3>Weekly heatmap (day × hour, {{ hourly.timezone }})</h3>
          <select v-model="metric" data-testid="heat-metric">
            <option value="messages">AI responses</option>
            <option value="tokens">Token usage</option>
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
