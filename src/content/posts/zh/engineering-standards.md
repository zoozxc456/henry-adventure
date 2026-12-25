---
title: 工程團隊規範：Commit、Code Review、Spec 與 ADR
description: "commit 訊息要怎麼寫才能自動產生版本號？PR 一直卡在 Review 怎麼辦？什麼規模的功能需要先寫 Technical Spec，ADR 又記什麼？這篇整理 Conventional Commits、SemVer、Code Review Checklist、CODEOWNERS、Spec 與 ADR 範本，以及小團隊該從哪一項開始，附 commitlint 與寫一份 Spec 的練習"
pubDate: 2026-12-25
tags: [engineering, code-review, devops]
series: architect-handbook
draft: true
seriesOrder: 27
---

「這個欄位為什麼不能是空的」，翻 Git 歷史，看到的是 `update`、`fix bug`、`修正`，寫的人已經離職，於是沒有人敢動它，一個系統好不好維護，有一半取決於程式碼以外的東西：改動有沒有說明原因、有沒有第二個人看過、當初為什麼選這個做法，這篇談怎麼用最少的規範把這三件事留下來，也是架構師修煉手冊的最後一篇

## What：四樣東西各自留下什麼

| 工具 | 留下什麼 | 多久看一次 |
| --- | --- | --- |
| Commit 訊息 | 這一次改了什麼、為什麼 | 追查問題時 |
| Code Review | 至少兩個人懂這段程式 | 每個 PR |
| Technical Spec | 動手之前的設計與取捨 | 開發期間 |
| ADR | 影響長遠的決定與當時的理由 | 有人想推翻它時 |

不要一次全部上路，規範一多，大家會先學會怎麼繞過去，建議的順序是照「能不能自動執行」排：

1. **第一週**：分支保護、必須通過 CI、Formatter 與 Linter，工具擋下來的，不會有人覺得是針對他
2. **第一個月**：Conventional Commits，只檢查 PR 標題，合併時用 Squash，個人分支上的 commit 隨便寫也沒關係
3. **第二個月**：PR 大小與回應時間的約定，先量現況再訂數字
4. **需要時才寫**：Spec 與 ADR，等第一次出現「做完才發現方向錯了」或「沒人記得為什麼」再導入，大家才知道它在解決什麼

## How：Commit 與版本號

**Conventional Commits** 讓 Commit 歷史可讀、可自動化（這個系列每一批文章的 commit 也是這樣寫的）：

```txt
<type>(<scope>): <subject>

<body>

<footer>
```

```txt
feat(order): 新增出貨前取消訂單的 API

使用者可在訂單狀態為「待出貨」時取消訂單，系統自動退回已折抵的點數

Closes #482
BREAKING CHANGE: GET /v1/orders/{id} 的回應移除 legacy_status 欄位
```

| type | 用途 | 對版本號的影響 |
| --- | --- | --- |
| `feat` | 新功能 | MINOR |
| `fix` | 修正錯誤 | PATCH |
| `perf` | 效能改善 | 依團隊設定（常見為 PATCH） |
| `refactor` | 重構，不改變外部行為 | 無 |
| `docs`、`test`、`style` | 文件、測試、格式調整 | 無 |
| `build`、`ci`、`chore` | 建置、CI 設定、雜項維護 | 無 |
| 任何 type 加上 `!` 或 footer 寫 `BREAKING CHANGE:` | 不相容變更 | MAJOR |

Conventional Commits 規格本身只定義了 `feat`、`fix` 與 `BREAKING CHANGE`，其他 type 來自廣泛使用的 `@commitlint/config-conventional`（源自 Angular 慣例），好的 commit 訊息原則：subject 用祈使語氣描述「做了什麼」，body 說明「為什麼」，一個 commit 只做一件事，方便 revert 與 cherry-pick

**SemVer** 是 `MAJOR.MINOR.PATCH`：不相容變更升 MAJOR、向下相容的新功能升 MINOR、向下相容的修正升 PATCH，有了 Conventional Commits，就能由工具自動決定下一個版本號並產生 Changelog，常見工具有 release-please、semantic-release、Changesets，發布流程如何接進 Pipeline 見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

## How：Code Review

**Code Review 流程**：作者先自我審查並寫 PR 描述（背景、做法、測試方式）、開 PR 觸發 Lint 與測試與安全掃描、CODEOWNERS 自動指派 Reviewer、Reviewer 依 Checklist 審查並把 Blocking 與 Nit 分開標示、作者修正、Approve、Squash Merge（PR 標題即 Conventional Commit）

PR 盡量控制在數百行以內、只做一件事，大型 PR 的審查品質會急遽下降，Reviewer 傾向「看起來沒問題就過」，大功能請拆成多個可獨立合併的小 PR，搭配 Feature Flag 控制上線時機

