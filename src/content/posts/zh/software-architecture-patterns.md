---
title: 應用程式架構：依賴反轉、Clean、Hexagonal 與 Vertical Slice
description: "程式碼為什麼越改越難改，專案該分幾層、介面該放哪裡？從 SOLID 的依賴反轉出發，看設計模式在分層中的位置、Clean 與 Hexagonal 的依賴規則，以及簡單分層、Vertical Slice、Clean 三種結構怎麼選，附 .NET Lab"
pubDate: 2026-11-06
tags: [architecture, solid]
series: architect-handbook
draft: true
seriesOrder: 22
---

需求一直在變，而每次修改都牽一髮動全身：改了訂單折扣，發票壞了，換了金流商，要改十幾個檔案，這是 Henry 接手過最多 .NET 專案的共同症狀，這篇談一個應用程式內部怎麼組織：依賴該往哪個方向指、設計模式放在哪一層、專案要分幾個，以及什麼時候不該分，服務之間的呼叫失敗怎麼辦，留給[下一篇](/posts/service-resilience/)，單體要不要拆成微服務，在[再下一篇](/posts/monolith-strangler/)

## Why：SOLID 都在控制變化的影響範圍

SOLID 不是為了物件導向的優雅，而是為了讓一個改動只影響該影響的地方，每一條都對應一種 Code Review 看得到的味道，重構的程式碼範例在 Code Smells 系列：

| 原則 | 一句話 | 違反時的味道 | 重構方向 |
| --- | --- | --- | --- |
| S：單一職責 | 只有一個變化的理由 | [Divergent Change](/posts/divergent-change/) | 依變化原因拆分類別 |
| O：開放封閉 | 加功能不用改舊程式 | [Switch Statements](/posts/switch-statements/) | 多型、[Strategy](/posts/strategy/) |
| L：里氏替換 | 子類別能完全替代父類別 | [Refused Bequest](/posts/refused-bequest/) | 改用組合、拆介面 |
| I：介面隔離 | 不依賴用不到的方法 | 肥大介面、空實作 | 依使用情境拆小介面 |
| D：依賴反轉 | 高層與低層都依賴抽象 | 業務邏輯裡 `new SqlConnection()` | 由核心定義介面 |

前四條管的是類別，日常重構時遇到再處理就好，**D 決定整個方案的專案怎麼切**，所以這裡只展開它：

```cs
// ❌ Smell：業務邏輯直接依賴具體的基礎設施
public class PlaceOrderHandler
{
    public void Handle(Order order)
    {
        using var conn = new SqlConnection("Server=...");   // 綁死 SQL Server
        new SmtpClient("smtp.example.com").Send(/* ... */);  // 綁死 SMTP
    }
}

// ✅ Refactor：介面由「核心」定義，實作放在「外層」
public interface IOrderRepository { Task AddAsync(Order order, CancellationToken ct); }  // 定義在 Domain
public interface INotifier { Task NotifyAsync(string message, CancellationToken ct); }    // 定義在 Application

public sealed class PlaceOrderHandler(IOrderRepository orders, INotifier notifier)
{
    public async Task HandleAsync(Order order, CancellationToken ct)
    {
        await orders.AddAsync(order, ct);
        await notifier.NotifyAsync($"Order {order.Id} placed", ct);
    }
}
```

> DIP 的關鍵不是「用介面」，而是「介面歸誰所有」，如果 `IOrderRepository` 放在 Infrastructure 專案裡，核心依然依賴基礎設施，只是多繞了一層，介面必須定義在使用它的那一層（核心），這就是下一節 Clean Architecture 的依賴規則

## Where：設計模式在架構中的位置

模式本身的定義與 UML 見 Design Patterns 系列的 [用 5W1H 來探索 Design Patterns](/posts/design-patterns-5w1h/)，這裡只回答一個問題：在分層架構裡，哪些模式會在哪裡出現

