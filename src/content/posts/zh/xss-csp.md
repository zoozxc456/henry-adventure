---
title: XSS 與內容安全政策 CSP：輸出編碼、富文本清理與 nonce 的實際做法
description: "使用者輸入的文字為什麼不能直接用 innerHTML 寫進頁面？富文本要怎麼安全地顯示？CSP 的 script-src 與 nonce 能擋住哪些攻擊？純靜態的 Vite、Nuxt SSR 與 ASP.NET Core 各要怎麼加，才不會整頁白掉？這篇用可以測試的程式碼與在瀏覽器實測的設定，說明 XSS 的防禦分層"
pubDate: 2026-12-21
tags: [security, xss, csp]
series: frontend-security-a11y
seriesOrder: 1
---

XSS（跨網站腳本攻擊）的原理很簡單：攻擊者把惡意的腳本塞進頁面，讓它在其他使用者的瀏覽器裡執行，它常見的來源是使用者輸入（留言、個人簡介）被原封不動地寫進 HTML，然後瀏覽器把它當成程式碼執行

防禦要分層處理：第一層是正確的輸出方式，讓資料永遠只會被當成文字；第二層是富文本的清理，允許安全的標籤、拿掉危險的屬性；第三層是 CSP，即使前兩層有漏洞，瀏覽器也拒絕執行未授權的腳本，這一篇依序說明三層

範例的 `xss.ts` 可以用 Vitest 的 jsdom 環境執行，CSP 的部分已在瀏覽器實測

## 第一層：輸出時用 textContent

攻擊的核心是把資料當成 HTML 解析，所以最根本的防禦是：**純文字就用 `textContent`，不要用 `innerHTML`**：

```ts
export function renderComment(el: HTMLElement, comment: string) {
  el.textContent = comment
}
```

下面的測試用一段經典的攻擊字串，確認 `textContent` 把它當成純文字顯示，頁面上不會出現任何 `img` 元素：

```ts
const payload = '<img src=x onerror="window.__xss=1"><b>hi</b>'

it('textContent 不會解析 HTML，惡意內容只會是文字', () => {
  document.body.innerHTML = '<p id="out"></p>'
  const el = document.querySelector<HTMLElement>('#out')!
  renderComment(el, payload)
  expect(el.querySelector('img')).toBeNull()
  expect(el.textContent).toBe(payload)
})
```

`onerror` 是在圖片載入失敗時執行的屬性，只要 HTML 被解析，攻擊就會發生，`textContent` 把整段當成文字節點，完全不經過 HTML 解析器

同樣的道理也適用於 React 的 `{ }` 與 Vue 的 `{{ }}` 插值，它們預設都會做轉義，危險的寫法是 Vue 的 `v-html`、React 的 `dangerouslySetInnerHTML`，它們的名字就是在提醒你要小心

伺服器端樣板則要看資料放在哪裡：HTML 內文與屬性交給樣板引擎的自動轉義，放進 URL 或內嵌在 `<script>` 裡的 JSON 需要各自的編碼方式

## 第二層：富文本要先清理

有些場景必須允許 HTML，例如部落格的文章內容或後台的富文本編輯器，這時候不能直接用 `innerHTML`，要先經過清理函式移除危險的部分，DOMPurify 是最常用的實作：

```ts
import DOMPurify from 'dompurify'

export function renderRich(el: HTMLElement, html: string) {
  el.innerHTML = DOMPurify.sanitize(html)
}
```

測試中，`DOMPurify` 移除了 `onerror` 屬性，但保留了 `<b>` 標籤，清理後的內容仍然可以正常顯示格式：

```ts
it('DOMPurify 會移除 onerror 但保留安全的標籤', () => {
  document.body.innerHTML = '<div id="rich"></div>'
  const el = document.querySelector<HTMLElement>('#rich')!
  renderRich(el, payload)
  expect(el.querySelector('img')?.getAttribute('onerror')).toBeNull()
  expect(el.querySelector('b')?.textContent).toBe('hi')
})
```

