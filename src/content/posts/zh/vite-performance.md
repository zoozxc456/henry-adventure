---
title: Vite 與前端效能優化：從建構工具到 Core Web Vitals
description: "為什麼 Vite 啟動比 Webpack 快？Code Splitting 和 Lazy Loading 底層靠什麼？這篇拆解建構工具的差異，再用 LCP、INP、CLS 三個指標整理實戰優化策略"
pubDate: 2026-12-18
tags: [vite, frontend, performance]
series: architect-handbook
seriesOrder: 3
---

Henry 接手過一個 Webpack 專案，改一行 CSS 要等十幾秒才看得到結果，換成 Vite 之後幾乎是存檔就更新，開發體驗（DX）和使用者體驗（UX）其實都是效能問題，這篇從建構工具講到 Core Web Vitals

## Why：Webpack 為什麼越來越慢

兩者的根本差異在於開發期要不要先打包：

- **Webpack（Bundle-based）**：啟動 Dev Server 前，要先走訪整個專案建立依賴圖（Dependency Graph），透過 Loader 把所有模組打包成 Bundle 才能啟動，專案越大，冷啟動從十幾秒拉長到數分鐘，HMR 也跟著變慢
- **Vite（Native ESM）**：開發期不打包，直接利用瀏覽器原生支援的 ES Modules，瀏覽器請求哪個模組，Vite 才即時編譯哪個模組，所以啟動時間不太受專案規模影響

**依賴預編譯**

Vite 第一次啟動時，會用 Go 寫的 esbuild 把很少變動的第三方套件（例如 Vue、React 核心庫）先打包並轉成 ESM，瀏覽器才不會因為一個套件拆成幾百個小檔而發出幾百個請求

正式建置則交給 Rollup 做 Tree Shaking 和打包

> Vite 的內部工具鏈一直在演進，較新的版本開始改用 Rust 寫的 Rolldown 取代 esbuild 與 Rollup 的角色，觀念不變，細節以你使用的版本文件為準

## What：Code Splitting 在解決什麼

全站打包成一個 `bundle.js`，瀏覽器在首頁就得下載、解析、編譯所有程式，包括使用者可能永遠不會進去的管理後台，FCP / LCP 被拉長，記憶體也被吃掉

底層靠的是 ES 動態匯入 `import()`：

1. **使用者進入首頁**：只下載並執行 `main.js`，畫出首屏
2. **切換到 `/dashboard`**：觸發動態匯入
3. **非同步下載 Chunk**：瀏覽器這時才去抓 `dashboard.js` 並執行

在 Vue Router 裡，路由層級的切割只要一行：

```ts
const routes = [
  { path: '/', component: () => import('./pages/Home.vue') },
  // 建置時自動拆成獨立 chunk，進到這頁才下載
  { path: '/dashboard', component: () => import('./pages/Dashboard.vue') },
]
```

組件層級則可以用 `defineAsyncComponent`，把肥大的圖表、編輯器拆出去

## What：Lazy Loading 在解決什麼

Viewport 以外的圖片和大型組件，如果一開始就全部下載，會搶走首屏需要的頻寬，經典做法是 `Intersection Observer API`：

- **進入 Viewport**：Observer 觸發 callback，把 `data-src` 的真實網址寫進 `src`，瀏覽器這時才發出請求
- **還沒進入**：保持 Placeholder，不佔頻寬

```ts
const observer = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue
    const img = entry.target as HTMLImageElement
    img.src = img.dataset.src!   // 真正開始下載
    observer.unobserve(img)
  }
})

document.querySelectorAll('img[data-src]').forEach(img => observer.observe(img))
```

一般圖片其實可以先用瀏覽器原生的 `loading="lazy"`，需要更細的控制（例如提早多少像素開始載入、懶載入整個組件）才自己寫 Observer

## How：Core Web Vitals 三個指標

| 指標 | 衡量什麼 | 目標 |
| --- | --- | --- |
| LCP（Largest Contentful Paint） | 載入速度：視窗內最大元素畫完的時間 | ≤ 2.5 秒 |
| INP（Interaction to Next Paint） | 互動流暢度：使用者操作到下一個畫面幀的延遲 | ≤ 200 毫秒 |
| CLS（Cumulative Layout Shift） | 視覺穩定性：非預期的版面位移累積分數 | ≤ 0.1 |

**LCP：載入速度**

- **原理**：`PerformanceObserver` 持續追蹤視窗內最大的 DOM 元素和它的渲染時間點
- **優化**：Hero 圖片用 `<link rel="preload">` 預載、關鍵 CSS 內聯、靜態資源走 CDN

**INP：互動延遲**

- **原理**：從使用者觸發互動，到瀏覽器畫出下一幀的總延遲，包含 Long Task 卡住主執行緒的時間
- **優化**：拆解超過 50 毫秒的長任務，重運算丟到 Web Worker

**CLS：版面位移**

- **原理**：依非預期位移元素的影響範圍和移動距離計算分數
- **優化**：圖片與動態容器預先給 `width`、`height` 或 `aspect-ratio`，先把位置佔好

量測可以在程式裡直接接 `PerformanceObserver`：

```ts
new PerformanceObserver((list) => {
  const last = list.getEntries().at(-1)
  console.log('LCP 候選元素', last?.startTime)
}).observe({ type: 'largest-contentful-paint', buffered: true })
```

實務上 Henry 會直接用 Google 的 `web-vitals` 套件收集三個指標，送到後端或可觀測性平台，跟後端 API 延遲放在同一張儀表板上看，做法可以參考 [可觀測性三要素](/posts/observability-otel/) 那篇

## Where：三個階段的建議

- **開發階段**：導入 Vite，享受快速的 HMR
- **建構與載入**：規劃合理的 Chunk 結構，路由與大型組件做 Code Splitting，非首屏資源做 Lazy Loading
- **持續監控**：線上持續追蹤 Core Web Vitals，用數據決定下一步優化什麼

## 自我檢查

- Vite 開發期為什麼不需要打包？正式建置時又為什麼要打包？
- 依賴預編譯解決的是什麼問題？
- 一個頁面 LCP 很差，你會先檢查哪三件事？
- 圖片沒有給尺寸，會影響哪一個指標？為什麼？

前端這一關到這裡告一段落，[下一關](/posts/linux-cli-automation/)往下走到系統底座，從 Linux 和命令列開始
