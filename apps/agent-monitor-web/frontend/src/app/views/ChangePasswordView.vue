<script setup lang="ts">
import { ref } from 'vue'
import { errorMessage } from '../api'
import { changePassword } from '../session'

const MIN = 4
const MAX = 128
const current = ref('')
const next = ref('')
const confirm = ref('')
const error = ref('')
const ok = ref(false)
const busy = ref(false)

function validate(): string {
  if (!current.value) return '請輸入目前密碼'
  if (next.value.length < MIN || next.value.length > MAX) return `新密碼長度必須在 ${MIN} 到 ${MAX} 個字元之間`
  if (next.value === current.value) return '新密碼不可與目前密碼相同'
  if (next.value !== confirm.value) return '兩次輸入的新密碼不一致'
  return ''
}

async function submit() {
  if (busy.value) return
  ok.value = false
  error.value = validate()
  if (error.value) return
  busy.value = true
  try {
    await changePassword(current.value, next.value)
    ok.value = true
    current.value = next.value = confirm.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <h2 class="page-title">變更密碼</h2>
  <form class="card form" data-testid="password-form" @submit.prevent="submit">
    <label class="field"><span>目前密碼</span><input v-model="current" type="password" autocomplete="current-password" data-testid="pw-current" /></label>
    <label class="field"><span>新密碼</span><input v-model="next" type="password" autocomplete="new-password" data-testid="pw-new" /></label>
    <label class="field"><span>再次輸入新密碼</span><input v-model="confirm" type="password" autocomplete="new-password" data-testid="pw-confirm" /></label>
    <div v-if="error" class="msg error" role="alert" data-testid="pw-error">{{ error }}</div>
    <div v-if="ok" class="msg ok" role="status" data-testid="pw-ok">密碼已變更。</div>
    <div><button type="submit" class="btn primary" :disabled="busy" data-testid="pw-submit">變更密碼</button></div>
  </form>
</template>

<style scoped>
.form { max-width: 420px; display: flex; flex-direction: column; gap: 12px; }
.field { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 600; }
.field input { width: 100%; }
</style>
