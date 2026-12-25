---
title: TypeScript 執行期驗證：型別會消失，API 回應要自己檢查
description: "TypeScript 的型別在編譯後全部消失，後端回傳格式錯了編譯器不會知道，怎麼辦？這篇用一個可以直接執行的例子說明型別守衛如何在邊界處驗證 API 資料，並討論什麼時候該換成 schema 函式庫"
pubDate: 2026-12-21
tags: [typescript, frontend, validation]
series: frontend-lang
seriesOrder: 5
---

前兩篇討論的都是編譯時的型別，但有一個前提常被忽略：TypeScript 的型別在編譯後全部被移除，執行時只剩下 JavaScript，這表示後端回傳的 JSON 長什麼樣子，編譯器完全不知道，只要寫 `const p: Product = await res.json()`，型別註記就只是一句承諾，沒有任何檢查

這一篇處理的就是這個缺口：在資料跨越系統邊界（API、localStorage、URL 參數、使用者輸入）的地方，用執行期的程式碼把型別檢查一次

範例可以存成 `.ts` 檔，用 TypeScript 6 以上的 `tsc --noEmit --strict` 檢查（5.x 要另外加上 `--target es2022 --module esnext`），並以 Node.js 22.6 以上搭配 `--experimental-strip-types` 執行，裡面的 `fetch` 用假的回應取代，所以不需要真的後端

## 為什麼編譯時的型別不夠

```ts
type Product = { id: number; name: string; price: number }

const json = await res.json() // any，編譯器不做任何檢查
const p = json as Product // 只是改名，不會檢查欄位
console.log(p.price.toFixed(2)) // 如果後端把 price 送成字串，這裡才會在執行期爆掉
```

`as` 與 `any` 都只是告訴編譯器不要管，等到使用資料時才爆炸，而爆炸的地點通常離出問題的 API 很遠，除錯成本很高

## 用型別守衛驗證邊界資料

型別守衛（[第三篇](/posts/ts-narrowing-unions/)收窄的概念）除了用在判斷聯合型別，也能用來驗證來自外部、型別未知（`unknown`）的資料：

```ts
type Product = { id: number; name: string; price: number }

function isProduct(value: unknown): value is Product {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v.id === 'number' && typeof v.name === 'string' && typeof v.price === 'number'
}

async function getProduct(id: number): Promise<Product> {
  const res = await fetch(`/api/products/${id}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json: unknown = await res.json() // 用 unknown 逼自己先驗證
  if (!isProduct(json)) throw new Error('回應格式不符')
  return json
}
```

這裡有三個重點：

- 接收資料時宣告為 `unknown`，而不是 `any`，`unknown` 不能直接使用，編譯器會強迫你先驗證
- 守衛函式先排除 `null` 與非物件，再逐一檢查欄位型別，因為 `typeof null === 'object'`
- 驗證失敗時立刻丟出錯誤，錯誤訊息指向「資料邊界」，而不是三層之後的某個 `undefined`

下面的程式碼接在上面的 `getProduct` 後面執行，用假的 `fetch` 模擬三種回應，確認驗證確實生效，頂層的 `await` 需要檔案是模組，所以開頭的 `export {}` 不能省略：

```ts
export {}
const realFetch = globalThis.fetch
globalThis.fetch = async (input) => {
  const url = String(input)
  if (url.endsWith('/1')) return new Response(JSON.stringify({ id: 1, name: '鍵盤', price: 990 }))
  if (url.endsWith('/2')) return new Response(JSON.stringify({ id: '2', name: '滑鼠', price: 500 }))
  return new Response('not found', { status: 404 })
}

console.log(await getProduct(1)) // { id: 1, name: '鍵盤', price: 990 }
for (const id of [2, 3]) {
  try {
    await getProduct(id)
  } catch (e) {
    console.log((e as Error).message) // 回應格式不符，然後 HTTP 404
  }
}
globalThis.fetch = realFetch
```

第二筆的 `id` 是字串，守衛擋了下來；第三筆是 404，在 `res.ok` 就先拋出，注意 `isProduct` 本身的 `as Record<string, unknown>` 是安全的，因為前面已經確認它是非 `null` 的物件

## 什麼時候該換成 schema 函式庫

手寫守衛在欄位少、結構穩定的時候很好用，沒有任何依賴，也容易理解，但當資料有巢狀結構、可選欄位、陣列、預設值，或者同一份 schema 要同時用在表單驗證、API 文件與型別推導時，手寫的守衛會越來越長，而且型別與驗證容易不同步

這時候可以改用 zod、valibot 之類的 schema 函式庫，一份定義同時產生驗證與型別，但引入依賴本身也是成本，因此建議先從手寫守衛開始，等欄位與巢狀結構增加到讓人想複製貼上時再換

## 邊界有哪些

執行期驗證不是每一行都要做，它應該放在資料進入系統的邊界：

- **API 回應**：來自後端或第三方，最常見的失敗來源
- **儲存層讀回的資料**：localStorage 或 IndexedDB 的內容可能是舊版本寫入的，格式已經不符
- **URL 參數與表單輸入**：一定是字串，要先轉換與驗證才能當成數字或列舉使用
- **postMessage 與 Web Worker 的訊息**：來源可能不如預期

進入系統內部之後，只要型別在這些邊界都驗證過，內部函式之間就可以放心地使用編譯時的型別，不必每一層都重新檢查

## 自我檢查

- 能說明為什麼 `const p = (await res.json()) as Product` 不是驗證嗎
- 能寫出一個型別守衛，檢查 `unknown` 資料的兩到三個欄位嗎
- 能解釋為什麼要先排除 `null` 再檢查物件欄位嗎
- 能說出哪些資料進入系統時應該驗證，哪些可以省略嗎
