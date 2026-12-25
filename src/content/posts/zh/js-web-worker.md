---
title: Web Worker 實戰：搬走重運算之前，先算資料傳遞的成本
description: "Web Worker 怎麼寫、在 Vite 裡怎麼引入？為什麼搬到 Worker 有時反而更慢？postMessage 的結構化複製與 Transferable 差多少？這篇用瀏覽器實測數字，說明什麼時候該用 Worker，什麼時候把長任務切塊就夠"
pubDate: 2026-12-25
tags: [javascript, frontend, performance]
series: frontend-lang
seriesOrder: 6
---

報表頁按下「統計」，畫面凍結兩百毫秒，按鈕沒有反應、動畫停在半路，查到原因是一次排序兩百萬筆數字，這種工作[切成小塊](/posts/js-event-loop/)並不好切，直覺的下一步是搬到 Web Worker，但搬過去之前要先知道代價：資料要傳過去、結果要傳回來，傳遞本身也會佔用主執行緒，搬錯工作反而更慢

這一篇先寫出能用的最小版本，再實測搬運的成本，最後整理怎麼選，數字都在同一個環境量測：Apple M5 Pro、macOS 26.5、Playwright 內建的 Chromium 161（無頭模式）、Vite 8.4 的正式建置，取多次的中位數，測試時機器上還有其他工作，手機會慢上許多，請看倍數關係，不要直接引用絕對值

## 最小的 Worker

Worker 是另一條執行緒，有自己的全域環境和事件迴圈，碰不到 `document` 與 `window`，也不和主執行緒共用變數，兩邊只能靠訊息溝通，先把計算寫成一個普通函式，放在獨立的檔案：

```ts
// src/stats.ts
export function summarize(values: Float64Array) {
  const sorted = values.slice().sort()
  const at = (p: number) => sorted[Math.floor((sorted.length - 1) * p)]
  return { count: sorted.length, p50: at(0.5), p95: at(0.95) }
}
```

Worker 檔只負責收訊息、呼叫函式、把結果送回去：

```ts
// src/stats.worker.ts
import { summarize } from './stats'

self.onmessage = (e: MessageEvent<{ id: number; values: Float64Array }>) => {
  const { id, values } = e.data
  try {
    self.postMessage({ id, result: summarize(values) })
  } catch (err) {
    self.postMessage({ id, error: String(err) })
  }
}
```

主執行緒這邊包成一個回傳 Promise 的函式，呼叫的人不需要知道背後是 Worker：

```ts
// src/statsClient.ts
import type { summarize } from './stats'

type Summary = ReturnType<typeof summarize>
type Reply = { id: number; result: Summary } | { id: number; error: string }
type Waiting = { resolve: (value: Summary) => void; reject: (reason: Error) => void }

const worker = new Worker(new URL('./stats.worker.ts', import.meta.url), { type: 'module' })
const waiting = new Map<number, Waiting>()
let nextId = 0

worker.onmessage = (e: MessageEvent<Reply>) => {
  const reply = e.data
  const caller = waiting.get(reply.id)
  waiting.delete(reply.id)
  if ('error' in reply) caller?.reject(new Error(reply.error))
  else caller?.resolve(reply.result)
}

// Worker 檔載入失敗，或有錯誤沒被接住
worker.onerror = (e) => {
  for (const { reject } of waiting.values()) reject(new Error(e.message || 'Worker 無法執行'))
  waiting.clear()
}

export function summarizeInWorker(values: Float64Array): Promise<Summary> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    waiting.set(id, { resolve, reject })
    worker.postMessage({ id, values })
  })
}
```

```ts
const [a, b] = await Promise.all([
  summarizeInWorker(Float64Array.of(3, 1, 2)),
  summarizeInWorker(Float64Array.of(10, 30, 20, 40)),
])
// a 是 { count: 3, p50: 2, p95: 2 }，b 是 { count: 4, p50: 20, p95: 30 }
```

