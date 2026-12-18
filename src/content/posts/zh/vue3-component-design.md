---
title: Vue 3 現代化開發：Composition API、Pinia 與組件設計
description: "後端工程師寫前端，最怕組件越長越大，這篇整理 Vue 3 的 Composition API 響應式原理、Pinia 狀態管理，以及用 Composables、Provide/Inject、Slots 把組件拆乾淨的做法"
pubDate: 2026-12-18
tags: [vue, frontend, typescript]
series: architect-handbook
seriesOrder: 1
---

這是「全棧與 DevOps 架構師修煉手冊」的第一關，Henry 是寫 C# 起家的後端工程師，第一次接 Vue 2 專案時，最痛苦的不是語法，而是一個組件打開來，`data`、`methods`、`computed`、`watch` 各放一段，同一個功能的程式碼散在四個地方，Vue 3 的 Composition API 解決的就是這件事

## What：Composition API 在解決什麼

Options API 把程式碼按「種類」分類，Composition API 改成按「功能」分類，用一般的 JavaScript 函式把相關的狀態和邏輯收在一起，這個痛點常被稱為 Options Fragmentation（程式碼分散）

- **`ref`**：包住基本型別或獨立的值，讀寫要透過 `.value`
- **`reactive`**：包住整個物件，適合結構較複雜的狀態
- **`computed`**：衍生值，有快取，依賴沒變就不會重算
- **`watch`**：資料變動時執行副作用，例如重新打 API

**響應式是怎麼動起來的**

Vue 3 的響應式建立在 JavaScript 的 `Proxy` 上，流程可以濃縮成一條線：

1. **資料變動**：改了 `ref` 或 `reactive` 的值
2. **Proxy 攔截**：攔截器發現有人寫入，找出依賴這個值的對象（Dep）
3. **通知依賴**：重新計算 `computed`、觸發 `watch` 回呼
4. **重新渲染**：更新 Virtual DOM，再反映到畫面上

對後端工程師來說，可以把它想成 C# 的 `INotifyPropertyChanged`，差別是 Vue 幫你自動追蹤誰讀過這個屬性，不用自己訂閱事件

## How：一個搜尋清單把四個 API 用一遍

```vue
<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted } from 'vue'

// ref：基本型別
const searchQuery = ref('')
const page = ref(1)

// reactive：複雜物件
const state = reactive({
  items: [] as string[],
  loading: false,
  total: 0,
})

// computed：有快取的衍生值
const filteredItems = computed(() => {
  if (!searchQuery.value) return state.items
  return state.items.filter(item =>
    item.toLowerCase().includes(searchQuery.value.toLowerCase())
  )
})

// watch：關鍵字變了就回到第一頁重新查
watch(searchQuery, (newVal, oldVal) => {
  console.log(`搜尋關鍵字從 "${oldVal}" 變更為 "${newVal}"`)
  page.value = 1
  fetchData()
})

const fetchData = async () => {
  state.loading = true
  setTimeout(() => {
    state.items = ['Vue 3 Guide', 'Vite Optimization', 'Pinia State', 'TypeScript Deep Dive']
    state.loading = false
  }, 500)
}

onMounted(fetchData)
</script>

<template>
  <div class="search-container">
    <input v-model="searchQuery" placeholder="輸入關鍵字搜尋..." />
    <div v-if="state.loading">載入中...</div>
    <ul v-else>
      <li v-for="item in filteredItems" :key="item">{{ item }}</li>
    </ul>
  </div>
</template>
```

搜尋這個功能的狀態、衍生值、副作用全部擠在同一段，要抽出去重用也只要搬走一整塊，不用在四個區塊之間來回找

## How：Pinia 管全域狀態

Pinia 是 Vue 官方推薦的狀態管理庫，和 Vuex 最大的差別是拿掉了 Mutation，Store 裡只有 State、Getters、Actions，而且可以直接用 Composition API 的寫法定義，TypeScript 推導也完整很多

資料流是一個單向的圈：組件呼叫 Action，Action 修改 State，Getters 自動跟著更新，組件再重新渲染，需要的話再用外掛把 State 存到 LocalStorage

