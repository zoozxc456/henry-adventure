---
title: Aggregate 設計：邊界、大小與不變條件
description: "Aggregate 畫太大會鎖成一團，畫太小規則就守不住，用 C# 訂單範例走過四條設計守則、跨 Aggregate 的最終一致、樂觀並行控制，以及用 NUnit 測試不變條件"
pubDate: 2026-12-18
tags: [ddd, architecture, csharp]
series: ddd
seriesOrder: 4
---

[上一篇](/posts/ddd-entity-value-object/)有了 Entity 和 Value Object，但一張訂單裡有訂單本身、好幾個品項、金額、狀態，誰負責確保它們加起來是對的？答案就是 Aggregate，也是戰術設計裡最難拿捏的一塊

## What：Aggregate 是一致性邊界

- **定義**：一組必須在同一個交易內保持一致的 Entity 與 Value Object
- **Aggregate Root（聚合根）**：這組物件對外唯一的入口，外界只能拿到它、只能呼叫它的方法
- **不變條件（Invariant）**：任何時候都必須成立的業務規則，例如「已成立的訂單不能再改品項」、「一張訂單最多 20 個品項」
- **存取單位**：Repository 以 Aggregate 為單位載入與儲存，一次就是一整組

重點在「一致性」三個字，Aggregate 不是用來表達「誰屬於誰」的資料結構，而是畫出「哪些規則必須同時成立」的範圍

## Why：邊界畫錯的兩種下場

**畫太大：把客戶的所有訂單塞進 Customer**

```cs
public sealed class Customer : AggregateRoot<CustomerId>
{
    private readonly List<Order> _orders = new();   // 老客戶可能有上千張

    public void PlaceOrder(Order order)
    {
        _orders.Add(order);
    }
}
```

- **載入成本**：只是要下一張新訂單，卻要把上千張歷史訂單全部載進記憶體
- **鎖競爭**：同一位客戶在手機和電腦同時下單，兩個交易都在改同一個 `Customer`，要守住它的版本，其中一個就得衝突重來
- **規則其實不存在**：「下新訂單」和「舊訂單」之間根本沒有需要同時成立的規則

**畫太小：OrderLine 自己是一個 Aggregate**

```cs
public interface IOrderLineRepository
{
    Task AddAsync(OrderLine line, CancellationToken ct);
}

// 某個 Handler 直接新增品項，Order 完全不知道
await orderLines.AddAsync(new OrderLine(orderId, "A001", 5, price), ct);
```

「已成立不能改」、「最多 20 個品項」這些規則都需要看到整張訂單才能判斷，`OrderLine` 自己存取就繞過去了

## How：四條守則落到程式碼

### 守則一：在 Aggregate 內保護不變條件

延續上一篇的 `Entity<TId>`，先加上能收集領域事件的聚合根基底類別：

```cs
public abstract class AggregateRoot<TId> : Entity<TId> where TId : struct
{
    private readonly List<IDomainEvent> _events = new();

    public IReadOnlyCollection<IDomainEvent> DomainEvents => _events;

    protected void Raise(IDomainEvent domainEvent) => _events.Add(domainEvent);

    public void ClearDomainEvents() => _events.Clear();
}

public interface IDomainEvent
{
    DateTime OccurredAt { get; }
}

public sealed record OrderPlaced(
    OrderId OrderId, CustomerId CustomerId, IReadOnlyList<OrderLine> Lines, Money Total, DateTime OccurredAt) : IDomainEvent;
public sealed record OrderCancelled(OrderId OrderId, string Reason, DateTime OccurredAt) : IDomainEvent;
```

然後是完整的 `Order`，所有會改變狀態的操作都是方法，每個方法一進來先檢查規則：

