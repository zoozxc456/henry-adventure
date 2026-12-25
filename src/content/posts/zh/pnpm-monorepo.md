---
title: pnpm monorepo：workspace、共用套件與只跑受影響的專案
description: "兩個前端專案要共用元件和型別，該複製、發私有套件，還是放進同一個 repo？workspace:* 是什麼意思？共用套件要不要先建置？CI 怎麼只跑受影響的專案，又不會漏跑？這篇用一個可以執行的 pnpm workspace，說明什麼時候值得用 monorepo，以及幾個會讓 CI 綠燈卻沒測到的陷阱"
pubDate: 2026-12-25
tags: [pnpm, frontend, tooling]
series: frontend-quality
seriesOrder: 5
---

假設前台和後台是兩個 repo，都要算訂單金額，一開始把 `total()` 複製過去，半年後前台加了折扣、後台沒跟上，客服看到的金額和客人看到的不一樣，改成發私有套件，修一行又變成「改套件、發版、兩邊各升一次版本、開三個 PR」

monorepo 的做法是把這些專案放進同一個 repo，共用的程式碼用本機連結，一個 PR 就能同時改套件與所有使用它的地方，代價是安裝、建置與 CI 都要重新安排，這一篇先談什麼時候值得，再用 pnpm workspace 做一個能跑的例子，輸出來自 pnpm 10.13，新版行為不同的地方會另外標明

## 什麼時候值得

共用程式碼有三種做法，monorepo 只是其中一種：

| 做法 | 改一次共用程式碼要做的事 | 適合 |
| --- | --- | --- |
| 各自複製 | 每個專案改一次，容易漏 | 幾十行、很少變動 |
| 私有套件 | 發版，再逐一升級 | 不同團隊、各自決定何時升級 |
| monorepo | 一個 PR 全部改完 | 同一個團隊、常常一起改 |

判斷的依據是**改動會不會一起發生**，翻一下最近兩個月的 PR，常常要在兩個 repo 開內容相關的 PR，放在一起就省得了；如果兩個專案只是剛好都用 Vue，各自的程式碼幾乎不相干，合併只會多出設定成本

另外兩種情況先不要用：

- **只有一個應用**：想分層用資料夾就夠了，拆成多個套件會多出建置順序與設定檔，換不到任何好處
- **要共用的只是後端 API 的型別**：後端是 C# 時，從 [OpenAPI 產生型別](/posts/frontend-testing-strategy/)比較直接，不必為此把前後端放進同一個 workspace

走私有套件的話，registry 與權杖怎麼設定見[套件管理器](/posts/package-manager/)

## 建立 workspace

例子有三個應用與一個共用套件，`web` 與 `admin` 都用到 `pricing`，`landing` 是沒有用到它的形象頁：

```text
shop/
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── apps/
│   ├── web/
│   ├── admin/
│   └── landing/
└── packages/
    └── pricing/
```

`pnpm-workspace.yaml` 列出哪些資料夾是專案，`catalog` 把共用的版本集中在一處：

```yaml
packages:
  - apps/*
  - packages/*

catalog:
  typescript: 6.0.3
  vite: 8.4.4
```

共用套件 `packages/pricing/package.json`：

```json
{
  "name": "@shop/pricing",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "default": "./dist/index.js"
    }
  },
  "files": ["dist"],
  "scripts": {
    "build": "tsc",
    "test": "tsc && node --test"
  },
  "devDependencies": {
    "typescript": "catalog:"
  }
}
```

根目錄的 `tsconfig.base.json` 放共用的編譯設定，`module` 用 `NodeNext`，並開啟 `strict` 與 `declaration`，套件自己的 `tsconfig.json` 只寫輸入與輸出位置：

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "rootDir": "src", "outDir": "dist" },
  "include": ["src"]
}
```

`packages/pricing/src/index.ts` 是真正共用的程式碼：

```ts
export interface Line {
  price: number
  qty: number
}

export function total(lines: Line[]): number {
  return lines.reduce((sum, line) => sum + line.price * line.qty, 0)
}
```

應用 `apps/web/package.json` 用 `workspace:*` 宣告依賴，`admin` 的寫法相同：

```json
{
  "name": "@shop/web",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "vite build"
  },
  "dependencies": {
    "@shop/pricing": "workspace:*"
  },
  "devDependencies": {
    "vite": "catalog:"
  }
}
```

在根目錄執行一次 `pnpm install`，整個 repo 只會有一份 `pnpm-lock.yaml`，`apps/web/node_modules/@shop/pricing` 是指向 `packages/pricing` 的符號連結，程式裡和一般套件一樣匯入：

```ts
import { total } from '@shop/pricing'

