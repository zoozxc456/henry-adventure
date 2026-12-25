---
title: 軟體架構與設計模式：SOLID、Clean Architecture、微服務韌性與 Service Mesh
description: "程式碼為什麼越寫越難改：從 SOLID 與 Code Smell、設計模式在分層架構中的位置、Clean 與 Hexagonal Architecture，到 Modular Monolith、API Gateway、Polly 與 Resilience Handler 的 Timeout、Retry、Circuit Breaker，以及 Istio 流量切分與 mTLS，範例全用 C# 與 .NET，附三組 Lab"
pubDate: 2026-11-06
tags: [architecture, solid, resilience, service-mesh]
series: architect-handbook
draft: true
seriesOrder: 15
---

需求一直在變，而每次修改都牽一髮動全身：改了訂單折扣，發票壞了，換了金流商，要改十幾個檔案，這是 Henry 接手過最多 .NET 專案的共同症狀，這篇從小到大拆三個尺度的設計決策：類別層級的 SOLID 與設計模式、應用程式層級的 Clean 與 Hexagonal Architecture（DDD 另有專文，這裡只留摘要與連結）、系統層級的微服務、API Gateway、熔斷器與 Service Mesh，重點不是背定義，而是每個原則在解決什麼問題、要付出什麼代價、什麼時候不該用

## Why：SOLID，每一條都從 Code Smell 開始

SOLID 不是為了物件導向的優雅，而是為了**控制變化的影響範圍**，每一條都對應一種你在 Code Review 會看到的味道（味道清單見 Code Smells 系列的 [用 5W1H 來探索 Code Smells](/posts/code-smells-5w1h/)）：

| 原則 | 一句話 | 違反時的典型味道 | 重構方向 |
| --- | --- | --- | --- |
| S：Single Responsibility | 一個模組只對一個「角色」負責 | Large Class、Divergent Change | 依變化原因拆分類別 |
| O：Open / Closed | 對擴充開放、對修改封閉 | 不斷長大的 `switch` 與 `if-else` | 多型、Strategy |
| L：Liskov Substitution | 子類別必須能完全替代父類別 | 子類別丟出 `NotSupportedException` | 重新設計繼承階層、改用組合 |
| I：Interface Segregation | 不強迫使用者依賴用不到的方法 | 肥大介面、空實作 | 依使用情境拆小介面 |
| D：Dependency Inversion | 高層與低層模組都依賴抽象 | 業務邏輯裡 `new SqlConnection()` | 在核心定義介面，由外層實作 |

**S：單一職責**，職責不是「只做一件事」，而是「只有一個變化的理由」，財務部改稅率、行銷部改 PDF 樣式，不該修改同一個檔案：

```cs
// ❌ Smell：同一個類別被三種角色牽動（業務規則、報表格式、資料存取）
public class InvoiceService
{
    public decimal CalculateTax(Invoice invoice) { /* 財務規則 */ return 0m; }
    public string RenderPdf(Invoice invoice) { /* 報表版型 */ return ""; }
    public void Save(Invoice invoice) { /* SQL */ }
}

// ✅ Refactor：依「變化的原因」拆開
public class TaxCalculator    { public decimal Calculate(Invoice invoice) => 0m; }
public class InvoicePdfRenderer { public string Render(Invoice invoice) => ""; }
public interface IInvoiceRepository { Task SaveAsync(Invoice invoice, CancellationToken ct); }
```

**O：開放封閉**，新增等級等於新增類別，不必修改既有程式碼：

```cs
// ❌ Smell：每多一種會員等級就要改這個方法
public decimal GetDiscount(string tier, decimal amount) => tier switch
{
    "gold"   => amount * 0.9m,
    "silver" => amount * 0.95m,
    _        => amount
};

// ✅ Refactor：Strategy，DI 一次注入所有策略
public interface IDiscountPolicy
{
    bool CanApply(string tier);
    decimal Apply(decimal amount);
}

public sealed class GoldDiscount : IDiscountPolicy
{
    public bool CanApply(string tier) => tier == "gold";
    public decimal Apply(decimal amount) => amount * 0.9m;
}

public sealed class DiscountService(IEnumerable<IDiscountPolicy> policies)
{
    public decimal Apply(string tier, decimal amount) =>
        policies.FirstOrDefault(p => p.CanApply(tier))?.Apply(amount) ?? amount;
}
```

