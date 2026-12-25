---
title: Vite 與前端效能優化：從建構工具到 Core Web Vitals
description: "為什麼 Vite 啟動比 Webpack 快？Code Splitting 和 Lazy Loading 底層靠什麼？這篇拆解建構工具的差異，怎麼看出 bundle 裡塞了什麼、VITE_ 環境變數為什麼不能放金鑰，再用 LCP、INP、CLS 三個指標整理實戰優化策略"
pubDate: 2026-11-06
tags: [vite, frontend, performance]
series: frontend-performance
seriesOrder: 2
---

Henry 接手過一個 Webpack 專案，改一行 CSS 要等十幾秒才看得到結果，換成 Vite 之後幾乎是存檔就更新，開發體驗（DX）和使用者體驗（UX）其實都是效能問題，這篇從建構工具講到 Core Web Vitals

## Why：Webpack 為什麼越來越慢

兩者的根本差異在於開發期要不要先打包：

- **Webpack（Bundle-based）**：啟動 Dev Server 前，要先走訪整個專案建立依賴圖（Dependency Graph），透過 Loader 把所有模組打包成 Bundle 才能啟動，專案越大，冷啟動從十幾秒拉長到數分鐘，HMR 也跟著變慢
- **Vite（Native ESM）**：開發期不打包，直接利用瀏覽器原生支援的 ES Modules，瀏覽器請求哪個模組，Vite 才即時編譯哪個模組，所以啟動時間不太受專案規模影響

**依賴預編譯**

Vite 第一次啟動時，會把很少變動的第三方套件（例如 Vue、React 核心庫）先打包並轉成 ESM，瀏覽器才不會因為一個套件拆成幾百個小檔而發出幾百個請求

正式建置時才對整個專案做 Tree Shaking 和打包

> Vite 8（2026 年 3 月發布）起，依賴預編譯和正式建置都由 Rust 寫的 Rolldown 負責，Vite 7 以前預設分別是 Go 寫的 esbuild 和 Rollup，觀念不變

## What：Code Splitting 在解決什麼

全站打包成一個 `bundle.js`，瀏覽器在首頁就得下載、解析、編譯所有程式，包括使用者可能永遠不會進去的管理後台，FCP / LCP 被拉長，記憶體也被吃掉

底層靠的是 ES 動態匯入 `import()`：

1. **使用者進入首頁**：只下載並執行 `main.js` 與首頁的 chunk，畫出首屏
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

元件層級則可以用 `defineAsyncComponent`，把肥大的圖表、編輯器拆出去

## How：先看 bundle 裡有什麼，再決定怎麼拆

路由都改成動態匯入之後，入口檔還是很大，通常是某個大套件被入口直接或間接引用了，`vite build` 結束時印出的清單就是第一個線索，下面是一個只有兩頁的 Vue 專案，`main.ts` 為了一個小檢查引用了 zod：

```text
dist/assets/Import-DhPNjSXU.js    0.18 kB │ gzip:  0.17 kB
dist/assets/Home-BAlrhxPD.js      0.19 kB │ gzip:  0.18 kB
dist/assets/index-szWgQSEP.js   172.00 kB │ gzip: 57.63 kB
```

入口檔 57 KB，兩個頁面卻幾乎是空的，路由切割沒有發揮作用，要知道 57 KB 是誰，用 [rollup-plugin-visualizer](https://github.com/btd/rollup-plugin-visualizer) 產生報告，Vite 8 也能用：

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { visualizer } from 'rollup-plugin-visualizer'

export default defineConfig({
  plugins: [vue(), process.env.ANALYZE ? visualizer({ filename: 'stats.html', gzipSize: true }) : null],
})
```

執行 `ANALYZE=1 vite build`，打開 `stats.html`，方塊越大佔得越多，報告裡是壓縮前的大小，用來比較誰大，實際下載量看建置輸出的 gzip 欄，找出最大的三個依賴，逐一問三個問題：

1. **能不能不用或換小的？** 為了一個函式引入整個工具庫，改用原生 API 或只匯入那個函式
2. **首屏需要嗎？** 不需要就延後，把引用它的程式移到用到的頁面，或在點擊時才 `import()`，這個例子只有 `Import.vue` 真的需要 zod，把引用移回那一頁，入口檔就從 57.6 KB 降到 34.3 KB
3. **首屏需要，但很少更新？** 拆成獨立的 chunk，改版時使用者不用重新下載框架

第三種在 Vite 8 用 `codeSplitting`（舊文章裡的 `manualChunks` 物件寫法已經移除，函式寫法也標為棄用）：

```ts
export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'vue', test: /node_modules[\\/](@vue|vue|vue-router)[\\/]/ }],
        },
      },
    },
  },
})
```

拆法有兩個常見的反效果，都用同一個專案實測過：

- **把整個 `node_modules` 拆成一包**：`test: /node_modules/` 會把只有 `Import.vue` 用到的 zod 也拉進 vendor，首頁又開始下載它，延後載入等於白做，只列出首屏真的會用到的套件
- **拆得太碎**：同樣的內容從 4 個檔案拆成 30 個，gzip 總量從 57 KB 變成 69 KB，檔案越小，壓縮時能找到的重複內容越少，請求數與檔案之間的匯入層級也跟著增加

拆檔的目的是少下載和快取得久，入口檔已經不大時，用預設的切割就好

## What：Lazy Loading 在解決什麼

Viewport 以外的圖片和大型元件，如果一開始就全部下載，會搶走首屏需要的頻寬，經典做法是 `Intersection Observer API`：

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

一般圖片其實可以先用瀏覽器原生的 `loading="lazy"`，需要更細的控制（例如提早多少像素開始載入、懶載入整個元件）才自己寫 Observer，首屏主圖反而不能懶載入，格式與尺寸怎麼選，見[圖片優化](/posts/image-optimization/)

## How：環境變數會寫進前端產物

從 .NET 的 `appsettings.json` 過來，很容易把 Vite 的 `.env` 當成同樣的東西，但前端沒有伺服器端的祕密可言，`VITE_` 開頭的變數在建置時會直接替換成字串，寫進 JavaScript 檔：

```bash
# .env
VITE_API_KEY=sk-test-123    # 任何人打開 DevTools 都看得到
DB_PASSWORD=secret          # 沒有前綴，前端讀到的是 undefined
```

- **只放公開的值**：API 網址、公開的分析代碼可以放，會收費或能寫入資料的金鑰要留在後端，由後端代為呼叫
- **讀到的都是字串**：`VITE_FEATURE_X=false` 在 `if (import.meta.env.VITE_FEATURE_X)` 裡是成立的，要寫 `=== 'true'`
- **建置當下就定死**：部署後再改伺服器的環境變數沒有任何效果，要重新建置

最後一點會影響部署流程，如果同一份產物要先上測試環境、驗證後原封不動推到正式環境，網址就不能用 `VITE_` 寫死，優先讓前後端走同一個網域，程式只寫 `/api`，由反向代理決定轉到哪裡，做不到時改用執行期設定，部署時每個環境放自己的 `config.json`：

```ts
// src/config.ts
export type AppConfig = { apiBase: string }

