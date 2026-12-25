---
title: SSR 還是 CSR？渲染模式選型與 Nuxt 3 混合渲染
description: "首屏慢、SEO 抓不到、伺服器又不想太貴，這篇從 Web 渲染演進講起，拆解 CSR、SSR、Hydration 的運作，再用 Nuxt 3 的 routeRules 做路由級的混合渲染與選型決策"
pubDate: 2026-11-06
tags: [nuxt, vue, frontend, seo]
series: frontend-performance
seriesOrder: 1
---

行銷部門說商品頁分享到 LINE 沒有縮圖，SEO 顧問說爬蟲抓到的是空白頁，結果一查，整個電商前台是純 SPA，這種事 Henry 遇過不只一次，渲染模式不是前端的私事，它直接決定 SEO、首屏速度和伺服器帳單

## Why：渲染架構一直在三方之間擺盪

Web 渲染技術的演進，就是在「伺服器負載」、「網路頻寬」、「用戶端算力」之間找平衡：

| 年代 | 主流做法 | 特徵 |
| --- | --- | --- |
| 1990s | PHP、ASP、JSP 伺服器動態渲染 | 每次點擊整頁刷新，伺服器負擔大 |
| 2000s | AJAX | 局部更新 DOM，互動感提升 |
| 2010s | SPA（Angular、React、Vue） | 前後端分離，前端接管路由與渲染 |
| 2015 年後 | 同構渲染（Next.js、Nuxt、Remix） | 同一份程式碼在伺服器和瀏覽器都能跑，靠 Hydration 接手 |
| 2020 年後 | Hybrid / Edge（ISR、SWR、Server Components） | 依路由決定渲染方式，結合 CDN 與邊緣運算 |

純 CSR 帶來首屏白畫面和 SEO 問題，於是同構（Isomorphic / Universal）JavaScript 興起：程式碼先在 Node.js 產生 HTML，再到瀏覽器接管互動

## What：CSR 怎麼運作

CSR 的哲學是：伺服器只託管靜態檔，渲染、狀態、API 請求全交給瀏覽器

1. **瀏覽器請求頁面**：CDN 回傳幾乎空白的 HTML 和 JS Bundle 連結
2. **下載並執行 JS**：這段期間畫面是空白或骨架屏
3. **呼叫 API**：拿到 JSON 資料
4. **渲染 DOM**：畫面出現，同時具備互動能力

**優點**

- **伺服器負載極低**：靜態檔放 S3、Cloudflare Pages 或 CDN 就好，非常省錢
- **轉場流暢**：換頁不用整頁刷新，只更新變動的 DOM
- **前後端完全解耦**：後端只專心提供 REST 或 GraphQL API

**缺點**

- **首屏慢**：下載 HTML、下載 JS、解析 JS、打 API、渲染 DOM，一長串瀑布流
- **SEO 不友善**：Googlebot 能執行部分 JS，但很多爬蟲（其他搜尋引擎、社群平台抓 OG 標籤的爬蟲）不一定會完整執行，抓到的可能是空頁

## What：SSR 與 Hydration

SSR 的哲學是：請求進來時，Node.js 伺服器先跑組件程式、打後端 API，輸出組好的完整 HTML，連同初始狀態一起送給瀏覽器

1. **瀏覽器請求 `/products/1`**
2. **Nuxt 伺服器呼叫後端 API**：透過 `useFetch` 拿資料
3. **伺服器渲染**：產生完整 HTML，並把狀態序列化塞進頁面（Nuxt 的 `__NUXT__` 資料）
4. **瀏覽器立刻顯示內容**：FCP / LCP 很快，但這時按鈕還不能按
5. **Hydration**：Vue 在瀏覽器接管既有 DOM，綁上事件與響應式，頁面才真正可互動

Hydration 是 SSR 和 CSR 之間的橋：伺服器給的靜態 HTML 先畫出來，Client JS 下載完之後，Vue 比對兩邊狀態、綁定事件，最後變成一般的 SPA

**Hydration Mismatch**

如果伺服器渲染出來的 HTML 和瀏覽器重新算出來的 Virtual DOM 不一樣，Vue 會發出警告，嚴重時甚至丟掉既有 DOM 重畫，白白浪費效能，常見原因：

- **時間不一致**：兩端各自呼叫 `Date.now()`、`new Date()`，結果不同
- **讀取瀏覽器專屬物件**：伺服器上沒有 `window`、`document`、`localStorage`
- **隨機值**：兩端各產生一次亂數 ID

## How：Nuxt 3 的 SSR 實務

Nuxt 3 的 `useFetch`、`useAsyncData` 會在 SSR 時於伺服器端執行，資料序列化進 HTML，瀏覽器 Hydration 時直接重用，不會再打一次 API