- **每個請求帶一個 `id`**：訊息沒有「這是哪一次的回覆」的概念，同時送出兩次時，要靠 `id` 對回各自的呼叫端
- **重複使用同一個 Worker**：啟動一個 Worker 到收到第一個回覆，這次測到的多半是 4 到 10 毫秒，每算一次就新建一個並不划算
- **計算留在 `stats.ts`**：單元測試直接測 `summarize`，不需要在測試環境模擬 Worker

兩百萬筆的排序搬過去之後，差別如下，「最長影格間隔」是計算期間畫面最久多長時間沒有更新：

| 做法 | 總時間 | 最長影格間隔 |
| --- | --- | --- |
| 主執行緒直接算 | 230ms | 245ms |
| 搬到 Worker | 254ms | 17ms |

總時間沒有變短，還多了一點，Worker 不會讓計算變快，它換到的是計算期間畫面照常更新

## 在 Vite 裡引入

Vite 建議的寫法就是上面那一行，把 `new URL(...)` **直接寫在** `new Worker(...)` 裡面：

```ts
const worker = new Worker(new URL('./stats.worker.ts', import.meta.url), { type: 'module' })
```

[官方文件](https://vite.dev/guide/features.html#web-workers)說明，只有這種寫法會被辨識成 Worker，拆成兩行就不算，而且這個錯誤在開發時看不出來：

```ts
// 開發時正常，正式建置後 Worker 起不來
const url = new URL('./stats.worker.ts', import.meta.url)
const worker = new Worker(url, { type: 'module' })
```

實測這個版本的建置結果，`.ts` 檔被當成一般靜態資源，原封不動變成 `data:video/mp2t;base64,...`（`.ts` 也是一種影片格式的副檔名），瀏覽器當然無法執行，只會觸發 `onerror`，所以 Worker 要在 `vite build` 加 `vite preview` 之後再驗證一次

另一種寫法是 `import StatsWorker from './stats.worker?worker'`，匯入的就是建構函式，效果相同，但它是 Vite 專屬的語法，換工具時要改寫，如果頁面會做 SSR，Node.js 沒有全域的 `Worker`，要等到瀏覽器端（例如 `onMounted`）才建立，不能放在模組最外層

## 資料是複製過去的

`postMessage` 預設用結構化複製（structured clone），把資料完整複製一份給對方，之後兩邊各改各的，這件事有兩個影響

**有些東西傳不過去**，會直接丟出 `DataCloneError`：

- 函式、DOM 節點
- Proxy，包括 Vue 的 `reactive` 物件和 `ref` 裡的陣列，要先用 `toRaw` 取出原始物件，注意 `[...list.value]` 沒有用，外層是新陣列，裡面的元素仍是 Proxy
- class 實例傳得過去，但會變成普通物件，方法不見了，`instanceof` 也不成立

**複製需要時間，而且一部分花在主執行緒**，`postMessage` 這個呼叫本身是同步的，要等資料序列化完才會返回：

| 傳送的資料 | `postMessage` 佔用主執行緒 | 送達並收到回覆 |
| --- | --- | --- |
| 100 MB `ArrayBuffer`，複製 | 21ms | 49ms |
| 100 MB `ArrayBuffer`，轉移 | 小於 0.1ms | 0.2ms |
| 10 萬個小物件的陣列 | 23ms | 44ms |

最後一列最值得留意，那十萬個物件（每個四個欄位）如果只是要用 `filter` 篩選，直接在主執行緒做只要 2ms，搬到 Worker 光是送出去就花 23ms，已經超過一個影格的 16.7ms，計算還沒開始就先掉了一格，**搬運的成本看資料量與物件數量，搬走的好處看計算量**，資料多但計算少的工作留在原地就好

### 用 Transferable 轉移所有權

`ArrayBuffer`、`ImageBitmap`、`OffscreenCanvas` 這類可轉移物件（[完整清單](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects)）可以不複製，直接把所有權交給對方，寫法是把它列在第二個參數：

```ts
worker.postMessage({ id, values }, [values.buffer])
console.log(values.length) // 0，這一份已經不能用了
```

轉移之後，送出的那一方就不能再讀這份資料，主執行緒還要用它畫圖表時就不能轉移，只能複製，要轉移的是底層的 `values.buffer`，不是 `Float64Array` 本身，Worker 把大型結果送回來時也適用，寫成 `self.postMessage({ id, result }, { transfer: [result.buffer] })`

一般的物件陣列沒辦法轉移，要享有這個好處，得先把需要計算的欄位抽成 TypedArray，例如只傳價格欄位的 `Float64Array`，而不是整個商品陣列，這通常也順便解決了 Proxy 的問題

## 什麼時候切塊就夠

工作如果能一筆一筆算，就不一定需要 Worker，下面是十萬筆各自計算分數的工作，切塊的版本每算 10ms 就讓出一次主執行緒：

```ts
const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function scoreAll(rows: Row[]) {
  let sum = 0
  let start = performance.now()
  for (const row of rows) {
    sum += score(row)
    if (performance.now() - start > 10) {
      await yieldToMain()
      start = performance.now()
    }
  }
  return sum
}
```

| 做法 | 總時間 | 最長影格間隔 |
| --- | --- | --- |
| 主執行緒直接算 | 181ms | 192ms |
| 切塊，`setTimeout` 讓出 | 295ms | 26ms |
| 切塊，`scheduler.yield()` 讓出 | 206ms | 104ms |
| 搬到 Worker | 191ms | 17ms |

切塊不用傳資料、不用另一個檔案、可以直接碰 DOM，26ms 的影格間隔使用者幾乎感覺不到，代價是總時間變長，`scheduler.yield()` 的總時間比較短，因為後續工作會優先接著跑，但在這個環境連續讓出時，畫面最久要等約 100ms 才更新，需要動畫或進度條保持流暢時，`setTimeout` 反而合適

| 情況 | 選擇 |
| --- | --- |
| 可以逐筆處理，總共幾百毫秒 | 切塊 |
| 計算過程要讀寫 DOM | 切塊 |
| 單一呼叫切不開（排序、解析、壓縮） | Worker |
| 會跑好幾秒，或持續在背景計算 | Worker |
| 資料很多，計算很少 | 留在主執行緒 |

判斷的順序是先量再搬，用 DevTools 的 Performance 面板確認長任務真的是這段計算，而不是渲染或第三方腳本（做法見[找出前端效能瓶頸](/posts/inp-lcp-debugging/)），然後先試切塊，切不開或總時間太長才用 Worker，有些工作更根本的解法是不要在前端算，例如讓後端回傳統計好的結果

## 常見陷阱

- **Worker 裡的非同步錯誤不會通知主執行緒**：`onerror` 只收得到同步丟出的錯誤，實測 `async` 的 `onmessage` 裡丟錯，主執行緒完全沒有事件，Promise 會永遠等下去，所以 Worker 內要自己 `try/catch`，把錯誤當成訊息送回來
- **以為可以送訊息取消**：Worker 正在算的時候不會處理新訊息，要取消得呼叫 `worker.terminate()` 整個結束，再建一個新的，等待中的 Promise 也要自己 reject
- **把整個 store 丟過去**：複製成本高，又會遇到 Proxy，只傳計算需要的欄位
- **共用變數**：Worker 匯入同一個模組，拿到的是另一份實例，主執行緒改了模組裡的變數，Worker 不會知道
- **CSP 擋住**：網站若設定了 `worker-src` 或較嚴格的 `script-src`，要確認允許同源的 Worker 腳本，見 [XSS 與 CSP](/posts/xss-csp/)

## 自我檢查

- 能說明搬到 Worker 之後，總時間沒有變短，為什麼使用者還是覺得變快嗎
- 能說出結構化複製與轉移所有權的差別，以及轉移之後送出的那一方會怎樣嗎
- 能指出 `new URL()` 先存成變數再傳給 `new Worker()`，在 Vite 正式建置時會發生什麼事嗎
- 有十萬筆資料要篩選，能判斷該留在主執行緒、切塊還是用 Worker，並說出理由嗎
