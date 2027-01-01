<script setup lang="ts">
// 全體統計（FR-06，僅管理者）：AgentMonitor 的各項數據做跨使用者彙總，並依使用者、電腦、Agent 拆分。
import { computed, onMounted, ref, watch } from 'vue'
import { adminApi } from '../admin-api'
import { errorMessage } from '../api'
import { agentArgs, agentFilter } from '../agent-filter'
import { hourOfDayProfile, pickHourMetric } from '../charts'
import Heatmap from '../components/Heatmap.vue'
import HourlyChart from '../components/HourlyChart.vue'
import RangeTabs from '../components/RangeTabs.vue'
import ShareList, { type ShareItem } from '../components/ShareList.vue'
import SourceSplit from '../components/SourceSplit.vue'
import StackBar from '../components/StackBar.vue'
import StatCard from '../components/StatCard.vue'
import { fmtCompact, fmtCost, fmtDateTime, fmtInt, fmtPercent, fmtUsd, projectName, sourceLabel } from '../format'
import { scopeKey } from '../scope-filter'
import type { RangeKey } from '../../shared/stats'
import type { AdminSummary } from '../../shared/web'

const range = ref<RangeKey>('7d')
const data = ref<AdminSummary | null>(null)
const error = ref('')
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    data.value = await adminApi.summary(range.value, ...agentArgs())
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}
onMounted(load)
watch([range, agentFilter, scopeKey], load)

const grand = computed(() => data.value?.tokens.total ?? 0)
const share = (n: number) => (grand.value > 0 ? n / grand.value : 0)
const activeUsers = computed(() => (data.value?.byUser ?? []).filter((u) => u.userId !== null && u.messages > 0).length)
const unassigned = computed(() => (data.value?.byUser ?? []).find((u) => u.userId === null))
const noTokens = computed(() => !!data.value && data.value.bySource.length > 0 && data.value.bySource.every((s) => !s.hasTokens))
const empty = computed(() => !!data.value && data.value.tokens.messages === 0 && data.value.byUser.length === 0)

const skillItems = computed<ShareItem[]>(() =>
  (data.value?.skills.rows ?? []).map((r) => ({
    key: r.skill ?? '(none)',
    name: r.skill ?? '（未使用 SKILL）',
    ratio: r.share,
    value: `${fmtPercent(r.share)}　${fmtInt(r.messages)} ${data.value?.skills.basis === 'reads' ? '次' : '則'}`,
    muted: r.skill === null
  }))
)
const projectItems = computed<ShareItem[]>(() => {
  const list = data.value?.topProjects ?? []
  const top = list[0]?.total || 1
  return list.map((p) => ({
    key: String(p.projectId),
    name: `${sourceLabel(p.source)}・${projectName(p)}`,
    title: `${p.hostname ?? ''}／${p.osUser ?? ''}　${p.displayPath ?? p.folderKey}`,
    ratio: p.total / top,
    value: p.total > 0 ? `${fmtCompact(p.total)}　${p.hostname ?? ''}／${p.osUser ?? ''}` : `${p.sessions} 個 session`
  }))
})
const hourMetric = computed(() => pickHourMetric(data.value?.hourly.series ?? []))
const profile = computed(() => hourOfDayProfile(data.value?.hourly.heatmap ?? [], hourMetric.value))
const costWarn = computed(() => {
  const t = data.value?.tokens
  const parts: string[] = []
  if (t && t.unpricedMessages > 0) parts.push(`${t.unpricedMessages} 則回應的模型尚未設定單價，未計入`)
  if (data.value?.noTokenSources.length) parts.push(`${data.value.noTokenSources.map(sourceLabel).join('、')} 沒有 token 資料，費用不含此部分`)
  return parts.length ? parts.join('；') : undefined
})
</script>

