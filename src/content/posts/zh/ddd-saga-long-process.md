---
title: 跨 Context 的長流程：狀態、逾時與人工介入
description: "保留庫存、扣款、出貨走到一半沒有下文，訂單卡住了誰會發現？比較 Saga 的協調式與編舞式，用一張流程狀態表記錄走到哪一步，處理逾時、補償、晚到的回應，最後留一個人工介入的出口"
pubDate: 2026-12-25
tags: [ddd, architecture, csharp, event-driven]
series: ddd
seriesOrder: 8
---

假設訂單系統加上了線上付款，流程變成三步：倉儲保留庫存、帳務扣款、倉儲出貨，某天客服接到電話：「我三天前就付錢了，怎麼還沒出貨？」查資料庫，訂單停在 `Placed`，庫存保留著，帳務說有扣款，倉儲說沒收到出貨通知，沒有任何錯誤紀錄，因為**沒有一個地方知道這張單本來應該走到哪裡**

[第五篇](/posts/ddd-domain-event-outbox/)用 Outbox 保證訊息送得出去，但它不保證對方會回應，這篇補上另一半：記住流程走到哪、等不到回應時怎麼辦、做到一半失敗時怎麼收回來，還有程式處理不了的時候怎麼交給人

## What：Saga 是什麼

三個步驟分在三個 Context，沒辦法放進同一個資料庫交易，Saga 的做法是：**每一步都是自己的小交易，其中一步失敗，就用反向的動作把前面做過的抵銷掉**，這個反向動作叫補償

補償不是回滾，回滾之後像什麼都沒發生過，補償則是再做一件事，扣款的補償是退款，客戶的帳單上會看到兩筆，寄出去的信也收不回來，所以排步驟的順序很重要：

- **可以補償的放前面**：保留庫存可以放掉，客戶完全無感
- **關鍵的一步放中間**：扣款成功之後就不輕易回頭，這一步常被叫做 Pivot
- **只許成功的放後面**：通知倉儲出貨，可能慢，但重試到最後一定會成功，不能設計成「出貨被拒絕，再退款」

照這個順序，最常見的失敗（庫存不足、刷卡被拒）都發生在代價最低的時候

## Why：編舞式還是協調式

誰來決定「下一步做什麼」，有兩種做法：

- **編舞式（Choreography）**：沒有人指揮，每個 Context 聽到事件就做自己的事，倉儲聽到 `OrderPlaced` 就保留庫存，帳務聽到 `StockReserved` 就扣款，[第四篇](/posts/ddd-aggregate-design/)和第五篇用的就是這種
- **協調式（Orchestration）**：有一個協調者記住流程，由它依序下命令、收回覆、決定下一步

| 比較 | 編舞式 | 協調式 |
| --- | --- | --- |
| 流程寫在哪裡 | 散在每個消費者裡 | 一個類別看得完 |
| 查一張單走到哪 | 要翻三個模組的紀錄 | 查一張表 |
| 逾時誰負責 | 沒有人 | 協調者 |
| 加一個步驟 | 改前後兩個 Context | 改協調者 |
| 風險 | 事件互相觸發，繞成一圈 | 協調者越長越胖 |

**兩步以內、失敗只要補償一次，用編舞式**，三步以上，或是有人會問「這張單現在到哪了」，用協調式，付款屬於後者，只要牽涉到錢，就需要一個說得清楚狀態的地方

協調者放在 Sales，因為「一張訂單怎樣才算完成」是 Sales 的規則，它只決定順序，庫存夠不夠、刷卡過不過，還是由倉儲和帳務自己判斷

## How：流程狀態表

### 先把狀態畫出來

| 步驟 | 送出的命令 | 成功之後 | 失敗之後 | 等不到回應 |
| --- | --- | --- | --- | --- |
| `ReservingStock` | `ReserveStock` | `ChargingPayment` | `Cancelled` | 重送，再不行找人 |
| `ChargingPayment` | `CapturePayment` | `RequestingShipment` | `Compensating` | 重送，再不行找人 |
| `RequestingShipment` | `RequestShipment` | `Completed` | 不允許失敗 | 重送，再不行找人 |
| `Compensating` | `RefundPayment`、`ReleaseStock` | `Cancelled` | 不允許失敗 | 重送，再不行找人 |

最右邊那一欄是最容易漏掉的，也是開頭那通客服電話的原因

### 訊息分成命令和事件

第五篇提過兩者的差別，協調式剛好兩種都用到，Sales 發命令，別人用事件回報：