```cs
public enum OrderStatus { Draft, Placed, Cancelled }

public sealed class Order : AggregateRoot<OrderId>
{
    private const int MaxLines = 20;
    private const string Currency = "TWD";   // 範例的訂單只收台幣
    private readonly List<OrderLine> _lines = new();

    private Order() { }   // 給 EF Core 用

    public CustomerId CustomerId { get; private set; }
    public OrderStatus Status { get; private set; }
    public IReadOnlyList<OrderLine> Lines => _lines.AsReadOnly();
    public Money Total => _lines.Aggregate(Money.Zero(Currency), (sum, line) => sum.Add(line.Subtotal));

    public static Order Create(CustomerId customerId) =>
        new() { Id = OrderId.New(), CustomerId = customerId, Status = OrderStatus.Draft };

    public void AddLine(string sku, int quantity, Money unitPrice)
    {
        EnsureDraft();
        if (quantity <= 0)
            throw new ArgumentOutOfRangeException(nameof(quantity));
        if (unitPrice.Currency != Currency)
            throw new InvalidOperationException($"Order only accepts {Currency}");

        var index = _lines.FindIndex(l => l.Sku == sku);
        if (index >= 0)
        {
            if (_lines[index].UnitPrice != unitPrice)
                throw new InvalidOperationException($"Unit price of {sku} has changed");

            _lines[index] = _lines[index] with { Quantity = _lines[index].Quantity + quantity };   // 同一個 SKU 合併數量
            return;
        }

        if (_lines.Count >= MaxLines)
            throw new InvalidOperationException($"An order can have at most {MaxLines} lines");

        _lines.Add(new OrderLine(sku, quantity, unitPrice));
    }

    public void ChangeQuantity(string sku, int quantity)
    {
        EnsureDraft();
        if (quantity <= 0)
            throw new ArgumentOutOfRangeException(nameof(quantity));

        var index = _lines.FindIndex(l => l.Sku == sku);
        if (index < 0)
            throw new InvalidOperationException($"Line {sku} not found");

        _lines[index] = _lines[index] with { Quantity = quantity };
    }

    public void Place()
    {
        EnsureDraft();
        if (_lines.Count == 0)
            throw new InvalidOperationException("Cannot place an empty order");

        Status = OrderStatus.Placed;
        Raise(new OrderPlaced(Id, CustomerId, _lines.ToList(), Total, DateTime.UtcNow));
    }

    public void Cancel(string reason)
    {
        if (Status == OrderStatus.Cancelled)
            return;

        Status = OrderStatus.Cancelled;
        Raise(new OrderCancelled(Id, reason, DateTime.UtcNow));
    }

    private void EnsureDraft()
    {
        if (Status != OrderStatus.Draft)
            throw new InvalidOperationException("Only draft orders can be changed");
    }
}
```

**這段程式碼刻意做的幾件事**

- **沒有公開的 setter**：`Status`、`CustomerId` 都是 `private set`，只能透過方法改
- **集合唯讀**：外面拿到的是 `IReadOnlyList<OrderLine>`，`Add` 不到也 `Remove` 不到
- **用工廠方法建立**：`Order.Create` 保證新訂單一定有 ID、有客戶、狀態是 Draft
- **`Total` 是算出來的**：不存一個可能跟品項對不上的欄位
- **同一個 SKU 只有一個單價**：合併數量時單價不同就丟例外，不會默默用舊價格算
- **`Cancel` 是冪等的**：重複取消不會丟例外、也不會重複發事件，後面處理訊息重送時會很感謝自己

### 訂單狀態會一直長，哪些屬於 Sales？

範例只有 `Draft`、`Placed`、`Cancelled` 三個狀態，真實系統很快會有人要加「已付款」、「部分出貨」、「退貨中」，全部塞進同一個 enum，就又回到[第一篇](/posts/ddd-strategic-tactical/)那個三個部門共用的 `Status`，加之前先問：**這個狀態能不能改變，是誰的規則決定的？**

| 業務說的狀態 | 誰決定 | 放在哪裡 |
| --- | --- | --- |
| 草稿、成立、確認、取消 | Sales | `OrderStatus` |
| 未付款、已付款、已退款 | Billing | `Receivable` |
| 揀貨中、部分出貨、已送達 | Warehouse | `PickingList`，每次出貨各一筆 `Shipment` |
| 退貨申請、核准、已收回 | Sales | 另一個 Aggregate `ReturnRequest` |

