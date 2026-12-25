---
title: 前端快取與 CDN：Cache-Control、ETag 與 hash 檔名怎麼搭配才正確
description: "使用者更新網站後還看到舊版，是快取的問題還是部署的問題？Cache-Control 的 max-age、no-cache 與 immutable 各自代表什麼？hash 檔名、ETag 與 CDN 的 s-maxage 怎麼互相配合？部署後舊分頁點了沒反應又是為什麼？這篇用實測過的 Nginx 設定說明靜態資源與 API 的快取策略，以及使用者回報看到舊版時怎麼一步步查"
pubDate: 2026-12-21
tags: [performance, http, cdn]
series: frontend-quality
seriesOrder: 4
---

快取是前端效能最有效的工具，也是最容易出錯的，快取設得太短，使用者每次都要重新下載；快取設得太長，更新之後使用者仍然看到舊版本，甚至頁面壞掉，因為舊的 HTML 引用了已經不存在的腳本檔

要處理好快取，需要理解三件事：瀏覽器怎麼決定要不要重新請求、CDN 與瀏覽器的快取有什麼不同、檔名與部署流程怎麼配合，這一篇用 Nginx 設定三種資源的標頭，並已用 curl 驗證，最後整理部署時舊分頁壞掉與使用者看到舊版的處理方式

## 快取的兩個層級

快取分成兩層，各自有不同的控制方式：

- **瀏覽器快取**：由 `Cache-Control` 控制，決定瀏覽器要不要重新請求，它只影響單一使用者
- **CDN 快取**：分散在各地的節點，同時服務很多使用者，可以用 `s-maxage` 設定與瀏覽器不同的有效期限

同一個資源可以同時設定兩者，CDN 會優先看 `s-maxage`，瀏覽器看 `max-age`

## 三種資源，三種策略

靜態網站通常可以把資源分成三類，各自適合不同的快取設定：

| 資源 | 範例 | 建議的 `Cache-Control` | 理由 |
| --- | --- | --- | --- |
| 帶 hash 的靜態檔 | `app.3f9c2a1b.js` | `public, max-age=31536000, immutable` | 檔案內容改變時會變成新檔名，舊檔名永遠不變 |
| HTML 入口 | `index.html` | `no-cache` | 它指向目前版本的檔名，必須每次確認 |
| API 回應 | `/api/products` | `public, max-age=60, s-maxage=300` | 允許短暫的過期，換取較少的後端負載 |

### 在 Nginx 設定

設定的重點是**依路徑分開**，全部檔案共用一個 `Cache-Control` 一定有一邊是錯的，下面是 Vite 專案的最小設定，Nuxt 的靜態檔目錄是 `/_nuxt/`，把路徑換掉即可：

```nginx
server {
  listen 80;
  root /usr/share/nginx/html;

  # 帶 hash 的檔案：快取一年，找不到就是 404
  location /assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
  }

  # 其他路徑：找不到就交給前端路由，每次都要驗證
  location / {
    add_header Cache-Control "no-cache";
    try_files $uri /index.html;
  }
}
```

用官方的 Nginx 映像檔執行，再以 curl 檢查：

| 請求 | 狀態 | `Cache-Control` |
| --- | --- | --- |
| `/` | 200 | `no-cache` |
| `/settings`（前端路由） | 200，內容是 `index.html` | `no-cache` |
| `/assets/index-Dtd2x5Rk.js` | 200 | `public, max-age=31536000, immutable` |
| `/assets/old.12345678.js`（不存在） | 404 | 沒有 |
| `/`，帶上次的 `If-None-Match` | 304，不傳內容 | `no-cache` |

- **`add_header` 不要加 `always`**：預設只在成功與轉址的回應加上標頭，所以 404 不會被快取一年
- **`location` 裡的 `add_header` 會蓋掉外層的**：只要這一層寫了任何一個 `add_header`，外層設定的 [CSP](/posts/xss-csp/) 等標頭就全部消失，實測 `server` 層的 CSP 沒有出現在回應裡，要在每個 `location` 重寫一次，Nginx 1.29.3 起可以在外層加 `add_header_inherit merge;`

### 其他環境改哪裡

| 環境 | 設定位置 |
| --- | --- |
| ASP.NET Core 靜態檔 | `StaticFileOptions.OnPrepareResponse` 依路徑設定 |
| 物件儲存（GCS、S3） | 每個物件的 `Cache-Control` 中繼資料，上傳時分兩批指定 |
| CDN | 先確認沒有另設固定的快取時間，蓋掉源站的標頭 |

由 ASP.NET Core 直接提供 SPA 的話，寫法如下，`MapFallbackToFile` 預設不處理看起來像檔名的路徑，不存在的 `/assets/old.12345678.js` 會得到 404，不會拿到 HTML：

