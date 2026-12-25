---
title: 登入與授權：OAuth2、OIDC、JWT 與 BFF
description: "SPA 的 Token 該放哪裡？只驗 JWT 簽章為什麼不夠？登入系統要自架 Keycloak、買雲端服務還是用框架內建帳號？這篇從 PKCE 流程、OIDC、JWT 驗證與常見攻擊，走到用 ASP.NET Core 寫一個 Token 不進瀏覽器的最小 BFF，再到 RBAC 與資料層級的授權，附 Keycloak 簽發與驗證 Token 的 Lab"
pubDate: 2026-11-06
tags: [security, oauth, dotnet, architecture]
series: architect-handbook
draft: true
seriesOrder: 18
---

許多資安事件不是密碼被破解，而是「驗證通過後，權限給太大」，在 .NET 專案裡常看到的是這種：JWT 驗證寫了，但 `aud` 沒檢查，別的服務的 Token 拿來一樣能用，前端為了方便把 Token 放進 `localStorage`，一個 XSS 就整張被帶走，這篇處理第一道防線：你是誰、能做什麼，傳輸有沒有被看到交給[憑證自動化](/posts/cert-automation/)，密碼和金鑰放在哪裡交給[機密管理](/posts/secrets-management/)，TLS 握手與信任鏈的原理見 [網路基石與通訊協定](/posts/network-protocols-http/)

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

前端這一側的細節各有專文：[瀏覽器儲存機制](/posts/browser-storage/)、[CSRF 與 SameSite Cookie](/posts/csrf-samesite-cookie/)、[XSS 與 CSP](/posts/xss-csp/)

## How：用 ASP.NET Core 寫一個最小的 BFF

登入、回呼、換發、登出全部寫在 BFF 裡，前端只剩下「呼叫同源的 `/api`，收到 401 就導去登入」，一次登入的路徑是：

1. 前端導向 `/bff/login`，BFF 產生 `state`、`nonce` 與 PKCE 參數，轉到身分服務
2. 使用者登入後轉回 `/signin-oidc`，BFF 用 `code` 與 `code_verifier` 換到三張 Token，驗證 ID Token
3. Token 存在伺服器，瀏覽器只拿到一個裝著鍵值的 Cookie
4. 前端呼叫 `/api/orders/1`，BFF 依 Cookie 找到 Access Token，換成 `Authorization` 標頭轉給後端 API
5. Access Token 快到期時，BFF 自己用 Refresh Token 換新，前端不會察覺

需要 `Microsoft.AspNetCore.Authentication.OpenIdConnect` 套件：

