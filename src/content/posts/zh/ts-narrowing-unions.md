---
title: TypeScript 型別收窄：判別聯合、in 運算子與 never 檢查
description: "聯合型別（union）拿到手上為什麼不能直接用屬性？typeof、in、instanceof 與自訂型別守衛各自能收窄到哪裡？這篇用判別聯合把狀態機寫成編譯器會幫你檢查的程式碼，並說明 never 的用途"
pubDate: 2026-12-21
tags: [typescript, frontend, types]
series: frontend-lang
seriesOrder: 3
---

前端寫到一定程度，幾乎每個函式都會接到「可能是 A，也可能是 B」的資料：API 成功或失敗、表單欄位可能是字串或數字、元件的 props 可能有或沒有，這些型別在 TypeScript 裡都寫成聯合型別（union），而要安全地使用聯合型別，就必須先收窄（narrowing）

範例程式碼都可以存成 `.ts` 檔，用 `tsc --noEmit --strict` 檢查，或用 Node.js 22.6 以上搭配 `--experimental-strip-types` 直接執行

## 為什麼不能直接用

```ts
function show(x: string | number) {
  return x.toUpperCase() // 錯誤：Property 'toUpperCase' does not exist on type 'number'
}
```

編譯器不知道 `x` 現在是字串還是數字，所以只允許兩者都有的屬性，要用之前必須先用條件判斷把型別縮小，這個判斷的過程就是收窄

## 內建的守衛：typeof、Array.isArray、in、instanceof

```ts
function format(input: string | number | string[] | null): string {
  if (input === null) return '空'
  if (typeof input === 'number') return input.toFixed(2)
  if (Array.isArray(input)) return input.join(', ')
  return input.toUpperCase() // 這裡只剩下 string
}

type Shape = { radius: number } | { width: number; height: number }
function area(s: Shape): number {
  return 'radius' in s ? Math.PI * s.radius ** 2 : s.width * s.height
}

function toMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
```

四者各有適用範圍：

- **`typeof`**：適合基本型別（`string`、`number`、`boolean`、`undefined`），注意 `typeof null` 的結果是 `'object'`，所以要先判斷 `null`
- **`Array.isArray`**：陣列不是 `typeof` 能分辨的，`typeof [] === 'object'`
- **`in`**：檢查物件有沒有某個屬性，適合區分結構不同的物件型別
- **`instanceof`**：檢查物件是不是某個 class 的實例，常用在 `catch` 拿到的 `unknown`，`interface` 與 `type` 編譯後就消失，不能放在右邊

## 判別聯合：把狀態寫成編譯器能檢查的資料

每個分支加上一個共同的字面值欄位（常叫 `status`、`kind`、`type`），就能用 `switch` 精準收窄，這種寫法稱為判別聯合（discriminated union）：

```ts
type ApiResult =
  | { status: 'ok'; data: string }
  | { status: 'error'; code: number; message: string }
  | { status: 'loading' }

function render(r: ApiResult): string {
  switch (r.status) {
    case 'ok':
      return r.data
    case 'error':
      return `錯誤 ${r.code}：${r.message}`
    case 'loading':
      return '載入中'
    default: {
      const _exhaustive: never = r
      return _exhaustive
    }
  }
}
```

在 `case 'error'` 裡，編譯器知道 `r` 一定有 `code` 與 `message`，不需要任何斷言，這種寫法比「用多個布林值表示狀態」好很多，布林值組合會出現「既載入中又有錯誤」這種不可能的狀態，判別聯合則讓不可能的狀態根本無法表達

## never：讓漏掉的分支在編譯時就報錯

`default` 分支裡的 `never` 是一個安全網：如果將來新增了 `status: 'cancelled'`，但忘了處理，`r` 就不再是 `never`，編譯器會在 `const _exhaustive: never = r` 這一行報錯，提醒你補上分支，不需要等到執行期才發現

## 自訂型別守衛

內建的判斷無法表達的邏輯，可以寫成回傳 `x is T` 的函式，這種函式叫型別守衛（type guard）：

```ts
interface Cat { meow(): string }
interface Dog { bark(): string }

function isCat(a: Cat | Dog): a is Cat {
  return 'meow' in a
}

function speak(a: Cat | Dog): string {
  return isCat(a) ? a.meow() : a.bark()
}
```

型別守衛的回傳型別 `a is Cat`（型別述詞）只是告訴編譯器「相信我」，編譯器不會驗證它是否屬實，所以守衛函式的內容一定要正確，錯了也不會有警告，這正是第五篇 [TypeScript 執行期驗證](/posts/ts-runtime-validation/) 要處理的議題的起點

## 收窄的陷阱

收窄只對「編譯器能確定沒有被改過」的值有效，常見的失效情況是放在 `let` 變數上，又在閉包（callback）裡使用：

```ts
let value: string | null = 'hi'
if (value !== null) {
  const copy = value // 用 const 存一份，收窄最穩
  const f = () => copy.toUpperCase()
  console.log(f())
}
```

不同 TypeScript 版本對閉包內 `let` 的收窄處理有差異，直接依賴它容易在升級後出錯，把需要的值先放進 `const` 最單純

另一個陷阱是用 `as` 強制轉型來跳過收窄，它能讓編譯器閉嘴，但不會產生任何檢查，只有在確定型別、或你已經做了執行期驗證時才使用

## 自我檢查

- 能說出 `typeof null` 為什麼要特別處理嗎
- 能解釋判別聯合比多個布林值好在哪裡嗎
- 能寫出 `never` 的 `default` 分支，並說明新增一個狀態時它會怎麼幫你嗎
- 能分辨型別守衛的回傳型別 `x is T` 是「檢查」還是「宣告」嗎
