---
title: TypeScript 執行期驗證：型別會消失，API 回應要自己檢查
description: "TypeScript 的型別在編譯後全部消失，後端回傳格式錯了編譯器不會知道，怎麼辦？這篇用可以直接執行的例子說明型別守衛如何在邊界處驗證 API 資料，驗證失敗後怎麼處理，什麼時候換成 zod 這類 schema 函式庫，以及從 OpenAPI 產生型別後還要不要驗證"
pubDate: 2026-12-21
tags: [typescript, frontend, validation]
series: frontend-lang
seriesOrder: 5
---

前兩篇討論的都是編譯時的型別，但有一個前提常被忽略：TypeScript 的型別在編譯後全部被移除，執行時只剩下 JavaScript，這表示後端回傳的 JSON 長什麼樣子，編譯器完全不知道，只要寫 `const p: Product = await res.json()`，型別註記就只是一句承諾，沒有任何檢查

這一篇處理的就是這個缺口：在資料跨越系統邊界（API、localStorage、URL 參數、使用者輸入）的地方，用執行期的程式碼把型別檢查一次

範例可以存成 `.ts` 檔，用 TypeScript 6 以上的 `tsc --noEmit --strict` 檢查（5.x 要另外加上 `--target es2022 --module esnext`），並以 Node.js 22.6 以上搭配 `--experimental-strip-types` 執行，裡面的 `fetch` 用假的回應取代，所以不需要真的後端，只有 zod 那一段要先安裝套件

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

## 驗證失敗之後怎麼辦

`getProduct` 直接丟錯誤，對單筆資料是對的，列表就不一定，後端一百筆裡有一筆壞資料，整頁都打不開，損失比少顯示一筆更大，處理方式看這份資料錯了會怎樣：

- **關鍵資料直接失敗**：金額、權限、訂單狀態，寧可顯示錯誤畫面，也不要用猜的值繼續
- **列表略過壞的那筆**：其他筆照常顯示，但一定要記錄，否則資料少了沒人知道
- **非必要欄位給預設值**：頭像、備註這類欄位格式不對，就當成沒有

不論哪一種，錯誤訊息都要帶欄位名稱，只寫「回應格式不符」，看到告警還是不知道要找誰：

```ts
type Report = (message: string, detail: unknown) => void

function badFields(value: unknown): string {
  if (typeof value !== 'object' || value === null) return '不是物件'
  const v = value as Record<string, unknown>
  const expected = { id: 'number', name: 'string', price: 'number' }
  return Object.entries(expected)
    .filter(([key, type]) => typeof v[key] !== type)
    .map(([key, type]) => `${key} 應為 ${type}，收到 ${typeof v[key]}`)
    .join('；')
}

function parseProducts(json: unknown, report: Report): Product[] {
  if (!Array.isArray(json)) throw new Error('商品列表不是陣列') // 整包都不對，直接失敗
  return json.filter((item, index): item is Product => {
    if (isProduct(item)) return true
    report('商品格式不符', { index, reason: badFields(item) })
    return false
  })
}

const list = parseProducts(
  [
    { id: 1, name: '鍵盤', price: 990 },
    { id: 2, name: '滑鼠', price: '500' },
  ],
  (message, detail) => console.warn(message, detail),
)
// 商品格式不符 { index: 1, reason: 'price 應為 number，收到 string' }
console.log(list.length) // 1
```

`report` 在正式環境換成送到錯誤監控系統的函式，內容只送欄位名稱、型別與筆數，不要把整筆資料送出去，裡面可能有個資，另外要留意失敗的比例，全部都被略過時畫面會是空列表，看起來就像沒有資料，這種情況應該當成整包失敗

## 什麼時候該換成 schema 函式庫

手寫守衛在欄位少、結構穩定的時候很好用，沒有任何依賴，也容易理解，但當資料有巢狀結構、可選欄位、陣列、預設值，或者同一份 schema 要同時用在表單驗證、API 文件與型別推導時，手寫的守衛會越來越長，而且型別與驗證容易不同步