```cs
// Program.cs
using System.Net.Http.Headers;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;

const string Cookie = CookieAuthenticationDefaults.AuthenticationScheme;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddMemoryCache();
builder.Services.AddDistributedMemoryCache();               // 多台主機時換成 AddStackExchangeRedisCache
builder.Services.AddSingleton<ITicketStore, ServerSideTicketStore>();
builder.Services.AddSingleton<TokenRefresher>();
builder.Services.AddHttpClient("orders", c => c.BaseAddress = new Uri(builder.Configuration["OrdersApi"]!));

builder.Services.AddAuthentication(Cookie)
    .AddCookie(o =>
    {
        o.Cookie.Name = "__Host-bff";                       // __Host- 前綴：必須 Secure、Path=/、不能指定 Domain
        o.Cookie.SecurePolicy = CookieSecurePolicy.Always;
        o.Cookie.SameSite = SameSiteMode.Strict;            // HttpOnly 預設就是 true
        // API 呼叫沒登入要回 401，不要轉址到登入頁，fetch 跟著跨站轉址只會得到 CORS 錯誤
        o.Events.OnRedirectToLogin = ctx => { ctx.Response.StatusCode = 401; return Task.CompletedTask; };
        o.Events.OnRedirectToAccessDenied = ctx => { ctx.Response.StatusCode = 403; return Task.CompletedTask; };
        o.Events.OnValidatePrincipal = ctx =>
            ctx.HttpContext.RequestServices.GetRequiredService<TokenRefresher>().EnsureFreshAsync(ctx);
    })
    .AddOpenIdConnect("oidc", o =>
    {
        o.Authority = builder.Configuration["Oidc:Authority"];
        o.ClientId = builder.Configuration["Oidc:ClientId"];
        o.ClientSecret = builder.Configuration["Oidc:ClientSecret"];   // 開發機放 user-secrets，不進 appsettings.json
        o.ResponseType = OpenIdConnectResponseType.Code;    // 預設是 id_token，一定要改，PKCE 預設就會開
        o.Scope.Add("offline_access");                      // 要 Refresh Token，Keycloak 本來就會給，不必加這行
        o.Scope.Add("orders:read");
        o.MapInboundClaims = false;
        o.TokenValidationParameters.NameClaimType = "name";
        o.SaveTokens = true;                                // 存進登入票證，實際位置由 SessionStore 決定
    });
builder.Services.AddOptions<CookieAuthenticationOptions>(Cookie)
    .Configure<ITicketStore>((o, store) => o.SessionStore = store);    // Cookie 裡只剩一個鍵值
builder.Services.AddAuthorization();

var app = builder.Build();

// 跨來源的請求帶不了自訂標頭，除非通過 CORS 預檢，而這個 BFF 從不開放 CORS
app.Use(async (ctx, next) =>
{
    var guarded = ctx.Request.Path.StartsWithSegments("/api") || ctx.Request.Path.StartsWithSegments("/bff/user");
    if (guarded && ctx.Request.Headers["X-CSRF"] != "1")
    {
        ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
        return;
    }
    await next();
});
app.UseAuthentication();
app.UseAuthorization();

app.MapGet("/bff/login", (string? returnUrl) => Results.Challenge(
    new AuthenticationProperties { RedirectUri = RedirectHttpResult.IsLocalUrl(returnUrl) ? returnUrl : "/" },
    ["oidc"]));

app.MapGet("/bff/user", (HttpContext ctx) => Results.Ok(new { name = ctx.User.Identity!.Name }))
    .RequireAuthorization();

app.MapPost("/bff/logout", () => Results.SignOut(
    new AuthenticationProperties { RedirectUri = "/" }, [Cookie, "oidc"]));

app.MapMethods("/api/orders/{**path}", ["GET", "POST", "PUT", "DELETE"],
    async (HttpContext ctx, IHttpClientFactory http) =>
{
    var client = http.CreateClient("orders");
    var target = new Uri(client.BaseAddress!, ctx.Request.GetEncodedPathAndQuery()["/api".Length..]);
    // 組完網址再檢查一次，/api/orders/%252e%252e/admin 會在這一步還原成 /admin
    if (!new PathString(target.AbsolutePath).StartsWithSegments("/orders"))
    {
        ctx.Response.StatusCode = StatusCodes.Status404NotFound;
        return;
    }

    using var request = new HttpRequestMessage(new HttpMethod(ctx.Request.Method), target);
    request.Headers.Authorization = new("Bearer", await ctx.GetTokenAsync("access_token"));
    if (ctx.Request.ContentType is { } type)
    {
        request.Content = new StreamContent(ctx.Request.Body);
        request.Content.Headers.ContentType = MediaTypeHeaderValue.Parse(type);
    }

    using var response = await client.SendAsync(
        request, HttpCompletionOption.ResponseHeadersRead, ctx.RequestAborted);
    ctx.Response.StatusCode = (int)response.StatusCode;
    ctx.Response.ContentType = response.Content.Headers.ContentType?.ToString();
    await response.Content.CopyToAsync(ctx.Response.Body, ctx.RequestAborted);
}).RequireAuthorization();

app.Run();
```

`SaveTokens` 只是把 Token 放進登入票證，票證預設整包加密後塞進 Cookie，Token 其實還是跟著 Cookie 到了瀏覽器，要真的留在伺服器得實作 `ITicketStore`：

```cs
// ServerSideTicketStore.cs
using System.Security.Cryptography;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Caching.Distributed;

public class ServerSideTicketStore(IDistributedCache cache, IDataProtectionProvider dp) : ITicketStore
{
    private readonly IDataProtector _protector = dp.CreateProtector("bff-session");

    public async Task<string> StoreAsync(AuthenticationTicket ticket)
    {
        var key = "bff:" + Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        await RenewAsync(key, ticket);
        return key;
    }

    public Task RenewAsync(string key, AuthenticationTicket ticket) =>
        cache.SetAsync(key, _protector.Protect(TicketSerializer.Default.Serialize(ticket)),   // Redis 裡也不放明文 Token
            new DistributedCacheEntryOptions { AbsoluteExpiration = ticket.Properties.ExpiresUtc });

    public async Task<AuthenticationTicket?> RetrieveAsync(string key) =>
        await cache.GetAsync(key) is { } bytes ? TicketSerializer.Default.Deserialize(_protector.Unprotect(bytes)) : null;

    public Task RemoveAsync(string key) => cache.RemoveAsync(key);
}
```

