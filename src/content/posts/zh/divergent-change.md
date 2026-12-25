---
title: 發散式變更（Divergent Change）
description: "同一個類別因為好幾種互不相干的理由被改來改去，就是職責沒分清楚，用 5W1H 拆解 Divergent Change，再用 C# 財務報表示範 Extract Class"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 12
---

從這篇開始進入「變更的妨礙者」（The Change Preventers），這一組壞味道的共通點是：變更的原因和要改的位置對不起來，讓程式碼變得很難改

## What：是什麼？

- **定義**：**一個類別**會因為**好幾種不同、互不相干的原因**而被頻繁修改
- **核心問題**：典型的單一職責原則（SRP）被嚴重違反，這個類別同時關心好幾件完全不同的事
- **和霰彈式修改的差別**：

| 壞味道 | 變更的原因 | 要改的地方 |
| --- | --- | --- |
| 發散式變更 | 很多種不同的原因 | 都落在**同一個**類別裡 |
| [霰彈式修改](/posts/shotgun-surgery/) | **一個**原因 | 散在**很多個**不同的類別 |

兩者方向相反，根源卻一樣：職責劃分不清，理想狀態是「一種變更原因，對應一個類別」

## Why：為什麼？

**為什麼會發生（成因）**

通常是程式結構設計不良，習慣把所有相關（或看似相關）的功能都塞進同一個類別，隨著時間演進，它就變成什麼都管的大雜燴

**為什麼必須重視**

1. **維護成本很高**：每次修改都像走鋼索，只是想改「產品定價邏輯」，卻得在一個同時處理庫存和畫面顯示的巨大類別裡小心翼翼地操作，修改範圍變得模糊，引入新 Bug 的風險大增
2. **職責混亂、難以理解**：一個類別應該只有一個被修改的理由，理由一多，就很難快速看出這個類別的核心目的是什麼
3. **阻礙團隊協作**：定價、庫存、行銷這些不相關的功能都在同一個檔案，負責不同功能的人一直改同一個檔案，Merge Conflict 層出不窮
4. **可測試性差**：要測一個小小的定價功能，卻得先組出帶著大量庫存和顯示資訊的複雜物件，測試又脆弱又難維護

## When：何時處理？

- **警覺時機**：發現改這個類別時，這次只動這一群方法，下次只動另一群，每次的原因都不一樣
- **行動訊號**：
  - 促銷規則變了要改 `Product` 的 `CalculatePrice()`，換倉儲系統要改 `UpdateInventory()`，網站改版又要改 `DisplayOnWeb()`，三個不相干的需求都落在同一個類別
  - 翻這個類別的 Git 歷史，發現修改紀錄呈現好幾條完全不同的故事線

## Where：從哪裡下手？

- 系統裡扮演**核心角色的巨大類別**，例如 `Product`、`Order`、`User`
- 找類別裡的**方法群組**：如果方法可以明顯分成好幾群，每一群服務一個特定目的，就是很強的訊號

> 如果同一個 `Product` 要同時滿足定價、庫存、行銷各自的需求，很可能它橫跨了好幾個業務邊界，這正是 DDD 用 [Bounded Context](/posts/ddd-bounded-context/) 處理的問題：同一個名詞，在不同的上下文裡本來就該是不同的模型

## Who：誰該負責？

**每一位開發者**，修改類別時留意這次的理由和上次是不是同一種，連續幾次都不同，就該提出來拆

## How：如何解決？

核心思想是**把不同的職責分到不同的類別**

1. **主要手段：提煉類別（Extract Class）**
   最直接也最有效，找出類別裡每個獨立的職責，例如把 `Product` 的「定價」和「庫存」分開，替每個職責建立專屬類別（`PricingCalculator`、`InventoryManager`），把相關的方法和欄位一起搬過去
2. **職責是某種變體：提煉父類別或子類別（Extract Superclass / Extract Subclass）**
   有時不同的職責其實是同一個概念的不同變體，這時可以用繼承組織：Extract Superclass 抽出共通部分，Extract Subclass 實作各自的特殊行為

**何時可以忽略**

- **修改的理由是想像出來的**：Git 歷史裡只看得到一種原因，就先不要為了「以後可能」去拆
- **拆開之後還是得一起改**：最近幾個需求都會同時動到的兩塊，留在同一個類別比較好，硬拆會變成[霰彈式修改](/posts/shotgun-surgery/)

## 實戰：一手包辦的財務報表

財務報表系統裡有個 `FinancialReport`，**一個類別包辦所有工作**：從資料庫讀原始資料、做業務計算，最後把結果格式化成 XML

### 重構前

