---
title: 樣板方法模式（Template Method）
description: "CSV、Excel、JSON 三種匯入器的流程幾乎一樣，主要差在解析那一步，卻各寫了一份，用 5W1H 拆解 Template Method：在基底類別固定流程，把會變的步驟留給子類別，對照 BackgroundService 與 ASP.NET Core 的 Handler"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 22
---

如果一段流程的骨架永遠一樣，只有其中一兩步會因情況而異，最直覺的做法是複製貼上再改那幾行，Template Method 給了另一個答案：把骨架寫在基底類別，把會變的步驟宣告成可覆寫的方法，子類別只填空，它也是 .NET 框架裡很常見的擴充方式，只是現代 C# 有更輕的替代品

## What：是什麼？

- **定義**：一種行為型模式，在基底類別定義一個演算法的骨架，把其中某些步驟延遲到子類別實作，子類別可以在不改變演算法結構的前提下，重新定義其中的特定步驟
- **核心本質**：用繼承來重用流程，流程的「順序」由基底類別掌控，子類別只能決定「某一步怎麼做」
- **兩個角色**：Abstract Class（定義樣板方法，也就是固定流程的那個方法，以及一組抽象或可覆寫的步驟）、Concrete Class（覆寫其中的步驟）

這個模式有一個好記的說法：**好萊塢原則**，「別打電話給我們，我們會打給你」，子類別不呼叫流程，流程呼叫子類別

## Why：為什麼？

**為什麼會發生（成因）**

- **多個類別做的事步驟相同**：匯入資料都是「讀檔、解析、驗證、寫入、回報」
- **複製貼上最快**：每多一種格式，就複製一份整個流程再改解析的部分

**為什麼是個問題（壞處）**

- **重複的程式碼**：驗證和寫入的邏輯，在三個類別裡各寫了一份，而且慢慢長得不一樣
- **修一個 bug 要修三次**：寫入的方式改了，漏掉其中一個匯入器
- **流程被偷偷改掉**：有人在某個匯入器裡跳過了驗證，沒有任何機制擋住

**為什麼要用 Template Method**

- **共用的流程只有一份**：修改和除錯都在同一個地方
- **控制擴充點**：子類別只能在你開放的地方客製，不能破壞整體流程

## When：何時使用？

- **有幾個類別的流程相同，只在其中幾步不同**
- **想讓框架的使用者擴充某幾個步驟**，但不想讓他們動整體流程
- **不該使用**：不同的類別之間沒有「是一種」的關係，只是剛好流程相似，這時組合通常比繼承好，下面會講

## Where：從哪裡下手？

- **名字只差一個詞的類別**：`CsvImporter`、`ExcelImporter`、`JsonImporter`
- **複製貼上的痕跡**：兩個方法 80% 的程式碼一模一樣，差在中間幾行
- **框架型的程式碼**：你在寫給團隊其他人擴充的基底類別，例如批次工作、報表產生器、驗證器

## Who：誰該負責？

**基底類別的作者**決定哪些步驟開放覆寫，並寫清楚每一步的契約，**子類別的作者**只實作自己負責的步驟，不偷偷改變流程

## How：如何實作？

1. **找出共同的流程**：把幾個類別並排，標出相同和不同的部分
2. **在基底類別寫出樣板方法**：依序呼叫各個步驟
3. **把會變的步驟抽成抽象方法**：必須實作的步驟用 `abstract`
4. **把可選的步驟做成 `virtual` 的 Hook**：預設什麼都不做，子類別需要時才覆寫

## 實戰：資料匯入

### 使用前：每種格式各寫一份

```cs
public class CsvProductImporter(IProductRepository products, ILogger<CsvProductImporter> logger)
{
    public async Task ImportAsync(Stream file, CancellationToken ct)
    {
        var rows = ParseCsv(file);                          // 每種格式不同
        var valid = rows.Where(r => r.Price > 0).ToList();   // 驗證
        await products.UpsertAsync(valid, ct);               // 寫入
        logger.LogInformation("匯入 {Count} 筆商品", valid.Count);
    }
}

public class ExcelProductImporter(
    IProductRepository products, ILogger<ExcelProductImporter> logger, IWarehouseNotifier notifier)
{
    public async Task ImportAsync(Stream file, CancellationToken ct)
    {
        var rows = ParseExcel(file);
        var valid = rows.Where(r => r.Price > 0).ToList();   // 複製貼上
        await products.UpsertAsync(valid, ct);
        await notifier.NotifyAsync(valid.Count, ct);         // 只有 Excel 要多通知倉儲
        logger.LogInformation("匯入 {Count} 筆商品", valid.Count);
    }
}
```

### 問題點

- **驗證規則重複**：「價格必須大於 0」改成「大於等於 0」，要改每一份
- **其中一份少了某一步**：有人新增 JSON 匯入器時，忘了驗證，這個 bug 一直到線上才發現

### 使用後：流程在基底類別，解析留給子類別

```cs
public abstract class ProductImporter(IProductRepository products, ILogger logger)
{
    // 樣板方法：流程固定，不允許覆寫
    public async Task ImportAsync(Stream file, CancellationToken ct)
    {
        var rows = Parse(file);                       // 子類別必須實作
        var valid = rows.Where(IsValid).ToList();     // 共用的驗證，不開放覆寫
        await products.UpsertAsync(valid, ct);
        await OnImportedAsync(valid.Count, ct);       // Hook，預設什麼都不做
        logger.LogInformation("匯入 {Count} 筆商品", valid.Count);
    }

    protected abstract IEnumerable<ProductRow> Parse(Stream file);

    private static bool IsValid(ProductRow row) => row.Price > 0;

    protected virtual Task OnImportedAsync(int count, CancellationToken ct) => Task.CompletedTask;
}

public class CsvProductImporter(IProductRepository products, ILogger<CsvProductImporter> logger)
    : ProductImporter(products, logger)
{
    protected override IEnumerable<ProductRow> Parse(Stream file) => CsvParser.Read(file);
}

public class ExcelProductImporter(
    IProductRepository products, ILogger<ExcelProductImporter> logger, IWarehouseNotifier notifier)
    : ProductImporter(products, logger)
{
    protected override IEnumerable<ProductRow> Parse(Stream file) => ExcelParser.Read(file);

    // Excel 的匯入要多通知倉儲
    protected override Task OnImportedAsync(int count, CancellationToken ct) => notifier.NotifyAsync(count, ct);
}
```

