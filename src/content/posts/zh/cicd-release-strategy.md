---
title: CI/CD 流水線與發布策略：從 GitHub Actions、分支策略到藍綠與金絲雀
description: "程式碼合併之後，怎麼安全又可重複地送上線：釐清 CI 與 Continuous Delivery 與 Continuous Deployment 的邊界，用 GitHub Actions 與 GitLab CI 寫完整流水線，比較 GitFlow 與 GitHub Flow 與 Trunk-based，深入 Rolling、藍綠、金絲雀、資料庫 Expand-and-Contract 與 DORA 指標"
pubDate: 2026-11-06
tags: [cicd, github-actions, devops, deployment]
series: architect-handbook
draft: true
seriesOrder: 14
---

沒有 CI/CD 的團隊通常長這樣：每個人在自己的分支開發好幾週，合併時衝突一大堆（整合地獄），上線靠某位資深工程師手動 SSH 進機器跑一串指令，而且只敢在週五晚上做（上線恐懼），Henry 在 .NET 專案裡看過太多次，CI/CD 的目標就是把「整合」與「部署」變成頻繁、無聊、可重複的日常

## What：CI、Delivery 與 Deployment 的邊界

| 名稱 | 定義 | 上線是否自動 | 前提條件 |
| --- | --- | --- | --- |
| Continuous Integration | 每次推送或合併都自動建置與測試，快速發現整合問題 | 無關 | 自動化測試、主幹經常合併 |
| Continuous Delivery | 每個通過 Pipeline 的版本都隨時可部署，正式上線由人按下按鈕 | ❌ 手動核准 | CI 加自動部署到 Staging 加一鍵上線 |
| Continuous Deployment | 通過所有自動化關卡的變更直接上線，無人工介入 | ✅ 全自動 | 高測試覆蓋、金絲雀與指標閘門、Feature Flag、快速回滾 |

**生產級 Pipeline 的階段**

Commit 或 Merge Request 進來後依序是：Lint 與靜態檢查、Unit 與 Integration Test、Build 映像檔、安全掃描（SAST、依賴、映像檔）、Push 到 Registry 並以 digest 標記、部署 Staging、Smoke Test 與 E2E、人工核准或指標閘門、部署 Production（藍綠或金絲雀）、上線後驗證錯誤率與延遲，閘門失敗就停止並通知

| 階段 | 目的 | 設計原則 |
| --- | --- | --- |
| Lint、靜態檢查 | 最便宜地擋掉格式與明顯錯誤 | 放最前面，幾十秒內給回饋 |
| Test | 確認行為正確 | 單元測試要快，整合測試可平行化 |
| Build | 產出不可變的 Artifact（映像檔、二進位檔） | **只建置一次**，之後各環境共用 |
| Scan | 找出漏洞與機密外洩 | 高風險漏洞讓 Pipeline 失敗（見 [DevSecOps 應用與容器安全](/posts/devsecops-container-security/)） |
| Push | 存入 Registry | 以 commit SHA 標籤加 digest 追蹤，不依賴 `latest` |
| Deploy、Verify | 送到環境並驗證 | 先 Staging 再 Production，部署後自動 Smoke Test |

**Build Once, Deploy Many**

- 映像檔的 **tag 是可變的**（同一個 `v1.2.0` 可以被重新推送覆蓋），**digest（`sha256:...`）才是不可變的**
- 正確做法：CI 建置一次、取得 digest，Staging 與 Production 都部署 `image@sha256:...`，環境差異放在設定（環境變數、ConfigMap、Secret），不放進映像檔
- 好處：Production 跑的就是 Staging 測過的「同一個位元組」，排除重新建置時依賴版本漂移的風險

> 常見反模式：在每個環境的部署 Job 裡各自 `docker build`，或在映像檔中寫死環境設定（例如 `ENV API_URL=https://prod...`），這會讓 Staging 的測試結果無法代表 Production，也讓回滾變得不可靠

## How：GitHub Actions

