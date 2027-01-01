<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import type { ScanStatus, ScanSummary } from '../../shared/scan'
import type { ConnectionTestResult, ConnectionView, ModelPriceSummary, PriceInput, SettingsView, SourceGap, TransferStatus } from '../../shared/settings'
import { SOURCE_IDS, SOURCE_LABELS } from '../../shared/sources'
import { errorMessage, unwrap } from '../api'
import { useReloadOnDbReady } from '../composables'
import { fmtDateTime, fmtInt, sourceLabel } from '../format'

const settings = ref<SettingsView | null>(null)
const loadError = ref('')

// ---- 掃描間隔 ----
const intervalInput = ref(10)
const intervalMsg = ref<{ kind: 'ok' | 'error'; text: string } | null>(null)

// ---- 單價 ----
interface Draft { inputPerMtok: string; outputPerMtok: string; cacheWritePerMtok: string; cacheReadPerMtok: string }
const drafts = reactive<Record<string, Draft>>({})
const priceMsg = ref<{ kind: 'ok' | 'error'; text: string } | null>(null)
const newModel = ref('')
const newDraft = reactive<Draft>({ inputPerMtok: '', outputPerMtok: '', cacheWritePerMtok: '', cacheReadPerMtok: '' })
const showHistory = ref<string | null>(null)

// ---- 資料庫連線（FR-12）：不需要資料庫就緒，連不上時也要能修改 ----
const conn = ref<ConnectionView | null>(null)
const connForm = reactive({ host: '', port: 5432, database: '', user: '', password: '', migrate: '' as '' | 'auto' | 'never' })
const connMsg = ref<{ kind: 'ok' | 'error'; text: string } | null>(null)
const testResult = ref<ConnectionTestResult | null>(null)
const connBusy = ref(false)

async function loadConnection() {
  try {
    const c = unwrap(await window.api.getConnection())
    conn.value = c
    Object.assign(connForm, { host: c.host, port: c.port, database: c.database, user: c.user, password: '', migrate: c.migrateExplicit ? c.migrate : '' })
  } catch (e) {
    connMsg.value = { kind: 'error', text: errorMessage(e) }
  }
}
const connInput = () => ({
  host: connForm.host,
  port: Number(connForm.port),
  database: connForm.database,
  user: connForm.user,
  password: connForm.password,
  ...(connForm.migrate ? { migrate: connForm.migrate } : {})
})
async function testConnection() {
  connBusy.value = true
  connMsg.value = null
  testResult.value = null
  try {
    testResult.value = unwrap(await window.api.testConnection(connInput()))
  } catch (e) {
    connMsg.value = { kind: 'error', text: errorMessage(e) }
  } finally {
    connBusy.value = false
  }
}
async function saveConnection() {
  connBusy.value = true
  connMsg.value = null
  testResult.value = null
  try {
    const before = conn.value?.mode
    conn.value = unwrap(await window.api.saveConnection(connInput()))
    connForm.password = ''
    connMsg.value = {
      kind: 'ok',
      text: before === 'local' && conn.value.mode === 'shared'
        ? '已儲存並重新連線。目前連到共用資料庫，之後寫入的資料會先遮罩敏感內容；原本本機資料庫中的歷史資料可在下方「遷移歷史資料」按鈕遷移。'
        : '已儲存並重新連線。'
    }
    await load()
    await loadTransfer()
  } catch (e) {
    connMsg.value = { kind: 'error', text: errorMessage(e) }
  } finally {
    connBusy.value = false
  }
}

