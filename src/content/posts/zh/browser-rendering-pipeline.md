---
title: 瀏覽器渲染管線：從 HTML 到畫面，哪些操作會讓頁面變慢
description: "瀏覽器拿到 HTML 之後到底做了哪些事？為什麼 CSS 會阻塞渲染、script 會阻塞解析？改寫 transform 與 opacity 為什麼比較快？強制同步排版是怎麼發生的？這篇用渲染管線的每個階段，解釋前端效能問題的來源"
pubDate: 2026-12-21
tags: [browser, css, performance]
series: frontend-browser
seriesOrder: 1
---

前端效能問題，大多數最後都會回到瀏覽器的渲染管線：頁面為什麼卡、動畫為什麼掉幀、為什麼載入後很久才出現內容，理解管線的每個階段，才知道改 CSS 或改 JavaScript 會影響哪一段

這一篇先描述管線的整體流程，再說明三類常見的效能問題：阻塞、排版與繪製的成本，以及強制同步排版

## 管線的大致流程

瀏覽器從收到 HTML 到畫面上出現像素，大致經過下面幾個階段：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/browser-rendering-pipeline/pipeline.svg" alt="HTML 解析成 DOM，CSS 解析成 CSSOM，兩者合成渲染樹後依序進行排版、繪製與合成" width="900" height="240" loading="lazy" decoding="async">
  <figcaption>HTML 與 CSS 分別解析，合成渲染樹之後才能排版、繪製，最後把各圖層合成（composite）</figcaption>
</figure>

1. **解析 HTML**：逐步解析成 DOM 樹，遇到 `<script>` 可能會暫停
2. **解析 CSS**：把樣式表解析成 CSSOM，樣式會層層繼承、覆蓋
3. **合成渲染樹**：只保留需要顯示的節點（`display: none` 的不會進來），每個節點帶著計算後的樣式
4. **排版（layout）**：計算每個元素的位置與大小，又稱 reflow
5. **繪製（paint）**：把文字、顏色、邊框、陰影畫到圖層上
6. **合成（composite）**：把各個圖層組合成最後的畫面，這一步通常由 GPU 負責

關鍵在於：改動某一階段的屬性，會讓它之後的階段都要重做，改顏色只需要繪製，改寬度會連排版一起重算，改位置不影響排版時就只需要合成

## 阻塞：CSS 與 script 怎麼擋住畫面

CSS 是**渲染阻塞資源**：瀏覽器在 CSSOM 完成之前不會把任何內容畫到畫面上，因為它不知道元素最後長什麼樣子，把不必要的 CSS 放進首屏的載入路徑，會直接延後首次渲染的時間

JavaScript 則是**解析阻塞資源**：遇到同步的 `<script>` 時，HTML 解析會暫停，直到腳本下載並執行完畢，這些腳本可以用屬性改變行為：

```html
<!-- 同步：解析到這裡就停下來，下載與執行完才繼續 -->
<script src="app.js"></script>

<!-- defer：下載與 HTML 解析並行，等 DOM 解析完才依序執行 -->
<script src="app.js" defer></script>

<!-- async：下載完就執行，不保證順序，適合獨立的第三方腳本 -->
<script src="analytics.js" async></script>

<!-- module：不用寫 defer，預設就等 DOM 解析完才依序執行 -->
<script type="module" src="app.js"></script>
```

自己寫的傳統腳本大多應該用 `defer`，它不會擋住解析，而且執行時 DOM 已經就緒，第三方的統計與廣告腳本則常用 `async`，因為它們不依賴頁面的其他部分

用 Vite 或 Nuxt 的話，打包產物裡看到的是 `<script type="module">`，它預設就延後執行，與 `defer` 的腳本排在同一個佇列，依出現順序執行，不需要再補 `defer`，寫在 `<head>` 裡也不會擋住解析，兩者有一個差別：內嵌的 `<script type="module">` 同樣會延後，但 `defer` 對沒有 `src` 的傳統內嵌腳本無效，它會照樣同步執行，所以想在畫面出現之前就跑完的小段腳本（例如[設定深色模式](/posts/design-system-tokens/)），要用傳統的內嵌腳本，不能用 module

## 排版與繪製的成本

不同的 CSS 屬性會觸發不同的成本：

| 改變的屬性 | 需要重做的階段 | 成本 |
| --- | --- | --- |
| `width`、`height`、`margin`、`top` | 排版、繪製、合成 | 高，可能影響周圍的元素 |
| `color`、`background`、`box-shadow` | 繪製、合成 | 中 |
| `transform`、`opacity` | 只需要合成 | 低，適合動畫 |

動畫優先使用 `transform` 與 `opacity`，因為它們通常可以跳過排版與繪製，直接在合成階段由 GPU 處理，例如要讓卡片從左側滑入，用 `transform: translateX()` 比改 `left` 便宜得多

`will-change: transform` 可以提示瀏覽器提前建立圖層，但它會佔用記憶體，只應該用在確定會動的元素上，不要為了「看起來快」而到處加上

## 強制同步排版

瀏覽器通常會把樣式的修改排進佇列，等到需要時才一次處理，但如果在修改樣式之後立刻讀取某些版面資訊（例如 `offsetHeight`、`getBoundingClientRect()`），瀏覽器為了給出正確的數字，必須先執行排版，這稱為強制同步排版（forced synchronous layout）

在迴圈裡交錯讀寫，就會讓每一次迴圈都排版一次：

```js
const items = [...document.querySelectorAll('.item')] // NodeList 沒有 map，先轉成陣列

// 不好：每次迴圈讀取 offsetHeight 之前，前一次的寫入都會使版面失效，造成多次排版
for (const el of items) {
  el.style.height = el.offsetHeight + 10 + 'px'
}

// 較好：先全部讀取，再一次寫入，只需要一次排版
const heights = items.map((el) => el.offsetHeight)
items.forEach((el, i) => {
  el.style.height = heights[i] + 10 + 'px'
})
```

這個模式在 DevTools 的 Performance 面板裡會看到大量連續的 Layout 區塊，是常見的卡頓來源，把讀取與寫入分開，是最直接的修正方式，用 Vue 時，資料變動造成的 DOM 更新會[合併成一批](/posts/vue-reactivity-internals/)，但自己直接讀寫 DOM 的程式碼仍然要遵守這個順序

## 怎麼判斷問題在哪一段

- **載入慢、首次渲染晚**：檢查 CSS 與同步腳本是否擋住了首屏，Network 面板中的瀑布圖會顯示阻塞的資源，上線後怎麼量、怎麼找到是哪個元素拖慢，見 [LCP 與 INP](/posts/inp-lcp-debugging/)那篇
- **動畫掉幀**：檢查動畫是否在改寫排版屬性，Performance 面板中的 Layout 與 Paint 區塊會顯示成本
- **互動延遲**：檢查主執行緒是否被長任務佔住，這個問題與[事件迴圈](/posts/js-event-loop/)的概念直接相關

## 自我檢查

- 能說出 CSS 與同步 script 各自阻塞渲染的原因嗎
- 能解釋 `defer` 與同步 `<script>` 的差別，以及 `type="module"` 為什麼不用再加 `defer` 嗎
- 能說明為什麼 `transform` 比改 `left` 適合做動畫嗎
- 能描述強制同步排版是怎麼發生的，以及怎麼避免嗎
