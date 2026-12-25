---
title: Switch 陳述式（Switch Statements）
description: "每多一種類型就要回頭改一次 switch，這是在用條件判斷模擬多型，用 5W1H 拆解 Switch Statements，再用 C# 薪資計算示範 Replace Conditional with Polymorphism"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 7
---

## What：是什麼？

- **定義**：程式碼裡有複雜的 `switch` 或一長串 `if-else-if`，尤其是**同一個判斷重複出現在好幾個地方**
- **核心問題**：
  - 破壞物件導向設計的**開閉原則**（Open/Closed Principle）
  - 每次擴充新功能（多一個 `case`）都得回頭修改已經穩定的程式碼，更糟的是，同一份判斷邏輯常常重複散落在系統各處，變成維護上的災難

## Why：為什麼？

**為什麼會發生（成因）**

- 用 `switch` 處理有限、離散的幾種情況，是很直覺、很線性的解題方式
- 物件導向觀念還不夠熟時，會用 `switch` 來「模擬」多型（Polymorphism），而不是直接用多型

**為什麼必須重視**

1. **違反開閉原則**：開閉原則主張「對擴充開放，對修改關閉」，`switch` 剛好相反，每多一種會員等級、一種支付方式，就得**回頭修改**每一個現存的 `switch`，在穩定的程式碼裡引入新 Bug 的風險也跟著上升
2. **邏輯重複又散落**：同一個判斷常常分散在系統各處，例如一個地方用 `switch` 算薪水，另一個地方用 `switch` 算休假天數，兩者都依賴「員工類型」，新增一種類型時得大海撈針找出所有相關的 `switch`，很容易漏改（這也是[霰彈式修改](/posts/shotgun-surgery/)的常見來源）
3. **掩蓋了多型的缺席**：依類型決定行為的 `switch` 如果一再重複，往往代表你**錯過了使用多型的機會**，可以把每個 `case` 的邏輯放到各自的子類別，讓多型在執行期自動選出正確的行為
4. **讓方法或類別變臃腫**：複雜的 `switch` 會讓所在的方法變成[過長方法](/posts/long-method/)，集中太多業務邏輯

## When：何時處理？

- **警覺時機**：看到同一個類型或狀態的 `switch`、`if-else-if` 出現第二次，就該停下來想一想
- **行動訊號**：
  - 為了加新功能，必須去改一個既有的 `switch`
  - 系統裡有好幾個 `switch` 在判斷同一件事
  - 每個 `case` 區塊裡都有相當複雜的邏輯

## Where：從哪裡下手？

依據「物件類型」或「狀態」做判斷的 `switch` 或 `if-else-if`，特別是**在好幾個地方重複**的那些

## Who：誰該負責？

**每一位開發者**，要在同一種判斷第二次出現時停下來，審查的人也要分得出哪些 `switch` 該留、哪些該拆

## How：如何解決？

核心思想是**以多型取代條件式**（Replace Conditional with Polymorphism）

1. **準備工作**：先用提煉方法（Extract Method）和搬移方法（Move Method），把 `switch` 的邏輯獨立出來，放到它應該歸屬的類別
2. **建立多型結構**：如果 `switch` 判斷的是類型代碼：
   - **以子類別取代類型代碼**（Replace Type Code with Subclasses）：最經典的做法，每個 `case` 對應一個子類別
   - **以狀態或策略模式取代類型代碼**（Replace Type Code with State/Strategy）：物件的「類型」會在執行期改變，或想避開繼承時，這個做法更有彈性，前者看[狀態模式](/posts/state/)，後者看[策略模式](/posts/strategy/)
3. **套用多型**：結構建好之後，用 Replace Conditional with Polymorphism 把各 `case` 的邏輯分到子類別的對應方法，再刪掉原本的 `switch`
4. **其他情況**：
   - `switch` 只是用不同參數呼叫同一個方法：改用**以明確方法取代參數**（Replace Parameter with Explicit Methods）
   - 某個分支只是在處理 `null`：考慮**引入 Null 物件**（Introduce Null Object）

**何時可以忽略**

- `switch` 只出現一次，邏輯也很簡單，沒有複雜行為
- 類型幾乎固定、反而常常新增操作：用多型的話，每多一種操作就要改每個子類別，集中寫在 `switch` 裡更好改，[訪問者模式](/posts/visitor/)那篇有用模式比對的寫法
- `switch` 用在**工廠模式**（Factory Pattern）裡，唯一職責就是依類型建立對應的物件，這樣整個系統只會有一個 `switch`，而且它就待在該待的地方

## 實戰：依員工類型計算薪水

人事薪資系統要依員工類型（全職、兼職、約聘）計算薪水，每種類型的規則都不一樣，這裡假設員工類型建立後就不會變，如果會變（例如約聘轉正職），就該照上面說的改用 State / Strategy

### 重構前

`Employee` 是純資料類別，靠 `enum` 區分類型，計算邏輯全擠在一個 `switch`：