| 面向 | 檢查重點 |
| --- | --- |
| 正確性 | 是否滿足需求？邊界條件、空值、併發、錯誤處理有沒有考慮？ |
| 安全性 | 輸入驗證、SQL Injection、權限檢查、機密有沒有寫死在程式碼或日誌中 |
| 測試 | 新邏輯有對應測試嗎？測試能在邏輯錯誤時真的失敗嗎？ |
| 可觀測性 | 關鍵路徑有沒有日誌、指標、Trace？錯誤訊息足以排查嗎？ |
| 效能 | N+1 查詢、迴圈內呼叫外部服務、缺少索引、無上限的查詢 |
| 可讀性與命名 | 命名表達意圖、函式職責單一、沒有不必要的複雜度 |
| 相容性 | API 與 Schema 變更是否向下相容？Migration 能否回滾？ |

可讀性與壞味道的辨識見 [用 5W1H 看 Code Smells](/posts/code-smells-5w1h/)，設計層面的審查原則見 [應用程式架構](/posts/software-architecture-patterns/)，Review 的禮儀與 SLA 有四條：

- **對事不對人**：用提問取代命令，「這裡如果 user 為 null 會發生什麼事」優於「你沒處理 null」
- **標示嚴重度**：用 `Blocking:`、`Suggestion:`、`Nit:` 前綴，讓作者知道哪些必須改
- **約定回應時間**：例如工作時間內 4 小時內給第一次回應、1 個工作天內完成審查，避免 PR 卡住造成大量 Merge Conflict
- **風格交給工具**：格式與排版由 Formatter 與 Linter 在 CI 自動處理，人只專注在邏輯與設計

`.github/CODEOWNERS`（GitLab 也支援類似機制）把檔案路徑對應到審查者：

```txt
# 預設：所有檔案由後端團隊審查
*                       @my-org/backend

# 後面出現的規則優先權較高
/infra/                 @my-org/platform
/.github/workflows/     @my-org/platform
/src/payment/           @my-org/payment-team @my-org/security
*.sql                   @my-org/dba
```

分支保護（GitHub Branch Protection 或 Rulesets）建議：禁止直接 push 到 `main`、至少 1 位（核心模組 2 位）Approve 並要求 Code Owners 審查、必須通過指定的 CI 檢查、有新 commit 推上來時舊的 Approve 自動失效、禁止 Force Push 與刪除受保護分支

## How：動手之前先寫 Technical Spec

**Technical Spec** 在預估超過一到兩週的工作量、跨團隊、涉及資料結構或對外 API 變更、或有多個可行方案需要取捨時要寫，目的是在寫程式之前，用最便宜的方式（文字）找出錯誤：

```markdown
# [功能名稱] Technical Spec

- 作者 / 審查者 / 狀態（Draft → In Review → Approved → Implemented）/ 最後更新日期

## 1. 背景（Context）
為什麼要做？現況的問題是什麼？附上數字或使用者回饋

## 2. 目標與非目標（Goals / Non-Goals）
- 目標：可量測的結果（例如：匯出 10 萬筆訂單的時間 < 30 秒）
- 非目標：這次明確不做的事，避免範圍蔓延

## 3. 提案設計（Proposal）
架構圖、資料流、API 定義、資料表變更、關鍵演算法

## 4. 替代方案（Alternatives Considered）
至少列出一個替代方案，以及不採用的原因

## 5. 風險與緩解（Risks & Mitigations）
效能、安全、資料一致性、依賴服務、維運成本

## 6. 上線計畫（Rollout Plan）
Feature Flag、漸進式發布比例、資料遷移步驟、回滾方式

## 7. 監控與成功指標（Metrics）
上線後看哪些指標判斷成功？告警條件是什麼？

## 8. 未決問題（Open Questions）
```

> Spec 的審查重點是「替代方案」與「非目標」：沒有替代方案的 Spec 通常代表作者還沒認真思考取捨，沒有非目標的 Spec 則會在實作過程中不斷膨脹，Spec 審查通過後，把連結放進每個相關 PR 的描述，Reviewer 才能對照設計意圖審查程式碼

## How：用 ADR 記住為什麼

**ADR（Architecture Decision Record）** 記錄「為什麼這樣決定」，Spec 描述要怎麼做，每個關鍵架構決策一份短文件，存放在程式碼庫中（例如 `docs/adr/`），一旦接受就不修改，決策改變則新增一份 ADR 取代舊的：

```markdown
# ADR-0007：訂單事件改用 Kafka 取代 RabbitMQ

- 狀態：Accepted（取代 ADR-0003）
- 日期：2026-11-06

## Context
訂單事件需要被多個下游服務重複消費，並支援事件重播（Replay）……

## Decision
採用 Kafka，Topic 依訂單 ID 分區以保證同一訂單的事件順序……

## Consequences
- 正面：可重播事件、下游新增消費者不影響上游
- 負面：團隊需要學習 Kafka 維運，需新增監控 Consumer Lag
```

## Lab 1：用 commitlint 擋下不合規的 commit

需要 Node.js 22.12 以上（commitlint 21 的最低要求）與 git：

