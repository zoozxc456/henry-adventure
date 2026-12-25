---
title: Nuxt 資料取得：useFetch、useAsyncData 與 $fetch 怎麼分工
description: "為什麼 Nuxt 不能照 Vue 的習慣在 onMounted 裡抓資料？同一段 setup 程式碼在伺服器與瀏覽器各跑一次，資料怎麼避免抓兩次？useFetch、useAsyncData 與 $fetch 各自的位置在哪裡？後端是獨立的 .NET API 時怎麼接，登入過期要在哪裡處理？這篇用一個可以建置並實際請求的 Nuxt 範例說明"
pubDate: 2026-12-21
tags: [vue, nuxt, ssr]
series: vue
seriesOrder: 11
---

前面的測試與 Pinia 文章都是純 Vue，Nuxt 則是全端框架，多了一個需要處理的問題：頁面會在伺服器先渲染成 HTML，再到瀏覽器接手，資料取得要同時考慮這兩端，否則會出現首屏空白、同一筆資料抓兩次，或是伺服器與瀏覽器的內容對不上，這一篇假設頁面已經決定要用 SSR，還沒決定的話先看 [SSR 還是 CSR](/posts/ssr-csr-nuxt3/)

這一篇的範例以 Nuxt 4 驗證過：建置後用 `node .output/server/index.mjs` 啟動，用 `curl` 確認伺服器端渲染的 HTML 裡確實有資料

## 為什麼不能照 Vue 的習慣寫

純 Vue 的寫法通常是在 `onMounted` 裡呼叫 API，但伺服器端渲染時不會執行 `onMounted`，所以伺服器輸出的 HTML 裡沒有資料，使用者在 JavaScript 執行前看到的是缺了資料的頁面，不執行 JavaScript 的爬蟲也讀不到內容

另一種直覺的寫法是在 `setup` 裡直接呼叫 `$fetch`，問題是這段程式碼會在伺服器執行一次，把 HTML 送到瀏覽器後，瀏覽器又會再執行一次，同一個請求發了兩次，Nuxt 的解法是讓伺服器把抓到的資料序列化放進 HTML，瀏覽器端直接還原，不再重新請求，這個機制由 `useFetch` 與 `useAsyncData` 提供

## 三個工具的分工

| 工具 | 用途 | 會在伺服器與瀏覽器之間共享結果 |
| --- | --- | --- |
| `$fetch` | 發出任意請求，例如使用者點擊送出 | 否 |
| `useFetch` | 以 URL 為主的資料取得，頁面初次載入使用 | 是 |
| `useAsyncData` | 自訂的非同步來源，例如組合多個請求 | 是 |

簡單的原則是：頁面載入時需要的資料用 `useFetch` 或 `useAsyncData`，使用者操作之後才發生的請求（送出表單、刪除）用 `$fetch`

不是從 API 來的共用狀態，不要用模組層級的 `ref`，伺服器上的模組由所有使用者共用，在 Nuxt 實測，把計數器放在模組層級，四個不同的請求會看到 1、2、3、4，換成 `useState` 則每個請求都從頭開始，依資料的性質選：

| 資料 | 用什麼 |
| --- | --- |
| API 回來的資料 | `useFetch`、`useAsyncData` |
| 跨元件共用的狀態 | `useState`，有邏輯時用 [Pinia](/posts/pinia-store-design/) |
| 伺服器也要知道的偏好（主題、語系） | `useCookie` |

判斷方式是「伺服器渲染第一個畫面時需不需要它」，需要就放 Cookie，主題存在 localStorage 的話，伺服器只能先輸出預設的淺色，瀏覽器接手後才變深色，畫面就會閃一下：

```ts
const theme = useCookie('theme', { default: () => 'light' }) // 讀寫都像 ref，伺服器端也讀得到
```

## 伺服器端的 API：server routes

Nuxt 的 `server/api` 目錄會變成 API 路由，下面的 `users.get.ts` 同時示範了查詢參數與資料過濾：

