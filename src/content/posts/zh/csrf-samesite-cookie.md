---
title: CSRF 與 SameSite Cookie：跨站偽造請求的成因與防禦
description: "使用者在登入的狀態下點了一個惡意網站，對方卻能代替使用者送出轉帳請求，這就是 CSRF，SameSite Cookie 的 Lax 與 Strict 怎麼擋住它？用 Authorization 標頭帶 JWT 還需要防 CSRF 嗎？ASP.NET Core 的 antiforgery 怎麼搭配 SPA？這篇說明成因、三層防禦、token 的原理與框架內建的做法，以及常見的錯誤判斷"
pubDate: 2026-12-21
tags: [security, csrf, cookie]
series: frontend-security-a11y
seriesOrder: 2
---

CSRF（跨站請求偽造）利用的是瀏覽器的一個預設行為：送出請求時會自動帶上該網站的 Cookie，使用者在銀行網站登入後，又打開了一個惡意頁面，那個頁面可以發出一個轉帳請求給銀行，瀏覽器會把使用者的 Cookie 一起送出，銀行看到的就是一個「已登入」的正常請求

攻擊的前提有兩個：使用者已登入，而且請求是跨站發出的，防禦就是針對這兩點：限制 Cookie 何時會被帶上，以及讓伺服器能分辨請求是不是從自己的頁面發出的

## 用 Authorization 標頭還需要防 CSRF 嗎

不需要，CSRF 靠的是瀏覽器**自動**附上憑證，`Authorization: Bearer …` 要由自己的 JavaScript 加上去，惡意網站的表單加不了這個標頭，也讀不到你的 token，判斷的依據是憑證怎麼送出，不是用 session 還是 JWT：

| 憑證怎麼送 | 受 CSRF 影響 | 主要風險 | 必要的防護 |
| --- | --- | --- | --- |
| Cookie 裡的 session | 會 | CSRF | SameSite 加 CSRF token 或來源檢查 |
| `Authorization` 標頭，token 由 JS 保存 | 不會 | XSS 直接偷走 token | [防 XSS](/posts/xss-csp/)，縮短 token 效期 |
| JWT 放在 Cookie | 會 | CSRF | 和 Cookie session 相同 |

最容易出錯的是第三列：原本把 JWT 放在 localStorage、用標頭送，後來為了防 XSS 改放 `HttpOnly` Cookie，程式碼只改了存放位置，忘了現在瀏覽器會自動帶上它，等於打開了一個原本不存在的漏洞，HTTP Basic 與 Windows 驗證也是瀏覽器自動附上的，同樣需要防護

兩種送法怎麼選：自己的網站搭配自己的後端，用 `HttpOnly` Cookie 加 CSRF 防護，XSS 發生時至少憑證不會被整個帶走；給手機 App 或其他系統呼叫的 API 用標頭，存放位置的比較見[瀏覽器儲存機制](/posts/browser-storage/)，後台登入的完整流程見 [Vue 後台登入與權限](/posts/vue-admin-auth/)，本篇以下都以 Cookie 為前提

## SameSite：讓瀏覽器決定何時帶 Cookie

`SameSite` 屬性控制跨站請求時是否會附上 Cookie，同站是指可註冊網域與協定都相同，所以 `https://app.example.com` 與 `https://blog.example.com` 不同來源，但算同站，這個屬性有三個值：

- **Strict**：只有同站的請求才會帶上 Cookie，從外部連結點進來的頁面，第一次請求也不會帶，安全性最高，但使用者體驗可能受影響
- **Lax**：跨站請求只有在使用安全方法（例如 GET）的頂層導覽時才會帶上 Cookie，例如點連結跳轉，跨站的表單 POST、fetch、圖片與 iframe 都不會，這是大多數登入狀態的合理預設
- **None**：跨站請求也會帶上 Cookie，但必須同時設定 `Secure`，只在確實需要跨站嵌入的情境使用，例如第三方的登入元件

```http
Set-Cookie: session=abc123; Path=/; HttpOnly; Secure; SameSite=Lax
```

Chromium 系瀏覽器（Chrome、Edge）對沒有設定 `SameSite` 的 Cookie 預設視為 `Lax`，這大幅降低了 CSRF 風險，但其他瀏覽器的預設行為並不一致，不應該依賴預設值，應該明確寫出來

