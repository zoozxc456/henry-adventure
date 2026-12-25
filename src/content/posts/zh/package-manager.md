---
title: 套件管理器：npm、pnpm、Yarn 與可重現的依賴安裝
description: "同一個專案在兩台機器上裝出不同版本、程式碼用到沒宣告的套件卻能跑？這篇比較 npm、pnpm、Yarn 的安裝結構與 lockfile，整理 semver 範圍、依賴類型、CI 的可重現安裝、公司私有套件的來源設定，以及依賴多久升級一次、怎麼升"
pubDate: 2026-12-21
tags: [npm, pnpm, frontend, tooling]
series: frontend-quality
seriesOrder: 1
---

後端的 NuGet、Maven 通常在專案檔寫單一版本號，前端則習慣寫版本範圍，再靠 lockfile 固定，安裝時看起來只是 `npm install` 一行指令，但一個中型前端專案的 `node_modules` 動輒上千個套件，裡面任何一個出問題，都可能變成「我這邊可以跑、CI 壞掉」或「昨天還正常、今天建置失敗」，這篇把套件管理器該搞懂的事情一次整理清楚

## 套件管理器實際做了什麼

執行 `install` 時，套件管理器依序做五件事：

1. **解析**：讀取 `package.json` 的依賴與版本範圍，遞迴展開每個套件自己的依賴，算出一棵完整的依賴樹
2. **鎖定**：把解析出的確切版本寫進 lockfile
3. **下載**：從 registry（預設是 npmjs.org）取得套件壓縮檔
4. **佈局**：決定檔案放在磁碟的哪裡，也就是 `node_modules` 的結構
5. **執行腳本**：套件宣告的 `postinstall` 等生命週期腳本，會不會執行要看工具與版本

三大工具的差異，幾乎都出在第 4 步與第 5 步

## 版本範圍與 lockfile

`package.json` 裡寫的是**版本範圍**，不是確切版本，這是 semver（語意化版本）的約定：

| 寫法 | 允許的範圍 | 說明 |
| --- | --- | --- |
| `^1.2.3` | `>=1.2.3 <2.0.0` | 允許次版本與修訂號更新，npm 預設 |
| `~1.2.3` | `>=1.2.3 <1.3.0` | 只允許修訂號更新 |
| `1.2.3` | 恰好 1.2.3 | 完全固定 |
| `^0.2.3` | `>=0.2.3 <0.3.0` | 0.x 的 `^` 更保守，次版本就視為破壞性變更 |

範圍意味著「今天裝」和「三個月後裝」可能拿到不同版本，所以需要 lockfile：

- **npm**：`package-lock.json`
- **pnpm**：`pnpm-lock.yaml`
- **Yarn**：`yarn.lock`

Lockfile 記錄每一個套件的確切版本與下載來源的完整性雜湊，**必須提交到版本控制**，團隊每個人、CI、部署環境才會裝出一模一樣的依賴樹

## 三種安裝結構的差異

### npm：扁平化的 node_modules

npm 把依賴盡量提升（hoist）到專案最上層的 `node_modules`，這讓 Node.js 找得到套件，也帶來一個副作用：**專案可以 `require` 一個自己沒有宣告的套件**，只因為別的套件剛好依賴它，這叫做幽靈依賴（phantom dependency）

用一個實際例子驗證，`is-odd` 依賴 `is-number`，我們只安裝 `is-odd`：

```bash
mkdir demo-npm && cd demo-npm
npm init -y
npm install is-odd
node -e "console.log(typeof require('is-number'))"
```

結果印出 `function`，專案根本沒宣告 `is-number`，卻能用，哪天 `is-odd` 換掉這個依賴，程式碼就會在升級後莫名壞掉

### pnpm：內容定址儲存加符號連結

pnpm 同樣的實驗：

```bash
mkdir demo-pnpm && cd demo-pnpm
pnpm init
pnpm add is-odd
node -e "console.log(typeof require('is-number'))"
```