```ts
// stores/useUserStore.ts
import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

export const useUserStore = defineStore('user', () => {
  // State
  const token = ref('')
  const userInfo = ref<{ name: string; role: string } | null>(null)

  // Getters
  const isAuthenticated = computed(() => !!token.value)
  const userRole = computed(() => userInfo.value?.role ?? 'guest')

  // Actions
  function setToken(newToken: string) { token.value = newToken }
  function setUserInfo(info: { name: string; role: string }) { userInfo.value = info }
  function logout() {
    token.value = ''
    userInfo.value = null
  }

  return { token, userInfo, isAuthenticated, userRole, setToken, setUserInfo, logout }
}, {
  // pinia-plugin-persistedstate 的設定
  persist: {
    key: 'app-user-auth',
    storage: localStorage,
    paths: ['token', 'userInfo'],
  },
})
```

> `persist` 這段來自 `pinia-plugin-persistedstate` 外掛，不同大版本的選項名稱不一樣（較新的版本把 `paths` 改成 `pick`），請以你安裝的版本文件為準，另外 token 放在 LocalStorage 會被 XSS 讀到，安全考量可以參考 [系統與網路安全](/posts/security-oauth-vault/) 那篇

## How：組件設計三劍客

組件要高內聚、低耦合，Henry 在 Vue 3 專案裡靠三個工具：

- **Composables**：以 `use` 開頭的函式，把業務邏輯從組件抽出來，概念類似 React Hooks
- **Provide / Inject**：祖先組件提供、子孫組件注入，避免 props 一層一層往下傳（Prop Drilling）
- **Slots**：預設插槽、具名插槽、作用域插槽，讓外觀和行為分離

**Composables：把邏輯抽出去**

```ts
// composables/useCounter.ts
import { ref } from 'vue'

export function useCounter(initialValue = 0, step = 1) {
  const count = ref(initialValue)

  const increment = () => { count.value += step }
  const decrement = () => { count.value -= step }
  const reset = () => { count.value = initialValue }

  return { count, increment, decrement, reset }
}
```

**Slots：讓外部決定長相**

```vue
<!-- components/CardLayout.vue -->
<template>
  <div class="card">
    <div class="card-header">
      <!-- 具名插槽：標題由外部決定 -->
      <slot name="header">預設標題</slot>
    </div>

    <div class="card-body">
      <!-- 作用域插槽：把內部狀態交給外部渲染 -->
      <slot :count="count" :increment="increment">
        <p>目前計數: {{ count }}</p>
      </slot>
    </div>

    <div class="card-footer">
      <slot name="footer">
        <button @click="increment">加一</button>
      </slot>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useCounter } from '@/composables/useCounter'

const { count, increment } = useCounter(10)
</script>
```

使用端可以完全換掉內容，又拿得到組件內部的 `count`：

```vue
<CardLayout>
  <template #header>購物車</template>
  <template #default="{ count, increment }">
    <p>已選 {{ count }} 件</p>
    <button @click="increment">再加一件</button>
  </template>
</CardLayout>
```

**Provide / Inject：跨層傳遞依賴**

主題、語系、目前登入的租戶這類「很多層都要用」的值，用 Provide / Inject 直接從祖先送到子孫，搭配 `InjectionKey` 還能保有型別：

```ts
// theme.ts
import type { InjectionKey, Ref } from 'vue'
export const ThemeKey: InjectionKey<Ref<'light' | 'dark'>> = Symbol('theme')

// App.vue
const theme = ref<'light' | 'dark'>('light')
provide(ThemeKey, theme)

// 任何一層子孫組件
const theme = inject(ThemeKey)
```

對 .NET 工程師來說，這就是組件樹版本的 DI Container，差別在作用範圍是「這棵子樹」而不是整個應用程式

## Where：三條團隊規矩

- **職責分離**：業務邏輯一律放進 `composables/`，組件只負責渲染和分派事件
- **型別嚴謹**：全面 TypeScript，`defineProps()`、`defineEmits()` 都要寫型別
- **狀態邊界**：全域共享的狀態交給 Pinia，組件內部的狀態用 `ref`、`reactive` 或 Composable 自己管

## 自我檢查

- `ref` 和 `reactive` 各適合什麼情境？為什麼 `ref` 要透過 `.value` 存取？
- `computed` 和 `watch` 都會在資料變動時反應，什麼時候該用哪一個？
- 一個值只有兩層組件在用，該用 props、Provide / Inject 還是 Pinia？
- 作用域插槽解決了什麼問題，沒有它你會怎麼寫？

組件拆乾淨之後，[下一篇](/posts/ssr-csr-nuxt3/)要回答另一個前端架構問題：頁面到底該在伺服器還是瀏覽器渲染