- **部分出貨不用改訂單**：一張訂單分三次出，就是三筆 `Shipment`，每筆記自己出了哪些 SKU、幾件，Sales 不需要知道出到第幾件
- **退貨是新的一件事**：訂單成立是已經發生的事實，退貨不會讓它消失，所以另外開一個 Aggregate，用 `OrderId` 指回去，同一張訂單退兩次就是兩筆
- **畫面上的「已付款・部分出貨」是拼出來的**：由查詢端把三邊的狀態放在一起，做法在[第九篇](/posts/ddd-read-model/)，不是哪個 Aggregate 的欄位

表裡的「確認」是庫存和付款都到位、正式答應客戶會出貨，要跟其他 Context 來回好幾步才走得到，留到[第八篇](/posts/ddd-saga-long-process/)再加，如果分完之後 Sales 自己的狀態還是超過五六個，每個方法都要檢查一串組合，再考慮[狀態模式那篇](/posts/state/)的規則表或狀態類別

### 守則二：Aggregate 盡量小

只放「必須在同一個交易內一致」的東西，判斷方式是反過來問：**如果這兩個東西短暫不一致，業務會出事嗎？**

- **訂單品項與訂單狀態**：會出事，已成立的訂單被加了品項，金額就對不上了，所以放一起
- **訂單與客戶的累積消費金額**：晚幾秒更新沒關係，所以分開
- **訂單與庫存**：畫面上的庫存晚幾秒更新沒關係，下單和扣庫存之間也接受最終一致，扣不到就走補償，所以分開

### 守則三：Aggregate 之間只用 ID 參照

```cs
public CustomerId CustomerId { get; private set; }   // ✅ 只存 ID
public Customer Customer { get; private set; }       // ❌ 載入訂單就順便載入客戶，還可能被順手修改
```

只存 ID 有個附帶好處：Aggregate 之間沒有物件參照，未來要把 Customer 拆到另一個 Context、甚至另一個服務，`Order` 一行都不用改

### 守則四：一個交易只修改一個 Aggregate

「下單要扣庫存」是最經典的例子，直覺寫法是在同一個 Handler 裡改兩個 Aggregate：

```cs
order.Place();
stockItem.Reserve(order.Id, quantity);   // ❌ 兩個 Aggregate 綁在同一個交易
await uow.SaveChangesAsync(ct);
```

它在小系統裡可以跑，但兩個 Aggregate 從此分不開，庫存的鎖也會拖住下單，DDD 的做法是用領域事件串起來，接受「最終一致」：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/ddd-aggregate-design/order-compensation.svg" alt="銷售下單後發出 OrderPlaced，倉儲保留庫存，成功回傳 StockReserved，失敗回傳 StockReservationFailed，銷售取消訂單並發出 OrderCancelled 補償" width="640" height="592" loading="lazy" decoding="async">
  <figcaption>虛線是非同步的領域事件，藍色是失敗時的補償路徑</figcaption>
</figure>

Sales 這一側的補償 Handler 很單純，只改一個 Aggregate：

```cs
public sealed class CancelOrderWhenStockUnavailable(IOrderRepository orders, IUnitOfWork uow)
{
    public async Task HandleAsync(StockReservationFailedIntegrationEvent message, CancellationToken ct)
    {
        var order = await orders.GetAsync(new OrderId(message.OrderId), ct);
        if (order is null)
            return;

        order.Cancel("Out of stock");   // Cancel 本身是冪等的，訊息重送也沒關係
        await uow.SaveChangesAsync(ct);
    }
}
```

倉儲這時候還沒有揀貨單，不用做事；如果是揀到一半客戶才取消，倉儲就要靠 `OrderCancelled` 把貨攔下來，[下一篇](/posts/ddd-domain-event-outbox/)會寫這個消費者

> 守則是預設值，不是法律，Warehouse 收到 `OrderPlaced` 時，一張訂單有好幾個 SKU，要嘛全部保留、要嘛全部不保留，實務上可以在同一個交易裡改這幾個 `StockItem`，因為它們在同一個 Context、同一個資料庫，而且「全有或全無」本身就是業務規則，破例可以，但要知道自己在破例、為什麼破例

