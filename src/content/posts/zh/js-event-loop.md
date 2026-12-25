---
title: JavaScript 事件迴圈：Call Stack、Microtask 與 Macrotask
description: "setTimeout 設 0 為什麼不是馬上執行？await 之後的程式碼排在哪裡？這篇用可直接執行的範例，拆解 Call Stack、Microtask、Macrotask 的執行順序，以及長任務如何卡死畫面"
pubDate: 2026-12-21
tags: [javascript, frontend, async]
series: frontend-lang
seriesOrder: 1
---

C# 的 `async` 背後有執行緒池，`await` 之後的程式碼可能跑在另一條執行緒上，帶著這個直覺去看 JavaScript，很容易被 `setTimeout(fn, 0)` 的執行順序搞糊塗，原因是 JavaScript 的執行模型根本不同：**主執行緒只有一條，所有非同步行為都靠事件迴圈（Event Loop）排隊**

## 事件迴圈的三個角色

- **Call Stack**：目前正在執行的同步程式碼，函式呼叫時推進去，回傳時彈出來，同一時間只會執行最上面那一個
- **Macrotask 佇列**：一個個獨立的任務，包括 `setTimeout` 與 `setInterval` 的回呼、使用者事件（click、input）、網路與 I/O 的完成通知
- **Microtask 佇列**：優先級更高的小任務，包括 `Promise.then`、`catch`、`finally`、`queueMicrotask`，以及 `await` 之後的程式碼

瀏覽器和 Node.js 的底層實作不同（瀏覽器由 HTML 規格定義，Node.js 由 libuv 實作），但以下這個核心規則在兩邊一致：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/js-event-loop/event-loop.svg" alt="事件迴圈的一輪：Call Stack 執行完後清空 Microtask 佇列，必要時渲染畫面，再從 Macrotask 佇列取下一個任務回到 Call Stack" width="640" height="230" loading="lazy" decoding="async">
  <figcaption>一個 macrotask 跑完之後，所有 microtask 要先清空，才輪到渲染與下一個 macrotask</figcaption>
</figure>

一輪的順序可以濃縮成四步：

1. 從 Macrotask 佇列取出一個任務，放到 Call Stack 執行
2. Call Stack 清空後，把 Microtask 佇列裡**所有**任務依序執行完，執行期間新加入的 microtask 也一併處理
3. 瀏覽器視情況更新畫面（通常每 16.7ms 一次，對應 60Hz）
4. 回到第 1 步

## 用範例驗證執行順序

先看最經典的組合，下面這段可以直接存成 `.mjs` 用 Node.js 執行，或貼進瀏覽器的 Console：

```js
console.log('1 同步開始')
setTimeout(() => console.log('5 macrotask：setTimeout'), 0)
Promise.resolve().then(() => console.log('3 microtask：then'))
queueMicrotask(() => console.log('4 microtask：queueMicrotask'))
console.log('2 同步結束')
```

輸出順序就是標號的順序：`1、2、3、4、5`

- **同步先跑完**：整段腳本本身就是第一個 macrotask
- **Microtask 在 macrotask 之前**：即使 `setTimeout` 設 0 且比 `then` 先寫，也要等 microtask 清空
- **設 0 不代表立刻**：它只是「最快在下一個 macrotask 執行」

### await 之後的程式碼排在哪

`await` 是 Promise 的語法糖，它把後面的程式碼包成 microtask：

```js
async function a() {
  console.log('a 開始')
  await b()
  console.log('a 結束（await 之後）')
}
async function b() {
  console.log('b 執行')
}

console.log('script 開始')
setTimeout(() => console.log('setTimeout'), 0)
a()
new Promise(res => {
  console.log('Promise executor')
  res()
}).then(() => console.log('then'))
console.log('script 結束')
```

實際輸出：

```text
script 開始
a 開始
b 執行
Promise executor
script 結束
a 結束（await 之後）
then
setTimeout
```

逐行對照可以看出三件事：

- **`async` 函式在遇到第一個 `await` 之前都是同步的**：所以 `a 開始` 與 `b 執行` 緊接在 `script 開始` 之後
- **Promise 的 executor 是同步執行的**：`Promise executor` 在 `script 結束` 之前就印出來
- **`await` 之後與 `then` 都是 microtask，依登記順序執行**：`a` 先登記，所以 `a 結束` 排在 `then` 前面

## 長任務為什麼會卡死畫面

渲染和 JavaScript 共用同一條主執行緒，一個 macrotask 沒跑完，畫面就不會更新，使用者的點擊也無法回應，Node.js 也可以示範這件事：

```js
const t0 = Date.now()
setTimeout(() => {
  console.log('timer 實際延遲', Date.now() - t0, 'ms（要求 10ms）')
}, 10)

const end = Date.now() + 200
while (Date.now() < end) {} // 同步佔住主執行緒 200ms
console.log('同步迴圈結束')
```