```cs
// 命令：Sales 請別的 Context 做事
public sealed record ReserveStock(Guid OrderId, IReadOnlyList<ReserveStockLine> Lines);
public sealed record ReserveStockLine(string Sku, int Quantity);
public sealed record CapturePayment(Guid OrderId, decimal Amount, string Currency);
public sealed record RequestShipment(Guid OrderId);
public sealed record ReleaseStock(Guid OrderId);
public sealed record RefundPayment(Guid OrderId);

// 事件：別的 Context 回報結果
public sealed record StockReserved(Guid OrderId);
public sealed record StockRejected(Guid OrderId, string Reason);
public sealed record PaymentCaptured(Guid OrderId);
public sealed record PaymentDeclined(Guid OrderId, string Reason);
public sealed record ShipmentAccepted(Guid OrderId);
public sealed record StockReleased(Guid OrderId);
public sealed record PaymentRefunded(Guid OrderId);
```

改成協調式之後，第五篇那個「聽到 `OrderPlaced` 就建揀貨單」的消費者要拿掉，改成收到 `RequestShipment` 才建，不然還沒付款倉庫就開始揀貨了

### 流程自己是一個物件

不要把這些欄位加到 `Order` 上，`Order` 管的是業務規則，流程管的是「等誰、等多久、試了幾次」，兩者改的原因不同：

```cs
public enum OrderStep { ReservingStock, ChargingPayment, RequestingShipment, Completed, Compensating, Cancelled }

public sealed class OrderProcess
{
    private const int MaxAttempts = 3;

    private OrderProcess() { }   // 給 EF Core 用

    public OrderId OrderId { get; private set; }
    public OrderStep Step { get; private set; }
    public bool StockHeld { get; private set; }        // 可能佔著庫存，還沒確認放掉
    public bool PaymentHeld { get; private set; }      // 可能收了錢，還沒確認退回
    public int Attempts { get; private set; }
    public DateTime? DeadlineAt { get; private set; }  // 到這個時間還沒回應，就要處理
    public bool NeedsAttention { get; private set; }
    public string? LastError { get; private set; }
    public DateTime UpdatedAt { get; private set; }

    public static OrderProcess Start(OrderId orderId, DateTime now)
    {
        var process = new OrderProcess { OrderId = orderId, StockHeld = true };
        process.Enter(OrderStep.ReservingStock, now);
        return process;
    }

    // 每個方法回傳 true 代表流程有前進，呼叫端要送出這一步的命令
    public bool OnStockReserved(DateTime now)
    {
        if (Step != OrderStep.ReservingStock)
            return false;   // 重複或過期的訊息

        PaymentHeld = true;   // 命令一送出去就當作可能扣到款
        return Enter(OrderStep.ChargingPayment, now);
    }

    public bool OnStockRejected(string reason, DateTime now)
    {
        if (Step != OrderStep.ReservingStock)
            return false;

        StockHeld = false;
        return Compensate(reason, now);
    }

    public bool OnPaymentCaptured(DateTime now) =>
        Step == OrderStep.ChargingPayment && Enter(OrderStep.RequestingShipment, now);

    public bool OnPaymentDeclined(string reason, DateTime now)
    {
        if (Step != OrderStep.ChargingPayment)
            return false;

        PaymentHeld = false;
        return Compensate(reason, now);
    }

    public bool OnShipmentAccepted(DateTime now) =>
        Step == OrderStep.RequestingShipment && Enter(OrderStep.Completed, now);

    public bool OnStockReleased(DateTime now)
    {
        if (Step != OrderStep.Compensating)
            return false;

        StockHeld = false;
        return FinishCompensation(now);
    }

    public bool OnPaymentRefunded(DateTime now)
    {
        if (Step != OrderStep.Compensating)
            return false;

        PaymentHeld = false;
        return FinishCompensation(now);
    }

    public bool OnDeadline(DateTime now)
    {
        if (DeadlineAt is null || DeadlineAt > now)
            return false;   // 掃到之後、處理之前，回應剛好到了

        if (Attempts >= MaxAttempts)
        {
            NeedsAttention = true;
            DeadlineAt = null;
            LastError = $"No response in step {Step} after {Attempts} attempts";
            UpdatedAt = now;
            return false;
        }

        Attempts++;
        DeadlineAt = now + TimeoutOf(Step);
        UpdatedAt = now;
        return true;   // 重送同一個命令，收的人靠訂單編號去重
    }

    // 後台按鈕：再試一次
    public bool Retry(DateTime now)
    {
        if (!NeedsAttention)
            throw new InvalidOperationException("Process is not waiting for attention");

        return Enter(Step, now);
    }

    // 後台按鈕或客戶取消：放棄這張單，把可能佔著的都還回去
    public bool Abort(string reason, DateTime now)
    {
        var tooLate = Step is OrderStep.Completed || (Step is OrderStep.RequestingShipment && !NeedsAttention);
        if (tooLate)
            throw new InvalidOperationException("Shipment has been requested, use the return flow");

        return Step is not (OrderStep.Compensating or OrderStep.Cancelled) && Compensate(reason, now);
    }

    private bool Compensate(string reason, DateTime now)
    {
        LastError = reason;
        Enter(OrderStep.Compensating, now);
        FinishCompensation(now);   // 什麼都沒佔著就直接結束
        return true;
    }

    private bool FinishCompensation(DateTime now) =>
        !StockHeld && !PaymentHeld && Enter(OrderStep.Cancelled, now);

    private bool Enter(OrderStep step, DateTime now)
    {
        Step = step;
        Attempts = 1;
        NeedsAttention = false;
        DeadlineAt = step is OrderStep.Completed or OrderStep.Cancelled ? null : now + TimeoutOf(step);
        UpdatedAt = now;
        return true;
    }

    private static TimeSpan TimeoutOf(OrderStep step) => step switch
    {
        OrderStep.ChargingPayment => TimeSpan.FromMinutes(10),   // 客戶要在手機上按同意
        OrderStep.RequestingShipment => TimeSpan.FromHours(4),
        _ => TimeSpan.FromMinutes(1),
    };
}
```