| 概念 | 說明 |
| --- | --- |
| Workflow | `.github/workflows/*.yml`，由事件觸發（`push`、`pull_request`、`workflow_dispatch`、`schedule`） |
| Job | 在一台 Runner 上執行的一組步驟，Job 之間預設平行，用 `needs` 建立依賴 |
| Step | 執行 shell 指令（`run`）或呼叫 Action（`uses`） |
| Runner | GitHub 代管（如 `ubuntu-24.04`）或自架 |
| Environment | 部署目標（staging、production），可設定審核者、等待時間、專屬 Secret |
| `GITHUB_TOKEN` | 每次執行自動產生的短期權杖，權限由 `permissions` 控制 |

完整 Workflow：測試、建置、推送 GHCR、分環境部署：

```yaml
# .github/workflows/ci-cd.yml
name: ci-cd

on:
  push:
    branches: [main]
  pull_request:

# 同一個 PR 有新 commit 時，取消舊的執行，節省 Runner 時間
concurrency:
  group: ci-${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

# 預設最小權限，各 Job 再個別放寬
permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-24.04
    strategy:
      fail-fast: false
      matrix:
        node: [22, 24]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ matrix.node }}
          cache: npm
      - run: npm ci
      - run: npm run lint
      - run: npm test

  build:
    needs: test
    if: github.event_name == 'push'
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      packages: write
    outputs:
      image: ${{ steps.meta.outputs.image }}
      digest: ${{ steps.push.outputs.digest }}
    steps:
      - uses: actions/checkout@v4

      # GHCR 的映像檔名稱必須全小寫，但 github.repository 可能含大寫
      - id: meta
        run: echo "image=ghcr.io/${GITHUB_REPOSITORY,,}" >> "$GITHUB_OUTPUT"

      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - id: push
        uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: ${{ steps.meta.outputs.image }}:sha-${{ github.sha }}
          cache-from: type=gha
          cache-to: type=gha,mode=max

  deploy-staging:
    needs: build
    runs-on: ubuntu-24.04
    environment:
      name: staging
      url: https://staging.example.com
    steps:
      - uses: actions/checkout@v4
      - run: ./scripts/deploy.sh staging "${{ needs.build.outputs.image }}@${{ needs.build.outputs.digest }}"
      - run: curl -fsS --retry 5 --retry-delay 5 https://staging.example.com/healthz

  deploy-production:
    needs: [build, deploy-staging]
    runs-on: ubuntu-24.04
    environment:
      name: production
      url: https://www.example.com
    # 部署不可中途取消，同時間只允許一個 Production 部署
    concurrency:
      group: deploy-production
      cancel-in-progress: false
    steps:
      - uses: actions/checkout@v4
      - run: ./scripts/deploy.sh production "${{ needs.build.outputs.image }}@${{ needs.build.outputs.digest }}"
```

設計重點：

1. **`concurrency`**：PR 上的舊執行會被取消，Production 部署另設群組且 `cancel-in-progress: false`，避免部署做到一半被新的推送打斷
2. **`permissions`**：預設只給 `contents: read`，只有 `build` Job 拿到 `packages: write`，降低權杖外洩時的爆炸半徑
3. **`matrix`**：同時在兩個 Node.js 版本測試，`fail-fast: false` 讓一個版本失敗時仍看得到另一個版本的結果
4. **快取**：`setup-node` 的 `cache: npm` 快取依賴下載，`build-push-action` 的 `type=gha` 快取 Docker 層
5. **Build Once**：部署 Job 只拿 `build` 輸出的 `image@digest`，不重新建置
6. **Environment**：在 Repo Settings 的 Environments 為 `production` 設 Required reviewers，Job 會停在「等待核准」，Environment 專屬的 Secret 也只有該 Job 拿得到（私有 Repo 的可用功能依 GitHub 方案而定）

換成 .NET 專案，測試那一段只要把 Node 的三行換成 SDK 版本與 `dotnet` 指令，其他結構完全不用動：

```yaml
      - uses: actions/setup-dotnet@v4
        with:
          dotnet-version: 10.0.x
      - run: dotnet restore --locked-mode
      - run: dotnet build --no-restore -c Release
      - run: dotnet test --no-build -c Release
```

**OIDC：告別長期雲端金鑰**

把 `AWS_ACCESS_KEY_ID` 這類長期金鑰存成 Secret，一旦外洩就能被無限期使用，GitHub Actions 支援 **OIDC**：Job 向 GitHub 取得一張短期的身分權杖（JWT），雲端驗證權杖中的 Repo、分支、Environment 後，發給幾分鐘到一小時效期的臨時憑證：

