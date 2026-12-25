---
title: 代理模式（Proxy）
description: "權限檢查寫進每一個下載檔案的方法裡，漏一個就是資安事件，用 5W1H 拆解 Proxy：用一個長得一模一樣的替身控制對真實物件的存取，對照 EF Core 的延遲載入代理與 DispatchProxy"
pubDate: 2026-06-07
tags: [design-patterns, csharp, structural]
series: design-patterns
seriesOrder: 13
---

結構型模式的最後一篇，Proxy 和[前面的 Decorator](/posts/decorator/) 的程式碼幾乎一模一樣，差別全在意圖：Decorator 是「多做一點事」，Proxy 是「控制你能不能、什麼時候、怎麼碰到真正的物件」，EF Core 的延遲載入、gRPC 的客戶端、權限檢查，都是 Proxy

## What：是什麼？

- **定義**：一種結構型模式，提供一個替身物件，控制對另一個物件的存取
- **核心本質**：Proxy 和真實物件實作同一個介面，呼叫端以為自己在用真實物件，其實每個呼叫都先經過 Proxy，由它決定要不要轉過去、什麼時候轉、轉之前做什麼
- **三個角色**：Subject（共同介面）、Real Subject（真正做事的物件）、Proxy（實作同一個介面，持有或負責取得 Real Subject）

**常見的幾種 Proxy**

- **虛擬代理（Virtual Proxy）**：真實物件建立成本很高，等到真的用到才建立
- **保護代理（Protection Proxy）**：呼叫前先檢查權限
- **遠端代理（Remote Proxy）**：真實物件在另一台機器上，Proxy 負責把方法呼叫轉成網路請求
- **快取代理（Caching Proxy）**：相同的請求直接回傳之前的結果

## Why：為什麼？

**為什麼會發生（成因）**

- **存取需要被控制**：權限、配額、延遲初始化、遠端呼叫，這些規則和業務邏輯無關，卻必須在每次存取時執行
- **真實物件不能改或不該改**：它可能來自第三方套件，或是你希望它保持單純

**為什麼是個問題（壞處）**

- **控制邏輯散落各處**：每個呼叫點都自己檢查權限，只要漏一個就是漏洞
- **真實物件被汙染**：儲存服務裡塞滿了租戶檢查、日誌和計數，真正的讀寫邏輯反而看不清楚

**為什麼要用 Proxy**

- **控制點只有一個**：只要呼叫端都拿 Proxy，檢查就不必靠每個呼叫點自己記得
- **對呼叫端透明**：呼叫端程式碼不需要知道 Proxy 存在

## When：何時使用？

- **需要延遲初始化一個昂貴的物件**，而且不是每次都會用到它
- **需要在存取前檢查權限**，並希望這個檢查集中在一個地方
- **需要把本機呼叫轉成遠端呼叫**
- **不該使用**：只是想加日誌或計時這類附加行為，那是 [Decorator](/posts/decorator/) 的工作，兩者結構相同，看意圖：替原本的功能加料、可層層疊加的叫 Decorator，控制要不要碰到真正物件的叫 Proxy，快取兩邊都說得通，叫對名字能讓團隊更快理解你的意圖

## Where：從哪裡下手？

- **每個方法開頭都在檢查權限或租戶**
- **建構子裡做了很重的事**：開連線、載入大檔案，但大部分呼叫路徑根本用不到它
- **呼叫外部服務的程式碼**：手寫 `HttpClient` 呼叫的地方，可以考慮改成由介面產生的客戶端

## Who：誰該負責？

**架構師**決定哪些存取規則統一放在 Proxy，**開發者**確保沒有繞過 Proxy 直接拿到 Real Subject 的路徑

## How：如何實作？

1. **確認有共同介面**：呼叫端只依賴介面
2. **建立 Proxy**：實作同一個介面，持有 Real Subject 或負責建立它
3. **在轉呼叫前後加上控制邏輯**：檢查權限、延遲建立、轉成網路請求
4. **DI 只把 Proxy 註冊成介面的實作**：Real Subject 不註冊進容器

