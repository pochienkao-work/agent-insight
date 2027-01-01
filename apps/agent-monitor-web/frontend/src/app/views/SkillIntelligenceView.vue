<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { adminApi } from '../admin-api'
import { errorMessage } from '../api'
import { coachApi } from '../coach-api'
import { fmtDateTime } from '../format'
import { CARD_HELP } from '../coach-card-help'
import CardInfoButton from '../components/CardInfoButton.vue'
import CardInfoDialog from '../components/CardInfoDialog.vue'
import { isAdmin } from '../session'
import type { AdminUser, SkillDraft, SkillEffectiveness, SkillRoadmap, SkillRoadmapItem } from '../../shared/web'

const users = ref<AdminUser[]>([])
const subject = ref('')
const data = ref<SkillRoadmap | null>(null)
const eff = ref<SkillEffectiveness | null>(null)
const draft = ref<SkillDraft | null>(null)
const text = ref('')
const error = ref('')
const actionError = ref('')
const notice = ref('')
const busy = ref(false)
const loaded = ref(false)

const subjectId = computed(() => (isAdmin.value ? Number(subject.value) || undefined : undefined))
const ready = computed(() => !isAdmin.value || subject.value !== '')
const readonly = computed(() => isAdmin.value)
const editable = computed(() => !!draft.value && (draft.value.status === 'draft' || draft.value.status === 'modified'))
const dirty = computed(() => !!draft.value && text.value !== (draft.value.content ?? ''))

// 卡片說明對話框：一次只開一張卡片的說明（「檢視對象」卡片不加）
const helpKey = ref('')
const help = computed(() => (helpKey.value ? CARD_HELP[helpKey.value] ?? null : null))

const PRIORITY_LABEL = { high: '優先處理', medium: '建議處理', low: '可以留意' } as const
const STATUS_LABEL = { draft: '待審核', modified: '已修改，待審核', approved: '已核准', rejected: '已拒絕' } as const

async function load() {
  if (!ready.value) return
  try {
    data.value = await coachApi.skillRoadmap(subjectId.value)
    if (!isAdmin.value) eff.value = await coachApi.skillEffectiveness()
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loaded.value = true
  }
}
onMounted(async () => {
  if (isAdmin.value) {
    try {
      users.value = await adminApi.users()
    } catch (e) {
      error.value = errorMessage(e)
    }
    loaded.value = true
  } else {
    await load()
  }
})

