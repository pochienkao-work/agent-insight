<script setup lang="ts">
defineProps<{ label: string; value: string; sub?: string; warn?: string }>()
</script>

<template>
  <div class="card stat">
    <div class="label muted">{{ label }}</div>
    <div class="value">{{ value }}</div>
    <div v-if="sub" class="sub muted">{{ sub }}</div>
    <div v-if="warn" class="warn-text">{{ warn }}</div>
  </div>
</template>

<style scoped>
.stat { min-width: 0; overflow: hidden; }
.label { font-size: 12px; font-weight: 600; }
.value { font-size: 26px; font-weight: 700; margin: 4px 0; word-break: break-all; }
.sub { font-size: 12px; }
.warn-text { margin-top: 6px; font-size: 12px; color: var(--warn-text); }
</style>