```yaml
  deploy-production:
    runs-on: ubuntu-24.04
    environment: production
    permissions:
      id-token: write     # 允許向 GitHub 申請 OIDC 權杖
      contents: read
    steps:
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::123456789012:role/github-deploy-production
          aws-region: ap-northeast-1
      - run: aws sts get-caller-identity
```

雲端 IAM Role 的信任政策要**限制 `sub` 條件**，例如只允許 `repo:my-org/my-app:environment:production`，否則任何能觸發 Workflow 的分支都能扮演這個角色，GCP（Workload Identity Federation）與 Azure（Federated Credentials）是相同概念

**供應鏈安全：釘選第三方 Action**

```yaml
# ❌ tag 可以被維護者（或入侵者）移動到另一個 commit
- uses: some-org/some-action@v2

# ✅ 釘選 40 字元的完整 commit SHA，並以註解標示對應版本
- uses: some-org/some-action@<40-char-commit-sha> # v2.3.1
```

> 真實事件：2025 年 3 月，廣泛使用的 `tj-actions/changed-files` 遭入侵，攻擊者把既有的版本 tag 改指向惡意 commit，導致大量 Workflow 把 Secret 印進建置日誌（CVE-2025-30066），事件期間以 tag 引用該 Action 的專案都可能受影響，**釘選完整 SHA 的專案不受影響**，建議搭配 Dependabot 或 Renovate 自動提出 SHA 更新 PR，並在組織層級限制可使用的 Action 來源

其他必做的強化：

- **`pull_request_target`**：會以「目標分支」的權限與 Secret 執行，**絕不要在其中 checkout 並執行 Fork PR 的程式碼**
- **指令注入**：不要把未經處理的 `${{ github.event.pull_request.title }}` 這類使用者可控內容直接塞進 `run:`，先放進 `env:` 再用 `"$VAR"` 引用
- **自架 Runner**：不要用在公開 Repo，任何人開 PR 都可能在你的機器上執行程式碼

## How：GitLab CI 與概念對照

```yaml
# .gitlab-ci.yml
stages: [test, build, deploy]

# 只在 MR 與預設分支建立 Pipeline，避免重複執行
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH

variables:
  IMAGE: $CI_REGISTRY_IMAGE:sha-$CI_COMMIT_SHA

test:
  stage: test
  image: node:22
  cache:
    key:
      files: [package-lock.json]
    paths: [.npm/]
  script:
    - npm ci --cache .npm --prefer-offline
    - npm run lint
    - npm test

build:
  stage: build
  image: docker:27
  services: [docker:27-dind]
  variables:
    DOCKER_TLS_CERTDIR: "/certs"
  needs: [test]
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - echo "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"
    - docker build -t "$IMAGE" .
    - docker push "$IMAGE"

deploy_staging:
  stage: deploy
  needs: [build]
  environment:
    name: staging
    url: https://staging.example.com
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - ./scripts/deploy.sh staging "$IMAGE"

deploy_production:
  stage: deploy
  needs: [deploy_staging]
  environment:
    name: production
    url: https://www.example.com
  resource_group: production
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
      when: manual
  script:
    - ./scripts/deploy.sh production "$IMAGE"
```

- **`rules`**：取代舊的 `only` 與 `except`，決定 Job 是否加入 Pipeline，`when: manual` 讓 Production 需要手動按下執行
- **`needs`**：建立 DAG，Job 一旦依賴完成就開始，不必等整個 stage 結束
- **`resource_group`**：同一時間只有一個 Production 部署在跑，等同 GitHub 的 `concurrency`
- **Docker-in-Docker**：`docker:dind` 服務需要 Runner 以 privileged 模式執行，無法開 privileged 時可改用 Kaniko 或 Buildah 這類無 daemon 的建置工具

| 比較 | cache | artifacts |
| --- | --- | --- |
| 用途 | 加速：重複下載的依賴（`node_modules`、`.npm`、`~/.m2`） | 傳遞：Job 的產出（編譯結果、測試報告、覆蓋率） |
| 保證性 | 盡力而為，可能不存在，Job 必須能在沒有 cache 時正常執行 | 保證傳給後續依賴的 Job |
| 生命週期 | 依 key 重用 | 依 `expire_in` 過期，可在 UI 下載 |

