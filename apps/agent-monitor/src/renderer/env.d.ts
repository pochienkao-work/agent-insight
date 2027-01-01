/// <reference types="vite/client" />
import type { AgentMonitorApi } from '../shared/types'

declare global {
  interface Window {
    api: AgentMonitorApi
  }
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}
