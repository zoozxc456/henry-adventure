---
title: 瀏覽器儲存機制：Cookie、localStorage、sessionStorage 與 IndexedDB 怎麼選
description: "使用者的登入狀態、主題偏好與離線資料應該存在哪裡？Cookie 會隨每個請求一起送出，localStorage 是同步 API，IndexedDB 又能存多少？在一個分頁登出，其他分頁怎麼同步？這篇比較四種儲存機制的差異，並用可以測試的封裝函式處理配額與壞掉的資料"
pubDate: 2026-12-21
tags: [browser, storage, security]
series: frontend-browser
seriesOrder: 3
---

瀏覽器提供好幾種儲存資料的方式，各自的容量、有效期限、能不能被 JavaScript 讀取、會不會隨請求送到伺服器都不一樣，選錯了，常見的後果是登入狀態被腳本偷走、偏好設定在無痕模式下莫名消失，或是大量資料把主執行緒卡住

先看比較，再看範例

## 四種機制的比較

| 機制 | 容量（大約） | 有效期限 | JavaScript 能否讀取 | 會隨請求送出 | 適合的資料 |
| --- | --- | --- | --- | --- | --- |
| Cookie | 每個約 4 KB | 由 `Expires` 或 `Max-Age` 決定，都沒設就是瀏覽器關閉時清除 | 可以，除非設定 `HttpOnly` | 會，符合條件的請求都會帶上 | 登入的 session，伺服器需要知道的狀態 |
| localStorage | 通常 5 MB 左右 | 沒有到期日，但可能被瀏覽器清除 | 可以 | 不會 | 主題、語言等小型偏好 |
| sessionStorage | 通常 5 MB 左右 | 分頁關閉即清除 | 可以 | 不會 | 單一分頁的暫存狀態 |
| IndexedDB | 依瀏覽器與磁碟空間而定，遠大於前三者 | 沒有到期日，但可能被瀏覽器清除 | 可以，但是非同步 API | 不會 | 大量結構化資料、需要離線查詢的資料 |

容量數字依瀏覽器與版本而異，寫程式時不要把它當成保證，應該處理寫入失敗的情況

有幾個關鍵的差異值得記住：

- **登入憑證適合用 `HttpOnly` Cookie**：JavaScript 讀不到 Cookie 的值，XSS 攻擊無法直接偷走它，但攻擊者仍可以借用這個 Cookie 發出請求，所以還要搭配 XSS 與 CSRF 的防護，這也是為什麼不應該把 access token 隨便放進 localStorage
- **localStorage 的 API 是同步的**：`getItem` 與 `setItem` 會阻塞主執行緒，大量讀寫會造成卡頓，不適合存大型資料
- **Cookie 會附在每一個符合條件的請求上**：即使是圖片或 API 請求也會帶上，這會增加請求的大小，也是 CSRF 攻擊的前提（[CSRF 與 SameSite](/posts/csrf-samesite-cookie/) 會再談）
- **沒有到期日不等於永久**：Safari 預設會刪除七天內沒有使用者互動的網站由腳本寫入的資料，包含 localStorage、IndexedDB 與用 `document.cookie` 寫入的 Cookie，其他瀏覽器在磁碟空間不足時也可能回收 localStorage 與 IndexedDB，重要的資料要在伺服器留一份

## Cookie 的屬性

Cookie 的安全性幾乎都在屬性上，JavaScript 可以用 `document.cookie` 設定一般的 Cookie，但不能設定 `HttpOnly`，那要由伺服器的 `Set-Cookie` 標頭來決定：

```ts
// 前端設定的主題偏好，不包含敏感資料，所以可以用 JavaScript 寫入
// Max-Age 設一年，但在 Safari 上仍受前面的七天規則限制
document.cookie = 'theme=dark; path=/; SameSite=Lax; Max-Age=31536000'

// 讀取時會得到所有可見的 Cookie 字串，要自己解析
console.log(document.cookie) // theme=dark
```

對於登入憑證，應該由伺服器設定，範例如下：

```http
Set-Cookie: session=abc123; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600
```

`HttpOnly` 讓 JavaScript 讀不到，`Secure` 限制只能透過 HTTPS 傳送，`SameSite` 則限制跨站請求時是否會帶上 Cookie，這三個屬性搭配使用，才是登入憑證的基本配置

## 封裝 localStorage：處理配額與壞掉的資料

直接呼叫 `localStorage` 會遇到兩個常見的問題：寫入時超過配額會丟出 `QuotaExceededError`，讀取時資料格式可能是舊版本留下的，`JSON.parse` 會失敗，下面的封裝把這兩種情況都處理掉：

```ts
export function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

export function writeJSON(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
```

`readJSON` 中的 `as T` 只是型別斷言，並不驗證資料內容，如果資料結構可能改變，應該像[執行期驗證](/posts/ts-runtime-validation/)那篇說的，用型別守衛檢查，`writeJSON` 回傳 `false` 讓呼叫端可以決定要提示使用者，還是忽略這次儲存

