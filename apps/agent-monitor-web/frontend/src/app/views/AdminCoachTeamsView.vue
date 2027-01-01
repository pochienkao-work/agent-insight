<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { adminApi, coachAdminApi } from '../admin-api'
import { errorMessage } from '../api'
import { fmtDateTime, fmtInt } from '../format'
import type { AdminUser, CoachAccessEntry, CoachMember, CoachTeam, CoachUnmapped } from '../../shared/web'

const teams = ref<CoachTeam[]>([])
const users = ref<AdminUser[]>([])
const unmapped = ref<CoachUnmapped[]>([])
const log = ref<CoachAccessEntry[]>([])
const members = ref<CoachMember[]>([])
const selectedId = ref<number | null>(null)
const selected = computed(() => teams.value.find((t) => t.id === selectedId.value) ?? null)

const error = ref('')
const actionError = ref('')
const notice = ref('')
const busy = ref(false)
const loaded = ref(false)

async function loadMembers() {
  members.value = selectedId.value === null ? [] : (await coachAdminApi.members(selectedId.value)).members
}

async function load() {
  try {
    const [t, u, un, l] = await Promise.all([coachAdminApi.teams(), adminApi.users(), coachAdminApi.unmapped(), coachAdminApi.accessLog(50)])
    teams.value = t
    users.value = u
    unmapped.value = un
    log.value = l
    if (selectedId.value === null || !t.some((x) => x.id === selectedId.value)) selectedId.value = t[0]?.id ?? null
    await loadMembers()
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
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

// ---- 團隊 ----
const newName = ref('')
const newDesc = ref('')
async function createTeam() {
  if (!newName.value.trim()) {
    actionError.value = '請輸入團隊名稱'
    return
  }
  const name = newName.value.trim()
  const ok = await run(() => coachAdminApi.createTeam({ name, description: newDesc.value.trim() }), `已建立團隊「${name}」`)
  if (ok) newName.value = newDesc.value = ''
}
function toggleActive(t: CoachTeam) {
  return run(() => coachAdminApi.updateTeam(t.id, { isActive: !t.isActive }), t.isActive ? `已停用「${t.name}」（歷史保留）` : `已啟用「${t.name}」`)
}
async function selectTeam(id: number) {
  selectedId.value = id
  try {
    await loadMembers()
  } catch (e) {
    actionError.value = errorMessage(e)
  }
}

// ---- 成員（含歷史） ----
const addUserId = ref('')
const addFrom = ref('')
async function addMember() {
  const t = selected.value
  const uid = Number(addUserId.value)
  if (!t || !uid) {
    actionError.value = '請先選擇團隊與使用者'
    return
  }
  const ok = await run(() => coachAdminApi.addMember(t.id, uid, addFrom.value), '已加入成員')
  if (ok) addUserId.value = addFrom.value = ''
}
const endDates = ref<Record<number, string>>({})
function endMember(m: CoachMember) {
  const t = selected.value
  if (!t) return
  return run(() => coachAdminApi.endMember(t.id, m.id, endDates.value[m.id]), `已結束 ${m.subjectCode} 的成員期間（歷史保留）`)
}

const ACTION_LABELS: Record<string, string> = {
  'subject.identity': '檢視個人身分概況',
  'team.create': '建立團隊',
  'team.update': '修改團隊',
  'team.member.add': '加入成員',
  'team.member.end': '結束成員期間'
}
const actionLabel = (a: string) => ACTION_LABELS[a] ?? a
</script>

<template>
  <h2 class="page-title">團隊與身分管理</h2>
  <p class="muted lead">
    Agent Coaching 以「Web 使用者」為評分單位，合併其全部電腦與帳號的資料。團隊用於彙總報告；成員異動會保留歷史（生效日／結束日），不會被覆寫。
    對外的報告與稽核一律使用去識別化代號。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>
  <div v-if="actionError" class="msg error" role="alert" data-testid="action-error">{{ actionError }}</div>

  <div class="card block">
    <h3>團隊</h3>
    <table v-if="teams.length" class="table" data-testid="team-table">
      <thead><tr><th>名稱</th><th>說明</th><th class="r">目前成員</th><th>狀態</th><th class="r">操作</th></tr></thead>
      <tbody>
        <tr v-for="t in teams" :key="t.id" :class="{ sel: t.id === selectedId }" :data-testid="`team-row-${t.id}`">
          <td>{{ t.name }}</td>
          <td class="muted">{{ t.description || '—' }}</td>
          <td class="r">{{ fmtInt(t.currentMembers) }}</td>
          <td><span class="tag" :class="{ warn: !t.isActive }">{{ t.isActive ? '啟用' : '已停用' }}</span></td>
          <td class="r">
            <button class="btn" data-testid="team-select" @click="selectTeam(t.id)">成員</button>
            <button class="btn" :disabled="busy" data-testid="team-toggle" @click="toggleActive(t)">{{ t.isActive ? '停用' : '啟用' }}</button>
          </td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="loaded" class="muted" data-testid="team-empty">還沒有任何團隊。</div>
    <form class="addrow" data-testid="team-form" @submit.prevent="createTeam">
      <input v-model="newName" placeholder="團隊名稱" aria-label="團隊名稱" data-testid="team-name" />
      <input v-model="newDesc" placeholder="說明（選填）" aria-label="團隊說明" data-testid="team-desc" />
      <button type="submit" class="btn primary" :disabled="busy" data-testid="team-create">新增團隊</button>
    </form>
  </div>

  <div class="card block">
    <h3>成員與歷史<span v-if="selected">：{{ selected.name }}</span></h3>
    <template v-if="selected">
      <table v-if="members.length" class="table" data-testid="member-table">
        <thead><tr><th>代號</th><th>使用者</th><th>生效日</th><th>結束日（不含）</th><th class="r">操作</th></tr></thead>
        <tbody>
          <tr v-for="m in members" :key="m.id" :data-testid="`member-row-${m.id}`">
            <td><code>{{ m.subjectCode }}</code></td>
            <td>{{ m.displayName || m.account }}（{{ m.account }}）</td>
            <td>{{ m.validFrom }}</td>
            <td>{{ m.validTo ?? '—' }} <span v-if="m.isCurrent" class="tag">目前有效</span></td>
            <td class="r">
              <template v-if="m.validTo === null">
                <input v-model="endDates[m.id]" type="date" :aria-label="`結束日 ${m.account}`" data-testid="member-end-date" />
                <button class="btn" :disabled="busy" data-testid="member-end" @click="endMember(m)">結束期間</button>
              </template>
              <span v-else class="muted">已結束</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-else class="muted" data-testid="member-empty">這個團隊還沒有任何成員紀錄。</div>
      <form class="addrow" data-testid="member-form" @submit.prevent="addMember">
        <select v-model="addUserId" aria-label="加入使用者" data-testid="member-user">
          <option value="">選擇使用者…</option>
          <option v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.displayName || u.account }}（{{ u.account }}）</option>
        </select>
        <input v-model="addFrom" type="date" aria-label="生效日" data-testid="member-from" />
        <button type="submit" class="btn primary" :disabled="busy || !selected.isActive" data-testid="member-add">加入成員</button>
        <span class="muted small">生效日留空＝今天</span>
      </form>
    </template>
    <div v-else-if="loaded" class="muted">請先建立或選擇一個團隊。</div>
  </div>

  <div class="card block">
    <h3>未對應的電腦與帳號</h3>
    <p class="muted small">這些資料尚未對應任何 Web 使用者，<strong>不納入個人評分</strong>。請至「電腦與帳號對應」指派。</p>
    <table v-if="unmapped.length" class="table" data-testid="unmapped-table">
      <thead><tr><th>電腦名稱</th><th>電腦帳號</th><th class="r">session</th><th>來源</th><th>最後活動</th></tr></thead>
      <tbody>
        <tr v-for="u in unmapped" :key="`${u.hostname}|${u.osUser}`">
          <td>{{ u.hostname }}</td><td>{{ u.osUser }}</td><td class="r">{{ fmtInt(u.sessions) }}</td>
          <td>{{ u.sources.join('、') }}</td><td>{{ fmtDateTime(u.lastSeen) }}</td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="loaded" class="muted" data-testid="unmapped-empty">所有出現過的電腦與帳號都已對應。</div>
  </div>

  <div class="card block">
    <h3>存取與異動稽核（最近 50 筆）</h3>
    <p class="muted small">個人層級資料的每次存取（含被拒絕）與團隊異動都會記錄；只顯示代號，不含對話內容。</p>
    <table v-if="log.length" class="table" data-testid="log-table">
      <thead><tr><th>時間</th><th>操作者</th><th>動作</th><th>對象代號</th><th>結果</th></tr></thead>
      <tbody>
        <tr v-for="e in log" :key="e.id">
          <td>{{ fmtDateTime(e.at) }}</td>
          <td>{{ e.actor }}</td>
          <td>{{ actionLabel(e.action) }}</td>
          <td><code v-if="e.subjectCode">{{ e.subjectCode }}</code><span v-else class="muted">—</span></td>
          <td><span class="tag" :class="{ warn: !e.allowed }">{{ e.allowed ? '允許' : '拒絕' }}</span></td>
        </tr>
      </tbody>
    </table>
    <div v-else-if="loaded" class="muted" data-testid="log-empty">尚無紀錄。</div>
  </div>
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; margin-top: 0; }
.block { margin-bottom: 12px; }
.addrow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; }
.table .btn { margin-left: 6px; padding: 3px 10px; }
.table tr.sel td { background: var(--accent-soft); }
code { font-size: 12px; }
</style>