<template>
  <section>
    <div class="head">
      <h2 class="page-title">全體統計</h2>
      <div class="muted small">
        {{ data ? `範圍：${fmtDateTime(data.range.from)} 起（${data.timezone}）` : '' }}
        <button class="btn" :disabled="loading" data-testid="refresh" @click="load">重新整理</button>
      </div>
    </div>
    <div class="range"><RangeTabs v-model="range" /></div>

    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <template v-if="data">
      <div v-if="empty" class="banner info" data-testid="empty-hint">這段期間（與目前的篩選條件下）沒有任何使用紀錄。</div>

      <div class="grid4">
        <StatCard label="token 總量" :value="noTokens ? '—' : fmtCompact(data.tokens.total)" :sub="noTokens ? '沒有 token 資料，只統計次數' : `${fmtInt(data.tokens.total)} token`" />
        <StatCard
          label="估算費用"
          :value="noTokens || data.tokens.costAvailable === false ? '—' : fmtUsd(data.tokens.costUsd)"
          :sub="data.tokens.costIncomplete ? '依各模型單價推算的估算值（不完整）' : '依各模型單價推算的估算值'"
          :warn="costWarn"
        />
        <StatCard label="AI 回應" :value="fmtInt(data.tokens.messages)" sub="則" />
        <StatCard label="有使用的使用者" :value="fmtInt(activeUsers)" :sub="`${fmtInt(data.byMachine.length)} 台電腦`" />
      </div>

      <div v-if="unassigned" class="banner warn" data-testid="unassigned-warning">
        有 {{ fmtInt(unassigned.machines) }} 組電腦與帳號的使用紀錄尚未對應到任何使用者（{{ fmtCompact(unassigned.total) }} token、{{ fmtInt(unassigned.messages) }} 則回應），
        請到「電腦與帳號對應」處理。
      </div>

      <div v-if="agentFilter === 'all' && data.bySource.length" class="card block" data-testid="split-card">
        <h3>各 Agent 用量</h3>
        <SourceSplit :items="data.bySource" />
      </div>

      <div v-if="!noTokens" class="card block">
        <h3>token 組成</h3>
        <StackBar :counts="data.tokens" />
      </div>

      <div class="card block">
        <h3>依使用者</h3>
        <table v-if="data.byUser.length" class="table" data-testid="user-usage-table">
          <thead>
            <tr><th>使用者</th><th class="r">電腦帳號數</th><th class="r">token</th><th class="r">占比</th><th class="r">估算費用</th><th class="r">回應</th><th class="r">提問</th><th class="r">session</th><th>最後活動</th></tr>
          </thead>
          <tbody>
            <tr v-for="u in data.byUser" :key="u.userId ?? 'none'" :data-testid="`usage-user-${u.account ?? 'unassigned'}`">
              <td><strong v-if="u.account">{{ u.account }}</strong><span v-else class="tag warn">未對應</span></td>
              <td class="r">{{ fmtInt(u.machines) }}</td>
              <td class="r">{{ fmtCompact(u.total) }}</td>
              <td class="r">{{ fmtPercent(share(u.total)) }}</td>
              <td class="r">{{ fmtCost(u) }}</td>
              <td class="r">{{ fmtInt(u.messages) }}</td>
              <td class="r">{{ fmtInt(u.prompts) }}</td>
              <td class="r">{{ fmtInt(u.sessions) }}</td>
              <td>{{ fmtDateTime(u.lastTs) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="muted">這段期間沒有資料。</div>
      </div>

      <div class="card block">
        <h3>依電腦</h3>
        <table v-if="data.byMachine.length" class="table" data-testid="machine-usage-table">
          <thead><tr><th>電腦名稱</th><th class="r">帳號數</th><th class="r">token</th><th class="r">占比</th><th class="r">估算費用</th><th class="r">回應</th><th class="r">session</th></tr></thead>
          <tbody>
            <tr v-for="m in data.byMachine" :key="m.hostname" :data-testid="`usage-machine-${m.hostname}`">
              <td>{{ m.hostname }}</td>
              <td class="r">{{ fmtInt(m.osUsers) }}</td>
              <td class="r">{{ fmtCompact(m.total) }}</td>
              <td class="r">{{ fmtPercent(share(m.total)) }}</td>
              <td class="r">{{ fmtCost(m) }}</td>
              <td class="r">{{ fmtInt(m.messages) }}</td>
              <td class="r">{{ fmtInt(m.sessions) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="muted">這段期間沒有資料。</div>
      </div>

      <div class="card block">
        <h3>依電腦與帳號</h3>
        <table v-if="data.identities.length" class="table" data-testid="identity-table">
          <thead><tr><th>電腦名稱</th><th>電腦帳號</th><th>對應使用者</th><th class="r">token</th><th class="r">估算費用</th><th class="r">回應</th><th class="r">提問</th><th class="r">session</th></tr></thead>
          <tbody>
            <tr v-for="i in data.identities" :key="i.hostname + '|' + i.osUser">
              <td>{{ i.hostname }}</td>
              <td>{{ i.osUser }}</td>
              <td><template v-if="i.owner">{{ i.owner }}</template><span v-else class="tag warn">未對應</span></td>
              <td class="r">{{ fmtCompact(i.total) }}</td>
              <td class="r">{{ fmtCost(i) }}</td>
              <td class="r">{{ fmtInt(i.messages) }}</td>
              <td class="r">{{ fmtInt(i.prompts) }}</td>
              <td class="r">{{ fmtInt(i.sessions) }}</td>
            </tr>
          </tbody>
        </table>
        <div v-else class="muted">這段期間沒有資料。</div>
      </div>

      <div class="grid2">
        <div class="card block">
          <h3>依模型</h3>
          <table v-if="data.byModel.length" class="table" data-testid="model-usage-table">
            <thead><tr><th>模型</th><th class="r">token</th><th class="r">估算費用</th><th class="r">回應</th></tr></thead>
            <tbody>
              <tr v-for="m in data.byModel" :key="m.model">
                <td>{{ m.model }}</td>
                <td class="r">{{ fmtCompact(m.total) }}</td>
                <td class="r">{{ m.unpricedMessages === m.messages ? '未設定單價' : fmtCost(m) }}</td>
                <td class="r">{{ fmtInt(m.messages) }}</td>
              </tr>
            </tbody>
          </table>
          <div v-else class="muted">這段期間沒有資料。</div>
        </div>
        <div class="card block">
          <h3>最燒的專案（前 10 名）</h3>
          <ShareList :items="projectItems" empty="這段期間沒有資料" />
        </div>
      </div>

      <div class="card block" v-if="data.skills.concept === 'skill'" data-testid="skill-card">
        <h3>SKILL 使用比重</h3>
        <p class="muted small tip">{{ data.skills.basis === 'reads' ? '依 SKILL.md 被讀取的次數推估（無 token）' : '依 Claude 的 AI 回應被歸屬到的 SKILL 計算' + (agentFilter === 'all' ? '（占比只含 Claude）' : '') }}</p>
        <ShareList :items="skillItems" empty="這段期間沒有資料" />
      </div>

      <div class="card block">
        <h3>每小時使用狀況（全體，瀏覽器時區，{{ hourMetric === 'activity' ? '次數' : 'token' }}）</h3>
        <HourlyChart :bars="profile" :unit="hourMetric === 'activity' ? '次' : undefined" />
        <div class="gap"></div>
        <Heatmap :cells="data.hourly.heatmap" :metric="hourMetric === 'activity' ? 'messages' : 'tokens'" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: baseline; }
.range { margin-bottom: 12px; }
.small { font-size: 13px; }
.grid4 { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin-bottom: 12px; }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 12px; }
.block { margin-bottom: 12px; }
.tip { margin: 0 0 6px; }
.gap { height: 12px; }
</style>