**L：里氏替換**，唯讀儲存體繼承了可寫入的介面，呼叫端一用就爆，解法是把能力拆開，讓型別系統說實話：

```cs
// ❌ Smell
public class ReadOnlyFileStorage : IFileStorage
{
    public Stream Read(string path) => File.OpenRead(path);
    public void Write(string path, Stream data) => throw new NotSupportedException();
}

// ✅ Refactor
public interface IFileReader { Stream Read(string path); }
public interface IFileWriter { void Write(string path, Stream data); }
```

**I：介面隔離**，報表只需要查詢，卻被迫依賴整個 Repository，把寫入（Aggregate 存取）與查詢（讀取模型）分開，也是 CQRS 的起點：

```cs
public interface IOrderRepository { Task<Order?> GetAsync(Guid id, CancellationToken ct); Task AddAsync(Order order, CancellationToken ct); }
public interface IOrderQueries   { Task<IReadOnlyList<OrderSummary>> SearchAsync(OrderQuery query, CancellationToken ct); }
```

**D：依賴反轉**：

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

| 比較 | Hexagonal | Onion | Clean |
| --- | --- | --- | --- |
| 核心概念 | Port 與 Adapter，強調內外對稱 | 同心圓分層，Domain Model 在最中心 | 同心圓加明確的依賴規則與 Use Case 層 |
| 層數 | 只分「核心」與「外部」 | Domain Model、Domain Services、Application Services、外層 | Entities、Use Cases、Interface Adapters、Frameworks |
| 共同點 | 依賴指向核心，核心不認識基礎設施 | 同左 | 同左 |

三者在實務上幾乎可以互換使用，團隊真正需要對齊的不是名詞，而是兩條紀律：**介面由核心定義**、**基礎設施只在組裝根被組裝**，一個 .NET 方案的結構長這樣：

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

## What：DDD 摘要，戰略比戰術更值錢

另有一個六篇的 DDD 系列，這裡只留判斷用的骨架，細節請直接看原文：

- **戰略設計**：統一語言（Ubiquitous Language）、Bounded Context、Subdomain（Core、Supporting、Generic）、Context Map，同一個詞在銷售、倉儲、財務可以是三種東西，硬塞進一個 `Order` 類別就會長出幾十個欄位與無數 `if`，見 [DDD 戰略與戰術設計](/posts/ddd-strategic-tactical/) 與 [Bounded Context 與 Context Map](/posts/ddd-bounded-context/)
- **戰術設計**：Entity 與 Value Object 見 [Entity 與 Value Object](/posts/ddd-entity-value-object/)，Aggregate 的四條守則（保護不變條件、盡量小、之間只用 ID 參照、一個交易只改一個 Aggregate）見 [Aggregate 設計](/posts/ddd-aggregate-design/)，Repository 與 EF Core 見 [Repository 與 EF Core](/posts/ddd-repository-ef-core/)，Domain Event 與 Outbox 見 [Domain Event 與 Outbox](/posts/ddd-domain-event-outbox/)
- **雙寫問題**：Handler 先存資料庫、再發 Kafka 訊息，兩步之間只要程式崩潰，就會出現「訂單存了但事件沒送出」，正解是 Transactional Outbox，Kafka 側的處理見 [Kafka 事件驅動架構](/posts/kafka-event-driven/)

| 什麼時候不要用 DDD | 建議 |
| --- | --- |
| 以 CRUD 為主、業務規則很少（後台管理、表單收集） | Transaction Script 或簡單分層就夠了 |
| 領域專家無法參與、需求全靠工程師猜 | 戰術模式幫不上忙，先投資在溝通 |
| 原型驗證、生命週期很短的專案 | 速度優先，邊界清楚即可 |
| 系統的核心競爭力不在這裡（Generic Subdomain） | 優先採用現成方案 |

