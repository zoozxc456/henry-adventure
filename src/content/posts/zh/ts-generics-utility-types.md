---
title: TypeScript 泛型與工具型別：Pick、Omit、條件型別與 infer 的實際用法
description: "泛型到底是在解決什麼問題？Partial、Pick、Omit、Record 這些工具型別怎麼組合？條件型別與 infer 如何從既有型別推導出新型別，而不用複製貼上？這篇用可以通過編譯的範例說明"
pubDate: 2026-12-21
tags: [typescript, frontend, types]
series: frontend-lang
seriesOrder: 4
---

上一篇講的是怎麼在「已知的幾種型別」之間收窄，這一篇處理另一個常見的需求：同一段邏輯要適用於多種型別，或者想從既有的型別推導出新的型別，而不是把欄位再抄一次

範例都可以存成 `.ts` 檔，除了註解標示「錯誤」的那一行，都能用 `tsc --noEmit --strict` 通過編譯

## 泛型：把型別當成參數

如果沒有泛型，取陣列第一個元素就得為每一種型別寫一個函式，泛型讓型別本身成為參數：

```ts
function first<T>(items: T[]): T | undefined {
  return items[0]
}

const n = first([1, 2, 3]) // 型別推導為 number | undefined
const s = first(['a', 'b']) // 型別推導為 string | undefined
```

呼叫時不需要寫 `<number>`，編譯器會從參數推導出 `T`，回傳值的型別也跟著變，這就是泛型比 `any` 好的地方：型別資訊不會在過程中丟失

### 和 C# 泛型不一樣的地方

語法很像，背後的規則卻不同，從 C# 過來最容易踩到這四點：

| 項目 | C# | TypeScript |
| --- | --- | --- |
| 執行期 | 型別還在，`typeof(T)` 可用 | 編譯後全部消失 |
| 相容性 | 看名稱與繼承 | 看結構 |
| 約束 | `where T : IEntity` | `T extends { id: number }` |
| 建立實例 | `where T : new()` 之後 `new T()` | 傳入建構函式再 `new` |

執行期需要知道型別時，就要把「值」當成參數傳進去，例如建構函式，或下面會用到的驗證函式：

```ts
function create<T>(ctor: new () => T): T {
  return new ctor() // new T() 無法編譯，T 不是一個值
}
```

看結構而不是看名稱，代表 `type UserId = string` 和 `type OrderId = string` 是同一個型別，把訂單編號傳給要使用者編號的函式也不會報錯，需要像 C# 的強型別 ID 那樣分開，就加上一個只存在於型別的標記：

```ts
type Brand<T, Name extends string> = T & { readonly __brand: Name }
type UserId = Brand<string, 'UserId'>
type OrderId = Brand<string, 'OrderId'>

function loadUser(id: UserId) { /* ... */ }

loadUser('U-1' as UserId) // OK，在資料進來的地方轉一次
loadUser('O-1' as OrderId) // 錯誤：OrderId 不能指派給 UserId
```

### 約束

約束（constraint）用來限制 `T` 必須具備的形狀，例如要求有 `id`，或限制第二個參數必須是第一個參數的鍵：

```ts
function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>
  for (const k of keys) out[k] = obj[k]
  return out
}

pick({ a: 1, b: 2 }, ['a']) // OK，回傳 { a: number }
pick({ a: 1, b: 2 }, ['c']) // 錯誤：'c' 不是 'a' | 'b'
```

`pick` 內部用了 `{} as Pick<T, K>`，這是泛型函式裡少數合理的斷言，因為函式內部的物件是逐步填入的，編譯器無法追蹤，但對外的型別是正確的

同樣的寫法也能用在畫面上，讓列表元件的型別跟著傳入的資料走，見 [Vue 的泛型元件](/posts/vue-typescript-components/)

## 常用的內建工具型別

假設有一個使用者型別，其中包含密碼欄位：

```ts
interface User {
  id: number
  name: string
  email: string
  password: string
}

type PublicUser = Omit<User, 'password'> // 型別上不含密碼
type UserPatch = Partial<Pick<User, 'name' | 'email'>> // 只允許更新部分欄位
type Lookup = Record<'admin' | 'member', number> // 鍵固定、值相同的字典
```

| 工具型別 | 作用 | 典型場景 |
| --- | --- | --- |
| `Partial<T>` | 所有欄位變成可選 | 更新 API 的 body |
| `Required<T>` | 所有欄位變成必填 | 把選項補齊之後再使用 |
| `Readonly<T>` | 所有欄位變成唯讀 | 不應被修改的設定 |
| `Pick<T, K>` | 只取指定的欄位 | 列表頁只需要部分欄位 |
| `Omit<T, K>` | 排除指定的欄位 | 描述不含敏感欄位的回應型別 |
| `Record<K, V>` | 鍵為 K、值為 V 的物件 | 查表、狀態對應 |

