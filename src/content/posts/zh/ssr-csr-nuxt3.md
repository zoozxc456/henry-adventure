---
title: SSR 還是 CSR？渲染模式選型與 Nuxt 4 混合渲染
description: "首屏慢、SEO 抓不到、伺服器又不想太貴，這篇從 Web 渲染演進講起，拆解 CSR、SSR、Hydration 的運作，再用 Nuxt 4 的 routeRules 做路由級的混合渲染與選型決策，已經上線的 SPA 該改到什麼程度也一併比較"
pubDate: 2026-11-06
tags: [nuxt, vue, frontend, seo]
series: frontend-performance
seriesOrder: 1
---

行銷部門說商品頁分享到 LINE 沒有縮圖，SEO 顧問說爬蟲抓到的是空白頁，結果一查，整個電商前台是純 SPA，這種事 Henry 遇過不只一次，渲染模式不是前端的私事，它直接決定 SEO、首屏速度和伺服器帳單

## Why：渲染架構一直在三方之間擺盪

Web 渲染技術的演進，就是在「伺服器負載」、「網路頻寬」、「客戶端算力」之間找平衡：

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

SSR 的哲學是：請求進來時，Node.js 伺服器先跑元件程式、打後端 API，輸出組好的完整 HTML，連同初始狀態一起送給瀏覽器

1. **瀏覽器請求 `/products/1`**
2. **Nuxt 伺服器呼叫後端 API**：透過 `useFetch` 拿資料
3. **伺服器渲染**：產生完整 HTML，並把狀態序列化塞進頁面（Nuxt 的 `__NUXT__` 資料）
4. **瀏覽器立刻顯示內容**：FCP / LCP 很快，但這時按鈕還不能按
5. **Hydration**：Vue 在瀏覽器接管既有 DOM，綁上事件與響應式，頁面才真正可互動

Hydration 是 SSR 和 CSR 之間的橋：伺服器給的靜態 HTML 先畫出來，Client JS 下載完之後，Vue 比對兩邊狀態、綁定事件，最後變成一般的 SPA

**Hydration Mismatch**

如果伺服器渲染出來的 HTML 和瀏覽器重新算出來的 Virtual DOM 不一樣，Vue 會發出警告，嚴重時甚至丟掉既有 DOM 重畫，白白浪費效能，常見原因：

- **時間不一致**：兩端各自呼叫 `Date.now()`、`new Date()`，結果不同
- **依執行環境渲染不同內容**：用 `typeof window` 之類的判斷，讓兩端輸出不同的 HTML（在伺服器端直接讀 `window`、`document` 則是另一種問題，會直接報錯）
- **隨機值**：兩端各產生一次亂數 ID

## How：Nuxt 4 的 SSR 實務

Nuxt 4 的 `useFetch`、`useAsyncData` 會在 SSR 時於伺服器端執行，資料序列化進 HTML，瀏覽器 Hydration 時直接重用，不會再打一次 API

```vue
<!-- app/pages/products/[id].vue -->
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

const { data: product, pending, error } = await useFetch(`/api/products/${route.params.id}`, {
  key: `product-${route.params.id}`,
})

// 失敗時回傳對應的狀態碼，搜尋引擎才不會把空白頁當成正常頁面
if (error.value) {
  throw createError({
    status: error.value.status ?? 500,
    statusText: 'Product unavailable',
    fatal: true,
  })
}

// SSR 階段就把 meta 寫進 HTML，社群分享抓得到
useSeoMeta({
  title: () => product.value?.name ?? '商品詳情',
  ogTitle: () => product.value?.name,
  description: () => product.value?.description,
  ogDescription: () => product.value?.description,
  // 分享縮圖，要用絕對網址
  ogImage: () => product.value?.imageUrl,
})
</script>
```

> 本篇以 Nuxt 4 為準，Nuxt 3 已在 2026 年 7 月 31 日終止支援，不再有安全修補，另外，Nuxt 4 的 `pending` 只在請求進行中為 `true`，要分辨 `idle`、`success`、`error` 時用 `status`

