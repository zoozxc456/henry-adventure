---
title: Webpack 遷移到 Vite：清單、常見卡點與回退方式
description: "既有的 Webpack 專案怎麼換成 Vite？process.env、require.context、CommonJS、別名和開發代理各要改成什麼？為什麼開發時正常，建置後卻壞掉？這篇用實測整理遷移順序、對照表、驗證清單與回退方式"
pubDate: 2026-12-25
tags: [vite, frontend, performance]
series: frontend-performance
seriesOrder: 5
---

[Vite 啟動快的原因](/posts/vite-performance/)不難理解，難的是手上那個跑了幾年的 Webpack 專案：裝好 Vite、寫好設定檔，開發伺服器一下就起來，畫面卻是空的，Console 寫著 `require is not defined`，修完一個又冒出下一個，更麻煩的是有些問題開發時完全正常，部署之後才出現

這一篇把會卡住的地方一次列完，並安排成可以隨時停下來、出問題能退回去的順序，範例以 Vue CLI 風格的專案為主，換成 React 或自己寫的 Webpack 設定，概念相同，行為都用 Vite 8.4 實測過，設定名稱以 2026 年 12 月的官方文件為準

## 先決定要不要換

Vite 改善的是開發體驗，使用者下載的檔案不一定變小，動手前先確認值得：

- **適合換**：開發啟動與熱更新慢到影響工作，專案還會持續開發好幾年
- **先不急**：只剩零星維護的專案，或大量依賴自製的 Webpack loader、Module Federation，這些要先確認有對應的外掛
- **瀏覽器支援**：Vite 8 預設的目標是 Chrome 111、Safari 16.4 以上，而且只轉換語法、不補 polyfill，也不會讀 `browserslist`，要支援更舊的瀏覽器得加上 `@vitejs/plugin-legacy`

## 遷移的順序

一次改完所有東西，出問題時分不出是哪一步造成的，建議拆成四個可以各自合併的階段：

1. **先改兩邊都能跑的寫法**：在 Webpack 還是正式工具時，把 `require` 改成 `import`、補上副檔名、把環境變數集中到一個檔案，照常上線
2. **加入 Vite，兩套並存**：新增 Vite 的設定檔、指令與少數專用檔案，Webpack 設定原封不動，正式環境仍然用 Webpack 的產物
3. **CI 同時建置兩份**：測試環境改用 Vite 的產物，照下面的清單驗證
4. **切換正式環境**：觀察一到兩個版本後，再刪掉 Webpack

第 1 階段佔了大部分的修改量，但每一項在 Webpack 下都能驗證，就算最後決定不換 Vite 也不吃虧

## 對照表

| Webpack | Vite |
| --- | --- |
| `process.env.VUE_APP_X` | `import.meta.env.VITE_X` |
| `require('./a')` | `import a from './a'` |
| `require.context()` | `import.meta.glob()` |
| `import('./pages/' + name)` | 樣板字串，要有副檔名 |
| `resolve.alias` | `resolve.alias`，用絕對路徑 |
| `devServer.proxy` | `server.proxy` |
| `pathRewrite` | `rewrite` 函式 |
| `output.publicPath` | `base` |
| CSS 的 `~pkg/a.css` | `pkg/a.css` |
| `html-webpack-plugin` 模板 | 根目錄的 `index.html` |
| `module.hot` | `import.meta.hot` |
| `ts-loader` 順便檢查型別 | 另外執行 `vue-tsc --noEmit` |

前六項最容易出事，下面逐一說明，最後一項也別漏掉，Vite 只移除型別、不檢查，實測 `const n: number = 'x'` 照樣建置成功，要把建置指令改成 `vue-tsc --noEmit && vite build`

## 設定檔與入口

過渡期的設定檔長這樣，檔名用 `vite.config.mts`，不要為了它在 `package.json` 加上 `"type": "module"`，原因在下面的 CommonJS 一節：

```ts
// vite.config.mts
import { fileURLToPath, URL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  // 過渡期：讓既有的 process.env.VUE_APP_* 繼續可用，全部改完後刪掉
  const legacy = loadEnv(mode, process.cwd(), 'VUE_APP_')

  return {
    plugins: [vue()],
    base: '/', // 對應 output.publicPath
    define: Object.fromEntries(
      Object.entries(legacy).map(([key, value]) => [`process.env.${key}`, JSON.stringify(value)]),
    ),
    resolve: {
      // 要用絕對路徑，先寫的規則先套用，所以較長的放前面
      alias: {
        '@/messages': fileURLToPath(new URL('./src/messages.vite.ts', import.meta.url)),
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      port: 8080, // 沿用舊的 port，OAuth 回呼網址與 CORS 設定才不用改
      proxy: {
        '/api': {
          target: 'http://localhost:5000',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''), // 對應 pathRewrite
        },
      },
    },
    build: { outDir: 'dist-vite' }, // 過渡期和 webpack 的 dist 分開
  }
})
```

