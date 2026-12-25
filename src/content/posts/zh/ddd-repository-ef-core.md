---
title: Repository 與 EF Core：不讓 ORM 綁住領域模型
description: "泛型 Repository 加 IQueryable 等於沒有邊界，用 EF Core Fluent API 對應私有欄位、Strongly-typed ID 與 Owned Type，讓 Aggregate 原封不動存進資料庫，查詢端則直接繞過領域模型"
pubDate: 2026-12-18
tags: [ddd, architecture, csharp, ef-core]
series: ddd
seriesOrder: 6
---

前面五篇寫出來的 `Order` 有私有欄位、唯讀集合、Strongly-typed ID、record 型別的品項，全都是為了保護業務規則，但也全都是 ORM 不太喜歡的東西，這篇就來處理怎麼把它存進資料庫，又不讓 EF Core 反過來綁住領域模型

## What：Repository 的職責

- **存取單位**：一個 Aggregate 一個 Repository，有 `IOrderRepository`，沒有 `IOrderLineRepository`
- **介面歸誰**：介面定義在 Domain，實作放在 Infrastructure，依賴方向由外往內
- **長得像集合**：對領域層來說，Repository 就像一個放 Aggregate 的集合，`Get`、`Add` 就夠了
- **不負責查詢畫面**：列表、報表、搜尋這些讀取需求，不走 Repository

```cs
// Sales.Domain
public interface IOrderRepository
{
    Task<Order?> GetAsync(OrderId id, CancellationToken ct);
    Task AddAsync(Order order, CancellationToken ct);
}
```

沒有 `Update`，因為 EF Core 會追蹤載入的 Aggregate，改完直接存檔就好；也沒有 `Delete`，業務上多半是「取消」而不是真的刪除

## Why：泛型 Repository 為什麼是陷阱

很多專案的第一個 Repository 長這樣：

```cs
public interface IRepository<T> where T : class
{
    IQueryable<T> Query();
    Task<T?> GetByIdAsync(Guid id);
    Task AddAsync(T entity);
    void Update(T entity);
    void Delete(T entity);
}
```

- **`IQueryable<T>` 把 ORM 漏出去**：Application 層開始寫 `.Include()`、`.Where()`，查詢邏輯散落各處，換資料存取方式等於全部重寫
- **任何東西都能有 Repository**：`IRepository<OrderLine>` 一注入，Aggregate 的邊界就破了
- **`Update`、`Delete` 沒有業務意義**：真正的意圖是「取消訂單」，不是「刪除一筆資料」
- **其實就是 DbContext 再包一層**：`DbSet<T>` 本身已經是泛型 Repository 了，再包一次只多了間接層

## How：用 Fluent API 對應 Aggregate

原則是：**領域模型不加任何 EF Core 的 Attribute，所有對應都寫在 Infrastructure 的設定類別裡**

先回顧一下要存的東西：

```cs
public sealed record Money(decimal Amount, string Currency) { /* 第三篇 */ }

public sealed record OrderLine(string Sku, int Quantity, Money UnitPrice)
{
    private OrderLine() : this(default!, default, default!) { }   // 給 EF Core 物化用

    private OrderLine(OrderLine other)   // with 會呼叫這裡，單價也要複製一份
    {
        (Sku, Quantity) = (other.Sku, other.Quantity);
        UnitPrice = other.UnitPrice with { };
    }

    public Money Subtotal => UnitPrice.Multiply(Quantity);
}

public sealed class Order : AggregateRoot<OrderId>
{
    private const string Currency = "TWD";
    private readonly List<OrderLine> _lines = new();
    private Order() { }   // 給 EF Core 用

    public CustomerId CustomerId { get; private set; }
    public OrderStatus Status { get; private set; }
    public DateTime UpdatedAt { get; private set; }   // 第四篇：改品項時一起更新，版本才會被檢查
    public IReadOnlyList<OrderLine> Lines => _lines.AsReadOnly();
    public Money Total => _lines.Aggregate(Money.Zero(Currency), (sum, line) => sum.Add(line.Subtotal));
    // ... 第四篇的 AddLine、Place、Cancel
}
```

為了 EF Core，領域模型讓步了三件事，都藏在模型裡面，呼叫端不用知道：