## 規則需要別的 Aggregate 的資料怎麼辦？

例如「訂單金額不能超過客戶的可用信用額度」，信用額度在 Customer 那邊，不要把 `Customer` 整個傳進 `Order`，而是**把需要的值當參數傳進去**，這一節的 `Place` 多了一個參數，後面談時間的那節會再多一種，其他範例都是沒有參數的版本：

```cs
// 加在 Money 裡，跟 Add 一樣先擋掉不同幣別
public bool IsGreaterThan(Money other) =>
    other.Currency == Currency
        ? Amount > other.Amount
        : throw new InvalidOperationException("Currency mismatch");

// Order
public void Place(Money availableCredit)
{
    EnsureDraft();
    if (_lines.Count == 0)
        throw new InvalidOperationException("Cannot place an empty order");
    if (Total.IsGreaterThan(availableCredit))
        throw new InvalidOperationException("Credit limit exceeded");

    Status = OrderStatus.Placed;
    Raise(new OrderPlaced(Id, CustomerId, _lines.ToList(), Total, DateTime.UtcNow));
}
```

### 算出這個值的規則放哪裡：Domain Service

「可用額度」本身也有規則：客戶的信用額度，減掉還沒付的帳單，只要有一筆逾期就歸零，它同時用到客戶和好幾張帳單，放進 `Order` 或 `Customer` 都不對，寫在 Handler 裡又會變成規則外漏，這種**不屬於任何一個 Aggregate 的規則**就是 Domain Service 的位置（這裡假設 `Customer` 多了 `CreditLimit`）：

```cs
// Sales.Domain：Billing 公開查詢的結果，先轉成 Sales 自己的型別
public sealed record UnpaidInvoice(Money Amount, DateOnly DueDate);

public static class CreditPolicy
{
    public static Money AvailableFor(Customer customer, IReadOnlyCollection<UnpaidInvoice> unpaid, DateOnly today)
    {
        var none = Money.Zero(customer.CreditLimit.Currency);
        if (unpaid.Any(invoice => invoice.DueDate < today))
            return none;   // 有逾期未付的帳單，就不再給額度

        var used = unpaid.Aggregate(none, (sum, invoice) => sum.Add(invoice.Amount));
        return used.IsGreaterThan(customer.CreditLimit)
            ? none
            : customer.CreditLimit with { Amount = customer.CreditLimit.Amount - used.Amount };
    }
}
```

Application Service 負責把資料查齊、照順序呼叫，自己不做判斷：

```cs
public sealed class PlaceOrderHandler(
    IOrderRepository orders, ICustomerRepository customers, IUnpaidInvoiceQueries invoices,
    IUnitOfWork uow, TimeProvider clock)
{
    public async Task HandleAsync(OrderId orderId, CancellationToken ct)
    {
        var order = await orders.GetAsync(orderId, ct)
            ?? throw new InvalidOperationException($"Order {orderId} not found");
        var customer = await customers.GetAsync(order.CustomerId, ct)
            ?? throw new InvalidOperationException($"Customer {order.CustomerId} not found");
        var unpaid = await invoices.GetByCustomerAsync(order.CustomerId, ct);

        var today = DateOnly.FromDateTime(clock.GetUtcNow().UtcDateTime);
        order.Place(CreditPolicy.AvailableFor(customer, unpaid, today));

        await uow.SaveChangesAsync(ct);
    }
}
```

- **Domain Service**：放在 Domain 專案，有業務規則，不碰資料庫、不存檔，需要的東西全部當參數收進來，所以測試不用 Mock
- **Application Service**：放在 Application 專案，沒有業務規則，負責載入、呼叫、存檔、交易範圍
- **怎麼分**：把資料庫拿掉之後還有 `if` 在做業務判斷的，就屬於 Domain Service，只剩「先查這個、再呼叫那個」的，就是 Application Service
- **不要一開始就用**：規則只看得到一個 Aggregate 的資料時，寫在那個 Aggregate 裡，Domain Service 太多，Aggregate 就會變回只剩 getter 的貧血模型

