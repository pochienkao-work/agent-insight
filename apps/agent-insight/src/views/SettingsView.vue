<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import type { ScanStatus, Settings, SourceGap } from '../shared/conversation'
import { errorMessage, unwrap } from '../result'
import SourceTag from '../components/SourceTag.vue'
import { useReloadOnDbReady } from '../composables'
import { fmtDateTime, fmtInt } from '../format'

type Kind = 'toolResults' | 'thinking'
const KEEP: { kind: Kind; key: 'keepToolResults' | 'keepThinking'; label: string }[] = [
  { kind: 'toolResults', key: 'keepToolResults', label: 'Save tool results' },
  { kind: 'thinking', key: 'keepThinking', label: 'Save agent thinking' }
]
const STATE_LABELS = { unconfigured: 'Not configured', token_invalid: 'Token invalid or expired', unverified: 'Not verified', ready: 'Verified', offline: 'Disconnected (collecting offline)' }

const settings = ref<Settings | null>(null)
const gaps = ref<SourceGap[]>([])
const scan = ref<ScanStatus | null>(null)
const error = ref('')
const scanMessage = ref('')
/** 等待確認風險的開關 */
const confirming = ref<Kind | null>(null)
const acknowledged = ref(false)
const saving = ref(false)

async function load() {
  try {
    settings.value = unwrap(await window.api.getSettings())
    gaps.value = unwrap(await window.api.getSourceGaps())
    scan.value = unwrap(await window.api.getScanStatus())
    error.value = ''
  } catch (e) {
    error.value = errorMessage(e)
  }
}

async function apply(kind: Kind, enabled: boolean, ack: boolean) {
  saving.value = true
  try {
    unwrap(await window.api.setKeep(kind, enabled, ack))
    confirming.value = null
    await load()
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    saving.value = false
  }
}

function toggle(kind: Kind, event: Event) {
  const box = event.target as HTMLInputElement
  if (box.checked) {
    // 確認風險前不視為已開啟
    box.checked = false
    acknowledged.value = false
    confirming.value = kind
  } else {
    void apply(kind, false, false)
  }
}

async function startScan(full: boolean) {
  scanMessage.value = ''
  try {
    unwrap(await window.api.startScan(full))
    scanMessage.value = full ? 'Rescan of all records started.' : 'Scan started.'
  } catch (e) {
    scanMessage.value = errorMessage(e)
  }
}

let off: (() => void) | undefined
useReloadOnDbReady(load)
onMounted(() => {
  off = window.api.onScanProgress((s) => (scan.value = s))
  return load()
})
onUnmounted(() => off?.())
</script>

