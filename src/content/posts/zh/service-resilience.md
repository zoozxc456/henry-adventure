---
title: 服務韌性：逾時、重試、熔斷與冪等
description: "下游變慢會不會拖垮自己？重試會不會重複扣款？該同步呼叫還是發事件？從 Timeout、Retry、Circuit Breaker 的設定，到補償、伺服器端的冪等鍵與限流降級，再到什麼時候才需要 Service Mesh，附 Polly 與 Istio Lab"
pubDate: 2026-12-25
tags: [architecture, resilience, service-mesh]
series: architect-handbook
draft: true
seriesOrder: 23
---

假設金流商某天下午變慢，原本 200 毫秒回應變成 30 秒，結帳的請求全部卡在等待，執行緒和連線被佔滿，接著連商品頁都打不開，但商品頁根本不需要金流，更糟的是客人等不到回應，又按了一次付款，隔天客服收到一堆重複扣款的電話

這兩件事是同一個問題的兩面：**別人壞掉時不要跟著壞，重試的時候不要做兩次**，這篇從「該不該當場呼叫對方」開始，再談呼叫失敗怎麼處理、重送怎麼不出事，最後是把這些搬到基礎設施層的 Service Mesh

## When：同步呼叫還是發事件

最穩的呼叫是不用呼叫，先問一句：**使用者按下按鈕後，沒有這個結果，畫面能不能回答他？** 能，就不需要當場等

| 比較 | 同步（HTTP、gRPC） | 事件（訊息） |
| --- | --- | --- |
| 對方停機時 | 自己也做不了 | 先存下來，恢復後補做 |
| 使用者看到 | 馬上知道結果 | 「處理中」，稍後通知 |
| 一致性 | 當下就確定 | 晚幾秒到幾分鐘 |
| 除錯 | 一條呼叫鏈 | 要靠 Trace 和訊息 ID 串 |
| 適合 | 查詢、需要立刻回答的檢查 | 通知別人「發生了什麼」 |

用下單這個流程走一遍：

| 步驟 | 選擇 | 理由 |
| --- | --- | --- |
| 查商品價格與庫存 | 同步 | 畫面上就要顯示 |
| 保留庫存 | 同步 | 賣完要當場告訴客人，不能付完錢才說沒貨 |
| 扣款 | 同步發起，結果可能稍後才到 | 要導去付款頁，但不能假設一定等得到回應 |
| 通知倉庫出貨 | 事件 | 客人不用等，倉庫系統停機也不該擋住下單 |
| 開發票、寄信、累積點數 | 事件 | 晚幾分鐘沒有人在意 |

**預設用事件，只有當場就要答案的才同步**，同步呼叫的鏈越長越脆弱，三個可用性 99.9% 的服務串在一起，整體只剩 99.7%，事件要送得可靠，發送端需要 [Outbox](/posts/ddd-domain-event-outbox/)，Broker 那一側見 [Kafka 事件驅動架構](/posts/kafka-event-driven/)

## How：Timeout、Retry、Circuit Breaker、Bulkhead

必須同步呼叫的地方，每一次都可能遇到網路抖動、下游過載或部署中的重啟，開頭那種連鎖失效，靠四種策略一起擋：

| 策略 | 解決的問題 | 關鍵設定 | 注意事項 |
| --- | --- | --- | --- |
| Timeout | 無止盡的等待耗盡資源 | 每次嘗試的逾時加整體逾時 | 預設逾時通常太長，必須明確設定 |
| Retry | 短暫性錯誤 | 次數、指數退避、Jitter | 只重試冪等操作，重試會放大下游負載 |
| Circuit Breaker | 下游已經掛了還一直打，加速它的死亡 | 失敗比例、取樣時間、最小流量、熔斷時間 | 熔斷時要有降級策略（快取、預設值、友善錯誤） |
| Bulkhead | 單一下游拖垮整個服務的資源 | 每個下游獨立的併發上限與佇列 | 對應 Polly 的 Rate Limiter 與 Concurrency Limiter |

Retry 一定要加 Jitter：如果一千個客戶端同時失敗、又都在「1 秒、2 秒、4 秒」後重試，它們會在同一瞬間再次打爆下游（Thundering Herd），加入隨機抖動可以把重試分散開來

