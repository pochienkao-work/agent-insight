<script setup lang="ts">
import SourceTag from './SourceTag.vue'

export interface ShareItem {
  key: string
  name: string
  /** 0–1，決定長條寬度 */
  ratio: number
  /** 右側顯示的文字 */
  value: string
  title?: string
  muted?: boolean
  /** 長條顏色；未指定時用圖表預設色 */
  color?: string
  /** 有值時長條依此分段上色（各段 ratio 為占本項的比例） */
  segments?: { key: string; ratio: number; color?: string; title?: string }[]
  /** 有值時名稱以 Agent 標籤顯示（用於專案底下的各 Agent 子項） */
  source?: string
  /** 子項（例如專案內各 Agent 的用量），縮排顯示在該項下方 */
  children?: ShareItem[]
}
// columns：覆寫名稱、長條、數值三欄的 grid-template-columns
defineProps<{ items: ShareItem[]; empty?: string; columns?: string }>()
</script>

<template>
  <ul class="share" :class="{ custom: columns }" :style="columns ? { '--cols': columns } : undefined" data-testid="share-list">
    <template v-for="it in items" :key="it.key">
      <li :title="it.title" :class="{ muted: it.muted }">
        <div class="name">{{ it.name }}</div>
        <div class="track">
          <div class="fill" :class="{ split: it.segments }" :style="{ width: Math.max(it.ratio, 0) * 100 + '%', background: it.segments ? undefined : it.color }">
            <div v-for="s in it.segments ?? []" :key="s.key" class="part" :style="{ width: s.ratio * 100 + '%', background: s.color }" :title="s.title"></div>
          </div>
        </div>
        <div class="val">{{ it.value }}</div>
      </li>
      <li v-for="c in it.children ?? []" :key="it.key + '/' + c.key" class="child" :class="{ muted: c.muted }" :data-testid="`share-child-${it.key}-${c.key}`">
        <div class="name"><SourceTag v-if="c.source" :source="c.source" /><template v-else>{{ c.name }}</template></div>
        <div class="track"><div class="fill" :style="{ width: Math.max(c.ratio, 0) * 100 + '%', background: c.color }"></div></div>
        <div class="val">{{ c.value }}</div>
      </li>
    </template>
    <li v-if="!items.length" class="empty muted">{{ empty ?? 'No data' }}</li>
  </ul>
</template>

<style scoped>
.share { list-style: none; margin: 0; padding: 0; }
.share li { display: grid; grid-template-columns: var(--cols, minmax(80px, 24%) 1fr 15em); gap: 10px; align-items: center; padding: 5px 0; font-size: 14px; }
.share li.empty { display: block; }
.share li.child { padding: 1px 0 1px 18px; font-size: 12px; }
.child .track { height: 5px; }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.track { height: 8px; border-radius: 4px; background: var(--border); overflow: hidden; }
.fill { height: 100%; background: var(--series-2); }
.fill.split { display: flex; background: transparent; }
.part { height: 100%; background: var(--series-2); }
.muted .fill { background: var(--muted); opacity: 0.5; }
.val { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
/* 自訂欄寬時數值欄可能很窄：允許換行，避免蓋到長條 */
.custom .val { white-space: normal; }
</style>
