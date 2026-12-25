---
title: 跨來源請求與 CORS：為什麼 fetch 被擋、預檢請求在做什麼、怎麼設定才正確
description: "前端明明呼叫了 API，瀏覽器卻顯示 Failed to fetch？同源政策到底擋了什麼？簡單請求與預檢請求（preflight）的差別是什麼？帶 Cookie 時 Access-Control-Allow-Origin 為什麼不能寫星號？ASP.NET Core 的 UseCors 要放在哪裡？正式環境能不能不用 CORS？這篇用一個真的在兩個 port 之間跑的例子，說明 CORS 的實際行為"
pubDate: 2026-12-21
tags: [browser, http, security]
series: frontend-browser
seriesOrder: 4
---

第一次接觸 CORS 的人，常見的反應是「後端明明回應了資料，為什麼前端拿不到」，原因是 CORS 不是伺服器擋住你，而是瀏覽器在收到回應之後，決定不讓頁面的 JavaScript 讀取它，理解這一點，就知道錯誤要在標頭裡解決，而不是改程式的其他部分

這一篇的範例是真的跑過的：頁面在 `localhost:4602`，API 在 `localhost:4601`，兩者的 port 不同，所以是不同的來源（origin），瀏覽器會套用 CORS 規則，下面的結果是用瀏覽器實際開啟頁面後記錄的

## 同源政策：為什麼要擋

來源由協定、主機與連接埠（port）三者組成，三者只要有一個不同，就是不同來源，同源政策（Same-Origin Policy）規定：一個來源的頁面，預設不能讀取另一個來源的回應內容

這個限制是為了保護使用者：你打開銀行網站，然後在另一個分頁打開一個惡意網站，惡意網站的 JavaScript 不應該能帶著你的 Cookie 去讀取銀行的資料

注意同源政策限制的是**讀取回應**，而不是**發出請求**，跨來源的表單送出與圖片載入一直都是允許的，CORS 就是在這個基礎上，讓伺服器可以明確地放寬限制

## 一個真實的失敗案例

頁面 `http://localhost:4602` 呼叫 `http://localhost:4601/plain`，而 API 沒有設定任何 CORS 標頭，瀏覽器的結果是：

```text
no-cors-header: error: Failed to fetch
```

請求其實已經送到伺服器，伺服器也回應了 `plain`，但瀏覽器發現回應沒有告訴它「這個來源可以讀取」，於是拒絕把內容交給 JavaScript，Chrome 的 Network 面板會在 Status 欄顯示 `CORS error`，主控台則會說明是缺少哪個標頭

## 簡單請求與預檢請求

瀏覽器把跨來源請求分成兩類：

- **簡單請求**：方法是 `GET`、`HEAD` 或 `POST`，而且只使用少數的標頭與內容類型（例如 `text/plain`、表單格式），瀏覽器直接發出請求，再檢查回應的 `Access-Control-Allow-Origin`
- **非簡單請求**：例如使用 `Content-Type: application/json` 的 `POST`，或是帶有自訂標頭的請求，瀏覽器會先發一個 `OPTIONS` 的**預檢請求**（preflight），詢問伺服器是否允許，只有預檢通過才會送出真正的請求

下面的測試就是非簡單請求，瀏覽器會先發預檢，伺服器需要回應允許的來源、方法與標頭：

```http
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: http://localhost:4602
Access-Control-Allow-Methods: POST
Access-Control-Allow-Headers: Content-Type
```

真正的回應也必須帶上 `Access-Control-Allow-Origin`，結果是 `json-post-with-cors` 成功回傳 `saved`

預檢請求會增加一次往返的延遲，如果 API 的非簡單請求很頻繁，可以設定 `Access-Control-Max-Age` 讓瀏覽器快取預檢結果

## 帶 Cookie 時的規則

跨來源請求預設不會帶上 Cookie，要帶，前端要設定 `credentials: 'include'`，而伺服器必須同時滿足兩個條件：`Access-Control-Allow-Credentials: true`，以及 `Access-Control-Allow-Origin` 必須是**明確的來源**，不能是 `*`：

```ts
const res = await fetch('http://localhost:4601/cred', {
  credentials: 'include',
})
```

同一個請求，伺服器若回應 `Access-Control-Allow-Origin: *` 加上 `Allow-Credentials: true`，瀏覽器會拒絕，這次的測試結果是 `credentials-star` 失敗，而 `credentials-origin` 成功回傳 `origin`，這是 CORS 最容易搞混的規則之一：`*` 在不帶憑證時很方便，但一旦涉及 Cookie，就必須寫明確的來源

這兩個條件只管 CORS，Cookie 會不會送出還要看請求是同站還是跨站：同來源要求協定、主機、連接埠都相同，同站只要求可註冊網域與協定相同，所以 `localhost` 的兩個 port 是不同來源、但屬於同站，本機測試看不出跨站的限制，正式環境的差別如下：