**Protected Variables 與環境隔離**

- **Protected**：變數只注入在「受保護的分支或 tag」上執行的 Pipeline，一般 feature 分支拿不到 Production 金鑰
- **Masked**：變數值不會出現在日誌中，仍不等於加密，有權限的人依然能讀取
- **Environment scope**：變數可限定只在 `production` 環境注入
- **OIDC**：GitLab 同樣支援，在 Job 中宣告 `id_tokens:` 取得 JWT，向雲端交換臨時憑證

| 概念 | GitHub Actions | GitLab CI |
| --- | --- | --- |
| 設定檔 | `.github/workflows/*.yml`（可多個） | `.gitlab-ci.yml`（可 `include` 拆分） |
| 觸發條件 | `on:` | `workflow: rules` 加上各 Job 的 `rules` |
| 依賴關係 | `needs` | `stages` 順序加 `needs`（DAG） |
| 可重用元件 | Marketplace Action、Reusable Workflow | `include`、CI/CD Components、`extends` |
| 並行控制 | `concurrency` | `resource_group`、`interruptible` |
| 手動核准 | Environment Required reviewers | `when: manual` 搭配 Protected Environment |
| 機密 | Secrets（Repo、Environment、Org） | CI/CD Variables（Protected、Masked、Scoped） |
| 內建 Registry | GHCR（`ghcr.io`） | GitLab Container Registry（`$CI_REGISTRY`） |
| 執行環境 | GitHub-hosted、Self-hosted Runner | Shared、Group、Project Runner |

## When：GitFlow、GitHub Flow 與 Trunk-based

| 比較項目 | GitFlow | GitHub Flow | Trunk-based |
| --- | --- | --- | --- |
| 長期分支 | `main`、`develop` | `main` | `main`（加可選的 release 分支） |
| 分支壽命 | 數週 | 數天 | 數小時到 1 至 2 天 |
| 合併衝突 | 高 | 中 | 低（小批量） |
| 未完成功能 | 留在 feature 分支 | 留在 feature 分支 | Feature Flag 隱藏 |
| 部署頻率 | 依版本週期 | 每次合併 | 每天多次 |
| 適用情境 | 多版本並行維護、發布週期固定 | 多數 Web 與 SaaS 團隊 | 高成熟度團隊、持續部署 |

- **GitFlow**：分支有 `main`、`develop`、`feature/*`、`release/*`、`hotfix/*`，版本邊界清楚，適合要同時維護多個版本的產品（客戶端安裝軟體、韌體、SDK、需要送審的 App），缺點是分支長命、合併複雜、`develop` 與 `main` 容易漂移，與持續部署天生衝突，原作者在 2020 年替原文加註：持續交付的 Web 應用應考慮更簡單的流程，例如 GitHub Flow
- **GitHub Flow**：只有一條長期分支 `main`，所有變更透過 feature 分支加 Pull Request 進入，`main` 永遠可部署，是 GitFlow 與 Trunk-based 之間的實用折衷
- **Trunk-based**：所有人頻繁（至少每天）把小變更合併進主幹，**尚未完成的功能靠 Feature Flag 隱藏**，而不是靠長命分支隔離，前提是快速且可信的自動化測試、強制 Code Review、主幹壞掉時最優先修復的團隊文化，需要固定版本時可從主幹切 `release/*`，只接受 cherry-pick 的修正

> Feature Flag 本身是技術債，功能全面開放後要排程移除對應的旗標與舊程式路徑，否則程式碼會長滿 if-else，建議每個旗標建立時就記錄負責人與預計移除日期

## How：零停機部署

| 比較項目 | Rolling Update | 藍綠 Blue-Green | 金絲雀 Canary |
| --- | --- | --- | --- |
| 做法 | 逐批以新版替換舊版實例 | 準備完整的新環境（Green），一次把流量從 Blue 切過去 | 先導一小部分流量給新版，觀察指標後逐步放大 |
| 新舊版本並存 | 會（替換期間） | 幾乎不會（瞬間切換） | 會（刻意並存） |
| 額外資源 | 少（`maxSurge` 個） | 雙倍 | 少量 |
| 回滾速度 | 慢（要再滾一次） | 秒級（切回 Blue） | 快（流量歸零） |
| 爆炸半徑 | 已替換的那幾批 | 全部用戶（切換當下） | 只有金絲雀流量的用戶 |
| 適用情境 | 一般服務、K8s 預設 | 需要快速回滾、可負擔雙倍資源 | 高流量、高風險變更、需以真實流量驗證 |

