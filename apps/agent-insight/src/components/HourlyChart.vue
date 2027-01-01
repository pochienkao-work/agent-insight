<script setup lang="ts">
import { computed } from 'vue'
import type { HourBar } from '../charts'
import { fmtCompact } from '../format'

const props = defineProps<{ bars: HourBar[]; unit?: string }>()
const W = 720
const H = 160
const PAD_B = 22
const max = computed(() => Math.max(1, ...props.bars.map((b) => b.value)))
const bw = W / 24
const hasData = computed(() => props.bars.some((b) => b.value > 0 || b.messages > 0))
const peak = computed(() => props.bars.reduce((m, b) => (b.value > m.value ? b : m), props.bars[0]))
</script>

<template>
  <div data-testid="hourly-chart">
    <svg :viewBox="`0 0 ${W} ${H}`" class="chart" role="img" aria-label="Hourly usage">
      <g v-for="b in bars" :key="b.hour">
        <rect
          :x="b.hour * bw + 3"
          :y="(H - PAD_B) * (1 - b.value / max)"
          :width="bw - 6"
          :height="Math.max((H - PAD_B) * (b.value / max), b.value > 0 ? 2 : 0)"
          rx="2"
          class="bar"
          :class="{ future: b.future }"
        >
          <title>{{ b.label }}　{{ fmtCompact(b.value) }} {{ unit ?? 'tokens' }}, {{ b.messages }} responses, {{ b.prompts }} prompts</title>
        </rect>
        <text v-if="b.hour % 3 === 0" :x="b.hour * bw + bw / 2" :y="H - 6" text-anchor="middle" class="tick">{{ b.hour }}</text>
      </g>
      <line :x1="0" :x2="W" :y1="H - PAD_B" :y2="H - PAD_B" class="axis" />
    </svg>
    <div class="note muted" v-if="hasData">Peak: {{ peak.label }} ({{ fmtCompact(peak.value) }} {{ unit ?? 'tokens' }})</div>
    <div class="note muted" v-else>No usage in this period</div>
  </div>
</template>

<style scoped>
.chart { width: 100%; height: auto; }
.bar { fill: var(--chart); }
.bar.future { fill: var(--border); }
.tick { font-size: 10px; fill: var(--muted); }
.axis { stroke: var(--border); }
.note { font-size: 12px; margin-top: 4px; }
</style>