最後的檢查還是寫在 `Order` 裡，`Order` 也不需要認識 `Customer`，代價是查詢和下單之間額度可能被別人用掉，如果業務要求絕對不能超額，那「額度」和「下單」就屬於同一個一致性邊界，要重新思考 Aggregate 怎麼畫

## 併發衝突：樂觀並行控制

Aggregate 是一致性邊界，也是併發控制的單位，兩個客服同時修改同一張草稿訂單，後存的那個不能默默蓋掉前一個，EF Core 從加一個版本欄位開始：

```cs
// SQL Server 用 rowversion，PostgreSQL 可以改用系統欄位 xmin
builder.Property<byte[]>("RowVersion").IsRowVersion();
```

存檔時版本對不上，EF Core 會丟 `DbUpdateConcurrencyException`，但只加這一行，還有兩個漏洞

### 漏洞一：只改品項，版本不會被檢查

版本放在 `orders` 那一列，EF Core 只有更新到那一列時才會檢查，加品項只會寫入 `order_lines`，所以兩個人同時在 19 個品項的訂單各加一項，兩邊都會成功，最後變成 21 項，「最多 20 個品項」就被突破了

解法是讓每次修改品項，都連聚合根一起更新，在 `Order` 加一個修改時間：

```cs
public DateTime UpdatedAt { get; private set; }

public void AddLine(string sku, int quantity, Money unitPrice)
{
    EnsureDraft();
    // 讓 orders 那一列也跟著更新，版本才會被檢查
    UpdatedAt = DateTime.UtcNow;
    // ... 後面和前面的版本一樣
}
```

`ChangeQuantity` 也要加同一行，`Place` 和 `Cancel` 本來就會改 `Status`，不用另外處理

### 漏洞二：版本沒有跟著畫面走

客服 B 的畫面停在十分鐘前，按下儲存時，後端重新載入訂單，拿到的是**最新**版本，存檔當然對得上，客服 A 剛改的就被蓋掉了，要比對的是「B 當初看到的版本」，所以查詢訂單時要把版本一起回傳，它是影子屬性，`Order` 上看不到，要用 `EF.Property` 取出來：

```cs
public sealed record OrderDetail(Guid Id, string Status, byte[] Version);

var detail = await db.Orders
    .AsNoTracking()
    .Where(o => o.Id == id)
    .Select(o => new OrderDetail(o.Id.Value, o.Status.ToString(), EF.Property<byte[]>(o, "RowVersion")))
    .SingleOrDefaultAsync(ct);
```

修改時再把它送回來，請求裡沒有單價，價格由伺服器端查，不能相信客戶端傳來的數字：

```cs
public sealed record AddLineRequest(string Sku, int Quantity, byte[] Version);

public sealed class AddOrderLineHandler(IOrderRepository orders, IPriceQueries prices, IUnitOfWork uow)
{
    public async Task HandleAsync(OrderId id, AddLineRequest request, CancellationToken ct)
    {
        var order = await orders.GetAsync(id, ct)
            ?? throw new InvalidOperationException($"Order {id} not found");

        var unitPrice = await prices.GetPriceAsync(request.Sku, ct);

        orders.ExpectVersion(order, request.Version);   // 用畫面當初看到的版本，不是剛讀到的
        order.AddLine(request.Sku, request.Quantity, unitPrice);

        await uow.SaveChangesAsync(ct);
    }
}
```

`ExpectVersion` 的實作只有一行，放在 Infrastructure 的 Repository 裡：

```cs
public void ExpectVersion(Order order, byte[] version) =>
    db.Entry(order).Property("RowVersion").OriginalValue = version;
```

### 對不上就回 409

最後在 API 層把例外轉成 409，請使用者重新載入，不要自動重試，不然又會蓋掉別人的修改：

```cs
app.MapPost("/orders/{id}/lines", async (OrderId id, AddLineRequest request, AddOrderLineHandler handler, CancellationToken ct) =>
{
    try
    {
        await handler.HandleAsync(id, request, ct);
        return Results.NoContent();
    }
    catch (DbUpdateConcurrencyException)
    {
        return Results.Conflict(new { error = "Order was modified by someone else, please reload" });
    }
});
```

