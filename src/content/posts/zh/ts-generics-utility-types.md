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

## 泛型的常見陷阱

- **過度泛型化**：只用一種型別的函式不需要泛型，泛型會讓錯誤訊息變長，讀的人也要多想一步
- **用 `as` 硬轉型**：`as` 只是讓編譯器不再檢查，不會讓錯誤消失，它在執行期仍然可能出錯，這一點在下一篇執行期驗證會再談
- **預設值忘了設**：型別參數沒有出現在函式參數裡時，編譯器無從推導，沒有約束也沒有預設值就會變成 `unknown`，後續使用容易出錯

## 自我檢查

- 能說出 `Partial`、`Pick`、`Omit` 各自適合什麼情境嗎
- 能用 `ReturnType` 從函式推導出回傳型別，而不是手抄一份嗎
- 能解釋 `T extends (infer U)[] ? U : never` 在做什麼嗎
- 能判斷什麼時候該用泛型，什麼時候用一個具體型別就夠了嗎
