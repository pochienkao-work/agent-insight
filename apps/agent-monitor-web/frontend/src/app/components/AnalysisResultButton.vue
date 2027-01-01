<script setup lang="ts">
// 卡片標題右側的「分析結果」按鈕：放在說明按鈕（info icon）的右邊，點擊後由父層開啟 AnalysisResultDialog。
// state 只影響外觀提示（有結果時較醒目）；任何狀態都可點開，沒有結果時點開會顯示原因。
defineProps<{ label: string; state?: 'ok' | 'failed' | 'running' | 'none' }>()
defineEmits<{ open: [] }>()
</script>

<template>
  <button
    type="button"
    class="analysis-btn"
    :class="{ has: state === 'ok' }"
    :data-state="state ?? 'none'"
    :aria-label="`${label} 分析結果`"
    :title="`${label} 分析結果`"
    aria-haspopup="dialog"
    @click="$emit('open')"
  >
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z" />
      <path d="M19 15l.8 1.9 1.9.8-1.9.8L19 20.4l-.8-1.9-1.9-.8 1.9-.8L19 15Z" />
    </svg>
  </button>
</template>

<style scoped>
.analysis-btn {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.analysis-btn.has { color: var(--accent-text); }
.analysis-btn:hover { background: var(--accent-soft); color: var(--accent-text); }
.analysis-btn:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
</style>
