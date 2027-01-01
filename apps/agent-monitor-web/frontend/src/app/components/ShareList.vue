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
  /** 有值時名稱以 Agent 標籤顯示（用於專案底下的各 Agent 子項） */
  source?: string
  /** 子項（例如專案內各 Agent 的用量），縮排顯示在該項下方 */
  children?: ShareItem[]
}
defineProps<{
  items: ShareItem[]
  empty?: string
  /** 名稱欄加寬一倍（名稱較長的清單） */
  wideName?: boolean
}>()
</script>

<template>
  <ul class="share" :class="{ 'wide-name': wideName }" data-testid="share-list">
    <template v-for="it in items" :key="it.key">
      <li :title="it.title" :class="{ muted: it.muted }">
        <div class="name">{{ it.name }}</div>
        <div class="track"><div class="fill" :style="{ width: Math.max(it.ratio, 0) * 100 + '%' }"></div></div>
        <div class="val">{{ it.value }}</div>
      </li>
      <li v-for="c in it.children ?? []" :key="it.key + '/' + c.key" class="child" :class="{ muted: c.muted }" :data-testid="`share-child-${it.key}-${c.key}`">
        <div class="name"><SourceTag v-if="c.source" :source="c.source" /><template v-else>{{ c.name }}</template></div>
        <div class="track"><div class="fill" :style="{ width: Math.max(c.ratio, 0) * 100 + '%' }"></div></div>
        <div class="val">{{ c.value }}</div>
      </li>
    </template>
    <li v-if="!items.length" class="empty muted">{{ empty ?? '尚無資料' }}</li>
  </ul>
</template>

<style scoped>
.share { list-style: none; margin: 0; padding: 0; }
.share li { display: grid; grid-template-columns: minmax(80px, 24%) 1fr 15em; gap: 10px; align-items: center; padding: 5px 0; font-size: 14px; }
.share li.empty { display: block; }
/* 名稱欄 24% → 48%；數值欄同時縮窄，保留長條的空間 */
.share.wide-name li:not(.empty) { grid-template-columns: minmax(80px, 48%) minmax(40px, 1fr) 10em; }
.share li.child { padding: 1px 0 1px 18px; font-size: 12px; }
.child .track { height: 5px; }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.track { height: 8px; border-radius: 4px; background: var(--border); overflow: hidden; }
.fill { height: 100%; background: var(--accent); }
.muted .fill { background: var(--muted); opacity: 0.5; }
.val { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
</style>
