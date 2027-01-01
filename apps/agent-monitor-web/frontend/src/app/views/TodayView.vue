<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { Overview } from '../../shared/stats'
import { errorMessage } from '../api'
import { dataApi } from '../data'
import { scopeKey } from '../scope-filter'
import { isAdmin } from '../session'
import { agentArgs, agentFilter } from '../agent-filter'
import { fillHours, localDayKey, pickHourMetric } from '../charts'
import HourlyChart from '../components/HourlyChart.vue'
import ShareList, { type ShareItem } from '../components/ShareList.vue'
import SourceSplit from '../components/SourceSplit.vue'
import SourceTag from '../components/SourceTag.vue'
import StackBar from '../components/StackBar.vue'
import StatCard from '../components/StatCard.vue'
import { fmtCompact, fmtCost, fmtDateTime, fmtEstimatedCost, fmtInt, fmtPercent, fmtUsd, projectName, sourceLabel } from '../format'

const data = ref<Overview | null>(null)
const error = ref('')
const loading = ref(false)
const now = ref(new Date())
let timer: ReturnType<typeof setInterval> | undefined

async function load() {
  loading.value = true
  try {
    data.value = await dataApi.overview(...agentArgs())
    now.value = new Date()
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}

watch([agentFilter, scopeKey], () => void load())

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
    name: agentFilter.value === 'all' && p.source ? `${sourceLabel(p.source)}・${projectName(p)}` : projectName(p),
    title: p.displayPath ?? p.folderKey,
    ratio: p.total / top,
    value: p.total > 0 ? `${fmtCompact(p.total)}${p.costUsd > 0 ? '　' + fmtUsd(p.costUsd) : ''}` : `${p.sessions} 個 session`
  }))
})

const skillItems = computed<ShareItem[]>(() =>
  (data.value?.skills.rows ?? []).map((r) => ({
    key: r.skill ?? '(none)',
    name: r.skill ?? '（未使用 SKILL）',
    ratio: r.share,
    value: `${fmtPercent(r.share)}　${fmtInt(r.messages)} ${data.value?.skills.basis === 'reads' ? '次' : '則'}`,
    muted: r.skill === null
  }))
)

const toolItems = computed<ShareItem[]>(() => {
  const list = data.value?.skills.tools ?? []
  const top = list[0]?.calls || 1
  return list.slice(0, 10).map((t) => ({ key: `${t.source}:${t.name}`, name: t.name, ratio: t.calls / top, value: `${fmtInt(t.calls)} 次` }))
})
const concept = computed(() => data.value?.skills.concept ?? 'skill')
const sources = computed(() => data.value?.bySource ?? [])
/** 目前篩選下，所有來源都沒有 token 紀錄（例如只看 Gemini） */
const noTokens = computed(() => sources.value.length > 0 && sources.value.every((s) => !s.hasTokens))
const noTokenNote = computed(() => {
  const names = (data.value?.noTokenSources ?? []).map(sourceLabel)
  return names.length ? `${names.join('、')} 沒有 token 資料，費用不含此部分` : undefined
})
const costWarn = computed(() => {
  const parts: string[] = []
  const t = data.value?.tokens
  if (t && t.unpricedMessages > 0) parts.push(`${t.unpricedMessages} 則回應的模型尚未設定單價，未計入`)
  if (noTokenNote.value) parts.push(noTokenNote.value)
  return parts.length ? parts.join('；') : undefined
})
const topProjectSub = computed(() => {
  const p = data.value?.topProjects[0]
  if (!p) return '尚無資料'
  return p.total > 0 ? fmtCompact(p.total) + ' token' : `${p.sessions} 個 session（無 token 資料）`
})
const metric = computed(() => pickHourMetric(data.value?.hourly ?? []))
const bars = computed(() => fillHours(data.value?.hourly ?? [], localDayKey(now.value), now.value, metric.value))
</script>

