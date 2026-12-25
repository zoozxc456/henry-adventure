---
title: JavaScript 非同步實戰：Promise 組合、併發控制、取消與競態
description: "Promise.all 一個失敗全部失敗怎麼辦？一次打幾百個請求怎麼限流？使用者連續輸入怎麼避免舊資料蓋掉新資料？這篇用可執行的範例整理 Promise 組合器、併發上限、AbortController、競態與重試"
pubDate: 2026-12-21
tags: [javascript, frontend, async]
series: frontend-lang
seriesOrder: 2
---

[上一篇](/posts/js-event-loop/)說明了 `await` 之後的程式碼是 microtask，這一篇進入日常更常碰到的問題：多個非同步工作怎麼組合、怎麼控制併發數量、怎麼取消、怎麼避免舊資料蓋掉新資料，範例都可以存成 `.mjs` 直接用 Node.js 22 執行（請求的網址假設本機 3000 埠有服務），使用到的 `AbortSignal.timeout` 與 `AbortSignal.any` 在現代瀏覽器也能用

先準備一個共用的輔助函式，後面的範例都會用到：

```js
const sleep = (ms, value, fail) =>
  new Promise((resolve, reject) =>
    setTimeout(() => (fail ? reject(new Error(value)) : resolve(value)), ms),
  )
```

## Promise 的四個組合器

多個 Promise 同時進行時，用哪個組合器取決於「失敗要怎麼處理」：

```js
const tasks = () => [sleep(30, 'A'), sleep(10, 'B', true), sleep(20, 'C')] // B 會失敗

console.log(await Promise.all(tasks()).catch(e => 'reject ' + e.message))
// reject B

const settled = await Promise.allSettled(tasks())
console.log(settled.map(r => (r.status === 'fulfilled' ? r.value : 'x:' + r.reason.message)))
// [ 'A', 'x:B', 'C' ]

console.log(await Promise.race([sleep(30, 'A'), sleep(10, 'B')]))
// B

console.log(await Promise.any(tasks()))
// C
```

| 組合器 | 何時完成 | 失敗時 | 適合的情境 |
| --- | --- | --- | --- |
| `Promise.all` | 全部成功 | 任何一個失敗就立刻 reject | 缺一不可的資料，例如頁面需要的三支 API |
| `Promise.allSettled` | 全部結束（不論成敗） | 不會 reject，逐一回報狀態 | 互相獨立的工作，要知道每一個的結果，例如批次上傳 |
| `Promise.race` | 第一個結束（不論成敗） | 第一個若失敗就 reject | 逾時控制 |
| `Promise.any` | 第一個成功 | 全部失敗才 reject | 多個來源取最快成功的，例如備援節點 |

注意 `Promise.all` 一旦 reject，其餘的 Promise **並不會被取消**，它們仍會跑完，只是結果被忽略，真正的取消需要 `AbortController`，後面會講

## 並行與循序

獨立的請求用迴圈加 `await` 會變成循序執行，時間是每一個相加：

```js
let t = Date.now()
for (const ms of [50, 50, 50]) await sleep(ms)
console.log('循序', Date.now() - t, 'ms') // 約 150ms

t = Date.now()
await Promise.all([50, 50, 50].map(ms => sleep(ms)))
console.log('並行', Date.now() - t, 'ms') // 約 50ms
```

互相沒有依賴的工作應該同時發出，有先後依賴的（後一個要用前一個的結果）才循序

另外有一個常見陷阱：`forEach` 不會等待 `async` 回呼：

```js
const log = []
;[1, 2, 3].forEach(async n => {
  await sleep(5)
  log.push(n)
})
log.push('forEach 結束')
await sleep(30)
console.log(log.join(',')) // forEach 結束,1,2,3
```

`forEach 結束` 比 `1,2,3` 先出現，後面的程式碼以為處理完了，其實沒有，需要等待結果時，改用 `for...of` 搭配 `await`（循序），或 `Promise.all(array.map(...))`（並行）

## 限制併發數量

要處理一百張圖片或一千筆資料時，全部丟進 `Promise.all` 會同時發出一千個請求，瀏覽器對同一網域的連線數有上限，伺服器也可能被打爆，更好的做法是設定併發上限，下面是一個不依賴套件的實作：