**幾個刻意的設計**

- **步驟不對就忽略**：回應可能重複、也可能晚到，每個方法先看現在走到哪一步，不是在等的就回 `false`
- **命令一送出去，就當作可能成功了**：`PaymentHeld` 在送出扣款命令時就設成 `true`，不是等到收到 `PaymentCaptured`，因為沒收到回應時，錢可能扣了、也可能沒扣，要放棄這張單就一定要去確認並退掉
- **逾時不等於失敗**：付款逾時不會直接取消訂單，而是重送同一個命令，帳務用訂單編號去重，已經扣過就直接回覆上次的結果，等於順便查了一次狀態
- **試完次數就找人**：`NeedsAttention` 是一個旗標，不是新的步驟，所以卡住之後如果對方的回應終於到了，流程會自己接著走，不用人處理
- **補償也有逾時**：退款也可能沒有回應，`Compensating` 要等到庫存和錢都確認還回去才算結束

### 狀態、命令、訂單一起存

這個物件只負責判斷，載入、存檔、送命令交給 Application 層：

```cs
public sealed class OrderProcessManager(ProcessDbContext db, TimeProvider clock)
{
    public Task HandleAsync(Guid messageId, object message, CancellationToken ct) => message switch
    {
        StockReserved m => AdvanceAsync(messageId, m.OrderId, (p, now) => p.OnStockReserved(now), ct),
        StockRejected m => AdvanceAsync(messageId, m.OrderId, (p, now) => p.OnStockRejected(m.Reason, now), ct),
        PaymentCaptured m => AdvanceAsync(messageId, m.OrderId, (p, now) => p.OnPaymentCaptured(now), ct),
        PaymentDeclined m => AdvanceAsync(messageId, m.OrderId, (p, now) => p.OnPaymentDeclined(m.Reason, now), ct),
        ShipmentAccepted m => AdvanceAsync(messageId, m.OrderId, (p, now) => p.OnShipmentAccepted(now), ct),
        StockReleased m => AdvanceAsync(messageId, m.OrderId, (p, now) => p.OnStockReleased(now), ct),
        PaymentRefunded m => AdvanceAsync(messageId, m.OrderId, (p, now) => p.OnPaymentRefunded(now), ct),
        _ => throw new ArgumentException($"Unknown message: {message.GetType().Name}", nameof(message)),
    };

    // 逾時、後台按鈕沒有訊息 ID，messageId 給 null
    public async Task AdvanceAsync(
        Guid? messageId, Guid orderId, Func<OrderProcess, DateTime, bool> advance, CancellationToken ct)
    {
        if (messageId is { } seen && await db.ProcessedMessages.AnyAsync(m => m.Id == seen, ct))
            return;

        var id = new OrderId(orderId);
        var process = await db.OrderProcesses.SingleAsync(p => p.OrderId == id, ct);
        var order = await db.Orders.SingleAsync(o => o.Id == id, ct);
        var now = clock.GetUtcNow().UtcDateTime;

        if (advance(process, now))
        {
            // 庫存和錢都到位才答應客戶，補償做完才算取消
            if (process.Step == OrderStep.RequestingShipment)
                order.Confirm();
            if (process.Step == OrderStep.Cancelled)
                order.Cancel(process.LastError ?? "Cancelled");

            foreach (var command in CommandsFor(process, order))
                db.Set<OutboxMessage>().Add(OutboxMessage.From(command, now));
        }

        if (messageId is { } done)
            db.ProcessedMessages.Add(new ProcessedMessage(done, now));

        await db.SaveChangesAsync(ct);   // 流程狀態、訂單、命令、去重紀錄在同一個交易
    }

    public static IEnumerable<object> CommandsFor(OrderProcess process, Order order)
    {
        var id = order.Id.Value;
        switch (process.Step)
        {
            case OrderStep.ReservingStock:
                yield return new ReserveStock(id, order.Lines.Select(l => new ReserveStockLine(l.Sku, l.Quantity)).ToList());
                break;
            case OrderStep.ChargingPayment:
                yield return new CapturePayment(id, order.Total.Amount, order.Total.Currency);
                break;
            case OrderStep.RequestingShipment:
                yield return new RequestShipment(id);
                break;
            case OrderStep.Compensating:
                if (process.PaymentHeld)
                    yield return new RefundPayment(id);
                if (process.StockHeld)
                    yield return new ReleaseStock(id);
                break;
        }
    }
}
```