document.body.textContent = String(total([{ price: 990, qty: 2 }]))
```

### workspace:* 為什麼不能省

把 `workspace:*` 寫成 `^1.0.0` 看起來也合理，實際上 pnpm 預設不會連到本機的套件，而是去 registry 找，實測離線安裝時會直接失敗，因為它要下載 `@shop/pricing` 的資訊，連得到網路時更危險，公開 registry 上剛好有同名套件，裝到的就是別人的程式碼

加上 `workspace:` 之後，pnpm 只接受本機的專案，名稱打錯會在安裝時停下來：

```text
ERR_PNPM_WORKSPACE_PKG_NOT_FOUND  In apps/web: "@shop/prcing@workspace:*" is in the dependencies but no package named "@shop/prcing" is present in the workspace
```

套件將來要發布出去也不用改，`pnpm pack` 與 `pnpm publish` 會把 `workspace:*` 換成當下的版本，實測打包後的 `package.json` 裡是 `"@shop/pricing": "1.0.0"`

## 共用套件要不要先建置

上面的 `exports` 指向 `dist`，所以 `pricing` 要先執行 `tsc`，應用才建置得起來，在乾淨的環境只建置 `web` 會看到：

```text
Error: [vite]: Rolldown failed to resolve import "@shop/pricing" from "…/apps/web/src/main.ts".
```

另一種做法是讓 `exports` 直接指向原始碼 `./src/index.ts`，由應用的 Vite 一起編譯，兩種都實際跑過：

| | 指向 `dist` | 指向 `src` |
| --- | --- | --- |
| 改完馬上生效 | 要另外開 `tsc --watch` | 會，HMR 直接生效 |
| 建置順序 | 套件先、應用後 | 不需要 |
| Node.js 直接執行 | 可以 | 看版本，22.14 回報不認得 `.ts` |
| 型別檢查 | 用套件自己的設定 | 會套用每個應用的設定 |
| 發布到 registry | 可以 | 不行 |

最後一個差別容易被忽略：套件自己的型別檢查通過，但應用開了 `noUnusedLocals`，檢查應用時就會連套件的原始碼一起報錯，所有專案要繼承同一份 `tsconfig.base.json` 才不會互相打架

**怎麼選**：只給自己 repo 裡的 Vite 或 Nuxt 應用使用，從 `src` 開始，少一個步驟就少一種「忘了重新建置」的錯誤；有 Node.js 服務要用、要發布出去，或套件大到每個應用重複編譯很慢，再改成 `dist`

## 執行指令：-r 與 --filter

`pnpm -r build` 會依照依賴關係排順序，`pricing` 建置完才輪到 `web` 與 `admin`，彼此無關的則平行執行，日常開發多半只想跑一部分：

| 指令 | 選到的專案 |
| --- | --- |
| `pnpm --filter @shop/web dev` | 只有 `web` |
| `pnpm --filter "@shop/web..." build` | `web` 與它依賴的 `pricing` |
| `pnpm --filter "...@shop/pricing" test` | `pricing` 與所有用到它的專案 |
| `pnpm --filter "[origin/main]" test` | 和 `origin/main` 相比有改動的專案 |

`...` 放在後面是往下找依賴，放在前面是往上找使用者，包含這些符號的篩選條件要加引號，否則 shell 會先解讀

## CI 只跑受影響的專案

專案一多，每個 PR 都全部建置會越來越慢，直覺的寫法是 `--filter "...[origin/main]"`，只跑有改動的專案與它們的使用者，這一行有三個洞，都實際跑得出來

### 只改應用時，共用套件沒有先建置

PR 只改了 `web`，`...[origin/main]` 只選到 `web`，CI 是乾淨的環境，`pricing` 沒有 `dist`，建置失敗，前後都要加 `...`，把依賴也選進來：

```bash
pnpm --filter "...[origin/main]..." build
```

這樣 `pricing` 與 `web` 都會執行，`landing` 仍然跳過，共用套件指向 `src` 的話沒有這個問題

### 改了根目錄的設定，什麼都沒跑

改 `tsconfig.base.json` 會影響每個專案，但它不屬於任何一個專案的資料夾，實測的結果是：

```text
No projects matched the filters in "…/shop"
```

而且**結束代碼是 0**，CI 顯示綠燈，實際上一個測試都沒跑，更新 `pnpm-workspace.yaml` 的 `catalog` 版本也是同樣結果，等於升級 Vite 完全沒有驗證，pnpm 11.28 與 12.7 起會把用到該 `catalog` 項目的專案算成有改動，其他根目錄檔案仍然要自己處理

做法是先檢查這些檔案，有改動就全部跑：

```yaml
name: ci
on: pull_request

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 0
      - uses: pnpm/setup@v3
        with:
          runtime: node@22
          cache: true
      - run: pnpm install --frozen-lockfile
      - name: 決定範圍
        env:
          BASE: origin/${{ github.base_ref }}
        run: |
          if git diff --quiet "$BASE...HEAD" -- \
            pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json .github
          then echo "SCOPE=...[$BASE]..." >> "$GITHUB_ENV"
          else echo "SCOPE=*" >> "$GITHUB_ENV"
          fi
      - run: pnpm --filter "$SCOPE" build
      - run: pnpm --filter "$SCOPE" test