- **同站**（例如 `https://app.example.com` 呼叫 `https://api.example.com`）：`SameSite=Lax` 的 Cookie 照樣會送出，滿足上面的 CORS 條件就夠了
- **跨站**（前後端的可註冊網域不同）：Cookie 必須設成 `SameSite=None; Secure` 才會送出，而且瀏覽器仍可能封鎖第三方 Cookie，Safari 預設就會全部封鎖，所以不要把登入狀態建立在跨站 Cookie 上，細節見 [CSRF 與 SameSite](/posts/csrf-samesite-cookie/)

## 在 ASP.NET Core 設定 CORS

伺服器端要依來源白名單處理，而不是把 `*` 寫死，ASP.NET Core 內建這個功能，註冊政策，再把中介層放對位置：

```csharp
var builder = WebApplication.CreateBuilder(args);

builder.Services.AddCors(options => options.AddPolicy("Frontend", policy => policy
    .WithOrigins("https://blog.example.com", "https://admin.example.com") // 結尾不能有斜線
    .WithMethods("GET", "POST")
    .WithHeaders("Content-Type", "Authorization")
    .AllowCredentials()));
builder.Services.AddProblemDetails();
// AddAuthentication、AddAuthorization 沿用專案原本的設定

var app = builder.Build();

app.UseExceptionHandler();
app.UseCors("Frontend"); // 一定要在驗證與授權之前
app.UseAuthentication();
app.UseAuthorization();

app.MapPost("/api/todos", (Dictionary<string, string> todo) => Results.Ok(todo))
    .RequireAuthorization();
app.Run();
```

預檢由 `UseCors` 直接回應，不必自己寫 `OPTIONS` 端點，來源在清單內時，用 `curl` 送出預檢會看到：

```http
HTTP/1.1 204 No Content
Access-Control-Allow-Credentials: true
Access-Control-Allow-Headers: Content-Type,Authorization
Access-Control-Allow-Methods: GET,POST
Access-Control-Allow-Origin: https://blog.example.com
Vary: Origin
```

來源不在清單內時，狀態碼一樣是 204，只是沒有任何 `Access-Control-*` 標頭，所以要看標頭，不能只看狀態碼

最容易出錯的是順序，下面在 .NET 10 用瀏覽器實測，未登入時從另一個來源送出 `POST /api/todos`：

| 寫法 | 前端得到什麼 |
| --- | --- |
| `UseCors` 在驗證與授權之前 | `401`，程式可以導去登入頁 |
| `UseCors` 在 `UseAuthorization` 之後 | `Failed to fetch` |
| 只寫 `UseCors`，省略 `UseAuthentication` 與 `UseAuthorization` | `Failed to fetch` |