換發要處理的是並行，頁面一打開同時發出八個請求、Access Token 又剛好到期時，八個請求會拿同一張 Refresh Token 去換，身分服務開了輪替的話，第二個請求就會被當成外洩，整個 Token 家族作廢，使用者莫名被登出：

```cs
// TokenRefresher.cs
using System.Globalization;
using System.Net;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;

public class TokenRefresher(
    IHttpClientFactory http, IOptionsMonitor<OpenIdConnectOptions> oidc, IMemoryCache cache)
{
    private readonly Lock _gate = new();

    public async Task EnsureFreshAsync(CookieValidatePrincipalContext ctx)
    {
        var expiresAt = DateTimeOffset.Parse(ctx.Properties.GetTokenValue("expires_at")!, CultureInfo.InvariantCulture);
        if (expiresAt - DateTimeOffset.UtcNow > TimeSpan.FromMinutes(1)) return;

        var refreshToken = ctx.Properties.GetTokenValue("refresh_token");
        var fresh = refreshToken is null ? null : await RefreshOnce(refreshToken);
        if (fresh is null)                                  // Refresh Token 失效：結束 Session，前端會收到 401
        {
            ctx.RejectPrincipal();
            await ctx.HttpContext.SignOutAsync(ctx.Scheme.Name);
            return;
        }

        ctx.Properties.UpdateTokenValue("access_token", fresh.AccessToken);
        ctx.Properties.UpdateTokenValue("refresh_token", fresh.RefreshToken ?? refreshToken!);
        ctx.Properties.UpdateTokenValue("expires_at",
            DateTimeOffset.UtcNow.AddSeconds(int.Parse(fresh.ExpiresIn)).ToString("o", CultureInfo.InvariantCulture));
        ctx.ShouldRenew = true;                             // 寫回 SessionStore
    }

    // 一個頁面常同時發好幾個請求，同一張 Refresh Token 只能換一次，讓它們共用同一次換發的結果
    private async Task<OpenIdConnectMessage?> RefreshOnce(string refreshToken)
    {
        var cacheKey = (nameof(TokenRefresher), refreshToken);
        Task<OpenIdConnectMessage?> task;
        lock (_gate)
        {
            task = cache.GetOrCreate(cacheKey, e =>
            {
                e.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(1);
                return Refresh(refreshToken);
            })!;
        }
        try { return await task; }
        catch { cache.Remove(cacheKey); throw; }            // 網路錯誤不是登出的理由，下次再試
    }

    private async Task<OpenIdConnectMessage?> Refresh(string refreshToken)
    {
        var options = oidc.Get("oidc");
        var config = await options.ConfigurationManager!.GetConfigurationAsync(CancellationToken.None);
        using var response = await http.CreateClient().PostAsync(config.TokenEndpoint, new FormUrlEncodedContent(
            new Dictionary<string, string>
            {
                ["grant_type"] = "refresh_token",
                ["refresh_token"] = refreshToken,
                ["client_id"] = options.ClientId!,
                ["client_secret"] = options.ClientSecret!,
            }));
        if (response.StatusCode == HttpStatusCode.BadRequest) return null;   // invalid_grant
        response.EnsureSuccessStatusCode();
        return new OpenIdConnectMessage(await response.Content.ReadAsStringAsync());
    }
}
```

前端就很短，`X-CSRF` 是固定值，不是秘密，它的作用是讓跨來源的請求一定要先過 CORS 預檢：

```ts
export async function api(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('X-CSRF', '1')
  const res = await fetch(path, { ...init, headers })
  if (res.status === 401) {
    location.href = `/bff/login?returnUrl=${encodeURIComponent(location.pathname + location.search)}`
  }
  return res
}
```

登出用一般表單送出 `<form method="post" action="/bff/logout">`，因為瀏覽器要整頁跟著轉到身分服務，連那邊的 Session 一起結束，只清掉自己的 Cookie，下次按登入會直接又進來

**幾個容易寫錯的地方**

