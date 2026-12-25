---
title: DevSecOps 應用與容器安全：SAST、越權測試、容器強化與簽章驗證
description: "掃描工具抓不到「A 會員看到 B 會員的訂單」，要怎麼用測試守住？映像檔簽了章，叢集怎麼真的拒絕沒簽的？這篇把安全檢查搬進每天的流程：SAST、DAST、SCA、Secret 與 IaC 掃描的分工、不會什麼都擋的 Quality Gate、ASP.NET Core 的越權整合測試、Non-root 容器與 securityContext，到 Trivy、SBOM、cosign 與 Kyverno 部署時驗簽，附把錯誤示範映像檔強化到可上線的 Lab"
pubDate: 2026-11-06
tags: [devsecops, container, trivy, security]
series: architect-handbook
draft: true
seriesOrder: 21
---

傳統做法是上線前找資安團隊做一次滲透測試，結果往往是問題發現得太晚、修改成本極高、報告一次丟出上百項，最後變成「先上線再說」，Henry 看過最慘的一次是上線前一天才發現基底映像檔是 root 執行加上舊版 OpenSSL，DevSecOps 的核心就是把檢查拆小、自動化，放進開發者已經在用的流程，**越早發現，修復成本越低**，前面三篇處理了[身分與授權](/posts/security-oauth-vault/)、[憑證](/posts/cert-automation/)與[機密](/posts/secrets-management/)，這篇談應用程式與容器這兩道防線

## What：Shift-Left，每一關放什麼檢查

Pipeline 的順序是 Pre-commit（gitleaks、Linter）、Pull Request（SAST、SCA、IaC 掃描）、Build（Trivy 映像檔掃描、產出 SBOM）、Registry（cosign 簽章、持續重掃）、Deploy（Admission Policy 驗證）、Runtime（DAST、Falco、稽核日誌）

| 階段 | 檢查項目 | 代表工具 | 設計重點 |
| --- | --- | --- | --- |
| Pre-commit | Secret、基本 Lint | gitleaks、pre-commit | 必須在幾秒內完成，否則開發者會關掉它 |
| Pull Request | SAST、SCA、IaC | Semgrep、CodeQL、Trivy fs 與 config、Checkov | 只報告這次變更新增的問題（diff-aware） |
| Build | 映像檔漏洞、Secret、設定 | Trivy image | 擋下 HIGH 與 CRITICAL，產出 SBOM |
| Registry | 簽章、持續重掃 | cosign、Registry 內建掃描 | 今天乾淨的映像檔，明天可能出現新 CVE |
| Deploy | 准入控制 | Pod Security Admission、Kyverno、OPA Gatekeeper | 未簽章、以 root 執行的 Pod 直接拒絕 |
| Runtime | 動態測試、行為偵測 | OWASP ZAP、Falco | 對 Staging 做 DAST，生產環境偵測異常行為（如容器內開 shell） |

> 工具不是重點，回饋速度才是，同一個檢查放在 PR 上，開發者還記得脈絡，通常當下就會修，放在每月一次的報告裡，很容易變成排不進 Sprint 的技術債，設計 Pipeline 時先問「這個問題最早可以在哪裡被發現」，整體 Pipeline 的設計見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

## How：SAST 靜態程式碼掃描

SAST（Static Application Security Testing）不執行程式，而是把原始碼解析成語法樹或資料流圖，再用規則找出危險模式，進階工具會做**污點分析**：追蹤「使用者輸入（Source）」是否在未經清理（Sanitizer）的情況下流到「危險函式（Sink）」，沒經過 Sanitizer 就回報，例如 SQL Injection

C# 最常見的就是字串拼 SQL，SAST 會直接指出這一行：

```cs
// ❌ 有漏洞：使用者輸入直接拼進 SQL
var cmd = new NpgsqlCommand($"SELECT * FROM users WHERE name = '{name}'", conn);

// ✅ 修正：參數化查詢，由驅動處理跳脫
var cmd = new NpgsqlCommand("SELECT * FROM users WHERE name = @name", conn);
cmd.Parameters.AddWithValue("name", name);
```

| 工具 | 分析方式 | 優勢 | 限制 |
| --- | --- | --- | --- |
| Semgrep | 規則式樣式比對（開源 CLI 加商業平台） | 規則寫法接近原始碼、速度快、很適合放在 PR | 開源版以單檔分析為主，跨檔資料流需商業版 |
| CodeQL | 把程式碼建成資料庫，再用查詢語言分析 | 資料流與污點追蹤能力強、與 GitHub 原生整合，支援 C# | 分析較慢，私有 repo 需要 GitHub 的進階安全付費方案 |
| SonarQube | 程式碼品質加安全的整合平台 | Quality Gate、技術債與安全熱點集中管理 | 安全規則深度依版本與方案而異 |

```bash
# Semgrep：使用官方規則集掃描目前目錄，有發現就回傳非 0
pipx run semgrep scan --config p/default --error .

# 在 CI 中只掃 PR 變更的部分（需登入 Semgrep 平台時使用 semgrep ci）
semgrep ci
```

SAST 有三個極限：

- **看不到執行期**：不知道正式環境開了 Debug 模式、CORS 設成 `*`、或 WAF 已經擋下某類攻擊
- **不懂商業邏輯**：「使用者 A 可以讀取使用者 B 的訂單」（IDOR、越權）在程式碼層面看起來完全正常
- **誤報**：例如工具不知道某個自訂函式其實是 Sanitizer

誤報的處理流程：確認是真漏洞就修正並補測試，確認是誤報就在程式碼行內標註並寫明理由（例如 Semgrep 的 `# nosemgrep: <rule-id>`），讓 Code Review 看得到，是風險但暫不修就開追蹤單、記錄風險接受者與到期日，不要只在工具介面上按「忽略」

> 不要一次打開所有規則，第一次導入常跑出上千筆結果，團隊會直接放棄，先從高信心、高嚴重度的規則集開始，對既有程式碼建立 Baseline，只要求「新程式碼不能新增問題」，再逐步擴大範圍

## How：DAST 動態應用程式測試

DAST 把應用程式當成黑盒子：先爬取所有頁面與 API，再送出惡意輸入，觀察回應是否出現漏洞特徵，它不需要原始碼所以語言無關，也能發現 SAST 看不到的**部署與設定問題**：缺少安全標頭、Cookie 沒有 `Secure` 與 `HttpOnly`、伺服器版本洩漏、錯誤頁面吐出 Stack Trace