- **無參數建構子**：`Order` 和 `OrderLine` 各一個，EF Core 從資料庫讀出來時要用
- **複製建構子**：`Money` 等一下會設定成 Owned Type，EF Core 不允許兩個品項共用同一個 Owned 物件，而 `with { Quantity = 5 }` 預設會讓新舊品項指向同一個 `UnitPrice`，存檔就會丟例外，所以要連單價一起複製
- **加品項時複製單價**：同樣的道理，兩個品項也不能共用呼叫端傳進來的同一個 `Money`，所以第四篇 `AddLine` 的最後一行要改成 `_lines.Add(new OrderLine(sku, quantity, unitPrice with { }))`

接著是設定類別，放在 `Sales.Infrastructure`：

```cs
public sealed class OrderConfiguration : IEntityTypeConfiguration<Order>
{
    public void Configure(EntityTypeBuilder<Order> builder)
    {
        builder.ToTable("orders");
        builder.HasKey(o => o.Id);

        // Strongly-typed ID 存成一般的 uuid
        builder.Property(o => o.Id)
            .HasConversion(id => id.Value, value => new OrderId(value));
        builder.Property(o => o.CustomerId)
            .HasConversion(id => id.Value, value => new CustomerId(value));

        // 狀態存成字串，DBA 查資料時看得懂
        builder.Property(o => o.Status)
            .HasConversion<string>()
            .HasMaxLength(20);

        // 第四篇的樂觀並行控制：Npgsql 會把 uint 的 row version 對應到 PostgreSQL 系統欄位 xmin
        // SQL Server 則改成 builder.Property<byte[]>("RowVersion").IsRowVersion()
        builder.Property<uint>("Version").IsRowVersion();

        // 品項是 Aggregate 的一部分，用 Owned Type 跟著訂單一起載入、一起存
        builder.OwnsMany(o => o.Lines, line =>
        {
            line.ToTable("order_lines");
            line.Property(l => l.Sku).HasMaxLength(50);
            line.OwnsOne(l => l.UnitPrice, price =>
            {
                price.Property(p => p.Amount).HasPrecision(18, 2);
                price.Property(p => p.Currency).HasMaxLength(3);
            });
        });

        // 透過私有欄位 _lines 讀寫，而不是唯讀的 Lines 屬性
        builder.Navigation(o => o.Lines)
            .HasField("_lines")
            .UsePropertyAccessMode(PropertyAccessMode.Field);

        // 算出來的值與記憶體中的事件不存
        builder.Ignore(o => o.Total);
        builder.Ignore(o => o.DomainEvents);
    }
}
```

**這份設定在做的事**

- **`HasConversion`**：Strongly-typed ID 與 enum 在資料庫裡是一般型別，進出時自動轉換
- **`OwnsMany`**：`OrderLine` 沒有自己的 ID，EF Core 會用訂單 ID 加一個影子鍵當主鍵，領域模型不用多一個欄位，但用 `with` 換掉的品項會先刪除再新增，重新載入時會跑到後面，順序有意義的話要自己加排序欄位
- **`OwnsOne`**：`Money` 攤平成 `order_lines` 上的兩個欄位，[第三篇](/posts/ddd-entity-value-object/)的 Complex Type 在這裡用不上，EF Core 10 的 Owned Type 裡面還不能再設定 `ComplexProperty`
- **`HasField` 加 `PropertyAccessMode.Field`**：EF Core 直接讀寫 `_lines`，不需要公開的 setter 或可變集合
- **`Ignore`**：`Total` 每次都算，`DomainEvents` 交給[上一篇](/posts/ddd-domain-event-outbox/)的 Interceptor

Owned Type 的另一個好處是**它天生就是 Aggregate 邊界**：Owned 的東西不能有自己的 `DbSet`，正常的存取路徑一定會經過 `Order`，不過 `ExecuteUpdate`、`ExecuteDelete` 和手寫 SQL 還是繞得過去，它們不經過 Aggregate，也不檢查版本，不要拿來改訂單

### Repository 實作與 Unit of Work

