<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { pricingApi } from '../admin-api'
import { errorMessage } from '../api'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { fmtDateTime } from '../format'
import type { PricingModel, PricingOverview } from '../../shared/web'

const data = ref<PricingOverview | null>(null)
const error = ref('')
const notice = ref('')
const actionError = ref('')
const busy = ref(false)

type Draft = { input: string; output: string; cacheWrite: string; cacheRead: string }
const blank = (): Draft => ({ input: '', output: '', cacheWrite: '', cacheRead: '' })
const drafts = reactive<Record<string, Draft>>({})
const aliasDrafts = reactive<Record<string, string>>({})
const newModel = ref('')
const newDraft = reactive<Draft>(blank())
const days = ref('')
const showHistory = ref<string | null>(null)

const priced = computed(() => data.value?.models.filter((m) => m.current) ?? [])
const unpriced = computed(() => data.value?.models.filter((m) => m.hasUsage && !m.current && !m.pricedAs) ?? [])
const readOnly = computed(() => !data.value?.writable)

async function load() {
  try {
    const d = await pricingApi.overview()
    data.value = d
    for (const m of d.models) {
      drafts[m.model] = {
        input: String(m.current?.inputPerMtok ?? ''), output: String(m.current?.outputPerMtok ?? ''),
        cacheWrite: String(m.current?.cacheWritePerMtok ?? ''), cacheRead: String(m.current?.cacheReadPerMtok ?? '')
      }
      aliasDrafts[m.model] = m.pricedAs ?? ''
    }
    days.value = d.retention ? String(d.retention.detailDays) : ''
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  }
}
onMounted(load)

async function run(action: () => Promise<unknown>, done: string): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    await action()
    notice.value = done
    await load()
    return true
  } catch (e) {
    actionError.value = errorMessage(e)
    return false
  } finally {
    busy.value = false
  }
}

const num = (s: string) => (s.trim() === '' ? NaN : Number(s))

async function savePrice(model: string, d: Draft): Promise<boolean> {
  const values = { inputPerMtok: num(d.input), outputPerMtok: num(d.output), cacheWritePerMtok: num(d.cacheWrite), cacheReadPerMtok: num(d.cacheRead) }
  if (!model.trim() || Object.values(values).some((v) => !Number.isFinite(v) || v < 0)) {
    actionError.value = '請輸入模型名稱與四個不小於 0 的單價'
    return false
  }
  return run(() => pricingApi.addPrice({ model: model.trim(), ...values }), `已儲存「${model.trim()}」的單價；歷史資料仍以當時的單價計算。`)
}

async function addModel() {
  if (await savePrice(newModel.value, newDraft)) {
    newModel.value = ''
    Object.assign(newDraft, blank())
  }
}

function saveAlias(m: PricingModel) {
  const target = aliasDrafts[m.model] || null
  return run(
    () => pricingApi.setAlias(m.model, target),
    target ? `「${m.model}」改以「${target}」的單價估算；結果標示「估算」，不併入實測合計。` : `已取消「${m.model}」的單價對應。`
  )
}

// ---- 保存期限：縮短會讓超過期限的指令被清除且無法復原，需再次確認 ----
const pendingDays = ref<number | null>(null)
function saveRetention() {
  const v = Number(days.value)
  if (!Number.isInteger(v) || v < 1 || v > 3650) {
    actionError.value = '保存天數必須是 1 到 3650 的整數'
    return
  }
  const current = data.value?.retention?.detailDays ?? 0
  if (v < current) pendingDays.value = v
  else void applyRetention(v)
}
async function applyRetention(v: number) {
  if (await run(() => pricingApi.setRetention(v), `指令與參數的保存期限已改為 ${v} 天。`)) pendingDays.value = null
}
</script>