```cs
public enum EmployeeType
{
    FullTime,
    PartTime,
    Contractor
}

public class Employee
{
    public string Name { get; set; }
    public EmployeeType Type { get; set; }
    public decimal MonthlySalary { get; set; } // 全職才用得到
    public decimal HourlyRate { get; set; }    // 兼職才用得到
    public double HoursWorked { get; set; }    // 兼職才用得到
    public decimal ProjectFee { get; set; }    // 約聘才用得到
}

public class PayrollService
{
    public decimal CalculatePay(Employee employee)
    {
        switch (employee.Type)
        {
            case EmployeeType.FullTime:
                return employee.MonthlySalary;

            case EmployeeType.PartTime:
                return employee.HourlyRate * (decimal)employee.HoursWorked;

            case EmployeeType.Contractor:
                return employee.ProjectFee;

            default:
                throw new ArgumentException("無效的員工類型");
        }
    }

    public void ProcessPayment(Employee employee)
    {
        var pay = CalculatePay(employee);

        Console.WriteLine($"正在處理 {employee.Name} 的薪資，金額: {pay:C}");
        // ... 後續的支付邏輯 ...
    }
}
```

### 問題點

- **違反開閉原則**：之後多一種「實習生」，就**必須**回來改 `PayrollService`，在 `switch` 裡加一個 `case`
- **邏輯集中又臃腫**：所有類型的計算都在同一個方法裡，類型一多、規則一複雜，方法就會爆炸
- **容易重複**：計算獎金時也要依類型分流，很可能又長出一個幾乎一樣的 `switch`
- **程序式思維**：完全沒用到物件導向最強大的多型

> 順帶一提，`Employee` 那些「只有某種類型才用得到」的欄位，也是[暫時欄位](/posts/temporary-field/)的親戚

### 重構後

用 **Replace Conditional with Polymorphism**，把每個 `case` 搬進各自的子類別

**步驟 1：建立抽象父類別和各類型的子類別**

```cs
public abstract class Employee
{
    public string Name { get; }

    protected Employee(string name) => Name = name;

    public abstract decimal CalculatePay();
}

public class FullTimeEmployee : Employee
{
    private readonly decimal _monthlySalary;

    public FullTimeEmployee(string name, decimal monthlySalary) : base(name)
        => _monthlySalary = monthlySalary;

    public override decimal CalculatePay() => _monthlySalary;
}

public class PartTimeEmployee : Employee
{
    private readonly decimal _hourlyRate;
    private readonly double _hoursWorked;

    public PartTimeEmployee(string name, decimal hourlyRate, double hoursWorked) : base(name)
    {
        _hourlyRate = hourlyRate;
        _hoursWorked = hoursWorked;
    }

    public override decimal CalculatePay() => _hourlyRate * (decimal)_hoursWorked;
}

public class ContractorEmployee : Employee
{
    private readonly decimal _projectFee;

    public ContractorEmployee(string name, decimal projectFee) : base(name)
        => _projectFee = projectFee;

    public override decimal CalculatePay() => _projectFee;
}
```

**步驟 2：拿掉 `switch`，改用多型**

`PayrollService` 不用再知道員工是哪一種，只要呼叫共通的 `CalculatePay()`：

```cs
public class PayrollService
{
    public void ProcessPayment(Employee employee)
    {
        // 整個 switch 被這一行多型呼叫取代
        var pay = employee.CalculatePay();

        Console.WriteLine($"正在處理 {employee.Name} 的薪資，金額: {pay:C}");
        // ... 後續的支付邏輯 ...
    }
}
```

### 重構後的好處

- **符合開閉原則**：要加實習生，新增一個 `InternEmployee` 就好，`PayrollService` **完全不用改**
- **職責分散且單一**：每種員工的計算邏輯都封裝在自己的類別
- **程式碼更簡潔**：巨大的 `switch` 消失了，`PayrollService` 變得單純又穩定
- **真正的物件導向**：讓多型做它最擅長的事

## 在 .NET 專案裡

- **每個 `case` 只有一行公式**：不必開一整組子類別，用字典把類型對應到委派就夠了，寫法見[策略模式](/posts/strategy/)的「現代 C#」一節
- **從資料庫讀出來要變成哪個子類別**：EF Core 的繼承對應會在表裡多存一個鑑別欄位，讀出來就是正確的 `PartTimeEmployee`，不過範例裡的 `private readonly` 欄位和只有 `get` 的 `Name` 不會自動對應，要在設定裡指定，沒有用 ORM 的話，就把唯一的 `switch` 留在工廠裡
- **決定保留 `switch` 時，讓編譯器幫忙檢查**：改寫成 `switch` 運算式並且不寫 `_`，漏掉一個 `enum` 值就會出現警告 CS8509，可以在 `.editorconfig` 調成錯誤，就算全部列齊，編譯器仍會用 CS8524 提醒有未命名的數值，這個可以另外關掉
- **前端也有同樣的問題**：TypeScript 用判別聯合加 `never` 檢查，漏掉的分支在編譯時就會報錯，見[型別收窄](/posts/ts-narrowing-unions/)
