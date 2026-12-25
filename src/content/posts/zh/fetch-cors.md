---
title: 跨來源請求與 CORS：為什麼 fetch 被擋、預檢請求在做什麼、怎麼設定才正確
description: "前端明明呼叫了 API，瀏覽器卻顯示 Failed to fetch？同源政策到底擋了什麼？簡單請求與預檢請求（preflight）的差別是什麼？帶 Cookie 時 Access-Control-Allow-Origin 為什麼不能寫星號？這篇用一個真的在兩個 port 之間跑的例子，說明 CORS 的實際行為"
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

## 常見的正確設定

伺服器端的設定通常要依來源白名單處理，而不是把 `*` 寫死，以下用 Express 示範，核心是檢查請求的 `Origin` 是否在允許清單中：

```ts
import express from 'express'

const app = express()
const allowedOrigins = new Set(['https://blog.example.com', 'https://admin.example.com'])

app.use((req, res, next) => {
  res.vary('Origin') // 不論是否放行都要加
  const origin = req.headers.origin
  if (origin && allowedOrigins.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin)
    res.set('Access-Control-Allow-Credentials', 'true')
    res.set('Access-Control-Allow-Methods', 'GET, POST')
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204) // 預檢到這裡結束，不進入路由
    return
  }
  next()
})
```

來源在清單內時，回應會帶上這些標頭：

```http
Access-Control-Allow-Origin: https://blog.example.com
Access-Control-Allow-Methods: GET, POST
Access-Control-Allow-Headers: Content-Type, Authorization
Access-Control-Allow-Credentials: true
Vary: Origin
```

**不要省略比對、把請求的 `Origin` 原樣回傳**，搭配 `Allow-Credentials: true` 等於對所有網站開放，任何頁面都能帶著使用者的 Cookie 讀取回應

`Vary: Origin` 很重要：當伺服器會因為來源不同而回應不同的 `Access-Control-Allow-Origin`，快取層（例如 CDN）必須知道要依來源分開快取，否則 A 網站的快取回應可能被 B 網站拿到

## 開發時的替代方案

本地開發時，前端與後端常常是不同的 port，與其在後端到處設定 CORS，可以讓開發伺服器做代理，讓瀏覽器以為請求是同源的：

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

代理只影響開發環境，正式環境仍然需要正確的 CORS 設定，或讓前後端共用同一個來源，這也是為什麼「開發時能跑，部署後壞掉」是 CORS 的典型症狀

## 常見陷阱

- **用 curl 測試通過，瀏覽器卻失敗**：CORS 是瀏覽器的規則，curl 不會檢查，測試時一定要從瀏覽器發出請求
- **把 CORS 當成安全機制**：CORS 只是放寬同源政策，不是認證，任何能發出請求的人都可以用 curl 直接呼叫 API，權限檢查要在伺服器端完成
- **在錯誤的地方除錯**：CORS 錯誤的修正幾乎都在伺服器的回應標頭，改前端的 fetch 寫法通常沒有幫助
- **對預檢請求忘了處理 OPTIONS**：有些框架會對所有路由回應 405，導致預檢失敗，錯誤訊息會指向 CORS，實際問題卻是 OPTIONS 沒有被處理

## 自我檢查

- 能說明同源政策限制的是讀取回應，還是發出請求嗎
- 能分辨簡單請求與預檢請求，並說明為什麼 `application/json` 的 POST 會觸發預檢嗎
- 能解釋為什麼帶 Cookie 時 `Access-Control-Allow-Origin` 不能是 `*` 嗎
- 能說明 `Vary: Origin` 為什麼對快取重要嗎
