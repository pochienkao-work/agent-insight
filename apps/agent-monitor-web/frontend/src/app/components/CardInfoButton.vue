<script setup lang="ts">
// 卡片標題右側的說明按鈕（info icon）：點擊後由父層開啟 CardInfoDialog。
defineProps<{ label: string }>()
defineEmits<{ open: [] }>()
</script>

<template>
  <button type="button" class="card-info-btn" :aria-label="`${label} 說明`" :title="`${label} 說明`" aria-haspopup="dialog" @click="$emit('open')">
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" />
    </svg>
  </button>
</template>

<style scoped>
.card-info-btn {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  margin-inline-start: auto;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.card-info-btn:hover { background: var(--accent-soft); color: var(--accent-text); }
.card-info-btn:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
</style>