一個頁面要組合多個請求，或某些資料只想在瀏覽器抓，見 [Nuxt 資料取得](/posts/nuxt3-data-fetching/)

## How：用 routeRules 做混合渲染

現代框架已經不是「全站 SSR」或「全站 CSR」二選一，而是 Hybrid Rendering，常見的幾種模式：

- **SSG**：建置時就產生靜態 HTML，最快也最便宜
- **ISR / SWR**：快取靜態頁，過期後在背景重新產生
- **Edge Rendering**：部署到 Cloudflare Workers、Vercel Edge，在離使用者近的地方渲染，降低 TTFB
- **Route-Level Rendering**：在設定檔依路由決定用哪一種

Nuxt 4 的 `routeRules` 一個檔案就能搞定：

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
    // API：代理到後端服務
    '/api/**': { proxy: 'https://api.example.com/**' },
  },
})
```

`swr` 的快取由所有使用者共用，只適合不分使用者的公開內容，而且價格、庫存可能是舊的，不能接受就縮短時間，或在瀏覽器端另外取得

## Which：CSR、SSR、SSG 指標對照

| 比較維度 | CSR | SSR | SSG / ISR |
| --- | --- | --- | --- |
| SEO | 較差，看爬蟲能不能跑 JS | 極佳，直接輸出完整 HTML | 極佳，靜態 HTML |
| TTFB | 極快，只回靜態檔 | 較慢，要等 Node.js 和 API | 極快，CDN 命中 |
| FCP / LCP | 較慢，要等 JS 和 API | 極快，拿到 HTML 就畫 | 極快 |
| 可互動時間 | 和 FCP 差不多 | 可能晚於 FCP，要等 Hydration | 可能晚於 FCP |
| 維運成本 | 極低，CDN 託管 | 較高，要養 CPU 密集的 Node.js | 極低，CDN 託管 |
| 開發複雜度 | 低 | 中高，要處理 Mismatch 和 Node.js 限制 | 中等 |

## When：選型決策樹

選型不要追熱點，依序問四個問題：

1. **這個頁面需要 SEO 或社群分享（OG 標籤）嗎？** 不需要就選 CSR，例如管理後台、SaaS 工具、內部系統
2. **內容即時性和個人化要求高嗎？** 不高（部落格、官網、商品介紹）就往靜態走，高（即時庫存、個人化推薦、社群動態）就往 SSR 走
3. **靜態這條路：資料量大到建置太久嗎？** 不會就 SSG，會就 ISR / SWR
4. **SSR 這條路：伺服器資源和維運預算夠嗎？** 夠就完整 SSR，不夠就 Hybrid，核心頁 SSR，其他 CSR

<figure class="diagram" tabindex="0">
  <img src="/diagrams/ssr-csr-nuxt3/rendering-decision.svg" alt="渲染模式決策樹：不需要 SEO 選 CSR，需要 SEO 且即時性低時看建置時間選 SSG 或 ISR，即時性高時看預算選 SSR 或 Hybrid" width="600" height="436" loading="lazy" decoding="async">
  <figcaption>從 SEO 需求開始問，四個問題走到五種渲染模式</figcaption>
</figure>

## When：已經上線的 SPA 怎麼改

決策樹假設專案還沒開始，如果和開頭的案例一樣，手上是一個運作中的 SPA，不需要為了幾個分享頁重寫整站，先確認缺的是什麼，再從成本最低的開始：

| 做法 | 解決什麼 | 代價 |
| --- | --- | --- |
| 1. 只補分享用的 meta | 社群分享縮圖與標題 | 後端多一個端點 |
| 2. 公開頁預渲染 | 分享、SEO、首屏 | 內容更新要重新建置 |
| 3. 公開頁獨立成 Nuxt | 分享、SEO、首屏、即時資料 | 兩個專案，登入與樣式要共用 |
| 4. 整站遷移 | 同上，且只剩一套程式 | 每一頁都要處理 SSR 相容 |

- **只有分享縮圖不對**：做第 1 項就停，Googlebot 多半能執行 JavaScript，頁面內容不一定要動
- **公開頁少、幾天才改一次**（官網、說明文件）：第 2 項
- **公開頁多、內容常變**（商品、文章）：第 3 項，反向代理把 `/products/` 轉給 Nuxt，後台路徑維持原本的 SPA
- **公開頁和登入後的頁面共用大量元件**，拆兩個專案反而重複：才考慮第 4 項

第 1 項不需要動前端，由後端在回傳 `index.html` 之前把 meta 填進去，先在 `index.html` 的 `<head>` 放一個 `<!--share-meta-->` 記號，以 ASP.NET Core 為例：

```csharp
using System.Text.Encodings.Web;

