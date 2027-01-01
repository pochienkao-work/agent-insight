<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { adminApi, validateAccount, validatePassword } from '../admin-api'
import { errorMessage } from '../api'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import { fmtDateTime } from '../format'
import type { AdminUser } from '../../shared/web'

const BUILTIN = 'admin'
const users = ref<AdminUser[]>([])
const error = ref('')
const notice = ref('')
const loaded = ref(false)
const busy = ref(false)

const isBuiltin = (u: AdminUser) => u.account.toLowerCase() === BUILTIN

async function load() {
  try {
    users.value = await adminApi.users()
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
}
onMounted(load)

// 對話框：同一時間只開一個
type Dialog =
  | { kind: 'create' }
  | { kind: 'edit'; user: AdminUser }
  | { kind: 'reset'; user: AdminUser }
  | { kind: 'delete'; user: AdminUser }
  | { kind: 'toggle'; user: AdminUser }
const dialog = ref<Dialog | null>(null)
const formError = ref('')

const fAccount = ref('')
const fName = ref('')
const fPassword = ref('')
const fActive = ref(true)

function open(d: Dialog) {
  dialog.value = d
  formError.value = ''
  notice.value = ''
  fAccount.value = ''
  fName.value = d.kind === 'edit' ? d.user.displayName : ''
  fPassword.value = ''
  fActive.value = d.kind === 'edit' ? d.user.isActive : true
}
function close() {
  dialog.value = null
  formError.value = ''
}

async function run(action: () => Promise<unknown>, done: string) {
  if (busy.value) return
  busy.value = true
  formError.value = ''
  try {
    await action()
    notice.value = done
    close()
    await load()
  } catch (e) {
    formError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}

function submitCreate() {
  const err = validateAccount(fAccount.value) || validatePassword(fPassword.value)
  if (err) {
    formError.value = err
    return
  }
  void run(
    () => adminApi.createUser({ account: fAccount.value.trim(), displayName: fName.value.trim(), password: fPassword.value }),
    `已新增使用者 ${fAccount.value.trim()}，請把初始密碼告知本人，並請其登入後自行變更。`
  )
}
function submitEdit() {
  const d = dialog.value
  if (d?.kind !== 'edit') return
  const body: { displayName: string; isActive?: boolean } = { displayName: fName.value.trim() }
  if (!isBuiltin(d.user)) body.isActive = fActive.value
  void run(() => adminApi.updateUser(d.user.id, body), `已更新 ${d.user.account}`)
}
function submitReset() {
  const d = dialog.value
  if (d?.kind !== 'reset') return
  const err = validatePassword(fPassword.value)
  if (err) {
    formError.value = err
    return
  }
  void run(() => adminApi.resetPassword(d.user.id, fPassword.value), `已重設 ${d.user.account} 的密碼，其既有的登入會立即失效。`)
}
function confirmDelete() {
  const d = dialog.value
  if (d?.kind !== 'delete') return
  void run(() => adminApi.deleteUser(d.user.id), `已刪除使用者 ${d.user.account}`)
}
function confirmToggle() {
  const d = dialog.value
  if (d?.kind !== 'toggle') return
  void run(() => adminApi.updateUser(d.user.id, { isActive: !d.user.isActive }), `已${d.user.isActive ? '停用' : '啟用'} ${d.user.account}`)
}

const deleteMessage = computed(() => {
  const d = dialog.value
  if (d?.kind !== 'delete') return ''
  const n = d.user.machines.length
  return `確定要刪除使用者「${d.user.account}」嗎？${n ? `其 ${n} 組電腦與帳號的對應也會一併刪除（AgentMonitor 的資料不受影響）。` : ''}此操作無法復原。`
})
const toggleMessage = computed(() => {
  const d = dialog.value
  if (d?.kind !== 'toggle') return ''
  return d.user.isActive
    ? `停用後「${d.user.account}」將無法登入，目前的登入也會失效。確定要停用嗎？`
    : `確定要啟用「${d.user.account}」嗎？`
})
</script>

<template>
  <div class="head">
    <h2 class="page-title">使用者管理</h2>
    <button class="btn primary" data-testid="user-create" @click="open({ kind: 'create' })">新增使用者</button>
  </div>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>

  <div class="card">
    <table v-if="users.length" class="table" data-testid="user-table">
      <thead>
        <tr><th>帳號</th><th>顯示名稱</th><th>角色</th><th>狀態</th><th>對應的電腦／帳號</th><th>建立時間</th><th class="r">操作</th></tr>
      </thead>
      <tbody>
        <tr v-for="u in users" :key="u.id" :data-testid="`user-row-${u.account}`">
          <td><strong>{{ u.account }}</strong><span v-if="isBuiltin(u)" class="tag" title="內建帳號，不可刪除或停用">內建</span></td>
          <td>{{ u.displayName || '—' }}</td>
          <td>{{ u.role === 'admin' ? '系統管理者' : '一般使用者' }}</td>
          <td><span class="tag" :class="{ warn: !u.isActive }" data-testid="user-status">{{ u.isActive ? '啟用' : '停用' }}</span></td>
          <td>
            <template v-if="u.machines.length">
              <span v-for="m in u.machines" :key="m.id" class="chip">{{ m.hostname }}／{{ m.osUser }}</span>
            </template>
            <span v-else class="muted">尚未對應</span>
            <router-link class="small-link" :to="{ path: '/admin/machines', query: { user: String(u.id) } }">管理對應</router-link>
          </td>
          <td>{{ fmtDateTime(u.createdAt) }}</td>
          <td class="r actions-cell">
            <button class="btn" data-testid="user-edit" @click="open({ kind: 'edit', user: u })">編輯</button>
            <button class="btn" data-testid="user-reset" @click="open({ kind: 'reset', user: u })">重設密碼</button>
            <template v-if="!isBuiltin(u)">
              <button class="btn" data-testid="user-toggle" @click="open({ kind: 'toggle', user: u })">{{ u.isActive ? '停用' : '啟用' }}</button>
              <button class="btn" data-testid="user-delete" @click="open({ kind: 'delete', user: u })">刪除</button>
            </template>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="loaded" class="muted" data-testid="user-empty">尚無使用者。</div>
  </div>

  <!-- 新增 -->
  <div v-if="dialog?.kind === 'create'" class="modal-backdrop" @click.self="close">
    <form class="modal card" role="dialog" aria-modal="true" aria-labelledby="create-title" data-testid="create-dialog" @submit.prevent="submitCreate">
      <h3 id="create-title">新增使用者</h3>
      <label class="field"><span>帳號</span><input v-model="fAccount" autocomplete="off" data-testid="create-account" /></label>
      <label class="field"><span>顯示名稱（選填）</span><input v-model="fName" maxlength="100" data-testid="create-name" /></label>
      <label class="field"><span>初始密碼</span><input v-model="fPassword" type="password" autocomplete="new-password" data-testid="create-password" /></label>
      <p class="muted small">請把初始密碼告知本人，使用者登入後可自行變更密碼。</p>
      <div v-if="formError" class="msg error" role="alert" data-testid="form-error">{{ formError }}</div>
      <div class="actions">
        <button type="button" class="btn" @click="close">取消</button>
        <button type="submit" class="btn primary" :disabled="busy" data-testid="create-submit">新增</button>
      </div>
    </form>
  </div>

  <!-- 編輯 -->
  <div v-if="dialog?.kind === 'edit'" class="modal-backdrop" @click.self="close">
    <form class="modal card" role="dialog" aria-modal="true" data-testid="edit-dialog" @submit.prevent="submitEdit">
      <h3>編輯 {{ dialog.user.account }}</h3>
      <label class="field"><span>顯示名稱</span><input v-model="fName" maxlength="100" data-testid="edit-name" /></label>
      <label v-if="!isBuiltin(dialog.user)" class="check"><input v-model="fActive" type="checkbox" data-testid="edit-active" />啟用（取消勾選則無法登入）</label>
      <p v-else class="muted small">內建的 admin 帳號不可停用或刪除。</p>
      <div v-if="formError" class="msg error" role="alert" data-testid="form-error">{{ formError }}</div>
      <div class="actions">
        <button type="button" class="btn" @click="close">取消</button>
        <button type="submit" class="btn primary" :disabled="busy" data-testid="edit-submit">儲存</button>
      </div>
    </form>
  </div>

  <!-- 重設密碼 -->
  <div v-if="dialog?.kind === 'reset'" class="modal-backdrop" @click.self="close">
    <form class="modal card" role="dialog" aria-modal="true" data-testid="reset-dialog" @submit.prevent="submitReset">
      <h3>重設 {{ dialog.user.account }} 的密碼</h3>
      <label class="field"><span>新密碼</span><input v-model="fPassword" type="password" autocomplete="new-password" data-testid="reset-password" /></label>
      <p class="muted small">設定後請把新密碼告知本人；該使用者目前的登入會立即失效。</p>
      <div v-if="formError" class="msg error" role="alert" data-testid="form-error">{{ formError }}</div>
      <div class="actions">
        <button type="button" class="btn" @click="close">取消</button>
        <button type="submit" class="btn primary" :disabled="busy" data-testid="reset-submit">重設</button>
      </div>
    </form>
  </div>

  <ConfirmDialog
    v-if="dialog?.kind === 'delete'"
    title="刪除使用者"
    :message="deleteMessage"
    confirm-text="刪除"
    danger
    :busy="busy"
    @confirm="confirmDelete"
    @cancel="close"
  />
  <ConfirmDialog
    v-if="dialog?.kind === 'toggle'"
    :title="dialog.user.isActive ? '停用使用者' : '啟用使用者'"
    :message="toggleMessage"
    :confirm-text="dialog.user.isActive ? '停用' : '啟用'"
    :busy="busy"
    @confirm="confirmToggle"
    @cancel="close"
  />
  <div v-if="formError && (dialog?.kind === 'delete' || dialog?.kind === 'toggle')" class="msg error banner-error" role="alert" data-testid="form-error">{{ formError }}</div>
</template>

<style scoped>
.head { display: flex; justify-content: space-between; align-items: baseline; }
.field { display: flex; flex-direction: column; gap: 4px; margin: 8px 0; font-size: 13px; font-weight: 600; }
.field input { width: 100%; }
.check { display: flex; align-items: center; gap: 8px; margin: 10px 0; font-size: 13px; }
.small { font-size: 12px; }
.chip { display: inline-block; margin: 0 6px 4px 0; padding: 0 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent-text); font-size: 12px; white-space: nowrap; }
.small-link { font-size: 12px; margin-left: 4px; white-space: nowrap; }
.tag { margin-left: 6px; }
.actions-cell { white-space: nowrap; }
.actions-cell .btn { margin-left: 6px; padding: 3px 10px; }
.banner-error { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 60; }
</style>