這裡在同一個交易改了 `Order` 和 `OrderProcess` 兩個物件，是第四篇說的「知道理由的破例」：它們在同一個 Context、同一個資料庫，而且「流程走完了、訂單卻還沒確認」對誰都沒有好處

`Order` 多了 `Confirmed` 狀態和一個方法，客戶看到「訂單已確認」時，庫存和錢都已經到位：

```cs
public void Confirm()
{
    if (Status == OrderStatus.Confirmed)
        return;   // 訊息重送也沒關係
    if (Status != OrderStatus.Placed)
        throw new InvalidOperationException("Only placed orders can be confirmed");

    Status = OrderStatus.Confirmed;
}
```

下單時，訂單和流程紀錄也要一起存：

```cs
public sealed class StartOrderHandler(ProcessDbContext db, TimeProvider clock)
{
    public async Task HandleAsync(Order order, CancellationToken ct)
    {
        var now = clock.GetUtcNow().UtcDateTime;
        order.Place();

        var process = OrderProcess.Start(order.Id, now);
        db.Orders.Add(order);
        db.OrderProcesses.Add(process);
        foreach (var command in OrderProcessManager.CommandsFor(process, order))
            db.Set<OutboxMessage>().Add(OutboxMessage.From(command, now));

        await db.SaveChangesAsync(ct);   // 不會有「訂單成立了、流程卻沒開始」的單
    }
}
```

對應設定裡最重要的是版本欄位，回應和逾時可能剛好同時處理同一張單，後存檔的那個會丟 `DbUpdateConcurrencyException`，訊息留在 Broker 重送，下一次就會看到新的狀態：

```cs
public sealed class OrderProcessConfiguration : IEntityTypeConfiguration<OrderProcess>
{
    public void Configure(EntityTypeBuilder<OrderProcess> builder)
    {
        builder.ToTable("order_processes");
        builder.HasKey(p => p.OrderId);
        builder.Property(p => p.OrderId).HasConversion(id => id.Value, value => new OrderId(value));
        builder.Property(p => p.Step).HasConversion<string>().HasMaxLength(30);
        builder.Property<uint>("Version").IsRowVersion();   // 回應和逾時同時到，只有一個會成功
        builder.HasIndex(p => p.DeadlineAt);
    }
}
```

### 逾時：定期掃過期的單

逾時不需要特別的排程系統，`DeadlineAt` 已經存在資料表裡，背景行程定期撈過期的就好，程式重啟也不會忘記：

