---
title: 不完整的程式庫類別（Incomplete Library Class）
description: "第三方函式庫少了一個你需要的方法，又改不了它的原始碼，與其寫滿 Utils，不如用擴充方法或本地包裝，用 5W1H 拆解 Incomplete Library Class"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 11
---

## What：是什麼？

- **定義**：你正在用的第三方函式庫或框架裡，某個類別少了目前業務需要的方法或功能，你卻**沒辦法直接修改**函式庫的原始碼
- **核心問題**：要替一個我們「不擁有」的類別，加上屬於我們自己的行為

## Why：為什麼？

**為什麼會發生（成因）**

函式庫作者沒預料到你的使用情境，或基於某些設計考量刻意不提供你要的功能

**為什麼必須重視**

1. **輔助方法（Helper / Utils）氾濫**：最常見的後果，為了補功能，專案裡長出一堆 `DateUtils`、`StringUtils`，塞滿接收函式庫物件當參數、在外部處理它的靜態方法，本來屬於該物件的行為就四處散落
2. **破壞內聚性與可讀性**：拿到函式庫物件的人，沒辦法直覺知道它還有哪些「隱藏」能力，得先找到、記住那些散落的 `Utils` 類別
3. **容易造成重複**：不同的人需要同一個缺少的功能，很可能各寫各的輔助方法
4. **違反 Tell, Don't Ask**：被迫先向物件「詢問」資料，再在外面處理，而不是直接「告訴」物件去做某件事

## When：何時處理？

- **警覺時機**：發現自己一直在寫某個輔助函式，而它的第一個參數永遠是某個外部函式庫的物件
- **行動訊號**：
  - 心裡冒出「如果 `SomeLibraryClass` 能多一個 `DoSomething()` 就好了」
  - 專案裡出現大量 `...Utils`、`...Helper` 命名的類別

## Where：從哪裡下手？

任何跟外部函式庫或框架互動的程式碼，例如日期時間處理、資料庫存取、UI 元件、第三方 SDK

## Who：誰該負責？

**每一位要整合第三方函式庫的開發者**，補功能之前先看專案裡有沒有人已經補過，並把擴充集中放在一個地方

## How：如何解決？

核心思想是**不改原始碼，替外部類別建立一個「本地的」擴充，讓新方法看起來就像它原生的一樣**

1. **只需要加少量方法：引入外部方法（Introduce Foreign Method）**
   - 在用到它的類別裡自己寫一個方法，第一個參數接收那個函式庫物件，好幾個地方都要用時，再集中到一個靜態類別
   - **在 C# 裡通常寫成擴充方法**（Extension Methods）：呼叫時就像直接在物件上呼叫原生方法，`myDate.IsWeekend()` 比 `DateUtils.IsWeekend(myDate)` 好讀很多
2. **要大幅增加或改變行為：引入本地擴充（Introduce Local Extension）**
   - 需要的不只是幾個小方法，而是要大幅改變和函式庫類別的互動方式時，建立一個新類別把原始類別「包起來」
   - 新類別用**繼承**或**組合**持有原始物件，定義所有需要的新方法，以及想保留的舊方法，用組合時做法類似[轉接器模式](/posts/adapter/)（Adapter）或[裝飾器模式](/posts/decorator/)（Decorator），之後專案只跟這個本地擴充類別打交道
   - 在 .NET 裡很多函式庫類別是 `sealed`，沒辦法繼承，這時組合幾乎是唯一的選擇

**何時可以忽略**

任何對函式庫的擴充都會增加維護成本，函式庫**升級版本**時，內部實作或 API 可能改變，讓你的擴充失效，擴充之前要權衡便利性和之後的維護風險，如果只用到一次，直接寫在呼叫的地方也沒什麼不好

## 實戰一：替 DateTime 加上 IsWeekend

排程系統大量使用 .NET 內建的 `DateTime`，業務邏輯常常要判斷某天是不是週末，但 `DateTime` 沒有 `IsWeekend()`，我們也不可能改 .NET 的原始碼

### 重構前

為了補功能，寫了一個 `DateUtils` 工具類別：

```cs
public static class DateUtils
{
    public static bool IsWeekend(DateTime date)
        => date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday;

    public static DateTime GetFirstDayOfMonth(DateTime date)
        => new DateTime(date.Year, date.Month, 1, 0, 0, 0, date.Kind);
}

public class Scheduler
{
    public void PlanEvent(DateTime eventDate)
    {
        // 程序式的呼叫：Utils.DoSomething(object)
        if (DateUtils.IsWeekend(eventDate))
        {
            Console.WriteLine("活動不能安排在週末！");
            return;
        }

        Console.WriteLine($"活動已安排在 {eventDate:d}");
    }
}
```

### 問題點

- **可發現性差**：拿到 `DateTime` 的人，從 IntelliSense 看不到 `IsWeekend`，得先知道 `DateUtils` 存在
- **可讀性較差**：`DateUtils.IsWeekend(eventDate)` 不如 `eventDate.IsWeekend()` 自然

### 重構後

