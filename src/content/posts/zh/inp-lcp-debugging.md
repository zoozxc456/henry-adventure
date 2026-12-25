---
title: 用 LCP 與 INP 找出前端效能瓶頸：從量測到修正
description: "LCP 慢與 INP 慢，常見的原因各是什麼？INP 取代 FID 之後，點擊後的長任務要怎麼拆？LCP 慢要先看伺服器、圖片還是渲染？web-vitals 怎麼把線上使用者的資料回傳？這篇用可以執行的程式碼說明量測方式，並整理 LCP 與 INP 各自的修正方向"
pubDate: 2026-12-21
tags: [performance, web-vitals, frontend]
series: frontend-performance
seriesOrder: 4
---

前面的文章講了渲染管線、圖片與建置工具，這一篇回到使用者感受本身，Google 的 Core Web Vitals 用三個指標描述體驗，其中 LCP（最大內容繪製）衡量頁面主要內容出現的速度，INP（互動到下一次繪製）衡量點擊或輸入之後畫面的回應速度，INP 在 2024 年 3 月取代了 FID，成為正式的指標

優化之前要先量測，實驗室的數字（在你的電腦上跑出來的）和線上使用者的數字常常差很多，所以兩種資料都需要

## 還沒有自己的資料時，從哪裡開始

不必等監控接好才動手，三層工具各自回答不同的問題：