```cs
public sealed class ProcessDeadlineSweeper(
    IServiceScopeFactory scopes, TimeProvider clock, ILogger<ProcessDeadlineSweeper> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10), clock);
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await SweepAsync(stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(ex, "Deadline sweep failed, retry on next tick");
            }
        }
    }

    public async Task SweepAsync(CancellationToken ct)
    {
        List<Guid> due;
        using (var scope = scopes.CreateScope())
        {
            var now = clock.GetUtcNow().UtcDateTime;
            due = await scope.ServiceProvider.GetRequiredService<ProcessDbContext>().OrderProcesses
                .Where(p => p.DeadlineAt <= now)
                .OrderBy(p => p.DeadlineAt)
                .Select(p => p.OrderId.Value)
                .Take(100)
                .ToListAsync(ct);
        }

        foreach (var orderId in due)
        {
            using var scope = scopes.CreateScope();   // 一筆一個 DbContext，一筆失敗不影響其他筆
            try
            {
                await scope.ServiceProvider.GetRequiredService<OrderProcessManager>()
                    .AdvanceAsync(null, orderId, (p, now) => p.OnDeadline(now), ct);
            }
            catch (DbUpdateConcurrencyException)
            {
                // 回應剛好到了，或另一台先處理了，下一輪再看
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                logger.LogError(ex, "Deadline handling failed for order {OrderId}", orderId);
            }
        }
    }
}
```

開好幾台也沒關係，兩台撈到同一筆，版本檢查會讓其中一台失敗，逾時的長度要照步驟的性質設，讓系統回應的一分鐘就夠，等客戶在手機上按同意的要十分鐘

## 實際跑一次

用 `FakeTimeProvider` 快轉時間、跑在 PostgreSQL 18 上，付款被拒的情況，箭頭後面是當下寫進 Outbox 的訊息：

```txt
placed           ReservingStock   order=Placed    -> ReserveStock, OrderPlacedIntegrationEvent
StockReserved    ChargingPayment  order=Placed    -> CapturePayment
PaymentDeclined  Compensating     order=Placed    -> ReleaseStock
StockReleased    Cancelled        order=Cancelled -> OrderCancelledIntegrationEvent
```

`PaymentHeld` 已經是 `false`，所以只放庫存、不送退款，接著是最麻煩的情況，帳務完全沒有回應：

```txt
10:00 StockReserved         ChargingPayment  try=1            -> CapturePayment
10:10 (timeout)             ChargingPayment  try=2            -> CapturePayment
10:20 (timeout)             ChargingPayment  try=3            -> CapturePayment
10:30 (timeout)             ChargingPayment  try=3 ATTENTION  ->
10:35 Abort (operator)      Compensating                      -> RefundPayment, ReleaseStock
10:35 PaymentCaptured late  Compensating                      ->
10:35 StockReleased         Compensating                      ->
10:35 PaymentRefunded       Cancelled                         -> OrderCancelledIntegrationEvent
```

注意倒數第三行，扣款成功的通知在取消之後才到，因為退款命令早就送出去了，這裡什麼都不用做，等 `PaymentRefunded` 回來就好，如果當初用「沒收到成功就當作沒扣款」來寫，這筆錢就會留在公司帳上，沒有人知道要退

## 對方要遵守的約定

協調者能寫得這麼簡單，是因為把一部分責任交給了收命令的人，這幾條要寫進 Contracts 的文件：

- **每個命令都要冪等**：用 `OrderId` 加命令名稱去重，第二次收到同樣的命令，不重做，但**要再回覆一次結果**，默默略過的話協調者會一直等
- **`RefundPayment` 的意思是「確保沒有收到這筆錢」**：扣過就退，沒扣過就回 `PaymentRefunded`，結果還不明就等查到為止再回
- **`ReleaseStock` 要能處理沒保留過的單**：直接回 `StockReleased`，並且記下這張單已經放棄，之後才到的 `ReserveStock` 要拒絕
- **同一張訂單的訊息照順序處理**：用 `OrderId` 當分區鍵，和第五篇一樣
- **不成功也要回覆**：回 `StockRejected` 附原因，不要只寫在自己的紀錄裡

## 人工介入：一定要留的出口

不管程式寫得多完整，總會有要人判斷的單，金流商停機半天、倉庫把貨弄丟、客戶同時打電話又按取消，沒有介面，工程師就會直接去改資料庫，至少要有三樣東西：

**一個清單**，不只列出 `NeedsAttention`，也列出太久沒動靜的：

```sql
SELECT "OrderId", "Step", "StockHeld", "PaymentHeld", "LastError", "UpdatedAt"
FROM sales.order_processes
WHERE "NeedsAttention"
   OR ("Step" NOT IN ('Completed', 'Cancelled') AND "UpdatedAt" < now() - interval '1 day')
ORDER BY "UpdatedAt";
```

