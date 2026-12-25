---
title: 裝飾器模式（Decorator）
description: "想替 Repository 加快取、加日誌、加重試，結果每加一項就多一個子類別，用 5W1H 拆解 Decorator：一層一層包住同一個介面來疊加行為，對照 .NET 的 Stream 與 DelegatingHandler"
pubDate: 2026-06-07
tags: [design-patterns, csharp, structural]
series: design-patterns
seriesOrder: 10
---

如果要選一個 .NET 工程師最該熟的結構型模式，會是 Decorator，`GZipStream` 包住 `FileStream`、`HttpClient` 的 `DelegatingHandler`，甚至 ASP.NET Core 的 Middleware，背後都是同一個想法：不改原本的類別，在外面包一層，把新行為疊上去

## What：是什麼？

- **定義**：一種結構型模式，把物件放進一個實作相同介面的包裝物件裡，動態地替它加上新的行為
- **核心本質**：裝飾器和被裝飾的物件長得一模一樣（同一個介面），所以可以一層包一層，呼叫端完全分不出差別
- **三個角色**：Component（共同介面）、Concrete Component（被包的原始物件）、Decorator（實作同一個介面，持有一個 Component，在委派前後加上自己的行為）

## Why：為什麼？

**為什麼會發生（成因）**

- **用繼承疊加功能**：要快取就繼承一個 `CachedRepository`，要日誌再繼承一個 `LoggedCachedRepository`
- **橫切關注點混進業務邏輯**：快取、日誌、重試、計時，直接寫在 Repository 的每個方法裡

**為什麼是個問題（壞處）**

- **組合爆炸**：快取、日誌、重試三種功能任意組合，用繼承要寫七個子類別
- **順序寫死**：先快取再記日誌，還是先記日誌再快取？用繼承的話，順序在編譯期就決定了
- **職責混雜**：`ProductRepository` 裡一半是 SQL，一半是快取和日誌

**為什麼要用 Decorator**

- **功能可以自由組合**：每個裝飾器只做一件事，需要哪些就包哪些
- **原本的類別不用改**：符合開放封閉原則，也讓 Concrete Component 保持單純

## When：何時使用？

- **想在不修改既有類別的情況下增加行為**，而且這些行為要能自由組合
- **要加的是橫切關注點**：快取、日誌、重試、授權檢查、計時、驗證
- **繼承不可行**：類別是 `sealed`，或是來自第三方套件

## Where：從哪裡下手？

- **方法開頭和結尾長得一模一樣的類別**：每個方法都是「先檢查快取、呼叫、寫入快取」或「記開始時間、呼叫、記結束時間」
- **Repository、外部 API 的 Client**：最常需要快取、重試、日誌的地方
- **繼承階層裡名字越來越長的子類別**：`RetryingLoggingHttpClient` 這種名字就是訊號

## Who：誰該負責？

**架構師**決定哪些橫切關注點用裝飾器處理、順序為何，**開發者**讓每個裝飾器只做一件事，而且不漏掉任何一個方法的委派

## How：如何實作？

1. **確認有一個共同介面**：沒有的話先抽出來
2. **建立裝飾器**：實作同一個介面，建構子接收一個被包的 Component
3. **委派並加料**：每個方法呼叫內層物件，在前後加上自己的行為
4. **組裝**：在 DI 註冊時決定包幾層、順序為何

## 實戰：替 Repository 加上快取與日誌

### 使用前：快取邏輯寫進 Repository

```cs
public class ProductRepository(AppDbContext db, IMemoryCache cache, ILogger<ProductRepository> logger)
{
    public async Task<Product?> GetAsync(int id, CancellationToken ct)
    {
        logger.LogInformation("查詢商品 {Id}", id);

        if (cache.TryGetValue($"product:{id}", out Product? cached))
            return cached;

        var product = await db.Products.AsNoTracking().FirstOrDefaultAsync(p => p.Id == id, ct);
        if (product is not null)
            cache.Set($"product:{id}", product, TimeSpan.FromMinutes(5));
        return product;
    }

    // 其他方法也都是同樣的日誌加快取樣板
}
```

### 問題點

- **一個類別三種職責**：資料存取、快取、日誌全混在一起
- **不能單獨關掉某個功能**：想在某個情境下不用快取，就得加參數或旗標
- **測試困難**：測 SQL 查詢的時候，被迫一起處理快取的行為

### 使用後：一層一層包上去

**步驟 1：抽出介面，原始實作只管資料存取**

```cs
public interface IProductRepository
{
    Task<Product?> GetAsync(int id, CancellationToken ct);
}

public class ProductRepository(AppDbContext db) : IProductRepository
{
    public async Task<Product?> GetAsync(int id, CancellationToken ct) =>
        await db.Products.AsNoTracking().FirstOrDefaultAsync(p => p.Id == id, ct);
}
```

**步驟 2：每個裝飾器只做一件事**

```cs
public class CachedProductRepository(IProductRepository inner, IMemoryCache cache) : IProductRepository
{
    public async Task<Product?> GetAsync(int id, CancellationToken ct)
    {
        if (cache.TryGetValue($"product:{id}", out Product? cached))
            return cached;

        var product = await inner.GetAsync(id, ct);
        if (product is not null)   // 查無資料不快取，免得剛上架的商品一直查不到
            cache.Set($"product:{id}", product, TimeSpan.FromMinutes(5));
        return product;
    }
}

public class LoggingProductRepository(IProductRepository inner, ILogger<LoggingProductRepository> logger)
    : IProductRepository
{
    public async Task<Product?> GetAsync(int id, CancellationToken ct)
    {
        var started = Stopwatch.GetTimestamp();
        var product = await inner.GetAsync(id, ct);
        logger.LogInformation("查詢商品 {Id} 花了 {Elapsed} ms", id, Stopwatch.GetElapsedTime(started).TotalMilliseconds);
        return product;
    }
}
```

