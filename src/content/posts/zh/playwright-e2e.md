---
title: Playwright 端對端測試：定位器、登入狀態、測試資料與 CI
description: "端對端測試怎麼寫才不會變成不穩定的 sleep 大全？每個測試都要重新登入一次嗎？API 該打真的後端還是攔截？平行執行時資料互相干擾怎麼辦？這篇用一個要登入的待辦清單，從設定、定位器、登入狀態重用、測試資料一路寫到 GitHub Actions"
pubDate: 2026-12-21
tags: [testing, playwright, e2e]
series: frontend-quality
seriesOrder: 3
---

端對端測試的價值在於它從使用者的角度驗證整個流程，但它也是測試中最容易變得不穩定的一層，等待時間寫得太短會失敗，寫得太長會拖慢 CI，定位元素用的 class 名稱一改版就全部壞掉，每個測試又都從登入表單開始，測試一多就慢到沒人想跑

Playwright 內建自動等待與以角色為主的定位器，解決了前半段，後半段的登入、資料與 CI 要靠自己安排，這一篇用一個要登入的待辦清單把兩部分都寫完，範例實際執行過，含兩個登入準備在內十個測試全部通過，哪些流程值得寫成端對端測試，先看[前端測試策略](/posts/frontend-testing-strategy/)

## 設定：伺服器、登入與測試的先後順序

安裝套件與瀏覽器：

```bash
pnpm add -D @playwright/test
pnpm exec playwright install chromium
```

`playwright.config.mjs` 決定要先啟動哪個伺服器、測試分成哪幾組：

```js
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: 'http://localhost:4640', trace: 'on-first-retry' },
  webServer: {
    command: 'node site.mjs',
    url: 'http://localhost:4640/login',
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    { name: 'setup', testMatch: /.*\.setup\.js/ },
    {
      name: 'chromium',
      use: { browserName: 'chromium', storageState: 'playwright/.auth/member.json' },
      dependencies: ['setup'],
    },
  ],
})
```

- **`webServer`**：測試前啟動伺服器，等網址可以回應才開始，結束後關閉，本機已經開著開發伺服器時直接重用
- **`setup` 專案**：先登入並存下登入狀態，`chromium` 透過 `dependencies` 等它跑完，每個測試一開始就是已登入，下面會寫
- **`trace`**：只在重試時錄製，所以要搭配 `retries`

### 換成自己的專案

要改的主要是 `webServer`，CI 建議測建置後的產物，開發伺服器的行為和正式環境不完全相同，第一次請求也比較慢：

| 專案 | `command` | 預設網址 |
| --- | --- | --- |
| Vite | `pnpm build && pnpm preview` | `http://localhost:4173` |
| Nuxt | `pnpm build && node .output/server/index.mjs` | `http://localhost:3000` |

後端是另一個程式時，`webServer` 可以給陣列，前後端一起啟動，例如第二項用 `dotnet run --project ../Shop.Api`，`url` 指向它的健康檢查端點，等待上限預設 60 秒，包含建置時間的話要把 `timeout` 調高

## 被測的頁面

示範站 `site.mjs` 是一個 Node.js 檔案，提供四樣東西：`/login` 登入表單、`/` 待辦清單、`/api/todos` 讀取與新增、只有管理員能進的 `/admin`，頁面用的 `<label>`、`<button>`、`<li>` 與 `role="status"` 都有語意，測試可以直接用它們定位

想在本機照著跑的話，展開下面的內容存成 `site.mjs`，已經有自己的專案就可以跳過：

<details>
<summary>site.mjs 完整內容</summary>

```js
import http from 'node:http'

const roles = { amy: 'member', boss: 'admin' }
const todos = { amy: [], boss: [] }
const page = (body) => `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>待辦清單</title>${body}`
const LOGIN = page(`<form method="post" action="/login">
  <label>帳號 <input name="user"></label>
  <label>密碼 <input name="password" type="password"></label>
  <button>登入</button></form>`)
const HOME = page(`<h1>待辦清單</h1>
<form><label>新增待辦 <input name="title" required></label><button>加入</button></form>
<ul></ul><p role="status"></p>
<script type="module">
  const [form, list, status] = ['form', 'ul', 'p'].map((s) => document.querySelector(s))
  async function load(message) {
    const res = await fetch('/api/todos')
    if (!res.ok) return (status.textContent = '載入失敗，請稍後再試')
    const items = await res.json()
    list.replaceChildren(...items.map((t) => Object.assign(document.createElement('li'), { textContent: t })))
    status.textContent = message ?? (items.length ? '' : '目前沒有待辦')
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    const title = form.elements.title.value.trim()
    if (!title) return
    await fetch('/api/todos', { method: 'POST', body: title })
    form.reset()
    load('已加入：' + title)
  }
  load()