| 模式 | 指令 | 行為 | 適用時機 |
| --- | --- | --- | --- |
| Baseline Scan | `zap-baseline.py` | 爬取後只做**被動**分析，不發送攻擊 payload | 每次部署到 Staging 後自動執行 |
| Full Scan | `zap-full-scan.py` | 爬取加**主動攻擊**（SQLi、XSS 等） | 夜間排程，只對可被破壞的測試環境 |
| API Scan | `zap-api-scan.py` | 匯入 OpenAPI 或 GraphQL 定義後對每個端點做**主動攻擊** | 前後端分離、純 API 服務，同樣只對可被破壞的測試環境 |

```bash
mkdir -p zap-wrk && cd zap-wrk

# Baseline：產生 HTML 報告與規則設定檔範本
docker run --rm -v "$PWD:/zap/wrk:rw" -t ghcr.io/zaproxy/zaproxy:stable \
  zap-baseline.py -t https://staging.example.com -r baseline-report.html -g gen.conf

# API Scan：依 OpenAPI 文件做主動攻擊，加 -S 可改成只做被動分析
docker run --rm -v "$PWD:/zap/wrk:rw" -t ghcr.io/zaproxy/zaproxy:stable \
  zap-api-scan.py -t https://staging.example.com/openapi.json -f openapi -r api-report.html
```

- 結束代碼：`0` 全部通過、`1` 有 FAIL、`2` 只有 WARN、`3` 其他錯誤（例如連不到目標，等於沒掃到），加上 `-I` 可讓 WARN 不導致失敗
- 用 `-g` 產生的設定檔可以把每條規則調成 `IGNORE`、`WARN` 或 `FAIL`，再用 `-c gen.conf` 套用，逐步收緊標準
- 若報告寫不出來，通常是掛載目錄無法被容器內的 `zap` 使用者寫入，調整目錄擁有者即可

> DAST 是真的在攻擊，Full Scan 與 API Scan 都會送出大量惡意請求，可能寫入垃圾資料、觸發寄信、刪除資源，只能對你有權測試、且可以被破壞的環境執行，絕不能對正式環境或第三方網站掃描

DAST 的極限也三條：覆蓋率取決於爬蟲（需要登入的頁面、SPA 動態路由、多步驟流程沒設好認證就走不到）、發現得晚（服務必須先部署起來才能測）、無法指出程式碼位置（只知道某個 URL 的某個參數有 XSS）

| 比較 | SAST | DAST |
| --- | --- | --- |
| 視角 | 白箱：看原始碼 | 黑箱：打正在執行的服務 |
| 時機 | 寫程式、PR 階段 | 部署到測試環境之後 |
| 速度 | 快（秒到分鐘） | 慢（分鐘到小時） |
| 能指出程式碼行數 | ✅ | ❌ |
| 能發現設定與部署問題 | ❌ | ✅ |
| 誤報率 | 較高 | 較低（看到的通常是真的可利用） |
| 受程式語言限制 | 是 | 否 |

## How：用測試守住越權存取

前面兩種掃描都不知道訂單 2 屬於誰，能守住這件事的只有你自己寫的測試，做法是準備兩個使用者、各自一筆資料，用 A 的身分去拿 B 的，用 `Microsoft.AspNetCore.Mvc.Testing` 寫成整合測試之後，每個 PR 都會跑（以下省略 `using`）：

```cs
// OrderAccessTests.cs（xUnit）
public class OrderAccessTests(OrdersApiFactory api) : IClassFixture<OrdersApiFactory>
{
    // 訂單 1 屬於 alice，訂單 2 屬於 bob
    [Theory]
    [InlineData("alice", 1, HttpStatusCode.OK)]
    [InlineData("alice", 2, HttpStatusCode.NotFound)]
    [InlineData("alice", 999, HttpStatusCode.NotFound)]
    public async Task 只能讀到自己的訂單(string user, int orderId, HttpStatusCode expected)
    {
        var response = await api.ClientFor(user).GetAsync($"/orders/{orderId}");

        Assert.Equal(expected, response.StatusCode);
    }

    [Fact]
    public async Task 沒帶Token回401() =>
        Assert.Equal(HttpStatusCode.Unauthorized, (await api.CreateClient().GetAsync("/orders/1")).StatusCode);

    [Fact]
    public async Task 給別的服務的Token回401() =>
        Assert.Equal(HttpStatusCode.Unauthorized, (await api.ClientFor("alice", "billing-api").GetAsync("/orders/1")).StatusCode);

    // 清單：新增帶 ID 的端點卻沒有補越權測試時，這個測試會失敗
    [Fact]
    public void 帶ID的端點都列入越權測試()
    {
        string[] covered = ["GET /orders/{id:int}"];

        var actual = api.Services.GetRequiredService<EndpointDataSource>().Endpoints
            .OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.Parameters.Any(p => p.Name.EndsWith("id", StringComparison.OrdinalIgnoreCase)))
            .Select(e => $"{e.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods[0]} {e.RoutePattern.RawText}");

        Assert.Equal(covered.Order(), actual.Order());
    }
}
```

最後一個測試最值得抄，它把所有路由參數名稱以 `id` 結尾的端點列出來，和清單比對，有人加了 `DELETE /orders/{id}` 卻沒有補越權測試，CI 就會失敗，不必靠 Code Review 的人記得問，把資料層的擁有者條件拿掉再跑一次，會看到這樣的結果：

```text
Failed OrderAccessTests.只能讀到自己的訂單(user: "alice", orderId: 2, expected: NotFound)
  Expected: NotFound
  Actual:   OK
```

測試用的 Token 由測試自己簽發，不必啟動身分服務，只換掉公鑰的來源，`aud`、`iss`、演算法與權限檢查走的都是正式程式碼，不要為了方便把整個驗證換成假的，那樣就測不到「別的服務的 Token 也能用」：