第二個條件是保險，如果掃逾時的背景行程自己掛了，`NeedsAttention` 永遠不會被設起來，這支查詢應該由外部的監控去跑，有資料就告警

**兩個按鈕**，對應前面的兩個方法，都走 `OrderProcessManager`，不要直接改欄位：

- **再試一次**：`AdvanceAsync(null, orderId, (p, now) => p.Retry(now), ct)`，對方修好之後按
- **放棄並退回**：`AdvanceAsync(null, orderId, (p, now) => p.Abort(reason, now), ct)`，客戶取消也走這裡，已經通知出貨的會被擋下來，要改走退貨流程，除非流程卡在這一步、人也跟倉庫確認過貨還在

**一份紀錄**，誰、什麼時候、為什麼按的，補償牽涉到退錢，之後一定有人問

## 測試：把最怕的情況寫下來

流程物件不碰資料庫，時間又是參數，所以「等三天」的情況幾毫秒就測得完：

```cs
[TestFixture]
public class OrderProcessTests
{
    private static readonly DateTime Now = new(2026, 12, 25, 10, 0, 0, DateTimeKind.Utc);

    [Test]
    public void OnDeadline_WhenPaymentNeverResponds_ShouldAskForHelpInsteadOfCancelling()
    {
        // Arrange
        var process = OrderProcess.Start(OrderId.New(), Now);
        process.OnStockReserved(Now);

        // Act：每次都等到逾時
        for (var i = 0; i < 3; i++)
            process.OnDeadline(process.DeadlineAt!.Value);

        // Assert：結果不明，不能當成失敗，也不能當成成功
        Assert.That(process.NeedsAttention, Is.True);
        Assert.That(process.Step, Is.EqualTo(OrderStep.ChargingPayment));
        Assert.That(process.PaymentHeld, Is.True);
    }

    [Test]
    public void OnPaymentCaptured_WhenArrivesLate_ShouldContinue()
    {
        // Arrange
        var process = OrderProcess.Start(OrderId.New(), Now);
        process.OnStockReserved(Now);
        for (var i = 0; i < 3; i++)
            process.OnDeadline(process.DeadlineAt!.Value);

        // Act
        var advanced = process.OnPaymentCaptured(Now.AddDays(1));

        // Assert
        Assert.That(advanced, Is.True);
        Assert.That(process.Step, Is.EqualTo(OrderStep.RequestingShipment));
        Assert.That(process.NeedsAttention, Is.False);
    }

    [Test]
    public void Abort_WhilePaymentIsUnknown_ShouldKeepPaymentHeldUntilRefunded()
    {
        // Arrange
        var process = OrderProcess.Start(OrderId.New(), Now);
        process.OnStockReserved(Now);

        // Act
        process.Abort("Cancelled by customer", Now);
        process.OnPaymentCaptured(Now);   // 扣款成功的通知比取消晚到
        process.OnStockReleased(Now);

        // Assert：錢還沒確認退回，就不算取消完成
        Assert.That(process.Step, Is.EqualTo(OrderStep.Compensating));
        Assert.That(process.OnPaymentRefunded(Now), Is.True);
        Assert.That(process.Step, Is.EqualTo(OrderStep.Cancelled));
    }
}
```

除了這幾個，也值得把每一步都測「同一個訊息來兩次」，結果要和來一次一樣

## When：什麼時候不需要這一套

- **其實在同一個 Context**：能放進同一個資料庫交易，就用交易，不要為了展示 Saga 把它拆開
- **只有兩步，而且失敗很少**：第四篇的編舞式加一次補償就夠了，但還是要有查「卡住的單」的方法
- **步驟要跑好幾天、常常改流程、要給業務看流程圖**：考慮現成的工作流程引擎
- **模組很多，每個都有自己的長流程**：訊息框架多半內建 Saga 和逾時，[第五篇](/posts/ddd-domain-event-outbox/)有名單和授權狀況，觀念和這篇一樣，只是少寫樣板

## 自我檢查

- 每一步等不到回應時會怎樣？「應該不會發生」不算答案
- 哪些步驟的結果可能是「不知道」？有沒有被當成失敗處理？
- 補償自己失敗了，誰會知道？
- 現在有幾張單卡住，一句 SQL 查得出來嗎？
- 客服不找工程師，能不能處理一張卡住的單？

流程記在 Sales、庫存在倉儲、付款在帳務，每個人都管好自己的部分，但客服的訂單列表想要一次看到全部，而且還要能篩選，[下一篇](/posts/ddd-read-model/)來處理這個畫面
