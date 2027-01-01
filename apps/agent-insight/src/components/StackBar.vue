<script setup lang="ts">
import { computed } from 'vue'
import type { TokenCounts } from '../shared/stats'
import { sourceColor, tokenSegments } from '../charts'
import { fmtCompact, fmtPercent } from '../format'

// 傳入 source 時，四個區段改用該 Agent 代表色的深淺
const props = defineProps<{ counts: TokenCounts; compact?: boolean; source?: string }>()
const tone = computed(() => sourceColor(props.source))
const segments = computed(() => tokenSegments(props.counts))
</script>

<template>
  <div class="stack" :class="{ compact, toned: tone }" :style="tone ? { '--tone': tone } : undefined" data-testid="stackbar">
    <div class="bar" role="img" aria-label="Token breakdown">
      <div
        v-for="s in segments"
        :key="s.key"
        class="seg"
        :class="s.key"
        :style="{ width: s.ratio * 100 + '%' }"
        :title="`${s.label}: ${fmtCompact(s.value)} (${fmtPercent(s.ratio)})`"
      ></div>
    </div>
    <ul v-if="!compact" class="legend">
      <li v-for="s in segments" :key="s.key">
        <span class="dot" :class="s.key"></span>{{ s.label }}
        <strong>{{ fmtCompact(s.value) }}</strong>
        <span class="muted"> ({{ fmtPercent(s.ratio) }})</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.bar { display: flex; gap: 1px; height: 14px; border-radius: 7px; overflow: hidden; background: var(--border); }
.compact .bar { height: 8px; border-radius: 4px; min-width: 80px; }
.seg { height: 100%; }
.input { background: var(--series-1); }
.output { background: var(--series-2); }
.cacheCreation { background: var(--series-3); }
.cacheRead { background: var(--series-4); }
.toned .input { background: color-mix(in srgb, var(--tone) 65%, var(--text)); }
.toned .output { background: var(--tone); }
.toned .cacheCreation { background: color-mix(in srgb, var(--tone) 65%, var(--panel)); }
.toned .cacheRead { background: color-mix(in srgb, var(--tone) 40%, var(--panel)); }
.legend { display: flex; flex-wrap: wrap; gap: 4px 18px; list-style: none; padding: 0; margin: 10px 0 0; font-size: 13px; }
.dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 6px; }
</style>
