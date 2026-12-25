---
title: Vue 元件測試：Vitest 與 Vue Test Utils 的實戰寫法
description: "元件測試要測實作細節還是使用者看得到的行為？Vue Test Utils 的 mount、setProps、emitted 怎麼用？載入中、錯誤與 API 失敗的狀態要怎麼 mock？這篇用可以執行的 Vitest 測試，說明元件測試的基本功與常見的錯誤寫法"
pubDate: 2026-12-21
tags: [vue, testing, vitest]
series: vue
seriesOrder: 10
---

測試的目的是讓重構時有安全感，也讓「這個元件到底應該做什麼」有可以執行的答案，Vue 生態系目前的標準組合是 Vitest 作為測試執行器，搭配 Vue Test Utils 掛載元件與操作 DOM，這一篇用一個小元件說明基本功，範例都可以直接執行

範例需要 `vitest`、`@vue/test-utils`、`jsdom` 與 `@vitejs/plugin-vue`，`vitest.config.ts` 的設定如下：

```ts
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  test: { environment: 'jsdom' },
})
```

`environment: 'jsdom'` 提供模擬的瀏覽器 DOM，讓元件可以掛載到虛擬的頁面上，`plugin-vue` 負責編譯 `.vue` 檔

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

## 測試事件與 props

子元件的對外合約是 props 與 emits，測試時直接檢查這兩者，下面是第 6 篇 `Badge` 元件的測試，檢查輸出文字、`setProps()` 之後的更新，以及點擊時發出的事件：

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

Store 不依賴元件，直接測試最單純，第 7 篇的購物車範例，每個測試開始時建立新的 Pinia 實例，並清掉 localStorage，因為這個 store 建立時會從那裡讀回上一個測試存的內容：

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

如果元件要在測試中使用 store，但不想連同 store 的真實行為一起測試，`@pinia/testing` 提供的 `createTestingPinia` 可以替換 action，這裡不展開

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

`debounce` 的實作與上一篇效能文章相同，用 fake timers 讓測試瞬間完成，而且結果不會因為機器快慢而不穩定

## 常見的錯誤寫法

- **大量 snapshot**：`toMatchSnapshot` 會把整個 HTML 存下來，任何排版調整都會讓測試失敗，最後大家只會按「更新」，snapshot 適合少量、結構穩定的輸出，不適合拿來當主要的測試
- **測試 class 名稱或內部 ref**：這些是實作細節，重構時測試會大量失敗，卻沒有發現任何行為錯誤
- **忘了 `await`**：`trigger` 與 `setProps` 都回傳 Promise，沒有 `await` 時，斷言會在 DOM 更新之前執行，結果不穩定
- **在測試之間共用狀態**：store 與模組層級的變數會跨測試殘留，每個測試都應該建立自己的實例，必要時用 `beforeEach` 重設

## 自我檢查

- 能說明為什麼測試不應該直接檢查 ref 的值嗎
- 能用 `vi.mock` 替換 API 模組，讓測試不依賴網路嗎
- 能解釋 `flushPromises` 為什麼在 `onMounted` 的非同步流程中需要嗎
- 能用 `emitted()` 驗證子元件發出的事件與 payload 嗎