```cs
// OrdersApiFactory.cs
public class OrdersApiFactory : WebApplicationFactory<Program>
{
    private static readonly RsaSecurityKey Key = new(RSA.Create(2048));

    // 只換掉公鑰來源，aud、iss、演算法與權限檢查都走正式的程式碼
    protected override void ConfigureWebHost(IWebHostBuilder builder) =>
        builder.ConfigureServices(services => services.PostConfigure<JwtBearerOptions>(
            JwtBearerDefaults.AuthenticationScheme, o =>
            {
                var config = new OpenIdConnectConfiguration { Issuer = "https://test-idp" };
                config.SigningKeys.Add(Key);
                o.ConfigurationManager = new StaticConfigurationManager<OpenIdConnectConfiguration>(config);
            }));

    public HttpClient ClientFor(string userId, string audience = "orders-api")
    {
        var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = "https://test-idp",
            Audience = audience,
            Claims = new Dictionary<string, object> { ["sub"] = userId },
            Expires = DateTime.UtcNow.AddMinutes(5),
            SigningCredentials = new SigningCredentials(Key, SecurityAlgorithms.RsaSha256),
        });
        var client = CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }
}
```

被測的端點把擁有者放進查詢條件，寫法見[登入與授權](/posts/security-oauth-vault/)，要補哪些端點，照這個順序排：

1. **網址或本文帶 ID 的讀取與修改**：訂單、發票、檔案下載，修改與刪除常常比讀取更少人檢查
2. **列表與匯出**：確認回傳的每一筆都屬於自己，查詢參數帶別人的 `customerId` 也一樣
3. **巢狀資源**：`/customers/1/orders/2` 要確認訂單 2 真的屬於客戶 1，兩個 ID 分開檢查是不夠的

回 404 而不是 403，是因為 403 等於告訴對方「這筆存在，只是你不能看」，如果是同公司的內部系統，告訴使用者該找誰申請權限反而有用，回 403 也合理，重點是全站一致

## How：SCA、Secret、IaC 掃描與 Quality Gate

**SCA**：現代應用大部分程式碼來自開源套件，SCA 比對 lockfile 與漏洞資料庫，找出有已知 CVE 的套件版本，.NET 專案內建就有一條路可以走：

```bash
dotnet list package --vulnerable --include-transitive   # 含間接依賴
trivy fs --scanners vuln --severity HIGH,CRITICAL .     # 掃描專案中的 lockfile
```

.NET 專案預設不會產生 lockfile，而 Trivy 不讀 `.csproj`，要先在專案設定 `RestorePackagesWithLockFile` 為 `true` 並提交 `packages.lock.json`，否則掃出來是空的，不代表沒有漏洞

搭配 Dependabot 或 Renovate 自動發 PR 升級套件，讓修補變成日常小事，優先處理「有修補版本」且「程式真的有呼叫到」的漏洞（部分商業工具提供可達性分析），npm 這一側的 lockfile、安裝腳本與升級節奏，見[套件管理器](/posts/package-manager/)的供應鏈安全一節

**Secret 掃描**：金鑰外洩是最便宜的攻擊入口，以下用 gitleaks 示範，它已宣布功能凍結、之後只發安全修補，作者轉向開發 Betterleaks，新導入時可以一併評估

```yaml
# .pre-commit-config.yaml：commit 前先掃一次
repos:
  - repo: https://github.com/gitleaks/gitleaks
    rev: v8.30.1   # 2026 年 3 月發布
    hooks:
      - id: gitleaks
```

```bash
# 掃描整個 Git 歷史（不只是目前的檔案）
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest git -v /repo

# 掃描一般目錄（尚未 commit 的檔案）
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest dir -v /repo
```

> 金鑰一旦被 push，第一件事是「撤銷並輪替」，不是刪 commit，Git 歷史、Fork、CI 快取、甚至搜尋引擎都可能已經留下副本，正確順序：① 立即撤銷金鑰並換新 ② 檢查存取日誌確認是否已被濫用 ③ 最後才清理 Git 歷史

**IaC 掃描**：在 `terraform apply` 之前抓錯（IaC 本身見 [Terraform × Ansible](/posts/terraform-ansible-iac/)）

```bash
trivy config ./infra        # 掃描 Terraform、Kubernetes YAML、Dockerfile、Helm
checkov -d ./infra          # 另一個常用的 IaC 政策掃描工具
```

常見發現：Security Group 對 `0.0.0.0/0` 開放 22 Port、物件儲存桶公開、資料庫未加密、Dockerfile 以 root 執行

OWASP Top 10 是業界最常引用的 Web 應用風險分類，2025 版新增「軟體供應鏈失效」類別，涵蓋並擴大了過去的「易受攻擊與過時的元件」，下表節選與本文工具有關的六類，其餘四類（Insecure Design、Software or Data Integrity Failures、Security Logging and Alerting Failures、Mishandling of Exceptional Conditions）多半要靠設計與維運，掃描工具幫不上太多忙，其中 XSS 在前端怎麼擋，見 [XSS 與內容安全政策](/posts/xss-csp/)：

| 風險類別 | 典型例子 | 主要防線 |
| --- | --- | --- |
| Broken Access Control | IDOR、越權存取 | Code Review、整合測試、手動滲透測試（自動化工具最難抓） |
| Injection | SQL Injection、命令注入、XSS | SAST 污點分析、DAST 主動掃描 |
| Security Misconfiguration | Debug 模式、錯誤的 CORS、缺少安全標頭 | DAST、IaC 掃描、Trivy config |
| Software Supply Chain Failures | 有 CVE 的套件、被汙染的依賴、未驗證的映像檔 | SCA、Trivy、SBOM、cosign 簽章 |
| Cryptographic Failures | 弱雜湊演算法、明文傳輸 | SAST、TLS 設定掃描 |
| Authentication Failures | 金鑰寫死在程式碼、Session 管理不當 | gitleaks、Trivy secret、SAST |

**設計不會「什麼都擋」的 Quality Gate**

| 情況 | 處置 | 理由 |
| --- | --- | --- |
| 新增的 CRITICAL 與 HIGH，且有修補版本 | ❌ 擋下 PR 或 Build | 修補成本最低的時刻就是現在 |
| CRITICAL 與 HIGH 但尚無修補版本 | ⚠️ 警告加開追蹤單 | 擋下也無法修，只會逼人繞過 |
| MEDIUM 與 LOW | 📋 進入待辦清單 | 依修復時限排程處理 |
| 既有問題（Baseline） | 📋 另訂清償計畫 | 不讓歷史包袱阻擋新功能 |
| 偵測到 Secret | ❌ 一律擋下 | 沒有「低風險的外洩金鑰」 |

