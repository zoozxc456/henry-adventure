---
title: 原始型別執念（Primitive Obsession）
description: "電話用 string、金額用 decimal、狀態用 int 常數，看似省事卻讓規則四處散落，用 5W1H 拆解 Primitive Obsession，再用 C# record 把概念收進 Value Object"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 4
---

## What：是什麼？

- **定義**：過度使用語言內建的原始型別（`int`、`string`、陣列等）來表示有業務意義的概念，而不是替這個概念建立一個小物件（Value Object）
- **具體症狀**：
  - 用 `string` 表示電話號碼、Email、郵遞區號
  - 用 `int` 或 `double` 表示金錢、重量、溫度
  - 用一堆常數（`USER_ADMIN_ROLE = 1`、`USER_GUEST_ROLE = 2`）代表某種狀態或類型
  - 用陣列或 `Dictionary` 拼出一個複雜的資料結構，再用字串常數當索引鍵

## Why：為什麼？

**為什麼會發生（成因）**

- **貪圖一時輕鬆**：直接開一個 `int` 或 `string` 欄位，比特地寫一個新類別快太多了
- **「就只是個資料」的迷思**：覺得只是要個地方存值，忽略了這些值背後其實藏著規則和行為

**為什麼必須重視**

1. **業務邏輯四處散落**：電話號碼不只是字串，它有格式驗證、區碼、分機，只用 `string` 表示，這些驗證就會散在每個用到它的地方，規則一改就得全專案找一遍
2. **程式碼意圖不明**：`Charge(double price, string currency)` 收的是 USD 還是 TWD？寫成 `Charge(Money amount)`，幣別和數值都由 `Money` 自己負責，意圖一目了然
3. **失去型別系統的保護**：方法同時要 `userId` 和 `orderId`，兩個都是 `int` 的話，傳反了編譯器也不會發現，換成 `UserId` 和 `OrderId` 兩個型別，這種錯誤在編譯階段就被擋下
4. **助長重複程式碼**：驗證、格式化這些行為沒有物件可以依附，只好到處複製貼上

## When：何時處理？

- **警覺時機**：程式碼裡開始出現「魔術數字」或「魔術字串」的時候
- **行動訊號**：
  - 好幾個原始型別變數總是一起傳遞，例如 `startDate`、`endDate`（這時通常也是[資料泥團](/posts/data-clumps/)）
  - 需要對某個原始型別變數做格式或有效性驗證
  - 拿常數當 `if/else` 或 `switch` 的判斷條件
  - 類別裡有一大堆代表各種設定的 `int` 或 `bool` 欄位

## Where：從哪裡下手？

- **類別欄位**：有沒有邏輯上可以歸成一組的原始型別欄位
- **方法參數**：參數列表是不是一長串原始型別
- **陣列與常數**：有沒有用常數模擬「類型代碼」，或用索引區分不同意義資料的陣列

## Who：誰該負責？

**每一位開發者**，替欄位選型別時多想一步：這個值有沒有自己的規則，會不會和別的值搞混

## How：如何解決？

核心思想是**用一個有意義的物件，把零散的原始型別封裝起來**

1. **以物件取代資料值（Replace Data Value with Object）**
   最主要的手段，把原始型別欄位和跟它有關的行為一起封裝進新類別，例如用 `Money` 取代 `double price`
2. **引入參數物件（Introduce Parameter Object）**
   多個原始型別參數總是一起出現，就把它們包成參數物件，例如 `(startDate, endDate)` 變成 `DateRange`
3. **以類別、子類別或狀態模式取代類型代碼（Replace Type Code with Class / Subclasses / State）**
   不要用 `1`、`2`、`3` 表示狀態，代碼只是標記、沒有各自的行為時，用 `enum` 或小類別就夠，行為會隨類型不同，才改用繼承或 State / Strategy 這類組合方式，延伸閱讀可以看 [Switch 陳述式](/posts/switch-statements/)
4. **以物件取代陣列（Replace Array with Object）**
   陣列的不同索引放著不同意義的資料，代表它其實在模擬一個物件，就建立一個類別，用命名良好的欄位取代曖昧的索引

**何時可以忽略**

- **沒有規則要守，也不會和別的值搞混**：備註、標題這類自由文字用 `string` 就好，包一層只會多出一個[懶惰的類別](/posts/lazy-class/)
- **系統邊界上的 DTO**：API 的 Request、Response 維持原始型別，進到領域模型時再轉成 Value Object

> 在 DDD 的語言裡，這些小物件就是 Value Object，資料庫對應、JSON 轉換、`with` 繞過驗證這幾個實作上的坑，整理在 [Entity 與 Value Object](/posts/ddd-entity-value-object/)

## 實戰：替客戶資料建立 Value Object

客戶管理系統裡有個 `Customer`，要存電話、Email 和帳戶餘額，初期很自然地直接用了 `string` 和 `decimal`

### 重構前

`Customer` 只是一個被動的資料袋，驗證和操作邏輯全散在外面的 `CustomerService`：

