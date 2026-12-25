---
title: 中間人（Middle Man）
description: "一個類別的方法全都只是一行轉發，它就是公司裡只會轉接電話的總機，用 5W1H 拆解 Middle Man，說清楚它和 Proxy、Facade 的差別，再用 C# 示範 Remove Middle Man"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 24
---

這是系列的最後一個壞味道，剛好也是[訊息鏈](/posts/message-chains/)的反面：一個是藏得太少，一個是藏得太多

## What：是什麼？

- **定義**：一個類別幾乎沒有任何實質的邏輯或行為，大部分（甚至全部）方法都只是把請求**轉發**（delegate）給另一個類別，就像公司的總機或傳話筒，只負責接電話然後轉接，自己不解決任何問題
- **核心問題**：這個類別的存在是多餘的，它多加了一層不必要的間接，讓系統結構比實際需要的更複雜

## Why：為什麼？

**為什麼會發生（成因）**

- **過度重構的副作用**：最常見的原因，處理訊息鏈時用 Hide Delegate 做過頭，結果這個類別除了轉發什麼都不做
- **職責逐漸流失**：類別一開始有很多有用的功能，經過多次重構，職責慢慢被搬到別的類別，最後只剩一個空殼

**為什麼必須重視**

1. **無謂地增加程式碼和複雜度**：多一個類別就多一個要理解、要維護的檔案，中間人沒有提供實質價值，卻一樣增加系統的複雜度
2. **降低可讀性與可追蹤性**：追一個功能時，你期待每次呼叫都更接近核心邏輯，中間人卻像一團迷霧，讓你多繞一步路才看得到真相
3. **浪費心智與時間**：除錯或加新功能時，中間人只是干擾項
4. **它本身就是一種「懶惰」**：某種意義上，中間人是[懶惰的類別](/posts/lazy-class/)的變體，沒有盡到一個類別應盡的職責

## When：何時處理？

- **警覺時機**：打開一個類別，發現大部分方法都只有一行，內容都是呼叫另一個物件的同名方法
- **行動訊號**：
  - 問自己「這個類別到底做了什麼？」，答案是「它只是呼叫了另一個類別」
  - 一個類別的介面幾乎完全複製了另一個類別的介面

## Where：從哪裡下手？

- 為了「解耦」而建立的服務層或門面層（Facade），檢查它們是真的增加了價值，還是單純在轉發
- 經歷過大量 Hide Delegate 重構的程式碼周邊

## Who：誰該負責？

**每一位開發者**，追程式碼時發現某一層什麼都沒做，就提出來討論它該不該留

## How：如何解決？

核心思想是**繞過中間人，讓呼叫端直接和真正做事的物件溝通**

1. **主要手段：移除中間人（Remove Middle Man）**
   修改所有呼叫中間人的地方，讓它們直接取得並呼叫真正做事的物件，完成後刪掉多餘的轉發方法，如果整個類別都空了，就把類別也刪掉
2. **只有少數幾個轉發：內聯方法（Inline Method）**
   如果只是幾個方法在轉發，直接把呼叫端改成呼叫目標物件就好，不必大動干戈

**何時可以忽略**

中間人並不總是壞事，以下情況是刻意且必要的設計：

- **為了隔離依賴**：刻意建立一層，隔開系統的兩個模組，避免它們直接依賴彼此，例如 DDD 裡的[防腐層](/posts/adapter/)（Anti-Corruption Layer）
- **特定的設計模式**：很多模式本來就會產生中間人
  - [**代理模式**](/posts/proxy/)（Proxy）：控制對真實物件的存取，例如延遲載入、權限檢查、快取
  - [**裝飾器模式**](/posts/decorator/)（Decorator）：不改原物件，動態替它增加功能，例如在 Repository 外面包一層記錄 log
  - [**門面模式**](/posts/facade/)（Facade）：替複雜的子系統提供單一、簡化的介面

這些中間人都承擔了實際的職責（存取控制、功能擴充、簡化介面），判斷的關鍵是：**這一層有沒有加上自己的東西**，只有純轉發的才是壞味道

## 實戰：只會轉發部門資訊的經理

組織管理系統裡有 `Department` 存部門資料和相關邏輯，每個部門有一位 `Manager`，報表服務手上拿的是 `Manager`，但它真正需要的資訊都在 `Department` 裡

### 重構前

`Manager` 自己幾乎沒有功能，公開方法全都是在轉發給內部的 `_department`：

