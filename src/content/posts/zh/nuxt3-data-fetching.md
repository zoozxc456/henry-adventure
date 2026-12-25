---
title: Nuxt 資料取得：useFetch、useAsyncData 與 $fetch 怎麼分工
description: "為什麼 Nuxt 不能照 Vue 的習慣在 onMounted 裡抓資料？同一段 setup 程式碼在伺服器與瀏覽器各跑一次，資料怎麼避免抓兩次？useFetch、useAsyncData 與 $fetch 各自的位置在哪裡？這篇用一個可以建置並實際請求的 Nuxt 範例說明"
pubDate: 2026-12-21
tags: [vue, nuxt, ssr]
series: vue
seriesOrder: 11
---

前面的測試與 Pinia 文章都是純 Vue，Nuxt 則是全端框架，多了一個需要處理的問題：頁面會在伺服器先渲染成 HTML，再到瀏覽器接手，資料取得要同時考慮這兩端，否則會出現首屏空白、同一筆資料抓兩次，或是伺服器與瀏覽器的內容對不上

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

## 錯誤、延遲與只在客戶端

`useFetch` 與 `useAsyncData` 有幾個常用選項，決定什麼時候抓、要不要阻擋渲染：

- **`lazy: true`**：不等待資料，先渲染頁面，資料回來後再更新，適合不影響首屏的區塊
- **`server: false`**：不在伺服器端抓取，只在瀏覽器執行，適合依賴瀏覽器狀態（例如 localStorage 中的偏好）的資料，首次載入時就算寫了 `await`，`data` 在 hydration 完成前仍是空的，要處理等待中的狀態或給 `default`
- **`default`**：指定資料還沒回來時的預設值，避免模板裡直接存取 `undefined` 的屬性
- **`refresh()` 與 `clear()`**：手動重新請求或清除快取的資料，表單送出後常用 `refresh()` 更新列表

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
