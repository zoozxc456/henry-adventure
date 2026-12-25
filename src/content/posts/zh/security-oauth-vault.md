---
title: 系統與網路安全：OAuth2、OIDC、JWT、RBAC、cert-manager 與 Vault
description: "三道防線：你是誰與能做什麼（OAuth 2.0 的 PKCE 流程、OIDC、JWT 驗證與常見攻擊、RBAC 與 Kubernetes RBAC）、傳輸有沒有被看到（cert-manager 自動簽發與 HSTS）、密碼放在哪（Kubernetes Secret 靜態加密與 Vault 動態憑證），附 ASP.NET Core 驗證範例與三組 Lab"
pubDate: 2026-11-06
tags: [security, oauth, vault, kubernetes]
series: architect-handbook
draft: true
seriesOrder: 13
---

許多資安事件不是密碼被破解，而是「驗證通過後，權限給太大」：一個只需要讀取訂單的服務，拿到的卻是整個資料庫的 superuser，在 .NET 專案裡最常看到的就是這種：JWT 驗證寫了，但 `aud` 沒檢查，資料庫連線字串寫死在 `appsettings.json` 裡好幾年沒換，這篇把三道防線拆開講：你是誰、能做什麼，傳輸過程有沒有被看到或竄改，以及密碼和金鑰放在哪裡，TLS 握手與信任鏈的原理見 [網路基石與通訊協定](/posts/network-protocols-http/)，這裡不重複

## What：驗證與授權，先分清楚

| 概念 | 回答的問題 | 典型技術 | 失敗時的 HTTP 狀態碼 |
| --- | --- | --- | --- |
| Authentication（AuthN） | 你是誰？ | 密碼加 MFA、Passkey（WebAuthn）、OIDC、mTLS 客戶端憑證 | `401 Unauthorized` |
| Authorization（AuthZ） | 你能做什麼？ | OAuth 2.0 Scope、RBAC、ABAC、Policy Engine | `403 Forbidden` |

零信任的基本精神有三條：

- **不因為「在內網」就信任**：服務之間的呼叫同樣要驗證身分（JWT、mTLS）
- **每次請求都授權**：權限判斷放在每個 API，而不是只在登入那一刻
- **最小權限加短效憑證**：權限越小、Token 越短命，外洩時的爆炸半徑就越小

## How：OAuth 2.0 與 OIDC

OAuth 2.0 有四個角色：Resource Owner（資源擁有者，通常是使用者）、Client（想代替使用者存取資源的應用，如 SPA、行動 App、後端服務）、Authorization Server（驗證身分並核發 Token，如 Keycloak、Auth0、Microsoft Entra ID、Okta）、Resource Server（持有受保護資源的 API）

| Grant Type | 適用情境 | 現況 |
| --- | --- | --- |
| Authorization Code + PKCE | Web、SPA、行動 App、CLI（有使用者參與） | ✅ 所有客戶端的預設選擇 |
| Client Credentials | 服務對服務，沒有使用者 | ✅ |
| Device Authorization（RFC 8628） | 電視、IoT、無瀏覽器的 CLI | ✅ |
| Refresh Token | 以長效 Token 換發新的 Access Token | ✅ 需搭配輪替 |
| Implicit | 舊式 SPA，Token 直接放在 URL 回傳 | ❌ RFC 9700 建議不再使用 |
| Resource Owner Password | 使用者把帳密直接交給 App | ❌ RFC 9700 明定 MUST NOT |

> 2025 年發布的 **RFC 9700（OAuth 2.0 Security Best Current Practice）** 整理了十多年的攻擊經驗，制定中的 OAuth 2.1 草案也延續同方向：移除 Implicit 與 Password Grant、所有客戶端都必須使用 PKCE、Redirect URI 必須精確比對

**Authorization Code + PKCE 的流程**

1. Client 產生隨機 `code_verifier`，計算 `code_challenge = BASE64URL(SHA256(verifier))`
2. Client 把使用者導向 `/authorize`（帶 `response_type=code`、`code_challenge`、`code_challenge_method=S256`、`state`，沒帶 method 時預設是不做雜湊的 `plain`）
3. 使用者在 AS 登入並同意授權
4. AS 302 轉回 `redirect_uri`，附上一次性 `code`
5. Client 呼叫 `POST /token`，帶 `code` 與 `code_verifier`
6. AS 驗證 `BASE64URL(SHA256(verifier))` 是否等於先前的 challenge，通過後核發 Access Token 與 Refresh Token（OIDC 另含 ID Token）
7. Client 帶 `Authorization: Bearer <Access Token>` 呼叫 API

- **為什麼需要 PKCE**：授權碼會經過瀏覽器的轉址，可能被惡意 App、瀏覽器擴充套件或日誌攔截，有了 PKCE，攻擊者就算偷到 `code`，沒有只存在原始 Client 記憶體中的 `code_verifier` 也換不到 Token
- **`state` 參數**：防止 CSRF，回呼時必須比對是否與發出請求時相同（OIDC 另有 `nonce` 防止 ID Token 重放）
- **Redirect URI 精確比對**：在 AS 註冊完整網址，不使用萬用字元，避免授權碼被導到攻擊者的網站

OAuth 2.0 只說「這個 Token 可以存取哪些資源」，沒有定義「使用者是誰」，**OpenID Connect（OIDC）** 在 scope 加入 `openid` 後，額外核發一張 **ID Token**，並標準化端點：`/.well-known/openid-configuration`（Discovery，一次取得所有端點、支援的演算法與 `jwks_uri`）、`/authorize` 與 `/token`、`/userinfo`、`jwks_uri`（發布驗證簽章用的公鑰）