> 實務上最划算的組合是：全系統都做戰略設計（切對 Bounded Context），只在 Core Subdomain 使用完整的戰術模式

## When：從單體到微服務，Modular Monolith、Gateway 與 BFF

| 比較 | 單體 | 模組化單體 | 微服務 |
| --- | --- | --- | --- |
| 部署單位 | 一個 | 一個 | 每個服務各自部署 |
| 模組邊界 | 常常不存在 | 依 Bounded Context 切模組，靠架構測試守住 | 由網路強制隔離 |
| 資料 | 共用一個資料庫 | 同一個資料庫，但每個模組有自己的 Schema | 每個服務擁有自己的資料 |
| 跨模組呼叫 | 函式呼叫 | 透過模組的公開介面或 In-process 事件 | 網路呼叫（HTTP、gRPC、訊息） |
| 一致性 | 資料庫交易 | 資料庫交易 | 最終一致（Saga、Outbox） |
| 維運成本 | 低 | 低 | 高：服務發現、分散式追蹤、版本相容 |
| 適合 | 小團隊、早期產品 | 多數成長中的產品 | 多團隊需要獨立部署、元件有不同擴展需求 |

> 「分散式單體」是最糟的結果：服務拆開了，但彼此同步呼叫成串、共用資料庫、必須一起部署，擁有微服務的所有維運成本，卻沒有任何獨立性，判斷標準很簡單：如果你不能單獨部署某個服務而不通知其他團隊，它就不是微服務

**API Gateway** 是南北向流量（外部進來）的單一入口，職責有：

| 職責 | 說明 |
| --- | --- |
| 路由與版本管理 | `/api/v1/orders` 導向 Order Service，支援金絲雀發布與 Header 路由 |
| 認證與授權 | 在入口驗證 JWT 或 OAuth2 Token 並做粗粒度檢查，擋掉無效請求，後端服務仍要自行驗證 Token 並做資源層級的授權，不能只信任 Gateway 轉進來的標頭（見 [系統與網路安全](/posts/security-oauth-vault/)） |
| 限流與配額 | 依 API Key、使用者或 IP 限制請求速率 |
| TLS 終結與協定轉換 | 對外 HTTPS 與 HTTP/2，對內可轉 gRPC |
| 可觀測性 | 統一的存取日誌、指標與 Trace 起點 |

常見選擇有 YARP（.NET 原生反向代理函式庫）、Kong、Envoy Gateway、Traefik，以及雲端代管的 AWS API Gateway 與 Azure API Management，**BFF（Backend for Frontend）** 則是「每種客戶端一個」的專屬後端，負責聚合多個服務的資料、裁剪成該前端需要的形狀，Gateway 處理橫切關注點，BFF 處理客戶端專屬的資料形狀，不要把業務邏輯放進 Gateway，否則它會變成新的單體

## How：韌性設計，Timeout、Retry、Circuit Breaker、Bulkhead

單體裡函式呼叫幾乎不會失敗，微服務的每一次呼叫都可能遇到網路抖動、下游過載或部署中的重啟，最危險的是**連鎖失效**：下游變慢、上游執行緒全部卡在等待、上游也掛掉、再往上蔓延，最後整個系統停擺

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

需要客製化時，自行組裝 Pipeline：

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

> 策略順序有意義：Pipeline 由外往內執行，最外層的 Timeout 限制「整件事」的總時間，最內層的 Timeout 限制「每一次嘗試」，Retry 包在 Circuit Breaker 外面，熔斷時重試會立刻收到 `BrokenCircuitException`，而不會真的打到下游

> 不要層層重試：如果 Gateway、Service Mesh、應用程式各自重試 3 次，每層最多打 4 次（1 次原始加 3 次重試），一個失敗的請求最多會在下游被放大成 4 × 4 × 4 = 64 次，整條呼叫鏈只選一層負責重試（通常是最靠近呼叫端的應用層，或 Mesh 其中之一），其餘層只做 Timeout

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