`DateUtils` 其實已經是 **Introduce Foreign Method** 的寫法，只差 C# 的**擴充方法**語法：在第一個參數前加上 `this`，方法一樣放在 `DateTime` 外面，改善的是可讀性和可發現性

```cs
// 慣例上命名為「被擴充的型別 + Extensions」
public static class DateTimeExtensions
{
    public static bool IsWeekend(this DateTime date)
        => date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday;

    public static DateTime GetFirstDayOfMonth(this DateTime date)
        => new DateTime(date.Year, date.Month, 1, 0, 0, 0, date.Kind);
}
```

`DateUtils` 可以安全刪掉，呼叫端讀起來就像 `DateTime` 原生的方法：

```cs
public class Scheduler
{
    public void PlanEvent(DateTime eventDate)
    {
        if (eventDate.IsWeekend())
        {
            Console.WriteLine("活動不能安排在週末！");
            return;
        }

        Console.WriteLine($"活動已安排在 {eventDate:d}");
    }
}
```

> 較新的 C# 版本（C# 14 起）還加入了 extension members 語法，可以擴充屬性，不過一般的擴充方法已經能涵蓋大部分需求，用之前先確認專案的語言版本

## 實戰二：用本地擴充包住第三方 SDK

假設專案用了一個第三方簡訊 SDK，它的 `SmsClient` 是 `sealed`，只提供最基本的 `Send(string phone, string text)`，而我們的業務每次發送都需要：手機號碼正規化、逾時重試，這已經不是補一兩個擴充方法，而是要改變整個專案和 SDK 互動的方式

### 重構前

這些規則散落在每個發簡訊的地方：

```cs
public class OrderNotifier
{
    private readonly SmsClient _client; // 第三方 SDK

    public OrderNotifier(SmsClient client) => _client = client;

    public void NotifyShipped(string phone, string orderId)
    {
        var normalized = phone.Replace("-", "").Replace(" ", "");
        if (normalized.StartsWith("09")) normalized = "+886" + normalized[1..];

        var text = $"您的訂單 {orderId} 已出貨";
        for (var attempt = 1; attempt <= 3; attempt++)
        {
            try
            {
                _client.Send(normalized, text);
                return;
            }
            catch (TimeoutException) when (attempt < 3)
            {
                // 重試
            }
        }
    }
}
```

### 重構後

用 **Introduce Local Extension**，以組合方式包出一個我們自己的 `SmsGateway`，專案其他地方只跟它互動：

```cs
public class SmsGateway
{
    private const int MaxAttempts = 3;
    private readonly SmsClient _client;

    public SmsGateway(SmsClient client) => _client = client;

    public void Send(string phone, string text)
    {
        SendWithRetry(Normalize(phone), text);
    }

    private static string Normalize(string phone)
    {
        var digits = phone.Replace("-", "").Replace(" ", "");
        return digits.StartsWith("09") ? "+886" + digits[1..] : digits;
    }

    private void SendWithRetry(string to, string text)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                _client.Send(to, text);
                return;
            }
            catch (TimeoutException) when (attempt < MaxAttempts)
            {
                // 逾時才重試，其他例外照常往外拋
            }
        }
    }
}

public class OrderNotifier
{
    private readonly SmsGateway _sms;

    public OrderNotifier(SmsGateway sms) => _sms = sms;

    public void NotifyShipped(string phone, string orderId)
        => _sms.Send(phone, $"您的訂單 {orderId} 已出貨");
}
```

> 逾時不代表沒送出，簡訊可能已經發了，只是回應太慢，重試就會讓客戶收到重複的簡訊，所以要先確認 SDK 支援冪等鍵（idempotency key），或業務能接受重複發送，正式環境也要在每次重試之間加上等待

### 重構後的好處

- **可讀性高**：`eventDate.IsWeekend()`、`_sms.Send(...)` 讀起來都很自然
- **可發現性提升**：在 `DateTime` 變數後面打 `.`，IntelliSense 就會列出 `IsWeekend()` 和 `GetFirstDayOfMonth()`
- **組織性更好**：對外部類別的擴充都集中在 `DateTimeExtensions`、`SmsGateway`，取代四處散落的 `Utils`
- **原始類別保持封閉**：完全沒改函式庫的原始碼，就替它補上了需要的功能
- **隔離升級風險**：SDK 改版時，只需要調整 `SmsGateway` 一個地方

## 在 .NET 專案裡

- **要寫測試或換供應商時，再抽介面**：`OrderNotifier` 現在依賴具體的 `SmsGateway`，測試時沒辦法換成假的，讓它改依賴自己定義的 `ISmsGateway` 就行，同一個情境的完整寫法見[轉接器模式](/posts/adapter/)
- **擴充方法可能默默失效**：函式庫升級後自己加了同名、同參數的方法，重新編譯就會優先呼叫它的版本，你的擴充方法不會報錯，也不會再被呼叫，升級時記得對照更新紀錄
- **EF Core 的查詢條件不認得擴充方法**：`Where(e => e.Date.IsWeekend())` 編譯會過，執行時才丟出無法轉換成 SQL 的例外，擴充方法要用在已經載入的資料上