```cs
public class Department
{
    public string Name { get; set; }
    public int EmployeeCount { get; set; }
    public decimal Budget { get; set; }

    public string GetSummary() => $"部門: {Name}, 員工數: {EmployeeCount}, 預算: {Budget:C}";
}

public class Manager
{
    private readonly Department _department;

    public Manager(string name, Department department)
    {
        Name = name;
        _department = department;
    }

    public string Name { get; }

    // 每一個都只是轉發
    public string GetDepartmentName() => _department.Name;
    public int GetDepartmentEmployeeCount() => _department.EmployeeCount;
    public decimal GetDepartmentBudget() => _department.Budget;
    public string GetDepartmentSummary() => _department.GetSummary();
}

public class ReportService
{
    public void PrintManagerReport(Manager manager)
    {
        Console.WriteLine($"經理姓名: {manager.Name}");
        Console.WriteLine($"所屬部門: {manager.GetDepartmentName()}");
        Console.WriteLine($"部門人數: {manager.GetDepartmentEmployeeCount()}");
    }
}
```

### 問題點

- **不必要的複雜度**：追程式碼時，得多跳一次才找得到真正實作的地方
- **程式碼臃腫**：`Department` 每多一個公開成員，`Manager` 就可能要跟著多一個轉發方法
- **維護成本高**：`Department` 的介面一變，`Manager` 也得同步修改
- **掩蓋真實的依賴**：`ReportService` 看起來只依賴 `Manager`，實際上它要的是 `Department` 的資料

### 重構後

用 **Remove Middle Man**，讓呼叫端直接和 `Department` 溝通

**步驟 1：讓中間人直接交出真正做事的物件**

```cs
public class Manager
{
    public Manager(string name, Department department)
    {
        Name = name;
        Department = department;
    }

    public string Name { get; }
    public Department Department { get; }
}
```

**步驟 2：呼叫端繞過中間人**

```cs
public class ReportService
{
    public void PrintManagerReport(Manager manager)
    {
        var department = manager.Department;

        Console.WriteLine($"經理姓名: {manager.Name}");
        Console.WriteLine($"所屬部門: {department.Name}");
        Console.WriteLine($"部門人數: {department.EmployeeCount}");
    }
}
```

**步驟 3：刪掉多餘的轉發方法**

確認所有呼叫端都改完之後，`GetDepartmentName()` 這些轉發方法就成了[無用的程式碼](/posts/dead-code/)，可以安全刪除，`Manager` 只留下屬於它自己的職責，例如之後的 `ApproveExpense()`

> 注意 `manager.Department.Name` 又變回一條短短的鏈了，這正是訊息鏈和中間人之間的拉扯：鏈短而且穩定，就讓呼叫端直接走過去，鏈很長、或結構常常在變，才值得在中間加一層委派，沒有一勞永逸的答案，只有依情況權衡

### 重構後的好處

- **程式碼更精簡**：一堆不必要的轉發方法消失了
- **降低維護成本**：`Department` 新增成員時，不必再同步修改 `Manager`
- **依賴更透明**：一眼就看得出 `ReportService` 需要的資料來自 `Department`
- **執行路徑更直接**：少一次跳轉，效能差異微乎其微，但讀程式的人少繞一步路

## 在 .NET 專案裡

- **Controller、Service、Repository 每層只有一行轉呼叫**：先看 Service 這一層有沒有放交易、權限或驗證，有就留著，整層都沒有的話，讓 Controller 直接用下一層也可以，重點是團隊先約定好，不要每個 PR 重新爭論一次
- **交出 `Department` 之前先收好 setter**：範例的 `Department` 屬性都能公開寫入，呼叫端拿到物件後就能直接改 `Budget`，改成 `private set`，或只交出唯讀的介面

## 系列回顧

23 種壞味道到這裡全部走完了，回頭看會發現它們反覆指向同幾件事：**資料和行為要待在一起、每個類別只有一個改變的理由、不要為了不存在的未來付出代價**，5W1H 的六個問題，最後都是在幫你檢查這幾件事有沒有做到

平常可以讓靜態分析工具先抓機械式的問題（例如[無用的程式碼](/posts/dead-code/)那篇的 .NET 分析器），Code Review 時用同一套壞味道名稱溝通，看到就小步重構，不要等到累積成大工程，手上的程式碼沒有測試的話，先讀最後一篇[動手重構之前](/posts/refactoring-safely/)，想從頭複習可以回到[系列目錄](/posts/code-smells-5w1h/)
