---
title: Domain Event 與 Transactional Outbox
description: "先存資料庫再發訊息，中間崩潰就會掉事件，用 EF Core Interceptor 實作 Transactional Outbox，再用冪等消費者處理至少一次送達，把領域事件可靠地送到其他 Context"
pubDate: 2026-12-18
tags: [ddd, architecture, csharp, event-driven]
series: ddd
seriesOrder: 5
---

[上一篇](/posts/ddd-aggregate-design/)用領域事件串起兩個 Aggregate，接受最終一致，但「最終」有個前提：事件一定要送得出去，這篇處理的就是這件事

## What：Domain Event 是什麼？

- **定義**：領域中已經發生、而且業務在意的事
- **命名**：一律用過去式，`OrderPlaced`、`PaymentReceived`，因為它是事實，不能被拒絕
- **產生者**：由 Aggregate 在狀態改變時產生，不是由 Handler 或 Controller 產生
- **內容**：帶足夠讓收的人做事的資料，加上發生時間，但不要把整個 Aggregate 塞進去

**Domain Event 與 Integration Event 不一樣**

- **Domain Event**：Context 內部用，型別可以用 `OrderId`、`Money` 這些領域型別，改了也只影響自己
- **Integration Event**：跨 Context 的公開契約，放在 Contracts 專案，只用 `Guid`、`decimal`、`string` 這些基本型別，改欄位要考慮版本相容
- **轉換**：不是每個 Domain Event 都要對外發，對外發的要先轉成 Integration Event

```cs
// Sales.Domain：內部用
public sealed record OrderPlaced(
    OrderId OrderId, CustomerId CustomerId, IReadOnlyList<OrderLine> Lines, Money Total, DateTime OccurredAt) : IDomainEvent;

// Sales.Contracts：對外承諾
public sealed record OrderPlacedIntegrationEvent(
    Guid OrderId, Guid CustomerId, IReadOnlyList<OrderPlacedLine> Lines,
    decimal Total, string Currency, DateTime OccurredAt);

public sealed record OrderPlacedLine(string Sku, int Quantity);

public sealed record OrderCancelledIntegrationEvent(Guid OrderId, string Reason, DateTime OccurredAt);
```

**命令與事件不要搞混**

事件是「已經發生的事」，收的人自己決定要做什麼；命令是「請你去做某件事」，可以被拒絕，如果發現自己發了一個叫 `ReserveStockEvent` 的東西，而且 Sales 期待 Warehouse 一定要照做，那它其實是命令，只是穿了事件的衣服

## Why：雙寫問題

回頭看[第一篇](/posts/ddd-strategic-tactical/)的 Handler：

```cs
await orders.AddAsync(order, ct);
await uow.SaveChangesAsync(ct);                          // ① 寫資料庫
await publisher.PublishAsync(order.DomainEvents, ct);   // ② 發訊息到 Message Broker
```

資料庫和 Message Broker 是兩個系統，沒有辦法放進同一個交易，所以這兩步之間一定會有縫：

- **① 成功、② 失敗**：程式在中間崩潰、部署重啟、Broker 剛好連不上，訂單存了，倉庫永遠不知道要出貨
- **順序反過來，② 成功、① 失敗**：倉庫開始揀貨了，訂單卻因為資料庫錯誤沒存進去
- **重試也救不了**：① 成功後重試整個 Handler，會變成重複下單

這不是機率很低就可以不管的問題，服務每天部署幾次、每秒處理幾百筆，縫隙一定會被踩到

## How：Transactional Outbox

想法很簡單：**既然資料庫有交易，就把「要發的事件」也當成資料，跟業務資料寫在同一個交易裡**，再由背景行程把它們搬到 Message Broker

1. **寫入**：存訂單的同一個交易裡，把事件寫進 `outbox_messages` 資料表
2. **轉送**：背景行程定期撈出還沒送的訊息，發到 Broker
3. **標記**：送成功就標記已處理，沒成功下一輪再試

交易成功，事件就一定在資料表裡；交易失敗，事件也一起消失，雙寫問題就沒了

### Outbox 資料表

```cs
public sealed class OutboxMessage
{
    public long Sequence { get; init; }   // 資料庫自增，轉送時照這個順序
    public Guid Id { get; init; }
    public string Type { get; init; } = "";
    public string Payload { get; init; } = "";
    public DateTime OccurredAt { get; init; }
    public DateTime? ProcessedAt { get; set; }
    public int Attempts { get; set; }

    public static OutboxMessage From(object integrationEvent, DateTime occurredAt) => new()
    {
        Id = Guid.CreateVersion7(),
        Type = integrationEvent.GetType().Name,
        Payload = JsonSerializer.Serialize(integrationEvent, integrationEvent.GetType()),
        OccurredAt = occurredAt,
    };
}

// Sales.Infrastructure：沒有這份對應，寫入時 EF Core 會丟例外說模型裡沒有這個型別
public sealed class OutboxMessageConfiguration : IEntityTypeConfiguration<OutboxMessage>
{
    public void Configure(EntityTypeBuilder<OutboxMessage> builder)
    {
        builder.ToTable("outbox_messages");
        builder.HasKey(m => m.Sequence);
        builder.HasIndex(m => m.Id).IsUnique();
    }
}
```