timer 要求 10ms，實際等了約 200ms，因為迴圈佔著 Call Stack，計時器的回呼只能排隊，在瀏覽器裡，這 200ms 就是畫面凍結的時間，Core Web Vitals 中的 INP（互動延遲）直接受它影響，見 [Vite 與前端效能優化](/posts/vite-performance/)

### 在伺服器上，一個長任務會卡住所有人

瀏覽器裡的長任務只影響一位使用者，Node.js 伺服器（包括 Nuxt 的 SSR）則是用同一條主執行緒處理所有請求，一個請求做同步的大量計算，其他人都要跟著等：

```js
import http from 'node:http'

http.createServer((req, res) => {
  if (req.url === '/report') {
    const end = Date.now() + 1000
    while (Date.now() < end) {} // 模擬同步的大量計算
  }
  res.end('ok')
}).listen(3000)
```

先打 `/report`，0.1 秒後再打什麼都不做的 `/health`，本機實測 `/health` 花了 0.9 秒才回應，ASP.NET Core 的請求分散在執行緒池，一個請求吃滿 CPU 只佔用其中一條執行緒，把這個直覺帶到 Node.js 就會誤判

- **等 I/O 不算長任務**：`await fetch(...)`、查資料庫的等待期間主執行緒是空的，要小心的是大型 `JSON.parse`、圖片處理、組很大的 HTML 這類純計算
- **計算搬出請求流程**：交給 `node:worker_threads`、背景工作或其他服務
- **SSR 頁面加快取**：渲染本身就是計算，公開頁面不要每個請求都重算一次，見 [SSR 與 CSR 選型的落地建議](/posts/ssr-csr-nuxt3/)

### Microtask 也能卡死畫面

Microtask 有一個容易被忽略的風險：因為「清空才結束」，如果 microtask 不斷產生新的 microtask，macrotask 與渲染都永遠輪不到，效果等同無窮迴圈

## 把長任務切開

核心原則是**把一大塊同步工作切成小塊，每塊之間把控制權還給事件迴圈**，讓渲染與使用者事件有機會插進來：

```js
function processInChunks(items, chunkSize, handle) {
  return new Promise((resolve, reject) => {
    let i = 0
    function next() {
      try {
        const end = Math.min(i + chunkSize, items.length)
        for (; i < end; i++) handle(items[i])
      } catch (e) {
        reject(e) // setTimeout 回呼裡丟的錯不會自動變成 reject，要自己接
        return
      }
      if (i < items.length) {
        setTimeout(next, 0) // 排進下一個 macrotask，中間讓出主執行緒
      } else {
        resolve()
      }
    }
    next()
  })
}

let sum = 0
const data = Array.from({ length: 1_000_000 }, (_, k) => k)
processInChunks(data, 100_000, x => { sum += x }).then(() => console.log('sum', sum))
```

這段會分 10 輪處理 100 萬筆資料，輸出 `sum 499999500000`，注意這裡用的是 `setTimeout` 而不是 `Promise.then`，因為只有 macrotask 之間才有機會渲染

選擇切分手段時：

- **`setTimeout(fn, 0)`**：相容性最好，但瀏覽器對巢狀計時器有最低延遲限制，連續使用時每輪可能多等幾毫秒
- **`scheduler.yield()`**：專為讓出主執行緒設計，讓出後還能以較高優先權繼續，Chrome 129、Firefox 142 起支援，Safari 到 2026 年底仍未支援，使用前先檢查 `globalThis.scheduler?.yield`
- **Web Worker**：單一運算切不開（例如排序、解析大檔）時，搬到另一條執行緒，但資料要複製過去、也不能碰 DOM，小工作搬過去反而更慢，寫法與實測數字見 [Web Worker 實戰](/posts/js-web-worker/)

## 三個落地建議

- **記住兩條優先順序**：同步先於 microtask，microtask 先於 macrotask，看到執行順序的疑惑，先把每一行歸類到這三層
- **不要用 `setTimeout` 當作等待條件**：「等一下資料應該就好了」是競態的來源，改用 Promise 或事件明確表達依賴，下一篇會處理這部分
- **用 DevTools 的 Performance 面板確認**：超過 50ms 的任務會被標記為長任務（Long Task），這就是優化 INP 時要先找的目標

## 自我檢查

- 能不看答案說出前面那兩段範例的輸出順序嗎
- 能解釋為什麼 `setTimeout(fn, 0)` 比 `Promise.then` 晚執行嗎
- 能說出 `async` 函式裡哪一段是同步、哪一段是 microtask 嗎
- 能說明為什麼同步迴圈會讓計時器延遲，以及怎麼切開長任務嗎
- 能說明同樣一段同步計算，放在 Node.js 伺服器和放在 ASP.NET Core 影響有什麼不同嗎
