---
title: 資料泥團（Data Clumps）
description: "總是黏在一起出現的那幾個變數，其實是一個還沒被命名的物件，用 5W1H 拆解 Data Clumps，再用 C# DateRange 示範 Extract Class"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 6
---

## What：是什麼？

- **定義**：一組變數（欄位、參數或區域變數）總是黏在一起，在程式碼的不同地方重複出現
- **具體症狀**：
  - 好幾個類別都有一模一樣的欄位組合，例如 `DbHost`、`DbUser`、`DbPassword`
  - 好幾個方法的參數列表都傳同一組參數，例如 `(startDate, endDate)`
  - 這組變數本身就像一個獨立的個體，只是**還沒被正式封裝成物件**

## Why：為什麼？

**為什麼會發生（成因）**

- **複製貼上寫程式**（Copy-Paste Programming）：Ctrl+C、Ctrl+V 一路貼下去，同一組變數就到處都是
- **對資料的敏感度不夠**：程式結構沒有設計好，沒意識到這組資料其實代表一個獨立的領域概念

**為什麼必須重視**

1. **藏住了重要的業務概念**：`(street, city, zipCode)` 不只是三個字串，它在真實世界裡就是「地址」，讓它們以零散變數存在，程式碼就沒辦法準確反映業務模型
2. **造成大規模重複**：重複的不只是變數，處理它們的**邏輯**也會跟著重複，例如驗證地址格式的程式碼散落在每個用到這組變數的地方，嚴重違反 DRY（Don't Repeat Yourself）
3. **程式碼脆弱又難改**：地址要多一個「國家」欄位時，你得像偵探一樣找出所有用到這團資料的地方，一個個補上 `country`，繁瑣又容易漏，如果一開始就有 `Address`，只要改一個類別
4. **助長其他壞味道**：當參數時，它造成[過長參數列表](/posts/long-parameter-list/)，當欄位時，又可能養出[巨大類別](/posts/large-class/)

## When：何時處理？

- **警覺時機**：同一組變數在兩個以上的地方出現
- **行動訊號**：
  - 在不同類別裡看到相同的欄位組合
  - 在不同方法簽名裡看到相同的參數組合
  - **試驗方法**：試著從這組變數刪掉其中一個，如果剩下的變數頓時失去意義，就是它們應該組成一個物件的強烈訊號

## Where：從哪裡下手？

- **類別欄位**：比對不同類別的成員變數，找出重複的群組
- **方法參數**：檢視方法簽名，找出總是結伴出現的參數
- **方法內部**：觀察區域變數，有時它們也是暫時性的資料泥團

## Who：誰該負責？

**每一位開發者**，看到同一組變數第二次結伴出現時，就問一句「它們一起代表了什麼概念？」

## How：如何解決？

核心思想是**替這團資料正名，給它一個家，也就是一個新的類別**

1. **泥團在類別欄位裡：提煉類別（Extract Class）**
   把這組重複的欄位，連同處理它們的邏輯，一起搬到新的類別
2. **泥團在方法參數裡：引入參數物件（Introduce Parameter Object）**
   把重複的參數封裝成參數物件，讓方法簽名乾淨俐落
3. **後續傳遞：保持物件完整（Preserve Whole Object）**
   封裝成物件之後，其他方法要用到其中部分資料時，直接傳整個物件，不要又把它拆回一個個原始變數

> Data Clumps 和[原始型別執念](/posts/primitive-obsession/)常常是同一件事的兩面：一組原始型別總是一起出現，就是在等一個 Value Object

**何時可以忽略**

- **只是剛好排在一起**：用上面的試驗方法刪掉其中一個，剩下的照樣有意義，例如搜尋方法的 `keyword` 和 `pageSize`，硬湊成物件也取不出好名字
- **形狀由別人決定**：第三方 API 或對外 DTO 的欄位照對方的格式留著，進到自己的程式再組成物件

## 實戰：把開始與結束日期收進 DateRange

活動管理系統裡，`Event` 要記錄活動的開始與結束日期，`ReportGenerator` 也要依日期區間產生報表，這兩個日期總是一起出現

### 重構前

`StartDate` 和 `EndDate` 在 `Event` 是欄位：

