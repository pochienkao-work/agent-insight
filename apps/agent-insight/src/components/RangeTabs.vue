<script setup lang="ts">
import type { RangeKey } from '../shared/stats'

defineProps<{ modelValue: RangeKey }>()
defineEmits<{ 'update:modelValue': [RangeKey] }>()

const options: { key: RangeKey; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'all', label: 'All' }
]
</script>

<template>
  <div class="tabs" role="tablist" data-testid="range-tabs">
    <button
      v-for="o in options"
      :key="o.key"
      role="tab"
      class="tab"
      :class="{ active: modelValue === o.key }"
      :aria-selected="modelValue === o.key"
      :data-testid="`range-${o.key}`"
      @click="$emit('update:modelValue', o.key)"
    >
      {{ o.label }}
    </button>
  </div>
</template>

<style scoped>
.tabs { display: inline-flex; gap: 4px; padding: 3px; background: var(--hover); border-radius: 999px; }
.tab { padding: 5px 16px; border: 0; border-radius: 999px; background: transparent; color: var(--muted); cursor: pointer; font: inherit; font-size: 13px; transition: background 0.15s, color 0.15s; }
.tab:hover:not(.active) { color: var(--text); }
.tab:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
.tab.active { background: var(--accent); color: var(--on-accent); font-weight: 600; }
</style>