Circuit Breaker 是一個三態的狀態機：

<figure class="diagram" tabindex="0"><img src="/diagrams/software-architecture-patterns/circuit-breaker.svg" alt="熔斷器狀態機：Closed 在失敗比例超過門檻時進入 Open，Open 在熔斷時間到期後進入 Half-Open，Half-Open 試探成功回到 Closed、失敗則回到 Open" width="600" height="292" loading="lazy" decoding="async"><figcaption>Closed 放行並統計失敗比例，Open 直接拒絕，Half-Open 放少量請求試探</figcaption></figure>

- **Closed**：請求正常通過，同時統計失敗比例
- **Open**：直接拒絕請求（Polly 會丟出 `BrokenCircuitException`），不打下游，讓它有喘息時間
- **Half-Open**：放少量請求試探，成功就恢復，失敗就再次熔斷

Polly v8 以 Resilience Pipeline 為核心，微軟在其上提供 `Microsoft.Extensions.Http.Resilience`，可直接掛在 `IHttpClientFactory` 上，大部分情況一行就夠，但它預設連 POST 都會重試，建立訂單、扣款這類請求可能被執行兩次，要記得關掉：

```cs
// dotnet add package Microsoft.Extensions.Http.Resilience
builder.Services
    .AddHttpClient<InventoryClient>(c => c.BaseAddress = new Uri("http://inventory"))
    // 內建：限流、整體逾時、重試、熔斷、單次逾時
    .AddStandardResilienceHandler(o => o.Retry.DisableForUnsafeHttpMethods());
```