清理的原則是白名單：只允許已知安全的標籤與屬性，其餘一律移除，自己寫的正規表示式清理很難做對，應該交給成熟的函式庫，另外，清理要在寫入 DOM 之前完成，而且清理的設定要跟著需求走，例如不應該允許 `<iframe>` 的地方就不要放行

## 第三層：CSP 限制腳本來源

內容安全政策（Content Security Policy）是一個 HTTP 回應標頭，告訴瀏覽器哪些來源的腳本可以執行，它的目標是即使前兩層有漏洞，攻擊者注入的腳本也無法執行：

```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-RANDOM'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'
```

`'self'` 只允許同來源（協定、主機、連接埠都相同）的腳本檔案，子網域不算在內，`'nonce-RANDOM'` 允許帶有相同 nonce 屬性的內聯腳本，nonce 必須每次回應都隨機產生，攻擊者無法預測，所以注入的腳本沒有正確的 nonce，瀏覽器會拒絕執行

`object-src 'none'` 停用 `<object>` 與 `<embed>`，`base-uri 'none'` 禁止用 `<base>` 改寫相對路徑，後者不會沿用 `default-src`，一定要另外寫，漏掉時攻擊者只要注入一個 `<base>`，帶有正確 nonce 的相對路徑腳本就會改從他的網站載入

`frame-ancestors 'none'` 管的是另一件事：禁止別的網站用 `<iframe>` 嵌入這個頁面，少了它，攻擊者可以把你的後台透明地疊在自己的頁面上，誘導已登入的管理員點到「刪除」，這叫點擊劫持，它同樣不沿用 `default-src`，實測只設 `default-src 'none'` 的頁面仍然能被別的網站嵌入，加上 `frame-ancestors 'none'` 才被瀏覽器擋下，只需要自己網站內嵌時用 `'self'`，要給特定夥伴嵌入就列出對方的網域

在本機用 Node.js 搭配上面的 `Content-Security-Policy` 標頭做了實測，頁面包含三種腳本：

- 沒有 nonce 的內聯 `<script>`：**沒有執行**
- 帶有正確 nonce 的內聯 `<script>`：**執行了**
- 內聯的 `onclick` 事件屬性：**沒有執行**

這三個結果說明了 CSP 的重點：內聯的事件屬性（`onclick`）也會被擋，加上 nonce 也沒有用，因為 nonce 只對 `<script>` 與 `<style>` 有效，它們應該改寫成 `addEventListener` 寫在腳本裡

## 不同架構怎麼加 CSP

照抄上面的標頭上線，常見的結果是整頁白掉或按鈕全部沒反應，因為框架自己也會產生內聯腳本，先看頁面由誰產生：

| 架構 | 內聯腳本怎麼放行 | 設定位置 |
| --- | --- | --- |
| 純靜態（Vite 建置） | 通常不需要，`'self'` 就夠，自己加的內聯腳本用 hash | Nginx 或 CDN 的回應標頭 |
| Nuxt SSR | 每次回應的 nonce | Nitro 外掛，或 `nuxt-security` 模組 |
| ASP.NET Core | 每次回應的 nonce | 中介層產生，樣板輸出 |

判斷方式是頁面能不能每次回應都不一樣，能就用 nonce，預先產生好的檔案不行，只能用 hash 或同源的外部腳本

### 純靜態的 Vite 專案

Vite 建置出來的 HTML 只有外部腳本，沒有內聯內容，不需要 nonce，實測下面這行標頭能讓預設的建置結果正常執行：

```http
Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'
```

- **自己在 `index.html` 加的內聯腳本**（例如避免深色模式閃爍的那段）要改成外部檔案，或把瀏覽器錯誤訊息裡提示的 `'sha256-…'` 加進 `script-src`，內容改一個字就要重算
- **小圖片會被轉成 `data:` 網址**：要在 `img-src` 加上 `data:`，但不要加在 `script-src`
- **API 在別的網域**：`connect-src` 沒寫時沿用 `default-src`，要另外列出 API 的來源
- **優先用標頭**：`<meta http-equiv>` 也能設 CSP，但 `frame-ancestors` 與回報功能在 `<meta>` 裡無效