let config: AppConfig

export async function loadConfig() {
  const res = await fetch('/config.json', { cache: 'no-store' }) // 換環境後要立刻拿到新內容
  if (!res.ok) throw new Error(`config.json HTTP ${res.status}`)
  config = await res.json()
}

export const getConfig = () => config
```

在 `main.ts` 掛載之前先 `await loadConfig()`，代價是首屏多一次請求，`config.json` 同樣是公開檔案，一樣不能放金鑰

## How：Core Web Vitals 三個指標

| 指標 | 衡量什麼 | 目標 |
| --- | --- | --- |
| LCP（Largest Contentful Paint） | 載入速度：視窗內最大元素畫完的時間 | ≤ 2.5 秒 |
| INP（Interaction to Next Paint） | 互動流暢度：使用者操作到下一個畫面幀的延遲 | ≤ 200 毫秒 |
| CLS（Cumulative Layout Shift） | 視覺穩定性：非預期的版面位移累積分數 | ≤ 0.1 |

**LCP：載入速度**

- **原理**：瀏覽器在載入過程中持續記錄視窗內最大的圖片或文字區塊，以及它的渲染時間點
- **優化**：Hero 圖片直接寫在 HTML 的 `<img>` 並加 `fetchpriority="high"`，只出現在 CSS 裡的才用 `<link rel="preload">` 預載，關鍵 CSS 內聯、靜態資源走 CDN

**INP：互動延遲**

- **原理**：從使用者觸發互動，到瀏覽器畫出下一幀的總延遲，包含 Long Task 卡住主執行緒的時間
- **優化**：拆解超過 50 毫秒的長任務，切不開的重運算丟到 [Web Worker](/posts/js-web-worker/)

**CLS：版面位移**

- **原理**：依非預期位移元素的影響範圍和移動距離計算分數
- **優化**：圖片與動態容器預先給 `width`、`height` 或 `aspect-ratio`，先把位置佔好

量測可以在程式裡用 `PerformanceObserver` 讀出瀏覽器記錄的候選元素：

```ts
new PerformanceObserver((list) => {
  const last = list.getEntries().at(-1)
  console.log('LCP 候選元素', last?.startTime)
}).observe({ type: 'largest-contentful-paint', buffered: true })
```

實務上直接用 Google 的 `web-vitals` 套件收集三個指標，送到後端或可觀測性平台，跟後端 API 延遲放在同一張儀表板上看，收集的程式碼見[用 LCP 與 INP 找出前端效能瓶頸](/posts/inp-lcp-debugging/)那篇

## Where：三個階段的建議

- **開發階段**：導入 Vite，享受快速的 HMR，舊專案要換過來，先看 [Webpack 遷移到 Vite 的清單](/posts/webpack-to-vite/)
- **建構與載入**：路由與大型元件做 Code Splitting，再用建置輸出與分析報告確認大套件沒有留在入口檔，非首屏資源做 Lazy Loading
- **持續監控**：線上持續追蹤 Core Web Vitals，用資料決定下一步優化什麼

## 自我檢查

- Vite 開發期為什麼不需要打包？正式建置時又為什麼要打包？
- 依賴預編譯解決的是什麼問題？
- 路由都改成動態匯入了，入口檔還是很大，你會怎麼找原因？
- 為什麼 `VITE_` 變數不能放金鑰？同一份產物要部署到兩個環境該怎麼做？
- 一個頁面 LCP 很差，你會先檢查哪三件事？
- 圖片沒有給尺寸，會影響哪一個指標？為什麼？

工具和指標都有了，[下一篇](/posts/image-optimization/)來看圖片優化，從格式、尺寸到載入時機
