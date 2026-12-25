---
title: DDD 入門：從戰略到戰術的全貌
description: "Domain-Driven Design 不是一堆類別樣板，先用 Bounded Context 把邊界切對，再用 Entity、Value Object、Aggregate 把業務規則關進模型裡，附 C# 訂單範例"
pubDate: 2026-12-18
tags: [ddd, architecture, csharp]
series: ddd
seriesOrder: 1
---

寫了幾年 .NET 後端，最難改的程式碼往往不是演算法複雜的那段，而是「大家對同一個詞理解不一樣」的那段，業務說的「訂單」，銷售、倉儲、帳務各有各的意思，全塞進同一個 `Order` 類別，最後就是幾十個欄位加上數不完的 `if`

這篇是 DDD 系列的第一篇，先把整張地圖攤開：戰略設計在解決什麼、戰術設計長什麼樣子，以及什麼時候根本不該用 DDD，後面的每一篇，會把其中一塊拉出來用 C# 細講

## Why：為什麼需要 DDD？

先看一個很常見的 `Order`，它想同時滿足三個部門：

```cs
public class Order
{
    public Guid Id { get; set; }
    public string CustomerId { get; set; }
    public List<OrderItem> Items { get; set; } = new();
    public decimal TotalAmount { get; set; }
    public string Status { get; set; }           // "Draft"、"Placed"、"Picking"、"Shipped"、"Invoiced"...

    // 銷售在意的
    public string CouponCode { get; set; }
    public decimal DiscountAmount { get; set; }

    // 倉儲在意的
    public string WarehouseCode { get; set; }
    public string PickerId { get; set; }
    public DateTime? PickedAt { get; set; }

    // 帳務在意的
    public string InvoiceNumber { get; set; }
    public DateTime? PaymentDueDate { get; set; }
    public bool IsWrittenOff { get; set; }
}
```

而規則全散落在各個 Service 裡：

```cs
public class OrderService
{
    public void AddItem(Order order, OrderItem item)
    {
        if (order.Status != "Draft")             // 這條規則在 OrderService 寫一次
            throw new InvalidOperationException("Only draft orders can be changed");

        order.Items.Add(item);
        order.TotalAmount = order.Items.Sum(i => i.Price * i.Quantity);
    }
}

public class AdminOrderController
{
    public void ForceAddItem(Order order, OrderItem item)
    {
        order.Items.Add(item);                   // 這裡忘了檢查，也忘了重算總額
    }
}
```

**這樣寫會出什麼事**

- **詞彙打架**：`Status` 同時裝了銷售、倉儲、帳務三套狀態，改一個流程就要看懂全部
- **規則無家可歸**：「已成立的訂單不能再加品項」寫在 Service，任何人直接改 `Items` 就繞過去了
- **改動互相牽連**：帳務加一個欄位，銷售的 API 回應也跟著變大，三個團隊被同一個類別綁在一起
- **貧血模型**：`Order` 只剩 getter / setter，業務知識全躲在一堆 Handler 和 Service 裡

DDD（Eric Evans 在 2003 年提出）的核心主張只有一句：**讓程式碼的結構反映業務領域的結構**

## What：DDD 分成兩半

- **戰略設計（Strategic Design）**：決定「邊界畫在哪裡」，處理的是模型與模型、團隊與團隊之間的關係
- **戰術設計（Tactical Design）**：決定「一個邊界裡面怎麼寫」，也就是 Entity、Value Object、Aggregate 這些建構塊
- **兩者的價值差異**：戰略設計的價值往往大於戰術，邊界切錯，類別寫得再漂亮也救不回來

很多人學 DDD 是從戰術開始，背了一堆 `AggregateRoot` 基底類別，結果系統還是一顆大泥球，不如反過來，先把邊界想清楚

## 戰略設計：先把邊界切對

### 四個核心概念

- **Ubiquitous Language（統一語言）**：團隊與業務在同一個邊界內用同一套詞彙，並且直接反映在類別與方法命名上
- **Bounded Context（限界上下文）**：一個模型「有效」的邊界，同一個詞在不同 Context 可以有不同意義
- **Subdomain（子領域）**：分成 Core（核心競爭力）、Supporting（支援）、Generic（通用），決定每一塊要投資多少心力
- **Context Map（上下文映射）**：描述 Context 之間怎麼整合、誰聽誰的