### Nuxt SSR

Nuxt 會在 HTML 裡放一段內聯腳本，內容是啟動用的設定，實測只設 `script-src 'self'` 時，畫面因為伺服器渲染而正常顯示，那段腳本被擋下，hydration 沒有完成，按鈕按了沒有反應，這種錯誤用眼睛看首頁是看不出來的

用 Nitro 的 `render:html` 掛鉤，替框架輸出的腳本加上 nonce，存成 `server/plugins/csp.ts`：

```ts
import { randomBytes } from 'node:crypto'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:html', (html, { event }) => {
    const nonce = randomBytes(16).toString('base64')
    const sign = (chunk: string) => chunk.replace(/<script/g, `<script nonce="${nonce}"`)
    html.head = html.head.map(sign)
    html.bodyAppend = html.bodyAppend.map(sign)
    setResponseHeader(event, 'Content-Security-Policy',
      `script-src 'nonce-${nonce}' 'strict-dynamic'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`)
  })
})
```

只處理 `head` 與 `bodyAppend`，不要處理 `html.body`，那裡是元件渲染的內容，可能包含 `v-html` 輸出的使用者資料，一起加 nonce 等於替攻擊者的腳本簽名，`head` 也一樣，不要用 `useHead` 放進使用者輸入的 HTML