</script>`)

http.createServer(async (req, res) => {
  const send = (status, body, headers) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...headers }).end(body)
  const user = /sid=(\w+)/.exec(req.headers.cookie)?.[1]
  const body = (await req.toArray()).join('')

  if (req.method === 'POST' && req.url === '/login') {
    const form = new URLSearchParams(body)
    if (!roles[form.get('user')] || form.get('password') !== 'demo') return send(401, LOGIN)
    return send(302, '', { Location: '/', 'Set-Cookie': `sid=${form.get('user')}; HttpOnly; Path=/` })
  }
  if (req.url === '/login') return send(200, LOGIN)
  if (!roles[user]) return send(302, '', { Location: '/login' })
  if (req.url === '/admin') return roles[user] === 'admin' ? send(200, page('<h1>管理後台</h1>')) : send(403, page('<h1>沒有權限</h1>'))
  if (req.url !== '/api/todos') return send(200, HOME)
  if (req.method === 'POST') todos[user].push(body)
  send(200, JSON.stringify(todos[user]), { 'Content-Type': 'application/json' })
}).listen(4640)
```

</details>

## 測試：以角色定位，以使用者的操作為準

把測試存成 `tests/todo.spec.js`，Playwright 預設只執行 `.spec.js`、`.test.js` 這類檔名（`.ts`、`.mjs` 也可以），取別的檔名會得到 `No tests found`：

```js
import { test, expect } from '@playwright/test'

test('新增待辦會出現在清單中，並更新狀態訊息', async ({ page }) => {
  const title = `學習 Playwright ${crypto.randomUUID()}`
  await page.goto('/')
  await page.getByLabel('新增待辦').fill(title)
  await page.getByRole('button', { name: '加入' }).click()

  await expect(page.getByRole('listitem').filter({ hasText: title })).toHaveCount(1)
  await expect(page.getByRole('status')).toHaveText(`已加入：${title}`)
})

test('空白的輸入會被忽略', async ({ page }) => {
  const posted = []
  page.on('request', (req) => { if (req.method() === 'POST') posted.push(req.postData()) })
  const title = `正常的待辦 ${crypto.randomUUID()}`

  await page.goto('/')
  for (const value of ['   ', title]) {
    await page.getByLabel('新增待辦').fill(value)
    await page.getByRole('button', { name: '加入' }).click()
  }

  await expect(page.getByRole('status')).toHaveText(`已加入：${title}`)
  expect(posted).toEqual([title])
})
```

這裡有幾個重點：

- **定位器用角色與標籤**：`getByLabel`、`getByRole` 讀起來像使用者的操作，也順便驗證了無障礙的結構，找不到元素時，通常代表頁面的語意有問題
- **斷言用 `expect` 而不是手動等待**：`toHaveCount` 與 `toHaveText` 會自動重試直到條件成立或逾時，不需要 `waitForTimeout`
- **驗證「沒有發生」要有同步點**：點完空白輸入就馬上檢查有沒有送出請求，可能只是請求還沒送出，第二個測試接著加一筆正常的待辦，等它的訊息出現，再確認送出的請求只有這一筆

輸入框有 `required`，但它只檢查是否為空字串，空白字元仍然能通過，所以頁面需要用 `trim()` 處理，把那一行拿掉，第二個測試就會失敗

### 定位器的優先順序

1. `getByRole`：依照角色與無障礙名稱定位，最穩定，也最接近使用者的看法
2. `getByLabel`、`getByPlaceholder`、`getByText`：依照可見的文字與標籤定位
3. `getByTestId`：當上面的方法都不適合時，用 `data-testid` 標記元素
4. CSS 選擇器與 XPath：最後才考慮，會隨著樣式或結構的改動而失效

用 class 名稱定位，例如 `.btn-primary`，會讓測試依賴樣式，改版時容易壞掉

## 登入一次，所有測試重用

Playwright 替每個測試開新的 browser context，Cookie 與 localStorage 都不共用，好處是測試互不影響，代價是每個測試一開始都是未登入，在每個測試裡走一次登入表單，五十個測試就登入五十次，登入頁一慢，全部跟著不穩

做法是在 `setup` 專案登入一次，把 Cookie 與 localStorage 存成檔案，不同角色各一份，存成 `tests/auth.setup.js`：

