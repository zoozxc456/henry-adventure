---
title: 平行繼承體系（Parallel Inheritance Hierarchies）
description: "每新增一個 Xyz 就得再補一個 XyzHandler，兩棵繼承樹像鏡子一樣對應，用 5W1H 拆解 Parallel Inheritance Hierarchies，再用 C# 員工薪資示範把兩棵樹合併"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 14
---

這是[霰彈式修改](/posts/shotgun-surgery/)的一種特殊型態：每次擴充都得在兩棵繼承樹上各動一次手

## What：是什麼？

- **定義**：系統裡有兩個獨立的繼承體系，結構卻像鏡子一樣互相對應，每次替其中一個加子類別，就**必須**替另一個也加一個對應的子類別
- **具體症狀**：有一個 `Vehicle` 繼承體系（`Car`、`Truck`、`Bus`），同時又有一個 `TollCalculator` 繼承體系（`CarTollCalculator`、`TruckTollCalculator`、`BusTollCalculator`）

## Why：為什麼？

**為什麼會發生（成因）**

這種結構在專案初期規模還小的時候，看起來整齊又有條理，但繼承體系越長越大之後，弊病就慢慢浮現，維護成本急速上升

**為什麼必須重視**

1. **違反開閉原則**：最主要的傷害，要**擴充**一種新的 `Motorcycle`，就得同時建立 `Motorcycle` **和** `MotorcycleTollCalculator`，還常常得回頭**修改**把兩棵樹配對起來的那段程式碼
2. **知識重複**（Knowledge Duplication）：繼承體系的結構本身就是一種「知識」，它在兩個地方重複，之後要調整結構就得記得兩邊同步
3. **隱性的高度耦合**：表面上是兩棵獨立的樹，概念上卻緊緊綁在一起，很容易在建立新子類別時，忘了替它補上那個「失散多年的雙胞胎」
4. **錯過更好的設計**：平行繼承體系常常代表兩個體系其實應該**合併成一個**，或用組合（例如一個策略物件）取代其中一棵

## When：何時處理？

- **警覺時機**：發現自己寫程式時都在遵循一套固定的「儀式」
- **行動訊號**：
  - 說出這句話：「好，`Xyz` 建好了，接下來還要去建一個 `XyzHandler`」
  - 類別命名有非常明顯的對應，例如 `Engineer` 和 `EngineerPayCalculator`、`Manager` 和 `ManagerPayCalculator`

## Where：從哪裡下手？

- 檢視整個專案的**類別結構圖**或**檔案目錄結構**
- 找出前綴或後綴相同、繼承結構又相似的類別群組

## Who：誰該負責？

通常要由**熟悉整個架構的人**決定保留哪一棵樹，其他人發現自己又在建立成對的類別時，在 Code Review 提出來

## How：如何解決？

核心思想是**打破其中一個繼承體系，把它的職責合併進另一個**

1. **第一步：建立明確的關聯**
   讓一個體系的實例明確引用另一個體系的實例，例如讓 `CarTollCalculator` 內部持有一個 `Car`
2. **第二步：逐步搬移職責**
   用搬移方法（Move Method）和搬移欄位（Move Field），把不打算保留的那個體系（例如 `TollCalculator`）裡的邏輯和資料，一個一個搬到要保留的那個（例如 `Vehicle`）身上
3. **第三步：刪掉多餘的體系**
   `TollCalculator` 體系的職責都被搬空、無事可做之後，就能把整個體系安全刪除，平行的繼承也就消失了

**何時可以忽略**

- **兩棵樹分屬不同層**：Controller、DTO、ORM 設定和領域物件一一對應，通常是刻意的分層，兩邊變更的原因不同，合併反而會破壞邊界
- **兩個維度各自獨立變化**：兩邊不是一一對應，而是可以任意搭配時，合併會讓子類別數量相乘，這時改用[橋接模式](/posts/bridge/)，讓一邊持有另一邊的介面
- **合併後更難懂**：重構之後程式碼反而更複雜的話，退回原狀接受現況，也是務實的選擇

## 實戰：員工與薪資計算器

人事系統有工程師和經理兩種員工，計薪方式各不相同，於是長出了兩組平行的繼承體系：一組是員工本身，一組是專門算薪水的計算器

### 重構前

<figure class="diagram" tabindex="0"><img src="/diagrams/parallel-inheritance-hierarchies/before-after.svg" alt="重構前有 Employee 和 PayCalculator 兩棵互相對應的繼承樹，Engineer 對應 EngineerPayCalculator，Manager 對應 ManagerPayCalculator，由 PayrollService 用型別判斷手動配對，重構後 PayCalculator 整棵樹被刪除，CalculatePay 搬進 Employee 的各個子類別" width="600" height="576" loading="lazy" decoding="async"><figcaption>重構前兩棵樹一一對應，重構後只剩一棵</figcaption></figure>