`IMemoryCache` 裡的 `Product` 會被多個請求共用，所以查詢用 `AsNoTracking()`，不讓快取的物件掛在某個 `DbContext` 上，拿到的人也只能讀、不能改它

**步驟 3：在 DI 決定怎麼包**

```cs
builder.Services.AddScoped<ProductRepository>();
builder.Services.AddScoped<IProductRepository>(sp =>
    new LoggingProductRepository(
        new CachedProductRepository(
            sp.GetRequiredService<ProductRepository>(),
            sp.GetRequiredService<IMemoryCache>()),
        sp.GetRequiredService<ILogger<LoggingProductRepository>>()));
```

最外層是日誌，所以記錄到的時間包含快取命中的情況，想只量資料庫的時間，把兩層的順序對調就好，`ProductRepository` 本身完全不用動

手動組裝層數一多會很囉嗦，社群套件 Scrutor 提供 `services.Decorate<IProductRepository, CachedProductRepository>()` 這種寫法，內建的 DI 容器本身沒有裝飾器的語法

## .NET 裡的 Decorator

- **`Stream` 家族**：`BufferedStream`、`GZipStream`、`CryptoStream` 都接收一個 `Stream`，自己也是 `Stream`，所以可以這樣疊：

```cs
await using var file = File.Create("orders.json.gz");
await using var gzip = new GZipStream(file, CompressionLevel.Optimal);
await using var writer = new StreamWriter(gzip);
await writer.WriteAsync(json);
```

- **`DelegatingHandler`**：`HttpClient` 的訊息處理管線，每個 handler 持有 `InnerHandler`，在送出請求前後加上自己的行為，重試、記錄、加 Token 都是這樣疊上去的，`AddHttpMessageHandler<T>()` 就是在註冊裝飾器
- **ASP.NET Core Middleware**：每個 Middleware 拿到 `next`，可以在呼叫前後做事，結構上很接近 Decorator，也很接近[責任鏈](/posts/chain-of-responsibility/)，差別在於 Middleware 常常刻意不呼叫 `next`，直接回應

## 現代 C#：用之前想一下有沒有更現成的管線

- **HTTP 呼叫**：用 `DelegatingHandler`，或直接用 `Microsoft.Extensions.Http.Resilience` 這類套件提供的重試與熔斷，不必自己包
- **MediatR 這類請求管線**：它的 Pipeline Behavior 就是替每個 Handler 套上同一組裝飾器，驗證、日誌、交易放在那裡就好
- **介面方法很多時**：裝飾器得把每個方法都委派一遍，只想加料其中一個方法也要全部寫出來，這時考慮縮小介面，或改用[代理](/posts/proxy/)產生器

## 導入與測試

- **一次包一層**：先抽出介面，DI 照舊只註冊 `ProductRepository`，確認行為沒變再加第一個裝飾器，出問題時改回原本的註冊就能退回
- **單獨測每一層**：替 `inner` 準備一個會記錄呼叫次數的替身，連續查同一個 `id` 兩次，驗證 `inner` 只被呼叫一次，不需要資料庫
- **組裝順序也要測**：順序寫在 DI 註冊裡，單元測試看不到，用同一段註冊建出 `ServiceProvider`，解析 `IProductRepository`，確認最外層是 `LoggingProductRepository`
- **寫入時要清快取**：上面的介面只有讀取，之後加了更新方法，`CachedProductRepository` 要在內層更新成功後呼叫 `cache.Remove`，不然五分鐘內都會讀到舊資料
- **部署多台時**：`IMemoryCache` 每台各有一份，一台清掉，其他台還是舊的，能接受就靠過期時間，不能接受就改用分散式快取

## 優缺點

- **比繼承更有彈性**：執行期自由組合功能，順序也能調整
- **單一職責**：每個裝飾器只負責一件事
- **開放封閉**：加新功能不必修改原始類別
- **層數多了不好除錯**：呼叫堆疊裡一層包一層，要找到真正出錯的那層需要耐心
- **順序敏感**：快取包在授權檢查外面，可能就把沒權限的資料快取起來給別人看了

## 相關模式

- **[轉接器（Adapter）](/posts/adapter/)**：Adapter 改變介面，Decorator 保持介面、增加行為
- **[代理（Proxy）](/posts/proxy/)**：結構相同，看意圖：替原本的功能加料、可層層疊加的叫 Decorator，控制要不要碰到真正物件的叫 Proxy，快取兩邊都說得通，另外 Proxy 通常自己管理被代理物件的生命週期，Decorator 由外部決定怎麼組合
- **[組合（Composite）](/posts/composite/)**：都是遞迴結構，但 Decorator 只包一個物件
- **[責任鏈（Chain of Responsibility）](/posts/chain-of-responsibility/)**：鏈上的節點可以中斷傳遞，Decorator 一般會把呼叫傳下去，但快取命中時可以不傳
- **[策略（Strategy）](/posts/strategy/)**：Decorator 改變物件的外皮，Strategy 改變物件的內在
