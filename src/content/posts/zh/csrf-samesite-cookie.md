---
title: CSRF 與 SameSite Cookie：跨站偽造請求的成因與防禦
description: "使用者在登入的狀態下點了一個惡意網站，對方卻能代替使用者送出轉帳請求，這就是 CSRF，SameSite Cookie 的 Lax 與 Strict 怎麼擋住它？CSRF token 如何用 HMAC 簽章實作並驗證？這篇說明成因、三層防禦，以及常見的錯誤判斷"
pubDate: 2026-12-21
tags: [security, csrf, cookie]
series: frontend-security-a11y
seriesOrder: 2
---

CSRF（跨站請求偽造）利用的是瀏覽器的一個預設行為：送出請求時會自動帶上該網站的 Cookie，使用者在銀行網站登入後，又打開了一個惡意頁面，那個頁面可以發出一個轉帳請求給銀行，瀏覽器會把使用者的 Cookie 一起送出，銀行看到的就是一個「已登入」的正常請求

攻擊的前提有兩個：使用者已登入，而且請求是跨站發出的，防禦就是針對這兩點：限制 Cookie 何時會被帶上，以及讓伺服器能分辨請求是不是從自己的頁面發出的

## SameSite：讓瀏覽器決定何時帶 Cookie

`SameSite` 屬性控制跨站請求時是否會附上 Cookie，同站是指可註冊網域與協定都相同，所以 `https://app.example.com` 與 `https://blog.example.com` 不同來源，但算同站，這個屬性有三個值：

- **Strict**：只有同站的請求才會帶上 Cookie，從外部連結點進來的頁面，第一次請求也不會帶，安全性最高，但使用者體驗可能受影響
- **Lax**：跨站請求只有在使用安全方法（例如 GET）的頂層導覽時才會帶上 Cookie，例如點連結跳轉，跨站的表單 POST、fetch、圖片與 iframe 都不會，這是大多數登入狀態的合理預設
- **None**：跨站請求也會帶上 Cookie，但必須同時設定 `Secure`，只在確實需要跨站嵌入的情境使用，例如第三方的登入元件

```http
Set-Cookie: session=abc123; Path=/; HttpOnly; Secure; SameSite=Lax
```

Chromium 系瀏覽器（Chrome、Edge）對沒有設定 `SameSite` 的 Cookie 預設視為 `Lax`，這大幅降低了 CSRF 風險，但其他瀏覽器的預設行為並不一致，不應該依賴預設值，應該明確寫出來

## 簽章 token：不依賴瀏覽器的行為

SameSite 是瀏覽器層級的防禦，而且只看是不是同站，任何一個子網域被入侵或接管，從那裡發出的請求都算同站，連 Strict 也會帶上 Cookie，所以伺服器端仍應該驗證請求來源，最常見的做法是 CSRF token：伺服器為每個 session 發出一個無法被猜測的 token，表單或前端的請求必須附上它，伺服器驗證後才處理

Token 有兩種做法，同步化 token（synchronizer token）由伺服器存在 session 裡，收到請求時再比對；簽章 token 則用只有伺服器知道的密鑰產生，收到時重新計算簽章來驗證

下面實作的是第二種，用 HMAC 簽章讓 token 綁定 session，而且伺服器不必儲存每個 token：

```ts
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const SECRET = 'demo-secret-replace-in-production'

export function issueToken(sessionId: string): string {
  const nonce = randomBytes(16).toString('hex')
  const sig = createHmac('sha256', SECRET).update(`${sessionId}.${nonce}`).digest('hex')
  return `${nonce}.${sig}`
}

export function verifyToken(sessionId: string, token: string): boolean {
  const [nonce, sig] = token.split('.')
  if (!nonce || !sig) return false
  const expected = createHmac('sha256', SECRET).update(`${sessionId}.${nonce}`).digest('hex')
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
```

測試結果符合預期：token 對原本的 session 有效，對其他 session 無效，格式錯誤的 token 也會被拒絕：

```ts
it('CSRF token 只對同一個 session 有效', () => {
  const token = issueToken('session-A')
  expect(verifyToken('session-A', token)).toBe(true)
  expect(verifyToken('session-B', token)).toBe(false)
  expect(verifyToken('session-A', 'bad.token')).toBe(false)
})
```

幾個細節值得注意：

- **`timingSafeEqual` 而不是 `===`**：一般的字串比較會因為比對到第幾個字元而有不同的耗時，攻擊者可以用它逐步猜出簽章，恆定時間的比較避免了這個問題
- **`SECRET` 不能寫死在程式碼裡**：範例中的值只是示意，正式環境應該從環境變數或密鑰管理服務讀取
- **token 與 session 綁定，但不必唯一**：驗證只看 sessionId 與簽章，同一個 session 簽出的任何 token 都有效，所以多分頁各自取得的 token 不會互相失效

## 前後端的實際做法

在單頁應用中，伺服器可以把 `issueToken` 產生的 token 寫進頁面的 `<meta>`，或由一個需要登入的端點回傳，前端再放進 `X-CSRF-Token` 標頭送出，由 fetch 包裝統一附上，這種做法的好處是 JSON API 的非簡單請求會觸發 CORS 的預檢（見[跨來源請求與 CORS](/posts/fetch-cors/)），跨站的頁面無法自由地設定這個標頭，多了一層屏障

不過不應該只靠 CORS 預檢來防 CSRF，表單式的 POST 是簡單請求，不會觸發預檢，所以仍然需要 token 或 SameSite 的保護

## 三層防禦的組合

實務上建議同時使用：

1. **SameSite=Lax 或 Strict** 作為瀏覽器層的第一道防線
2. **CSRF token** 作為伺服器層的驗證，特別是會改變狀態的操作（轉帳、修改密碼、刪除資料）
3. **檢查 `Origin` 或 `Referer` 標頭**作為輔助，請求來源不符時直接拒絕

這三者互相補強，單獨使用任何一種都有已知的漏洞或例外情境，但網站若有 XSS，注入的腳本和頁面同來源，三層都擋不住，所以要先做好[XSS 的防禦](/posts/xss-csp/)

## 常見陷阱

- **用 GET 執行會改變狀態的操作**：CSRF 檢查通常會略過 GET，SameSite=Lax 在跨站連結跳轉時也會帶上 Cookie，所以用 GET 刪除或轉帳等於沒有防護，應該改用 POST、PUT 或 DELETE
- **用 `POST` 就以為安全**：POST 仍然可以被跨站表單送出，`POST` 只是讓它比較不容易被連結觸發
- **把 SameSite 設成 None 卻不設 Secure**：瀏覽器會拒絕這樣的 Cookie
- **只把 token 與 Cookie 的值互相比對**（double-submit cookie）：如果 token 沒有簽章、也沒有綁定 session，攻擊者可能透過子網域寫入 Cookie，讓兩邊的值同時被偽造，本篇的 HMAC 做法綁定了 session，比單純比對兩處的值更難繞過

## 自我檢查

- 能說明 CSRF 為什麼需要瀏覽器自動附上 Cookie 的行為才能成立嗎
- 能分辨 SameSite 的 Strict、Lax 與 None 的差別嗎
- 能解釋為什麼比對 token 要用 `timingSafeEqual` 嗎
- 能說明為什麼 SameSite 不能取代伺服器端的 token 驗證嗎