| 比較 | ID Token | Access Token |
| --- | --- | --- |
| 來源標準 | OIDC | OAuth 2.0 |
| 給誰使用 | Client（前端、App） | Resource Server（API） |
| 證明什麼 | 使用者是誰、何時以什麼方式登入 | 持有者可以存取哪些資源 |
| 格式 | 一定是 JWT | 不限：JWT 或不透明字串 |
| `aud` 值 | Client ID | API 的識別名稱 |

> 不要把 ID Token 拿去呼叫 API，ID Token 的 `aud` 是前端的 Client ID，API 若接受它，等於任何拿得到 ID Token 的人都能冒用使用者，API 只接受 `aud` 指向自己的 Access Token

## How：JWT 簽發、驗證與攻擊

JWT（RFC 7519）由三段 base64url 字串以 `.` 串接：`Header.Payload.Signature`

```json
// Header
{ "alg": "RS256", "typ": "JWT", "kid": "2026-11-key-a" }

// Payload（Claims）
{
  "iss": "https://auth.example.com/realms/demo",
  "sub": "user-0001",
  "aud": "orders-api",
  "scope": "orders:read",
  "iat": 1793999100,
  "exp": 1794000000,
  "jti": "a1b2c3d4"
}
```

| Claim | 意義 | 驗證要點 |
| --- | --- | --- |
| `iss` | 簽發者 | 必須等於信任的 AS |
| `sub` | 主體（使用者或服務 ID） | 作為權限判斷的身分依據 |
| `aud` | 這張 Token 給誰用 | 必須包含本服務，防止 A 服務的 Token 被拿來打 B 服務 |
| `exp`、`nbf`、`iat` | 到期、生效、簽發時間 | 允許少量時鐘誤差（Leeway，約 30 到 60 秒） |
| `jti` | Token 唯一 ID | 用於撤銷清單或防重放 |

> JWT 預設只有「簽章」沒有「加密」，任何人把中間那段 base64url 解碼就能看到所有內容，所以 Payload 不能放密碼、身分證字號等敏感資料，需要加密時要用 JWE，但多數情境改用不透明 Token 更簡單

| 演算法 | 類型 | 金鑰 | 適用情境 |
| --- | --- | --- | --- |
| HS256 | 對稱（HMAC） | 簽發與驗證共用同一把密鑰 | 單一服務自簽自驗，密鑰一旦分享給多個服務，任何一方都能偽造 Token |
| RS256 | 非對稱（RSA） | 私鑰簽、公鑰驗 | 最廣泛支援，OIDC 的預設 |
| ES256 | 非對稱（ECDSA P-256） | 私鑰簽、公鑰驗 | 簽章較短、效能較好 |
| EdDSA（Ed25519） | 非對稱 | 私鑰簽、公鑰驗 | 新系統可考慮，需確認函式庫支援 |

多個服務要驗證同一個 AS 簽發的 Token 時，一律使用**非對稱演算法**：AS 獨自持有私鑰，各服務只從 `jwks_uri` 取得公鑰，金鑰輪替的順序是：AS 產生新金鑰對並以新的 `kid` 發布到 JWKS（此時同時有新舊兩把公鑰）、等所有服務的 JWKS 快取都更新後才開始用新私鑰簽發、等最後一張舊 Token 過期後才移除舊公鑰，驗證端依 Header 的 `kid` 挑公鑰，遇到未知的 `kid` 時重新抓取 JWKS（要有頻率限制，避免被當成放大攻擊的跳板）

驗證的順序是：Header 的 `alg` 在白名單內、依 `kid` 取公鑰且簽章通過、`iss` 與 `aud` 符合本服務、`exp` 未過期且 `nbf` 已生效，這些任何一步失敗回 401，最後 scope 或角色不足以執行該操作回 403

在 ASP.NET Core，這些檢查幾乎都是 `JwtBearer` 的設定，重點是**明確寫出來，不要靠預設**：

```cs
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(o =>
    {
        o.Authority = "https://auth.example.com/realms/demo";   // 自動抓 Discovery 與 JWKS
        o.Audience = "orders-api";                              // 驗證 aud
        o.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidateAudience = true,
            ValidateLifetime = true,
            ValidateIssuerSigningKey = true,
            ValidAlgorithms = [SecurityAlgorithms.RsaSha256],    // 演算法白名單
            ClockSkew = TimeSpan.FromSeconds(30),
        };
    });

builder.Services.AddAuthorizationBuilder()
    .AddPolicy("orders:refund", p => p.RequireAssertion(ctx => ctx.User
        .FindAll("scope").SelectMany(c => c.Value.Split(' '))   // scope 是空白分隔的單一字串，要先拆開再比對
        .Contains("orders:refund")));

app.MapPost("/orders/{id}/refund", Refund).RequireAuthorization("orders:refund");
```

| 攻擊 | 手法 | 防禦 |
| --- | --- | --- |
| `alg: none` | 把 Header 改成不簽章，刪掉 Signature | 演算法白名單，絕不接受 `none` |
| 金鑰混淆 | 把 `RS256` 改成 `HS256`，用「公開的」RSA 公鑰當 HMAC 密鑰自己簽 | 白名單綁定演算法與金鑰類型，不讓 Token 自己決定演算法 |
| `kid` 注入 | 在 `kid` 塞路徑穿越或 SQL 字串，誘使伺服器讀錯金鑰 | `kid` 只作為字典查詢鍵值，不拼接路徑或 SQL |
| `jku`、`x5u` 偽造 | Header 指向攻擊者架設的公鑰網址 | 忽略 Token 內的金鑰網址，只信任預先設定的 `jwks_uri` |
| Token 挪用 | 把給 A 服務的 Token 拿去打 B 服務 | 嚴格驗證 `aud` |
| 長效 Token 外洩 | 偷到的 Token 一週內都有效 | Access Token 縮短為 5 到 15 分鐘，搭配 Refresh Token 輪替 |