## Lab：Clean Architecture 骨架、Polly 熔斷器與 Istio 流量切分

環境需求：.NET 8 以上 SDK、Docker、kind、kubectl、istioctl

**Lab 1：建立 Clean 與 Hexagonal 架構的 .NET 方案**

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

**Lab 2：用 Polly 觀察熔斷器狀態變化**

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

預期輸出類似（時間點可能有一行左右的差異）：

```txt
#1 failed: 503 from inventory
#2 failed: 503 from inventory
#3 failed: 503 from inventory
⚡ Circuit OPEN
#4 failed: 503 from inventory
#5 rejected immediately (circuit is open)
#6 rejected immediately (circuit is open)
...
🔎 Circuit HALF-OPEN
✅ Circuit CLOSED
#10 success
#11 success
#12 success
```

`rejected immediately` 的那幾次完全沒有執行到下游程式碼，這就是熔斷器保護下游、也保護呼叫端執行緒的方式

**Lab 3：kind 加 Istio，金絲雀流量切分**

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

- `IOrderRepository` 介面放在 Infrastructure 專案與放在 Domain 專案，對依賴方向有什麼不同？為什麼前者違反依賴反轉原則？
- 為什麼 DDD 建議「一個交易只修改一個 Aggregate」？如果「下單」同時要扣庫存，應該如何在不違反這條規則的情況下達成一致性？
- Service Mesh 的 Outlier Detection 與應用層的 Circuit Breaker 分別以什麼為單位運作？請各舉一個只有它能處理的故障情境

**技能**

- 在 Lab 1 的方案中加入 `Ordering.ArchitectureTests` 專案，寫一條架構測試：「Ordering.Domain 不得引用任何以 Microsoft. 開頭的 Assembly」，並讓它在 CI 中執行
- 把 `InMemoryOrderRepository` 換成 EF Core 加 PostgreSQL 實作，並以 Transactional Outbox 確保 `OrderPlaced` 事件不會遺失，證明 Domain 與 Application 專案沒有任何修改

**情境**

- 團隊有一個五年的 .NET 單體，部署一次要兩小時，主管希望「半年內全面改成微服務」，提出你的演進路線：如何找出 Bounded Context、先做哪些模組化、用什麼標準決定第一個被拆出去的服務，以及在拆分過程中如何用 API Gateway（Strangler Fig 模式）讓新舊系統並存

## 重點整理

- **設計原則**：用 SOLID 控制變化的影響範圍，依賴反轉最重要，而且介面要由核心擁有，設計模式從 Code Smell 出發重構，而不是先選模式再找地方套
- **架構風格**：Clean 與 Hexagonal 的紀律只有兩條：介面由核心定義、基礎設施只在組裝根組裝，用架構測試守住它，全系統做戰略設計、只在核心子領域投入完整的 DDD 戰術模式，CRUD 系統不要硬套 DDD
- **分散式系統**：先 Modular Monolith、後微服務，拆分依據是 Bounded Context 與團隊邊界，每個跨網路呼叫都要有 Timeout、帶 Jitter 的 Retry、Circuit Breaker，整條呼叫鏈只讓一層負責重試，API Gateway 管南北向、Service Mesh 管東西向，導入 Mesh 前先確認服務規模與維運能力撐得起

參考：[The Clean Architecture](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html)、[Hexagonal Architecture](https://alistair.cockburn.us/hexagonal-architecture/)、[Circuit Breaker Pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker)、[Polly](https://www.pollydocs.org/)、[.NET Resilience](https://learn.microsoft.com/en-us/dotnet/core/resilience/)、[API Gateway Pattern](https://microservices.io/patterns/apigateway.html)、[Istio](https://istio.io/latest/docs/)、[Linkerd](https://linkerd.io/)、[Kubernetes Gateway API](https://gateway-api.sigs.k8s.io/)

架構決定了系統長什麼樣子，扛不扛得住真實流量要靠數字驗證，最後一篇 [壓測、容量規劃與工程規範](/posts/load-testing-engineering/) 把整個系列收尾