這次會拋出 `Cannot find module 'is-number'`，因為 pnpm 的結構是這樣：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/package-manager/pnpm-layout.svg" alt="pnpm 的結構：全域 store 以硬連結或寫入時複製放進專案的 .pnpm 目錄，再用符號連結在 node_modules 只暴露直接依賴" width="640" height="150" loading="lazy" decoding="async">
  <figcaption>實際檔案只在全域 store 存一份，專案的 node_modules 只看得到自己宣告的依賴</figcaption>
</figure>

專案裡 `node_modules` 的實際內容：

```text
node_modules/
├── is-odd -> .pnpm/is-odd@3.0.1/node_modules/is-odd   # 符號連結，只有直接依賴
└── .pnpm/
    ├── is-odd@3.0.1/
    └── is-number@6.0.0/                                  # 間接依賴藏在這裡
```

- **嚴格**：沒宣告的依賴看不到，幽靈依賴在開發階段就會暴露
- **省空間與時間**：同一個版本的套件在整台機器只存一份，各專案以硬連結共用（macOS 預設改用檔案系統的寫入時複製），第二次安裝幾乎只是建立連結
- **對 monorepo 友善**：workspace 之間共用依賴，不會各自重複安裝，怎麼拆、怎麼只建置受影響的部分見 [pnpm workspace 與 monorepo](/posts/pnpm-monorepo/)

### Yarn：兩個世代

- **Yarn Classic（1.x）**：行為接近 npm，已進入維護模式，只修重大問題
- **Yarn Berry（2 以上）**：預設的 Plug'n'Play 模式不產生 `node_modules`，而是用一份映射檔讓 Node.js 直接從壓縮快取讀套件，安裝快、結構嚴格，但部分工具需要額外設定才相容，也可以切回 `node_modules` 模式

## 指令對照

| 需求 | npm | pnpm | Yarn Berry |
| --- | --- | --- | --- |
| 安裝全部依賴 | `npm install` | `pnpm install` | `yarn install` |
| 新增依賴 | `npm install vue` | `pnpm add vue` | `yarn add vue` |
| 新增開發依賴 | `npm install -D vitest` | `pnpm add -D vitest` | `yarn add -D vitest` |
| 移除依賴 | `npm uninstall vue` | `pnpm remove vue` | `yarn remove vue` |
| 執行 script | `npm run build` | `pnpm build` | `yarn build` |
| 一次性執行套件 | `npx create-vue` | `pnpm dlx create-vue` | `yarn dlx create-vue` |
| CI 的可重現安裝 | `npm ci` | `pnpm install --frozen-lockfile` | `yarn install --immutable` |

Yarn Classic（1.x）沒有 `dlx`，CI 的可重現安裝也要換成 `yarn install --frozen-lockfile`

## 依賴類型：放錯位置會出事

`package.json` 裡有幾個不同的依賴欄位，語意不同：

- **`dependencies`**：執行期需要的套件，使用者的瀏覽器或伺服器會用到
- **`devDependencies`**：只在開發與建置時需要，例如測試框架、Vite、TypeScript
- **`peerDependencies`**：「我需要你的專案提供這個套件，而且版本要相容」，Vue 的外掛通常這樣宣告 `vue`，避免同一個專案裝進兩份 Vue
- **`optionalDependencies`**：裝不起來也不影響主流程，例如特定平台的原生模組

前端應用最後會被打包，所以 `dependencies` 與 `devDependencies` 的差別在建置結果上不明顯，但對**發布套件**的人很關鍵：放錯位置，使用者安裝你的套件時就會多裝一堆沒必要的東西，或是少裝必要的東西

## 可重現安裝：CI 與團隊協作

「可重現」的意思是：同一份 lockfile，在任何機器上都裝出一樣的結果，關鍵是 CI 要用**嚴格模式**的指令，而不是一般的 `install`：

