---
title: Vue Router 與資料載入：導航守衛、登入導向與參數變化時的陷阱
description: "頁面資料應該在元件裡抓，還是在路由守衛裡先抓？未登入時怎麼導向登入頁又能回到原本的頁面？從 /users/1 切到 /users/2 為什麼 beforeEnter 不會再跑？上線後重新整理為什麼變 404？列表的篩選條件怎麼留在網址？這篇用可以測試的例子說明 Vue Router 的導航守衛與資料載入時機"
pubDate: 2026-12-21
tags: [vue, vue-router, frontend]
series: vue
seriesOrder: 8
---

單頁應用的路由切換，本質上是「換掉一個元件，同時決定要顯示哪份資料」，資料要在什麼時候載入、載入失敗怎麼辦、未登入的使用者能不能進來，這些問題的答案都藏在 Vue Router 的導航守衛（navigation guards）裡

這一篇用一個最小的登入與使用者頁面範例，說明未登入的導向、資料載入的時機、參數變化時最容易踩的陷阱，以及列表條件怎麼放進網址，範例可以用 Vitest 執行，不需要真的瀏覽器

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

`createMemoryHistory` 讓路由不依賴瀏覽器的網址列，測試與 SSR 都會用到，正式應用通常換成 `createWebHistory()`，路由與守衛不用改，但伺服器要多一條設定，見[後面的部署段落](#部署伺服器要把未知路徑交給-indexhtml)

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

這裡的 `session.loggedIn` 是同步的布林值，真實專案的登入狀態要等 API 回來才知道，重新整理時守衛如果不等它，已登入的人也會被導到登入頁，角色權限、選單過濾、登入過期也都接在這個守衛上，完整做法見[後台的登入與權限](/posts/vue-admin-auth/)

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

## 列表的條件放進網址

後台列表選了「已付款」、翻到第三頁，點進明細再按上一頁，條件全部不見，因為篩選與頁碼存在元件的 `ref` 裡，元件一卸載就沒了，放進查詢參數就能解決，還能把網址直接貼給同事：

```vue
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter, type LocationQueryValue } from 'vue-router'
import { fetchOrders, type Order } from './api'

const route = useRoute()
const router = useRouter()
const orders = ref<Order[]>([])

// ?status=a&status=b 會得到陣列，只取第一個
const first = (v: LocationQueryValue | LocationQueryValue[] | undefined) =>
  (Array.isArray(v) ? v[0] : v) ?? ''

// 網址是唯一來源，讀的時候轉型並補預設值，不另外存一份 ref
const status = computed(() => first(route.query.status))
const page = computed(() => Math.max(1, Math.trunc(Number(first(route.query.page))) || 1))

// 改條件：取代目前的紀錄，並回到第一頁
function setStatus(value: string) {
  router.replace({ query: { ...route.query, status: value || undefined, page: undefined } })
}

// 換頁：留下紀錄，按上一頁會回到前一頁
function goPage(n: number) {
  router.push({ query: { ...route.query, page: n } })
}

watch(
  [status, page],
  async ([status, page], _old, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      orders.value = await fetchOrders({ status, page }, controller.signal)
    } catch (e) {
      if (!controller.signal.aborted) throw e
    }
  },
  { immediate: true },
)
</script>

<template>
  <label for="status">狀態</label>
  <select id="status" :value="status" @change="setStatus(($event.target as HTMLSelectElement).value)">
    <option value="">全部</option>
    <option value="paid">已付款</option>
  </select>
  <ul>
    <li v-for="o in orders" :key="o.id">
      <RouterLink :to="{ name: 'order', params: { id: o.id } }">訂單 {{ o.id }}</RouterLink>
    </li>
  </ul>
  <button type="button" :disabled="page === 1" @click="goPage(page - 1)">上一頁</button>
  <button type="button" @click="goPage(page + 1)">下一頁</button>
</template>
```

- **網址是唯一來源**：`status` 與 `page` 都是從 `route.query` 算出來的，不要再存一份 `ref`，兩邊互相同步很容易漏掉其中一個方向
- **讀的時候要轉型**：查詢參數永遠是字串，而且任何人都能改，`?page=abc`、`?page=-2` 在這裡都會變成第 1 頁
- **改條件用 `replace`，換頁用 `push`**：每改一次篩選就留一筆紀錄的話，使用者要按很多次上一頁才離得開，換頁則通常期待能退回前一頁
- **改條件要回到第一頁**：停在第三頁改條件，新結果可能只有一頁，畫面就是空的

參數變了就由同一個 `watch` 重抓，不用在每個按鈕裡呼叫一次，從明細返回時也走同一條路，想讓返回時立刻看到舊資料、不要閃一下載入中，就需要快取，見[伺服器資料的快取與失效](/posts/vue-server-state/)

## 路由的懶載入

頁面元件可以用動態 `import` 懶載入，讓首次載入時不必下載所有頁面的程式碼：

```ts
{
  path: '/users/:id',
  component: () => import('./pages/UserPage.vue'),
}
```

這讓 Vite 把每個頁面切成獨立的 chunk，懶載入的 chunk 下載時間仍會計入導航時間，所以對重要的頁面（例如首頁）通常還是直接匯入

## 部署：伺服器要把未知路徑交給 index.html

用 `createWebHistory()` 上線後，從選單點進 `/orders/12` 正常，重新整理或把網址貼給別人卻是 404，因為點選單時是 Vue Router 在瀏覽器裡換頁，重新整理則是真的向伺服器要 `/orders/12` 這個檔案，而它不存在，要請伺服器在找不到檔案時改回 `index.html`：

```nginx
server {
  listen 80;
  root /usr/share/nginx/html;

  location / {
    try_files $uri $uri/ /index.html;
  }

  # 帶 hash 的檔案找不到就回 404，不要回 index.html
  location /assets/ {
    try_files $uri =404;
  }
}
```

IIS 要先裝 URL Rewrite 模組再加 `web.config`，其他伺服器的寫法見 [Vue Router 官方說明](https://router.vuejs.org/guide/essentials/history-mode.html)，前端檔案由 ASP.NET Core 提供時，把建置結果放進 `wwwroot`，加上這三行：

```csharp
app.UseStaticFiles();
app.Map("/api/{**rest}", () => Results.NotFound()); // 打錯的 API 網址不要回 HTML
app.MapFallbackToFile("index.html");
```

副作用是伺服器從此不會對頁面網址回 404，打錯的網址也會拿到 `index.html` 與 200，所以路由表最後要加一條萬用路由，自己顯示找不到頁面：

```ts
{ path: '/:pathMatch(.*)*', name: 'not-found', component: NotFound }
```

`/assets/` 要排除在外，舊分頁請求已經刪掉的 chunk 時，拿到 HTML 會變成看不懂的模組載入錯誤，舊檔案該保留多久見[前端快取與 CDN](/posts/frontend-caching-cdn/)

## 換成 Nuxt 時，這些寫在哪裡

Nuxt 底下一樣是 Vue Router，但路由器由框架建立，不要自己再呼叫一次 `createRouter`：

| Vue Router | Nuxt 4 |
| --- | --- |
| `routes` 陣列 | `app/pages/` 的檔案，`users/[id].vue` 對應 `/users/:id` |
| `router.beforeEach` | `app/middleware/auth.global.ts` |
| 單一路由的 `beforeEnter` | 具名中介層，由頁面指定 |
| `meta` | 頁面裡的 `definePageMeta()` |

`useRoute`、`router.push` 的用法與參數變化的陷阱都相同，差別在全域中介層第一次載入時會在伺服器與瀏覽器各跑一次，所以登入檢查不能依賴 localStorage，資料載入也改用 [`useFetch`](/posts/nuxt3-data-fetching/)

## 常見陷阱

- **守衛裡忘了 `return`**：守衛若在某些分支沒有回傳值，導航會照常進行，權限檢查就形同虛設，建議每個分支都明確處理
- **守衛裡拋出錯誤**：未處理的錯誤會讓導航停在原地，使用者看到的是沒有反應的按鈕，應該用 `try/catch` 包起來，失敗時導向錯誤頁或回傳一個路由位置
- **把整個 API 的回應存進 `meta`**：`meta` 適合放靜態設定，例如是否需要登入、標題，動態資料應該放在 store 或元件狀態裡

## 自我檢查

- 能說明為什麼 `beforeEnter` 在參數改變時不會再執行嗎
- 能寫出一個 `beforeEach`，未登入時導向登入頁並保留 `redirect` 查詢參數嗎
- 能判斷一段資料載入應該放在守衛、元件還是全域守衛嗎
- 能解釋 `watch` 加上 `immediate: true` 為什麼比只寫 `onMounted` 更適合參數化的頁面嗎
- 能說明篩選條件放在網址，比放在 `ref` 多了哪些好處嗎
- 能解釋為什麼點選單正常、重新整理卻 404 嗎