```

`pnpm/setup` 依根目錄 `package.json` 的 `packageManager` 決定版本，只支援 pnpm 11 以上，還在 pnpm 10 就改用 `pnpm/action-setup` 搭配 `actions/setup-node`，後面的步驟不變

不要用 `--fail-if-no-match` 代替這個檢查，它會讓只改 README 的 PR 也失敗，合併到 `main` 之後則建議全部跑一次，當作最後的保險

### 淺層複製找不到 main

`actions/checkout` 預設只抓最後一個 commit，沒有 `origin/main` 可以比較，會得到 `ERR_PNPM_FILTER_CHANGED`，上面的 `fetch-depth: 0` 就是為了這個，另外 pnpm 10 是直接和 `origin/main` 的最新內容比較，別人剛合併的專案也會被算進來，只是多跑，不會漏跑，pnpm 11.28 與 12.7 起改成和分支的共同起點比較

### 快取分兩種

- **套件的快取**：`cache: true` 快取的是 pnpm 的 store，下載過的套件不必重抓，不要自己快取 `node_modules`，裡面的連結與平台相關檔案還原後容易出錯
- **建置結果的快取**：pnpm 只會跳過沒受影響的專案，選到的專案每次都重新建置，專案多到這一步仍然太慢，再加上 Turborepo 或 Nx，它們用輸入檔案的 hash 判斷能不能直接還原上次的產物，也能讓整個團隊共用，代價是輸入與輸出要宣告正確，漏宣告一個環境變數，就會拿到別的環境的建置結果

三五個專案的規模，用 `--filter` 就夠了，先不要一開始就裝齊工具

## 部署單一應用

前端應用的產物是靜態檔，在 CI 建置完，只把 `apps/web/dist` 放進 Nginx 映像檔或物件儲存，映像檔裡不需要 `node_modules`，也不需要整個 workspace

需要在執行期帶著依賴的 Node.js 服務，可以用 `pnpm --filter <名稱> deploy --prod <目錄>`，它會產生一個不含符號連結外部路徑的獨立資料夾，適合用在 Docker 的多階段建置，pnpm 10 沒有設定 `injectWorkspacePackages: true` 時會拒絕執行，可以改加 `--legacy`，pnpm 12.2 起不再需要這個設定

## 從兩個 repo 搬過來

不必一次到位，每一步都能獨立上線：

1. **先原封不動放進 `apps/`**：用 `git subtree add` 可以保留歷史，兩邊的 lockfile 合併成一份，這一步最容易出現版本變動，合併後兩個應用都要完整測試一次
2. **版本對齊**：Vue、TypeScript、Vite 這類核心依賴放進 `catalog`，差距太大的先各自保留版本，不要和搬遷混在同一個 PR
3. **只抽一個最痛的共用套件**：挑已經因為複製而出過錯的那段，例如金額計算，不要先建立一個什麼都放的 `utils`
4. **最後才調整 CI**：先全部跑，慢到有感再加上受影響範圍的判斷

## 常見陷阱

- **沒宣告就匯入**：`landing` 沒有宣告 `@shop/pricing`，直接匯入會建置失敗，這是好事，不要用提升設定（`shamefullyHoist`）繞過，否則受影響範圍的判斷也會跟著漏算
- **共用元件庫帶了自己的 Vue**：元件套件要把 `vue` 放在 `peerDependencies`，開發用的版本寫在 `devDependencies` 並指向同一個 `catalog`，版本不一致時頁面會載入兩份 Vue，`provide`／`inject` 會拿不到值，元件庫的封裝見[元件庫選型與封裝](/posts/vue-ui-library/)
- **套件互相依賴**：`pricing` 又反過來依賴 `web`，安裝時只會出現 `There are cyclic workspace dependencies` 的警告，但建置順序就不再可靠，設定 `disallowWorkspaceCycles: true` 讓安裝直接失敗
- **一個 `shared` 套件裝全部**：任何小改動都會讓所有應用被判定受影響，篩選形同虛設，依用途拆開，例如 `pricing`、`ui`、`api-types`
- **權限管不細**：能看到 repo 的人就能看到全部程式碼，外包只負責其中一個專案時，獨立 repo 比較合適

## 自我檢查

- 最近兩個月，有多少 PR 需要在兩個 repo 同時改，這個數字支持你用 monorepo 嗎
- 能說明 `workspace:*` 與 `^1.0.0` 在 pnpm 裡的差別嗎
- 自己的共用套件該指向 `dist` 還是 `src`，理由是什麼
- 只改根目錄的 `tsconfig.base.json` 開一個 PR，CI 真的有跑測試嗎
- 能說明 `...[origin/main]` 前後的 `...` 各選到什麼嗎
