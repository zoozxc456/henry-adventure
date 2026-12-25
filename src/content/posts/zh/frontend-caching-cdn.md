---
title: 前端快取與 CDN：Cache-Control、ETag 與 hash 檔名怎麼搭配才正確
description: "使用者更新網站後還看到舊版，是快取的問題還是部署的問題？Cache-Control 的 max-age、no-cache 與 immutable 各自代表什麼？hash 檔名、ETag 與 CDN 的 s-maxage 怎麼互相配合？這篇用一個已在本機實測的伺服器，說明靜態資源與 API 的快取策略"
pubDate: 2026-12-21
tags: [performance, http, cdn]
series: frontend-quality
seriesOrder: 4
---

快取是前端效能最有效的工具，也是最容易出錯的，快取設得太短，使用者每次都要重新下載；快取設得太長，更新之後使用者仍然看到舊版本，甚至頁面壞掉，因為舊的 HTML 引用了已經不存在的腳本檔

要處理好快取，需要理解三件事：瀏覽器怎麼決定要不要重新請求、CDN 與瀏覽器的快取有什麼不同、檔名與部署流程怎麼配合，這一篇用一個可以執行的 Node.js 伺服器，示範三種資源的標頭設定，並已用 curl 驗證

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

下面的伺服器實作了這三種策略，並加上 ETag 做條件式請求：

```js
import http from 'node:http'
import { createHash } from 'node:crypto'

const files = {
  '/index.html': { body: '<!doctype html><script src="/assets/app.3f9c2a1b.js"></script>', type: 'text/html', cache: 'no-cache' },
  '/assets/app.3f9c2a1b.js': { body: 'console.log("app")', type: 'text/javascript', cache: 'public, max-age=31536000, immutable' },
  '/api/products': { body: JSON.stringify([{ id: 1, name: '鍵盤' }]), type: 'application/json', cache: 'public, max-age=60, s-maxage=300' },
}

http.createServer((req, res) => {
  const file = files[req.url.split('?')[0]]
  if (!file) {
    res.writeHead(404)
    return res.end('not found')
  }
  const etag = `"${createHash('md5').update(file.body).digest('hex')}"`
  const headers = { 'Content-Type': file.type, 'Cache-Control': file.cache, ETag: etag }
  // 可能一次帶多個值，經過壓縮的代理也可能加上 W/ 前綴，比對時要忽略
  const seen = (req.headers['if-none-match'] ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''))
  if (seen.includes(etag)) {
    res.writeHead(304, headers)
    return res.end()
  }
  res.writeHead(200, headers)
  res.end(file.body)
}).listen(4620, () => console.log('cache demo 4620'))
```

用 curl 實測的結果如下：

- `/assets/app.3f9c2a1b.js` 第一次請求回應 `200`，帶有 `Cache-Control: public, max-age=31536000, immutable` 與 ETag
- 帶著 `If-None-Match` 再次請求同一個檔案，回應 `304`，沒有傳回內容
- `/index.html` 的 `Cache-Control` 是 `no-cache`
- `/api/products` 的 `max-age=60` 與 `s-maxage=300` 都正確送出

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

## 常見陷阱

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