```cs
public sealed class EfOrderRepository(SalesDbContext db) : IOrderRepository
{
    public Task<Order?> GetAsync(OrderId id, CancellationToken ct) =>
        db.Orders.SingleOrDefaultAsync(o => o.Id == id, ct);   // Owned 的品項會自動一起載入

    public async Task AddAsync(Order order, CancellationToken ct) =>
        await db.Orders.AddAsync(order, ct);
}
```

第四篇的 `ExpectVersion` 也加在這裡，介面和實作各一行，這裡的版本欄位叫 `Version`，PostgreSQL 的型別是 `uint`：

```cs
public void ExpectVersion(Order order, uint version) =>
    db.Entry(order).Property("Version").OriginalValue = version;
```

存檔的時機交給 Application Service 決定，用一個極薄的 Unit of Work 介面：

```cs
// Sales.Application
public interface IUnitOfWork
{
    Task<int> SaveChangesAsync(CancellationToken ct = default);
}

// Sales.Infrastructure：DbContext 本身就是 Unit of Work
public sealed class SalesDbContext(DbContextOptions<SalesDbContext> options) : DbContext(options), IUnitOfWork
{
    public DbSet<Order> Orders => Set<Order>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.HasDefaultSchema("sales");
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(SalesDbContext).Assembly);
    }
}
```

`DbContext.SaveChangesAsync` 的簽章剛好符合介面，不用多寫任何程式碼，一個請求一個 DbContext，Repository 和 Unit of Work 要拿到同一個 scoped 實例，註冊時要把介面轉到同一個 `SalesDbContext`：

```cs
builder.Services.AddScoped<IOrderRepository, EfOrderRepository>();
builder.Services.AddScoped<IUnitOfWork>(sp => sp.GetRequiredService<SalesDbContext>());
```

不要寫成 `AddScoped<IUnitOfWork, SalesDbContext>()`，那會多建一個 DbContext，存檔存到空的那個，訂單沒進資料庫也不會報錯，註冊對了，`AddAsync` 之後的 `SaveChangesAsync` 就會把訂單、品項、Outbox 訊息一起寫進同一個交易

## 另一條路：分開的持久化模型

上面的做法是「領域模型直接給 EF Core 對應」，另一種做法是寫一組長得像資料表的 `OrderRecord`，再手寫 Mapper 在兩者之間轉換：

- **直接對應領域模型**：程式碼少，EF Core 的變更追蹤與樂觀並行控制直接可用，代價是領域模型要為 ORM 做上面那幾個讓步
- **分開的持久化模型**：領域模型完全乾淨，但每個欄位都要寫兩次加一個 Mapper，變更追蹤也要自己處理

預設選第一種，EF Core 的 Fluent API 已經強到足以對應絕大多數的領域模型，只有在資料表結構是老系統留下來、跟領域模型差太多的時候，才會用第二種，這時候 Mapper 其實就是一層 Anti-Corruption Layer

## Where：查詢端繞過領域模型

列表頁要顯示「客戶的歷史訂單，含總金額」，如果走 Repository，就要把每張訂單的 Aggregate 完整載入、算 `Total`、再轉成 DTO，又慢又浪費，讀取需求沒有要保護的規則，**直接查資料庫、回傳扁平的 DTO 就好**，這就是 CQRS 最輕量的形式：

```cs
// Sales.Application
public interface IOrderQueries
{
    Task<OrderPage> GetByCustomerAsync(Guid customerId, Guid? before, int pageSize, CancellationToken ct);
}

public sealed record OrderSummary(Guid Id, string Status, decimal Total);
public sealed record OrderPage(IReadOnlyList<OrderSummary> Items, Guid? NextCursor);   // null 代表沒有下一頁
```