```js
import { test as setup, expect } from '@playwright/test'

const accounts = [
  { role: 'member', user: 'amy' },
  { role: 'admin', user: 'boss' },
]

for (const { role, user } of accounts) {
  setup(`登入 ${role}`, async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('帳號').fill(user)
    await page.getByLabel('密碼').fill(process.env.E2E_PASSWORD ?? 'demo')
    await page.getByRole('button', { name: '登入' }).click()
    await expect(page.getByRole('heading', { name: '待辦清單' })).toBeVisible()
    await page.context().storageState({ path: `playwright/.auth/${role}.json` })
  })
}
```

設定檔的 `storageState` 指定預設用一般會員，需要其他身分的測試再個別覆寫，存成 `tests/admin.spec.js`：

```js
import { test, expect } from '@playwright/test'

test('一般會員進不了後台', async ({ page }) => {
  const res = await page.goto('/admin')
  expect(res.status()).toBe(403)
})

test.describe('管理員', () => {
  test.use({ storageState: 'playwright/.auth/admin.json' })

  test('可以進後台', async ({ page }) => {
    await page.goto('/admin')
    await expect(page.getByRole('heading', { name: '管理後台' })).toBeVisible()
  })
})

test.describe('訪客', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('會被導到登入頁', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveURL('/login')
  })
})
```

- **檔案不能進版控**：`playwright/.auth/` 裡是可以直接使用的登入憑證，要加進 `.gitignore`，測試帳號的密碼也從環境變數讀取
- **存檔前先確認登入完成**：`toBeVisible` 那一行不能省，否則可能在 Cookie 寫入前就存檔，之後的測試全部變成未登入
- **`sessionStorage` 不會被存下來**：token 放在那裡的網站，要自己讀出來再用 `addInitScript` 寫回去，放在 IndexedDB 的要加 `indexedDB: true`
- **登入本身仍要有一個測試**：用空的 `storageState` 走一次表單，`setup` 只是準備工作，不該是唯一驗證登入的地方
- **登入走第三方時**：不要在測試裡操作 Google 這類登入頁，改用後端提供的測試專用登入端點，並確保它只存在於測試環境

## API：關鍵流程打真的，錯誤狀態才攔截

全部攔截，測試又快又穩，但後端改了欄位也不會發現；全部打真的，「後端回 500」這種狀態又很難重現，兩種分開用：

| 情境 | 做法 | 理由 |
| --- | --- | --- |
| 下單、儲存後重新整理還在 | 打真的後端 | 要驗證的就是前後端接得起來 |
| 錯誤、空狀態、逾時 | `page.route` 攔截 | 真的後端很難穩定做出來 |
| 金流、簡訊等第三方 | 在後端換成假的實作 | 不該從測試送出真的請求 |

判斷方式是問「這個測試如果用假的回應，還剩下什麼價值」，剩下的只是畫面怎麼顯示，就攔截，存成 `tests/api.spec.js`：

```js
import { test, expect } from '@playwright/test'

test('重新整理後，待辦還在', async ({ page, request }) => {
  const title = `繳電費 ${crypto.randomUUID()}`
  const res = await request.post('/api/todos', { data: title })
  expect(res.ok()).toBe(true)

  await page.goto('/')
  await expect(page.getByRole('listitem').filter({ hasText: title })).toBeVisible()
})

test('後端出錯時顯示提示', async ({ page }) => {
  await page.route('**/api/todos', (route) => route.fulfill({ status: 500 }))
  await page.goto('/')
  await expect(page.getByRole('status')).toHaveText('載入失敗，請稍後再試')
})

test('沒有待辦時顯示空狀態', async ({ page }) => {
  await page.route('**/api/todos', (route) => route.fulfill({ json: [] }))
  await page.goto('/')
  await expect(page.getByRole('status')).toHaveText('目前沒有待辦')
})
```

第一個測試用 `request` 直接呼叫 API 準備資料，不必在畫面上點十次按鈕，它和 `page` 一樣會帶上 `storageState` 的 Cookie，後端若有 [CSRF](/posts/csrf-samesite-cookie/) 檢查，這裡也要先取得 token 再送

`page.route` 有兩個地方攔不到：

- **伺服器端發出的請求**：Nuxt 首次載入時，`useFetch` 是在伺服器執行，瀏覽器根本沒有送出請求，實測用 `page.route` 換掉回應，畫面仍然是後端的資料，要測 SSR 頁面的錯誤狀態，改成從站內其他頁面切換過去，或讓 Nuxt 的後端網址指到一個假的伺服器
- **被 Service Worker 接手的請求**：網站有 PWA 或用了 msw 的瀏覽器版本時，在 `use` 加上 `serviceWorkers: 'block'`