在 Nuxt 4.4 實測，加上之後 hydration 恢復正常，專案還需要其他安全標頭或預先產生的頁面時，直接用 [nuxt-security](https://nuxt-security.vercel.app/headers/csp) 模組，它在 SSR 用 nonce、在預先產生的頁面改用 hash

帶 nonce 的 HTML 不能放進共用快取，用 `routeRules` 的 `swr` 或讓 [CDN 快取 HTML](/posts/frontend-caching-cdn/)，所有人會拿到同一個 nonce，保護就失效了，需要快取的頁面改走 hash

### ASP.NET Core

在中介層產生 nonce，寫進標頭，也放進 `HttpContext.Items` 讓樣板取用：

```csharp
using System.Security.Cryptography;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddRazorPages();
var app = builder.Build();

app.Use(async (context, next) =>
{
    var nonce = Convert.ToBase64String(RandomNumberGenerator.GetBytes(16));
    context.Items["csp-nonce"] = nonce;
    context.Response.Headers.ContentSecurityPolicy =
        $"script-src 'nonce-{nonce}' 'strict-dynamic'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
    await next();
});

app.MapRazorPages();
app.Run();
```

Razor Pages 的 `.cshtml` 用 `HttpContext`，MVC 的 View 則是 `Context`：

```html
<script nonce="@HttpContext.Items["csp-nonce"]">
  console.log('會執行')
</script>
<script>
  console.log('沒有 nonce，會被擋下')
</script>
```

實測兩段腳本只有第一段執行，中介層要放在會輸出 HTML 的中介層之前，如果 ASP.NET Core 只提供 API、頁面由 Nginx 或 Nuxt 送出，CSP 要設在送出 HTML 的那一端，加在 JSON 回應上保護不到頁面

## 第三方腳本：代碼管理工具與固定版本的檔案

行銷要裝 Google Tag Manager 這類代碼管理工具時，用網域白名單會沒完沒了，放行它的網域之後，它再載入的廣告、分析腳本來自別的網域，一個個加，最後幾乎什麼都放行，在瀏覽器測了幾種設定：

| `script-src` | 代碼管理工具 | 它再載入的腳本 |
| --- | --- | --- |
| 只列代碼管理工具的網域 | 執行 | 被擋 |
| nonce 加 `'strict-dynamic'`，標籤帶 nonce | 執行 | 執行 |
| 加了 `'strict-dynamic'`，標籤沒有 nonce，只列網域 | 被擋 | 沒有載入 |

`'strict-dynamic'` 的意思是信任會傳遞：帶有正確 nonce 的腳本，用 `createElement('script')` 再插入的腳本也允許執行，同時忽略 `'self'` 與網域白名單，所以頁面上每個 `<script>` 標籤都要帶 nonce，用 `document.write` 寫出來的腳本則仍然會被擋

代價是你信任了那個代碼管理工具，能在它的後台新增標籤的人，等於能在你的網站執行任意腳本，技術上擋不住，要靠流程管：限制誰能發布、變更要有人審、登入與付款頁不要載入它

如果是**版本固定的外部檔**，例如從 CDN 載入某個函式庫的特定版本，加上 `integrity`，檔案被竄改時瀏覽器會拒絕執行：

```html
<script nonce="RANDOM" src="https://cdn.example.com/lib@1.2.3/lib.min.js"
  integrity="sha384-…" crossorigin="anonymous"></script>
```

實測 hash 不符的檔案沒有執行，內容會隨時更新的腳本（代碼管理工具、客服視窗）不能用 `integrity`，對方一更新就會壞掉，能自己打包的函式庫就直接打包，不要從外部載入

### 先觀察，再擋

既有網站不知道會擋到什麼，先用 `Content-Security-Policy-Report-Only` 上線，它不擋任何東西，只把違規送到指定的端點：

```http
Content-Security-Policy-Report-Only: script-src 'nonce-RANDOM' 'strict-dynamic'; report-uri /csp-report
```

端點收到的 JSON 裡，`blocked-uri` 是被擋的來源，`violated-directive` 是違反的規則，收集一到兩週，涵蓋月結、活動頁這類不常走的流程，把自己的腳本都補上 nonce 之後再換成正式的標頭，報告裡會混入使用者瀏覽器擴充功能造成的違規，來源是 `chrome-extension` 之類的可以忽略

## CSP 的限制

- **CSP 不取代輸出編碼**：CSP 擋的是腳本執行，但攻擊者仍然可以竄改頁面的文字內容，釣魚或誤導使用者
- **`'unsafe-inline'` 會讓 CSP 失效**：為了方便而加上它，等於放棄了最重要的保護，應該改用 nonce 或 hash
- **nonce 要每次回應都重新產生**：如果固定不變，攻擊者只要看過一次就能重複使用
- **被信任的腳本出問題就擋不住**：帶 nonce 的腳本如果拿使用者輸入組出網址，再插入新的 `<script>`，`'strict-dynamic'` 會照樣放行

## 常見陷阱

- **以為 React 或 Vue 就不會有 XSS**：只要使用 `v-html`、`dangerouslySetInnerHTML`，或把使用者的 URL 放進 `href` 且沒有檢查協定（例如 `javascript:`，React 19 起會擋下，Vue 不會），就有風險
- **在 `innerHTML` 之前用字串替換過濾**：`<scr<script>ipt>` 這類寫法會繞過簡單的替換，應該用解析器做清理
- **CSP 只在開發環境設定**：正式環境沒有設定時，防禦就不存在，應該把 CSP 納入部署流程的檢查，並用[端對端測試](/posts/playwright-e2e/)點一次按鈕，只看畫面有沒有出現，發現不了 hydration 被擋

## 自我檢查

- 能說明為什麼純文字應該用 `textContent` 而不是 `innerHTML` 嗎
- 能解釋 DOMPurify 的白名單做法，以及為什麼不應該自己寫正規表示式清理嗎
- 能寫出含有 nonce 的 CSP 標頭，並說明 nonce 為什麼不能固定嗎
- 能說明 CSP 擋不住哪些攻擊嗎
- 自己的網站是純靜態、Nuxt SSR 還是伺服器樣板，該用 hash 還是 nonce
- 能說明 `'strict-dynamic'` 信任了誰、忽略了什麼嗎
- 後台頁面現在能不能被別的網站用 `<iframe>` 嵌入
