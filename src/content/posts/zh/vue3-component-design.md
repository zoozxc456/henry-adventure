---
title: Vue 3 現代化開發：Composition API、Pinia 與元件設計
description: "後端工程師寫前端，最怕元件越長越大，這篇整理 Vue 3 的 Composition API 響應式原理、Pinia 狀態管理，以及用 Composables、Provide/Inject、Slots 把元件拆乾淨的做法"
pubDate: 2026-11-06
tags: [vue, frontend, typescript]
series: vue
seriesOrder: 3
---

[上一篇](/posts/vue2-options-api/)看過 Vue 2 的 Options API，Henry 是寫 C# 起家的後端工程師，第一次接 Vue 2 專案時，最痛苦的不是語法，而是一個元件打開來，`data`、`methods`、`computed`、`watch` 各放一段，同一個功能的程式碼散在四個地方，Vue 3 的 Composition API 解決的就是這件事

## What：Composition API 在解決什麼

Options API 把程式碼按「種類」分類，Composition API 改成按「功能」分類，用一般的 JavaScript 函式把相關的狀態和邏輯收在一起，這個痛點常被稱為 Options Fragmentation（程式碼分散）

- **`ref`**：基本型別、物件、陣列都能包，讀寫要透過 `.value`，本系列預設一律用它
- **`reactive`**：可選，讀寫不用 `.value`，但只能包物件，解構會失去響應，也不能整個換掉，原因見[響應式原理](/posts/vue-reactivity-internals/)
- **`computed`**：衍生值，有快取，依賴沒變就不會重算
- **`watch`**：資料變動時執行副作用，例如重新打 API

**響應式是怎麼動起來的**

Vue 3 用兩種方式攔截讀寫：物件靠 JavaScript 的 `Proxy`，`ref` 靠 `.value` 的 getter 與 setter，流程可以濃縮成一條線：

1. **資料變動**：改了 `ref` 或 `reactive` 的值
2. **攔截寫入**：`.value` 的 setter 或 Proxy 發現有人寫入，找出依賴這個值的對象（Dep）
3. **通知依賴**：讓 `computed` 的快取失效、觸發 `watch` 回呼
4. **重新渲染**：更新 Virtual DOM，再反映到畫面上

對後端工程師來說，可以把它想成 C# 的 `INotifyPropertyChanged`，差別是 Vue 幫你自動追蹤誰讀過這個屬性，不用自己訂閱事件

## How：一個搜尋清單把 ref、computed、watch 用一遍

```vue
<script setup lang="ts">
import { ref, computed, watch } from 'vue'

// ref：基本型別與陣列都能包
const searchQuery = ref('')
const items = ref<string[]>([])
const loading = ref(false)

// computed：有快取的衍生值
const summary = computed(() =>
  loading.value ? '載入中...' : `找到 ${items.value.length} 筆`
)

// 模擬後端搜尋，正式專案換成 fetch 並處理錯誤
const DATA = ['Vue 3 Guide', 'Vite Optimization', 'Pinia State', 'TypeScript Deep Dive']
const searchApi = async (keyword: string) => {
  await new Promise(resolve => setTimeout(resolve, 500))
  return DATA.filter(item => item.toLowerCase().includes(keyword.toLowerCase()))
}

// watch：關鍵字變了就重新查，停止輸入 300ms 才送出
watch(
  searchQuery,
  (keyword, _oldKeyword, onCleanup) => {
    let stale = false
    const timer = setTimeout(async () => {
      loading.value = true
      const result = await searchApi(keyword)
      if (stale) return // 關鍵字又變了，丟掉這次的結果
      items.value = result
      loading.value = false
    }, 300)
    onCleanup(() => {
      stale = true
      clearTimeout(timer)
    })
  },
  { immediate: true }, // 進入頁面時先查一次
)
</script>

<template>
  <div class="search-container">
    <input v-model="searchQuery" placeholder="輸入關鍵字搜尋..." />
    <p>{{ summary }}</p>
    <ul>
      <li v-for="item in items" :key="item">{{ item }}</li>
    </ul>
  </div>
</template>
```

`onCleanup` 會在下一次觸發前執行，連續輸入時舊的計時器被清掉，已經送出的舊查詢則被標記為過期，不會蓋掉新結果

搜尋這個功能的狀態、衍生值、副作用全部擠在同一段，要抽出去重用也只要搬走一整塊，不用在四個區塊之間來回找

## How：Pinia 管全域狀態

Pinia 是 Vue 官方推薦的狀態管理庫，和 Vuex 最大的差別是拿掉了 Mutation，Store 裡只有 State、Getters、Actions，而且可以直接用 Composition API 的寫法定義，TypeScript 推導也完整很多