修復時限範例（依組織風險胃納調整）：CRITICAL 7 天、HIGH 30 天、MEDIUM 90 天，重點是**有時限、有負責人、有追蹤**，而不是追求零漏洞

## How：容器強化，Non-root、Capabilities 與執行期防護

容器只是「被隔離的 Linux 行程」，所有容器共用同一個主機核心，沒有啟用 user namespace 時，**容器裡的 UID 0 在核心眼中就是主機的 root**，一旦出現容器逃逸漏洞，或是設定上掛載了不該掛的東西，以 root 執行的容器就能直接接管主機，容器原理見 [Docker 容器化實戰](/posts/docker-containerization/)

縱深防禦的思路是每一層都假設上一層會失守，由外而內是：映像檔（最小化基底、無 Secret、已掃描）、使用者（`USER` 非 root，數字 UID）、權限（`cap-drop ALL`）、提權（`no-new-privileges`）、系統呼叫（seccomp 與 AppArmor 預設設定檔）、檔案系統（唯讀根目錄，可寫路徑用 tmpfs）、主機（Rootless Docker 或 user namespace）

**映像檔層**

```dockerfile
# syntax=docker/dockerfile:1
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# 建立固定 UID / GID 的系統帳號（不可登入、無家目錄）
RUN groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid app --no-create-home --shell /usr/sbin/nologin app

WORKDIR /app
COPY --chown=root:root app.py .

# 用數字 UID，Kubernetes 的 runAsNonRoot 才能驗證
USER 10001:10001
EXPOSE 8080
CMD ["python", "app.py"]
```

1. **程式碼由 root 擁有、應用以非 root 執行**：就算應用被攻破，也無法竄改自己的程式碼
2. **用數字 UID**：若 `USER app` 用名稱，Kubernetes 設定 `runAsNonRoot: true` 時 kubelet 無法確認它不是 root，Pod 會啟動失敗
3. **監聽 8080 而非 80**：1024 以下的 Port 傳統上需要 `NET_BIND_SERVICE`，改用高位 Port 就不必保留任何 Capability
4. **最小化基底**：`-slim`、Distroless 或 `scratch`，套件越少，漏洞與攻擊工具越少
5. **用 `.dockerignore` 排除 `.env` 與 `.git`**，避免 `COPY . .` 把 Secret 包進映像檔

.NET 這邊幾乎是現成的：官方 8.0 起的 ASP.NET Core 映像檔預設監聽 8080，並且提供非 root 的 `app` 使用者與環境變數 `APP_UID`，加上 chiseled（精簡、無 shell、無套件管理員）的 tag，剛好一次滿足上面幾條：

```dockerfile
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY . .
RUN dotnet publish -c Release -o /out

FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled
WORKDIR /app
COPY --from=build /out .
# 官方映像檔提供的非 root 使用者，註解要獨立一行，Dockerfile 不支援行尾註解
USER $APP_UID
EXPOSE 8080
ENTRYPOINT ["dotnet", "Orders.Api.dll"]
```

> 在後面的 Layer 刪除 Secret 沒有用，`RUN rm /app/.env` 只是在新的 Layer 標記刪除，原始檔案仍完整保存在前一層，任何人 `docker save` 解開映像檔就能取出，Build 時需要的憑證請改用 BuildKit 的 `RUN --mount=type=secret`，它不會寫入任何 Layer（.NET 的私有 NuGet 來源憑證同理）

**Capabilities**：Linux 把 root 的特權拆成數十個 Capabilities，Docker 預設已移除大多數危險的，但仍保留一組（例如 `CHOWN`、`SETUID`、`NET_RAW`），而大部分應用一個都不需要

| Capability | 用途 | 需要的情境 | 建議 |
| --- | --- | --- | --- |
| `NET_BIND_SERVICE` | 綁定 1024 以下的 Port | 直接監聽 80 與 443 | 改聽 8080，前面放反向代理 |
| `CHOWN`、`SETUID`、`SETGID` | 改擁有者、切換身分 | 以 root 啟動再降權的映像檔（如官方 nginx） | 改用 Non-root 版本映像檔 |
| `NET_RAW` | 使用 raw socket | `ping`、封包工具 | 一般應用不需要，且可被用來偽造封包 |
| `NET_ADMIN` | 修改網路設定 | VPN、CNI 類元件 | 只給基礎設施元件 |
| `SYS_ADMIN` | 掛載檔案系統等大量特權 | 極少數系統工具 | 幾乎等於 root，應避免 |

```bash
# 白名單策略：先全部移除，真的需要才用 --cap-add 加回（這個映像檔監聽 8080，一個都不必加）
docker run --cap-drop ALL nginxinc/nginx-unprivileged

# 檢查行程實際擁有的 Capabilities（CapEff 有效、CapBnd 上限）
docker exec <container> grep -E 'CapEff|CapBnd' /proc/1/status
```

**執行期防護旗標**

```bash
docker run -d --name api \
  --user 10001:10001 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --pids-limit 200 \
  --memory 512m --cpus 1 \
  -p 127.0.0.1:8080:8080 \
  registry.example.com/api:1.4.2
```

| 旗標 | 作用 |
| --- | --- |
| `--user` | 執行期強制指定 UID，即使映像檔沒寫 `USER` |
| `--cap-drop ALL` | 移除所有 Capabilities |
| `--security-opt no-new-privileges:true` | 禁止透過 SUID 程式（如 `sudo`、`passwd`）取得更高權限 |
| `--read-only` | 根檔案系統唯讀，攻擊者無法寫入後門或竄改程式 |
| `--tmpfs /tmp` | 提供記憶體中的可寫暫存目錄，`noexec` 讓放進來的檔案無法執行 |
| `--pids-limit` | 限制行程數，防止 Fork Bomb |
| `--memory`、`--cpus` | 限制資源，避免單一容器拖垮主機 |
| `-p 127.0.0.1:...` | 只綁本機，避免繞過 ufw 對外曝露 |