| 架構位置 | 常見模式 | 用途 | .NET 實務例子 |
| --- | --- | --- | --- |
| Domain 領域層 | Strategy、Specification、Factory | 可替換的業務規則、複雜的建立邏輯 | 折扣策略、`Order.Create(...)` 工廠方法 |
| Domain 領域層 | Observer（Domain Event） | 狀態改變時通知其他元件，而不直接耦合 | `OrderPlaced` 事件 |
| Application 應用層 | Command、Mediator | 把一個使用案例封裝成物件，統一派送 | Command Handler、派送器 |
| Application 應用層 | Decorator（Pipeline Behavior） | 在使用案例外面包上交易、驗證、日誌 | 交易 Decorator、驗證 Behavior |
| Infrastructure 基礎設施層 | Adapter、Repository、Gateway | 把外部系統轉換成核心定義的介面 | EF Core Repository、金流 SDK Adapter |
| Infrastructure 基礎設施層 | Proxy、Decorator | 快取、重試、熔斷包在原本的實作外面 | `CachedProductRepository`、`HttpClient` Resilience Handler |
| 系統整合 | Anti-Corruption Layer（Facade 加 Adapter） | 隔離舊系統或第三方模型，避免污染核心 | ERP 整合轉換層 |
| 組裝根 | Abstract Factory、Builder | 依環境組裝實作 | `Program.cs` 的 DI 註冊、`ResiliencePipelineBuilder` |

> 套件授權提醒：.NET 社群常用的 MediatR 自 2025 年起的新版本改採商業授權模式（另有條件式的免費社群授權），導入任何 Mediator 套件前先確認授權條款，對多數專案而言，直接注入 Handler 類別或自己寫一個極薄的派送器就足夠了，Mediator 是選配，不是 Clean Architecture 的必要條件

## How：Clean Architecture 與 Hexagonal Architecture

傳統三層式架構（UI、Business、Data Access）的業務層依賴資料存取層，導致資料庫結構「往上滲透」：Entity 長得跟資料表一模一樣、業務邏輯無法脫離資料庫單元測試、換 ORM 等於重寫，Clean 與 Hexagonal 都在做同一件事：**把依賴方向反過來，讓業務核心成為最穩定、最不依賴任何東西的部分**

**依賴規則：原始碼的依賴只能由外往內指**，內層不知道外層的任何名稱，包含類別、函式、資料格式，Presentation 與 Infrastructure 都指向 Application，Application 指向 Domain，Presentation 只在組裝根（Composition Root）註冊 DI 去認識 Infrastructure

| 層 | 放什麼 | 不能依賴 |
| --- | --- | --- |
| Domain | Entity、Value Object、Aggregate、Domain Event、領域服務、Repository 介面 | 任何框架、資料庫、HTTP，理想上只依賴 BCL |
| Application | 使用案例（Handler）、DTO、交易邊界、對外 Port 介面（如 `IEventPublisher`） | Infrastructure、Presentation |
| Infrastructure | EF Core DbContext、Repository 實作、Message Broker、外部 API Client | Presentation |
| Presentation | Controller 或 Minimal API、Request 驗證、認證授權、Composition Root | 直接存取 DbContext（應透過 Application） |

Hexagonal（Alistair Cockburn 提出）用「內外」取代「上下」：應用核心在六角形中間，所有與外界的互動都透過 **Port（介面）**，由 **Adapter（實作）** 接上具體技術

<figure class="diagram" tabindex="0"><img src="/diagrams/software-architecture-patterns/hexagonal.svg" alt="六角形架構：左側的 REST Controller、排程 Job 與單元測試呼叫 Inbound Port，核心內有領域模型，右側的 PostgreSQL、金流 API 與 Kafka Adapter 實作 Outbound Port" width="600" height="316" loading="lazy" decoding="async"><figcaption>Driving Adapter 呼叫 Inbound Port，Driven Adapter 實作 Outbound Port，依賴全部指向核心</figcaption></figure>

- **Driving Adapter（主動端）**：驅動應用的一方，例如 HTTP Controller、訊息消費者、測試程式，呼叫 Inbound Port
- **Driven Adapter（被動端）**：被應用驅動的一方，例如資料庫、金流、Email，實作 Outbound Port
- 測試時把 Driven Adapter 換成 In-Memory 實作，就能在毫秒內測完整個使用案例