後兩種的伺服器其實都回了 401，只是授權先結束了請求，`UseCors` 沒有機會加標頭，瀏覽器就把它報成 CORS 錯誤，第三種特別隱蔽：有註冊驗證與授權服務、程式卻沒有呼叫這兩個中介層時，`WebApplication` 會自動補上，[補的位置在你寫的中介層之前](https://learn.microsoft.com/aspnet/core/fundamentals/middleware/)，所以用了 `UseCors`，就要把另外兩個也明確寫在它後面

還有兩種情況會讓預檢本身失敗：

- **全站預設要登入**：用 `FallbackPolicy` 要求所有請求都要登入、`UseCors` 又放在後面時，預檢會直接得到 401，因為瀏覽器送預檢時不會帶 Cookie 或 `Authorization`
- **HTTP 轉 HTTPS**：前端呼叫 `http://` 的網址，被 `UseHttpsRedirection` 轉址，瀏覽器不允許預檢被轉址，前端的 API 位址要直接寫 `https://`

用 Express 這類沒有內建 CORS 的框架時，中介層要做同樣的事：比對白名單、只回傳比對到的來源、加上 `Vary: Origin`，並讓 `OPTIONS` 在進入驗證與路由之前就以 204 結束

**不要省略比對、把請求的 `Origin` 原樣回傳**，搭配 `Allow-Credentials: true` 等於對所有網站開放，任何頁面都能帶著使用者的 Cookie 讀取回應，在 ASP.NET Core 裡寫成 `SetIsOriginAllowed(_ => true)` 就是這個效果，而 `AllowAnyOrigin()` 加 `AllowCredentials()` 會直接拋出例外

`Vary: Origin` 很重要：當伺服器會因為來源不同而回應不同的 `Access-Control-Allow-Origin`，快取層（例如 CDN）必須知道要依來源分開快取，否則 A 網站的快取回應可能被 B 網站拿到，要注意 ASP.NET Core 只在白名單有兩個以上的來源、而且這次的來源在清單內時才會加，沒帶 `Origin` 或來源不符的回應沒有這個標頭，如果回應會進 CDN 的共用快取，要自己為所有回應補上

## 讓前後端同源，就不需要 CORS

CORS 不是必經之路，只要瀏覽器看到的頁面與 API 是同一個來源，就沒有預檢，也沒有跨站 Cookie 的問題

開發時，前端與後端常常是不同的 port，讓 Vite 的開發伺服器代理 API：

```ts
// vite.config.ts
import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    proxy: {
      '/api': 'http://localhost:4601',
    },
  },
})
```

這個代理只在開發環境有效，部署後就不存在，「開發時能跑，部署後壞掉」常常是這樣來的，正式環境要由反向代理做同一件事，例如 Nginx 同時提供靜態檔與 API：

```nginx
server {
  listen 80;
  root /usr/share/nginx/html;

  location / {
    try_files $uri /index.html;
  }

  location /api/ {
    proxy_pass http://127.0.0.1:5000;
  }
}
```

前端改用相對路徑 `fetch('/api/todos')`，實測後端完全沒有設定 CORS，JSON 的 `POST` 也能成功，後端只收到這一個請求，沒有預檢，連 `SameSite=Strict` 的 Cookie 都有帶上

用 Nuxt 時還有第三個選擇：瀏覽器只呼叫 Nuxt 自己的 [server route](/posts/nuxt3-data-fetching/)，再由它在伺服器端呼叫後端，這種專門服務前端的中間層稱為 BFF（Backend for Frontend），三種做法的差別：

| 做法 | Cookie | 預檢 | 代價 |
| --- | --- | --- | --- |
| 直接開 CORS | 同站可用，跨站會被 Safari 等瀏覽器擋下 | JSON 請求會多一次往返，可快取 | 每個環境都要維護來源白名單 |
| 反向代理同網域 | 同源，直接可用 | 沒有 | 要管理代理的路徑規則 |
| Nuxt server route | 同源，但要自己轉交給後端 | 沒有 | 多一層服務要部署與監控，每支 API 多一跳 |

**自己的前端配自己的後端，優先用反向代理**，改動最少，問題也最少，需要把多支 API 合併成一次回應、或要把後端的金鑰留在伺服器時，才值得用 server route，API 本來就要給其他網域使用，或前後端無法放在同一個網域底下，才需要直接開 CORS

選 server route 時要記得，伺服器端的 `$fetch` 不會自動帶上瀏覽器送來的 Cookie，要自己從請求讀出來再轉交，否則後端看到的永遠是未登入

## 常見陷阱

- **用 curl 測試通過，瀏覽器卻失敗**：CORS 是瀏覽器的規則，curl 不會檢查，最後一定要從瀏覽器確認，curl 適合用來看標頭：`curl -i -H 'Origin: https://blog.example.com' https://api.example.com/api/todos`，要記得帶 `Origin`，否則伺服器不會回 CORS 標頭
- **代理與應用都加了 CORS 標頭**：Nginx 或閘道加一次，後端又加一次，回應就有兩個 `Access-Control-Allow-Origin`，即使兩個值相同，Chrome 也會以 `contains multiple values` 拒絕，而兩層的設定單獨看都正確，只讓其中一層負責，再用上面的 curl 檢查經過代理之後的最終標頭
- **只有成功的回應有標頭**：4xx、5xx 也要有 CORS 標頭，前端才讀得到狀態碼與錯誤內容，否則真正的錯誤會被蓋成 `Failed to fetch`，Nginx 的 `add_header` 預設不會加在錯誤回應上，要寫 `always`，ASP.NET Core 若沒有 `UseExceptionHandler`，正式環境未處理的例外也會變成沒有標頭的 500，後端沒啟動時，代理自己產生的 502 同樣沒有標頭，看到 CORS 錯誤時先查伺服器的狀態碼
- **把 CORS 當成安全機制**：CORS 只是放寬同源政策，不是認證，任何能發出請求的人都可以用 curl 直接呼叫 API，權限檢查要在伺服器端完成
- **在錯誤的地方除錯**：CORS 錯誤的修正幾乎都在伺服器的回應標頭，改前端的 `fetch` 寫法通常沒有幫助，加上 `mode: 'no-cors'` 也不行，錯誤會消失，但回應內容一樣讀不到
- **對預檢請求忘了處理 OPTIONS**：有些框架會對所有路由回應 405，導致預檢失敗，錯誤訊息會指向 CORS，實際問題卻是 OPTIONS 沒有被處理

## 自我檢查

- 能說明同源政策限制的是讀取回應，還是發出請求嗎
- 能分辨簡單請求與預檢請求，並說明為什麼 `application/json` 的 POST 會觸發預檢嗎
- 能解釋為什麼帶 Cookie 時 `Access-Control-Allow-Origin` 不能是 `*` 嗎
- 能說明 `Vary: Origin` 為什麼對快取重要嗎
- 能說出 `UseCors` 為什麼要放在驗證與授權之前嗎
- 能判斷一個專案該直接開 CORS、用反向代理，還是用 server route 嗎