## 實戰：多租戶的檔案儲存

SaaS 系統裡，每個租戶的檔案都放在同一個儲存體，任何人都不該讀到別的租戶的檔案

### 使用前：每個方法自己檢查

```cs
public class BlobDocumentStorage(BlobContainerClient container, ICurrentUser user)
{
    public async Task<Stream> DownloadAsync(string path, CancellationToken ct)
    {
        if (!path.StartsWith($"{user.TenantId}/"))
            throw new UnauthorizedAccessException();
        var blob = container.GetBlobClient(path);
        return await blob.OpenReadAsync(cancellationToken: ct);
    }

    public async Task DeleteAsync(string path, CancellationToken ct)
    {
        // 這個方法忘了檢查租戶
        await container.GetBlobClient(path).DeleteIfExistsAsync(cancellationToken: ct);
    }
}
```

### 問題點

- **檢查靠自律**：新增方法時忘記檢查，就是一個跨租戶的資安事件，上面的 `DeleteAsync` 就是
- **儲存邏輯和權限邏輯混在一起**
- **很難針對權限寫測試**：要測租戶隔離，得連儲存體的客戶端一起準備

### 使用後：保護代理統一把關

**步驟 1：共同介面，Real Subject 只管儲存**

```cs
public interface IDocumentStorage
{
    Task<Stream> DownloadAsync(string path, CancellationToken ct);
    Task DeleteAsync(string path, CancellationToken ct);
}

public class BlobDocumentStorage(BlobContainerClient container) : IDocumentStorage
{
    public Task<Stream> DownloadAsync(string path, CancellationToken ct) =>
        container.GetBlobClient(path).OpenReadAsync(cancellationToken: ct);

    public async Task DeleteAsync(string path, CancellationToken ct) =>
        await container.GetBlobClient(path).DeleteIfExistsAsync(cancellationToken: ct);
}
```

**步驟 2：Proxy 負責租戶隔離**

```cs
public class TenantGuardStorage(IDocumentStorage inner, ICurrentUser user) : IDocumentStorage
{
    public Task<Stream> DownloadAsync(string path, CancellationToken ct)
    {
        EnsureOwnTenant(path);
        return inner.DownloadAsync(path, ct);
    }

    public Task DeleteAsync(string path, CancellationToken ct)
    {
        EnsureOwnTenant(path);
        return inner.DeleteAsync(path, ct);
    }

    private void EnsureOwnTenant(string path)
    {
        if (!path.StartsWith($"{user.TenantId}/", StringComparison.Ordinal))
            throw new UnauthorizedAccessException($"不能存取其他租戶的檔案：{path}");
    }
}
```

**步驟 3：DI 只露出 Proxy**

```cs
builder.Services.AddScoped<IDocumentStorage>(sp =>
    new TenantGuardStorage(
        new BlobDocumentStorage(sp.GetRequiredService<BlobContainerClient>()),
        sp.GetRequiredService<ICurrentUser>()));
```

注意 `BlobDocumentStorage` 沒有註冊進容器，這是故意的：如果單獨註冊它，任何類別都能直接注入具體類別，繞過租戶檢查，現在業務程式碼從容器只拿得到有把關的版本，而 `inner` 收的是介面，測試租戶隔離時換成假物件就好

> 真實專案裡，路徑前綴的檢查還要處理 `../` 這類路徑穿越，最好由 Proxy 自己組出路徑，而不是檢查呼叫端傳進來的字串

## .NET 裡的 Proxy

- **EF Core 延遲載入代理**：`UseLazyLoadingProxies()` 會在執行期替你的 Entity 產生子類別，存取導覽屬性時才去查資料庫，這是典型的虛擬代理，也是 N+1 查詢的常見來源，伺服器端專案建議不開，改用 `Include` 或投影明確載入
- **`Lazy<T>`**：第一次讀 `.Value` 才建立物件，解決的問題和虛擬代理相同，但它沒有實作同一個介面，呼叫端看得到 `.Value`，不算嚴格的 Proxy
- **gRPC 與 WCF 的客戶端**：由 `.proto` 或服務合約產生的客戶端類別，呼叫方法就是送出網路請求，這是遠端代理
- **`System.Reflection.DispatchProxy`**：在執行期替任何介面產生 Proxy，所有方法呼叫都會進到同一個 `Invoke`，適合做通用的攔截，下面借計時示範用法，照意圖分類它其實是動態產生的 Decorator，[Vue 3 的響應式](/posts/vue-reactivity-internals/)用 JavaScript 內建的 `Proxy` 做的也是這種攔截

