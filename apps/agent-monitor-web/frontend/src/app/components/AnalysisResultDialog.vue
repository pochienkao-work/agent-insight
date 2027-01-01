<script setup lang="ts">
// 卡片「分析結果」對話框：顯示該卡片最新一版的 AI 改善意見與產生時間、批次／規則版本；
// 尚無結果、分析中、失敗、卡片資料不足時顯示原因。關閉方式與焦點處理同 CardInfoDialog。
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { fmtDateTime } from '../format'
import type { AiCardResult } from '../../shared/web'

const props = defineProps<{ title: string; result: AiCardResult; notice?: string; cardNote?: string | null }>()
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

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    emit('close')
  }
}

const STATE_TITLE: Record<AiCardResult['state'], string> = { ok: '', failed: '這張卡片目前沒有分析結果', running: 'AI 分析執行中', none: '尚無分析結果' }
const stateTitle = computed(() => STATE_TITLE[props.result.state])
const stamp = computed(() => {
  const r = props.result
  if (!r.createdAt) return ''
  const parts = [`產生時間 ${fmtDateTime(r.createdAt)}`]
  if (r.reportRunId) parts.push(`批次 #${r.reportRunId}${r.ruleVersion ? `（規則 v${r.ruleVersion}）` : ''}`)
  return parts.join('｜')
})
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" data-testid="analysis-backdrop" @click.self="emit('close')" @keydown="onKeydown">
      <div ref="dialog" class="modal card wide-modal" role="dialog" aria-modal="true" aria-labelledby="analysis-title" tabindex="-1" data-testid="analysis-dialog">
        <div class="head">
          <h3 id="analysis-title">{{ title }} 分析結果</h3>
          <button type="button" class="close" aria-label="關閉" data-testid="analysis-close" @click="emit('close')">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" /></svg>
          </button>
        </div>
        <div class="body">
          <template v-if="result.state === 'ok'">
            <p v-if="cardNote" class="small muted" data-testid="analysis-card-note">此卡片當時的資料狀況：{{ cardNote }}</p>
            <ol class="points" data-testid="analysis-points">
              <li v-for="(p, i) in result.points" :key="i">{{ p }}</li>
            </ol>
            <p v-if="stamp" class="small muted" data-testid="analysis-stamp">{{ stamp }}</p>
          </template>
          <template v-else>
            <h4 data-testid="analysis-state">{{ stateTitle }}</h4>
            <p data-testid="analysis-reason">{{ result.reason || '目前沒有可顯示的內容' }}</p>
            <p v-if="cardNote" class="small muted" data-testid="analysis-card-note">此卡片當時的資料狀況：{{ cardNote }}</p>
            <p v-if="stamp" class="small muted" data-testid="analysis-stamp">{{ stamp }}</p>
          </template>
          <p v-if="notice" class="small muted notice" data-testid="analysis-notice">{{ notice }}</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.wide-modal { width: min(640px, 94vw); max-height: 86vh; display: flex; flex-direction: column; padding: 0; }
.wide-modal:focus { outline: 0; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--border); }
.head h3 { margin: 0; font-size: 16px; }
.close { display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--muted); cursor: pointer; }
.close:hover { background: var(--accent-soft); color: var(--accent-text); }
.close:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
.body { padding: 10px 20px 18px; overflow-y: auto; }
.body h4 { margin: 8px 0 6px; font-size: 14px; }
.body p { margin: 6px 0; font-size: 14px; line-height: 1.6; }
.points { margin: 8px 0; padding-left: 20px; font-size: 14px; line-height: 1.7; }
.points li { margin-bottom: 6px; }
.small { font-size: 12px; }
.notice { margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border); }
</style>