**Rolling Update** 是 Kubernetes Deployment 的預設策略（見 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/)），以兩個參數控制節奏：

```yaml
strategy:
  type: RollingUpdate
  rollingUpdate:
    maxSurge: 25%        # 最多可以多開幾個新 Pod
    maxUnavailable: 0    # 替換期間不允許可用 Pod 數低於期望值
```

搭配正確的 `readinessProbe`，新 Pod 就緒後才會接流量，搭配 `preStop` 等待與優雅關閉，舊 Pod 才不會砍掉處理中的請求

**藍綠部署**的流程：

1. Blue（v1）正在服務所有流量
2. 把 v2 部署到 Green，用內部網址跑 Smoke Test 與 E2E 測試，此時沒有真實用戶
3. 在負載平衡層把流量從 Blue 切到 Green（Nginx upstream、K8s Service selector、DNS 權重、雲端 LB Target Group）
4. 觀察一段時間，有問題就切回 Blue，沒問題就把 Blue 留作下一次部署的目標

注意事項：兩套環境通常共用同一個資料庫，所以 v1 與 v2 必須同時能正確讀寫同一份 Schema（見下一節），切換的瞬間，長連線（WebSocket、gRPC streaming）與處理中的請求要有優雅結束機制，若以 DNS 切換，受 TTL 與客戶端快取影響並不即時，負載平衡層切換才是秒級

**金絲雀發布**是 v2 先接 10% 流量，檢查錯誤率與延遲是否在門檻內，是就放大到 50%，指標持續正常再到 100% 並讓 v1 下線，任何一關失敗就自動回滾、流量歸零回到 v1

| 層級 | 做法 | 精準度 |
| --- | --- | --- |
| Nginx | `upstream` 中以 `weight` 分配（見 Lab） | 依請求比例，簡單 |
| K8s 副本數 | 新舊 Deployment 各自的 Pod 數比例 | 粗糙（10 個 Pod 只能做到 10% 級距） |
| Ingress、Gateway API | 以權重路由到不同 Service | 依請求比例 |
| Service Mesh（Istio、Linkerd） | VirtualService 或 HTTPRoute 權重，甚至依 Header 導流 | 精準，可指定特定用戶群 |

Argo Rollouts 把金絲雀步驟寫成宣告式設定：

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: api
spec:
  replicas: 10
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      containers:
        - name: api
          image: ghcr.io/acme/api@sha256:0123abcd...
  strategy:
    canary:
      steps:
        - setWeight: 10
        - pause: {duration: 5m}
        - analysis:
            templates:
              - templateName: success-rate
        - setWeight: 50
        - pause: {duration: 10m}
        - analysis:
            templates:
              - templateName: success-rate