```vue
<!-- pages/products/[id].vue -->
<template>
  <div class="product-page">
    <div v-if="pending">載入中...</div>
    <div v-else-if="product">
      <h1>{{ product.name }}</h1>
      <p>NT$ {{ product.price }}</p>
      <!-- 不支援 SSR 的互動元件包進 ClientOnly -->
      <ClientOnly>
        <InteractiveChart :data="product.history" />
      </ClientOnly>
    </div>
  </div>
</template>

<script setup lang="ts">
const route = useRoute()

const { data: product, pending } = await useFetch(`/api/products/${route.params.id}`, {
  key: `product-${route.params.id}`,
})

// SSR 階段就把 meta 寫進 HTML，社群分享抓得到
useSeoMeta({
  title: () => product.value?.name ?? '商品詳情',
  ogTitle: () => product.value?.name,
  description: () => product.value?.description,
})
</script>
```

> `pending` 是 Nuxt 3 時期的命名，較新版本也提供 `status`，升級時留意一下官方文件

## How：用 routeRules 做混合渲染

現代框架已經不是「全站 SSR」或「全站 CSR」二選一，而是 Hybrid Rendering，常見的幾種模式：

- **SSG**：建置時就產生靜態 HTML，最快也最便宜
- **ISR / SWR**：快取靜態頁，過期後在背景重新產生
- **Edge Rendering**：部署到 Cloudflare Workers、Vercel Edge，在離使用者近的地方渲染，降低 TTFB
- **Route-Level Rendering**：在設定檔依路由決定用哪一種

Nuxt 3 的 `routeRules` 一個檔案就能搞定：

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  routeRules: {
    // 首頁：建置時預渲染
    '/': { prerender: true },
    // 商品頁：SWR，快取一小時，背景更新
    '/products/**': { swr: 3600 },
    // 後台：關閉 SSR，純 CSR
    '/admin/**': { ssr: false },
    // API 代理
    '/api/**': { cors: true },
  },
})
```

## Which：CSR、SSR、SSG 指標對照

| 比較維度 | CSR | SSR | SSG / ISR |
| --- | --- | --- | --- |
| SEO | 較差，看爬蟲能不能跑 JS | 極佳，直接輸出完整 HTML | 極佳，靜態 HTML |
| TTFB | 極快，只回靜態檔 | 較慢，要等 Node.js 和 API | 極快，CDN 命中 |
| FCP / LCP | 較慢，要等 JS 和 API | 極快，拿到 HTML 就畫 | 極快 |
| TTI | 和 FCP 差不多 | 可能晚於 FCP，要等 Hydration | 可能晚於 FCP |
| 維運成本 | 極低，CDN 託管 | 較高，要養 CPU 密集的 Node.js | 極低，CDN 託管 |
| 開發複雜度 | 低 | 中高，要處理 Mismatch 和 Node.js 限制 | 中等 |

## When：選型決策樹

選型不要追熱點，依序問四個問題：

1. **這個頁面需要 SEO 或社群分享（OG 標籤）嗎？** 不需要就選 CSR，例如管理後台、SaaS 工具、內部系統
2. **內容即時性和個人化要求高嗎？** 不高（部落格、文件、官網）就往靜態走，高（電商、新聞、社群）就往 SSR 走
3. **靜態這條路：資料量大到建置太久嗎？** 不會就 SSG，會就 ISR / SWR
4. **SSR 這條路：伺服器資源和維運預算夠嗎？** 夠就完整 SSR，不夠就 Hybrid，核心頁 SSR，其他 CSR

<figure class="diagram" tabindex="0">
  <img src="/diagrams/ssr-csr-nuxt3/rendering-decision.svg" alt="渲染模式決策樹：不需要 SEO 選 CSR，需要 SEO 且即時性低時看建置時間選 SSG 或 ISR，即時性高時看預算選 SSR 或 Hybrid" width="600" height="436" loading="lazy" decoding="async">
  <figcaption>從 SEO 需求開始問，四個問題走到五種渲染模式</figcaption>
</figure>

## Where：三個落地建議

- **混合渲染是現代解答**：C 端商品頁走 SSR / SWR，權限嚴格的 B 端後台關掉 SSR，資源和效能兩邊都顧到
- **SSR 前面一定要有快取**：Node.js 服務前加 Nginx 或 CDN 快取，流量暴增時才不會把 Event Loop 塞爆
- **嚴格區分 Server 與 Client 邏輯**：不支援 SSR 的套件一律包進 `<ClientOnly>`

## 自我檢查

- 為什麼 SSR 的 FCP 很快，TTI 卻可能比 FCP 晚？
- 列出兩種會造成 Hydration Mismatch 的寫法，以及怎麼修
- `useFetch` 為什麼不會在瀏覽器重複打一次 API？
- 一個同時有官網、商品頁、會員後台的專案，`routeRules` 你會怎麼配？

頁面怎麼渲染決定了，[下一篇](/posts/vite-performance/)來看建構工具和效能指標，把首屏再壓快一點
