---
title: 巨大類別（Large Class）
description: "一個類別戴了太多頂帽子，就會變成人人都怕碰的上帝類別，用 5W1H 拆解 Large Class，再用 C# 員工類別示範 Extract Class 重構"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 3
---

[過長方法](/posts/long-method/)是一個方法太胖，Large Class 則是整個類別太胖，兩者常常一起出現：方法越寫越長，類別也跟著越長越大，最後變成大家口中的「上帝類別」

## What：是什麼？

- **定義**：一個類別包含了過多的欄位、方法或程式碼行數，常被戲稱為「上帝類別」（God Class），因為它好像什麼事都想做
- **核心問題**：類別承擔的職責遠超過一個，嚴重違反「單一職責原則」（Single Responsibility Principle）

## Why：為什麼？

**為什麼會發生（成因）**

- **歷史共業**：類別在專案初期通常很小，隨著功能增加，大家不斷往裡面塞新職責，就慢慢變得臃腫
- **貪圖方便**：在現有類別裡加一個方法，比為新功能開一個新類別省力得多

**為什麼是個問題（壞處）**

- **難以理解與維護**：要搞懂一個巨大類別，得同時記住一大堆屬性和方法，改任何一處都可能牽一髮動全身
- **阻礙複用**：功能緊緊黏在一起，很難把其中一塊抽出來給別人用，最後只好複製貼上，又生出[重複的程式碼](/posts/duplicate-code/)

**為什麼要重視**

1. **拖垮生產力**：讀 Large Class 很耗神，腦袋得先載入大量上下文，開發和除錯都被拖慢
2. **變更的風險與成本變高**：所有功能糾纏在一起，微小的修改都可能引發意料外的副作用，大家不敢動手，改一次的成本也越來越高
3. **妨礙團隊協作**：不同需求的人都得改同一個檔案，Merge Conflict 變成日常
4. **單元測試很難寫**：單元測試的核心是隔離，Large Class 的副作用太多，要 mock 的東西一大堆，test case 也很難設計

## When：何時處理？

- **警覺時機**：發現一個類別戴了太多頂「帽子」、身兼太多職能的時候
- **行動訊號**：
  - 很難用一個簡潔、精確的名詞替這個類別命名
  - 類別裡有一部分欄位只被一小群方法使用，代表它們可能自成一國
  - 只是改一個小功能，卻得先讀懂一大堆不相關的程式碼

## Where：從哪裡下手？

在巨大類別裡，找出可以歸成一組的「高內聚」區塊：

- **職能群組**：一組共同完成某個職責的欄位和方法，是 Extract Class 的最佳對象
- **變異行為**：某些行為有多種實作，或只在特定情況下才用到，可以考慮 Extract Subclass
- **對外介面**：如果類別是對外提供服務的，可以抽出一個介面（Extract Interface），明確定義客戶端能用的操作，把內部複雜度藏起來
- **UI 與資料邏輯**：尤其是 GUI 類別，處理資料的業務邏輯應該和畫面呈現的程式碼分開

## Who：誰該負責？

**團隊裡的每一位開發者**，發現類別正在「發胖」就動手拆，不要繼續往裡面塞

## How：如何解決？

1. **提煉類別（Extract Class）**
   把類別中彼此相關的一組資料和行為，搬到一個新的獨立類別，這是處理 Large Class 最直接的方法
2. **處理變異：提煉子類別（Extract Subclass）**
   部分職責有多種變體時，建立繼承體系，共同的部分留在父類別，變化的部分交給子類別
3. **定義契約：提煉介面（Extract Interface）**
   替類別定義一個只宣告客戶端需要知道的介面，讓客戶端依賴穩定的抽象，而不是龐大又易變的實體類別
4. **UI 的特殊情況：複製被監控資料（Duplicate Observed Data）**
   要把 UI 邏輯和業務邏輯分開時，有時兩邊都得存一份資料，這個手法提供讓兩邊保持同步的策略

**何時可以忽略**

- **行數多，但只有一個修改的理由**：例如一長串欄位對應、一個功能的完整測試，拆開反而要在好幾個檔案之間跳
- **工具產生的程式碼**：下次產生就會被蓋掉，要調整的是產生器的設定

## 實戰：拆開什麼都管的員工類別

`Employee` 一開始很小，後來開始處理所有跟員工有關的事：個人資料、薪資計算、休假管理、報表產生

### 重構前

```cs
public class Employee
{
    // --- 個人資料 ---
    public int Id { get; set; }
    public string Name { get; set; }
    public string Address { get; set; }
    public string PhoneNumber { get; set; }

    // --- 薪資 ---
    public decimal HourlyRate { get; set; }
    public double HoursWorked { get; set; }

    // --- 休假 ---
    public int TotalLeaveDays { get; set; } = 20;
    public int LeaveDaysTaken { get; set; } = 0;

    public decimal CalculatePay()
    {
        // 複雜的薪資計算邏輯...
        return HourlyRate * (decimal)HoursWorked;
    }

    public bool RequestLeave(int days)
    {
        if (GetRemainingLeaveDays() >= days)
        {
            LeaveDaysTaken += days;
            Console.WriteLine($"Leave approved for {days} days.");
            return true;
        }
        Console.WriteLine("Leave request denied. Not enough leave days remaining.");
        return false;
    }

    public int GetRemainingLeaveDays() => TotalLeaveDays - LeaveDaysTaken;

    // --- 報表 ---
    public string GeneratePayReport() => $"Pay Report for {Name}: ${CalculatePay()}";

    public string GetFullAddress() => $"Address: {Address}";
}
```

