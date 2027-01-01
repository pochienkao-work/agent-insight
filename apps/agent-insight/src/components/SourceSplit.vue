<script setup lang="ts">
import { computed } from 'vue'
import { SOURCE_NOTES } from '../shared/sources'
import type { ProjectStat, SourceStat } from '../shared/stats'
import { fmtCompact, fmtCost, fmtInt, fmtPercent, projectName } from '../format'
import SourceTag from './SourceTag.vue'

// 「全部」模式下依 Agent 拆分：每個 Agent 的 token 占比、費用、回應與提問次數。
// 沒有 token 紀錄的 Agent（Gemini、Copilot）token 與費用顯示「—」，只顯示次數。
// 傳入 projects 時，每個 Agent 底下會縮排列出該 Agent 的各專案用量。
const props = defineProps<{ items: SourceStat[]; projects?: ProjectStat[] }>()

const grand = computed(() => props.items.reduce((s, x) => s + x.total, 0))
const ratio = (x: SourceStat) => (grand.value > 0 ? x.total / grand.value : 0)
const projectsOf = (x: SourceStat) =>
  (props.projects ?? []).filter((p) => p.source === x.source).sort((a, b) => b.total - a.total || b.messages - a.messages)
const projRatio = (p: ProjectStat, x: SourceStat) => (x.total > 0 ? p.total / x.total : 0)
</script>

<template>
  <div data-testid="source-split">
    <div class="stack" role="img" aria-label="Token share by agent" v-if="grand > 0">
      <div
        v-for="x in items.filter((i) => i.total > 0)"
        :key="x.source"
        class="seg"
        :class="'seg-' + x.source"
        :style="{ width: ratio(x) * 100 + '%' }"
        :title="`${x.source}: ${fmtCompact(x.total)} (${fmtPercent(ratio(x))})`"
      ></div>
    </div>
    <table class="table" data-testid="source-split-table">
      <thead>
        <tr><th>Agent</th><th class="r">Tokens</th><th class="r">Share</th><th class="r">Est. cost</th><th class="r">Responses</th><th class="r">Prompts</th><th class="r">Sessions</th></tr>
      </thead>
      <tbody v-for="x in items" :key="x.source">
        <tr :data-testid="`split-${x.source}`">
          <td>
            <SourceTag :source="x.source" />
            <span v-if="x.source === 'antigravity'" class="tag warn" :title="SOURCE_NOTES.antigravity" data-testid="split-antigravity-unverified">tokens unverified</span>
          </td>
          <td class="r">
            {{ x.hasTokens ? fmtCompact(x.total) : '—' }}
            <span
              v-if="!x.hasTokens && x.estimate"
              class="tag"
              :data-testid="`split-${x.source}-estimate`"
              :title="`Estimate (not included in any total above): about ${fmtCompact(x.estimate.inputTokens)} prompt and ${fmtCompact(x.estimate.outputTokens)} response tokens. Derived from the length of saved conversation text; a lower bound (excludes system prompts and tool output) with a potentially large error.`"
            >Est. ≈ {{ fmtCompact(x.estimate.total) }}</span>
          </td>
          <td class="r">{{ x.hasTokens && grand > 0 ? fmtPercent(ratio(x)) : '—' }}</td>
          <td class="r">
            {{ x.hasTokens ? fmtCost(x) : '—' }}
            <span v-if="!x.hasTokens" class="tag" title="This agent's records have no token usage; only counts and times are tracked">No token data</span>
          </td>
          <td class="r">{{ fmtInt(x.messages) }}</td>
          <td class="r">{{ fmtInt(x.prompts) }}</td>
          <td class="r">{{ fmtInt(x.sessions) }}</td>
        </tr>
        <tr
          v-for="p in projectsOf(x)"
          :key="p.projectId"
          class="proj"
          :data-testid="`split-${x.source}-project-${p.projectId}`"
        >
          <td class="proj-name" :title="p.displayPath ?? p.folderKey">└ {{ projectName(p) }}</td>
          <td class="r">{{ x.hasTokens ? fmtCompact(p.total) : '—' }}</td>
          <td class="r">{{ x.hasTokens && x.total > 0 ? fmtPercent(projRatio(p, x)) : '—' }}</td>
          <td class="r">{{ x.hasTokens ? fmtCost(p) : '—' }}</td>
          <td class="r">{{ fmtInt(p.messages) }}</td>
          <td class="r">—</td>
          <td class="r">{{ fmtInt(p.sessions) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.stack { display: flex; gap: 1px; height: 14px; border-radius: 7px; overflow: hidden; background: var(--border); margin-bottom: 12px; }
.seg { height: 100%; }
.proj td { font-size: 13px; color: var(--muted, inherit); }
.proj-name { padding-left: 20px; }
.seg-claude-code { background: var(--src-claude); }
.seg-codex { background: var(--src-codex); }
.seg-gemini { background: var(--src-gemini); }
.seg-antigravity { background: var(--src-antigravity); }
.seg-copilot { background: var(--src-copilot); }
</style>
