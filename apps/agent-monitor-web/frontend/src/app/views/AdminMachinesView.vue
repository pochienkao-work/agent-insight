<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { adminApi, validateName } from '../admin-api'
import { errorMessage } from '../api'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { fmtDateTime, fmtInt } from '../format'
import type { AdminMachine, AdminUser, KnownMachine } from '../../shared/web'

const route = useRoute()
const users = ref<AdminUser[]>([])
const known = ref<KnownMachine[]>([])
const error = ref('')
const notice = ref('')
const actionError = ref('')
const busy = ref(false)
const loaded = ref(false)

const selectedId = ref<number | null>(null)
const selected = computed(() => users.value.find((u) => u.id === selectedId.value) ?? null)

async function load() {
  try {
    const [u, k] = await Promise.all([adminApi.users(), adminApi.knownMachines()])
    users.value = u
    known.value = k
    error.value = ''
    if (selectedId.value === null || !u.some((x) => x.id === selectedId.value)) {
      const q = Number(route.query.user)
      selectedId.value = u.some((x) => x.id === q) ? q : (u[0]?.id ?? null)
    }
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
}
onMounted(load)
watch(() => route.query.user, () => {
  const q = Number(route.query.user)
  if (users.value.some((x) => x.id === q)) selectedId.value = q
})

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

// ---- 新增 ----
const newHost = ref('')
const newOsUser = ref('')
async function add() {
  const u = selected.value
  if (!u) return
  const err = validateName(newHost.value, '電腦名稱') || validateName(newOsUser.value, '電腦帳號')
  if (err) {
    actionError.value = err
    return
  }
  const ok = await run(() => adminApi.addMachine(u.id, newHost.value.trim(), newOsUser.value.trim()), `已為 ${u.account} 新增對應`)
  if (ok) newHost.value = newOsUser.value = ''
}

// ---- 編輯 ----
const editing = ref<AdminMachine | null>(null)
const editHost = ref('')
const editOsUser = ref('')
function startEdit(m: AdminMachine) {
  editing.value = m
  editHost.value = m.hostname
  editOsUser.value = m.osUser
  actionError.value = ''
}
async function saveEdit() {
  const m = editing.value
  if (!m) return
  const err = validateName(editHost.value, '電腦名稱') || validateName(editOsUser.value, '電腦帳號')
  if (err) {
    actionError.value = err
    return
  }
  const ok = await run(() => adminApi.updateMachine(m.id, editHost.value.trim(), editOsUser.value.trim()), '已更新對應')
  if (ok) editing.value = null
}

// ---- 刪除 ----
const deleting = ref<AdminMachine | null>(null)
async function confirmDelete() {
  const m = deleting.value
  if (!m) return
  const ok = await run(() => adminApi.deleteMachine(m.id), `已刪除對應 ${m.hostname}／${m.osUser}`)
  if (ok) deleting.value = null
}

// ---- 資料庫已出現的（電腦, 帳號）：快速指派 ----
const assignTo = ref<Record<string, string>>({})
const keyOf = (k: KnownMachine) => `${k.hostname.toLowerCase()}|${k.osUser.toLowerCase()}`
const unmappedFirst = computed(() => [...known.value].sort((a, b) => Number(!!a.owner) - Number(!!b.owner)))
async function assign(k: KnownMachine) {
  const uid = Number(assignTo.value[keyOf(k)])
  const u = users.value.find((x) => x.id === uid)
  if (!u) {
    actionError.value = '請先選擇要對應的使用者'
    return
  }
  await run(() => adminApi.addMachine(u.id, k.hostname, k.osUser), `已把 ${k.hostname}／${k.osUser} 對應給 ${u.account}`)
}
</script>

<template>
  <h2 class="page-title">電腦與帳號對應</h2>
  <p class="muted lead">一般使用者只能查詢「自己對應的電腦名稱與電腦帳號」所產生的資料。一個使用者可有多組對應；同一組（電腦, 帳號）只能對應給一位使用者（不分大小寫）。</p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>
  <div v-if="actionError" class="msg error" role="alert" data-testid="action-error">{{ actionError }}</div>

  <div class="card block">
    <h3>使用者的對應</h3>
    <label class="pick">使用者
      <select v-model="selectedId" data-testid="user-select">
        <option v-for="u in users" :key="u.id" :value="u.id">{{ u.displayName || u.account }}（{{ u.account }}）</option>
      </select>
    </label>

    <template v-if="selected">
      <table v-if="selected.machines.length" class="table" data-testid="machine-table">
        <thead><tr><th>電腦名稱</th><th>電腦帳號</th><th class="r">操作</th></tr></thead>
        <tbody>
          <tr v-for="m in selected.machines" :key="m.id" :data-testid="`machine-row-${m.id}`">
            <template v-if="editing?.id === m.id">
              <td><input v-model="editHost" data-testid="edit-host" /></td>
              <td><input v-model="editOsUser" data-testid="edit-osuser" /></td>
              <td class="r">
                <button class="btn primary" :disabled="busy" data-testid="edit-save" @click="saveEdit">儲存</button>
                <button class="btn" data-testid="edit-cancel" @click="editing = null">取消</button>
              </td>
            </template>
            <template v-else>
              <td>{{ m.hostname }}</td>
              <td>{{ m.osUser }}</td>
              <td class="r">
                <button class="btn" data-testid="machine-edit" @click="startEdit(m)">編輯</button>
                <button class="btn" data-testid="machine-delete" @click="deleting = m">刪除</button>
              </td>
            </template>
          </tr>
        </tbody>
      </table>
      <div v-else class="muted" data-testid="machine-empty">這位使用者尚未對應任何電腦與帳號，因此目前查不到任何資料。</div>

      <form class="addrow" data-testid="machine-add-form" @submit.prevent="add">
        <input v-model="newHost" list="known-hosts" placeholder="電腦名稱" aria-label="電腦名稱" data-testid="add-host" />
        <input v-model="newOsUser" list="known-osusers" placeholder="電腦帳號" aria-label="電腦帳號" data-testid="add-osuser" />
        <button type="submit" class="btn primary" :disabled="busy" data-testid="add-submit">新增對應</button>
        <datalist id="known-hosts"><option v-for="h in [...new Set(known.map((k) => k.hostname))]" :key="h" :value="h" /></datalist>
        <datalist id="known-osusers"><option v-for="o in [...new Set(known.map((k) => k.osUser))]" :key="o" :value="o" /></datalist>
      </form>
    </template>
    <div v-else-if="loaded" class="muted">請先到「使用者管理」建立使用者。</div>
  </div>

  <div class="card block">
    <h3>資料庫中出現過的電腦與帳號</h3>
    <p class="muted small">來自各電腦上 AgentMonitor 回報的紀錄；尚未對應者排在前面，可直接指派給使用者。</p>
    <table v-if="known.length" class="table" data-testid="known-table">
      <thead><tr><th>電腦名稱</th><th>電腦帳號</th><th class="r">session</th><th>最後活動</th><th>目前對應</th><th>指派給</th></tr></thead>
      <tbody>
        <tr v-for="k in unmappedFirst" :key="keyOf(k)" :data-testid="`known-${k.hostname}-${k.osUser}`">
          <td>{{ k.hostname }}</td>
          <td>{{ k.osUser }}</td>
          <td class="r">{{ fmtInt(k.sessions) }}</td>
          <td>{{ fmtDateTime(k.lastSeen) }}</td>
          <td>
            <span v-if="k.owner" class="chip">{{ k.owner }}</span>
            <span v-else class="tag warn" data-testid="known-unmapped">尚未對應</span>
          </td>
          <td>
            <template v-if="!k.owner">
              <select v-model="assignTo[keyOf(k)]" :aria-label="`指派 ${k.hostname}／${k.osUser}`" data-testid="assign-select">
                <option value="">選擇使用者…</option>
                <option v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.account }}</option>
              </select>
              <button class="btn" :disabled="busy" data-testid="assign-submit" @click="assign(k)">指派</button>
            </template>
            <span v-else class="muted">—</span>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="loaded" class="muted" data-testid="known-empty">資料庫中還沒有任何紀錄。</div>
  </div>

  <ConfirmDialog
    v-if="deleting"
    title="刪除對應"
    :message="`確定要刪除對應「${deleting.hostname}／${deleting.osUser}」嗎？刪除後該使用者將查詢不到這組電腦與帳號的資料（AgentMonitor 的資料不受影響）。`"
    confirm-text="刪除"
    danger
    :busy="busy"
    @confirm="confirmDelete"
    @cancel="deleting = null"
  />
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; margin-top: 0; }
.block { margin-bottom: 12px; }
.pick { display: inline-flex; align-items: center; gap: 8px; margin-bottom: 12px; font-size: 13px; font-weight: 600; }
.addrow { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.chip { display: inline-block; padding: 0 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-text); font-size: 12px; }
.table .btn { margin-left: 6px; padding: 3px 10px; }
</style>