在 Nuxt 這類 SSR 專案裡，伺服器拿不到使用者的 `localStorage`，`readJSON` 只會回傳預設值，不會報錯，但瀏覽器讀到的是真正的資料，兩邊畫面就對不上，處理方式見 [Pinia Store 設計](/posts/pinia-store-design/)的 `skipHydrate`

下面的測試模擬配額錯誤與壞掉的 JSON：

```ts
import { it, expect, vi } from 'vitest'

it('writeJSON 遇到配額錯誤時回傳 false', () => {
  const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('quota', 'QuotaExceededError')
  })
  expect(writeJSON('big', 'x'.repeat(10))).toBe(false)
  spy.mockRestore()
})

it('readJSON 遇到壞掉的 JSON 回傳 fallback', () => {
  localStorage.setItem('broken', '{not json')
  expect(readJSON('broken', 0)).toBe(0)
})
```

## 多分頁同步：storage 事件

localStorage 由同來源的所有分頁共享，但共享的只有資料，畫面不會自己更新，使用者在 A 分頁切成深色主題，B 分頁仍是亮色，直到重新整理才會變，要即時同步，就在每個分頁監聽 `storage` 事件：

```ts
window.addEventListener('storage', (event) => {
  if (event.key === 'theme') applyTheme(event.newValue)
  if (event.key === 'logout-at') location.assign('/login')
})

// 登出成功後，通知其他分頁
export function broadcastLogout() {
  localStorage.setItem('logout-at', String(Date.now()))
}
```

`applyTheme` 是專案自己切換主題的函式，做法見[設計系統的 Design Tokens](/posts/design-system-tokens/)，有三個行為要先知道，都在瀏覽器實測過：

- **寫入的分頁自己不會收到**：A 分頁寫入，只有其他分頁會觸發，所以 A 分頁要自己更新畫面，不能只靠這個事件
- **值沒有改變就不會觸發**：連續兩次寫入相同的值，第二次沒有事件，這是登出訊號要寫入時間、而不是固定寫 `true` 的原因
- **`clear()` 的 `key` 是 `null`**：整個清空時不會逐一列出被刪掉的 key，`newValue` 為 `null` 則代表這個 key 被刪除

登入狀態放在 `HttpOnly` Cookie 時，登出是由伺服器讓 session 失效，`logout-at` 只是叫其他分頁離開目前的畫面，免得留著前一個使用者的資料，它不是安全機制，只想通知、不需要留下資料時，也可以用 `BroadcastChannel`，它同樣不會通知送出訊息的那一方

## 無痕模式與隱私設定

在某些瀏覽器的無痕模式或隱私設定下，`localStorage` 的寫入可能直接失敗，或是頁面關閉後就被清除，這就是為什麼 `writeJSON` 不能假設寫入一定成功，把儲存當成「盡力而為的快取」，而不是可靠的資料庫，設計會穩定很多

## IndexedDB 什麼時候值得用

IndexedDB 是非同步的資料庫，容量大，支援索引與查詢，當資料量大到 localStorage 放不下，或是需要離線時能查詢、修改大量資料，才值得引入它，它的 API 比較繁瑣，通常會搭配 Promise 包裝的函式庫使用，只為了存幾個設定值用 IndexedDB 是過度設計

想離線保存的如果是頁面、CSS、圖片這類檔案，不要把回應塞進 IndexedDB，那是 Cache API 的工作，它直接以「請求對應回應」的形式保存，再由 Service Worker 攔截請求、從快取回覆，分工是：**請求與回應用 Cache API，要查詢與修改的結構化資料用 IndexedDB**，一個能離線使用的應用通常兩個都會用到

## 常見陷阱

- **把 access token 存進 localStorage**：任何能執行的 XSS 都可以讀取，這是最常見的安全問題之一
- **把大型資料塞進 localStorage**：同步 API 會卡住主執行緒，且很快就會超過配額
- **以為寫進 localStorage，其他分頁的畫面就會更新**：資料共享，畫面不會，要監聽 `storage` 事件
- **以為 sessionStorage 能跨分頁共享**：每個分頁有自己的 sessionStorage，新開的分頁通常是空的，由 `window.open` 等保留 `opener` 的方式開啟時，會先複製一份，之後各自獨立
- **Cookie 超過約 4 KB 會被忽略**：單一 Cookie 超過大小限制時瀏覽器會直接忽略它，不會報錯，Cookie 只適合放小型的識別資料

## 自我檢查

- 能說明登入憑證為什麼應該放在 `HttpOnly` Cookie，而不是 localStorage 嗎
- 能比較 localStorage 與 sessionStorage 在有效期限上的差別嗎
- 能解釋為什麼 `writeJSON` 要回傳成功與否，而不是假設一定成功嗎
- 能說明 `storage` 事件會在哪些分頁觸發嗎
- 能說出 IndexedDB 適合與不適合的情境，以及它和 Cache API 的分工嗎