資料流是一個單向的圈：元件呼叫 Action，Action 修改 State，Getters 自動跟著更新，元件再重新渲染，需要的話再用外掛把 State 存到 LocalStorage，這裡先看它長什麼樣子，什麼該放進 store、怎麼測試，在 [Pinia Store 設計](/posts/pinia-store-design/)細講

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
    pick: ['token', 'userInfo'],
  },
})
```

> `persist` 這段來自 `pinia-plugin-persistedstate` 外掛，`pick` 是 v4 的名稱，v3 以前叫 `paths`，另外 token 放在 LocalStorage 會被 XSS 讀到，正式專案的登入憑證建議放在 `HttpOnly` Cookie，理由見 [瀏覽器儲存機制](/posts/browser-storage/) 那篇

## How：元件設計三劍客

元件要高內聚、低耦合，在 Vue 3 專案裡靠三個工具：

- **Composables**：以 `use` 開頭的函式，把業務邏輯從元件抽出來，概念類似 React Hooks
- **Provide / Inject**：祖先元件提供、子孫元件注入，避免 props 一層一層往下傳（Prop Drilling）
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

這個例子沒有副作用，一旦碰到事件監聽、計時器或 API 請求，就要處理清理與取消，寫法見 [Vue Composable 設計](/posts/vue-composables-patterns/)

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

使用端可以完全換掉內容，又拿得到元件內部的 `count`：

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

// 任何一層子孫元件
const theme = inject(ThemeKey) // 型別是 Ref | undefined，祖先可能沒有 provide
if (!theme) throw new Error('找不到 ThemeKey，祖先元件要先 provide')
```

對 .NET 工程師來說，這就是元件樹版本的 DI Container，差別在作用範圍是「這棵子樹」而不是整個應用程式

## Which：五種工具怎麼選

加上 props 與 Pinia，手上有五種工具，選的時候問兩個問題：共用的是**資料、邏輯還是外觀**，以及要**跨幾層、跨不跨頁**

| 要共用的東西 | 範圍 | 用什麼 | 用錯的後果 |
| --- | --- | --- | --- |
| 資料 | 父子，隔一兩層 | props 與事件 | 只隔兩層就用 inject，看不出值從哪來，元件也搬不走 |
| 資料 | 同一棵子樹，隔很多層 | Provide / Inject | 硬用 props 傳，中間每層都要宣告用不到的東西 |
| 資料 | 不相鄰的元件，或跨頁保留 | Pinia | 什麼都放進去，元件離開 store 就不能用 |
| 邏輯 | 各元件各有一份狀態 | Composable | 拿 store 裝邏輯，兩個元件會搶同一份狀態 |
| 外觀與內容 | 父元件決定子元件的某一塊 | Slots | 用一堆 props 控制長相，每個新需求多一個開關 |

拿不定主意時從最上面一列開始，props 最囉唆，但資料從哪來一眼看得到，真的傳到中間的元件都在幫忙轉手了，再往下換，另外，向 API 要來的清單和網址上的篩選條件看起來像「跨頁資料」，但它們有更合適的去處，見 [Pinia Store 設計](/posts/pinia-store-design/)的四類狀態

## 用了現成元件庫，還要自己設計元件嗎

後台很少從零寫按鈕和表格，通常會採用 Element Plus 這類元件庫，這時元件設計的重點變成「要不要包一層」：每頁直接用，之後換版或統一樣式要改幾百處，包一層卻沒有轉送屬性、事件與插槽，功能會越包越少，選型與薄包裝的寫法見 [Vue UI 元件庫選型與封裝](/posts/vue-ui-library/)

## Where：三條團隊規矩

- **職責分離**：業務邏輯一律放進 `composables/`，元件只負責渲染和分派事件
- **型別嚴謹**：全面 TypeScript，`defineProps()`、`defineEmits()` 都要寫型別
- **狀態邊界**：只有不相鄰元件要共用的狀態交給 Pinia，其餘用 `ref` 或 Composable 留在元件附近

## 自我檢查

- 為什麼預設建議用 `ref` 而不是 `reactive`？為什麼 `ref` 要透過 `.value` 存取？
- `computed` 和 `watch` 都會在資料變動時反應，什麼時候該用哪一個？
- 一個值只有兩層元件在用，該用 props、Provide / Inject 還是 Pinia？
- 作用域插槽解決了什麼問題，沒有它你會怎麼寫？

元件拆乾淨之後，[下一篇](/posts/vue-reactivity-internals/)往下挖一層，看響應式的依賴追蹤到底怎麼運作