```

沒有設定 Traffic Router（Ingress 或 Mesh）時，Argo Rollouts 以 Pod 副本數近似 `setWeight` 的比例，接上 Nginx Ingress、Istio 或 Gateway API 後才能做到精準的請求比例

## How：資料庫遷移相容性與自動回滾

藍綠與金絲雀都意味著「新舊兩個版本同時連著同一個資料庫」，如果 v2 一上線就把欄位 `name` 改名成 `full_name`，還在跑的 v1 會立刻報錯，更糟的是一旦遷移不可逆，回滾程式碼也救不回來，解法是 **Expand-and-Contract**，以「把 `users.name` 改名為 `full_name`」為例，拆成多次各自可回滾的部署：

| 階段 | 資料庫變更 | 應用程式行為 | 可否回滾到上一版 |
| --- | --- | --- | --- |
| 1. Expand | 新增可為 NULL 的 `full_name` 欄位 | 不變，舊版完全不受影響 | ✅ |
| 2. 雙寫 | 無 | 新版同時寫 `name` 與 `full_name`，仍讀 `name` | ✅ |
| 3. 回填 | 分批把舊資料複製到 `full_name` | 無 | ✅ |
| 4. 切換讀取 | 無 | 改讀 `full_name`，仍雙寫 | ✅ |
| 5. Contract | 確認無人使用後刪除 `name` | 只寫 `full_name` | ⚠️ 刪欄位前務必確認所有舊版已下線 |

- 遷移與程式部署分開進行，遷移一律「先加、後刪」
- 大表加索引用 `CREATE INDEX CONCURRENTLY`，回填分批進行，避免長時間鎖表（PostgreSQL 細節見 [效能調優與連線管理](/posts/postgresql-performance/)）
- 破壞性變更（刪欄位、改型別）永遠延後到至少一個完整發布週期之後
- EF Core 的 Migration 預設是一次性套用，要做 Expand-and-Contract 就得把一個 Migration 拆成多個、分別跟著不同版本發布，做法是 Migration 單獨一個 Pipeline Job，且永遠先於程式部署

部署後驗證要看使用者實際感受到的指標，不是「Pod 有沒有起來」：

| 閘門指標 | 範例門檻 | 資料來源 |
| --- | --- | --- |
| 請求成功率 | 非 5xx 比例大於等於 99% | Prometheus `http_requests_total` |
| 延遲 | p99 小於 500ms | Histogram 指標 |
| 錯誤日誌量 | 每分鐘 ERROR 不超過基準值的 2 倍 | Loki、Elasticsearch |
| 業務指標 | 結帳成功率不低於基準值 | 自訂指標 |

Argo Rollouts 的 `AnalysisTemplate` 用 Prometheus 查詢作為閘門，失敗時自動中止並把流量退回穩定版本：

```yaml
apiVersion: argoproj.io/v1alpha1
kind: AnalysisTemplate
metadata:
  name: success-rate
spec:
  metrics:
    - name: success-rate
      interval: 1m
      count: 5
      failureLimit: 1
      successCondition: result[0] >= 0.99
      provider:
        prometheus:
          address: http://prometheus.monitoring:9090
          query: |
            sum(rate(http_requests_total{app="api",status!~"5.."}[2m]))
            /
            sum(rate(http_requests_total{app="api"}[2m]))
```

指標從哪來、怎麼設計 SLO，見 [可觀測性三要素實戰](/posts/observability-otel/)

> 回滾不是萬靈丹：程式碼回滾得了，資料寫壞了卻回不去，外部副作用（已寄出的信、已呼叫的金流 API）也收不回，高風險變更請同時準備 Feature Flag 這道功能層的關閉開關，它通常比整個版本回滾更快、更精準

## Why：用 DORA 指標衡量交付效能

DORA 研究長期追蹤軟體交付效能，歸納出四個關鍵指標，兩個衡量速度、兩個衡量穩定度：

| 指標 | 衡量什麼 | 怎麼量 |
| --- | --- | --- |
| Deployment Frequency | 多常成功部署到 Production | 每日或每週的 Production 部署次數 |
| Lead Time for Changes | 從 commit 到在 Production 執行要多久 | commit 時間到部署完成時間的中位數 |
| Change Failure Rate | 部署後需要修復（回滾、hotfix）的比例 | 失敗部署數除以總部署數 |
| Time to Restore | 部署造成故障後多久恢復 | 故障發生到恢復的時間，近年報告改稱 Failed Deployment Recovery Time |

- 速度與穩定度並不衝突，研究一再顯示高績效團隊兩者兼具，因為**小批量、頻繁的變更**本身就更容易測試與回滾
- 指標是用來找改善方向的，不是拿來考核個人，一旦變成 KPI，就會出現「把一次部署拆成十次」的數字遊戲
- 這四個數字都能從 CI/CD 平台的部署紀錄、Git 歷史與事件管理系統自動計算

## Lab：GHCR 映像檔流水線 與 Nginx 藍綠、金絲雀切換

Part A 建一個最小的 Node.js 服務，用 GitHub Actions 自動測試、建置並推送映像檔到 GHCR，Part B 在本機（Ubuntu 24.04 加 Docker Engine 與 Compose 外掛）用 Nginx 模擬藍綠切換、金絲雀權重與回滾

**Part A-1：準備專案**

建立一個新的 GitHub Repo（例如 `cicd-lab`），放入以下檔案：

```js
// server.js
const http = require('node:http');

