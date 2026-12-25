---
title: 單例模式（Singleton）
description: "整個應用程式只該有一個的東西，怎麼保證只有一個？用 5W1H 拆解 Singleton：從 lock、Lazy<T> 到 DI 的 AddSingleton，也講清楚為什麼在 ASP.NET Core 裡，手寫 Singleton 多半是壞味道"
pubDate: 2026-06-07
tags: [design-patterns, csharp, creational]
series: design-patterns
seriesOrder: 6
---

Singleton 大概是最多人會寫、也最常被寫錯的模式，它的結構只有一個類別，難的不是寫出來，而是判斷該不該寫，這篇先把經典寫法講清楚，再說明在有 DI 容器的 .NET 專案裡，為什麼幾乎不再手寫它

## What：是什麼？

- **定義**：一種建立型模式，確保一個類別只有一個實例，並提供一個全域的存取點
- **核心本質**：把建構子設成私有，由類別自己控管「唯一的那一個」，外界只能透過靜態屬性取得
- **兩個責任**：一是「只能有一個」，二是「哪裡都拿得到」，後者正是它被批評的原因

## Why：為什麼？

**為什麼會需要（成因）**

- **資源本來就只該有一份**：設定管理器、日誌系統、連線池，多建一份不是浪費資源，就是狀態不一致
- **建立成本高**：初始化要讀檔、建快取、開連線，不希望每次用都重來一次

**為什麼手寫 Singleton 是個問題（壞處）**

- **隱藏的依賴**：任何地方都能 `Logger.Instance.Log(...)`，看建構子完全看不出這個類別依賴了誰
- **難以測試**：測試沒辦法替換成假的實作，測試之間還會互相共用狀態
- **執行緒安全容易寫錯**：多執行緒同時第一次存取，可能建出兩個實例

**為什麼仍然要理解它**

- **生命週期管理的基礎**：DI 容器的 Singleton 生命週期，就是把這個模式從類別本身搬到容器裡
- **框架到處都是**：.NET 的基礎類別庫裡有大量的單一共用實例，看懂它才知道什麼東西可以放心共用

## When：何時使用？

- **真的只能有一份**：共用的設定、快取、物件池，而且它們要能安全地被多執行緒同時使用
- **物件沒有可變狀態或狀態是執行緒安全的**：無狀態的比較器、工廠、轉換器，共用一個實例沒有任何風險
- **不應該使用**：只是「懶得傳參數」，想讓某個服務在哪都拿得到，這時需要的是依賴注入，不是 Singleton

## Where：從哪裡下手？

- **靜態的 `Instance` 屬性**：Code Review 時看到 `XxxManager.Instance`、`XxxHelper.Current`，先問它是不是真的需要全域存取
- **DI 註冊**：`AddSingleton` 的服務，要檢查它是否執行緒安全、有沒有依賴 Scoped 服務

## Who：誰該負責？

**架構師與資深開發者**決定哪些服務全應用程式共用，並在註冊時給對生命週期，**開發者**負責讓 Singleton 服務執行緒安全，不在裡面存放單一請求的資料

## How：如何實作？

1. **私有建構子**：外界不能自己 `new`
2. **私有靜態欄位**：保存唯一的實例
3. **公開靜態屬性**：第一次存取時建立實例，之後都回傳同一個
4. **處理執行緒安全**：多執行緒同時第一次存取時，只能建立一次

## 實戰：從 `lock` 到 `Lazy<T>`

### 經典寫法：每次存取都上鎖

```cs
public sealed class AppLogger
{
    private static AppLogger? _instance;
    private static readonly object _lock = new();

    private AppLogger() { }

    public static AppLogger Instance
    {
        get
        {
            lock (_lock)
            {
                _instance ??= new AppLogger();
                return _instance;
            }
        }
    }

    public void Log(string message) => Console.WriteLine($"Log: {message}");
}

AppLogger.Instance.Log("這是唯一的那個實例");
```

### 問題點

- **每次存取都要搶鎖**：實例只需要建立一次，卻讓之後每一次存取都付出鎖的成本
- **自己處理同步容易出錯**：有人為了省掉鎖改成雙重檢查鎖定（Double-Checked Locking），稍有不慎就是一個很難重現的 bug

### 更好的寫法：交給 `Lazy<T>`

```cs
public sealed class AppLogger
{
    private static readonly Lazy<AppLogger> _instance = new(() => new AppLogger());

    private AppLogger() { }

    public static AppLogger Instance => _instance.Value;

    public void Log(string message) => Console.WriteLine($"Log: {message}");
}
```