function show(d: SkillDraft) {
  draft.value = d
  text.value = d.content ?? ''
}
async function run(action: () => Promise<SkillDraft | void>, done: string, reload = true) {
  if (busy.value) return
  busy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    const d = await action()
    if (d) show(d)
    notice.value = done
    if (reload) await load()
  } catch (e) {
    actionError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
const generate = (it: SkillRoadmapItem) => run(() => coachApi.createSkillDraft(it.skillKey), `已產生「${it.name}」草稿（尚未啟用，請先審核）`)
const openDraft = (it: SkillRoadmapItem) => it.draft && run(() => coachApi.skillDraft(it.draft!.id), '已載入草稿', false)
const save = () => draft.value && run(() => coachApi.editSkillDraft(draft.value!.id, text.value), '已儲存並重新掃描')
const approve = () => draft.value && run(() => coachApi.approveSkillDraft(draft.value!.id), '已核准：可以下載或複製（系統不會自動安裝）')
const reject = () => draft.value && run(() => coachApi.rejectSkillDraft(draft.value!.id), '已拒絕這份草稿')
async function copy() {
  try {
    await navigator.clipboard.writeText(draft.value?.content ?? '')
    notice.value = '已複製到剪貼簿'
  } catch {
    actionError.value = '無法存取剪貼簿，請改用下載'
  }
}
const conf = (c: number) => `${Math.round(c * 100)}%`
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`)
</script>

<template>
  <h2 class="page-title">Skill 建議</h2>
  <p class="muted lead">
    依你的使用行為推薦值得建立的 Skill，並可產生 <code>SKILL.md</code> <strong>草稿</strong>供你審核。<strong>系統不會把任何東西安裝到你的 Agent</strong>：核准後只提供下載或複製，由你自己放到想用的位置。
  </p>

  <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>
  <div v-if="notice" class="msg ok" role="status" data-testid="notice">{{ notice }}</div>
  <div v-if="actionError" class="msg error" role="alert" data-testid="action-error">{{ actionError }}</div>

  <div v-if="isAdmin" class="card block">
    <label class="pick">檢視對象
      <select v-model="subject" data-testid="subject-select" @change="load">
        <option value="">選擇使用者…</option>
        <option v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.displayName || u.account }}（{{ u.account }}）</option>
      </select>
    </label>
    <span class="muted small">管理員只能檢視推薦；草稿內容屬於個人，不可檢視或代為核准。</span>
  </div>
  <div v-if="!ready" class="muted" data-testid="pick-hint">請先選擇要檢視的使用者。</div>

  <template v-else-if="data">
    <div v-if="!data.run" class="banner info" data-testid="no-run">尚未執行過分析批次，因此還沒有推薦。</div>
    <div class="cols">
      <div>
        <div v-for="it in data.roadmap" :key="it.skillKey" class="card block item" :data-testid="`skill-${it.skillKey}`">
          <h3 class="has-info">
            <span class="rank">{{ it.rank }}</span> {{ it.name }}
            <span class="tag" :class="{ warn: it.priority === 'high' }">{{ PRIORITY_LABEL[it.priority] }}</span>
            <span class="muted small">信心 {{ conf(it.confidence) }}</span>
            <CardInfoButton :label="`${it.name} 推薦`" :data-testid="`info-skill-${it.skillKey}`" @open="helpKey = 'skill_roadmap_item'" />
          </h3>
          <p class="sum">{{ it.summary }}</p>
          <p class="small" data-testid="reason"><strong>為什麼推薦：</strong>{{ it.reason }}</p>
          <p v-if="it.areaLabel" class="small muted">對應改善領域：{{ it.areaLabel }}（見「改善教練」的個人改善計畫）</p>
          <p class="small muted">
            證據：<router-link v-for="(e, i) in it.evidence.filter((x) => (x.explorer as { behavior?: string } | undefined)?.behavior)" :key="i"
              :to="{ name: 'coach-evidence', query: { behavior: (e.explorer as { behavior: string }).behavior } }" data-testid="evidence-link">在「行為證據」查看</router-link>
            <span v-if="!it.evidence.some((x) => x.explorer)">{{ it.evidence.map((e) => String(e.type)).join('、') }}</span>
          </p>
          <div v-if="!readonly" class="ops">
            <button v-if="!it.draft || ['approved', 'rejected'].includes(it.draft.status)" class="btn primary" :disabled="busy" data-testid="gen" @click="generate(it)">
              {{ it.draft ? '產生新版本草稿' : '產生草稿' }}
            </button>
            <button v-if="it.draft" class="btn" :disabled="busy" data-testid="open" @click="openDraft(it)">查看草稿 v{{ it.draft.version }}（{{ STATUS_LABEL[it.draft.status] }}）</button>
          </div>
        </div>
        <div v-if="data.run && !data.roadmap.length" class="card block muted" data-testid="roadmap-empty">
          目前沒有可推薦的 Skill（沒有足夠可靠的證據，或你已經在使用類似的 Skill）。資料沒有記錄，不等於沒有需要。
        </div>
        <div v-if="eff && eff.items.length" class="card block" data-testid="effectiveness">
          <h3 class="has-info">已核准 Skill 的使用概況<CardInfoButton label="已核准 Skill 的使用概況" data-testid="info-skill_effectiveness" @open="helpKey = 'skill_effectiveness'" /></h3>
          <ul class="small">
            <li v-for="i in eff.items" :key="i.skillKey">{{ i.name }}：目前被呼叫 {{ i.calledNow }} 次；相關行為比率 {{ pct(i.relatedRate) }}（核准於 {{ fmtDateTime(i.approvedAt) }}）</li>
          </ul>
          <p class="muted small">{{ eff.note }}</p>
        </div>
      </div>

      <aside v-if="!readonly" class="card block draft" data-testid="draft-panel">
        <h3 class="has-info">草稿審核<CardInfoButton label="草稿審核" data-testid="info-skill_draft" @open="helpKey = 'skill_draft'" /></h3>
        <div v-if="!draft" class="muted">選擇一項推薦，產生或查看草稿。</div>
        <template v-else>
          <p class="small">
            <strong>{{ draft.name }}</strong> v{{ draft.version }}｜<span data-testid="status">{{ STATUS_LABEL[draft.status] }}</span>｜{{ draft.generatedBy === 'llm' ? 'LLM 產生，待審核' : '範本產生，待審核' }}
          </p>
          <div class="scan" :class="{ bad: !draft.scan.passed }" data-testid="scan">
            <strong>{{ draft.scan.passed ? '安全掃描通過' : '安全掃描未通過' }}</strong>
            <span class="muted small">（阻擋 {{ draft.scan.blocking }}、提醒 {{ draft.scan.warnings }}；盡力而為，仍需你人工審閱）</span>
            <ul v-if="draft.scan.findings.length" class="small">
              <li v-for="(f, i) in draft.scan.findings" :key="i" :class="f.severity">{{ f.severity === 'block' ? '【阻擋】' : '【提醒】' }}{{ f.message }}<span v-if="f.line">（第 {{ f.line }} 行）</span></li>
            </ul>
          </div>
          <textarea v-model="text" rows="18" :readonly="!editable" spellcheck="false" aria-label="SKILL.md 內容" data-testid="content" />
          <div class="ops">
            <button v-if="editable" class="btn" :disabled="busy || !dirty" data-testid="save" @click="save">儲存並重新掃描</button>
            <button v-if="editable" class="btn primary" :disabled="busy || dirty || !draft.scan.passed" :title="dirty ? '請先儲存' : !draft.scan.passed ? '未通過掃描不能核准' : ''" data-testid="approve" @click="approve">核准</button>
            <button v-if="editable" class="btn" :disabled="busy" data-testid="reject" @click="reject">拒絕</button>
            <a v-if="draft.status === 'approved'" class="btn primary" :href="coachApi.skillDraftDownloadUrl(draft.id)" download data-testid="download">下載 SKILL.md</a>
            <button v-if="draft.status === 'approved'" class="btn" data-testid="copy" @click="copy">複製內容</button>
          </div>
          <p v-if="draft.status === 'approved'" class="muted small" data-testid="approved-note">已核准。請自行把檔案放到你要使用的 Agent 的 skills 目錄；系統不會自動安裝。</p>
        </template>
      </aside>
    </div>
    <p class="muted small" data-testid="disclaimer">{{ data.disclaimer }}</p>
  </template>

  <CardInfoDialog v-if="help" :title="help.title" :purpose="help.purpose" :items="help.items" :notes="help.notes" @close="helpKey = ''" />
</template>

<style scoped>
.lead { margin-top: 0; font-size: 13px; }
.small { font-size: 12px; }
.block { margin-bottom: 12px; }
.pick { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; margin-right: 12px; }
.cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(320px, 1fr); gap: 12px; align-items: start; }
.cols:has(> div:only-child) { grid-template-columns: 1fr; }
@media (max-width: 1000px) { .cols { grid-template-columns: 1fr; } }
.rank { display: inline-block; width: 22px; height: 22px; line-height: 22px; text-align: center; border-radius: 50%; background: var(--accent-soft); font-size: 12px; }
.sum { margin: 4px 0; }
.ops { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
textarea { width: 100%; font-family: ui-monospace, Consolas, monospace; font-size: 12px; }
.scan { background: #e9f7ee; padding: 6px 10px; border-radius: 6px; margin: 6px 0; }
.scan.bad { background: #fdeaea; }
.scan li.block { color: #a02020; font-weight: 600; }
code { font-size: 12px; }
</style>