```csharp
var app = WebApplication.CreateBuilder(args).Build();

var files = new StaticFileOptions
{
    OnPrepareResponse = ctx => ctx.Context.Response.Headers.CacheControl =
        ctx.Context.Request.Path.StartsWithSegments("/assets")
            ? "public, max-age=31536000, immutable"
            : "no-cache",
};
app.UseDefaultFiles();
app.UseStaticFiles(files);
app.MapFallbackToFile("index.html", files); // 這裡也要傳，否則 fallback 的 HTML 沒有 no-cache
app.Run();
```

選哪一個看檔案由誰送出：前面有 Nginx 就設在 Nginx，檔案放物件儲存就設在物件上，只在一個地方設定，兩層都寫很容易改了一邊忘了另一邊

## immutable 與 hash 檔名

`immutable` 告訴瀏覽器：這個資源在有效期間內不會改變，不需要重新驗證，一般導覽不會重新驗證，重新整理時的行為則因瀏覽器而異，不應依賴它，這只有在檔名包含內容的 hash 時才安全，前端建置工具（例如 Vite）預設會產生這種檔名，所以靜態資源可以設定一年的快取

反過來說，如果 `app.js` 沒有 hash，部署新版之後它的內容改變了，使用者仍然會拿到舊的快取，這是「更新後還是舊版」的最常見原因

## no-cache 不是不快取

`no-cache` 容易被誤解成「不要快取」，實際上它的意思是「可以快取，但每次使用前都要向伺服器確認」，如果伺服器的內容沒有改變，ETag 會讓驗證只回傳 `304`，不必重新傳輸內容

HTML 入口需要 `no-cache`，因為它指向目前版本的 hash 檔名，如果 HTML 被快取一年，使用者會持續載入舊版的腳本，而舊版的腳本檔可能已經被刪除

若要完全不存放，使用 `no-store`，這適合包含個人資料的回應，例如使用者的帳戶頁面

## API 回應與 stale-while-revalidate

API 回應的快取更複雜，`max-age=60` 讓瀏覽器在 60 秒內不重新請求（CDN 的回應帶有 `Age` 標頭時，要扣掉已經過的時間）；`s-maxage=300` 讓 CDN 快取 5 分鐘，減少後端負載

如果希望過期後先回傳舊資料、同時在背景更新，可以改用 `public, max-age=60, stale-while-revalidate=60`，但不要和 `s-maxage` 並用，RFC 9111 規定共用快取不能直接回傳已過 `s-maxage` 的內容，並用時 `stale-while-revalidate` 在遵守規範的 CDN 上不會生效

這種設定適合商品列表、文章列表這類允許短暫不一致的資料，個人化的資料應該改用 `private`，讓 CDN 不快取它，否則 A 使用者的資料可能被 B 使用者看到

## 部署的順序

快取策略的最後一環是部署流程，建議的順序是：

1. 先上傳所有帶 hash 的新檔案，它們不會影響舊版
2. 最後才更新 `index.html`，讓新的入口開始指向新檔案
3. 如果需要立即讓 CDN 的 HTML 失效，才對 `index.html` 做 purge，帶 hash 的檔案不需要清除
4. 舊的 hash 檔案保留一段時間再刪，還開著舊分頁的使用者，切換路由時會請求舊的 chunk

這個順序避免了「入口指向的檔案還沒上傳」與「舊分頁要的檔案已經被刪」造成的錯誤

用容器部署時第 4 點不會自動成立，新的映像檔裡只有新版的檔案，容器一換，舊 chunk 就全部消失，要嘛把靜態檔另外放到物件儲存並保留數天，要嘛靠下面的方式處理

## 舊分頁載入 chunk 失敗

路由層級的程式碼分割會產生這種錯誤：使用者早上開了分頁，下午部署新版，他點「設定」時，瀏覽器去要早上那一版的 `settings-B-HpIYVi.js`，檔案已經不在了，畫面上看起來就是點了沒反應

### 伺服器：缺檔要回 404，不能回 index.html

SPA 為了讓前端路由可以直接開啟，會把找不到的路徑都導回 `index.html`，如果連 `/assets/` 也一起導，缺檔的請求會得到狀態 200 的 HTML，再套上一年的快取，實測把上面的設定合併成一個 `location` 就會變成這樣：

```text
HTTP/1.1 200 OK
Content-Type: text/html
Cache-Control: public, max-age=31536000, immutable
```

這份 HTML 會以 JS 檔的網址被瀏覽器與 CDN 存一年，之後就算把檔案補回去，使用者拿到的還是 HTML，監控看到的也全是 200，前面的 Nginx 設定用 `try_files $uri =404` 避開了這件事，`/api/` 也一樣不能落到 fallback，否則打錯的 API 路徑會回傳 HTML，前端只會看到 JSON 解析失敗

### 前端：重新整理一次，但不能無限重整

Vite 在動態匯入失敗時會發出 `vite:preloadError` 事件，新版的 HTML 指向新檔名，重新整理就能恢復，存成 `chunk-reload.ts`，在進入點最先匯入：