```js
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0

  async function worker() {
    while (next < items.length) {
      const i = next++ // 同步取號，不會有兩個 worker 拿到同一筆
      results[i] = await fn(items[i], i)
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

let running = 0
let peak = 0
const out = await mapLimit([1, 2, 3, 4, 5, 6, 7, 8], 3, async n => {
  running++
  peak = Math.max(peak, running)
  await sleep(20)
  running--
  return n * 2
})
console.log(out.join(','), '最高同時', peak) // 2,4,6,8,10,12,14,16 最高同時 3
```

做法是啟動固定數量的 worker，每個 worker 不斷從共用的索引領下一筆工作，結果依原順序放回陣列，原本的順序不會亂，同時執行的數量永遠不超過上限，但其中一筆失敗時 `mapLimit` 會立刻 reject，其他 worker 仍會繼續領新的工作，想逐筆收集成敗就在 `fn` 裡自己 `catch`

## 逾時與取消

`Promise` 本身無法取消，要取消底層的工作，需要 `AbortController`，`fetch` 與許多瀏覽器 API 都接受 `signal`：

```js
// 逾時：AbortSignal.timeout 在時間到時自動中止
async function fetchWithTimeout(url, ms) {
  return fetch(url, { signal: AbortSignal.timeout(ms) })
}

try {
  await fetchWithTimeout('http://localhost:3000/slow-api', 3000)
} catch (e) {
  if (e.name === 'TimeoutError') console.log('逾時')
  else throw e
}

// 手動取消
const controller = new AbortController()
const p = fetch('http://localhost:3000/api/items', { signal: controller.signal })
controller.abort() // 例如使用者離開頁面、按下取消
await p.catch(e => console.log(e.name)) // AbortError
```

