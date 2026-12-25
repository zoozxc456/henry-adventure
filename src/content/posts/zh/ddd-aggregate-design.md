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

例如「訂單金額不能超過客戶的可用信用額度」，信用額度在 Customer 那邊，不要把 `Customer` 整個傳進 `Order`，而是**把需要的值當參數傳進去**，只有這一節的 `Place` 多了參數，其他範例都是沒有參數的版本：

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

Application Service 負責去查這個值，只讀不改：

```cs
public sealed class PlaceOrderHandler(IOrderRepository orders, ICreditQueries credits, IUnitOfWork uow)
{
    public async Task HandleAsync(OrderId orderId, CancellationToken ct)
    {
        var order = await orders.GetAsync(orderId, ct)
            ?? throw new InvalidOperationException($"Order {orderId} not found");

        var availableCredit = await credits.GetAvailableCreditAsync(order.CustomerId, ct);

        order.Place(availableCredit);
        await uow.SaveChangesAsync(ct);
    }
}
```

規則還是寫在 `Order` 裡，`Order` 也不需要認識 `Customer`，代價是查詢和下單之間額度可能被別人用掉，如果業務要求絕對不能超額，那「額度」和「下單」就屬於同一個一致性邊界，要重新思考 Aggregate 怎麼畫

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

版本只放在聚合根上，一個就夠，前提是每次修改都會動到聚合根，這又是 Aggregate 要小的理由：越大，被別人同時改到的機率越高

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

## 設計 Aggregate 的檢核清單

- **規則清單**：先列出這個 Aggregate 要保護哪些不變條件，列不出來就是畫錯了
- **大小**：載入一次要幾筆資料？會不會隨時間無限成長？
- **參照**：其他 Aggregate 是不是都只存 ID？
- **交易**：每個使用案例是不是只修改一個 Aggregate？破例的地方有沒有理由？
- **入口**：外界是不是只能透過聚合根的方法改變狀態？有沒有漏掉公開的 setter 或可變集合？
- **事件**：重要的狀態改變有沒有發出領域事件，讓其他 Aggregate 有機會反應？

Aggregate 發出的事件要怎麼可靠地送到其他 Context，是[下一篇](/posts/ddd-domain-event-outbox/)的主題
