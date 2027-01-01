import { createApp } from 'vue'
import App from './App.vue'
import { tauriApi } from './bridge'
import { router } from './router'
import './styles.css'

window.api = tauriApi
createApp(App).use(router).mount('#app')