### 哪一塊是 Core：把訂單系統分一次類

依序問兩個問題就分得出來：

1. **對手明天在這一塊做得跟你一樣好，客戶會不會走？** 會，就是 Core
2. **市面上有現成的，而且幾乎不用改就能用？** 有，就是 Generic，剩下的都是 Supporting

假設這是一家靠促銷和客製報價搶客戶的電商，分出來會是這樣：

| 區塊 | 分類 | 理由 | 投入多少 |
| --- | --- | --- | --- |
| 銷售（定價、促銷、下單） | Core | 規則常變，也是客戶選你的原因 | 完整戰術模式，放最熟業務的人 |
| 倉儲（揀貨、庫存） | Supporting | 非做不可，但做得更好也不會多賣 | 簡單分層，只有保留庫存這種規則用 Aggregate |
| 帳務（應收、對帳） | Supporting | 規則固定，流程跟著公司走 | 簡單分層，開發票交給加值中心 |
| 身分與登入 | Generic | 每家公司都一樣 | 用現成方案 |
| 寄信、簡訊 | Generic | 每家公司都一樣 | 用現成服務，外面包一層介面 |

分類跟著公司走，不是跟著名詞走，換成一家主打「三小時到貨」的電商，倉儲就變成 Core，定價反而可能是 Supporting，如果分完發現每一塊都是 Core，等於沒有分，先逼自己只選一塊，其他的從簡單分層開始，規則真的變多了再升級

### 同一個「訂單」，三個 Context

回到前面那個 `Order`，用 Bounded Context 切開之後，每個 Context 只留自己在意的東西，名字也換成該部門真正在講的詞：

```cs
namespace Sales.Domain
{
    // 銷售眼中的訂單：客戶的購買意圖
    public sealed class Order
    {
        public OrderId Id { get; }
        public CustomerId CustomerId { get; }
        public Money Total { get; }
        public CouponCode? Coupon { get; }
    }
}

namespace Warehouse.Domain
{
    // 倉儲根本不叫它訂單，叫揀貨單
    public sealed class PickingList
    {
        public PickingListId Id { get; }
        public Guid SourceOrderId { get; }      // 只存銷售訂單的 ID，不引用 Sales 的型別
        public IReadOnlyList<PickingLine> Lines { get; }
        public PickerId? AssignedPicker { get; }
    }
}

namespace Billing.Domain
{
    // 帳務眼中的訂單：一筆應收帳款
    public enum ReceivableStatus { Open, Settled }

    public sealed class Receivable(
        ReceivableId id, Guid sourceOrderId, Money amount, DateOnly dueDate, ReceivableStatus status)
    {
        public ReceivableId Id { get; } = id;
        public Guid SourceOrderId { get; } = sourceOrderId;
        public Money Amount { get; } = amount;
        public DateOnly DueDate { get; } = dueDate;
        public ReceivableStatus Status { get; } = status;
    }
}
```

三個類別各自只有幾個欄位，改帳務的到期日規則，不會碰到銷售的程式碼，實務上一個 Bounded Context 通常對應一個模組，或一個 .NET 專案組，等邊界穩定了才考慮拆成微服務

**怎麼找到邊界的訊號**

- **同一個詞有不同定義**：業務開會時常出現「你說的訂單是哪一種？」
- **同一個類別被不同部門的需求輪流修改**：這也是 Divergent Change 這個 Code Smell 的根源
- **欄位只在特定流程才有值**：像 `PickedAt` 只有揀貨後才有意義，代表它屬於另一個模型

### Context 之間怎麼合作

- **Shared Kernel**：兩個 Context 共用一小塊模型，修改要雙方同意，耦合高，謹慎使用
- **Customer / Supplier**：下游提需求，上游配合提供
- **Conformist**：下游直接採用上游的模型，例如串接大型 SaaS，沒有談判空間
- **Anti-Corruption Layer（防腐層）**：下游建立轉換層，把上游的模型翻成自己的語言
- **Open Host Service**：上游提供穩定、有文件的公開協定，例如 REST API 加 JSON Schema