```bash
mkdir commit-demo && cd commit-demo
git init
npm init -y
echo "node_modules" > .gitignore

npm install --save-dev @commitlint/cli @commitlint/config-conventional husky
echo "export default { extends: ['@commitlint/config-conventional'] };" > commitlint.config.mjs

# 初始化 husky（會新增 .husky/ 目錄與 package.json 的 prepare script）
npx husky init
rm .husky/pre-commit     # husky init 預設產生的 pre-commit 會跑 npm test，本 Lab 不需要
echo "npx --no -- commitlint --edit \$1" > .husky/commit-msg
```

```bash
git add -A
git commit -m "update stuff"
```

預期被擋下，輸出類似：

```txt
⧗   input: update stuff
✖   subject may not be empty [subject-empty]
✖   type may not be empty [type-empty]

✖   found 2 problems, 0 warnings
```

```bash
git commit -m "chore: initialize project with commitlint"   # 預期成功
git log --oneline
```

本機 hook 可以被 `git commit --no-verify` 略過，所以團隊專案還應在 CI 對 PR 標題或 commit 再檢查一次，才是真正的強制，做完後 `cd .. && rm -rf commit-demo` 清理

## Lab 2：為小功能填寫 Technical Spec

用上面的範本為「後台訂單匯出 CSV」寫一份一頁以內的 Spec，至少要完成：

1. **目標與非目標**：例如「目標：10 萬筆訂單匯出小於 30 秒，非目標：本次不支援 Excel 格式、不做排程匯出」
2. **提案設計**：同步下載與非同步產生檔案後通知下載，畫出資料流
3. **替代方案**：至少一個（例如直接查詢主庫與讀取 Replica）以及不採用的理由
4. **風險**：大量匯出拖垮主庫、個資外洩（需權限控管與稽核日誌）
5. **上線計畫與指標**：Feature Flag 先開給內部帳號，監控匯出耗時與 DB 負載

自我檢查：把 Spec 交給一位沒參與討論的同事，他能否在 10 分鐘內說出「要做什麼、不做什麼、為什麼選這個做法」

## 常見陷阱

- **把 Review 當成把關**：只有資深工程師能 Approve，他就成了瓶頸，也沒有人學會看別人的程式，核心模組指定 Code Owner 就好，其他由同組互相看
- **用規範取代對話**：來回三輪還談不攏，直接講五分鐘的話，再把結論寫回 PR
- **Spec 寫完就不管**：實作時改了方向卻沒有回頭更新，之後看的人會被誤導，改動大就更新，結案時標上 Implemented，之後以程式碼為準
- **ADR 寫成會議記錄**：只要一頁，寫清楚當時的限制與放棄了什麼，限制改變時，後人才知道可以重新決定
- **例外沒有出口**：半夜搶修一定會有人想跳過流程，事先說好可以怎麼跳過、隔天要補什麼，比假裝不會發生好

## 自我檢查

**知識**

- 為什麼合併策略用 Squash 時，要檢查的是 PR 標題，而不是分支上的每一個 commit？
- Technical Spec 和 ADR 都在記錄設計，差別在哪裡？哪一種寫完之後不應該再修改？

**技能**

- 為一個現有專案加上 commitlint、CODEOWNERS 與分支保護，並設定以 release-please 或 semantic-release 自動產生 Changelog
- 挑一個團隊裡「大家都知道但沒寫下來」的決定，補一份 ADR，包含當時沒選的方案

**情境**

- 你剛接手一個五人團隊，PR 平均要等三天才有人看，每個 PR 上千行，每週至少一次因為漏看而出包，說明你第一個月只改哪兩件事、怎麼量測有沒有效，以及怎麼面對「流程太多，沒時間」的反應

## 重點整理

- **導入順序**：先做工具能自動執行的，再談約定，Spec 與 ADR 等痛點出現再導入
- **Commit**：Conventional Commits 加 commitlint，讓版本號與 Changelog 自動產生，合併用 Squash 時檢查 PR 標題
- **Code Review**：小 PR、Checklist、標示嚴重度、約定回應時間，風格交給工具
- **文件**：重大設計先寫 Spec，重點在替代方案與非目標，關鍵決策以 ADR 留下當時的限制，之後不改只取代

參考：[Conventional Commits](https://www.conventionalcommits.org/)、[commitlint](https://commitlint.js.org/)、[Semantic Versioning](https://semver.org/)、[Google Engineering Practices：Code Review](https://google.github.io/eng-practices/review/)、[GitHub CODEOWNERS](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)、[Architecture Decision Records](https://adr.github.io/)

架構師修煉手冊到這裡結束，從 Linux 與網路、容器與訊息佇列、資料庫，到 Kubernetes、IaC 與可觀測性，再到安全、架構、壓測與災難復原，每一層問的其實是同一個問題：怎麼讓系統在變化與故障中仍然站得住，而最後這一篇談的是讓「人」也站得住，有人離開、有人加入，系統還是有人看得懂，不必從頭讀到尾，挑手上正在痛的那一篇開始就好，想從頭走一遍的話，起點在 [Linux 系統與 CLI 自動化](/posts/linux-cli-automation/)