這時候可以改用 [zod](https://zod.dev/)、[valibot](https://valibot.dev/) 之類的 schema 函式庫，一份定義同時產生驗證與型別，下面是 zod 4 的寫法，商品多了標籤陣列和巢狀的製造商：

```ts
import * as z from 'zod'

const Product = z.object({
  id: z.number(),
  name: z.string(),
  price: z.number(),
  tags: z.array(z.string()).default([]),
  maker: z.object({ name: z.string(), country: z.string().optional() }),
})
type Product = z.infer<typeof Product> // 型別從 schema 推導，不用再寫一份

const result = Product.safeParse({ id: '2', name: '滑鼠', price: 500, maker: {} })
if (!result.success) {
  for (const issue of result.error.issues) console.log(issue.path.join('.'), issue.message)
}
// id Invalid input: expected number, received string
// maker.name Invalid input: expected string, received undefined
```

`safeParse` 回傳判別聯合，用 `success` 收窄，想直接丟錯誤就用 `parse`，通過之後要用 `result.data` 而不是原本的物件，預設值已經補上，schema 沒有列出的欄位也會被拿掉

| 比較 | 手寫守衛 | schema 函式庫 |
| --- | --- | --- |
| 依賴 | 沒有 | zod 約 23 KB（gzip） |
| 巢狀與陣列 | 每一層自己寫 | 組合現成的 schema |
| 錯誤訊息 | 自己組 | 內建欄位路徑 |
| 型別同步 | 型別與守衛各寫一份 | 從 schema 推導 |

23 KB 是把上面這份 schema 用 Vite 8.4 建置後，zod 4.6 實際增加的大小，在意這個大小可以看 `zod/mini` 或 valibot，兩者都設計成只打包用到的函式，怎麼選可以看兩件事：驗證的型別只有兩三個、都是一層的扁平物件，手寫就夠，開始出現巢狀、陣列，或同一份規則表單也要用，就換成 schema，不要兩種混著維護同一個型別

## 自家後端：型別用產生的，驗證留在邊界

前後端都是自己團隊時，更早遇到的麻煩是型別要手抄，後端改了欄位前端不知道，ASP.NET Core 可以輸出 OpenAPI 文件（`AddOpenApi()` 加 `MapOpenApi()`，預設路徑是 `/openapi/v1.json`），再用 [openapi-typescript](https://openapi-ts.dev/introduction) 產生型別：

```bash
npx openapi-typescript http://localhost:5000/openapi/v1.json -o src/api/schema.d.ts
```

```ts
import type { components } from './api/schema'

type Product = components['schemas']['Product']
```

後端改了欄位，重新產生之後前端的編譯就會失敗，CI 裡加上 `--check`，產生的檔案過期時會擋下來

有一個 .NET 10 的預設值要先處理：ASP.NET Core 的 JSON 設定允許把字串讀成數字，所以產生的文件會把 `decimal Price` 描述成 `"type": ["number", "string"]`，前端的型別就變成 `number | string`，不需要這個寬鬆行為時關掉它，文件裡就只剩 `"type": "number"`：

```csharp
builder.Services.ConfigureHttpJsonOptions(options =>
    options.SerializerOptions.NumberHandling = JsonNumberHandling.Strict);
```

這是 Minimal API 與 OpenAPI 文件使用的設定，改了之後 API 也會開始拒絕 `"price": "990"` 這種用字串送數字的請求，已經上線的 API 要先確認沒有客戶端這樣用

**產生型別不等於驗證**，它保證的是「產生當下」兩邊一致，使用者的分頁可能開了一整天，跑的還是昨天的前端，後端卻已經部署新版，或是回退到舊版，這種版本落差只有執行期才看得到

## 邊界有哪些

執行期驗證不是每一行都要做，它應該放在資料進入系統的邊界，最常見的三種來源，做法不同：

| 來源 | 型別從哪來 | 執行期驗證 |
| --- | --- | --- |
| 自家後端 | OpenAPI 產生 | 關鍵資料要驗 |
| 第三方 API | 手寫或對方的 SDK | 一定要驗 |
| localStorage | 手寫，附版本號 | 一定要驗，失敗就清掉 |

自家後端有產生的型別、又能一起修，可以只驗金額、權限、狀態這些錯了會出事的回應，第三方何時改格式你不會知道，localStorage 的內容可能是幾個月前的舊版寫入的（IndexedDB 也一樣），這兩種每次都要驗，除此之外還有：

- **URL 參數與表單輸入**：一定是字串，要先轉換與驗證才能當成數字或列舉使用
- **postMessage 與 Web Worker 的訊息**：來源可能不如預期

進入系統內部之後，只要型別在這些邊界都驗證過，內部函式之間就可以放心地使用編譯時的型別，不必每一層都重新檢查

## 自我檢查

- 能說明為什麼 `const p = (await res.json()) as Product` 不是驗證嗎
- 能寫出一個型別守衛，檢查 `unknown` 資料的兩到三個欄位嗎
- 能解釋為什麼要先排除 `null` 再檢查物件欄位嗎
- 一百筆的列表裡有一筆格式錯誤，你會怎麼處理，又怎麼讓團隊知道
- 能說明從 OpenAPI 產生型別之後，為什麼有些回應還是要驗證嗎
- 能說出哪些資料進入系統時應該驗證，哪些可以省略嗎