> 三個絕對不要：① `--privileged`：關閉幾乎所有隔離，容器可直接存取主機裝置 ② 掛載 `/var/run/docker.sock`：能控制 Docker daemon 就能啟動一個掛載主機根目錄的特權容器，等於主機 root ③ 不必要的 `--pid=host`、`--network=host`、掛載主機 `/` 或 `/etc`，CI Runner、監控代理程式若「必須」使用這些權限，要獨立部署在專用節點並嚴格控管

**seccomp、AppArmor 與 Rootless**

- **seccomp**：限制容器可以呼叫哪些系統呼叫，Docker 預設套用內建設定檔，封鎖 `reboot`、`kexec_load`、操作核心模組等危險呼叫，**不要使用 `--security-opt seccomp=unconfined`**，除非你很清楚原因
- **AppArmor**：Ubuntu 上 Docker 預設套用 `docker-default` 設定檔，限制對 `/proc` 與 `/sys` 敏感路徑的存取
- 這兩層在 Docker 中「預設就有」，強化的重點是**不要把它們關掉**

| 方案 | 原理 | 優點 | 注意事項 |
| --- | --- | --- | --- |
| userns-remap | Docker daemon 仍是 root，但容器內 UID 0 對應到主機上的高位 UID | 設定簡單，容器逃逸後在主機上只是無權限帳號 | 與部分功能（如 `--pid=host`、某些 Volume 權限）不相容 |
| Rootless Docker | Docker daemon 與容器都以一般使用者執行 | 連 daemon 被攻破也拿不到主機 root | 有網路效能、低位 Port、cgroup 資源限制等限制，需逐項確認 |

```bash
# userns-remap：寫入 /etc/docker/daemon.json 後重啟 Docker
# {
#   "userns-remap": "default"
# }
sudo systemctl restart docker

# Rootless Docker：以一般使用者安裝（需先安裝 docker-ce-rootless-extras 與 uidmap）
sudo apt-get install -y docker-ce-rootless-extras uidmap
dockerd-rootless-setuptool.sh install
```

> Ubuntu 24.04 預設限制非特權使用者建立 user namespace，`rootlesskit` 要有對應的 AppArmor 設定檔才能運作，照上面用 deb 套件安裝時已經內建，只有用官方安裝腳本裝在家目錄時才要自己建立

## How：Kubernetes securityContext 與 Pod Security Standards

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: payments
spec:
  replicas: 2
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      automountServiceAccountToken: false     # 不需要呼叫 K8s API 就不要掛 Token
      securityContext:                        # Pod 層級
        runAsNonRoot: true
        runAsUser: 10001
        runAsGroup: 10001
        fsGroup: 10001
        seccompProfile:
          type: RuntimeDefault                # K8s 預設是 Unconfined，必須明確開啟
      containers:
        - name: api
          image: registry.example.com/api@sha256:<digest>
          ports:
            - containerPort: 8080
          securityContext:                    # 容器層級
            allowPrivilegeEscalation: false   # 等同 no-new-privileges
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          resources:
            requests: { cpu: 100m, memory: 128Mi }
            limits: { memory: 256Mi }
          volumeMounts:
            - name: tmp
              mountPath: /tmp
      volumes:
        - name: tmp
          emptyDir:
            medium: Memory
            sizeLimit: 64Mi
```

> 和 Docker 不同，Kubernetes 預設不會套用 seccomp，除非 kubelet 啟用了 `SeccompDefault`，否則 Pod 的 seccomp 是 `Unconfined`，務必在 Pod 層級設定 `seccompProfile.type: RuntimeDefault`，這也是 Restricted 標準的必要條件

另外 `readOnlyRootFilesystem: true` 對 .NET 應用也要留意：Kestrel、Data Protection 金鑰環、`Path.GetTempPath()` 都可能寫檔，做法是掛 `emptyDir` 到 `/tmp`，再用環境變數（如 `DOTNET_BUNDLE_EXTRACT_BASE_DIR`）或設定把其他寫入路徑導過去，哪些路徑會寫以實際跑起來的錯誤訊息為準，但 Data Protection 金鑰環不能放 `emptyDir`，它會隨 Pod 消失、副本之間也不共用，登入 Cookie 會在重啟或換到另一個 Pod 時失效，要用 `PersistKeysTo...` 系列方法存到 Redis、資料庫或共用 Volume

PodSecurityPolicy 已在 Kubernetes 1.25 移除，取而代之的是內建的 **Pod Security Admission（PSA）**，依三種標準檢查 Pod：

| 等級 | 定位 | 主要限制 |
| --- | --- | --- |
| Privileged | 不設限 | 只給 CNI、儲存驅動等系統元件 |
| Baseline | 擋下已知的提權手法 | 禁止 `privileged`、hostNetwork 與 hostPID、hostPath、危險 Capabilities |
| Restricted | 業界強化最佳實踐 | Baseline 全部加上必須 `runAsNonRoot`、`allowPrivilegeEscalation: false`、`drop: ALL`、seccomp `RuntimeDefault` |

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: payments
  labels:
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/enforce-version: latest
    pod-security.kubernetes.io/warn: restricted
    pod-security.kubernetes.io/audit: restricted
```

導入順序是先只開 `warn` 與 `audit` 觀察，再切換 `enforce`，上線前可以用伺服器端 dry-run 預覽既有 Pod 會不會違規：

```bash
kubectl label --dry-run=server --overwrite ns payments \
  pod-security.kubernetes.io/enforce=restricted
```

PSA 只管 Pod 的安全設定，若要強制「只能用簽章過的映像檔」、「禁止 `latest` 標籤」、「必須設定 resources」，需要 **Kyverno** 或 **OPA Gatekeeper** 這類政策引擎，Kubernetes 的資源與網路基礎見 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/)

## How：Trivy 漏洞掃描、SBOM 與映像檔簽章

| 子指令 | 掃描對象 | 常見用途 |
| --- | --- | --- |
| `trivy image` | 容器映像檔（OS 套件、語言套件、Secret） | Build 後的閘門 |
| `trivy fs` | 本機目錄（lockfile、Secret） | PR 階段的 SCA |
| `trivy config` | Dockerfile、Kubernetes YAML、Terraform、Helm | IaC 設定錯誤 |
| `trivy repo` | 遠端 Git repository | 定期稽核 |
| `trivy sbom` | 既有的 SBOM 檔案 | 新 CVE 爆發時快速回查影響範圍 |