```ts
const KEY = 'chunk-reloaded-at'

window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem(KEY) ?? 0)
  if (Date.now() - last < 60_000) return // 剛重整過還是失敗，讓錯誤照常拋出

  event.preventDefault()
  sessionStorage.setItem(KEY, String(Date.now()))
  location.reload()
})
```

在瀏覽器實測兩種情況：部署新版並刪掉舊檔後點按鈕，頁面重整一次，變成新版且功能正常；檔案真的遺失時，只重整一次就停下來，之後的錯誤照常拋出，錯誤監控收得到

- **那個時間判斷不能省**：沒有它，檔案真的缺少、頁面一載入又會用到時，就會無限重整
- **重整前可能多一筆錯誤**：`preventDefault()` 之後，那次動態匯入會得到 `undefined`，主控台會先出現一筆解構失敗的錯誤，看到時不用另外追
- **有未儲存內容的頁面不要直接重整**：後台表單、編輯器改成顯示「有新版本，請儲存後重新整理」，讓使用者決定時機
- **Nuxt 已經內建**：預設的 `emitRouteChunkError: 'automatic'` 會在切換路由時重新載入新頁面，不必自己寫

## 使用者說看到舊版時怎麼查

請使用者清快取只解決他一個人的問題，先找出舊內容停在哪一層，關鍵是看 HTML 指向哪個 hash，以及它是誰回的：

1. **看正式網址的 HTML 指向哪一版**，和這次建置產出的檔名比對：

   ```bash
   curl -s https://shop.example.com/ | grep -o 'assets/index-[^"]*'
   ```

2. **看是不是 CDN 給的**：`Age` 大於 0，或命中標頭是 `HIT`，代表回應來自 CDN，標頭名稱依廠商而異，Cloudflare 是 `cf-cache-status`，CloudFront 是 `x-cache`：

   ```bash
   curl -sI https://shop.example.com/ | grep -iE '^(age|x-cache|cf-cache-status|cache-control|etag)'
   ```

3. **繞過 CDN 直接問源站**，網域不變、只換連線的 IP，憑證與 Host 標頭才會正確：

   ```bash
   curl -s --resolve shop.example.com:443:203.0.113.10 https://shop.example.com/ | grep -o 'assets/index-[^"]*'
   ```

對照結果就知道往哪裡查：

| CDN 的 hash | 源站的 hash | 問題在哪 | 處理 |
| --- | --- | --- | --- |
| 舊 | 新 | CDN 快取了 HTML | purge 該網址，再修 CDN 的快取規則 |
| 舊 | 舊 | 部署沒有完成，或只更新了部分機器 | 查部署紀錄，逐台比對 |
| 新 | 新 | 使用者的瀏覽器或舊分頁 | 看下面兩項 |

在本機用 Nginx 模擬一層不理會 `no-cache` 的 CDN，部署新版後第一步拿到舊 hash，第二步是 `Cache-Control: no-cache` 加上 `X-Cache: HIT`，第三步拿到新 hash，標頭寫著 `no-cache` 卻仍然命中，就是 CDN 的規則蓋掉了源站的設定

兩邊都是新版時，剩下兩個可能：

- **Service Worker**：網站做過 PWA 的話，舊的 Service Worker 會繼續回傳它存的版本，在開發者工具的 Application 面板確認，就算已經移除 PWA，也要部署一個會取消註冊的 Service Worker
- **ETag 沒有變**：Nginx 的 ETag 由檔案的修改時間與大小組成，不是內容的 hash，如果建置流程把檔案時間固定成同一個值（可重現建置常這麼做），新舊 `index.html` 的大小又剛好相同，瀏覽器會收到 `304` 繼續用舊的，實測可以重現，部署流程要保留實際的修改時間，做不到就把 HTML 改成 `no-store`

## 常見陷阱

- **所有檔案共用一個設定**：不是 HTML 被快取太久，就是 hash 檔每次都要驗證，至少依路徑分成兩段
- **帶 hash 的檔案設定太短**：每次都要重新下載，浪費效能
- **HTML 設定太長**：使用者被卡在舊版，甚至無法載入新功能
- **以為 `no-cache` 是不快取**：它仍會快取，只是每次都驗證
- **個人化的資料被 CDN 快取**：要用 `private` 或 `no-store`，並確認 CDN 不會忽略 `Cookie` 或 `Authorization`
- **忘了加 `Vary`**：當回應會因為 `Accept-Encoding` 或語言不同而改變時，要加上 `Vary` 標頭，否則快取可能回傳錯誤的版本

## 自我檢查

- 能說明 `max-age`、`s-maxage` 與 `no-cache` 各自的意思嗎
- 能解釋為什麼 hash 檔名讓 `immutable` 成為安全的設定嗎
- 能描述 ETag 與 `304` 的運作方式嗎
- 能說明為什麼 HTML 入口不能設定很長的快取嗎
- 自己的網站請求一個不存在的 `/assets/x.js`，回應是 404 還是 HTML
- 有人回報看到舊版時，能用三個 curl 指令判斷是 CDN、源站還是瀏覽器的問題嗎