第一棵樹：員工

```cs
public abstract class Employee
{
    public string Name { get; set; }
}

public class Engineer : Employee
{
    public int Grade { get; set; } // 工程師職等
}

public class Manager : Employee
{
    public int TeamSize { get; set; } // 團隊人數
}
```

第二棵樹：薪資計算器，和第一棵一一對應

```cs
public abstract class PayCalculator
{
    public abstract decimal CalculatePay();
}

public class EngineerPayCalculator : PayCalculator
{
    private readonly Engineer _engineer;

    public EngineerPayCalculator(Engineer engineer) => _engineer = engineer;

    public override decimal CalculatePay() => 50000 + _engineer.Grade * 5000;
}

public class ManagerPayCalculator : PayCalculator
{
    private readonly Manager _manager;

    public ManagerPayCalculator(Manager manager) => _manager = manager;

    public override decimal CalculatePay() => 80000 + _manager.TeamSize * 1000;
}
```

`PayrollService` 被迫手動把兩棵樹配對起來：

```cs
public class PayrollService
{
    public decimal ProcessPay(Employee employee)
    {
        PayCalculator calculator = employee switch
        {
            Engineer engineer => new EngineerPayCalculator(engineer),
            Manager manager => new ManagerPayCalculator(manager),
            _ => throw new ArgumentException("未知的員工類型"),
        };

        return calculator.CalculatePay();
    }
}
```

### 問題點

- **違反開閉原則**：要加設計師，就得建 `Designer` 和 `DesignerPayCalculator` **兩個類別**，還要回來**修改** `PayrollService` 的型別判斷
- **知識重複**：「員工有哪幾種」這個知識在兩個地方各寫一次
- **高度耦合**：`PayrollService` 認識所有具體的 `Employee` 和 `PayCalculator` 子類別，知道得太多了
- **職責放錯地方**：「怎麼算自己的薪水」本來就該是 `Employee` 自己的事

### 重構後

用 **Move Method** 把計薪職責搬回 `Employee` 體系，`PayCalculator` 整棵樹就可以刪掉

**步驟 1：在 `Employee` 定義抽象的計薪方法**

```cs
public abstract class Employee
{
    public string Name { get; set; }

    // 契約：每一種員工都必須知道怎麼算自己的薪水
    public abstract decimal CalculatePay();
}
```

**步驟 2：把計算邏輯搬進各個子類別**

```cs
public class Engineer : Employee
{
    public int Grade { get; set; }

    public override decimal CalculatePay() => 50000 + Grade * 5000;
}

public class Manager : Employee
{
    public int TeamSize { get; set; }

    public override decimal CalculatePay() => 80000 + TeamSize * 1000;
}
```

**步驟 3：客戶端只用多型**

```cs
public class PayrollService
{
    // 不在乎是 Engineer 還是 Manager，只管叫它算薪水
    public decimal ProcessPay(Employee employee) => employee.CalculatePay();
}
```

### 重構後的好處

- **符合開閉原則**：新增設計師**只要新增一個 `Designer` 類別**並實作 `CalculatePay`，`PayrollService` **完全不用改**
- **消除重複**：`PayCalculator` 整個體系消失，繼承結構的知識不再重複
- **降低耦合**：`PayrollService` 只依賴抽象的 `Employee`
- **職責回歸、內聚性高**：員工自己處理自己的核心業務，這才是物件導向

> 如果計薪規則很複雜、或會在執行期切換（例如同一個人換了合約類型），把它整個搬進 `Employee` 不一定最好，這時可以讓 `Employee` 組合一個[計薪策略](/posts/strategy/)（Strategy），重點是只保留一棵會跟著業務長大的繼承樹

## 在 .NET 專案裡

- **計薪要查資料庫時，不要把服務注入 `Employee`**：先由 `PayrollService` 查好稅率之類的資料，再當成 `CalculatePay` 的參數傳進去，如果需要的外部資料很多，保留獨立的計算器反而比較乾淨
- **兩棵樹必須留著時，用測試防漏**：寫一個測試，用反射列出 `Employee` 的所有子類別，檢查每一個都有對應的計算器，忘了補就會在 CI 失敗，而不是在發薪日
- **命令和 Handler 成對出現不算**：[命令模式](/posts/command/)用「資料加 Handler」的寫法時，一個命令配一個 Handler 是固定的約定，沒有兩棵需要手動配對的繼承樹