實務上請使用成熟的函式庫，並明確傳入允許的演算法，不要自己手刻解析邏輯

**撤銷、輪替與存放位置**

- **JWT 無法在到期前「收回」**：自包含的特性讓 API 不必查詢 AS，但代價是無法即時撤銷，對策是縮短 `exp`，視需要搭配 `jti` 撤銷清單，或改用不透明 Token 加 Introspection（RFC 7662）
- **Refresh Token 輪替**：每次換發都給一張新的並作廢舊的，若偵測到舊 Token 被重複使用，代表可能外洩，立即撤銷整個 Token 家族
- **綁定持有者**：DPoP（RFC 9449）或 mTLS（RFC 8705）讓 Token 只能由持有特定私鑰的客戶端使用，偷走也無法重放

| 瀏覽器端存放方式 | XSS 風險 | CSRF 風險 | 建議 |
| --- | --- | --- | --- |
| `localStorage` / `sessionStorage` | 高：任何注入的腳本都能讀取 | 低 | ❌ 不建議存放長效 Token |
| JavaScript 記憶體變數 | 中：重新整理即消失 | 低 | 可用於短效 Access Token |
| `HttpOnly`、`Secure`、`SameSite` Cookie | 低：腳本讀不到 | 需搭配 `SameSite` 與 CSRF Token | ✅ |
| BFF | 最低：Token 只存在後端 | 由 BFF 以 Session Cookie 處理 | ✅ 高安全需求 SPA 的首選 |

**BFF 模式**由一個輕量後端扮演 OAuth Client，負責與 AS 交換與保管 Token，瀏覽器只拿到 `HttpOnly` Session Cookie，前端程式碼從頭到尾碰不到 Token，XSS 也就偷不到，但注入的腳本仍能在使用者的分頁裡借用 Session 發請求，CSP 與輸出編碼這些 XSS 防護不能省

## How：授權模型與 RBAC

| 模型 | 判斷依據 | 優點 | 缺點 | 典型應用 |
| --- | --- | --- | --- | --- |
| RBAC | 使用者擁有的角色 | 直觀、容易稽核 | 規則一細就會「角色爆炸」 | 後台系統、Kubernetes |
| ABAC | 使用者、資源、環境的屬性 | 彈性極高（例如「只能在上班時間存取自己部門的資料」） | 規則難以理解與測試 | 金融、醫療等高合規場景 |
| ReBAC | 使用者與資源之間的關係 | 適合「分享」類情境（文件擁有者、協作者） | 需要專門的關係資料庫 | 協作工具，如 OpenFGA、SpiceDB |

實務上常見的組合是 **RBAC 為主、少量 ABAC 補強**：先用角色給出大方向，再用屬性處理「只能看自己的訂單」這類資料層級的限制，應用層 RBAC 有四個設計原則：

- **權限命名採「資源:動作」**：`orders:read`、`orders:refund`，角色只是一組權限的集合
- **檢查權限而不是檢查角色**：程式碼寫 `RequireAuthorization("orders:refund")`，而不是 `if role == "admin"`，日後調整角色時不必改程式
- **職責分離**：申請退款與核准退款不能是同一個角色
- **定期權限盤點**：離職、調職後的殘留權限是最常見的稽核缺失

Kubernetes RBAC 有四個物件：

| 物件 | 作用範圍 | 說明 |
| --- | --- | --- |
| `Role` | 單一 Namespace | 定義在某個 Namespace 內能對哪些資源做哪些動作 |
| `ClusterRole` | 整個叢集 | 叢集層級資源（Node、PV），或可重複使用的權限範本 |
| `RoleBinding` | 單一 Namespace | 把 Role 或 ClusterRole 綁定給使用者、群組或 ServiceAccount |
| `ClusterRoleBinding` | 整個叢集 | 把 ClusterRole 綁定到所有 Namespace，權限最大，務必謹慎 |

一個執行時要透過 K8s API 讀取設定與特定 Secret 的服務，權限應該長這樣（只用 Volume 或環境變數拿 Secret 的 Pod 由 kubelet 代為取得，不需要這組 Role）：

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: orders-api
  namespace: shop
automountServiceAccountToken: true    # 這個服務要呼叫 K8s API 才掛 Token，不需要的一律設 false
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: orders-api-reader
  namespace: shop
