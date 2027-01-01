<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Overview } from '../shared/stats'
import { errorMessage, unwrap } from '../result'
import { agentArgs, agentFilter } from '../agent-filter'
import { fillHours, localDayKey, pickHourMetric, sourceColor } from '../charts'
import HourlyChart from '../components/HourlyChart.vue'
import ShareList, { type ShareItem } from '../components/ShareList.vue'
import SourceSplit from '../components/SourceSplit.vue'
import SourceTag from '../components/SourceTag.vue'
import StackBar from '../components/StackBar.vue'
import StatCard from '../components/StatCard.vue'
import { useReloadOnDbReady } from '../composables'
import { fmtCompact, fmtCost, fmtDateTime, fmtEstimatedCost, fmtInt, fmtPercent, fmtUsd, projectName, sourceLabel } from '../format'

// 「Est. cost today」卡片暫時不顯示；改回 true 即恢復
const showTodayCost = false
const data = ref<Overview | null>(null)
const error = ref('')
const loading = ref(false)
const now = ref(new Date())
let timer: ReturnType<typeof setInterval> | undefined

async function load() {
  loading.value = true
  try {
    data.value = unwrap(await window.api.getOverview(...agentArgs()))
    now.value = new Date()
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}

useReloadOnDbReady(() => load())
watch(agentFilter, () => void load())

onMounted(() => {
  void load()
  timer = setInterval(load, 60_000)
})
onUnmounted(() => clearInterval(timer))

const empty = computed(
  () => (data.value?.tokens.messages ?? 0) === 0 && (data.value?.bySource ?? []).every((s) => s.prompts === 0 && s.sessions === 0)
)

const projectItems = computed<ShareItem[]>(() => {
  const list = data.value?.topProjects ?? []
  const top = list[0]?.total || 1
  return list.map((p) => ({
    key: String(p.projectId),
    name: agentFilter.value === 'all' && p.source ? `${sourceLabel(p.source)} · ${projectName(p)}` : projectName(p),
    title: p.displayPath ?? p.folderKey,
    ratio: p.total / top,
    color: sourceColor(p.source),
    value: p.total > 0 ? fmtCompact(p.total) : `${p.sessions} sessions`
  }))
})

const skillItems = computed<ShareItem[]>(() =>
  (data.value?.skills.rows ?? []).map((r) => ({
    key: r.skill ?? '(none)',
    name: r.skill ?? '(No SKILL)',
    ratio: r.share,
    value: `${fmtPercent(r.share)}　${fmtInt(r.messages)} ${data.value?.skills.basis === 'reads' ? 'reads' : 'messages'}`,
    muted: r.skill === null
  }))
)

const toolItems = computed<ShareItem[]>(() => {
  const list = data.value?.skills.tools ?? []
  const top = list[0]?.calls || 1
  return list.slice(0, 10).map((t) => ({ key: `${t.source}:${t.name}`, name: t.name, ratio: t.calls / top, value: `${fmtInt(t.calls)} calls` }))
})
const concept = computed(() => data.value?.skills.concept ?? 'skill')
const sources = computed(() => data.value?.bySource ?? [])
/** 目前篩選下，所有來源都沒有 token 紀錄（例如只看 Gemini） */
const noTokens = computed(() => sources.value.length > 0 && sources.value.every((s) => !s.hasTokens))
const noTokenNote = computed(() => {
  const names = (data.value?.noTokenSources ?? []).map(sourceLabel)
  return names.length ? `No token data for ${names.join(', ')}; their cost is not included` : undefined
})
const costWarn = computed(() => {
  const parts: string[] = []
  const t = data.value?.tokens
  if (t && t.unpricedMessages > 0) parts.push(`${t.unpricedMessages} responses use a model with no price set and are not counted`)
  if (noTokenNote.value) parts.push(noTokenNote.value)
  return parts.length ? parts.join('; ') : undefined
})
const topProjectSub = computed(() => {
  const p = data.value?.topProjects[0]
  if (!p) return 'No data'
  return p.total > 0 ? fmtCompact(p.total) + ' tokens' : `${p.sessions} sessions (no token data)`
})
const metric = computed(() => pickHourMetric(data.value?.hourly ?? []))
const bars = computed(() => fillHours(data.value?.hourly ?? [], localDayKey(now.value), now.value, metric.value))
</script>

<template>
  <section>
    <div class="head">
      <h2 class="page-title">Today</h2>
      <div class="muted small">
        {{ data ? `Updated ${fmtDateTime(data.generatedAt)}` : '' }}
        <button class="btn" :disabled="loading" data-testid="refresh" @click="load">Refresh</button>
      </div>
    </div>

    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <template v-if="data">
      <div v-if="empty" class="banner info" data-testid="empty-hint">
        No usage yet today (since 00:00 local time). The app reads new conversations periodically. Right after installation, existing local records
        are imported in the background, which may take a while.
      </div>

      <div class="grid4">
        <StatCard
          label="Tokens today"
          :value="noTokens ? '—' : fmtCompact(data.tokens.total)"
          :sub="noTokens ? 'This agent has no token data; only counts and times are tracked' : `${fmtInt(data.tokens.total)} tokens`"
        />
        <StatCard
          v-if="showTodayCost"
          label="Est. cost today"
          :value="noTokens || data.tokens.costAvailable === false ? '—' : fmtUsd(data.tokens.costUsd)"
          :sub="(data.tokens.costIncomplete ? 'Estimated from model prices (incomplete)' : 'Estimated from model prices') + fmtEstimatedCost(data.tokens)"
          :warn="costWarn"
        />
        <StatCard label="AI responses today" :value="fmtInt(data.tokens.messages)" sub="responses" />
        <StatCard
          label="Top project"
          :value="data.topProjects[0] ? projectName(data.topProjects[0]) : '—'"
          :sub="topProjectSub"
        />
      </div>

      <div class="card block" v-if="agentFilter === 'all' && sources.length > 0" data-testid="split-card">
        <h3>Usage by agent</h3>
        <SourceSplit :items="sources" />
      </div>

      <div class="card block" v-if="!noTokens">
        <h3>Token breakdown</h3>
        <StackBar :counts="data.tokens" />
      </div>

      <div class="grid2">
        <div class="card block">
          <h3>Top projects (top 5)</h3>
          <ShareList :items="projectItems" empty="No data today" columns="minmax(0, 4fr) minmax(0, 1fr) minmax(0, 1fr)" />
        </div>
        <div class="card block" v-if="concept === 'skill'" data-testid="skill-card">
          <h3>SKILL share</h3>
          <div class="muted small tip" v-if="data?.skills.basis === 'reads'">Estimated from SKILL.md read counts (no tokens)</div>
          <div class="muted small tip" v-else>Based on the SKILL each Claude response is attributed to{{ agentFilter === 'all' ? ' (share covers Claude only)' : '' }}</div>
          <ShareList :items="skillItems" empty="No data today" />
        </div>
        <div class="card block" v-else-if="concept === 'tool'" data-testid="tool-card">
          <h3>Tool calls (top 10)</h3>
          <div class="muted small tip">This agent has no SKILL records; showing tool call counts</div>
          <ShareList :items="toolItems" empty="No data today" />
        </div>
        <div class="card block" v-else data-testid="activity-card">
          <h3>Usage summary</h3>
          <div class="muted small tip">
            This agent's records only contain counts and times, with no SKILL, tool, or token concept. See hourly usage below.
          </div>
          <div v-for="s in sources" :key="s.source">
            <SourceTag :source="s.source" />　{{ fmtInt(s.prompts) }} prompts · {{ fmtInt(s.sessions) }} sessions
          </div>
        </div>
      </div>

      <div class="card block">
        <h3>Hourly usage (local time, {{ metric === 'activity' ? 'count' : 'tokens' }})</h3>
        <HourlyChart :bars="bars" :unit="metric === 'activity' ? 'times' : undefined" />
      </div>

      <div class="card block">
        <h3>Recent sessions and output</h3>
        <table class="table" v-if="data.recentSessions.length" data-testid="recent-sessions">
          <thead><tr><th>Session</th><th>Agent</th><th>Project</th><th>Last activity</th><th class="r">File changes</th></tr></thead>
          <tbody>
            <tr v-for="s in data.recentSessions" :key="s.sessionId">
              <td>
                <router-link :to="{ path: '/conversations', query: { session: s.sessionId } }">{{ s.title ?? '(Untitled)' }}</router-link>
              </td>
              <td><SourceTag v-if="s.source" :source="s.source" /></td>
              <td :title="s.displayPath ?? s.folderKey">{{ projectName(s) }}</td>
              <td>{{ fmtDateTime(s.lastTs) }}</td>
              <td class="r">{{ s.changedFiles }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="muted">No sessions yet</div>
        <div class="muted small tip">"File changes" are inferred from tool calls such as Edit and Write; files produced by Bash commands are not included.</div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: baseline; }
.small { font-size: 13px; }
.grid4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin-bottom: 12px; }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 12px; }
.block { margin-bottom: 12px; }
.tip { margin: 6px 0; }
</style>