- **`SameSite` 不能單獨擋 CSRF**：`Strict` 只看是不是同站，被接管的 `blog.example.com` 對 `app.example.com` 仍算同站，所以再加自訂標頭，而且這個 BFF 絕對不要開 CORS
- **代理的目的地要寫死**：不要做成 `/proxy?url=...`，那等於把使用者的 Access Token 送到任何地方，路徑也要在組完網址之後再檢查，少了那個檢查，`/api/orders/%252e%252e/admin/x` 會被還原成後端的 `/admin/x`
- **`returnUrl` 只接受站內路徑**：`RedirectHttpResult.IsLocalUrl` 從 .NET 10 起提供，少了它，登入網址就成了釣魚用的轉址服務
- **API 要自己驗 Token**：BFF 只負責把 Cookie 換成 Token，後端 API 的 `aud`、scope 與資料歸屬檢查一項都不能省
- **一律用 HTTPS**：`__Host-` 前綴的 Cookie 與 OIDC 回呼用的 Cookie 都要求 `Secure`，開發機先跑 `dotnet dev-certs https --trust`
- **多台主機**：票證改存 Redis，Data Protection 的金鑰也要共用，否則換一台就解不開 Cookie，換發的合併只在同一台有效，要嘛讓同一個使用者固定連到同一台，要嘛用分散式鎖，或在身分服務設定允許極短時間內重複使用
- **Session 與 Refresh Token 一起到期**：`ExpireTimeSpan` 預設 14 天且會展延，改成和 Refresh Token 的壽命一致，免得 Cookie 還在、Token 卻換不動

上線時最簡單的部署是讓 BFF 直接提供前端打包好的靜態檔，前端與 `/api` 天生同源，Nuxt 專案本來就有伺服器端，同樣的事可以寫在 Nitro 的 server routes，流程與檢查項目完全一樣，代理的部分這裡只轉方法、本文、狀態碼與 `Content-Type`，需要串流、WebSocket 或完整標頭轉送時換成 [YARP](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/yarp/direct-forwarding)，登入與換發的程式碼可以原封不動留著，前端的路由守衛與選單權限見 [Vue 後台的登入與權限](/posts/vue-admin-auth/)