const VERSION = process.env.APP_VERSION || 'dev';

function handler(req, res) {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`hello from ${VERSION}\n`);
}

module.exports = { handler };

if (require.main === module) {
  http.createServer(handler).listen(3000, () => console.log('listening on 3000'));
}
```

```js
// server.test.js
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { handler } = require('./server');

test('GET /healthz returns ok', async () => {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  const res = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(await res.text(), 'ok');

  server.close();
});
```

```json
{
  "name": "cicd-lab",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "lint": "node --check server.js",
    "test": "node --test"
  }
}
```

```dockerfile
FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js ./
USER node
EXPOSE 3000
CMD ["node", "server.js"]
```

```bash
npm install          # 產生 package-lock.json（npm ci 與 setup-node 的快取都需要它）
npm test             # 本機先確認測試通過
docker build -t cicd-lab:local . && docker run --rm -d -p 3000:3000 --name cicd-lab cicd-lab:local
curl -s http://127.0.0.1:3000/healthz    # 預期：ok
docker rm -f cicd-lab
```

**Part A-2：加入 Workflow 並推送**

把前面的 `.github/workflows/ci-cd.yml` 放進 Repo，Lab 中先**刪除 `deploy-staging` 與 `deploy-production` 兩個 Job**（尚未有部署目標），然後推送：

```bash
git add . && git commit -m "ci: add pipeline" && git push origin main
```

預期結果：

- Actions 分頁出現 `ci-cd` 執行，`test` 會以 Node 22 與 24 兩個矩陣平行跑，通過後才執行 `build`
- Repo 首頁右側 Packages 出現 `cicd-lab`，標籤為 `sha-<commit>`
- 開一個 PR 並連續推兩次 commit，第一次的執行會被 `concurrency` 自動取消

```bash
# GHCR 套件預設可能是 private：先用具有 read:packages 權限的 PAT 登入，或在 Package settings 改為 public
docker pull ghcr.io/<owner>/cicd-lab:sha-<commit>
```

**Part B-1：建立藍綠環境**

```txt
bluegreen-lab/
├── compose.yaml
├── switch.sh
└── nginx/
    ├── default.conf
    └── upstream/
        └── active.conf
```

```yaml
# compose.yaml
services:
  blue:
    image: hashicorp/http-echo
    command: ["-listen=:5678", "-text=blue v1"]
  green:
    image: hashicorp/http-echo
    command: ["-listen=:5678", "-text=green v2"]
  nginx:
    image: nginx:stable-alpine
    ports:
      - "8080:80"
    volumes:
      - ./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
      - ./nginx/upstream:/etc/nginx/upstream:ro
    depends_on: [blue, green]
```

```nginx
# nginx/default.conf
upstream app {
    include /etc/nginx/upstream/active.conf;
}

server {
    listen 80;
    location / {
        proxy_pass http://app;
    }
}
```

```nginx
# nginx/upstream/active.conf（初始指向 Blue）
server blue:5678;
```

```bash
#!/usr/bin/env bash
# switch.sh（建立後 chmod +x switch.sh）
# 用法：./switch.sh blue | green | canary <green 權重百分比>
set -Eeuo pipefail

mode="${1:?usage: switch.sh blue|green|canary [weight]}"
weight="${2:-10}"
conf="nginx/upstream/active.conf"

case "$mode" in
  blue)   echo "server blue:5678;"  > "$conf" ;;
  green)  echo "server green:5678;" > "$conf" ;;
  canary) printf 'server blue:5678 weight=%d;\nserver green:5678 weight=%d;\n' \
            "$((100 - weight))" "$weight" > "$conf" ;;
  *) echo "unknown mode: $mode" >&2; exit 1 ;;
esac