```ts
export default defineEventHandler((event) => {
  const page = Number(getQuery(event).page ?? 1)
  if (page > 2) throw createError({ statusCode: 404, statusMessage: 'Page not found' })
  return [
    { id: 1, name: 'Alice', password: 'x' },
    { id: 2, name: 'Bob', password: 'y' },
  ].map(({ password, ...u }) => u)
})
```

`map` 把密碼欄位拿掉，這一步必須在伺服器完成，前端收到的 JSON 任何人都看得到，不要依賴前端的 `v-if` 來隱藏敏感欄位

`createError` 會回傳對應的 HTTP 狀態碼，前端的 `useFetch` 會把它放進 `error`，回應本體在 `error.data`，要顯示給使用者的文字從 `error.data.message` 取，不要用 `error.statusMessage`，它來自 HTTP 狀態文字，而 HTTP/2 沒有這個欄位，換頁時會是空的

## 後端是獨立的服務時

很多專案的 API 是另一個服務，例如 ASP.NET Core，這時 `server/api` 不寫商業邏輯，要決定的是瀏覽器怎麼連到它：

| 接法 | 適合 | 代價 |
| --- | --- | --- |
| 瀏覽器直連 | 公開的 API | 要設 [CORS](/posts/fetch-cors/)，網址會公開 |
| `routeRules` 代理 | 單純轉送，網址固定 | 網址在建置時就寫進去 |
| server route 轉送 | 網址依環境變動，或要加私密標頭 | 多一個檔案 |

**多數後台與會員網站選第三種**：瀏覽器只看到自己的網域，登入 Cookie 不用處理跨網域，同一份建置也能部署到測試與正式環境，網址放在 `runtimeConfig`：

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  runtimeConfig: {
    apiOrigin: '', // 只有伺服器讀得到，由 NUXT_API_ORIGIN 覆寫
    public: {
      siteName: '', // 會送到瀏覽器，由 NUXT_PUBLIC_SITE_NAME 覆寫
    },
  },
})
```

```ts
// server/api/[...].ts，更明確的路由（例如 users.get.ts）會優先
export default defineEventHandler((event) => {
  const { apiOrigin } = useRuntimeConfig(event)
  return proxyRequest(event, apiOrigin + event.path)
})
```

```bash
NUXT_API_ORIGIN=http://orders-api:8080 node .output/server/index.mjs
```

- **環境變數的名稱是固定規則**：`NUXT_` 加上大寫底線的設定名稱，而且要先在 `runtimeConfig` 宣告，才會在[啟動時覆寫](https://nuxt.com/docs/4.x/guide/going-further/runtime-config)
- **不要在設定檔寫 `process.env.API_URL`**：那是建置時讀取的，換環境就要重新建置，`routeRules` 的代理網址也一樣，實測會直接寫進建置結果，網址固定時的寫法見 [SSR 還是 CSR](/posts/ssr-csr-nuxt3/)
- **`public` 底下的一切都會出現在瀏覽器**：金鑰只能放在外層，也不要經由 `useState` 或 API 回應帶出去
- **轉送時附加金鑰要限定路徑**：在這個全部轉送的檔案加上金鑰，等於任何訪客都能借用它，只在需要的那支 server route 裡加

## 頁面中的 useFetch

```vue
<script setup lang="ts">
interface User {
  id: number
  name: string
}

const page = ref(1)

const { data: users, status, error, refresh } = await useFetch<User[]>('/api/users', {
  query: { page },
  watch: [page],
})

const nextPage = () => {
  page.value++
}
</script>

<template>
  <main>
    <p v-if="status === 'pending'">載入中</p>
    <p v-else-if="error" role="alert">{{ error.data?.message }}</p>
    <ul v-else>
      <li v-for="u in users" :key="u.id">{{ u.name }}</li>
    </ul>
    <button type="button" @click="nextPage">下一頁</button>
    <button type="button" @click="refresh()">重新整理</button>
  </main>
