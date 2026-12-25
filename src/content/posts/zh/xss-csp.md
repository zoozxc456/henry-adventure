---
title: XSS 與內容安全政策 CSP：輸出編碼、富文本清理與 nonce 的實際做法
description: "使用者輸入的文字為什麼不能直接用 innerHTML 寫進頁面？富文本要怎麼安全地顯示？CSP 的 script-src 與 nonce 能擋住哪些攻擊，又擋不住哪些？這篇用可以測試的程式碼與在瀏覽器實測的 CSP 設定，說明 XSS 的防禦分層"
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
Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-RANDOM'; object-src 'none'; base-uri 'none'
```

`'self'` 只允許同來源（協定、主機、連接埠都相同）的腳本檔案，子網域不算在內，`'nonce-RANDOM'` 允許帶有相同 nonce 屬性的內聯腳本，nonce 必須每次回應都隨機產生，攻擊者無法預測，所以注入的腳本沒有正確的 nonce，瀏覽器會拒絕執行

`object-src 'none'` 停用 `<object>` 與 `<embed>`，`base-uri 'none'` 禁止用 `<base>` 改寫相對路徑，後者不會沿用 `default-src`，一定要另外寫，漏掉時攻擊者只要注入一個 `<base>`，帶有正確 nonce 的相對路徑腳本就會改從他的網站載入

在本機用 Node.js 搭配上面的 `Content-Security-Policy` 標頭做了實測，頁面包含三種腳本：

- 沒有 nonce 的內聯 `<script>`：**沒有執行**
- 帶有正確 nonce 的內聯 `<script>`：**執行了**
- 內聯的 `onclick` 事件屬性：**沒有執行**

這三個結果說明了 CSP 的重點：內聯的事件屬性（`onclick`）也會被擋，加上 nonce 也沒有用，因為 nonce 只對 `<script>` 與 `<style>` 有效，它們應該改寫成 `addEventListener` 寫在腳本裡

## CSP 的限制

- **CSP 不取代輸出編碼**：CSP 擋的是腳本執行，但攻擊者仍然可以竄改頁面的文字內容，釣魚或誤導使用者
- **`'unsafe-inline'` 會讓 CSP 失效**：為了方便而加上它，等於放棄了最重要的保護，應該改用 nonce 或 hash
- **nonce 要每次回應都重新產生**：如果固定不變，攻擊者只要看過一次就能重複使用，靜態頁面無法每次回應產生 nonce，要改用 hash
- **第三方腳本要特別處理**：允許的網域越多，攻擊面越大，應該只允許實際需要的來源

## 常見陷阱

- **以為 React 或 Vue 就不會有 XSS**：只要使用 `v-html`、`dangerouslySetInnerHTML`，或把使用者的 URL 放進 `href` 且沒有檢查協定（例如 `javascript:`，React 19 起會擋下，Vue 不會），就有風險
- **在 `innerHTML` 之前用字串替換過濾**：`<scr<script>ipt>` 這類寫法會繞過簡單的替換，應該用解析器做清理
- **CSP 只在開發環境設定**：正式環境沒有設定時，防禦就不存在，應該把 CSP 納入部署流程的檢查，既有網站先用 `Content-Security-Policy-Report-Only` 觀察違規紀錄，確認沒有誤擋再正式啟用

## 自我檢查

- 能說明為什麼純文字應該用 `textContent` 而不是 `innerHTML` 嗎
- 能解釋 DOMPurify 的白名單做法，以及為什麼不應該自己寫正規表示式清理嗎
- 能寫出含有 nonce 的 CSP 標頭，並說明 nonce 為什麼不能固定嗎
- 能說明 CSP 擋不住哪些攻擊嗎