# 先驗證設定再 reload：reload 是平滑的，舊 worker 會處理完手上的請求才退出
docker compose exec -T nginx nginx -t
docker compose exec -T nginx nginx -s reload
echo "switched to: $mode"
cat "$conf"
```

統計流量分佈的小工具：

```bash
probe() { for i in $(seq 1 100); do curl -s http://127.0.0.1:8080/; done | sort | uniq -c; }
```

**Part B-2：藍綠切換與回滾**

```bash
docker compose up -d
probe
# 預期：100 blue v1

# 切換前先在內部驗證 Green（模擬 Smoke Test）
docker compose exec -T nginx wget -qO- http://green:5678/
# 預期：green v2

./switch.sh green
probe
# 預期：100 green v2

# 發現問題，秒級回滾
./switch.sh blue
probe
# 預期：100 blue v1
```

**Part B-3：金絲雀發布**

```bash
./switch.sh canary 10
probe
# 預期約為：90 blue v1 / 10 green v2

./switch.sh canary 50
probe
# 預期約為：50 blue v1 / 50 green v2

./switch.sh green        # 指標正常，全量
```

Nginx 的加權輪詢是在每個 worker 內各自計算，實際比例會在目標值附近小幅波動

延伸挑戰：把 `docker compose stop green` 模擬成「新版壞掉」，在 `canary 10` 狀態下觀察 `probe` 結果，Nginx 會把失敗的請求重試到 Blue（`proxy_next_upstream` 預設對連線錯誤生效），所以用戶可能看不到錯誤，但 Nginx 的 error log 會出現大量 upstream 連線失敗，這正是金絲雀需要「指標閘門」而不只是看用戶回報的原因：

```bash
docker compose logs nginx | grep -i "connect() failed" | tail -5
```

**清理**

```bash
docker compose down
cd .. && rm -rf bluegreen-lab
```

GitHub 上的 Lab Repo 與 GHCR 套件請在網頁上自行刪除

> 從 Lab 到生產：`switch.sh` 直接覆寫設定檔再驗證，生產環境應改成「寫入暫存檔、`nginx -t` 驗證、原子性 `mv`、reload」，並把切換動作做成 Pipeline 中的一個 Job，讓每一次切換都有紀錄、可稽核

## 自我檢查

**知識**

- Continuous Delivery 與 Continuous Deployment 的差異是什麼？一個團隊要從前者走向後者，至少需要補上哪些能力？
- 為什麼部署時應該使用映像檔的 digest 而不是 tag？舉出一個使用 tag 會造成 Staging 與 Production 行為不一致的情境
- 藍綠部署與金絲雀發布都會讓新舊版本共用同一個資料庫，以「刪除一個欄位」為例，說明 Expand-and-Contract 要拆成哪幾次部署

**技能**

- 把本文的 Workflow 改為用 OIDC 登入任一雲端（AWS、GCP、Azure），並在雲端端限制只有 `main` 分支的 `production` Environment 能扮演部署角色
- 把 Repo 中所有第三方 Action 改為釘選完整 commit SHA，並設定 Dependabot 自動提出更新 PR

**情境**

- 週五下午，金絲雀版本在 10% 流量下 p99 延遲從 200ms 升到 900ms，但錯誤率正常，產品經理希望「先全量上線，下週再修」，說明你的判斷依據、要先確認哪些指標與日誌，以及如何和產品經理溝通回滾或暫停的決定

## 重點整理

- **Pipeline 設計**：快速回饋放前面（Lint、單元測試），昂貴的檢查平行化，Pipeline 應在 10 分鐘內給出結果，Build Once, Deploy Many，以 digest 推進同一個 Artifact，環境差異只存在於設定，`permissions` 預設唯讀、OIDC 取代長期金鑰、第三方 Action 釘選 SHA
- **分支策略**：沒有多版本維護需求就優先選 GitHub Flow 或 Trunk-based，分支越短命越好，未完成的功能用 Feature Flag 隱藏並記得移除
- **發布策略**：先把 Rolling Update 做對（readiness probe、優雅關閉），再依風險導入藍綠或金絲雀，資料庫變更一律向後相容，以真實使用者指標作為閘門自動回滾，用 DORA 指標追蹤交付效能的趨勢

參考：[GitHub Actions 官方文件](https://docs.github.com/en/actions)、[GitLab CI/CD YAML 語法參考](https://docs.gitlab.com/ci/yaml/)、[Argo Rollouts](https://argoproj.github.io/argo-rollouts/)、[Trunk Based Development](https://trunkbaseddevelopment.com/)、[DORA Research](https://dora.dev/)

上線之後，系統到底健不健康要靠看得見，[下一篇](/posts/observability-otel/)談可觀測性三要素