| 參數 | 作用 |
| --- | --- |
| `--severity HIGH,CRITICAL` | 只顯示指定嚴重度 |
| `--exit-code 1` | 有發現時回傳 1，讓 CI 失敗 |
| `--ignore-unfixed` | 忽略尚無修補版本的漏洞（對應前面的 Gate 策略） |
| `--scanners vuln,secret,misconfig` | 指定掃描類型 |
| `--format table / json / sarif / cyclonedx / spdx-json` | 輸出格式（SARIF 可上傳到 GitHub Code Scanning） |

```bash
# 完整報告（不擋）加閘門（擋 HIGH 與 CRITICAL 且有修補版本）兩段式執行
trivy image --format json --output trivy-report.json registry.example.com/api:1.4.2
trivy image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 registry.example.com/api:1.4.2
```

例外清單 `.trivyignore` 必須附理由：

```txt
# .trivyignore
# CVE-2024-00000：只影響 XML 外部實體解析，本服務未使用該功能
# 風險接受：資安組 / 追蹤單 SEC-123 / 2026-12-31 前重新評估
CVE-2024-00000
```

每一筆例外都要能回答三個問題：**為什麼可以接受？誰批准的？什麼時候要重新檢視**？沒有理由的忽略清單，最後只會變成漏洞的藏身處

**SBOM** 記錄映像檔裡每一個套件與版本，常見格式為 CycloneDX 與 SPDX，它的價值在下一次「Log4Shell 等級」的漏洞爆發時才會顯現：你可以在幾分鐘內回答「我們有哪些服務用到這個套件」

```bash
# 產出 CycloneDX 格式 SBOM
trivy image --format cyclonedx --output sbom.cdx.json registry.example.com/api:1.4.2

# 日後新 CVE 公布時，直接掃 SBOM，不必重新拉取映像檔
trivy sbom sbom.cdx.json
```

**cosign 簽章與部署時驗證**：CI 建置映像檔、Trivy 掃描通過、產出 SBOM、推送到 Registry 取得 digest、cosign 以 OIDC 身分對這個 digest 簽章並附上 SBOM Attestation（簽章存回 Registry，所以要先推送），部署時由 Admission Policy 驗證簽章與簽署者，通過才建立 Pod，失敗就拒絕

```bash
# Keyless 簽章：在 GitHub Actions 中以 OIDC 身分簽署，不需管理私鑰（workflow 需 id-token: write）
cosign sign --yes registry.example.com/api@sha256:<digest>

# 附上 SBOM 作為 Attestation
cosign attest --yes --type cyclonedx --predicate sbom.cdx.json \
  registry.example.com/api@sha256:<digest>

# 驗證：確認是「我們的 CI」簽的，身分要指定到 workflow 與分支，只比對 repo 會放行任何分支的 workflow
cosign verify registry.example.com/api@sha256:<digest> \
  --certificate-identity https://github.com/acme/api/.github/workflows/release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

> 簽 digest，不要簽 tag，Tag 是可以被重新指向的標籤，`api:1.4.2` 今天和明天可能是不同的映像檔，`@sha256:...` 才是內容的指紋，部署清單也應該固定使用 digest

## How：部署時驗簽，沒簽的就進不來

CI 簽了章卻沒有人驗，等於沒簽，任何拿得到部署權限的人還是能手動跑一個來路不明的映像檔，驗證要放在 Kubernetes 的准入控制，以 Kyverno 的 `ImageValidatingPolicy` 為例，條件和上面的 `cosign verify` 完全對應：

```yaml
apiVersion: policies.kyverno.io/v1
kind: ImageValidatingPolicy
metadata:
  name: require-signed-images
spec:
  validationActions: [Audit]        # 觀察一段時間後改成 Deny
  failurePolicy: Ignore             # 改成 Deny 時一併改成 Fail
  webhookConfiguration:
    timeoutSeconds: 15              # 驗簽要連 Registry，預設的逾時偏短
  matchConstraints:
    resourceRules:
      - apiGroups: ['']
        apiVersions: ['v1']
        operations: ['CREATE', 'UPDATE']
        resources: ['pods']
  matchImageReferences:
    - glob: 'registry.example.com/*'   # 只管自家的映像檔
  attestors:
    - name: cosign
      cosign:
        keyless:
          identities:
            - subject: https://github.com/acme/api/.github/workflows/release.yml@refs/heads/main
              issuer: https://token.actions.githubusercontent.com
        ctlog:
          url: https://rekor.sigstore.dev
  validations:
    - expression: >-
        images.containers.map(image, verifyImageSignatures(image, [attestors.cosign])).all(e, e > 0)
      message: 映像檔沒有由 release.yml 在 main 分支簽章
```

這種資源在 Kyverno 1.20 已是 `v1` 穩定版，舊教學裡 `ClusterPolicy` 的 `verifyImages` 規則自 1.17 起淘汰，1.20 已移除，不要照抄，另外兩個選擇是 Sigstore policy-controller（只做驗簽，元件最少）與 OPA Gatekeeper（驗簽要另外接外部服務），已經用 Kyverno 管 `latest` 標籤或 resources 的團隊，直接加這一條最省事

**導入順序**，一開始就設成拒絕，會連自己都部署不了：

1. 先用 `Audit`，跑一到兩週，`kubectl get policyreport -A` 列出所有不合格的工作負載
2. 把清單裡自家的映像檔補上簽章，第三方的映像檔先不要放進 `matchImageReferences`，它們不是你的 CI 簽的
3. 改成 `Deny`，`failurePolicy` 一起改成 `Fail`，並把 Kyverno 的 Admission Controller 開到多個副本，它停擺時整個叢集就沒辦法建立 Pod
4. 拿一個沒簽過的映像檔手動部署一次，確認真的被拒絕，再把這個動作排進定期檢查

幾個會踩到的地方：

- **別家 Registry 會直接放行**：不符合 `matchImageReferences` 的映像檔根本不會被檢查，要再加一條「只准從這幾個 Registry 拉映像檔」的政策，這條驗簽才有意義
- **私有 Registry**：Kyverno 不會讀 Pod 的 `imagePullSecrets`，要把憑證放在它自己的 Namespace，再寫進 `spec.credentials.secrets`
- **init container**：`images.containers` 只包含一般容器，init container 在 `images.initContainers`，要另外寫一條驗證
- **緊急放行**：事先決定誰可以開例外、多久自動到期，否則第一次半夜出事時，有人會直接把整條政策刪掉
- **簽章不代表安全**：它只證明「這是我們的 CI 產出的」，有漏洞的映像檔一樣簽得過，掃描的關卡還是要在簽章之前

## Lab：把錯誤示範的映像檔強化到可上線

在一台裝好 Docker Engine 的 Ubuntu 24.04 VM 上，目標是：建一個「什麼都做錯」的映像檔（root 執行、已停止維護的基底、把 Secret 包進映像檔），用 gitleaks 與 Trivy 找問題，逐步強化並重新掃描，用 `--cap-drop ALL` 加唯讀檔案系統執行並觀察什麼會壞掉，最後把掃描變成 GitHub Actions 的閘門（Lab 用 Python 應用是因為兩行就能寫完，換成 .NET 的做法一樣）

**Step 0：安裝 Trivy 並準備目錄**

```bash
# 依 Trivy 官方文件加入 APT 套件庫
sudo apt-get install -y wget gnupg
wget -qO - https://aquasecurity.github.io/trivy-repo/deb/public.key \
  | gpg --dearmor | sudo tee /usr/share/keyrings/trivy.gpg > /dev/null
