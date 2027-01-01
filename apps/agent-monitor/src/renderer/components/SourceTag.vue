<script setup lang="ts">
import { computed } from 'vue'
import { sourceLabel } from '../format'

const props = defineProps<{ source: string }>()
const label = computed(() => sourceLabel(props.source))
const cls = computed(() => 'src-' + props.source.replace(/[^a-z-]/g, ''))
</script>

<template>
  <!-- 顏色只是輔助，名稱文字一定會顯示 -->
  <span class="source-tag" :class="cls" data-testid="source-tag"><span class="dot" aria-hidden="true"></span>{{ label }}</span>
</template>

<style scoped>
.source-tag { display: inline-flex; align-items: center; gap: 5px; padding: 0 7px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--hover); color: var(--text); white-space: nowrap; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--src-color, var(--muted)); }
.src-claude-code { --src-color: var(--src-claude); }
.src-codex { --src-color: var(--src-codex); }
.src-gemini { --src-color: var(--src-gemini); }
.src-antigravity { --src-color: var(--src-antigravity); }
.src-copilot { --src-color: var(--src-copilot); }
</style>