## 測試資料：自己建立、名稱唯一

前面的設定開了 `fullyParallel`，所有測試共用 `amy` 這個帳號，同一時間會有好幾個測試往同一份清單加東西，把第一個測試的斷言改成「清單剛好只有這一筆」，單獨執行會過，全部一起跑就失敗，因為裡面還有別的測試建立的資料

- **每筆資料帶唯一識別**：範例用 `crypto.randomUUID()` 組出標題，斷言時只找自己那一筆，不要數總數、也不要假設它排第一
- **測試自己建立需要的資料**：不要依賴「資料庫裡剛好有編號 1 的訂單」，換一個環境就會壞
- **會互相影響的設定要隔離**：例如測試會改通知偏好、清空購物車，唯一名稱幫不上忙，改成每個 worker 用一個帳號，以 `testInfo.parallelIndex` 對應，Playwright 文件有[完整寫法](https://playwright.dev/docs/auth)
- **清理靠重建，不靠測試收尾**：測試中途失敗時，收尾的刪除可能不會執行，CI 每次用全新的資料庫最可靠，共用的測試環境則用排程刪掉名稱帶測試前綴的舊資料

## 放進 CI

下面是 GitHub Actions 的設定，專案的 `package.json` 要有 `packageManager` 欄位，`pnpm/setup` 才知道裝哪個版本（它支援 pnpm 11 以上，pnpm 10 改用 `pnpm/action-setup`）：

```yaml
name: e2e
on:
  pull_request:
  push:
    branches: [main]

jobs:
  e2e:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v6
      - uses: pnpm/setup@v3
        with:
          runtime: node@22
          cache: true
      - run: pnpm install --frozen-lockfile
      - run: pnpm exec playwright install --with-deps chromium
      - run: pnpm exec playwright test
        env:
          E2E_PASSWORD: ${{ secrets.E2E_PASSWORD }}
      - uses: actions/upload-artifact@v5
        if: ${{ !cancelled() }}
        with:
          name: playwright-report
          path: playwright-report/
          retention-days: 7
```

- **`--with-deps`**：同時安裝瀏覽器需要的系統函式庫，少了它，本機通過、CI 卻在開啟瀏覽器時失敗，官方不建議快取瀏覽器檔案，還原快取的時間和重新下載差不多
- **`if: !cancelled()`**：測試失敗時，後面的步驟預設會跳過，不加這行，最需要報告的時候反而沒有報告，報告與 trace 裡可能有登入 Cookie，公開的 repo 要留意誰能下載
- **先調 worker 再分片**：CI 上不穩定時，先把 `workers` 設成 1，確認是不是資源不足或資料互撞，穩定之後仍然太慢，再用 `--shard=1/4` 把測試分到多個 job，分片後要改用 `blob` 報告，最後用 `playwright merge-reports` 合併

### 失敗時先看 trace

trace 會記錄每一步操作、網路請求與畫面快照，下載報告後可以直接點開，單獨的檔案則用 `pnpm exec playwright show-trace` 開啟，不必在 CI 上重現

`on-first-retry` 能避免每次測試都產生大量檔案，但它錄的是重試那一次，想保留第一次失敗的過程就改用 `retain-on-failure`，這個模式不需要開啟重試，重試後才通過的測試會標成 flaky，要當成待修的問題，不是當成通過

## 常見陷阱

- **用 `waitForTimeout` 等待**：固定的等待時間在快的機器上浪費時間，在慢的機器上仍然會失敗，應該等待具體的條件，例如某個元素出現或某段文字改變
- **把所有流程塞進同一個測試**：一個測試失敗時，後面的步驟都不會執行，問題難以定位，以使用者的任務切分測試
- **只在本機跑**：CI 的環境與本機不同，字型、解析度與時區都可能影響結果，應該在 CI 中也執行一次
- **什麼都用端對端測試**：按鈕的停用狀態、欄位的錯誤訊息，用[元件測試](/posts/vue-testing/)驗證快得多，端對端測試留給跨頁、跨系統的流程

## 自我檢查

- 能列出 Playwright 定位器的優先順序，並說明為什麼不建議依賴 class 名稱嗎
- 能解釋為什麼 `expect(...).toHaveText` 比 `waitForTimeout` 更可靠嗎
- 能說明登入狀態存在哪裡、為什麼不能提交、不同角色怎麼切換嗎
- 能判斷一個測試該打真的後端還是攔截回應嗎
- 測試平行執行時，哪些斷言會因為別人的資料而失敗
- CI 失敗時，能從哪裡拿到當時的畫面與網路請求