app.MapGet("/products/{id:int}", async (int id, ProductRepository products, IWebHostEnvironment env) =>
{
    var html = await File.ReadAllTextAsync(Path.Combine(env.WebRootPath, "index.html"));
    var product = await products.FindAsync(id);
    if (product is null) return Results.Content(html, "text/html; charset=utf-8", statusCode: 404);

    var encoder = HtmlEncoder.Default; // 商品名稱是資料，不編碼就是 XSS 漏洞
    var meta = $"""
        <meta property="og:title" content="{encoder.Encode(product.Name)}">
        <meta property="og:image" content="{encoder.Encode(product.ImageUrl)}">
        """;
    return Results.Content(html.Replace("<!--share-meta-->", meta), "text/html; charset=utf-8");
});

app.MapFallbackToFile("index.html"); // 其他路由照舊交給 SPA
```

所有訪客拿到的 HTML 都一樣，不用判斷是不是爬蟲，附帶的好處是不存在的商品會回真正的 404，而不是 200 的空殼，前端若放在純靜態主機、沒有後端可以改，同樣的替換可以放在 CDN 的邊緣函式

選第 4 項也可以逐頁進行，先讓所有路由維持 CSR，處理好一頁再打開一頁：

```ts
export default defineNuxtConfig({
  routeRules: {
    '/**': { ssr: false }, // 預設維持原本的 SPA 行為
    '/products/**': { ssr: true }, // 已確認相容 SSR 的頁面
  },
})
```

不要把最外層的 `ssr` 設成 `false` 再逐頁打開，用 Nuxt 4.4 實測，全域關掉之後，`routeRules` 裡的 `ssr: true` 不會生效，商品頁拿到的仍是空殼

## Where：三個落地建議

- **混合渲染是現代解答**：C 端商品頁走 SWR，需要即時資料的頁面走 SSR，權限嚴格的 B 端後台關掉 SSR，資源和效能兩邊都顧到
- **公開頁面的 SSR 前面要有快取**：Node.js 服務前加 Nginx 或 CDN 快取，流量暴增時才不會把 Event Loop 塞爆，含登入者資料的頁面則要回 `private` 或 `no-store`，不能進共用快取，否則 A 使用者的頁面可能送給 B 使用者，標頭寫法見[前端快取與 CDN](/posts/frontend-caching-cdn/)
- **嚴格區分 Server 與 Client 邏輯**：不支援 SSR 的套件一律包進 `<ClientOnly>`

## 自我檢查

- 為什麼 SSR 的 FCP 很快，頁面卻可能還不能互動？
- 列出兩種會造成 Hydration Mismatch 的寫法，以及怎麼修
- `useFetch` 為什麼不會在瀏覽器重複打一次 API？
- 一個同時有官網、商品頁、會員後台的專案，`routeRules` 你會怎麼配？
- 一個已上線的 SPA 只有分享縮圖不對，最小的改法是什麼？什麼情況才值得整站遷移？

頁面怎麼渲染決定了，[下一篇](/posts/vite-performance/)來看建構工具和效能指標，把首屏再壓快一點