其中最常寫到的是防腐層，假設帳務要串一套老 ERP，它回傳的資料長這樣：

```cs
// 老 ERP 的 DTO，欄位命名與狀態碼都不是我們的語言
public class ErpArRecord
{
    public string AR_NO { get; set; }
    public string SO_NO { get; set; }
    public decimal AMT { get; set; }
    public string CURR { get; set; }
    public string DUE_DT { get; set; }   // "20261231"
    public string STS { get; set; }      // "0" 未收、"1" 已收、"9" 作廢
}
```

不要讓 `ErpArRecord` 流進領域模型，用一個 Adapter 把它翻譯掉：

```cs
public sealed class ErpReceivableTranslator
{
    // SO_NO 是 ERP 自己的單號，對應到哪張訂單由呼叫端先查好再傳進來
    public Receivable? Translate(ErpArRecord record, Guid sourceOrderId)
    {
        if (record.STS == "9")
            return null;                      // 作廢的單據在我們的模型裡不存在

        var status = record.STS switch
        {
            "0" => ReceivableStatus.Open,
            "1" => ReceivableStatus.Settled,
            _ => throw new InvalidOperationException($"Unknown ERP status: {record.STS}"),
        };

        return new Receivable(
            new ReceivableId(record.AR_NO),
            sourceOrderId,
            new Money(record.AMT, record.CURR),
            DateOnly.ParseExact(record.DUE_DT, "yyyyMMdd"),
            status);
    }
}
```

ERP 哪天改欄位，只要改這個 Translator，`Receivable` 和用到它的業務邏輯完全不用動

## 戰術設計：把規則關進模型裡

邊界切好之後，才輪到 Context 內部怎麼寫

### 七個建構塊

- **Entity（實體）**：有唯一識別碼，屬性改變了仍是同一個東西，例如 `Order`、`Customer`
- **Value Object（值物件）**：沒有識別碼，由屬性值定義，不可變，例如 `Money`、`Address`、`DateRange`
- **Aggregate（聚合）**：一組必須一起維持一致的物件，外界只能透過 Aggregate Root 操作，例如 `Order` 加上它的 `OrderLine`
- **Domain Event（領域事件）**：領域中已經發生、業務在意的事，用過去式命名，例如 `OrderPlaced`
- **Repository**：以 Aggregate 為單位存取，所以有 `IOrderRepository`，但沒有 `IOrderLineRepository`
- **Domain Service**：不屬於任何單一 Entity 的領域邏輯，例如要同時看客戶和未付帳單才算得出來的信用額度，程式碼在[第四篇](/posts/ddd-aggregate-design/)
- **Application Service**：協調使用案例，載入 Aggregate、呼叫領域行為、儲存、發布事件，本身不含業務規則

### Value Object：用 `record` 取代裸 `decimal`

金額用 `decimal` 傳來傳去，幣別就只能靠註解和祈禱，C# 的 `record` 天生就是值相等、適合做 Value Object：

```cs
public sealed record Money(decimal Amount, string Currency)
{
    public static Money Zero(string currency) => new(0m, currency);

    public Money Add(Money other)
    {
        if (other.Currency != Currency)
            throw new InvalidOperationException("Currency mismatch");

        return this with { Amount = Amount + other.Amount };
    }

    public Money Multiply(int quantity) => this with { Amount = Amount * quantity };
}

public sealed record OrderLine(string Sku, int Quantity, Money UnitPrice)
{
    public Money Subtotal => UnitPrice.Multiply(Quantity);
}
```

`new Money(100, "TWD") == new Money(100, "TWD")` 會是 `true`，台幣加美金會直接丟例外，這條規則從此只寫一次

### Aggregate：不變條件寫在聚合根裡

把前面散在 Service 的規則搬回 `Order` 自己身上，並把集合藏起來，外面就沒辦法繞過檢查，這裡是簡化版：`OrderId`、`CustomerId` 的定義和 `Money` 的幣別檢查在[第三篇](/posts/ddd-entity-value-object/)，泛型的 `AggregateRoot<TId>` 和改數量、取消這些方法在[第四篇](/posts/ddd-aggregate-design/)：