rules:
  - apiGroups: [""]
    resources: ["configmaps"]
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["secrets"]
    resourceNames: ["orders-api-db"]  # 只能讀這一個 Secret
    verbs: ["get"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: orders-api-reader
  namespace: shop
subjects:
  - kind: ServiceAccount
    name: orders-api
    namespace: shop
roleRef:
  kind: Role
  name: orders-api-reader
  apiGroup: rbac.authorization.k8s.io
```

```bash
SA=system:serviceaccount:shop:orders-api

kubectl auth can-i get configmaps -n shop --as="$SA"                 # yes
kubectl auth can-i get secret/orders-api-db -n shop --as="$SA"       # yes
kubectl auth can-i get secret/other-secret -n shop --as="$SA"        # no
kubectl auth can-i list secrets -n shop --as="$SA"                   # no
kubectl auth can-i delete pods -n shop --as="$SA"                    # no
kubectl auth can-i --list -n shop --as="$SA"                         # 列出所有可執行的動作
```

> Kubernetes RBAC 的高風險權限：① 對 Secret 的 `list` 與 `watch` 等同讀取該 Namespace 所有 Secret 的完整內容、② `pods/exec` 等於拿到容器的 Shell、③ `create pods` 可以掛載任意 Secret 或以特權模式啟動，形同提權、④ `escalate`、`bind`、`impersonate` 可以替自己加權限、⑤ 把 `cluster-admin` 綁給 CI/CD 的 ServiceAccount，審查 RBAC 時優先找這五項

自 Kubernetes 1.24 起，建立 ServiceAccount 不再自動產生永久有效的 Token Secret，Pod 內使用的是會自動輪替、有時效的 Projected Token，舊教學裡手動讀 `default-token-xxxxx` 的做法已過時，叢集本身的架構見 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/)

## How：傳輸與憑證，cert-manager 自動化

維運面上最大的風險不是演算法被破解，而是**憑證過期**：公開 TLS 憑證的最長效期正分階段縮短（2026 年 3 月起為 200 天，2029 年將降至 47 天），Let's Encrypt 也已於 2025 年停止寄送到期提醒信，人工更新已不可行，必須交給 cert-manager 這類工具自動處理並加上監控

cert-manager 的流程是：Ingress 或 Gateway 的 annotation（或直接宣告 Certificate 資源）、`Certificate`、`CertificateRequest`、`Order`（ACME）、`Challenge`（HTTP-01 或 DNS-01）、ACME CA（例如 Let's Encrypt）、最後寫進 Secret（`tls.crt` 與 `tls.key`）供入口使用

| 資源 | 作用 |
| --- | --- |
| `Issuer` | 只能在所屬 Namespace 內簽發憑證 |
| `ClusterIssuer` | 整個叢集共用的簽發者，最常見 |
| `Certificate` | 宣告「我要一張包含哪些網域、存放在哪個 Secret 的憑證」 |
| `CertificateRequest` / `Order` / `Challenge` | cert-manager 內部自動產生的中間資源，排錯時用 `kubectl describe` 逐層查看 |

cert-manager 預設在憑證剩下約三分之一效期時自動續期，也可用 `renewBefore` 自訂

| 比較 | HTTP-01 | DNS-01 |
| --- | --- | --- |
| 驗證方式 | CA 存取 `http://網域/.well-known/acme-challenge/...` | CA 查詢 `_acme-challenge.網域` 的 TXT 記錄 |
| 前提 | 網域可從公網以 80 Port 存取 | cert-manager 擁有 DNS 服務的 API 權限 |
| 萬用字元憑證 | ❌ 不支援 | ✅ 支援 `*.example.com` |
| 內網、私有叢集 | ❌ CA 連不到 | ✅ 不需對外開放 |
| 風險 | 低 | DNS API Token 外洩可能被拿來竄改 DNS，權限要限縮到單一 Zone |

Let's Encrypt 對正式環境有速率限制（例如每個註冊網域每週最多 50 張新憑證），設定錯誤反覆重試很容易被鎖，務必先用 Staging 環境測通再切到 Production，兩邊的 `solvers` 要一樣，Staging 測通才有意義：

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-staging
spec:
  acme:
    server: https://acme-staging-v02.api.letsencrypt.org/directory
    email: ops@example.com
    privateKeySecretRef:
      name: letsencrypt-staging-account-key
    solvers:
      # 萬用字元網域走 DNS-01（以 Cloudflare 為例）
      - selector:
          dnsZones:
            - example.com
        dns01:
          cloudflare:
            apiTokenSecretRef:
              name: cloudflare-api-token
              key: api-token
---
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: ops@example.com
    privateKeySecretRef:
      name: letsencrypt-prod-account-key
    solvers:                             # 與 Staging 相同
      - selector:
          dnsZones:
            - example.com
        dns01:
          cloudflare:
            apiTokenSecretRef:
              name: cloudflare-api-token
              key: api-token
```

在 Gateway 上加一行 annotation，cert-manager 就會自動建立對應的 Certificate，前提是先裝好 Gateway API 的 CRD，並在安裝 cert-manager 時開啟支援（1.21 起是 `--set config.gatewayAPI.enabled=true`，更早的版本欄位叫 `enableGatewayAPI`），這個支援預設關閉，只加 annotation 不會有任何反應：

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: public-gw
  namespace: shop
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  gatewayClassName: envoy            # 換成叢集裡實際的 GatewayClass
  listeners:
    - name: http
      protocol: HTTP
      port: 80
    - name: https
      hostname: shop.example.com     # 會成為憑證的 dnsNames，不可留空
      protocol: HTTPS
      port: 443
      tls:
        mode: Terminate
        certificateRefs:
          - name: shop-example-com-tls
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: shop
  namespace: shop
spec:
  parentRefs:
    - name: public-gw
      sectionName: https
  hostnames:
    - shop.example.com
  rules:
    - backendRefs:
        - name: shop-web
          port: 80
```

**強制 HTTPS**：HTTP 轉 HTTPS 的轉址在入口層（Ingress Controller、Gateway、Nginx）統一以 301 或 308 處理，應用程式不必各自處理，**HSTS** 則回應 `Strict-Transport-Security` 標頭，讓瀏覽器在有效期內直接以 HTTPS 連線，避免第一個明文請求被攔截降級，先用較短的 `max-age` 試行，確認所有子網域都支援 HTTPS 後再拉長，`preload` 一旦提交很難撤回，在 Gateway API 用一條 HTTPRoute 就能統一轉址：

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: http-to-https
  namespace: shop
spec:
  parentRefs:
    - name: public-gw
      sectionName: http
  rules:
    - filters:
        - type: RequestRedirect
          requestRedirect:
            scheme: https
            statusCode: 301
```

> 很多教學還在用的 ingress-nginx（Kubernetes 社群版）已於 2026 年 3 月退役並封存，之後發現的漏洞不會再修，還在用的叢集應遷移到 Gateway API 的實作，或仍在維護的 Ingress Controller（例如 Traefik），沿用 Ingress 時，`cert-manager.io/cluster-issuer` annotation 一樣有效

cert-manager 會輸出 Prometheus 指標 `certmanager_certificate_expiration_timestamp_seconds`，設定「14 天內到期」的告警，作為自動續期失敗時的最後防線（告警與指標的設計見 [可觀測性三要素實戰](/posts/observability-otel/)）：

```yaml
- alert: CertificateExpiringSoon
  expr: certmanager_certificate_expiration_timestamp_seconds - time() < 14 * 24 * 3600
  for: 1h
  labels:
    severity: warning
  annotations:
    summary: "憑證 {{ $labels.name }}（{{ $labels.namespace }}）將在 14 天內到期"
```

叢集內部服務之間的加密（mTLS）可交由內部 CA（cert-manager 的 CA Issuer）或 Service Mesh 自動簽發短效憑證處理

## How：機密管理，Secret 加密與 Vault

機密蔓延（Secret Sprawl）是常態：資料庫密碼出現在 `.env`、Git 歷史、CI 變數、Slack 訊息與 Wiki 上，好幾年沒換過，任何一處外洩都得全面換密碼，但沒人知道到底有哪些系統在用它

Kubernetes Secret 不是加密，有讀取權限的人一行就能還原明文：

```bash
kubectl get secret orders-api-db -n shop -o jsonpath='{.data.password}' | base64 -d
```

防護必須同時做到三件事：

1. **etcd 靜態加密**：預設 Secret 以未加密的形式存放在 etcd，拿到 etcd 備份就拿到所有密碼
2. **RBAC 嚴格限制**：只有需要的 ServiceAccount 能 `get` 指定名稱的 Secret
3. **避免二次外洩**：不把 Secret 印到日誌、不寫進映像檔、不提交到 Git

自建叢集在 kube-apiserver 透過 `--encryption-provider-config` 指定加密設定，建議使用 KMS v2（Kubernetes 1.29 起 GA）把主金鑰交給外部 KMS 管理：

```yaml
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources:
      - secrets
    providers:
      - kms:
          apiVersion: v2
          name: cloud-kms
          endpoint: unix:///var/run/kmsplugin/socket.sock
      - identity: {}   # 放在最後：讓尚未加密的舊資料仍可被讀取
```

```bash
# 啟用後，把既有的 Secret 全部重新寫入一次，才會以新設定加密
kubectl get secrets --all-namespaces -o json | kubectl replace -f -
```

託管服務（EKS、GKE、AKS）通常提供以雲端 KMS 進行信封加密的選項，請確認叢集是否已啟用，並把 KMS 金鑰的存取權限一併納入稽核，另外以環境變數注入密碼很方便，但它會被子行程繼承、出現在 `/proc/<pid>/environ`，也常在錯誤回報或除錯頁面中被整包印出，較安全的做法是把 Secret 以唯讀 Volume 掛載成檔案，由程式在啟動時讀取（.NET 可用 `AddKeyPerFile` 把整個目錄當成設定來源）

**Vault 的核心概念**

| 概念 | 說明 |
| --- | --- |
| Auth Method | 用什麼方式證明身分：Kubernetes ServiceAccount、AppRole、OIDC、雲端 IAM 等 |
| Policy | 以路徑為單位定義權限（`read`、`create`、`update`、`delete`、`list`），預設全部拒絕 |
| Secrets Engine | 機密的來源：KV（靜態鍵值）、Database（動態帳號）、PKI（簽發憑證）、Transit（加解密即服務） |
| Token / Lease | 登入後拿到有 TTL 的 Token，動態機密附帶 Lease，可續約或撤銷 |
| Seal / Unseal | Vault 啟動後是封存狀態，需以 Shamir 分片金鑰或雲端 KMS（Auto-unseal）解封 |
| Audit Device | 記錄每一次存取，誰在何時讀了哪個機密都可追溯 |

| 比較 | KV v2（靜態） | Database Secrets Engine（動態） |
| --- | --- | --- |
| 密碼從哪來 | 由人寫入 | Vault 在請求當下於資料庫建立臨時帳號 |
| 生命週期 | 直到有人手動更換 | 有 TTL，到期或撤銷時自動刪除帳號 |
| 外洩衝擊 | 長期有效，影響範圍難以評估 | 最多到 TTL 為止，且可精準撤銷單一 Lease |
| 稽核 | 只知道誰讀過密碼 | 每個應用實例有專屬帳號，資料庫日誌可直接對應 |
| 版本管理 | 支援多版本與回復 | 不適用 |

動態憑證的流程是：應用以 Kubernetes ServiceAccount Token 登入 Vault（`auth/kubernetes`）、拿到綁定 Policy 且有 TTL 的 Vault Token、讀取 `database/creds/app-readonly`、Vault 在 PostgreSQL 建立帶 `VALID UNTIL` 的臨時帳號並回傳 username、password 與 `lease_id`（TTL 1h）、應用以臨時帳號連線、Lease 到期或被撤銷時 Vault 撤銷權限並刪除帳號

最小權限的 Policy 範例：

```hcl
path "database/creds/app-readonly" {
  capabilities = ["read"]
}

path "secret/data/orders-api/*" {
  capabilities = ["read"]
}
```

| 方式 | 運作原理 | 機密是否落地成 K8s Secret | 適用情境 |
| --- | --- | --- | --- |
| Vault Agent Injector | 以 Sidecar 登入 Vault，把機密寫成 Pod 內的檔案並自動續約 | 否 | 需要動態機密與自動更新 |
| Vault Secrets Operator | Operator 依 CRD 同步 Vault 機密到 K8s Secret | 是 | 應用只認得原生 Secret |
| Secrets Store CSI Driver | 以 CSI Volume 在 Pod 啟動時掛載機密 | 預設否（可選擇同步） | 多種後端（Vault、雲端 Secret Manager）統一介面 |
| External Secrets Operator | 依 CRD 從外部系統同步成 K8s Secret | 是 | 已使用雲端 Secret Manager、需要多後端支援 |

> 授權變更：HashiCorp 於 2023 年 8 月將 Vault、Terraform 等產品的授權由 MPL 2.0 改為 BSL 1.1，限制與 HashiCorp 構成競爭的商業用途，HashiCorp 其後由 IBM 收購，社群因此從 MPL 時期的 Vault 原始碼分支出 **OpenBao**，由 Linux Foundation 託管並維持 MPL 2.0，API 與 Vault 大致相容，一般企業內部自用多數不受影響，但若要把機密管理包裝進自家商業產品，請先與法務確認，同樣的情形也發生在 Terraform 與 OpenTofu，見 [Terraform × Ansible](/posts/terraform-ansible-iac/)

## Lab：Keycloak、cert-manager 與 Vault

環境需求：Ubuntu 24.04、Docker、`jq`、Python 3（Lab A），`kind`、`kubectl`、`helm`（Lab B，安裝方式依各官方文件）

> 本 Lab 全部使用開發模式，嚴禁用於正式環境：Keycloak 的 `start-dev` 以 HTTP 執行並使用內嵌資料庫，Vault 的 dev server 把資料存在記憶體、自動解封、直接給出 Root Token 且不啟用 TLS，範例中的密碼都是刻意寫明的假值，正式環境請改由機密管理系統產生

**Lab A：Keycloak 簽發 Token，自己驗證 JWT**

```bash
sudo apt install -y jq python3-venv

docker run -d --name keycloak -p 8080:8080 \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin \
  -e KC_BOOTSTRAP_ADMIN_PASSWORD=lab-only-admin-password \
  quay.io/keycloak/keycloak:latest start-dev   # 正式環境請固定版本號

# 等待 Keycloak 就緒
until curl -sf http://localhost:8080/realms/master > /dev/null; do sleep 3; done

kc() { docker exec keycloak /opt/keycloak/bin/kcadm.sh "$@"; }
kc config credentials --server http://localhost:8080 --realm master \
  --user admin --password lab-only-admin-password
kc create realms -s realm=demo -s enabled=true
kc create clients -r demo \
  -s clientId=orders-worker \
  -s enabled=true \
  -s publicClient=false \
  -s serviceAccountsEnabled=true \
  -s standardFlowEnabled=false \
  -s directAccessGrantsEnabled=false \
  -s secret=lab-only-client-secret
```

用 Discovery 找到端點，以 Client Credentials 取得 Token：

```bash
curl -s http://localhost:8080/realms/demo/.well-known/openid-configuration \
  | jq '{issuer, token_endpoint, jwks_uri}'

TOKEN=$(curl -sS -X POST http://localhost:8080/realms/demo/protocol/openid-connect/token \
  -d grant_type=client_credentials \
  -d client_id=orders-worker \
  -d client_secret=lab-only-client-secret | jq -r .access_token)

echo "${TOKEN:0:40}..."   # 確認有拿到 Token
```

驗證腳本（想用 .NET 驗證的話，把前面的 `JwtBearer` 設定指向這個 Realm 即可）：

```py
# validate_jwt.py
import os
import sys

import jwt  # PyJWT

ISSUER = os.environ.get("ISSUER", "http://localhost:8080/realms/demo")
AUDIENCE = os.environ.get("AUDIENCE")  # 例如 orders-api；未設定時略過 aud 檢查（僅限 Lab）
JWKS_URL = f"{ISSUER}/protocol/openid-connect/certs"

token = sys.argv[1]
print("header:", jwt.get_unverified_header(token))

jwks_client = jwt.PyJWKClient(JWKS_URL)
signing_key = jwks_client.get_signing_key_from_jwt(token)  # 依 kid 挑選公鑰

claims = jwt.decode(
    token,
    signing_key.key,
    algorithms=["RS256"],  # 白名單：絕不接受 none 或 HS256
    issuer=ISSUER,
    audience=AUDIENCE,
    options={"require": ["exp", "iat", "iss"], "verify_aud": AUDIENCE is not None},
    leeway=30,
)
print("valid claims:", claims)
```

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install "pyjwt[crypto]"
python validate_jwt.py "$TOKEN"
```

預期 Header 中可看到 `alg: RS256` 與 `kid`，接著印出通過驗證的 Claims（含 `iss`、`exp`、`azp: orders-worker` 等），再做兩個失效測試：

```bash
# ① 竄改簽章 → 預期 InvalidSignatureError
python validate_jwt.py "${TOKEN%.*}.AAAA"

# ② 等待 Token 過期（Keycloak 預設 Access Token 效期為 5 分鐘）→ 預期 ExpiredSignatureError
sleep 360 && python validate_jwt.py "$TOKEN"
```

延伸練習是 PKCE 參數怎麼產生（實際的使用者登入流程可用瀏覽器搭配一個 `publicClient=true`、`standardFlowEnabled=true` 的 Client 練習）：

```bash
CODE_VERIFIER=$(openssl rand -base64 48 | tr -d '=+/' | cut -c1-64)
CODE_CHALLENGE=$(printf '%s' "$CODE_VERIFIER" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')
echo "verifier=$CODE_VERIFIER"
echo "challenge=$CODE_CHALLENGE"   # 放進 /authorize 的 code_challenge，並帶 code_challenge_method=S256
```

**Lab B：cert-manager 以自建 CA 簽發憑證，加 RBAC 驗證**

```bash
kind create cluster --name sec-lab

helm repo add jetstack https://charts.jetstack.io --force-update
helm install cert-manager jetstack/cert-manager \
  --namespace cert-manager --create-namespace \
  --set crds.enabled=true

kubectl -n cert-manager rollout status deploy/cert-manager-webhook
```

```yaml
# ca-issuer.yaml：以 Self-signed Issuer 建立 Lab 專用的根 CA，再建立 CA ClusterIssuer
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: selfsigned-bootstrap
spec:
  selfSigned: {}
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: lab-root-ca
  namespace: cert-manager
spec:
  isCA: true
  commonName: lab-root-ca
  secretName: lab-root-ca-secret
  privateKey:
    algorithm: ECDSA
    size: 256
  issuerRef:
    name: selfsigned-bootstrap
    kind: ClusterIssuer
    group: cert-manager.io
---
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: lab-ca-issuer
spec:
  ca:
    secretName: lab-root-ca-secret
```

```yaml
# demo-cert.yaml：申請一張服務憑證
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: demo-tls
  namespace: default
spec:
  secretName: demo-tls
  duration: 2160h      # 90 天
  renewBefore: 360h    # 到期前 15 天續期
  dnsNames:
    - demo.lab.local
  issuerRef:
    name: lab-ca-issuer
    kind: ClusterIssuer
```

```bash
kubectl apply -f ca-issuer.yaml
kubectl apply -f demo-cert.yaml
kubectl get clusterissuer               # 預期兩個 Issuer 皆為 READY True
kubectl get certificate demo-tls        # 預期 READY True

kubectl get secret demo-tls -o jsonpath='{.data.tls\.crt}' | base64 -d \
  | openssl x509 -noout -subject -issuer -dates -ext subjectAltName
# 預期：issuer 為 lab-root-ca，SAN 包含 DNS:demo.lab.local
```

若 `READY` 一直是 `False`，依序查看中間資源找出卡住的環節：

```bash
kubectl describe certificate demo-tls
kubectl get certificaterequest
kubectl -n cert-manager logs deploy/cert-manager --tail=50
```

套用前面的 RBAC 範例（存成 `orders-api-rbac.yaml`）並驗證最小權限：

```bash
kubectl create namespace shop
kubectl -n shop create secret generic orders-api-db --from-literal=password=lab-only-db-password
kubectl -n shop create secret generic other-secret --from-literal=token=lab-only-token
kubectl apply -f orders-api-rbac.yaml

SA=system:serviceaccount:shop:orders-api
kubectl auth can-i get secret/orders-api-db -n shop --as="$SA"   # yes
kubectl auth can-i get secret/other-secret -n shop --as="$SA"    # no
kubectl auth can-i list secrets -n shop --as="$SA"               # no

# 親眼確認 Secret 只是 base64
kubectl -n shop get secret orders-api-db -o jsonpath='{.data.password}' | base64 -d
```

**Lab C：Vault 動態簽發 PostgreSQL 臨時帳號**

```bash
docker network create vault-lab

docker run -d --name pg --network vault-lab \
  -e POSTGRES_PASSWORD=lab-only-pg-password \
  -e POSTGRES_DB=appdb \
  postgres:17

docker run -d --name vault-dev --network vault-lab --cap-add=IPC_LOCK \
  -e VAULT_DEV_ROOT_TOKEN_ID=lab-only-root-token \
  -p 8200:8200 hashicorp/vault

v() { docker exec -e VAULT_ADDR=http://127.0.0.1:8200 -e VAULT_TOKEN=lab-only-root-token vault-dev vault "$@"; }
v status    # 預期 Sealed: false、Storage Type: inmem
```

在 PostgreSQL 建立給 Vault 使用的管理帳號與測試資料：

```bash
docker exec -i pg psql -U postgres -d appdb <<'SQL'
CREATE ROLE vault_admin WITH LOGIN PASSWORD 'lab-only-vault-admin' CREATEROLE;
CREATE TABLE orders (id serial PRIMARY KEY, item text);
INSERT INTO orders (item) VALUES ('keyboard'), ('mouse');
GRANT SELECT ON ALL TABLES IN SCHEMA public TO vault_admin WITH GRANT OPTION;
SQL
```

設定 Database Secrets Engine，`revocation_statements` 要自己寫，因為內建的撤銷流程會連 Sequence 的權限一起撤，`vault_admin` 對 `orders_id_seq` 沒有權限，那一步失敗後 Vault 就不會刪除帳號：

```bash
v secrets enable database

v write database/config/appdb \
  plugin_name=postgresql-database-plugin \
  allowed_roles=app-readonly \
  'connection_url=postgresql://{{username}}:{{password}}@pg:5432/appdb?sslmode=disable' \
  username=vault_admin \
  password=lab-only-vault-admin

v write database/roles/app-readonly \
  db_name=appdb \
  creation_statements="CREATE ROLE \"{{name}}\" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'; GRANT SELECT ON ALL TABLES IN SCHEMA public TO \"{{name}}\";" \
  revocation_statements="REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM \"{{name}}\"; DROP ROLE IF EXISTS \"{{name}}\";" \
  default_ttl=1h \
  max_ttl=24h

# 正式環境務必執行：讓 Vault 輪替管理帳號密碼，之後只有 Vault 知道
v write -force database/rotate-root/appdb
```

以最小權限的應用 Token 取得臨時帳號：

```bash
cat > orders-api.hcl <<'HCL'
path "database/creds/app-readonly" {
  capabilities = ["read"]
}
HCL
docker cp orders-api.hcl vault-dev:/tmp/orders-api.hcl
v policy write orders-api /tmp/orders-api.hcl

APP_TOKEN=$(v token create -policy=orders-api -ttl=15m -field=token)
app() { docker exec -e VAULT_ADDR=http://127.0.0.1:8200 -e VAULT_TOKEN="$APP_TOKEN" vault-dev vault "$@"; }

app read database/creds/app-readonly      # ✅ 取得 username、password、lease_id、lease_duration 1h
app kv get secret/anything                # ❌ 預期 permission denied
```

用臨時帳號連線，再撤銷 Lease：

```bash
# 將 <USER> 與 <PASS> 換成上一步取得的值
docker exec pg psql "postgresql://<USER>:<PASS>@localhost:5432/appdb" -c 'SELECT * FROM orders;'          # ✅ 可讀取
docker exec pg psql "postgresql://<USER>:<PASS>@localhost:5432/appdb" -c "INSERT INTO orders (item) VALUES ('x');"   # ❌ permission denied

v lease revoke -sync <LEASE_ID>   # -sync 等撤銷真的完成，失敗時會直接報錯
docker exec pg psql "postgresql://<USER>:<PASS>@localhost:5432/appdb" -c 'SELECT 1;'   # ❌ 帳號已被刪除，登入失敗
```

這就是動態機密的核心價值：每次取得的帳號都不同、只有讀取權限、一小時後自動消失，懷疑外洩時撤銷單一 Lease 即可，不必通知所有服務一起換密碼，在 .NET 這邊要注意動態帳號連 username 都會換，而 `NpgsqlDataSource` 的帳號是固定的，所以要在 Lease 到期前用新的帳號密碼重建一個 `NpgsqlDataSource` 再汰換舊的，如果只想輪替密碼，Vault 端改用 static role（帳號固定、定期換密碼），Npgsql 端搭配 `UsePeriodicPasswordProvider` 就夠了

**清理**

```bash
docker rm -f keycloak vault-dev pg
docker network rm vault-lab
kind delete cluster --name sec-lab
deactivate 2>/dev/null; rm -rf .venv validate_jwt.py orders-api.hcl
```

## 自我檢查

**知識**

- PKCE 解決了什麼攻擊？為什麼 RFC 9700 建議連有 Client Secret 的機密客戶端也要使用 PKCE？
- 一個 API 只驗證了 JWT 的簽章，沒有檢查 `aud`，攻擊者可以怎麼利用？如果同時沒有限制演算法，又會多出哪種攻擊？
- 在 Kubernetes 中，為什麼授予某個 ServiceAccount `list secrets` 權限，實際上比 `get` 單一 Secret 危險得多？

**技能**

- 把 Lab A 的驗證腳本加上 `aud` 檢查：在 Keycloak 為 Client 設定 Audience Mapper，讓 Token 帶上 `orders-api`，並以 `AUDIENCE=orders-api` 執行驗證
- 在 Lab B 的叢集中，為一個前端 Gateway 設定 cert-manager 自動簽發，並以 PromQL 寫出「7 天內到期」的告警規則

**情境**

- 資安團隊通知你，某個服務的資料庫密碼被提交到公開的 GitHub Repo 已經三天，列出 1 小時內的處置步驟（輪替、撤銷、稽核日誌追查、Git 歷史清除），以及事後如何以 Vault 動態機密與掃描工具避免再次發生（掃描工具見 [DevSecOps 應用與容器安全](/posts/devsecops-container-security/)）

## 重點整理

- **驗證與授權**：所有客戶端使用 Authorization Code + PKCE，服務對服務使用 Client Credentials，停用 Implicit 與 Password Grant，JWT 驗證五件事缺一不可：演算法白名單、簽章（JWKS 加 `kid`）、`iss`、`aud`、`exp` 與 `nbf`，Access Token 短效加 Refresh Token 輪替，高安全需求的 SPA 採用 BFF，權限檢查「權限」而非「角色」，Kubernetes 每個工作負載一個 ServiceAccount
- **傳輸與憑證**：憑證全面交給 cert-manager 自動簽發與續期，先 Staging 後 Production，入口層統一轉 HTTPS 並啟用 HSTS，憑證到期時間納入告警
- **機密管理**：Kubernetes Secret 必須開 etcd 靜態加密（優先 KMS v2）並以 `resourceNames` 限縮讀取範圍，能用動態機密就不要用靜態密碼，機密以檔案掛載優先於環境變數，選用 Vault 前確認 BSL 授權是否影響你的情境，必要時評估 OpenBao

參考：[RFC 9700 OAuth 2.0 Security BCP](https://www.rfc-editor.org/rfc/rfc9700)、[RFC 7636 PKCE](https://www.rfc-editor.org/rfc/rfc7636)、[RFC 8725 JWT BCP](https://www.rfc-editor.org/rfc/rfc8725)、[OpenID Connect Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html)、[Kubernetes RBAC](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)、[cert-manager](https://cert-manager.io/docs/)、[Vault PostgreSQL Secrets Engine](https://developer.hashicorp.com/vault/docs/secrets/databases/postgresql)、[OpenBao](https://openbao.org/)、[Keycloak](https://www.keycloak.org/documentation)

身分與憑證守住了入口，應用與容器本身的漏洞怎麼在交付流程裡擋下來，[下一篇](/posts/devsecops-container-security/)談 DevSecOps