```cs
// Sales.Infrastructure
public sealed class OrderQueries(SalesDbContext db) : IOrderQueries
{
    public async Task<OrderPage> GetByCustomerAsync(
        Guid customerId, Guid? before, int pageSize, CancellationToken ct)
    {
        pageSize = Math.Clamp(pageSize, 1, 100);   // 上限由伺服器決定，不能信任客戶端
        var connection = db.Database.GetDbConnection();

        const string sql = """
            SELECT o."Id", o."Status", COALESCE(SUM(l."UnitPrice_Amount" * l."Quantity"), 0) AS "Total"
            FROM (
                SELECT "Id", "Status"
                FROM sales.orders
                WHERE "CustomerId" = @customerId
                  AND (@before::uuid IS NULL OR "Id" < @before)
                ORDER BY "Id" DESC
                LIMIT @take
            ) o
            LEFT JOIN sales.order_lines l ON l."OrderId" = o."Id"
            GROUP BY o."Id", o."Status"
            ORDER BY o."Id" DESC
            """;

        var rows = (await connection.QueryAsync<OrderSummary>(
            new CommandDefinition(sql, new { customerId, before, take = pageSize + 1 }, cancellationToken: ct))).AsList();

        var items = rows.Take(pageSize).ToList();   // 多撈一筆，只用來判斷還有沒有下一頁
        return new OrderPage(items, rows.Count > pageSize ? items[^1].Id : null);
    }
}
```

這裡用 Dapper 寫 SQL，欄位名稱是 EF Core 預設的命名方式，實際名稱以你的 Migration 為準，想留在 EF Core 也可以用 `AsNoTracking()` 加 `Select` 投影，重點是**讀取不需要經過 Aggregate**

**列表一定要有筆數上限**，不然老客戶的歷史訂單會一次全部撈出來，這段 SQL 做了三件事：

- **固定排序**：用 `Id` 由新到舊，`OrderId` 是 `Guid.CreateVersion7()` 產生的，本身就照建立時間排，沒有排序的分頁，同一筆可能出現兩次、也可能漏掉
- **用游標，不用 `OFFSET`**：把上一頁最後一筆的 `Id` 當成 `before` 傳回來，翻到第幾頁都一樣快，翻頁途中有新訂單進來也不會重複，代價是不能直接跳到第 37 頁，後台真的需要跳頁再改用 `OFFSET`
- **先分頁再 JOIN**：子查詢先挑出這一頁的訂單，再去加總品項，不用算完全部才丟掉

配合的索引在 `OrderConfiguration` 加一行：

```cs
builder.HasIndex(o => new { o.CustomerId, o.Id });
```

**寫入端與讀取端的分工**

- **寫入端**：載入 Aggregate、呼叫業務方法、存檔，經過所有不變條件的檢查
- **讀取端**：直接查、直接投影成畫面需要的形狀，可以 JOIN、可以用 View、可以走唯讀副本，但只限自己的 schema，要跨 Context 的列表見[第九篇](/posts/ddd-read-model/)
- **介面分開**：`IOrderRepository` 與 `IOrderQueries` 是兩個介面，報表需求再多，也不會讓 Repository 長出一堆 `FindByXxx`

## How：Migration 怎麼上線

對應設定改了，資料表就要跟著改，本機用 `dotnet ef database update` 很方便，正式環境要多注意幾件事：