</template>
```

這裡有幾個重點：

- **`await useFetch`**：在 `setup` 頂層使用 `await` 時，Nuxt 會等資料回來再渲染（`server: false` 除外，見後面的選項說明），這樣伺服器的 HTML 就包含資料，`<script setup>` 的頂層 `await` 需要搭配 `Suspense` 的機制，Nuxt 會自動處理
- **`query` 接受 ref**：`page` 是 ref，`query: { page }` 會把它的值放進網址的查詢參數
- **`watch: [page]`**：明確指定 `page` 變動時要重新請求，讓請求依賴哪些響應式值在程式碼裡一眼看得出來
- **`status` 與 `error`**：`status` 會依序經過 `pending` 與 `success` 或 `error`，`error` 是 `useFetch` 的錯誤物件，不要只依靠 `data` 是否有值來判斷錯誤

## useAsyncData：自訂來源與轉換

當資料來源不是單一 URL，例如要組合多個請求，或要做資料轉換，就用 `useAsyncData`，第一個參數是唯一的 `key`，第二個參數是回傳 Promise 的函式：

```vue
<script setup lang="ts">
const { data } = await useAsyncData(
  'about-stats',
  () => $fetch('/api/users').then((list) => ({ total: list.length })),
  {
    transform: (d) => ({ ...d, label: `共 ${d.total} 位` }),
  },
)
</script>

<template>
  <p>{{ data?.label }}</p>
</template>
```

`key` 必須在整個應用內唯一，Nuxt 用它來判斷快取與是否要共享結果，`transform` 在結果回來後執行，適合把後端格式整理成前端需要的樣子，注意這裡的 `$fetch` 是在 `useAsyncData` 的回呼中呼叫的，所以結果會被共享，不會重複請求

`$fetch` 在伺服器端不會帶上使用者的 cookie，需要登入的 API 會變成未登入，這時在 `setup` 先取得 `const requestFetch = useRequestFetch()`，回呼裡改呼叫 `requestFetch`，`useFetch` 請求站內路徑時則會自動轉送

## 送出資料與共用的請求設定

讀取之外，每個頁面還會遇到送出表單、欄位錯誤與登入過期，401 如果每頁各自處理，遲早會有一頁忘記，先用外掛建立一個共用的 `$api`：

```ts
// app/plugins/api.ts
export default defineNuxtPlugin((nuxtApp) => {
  const api = $fetch.create({
    // 伺服器端渲染時，把使用者的 cookie 一起轉給 API
    headers: import.meta.server ? useRequestHeaders(['cookie']) : undefined,
    async onResponseError({ response }) {
      if (response.status !== 401) return
      await nuxtApp.runWithContext(() => {
        const redirect = useRoute().fullPath
        return navigateTo({ path: '/login', query: { redirect } })
      })
    },
  })
  return { provide: { api } }
})
```

```ts
// app/composables/useAPI.ts，讀取用，和 useFetch 用法相同
export const useAPI = createUseFetch((options) => ({
  ...options,
  $fetch: useNuxtApp().$api as typeof $fetch,
}))
```

`createUseFetch` 是 Nuxt 內建的[自訂 useFetch](https://nuxt.com/docs/4.x/guide/recipes/custom-usefetch) 的方法，這裡讓讀取與送出共用同一個 `$api`，規則只寫一次，`$api` 只拿來呼叫站內的 `/api`，因為它會附上使用者的 Cookie，拿去請求外部網址就會外洩

頁面讀取用 `useAPI`，送出用 `$api`：

```vue
<script setup lang="ts">
interface Order {
  id: number
  total: number
}

const { $api } = useNuxtApp()
const { data: orders, refresh } = await useAPI<Order[]>('/api/orders')

const total = ref('')
const errors = ref<Record<string, string[]>>({})
const message = ref('')
const saving = ref(false)