Vite 的入口是專案根目錄的 `index.html`，不是 JavaScript 檔，新增一份放在根目錄，用 `<script type="module" src="/src/main.ts"></script>` 指到原本的進入點，模板裡的 `<%= htmlWebpackPlugin.options.title %>` 不會被處理，會原樣出現在頁面上，要改成 `%VITE_APP_TITLE%` 這種寫法，原本 `public/index.html` 是 Webpack 用的，過渡期可以留著，實測 `vite build` 輸出的會是根目錄那一份

## 環境變數

這是最容易漏掉、又最安靜的一種錯誤，Vite 不提供 `process.env.VUE_APP_X`，但也不會報錯，實測開發與建置後讀到的都是 `undefined`，於是 API 請求打到 `/undefined/items`

做法是在第 1 階段先把散落各處的讀取集中到一個檔案，其他地方一律從這裡拿：

```ts
// src/env.ts
export const env = {
  apiBase: process.env.VUE_APP_API_BASE as string,
}
```

Vite 端靠設定檔裡的 `define` 接住舊名稱，兩套工具就能共用同一份程式碼，確定不再回退之後，再把這個檔案改成 `import.meta.env.VITE_API_BASE`、`.env` 換成 `VITE_` 前綴，並刪掉 `define`，只需要改一個檔案

`process.env.NODE_ENV` 不用改，Vite 會處理，另外 `VITE_` 開頭的值會寫進前端產物，不能放金鑰，也不能在部署後才改，細節見[環境變數會寫進前端產物](/posts/vite-performance/)那一節

## CommonJS

第三方的 CommonJS 套件通常不用處理，Vite 會轉換，要改的是自己的程式碼，自己寫的 `require('./tax.js')` 有個陷阱：

- **`vite build` 之後可以執行**：Vite 8 的打包工具 Rolldown 支援 CommonJS
- **`vite` 開發伺服器會報錯**：開發時程式碼以原生 ES Modules 送到瀏覽器，沒有 `require` 這個函式

所以只看建置成功不代表改完了，用搜尋把 `require(` 與 `module.exports` 全部換成 `import` 與 `export`，要延後載入的換成 `await import()`

另一個陷阱是預設匯入，有些舊套件是從 ES Modules 編譯成 CommonJS 的，帶著 `__esModule` 標記，`import greet from 'legacy-pkg'` 拿到什麼，取決於**你自己專案**的 `package.json`：

| 專案的 `type` | `greet` 是什麼 |
| --- | --- |
| 沒設定，或 `commonjs` | 套件真正的預設匯出 |
| `module` | 整個物件，要用 `greet.default` |

