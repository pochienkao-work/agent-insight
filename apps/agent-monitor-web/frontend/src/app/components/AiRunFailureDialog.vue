<script setup lang="ts">
// 協作總覽 AI 分析：某次執行的失敗原因彈窗（整批錯誤＋各使用者失敗原因）。關閉方式與焦點處理同 CardInfoDialog。
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { CARD_HELP } from '../coach-card-help'
import type { AiAnalysisFailures, AiAnalysisRun } from '../../shared/web'

defineProps<{ run: AiAnalysisRun; data: AiAnalysisFailures | null; loading: boolean; error: string }>()
const emit = defineEmits<{ close: [] }>()

const dialog = ref<HTMLElement | null>(null)
let opener: Element | null = null
onMounted(async () => {
  opener = document.activeElement
  await nextTick()
  dialog.value?.focus()
})
onBeforeUnmount(() => {
  if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
})
const cardName = (k: string) => (CARD_HELP[k]?.title ?? k).replace(/（.*$/, '')

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    emit('close')
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" data-testid="ai-fail-backdrop" @click.self="emit('close')" @keydown="onKeydown">
      <div ref="dialog" class="modal card wide-modal" role="dialog" aria-modal="true" aria-labelledby="ai-fail-title" tabindex="-1" data-testid="ai-fail-dialog">
        <div class="head">
          <h3 id="ai-fail-title">AI 分析失敗原因（#{{ run.id }}）</h3>
          <button type="button" class="close" aria-label="關閉" data-testid="ai-fail-close" @click="emit('close')">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" /></svg>
          </button>
        </div>
        <div class="body">
          <p class="small muted">成功 {{ run.succeeded }} / {{ run.total }}，失敗 {{ run.failed }}</p>
          <div v-if="loading" class="muted" data-testid="ai-fail-loading">載入中…</div>
          <div v-else-if="error" class="msg error" role="alert" data-testid="ai-fail-error">{{ error }}</div>
          <template v-else>
            <template v-if="run.error">
              <h4>整批錯誤</h4>
              <p data-testid="ai-fail-run-error">{{ run.error }}</p>
            </template>
            <template v-if="data?.failures.length">
              <h4>各使用者失敗原因</h4>
              <table class="table small" data-testid="ai-fail-table">
                <thead><tr><th>使用者</th><th>原因</th></tr></thead>
                <tbody>
                  <tr v-for="f in data.failures" :key="f.userId" :data-testid="`ai-fail-user-${f.userId}`">
                    <td class="nm">{{ f.displayName || f.account }}<span class="muted">（{{ f.account }}）</span></td>
                    <td>{{ f.reason }}<div v-if="f.cards?.length" class="small muted" :data-testid="`ai-fail-cards-${f.userId}`">失敗的卡片：{{ f.cards.map(cardName).join('、') }}</div></td>
                  </tr>
                </tbody>
              </table>
            </template>
            <p v-if="!run.error && !data?.failures.length" class="muted" data-testid="ai-fail-empty">沒有記錄到失敗原因。</p>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.wide-modal { width: min(680px, 94vw); max-height: 86vh; display: flex; flex-direction: column; padding: 0; }
.wide-modal:focus { outline: 0; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--border); }
.head h3 { margin: 0; font-size: 16px; }
.close { display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--muted); cursor: pointer; }
.close:hover { background: var(--accent-soft); color: var(--accent-text); }
.close:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
.body { padding: 6px 20px 18px; overflow-y: auto; }
.body h4 { margin: 12px 0 6px; font-size: 13px; color: var(--muted); }
.body p { margin: 6px 0; font-size: 14px; line-height: 1.6; word-break: break-word; }
.small { font-size: 12px; }
.nm { white-space: nowrap; font-weight: 600; }
</style>
