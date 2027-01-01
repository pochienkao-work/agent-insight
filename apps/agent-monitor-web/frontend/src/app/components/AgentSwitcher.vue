<script setup lang="ts">
import { SOURCE_IDS, SOURCE_LABELS, type AgentFilter } from '../../shared/sources'
import { agentFilter, setAgentFilter } from '../agent-filter'

const options: { key: AgentFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  ...SOURCE_IDS.map((id) => ({ key: id as AgentFilter, label: SOURCE_LABELS[id] }))
]
</script>

<template>
  <div class="agent-switcher" role="tablist" aria-label="Agent 篩選" data-testid="agent-switcher">
    <span class="lead muted">Agent</span>
    <button
      v-for="o in options"
      :key="o.key"
      role="tab"
      class="opt"
      :class="[{ active: agentFilter === o.key }, 'k-' + o.key]"
      :aria-selected="agentFilter === o.key"
      :data-testid="`agent-${o.key}`"
      @click="setAgentFilter(o.key)"
    >
      <span v-if="o.key !== 'all'" class="dot" aria-hidden="true"></span>{{ o.label }}
    </button>
  </div>
</template>

<style scoped>
.agent-switcher { display: inline-flex; align-items: center; gap: 4px; padding: 3px 3px 3px 12px; background: var(--panel); border-radius: 999px; box-shadow: var(--shadow-card); }
.lead { font-size: 12px; font-weight: 600; margin-right: 4px; }
.opt { display: inline-flex; align-items: center; gap: 6px; padding: 5px 14px; border: 0; border-radius: 999px; background: transparent; color: var(--muted); cursor: pointer; font: inherit; font-size: 13px; transition: background 0.15s, color 0.15s; }
.opt:hover:not(.active) { color: var(--text); background: var(--hover); }
.opt:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
.opt.active { background: var(--accent); color: #fff; font-weight: 600; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
.k-claude-code { --c: var(--src-claude); }
.k-codex { --c: var(--src-codex); }
.k-gemini { --c: var(--src-gemini); }
.k-antigravity { --c: var(--src-antigravity); }
.k-copilot { --c: var(--src-copilot); }
.opt.active .dot { box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.85); }
</style>