### 熱門商品：一直 409 怎麼辦

樂觀鎖假設衝突很少，兩個客服改到同一張草稿一個月也沒幾次，限量商品開賣就相反，幾百個人同時改同一列庫存，幾乎每個人都會撞到，在本機用 PostgreSQL 18 模擬 500 個請求、最多 50 個同時搶 100 件庫存，不自動重試，其中一次的結果：

| 做法 | 搶到 | 衝突失敗 | 賣完被拒 | 剩下 |
| --- | --- | --- | --- | --- |
| 樂觀鎖 | 26 | 474 | 0 | 74 |
| 悲觀鎖 | 100 | 0 | 400 | 0 |
| 條件式原子更新 | 100 | 0 | 400 | 0 |

庫存明明還有 74 件，474 個人卻拿到 409，數字每次跑都不同，但方向不會變，四種做法這樣選：

| 做法 | 適合 | 代價 |
| --- | --- | --- |
| 樂觀鎖 | 衝突很少，尤其是人在畫面上編輯 | 衝突的人要重來 |
| 悲觀鎖 | 衝突常見，規則要先讀出來再判斷 | 後面的人排隊，交易一長就佔滿連線 |
| 條件式原子更新 | 規則寫得成一句 `WHERE` | 規則搬到 SQL，不經過 Aggregate |
| 排隊處理 | 瞬間爆量，結果可以晚點告訴使用者 | 要做「處理中」的畫面和通知 |

預設用樂觀鎖，扣庫存、扣點數、搶名額這種「夠就扣」的規則改用條件式原子更新，規則比較複雜才用悲觀鎖，連資料庫本身都撐不住瞬間流量時，再把請求放進佇列依序處理

條件式原子更新讓資料庫在同一句 SQL 裡檢查並扣減，兩個人不可能同時通過：

```cs
var updated = await db.StockItems
    .Where(s => s.Sku == sku && s.Available >= quantity)   // 條件和扣減在同一句 SQL
    .ExecuteUpdateAsync(set => set.SetProperty(s => s.Available, s => s.Available - quantity), ct);

if (updated == 0) { /* 賣完了，回報保留失敗 */ }
```

`ExecuteUpdateAsync` 會立刻執行，不等 `SaveChanges`，也不經過變更追蹤，所以扣庫存、寫保留紀錄、寫 Outbox 要自己用 `BeginTransactionAsync` 包在一起，不然扣了庫存卻沒留下是誰的

悲觀鎖是先把那一列鎖起來再讀，EF Core 沒有對應的 LINQ，要寫 SQL：

```cs
await using var tx = await db.Database.BeginTransactionAsync(ct);
var item = await db.StockItems
    .FromSql($"""SELECT *, xmin FROM warehouse.stock_items WHERE "Sku" = {sku} FOR UPDATE""")
    .SingleAsync(ct);   // 其他人要改這一列，得等這個交易結束
```

鎖住的期間不要呼叫外部 API，一次要鎖好幾個 SKU 時，固定照同一個順序鎖，例如依 SKU 排序，不然兩筆訂單互相等對方會死結

這三種都只用在庫存這類熱點上，訂單本身還是用樂觀鎖，版本只放在聚合根上，一個就夠，前提是每次修改都會動到聚合根，這又是 Aggregate 要小的理由：越大，被別人同時改到的機率越高

## 用單元測試守住不變條件

規則都在 `Order` 裡，而 `Order` 不依賴任何資料庫和框架，所以直接在記憶體裡測，一個測試幾毫秒：

