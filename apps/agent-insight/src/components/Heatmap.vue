<script setup lang="ts">
import { computed } from 'vue'
import type { HeatCell } from '../shared/stats'
import { heatGrid, intensity, WEEKDAYS } from '../charts'
import { fmtCompact } from '../format'

const props = defineProps<{ cells: HeatCell[]; metric: 'messages' | 'tokens' }>()
const grid = computed(() => heatGrid(props.cells, props.metric))
const label = (v: number) => (props.metric === 'tokens' ? fmtCompact(v) + ' tokens' : v + ' responses')
</script>

<template>
  <div class="heat" data-testid="heatmap">
    <div class="hours">
      <span class="corner"></span>
      <span v-for="h in 24" :key="h" class="hour">{{ (h - 1) % 3 === 0 ? h - 1 : '' }}</span>
    </div>
    <div v-for="(row, dow) in grid.rows" :key="dow" class="row">
      <span class="dow">{{ WEEKDAYS[dow] }}</span>
      <span
        v-for="(cell, hour) in row"
        :key="hour"
        class="cell"
        :style="{ opacity: cell.value > 0 ? 0.18 + 0.82 * intensity(cell.value, grid.max) : 1 }"
        :class="{ on: cell.value > 0 }"
        :title="`${WEEKDAYS[dow]} ${String(hour).padStart(2, '0')}:00　${label(cell.value)}`"
      ></span>
    </div>
  </div>
</template>

<style scoped>
.heat { font-size: 11px; }
.hours, .row { display: grid; grid-template-columns: 30px repeat(24, 1fr); gap: 2px; align-items: center; }
.hours { margin-bottom: 2px; color: var(--muted); text-align: center; }
.dow { color: var(--muted); text-align: center; }
.row { margin-bottom: 2px; }
.cell { height: 18px; border-radius: 3px; background: var(--border); }
.cell.on { background: var(--accent); }
</style>