async function submit() {
  if (saving.value) return
  saving.value = true
  errors.value = {}
  message.value = ''
  try {
    await $api('/api/orders', { method: 'POST', body: { total: total.value } })
    total.value = ''
    await refresh()
  } catch (e) {
    const { status, data } = e as { status?: number; data?: { errors?: Record<string, string[]> } }
    if (status === 400 && data?.errors) errors.value = data.errors
    else message.value = '送出失敗，請稍後再試'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <ul>
    <li v-for="o in orders" :key="o.id">{{ o.id }}：{{ o.total }}</li>
  </ul>
  <form novalidate @submit.prevent="submit">
    <label for="total">金額</label>
    <input id="total" v-model="total" inputmode="numeric" :aria-invalid="!!errors.Total" aria-describedby="total-error" />
    <p id="total-error">{{ errors.Total?.join('、') }}</p>
    <button type="submit">新增</button>
    <p role="alert">{{ message }}</p>
  </form>
</template>
```

- **`saving` 擋住重複送出**：連點兩下只會送一次
- **400 與其他錯誤分開**：`errors` 是 ASP.NET Core 驗證失敗的格式，key 是 C# 的屬性名稱，所以是大寫的 `Total`，欄位多的時候怎麼對應、焦點要移到哪裡，見[無障礙表單](/posts/a11y-forms/)
- **成功後 `refresh()`**：重新抓列表，不要自己把新資料塞進陣列，金額、編號都以後端為準
- **這裡沒有寫 401**：`$api` 已經處理，用沒有登入的請求實測，伺服器端渲染時直接回 302 到登入頁，在瀏覽器送出時則是換頁過去

登入頁要怎麼安全地跳回 `redirect`，以及角色權限，見[後台的登入與權限](/posts/vue-admin-auth/)

## 錯誤、延遲與只在客戶端

`useFetch` 與 `useAsyncData` 有幾個常用選項，決定什麼時候抓、要不要阻擋渲染：

- **`lazy: true`**：不等待資料，先渲染頁面，資料回來後再更新，適合不影響首屏的區塊
- **`server: false`**：不在伺服器端抓取，只在瀏覽器執行，適合依賴瀏覽器狀態（例如 localStorage 中的草稿）的資料，偏好設定改放 Cookie 伺服器就讀得到，首次載入時就算寫了 `await`，`data` 在 hydration 完成前仍是空的，要處理等待中的狀態或給 `default`
- **`default`**：指定資料還沒回來時的預設值，避免模板裡直接存取 `undefined` 的屬性
- **`refresh()` 與 `clear()`**：手動重新請求或清除快取的資料，表單送出後常用 `refresh()` 更新列表

內容很少變動的頁面，不必每個請求都在伺服器抓一次，用 [`routeRules`](/posts/ssr-csr-nuxt3/) 改成預先產生或快取，API 回應本身怎麼設快取標頭，見[前端快取與 CDN](/posts/frontend-caching-cdn/)

## 常見陷阱

- **在 setup 裡用 `$fetch` 抓頁面資料**：會造成伺服器與瀏覽器各抓一次，頁面載入的資料應該用 `useFetch` 或 `useAsyncData`
- **忘了 `key` 的唯一性**：兩個 `useAsyncData` 用同一個 key，會共用同一份快取，後抓的會覆蓋先抓的結果
- **依賴沒有寫清楚**：`useFetch` 會追蹤傳入的響應式參數（例如 `query` 裡的 `page`），參數改變時會重新請求；如果依賴藏在別處，讀的人就很難判斷何時會重新請求，把依賴明確寫在請求的參數裡最不容易出錯
- **把敏感資料留在 API 回應中**：前端只能隱藏，無法保密，過濾要在 server route 完成
- **在 `onMounted` 裡抓首屏資料**：SSR 時不會執行，首屏會缺少資料，不執行 JavaScript 的爬蟲也讀不到

## 自我檢查

- 能解釋為什麼 Nuxt 頁面的首屏資料不應該寫在 `onMounted` 裡嗎
- 能說明 `$fetch`、`useFetch` 與 `useAsyncData` 的分工嗎
- 能解釋 `key` 在 `useAsyncData` 中的作用，以及重複使用會發生什麼嗎
- 能說明 `watch` 選項的用途，以及為什麼請求的依賴應該寫在明面上嗎
- 能說出後端網址為什麼要放 `runtimeConfig`，而不是 `process.env` 或 `public` 嗎
- 能說明 401 為什麼要寫在共用的 `$api`，而不是每個頁面嗎