echo "deb [signed-by=/usr/share/keyrings/trivy.gpg] https://aquasecurity.github.io/trivy-repo/deb generic main" \
  | sudo tee /etc/apt/sources.list.d/trivy.list
sudo apt-get update && sudo apt-get install -y trivy
trivy --version    # 不可以是 0.69.4，那是 2026 年 3 月被植入惡意程式的版本

mkdir -p ~/devsecops-lab/insecure ~/devsecops-lab/secure && cd ~/devsecops-lab
```

**Step 1：建立應用程式與錯誤示範映像檔**

`app.py` 是一個會寫暫存檔的小型 HTTP 服務（模擬真實應用常見的磁碟寫入）：

```py
import os
import tempfile
from http.server import BaseHTTPRequestHandler, HTTPServer


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        # 模擬應用寫入暫存檔
        with tempfile.NamedTemporaryFile(dir="/tmp") as f:
            f.write(b"cache")
        body = f"hello, uid={os.getuid()}\n".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(body)


HTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
```

`.env` 是一個「不小心」放在專案裡的假 Token（僅供練習，不是真的金鑰）：

```bash
echo 'GITHUB_TOKEN=ghp_FAKE0123456789FAKE0123456789FAKE0123' > .env
```

```dockerfile
# insecure/Dockerfile
# ❌ 已停止維護的 Python 版本（3.8 已於 2024 年 EOL）
FROM python:3.8
WORKDIR /app
# ❌ 反模式示意（此處不實際執行）：從無法驗證的來源下載並直接執行腳本
# RUN curl -fsSL https://get.example.com/install.sh | bash
# ❌ 沒有 .dockerignore，整個目錄（含 .env）都被複製進去
COPY . .
EXPOSE 8080
# ❌ 沒有 USER，預設以 root 執行
CMD ["python", "app.py"]
```

```bash
docker build -f insecure/Dockerfile -t demo:insecure .
docker run -d --name demo-insecure -p 127.0.0.1:8080:8080 demo:insecure
curl -sS http://127.0.0.1:8080/          # 預期：hello, uid=0
docker exec demo-insecure id             # 預期：uid=0(root) gid=0(root) groups=0(root)
docker rm -f demo-insecure
```

**Step 2：掃描，看看問題有多少**

```bash
# 1) Secret：掃描專案目錄
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest dir -v /repo

# 2) 映像檔漏洞：只看 HIGH 與 CRITICAL
trivy image --severity HIGH,CRITICAL demo:insecure

# 3) 映像檔中的 Secret
trivy image --scanners secret demo:insecure

# 4) Dockerfile 設定錯誤
trivy config --severity HIGH,CRITICAL insecure/
```

預期觀察（實際數量依漏洞資料庫更新而變動）：

- gitleaks 在 `.env` 中偵測到 GitHub Personal Access Token 格式的字串，並以非 0 結束
- `trivy image` 列出大量 HIGH 與 CRITICAL 漏洞，來自老舊的基底映像檔與 OS 套件
- `trivy image --scanners secret` 在 `/app/.env` 找到同一個 Token，證明它已被包進映像檔
- `trivy config` 回報「Image user should not be 'root'」（Dockerfile 檢查 DS-0002，舊版 Trivy 顯示為 DS002）這類設定錯誤

**Step 3：逐步強化**

`.dockerignore` 放在專案根目錄：

```txt
.env
.git
insecure/
secure/
*.md
```

`secure/Dockerfile` 就是前面「映像檔層」那份（`python:3.13-slim`、固定數字 UID、只複製 `app.py`、`USER 10001:10001`），存檔後重新建置與掃描：

```bash
docker build -f secure/Dockerfile -t demo:secure .

trivy image --severity HIGH,CRITICAL --ignore-unfixed demo:secure
trivy image --scanners secret demo:secure
trivy config --severity HIGH,CRITICAL secure/
```

預期 Secret 消失、`DS-0002` 消失、HIGH 與 CRITICAL 漏洞數量大幅下降（可能為 0，或只剩少數尚待上游修補的項目）

**Step 4：最嚴格的執行參數，看看什麼會壞掉**

```bash
docker run -d --name demo-secure -p 127.0.0.1:8080:8080 \
  --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  demo:secure

curl -sS http://127.0.0.1:8080/                 # 預期：curl: (52) Empty reply from server
docker logs demo-secure 2>&1 | tail -3          # 預期：OSError: [Errno 30] Read-only file system: '/tmp/...'
```

應用試圖寫入 `/tmp`，但根檔案系統是唯讀的，**正確的修法不是拿掉 `--read-only`，而是只開放需要寫入的路徑**：

```bash
docker rm -f demo-secure
docker run -d --name demo-secure -p 127.0.0.1:8080:8080 \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=16m \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --pids-limit 100 \
  --memory 256m \
  demo:secure