<template>
  <section>
    <h2 class="page-title">Settings</h2>
    <div v-if="error" class="banner warn" data-testid="load-error">{{ error }}</div>

    <template v-if="settings">
      <div class="card block">
        <h3>Ingest Service</h3>
        <dl class="kv" data-testid="ingest-status">
          <dt>Status</dt><dd data-testid="gate-state">{{ STATE_LABELS[settings.gate.state] }}</dd>
          <dt>Address</dt><dd>{{ settings.ingestUrl ?? '—' }}</dd>
          <dt>Pending uploads</dt><dd>{{ fmtInt(settings.pendingUploads) }}</dd>
          <dt>Last upload</dt><dd>{{ fmtDateTime(settings.lastUploadAt) }}</dd>
          <dt v-if="settings.lastUploadError">Upload error</dt><dd v-if="settings.lastUploadError">{{ settings.lastUploadError }}</dd>
          <dt>Price sync</dt>
          <dd data-testid="pricing">{{ settings.pricingSyncedAt ? `${fmtDateTime(settings.pricingSyncedAt)} (version ${settings.pricingVersion ?? '—'})` : 'Not synced yet (costs show "—")' }}</dd>
        </dl>
        <p class="muted small">The server address and API token are provided by your administrator in a config file. Model prices are maintained in AgentMonitorWeb and synced read-only.</p>
      </div>

      <div class="card block">
        <h3>Data retention</h3>
        <p class="muted small">
          Both options are off by default. When on, content is <strong>stored locally only</strong> (never uploaded), masked before writing, limited to {{ fmtInt(settings.contentLimit) }} characters per item, and kept for
          {{ settings.retentionDays }} days. Only records created after enabling are saved (no backfill). Turning an option off stops saving new data.
        </p>
        <div v-for="k in KEEP" :key="k.kind" class="keep">
          <label>
            <input type="checkbox" :checked="!!settings[k.key]" :disabled="saving" :data-testid="`keep-${k.kind}`" @change="toggle(k.kind, $event)" />
            {{ k.label }}
          </label>
          <span class="muted small">{{ settings[k.key] ? `Saving since ${fmtDateTime(settings[k.key])}` : 'Off' }}</span>
          <div v-if="confirming === k.kind" class="banner warn confirm" data-testid="risk-dialog">
            <p>
              Content saved by "{{ k.label }}" may include file contents, keys, and personal data, and <strong>masking cannot guarantee complete detection</strong>. Only you and authorized administrators may view it,
              and it must not be used for performance reviews or behavior analysis.
            </p>
            <label><input v-model="acknowledged" type="checkbox" data-testid="risk-ack" /> I understand the risks above</label>
            <div class="buttons">
              <button class="btn" data-testid="risk-cancel" @click="confirming = null">Cancel</button>
              <button class="btn primary" :disabled="!acknowledged || saving" data-testid="risk-confirm" @click="apply(k.kind, true, true)">Turn on</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card block">
        <h3>Scanning</h3>
        <dl class="kv">
          <dt>Scheduled scan</dt><dd>{{ settings.scanIntervalMinutes ? `Every ${settings.scanIntervalMinutes} min` : '—' }}</dd>
          <dt>Current status</dt>
          <dd data-testid="scan-status">
            <template v-if="scan?.running">Scanning ({{ fmtInt(scan.filesDone) }} / {{ fmtInt(scan.filesTotal) }} files, {{ fmtInt(scan.messagesNew) }} new messages)</template>
            <template v-else-if="scan?.lastError">Last scan failed: {{ scan.lastError }}</template>
            <template v-else-if="scan?.lastSummary">Last scan: {{ fmtInt(scan.lastSummary.stats.messagesNew) }} new messages, {{ scan.lastSummary.filesFailed }} files failed</template>
            <template v-else>Idle</template>
          </dd>
        </dl>
        <div class="buttons">
          <button class="btn primary" :disabled="scan?.running" data-testid="scan-now" @click="startScan(false)">Scan now</button>
          <button class="btn" :disabled="scan?.running" data-testid="scan-full" @click="startScan(true)">Rescan all</button>
        </div>
        <div v-if="scanMessage" class="small muted" role="status">{{ scanMessage }}</div>
        <table class="table" data-testid="source-dirs">
          <thead><tr><th>Agent</th><th>Record directory</th></tr></thead>
          <tbody>
            <tr v-for="d in settings.sourceDirs" :key="d.source + d.dir"><td><SourceTag :source="d.source" /></td><td class="path">{{ d.dir }}</td></tr>
          </tbody>
        </table>
        <p class="muted small path">Config file: {{ settings.configPath }}<br />Local database: {{ settings.dbPath }}</p>
      </div>

      <div v-if="gaps.length" class="card block" data-testid="source-gaps">
        <h3>Data source gaps</h3>
        <p class="muted small">Missing records do not mean the agent was not used.</p>
        <div v-for="g in gaps" :key="g.code" class="gap">
          <SourceTag :source="g.source" /> <span v-if="g.level === 'attention'" class="tag warn">Please check</span>
          <div>{{ g.message }}</div>
          <div v-if="g.howTo" class="muted small">{{ g.howTo }}</div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.block { margin-bottom: 12px; }
.small { font-size: 12px; }
.kv { display: grid; grid-template-columns: 130px 1fr; gap: 6px 12px; margin: 0 0 8px; }
.kv dt { color: var(--muted); font-weight: 600; }
.kv dd { margin: 0; overflow-wrap: anywhere; }
.keep { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 8px; }
.confirm { flex-basis: 100%; margin: 0; }
.buttons { display: flex; gap: 8px; margin: 8px 0; }
.path { overflow-wrap: anywhere; }
.gap { margin-bottom: 10px; font-size: 13px; }
</style>