```cs
public abstract class AggregateRoot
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

public enum OrderStatus { Draft, Placed }

public sealed class Order : AggregateRoot
{
    private const int MaxLines = 20;
    private const string Currency = "TWD";   // 範例的訂單只收台幣
    private readonly List<OrderLine> _lines = new();

    private Order() { }

    public OrderId Id { get; private init; }
    public CustomerId CustomerId { get; private init; }
    public OrderStatus Status { get; private set; } = OrderStatus.Draft;
    public IReadOnlyList<OrderLine> Lines => _lines.AsReadOnly();
    public Money Total => _lines.Aggregate(Money.Zero(Currency), (sum, line) => sum.Add(line.Subtotal));

    public static Order Create(CustomerId customerId) =>
        new() { Id = OrderId.New(), CustomerId = customerId };

    public void AddLine(string sku, int quantity, Money unitPrice)
    {
        // 不變條件寫在聚合根裡，每個呼叫端都要經過這裡
        EnsureDraft();
        if (quantity <= 0)
            throw new ArgumentOutOfRangeException(nameof(quantity));
        if (unitPrice.Currency != Currency)
            throw new InvalidOperationException($"Order only accepts {Currency}");
        if (_lines.Count >= MaxLines)
            throw new InvalidOperationException($"An order can have at most {MaxLines} lines");

        _lines.Add(new OrderLine(sku, quantity, unitPrice));
    }

    public void Place()
    {
        EnsureDraft();
        if (_lines.Count == 0)
            throw new InvalidOperationException("Cannot place an empty order");

        Status = OrderStatus.Placed;
        Raise(new OrderPlaced(Id, CustomerId, _lines.ToList(), Total, DateTime.UtcNow));
    }

    private void EnsureDraft()
    {
        if (Status != OrderStatus.Draft)
            throw new InvalidOperationException("Only draft orders can be changed");
    }
}
```

對照一開始的版本：`Status` 是 `private set`，`Lines` 是唯讀，`Total` 是算出來的而不是存起來的，前面 `AdminOrderController` 那種「忘了檢查、忘了重算」的寫法，現在根本編譯不過

**Aggregate 設計的四條守則**

1. **在 Aggregate 內保護不變條件**：「已成立的訂單不能再加品項」必須寫在 `Order` 裡，不是 Handler 裡
2. **Aggregate 盡量小**：只放必須在同一個交易內保持一致的資料，大 Aggregate 會帶來鎖競爭與載入成本
3. **Aggregate 之間只用 ID 參照**：`Order` 存 `CustomerId`，而不是整個 `Customer` 物件
4. **一個交易只修改一個 Aggregate**：跨 Aggregate 的一致性用 Domain Event 達成最終一致

### Repository 與 Application Service

Repository 的介面屬於領域層，以 Aggregate 為單位，不是以資料表為單位：

```cs
public interface IOrderRepository
{
    Task<Order?> GetAsync(OrderId id, CancellationToken ct);
    Task AddAsync(Order order, CancellationToken ct);
}
```

Application Service 只負責協調流程，看起來應該很無聊，如果裡面出現一堆 `if`，通常代表有業務規則漏出來了：

```cs
// 請求裡沒有單價，價格一律由伺服器端查，不能相信客戶端傳來的數字
public sealed record PlaceOrderLine(string Sku, int Quantity);
public sealed record PlaceOrderCommand(CustomerId CustomerId, IReadOnlyList<PlaceOrderLine> Lines);

public interface IPriceQueries
{
    Task<Money> GetPriceAsync(string sku, CancellationToken ct);
}

public interface IUnitOfWork
{
    Task<int> SaveChangesAsync(CancellationToken ct = default);
}

public interface IEventPublisher
{
    Task PublishAsync(IEnumerable<IDomainEvent> events, CancellationToken ct);
}

public sealed class PlaceOrderHandler(
    IOrderRepository orders, IPriceQueries prices, IUnitOfWork uow, IEventPublisher publisher)
{
    public async Task<OrderId> HandleAsync(PlaceOrderCommand command, CancellationToken ct)
    {
        var order = Order.Create(command.CustomerId);
        foreach (var line in command.Lines)
            order.AddLine(line.Sku, line.Quantity, await prices.GetPriceAsync(line.Sku, ct));

        order.Place();

        await orders.AddAsync(order, ct);
        await uow.SaveChangesAsync(ct);
        await publisher.PublishAsync(order.DomainEvents, ct);   // 正式環境請改用 Outbox
        order.ClearDomainEvents();

        return order.Id;
    }
}
```