`Id` 之後會當成訊息 ID 一起送出，消費端靠它判斷重複

### 用 Interceptor 自動寫入

不想每個 Handler 都記得寫 Outbox，就交給 EF Core 的 `SaveChangesInterceptor`，在存檔前把所有 Aggregate 身上的事件收走，同步和非同步兩個方法都要覆寫，只寫一個的話，有人呼叫另一種 `SaveChanges` 時事件會無聲消失：

```cs
public static class IntegrationEventMapper
{
    public static object? Map(IDomainEvent domainEvent) => domainEvent switch
    {
        OrderPlaced e => new OrderPlacedIntegrationEvent(
            e.OrderId.Value,
            e.CustomerId.Value,
            e.Lines.Select(l => new OrderPlacedLine(l.Sku, l.Quantity)).ToList(),
            e.Total.Amount,
            e.Total.Currency,
            e.OccurredAt),
        OrderCancelled e => new OrderCancelledIntegrationEvent(e.OrderId.Value, e.Reason, e.OccurredAt),
        _ => null,   // 只在 Context 內部用的事件不對外發
    };
}

public sealed class DomainEventsToOutboxInterceptor : SaveChangesInterceptor
{
    public override InterceptionResult<int> SavingChanges(
        DbContextEventData eventData, InterceptionResult<int> result)
    {
        WriteToOutbox(eventData.Context);
        return base.SavingChanges(eventData, result);
    }

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken ct = default)
    {
        WriteToOutbox(eventData.Context);
        return base.SavingChangesAsync(eventData, result, ct);
    }

    private static void WriteToOutbox(DbContext? db)
    {
        if (db is null)
            return;

        var aggregates = db.ChangeTracker
            .Entries<AggregateRoot<OrderId>>()
            .Select(entry => entry.Entity)
            .Where(aggregate => aggregate.DomainEvents.Count > 0)
            .ToList();

        foreach (var aggregate in aggregates)
        {
            foreach (var domainEvent in aggregate.DomainEvents)
            {
                if (IntegrationEventMapper.Map(domainEvent) is { } integrationEvent)
                    db.Set<OutboxMessage>().Add(OutboxMessage.From(integrationEvent, domainEvent.OccurredAt));
            }

            aggregate.ClearDomainEvents();
        }
    }
}
```

註冊到 DbContext：

```cs
builder.Services.AddSingleton<DomainEventsToOutboxInterceptor>();
builder.Services.AddDbContext<SalesDbContext>((sp, options) => options
    .UseNpgsql(builder.Configuration.GetConnectionString("Sales"))
    .AddInterceptors(sp.GetRequiredService<DomainEventsToOutboxInterceptor>()));
```

這樣一來 Application Service 又回到最乾淨的樣子，完全不用知道 Outbox 的存在：

```cs
order.Place();
await uow.SaveChangesAsync(ct);   // 訂單與 Outbox 訊息在同一個交易
```

> 範例的 `Entries<AggregateRoot<OrderId>>()` 只抓得到訂單，模組裡有多種 Aggregate 時，可以讓 `AggregateRoot<TId>` 實作一個非泛型的 `IHasDomainEvents` 介面，改成 `Entries<IHasDomainEvents>()`

### 背景行程轉送

```cs
public sealed class OutboxRelay(
    IServiceScopeFactory scopes, IMessageBus bus, ILogger<OutboxRelay> logger) : BackgroundService
{
    private const int BatchSize = 50;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2));

        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                await RelayBatchAsync(stoppingToken);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                // 資料庫斷線也要接住，.NET 6 起 BackgroundService 漏出例外，預設會把整個服務停掉
                logger.LogError(ex, "Outbox relay failed, retry on next tick");
            }
        }
    }

    private async Task RelayBatchAsync(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SalesDbContext>();

        var batch = await db.Set<OutboxMessage>()
            .Where(m => m.ProcessedAt == null)
            .OrderBy(m => m.Sequence)
            .Take(BatchSize)
            .ToListAsync(ct);

        foreach (var message in batch)
        {
            try
            {
                await bus.PublishAsync(message.Id, message.Type, message.Payload, ct);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                message.Attempts++;
                logger.LogWarning(ex, "Outbox message {MessageId} failed, attempt {Attempts}", message.Id, message.Attempts);
                await db.SaveChangesAsync(CancellationToken.None);
                return;   // 停在這筆，保留事件順序，下一輪再試
            }

            message.ProcessedAt = DateTime.UtcNow;
            await db.SaveChangesAsync(CancellationToken.None);   // 送一筆記一筆，關機時才不會整批重送
        }
    }
}
```

