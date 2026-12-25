---
title: Vue Router 與資料載入：導航守衛、登入導向與參數變化時的陷阱
description: "頁面資料應該在元件裡抓，還是在路由守衛裡先抓？未登入時怎麼導向登入頁又能回到原本的頁面？從 /users/1 切到 /users/2 為什麼 beforeEnter 不會再跑？這篇用可以測試的例子說明 Vue Router 的導航守衛與資料載入時機"
pubDate: 2026-12-21
tags: [vue, vue-router, frontend]
series: vue
seriesOrder: 8
---

單頁應用的路由切換，本質上是「換掉一個元件，同時決定要顯示哪份資料」，資料要在什麼時候載入、載入失敗怎麼辦、未登入的使用者能不能進來，這些問題的答案都藏在 Vue Router 的導航守衛（navigation guards）裡

這一篇用一個最小的登入與使用者頁面範例，說明三件事：未登入的導向、資料載入的時機，以及參數變化時最容易踩的陷阱，範例可以用 Vitest 執行，不需要真的瀏覽器

## 先定義路由與守衛

```ts
import { createRouter, createMemoryHistory, type RouteRecordRaw } from 'vue-router'

// 示範用，SSR 時模組狀態會被所有請求共用，正式專案改放 Pinia store
export const session = { loggedIn: false }
const Blank = { render: () => null }

export const loads: string[] = []

export const routes: RouteRecordRaw[] = [
  { path: '/login', name: 'login', component: Blank },
  { path: '/', name: 'home', component: Blank, meta: { requiresAuth: true } },
  {
    path: '/users/:id',
    name: 'user',
    component: Blank,
    meta: { requiresAuth: true },
    props: true,
    beforeEnter: (to) => {
      // 每次「進入」這個路由時執行一次
      loads.push(String(to.params.id))
    },
  },
]

export function makeRouter() {
  const router = createRouter({ history: createMemoryHistory(), routes })
  router.beforeEach((to) => {
    if (to.meta.requiresAuth && !session.loggedIn) {
      return { name: 'login', query: { redirect: to.fullPath } }
    }
  })
  return router
}
```

`createMemoryHistory` 讓路由不依賴瀏覽器的網址列，測試與 SSR 都會用到，正式應用通常換成 `createWebHistory()`，其餘程式碼不變

`beforeEach` 是全域守衛，每次導航都會經過，`meta.requiresAuth` 標記哪些頁面需要登入，守衛回傳一個路由位置物件時，就會取消原本的導航，改去那個位置，這裡把原本的網址放進 `redirect` 查詢參數，登入成功後就能跳回去，這是使用者最常期待的行為

登入頁讀取這個參數時要先檢查，因為網址任何人都能改，直接拿來跳轉會變成開放重導向（open redirect）漏洞：

```ts
import { useRoute, useRouter } from 'vue-router'

const route = useRoute()
const router = useRouter()

function afterLogin() {
  const target = route.query.redirect
  // 只接受單一 / 開頭的站內路徑，擋掉 //evil.example 這類網址
  const isInternal = typeof target === 'string' && /^\/(?![/\\])/.test(target)
  return router.push(isInternal ? target : '/')
}
```

## 測試導向

```ts
import { it, expect, beforeEach } from 'vitest'
import { makeRouter, session } from './router'

beforeEach(() => {
  session.loggedIn = false
})

it('未登入時導向登入頁，並帶上原本的目的地', async () => {
  const router = makeRouter()
  await router.push('/users/1')
  expect(router.currentRoute.value.path).toBe('/login')
  expect(router.currentRoute.value.query.redirect).toBe('/users/1')
})

it('登入後可以進入受保護的頁面', async () => {
  session.loggedIn = true
  const router = makeRouter()
  await router.push('/users/1')
  expect(router.currentRoute.value.params.id).toBe('1')
})
```

把守衛拆成獨立的函式再測試也可以，但直接透過 `router.push` 測試，能同時涵蓋守衛與路由設定，而且不需要掛載任何元件

## 資料應該在哪裡載入

載入資料通常有三個地方可以選：