- **不要在程式啟動時跑 `Migrate()`**：這樣應用程式的資料庫帳號就要有改結構的權限，SQL 也沒有人看過，EF Core 9 起雖然會加鎖避免多台同時執行，[官方](https://learn.microsoft.com/en-us/ef/core/managing-schemas/migrations/applying)還是建議正式環境分開部署
- **要人看過就產生 SQL**：`dotnet ef migrations script --idempotent` 產生可以重複執行的腳本，交給 DBA 或放進 PR，全自動部署則用 `dotnet ef migrations bundle` 產生的執行檔
- **每一版都要讓舊程式還能跑**：滾動部署時新舊版本會同時連到同一個資料庫，改欄位名稱要拆成好幾次上線：先加新欄位、兩邊都寫、補舊資料、改讀新欄位，確定沒人用了再刪舊的
- **每個模組各自一份歷史**：好幾個 DbContext 共用一個資料庫時，用 `MigrationsHistoryTable("__EFMigrationsHistory", "sales")` 把紀錄放進自己的 schema，不然會混在同一張表裡

另外，你以為是改名的欄位，EF Core 可能產生「刪掉再新增」，跑下去資料就沒了，所以產生的 Migration 一定要打開來看過

## How：用測試守住邊界

### 架構測試：Domain 不准認識 EF Core

```cs
[TestFixture]
public class ArchitectureTests
{
    [Test]
    public void Domain_ShouldNotDependOnEntityFrameworkCore()
    {
        var result = Types.InAssembly(typeof(Order).Assembly)
            .ShouldNot()
            .HaveDependencyOn("Microsoft.EntityFrameworkCore")
            .GetResult();

        Assert.That(result.IsSuccessful, Is.True);
    }
}
```

哪天有人在 Domain 專案裝了 EF Core 套件，在 `Order` 上加了 `[Owned]`、`[Index]` 這類 EF Core 的 Attribute，CI 直接失敗

### 整合測試：真的存進去再讀出來

對應設定寫錯，單元測試抓不到，要用真的資料庫跑一次，用 Testcontainers 開一個 PostgreSQL 容器：

```cs
[TestFixture]
public class EfOrderRepositoryTests
{
    private readonly PostgreSqlContainer _postgres = new PostgreSqlBuilder("postgres:17-alpine")
        .Build();

    [OneTimeSetUp]
    public async Task StartDatabase()
    {
        await _postgres.StartAsync();
        await using var db = CreateDbContext();
        await db.Database.EnsureCreatedAsync();
    }

    [OneTimeTearDown]
    public Task StopDatabase() => _postgres.DisposeAsync().AsTask();

    [Test]
    public async Task GetAsync_AfterSave_ShouldRestoreLinesAndTotal()
    {
        // Arrange
        var order = Order.Create(CustomerId.New());
        order.AddLine("A001", 2, new Money(100m, "TWD"));
        order.AddLine("B002", 1, new Money(100m, "TWD"));

        await using (var db = CreateDbContext())
        {
            await new EfOrderRepository(db).AddAsync(order, CancellationToken.None);
            await db.SaveChangesAsync();
        }

        // Act
        await using var readDb = CreateDbContext();
        var loaded = await new EfOrderRepository(readDb).GetAsync(order.Id, CancellationToken.None);

        // Assert
        Assert.That(loaded, Is.Not.Null);
        Assert.That(loaded!.Lines, Has.Count.EqualTo(2));
        Assert.That(loaded.Total, Is.EqualTo(new Money(300m, "TWD")));
        Assert.That(loaded.Status, Is.EqualTo(OrderStatus.Draft));
    }

    private SalesDbContext CreateDbContext() =>
        new(new DbContextOptionsBuilder<SalesDbContext>()
            .UseNpgsql(_postgres.GetConnectionString())
            .Options);
}
```

用兩個不同的 DbContext 存和讀，才能確定資料真的進了資料庫，而不是從 EF Core 的追蹤快取拿出來的

## 前六篇小結

到這裡，同一個訂單系統從一個塞滿欄位的 `Order` 類別，變成邊界清楚、規則有家的領域模型：

1. [DDD 入門：從戰略到戰術的全貌](/posts/ddd-strategic-tactical/)：DDD 分成戰略和戰術，戰略比較重要
2. [統一語言與 Bounded Context](/posts/ddd-bounded-context/)：詞彙改變的地方就是邊界，先做模組化單體
3. [Entity 與 Value Object](/posts/ddd-entity-value-object/)：用型別取代基本型別，讓編譯器幫忙抓錯
4. [Aggregate 設計](/posts/ddd-aggregate-design/)：Aggregate 是一致性邊界，要小、只用 ID 參照
5. [Domain Event 與 Transactional Outbox](/posts/ddd-domain-event-outbox/)：事件與資料同一個交易寫入，消費端要冪等
6. Repository 與 EF Core（本篇）：Repository 以 Aggregate 為單位，查詢端直接繞過

如果只能帶走一句話，就是這句：**先把邊界切對，再把規則關進模型裡**，CRUD 就讓它是 CRUD，把力氣留給真正有複雜規則的核心領域

前六篇都是從零開始寫，真實世界多半沒這麼好的條件，接下來三篇處理剩下的問題：

7. [從既有單體切出 Bounded Context](/posts/ddd-monolith-to-contexts/)：手上已經是一個大單體，第一步動哪裡
8. [跨 Context 的長流程](/posts/ddd-saga-long-process/)：庫存、付款、出貨走到一半卡住怎麼辦
9. [獨立的讀取模型](/posts/ddd-read-model/)：列表要同時顯示好幾個 Context 的資料怎麼查