curl -sS http://127.0.0.1:8080/                                  # 預期：hello, uid=10001
docker exec demo-secure id                                       # 預期：uid=10001(app) gid=10001(app) groups=10001(app)
docker exec demo-secure grep -E 'CapEff|CapBnd' /proc/1/status   # 預期：兩者皆為 0000000000000000
docker exec demo-secure touch /app/backdoor                      # 預期：Read-only file system
```

> 這個演練的重點：強化後應用「壞掉」是正常的，那正是它原本隱藏的假設（需要寫哪裡、需要哪些權限）浮上檯面的時刻，逐一明確開放，而不是一次全部放寬

**Step 5：把掃描變成 CI 閘門**

```yaml
# .github/workflows/security.yml
name: security-scan

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  scan:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1   # v7.0.1
        with:
          fetch-depth: 0              # gitleaks 需要完整歷史

      - name: Secret scan (gitleaks)
        run: docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:latest git -v /repo

      - name: SAST (Semgrep)
        if: github.event_name == 'pull_request'     # 只報告這個 PR 新增的問題
        run: pipx run semgrep scan --config p/default --error --baseline-commit "origin/$GITHUB_BASE_REF" .

      - name: IaC / Dockerfile scan (Trivy config)
        uses: aquasecurity/trivy-action@<commit-sha>   # 請固定到經過確認的 commit SHA
        with:
          scan-type: config
          scan-ref: secure            # insecure/ 是錯誤示範，掃進來閘門會一直失敗
          severity: HIGH,CRITICAL
          exit-code: '1'

      - name: Build image
        run: docker build -f secure/Dockerfile -t demo:${{ github.sha }} .

      - name: Image scan gate (HIGH / CRITICAL, fixable only)
        uses: aquasecurity/trivy-action@<commit-sha>
        with:
          image-ref: demo:${{ github.sha }}
          severity: HIGH,CRITICAL
          ignore-unfixed: true
          exit-code: '1'
          format: table
```

> CI 本身也是供應鏈的一部分，第三方 Action 請固定到 commit SHA 而非可變動的 tag：2025 年 3 月 `tj-actions/changed-files` 的 tag 被竄改，大量 repository 的 CI 因此把 Secret 印到日誌中，2026 年 3 月 19 日輪到這個 Lab 用的 Trivy 自己：`trivy-action` 幾乎所有版本 tag 被改指向竊取憑證的程式，Trivy v0.69.4 也被植入惡意程式（CVE-2026-33634），當天前後跑過受影響版本的 Pipeline 都該輪替憑證，同理 `gitleaks:latest`、`trivy` 等工具映像檔在正式 Pipeline 中也應固定版本

**清理**

```bash
docker rm -f demo-secure
docker rmi demo:insecure demo:secure
cd ~ && rm -rf ~/devsecops-lab
```

## 自我檢查

**知識**

- SAST 與 DAST 各自「看不到」哪些類型的問題？為什麼越權存取（Broken Access Control）對兩者都很困難？
- 一個映像檔在 Dockerfile 中寫了 `USER app`，部署到設定 `runAsNonRoot: true` 的 Kubernetes 時啟動失敗，原因是什麼？如何修正？
- 為什麼掛載 `/var/run/docker.sock` 等同於給容器主機的 root 權限？請描述攻擊者可能的利用步驟
- `cosign verify` 只比對 Repo、不指定 workflow 與分支，會放行哪些你不想要的映像檔？

**技能**

- 列出你手上一個 API 所有帶 ID 的端點，替其中一個補上「用別人的帳號去讀」的整合測試，再故意拿掉擁有者條件，確認測試真的會失敗
- 為你團隊的一個服務撰寫 Dockerfile，要求通過 `trivy config` 無 HIGH 以上的發現，並能以 `--read-only --cap-drop ALL --security-opt no-new-privileges:true` 正常運作
- 在測試叢集建立一個 Namespace，先以 `warn` 模式套用 Restricted 標準，記錄既有 Deployment 的違規項目，逐一修正後切換到 `enforce`

**情境**

- 週五下午，Trivy 閘門因為基底映像檔新增一個 CRITICAL CVE 擋下了一個緊急修 bug 的發布，而上游尚未釋出修補版本，說明你會如何判斷是否放行、需要留下哪些紀錄、以及後續追蹤機制，並說明現有的 Gate 規則是否需要調整

## 重點整理

- **掃描**：SAST、DAST、SCA、Secret、IaC 各有盲點，依 Pipeline 階段分層部署，越早發現越便宜，Quality Gate 只擋「新增、可修補的 HIGH 與 CRITICAL」與所有 Secret，其餘以時限追蹤，每一筆例外都要有理由、批准者與到期日
- **越權**：掃描工具看不懂資料屬於誰，用兩個使用者的整合測試守住每個帶 ID 的端點，再用清單測試防止漏補
- **容器**：映像檔用最小化基底、數字 UID 的非 root 使用者，`.dockerignore` 排除 Secret，Build 期憑證用 `--mount=type=secret`，執行期 `--cap-drop ALL`、`no-new-privileges`、唯讀根目錄加 tmpfs，保留預設 seccomp 與 AppArmor，絕不 `--privileged`、絕不掛載 `docker.sock`，Kubernetes 用 `securityContext` 套用相同原則，Namespace 以 Pod Security Admission 強制 Restricted
- **供應鏈**：Trivy 掃描加 SBOM 加 cosign 簽章 digest，部署時以 Kyverno 這類政策引擎驗證，先 `Audit` 再 `Deny`，CI 中的第三方 Action 與工具映像檔一律固定版本

參考：[OWASP Top 10](https://owasp.org/www-project-top-ten/)、[OWASP Docker Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)、[OWASP ZAP Baseline Scan](https://www.zaproxy.org/docs/docker/baseline-scan/)、[ASP.NET Core 整合測試](https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests)、[Semgrep](https://semgrep.dev/docs/)、[gitleaks](https://github.com/gitleaks/gitleaks)、[Trivy](https://trivy.dev/)、[Docker Engine Security](https://docs.docker.com/engine/security/)、[Kubernetes Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)、[Sigstore](https://docs.sigstore.dev/)、[Kyverno ImageValidatingPolicy](https://kyverno.io/docs/policy-types/image-validating-policy/)

安全這一段到這裡告一段落，接下來三篇回到程式與架構本身，[下一篇](/posts/software-architecture-patterns/)談應用程式內部怎麼分層，再往後是服務韌性與單體拆分