不調整的話，[預設值](https://learn.microsoft.com/en-us/dotnet/core/resilience/http-resilience)是這樣，由外到內：

| 策略 | 預設 |
| --- | --- |
| 限流 | 同時 1000 個，不排隊 |
| 整體逾時 | 30 秒 |
| 重試 | 3 次，指數退避加 Jitter，從 2 秒開始 |
| 熔斷 | 30 秒內至少 100 個請求、失敗達 10%，熔斷 5 秒 |
| 單次逾時 | 10 秒 |

30 秒對結帳頁太長，100 個請求對流量小的內部服務又永遠達不到，熔斷等於沒開，這兩個最常需要改，需要客製化時，自行組裝 Pipeline：

```cs
builder.Services
    .AddHttpClient<PaymentClient>(c => c.BaseAddress = new Uri("http://payment"))
    .AddResilienceHandler("payment", pipeline =>
    {
        pipeline.AddTimeout(TimeSpan.FromSeconds(10));              // 整體逾時（含所有重試）

        var retry = new HttpRetryStrategyOptions
        {
            MaxRetryAttempts = 3,
            Delay = TimeSpan.FromMilliseconds(200),
            BackoffType = DelayBackoffType.Exponential,
            UseJitter = true
        };
        retry.DisableForUnsafeHttpMethods();                        // POST、PUT、PATCH、DELETE 不重試，避免重複扣款
        pipeline.AddRetry(retry);

        pipeline.AddCircuitBreaker(new HttpCircuitBreakerStrategyOptions
        {
            FailureRatio = 0.5,                                      // 失敗比例 ≥ 50%
            SamplingDuration = TimeSpan.FromSeconds(30),             // 在 30 秒內統計
            MinimumThroughput = 20,                                  // 至少 20 個請求才判斷
            BreakDuration = TimeSpan.FromSeconds(15)                 // 熔斷 15 秒
        });

        pipeline.AddTimeout(TimeSpan.FromSeconds(2));               // 每次嘗試的逾時
    });
```

關掉之後付款就不會自動重試，如果這個 `HttpClient` 送出的每個 `POST` 都帶了冪等鍵，而且對方保證支援，就可以拿掉那一行，讓它安全地重試，冪等鍵的做法在後面

> 策略順序有意義：Pipeline 由外往內執行，最外層的 Timeout 限制「整件事」的總時間，最內層的 Timeout 限制「每一次嘗試」，Retry 包在 Circuit Breaker 外面，熔斷時重試會立刻收到 `BrokenCircuitException`，而不會真的打到下游

> 不要層層重試：如果 Gateway、Service Mesh、應用程式各自重試 3 次，每層最多打 4 次（1 次原始加 3 次重試），一個失敗的請求最多會在下游被放大成 4 × 4 × 4 = 64 次，整條呼叫鏈只選一層負責重試（通常是最靠近呼叫端的應用層，或 Mesh 其中之一），其餘層只做 Timeout，要注意 Istio 沒有設定時[預設就會重試 2 次](https://istio.io/latest/docs/reference/config/networking/virtual-service/#HTTPRetry)，條件是連線失敗、串流被拒這類通常還沒處理到的錯誤，由應用層負責重試的話，要在 `VirtualService` 明確寫 `retries.attempts: 0`

## How：做到一半失敗，補償一次

保留庫存和扣款是兩個服務，沒有共同的資料庫交易，扣款被拒時，前面保留的庫存要自己放回去，這叫補償：

```cs
public enum CheckoutResult { Paid, Declined, Pending }

public sealed class CheckoutHandler(InventoryClient inventory, PaymentClient payments)
{
    public async Task<CheckoutResult> HandleAsync(Guid orderId, decimal amount, CancellationToken ct)
    {
        await inventory.ReserveAsync(orderId, ct);

        var result = await payments.PayAsync(orderId, amount, ct);
        if (result == CheckoutResult.Declined)
            await inventory.ReleaseAsync(orderId, CancellationToken.None);   // 補償：把庫存放回去

        return result;   // Pending 不能補償，錢可能已經扣了
    }
}

public sealed class InventoryClient(HttpClient http)
{
    // PUT 加上固定的網址，重送幾次都是同一筆保留
    public async Task ReserveAsync(Guid orderId, CancellationToken ct) =>
        (await http.PutAsync($"reservations/{orderId}", null, ct)).EnsureSuccessStatusCode();

    public async Task ReleaseAsync(Guid orderId, CancellationToken ct) =>
        (await http.DeleteAsync($"reservations/{orderId}", ct)).EnsureSuccessStatusCode();
}

public sealed class PaymentClient(HttpClient http)
{
    public async Task<CheckoutResult> PayAsync(Guid orderId, decimal amount, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "payments");
        request.Headers.Add("Idempotency-Key", $"order-{orderId}");   // 同一張訂單永遠用同一個鍵
        request.Content = JsonContent.Create(new { orderId, amount });

        try
        {
            using var response = await http.SendAsync(request, ct);
            return response.StatusCode switch
            {
                HttpStatusCode.Created => CheckoutResult.Paid,
                HttpStatusCode.PaymentRequired => CheckoutResult.Declined,
                _ => CheckoutResult.Pending,   // 503、409：結果還不知道
            };
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            return CheckoutResult.Pending;     // 逾時不等於失敗
        }
    }
}
```

讓下游回 201、402、503 各跑一次，實際呼叫的順序是：

```txt
Paid      PUT reservation → POST payment
Declined  PUT reservation → POST payment → DELETE reservation
Pending   PUT reservation → POST payment
```

重點在第三種：**明確被拒才補償，結果不明不能補償**，逾時的時候錢可能已經扣了，這時候放掉庫存，就變成收了錢沒有貨，要先用同一個冪等鍵去問清楚，掛上韌性處理之後，逾時和熔斷會變成 Polly 的 `TimeoutRejectedException` 與 `BrokenCircuitException`，兩者都繼承 `ExecutionRejectedException`，`catch` 要一起接

這段程式還有一個洞：扣款被拒之後、放回庫存之前，程式剛好重啟，庫存就永遠卡住，兩步的流程可以替保留加上期限，過期自動放掉，步驟再多一點，或是有人會問「這張單卡在哪」，就要把進度存進資料庫，完整的狀態表、逾時與人工介入見[跨 Context 的長流程](/posts/ddd-saga-long-process/)

## How：冪等鍵，伺服器端怎麼做

客戶端沒收到回應時，唯一的辦法就是再送一次，所以**會改變資料的 API 要能分辨「這是同一次」**，做法是客戶端產生一個 `Idempotency-Key` 標頭，重送時帶一樣的值，伺服器記住這個鍵的結果，[IETF 有一份草案](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/)在規範這個標頭，2026 年 12 月還不是正式標準，但 [Stripe](https://docs.stripe.com/api/idempotent_requests) 等金流商早就這樣做

「先查有沒有這個鍵，沒有再處理」是最常見的錯誤寫法，兩個請求同時進來，兩個都查不到，就扣了兩次，正確的做法是**靠資料庫的唯一鍵決定誰先佔到**：

```sql
CREATE TABLE idempotency_keys (
    client_id     text        NOT NULL,
    key           text        NOT NULL,
    request_hash  text        NOT NULL,
    locked_until  timestamptz,               -- 有人正在處理，到期代表那個行程可能死了
    status_code   int,                       -- 還沒有結果時是 NULL
    response_body text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (client_id, key)
);

CREATE TABLE payments (
    id         uuid PRIMARY KEY,
    order_id   uuid          NOT NULL,
    amount     numeric(18,2) NOT NULL,
    charge_id  text          NOT NULL
);
```

```cs
public sealed class IdempotencyStore(NpgsqlConnection connection)
{
    public async Task<Claim> ClaimAsync(string clientId, string key, string hash, CancellationToken ct)
    {
        // 沒人用過就佔下來，鎖過期或已釋放就接手，一句 SQL 決定誰贏
        var claimed = await connection.ExecuteAsync(new CommandDefinition("""
            INSERT INTO idempotency_keys AS k (client_id, key, request_hash, locked_until)
            VALUES (@clientId, @key, @hash, now() + interval '1 minute')
            ON CONFLICT (client_id, key) DO UPDATE SET locked_until = excluded.locked_until
            WHERE k.status_code IS NULL
              AND k.request_hash = excluded.request_hash
              AND (k.locked_until IS NULL OR k.locked_until < now())
            """, new { clientId, key, hash }, cancellationToken: ct));
        if (claimed == 1)
            return new Claim(ClaimOutcome.Claimed);

        var row = await connection.QuerySingleAsync<(string Hash, int? StatusCode, string? Body)>(
            new CommandDefinition("""
                SELECT request_hash, status_code, response_body
                FROM idempotency_keys WHERE client_id = @clientId AND key = @key
                """, new { clientId, key }, cancellationToken: ct));

        if (row.Hash != hash)
            return new Claim(ClaimOutcome.Mismatch);
        return row.StatusCode is { } code
            ? new Claim(ClaimOutcome.Completed, code, row.Body)
            : new Claim(ClaimOutcome.InProgress);
    }

    // 下面兩個不收 CancellationToken：錢已經扣了，客戶端斷線也要把結果寫完
    public async Task CompleteAsync(string clientId, string key, Payment payment, int statusCode, string body)
    {
        await connection.OpenAsync();
        await using var tx = await connection.BeginTransactionAsync();
        await connection.ExecuteAsync(
            "INSERT INTO payments (id, order_id, amount, charge_id) VALUES (@Id, @OrderId, @Amount, @ChargeId)",
            payment, tx);
        await connection.ExecuteAsync("""
            UPDATE idempotency_keys SET status_code = @statusCode, response_body = @body, locked_until = NULL
            WHERE client_id = @clientId AND key = @key
            """, new { clientId, key, statusCode, body }, tx);
        await tx.CommitAsync();   // 業務資料和回應同一個交易
    }

    public Task ReleaseAsync(string clientId, string key) => connection.ExecuteAsync(
        "UPDATE idempotency_keys SET locked_until = NULL WHERE client_id = @clientId AND key = @key",
        new { clientId, key });
}
```

端點依照佔到或沒佔到決定怎麼回：

```cs
app.MapPost("/payments", async (
    HttpContext http, PayRequest request, IdempotencyStore store,
    PaymentGateway gateway, CancellationToken ct) =>
{
    var key = http.Request.Headers["Idempotency-Key"].ToString();
    if (key is { Length: 0 or > 255 })
        return Results.Problem("Idempotency-Key header is required", statusCode: 400);

    // 正式環境用驗證過的身分，不同客戶用到同一個 key 才不會互相看到結果
    var clientId = http.User.Identity?.Name ?? "demo";
    var hash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(request)));

    var claim = await store.ClaimAsync(clientId, key, hash, ct);
    switch (claim.Outcome)
    {
        case ClaimOutcome.Mismatch:
            return Results.Problem("Key was used with a different request", statusCode: 422);
        case ClaimOutcome.InProgress:
            return Results.Problem("Original request is still running, retry later", statusCode: 409);
        case ClaimOutcome.Completed:
            return Results.Content(claim.Body, "application/json", statusCode: claim.StatusCode);
    }

    string chargeId;
    try
    {
        // 往下游也要帶鍵：我們可能在扣款成功後、寫入結果前當掉
        chargeId = await gateway.ChargeAsync($"{clientId}:{key}", request.Amount, ct);
    }
    catch (HttpRequestException)
    {
        await store.ReleaseAsync(clientId, key);   // 結果不明，讓客戶端用同一個鍵再試
        return Results.Problem("Payment result is unknown, retry with the same key", statusCode: 503);
    }

    var payment = new Payment(Guid.CreateVersion7(), request.OrderId, request.Amount, chargeId);
    var body = JsonSerializer.Serialize(payment, JsonSerializerOptions.Web);
    await store.CompleteAsync(clientId, key, payment, 201, body);

    return Results.Content(body, "application/json", statusCode: 201);
});
```

在本機用 PostgreSQL 18 加一個假的金流商，實際打出來的結果：

| 情況 | 回應 |
| --- | --- |
| 沒帶鍵 | 400 |
| 第一次 | 201 |
| 同一個鍵再送一次 | 201，內容完全相同 |
| 同一個鍵，但金額不同 | 422 |
| 同一個鍵，五個請求同時到 | 一個 201，四個 409，之後再送得到 201 |
| 扣款成功但回應逾時 | 503，用同一個鍵再送得到 201 |

最後一種情況總共呼叫了金流商兩次，實際只扣了一次，因為**往下游也帶了同一個鍵**，自己的資料表擋不住「扣款成功、還沒寫入結果就當機」，要靠對方也做冪等，對方不支援的話，就用訂單編號先查一次再決定要不要重扣

- **鍵由客戶端產生，在按下按鈕前就決定**：每次重送都產生新的，等於沒做，對內的呼叫用 `order-{orderId}` 這種由業務決定的值最穩
- **比對內容**：同一個鍵搭配不同的金額，一定是客戶端寫錯，直接拒絕
- **不要存「結果不明」**：上面遇到逾時就釋放鎖，存下來的話，之後怎麼重送都是失敗
- **鎖要有期限**：處理到一半當機的請求，一分鐘後別人可以接手，這個時間要大於最長的處理時間
- **定期清理**：保留時間要長過客戶端最久的重送時間，一天到一週都常見，過期就刪，業務上真的不能重複的，另外在資料表加唯一限制，例如一張訂單只能有一筆成功付款

`PUT`、`DELETE` 只要設計成固定網址，天生就冪等，不用這一套，前面的保留庫存就是這樣做

## How：撐不住時，先保住重要的

重試和熔斷處理的是別人壞掉，流量超過自己的上限時，則要**主動拒絕不重要的請求**，全部都收只會全部都慢，事先把功能分成三級：

| 等級 | 例子 | 滿載時 |
| --- | --- | --- |
| 一定要活著 | 下單、付款、登入 | 保留資源給它 |
| 可以簡化 | 商品列表、庫存數字 | 改用快取，顯示「庫存充足」 |
| 可以先關掉 | 報表匯出、推薦商品 | 回 503，請稍後再試 |

ASP.NET Core 內建的限流就能做到第三級，限制同時執行的數量，超過立刻拒絕：

```cs
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status503ServiceUnavailable;
    options.OnRejected = (context, _) =>
    {
        context.HttpContext.Response.Headers.RetryAfter = "5";
        return ValueTask.CompletedTask;
    };
    // 報表最多同時跑 10 個，不排隊，把資源留給下單
    options.AddConcurrencyLimiter("reports", o => { o.PermitLimit = 10; o.QueueLimit = 0; });
});
```

```cs
app.MapGet("/reports/monthly", BuildReportAsync).RequireRateLimiting("reports");
```

同時送 14 個報表請求，10 個 200、4 個立刻收到 503，不會排隊把執行緒佔滿，這個上限是每個執行個體各算各的，開三台就是 30 個，要多少才對，用[壓測](/posts/load-testing-engineering/)量出來，不要用猜的

## How：Service Mesh，Istio 與 Linkerd

當服務數量成長到幾十個、使用多種語言時，在每個服務裡各自實作重試、熔斷、mTLS、指標收集，會出現版本不一、行為不一致的問題，Service Mesh 把這些網路層的關注點從應用程式抽出來，交給基礎設施統一處理，它分成兩個平面：

- **Data Plane**：實際攔截並轉送流量的代理，Istio 使用 Envoy，Linkerd 使用以 Rust 撰寫的 linkerd2-proxy
- **Control Plane**：管理代理的設定、簽發工作負載憑證、收集遙測，Istio 的是 istiod，以 xDS 把設定下發給每個代理，服務之間的流量則由兩端的代理以 mTLS 加密

| 比較 | Sidecar 模式 | Ambient 模式 |
| --- | --- | --- |
| 架構 | 每個 Pod 注入一個 Envoy 容器 | 每個 Node 一個 ztunnel 負責 L4（mTLS、遙測），需要 L7 功能時再部署 waypoint proxy |
| 資源成本 | 高：代理數量等於 Pod 數量 | 低：L4 共用、L7 按需啟用 |
| 導入方式 | 需重啟 Pod 才能注入 | 為 Namespace 加上標籤即可加入，不需重啟應用 |
| L7 功能 | 全部可用 | 需要部署 waypoint 後才有 L7 路由、重試等功能 |
| 成熟度 | 最成熟、生態最完整 | Istio 1.24（2024 年 11 月）起進入 GA |

| 能力 | 說明 | Istio 資源 |
| --- | --- | --- |
| mTLS 零信任 | 服務間流量自動加密，並以工作負載身分（SPIFFE ID）互相驗證 | `PeerAuthentication`（STRICT 模式） |
| 流量切分 | 依權重或 Header 把流量導向不同版本，實現金絲雀發布（見 [CI/CD 與發布策略](/posts/cicd-release-strategy/)） | `VirtualService` 與 `DestinationRule`，或 Gateway API `HTTPRoute` |
| 重試與逾時 | 在代理層統一設定 | `VirtualService` 的 `retries`、`timeout` |
| 熔斷與異常剔除 | 限制連線池大小，把連續回傳 5xx 的實例暫時移出負載平衡 | `DestinationRule` 的 `connectionPool`、`outlierDetection` |
| 授權策略 | 「只有 Order Service 能呼叫 Payment Service」 | `AuthorizationPolicy` |
| 可觀測性 | 自動產生請求指標、存取日誌與 Trace Span，但應用程式要自己把收到的 `traceparent` 標頭轉傳給下游，Span 才串得成同一條 Trace | 搭配 Prometheus、Grafana、Jaeger（見 [可觀測性三要素](/posts/observability-otel/)） |

> Mesh 的 Outlier Detection 以「單一實例」為單位，把壞掉的 Pod 剔除，流量轉給健康的實例，應用層熔斷則以「整個下游服務」為單位，所有實例都壞時快速失敗並降級，兩者互補，不是二選一

| 比較 | Istio | Linkerd |
| --- | --- | --- |
| Data Plane | Envoy（功能完整、可擴充） | linkerd2-proxy（Rust，輕量專用） |
| 設計哲學 | 功能全面，支援 Sidecar 與 Ambient 兩種模式 | 簡單、零設定即有 mTLS，操作負擔低 |
| 學習曲線 | 較陡，CRD 與設定選項多 | 較平緩 |
| 發行模式 | CNCF 畢業專案，社群持續發布穩定版 | 開源專案持續提供 edge 版本，依 2024 年的官方公告，自 2.15 起專案不再自行發布 stable 版本，穩定版改由 Buoyant 等廠商提供（導入前請確認最新授權條款） |

> 先問「真的需要 Mesh 嗎」：少於十來個服務、單一語言（例如全部 .NET）的團隊，用 `Microsoft.Extensions.Http.Resilience`、OpenTelemetry 加 Kubernetes NetworkPolicy 往往就足夠，Mesh 適合服務數量多、多語言、需要統一 mTLS 與流量治理的組織，導入前要評估維運人力與延遲成本，Kubernetes 基礎見 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/)

## Lab：Polly 熔斷器與 Istio 流量切分

環境需求：.NET 8 以上 SDK，Lab 2 另外需要 Docker、kind、kubectl、istioctl

**Lab 1：用 Polly 觀察熔斷器狀態變化**

```bash
dotnet new console -n BreakerDemo && cd BreakerDemo
dotnet add package Polly
```

```cs
// Program.cs
using Polly;
using Polly.CircuitBreaker;

var pipeline = new ResiliencePipelineBuilder()
    .AddCircuitBreaker(new CircuitBreakerStrategyOptions
    {
        FailureRatio = 0.5,
        MinimumThroughput = 4,
        SamplingDuration = TimeSpan.FromSeconds(10),
        BreakDuration = TimeSpan.FromSeconds(3),
        ShouldHandle = new PredicateBuilder().Handle<HttpRequestException>(),
        OnOpened = _ => { Console.WriteLine("⚡ Circuit OPEN"); return default; },
        OnHalfOpened = _ => { Console.WriteLine("🔎 Circuit HALF-OPEN"); return default; },
        OnClosed = _ => { Console.WriteLine("✅ Circuit CLOSED"); return default; }
    })
    .Build();

var downstreamHealthy = false;

for (var i = 1; i <= 12; i++)
{
    if (i == 9) downstreamHealthy = true;   // 模擬下游在第 9 次左右恢復

    try
    {
        pipeline.Execute(() =>
        {
            if (!downstreamHealthy) throw new HttpRequestException("503 from inventory");
        });
        Console.WriteLine($"#{i} success");
    }
    catch (BrokenCircuitException)
    {
        Console.WriteLine($"#{i} rejected immediately (circuit is open)");
    }
    catch (HttpRequestException ex)
    {
        Console.WriteLine($"#{i} failed: {ex.Message}");
    }

    await Task.Delay(500);
}
```

```bash
dotnet run
```

實際跑出來的輸出，時間點可能有一行左右的差異：

```txt
#1 failed: 503 from inventory
#2 failed: 503 from inventory
#3 failed: 503 from inventory
⚡ Circuit OPEN
#4 failed: 503 from inventory
#5 rejected immediately (circuit is open)
#6 rejected immediately (circuit is open)
#7 rejected immediately (circuit is open)
#8 rejected immediately (circuit is open)
#9 rejected immediately (circuit is open)
🔎 Circuit HALF-OPEN
✅ Circuit CLOSED
#10 success
#11 success
#12 success
```

`rejected immediately` 的那幾次完全沒有執行到下游程式碼，這就是熔斷器保護下游、也保護呼叫端執行緒的方式

**Lab 2：kind 加 Istio，金絲雀流量切分**

```bash
kind create cluster --name mesh-lab
istioctl install --set profile=demo -y
kubectl create namespace shop
kubectl label namespace shop istio-injection=enabled
```

```yaml
# echo.yaml：v1 與 v2 兩個版本加測試用客戶端
apiVersion: apps/v1
kind: Deployment
metadata:
  name: echo-v1
  namespace: shop
spec:
  replicas: 2
  selector:
    matchLabels: { app: echo, version: v1 }
  template:
    metadata:
      labels: { app: echo, version: v1 }
    spec:
      containers:
        - name: echo
          image: hashicorp/http-echo
          args: ["-text=v1"]
          ports:
            - containerPort: 5678
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: echo-v2
  namespace: shop
spec:
  replicas: 1
  selector:
    matchLabels: { app: echo, version: v2 }
  template:
    metadata:
      labels: { app: echo, version: v2 }
    spec:
      containers:
        - name: echo
          image: hashicorp/http-echo
          args: ["-text=v2"]
          ports:
            - containerPort: 5678
---
apiVersion: v1
kind: Service
metadata:
  name: echo
  namespace: shop
spec:
  selector: { app: echo }
  ports:
    - name: http
      port: 80
      targetPort: 5678
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: client
  namespace: shop
spec:
  replicas: 1
  selector:
    matchLabels: { app: client }
  template:
    metadata:
      labels: { app: client }
    spec:
      containers:
        - name: client
          image: curlimages/curl
          command: ["sleep", "infinity"]
```

```bash
kubectl apply -f echo.yaml
kubectl -n shop rollout status deploy/echo-v1 deploy/echo-v2 deploy/client
kubectl -n shop get pods     # 每個 Pod 的 READY 應為 2/2（應用容器加 Envoy sidecar）
```

```yaml
# traffic.yaml：版本子集、熔斷與 90 / 10 流量切分
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata:
  name: echo
  namespace: shop
spec:
  host: echo
  trafficPolicy:
    connectionPool:
      tcp:
        maxConnections: 100
      http:
        http1MaxPendingRequests: 50
        maxRequestsPerConnection: 10
    outlierDetection:
      consecutive5xxErrors: 5
      interval: 10s
      baseEjectionTime: 30s
      maxEjectionPercent: 50
  subsets:
    - name: v1
      labels: { version: v1 }
    - name: v2
      labels: { version: v2 }
---
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata:
  name: echo
  namespace: shop
spec:
  hosts:
    - echo
  http:
    - route:
        - destination: { host: echo, subset: v1 }
          weight: 90
        - destination: { host: echo, subset: v2 }
          weight: 10
      timeout: 3s
```

```bash
kubectl apply -f traffic.yaml

# 發送 100 個請求並統計版本分佈
kubectl -n shop exec deploy/client -c client -- \
  sh -c 'for i in $(seq 1 100); do curl -s http://echo; done' | sort | uniq -c
```

預期輸出類似（比例會有自然波動）：

```txt
     91 v1
      9 v2
```

把 `weight` 改成 50 與 50 或 0 與 100 後重新 apply，即可模擬金絲雀發布的逐步放量與一鍵回滾，`outlierDetection` 在這裡只示範寫法，`http-echo` 不會回 5xx，所以看不到剔除，`networking.istio.io/v1` 自 Istio 1.22 起提供，叢集安裝的版本更舊時請改用 `v1beta1`，Istio 也支援以 Gateway API 的 `HTTPRoute`（`backendRefs` 加 `weight`）達成相同的流量切分

```bash
kind delete cluster --name mesh-lab
```

## 自我檢查

**知識**

- 為什麼「逾時」不能當成「失敗」處理？扣款逾時之後，正確的下一步是什麼？
- 冪等鍵為什麼不能「先查再寫」？兩個請求同時到達時會發生什麼事？
- Service Mesh 的 Outlier Detection 與應用層的 Circuit Breaker 分別以什麼為單位運作？請各舉一個只有它能處理的故障情境

**技能**

- 在 Lab 1 的外層加上重試，觀察熔斷打開之後，重試還會不會打到下游
- 替你手上一個會建立資料的 API 加上冪等鍵，寫一個測試，用同一個鍵同時送十個請求，確認資料只有一筆

**情境**

- 金流商回應從 200 毫秒變成 30 秒，持續一小時，你的系統哪些功能會受影響？列出每一個同步呼叫金流的地方、目前的逾時設定，以及使用者會看到什麼

## 重點整理

- **先減少同步呼叫**：當場不需要答案的改用事件，對方停機也不會擋住你
- **逾時、重試、熔斷一起設**：逾時一定要明確設定，重試要有 Jitter，而且整條呼叫鏈只讓一層負責
- **結果不明不是失敗**：只有明確被拒才補償，其他情況用同一個冪等鍵再問一次
- **冪等靠唯一鍵，不靠先查**：往下游也要帶鍵
- **Mesh 是規模問題的答案**：服務不多、語言單一時，應用層的韌性套件就夠了

參考：[.NET Resilience](https://learn.microsoft.com/en-us/dotnet/core/resilience/)、[Polly](https://www.pollydocs.org/)、[Circuit Breaker Pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker)、[ASP.NET Core Rate Limiting](https://learn.microsoft.com/en-us/aspnet/core/performance/rate-limit)、[Istio](https://istio.io/latest/docs/)、[Linkerd](https://linkerd.io/)、[Kubernetes Gateway API](https://gateway-api.sigs.k8s.io/)

這些功夫都是「把函式呼叫變成網路呼叫」的代價，所以拆服務之前要先算清楚划不划算，下一篇 [單體拆分](/posts/monolith-strangler/)談什麼時候值得拆、第一個拆誰，以及怎麼拆到一半還退得回去
