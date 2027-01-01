<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { ProjectStat, RangeKey, TokenStats } from '../../shared/stats'
import { errorMessage, unwrap } from '../api'
import { agentArgs, agentFilter } from '../agent-filter'
import RangeTabs from '../components/RangeTabs.vue'
import ShareList, { type ShareItem } from '../components/ShareList.vue'
import SourceSplit from '../components/SourceSplit.vue'
import SourceTag from '../components/SourceTag.vue'
import StackBar from '../components/StackBar.vue'
import { useReloadOnDbReady } from '../composables'
import { fmtCompact, fmtCost, fmtDateTime, fmtInt, fmtPercent, projectName, sourceLabel } from '../format'

const range = ref<RangeKey>('7d')
const projects = ref<ProjectStat[]>([])
const tokens = ref<TokenStats | null>(null)
const error = ref('')
const loaded = ref(false)

async function load() {
  try {
    const [p, t] = await Promise.all([
      window.api.getProjectStats(range.value, ...agentArgs()),
      window.api.getTokenStats(range.value, ...agentArgs())
    ])
    projects.value = unwrap(p)
    tokens.value = unwrap(t)
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
}
useReloadOnDbReady(load)
onMounted(load)
watch([range, agentFilter], load)

const grand = computed(() => tokens.value?.totals.total ?? 0)
// 同一專案可能被多個 Agent 使用：依專案合併成一項，底下列出各 Agent 的用量
const projectItems = computed<ShareItem[]>(() => {
  const groups = new Map<string, ProjectStat[]>()
  for (const p of projects.value) {
    const k = (p.displayPath ?? p.folderKey).replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
    const g = groups.get(k)
    if (g) g.push(p)
    else groups.set(k, [p])
  }
  const items = [...groups.entries()].map(([k, rows]) => {
    const total = rows.reduce((s, r) => s + r.total, 0)
    const messages = rows.reduce((s, r) => s + r.messages, 0)
    return { k, rows, total, messages }
  })
  items.sort((a, b) => b.total - a.total || b.messages - a.messages)
  const fmt = (t: number) => `${fmtPercent(grand.value ? t / grand.value : 0)}　${fmtCompact(t)}`
  return items.map(({ k, rows, total }) => ({
    key: k,
    name: projectName(rows[0]),
    title: k,
    ratio: grand.value ? total / grand.value : 0,
    value: fmt(total),
    children: rows
      .slice()
      .sort((a, b) => b.total - a.total)
      .map((r) => ({
        key: r.source,
        name: sourceLabel(r.source),
        source: r.source,
        ratio: total ? r.total / total : 0,
        value: r.costAvailable === false && r.total === 0 ? `${fmtInt(r.messages)} 則回應` : fmt(r.total)
      }))
  }))
})
const unpriced = computed(() => tokens.value?.totals.unpricedMessages ?? 0)
const sources = computed(() => tokens.value?.bySource ?? [])
/** 目前篩選下所有來源都沒有 token 紀錄（例如只看 Gemini） */
const noTokens = computed(() => sources.value.length > 0 && sources.value.every((s) => !s.hasTokens))
const noTokenNames = computed(() => (tokens.value?.noTokenSources ?? []).map(sourceLabel))
</script>

<template>
  <section>
    <div class="head">
      <h2 class="page-title">專案統計</h2>
      <RangeTabs v-model="range" />
    </div>
    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <template v-if="tokens">
      <div v-if="loaded && !projects.length" class="banner info" data-testid="empty-hint">這段期間沒有使用紀錄。</div>

      <div class="card block">
        <h3>token 組成與費用（{{ range === 'today' ? '今日' : range === 'all' ? '全部期間' : range === '7d' ? '最近 7 天' : '最近 30 天' }}）</h3>
        <StackBar v-if="!noTokens" :counts="tokens.totals" />
        <div class="totals">
          <template v-if="noTokens">這個 Agent 的紀錄沒有 token 資料，只統計次數與時間；token 與費用顯示「—」。</template>
          <template v-else>
            合計 <strong>{{ fmtInt(tokens.totals.total) }}</strong> token　估算費用 <strong data-testid="total-cost">{{ fmtCost(tokens.totals) }}</strong>
            <span class="muted">（依單價推算的估算值）</span>
          </template>
        </div>
        <div v-if="!noTokens && noTokenNames.length" class="banner warn inline" data-testid="no-token-note">
          {{ noTokenNames.join('、') }} 沒有 token 資料，費用不含此部分（合計費用不完整）。
        </div>
        <div v-if="unpriced > 0" class="banner warn inline" data-testid="unpriced-warning">
          {{ unpriced }} 則回應的模型尚未設定單價，未計入費用，請到「設定」設定。
        </div>
      </div>

      <div class="card block" v-if="agentFilter === 'all' && sources.length > 0" data-testid="split-card">
        <h3>各 Agent 用量</h3>
        <SourceSplit :items="sources" :projects="projects" />
      </div>

      <div class="card block">
        <h3>各專案占比</h3>
        <ShareList :items="projectItems" empty="尚無資料" />
      </div>

      <div class="card block" v-if="projects.length">
        <h3>各專案明細</h3>
        <div class="table-scroll">
        <table class="table" data-testid="project-table">
            <thead>
              <tr>
                <th>專案</th><th>Agent</th><th>token 組成</th><th class="r">總 token</th><th class="r">輸入</th><th class="r">輸出</th>
                <th class="r">快取</th><th class="r">估算費用</th><th class="r">回應</th><th class="r">session</th><th>最後活動</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in projects" :key="p.projectId">
                <td :title="p.displayPath ?? p.folderKey">{{ projectName(p) }}</td>
                <td><SourceTag v-if="p.source" :source="p.source" /></td>
                <td><StackBar :counts="p" compact /></td>
                <td class="r">{{ p.costAvailable === false && p.total === 0 ? '—' : fmtCompact(p.total) }}</td>
                <td class="r">{{ p.costAvailable === false && p.total === 0 ? '—' : fmtCompact(p.input) }}</td>
                <td class="r">{{ p.costAvailable === false && p.total === 0 ? '—' : fmtCompact(p.output) }}</td>
                <td class="r">{{ p.costAvailable === false && p.total === 0 ? '—' : fmtCompact(p.cacheCreation + p.cacheRead) }}</td>
                <td class="r">
                  {{ fmtCost(p) }}
                  <span v-if="p.unpricedMessages" class="tag warn" :title="`${p.unpricedMessages} 則未計價`">!</span>
                </td>
                <td class="r">{{ fmtInt(p.messages) }}</td>
                <td class="r">{{ p.sessions }}</td>
                <td>{{ fmtDateTime(p.lastTs) }}</td>
              </tr>
            </tbody>
          </table>
      </div>
      </div>

      <div class="card block" v-if="tokens.byModel.length">
        <h3>各模型明細</h3>
        <div class="table-scroll">
        <table class="table" data-testid="model-table">
            <thead>
              <tr><th>模型</th><th class="r">總 token</th><th class="r">輸入</th><th class="r">輸出</th><th class="r">快取</th><th class="r">估算費用</th><th class="r">回應</th></tr>
            </thead>
            <tbody>
              <tr v-for="m in tokens.byModel" :key="m.model">
                <td>{{ m.model }}</td>
                <td class="r">{{ fmtCompact(m.total) }}</td>
                <td class="r">{{ fmtCompact(m.input) }}</td>
                <td class="r">{{ fmtCompact(m.output) }}</td>
                <td class="r">{{ fmtCompact(m.cacheCreation + m.cacheRead) }}</td>
                <td class="r">
                  {{ m.unpricedMessages === m.messages ? '未設定單價' : fmtCost(m) }}
                </td>
                <td class="r">{{ fmtInt(m.messages) }}</td>
              </tr>
            </tbody>
          </table>
      </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.head .page-title { margin: 0; }
.block { margin-bottom: 12px; min-width: 0; }
.table-scroll { max-width: 100%; overflow-x: auto; }
.table th, .table td { white-space: nowrap; }
.totals { margin-top: 10px; font-size: 14px; }
.banner.inline { margin: 10px 0 0; }
</style>