`Lazy<T>` 預設的模式就是執行緒安全的延遲初始化，同步的細節交給框架，如果不需要延遲建立，`private static readonly AppLogger _instance = new();` 更簡單，CLR 本身就保證靜態欄位只初始化一次

## .NET 裡的 Singleton

基礎類別庫裡到處都是「一個共用實例」的設計：

- **`EqualityComparer<T>.Default`、`Comparer<T>.Default`**：無狀態的比較器，全應用程式共用一個
- **`ArrayPool<T>.Shared`**：共用的陣列池，避免大量配置陣列
- **`SqlClientFactory.Instance`**：ADO.NET 的[抽象工廠](/posts/abstract-factory/)，每個資料庫提供者一個實例
- **`TimeProvider.System`**（.NET 8 起）：系統時間的預設實作，測試時再換成假的時間來源

## 現代 C#：用 DI 的 AddSingleton 取代手寫

在 ASP.NET Core 專案裡，做法是：**類別本身寫成普通類別，「只有一個」交給 DI 容器保證**

```cs
public class ExchangeRateCache
{
    private readonly ConcurrentDictionary<string, decimal> _rates = new();

    public decimal? Get(string currency) =>
        _rates.TryGetValue(currency, out var rate) ? rate : null;

    public void Set(string currency, decimal rate) => _rates[currency] = rate;
}

builder.Services.AddSingleton<ExchangeRateCache>();

// 需要的人從建構子拿，依賴一目了然，測試時也能換掉
public class PricingService(ExchangeRateCache cache) { }
```

- **依賴是看得見的**：從建構子就知道誰用到它
- **可以測試**：測試裡直接 `new` 一個，或換成假的實作
- **生命週期可以改**：哪天要改成每個請求一份，只改註冊那一行

要小心的是**俘虜依賴（Captive Dependency）**：Singleton 服務的建構子注入了 Scoped 的 `DbContext`，那個 `DbContext` 就會跟著活到應用程式結束，被所有請求共用，ASP.NET Core 在 Development 環境預設會驗證範圍，啟動時就會丟出例外，其他環境則不一定攔得到，Singleton 裡真的需要 Scoped 服務時，注入 `IServiceScopeFactory` 自己建立範圍

所以手寫的靜態 `Instance` 在現代 C# 裡多半是一個壞味道，只剩兩種情況值得留：不經過 DI 的底層函式庫，以及無狀態、永遠不需要被替換的小工具

## 導入與測試

- **先讓 DI 和靜態屬性共用同一個**：用 `AddSingleton(AppLogger.Instance)` 註冊，新程式從建構子注入，舊程式照用 `AppLogger.Instance`，拿到的是同一個物件，直接寫 `AddSingleton<AppLogger>()` 會因為建構子是私有的而解析失敗，把建構子改成公開則會變成兩份
- **呼叫端分批換**：全部改成注入之後，才刪掉 `Instance`、把建構子公開，註冊改成 `AddSingleton<AppLogger>()`，中途停在任何一步都能運作
- **唯一只在一個行程裡成立**：部署三個 Pod 就有三個 `ExchangeRateCache`，內容可能各不相同，要每台看到同一份，就放進分散式快取或資料庫，只能跑一次的排程也不能靠 Singleton 擋，要靠資料庫鎖或排程系統保證
- **測試各用各的**：每個測試自己 `new ExchangeRateCache()`，還沒拆掉的靜態實例會把上一個測試的狀態帶進來，測試順序一變就失敗
- **在 CI 抓俘虜依賴**：測試裡用正式的註冊建一次容器，打開 `ValidateScopes` 和 `ValidateOnBuild`，Singleton 的建構子注入 Scoped 就會直接失敗，不必等到上線

## 優缺點

- **保證唯一**：同一個行程裡，類別只會有一個實例
- **延遲初始化**：真的用到才建立，省下啟動成本
- **全域狀態**：任何地方都能讀寫，讓程式的行為難以推理
- **難以測試與替換**：呼叫端直接綁死在具體類別上
- **違反單一職責**：類別同時負責自己的業務和自己的生命週期

## 相關模式

- **[抽象工廠（Abstract Factory）](/posts/abstract-factory/)**、**[建造者（Builder）](/posts/builder/)**：具體工廠和 Director 常常整個應用程式只需要一個
- **[享元（Flyweight）](/posts/flyweight/)**：同樣是共用實例，Flyweight 共用的是一大群小物件，Singleton 只有一個
- **[門面（Facade）](/posts/facade/)**：一個子系統通常只需要一個 Facade，沒有狀態時可以做成 Singleton，但只要它依賴 `DbContext` 這類 Scoped 服務，就要跟著註冊成 Scoped