## CSRF token 的原理：不依賴瀏覽器的行為

SameSite 是瀏覽器層級的防禦，而且只看是不是同站，任何一個子網域被入侵或接管，從那裡發出的請求都算同站，連 Strict 也會帶上 Cookie，所以伺服器端仍應該驗證請求來源，最常見的做法是 CSRF token：伺服器為每個 session 發出一個無法被猜測的 token，表單或前端的請求必須附上它，伺服器驗證後才處理

Token 有兩種做法，同步化 token（synchronizer token）由伺服器存在 session 裡，收到請求時再比對；簽章 token 則用只有伺服器知道的密鑰產生，收到時重新計算簽章來驗證

下面實作的是第二種，用 HMAC 簽章讓 token 綁定 session，而且伺服器不必儲存每個 token，**這段程式用來理解原理**，自己寫就要自己管密鑰輪替，也容易漏掉某個端點，正式專案優先用框架內建的機制，下一節有 ASP.NET Core 的做法：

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

## 正式專案：ASP.NET Core antiforgery 搭配 SPA

ASP.NET Core 內建的 antiforgery 會發出一對 token，一個放在 `HttpOnly` Cookie，另一個由前端放進請求標頭，驗證時兩者要能配對，也要和目前登入的使用者相符，密鑰由 Data Protection 管理並自動輪替，SPA 需要的最小設定如下：

```csharp
using Microsoft.AspNetCore.Antiforgery;

// builder 已經設定好 Cookie 驗證
builder.Services.AddAntiforgery(o => o.HeaderName = "X-XSRF-TOKEN");

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();

// 前端登入後呼叫一次，拿到可以讀取的 XSRF-TOKEN Cookie
app.MapGet("/csrf-token", (HttpContext http, IAntiforgery antiforgery) =>
{
    var token = antiforgery.GetAndStoreTokens(http).RequestToken!;
    http.Response.Cookies.Append("XSRF-TOKEN", token,
        new CookieOptions { HttpOnly = false, Secure = true, SameSite = SameSiteMode.Lax });
    return Results.NoContent();
});

// 整個群組一起驗證，新端點不會漏掉，GET 等安全方法會自動略過
var api = app.MapGroup("/api").RequireAuthorization();
api.AddEndpointFilter(async (ctx, next) =>
{
    var antiforgery = ctx.HttpContext.RequestServices.GetRequiredService<IAntiforgery>();
    return await antiforgery.IsRequestValidAsync(ctx.HttpContext)
        ? await next(ctx)
        : Results.Problem("CSRF token 無效", statusCode: 400);
});

api.MapPost("/transfer", (Transfer t) => $"已轉帳 {t.Amount}");
app.Run();

record Transfer(int Amount);
```

前端把 Cookie 的值抄進標頭，惡意網站讀不到這個 Cookie，所以抄不出來：

```ts
export function apiFetch(url: string, init: RequestInit = {}) {
  const token = document.cookie.match(/(?:^|; )XSRF-TOKEN=([^;]*)/)?.[1] ?? ''
  const headers = new Headers(init.headers)
  headers.set('X-XSRF-TOKEN', token)
  return fetch(url, { ...init, headers })
}
```

axios 可以用 `xsrfCookieName` 與 `xsrfHeaderName` 指定這兩個名稱，同來源的請求會自動處理，不必自己包裝

在 .NET 10 實測的結果：

| 請求 | 回應 |
| --- | --- |
| `GET`，沒有 token | 200 |
| `POST`、`DELETE`，沒有 token | 400 |
| `POST`，登入前取得的 token | 400 |
| `POST`，登入後重新取得的 token | 200 |

幾個容易踩到的地方：

- **登入後要重新取得 token**：token 綁定使用者，登入前拿到的在登入後就失效，登入、登出、切換帳號之後都要再呼叫一次 `/csrf-token`
- **只加 `UseAntiforgery()` 保護不到 JSON 端點**：這個中介層只記錄驗證結果，由讀取表單的端點負責拒絕，實測一個接收 JSON 的 Minimal API，就算標上 `RequireAntiforgeryToken`，沒有 token 的請求照樣執行，所以上面用端點篩選器自己擋
- **用 Controller 時**：以 `AddControllersWithViews` 註冊，加上全域的 `AutoValidateAntiforgeryTokenAttribute` 篩選器，它會檢查所有會改變狀態的方法，JSON 也包含在內
- **多台機器或容器要共用 Data Protection 金鑰**：沒有共用時，A 機器發的 token 到 B 機器驗證失敗，每次重新部署後所有人的 token 與登入狀態也會一起失效

