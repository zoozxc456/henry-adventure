---
title: Vue 元件測試：Vitest 與 Vue Test Utils 的實戰寫法
description: "元件測試要測實作細節還是使用者看得到的行為？Vue Test Utils 的 mount、setProps、emitted 怎麼用？載入中、錯誤與 API 失敗的狀態要怎麼 mock？頁面用了 Router、Pinia 和元件庫，掛載就報錯怎麼辦？這篇用可以執行的 Vitest 測試，說明元件測試的基本功與常見的錯誤寫法"
pubDate: 2026-12-21
tags: [vue, testing, vitest]
series: vue
seriesOrder: 10
---

測試的目的是讓重構時有安全感，也讓「這個元件到底應該做什麼」有可以執行的答案，Vue 生態系目前的標準組合是 Vitest 作為測試執行器，搭配 Vue Test Utils 掛載元件與操作 DOM，這一篇先用一個小元件說明基本功，再測一個用到 Router、Pinia 與元件庫的頁面，Composable 本身的測試寫在 [Composable 設計](/posts/vue-composables-patterns/)，單元、元件與端對端測試怎麼分配，先看[前端測試策略](/posts/frontend-testing-strategy/)

範例需要 `vitest`、`@vue/test-utils`、`jsdom` 與 `@vitejs/plugin-vue`，後半的頁面測試再加上 `@pinia/testing` 與 `msw`，`vitest.config.ts` 的設定如下：

```ts
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  test: { environment: 'jsdom' },
})
```

`environment: 'jsdom'` 提供模擬的瀏覽器 DOM，讓元件可以掛載到虛擬的頁面上，`plugin-vue` 負責編譯 `.vue` 檔

### 執行環境怎麼選

| 環境 | 適合 | 代價 |
| --- | --- | --- |
| jsdom | 狀態、文字、事件 | 沒有排版，寬高永遠是 0 |
| Vitest 瀏覽器模式 | 拖放、捲動、量尺寸的元件 | 要裝瀏覽器，啟動較慢 |
| Playwright 端對端 | 跨頁流程、登入 | 要整套服務，最慢 |