| 工具 | 資料來源 | 回答什麼 |
| --- | --- | --- |
| [PageSpeed Insights](https://pagespeed.web.dev/)、CrUX | Chrome 真實使用者，過去 28 天 | 現在是不是有問題 |
| Lighthouse、DevTools | 模擬的裝置與網路 | 問題出在哪裡 |
| CI 的效能預算 | 每次提交跑 Lighthouse | 這次改動有沒有變慢 |

網站有一定流量，先看 PageSpeed Insights 上半部的真實使用者資料，單一頁面資料不足時，它會改用整個網站的資料，連網站的資料都不足就不會顯示，流量少或還沒上線的網站，直接從 Lighthouse 開始，並用手機模式與 CPU 節流去跑，要注意 Lighthouse 沒有真人操作，量不到 INP，只能用 TBT（Total Blocking Time，載入期間長任務超過 50 毫秒的部分加總）當作替代

效能通常不是一次變差，而是每次多一點，在 CI 用 [Lighthouse CI](https://github.com/GoogleChrome/lighthouse-ci) 設一條線，超過就擋下來：

```json
{
  "ci": {
    "collect": { "staticDistDir": "./dist", "numberOfRuns": 5 },
    "assert": {
      "assertions": {
        "largest-contentful-paint": ["error", { "maxNumericValue": 2500, "aggregationMethod": "median" }],
        "total-blocking-time": ["warn", { "maxNumericValue": 300, "aggregationMethod": "median" }],
        "cumulative-layout-shift": ["error", { "maxNumericValue": 0.1, "aggregationMethod": "median" }]
      }
    }
  }
}
```

安裝 `@lhci/cli`，把設定存成 `lighthouserc.json`，在 CI 執行 `lhci autorun`，每次跑的數字會浮動，所以取多次的中位數，門檻先設在目前的數字稍微寬一點，確定不會誤擋再慢慢收緊

## 量測：把 web-vitals 接上線

`web-vitals` 是 Google 維護的小型函式庫，用瀏覽器的 PerformanceObserver 收集指標，下面的程式在指標確定後送到後端，使用 `sendBeacon` 是因為它不會被頁面卸載中斷：

```ts
import { onINP, onLCP, type Metric } from 'web-vitals'

function send(metric: Metric) {
  const { id, name, value, rating } = metric
  const body = JSON.stringify({ id, name, value, rating, path: location.pathname })
  // 直接送字串的 Content-Type 是 text/plain，用 Blob 標明是 JSON
  navigator.sendBeacon('/vitals', new Blob([body], { type: 'application/json' }))
}

onLCP(send)
onINP(send)
```

`Blob` 那一行不能省，ASP.NET Core 的端點如果直接綁定 JSON，收到純文字會回 415，實測時 `sendBeacon` 仍然回傳 `true`，程式裡也接不到錯誤，只有 DevTools 看得到，上線後要到後端確認真的有資料進來：

```csharp
app.MapPost("/vitals", (Vital vital, ILogger<Program> logger) =>
{
    logger.LogInformation("{Name} {Value} {Rating} {Path}", vital.Name, vital.Value, vital.Rating, vital.Path);
    return Results.NoContent();
});

record Vital(string Id, string Name, double Value, string Rating, string Path);
```

`/vitals` 若在不同網域，帶 JSON 類型的 beacon 會先發 CORS 預檢，後端沒有允許就不會送出，最單純的做法是走同一個網域

這份資料就是所謂的 RUM（Real User Monitoring，真實使用者監控），它反映的是真實裝置、真實網路下的情況，常常比本機的測試慢，把 `rating`（good、needs-improvement、poor）與頁面路徑一起記錄，裝置類型由後端從 User-Agent 判斷，就能看出哪些頁面、哪些裝置族群有問題，另外，INP 在頁面每次切到背景時都可能再回報一次，後端要用 `id` 去重，只留最後一筆

## LCP：最大內容何時出現

LCP 的候選元素通常是首屏最大的圖片、區塊文字或影片，它慢的常見原因可以分成四類：

- **伺服器回應慢**：TTFB 高，所有後續的時間都被往後推
- **渲染阻塞的資源太多**：大型 CSS 或同步的 script 延後了首次繪製
- **LCP 圖片被懶載入或被發現得太晚**：例如圖片網址寫在 JavaScript 裡，要等腳本執行才會被請求
- **主要內容由 JavaScript 產生**：純前端渲染時，內容要等到腳本執行完才會出現

四類原因的修法完全不同，所以不要一看到 LCP 差就先壓圖片，先像拆 INP 那樣，把 LCP 拆成四段，看時間花在哪裡：

| 區段 | 瀑布圖看哪裡 | 偏長時先查 |
| --- | --- | --- |
| 伺服器回應（TTFB） | HTML 那一列的等待時間 | 後端查詢、快取、重新導向 |
| 發現延遲 | HTML 回來到 LCP 圖片開始下載 | 圖片寫在 CSS 或 JS、被懶載入 |
| 下載時間 | LCP 圖片那一列的長度 | 檔案太大、沒走 CDN |
| 繪製延遲 | 圖片下載完到畫面出現 | 渲染阻塞的 CSS、JS |

`web-vitals/attribution` 會直接算好這四段：

```ts
import { onLCP } from 'web-vitals/attribution'

onLCP(({ value, attribution }) => {
  const { target, timeToFirstByte, resourceLoadDelay, resourceLoadDuration, elementRenderDelay } = attribution
  console.log(target, value, { timeToFirstByte, resourceLoadDelay, resourceLoadDuration, elementRenderDelay })
})
```

用一個圖片由 JavaScript 插入的頁面實測，LCP 是 1424ms，四段依序是 201、815、401、7，這時把圖片壓到一半大小，最多省下約 200ms，讓圖片直接出現在 HTML 裡，省下的是那 815ms，web.dev 給的[參考比例](https://web.dev/articles/optimize-lcp)是 TTFB 與下載各約 40%，兩段延遲各低於 10%，哪一段明顯超出就先修哪一段，LCP 元素是文字時，發現延遲與下載時間都是 0，只要看頭尾兩段

對應的修正方向：減少渲染阻塞（關鍵 CSS 內嵌、script 加上 `defer`），提高 LCP 圖片的優先順序（見[圖片優化](/posts/image-optimization/)），把它放在 HTML 中而不是由腳本產生，必要時用 `<link rel="preload">` 提早請求，如果是 SSR 或 SSG 的頁面，問題常常出在伺服器端的資料取得速度

## INP：點擊之後為什麼沒有反應

INP 衡量的是使用者互動到下一次畫面更新之間的延遲，一個頁面的 INP 取停留期間最慢的那一次互動（互動次數很多時會忽略少數極端值），200 毫秒以內是 good，超過 500 毫秒是 poor

每一次互動的延遲包含三個部分：輸入延遲（事件排隊等待主執行緒）、處理時間（事件處理函式執行）、呈現延遲（瀏覽器排版與繪製），三段都可能是瓶頸，同樣先用 DevTools 的 Performance 面板或 `web-vitals/attribution` 看哪一段最長，再決定改哪裡

輸入延遲與處理時間偏長，通常是主執行緒上有長任務，修正的核心是把長任務拆開，讓主執行緒有機會處理使用者的輸入，下面的函式每處理 50 筆就讓出一次執行權：

```ts
type Item = { id: number; name: string }

const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export async function processItems(items: Item[], handle: (item: Item) => void) {
  for (let i = 0; i < items.length; i++) {
    handle(items[i])
    if (i % 50 === 49) await yieldToMain()
  }
}
```

`setTimeout(resolve, 0)` 把後續的工作排到事件佇列的下一輪，中間如果有使用者的點擊，瀏覽器就能先處理它，這個寫法與[事件迴圈](/posts/js-event-loop/)文章中講的「把長任務切開」是同一個概念

分段處理的邏輯可以用幾筆資料的單元測試確認不會漏掉任何一筆，這只能證明邏輯正確，不能證明延遲改善，要確認 INP 真的改善，要回到 RUM 資料或 DevTools 的 Performance 面板，看事件的長任務是否變短

## INP 的其他常見原因

- **點擊後同步計算大量資料**：例如排序、彙總幾十萬筆，先試著切塊，切不開再搬到 [Web Worker](/posts/js-web-worker/)
- **在每次輸入時重新渲染整個頁面**：Vue 的響應式範圍過大時會這樣，可以參考[渲染效能](/posts/vue-rendering-performance/)的做法
- **第三方腳本在互動時執行工作**：分析與廣告腳本經常在點擊時佔用主執行緒，應該延後載入或限制其工作量
- **沒有使用防抖**：搜尋框每打一個字就觸發重新計算，應該用防抖把次數降下來

## 量測的順序

1. 先用 RUM 找出哪些頁面、哪些裝置的 LCP 或 INP 是 poor，還沒有 RUM 就用 PageSpeed Insights 或 Lighthouse 挑出最差的頁面
2. 在該頁面用 DevTools 的 Performance 面板重現，找到最長的任務或最晚的繪製
3. 只修正一個瓶頸，重新量測
4. 比較修正前後在 RUM 的分位數（例如 p75），而不是只看平均值，沒有 RUM 時比較多次 Lighthouse 的中位數
5. 把門檻寫進 CI 的效能預算，避免之後又退回去

第 4 步看分位數的原因是：平均值會被極端的慢速裝置拉扯，Core Web Vitals 的評估也是以 75 百分位為準

## 常見陷阱

- **只在高階電腦上測試**：使用者的裝置可能慢很多，DevTools 的 CPU 節流（throttling）可以模擬
- **把 `yieldToMain` 用在每一行**：每次讓出都有成本，應該依工作量決定間隔
- **只看平均值**：看不出有多少比例的使用者體驗不佳，應該看 p75
- **優化了不是瓶頸的地方**：沒有量測就動手，常常改了很多卻沒有改善指標

## 自我檢查

- 能說出 LCP 與 INP 各自衡量的是什麼嗎
- LCP 是 4 秒，你會先看哪四個數字，各自對應什麼修法
- 沒有任何監控、流量也不大的網站，第一步該用什麼工具
- 能解釋 INP 的三個組成部分，並說明怎麼判斷是哪一段造成延遲嗎
- 能寫出一個分段處理長任務的函式，並說明為什麼 `setTimeout` 能讓出執行權嗎
- 能說明為什麼應該看 p75 而不是平均值嗎