> 注意「先存資料庫、再發事件」這兩步之間只要程式崩潰，就會出現訂單存了但事件沒送出的狀況，正式環境要用 Transactional Outbox，在同一個交易裡把事件寫進 outbox 資料表，再由背景行程轉送，[第五篇](/posts/ddd-domain-event-outbox/)會專門處理

### 放進專案結構

```txt
Shop/
├── src/
│   ├── Sales.Domain/            # Order、Money、OrderPlaced、IOrderRepository，不引用 EF Core
│   ├── Sales.Application/       # PlaceOrderHandler、IEventPublisher
│   ├── Sales.Infrastructure/    # EF Core Repository、Outbox、訊息佇列
│   └── Shop.Api/                # Minimal API 與 DI 組裝
└── tests/
    └── Sales.Domain.Tests/      # 不需要資料庫，毫秒內跑完
```

依賴方向整理成這張圖：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/ddd-strategic-tactical/dependency-rings.svg" alt="同心圓由外到內依序是 Api、Infrastructure、Application、Domain，依賴一律由外向內指向 Domain" width="640" height="424" loading="lazy" decoding="async">
  <figcaption>依賴一律往內指，Infrastructure 是去實作 Domain 定義的介面，不是反過來依賴它</figcaption>
</figure>

Domain 專案沒有任何 NuGet 套件與專案參照，所以 `Order` 的規則可以直接在記憶體裡測，不需要 Mock 資料庫

## When：什麼時候不要用 DDD？

DDD 有成本：更多類別、更多抽象、團隊要花時間對齊詞彙，下面這些情境，用了反而是負擔：

- **CRUD 為主、業務規則很少**：後台管理、表單收集，Transaction Script 或簡單分層就夠了
- **領域專家無法參與**：需求全靠工程師猜，戰術模式幫不上忙，先投資在溝通
- **原型驗證、生命週期很短**：速度優先，邊界清楚就好
- **Generic Subdomain**：前面分類表裡的身分、寄信這幾塊，優先採用現成方案

實務上最常用的組合是：**全系統都做戰略設計，只在 Core Subdomain 用完整的戰術模式**，邊界切對，成本最低、效益最大，戰術模式留給真的有複雜規則的地方

## 系列目錄

這個系列會沿著同一個訂單系統，一篇拉出一塊來細講：

1. DDD 入門：從戰略到戰術的全貌（本篇）
2. [統一語言與 Bounded Context：怎麼找到邊界](/posts/ddd-bounded-context/)
3. [Entity 與 Value Object：Strongly-typed ID 與 `record`](/posts/ddd-entity-value-object/)
4. [Aggregate 設計：邊界、大小與不變條件](/posts/ddd-aggregate-design/)
5. [Domain Event 與 Transactional Outbox](/posts/ddd-domain-event-outbox/)
6. [Repository 與 EF Core：不讓 ORM 綁住領域模型](/posts/ddd-repository-ef-core/)
7. [從既有單體切出 Bounded Context](/posts/ddd-monolith-to-contexts/)
8. [跨 Context 的長流程：狀態、逾時與人工介入](/posts/ddd-saga-long-process/)
9. [獨立的讀取模型：跨 Context 的列表怎麼查](/posts/ddd-read-model/)

前六篇從零開始把模型寫出來，後三篇處理真實系統會碰到的事：既有的程式怎麼切、流程卡在中間怎麼辦、畫面要一次看到好幾個 Context 的資料怎麼查