Clean 把核心再分成 Entities 與 Use Cases 兩圈，Onion 則是更早提出的同心圓版本，三者在實務上幾乎可以互換使用，團隊真正需要對齊的不是名詞，而是兩條紀律：**介面由核心定義**、**基礎設施只在組裝根被組裝**，一個 .NET 方案的結構長這樣：

```txt
Ordering/
├── src/
│   ├── Ordering.Domain/            # 不引用任何專案、不引用 EF Core
│   │   ├── Orders/Order.cs
│   │   ├── Orders/OrderPlaced.cs
│   │   └── Orders/IOrderRepository.cs
│   ├── Ordering.Application/       # 引用 Domain
│   │   ├── Abstractions/IEventPublisher.cs
│   │   └── Orders/PlaceOrder/PlaceOrderHandler.cs
│   ├── Ordering.Infrastructure/    # 引用 Application、Domain
│   │   ├── Persistence/OrderRepository.cs
│   │   └── Messaging/KafkaEventPublisher.cs
│   └── Ordering.Api/               # 引用 Application、Infrastructure（僅為了 DI 註冊）
│       └── Program.cs
└── tests/
    ├── Ordering.Domain.Tests/
    ├── Ordering.Application.Tests/
    └── Ordering.ArchitectureTests/ # 用架構測試守住依賴規則
```

> 用測試守住架構：依賴規則只靠 Code Review 很容易被一次「先這樣寫比較快」打破，可以用 NetArchTest 或 ArchUnitNET 寫架構測試，例如「Domain 不得引用 Microsoft.EntityFrameworkCore」，放進 CI 讓違規直接失敗

三個常見誤用：

1. 每個類別都配一個只有一個實作的介面，徒增跳轉成本，只有「跨越邊界」的依賴（資料庫、外部服務、時間、亂數）才需要 Port
2. Domain Entity 直接加上 EF Core 的 Attribute 或導覽屬性限制，讓 ORM 反向綁住領域模型，應改用 Fluent API 在 Infrastructure 設定對應
3. 把所有邏輯塞進 Application Handler，Domain 只剩 getter 與 setter，這是「貧血模型」，架構分層了，業務邏輯卻沒有被保護

## When：簡單分層、Vertical Slice 還是 Clean