| 位置 | 優點 | 缺點 |
| --- | --- | --- |
| 元件的 `onMounted` 或 `watch` | 最直覺，元件自己管理載入、錯誤與取消 | 畫面會先顯示空白或載入中，子元件也可能重複請求 |
| 路由的 `beforeEnter` | 資料準備好才進入頁面，畫面不會閃爍 | 守衛會阻擋導航，慢的請求會讓整個切換變慢，錯誤處理要自己想 |
| 全域的 `beforeEach` | 集中管理權限與共用的前置資料 | 每次導航都會執行，容易變成什麼都往裡面塞 |

權限檢查適合放在全域守衛，但前端守衛只負責導向，在瀏覽器裡可以被繞過，API 仍要自己驗證身分與權限，與頁面資料相關的載入，多數情況下放在元件裡並搭配 loading 與錯誤狀態，比較容易維護，`beforeEnter` 適合少數「沒有資料就不應該顯示頁面」的情境

## 陷阱：參數變化不會重新進入路由

`/users/1` 切到 `/users/2` 時，路由記錄是同一個，只是參數變了，Vue Router 的文件明確說明，`beforeEnter` 只在進入路由時執行，參數、查詢字串或雜湊值改變時不會再執行，下面的測試確認這個行為：

```ts
it('beforeEnter 只在進入路由時執行，參數改變不會再執行', async () => {
  session.loggedIn = true
  loads.length = 0
  const router = makeRouter()
  await router.push('/users/1')
  await router.push('/users/2')
  expect(loads).toEqual(['1']) // 2 不會被載入
})
```

同樣的問題也發生在元件上：同一個元件在 `/users/1` 與 `/users/2` 之間不會重新掛載（mount），`onMounted` 只會執行一次，解法是監聽參數：

```vue
<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { fetchUser, type User } from './api'

const route = useRoute()
const user = ref<User | null>(null)

watch(
  () => route.params.id,
  async (id, _oldId, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort()) // 參數又變了，取消上一次的請求
    try {
      user.value = await fetchUser(String(id), controller.signal)
    } catch (e) {
      if (!controller.signal.aborted) throw e
    }
  },
  { immediate: true }, // 首次進入時也執行一次
)
</script>
```

`immediate: true` 讓首次進入與參數變化走同一段程式碼，避免兩處邏輯不一致，取消舊請求則避免快速切換時，較慢的 `/users/1` 蓋掉 `/users/2`（見 [Composable 設計](/posts/vue-composables-patterns/)）

如果希望每個使用者頁面都從乾淨的狀態開始，不沿用上一位的表單草稿，可以在該頁的外層加上 `:key="route.params.id"`，參數改變時就會重新建立元件，代價是重新掛載的成本，不建議用 `route.fullPath` 當 key，它包含查詢字串與雜湊值，改個篩選條件也會重建整頁

## 路由的懶載入

頁面元件可以用動態 `import` 懶載入，讓首次載入時不必下載所有頁面的程式碼：

```ts
{
  path: '/users/:id',
  component: () => import('./pages/UserPage.vue'),
}
```

這讓 Vite 把每個頁面切成獨立的 chunk，懶載入的 chunk 下載時間仍會計入導航時間，所以對重要的頁面（例如首頁）通常還是直接匯入

## 常見陷阱

- **守衛裡忘了 `return`**：守衛若在某些分支沒有回傳值，導航會照常進行，權限檢查就形同虛設，建議每個分支都明確處理
- **守衛裡拋出錯誤**：未處理的錯誤會讓導航停在原地，使用者看到的是沒有反應的按鈕，應該用 `try/catch` 包起來，失敗時導向錯誤頁或回傳一個路由位置
- **把整個 API 的回應存進 `meta`**：`meta` 適合放靜態設定，例如是否需要登入、標題，動態資料應該放在 store 或元件狀態裡

## 自我檢查

- 能說明為什麼 `beforeEnter` 在參數改變時不會再執行嗎
- 能寫出一個 `beforeEach`，未登入時導向登入頁並保留 `redirect` 查詢參數嗎
- 能判斷一段資料載入應該放在守衛、元件還是全域守衛嗎
- 能解釋 `watch` 加上 `immediate: true` 為什麼比只寫 `onMounted` 更適合參數化的頁面嗎