// ---- 管理者密碼 ----
const pwForm = reactive({ current: '', next: '', confirm: '' })
const pwMsg = ref<{ kind: 'ok' | 'error'; text: string } | null>(null)
const pwBusy = ref(false)
async function changePassword() {
  pwMsg.value = null
  if (pwForm.next !== pwForm.confirm) {
    pwMsg.value = { kind: 'error', text: '兩次輸入的新密碼不一致' }
    return
  }
  pwBusy.value = true
  try {
    unwrap(await window.api.changeAdminPassword(pwForm.current, pwForm.next))
    Object.assign(pwForm, { current: '', next: '', confirm: '' })
    pwMsg.value = { kind: 'ok', text: '管理者密碼已變更，下次開啟「設定」請使用新密碼。' }
  } catch (e) {
    pwForm.current = ''
    pwMsg.value = { kind: 'error', text: errorMessage(e) }
  } finally {
    pwBusy.value = false
  }
}

// ---- 歷史遷移（FR-15）：本機資料庫 → 共用資料庫 ----
const transfer = ref<TransferStatus | null>(null)
const confirmTransfer = ref(false)
const transferError = ref('')
let offTransfer: (() => void) | undefined
async function loadTransfer() {
  try {
    transfer.value = unwrap(await window.api.getTransferStatus())
  } catch {
    /* 狀態取得失敗時維持原樣 */
  }
}
async function startTransfer() {
  transferError.value = ''
  confirmTransfer.value = false
  try {
    unwrap(await window.api.startTransfer())
    await loadTransfer()
  } catch (e) {
    transferError.value = errorMessage(e)
  }
}
const transferring = computed(() => transfer.value?.state === 'running')
const transferPercent = computed(() => {
  const t = transfer.value
  return t && t.sessionsTotal > 0 ? Math.round((t.sessionsDone / t.sessionsTotal) * 100) : 0
})

// ---- 匯入 ----
const importSources = ref<string[]>([]) // 空陣列＝全部來源
const scan = ref<ScanStatus | null>(null)
const confirmImport = ref(false)
const importError = ref('')
const lastImport = ref<ScanSummary | null>(null)
let offProgress: (() => void) | undefined
let offFinished: (() => void) | undefined

const toDraft = (p: ModelPriceSummary): Draft => ({
  inputPerMtok: String(p.current?.inputPerMtok ?? ''),
  outputPerMtok: String(p.current?.outputPerMtok ?? ''),
  cacheWritePerMtok: String(p.current?.cacheWritePerMtok ?? ''),
  cacheReadPerMtok: String(p.current?.cacheReadPerMtok ?? '')
})

async function load() {
  try {
    const s = unwrap(await window.api.getSettings())
    settings.value = s
    intervalInput.value = s.scanIntervalMinutes
    for (const p of s.prices) drafts[p.model] = toDraft(p)
    scan.value = unwrap(await window.api.getScanStatus())
    loadError.value = ''
  } catch (e) {
    loadError.value = errorMessage(e)
  }
}

async function saveInterval() {
  intervalMsg.value = null
  try {
    const v = unwrap(await window.api.setScanInterval(Number(intervalInput.value)))
    intervalMsg.value = { kind: 'ok', text: `已儲存，下一次掃描將依 ${v} 分鐘的間隔。` }
    await load()
  } catch (e) {
    intervalMsg.value = { kind: 'error', text: errorMessage(e) }
  }
}

const num = (s: string) => (s.trim() === '' ? NaN : Number(s))
const toInput = (model: string, d: Draft): PriceInput => ({
  model,
  inputPerMtok: num(d.inputPerMtok),
  outputPerMtok: num(d.outputPerMtok),
  cacheWritePerMtok: num(d.cacheWritePerMtok),
  cacheReadPerMtok: num(d.cacheReadPerMtok)
})

async function savePrice(model: string, d: Draft) {
  priceMsg.value = null
  try {
    unwrap(await window.api.savePrice(toInput(model, d)))
    priceMsg.value = { kind: 'ok', text: `已儲存「${model}」的單價；歷史資料仍以當時的單價計算。` }
    await load()
  } catch (e) {
    priceMsg.value = { kind: 'error', text: errorMessage(e) }
  }
}