<template>
  <h2 class="page-title">模型單價與保存期限</h2>
  <p class="muted lead">單位：美元／每百萬 token。此處的設定全體適用。修改單價會新增一個版本，修改之前發生的用量仍以當時的單價計算。</p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="data?.reason" class="banner warn" data-testid="pricing-readonly">{{ data.reason }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>
  <div v-if="actionError" class="msg error" role="alert" data-testid="action-error">{{ actionError }}</div>

  <template v-if="data">
    <div v-if="unpriced.length" class="banner warn" data-testid="unpriced-warning">
      以下模型已有用量但沒有單價也沒有對應，費用顯示「—」並註明「不完整」：{{ unpriced.map((m) => m.model).join('、') }}
    </div>

    <div class="card block">
      <h3>模型單價</h3>
      <table v-if="data.models.length" class="table">
        <thead><tr><th>模型</th><th>輸入</th><th>輸出</th><th>快取寫入</th><th>快取讀取</th><th></th></tr></thead>
        <tbody>
          <template v-for="m in data.models" :key="m.model">
            <tr :data-testid="`price-row-${m.model}`">
              <td>
                {{ m.model }}
                <span v-if="!m.current && m.pricedAs" class="tag">估算：以 {{ m.pricedAs }} 單價</span>
                <span v-else-if="!m.current" class="tag warn">未設定</span>
              </td>
              <td><input v-model="drafts[m.model].input" class="num" inputmode="decimal" :disabled="readOnly" data-testid="price-input" /></td>
              <td><input v-model="drafts[m.model].output" class="num" inputmode="decimal" :disabled="readOnly" data-testid="price-output" /></td>
              <td><input v-model="drafts[m.model].cacheWrite" class="num" inputmode="decimal" :disabled="readOnly" data-testid="price-cache-write" /></td>
              <td><input v-model="drafts[m.model].cacheRead" class="num" inputmode="decimal" :disabled="readOnly" data-testid="price-cache-read" /></td>
              <td class="r">
                <button class="btn" :disabled="busy || readOnly" data-testid="price-save" @click="savePrice(m.model, drafts[m.model])">儲存</button>
                <button v-if="m.history.length > 1 || m.aliasHistory.length" class="btn ghost" @click="showHistory = showHistory === m.model ? null : m.model">歷史</button>
              </td>
            </tr>
            <tr v-if="!m.current" :data-testid="`alias-row-${m.model}`">
              <td colspan="6">
                <label class="small">沒有公開單價時，以下列模型的單價估算：
                  <select v-model="aliasDrafts[m.model]" :disabled="readOnly" data-testid="alias-select">
                    <option value="">不對應</option>
                    <option v-for="p in priced" :key="p.model" :value="p.model">{{ p.model }}</option>
                  </select>
                </label>
                <button class="btn" :disabled="busy || readOnly || (aliasDrafts[m.model] || null) === m.pricedAs" data-testid="alias-save" @click="saveAlias(m)">儲存對應</button>
              </td>
            </tr>
            <tr v-if="showHistory === m.model">
              <td colspan="6">
                <div v-for="h in m.history" :key="h.id" class="small muted">
                  {{ h.effectiveFrom.startsWith('1970') ? '最早起' : fmtDateTime(h.effectiveFrom) + ' 起' }}：輸入 {{ h.inputPerMtok }}、輸出 {{ h.outputPerMtok }}、快取寫入 {{ h.cacheWritePerMtok }}、快取讀取 {{ h.cacheReadPerMtok }}
                </div>
                <div v-for="a in m.aliasHistory" :key="a.effectiveFrom" class="small muted">
                  {{ a.effectiveFrom.startsWith('1970') ? '最早起' : fmtDateTime(a.effectiveFrom) + ' 起' }}：{{ a.pricedAs ? `以 ${a.pricedAs} 估算` : '取消對應' }}（{{ a.createdBy ?? '—' }}）
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <p v-else class="muted small">目前還沒有任何模型。</p>

      <h4>新增模型單價</h4>
      <form class="addrow" @submit.prevent="addModel">
        <input v-model="newModel" placeholder="模型名稱" aria-label="模型名稱" :disabled="readOnly" data-testid="new-model" />
        <input v-model="newDraft.input" class="num" placeholder="輸入" aria-label="輸入單價" :disabled="readOnly" data-testid="new-input" />
        <input v-model="newDraft.output" class="num" placeholder="輸出" aria-label="輸出單價" :disabled="readOnly" data-testid="new-output" />
        <input v-model="newDraft.cacheWrite" class="num" placeholder="快取寫入" aria-label="快取寫入單價" :disabled="readOnly" data-testid="new-cache-write" />
        <input v-model="newDraft.cacheRead" class="num" placeholder="快取讀取" aria-label="快取讀取單價" :disabled="readOnly" data-testid="new-cache-read" />
        <button type="submit" class="btn primary" :disabled="busy || readOnly" data-testid="new-model-save">新增</button>
      </form>
    </div>

    <div v-if="data.retention" class="card block">
      <h3>指令與參數的保存期限</h3>
      <p class="muted small">
        超過期限的指令與工具參數會被清除（無法復原），分類與統計保留。清除由 AgentMonitor 掃描與本站排程執行。
        指令與參數在寫入前已移除檔案內容並遮罩，但遮罩無法保證擋下所有密碼、金鑰或客戶資料。
      </p>
      <form class="addrow" @submit.prevent="saveRetention">
        <label>保存天數 <input v-model="days" class="num" inputmode="numeric" :disabled="readOnly" data-testid="retention-days" /></label>
        <button type="submit" class="btn" :disabled="busy || readOnly" data-testid="retention-save">儲存</button>
      </form>
      <p class="muted small">目前 {{ data.retention.detailDays }} 天；最後變更：{{ fmtDateTime(data.retention.updatedAt) }}（{{ data.retention.updatedBy ?? '系統預設' }}）</p>
    </div>
  </template>

  <ConfirmDialog
    v-if="pendingDays !== null"
    title="縮短保存期限"
    :message="`保存期限將由 ${data?.retention?.detailDays} 天縮短為 ${pendingDays} 天。超過 ${pendingDays} 天的指令與參數會被清除，無法復原。確定要變更嗎？`"
    confirm-text="縮短期限"
    danger
    :busy="busy"
    @confirm="applyRetention(pendingDays!)"
    @cancel="pendingDays = null"
  />
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.num { width: 96px; }
.addrow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.table .btn { margin-left: 6px; padding: 3px 10px; }
</style>