分辨兩種錯誤名稱很重要：逾時是 `TimeoutError`，主動取消是 `AbortError`，主動取消通常不該顯示成錯誤訊息給使用者，真實的請求往往兩種都要，`fetch` 卻只收一個 `signal`，這時用 `AbortSignal.any` 合併，寫法在後面的[失敗重試](#失敗重試)

## 請求競態

使用者在搜尋框輸入，先送出 `a`，再送出 `ab`，如果 `a` 的回應慢，比 `ab` 更晚回來，畫面就會顯示過時的結果：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/js-async-patterns/race-condition.svg" alt="先送出的慢請求比後送出的快請求更晚回來並覆蓋畫面，導致顯示過時資料" width="640" height="190" loading="lazy" decoding="async">
  <figcaption>請求完成的順序不保證等於送出的順序</figcaption>
</figure>

有兩種對策，視情況選擇：

- **取消舊請求**：送出新請求前先對舊的 `abort()`，最省資源，前提是請求本身支援取消，Vue 系列的 [Composable 設計](/posts/vue-composables-patterns/)裡的 `useFetch` 就是這個做法，Nuxt 專案的頁面資料直接用[內建的 `useFetch` 或 `useAsyncData`](/posts/nuxt3-data-fetching/)，不必自己寫這一段
- **忽略過時的結果**：請求照常跑完，但只採用最新一次的結果，適合無法取消的工作

忽略過時結果的通用寫法：

```js
function latestOnly(fn) {
  let id = 0
  return async (...args) => {
    const mine = ++id // 每次呼叫領一個序號
    try {
      const result = await fn(...args)
      return mine === id ? { stale: false, result } : { stale: true } // 序號不是最新就是過時
    } catch (e) {
      if (mine !== id) return { stale: true } // 過時請求的失敗也要丟棄，不該顯示錯誤
      throw e
    }
  }
}

const search = latestOnly(async q => {
  await sleep(q === 'a' ? 50 : 10)
  return q
})

const [r1, r2] = await Promise.all([search('a'), search('ab')])
console.log(r1, r2)
// { stale: true } { stale: false, result: 'ab' }
```

呼叫端看到 `stale: true` 就直接丟棄，不更新畫面，對輸入類的場景，通常再搭配防抖（debounce），減少請求次數

## 失敗重試

網路請求偶爾失敗是常態，暫時性的錯誤（逾時、5xx、連線中斷）值得重試，並且每次等得更久（指數退避），再加上隨機抖動（jitter），否則同時失敗的客戶端會在同一刻一起重試，又把伺服器壓垮，另外 `fetch` 遇到 4xx、5xx 並不會 reject，要自己檢查 `res.ok` 並丟出錯誤，下面把逾時、呼叫端取消與重試放在一起：

```js
class HttpError extends Error {
  constructor(status) {
    super('HTTP ' + status)
    this.status = status
  }
}

async function getJSON(url, { signal, timeout = 3000 } = {}) {
  const signals = [AbortSignal.timeout(timeout)]
  if (signal) signals.push(signal)
  const res = await fetch(url, { signal: AbortSignal.any(signals) }) // 逾時或呼叫端取消，先到的算
  if (!res.ok) throw new HttpError(res.status)
  return res.json()
}

// 5xx、逾時、連線中斷（fetch 丟出 TypeError）才重試，4xx 與主動取消直接放棄
const isTransient = e => e.status >= 500 || e.name === 'TimeoutError' || e.name === 'TypeError'

// 和 sleep 一樣是等待，差別在取消時立刻結束
const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    const stop = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal?.addEventListener('abort', stop, { once: true })
  })

async function retry(fn, { times = 3, delay = 100, signal } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await fn(i)
    } catch (e) {
      if (signal?.aborted || i >= times - 1 || !isTransient(e)) throw e
      await wait(Math.random() * delay * 2 ** i, signal) // 上限依序加倍，實際等待時間取隨機值
    }
  }
}

console.log(
  await retry(async attempt => {
    if (attempt < 2) throw new HttpError(503)
    return 'ok@' + attempt
  }),
) // ok@2

let calls = 0
await retry(async () => {
  calls++
  throw new HttpError(404)
}).catch(e => console.log(e.message, '共呼叫', calls, '次')) // HTTP 404 共呼叫 1 次
```

實際使用時，同一個 `signal` 要傳給兩個地方：

```js
const page = new AbortController() // 離開頁面時呼叫 page.abort()
const { signal } = page
const items = await retry(() => getJSON('http://localhost:3000/api/items', { signal }), { signal })
```

- **傳給 `getJSON`**：中斷正在進行的請求
- **傳給 `retry`**：中斷兩次請求之間的等待，少了這個，使用者離開頁面後，`retry` 還是會等到時間到，再呼叫一次才結束
- **逾時每次重新計算**：`AbortSignal.timeout` 在 `getJSON` 裡建立，所以 3 秒是單次請求的上限，不是全部重試加起來的上限，要限制總時間就把 `AbortSignal.any([page.signal, AbortSignal.timeout(10_000)])` 當成外層的 `signal`

重試有兩個前提：**操作必須是冪等的**（重複執行結果相同，例如查詢，扣款就不能無腦重試），以及**只重試暫時性錯誤**，驗證失敗、權限不足這類 4xx 重試也不會成功，要直接放棄（例外是 429，應該依照 `Retry-After` 標頭等待後再試）

## 別讓錯誤消失

忘了 `await` 或 `catch` 的 Promise 一旦 reject，就變成未處理的拒絕（unhandled rejection）：

```js
process.on('unhandledRejection', e => console.log('unhandled', e.message))
sleep(1, 'boom', true) // 沒有 await、也沒有 catch
```

在 Node.js 預設會讓行程結束，在瀏覽器則出現在 Console 的紅字，也可以用 `window` 的 `unhandledrejection` 事件統一收集，建議在專案層級掛一個全域處理，把這類錯誤送到監控系統，它們通常就是「某個請求悄悄失敗了」的線索，不過在 Node.js 掛上監聽器之後，預設的結束行為就不會發生，記錄完要自己 `process.exit(1)`，交給行程管理工具重啟

## 自我檢查

- 能說出 `all`、`allSettled`、`race`、`any` 各自在失敗時的行為嗎
- 能解釋為什麼 `forEach` 加 `async` 回呼不會被等待，以及該怎麼改嗎
- 能寫出限制併發數量的做法，並說明為什麼要限制嗎
- 能分辨 `TimeoutError` 與 `AbortError`，以及什麼情況下不該重試嗎
- 能說明逾時和手動取消怎麼合併成一個 `signal`，以及為什麼重試的等待也要能取消嗎
- 能講出兩種處理請求競態的策略嗎