async function addModel() {
  await savePrice(newModel.value, newDraft)
  if (priceMsg.value?.kind === 'ok') {
    newModel.value = ''
    Object.assign(newDraft, { inputPerMtok: '', outputPerMtok: '', cacheWritePerMtok: '', cacheReadPerMtok: '' })
  }
}

async function startImport() {
  importError.value = ''
  confirmImport.value = false
  lastImport.value = null
  try {
    unwrap(await window.api.startImport(importSources.value.length ? [...importSources.value] : undefined))
    scan.value = unwrap(await window.api.getScanStatus())
  } catch (e) {
    importError.value = errorMessage(e)
  }
}

const importing = computed(() => scan.value?.running && scan.value.mode === 'import')
const percent = computed(() => {
  const p = scan.value?.progress
  return p && p.filesTotal > 0 ? Math.round((p.filesDone / p.filesTotal) * 100) : 0
})
const unpriced = computed(() => settings.value?.prices.filter((p) => p.hasUsage && !p.current && !p.pricedAs) ?? [])

useReloadOnDbReady(() => load())

// 資料來源缺口：不需要資料庫就緒；失敗時不顯示（這只是輔助說明，不影響設定功能）
const gaps = ref<SourceGap[]>([])
async function loadGaps() {
  try {
    gaps.value = unwrap(await window.api.getSourceGaps())
  } catch {
    gaps.value = []
  }
}

onMounted(async () => {
  void loadGaps()
  void loadConnection()
  void loadTransfer()
  offTransfer = window.api.onTransferProgress((s) => (transfer.value = s))
  await load()
  offProgress = window.api.onScanProgress((s) => (scan.value = s))
  offFinished = window.api.onScanFinished(async (r) => {
    if (r.error) importError.value = r.error
    else lastImport.value = r.summary ?? null
    scan.value = unwrap(await window.api.getScanStatus())
    await load()
  })
})
onUnmounted(() => {
  offTransfer?.()
  offProgress?.()
  offFinished?.()
})
</script>