- **`npm ci`**：嚴格依照 lockfile 安裝，若 `package.json` 與 lockfile 不一致就直接失敗，且會先刪掉既有的 `node_modules`
- **`pnpm install --frozen-lockfile`**：lockfile 需要更新時直接失敗，在 CI 環境中 pnpm 預設就是這個行為
- **`yarn install --immutable`**：Yarn Berry 的對應寫法，Yarn Classic 要用 `--frozen-lockfile`，誤用 `--immutable` 不會報錯，它會忽略這個參數、照樣更新 lockfile

一般的 `install` 在 lockfile 過時時會悄悄更新它，CI 因此可能裝到和開發者機器不同的版本，這正是「我這邊可以跑」的來源之一

另一個團隊協作的坑：**同一個專案只用一種套件管理器**，混用會產生多份互相不同步的 lockfile，可以在 `package.json` 宣告使用的工具與版本：

```json
{
  "packageManager": "pnpm@12.30.1"
}
```

用 Corepack 啟用後，執行 `pnpm` 時會自動使用宣告的版本：

```bash
npm install -g corepack   # Node.js 25 起不再內附，24 以前可以略過
corepack enable
```

已經裝了 pnpm 10 以上的話，它本身也會讀 `packageManager` 並切換到宣告的版本，不一定需要 Corepack

## 供應鏈安全

依賴樹裡有上千個你沒讀過的套件，這就是供應鏈攻擊的入口，實務上有四個防線：

- **審視 lockfile 的變更**：Pull Request 裡 lockfile 出現不認識的新套件或來源網址改變，要當成需要審查的程式碼
- **控制生命週期腳本**：套件可以宣告 `postinstall` 在安裝時執行任意指令，npm 11 以前預設會執行，可以用 `npm install --ignore-scripts` 關閉，npm 12 起預設封鎖依賴套件的腳本，用 `npm approve-scripts` 放行需要的套件，pnpm 10 起預設也不執行，pnpm 11 起在 `pnpm-workspace.yaml` 的 `allowBuilds` 逐一標明允許或拒絕（pnpm 10 的設定是 `onlyBuiltDependencies`），有腳本還沒審核時安裝會直接失敗
- **定期檢查已知漏洞**：`npm audit` 或 `pnpm audit`，並把它納入 CI，但要有人看結果，否則只是噪音
- **鎖定並定期升級**：lockfile 讓版本不會自己漂移，但鎖住不等於安全，已知漏洞要靠升級修掉，做法見下面的升級節奏

### 公司內部套件：綁定來源，權杖不進版控

團隊開始共用元件或型別時，套件通常放在私有 registry（GitHub Packages、Azure Artifacts、Google Artifact Registry 等），這裡有兩個常見錯誤

第一個是**沒有綁定來源**，假設內部套件叫 `acme-ui`，沒有 scope，也沒有指定從哪裡下載，那麼設定漏掉的那台機器會去 npmjs.org 找同名套件，只要有人先在公開 registry 註冊這個名字，裝到的就是他的程式碼，這種攻擊叫依賴混淆（dependency confusion），防法是內部套件一律用 scope，並在專案的 `.npmrc` 把整個 scope 綁到私有來源：

```ini
@acme:registry=https://npm.acme.example/
```

這個檔案只有網址，可以提交，同時在 npmjs.org 把 `@acme` 這個組織名稱也註冊下來，設定漏掉時就只會安裝失敗，不會裝到別人的套件

第二個是**把權杖寫進會提交的 `.npmrc`**，權杖應該放在使用者層級的設定，本機用登入指令，CI 則在安裝前從機密變數寫入：

```bash
# 本機，登入一次
pnpm login --registry=https://npm.acme.example/ --scope=@acme

# CI，NPM_TOKEN 來自平台的機密變數
pnpm config set "//npm.acme.example/:_authToken" "$NPM_TOKEN"
```