```cs
public class Transaction
{
    public decimal Amount { get; set; }
}

public class FinancialReport
{
    private List<Transaction> _transactions;

    public string GenerateReport()
    {
        FetchDataFromDatabase();
        var summary = CalculateSummary();
        return FormatAsXml(summary);
    }

    // 職責一：資料存取
    private void FetchDataFromDatabase()
    {
        // 模擬從資料庫讀取
        _transactions = new List<Transaction>
        {
            new() { Amount = 100 },
            new() { Amount = 250 },
            new() { Amount = -50 },
        };
    }

    // 職責二：業務計算
    private decimal CalculateSummary() => _transactions.Sum(t => t.Amount);

    // 職責三：資料呈現
    private string FormatAsXml(decimal summary)
    {
        var xml = new XElement("Report",
            new XElement("Summary", new XAttribute("Total", summary)));
        return xml.ToString();
    }
}
```

### 問題點

- **違反 SRP**：這個類別有三個完全不同的修改理由
  1. **資料庫結構**改了，要改 `FetchDataFromDatabase`
  2. **報表計算規則**改了，要改 `CalculateSummary`
  3. **輸出的 XML 格式**要調整，要改 `FormatAsXml`
- **低內聚**：資料存取、業務計算、格式化三件不相干的事被硬湊在一起
- **維護困難**：任何一個環節變了，都得打開這個類別修改，引入錯誤的風險變高
- **測試困難**：想測 `CalculateSummary` 的業務邏輯，卻被迫面對資料庫連線和 XML 格式化

> 細心的話會發現 `_transactions` 只在 `GenerateReport` 執行期間有意義，這是另一個壞味道[暫時欄位](/posts/temporary-field/)，拆開職責後它也會跟著消失

### 重構後

用 **Extract Class**，把三個職責分別拆到三個專屬類別

**步驟 1：提煉「資料讀取」**

```cs
public class FinancialDataFetcher
{
    public List<Transaction> Fetch()
    {
        // 模擬從資料庫讀取
        return new List<Transaction>
        {
            new() { Amount = 100 },
            new() { Amount = 250 },
            new() { Amount = -50 },
        };
    }
}
```

**步驟 2：提煉「業務計算」**

```cs
public class ReportCalculator
{
    public decimal CalculateSummary(IEnumerable<Transaction> transactions)
        => transactions.Sum(t => t.Amount);
}
```

**步驟 3：提煉「格式化輸出」**

```cs
public class XmlReportFormatter
{
    public string Format(decimal summary)
    {
        var xml = new XElement("Report",
            new XElement("Summary", new XAttribute("Total", summary)));
        return xml.ToString();
    }
}
```

**步驟 4：讓原本的類別只負責協調**

`FinancialReport` 不再有具體邏輯，只負責讓三個類別依序完成工作，在 ASP.NET Core 裡這三個依賴通常由 DI 容器注入：

```cs
public class FinancialReport
{
    private readonly FinancialDataFetcher _fetcher;
    private readonly ReportCalculator _calculator;
    private readonly XmlReportFormatter _formatter;

    public FinancialReport(
        FinancialDataFetcher fetcher,
        ReportCalculator calculator,
        XmlReportFormatter formatter)
    {
        _fetcher = fetcher;
        _calculator = calculator;
        _formatter = formatter;
    }

    public string GenerateReport()
    {
        var transactions = _fetcher.Fetch();
        var summary = _calculator.CalculateSummary(transactions);
        return _formatter.Format(summary);
    }
}
```

### 重構後的好處

- **職責清楚，符合 SRP**：每個類別只有一個修改理由，`FinancialDataFetcher` 只管資料庫，`XmlReportFormatter` 只管 XML
- **高內聚、低耦合**：相關的邏輯集中在一起，類別之間的依賴清楚又鬆散
- **好維護也好擴充**：之後要支援 JSON，新增一個 `JsonReportFormatter` 就好（再抽一個 `IReportFormatter` 介面讓 `FinancialReport` 依賴它，就能完全不改既有程式碼）
- **可測試性很高**：替 `ReportCalculator` 寫測試只要傳一串 `Transaction` 進去驗證結果，完全不受資料庫或 XML 干擾

## 在 .NET 專案裡

- **`DbContext` 很容易變成這種類別**：每個功能都來改 `OnModelCreating`，把設定拆成各自的 `IEntityTypeConfiguration<T>`，再用 `ApplyConfigurationsFromAssembly` 一次載入，新增實體就不必再動它
- **`Program.cs` 也是**：讓每個模組提供自己的 `AddOrders()`、`AddBilling()` 擴充方法註冊服務，`Program.cs` 只剩幾行呼叫
- **拆出來的類別不用每個都配介面**：`ReportCalculator` 沒有依賴也沒有狀態，測試時直接 `new` 就好，會碰資料庫的 `FinancialDataFetcher` 才需要能被替換