<template>
  <section class="settings">
    <h2 class="page-title">設定</h2>
    <div v-if="loadError" class="banner error" data-testid="load-error">{{ loadError }}</div>

    <!-- 資料庫連線：資料庫連不上時也要能修改 -->
    <div class="card block" v-if="conn" data-testid="connection-card">
      <h3>資料庫連線</h3>
      <p class="muted small">
        目前連到：
        <span class="tag" :class="conn.mode === 'shared' ? 'warn' : ''" data-testid="conn-mode">{{ conn.mode === 'shared' ? '共用資料庫' : '本機資料庫' }}</span>
        {{ conn.host }}:{{ conn.port }}／{{ conn.database }}。
        <template v-if="conn.mode === 'shared'">共用資料庫模式下，提問與回應全文、session 標題會在寫入前先遮罩帳號密碼、金鑰、信用卡與個資；畫面只顯示這台電腦與你的帳號的資料。</template>
        <template v-else>本機資料庫保留對話原文（只有你自己看得到）。連線主機為 localhost、127.0.0.1 或 ::1 視為本機。</template>
      </p>
      <div class="form">
        <label>主機<input v-model="connForm.host" data-testid="conn-host" autocomplete="off" /></label>
        <label>連接埠<input v-model.number="connForm.port" type="number" min="1" max="65535" data-testid="conn-port" /></label>
        <label>資料庫<input v-model="connForm.database" data-testid="conn-database" autocomplete="off" /></label>
        <label>帳號<input v-model="connForm.user" data-testid="conn-user" autocomplete="off" /></label>
        <label>密碼
          <input v-model="connForm.password" type="password" autocomplete="new-password" data-testid="conn-password"
                 :placeholder="conn.hasPassword ? '不變更請留白' : ''" />
        </label>
        <label>資料庫升級（migration）
          <select v-model="connForm.migrate" data-testid="conn-migrate">
            <option value="">自動（本機由本程式、共用庫由管理者）</option>
            <option value="auto">由本程式升級（需要設定檔中的管理帳號）</option>
            <option value="never">只檢查版本，由管理者升級</option>
          </select>
        </label>
      </div>
      <div class="row">
        <button class="btn" :disabled="connBusy" data-testid="conn-test" @click="testConnection">測試連線</button>
        <button class="btn primary" :disabled="connBusy" data-testid="conn-save" @click="saveConnection">儲存並重新連線</button>
      </div>
      <div v-if="testResult" class="msg" :class="testResult.ok ? 'ok' : 'error'" data-testid="conn-test-result">{{ testResult.message }}</div>
      <div v-if="connMsg" class="msg" :class="connMsg.kind" data-testid="conn-msg">{{ connMsg.text }}</div>
      <p class="muted small">連線設定（含密碼）儲存在設定檔 <code>{{ conn.configPath }}</code>，該檔案為明文，請限制檔案的存取權限。</p>
    </div>

    <!-- 管理者密碼：存於資料庫（只存雜湊），共用資料庫的使用者共用同一組 -->
    <div class="card block" data-testid="admin-password-card">
      <h3>管理者密碼</h3>
      <p class="muted small">開啟「設定」時需要輸入此密碼。密碼以雜湊形式存於資料庫，共用同一資料庫的使用者共用同一組；尚未變更時使用預設密碼，建議盡快變更。</p>
      <form class="form" @submit.prevent="changePassword">
        <label>目前密碼<input v-model="pwForm.current" type="password" autocomplete="off" data-testid="pw-current" /></label>
        <label>新密碼<input v-model="pwForm.next" type="password" autocomplete="new-password" data-testid="pw-new" /></label>
        <label>確認新密碼<input v-model="pwForm.confirm" type="password" autocomplete="new-password" data-testid="pw-confirm" /></label>
        <div class="row">
          <button type="submit" class="btn primary" :disabled="pwBusy" data-testid="pw-save">變更密碼</button>
        </div>
      </form>
      <div v-if="pwMsg" class="msg" :class="pwMsg.kind" data-testid="pw-msg">{{ pwMsg.text }}</div>
    </div>

    <!-- 歷史遷移：已切換到共用資料庫，且記得原本的本機連線 -->
    <div class="card block" v-if="conn && conn.mode === 'shared' && conn.previousLocal" data-testid="transfer-card">
      <h3>遷移歷史資料到共用資料庫</h3>
      <p class="muted small">
        原本的本機資料庫（{{ conn.previousLocal.host }}:{{ conn.previousLocal.port }}／{{ conn.previousLocal.database }}）中，
        屬於這台電腦與你的帳號的歷史資料，可以遷移到共用資料庫。全文與標題會<strong>先遮罩</strong>敏感資料再寫入；
        本機資料庫不會被修改；可重複執行，不會產生重複資料。
      </p>
      <div v-if="!transferring && !confirmTransfer">
        <button class="btn primary" data-testid="transfer-start" @click="confirmTransfer = true">遷移歷史資料…</button>
      </div>
      <div v-if="confirmTransfer" class="confirm" data-testid="transfer-confirm">
        將把本機資料庫的歷史對話（遮罩後）寫入共用資料庫。確定要遷移嗎？
        <div class="row">
          <button class="btn primary" data-testid="transfer-confirm-yes" @click="startTransfer">確定遷移</button>
          <button class="btn" @click="confirmTransfer = false">取消</button>
        </div>
      </div>
      <div v-if="transferring" class="progress" data-testid="transfer-progress">
        遷移中… {{ transfer?.sessionsDone ?? 0 }} / {{ transfer?.sessionsTotal ?? 0 }} 個 session（已寫入 {{ fmtInt(transfer?.messagesCopied ?? 0) }} 則新訊息）
        <div class="bar"><div class="fill" :style="{ width: transferPercent + '%' }"></div></div>
      </div>
      <div v-if="transfer?.state === 'done'" class="msg ok" data-testid="transfer-result">
        遷移完成：處理 {{ fmtInt(transfer.sessionsDone) }} 個 session，新寫入 {{ fmtInt(transfer.messagesCopied) }} 則訊息。
      </div>
      <div v-if="transfer?.state === 'failed'" class="msg error" data-testid="transfer-failed">遷移失敗：{{ transfer.error }}</div>
      <div v-if="transferError" class="msg error">{{ transferError }}</div>
    </div>

    <!-- 資料來源缺口：Codex／Gemini 的資料為什麼比 Claude 少（只讀取檢查，不會修改你的設定） -->
    <div v-if="gaps.length" class="card block" data-testid="source-gaps">
      <h3>資料來源缺口</h3>
      <p class="muted small">
        不同 Agent 留下的紀錄完整度不同。下列是目前偵測到的差異：<strong>資料沒有記錄，不代表你沒有使用或沒有做</strong>；
        報告會標示「資料不足」，不會因此扣分。這個檢查只讀取本機檔案，不會修改任何設定。
      </p>
      <ul class="gap-list">
        <li v-for="g in gaps" :key="g.code" :class="['gap', g.level]" :data-testid="`gap-${g.code}`">
          <strong>{{ SOURCE_LABELS[g.source] }}</strong>：{{ g.message }}
          <div v-if="g.howTo" class="muted small">{{ g.howTo }}</div>
        </li>
      </ul>
    </div>

    <template v-if="settings">
      <!-- 掃描間隔 -->
      <div class="card block">
        <h3>掃描設定</h3>
        <p class="muted small">
          應用程式會定時讀取 Claude、Codex、Gemini、Antigravity、Copilot 的對話紀錄並存入資料庫。目前設定來源：
          {{ settings.intervalSource === 'user' ? '你在此畫面的設定' : '設定檔／預設值' }}。
        </p>
        <label class="row">
          掃描間隔（分鐘）
          <input
            v-model.number="intervalInput"
            type="number"
            :min="settings.minIntervalMinutes"
            :max="settings.maxIntervalMinutes"
            step="1"
            data-testid="interval-input"
          />
          <button class="btn" data-testid="interval-save" @click="saveInterval">儲存</button>
        </label>
        <div v-if="intervalMsg" class="msg" :class="intervalMsg.kind" data-testid="interval-msg">{{ intervalMsg.text }}</div>
        <dl class="kv small muted">
          <template v-if="settings.sourceDirs?.length">
            <template v-for="d in settings.sourceDirs" :key="`${d.source}|${d.dir}`"><dt>{{ sourceLabel(d.source) }}</dt><dd>{{ d.dir }}</dd></template>
          </template>
          <template v-else><dt>讀取位置</dt><dd>{{ settings.projectsDir }}</dd></template>
          <dt>設定檔</dt>
          <dd>{{ settings.configPath }}（{{ settings.configSource === 'file' ? '已載入' : '找不到，使用預設值' }}）</dd>
        </dl>
      </div>

      <!-- 模型單價 -->
      <div class="card block">
        <h3>模型單價</h3>
        <p class="muted small">
          單位：美元／每百萬 token。費用為依單價推算的<strong>估算值</strong>。修改單價會新增一個版本，
          在修改之前發生的用量仍以當時的單價計算。
        </p>
        <div v-if="settings.pricesReadOnly" class="banner warn" data-testid="prices-readonly">
          目前連線共用資料庫：模型單價與單價對應由 AgentMonitorWeb 管理者統一維護，這裡只能檢視。
        </div>
        <div v-if="unpriced.length" class="banner warn" data-testid="unpriced-warning">
          以下模型已有用量但尚未設定單價，費用不會計入：{{ unpriced.map((p) => p.model).join('、') }}
        </div>
        <div v-if="priceMsg" class="msg" :class="priceMsg.kind" data-testid="price-msg">{{ priceMsg.text }}</div>

        <table class="table" v-if="settings.prices.length">
          <thead>
            <tr><th>模型</th><th>輸入</th><th>輸出</th><th>快取寫入</th><th>快取讀取</th><th></th></tr>
          </thead>
          <tbody>
            <template v-for="p in settings.prices" :key="p.model">
              <tr :data-testid="`price-row-${p.model}`">
                <td>
                  {{ p.model }}
                  <span v-if="!p.current && p.pricedAs" class="tag" :data-testid="`price-alias-${p.model}`">估算：以 {{ p.pricedAs }} 單價</span>
                  <span v-else-if="!p.current" class="tag warn">未設定</span>
                </td>
                <td><input v-model="drafts[p.model].inputPerMtok" class="num" inputmode="decimal" :disabled="settings.pricesReadOnly" /></td>
                <td><input v-model="drafts[p.model].outputPerMtok" class="num" inputmode="decimal" :disabled="settings.pricesReadOnly" /></td>
                <td><input v-model="drafts[p.model].cacheWritePerMtok" class="num" inputmode="decimal" :disabled="settings.pricesReadOnly" /></td>
                <td><input v-model="drafts[p.model].cacheReadPerMtok" class="num" inputmode="decimal" :disabled="settings.pricesReadOnly" /></td>
                <td class="actions">
                  <button v-if="!settings.pricesReadOnly" class="btn" :data-testid="`price-save-${p.model}`" @click="savePrice(p.model, drafts[p.model])">儲存</button>
                  <button v-if="p.history.length > 1" class="btn ghost" @click="showHistory = showHistory === p.model ? null : p.model">
                    歷史（{{ p.history.length }}）
                  </button>
                </td>
              </tr>
              <tr v-if="showHistory === p.model" class="history">
                <td colspan="6">
                  <div v-for="h in p.history" :key="h.id" class="small muted">
                    {{ h.effectiveFrom.startsWith('1970') ? '最早起' : fmtDateTime(h.effectiveFrom) + ' 起' }}：
                    輸入 {{ h.inputPerMtok }}、輸出 {{ h.outputPerMtok }}、快取寫入 {{ h.cacheWritePerMtok }}、快取讀取 {{ h.cacheReadPerMtok }}
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
        <p v-else class="muted small">目前還沒有任何模型。資料匯入後，出現過的模型會自動列在這裡；也可以先手動新增。</p>

        <h4 v-if="!settings.pricesReadOnly">新增模型單價</h4>
        <div v-if="!settings.pricesReadOnly" class="row wrap">
          <input v-model="newModel" placeholder="模型名稱" data-testid="new-model" />
          <input v-model="newDraft.inputPerMtok" class="num" placeholder="輸入" />
          <input v-model="newDraft.outputPerMtok" class="num" placeholder="輸出" />
          <input v-model="newDraft.cacheWritePerMtok" class="num" placeholder="快取寫入" />
          <input v-model="newDraft.cacheReadPerMtok" class="num" placeholder="快取讀取" />
          <button class="btn" data-testid="new-model-save" @click="addModel">新增</button>
        </div>
      </div>

      <!-- 匯入 -->
      <div class="card block">
        <h3>匯入歷史資料</h3>
        <p class="muted small">
          首次啟動時，應用程式<strong>不會</strong>自動匯入既有的歷史對話，只會記錄當時的位置，之後新增的內容才會持續匯入
          {{ scan?.baselineDoneAt ? `（基準線建立於 ${fmtDateTime(scan.baselineDoneAt)}）` : '' }}。
          如果需要把過去的對話也納入統計，請在這裡手動匯入。重複匯入不會產生重複資料。
        </p>

        <fieldset class="sources" v-if="!importing">
          <legend class="small muted">要匯入的 Agent（都不勾選＝全部）</legend>
          <label v-for="id in SOURCE_IDS" :key="id" class="check">
            <input type="checkbox" :value="id" v-model="importSources" :data-testid="`import-src-${id}`" />{{ SOURCE_LABELS[id] }}
          </label>
        </fieldset>
        <div v-if="!importing && !confirmImport">
          <button class="btn primary" data-testid="import-start" :disabled="scan?.running" @click="confirmImport = true">匯入歷史資料…</button>
          <span v-if="scan?.running && scan.mode === 'incremental'" class="muted small">　定時掃描進行中，請稍後再試。</span>
        </div>
        <div v-if="confirmImport" class="confirm" data-testid="import-confirm">
          將讀取{{ importSources.length ? importSources.map(sourceLabel).join('、') : '所有 Agent' }}的對話紀錄（含提問與回應全文）並存入資料庫
          （{{ conn?.mode === 'shared' ? '共用資料庫：寫入前會遮罩敏感資料' : '本機資料庫：保留原文，資料庫不加密' }}；指令與工具參數一律遮罩，且不回補啟用前的紀錄）。確定要匯入嗎？
          <div class="row">
            <button class="btn primary" data-testid="import-confirm-yes" @click="startImport">確定匯入</button>
            <button class="btn" @click="confirmImport = false">取消</button>
          </div>
        </div>

        <div v-if="importing" class="progress" data-testid="import-progress">
          匯入中… {{ scan?.progress?.filesDone ?? 0 }} / {{ scan?.progress?.filesTotal ?? 0 }} 個檔案
          （已新增 {{ fmtInt(scan?.progress?.messagesNew ?? 0) }} 則訊息）
          <div class="bar"><div class="fill" :style="{ width: percent + '%' }"></div></div>
        </div>

        <div v-if="importError" class="msg error" data-testid="import-error">{{ importError }}</div>

        <div v-if="lastImport" class="msg ok" data-testid="import-result">
          匯入完成：處理 {{ lastImport.filesTotal }} 個檔案，新增 {{ fmtInt(lastImport.stats.messagesNew) }} 則訊息
          （其中提問 {{ fmtInt(lastImport.stats.promptsNew) }} 則），
          成功 {{ lastImport.filesTotal - lastImport.filesFailed }} 個、失敗 {{ lastImport.filesFailed }} 個，
          略過損毀行 {{ fmtInt(lastImport.stats.invalidLines) }} 行，耗時 {{ (lastImport.durationMs / 1000).toFixed(1) }} 秒。
          <ul v-if="lastImport.errors.length" class="small">
            <li v-for="er in lastImport.errors.slice(0, 5)" :key="er.file">{{ er.file }}：{{ er.message }}</li>
          </ul>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.block { margin-bottom: 16px; }