2026 年 8 月發布的 [RFC 10017](https://www.rfc-editor.org/rfc/rfc10017)（OAuth 2.0 for Browser-Based Applications）把 BFF、由後端代取 Token、純前端三種架構的威脅逐一比較，上面的 Cookie 屬性、自訂標頭與代理限制都是照它的要求寫的，但它也提醒把 Session 放在伺服器會增加擴充的負擔，流量很大時可以改回加密的 Cookie，代價是 Token 會以加密的形式經過瀏覽器，也沒辦法從伺服器端直接砍掉某個 Session

## When：身分系統自架、買服務，還是用內建帳號

| 比較 | 框架內建（ASP.NET Core Identity） | 雲端身分服務（Entra External ID、Auth0、Okta） | 自架（Keycloak） |
| --- | --- | --- | --- |
| 提供什麼 | 帳號、密碼、MFA、Passkey（.NET 10 起），資料在自己的資料庫 | 完整 OIDC、社群登入、企業 SSO | 完整 OIDC、社群登入、企業 SSO |
| 你要維運 | 資料表與寄信 | 幾乎沒有 | 資料庫、TLS、升級、備份、多副本 |
| 多個應用單一登入 | ❌ | ✅ | ✅ |
| 主要代價 | 之後要接 SSO 得搬家 | 依使用量計費、受制於廠商 | 它掛了，所有系統都不能登入 |
| 適合 | 只有一個網站、沒有別的系統要共用帳號 | 沒有專人維運、要快速支援企業客戶 | 資料必須留在自己機房，且有人能維運 |

選的順序是：只有一個網站、沒有第三方要接，用內建帳號加 Cookie 登入就好，根本不需要 OAuth，也沒有 Token 要藏，出現第二個應用、行動 App，或客戶要求用公司帳號登入時，再導入 OIDC，這時先看雲端服務，只有資料落地、成本或客製化真的不允許才自架，自己寫一個發 Token 的服務通常是最貴的選項，真的需要把授權伺服器嵌進 .NET 應用時，用 OpenIddict 這類實作了規格的函式庫，不要從 `JwtSecurityTokenHandler` 開始刻，ASP.NET Core Identity 的 `MapIdentityApi` 雖然也能發 Token，但那是它自己的格式，不是 JWT，官方也說明它不打算當成完整的 Token 伺服器

應用程式只依賴標準的 OIDC，不要到處呼叫某一家的 SDK，之後換身分服務時，改的就只有 `Authority` 與 Client 設定，但使用者的密碼雜湊能不能搬走，簽約前要先問清楚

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

權限檢查擋得住「一般員工按退款」，擋不住「A 會員看 B 會員的訂單」，兩個人的權限一模一樣，差別在資料屬於誰，最不容易漏的寫法是把擁有者放進查詢條件，查不到就回 404，連「這張訂單存在」都不透露：

```cs
app.MapGet("/orders/{id:int}", (int id, ClaimsPrincipal user, OrderStore orders) =>
    orders.Find(id, ownerId: user.FindFirstValue("sub")!) is { } order
        ? Results.Ok(order)
        : Results.NotFound());
```

`FindFirstValue("sub")` 要先在 `AddJwtBearer` 設 `o.MapInboundClaims = false`，否則 `sub` 會被改名成一長串的 `ClaimTypes.NameIdentifier`，這類漏洞掃描工具抓不到，要靠整合測試守住，寫法見 [DevSecOps 應用與容器安全](/posts/devsecops-container-security/)，Kubernetes 自己也有一套 RBAC，管的是「哪個工作負載能讀哪個 Secret」，放在[機密管理](/posts/secrets-management/)

## Lab：Keycloak 簽發 Token，自己驗證 JWT

環境需求：Ubuntu 24.04、Docker、`jq`、Python 3

> Keycloak 的 `start-dev` 以 HTTP 執行並使用內嵌資料庫，嚴禁用於正式環境，範例中的密碼都是刻意寫明的假值

**啟動並建立 Client**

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

想看懂 BFF 替你做了什麼，可以自己算一次 PKCE 參數：

```bash
CODE_VERIFIER=$(openssl rand -base64 48 | tr -d '=+/' | cut -c1-64)
CODE_CHALLENGE=$(printf '%s' "$CODE_VERIFIER" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')
echo "verifier=$CODE_VERIFIER"
echo "challenge=$CODE_CHALLENGE"   # 放進 /authorize 的 code_challenge，並帶 code_challenge_method=S256
```

**清理**

```bash
docker rm -f keycloak
deactivate 2>/dev/null; rm -rf .venv validate_jwt.py
```

## 自我檢查

**知識**

- PKCE 解決了什麼攻擊？為什麼 RFC 9700 建議連有 Client Secret 的機密客戶端也要使用 PKCE？
- 一個 API 只驗證了 JWT 的簽章，沒有檢查 `aud`，攻擊者可以怎麼利用？如果同時沒有限制演算法，又會多出哪種攻擊？
- BFF 的 Session Cookie 已經設了 `SameSite=Strict`，為什麼還要檢查自訂標頭？為什麼開了 CORS 會讓這個檢查失效？

**技能**

- 把 Lab 的驗證腳本加上 `aud` 檢查：在 Keycloak 為 Client 設定 Audience Mapper，讓 Token 帶上 `orders-api`，並以 `AUDIENCE=orders-api` 執行驗證
- 在 Lab 的 Realm 建一個開啟 `standardFlowEnabled` 的機密 Client 與一個測試使用者，把 BFF 接上去，用瀏覽器開發者工具確認 `localStorage` 與回應裡都找不到 Token

**情境**

- 公司有三個內部系統各自維護帳號，新來的大客戶要求員工用自己公司的帳號登入，說明你會選哪一種身分方案、三個系統的遷移順序，以及切換期間兩套登入怎麼並存

## 重點整理

- **流程**：有使用者參與的客戶端一律 Authorization Code + PKCE，服務對服務用 Client Credentials，停用 Implicit 與 Password Grant
- **JWT**：驗證五件事缺一不可：演算法白名單、簽章（JWKS 加 `kid`）、`iss`、`aud`、`exp` 與 `nbf`，Access Token 短效加 Refresh Token 輪替
- **BFF**：Token 留在伺服器，瀏覽器只有 `HttpOnly` Cookie，CSRF 用 `SameSite` 加自訂標頭擋，換發要合併並行請求，代理的目的地要寫死
- **選型**：一個網站用內建帳號，多個應用才需要 OIDC，能不自架就不自架
- **授權**：檢查權限而非角色，資料屬於誰放進查詢條件，查不到就回 404

參考：[RFC 9700 OAuth 2.0 Security BCP](https://www.rfc-editor.org/rfc/rfc9700)、[RFC 10017 OAuth 2.0 for Browser-Based Applications](https://www.rfc-editor.org/rfc/rfc10017)、[RFC 7636 PKCE](https://www.rfc-editor.org/rfc/rfc7636)、[RFC 8725 JWT BCP](https://www.rfc-editor.org/rfc/rfc8725)、[OpenID Connect Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html)、[ASP.NET Core 的 OIDC 登入](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/configure-oidc-web-authentication)、[Keycloak](https://www.keycloak.org/documentation)

知道是誰、能做什麼之後，下一個問題是這些 Token 與 Cookie 在路上有沒有被看到，[下一篇](/posts/cert-automation/)談憑證怎麼自動簽發、續期與監控
