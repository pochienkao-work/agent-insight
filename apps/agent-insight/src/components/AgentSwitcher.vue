<script setup lang="ts">
import { SOURCE_IDS, SOURCE_LABELS, type AgentFilter } from '../shared/sources'
import { agentFilter, setAgentFilter } from '../agent-filter'
import AgentLogo from './AgentLogo.vue'

const options: { key: AgentFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  ...SOURCE_IDS.map((id) => ({ key: id as AgentFilter, label: SOURCE_LABELS[id] }))
]
</script>

<template>
  <div class="agent-switcher" role="tablist" aria-label="Agent filter" data-testid="agent-switcher">
    <span class="lead muted">Agent</span>
    <button
      v-for="o in options"
      :key="o.key"
      role="tab"
      class="opt"
      :class="{ active: agentFilter === o.key }"
      :aria-selected="agentFilter === o.key"
      :data-testid="`agent-${o.key}`"
      @click="setAgentFilter(o.key)"
    >
      <AgentLogo v-if="o.key !== 'all'" :source="o.key" />{{ o.label }}
    </button>
  </div>
</template>

<style scoped>
.agent-switcher { display: inline-flex; align-items: center; gap: 4px; padding: 3px 3px 3px 12px; background: var(--panel); border-radius: 999px; box-shadow: var(--shadow-card); }
.lead { font-size: 12px; font-weight: 600; margin-right: 4px; }
.opt { display: inline-flex; align-items: center; gap: 6px; padding: 5px 14px; border: 0; border-radius: 999px; background: transparent; color: var(--muted); cursor: pointer; font: inherit; font-size: 13px; transition: background 0.15s, color 0.15s; }
.opt:hover:not(.active) { color: var(--text); background: var(--hover); }
.opt:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
.opt.active { background: var(--accent); color: var(--on-accent); font-weight: 600; }
</style>