```cs
public class Event
{
    public string Title { get; set; }

    // 資料泥團：這兩個日期總是在一起
    public DateTime StartDate { get; set; }
    public DateTime EndDate { get; set; }

    public void PrintDuration()
    {
        // 日期區間的邏輯散落在使用它的類別裡
        Console.WriteLine($"Event duration: {(EndDate - StartDate).TotalDays} days.");
    }
}
```

在 `ReportGenerator` 則變成參數：

```cs
public class ReportGenerator
{
    // 同一組資料又出現在方法簽名
    public void GenerateReport(string reportType, DateTime startDate, DateTime endDate)
    {
        // 驗證邏輯散落在另一個地方
        if (startDate > endDate)
        {
            Console.WriteLine("Error: Start date cannot be after end date.");
            return;
        }

        Console.WriteLine($"Generating '{reportType}' report for {startDate:d} - {endDate:d}");
        // ... 產生報表 ...
    }
}
```

### 問題點

- **概念隱晦**：「日期區間」這個業務概念沒有被定義出來，只是一堆鬆散的 `DateTime`
- **程式碼重複**：這組欄位或參數在多處重複，未來要加「時區」就得每個地方都補
- **邏輯散落**：計算天數、驗證起訖日分散在 `Event` 和 `ReportGenerator`，沒有一個集中的家
- **參數列表變長**：`GenerateReport` 因為這團資料多了兩個參數

### 重構後

用 **Extract Class** 替「日期區間」建立專屬類別

**步驟 1：建立 `DateRange`，把相關邏輯搬進去**

```cs
public record DateRange
{
    public DateTime StartDate { get; }
    public DateTime EndDate { get; }

    public DateRange(DateTime startDate, DateTime endDate)
    {
        // 驗證集中在建構子
        if (startDate > endDate)
            throw new ArgumentException("Start date cannot be after end date.");

        StartDate = startDate;
        EndDate = endDate;
    }

    public double GetDurationInDays() => (EndDate - StartDate).TotalDays;
}
```

這裡刻意改變了一個行為：起訖顛倒時，原本 `GenerateReport` 會印出錯誤後返回，`Event` 則完全不檢查，現在建立 `DateRange` 時就會丟 `ArgumentException`，要由建立它的地方（例如接收使用者輸入的那一層）處理

**步驟 2：用 `DateRange` 取代所有地方的資料泥團**

```cs
public class Event
{
    public string Title { get; set; }
    public required DateRange Schedule { get; set; } // required 需要 C# 11 以上

    public void PrintDuration()
    {
        Console.WriteLine($"Event duration: {Schedule.GetDurationInDays()} days.");
    }
}

public class ReportGenerator
{
    public void GenerateReport(string reportType, DateRange period)
    {
        // 不必再驗證，DateRange 建得出來，起訖順序就一定正確
        Console.WriteLine($"Generating '{reportType}' report for {period.StartDate:d} - {period.EndDate:d}");
        // ... 產生報表 ...
    }
}
```

### 重構後的好處

- **概念明確**：「日期區間」在程式碼裡有了實體的對應，意圖更清楚
- **邏輯集中**：驗證、計算天數都在 `DateRange` 裡，好維護也好複用
- **消除重複**：不用再到處重複定義 `startDate`、`endDate`
- **方法簽名更短**：`GenerateReport` 少了一個參數，可讀性更高

## 在 .NET 專案裡

- **換成 `DateRange` 不必開新資料表**：`Event` 如果是 EF Core 實體，用 `ComplexProperty` 就能把 `Schedule` 存成同一張表的兩個欄位，也不用替 `DateRange` 加 ID，但它的屬性只有 `get`，要在設定裡用 `Property` 逐一指定，否則 EF Core 找不到可用的建構子，其他細節見 [Value Object 的持久化](/posts/ddd-entity-value-object/)
- **留意欄位名稱**：預設會變成 `Schedule_StartDate`、`Schedule_EndDate`，既有的表要用 `HasColumnName` 對回原本的欄位
- **連線設定也是一團**：`DbHost`、`DbUser`、`DbPassword` 收成一個設定類別，用 `services.Configure<T>()` 綁定設定檔的區段，再注入 `IOptions<T>`