```cs
[TestFixture]
public class OrderTests
{
    private static readonly Money Price = new(100m, "TWD");

    [Test]
    public void AddLine_WhenOrderIsPlaced_ShouldThrow()
    {
        // Arrange
        var order = Order.Create(CustomerId.New());
        order.AddLine("A001", 1, Price);
        order.Place();

        // Act & Assert
        Assert.Throws<InvalidOperationException>(() => order.AddLine("A002", 1, Price));
    }

    [Test]
    public void AddLine_WhenSameSku_ShouldMergeQuantity()
    {
        // Arrange
        var order = Order.Create(CustomerId.New());

        // Act
        order.AddLine("A001", 1, Price);
        order.AddLine("A001", 2, Price);

        // Assert
        Assert.That(order.Lines, Has.Count.EqualTo(1));
        Assert.That(order.Total, Is.EqualTo(new Money(300m, "TWD")));
    }

    [Test]
    public void Place_WhenHasLines_ShouldRaiseOrderPlaced()
    {
        // Arrange
        var order = Order.Create(CustomerId.New());
        order.AddLine("A001", 2, Price);

        // Act
        order.Place();

        // Assert
        Assert.That(order.Status, Is.EqualTo(OrderStatus.Placed));
        Assert.That(order.DomainEvents.OfType<OrderPlaced>().Single().Total, Is.EqualTo(new Money(200m, "TWD")));
    }
}
```

`Money` 是 record，`Is.EqualTo` 直接比值，不需要額外的比較工具

### 和時間有關的規則怎麼測

「下單後三十分鐘內客戶可以自己取消」這種規則，如果方法裡直接用 `DateTime.UtcNow`，測試就得真的等三十分鐘，解法是**把現在時間當參數傳進來**，和前面傳信用額度是同一招：

```cs
private static readonly TimeSpan CancelWindow = TimeSpan.FromMinutes(30);

public DateTime? PlacedAt { get; private set; }

public void Place(DateTime now)   // 原本方法裡的 DateTime.UtcNow 換成參數
{
    EnsureDraft();
    if (_lines.Count == 0)
        throw new InvalidOperationException("Cannot place an empty order");

    Status = OrderStatus.Placed;
    PlacedAt = now;
    Raise(new OrderPlaced(Id, CustomerId, _lines.ToList(), Total, now));
}

public void CancelByCustomer(DateTime now)
{
    if (now - PlacedAt > CancelWindow)
        throw new InvalidOperationException("Cancellation window has closed");

    Cancel("Cancelled by customer");
}
```

測試就能指定任何時間，連邊界都測得到：

```cs
[TestCase(30, true)]
[TestCase(31, false)]
public void CancelByCustomer_ShouldOnlyWorkWithinWindow(int minutesLater, bool allowed)
{
    // Arrange
    var placedAt = new DateTime(2026, 12, 25, 10, 0, 0, DateTimeKind.Utc);
    var order = Order.Create(CustomerId.New());
    order.AddLine("A001", 1, Price);
    order.Place(placedAt);

    // Act
    TestDelegate cancel = () => order.CancelByCustomer(placedAt.AddMinutes(minutesLater));

    // Assert
    Assert.That(cancel, allowed ? Throws.Nothing : Throws.InvalidOperationException);
}
```

真正的時間由 Application Service 提供，注入 .NET 內建的 `TimeProvider`，傳 `clock.GetUtcNow().UtcDateTime` 進去，註冊一行 `AddSingleton(TimeProvider.System)`，要測 Handler 或背景排程時，換成 `Microsoft.Extensions.TimeProvider.Testing` 套件的 `FakeTimeProvider` 就能快轉，系列其他地方為了短還是寫 `DateTime.UtcNow`，只要規則會拿時間來判斷，就改成參數

## 設計 Aggregate 的檢核清單

- **規則清單**：先列出這個 Aggregate 要保護哪些不變條件，列不出來就是畫錯了
- **大小**：載入一次要幾筆資料？會不會隨時間無限成長？
- **參照**：其他 Aggregate 是不是都只存 ID？
- **交易**：每個使用案例是不是只修改一個 Aggregate？破例的地方有沒有理由？
- **入口**：外界是不是只能透過聚合根的方法改變狀態？有沒有漏掉公開的 setter 或可變集合？
- **事件**：重要的狀態改變有沒有發出領域事件，讓其他 Aggregate 有機會反應？

Aggregate 發出的事件要怎麼可靠地送到其他 Context，是[下一篇](/posts/ddd-domain-event-outbox/)的主題