**轉送行程要注意的事**

- **至少一次（At-least-once）**：訊息送出去了、但標記 `ProcessedAt` 前程式崩潰，下一輪會再送一次，所以消費端一定要能處理重複
- **多個執行個體**：服務開了三台，三台的 Relay 會搶同一批訊息，可以只讓一台跑，或在 PostgreSQL 用 `FOR UPDATE SKIP LOCKED` 讓每台拿到不同的訊息，後者要把撈取、發送、標記包在同一個交易裡，鎖才有效，而且各送各的就不保證事件順序，需要順序就只讓一台跑
- **毒訊息**：一直失敗的訊息會卡住後面所有訊息，`Attempts` 超過上限就要移到失敗區、發告警，讓人去處理
- **清理**：已處理的訊息定期刪除或封存，不然資料表會無限長大

### 上線後要盯什麼

轉送停了不會有任何錯誤畫面，訂單照樣成立，往往要等倉庫反映「今天怎麼都沒有單」才發現，所以 Outbox 上線的同一天就要有監控，三個數字一句 SQL 就查得到：

```sql
SELECT count(*)                                                     AS pending,
       COALESCE(EXTRACT(EPOCH FROM now() - min("OccurredAt")), 0)   AS oldest_seconds,
       COALESCE(max("Attempts"), 0)                                 AS max_attempts
FROM sales.outbox_messages
WHERE "ProcessedAt" IS NULL;
```

| 指標 | 代表什麼 | 起始門檻 |
| --- | --- | --- |
| `oldest_seconds` | 最舊一筆等了多久，最重要的一個 | 超過 1 分鐘警告，5 分鐘叫人 |
| `pending` | 還沒送的筆數 | 連續 10 分鐘只增不減 |
| `max_attempts` | 同一筆失敗幾次 | 超過 5 次，多半是毒訊息 |

- **看等待時間，不要只看筆數**：促銷時 `pending` 衝到幾百筆很正常，只要最舊的那筆幾秒內送得掉就沒事，反過來只有一筆，但等了半小時，就是真的壞了
- **不要讓轉送行程自己回報**：它死掉時也不會發告警，由外部的監控系統或另一支排程去查資料庫
- **門檻要跟著平常的數字調**：表裡是輪詢 2 秒一次的起點，先觀察一兩週再改
- **消費端也要看**：Outbox 清空只代表送出去了，倉儲有沒有處理完，要看 Broker 的堆積量和失敗佇列

## 消費端：至少一次，所以要冪等

既然訊息可能重複，消費端就要做到「處理兩次和處理一次結果一樣」，最通用的做法是 Inbox：記下處理過的訊息 ID，跟業務資料寫在同一個交易：

```cs
public sealed class CreatePickingListOnOrderPlaced(WarehouseDbContext db)
{
    public async Task HandleAsync(Guid messageId, OrderPlacedIntegrationEvent message, CancellationToken ct)
    {
        if (await db.ProcessedMessages.AnyAsync(m => m.Id == messageId, ct))
            return;   // 處理過了，直接略過

        var lines = message.Lines.Select(l => new PickingLine(l.Sku, l.Quantity));
        db.PickingLists.Add(PickingList.CreateFor(message.OrderId, lines));
        db.ProcessedMessages.Add(new ProcessedMessage(messageId, DateTime.UtcNow));

        await db.SaveChangesAsync(ct);   // 揀貨單與處理紀錄在同一個交易
    }
}

public sealed record ProcessedMessage(Guid Id, DateTime ProcessedAt);
```

`ProcessedMessage.Id` 是主鍵，兩台消費者同時處理同一筆訊息時，後存的那台會撞到主鍵衝突而整筆回滾，不會產生兩張揀貨單，範例只留冪等的部分，實際上會先保留庫存，不夠就改發[上一篇](/posts/ddd-aggregate-design/)的 `StockReservationFailed`，不建揀貨單

[第二篇](/posts/ddd-bounded-context/)開頭那個「取消後還是出貨」的 bug，就是少了下面這個消費者：

```cs
public sealed class ReturnToShelfOnOrderCancelled(WarehouseDbContext db)
{
    public async Task HandleAsync(Guid messageId, OrderCancelledIntegrationEvent message, CancellationToken ct)
    {
        if (await db.ProcessedMessages.AnyAsync(m => m.Id == messageId, ct))
            return;

        // 庫存不足而取消的訂單沒有揀貨單，不用處理
        var pickingList = await db.PickingLists
            .SingleOrDefaultAsync(p => p.SourceOrderId == message.OrderId, ct);
        pickingList?.ReturnToShelf();   // 還沒揀就停止揀貨，已經揀出就退回貨架

        db.ProcessedMessages.Add(new ProcessedMessage(messageId, DateTime.UtcNow));
        await db.SaveChangesAsync(ct);
    }
}
```