四個專案、每個功能要開七八個檔案，對一個後台管理系統來說太重了，同一個需求可以有三種組織方式，差別在**程式碼照什麼分組**：Clean 照技術角色分層，加一個欄位要從 API 一路改到資料庫，[Vertical Slice](https://www.jimmybogard.com/vertical-slice-architecture/) 照功能切，一個功能從路由到資料庫放在一起，改需求時只動一個資料夾：

```txt
Backoffice/                      # 只有一個專案
├── Features/
│   ├── Coupons/
│   │   ├── CreateCoupon.cs      # 請求、驗證、邏輯、資料存取都在這裡
│   │   ├── DisableCoupon.cs
│   │   └── ListCoupons.cs
│   └── Members/
│       └── SearchMembers.cs
├── AppDbContext.cs
└── Program.cs
```

```cs
// Features/Coupons/DisableCoupon.cs：路由、請求、邏輯、資料存取都在這裡
public static class DisableCoupon
{
    public sealed record Request(string Reason);

    public static void Map(IEndpointRouteBuilder app) =>
        app.MapPost("/coupons/{code}/disable", HandleAsync);

    private static async Task<IResult> HandleAsync(
        string code, Request request, AppDbContext db, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Reason))
            return Results.Problem("請填寫停用原因", statusCode: 400);

        var coupon = await db.Coupons.SingleOrDefaultAsync(c => c.Code == code, ct);
        if (coupon is null)
            return Results.NotFound();

        coupon.IsActive = false;
        coupon.DisabledReason = request.Reason;
        await db.SaveChangesAsync(ct);
        return Results.NoContent();
    }
}
```

沒有 Repository、沒有 Handler 介面，因為這個功能只有一條規則，也不會換資料庫，切片之間允許一點重複，真的有三個切片都用到同一條規則時，再抽出來放進領域物件

| 比較 | 簡單分層 | Vertical Slice | Clean |
| --- | --- | --- | --- |
| 專案數 | 1 | 1，用資料夾分功能 | 4 加架構測試 |
| 適合的規則 | 幾乎沒有，讀出來存回去 | 每個功能各自有一點 | 好幾個功能共用同一組規則 |
| 加一個功能 | 改 Controller、Service、Entity | 加一個檔案 | 加四到八個檔案 |
| 測試主要寫在 | API 整合測試 | 每個切片的整合測試 | 領域單元測試，毫秒級 |
| 主要風險 | Service 越長越大 | 規則散在各切片，抄來抄去 | 規則很少時全是樣板 |
| 何時換過去 | Service 超過五六百行，功能互相牽連 | 同一條規則改一次要動三個切片 | 模組多到要各自部署 |

**新專案先用 Vertical Slice，規則多的那一塊再用 Clean**，兩者可以在同一個系統並存，例如訂單模組分四個專案，優惠券後台只有一個資料夾，簡單分層留給表單收集這種確定不會長大的東西，表裡的行數和檔案數是經驗上的起點，不是門檻，真正的訊號是「改一個需求要動幾個地方」

## What：領域層裡面怎麼寫

Clean 只規定了領域層不能依賴誰，裡面的模型怎麼設計是 DDD 的範圍，另有一個九篇的系列，從這三個入口開始：

- **邊界怎麼切**：同一個「訂單」在銷售、倉儲、帳務是三種東西，見 [DDD 戰略與戰術設計](/posts/ddd-strategic-tactical/)與 [Bounded Context](/posts/ddd-bounded-context/)
- **規則怎麼放**：[Aggregate 設計](/posts/ddd-aggregate-design/)和 [Repository 與 EF Core](/posts/ddd-repository-ef-core/)
- **事件怎麼送才不會漏**：存完資料庫再發訊息，兩步之間當機就會漏，見 [Domain Event 與 Outbox](/posts/ddd-domain-event-outbox/)

| 什麼時候不要用 DDD | 建議 |
| --- | --- |
| 以 CRUD 為主、業務規則很少 | Vertical Slice 或簡單分層 |
| 領域專家無法參與、需求全靠猜 | 先投資在溝通，戰術模式幫不上忙 |
| 原型驗證、生命週期很短 | 速度優先，邊界清楚即可 |
| 不是核心競爭力（Generic Subdomain） | 採用現成方案 |

> 最划算的組合是：全系統都做戰略設計，只在 Core Subdomain 使用完整的戰術模式與 Clean 分層

## Lab：Clean 與 Hexagonal 的 .NET 方案骨架

環境需求：.NET 8 以上 SDK

```bash
mkdir Ordering && cd Ordering
dotnet new sln -n Ordering
dotnet new classlib -n Ordering.Domain -o src/Ordering.Domain
dotnet new classlib -n Ordering.Application -o src/Ordering.Application
dotnet new classlib -n Ordering.Infrastructure -o src/Ordering.Infrastructure
dotnet new web -n Ordering.Api -o src/Ordering.Api
dotnet sln add src/*/*.csproj

# 依賴方向：Application → Domain、Infrastructure → Application、Api → Application + Infrastructure
dotnet add src/Ordering.Application reference src/Ordering.Domain
dotnet add src/Ordering.Infrastructure reference src/Ordering.Application
dotnet add src/Ordering.Api reference src/Ordering.Application src/Ordering.Infrastructure

dotnet add src/Ordering.Infrastructure package Microsoft.Extensions.DependencyInjection.Abstractions
dotnet add src/Ordering.Infrastructure package Microsoft.Extensions.Logging.Abstractions
rm src/*/Class1.cs
```

Domain 層（`src/Ordering.Domain/Orders.cs`）：

```cs
namespace Ordering.Domain;

public sealed record Money(decimal Amount, string Currency)
{
    public static Money Zero(string currency) => new(0m, currency);

    public Money Add(Money other)
    {
        if (other.Currency != Currency)
            throw new InvalidOperationException("Currency mismatch.");
        return this with { Amount = Amount + other.Amount };
    }
}

public interface IDomainEvent
{
    DateTime OccurredAt { get; }
}

public sealed record OrderPlaced(Guid OrderId, Money Total, DateTime OccurredAt) : IDomainEvent;

public abstract class AggregateRoot
{
    private readonly List<IDomainEvent> _events = new();
    public IReadOnlyCollection<IDomainEvent> DomainEvents => _events;
    protected void Raise(IDomainEvent domainEvent) => _events.Add(domainEvent);
    public void ClearDomainEvents() => _events.Clear();
}

public enum OrderStatus { Draft, Placed }

public sealed record OrderLine(string Sku, int Quantity, Money UnitPrice)
{
    public Money Subtotal => UnitPrice with { Amount = UnitPrice.Amount * Quantity };
}

public sealed class Order : AggregateRoot
{
    private const int MaxLines = 20;
    private readonly List<OrderLine> _lines = new();

    public Guid Id { get; } = Guid.NewGuid();
    public OrderStatus Status { get; private set; } = OrderStatus.Draft;
    public IReadOnlyList<OrderLine> Lines => _lines;
    public Money Total => _lines.Aggregate(Money.Zero("TWD"), (sum, line) => sum.Add(line.Subtotal));

    public void AddLine(string sku, int quantity, Money unitPrice)
    {
        if (Status != OrderStatus.Draft)
            throw new InvalidOperationException("Only draft orders can be changed.");
        if (quantity <= 0)
            throw new ArgumentOutOfRangeException(nameof(quantity));
        if (_lines.Count >= MaxLines)
            throw new InvalidOperationException($"An order can have at most {MaxLines} lines.");

        _lines.Add(new OrderLine(sku, quantity, unitPrice));
    }

    public void Place()
    {
        if (Status != OrderStatus.Draft)
            throw new InvalidOperationException("Order has already been placed.");
        if (_lines.Count == 0)
            throw new InvalidOperationException("Cannot place an empty order.");

        Status = OrderStatus.Placed;
        Raise(new OrderPlaced(Id, Total, DateTime.UtcNow));
    }
}

// Outbound Port：介面屬於 Domain，實作屬於 Infrastructure
public interface IOrderRepository
{
    Task<Order?> GetAsync(Guid id, CancellationToken ct);
    Task AddAsync(Order order, CancellationToken ct);
}
```

Application 層（`src/Ordering.Application/PlaceOrder.cs`）：

```cs
using Ordering.Domain;

namespace Ordering.Application;

public sealed record PlaceOrderLine(string Sku, int Quantity, decimal UnitPrice);
public sealed record PlaceOrderCommand(IReadOnlyList<PlaceOrderLine> Lines);

// Outbound Port：由 Application 定義「我需要發布事件」，不在乎是 Kafka 還是 Console
public interface IEventPublisher
{
    Task PublishAsync(IEnumerable<IDomainEvent> events, CancellationToken ct);
}

// Inbound Port 的實作：協調流程，不包含業務規則
public sealed class PlaceOrderHandler(IOrderRepository orders, IEventPublisher publisher)
{
    public async Task<Guid> HandleAsync(PlaceOrderCommand command, CancellationToken ct)
    {
        var order = new Order();
        foreach (var line in command.Lines)
            order.AddLine(line.Sku, line.Quantity, new Money(line.UnitPrice, "TWD"));

        order.Place();

        await orders.AddAsync(order, ct);
        await publisher.PublishAsync(order.DomainEvents, ct);   // 正式環境請改用 Outbox
        order.ClearDomainEvents();

        return order.Id;
    }
}
```

Infrastructure 層（`src/Ordering.Infrastructure/Adapters.cs`）：

```cs
using System.Collections.Concurrent;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Ordering.Application;
using Ordering.Domain;

namespace Ordering.Infrastructure;

public sealed class InMemoryOrderRepository : IOrderRepository
{
    private readonly ConcurrentDictionary<Guid, Order> _store = new();

    public Task<Order?> GetAsync(Guid id, CancellationToken ct) =>
        Task.FromResult(_store.TryGetValue(id, out var order) ? order : null);

    public Task AddAsync(Order order, CancellationToken ct)
    {
        _store[order.Id] = order;
        return Task.CompletedTask;
    }
}

public sealed class LoggingEventPublisher(ILogger<LoggingEventPublisher> logger) : IEventPublisher
{
    public Task PublishAsync(IEnumerable<IDomainEvent> events, CancellationToken ct)
    {
        foreach (var e in events)
            logger.LogInformation("Domain event published: {Event}", e);
        return Task.CompletedTask;
    }
}

public static class DependencyInjection
{
    public static IServiceCollection AddInfrastructure(this IServiceCollection services) =>
        services
            .AddSingleton<IOrderRepository, InMemoryOrderRepository>()
            .AddSingleton<IEventPublisher, LoggingEventPublisher>();
}
```

Presentation 層與組裝根（`src/Ordering.Api/Program.cs`）：

```cs
using Ordering.Application;
using Ordering.Infrastructure;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddInfrastructure();          // 唯一知道具體實作的地方
builder.Services.AddScoped<PlaceOrderHandler>();

var app = builder.Build();

app.MapPost("/orders", async (PlaceOrderCommand command, PlaceOrderHandler handler, CancellationToken ct) =>
{
    try
    {
        var id = await handler.HandleAsync(command, ct);
        return Results.Created($"/orders/{id}", new { id });
    }
    catch (Exception ex) when (ex is InvalidOperationException or ArgumentOutOfRangeException)
    {
        return Results.BadRequest(new { error = ex.Message });   // 領域規則違反 → 400
    }
});

app.Run();
```

```bash
dotnet run --project src/Ordering.Api --urls http://localhost:5080

# 另一個終端機：正常下單
curl -i -X POST http://localhost:5080/orders \
  -H 'Content-Type: application/json' \
  -d '{"lines":[{"sku":"A001","quantity":2,"unitPrice":150}]}'

# 觸發不變條件：空訂單
curl -i -X POST http://localhost:5080/orders \
  -H 'Content-Type: application/json' \
  -d '{"lines":[]}'
```

預期第一個請求回 `201 Created` 並帶回訂單 ID，API 的終端機會印出 `Domain event published: OrderPlaced { ... }`，第二個請求回 `400 Bad Request` 與 `Cannot place an empty order.`，觀察重點是 `Ordering.Domain` 沒有任何 NuGet 套件與專案參照，把 `InMemoryOrderRepository` 換成 EF Core 實作時，Domain 與 Application 一行都不用改

## 自我檢查

**知識**

- `IOrderRepository` 介面放在 Infrastructure 專案與放在 Domain 專案，對依賴方向有什麼不同？為什麼前者違反依賴反轉原則？
- Vertical Slice 允許切片之間重複程式碼，什麼情況下這個重複會變成問題？
- 哪些依賴值得抽成 Port，哪些只是多一次跳轉？

**技能**

- 在 Lab 的方案中加入 `Ordering.ArchitectureTests` 專案，寫一條架構測試：「Ordering.Domain 不得引用任何以 Microsoft. 開頭的 Assembly」，並讓它在 CI 中執行
- 把 `InMemoryOrderRepository` 換成 EF Core 加 PostgreSQL 實作，並以 Transactional Outbox 確保 `OrderPlaced` 事件不會遺失，證明 Domain 與 Application 專案沒有任何修改

**情境**

- 接手一個四層架構的後台系統，三十個功能都是單純的增刪改查，加一個欄位要改七個檔案，你會怎麼調整？要一次改完還是新功能先用新結構？怎麼說服團隊？

## 重點整理

- **依賴反轉**：SOLID 裡決定專案結構的是 D，重點不是用介面，而是介面由使用它的核心擁有
- **Clean 與 Hexagonal**：紀律只有兩條：介面由核心定義、基礎設施只在組裝根組裝，用架構測試守住它
- **選結構看規則多寡**：規則少用 Vertical Slice，規則多而且共用才分四個專案，同一個系統可以並存
- **設計模式**：從 Code Smell 出發重構，不是先選模式再找地方套

參考：[The Clean Architecture](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html)、[Hexagonal Architecture](https://alistair.cockburn.us/hexagonal-architecture/)、[Vertical Slice Architecture](https://www.jimmybogard.com/vertical-slice-architecture/)

應用程式內部整理好了，接著是它往外呼叫別人的時候，對方變慢、沒回應、回應到一半斷線，都不能把自己一起拖垮，下一篇 [微服務韌性](/posts/service-resilience/)來處理