.gap-list { margin: 8px 0 0; padding-left: 18px; }
.gap { margin-bottom: 8px; }
.gap.attention { color: var(--warn, #b26a00); }
h4 { margin: 16px 0 8px; font-size: 14px; }
.small { font-size: 13px; }
.row { display: flex; align-items: center; gap: 8px; margin: 8px 0; }
.row.wrap { flex-wrap: wrap; }
input.num { width: 90px; text-align: right; }
.table td.actions { white-space: nowrap; }
.history td { background: color-mix(in srgb, var(--accent) 6%, transparent); }
.confirm { padding: 12px; border: 1px solid var(--border); border-radius: 6px; font-size: 14px; }
.progress .bar { height: 8px; background: var(--border); border-radius: 4px; margin-top: 6px; overflow: hidden; }
.progress .fill { height: 100%; background: var(--accent); transition: width 0.2s; }
.form { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 16px; margin: 10px 0; }
.form label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.sources { border: 0; padding: 0; margin: 0 0 10px; display: flex; flex-wrap: wrap; gap: 4px 16px; }
.sources legend { padding: 0; margin-bottom: 4px; }
.check { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; }
.kv { display: grid; grid-template-columns: 90px 1fr; gap: 4px 12px; margin: 8px 0 0; }
.kv dt { font-weight: 600; }
.kv dd { margin: 0; word-break: break-all; }
</style>