預設用 jsdom，發現自己開始假造 `getBoundingClientRect` 或 `ResizeObserver` 的回傳值時，就是該把那個元件移到[瀏覽器模式](https://vitest.dev/guide/browser/)的訊號，不要繼續補

另一個常見的選擇是 [Testing Library](https://testing-library.com/docs/vue-testing-library/intro/)，它建立在 Vue Test Utils 之上，只留下「用文字、label、角色找元素」的查詢，讓人不容易測到內部實作，團隊常常寫出測 class 名稱的測試時適合換過去，需要檢查 `emitted` 或替換子元件時，直接用 Vue Test Utils 比較順手，這一篇用後者

## 測什麼：行為，而不是實作

一個好的元件測試，描述的是使用者或父元件會看到的行為：輸入是 props 與使用者操作，輸出是畫面上的文字與發出的事件，下面的元件會在載入時向 API 取得使用者清單：

```vue
<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { fetchUsers } from './api'

const users = ref<{ id: number; name: string }[]>([])
const error = ref<string | null>(null)
const loading = ref(true)

onMounted(async () => {
  try {
    users.value = await fetchUsers()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <p v-if="loading">載入中</p>
  <p v-else-if="error" role="alert">{{ error }}</p>
  <ul v-else>
    <li v-for="u in users" :key="u.id">{{ u.name }}</li>
  </ul>
</template>
```

測試要涵蓋的是三種狀態：載入中、成功、失敗，注意測試裡沒有檢查 `users` 這個 ref 的值，因為那是實作細節，使用者看不到：

```ts
import { it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import UserList from './UserList.vue'
import { fetchUsers } from './api'

vi.mock('./api', () => ({ fetchUsers: vi.fn() }))

it('顯示載入後的使用者', async () => {
  vi.mocked(fetchUsers).mockResolvedValue([{ id: 1, name: 'Alice' }])
  const w = mount(UserList)
  expect(w.text()).toContain('載入中')
  await flushPromises()
  expect(w.findAll('li').map((li) => li.text())).toEqual(['Alice'])
})

it('API 失敗時顯示錯誤', async () => {
  vi.mocked(fetchUsers).mockRejectedValue(new Error('network down'))
  const w = mount(UserList)
  await flushPromises()
  expect(w.find('[role="alert"]').text()).toBe('network down')
})
```

幾個要點：

- **`vi.mock` 替換模組**：`./api` 被整個換成假的 `fetchUsers`，測試不會真的發出網路請求，也不依賴後端是否可用
- **`flushPromises`**：`onMounted` 裡的 `await` 需要等到微任務結束才會更新畫面，`flushPromises` 會把已經 resolve 的 Promise 後續處理全部跑完，這是非同步元件測試的基本工具，它不會等還在跑的計時器或真正的網路請求，所以 API 要先 mock
- **用 `role="alert"` 找錯誤訊息**：選擇器用無障礙的角色而不是 class 名稱，改樣式時測試不會壞掉，也順便確認錯誤有被標記為警示

### 假資料放在哪一層

`vi.mock('./api')` 換掉的是模組，檔案搬家或改用別的請求函式庫，測試就要跟著改，另外兩個位置也很常用：

| 替換的位置 | 適合 | 代價 |
| --- | --- | --- |
| 模組（`vi.mock`） | 只關心元件的狀態 | 測不到網址、參數、狀態碼 |
| 網路層（msw） | 請求函式有自己的邏輯，例如 401、重試 | 要維護假的端點 |
| 真的後端 | 少量關鍵流程 | 慢，資料要能重設 |

元件測試從模組開始，一旦請求函式開始有自己的邏輯，就把假資料移到網路層，請求函式也會一起被測到，下面以 msw 3 示範，第 2 版的 `http` 是從 `msw` 匯入，對應的選項叫 `onUnhandledRequest`，`fetchOrders` 是[路由那篇](/posts/vue-router-data-loading/)列表頁用的請求函式，會把條件放進查詢參數：

```ts
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { http, HttpResponse } from 'msw/http'
import { setupServer } from 'msw/node'
import { fetchOrders } from './api'

const server = setupServer(
  http.get('/api/orders', ({ request }) => {
    const status = new URL(request.url).searchParams.get('status')
    return HttpResponse.json([{ id: 7, status }])
  }),
)

beforeAll(() => server.listen({ onUnhandledFrame: 'error' })) // 漏掉的請求直接失敗，不會真的送出去
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

it('查詢條件有放進網址', async () => {
  expect(await fetchOrders({ status: 'paid', page: 1 })).toEqual([{ id: 7, status: 'paid' }])
})
```

## 測試事件與 props

子元件的對外合約是 props 與 emits，測試時直接檢查這兩者，下面是[元件的 TypeScript 型別](/posts/vue-typescript-components/)那篇 `Badge` 元件的測試，檢查輸出文字、`setProps()` 之後的更新，以及點擊時發出的事件：

```ts
import { it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import Badge from './Badge.vue'

it('顯示 label 與 count', () => {
  const w = mount(Badge, { props: { label: 'Vue', count: 3 } })
  expect(w.text()).toBe('Vue · 3')
})

it('setProps 更新後畫面跟著變', async () => {
  const w = mount(Badge, { props: { label: 'Vue', count: 1 } })
  await w.setProps({ count: 5 })
  expect(w.text()).toContain('Vue · 5')
})

it('點擊時發出 select 事件', async () => {
  const w = mount(Badge, { props: { label: 'Vue', count: 3 } })
  await w.trigger('click')
  expect(w.emitted('select')).toEqual([[{ label: 'Vue', count: 3 }]])
})
```

`emitted('事件名')` 會回傳每次呼叫的參數陣列，外層是第幾次、內層是該次的參數，用它來檢查子元件對父元件說了什麼

## 測試 Pinia store

Store 不依賴元件，直接測試最單純，以 [Pinia Store 設計](/posts/pinia-store-design/)的購物車為例，每個測試開始時建立新的 Pinia 實例，並清掉 localStorage，因為這個 store 建立時會從那裡讀回上一個測試存的內容：

```ts
import { beforeEach, it, expect } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useCartStore } from './stores/cart'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})

it('同一商品加兩次只增加數量', () => {
  const cart = useCartStore()
  cart.add({ id: 'kb', name: '鍵盤', price: 990 })
  cart.add({ id: 'kb', name: '鍵盤', price: 990 })
  expect(cart.count).toBe(2)
})
```

## 測試真實的頁面：Router、Pinia 與元件庫

前面的元件都沒有外部依賴，專案裡的頁面不是這樣，下面這個訂單頁讀網址、用[登入 store](/posts/vue-admin-auth/)判斷權限，還用了 Element Plus 的按鈕：

```vue
<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useAuthStore } from './stores/auth'
import { fetchOrders, type Order } from './api'

const route = useRoute()
const auth = useAuthStore()
const orders = ref<Order[]>([])

watch(
  () => String(route.query.status ?? ''),
  async (status) => {
    orders.value = await fetchOrders({ status, page: 1 })
  },
  { immediate: true },
)
</script>

<template>
  <h1>訂單</h1>
  <ul>
    <li v-for="o in orders" :key="o.id">
      <RouterLink :to="`/orders/${o.id}`">訂單 {{ o.id }}</RouterLink>
      <ElButton v-if="auth.can('orders.refund')">退款</ElButton>
    </li>
  </ul>
</template>
```

直接 `mount(OrderPage)` 會失敗，每種訊息對應一個缺少的東西：

| 訊息 | 缺什麼 |
| --- | --- |
| `injection "Symbol(route location)" not found` | Router |
| `"getActivePinia()" was called but there was no active Pinia` | Pinia |
| `Failed to resolve component: ElButton` | 元件庫，只有警告，畫面會少東西 |

應用程式在 `main.ts` 裝了什麼，測試就要裝什麼，把它包成一個共用函式，每個頁面測試都從這裡掛載：

```ts
import { vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createTestingPinia } from '@pinia/testing'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { Component } from 'vue'
import ElementPlus from 'element-plus'

export async function mountPage(page: Component, path = '/', initialState = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:all(.*)*', component: page }],
  })
  await router.push(path) // 先完成導航，元件一掛載就讀得到 route.query

  const wrapper = mount(page, {
    global: {
      plugins: [
        router,
        ElementPlus,
        // 只替換會發請求的 action，can() 這種純判斷要真的執行
        createTestingPinia({
          createSpy: vi.fn,
          initialState,
          stubActions: ['ensureLoaded', 'login', 'logout'],
        }),
      ],
    },
  })
  return { wrapper, router }
}
```

測試就能回到只描述行為：

```ts
import { expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import OrderPage from './OrderPage.vue'
import { mountPage } from './mountPage'
import { fetchOrders } from './api'

vi.mock('./api', () => ({ fetchOrders: vi.fn() }))

it('依網址的條件載入，沒有權限就看不到退款', async () => {
  vi.mocked(fetchOrders).mockResolvedValue([{ id: 7, status: 'paid' }])
  const { wrapper } = await mountPage(OrderPage, '/orders?status=paid')
  await flushPromises()

  expect(fetchOrders).toHaveBeenCalledWith({ status: 'paid', page: 1 })
  expect(wrapper.get('a').attributes('href')).toBe('/orders/7')
  expect(wrapper.text()).not.toContain('退款')
})

it('有權限才顯示退款', async () => {
  vi.mocked(fetchOrders).mockResolvedValue([{ id: 7, status: 'paid' }])
  const { wrapper } = await mountPage(OrderPage, '/orders', {
    auth: { user: { name: 'manager', permissions: ['orders.refund'] } },
  })
  await flushPromises()
  expect(wrapper.get('button').text()).toBe('退款')
})
```

`createTestingPinia` **預設會把所有 action 換成空函式**，setup store 回傳的每個函式都算 action，連 `can()` 這種純判斷也會變成永遠回傳 `undefined`，權限測試就會莫名其妙地「看不到按鈕」，用 `stubActions` 列出真正要換掉的名稱就能避免，`createSpy` 則是沒開 Vitest 的 `globals` 時必填

什麼時候用真的、什麼時候用替身：

- **Router 用真的**：搭配 `createMemoryHistory`，連結與查詢參數都會照實運作，比自己假造 `useRoute` 省事
- **store 用真的狀態，只替換會發請求的 action**：起始資料用 `initialState` 給
- **元件庫用真的**：斷言看文字與角色，不看它的 class，只有某個元件在 jsdom 跑不動（圖表、富文本編輯器）才用 `global.stubs` 換掉那一個
- **API 用替身**：放在哪一層見前面的表

元件庫在 jsdom 裡可能還缺其他東西，例如匯入 CSS 的處理或 `ResizeObserver`，先看它官方的測試說明再動手補，Vuetify 就有[一頁專門講這個](https://vuetifyjs.com/en/getting-started/unit-testing/)

## 防抖與計時器

測試有計時器的程式碼，用 Vitest 的 fake timers，不要真的等待：

```ts
import { it, expect, vi } from 'vitest'

it('防抖只執行最後一次', () => {
  vi.useFakeTimers()
  const calls: string[] = []
  const search = debounce((q: string) => calls.push(q), 100)
  search('a')
  search('ab')
  search('abc')
  expect(calls).toEqual([])
  vi.advanceTimersByTime(100)
  expect(calls).toEqual(['abc'])
  vi.useRealTimers()
})
```

`debounce` 的實作與[上一篇效能文章](/posts/vue-rendering-performance/)相同，用 fake timers 讓測試瞬間完成，而且結果不會因為機器快慢而不穩定

## 常見的錯誤寫法

- **大量 snapshot**：`toMatchSnapshot` 會把整個 HTML 存下來，任何排版調整都會讓測試失敗，最後大家只會按「更新」，snapshot 適合少量、結構穩定的輸出，不適合拿來當主要的測試
- **測試 class 名稱或內部 ref**：這些是實作細節，重構時測試會大量失敗，卻沒有發現任何行為錯誤
- **忘了 `await`**：`trigger` 與 `setProps` 都回傳 Promise，沒有 `await` 時，斷言會在 DOM 更新之前執行，結果不穩定
- **在測試之間共用狀態**：store 與模組層級的變數會跨測試殘留，每個測試都應該建立自己的實例，必要時用 `beforeEach` 重設
- **用元件測試去湊完整流程**：登入、跨頁、真實的網路請求，在 jsdom 裡要 mock 掉一大半，測到的東西很少，這類流程交給 [Playwright 端對端測試](/posts/playwright-e2e/)

## 自我檢查

- 能說明為什麼測試不應該直接檢查 ref 的值嗎
- 能用 `vi.mock` 替換 API 模組，讓測試不依賴網路嗎
- 能解釋 `flushPromises` 為什麼在 `onMounted` 的非同步流程中需要嗎
- 能用 `emitted()` 驗證子元件發出的事件與 payload 嗎
- 能寫出一個共用的掛載函式，讓用到 Router、Pinia 與元件庫的頁面可以測試嗎
- 能判斷一個測試該替換模組，還是替換網路層嗎
