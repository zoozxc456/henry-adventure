---
title: Playwright 端對端測試：從設定、定位器到斷言的實戰寫法
description: "端對端測試怎麼寫才不會變成不穩定的 sleep 大全？Playwright 的 webServer 設定、以角色為主的定位器、自動等待的斷言各是什麼？這篇用一個可以實際執行並通過的待辦清單例子，說明 Playwright 的基本寫法與常見陷阱"
pubDate: 2026-12-21
tags: [testing, playwright, e2e]
series: frontend-quality
seriesOrder: 3
---

端對端測試的價值在於它從使用者的角度驗證整個流程，但它也是測試中最容易變得不穩定的一層，等待時間寫得太短會失敗，寫得太長會拖慢 CI，定位元素用的 class 名稱一改版就全部壞掉

Playwright 的設計大致解決了這些問題：它內建自動等待、提供以角色為主的定位器，而且能在測試中自動啟動開發伺服器，這一篇用一個實際執行過的待辦清單說明基本寫法，兩個測試都通過

## 設定：讓 Playwright 自己啟動伺服器

`playwright.config.mjs` 決定了測試的目錄、基礎網址、瀏覽器與要先啟動的伺服器：

```js
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  use: { baseURL: 'http://localhost:4640' },
  webServer: {
    command: 'node site.mjs',
    url: 'http://localhost:4640',
    reuseExistingServer: false,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
})
```

`webServer` 讓 Playwright 在測試前啟動伺服器，並等到網址可以回應才開始跑測試，測試結束後再關閉，正式專案通常會把 `command` 換成 `pnpm dev` 或 `pnpm preview`，並在 CI 中設定 `reuseExistingServer: !process.env.CI`，讓本機開發時可以重用已經開啟的伺服器

安裝與執行的指令如下：

```bash
pnpm add -D @playwright/test
pnpm exec playwright install chromium
pnpm exec playwright test
```

## 被測的頁面

為了讓範例可以獨立執行，`site.mjs` 用 Node.js 回傳一段包含表單、清單與狀態訊息的 HTML，腳本負責新增待辦與忽略空白輸入，頁面結構如下：

```html
<main>
  <h1>待辦清單</h1>
  <form id="form">
    <label for="title">新增待辦</label>
    <input id="title" name="title" required>
    <button type="submit">加入</button>
  </form>
  <ul id="list"></ul>
  <p role="status" id="status"></p>
</main>
```

頁面中的 `<label>`、`<button>`、`<ul>` 與 `role="status"` 都是有語意的元素，測試可以直接用它們定位，這是下面寫法的前提

`site.mjs` 的完整內容如下，`node site.mjs` 會在 4640 埠提供這個頁面：

```js
import http from 'node:http'
const PAGE = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><title>待辦清單</title></head>
<body>
<main>
  <h1>待辦清單</h1>
  <form id="form">
    <label for="title">新增待辦</label>
    <input id="title" name="title" required>
    <button type="submit">加入</button>
  </form>
  <ul id="list"></ul>
  <p role="status" id="status"></p>
</main>
<script>
  const form = document.querySelector('#form')
  const list = document.querySelector('#list')
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const title = document.querySelector('#title').value.trim()
    if (!title) return
    const li = document.createElement('li')
    li.textContent = title
    list.appendChild(li)
    document.querySelector('#status').textContent = '已加入：' + title
    form.reset()
  })
</script>
</body></html>`
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(PAGE)
}).listen(4640, () => console.log('todo site 4640'))
```

## 測試：以角色定位，以使用者的操作為準

把測試存成 `tests/todo.spec.js`，Playwright 預設只執行 `.spec.js`、`.test.js` 這類檔名（`.ts`、`.mjs` 也可以），取別的檔名會得到 `No tests found`：

```js
import { test, expect } from '@playwright/test'

test('新增待辦會出現在清單中，並更新狀態訊息', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('新增待辦').fill('學習 Playwright')
  await page.getByRole('button', { name: '加入' }).click()

  await expect(page.getByRole('listitem')).toHaveText(['學習 Playwright'])
  await expect(page.getByRole('status')).toHaveText('已加入：學習 Playwright')
})

test('空白的輸入會被忽略', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('新增待辦').fill('   ')
  await page.getByRole('button', { name: '加入' }).click()
  await expect(page.getByRole('listitem')).toHaveCount(0)
})
```

這裡有幾個重點：

- **定位器用角色與標籤**：`getByLabel`、`getByRole` 是 Playwright 推薦的首選，它們讀起來像使用者的操作，而且也驗證了無障礙的結構，如果找不到元素，通常代表頁面的語意有問題，這正是測試的價值之一
- **斷言用 `expect` 而不是手動等待**：`toHaveText` 與 `toHaveCount` 會自動重試直到條件成立或逾時，不需要 `waitForTimeout`
- **測試彼此獨立**：Playwright 替每個測試開新的 browser context，Cookie 與 localStorage 都不共用，所以不會受前一個測試留下的狀態影響

第二個測試的重點是「空白的輸入會被忽略」，輸入框有 `required`，但它只檢查是否為空字串，空白字元仍然能通過，所以頁面的 JavaScript 需要用 `trim()` 處理，測試就是用來確認這件事

## 定位器的優先順序

Playwright 建議的順序大致如下：

1. `getByRole`：依照角色與無障礙名稱定位，最穩定，也最接近使用者的看法
2. `getByLabel`、`getByPlaceholder`、`getByText`：依照可見的文字與標籤定位
3. `getByTestId`：當上面的方法都不適合時，用 `data-testid` 標記元素
4. CSS 選擇器與 XPath：最後才考慮，會隨著樣式或結構的改動而失效

用 class 名稱定位，例如 `.btn-primary`，會讓測試依賴樣式，改版時容易壞掉

## 失敗時的除錯

在 CI 中失敗時，最有用的是 trace 檔，下面用的 `on-first-retry` 只在重試時錄製，所以要在設定中加上 `retries: process.env.CI ? 2 : 0`，並在 `use` 裡加上：

```js
use: {
  baseURL: 'http://localhost:4640',
  trace: 'on-first-retry',
},
```

trace 會記錄每一步操作、網路請求與畫面快照，可以用 `pnpm exec playwright show-trace` 開啟，直接看到每一步的畫面，而不必在 CI 上重現，`on-first-retry` 能避免每次測試都產生大量檔案，但它錄的是重試那一次，想保留第一次失敗的過程就改用 `retain-on-failure`，這個模式不需要開啟重試

## 常見陷阱

- **用 `waitForTimeout` 等待**：固定的等待時間在快的機器上浪費時間，在慢的機器上仍然會失敗，應該等待具體的條件，例如某個元素出現或某段文字改變
- **把所有流程塞進同一個測試**：一個測試失敗時，後面的步驟都不會執行，問題難以定位，以使用者的任務切分測試
- **測試依賴資料庫的既有資料**：測試開始時應該建立自己需要的資料，結束時清除，否則測試的結果會隨環境改變
- **只在本機跑**：CI 的環境與本機不同，字型、解析度與時區都可能影響結果，應該在 CI 中也執行一次

## 自我檢查

- 能說明 `webServer` 設定解決了什麼問題嗎
- 能列出 Playwright 定位器的優先順序，並說明為什麼不建議依賴 class 名稱嗎
- 能解釋為什麼 `expect(...).toHaveText` 比 `waitForTimeout` 更可靠嗎
- 能說明 trace 檔能提供哪些除錯資訊嗎