這是 [Rolldown 文件](https://rolldown.rs/in-depth/bundling-cjs#ambiguous-default-import-from-cjs-modules)寫明的規則，很多教學會順手加上 `"type": "module"`，原本正常的匯入就變成 `greet is not a function`，遷移期間先不要動這個欄位，日後要加，當成獨立的一次修改

## 動態匯入與 require.context

自動載入整個資料夾的 `require.context` 要換成 `import.meta.glob`，以語系檔為例，原本的寫法是：

```js
// src/messages.js
const context = require.context('./lang', false, /\.ts$/)
export const messages = Object.fromEntries(
  context.keys().map((path) => [path.match(/([\w-]+)\.ts$/)[1], context(path).default]),
)
```

Vite 的版本另外放一個檔案：

```ts
// src/messages.vite.ts
const modules = import.meta.glob<Record<string, string>>('./lang/*.ts', { eager: true, import: 'default' })

export const messages = Object.fromEntries(
  Object.entries(modules).map(([path, message]) => [path.match(/([\w-]+)\.ts$/)![1], message]),
)
```

- **預設是延後載入**：不加 `eager: true` 時，拿到的是一組回傳 Promise 的函式，和 `require.context` 預設的同步載入相反
- **參數只能寫字面值**：路徑不能用變數組出來

這兩種寫法都只有自己的工具看得懂，過渡期又要同一份程式碼兩邊都能建置，所以分成兩個檔案，其他程式一律寫 `import { messages } from '@/messages'`，Webpack 照舊找到 `src/messages.js`，Vite 由設定檔的別名導到 `messages.vite.ts`，如果資料夾裡只有三五個檔案，更簡單的做法是第 1 階段就改成逐一 `import`，兩邊都不用特別處理

帶變數的 `import()` 可以繼續用，但規則比 Webpack 嚴格，要以 `./` 或 `../` 開頭、變數只能代表一層檔名，而且一定要寫副檔名：

```ts
await import(`./pages/${name}.vue`) // OK
await import(`./pages/${name}`) // 開發時可能正常，建置後 404
```

第二種寫法實測時，開發伺服器只有一行警告，頁面照常運作，建置後的檔案才抓不到模組，建置時出現 `Invalid import` 警告不要忽略

副檔名的問題不只在動態匯入，`import App from './App'` 在 Webpack 可以靠 `resolve.extensions` 找到 `App.vue`，Vite 的預設清單沒有 `.vue`，官方也不建議加，直接把副檔名補齊就好，這在第 1 階段就能做完，`/* webpackChunkName */` 註解可以先留著，Vite 會忽略它

## 別名與開發代理

- **別名要用絕對路徑**：設定檔裡的 `fileURLToPath` 就是在做這件事，如果 `tsconfig.json` 已經有 `paths`，Vite 8 可以改用 `resolve: { tsconfigPaths: true }`，不必維護兩份，但它預設關閉，也不支援 Less 檔裡的 `@import`
- **代理的寫法不同**：Webpack 5 的 `devServer.proxy` 是陣列，用 `context` 指定路徑，Vite 是以路徑為鍵的物件，`pathRewrite` 換成 `rewrite` 函式，WebSocket（例如 SignalR）要另外加 `ws: true`
- **代理只存在於開發階段**：正式環境的 `/api` 仍然要由 Nginx 或其他反向代理處理，`vite preview` 預設會沿用 `server.proxy`，所以本機預覽正常，不代表正式環境的代理設好了

## 驗證清單

最重要的原則是**用建置後的產物驗證，不要只看開發伺服器**，前面的 `require` 是開發壞、建置好，沒寫副檔名的動態匯入則是開發好、建置壞，兩邊都要跑：

1. **每個路由都實際打開一次**：動態匯入的錯誤只有進到那一頁才會出現，有端對端測試就對兩份產物各跑一次，做法見[前端測試策略](/posts/frontend-testing-strategy/)
2. **搜尋殘留**：在 `src` 裡找 `process.env`、`require(`、`require.context`、`module.hot`、`~@/`
3. **打一次 API**：確認網址裡沒有 `undefined`，登入、上傳、WebSocket 都試過
4. **比較大小**：對照兩份產物首頁實際下載的 JavaScript 總量，明顯變大時[看 bundle 裡有什麼](/posts/vite-performance/)
5. **檢查快取規則**：Webpack 專案的檔案常放在 `js/`、`css/` 或 `static/`，Vite 預設放在 `assets/`，Nginx 或 CDN 若依路徑設定長期快取，規則要跟著改，見[前端快取與 CDN](/posts/frontend-caching-cdn/)
6. **用最舊的目標瀏覽器打開**：確認沒有語法錯誤或缺少 polyfill

## 回退方式

回退分成兩種情況，事先準備好才來得及：

- **剛切換就出問題**：重新部署上一版 Webpack 的產物，不需要重新建置，所以切換前要確認舊產物還留著、部署流程能指定版本
- **上線幾天後才發現**：這時已經有新功能進來，舊產物不能用，要能從目前的程式碼建置出 Webpack 版本

第二種情況能不能做到，取決於過渡期的紀律，`import.meta.env` 和 `import.meta.glob` 是 Vite 的寫法，一旦散落在幾十個檔案裡就回不去了，所以在刪掉 Webpack 之前，新程式只能從 `src/env.ts` 和 `@/messages` 這種入口讀取，並讓 CI 持續建置兩份，只要 Webpack 那份還能通過，回退就只是改回部署哪一份產物

穩定運作一到兩個版本之後，就把 Webpack 的設定、loader，以及過渡用的 `define`、別名和舊檔案一次刪乾淨，兩套工具長期並存，每次升級套件都要顧兩邊，成本比遷移本身還高

## 自我檢查

- 能說出為什麼 `require` 在 `vite build` 後可以執行，開發伺服器卻報錯嗎
- 能說明遷移時為什麼不要順手在 `package.json` 加 `"type": "module"` 嗎
- 能把一段 `require.context` 改寫成 `import.meta.glob`，並說出預設載入時機的差別嗎
- 切換上線三天後才發現問題，你的專案現在退得回去嗎，還缺什麼
