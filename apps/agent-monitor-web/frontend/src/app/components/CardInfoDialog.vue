<script setup lang="ts">
// 通用說明對話框：顯示卡片用途與各數值的語意／計算方式。
// 關閉方式：右上角關閉鈕、ESC、點背景；開啟時焦點移入對話框，關閉後回到原本觸發的元素。
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

export interface CardInfoItem { name: string; meaning: string; calc?: string }

defineProps<{ title: string; purpose: string; items: CardInfoItem[]; notes?: string[] }>()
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
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" data-testid="card-info-backdrop" @click.self="emit('close')" @keydown="onKeydown">
      <div
        ref="dialog"
        class="modal card wide-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="card-info-title"
        tabindex="-1"
        data-testid="card-info-dialog"
      >
        <div class="head">
          <h3 id="card-info-title">{{ title }}</h3>
          <button type="button" class="close" aria-label="關閉" data-testid="card-info-close" @click="emit('close')">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" /></svg>
          </button>
        </div>
        <div class="body">
          <h4>用途</h4>
          <p data-testid="card-info-purpose">{{ purpose }}</p>
          <h4>數值說明</h4>
          <table class="table small" data-testid="card-info-items">
            <thead><tr><th>項目</th><th>意義</th><th>計算方式</th></tr></thead>
            <tbody>
              <tr v-for="it in items" :key="it.name">
                <td class="nm">{{ it.name }}</td>
                <td>{{ it.meaning }}</td>
                <td>{{ it.calc ?? '—' }}</td>
              </tr>
            </tbody>
          </table>
          <ul v-if="notes?.length" class="small muted notes" data-testid="card-info-notes">
            <li v-for="n in notes" :key="n">{{ n }}</li>
          </ul>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.wide-modal { width: min(760px, 94vw); max-height: 86vh; display: flex; flex-direction: column; padding: 0; }
.wide-modal:focus { outline: 0; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--border); }
.head h3 { margin: 0; font-size: 16px; }
.close { display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--muted); cursor: pointer; }
.close:hover { background: var(--accent-soft); color: var(--accent-text); }
.close:focus-visible { outline: 0; box-shadow: 0 0 0 3px var(--accent-ring); }
.body { padding: 4px 20px 18px; overflow-y: auto; }
.body h4 { margin: 14px 0 6px; font-size: 13px; color: var(--muted); }
.body p { margin: 0; font-size: 14px; line-height: 1.6; }
.small { font-size: 12px; }
.nm { white-space: nowrap; font-weight: 600; }
.notes { margin: 12px 0 0; padding-left: 18px; }
</style>