.NET 11 另外加入了自動的 CSRF 檢查，用 `WebApplication.CreateBuilder` 建立的應用預設啟用，它不用 token，改看下一節的 `Sec-Fetch-Site` 標頭，但同樣只有讀取表單的端點會拒絕請求，JSON 端點仍要自己處理（[官方文件](https://learn.microsoft.com/en-us/aspnet/core/security/anti-request-forgery)，2026 年 12 月查證）

## 來源檢查：先看 Sec-Fetch-Site

只看 `Origin` 會遇到標頭缺漏時不知道該不該放行的問題，現在的瀏覽器會在 HTTPS 請求附上 `Sec-Fetch-Site`，直接說明請求是從哪裡發起的，頁面上的 JavaScript 無法偽造它，在瀏覽器送出 POST 的實測結果：

| 從哪裡送出 | `Sec-Fetch-Site` |
| --- | --- |
| 同一個來源 | `same-origin` |
| 同站但不同來源，例如另一個子網域或連接埠 | `same-site` |
| 其他網站 | `cross-site` |

另外還有 `none`，代表使用者直接輸入網址或點書籤，對會改變狀態的請求，判斷順序是：

1. `Origin` 在明確列出的允許清單裡，放行
2. 有 `Sec-Fetch-Site`，只接受 `same-origin` 與 `none`
3. 沒有的話退回 `Origin`，要和自己的來源完全相同
4. 兩個都沒有，拒絕

```ts
import type { IncomingHttpHeaders } from 'node:http'

const SELF = 'https://shop.example.com'
const TRUSTED = new Set(['https://admin.example.com']) // 確定要放行的其他來源

export function isTrustedSource(headers: IncomingHttpHeaders): boolean {
  const { origin } = headers
  if (origin && TRUSTED.has(origin)) return true

  const site = headers['sec-fetch-site']
  if (site) return site === 'same-origin' || site === 'none'

  return origin === SELF // 兩個標頭都沒有時，origin 是 undefined，也會拒絕
}
```

`same-site` 不放行，正好補上 SameSite Cookie 擋不住的情況，也就是從被接管的子網域發出的請求，第 4 點的拒絕只適用於用 Cookie 登入的端點，瀏覽器送出會改變狀態的請求時至少會帶其中一個標頭，兩個都沒有的多半是手機 App、排程或 webhook，它們應該用 `Authorization` 標頭或簽章驗證，走另一組不經過這個檢查的端點，.NET 11 內建的檢查對這種請求是放行，自己搬用規則時要知道兩者不同

## 前後端的實際做法

不論 token 是自己簽的還是框架發的，在單頁應用中都由伺服器寫進頁面的 `<meta>`、可讀取的 Cookie，或由一個端點回傳，前端再放進自訂標頭送出，由 fetch 包裝統一附上，這種做法的好處是 JSON API 的非簡單請求會觸發 CORS 的預檢（見[跨來源請求與 CORS](/posts/fetch-cors/)），跨站的頁面無法自由地設定這個標頭，多了一層屏障

不過不應該只靠 CORS 預檢來防 CSRF，表單式的 POST 是簡單請求，不會觸發預檢，所以仍然需要 token 或 SameSite 的保護

## 三層防禦的組合

實務上建議同時使用：

1. **SameSite=Lax 或 Strict** 作為瀏覽器層的第一道防線
2. **CSRF token** 作為伺服器層的驗證，特別是會改變狀態的操作（轉帳、修改密碼、刪除資料）
3. **檢查請求來源**：先看 `Sec-Fetch-Site`，沒有時退回 `Origin`，不符時直接拒絕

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
- 自己的專案憑證是瀏覽器自動帶的，還是程式加上去的，需不需要防 CSRF
- 拿掉請求裡的 token，每個會改變狀態的端點真的都回 400 嗎