驗證只有一份，新增 JSON 匯入器只要實作 `Parse`，不會再漏掉驗證，因為流程和驗證規則都不在子類別手上

## .NET 裡的 Template Method

這是 .NET 框架裡很常見的擴充方式：

- **`BackgroundService`**：你覆寫 `ExecuteAsync`，框架決定何時呼叫它、何時取消、停止時怎麼收尾
- **`Controller` 的 `OnActionExecuting`、`OnActionExecuted`**：覆寫這些方法，就是在 Action 執行流程的前後插入步驟
- **`Stream`**：自訂 Stream 時只要實作 `Read`、`Write`、`Seek` 等抽象成員，`CopyToAsync` 這些方法由基底類別用你的實作組出來
- **`DbContext.OnModelCreating` 與 `OnConfiguring`**：EF Core 在建立模型時呼叫前者，在每個 context 實例初始化時呼叫後者，你覆寫它們來提供設定
- **`AuthenticationHandler<TOptions>`**：自訂驗證方案時，覆寫 `HandleAuthenticateAsync`，其他由框架處理

## 現代 C#：繼承是強耦合，先看有沒有組合的做法

Template Method 有一個根本的代價：**繼承**，子類別和基底類別之間是最緊的耦合，基底類別一改，所有子類別都可能壞，而且 C# 只能單一繼承，一個類別用掉這個名額就沒了，所以更常用組合的版本，也就是[策略模式](/posts/strategy/)：

```cs
public interface IProductParser
{
    IEnumerable<ProductRow> Parse(Stream file);
}

public class ProductImporter(
    IProductParser parser,
    IProductRepository products,
    ILogger<ProductImporter> logger,
    Func<int, CancellationToken, Task>? onImported = null)
{
    public async Task ImportAsync(Stream file, CancellationToken ct)
    {
        var rows = parser.Parse(file);
        var valid = rows.Where(r => r.Price > 0).ToList();
        await products.UpsertAsync(valid, ct);
        if (onImported is not null)
            await onImported(valid.Count, ct);
        logger.LogInformation("匯入 {Count} 筆商品", valid.Count);
    }
}

// Excel 要多通知倉儲，組裝時傳進去就好
var excelImporter = new ProductImporter(excelParser, products, logger, notifier.NotifyAsync);
```

流程在 `ProductImporter`，變化的部分是注入的 `IProductParser` 和選用的 `onImported`，同樣的效果，沒有繼承，也更好測試，兩者怎麼選：

| | Template Method | Strategy |
| --- | --- | --- |
| 重用的方式 | 繼承 | 組合 |
| 變化的粒度 | 流程中的某幾步 | 整個演算法或其中一個獨立的部分 |
| 何時決定 | 編譯期，選哪個子類別 | 執行期，可以換 |
| 適合 | 框架給別人擴充、步驟之間共享受保護的狀態 | 一般的應用程式碼 |

**什麼時候 Template Method 仍然是對的選擇？** 你在寫框架或基底類別，希望使用者只能在特定的點客製，而且流程的順序、前後的初始化與收尾，你一定要掌控，`BackgroundService` 就是這樣

## 導入與測試

- **合併前先確認差異**：各寫一份的匯入器通常早就長得不一樣，先替每一份的現況補測試，弄清楚差異是刻意的還是漏改，再收進 `ProductImporter`，合併的手法見[重複的程式碼](/posts/duplicate-code/)
- **流程只測一次**：測試裡寫一個子類別，`Parse` 直接回傳固定的資料列，驗證價格為 0 的被濾掉、`OnImportedAsync` 在寫入之後才被呼叫，`CsvProductImporter` 這些子類別只測解析
- **加步驟優先用 Hook**：新增 `abstract` 步驟，所有子類別都得跟著改，預設什麼都不做的 `virtual` 比較不會牽動別人
- **重跑匯入要安全**：寫入成功、`OnImportedAsync` 卻失敗時，整個匯入看起來是失敗的，使用者會重傳同一個檔案，`UpsertAsync` 重做不會多出資料，Excel 的倉儲通知則會再發一次，覆寫 Hook 的人要先想好

## 優缺點

- **消除重複的流程程式碼**
- **控制擴充點**：子類別只能客製你開放的步驟
- **強耦合**：基底類別的改動會影響所有子類別，這就是所謂的「脆弱基底類別問題」
- **違反里氏替換原則的風險**：子類別如果用不符合預期的方式覆寫步驟，會讓流程出錯
- **步驟多了難以理解**：流程在基底類別、細節散在子類別，讀者得跳來跳去
- **只能單一繼承**

## 相關模式

- **[策略（Strategy）](/posts/strategy/)**：Template Method 用繼承改變演算法的某幾步，Strategy 用組合替換整個演算法
- **[工廠方法（Factory Method）](/posts/factory-method/)**：Factory Method 是 Template Method 專門處理「建立物件」這一步的特例
- **[狀態（State）](/posts/state/)**：兩者都用多型來避免條件判斷，State 是物件執行期換狀態，Template Method 是編譯期就決定的子類別
