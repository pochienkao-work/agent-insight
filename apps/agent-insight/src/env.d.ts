/// <reference types="vite/client" />
import type { InsightApi } from './shared/types'

declare global {
  interface Window {
    api: InsightApi
  }
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

declare module 'vue-router' {
  interface RouteMeta {
    label?: string
    icon?: string
    /** 不列在側欄（由使用者選單進入） */
    hidden?: boolean
  }
}

export {}