<template>
  <section>
    <div class="head">
      <h2 class="page-title">今日總覽</h2>
      <div class="muted small">
        {{ data ? `更新於 ${fmtDateTime(data.generatedAt)}` : '' }}
        <button class="btn" :disabled="loading" data-testid="refresh" @click="load">重新整理</button>
      </div>
    </div>

    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <template v-if="data">
      <div v-if="empty" class="banner info" data-testid="empty-hint">
        今日（依瀏覽器時區 0 點起）還沒有使用紀錄。資料由各電腦上的 AgentMonitor 定時回報，尚未回報前不會出現在這裡。
      </div>

      <div class="grid4">
        <StatCard
          label="今日 token 總量"
          :value="noTokens ? '—' : fmtCompact(data.tokens.total)"
          :sub="noTokens ? '這個 Agent 沒有 token 資料，只統計次數與時間' : `${fmtInt(data.tokens.total)} token`"
        />
        <StatCard
          label="今日估算費用"
          :value="noTokens || data.tokens.costAvailable === false ? '—' : fmtUsd(data.tokens.costUsd)"
          :sub="(data.tokens.costIncomplete ? '依各模型單價推算的估算值（不完整）' : '依各模型單價推算的估算值') + fmtEstimatedCost(data.tokens)"
          :warn="costWarn"
        />
        <StatCard label="今日 AI 回應" :value="fmtInt(data.tokens.messages)" sub="則" />
        <StatCard
          label="最燒的專案"
          :value="data.topProjects[0] ? projectName(data.topProjects[0]) : '—'"
          :sub="topProjectSub"
        />
      </div>

      <div class="card block" v-if="agentFilter === 'all' && sources.length > 0" data-testid="split-card">
        <h3>各 Agent 用量</h3>
        <SourceSplit :items="sources" />
      </div>

      <div class="card block" v-if="!noTokens">
        <h3>token 組成</h3>
        <StackBar :counts="data.tokens" />
      </div>

      <div class="grid2">
        <div class="card block">
          <h3>最燒的專案（前 5 名）</h3>
          <ShareList :items="projectItems" empty="今日尚無資料" wide-name />
        </div>
        <div class="card block" v-if="concept === 'skill'" data-testid="skill-card">
          <h3>SKILL 占比</h3>
          <div class="muted small tip" v-if="data?.skills.basis === 'reads'">依 SKILL.md 被讀取的次數推估（無 token）</div>
          <div class="muted small tip" v-else>依 Claude 的 AI 回應被歸屬到的 SKILL 計算{{ agentFilter === 'all' ? '（占比只含 Claude）' : '' }}</div>
          <ShareList :items="skillItems" empty="今日尚無資料" wide-name />
        </div>
        <div class="card block" v-else-if="concept === 'tool'" data-testid="tool-card">
          <h3>工具呼叫（前 10 名）</h3>
          <div class="muted small tip">這個 Agent 沒有 SKILL 紀錄，以工具呼叫次數呈現</div>
          <ShareList :items="toolItems" empty="今日尚無資料" />
        </div>
        <div class="card block" v-else data-testid="activity-card">
          <h3>使用概況</h3>
          <div class="muted small tip">
            這個 Agent 的紀錄只有次數與時間，沒有 SKILL、工具或 token 概念；請見下方每小時使用狀況。
          </div>
          <div v-for="s in sources" :key="s.source">
            <SourceTag :source="s.source" />　{{ fmtInt(s.prompts) }} 則提問・{{ fmtInt(s.sessions) }} 個 session
          </div>
        </div>
      </div>

      <div class="card block">
        <h3>每小時使用狀況（瀏覽器時區，{{ metric === 'activity' ? '次數' : 'token' }}）</h3>
        <HourlyChart :bars="bars" :unit="metric === 'activity' ? '次' : undefined" />
      </div>

      <div class="card block">
        <h3>最近的 session 與產出</h3>
        <table class="table" v-if="data.recentSessions.length" data-testid="recent-sessions">
          <thead><tr><th>session</th><th>Agent</th><th>專案</th><th v-if="isAdmin">電腦／帳號</th><th>最後活動</th><th class="r">檔案變更</th></tr></thead>
          <tbody>
            <tr v-for="s in data.recentSessions" :key="s.sessionId">
              <td>
                <router-link :to="{ path: '/conversations', query: { session: s.sessionId } }">{{ s.title ?? '（未命名）' }}</router-link>
              </td>
              <td><SourceTag v-if="s.source" :source="s.source" /></td>
              <td :title="s.displayPath ?? s.folderKey">{{ projectName(s) }}</td>
              <td v-if="isAdmin">{{ s.hostname }}／{{ s.osUser }}</td>
              <td>{{ fmtDateTime(s.lastTs) }}</td>
              <td class="r">{{ s.changedFiles }} 個</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="muted">尚無 session</div>
        <div class="muted small tip">「檔案變更」由 Edit、Write 等工具呼叫推算，不含 Bash 指令產生的檔案。</div>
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