它的前提是同一張訂單的訊息要依序處理，例如用 `OrderId` 當 Broker 的分區鍵，不然取消比成立先到，就會找不到揀貨單而漏攔，貨已經出庫的則攔不回來，要改走退貨流程

有些操作天生就是冪等的，就不需要 Inbox，像[上一篇](/posts/ddd-aggregate-design/)的 `Cancel`，已經取消的訂單再取消一次什麼都不會發生

## 事件設計守則

- **過去式命名**：`OrderPlaced`，不是 `PlaceOrder` 也不是 `OrderEvent`
- **帶上識別資訊**：訊息 ID 判斷重複，`OccurredAt` 記錄業務上的發生時間，但各台伺服器的時鐘有誤差，不要拿它判斷先後
- **資料夠用就好**：帶收的人做事需要的欄位，不要整個 Aggregate 序列化出去，否則內部欄位一改就變成破壞性變更
- **只加不改**：Integration Event 要新增欄位可以，改名或刪除就要開新版本，例如 `OrderPlacedV2`，新舊並存一段時間
- **事件不要用來查資料**：收到事件後又回頭呼叫發送方的 API 查詳細資料，代表事件帶的資料不夠，或是邊界畫錯了

## When：要不要自己寫 Outbox？

上面的程式碼不長，但正式環境還有排程、監控、清理、多執行個體這些細節，把 Outbox 資料表裡的訊息送出去，有三種做法：

| 做法 | 延遲 | 多維運什麼 | 適合 |
| --- | --- | --- | --- |
| 自己輪詢（這篇） | 最多一個輪詢間隔 | 只有自己的程式 | 一兩個模組、訊息量不大 |
| 訊息框架 | 存檔後就能通知轉送，輪詢當備援 | 框架升級與授權 | 模組多、要重試策略和 Saga |
| CDC | 跟著交易日誌走，接近即時 | Kafka Connect、複寫槽 | 已經有 Kafka、寫入量大 |

先從自己輪詢開始，2 秒的延遲對出貨、開發票這類流程沒有差別，等到模組變多、重複的樣板開始煩人，再換成框架，CDC 留給本來就在維運 Kafka 的團隊

**CDC（Change Data Capture）** 是讓工具直接讀資料庫的交易日誌，把新增的資料列變成訊息，最常見的是 [Debezium](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html)，用之前要知道：

- **還是要有 Outbox 資料表**：不要直接對 `orders` 做 CDC，那等於把內部欄位變成公開契約，Debezium 有專門的 Outbox Event Router，預設讀 `id`、`aggregatetype`、`aggregateid`、`type`、`payload` 這幾個欄位，和這篇的資料表不同，要改欄位或改設定
- **PostgreSQL 要開 `wal_level=logical`**：連接器停掉的期間，複寫槽會保留所有還沒讀的 WAL，停太久會把資料庫的磁碟塞滿，所以複寫槽的落後量一定要設告警
- **一樣是至少一次**：故障恢復時可能送出重複的事件，消費端的冪等不能省

**框架怎麼挑**，授權是 2026 年 12 月從官方網站查到的，導入前請再確認一次：

| 框架 | 授權 | Outbox | Saga |
| --- | --- | --- | --- |
| [MassTransit](https://masstransit.massient.com/) | v9 起商業授權，v8 維持開源 | 有 | 有 |
| [NServiceBus](https://particular.net/pricing) | 商業授權，依正式環境的端點計價 | 有 | 有 |
| [Wolverine](https://wolverinefx.net/) | MIT | 有 | 有 |
| [CAP](https://github.com/dotnetcore/CAP) | MIT | 有 | 官方說明沒有提到 |

預算和法務不是問題、想要廠商支援，看前兩個，要開源又需要 Saga，先試 Wolverine，只想省掉 Outbox 樣板，CAP 比較輕，已經在用 MassTransit v8 的不用急著換，但它不在商業合約的支援範圍內，要把升級或替換排進計畫

不管用哪一種，觀念都一樣：**事件和業務資料同一個交易寫入、至少一次送達、消費端冪等**

這篇的補償只有一步：庫存不夠，取消訂單，再加上付款和出貨，就需要有地方記住「走到哪一步」，也要處理對方一直不回應的情況，這是[第八篇](/posts/ddd-saga-long-process/)的主題，在那之前先補上 Aggregate 怎麼存進資料庫又不被 ORM 綁住，[下一篇](/posts/ddd-repository-ef-core/)來處理
