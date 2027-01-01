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
.stat { position: relative; min-width: 0; overflow: hidden; }
.stat::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  width: 4px;
  background: linear-gradient(to bottom, var(--accent) 50%, var(--secondary) 50%);
}
.label { font-size: 12px; font-weight: 600; }
.value { font-size: 26px; font-weight: 700; margin: 4px 0; word-break: break-all; color: var(--accent-text); }
.sub { font-size: 12px; }
.warn-text { margin-top: 6px; font-size: 12px; color: var(--warn-text); }
</style>