### 問題點

- **職責過多**：一個類別同時管個人資料、薪資和休假
- **低內聚**：薪資相關的 `CalculatePay`、`GeneratePayReport` 和休假相關的 `RequestLeave` 混在一起
- **難以維護**：改薪資規則時，可能不小心影響到休假邏輯
- **難以單獨使用**：別的地方只需要薪資計算，也得拿整個帶著地址、休假的 `Employee`

### 重構後

用 **Extract Class** 把不同職責拆成各自專注的小類別

**步驟 1：替每個職責建立專屬類別**

```cs
// 只負責個人資料
public class EmployeeInfo
{
    public int Id { get; set; }
    public string Name { get; set; }
    public string Address { get; set; }
    public string PhoneNumber { get; set; }

    public string GetFullAddress() => $"Address: {Address}";
}

// 只處理薪資，時薪和工時跟著搬過來
public class PayrollCalculator
{
    public decimal HourlyRate { get; set; }
    public double HoursWorked { get; set; }

    public decimal CalculatePay() => HourlyRate * (decimal)HoursWorked;

    public string GeneratePayReport(string employeeName)
        => $"Pay Report for {employeeName}: ${CalculatePay()}";
}

// 只處理休假，休假天數跟著搬過來
public class LeaveManager
{
    public int TotalLeaveDays { get; set; } = 20;
    public int LeaveDaysTaken { get; set; } = 0;

    public bool RequestLeave(int days)
    {
        if (GetRemainingLeaveDays() >= days)
        {
            LeaveDaysTaken += days;
            Console.WriteLine($"Leave approved for {days} days.");
            return true;
        }
        Console.WriteLine("Leave request denied. Not enough leave days remaining.");
        return false;
    }

    public int GetRemainingLeaveDays() => TotalLeaveDays - LeaveDaysTaken;
}
```

**步驟 2：讓原本的類別變成門面**

`Employee` 保留原本的名稱和公開成員，內部改成一個門面（Facade），用組合把工作委派給專門的類別，呼叫端不用改：

```cs
public class Employee
{
    private readonly EmployeeInfo _info = new();
    private readonly PayrollCalculator _payroll = new();
    private readonly LeaveManager _leave = new();

    public int Id { get => _info.Id; set => _info.Id = value; }
    public string Name { get => _info.Name; set => _info.Name = value; }
    public string Address { get => _info.Address; set => _info.Address = value; }
    public string PhoneNumber { get => _info.PhoneNumber; set => _info.PhoneNumber = value; }
    public string GetFullAddress() => _info.GetFullAddress();

    public decimal HourlyRate { get => _payroll.HourlyRate; set => _payroll.HourlyRate = value; }
    public double HoursWorked { get => _payroll.HoursWorked; set => _payroll.HoursWorked = value; }
    public decimal CalculatePay() => _payroll.CalculatePay();
    public string GeneratePayReport() => _payroll.GeneratePayReport(Name);

    public int TotalLeaveDays { get => _leave.TotalLeaveDays; set => _leave.TotalLeaveDays = value; }
    public int LeaveDaysTaken { get => _leave.LeaveDaysTaken; set => _leave.LeaveDaysTaken = value; }
    public bool RequestLeave(int days) => _leave.RequestLeave(days);
    public int GetRemainingLeaveDays() => _leave.GetRemainingLeaveDays();
}
```

> `EmployeeInfo` 現在很接近[純資料類別](/posts/data-class/)，在這個階段可以接受，因為它的目的很清楚，等某段行為明顯只跟它的資料有關時，再把行為搬回去也不遲

### 重構後的好處

- **職責清晰**：`PayrollCalculator` 只算薪資，`LeaveManager` 只管休假
- **高內聚**：跟薪資有關的邏輯全部集中在同一個類別
- **易於維護**：稅務規則變了，你很確定只需要改 `PayrollCalculator`
- **可測試性提升**：替 `PayrollCalculator` 寫單元測試只需要時薪和工時，跟地址、休假完全無關

## 在 .NET 專案裡

- **Service 比實體更容易發胖**：`OrderService` 有二十個方法、建構子注入十幾個依賴，這時沒有欄位群組可以參考，改看依賴：只被某幾個方法用到的依賴，就和那幾個方法自成一群，依使用情境拆成獨立的 Service 或 Handler
- **`partial` 不是解法**：它只是把同一個類別拆成好幾個檔案，職責和依賴一個都沒少
- **門面是過渡，不是終點**：新程式碼直接依賴 `PayrollCalculator`，舊的呼叫端逐一搬過去，搬完就刪掉 `Employee` 的轉發成員，不然它會變成[中間人](/posts/middle-man/)
- **類別拆了，資料表不用跟著拆**：`Employee` 如果是 EF Core 實體，拆出來的值可以繼續對應到同一張表的欄位，寫法見 [Value Object 的持久化](/posts/ddd-entity-value-object/)