```cs
public class Customer
{
    public int Id { get; set; }
    public string Name { get; set; }
    public string PhoneNumber { get; set; }      // 用 string 表示電話
    public string Email { get; set; }            // 用 string 表示 Email
    public decimal AccountBalance { get; set; }  // 用 decimal 表示餘額，沒有幣別
}

public class CustomerService
{
    public void ContactCustomer(Customer customer)
    {
        // Email 驗證被迫寫在這裡
        if (!string.IsNullOrEmpty(customer.Email) && customer.Email.Contains("@"))
        {
            Console.WriteLine($"正在向 {customer.Email} 發送郵件...");
        }

        // 電話驗證也寫在這裡
        if (!string.IsNullOrEmpty(customer.PhoneNumber) && customer.PhoneNumber.Length == 10)
        {
            Console.WriteLine($"正在撥打電話給 {customer.PhoneNumber}...");
        }
    }

    public void AddCredit(Customer customer, decimal amount)
    {
        // 直接對 decimal 加減，沒有幣別概念
        customer.AccountBalance += amount;
        Console.WriteLine($"為 {customer.Name} 增加 {amount:C}，新餘額: {customer.AccountBalance:C}");
    }
}
```

### 問題點

- **邏輯散落各處**：Email 和電話的驗證寫在 `CustomerService`，別的地方也要驗證就只能複製貼上
- **缺乏型別安全**：電話和 Email 都是 `string`，把 Email 傳給要電話的方法，編譯器完全不會攔
- **意圖不明確**：`decimal AccountBalance` 是 100 元台幣還是 100 美金？看不出來
- **資料與行為分離**：`Customer` 自己沒有任何能力，違反物件導向最核心的封裝

### 重構後

用 **Replace Data Value with Object**，替電話、Email、金額建立專屬的 Value Object

**步驟 1：建立 Value Object，把規則封裝進去**

```cs
public record EmailAddress
{
    public string Value { get; }

    public EmailAddress(string value)
    {
        // 驗證放在建構子，不符合規則的物件建立不出來
        if (string.IsNullOrEmpty(value) || !value.Contains('@'))
            throw new ArgumentException("無效的 Email 格式");

        Value = value;
    }
}

public record PhoneNumber
{
    public string Value { get; }

    public PhoneNumber(string value)
    {
        if (string.IsNullOrEmpty(value) || value.Length != 10 || !value.All(char.IsAsciiDigit))
            throw new ArgumentException("電話號碼必須是 10 碼數字");

        Value = value;
    }
}

public record Money(decimal Amount, string Currency)
{
    // 行為跟著資料走
    public Money Add(Money other)
    {
        if (Currency != other.Currency)
            throw new InvalidOperationException("不同幣別無法相加");

        return new Money(Amount + other.Amount, Currency);
    }
}
```

這裡刻意改變了驗證的行為：格式不對的 Email 或電話，原本是聯絡客戶時默默略過，現在建立物件時就丟例外，電話也從只檢查長度，變成必須是 10 碼數字（`char.IsAsciiDigit` 需要 .NET 7 以上）

**步驟 2：在 `Customer` 裡用新物件取代原始型別**

```cs
public class Customer
{
    public int Id { get; set; }
    public string Name { get; set; }
    public PhoneNumber? PhoneNumber { get; set; } // null 代表客戶沒留電話
    public EmailAddress? Email { get; set; }      // null 代表客戶沒留 Email
    public Money AccountBalance { get; set; } = new(0, "TWD");

    // 行為可以直接放在這裡
    public void AddCredit(Money amount)
    {
        AccountBalance = AccountBalance.Add(amount);
    }
}
```

**步驟 3：簡化 `CustomerService`**

```cs
public class CustomerService
{
    public void ContactCustomer(Customer customer)
    {
        // 只判斷客戶有沒有留資料，格式已經由 EmailAddress 和 PhoneNumber 檢查過
        if (customer.Email is not null)
            Console.WriteLine($"正在向 {customer.Email.Value} 發送郵件...");

        if (customer.PhoneNumber is not null)
            Console.WriteLine($"正在撥打電話給 {customer.PhoneNumber.Value}...");
    }

    public void AddCredit(Customer customer, Money amount)
    {
        // 請 Customer 自己處理，而不是在外面改它的資料
        customer.AddCredit(amount);
        var balance = customer.AccountBalance;
        Console.WriteLine($"為 {customer.Name} 增加 {amount.Amount} {amount.Currency}，新餘額: {balance.Amount} {balance.Currency}");
    }
}
```

### 重構後的好處

- **邏輯集中**：電話、Email 的驗證各自待在自己的類別，不再散落
- **型別更安全**：`PhoneNumber` 和 `EmailAddress` 是不同型別，混用會直接編譯失敗
- **更有表達力**：`Money` 清楚表達了金額和幣別，`customer.AddCredit(amount)` 也比 `customer.AccountBalance += amount` 好懂
- **模型更豐富**：`Customer` 不再是貧血的資料袋，有了自己的領域物件和行為

## 在 .NET 專案裡

- **先處理舊資料，再換型別**：EF Core 用 `HasConversion` 讀回 `PhoneNumber` 時也會跑建構子，只要有一筆舊電話不合規則，整個查詢就丟例外，同一頁的其他客戶也讀不出來，上線前先查出有幾筆不合格並清理完，清不完就替讀取端留一個不驗證的入口
- **JSON 的形狀會變**：`EmailAddress` 直接放進 API 回應，會從 `"a@b.com"` 變成 `{ "value": "a@b.com" }`，前端跟著壞掉，要加 `JsonConverter`，或在 DTO 裡維持 `string`
- **使用者輸入要先驗證再建立物件**：Request 直接用 `EmailAddress` 接，格式不對時建構子丟的 `ArgumentException` 會變成 500，先在 DTO 用 `string` 接並檢查，才能回傳看得懂的 400