```cs
public class TimingProxy<T> : DispatchProxy where T : class
{
    private T _target = default!;

    public static T Wrap(T target)
    {
        var proxy = Create<T, TimingProxy<T>>();
        ((TimingProxy<T>)(object)proxy)._target = target;
        return proxy;
    }

    protected override object? Invoke(MethodInfo? method, object?[]? args)
    {
        var started = Stopwatch.GetTimestamp();
        try
        {
            return method!.Invoke(_target, BindingFlags.DoNotWrapExceptions, null, args, null);
        }
        finally
        {
            Console.WriteLine($"{method!.Name} 花了 {Stopwatch.GetElapsedTime(started).TotalMilliseconds} ms");
        }
    }
}
```

`DoNotWrapExceptions` 不能省，少了它，真實物件同步丟出的例外會被包成 `TargetInvocationException`，呼叫端原本的 `catch` 就接不到了

這個版本對非同步方法只量到「建立 Task」的時間，要量完整的非同步執行時間，得再判斷回傳型別並等待 Task 完成，這也是動態代理比手寫 Proxy 難駕馭的地方

## 現代 C#：手寫還是產生？

- **少數介面、規則明確**：手寫 Proxy，像上面的 `TenantGuardStorage`，好讀好測
- **大量介面、同一種攔截**：用 `DispatchProxy` 或 Castle DynamicProxy 這類函式庫，但要接受除錯和效能上的代價
- **權限其實可以更早擋**：ASP.NET Core 的授權政策、EF Core 的 Global Query Filter（用來自動加上租戶條件）都是更上游的控制點，Proxy 適合作為最後一道防線，而不是唯一一道

## 導入與測試

- **先收掉繞過的路**：把直接注入 `BlobDocumentStorage` 的地方全部改成 `IDocumentStorage`，再換上 `TenantGuardStorage` 並拿掉具體類別的註冊，漏改的會在解析時失敗，不會默默繞過檢查
- **每個方法都測一次越權**：假的 `inner` 配上別的租戶的路徑，驗證有丟 `UnauthorizedAccessException`，而且 `inner` 完全沒被呼叫，介面每加一個方法就補一筆，忘了檢查的 `DeleteAsync` 就是這樣抓出來的
- **背景工作沒有登入者**：排程和佇列消費者沒有請求可以推出 `ICurrentUser`，要明確帶入租戶，不要為了方便另外做一個跳過檢查的版本
- **遠端代理不是本機物件**：方法呼叫看起來一樣，實際是網路請求，別在迴圈裡逐筆呼叫，要設逾時、能取消，重試只用在重複執行也沒關係的操作

## 優缺點

- **控制存取而不改動真實物件**：符合開放封閉原則
- **對呼叫端透明**
- **集中控制點**：權限、延遲載入、遠端呼叫的邏輯都只有一份
- **多一層間接**：回應可能變慢，堆疊也更深
- **動態代理的隱性成本**：延遲載入的 N+1、反射呼叫的效能、非同步方法的處理，都容易在不知不覺中出問題

## 相關模式

- **[裝飾器（Decorator）](/posts/decorator/)**：結構相同，Decorator 由外部組合來增加行為，Proxy 控制存取，通常自己管理 Real Subject 的生命週期
- **[轉接器（Adapter）](/posts/adapter/)**：Adapter 提供不同的介面，Proxy 提供一模一樣的介面
- **[門面（Facade）](/posts/facade/)**：兩者都擋在真實物件前面，但 Facade 簡化介面，Proxy 保持介面不變