`Omit` 與 `Pick` 是最常用的兩個，前者用「排除哪些」，後者用「保留哪些」，欄位少的時候兩者都可以，欄位多、而且要排除的只有一兩個時用 `Omit`

要特別小心的是，`Omit` 只改變型別，執行期的物件不會少任何欄位，把完整的 `User` 直接當成 `PublicUser` 回傳也能通過編譯，密碼照樣會送到前端，鍵名打錯（例如 `'pasword'`）也不會報錯，要真的移除欄位得用解構：

```ts
function toPublic(user: User): PublicUser {
  const { password, ...rest } = user
  return rest // 執行期的物件裡已經沒有 password
}
```

## 從既有型別推導：ReturnType、Awaited 與 typeof

很多時候不需要自己定義型別，而是讓它跟著函式走：

```ts
const fetchUser = async (id: number) => ({
  id,
  name: 'A',
  email: 'a@example.com',
  password: 'secret',
})

type Fetched = Awaited<ReturnType<typeof fetchUser>>
// 等同於 { id: number; name: string; email: string; password: string }
```

`typeof fetchUser` 取得函式的型別，`ReturnType` 取得回傳型別，`Awaited` 再把 `Promise` 拆開，函式的實作改了，型別就會自動跟著變，不需要同步維護兩份定義

## 條件型別與 infer

條件型別的語法是 `T extends U ? X : Y`，搭配 `infer` 可以把型別的一部分抽出來：

```ts
type ElementOf<T> = T extends (infer U)[] ? U : never
type E1 = ElementOf<string[]> // string

type Unwrap<T> = T extends Promise<infer U> ? U : T
type U1 = Unwrap<Promise<number>> // number
type U2 = Unwrap<boolean> // boolean，不是 Promise 就原樣回傳
```

`ElementOf` 把陣列的元素型別拿出來，`Unwrap` 把 `Promise` 包裝拿掉，不符合條件時就走另一邊，這正是 `Awaited` 內部的原理（簡化版）

## 映射型別：批次產生欄位

映射型別（mapped type）用 `[K in keyof T]` 遍歷欄位，搭配模板字面值型別（template literal type）還能改名：

```ts
type Getters<T> = {
  [K in keyof T as `get${Capitalize<string & K>}`]: () => T[K]
}

type G = Getters<{ name: string; age: number }>
// 等同於 { getName: () => string; getAge: () => number }

const g: G = { getName: () => 'a', getAge: () => 1 }
```

這種寫法適合為一組資料自動產生對應的存取器型別，例如表單的 `setXxx` 或 API 的 `useXxx`，欄位增減時型別會自動跟上

## `get<T>(url)` 是包裝過的 as

很多專案第一個自己寫的泛型長這樣：

```ts
type Product = { id: number; name: string; price: number }

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url)
  return res.json()
}

const product = await get<Product>('/api/products/1')
product.price.toFixed(2) // 編譯通過，price 是字串時執行期才爆掉
```

`T` 只出現在回傳型別，編譯器沒有任何東西可以推導，呼叫端寫什麼它就信什麼，效果等於 `(await res.json()) as Product`，只是 `as` 被藏了起來，讓 `T` 由參數決定才有意義，做法是把驗證函式傳進去：

```ts
async function get<T>(url: string, isValid: (value: unknown) => value is T): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json: unknown = await res.json()
  if (!isValid(json)) throw new Error(`${url} 回應格式不符`)
  return json
}

const product = await get('/api/products/1', isProduct) // T 由 isProduct 推導為 Product
```

`isProduct` 是回傳 `value is Product` 的型別守衛，寫法見下一篇[執行期驗證](/posts/ts-runtime-validation/)，暫時不想驗證時，讓函式回傳 `Promise<unknown>`，由呼叫端自己寫 `as`，至少看得出來這裡沒有檢查

## 泛型的常見陷阱

- **過度泛型化**：只用一種型別的函式不需要泛型，泛型會讓錯誤訊息變長，讀的人也要多想一步
- **用 `as` 硬轉型**：`as` 只是讓編譯器不再檢查，不會讓錯誤消失，它在執行期仍然可能出錯
- **型別參數只出現一次**：只在回傳型別出現就是前一節的 `get<T>`，呼叫端沒寫 `<T>` 時會推導成 `unknown`，只在參數出現一次則通常直接寫具體型別就夠

## 自我檢查

- 能說出 `Partial`、`Pick`、`Omit` 各自適合什麼情境嗎
- 能說明為什麼 TypeScript 寫不出 `new T()`，以及兩個都是 `string` 的 ID 型別為什麼會混用嗎
- 能指出 `get<T>(url)` 的 `T` 是誰決定的，以及怎麼改成可以推導嗎
- 能用 `ReturnType` 從函式推導出回傳型別，而不是手抄一份嗎
- 能解釋 `T extends (infer U)[] ? U : never` 在做什麼嗎
- 能判斷什麼時候該用泛型，什麼時候用一個具體型別就夠了嗎