網路上常見的寫法是在專案的 `.npmrc` 放 `//npm.acme.example/:_authToken=${NPM_TOKEN}`，npm 仍然支援，pnpm 從 10.34.2 與 11.5.3 起會忽略專案設定檔裡的這種變數，原因是惡意的 repo 可以改掉網址，把 CI 的權杖送到自己的伺服器（[官方說明](https://pnpm.io/blog/2026/06/11/env-variables-in-repository-npmrc)），升級 pnpm 後突然拿到 401，先檢查這裡

CI 的權杖只給讀取權限，平台能發短效權杖就用短效的，例如 GitHub Actions 每次執行自動產生的 `GITHUB_TOKEN`，外洩時的影響比一把長期有效的權杖小得多

## 升級節奏：小步、定期、有測試把關

鎖定版本之後最常見的結局有兩種，一種是再也不升級，累積兩三年後一次跨好幾個主版本；另一種是開了自動更新，每天冒出十幾個 PR，最後沒人看，解法是依風險分級，讓小更新自己走完，把人的時間留給大更新：

| 更新 | 頻率 | 誰來處理 |
| --- | --- | --- |
| 安全修補 | 發現就處理 | 測試通過後盡快合併，不等固定排程 |
| 修訂號 | 每週一批 | 測試通過就自動合併 |
| 次版本 | 每週一批 | 併成一個 PR，有人看過 changelog 再合併 |
| 主版本、0.x 的次版本 | 一次一個 | 單獨開 PR，照遷移指南改 |

這套流程可以交給 Renovate，設定檔 `renovate.json` 大致如下：

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["config:recommended", "schedule:weekly"],
  "minimumReleaseAge": "7 days",
  "packageRules": [
    {
      "matchUpdateTypes": ["minor"],
      "matchCurrentVersion": "!/^0/",
      "groupName": "每週次版本"
    },
    {
      "matchUpdateTypes": ["patch"],
      "matchCurrentVersion": "!/^0/",
      "groupName": "每週修訂號",
      "automerge": true
    }
  ]
}
```

- **等幾天再收新版本**：惡意版本通常在發布後不久就被發現並下架，`minimumReleaseAge` 讓 Renovate 等七天再提出，安全修補預設不受這個等待限制，pnpm 11 起安裝時也有同名的設定，預設擋下發布不到一天的版本，npm 對應的設定是 `min-release-age`，單位是天，預設不啟用
- **自動合併的前提是有測試**：Renovate 預設要等狀態檢查通過才合併，專案沒有任何測試時不要開，先照[前端測試策略](/posts/frontend-testing-strategy/)替關鍵流程補上端對端測試
- **沒人看的 PR 就關掉**：每週的更新連續幾週沒人處理，代表頻率或分組不符合團隊的能力，改成每月一次比放著累積好

Renovate 之外也可以用 GitHub 內建的 Dependabot，它同樣支援分組與等待天數，也支援 pnpm，但沒有內建的自動合併，要另外寫一個 workflow，程式碼都在 GitHub、只需要定期開 PR 的團隊用 Dependabot 最省事，需要自動合併或跨多種平台時再選 Renovate

## 選擇的原則

- **新專案**：pnpm 是不錯的預設，嚴格的結構能提早抓到幽靈依賴，磁碟與安裝時間也有優勢，這個部落格本身就是用 pnpm
- **既有專案**：沿用團隊現在用的，換套件管理器的收益通常抵不過遷移成本與 CI 調整
- **不論用哪個**：lockfile 提交、CI 用嚴格安裝、全專案只用一種、`packageManager` 欄位寫清楚

## 自我檢查

- 能說出 `^1.2.3` 與 `~1.2.3` 的允許範圍差異嗎
- 能解釋什麼是幽靈依賴，以及 pnpm 為什麼能避免它嗎
- 能說明 CI 為什麼要用 `npm ci` 而不是 `npm install` 嗎
- 能分辨 `dependencies`、`devDependencies`、`peerDependencies` 各自的用途嗎
- 能列出至少兩項降低供應鏈風險的做法嗎
- 能說明內部套件為什麼要用 scope 綁定來源，以及權杖該放在哪裡嗎
- 團隊現在的依賴由誰、多久升級一次，說得出來嗎
