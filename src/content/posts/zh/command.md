---
title: 命令模式（Command）
description: "後台的批次調價按下去就改了，想復原、想排程、想留稽核紀錄都做不到，用 5W1H 拆解 Command：把「一個請求」包成物件，就能排隊、記錄、復原，再對照 CQRS 與 MediatR 裡的 Command"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 15
---

「Command」這個字在 .NET 圈出現的頻率高到有點混亂：WPF 的 `ICommand`、CQRS 的 Command、MediatR 的 `IRequest`、`DbCommand`，它們和 GoF 的 Command 模式是遠親關係，共同的核心只有一個：把「要做一件事」這個動作本身，變成一個可以傳遞、保存、延後執行的物件

## What：是什麼？

- **定義**：一種行為型模式，把一個請求封裝成一個物件，讓你可以用不同的請求參數化其他物件、把請求排隊或記錄下來，並支援可復原的操作
- **核心本質**：方法呼叫是「當下立刻發生、發生完就消失」的，Command 把它變成資料：有名字、有參數、可以存起來，也可以晚一點、在別的地方、由別人執行
- **五個角色**：Command（宣告 `Execute` 的介面）、Concrete Command（保存參數，知道要呼叫哪個 Receiver）、Receiver（真正做事的業務物件）、Invoker（觸發 Command 的人，例如按鈕、排程器、佇列消費者）、Client（建立 Concrete Command、指定 Receiver，再交給 Invoker 的程式碼）

## Why：為什麼？

**為什麼會發生（成因）**

- **觸發者直接呼叫業務邏輯**：按鈕的事件處理器裡直接寫調價的程式碼
- **需求長出「時間」這個維度**：要排程晚點執行、要能復原、要留下誰在什麼時候做了什麼

**為什麼是個問題（壞處）**

- **觸發者和執行者綁死**：同一個調價動作，從後台按鈕、從排程、從 API 觸發，各寫一份
- **做了就無法回頭**：沒有保存「做了什麼」，自然也無法復原
- **稽核紀錄要另外拼湊**：每個操作都要自己記得寫日誌，格式還不一致

**為什麼要用 Command**

- **觸發和執行解耦**：Invoker 只知道 `Execute()`，不知道裡面做什麼
- **請求變成資料**：可以排隊、序列化、重試、記錄
- **支援復原**：Command 保存了足夠的資訊，就能實作 `Undo()`

## When：何時使用？

- **需要復原或重做（Undo / Redo）**
- **需要把操作排隊、排程或在另一個行程執行**：背景工作、訊息佇列
- **需要完整的操作紀錄**：稽核、重播、除錯
- **不該使用**：只是單純呼叫一個方法，沒有排隊、復原、記錄的需求，多包一層 Command 只是多一個類別

## Where：從哪裡下手？

- **UI 和 API 的入口**：按鈕、選單、快捷鍵、API 端點觸發的同一個動作
- **背景工作與佇列**：要被序列化後送到另一個行程執行的工作
- **需要稽核的後台操作**：調價、調庫存、改權限

## Who：誰該負責？

**架構師**決定寫入操作要不要統一用 Command 表達，**開發者**讓一個 Command 只代表一個業務意圖，用動詞命名，例如 `AdjustPriceCommand`，而不是 `UpdateProductCommand`

## How：如何實作？

1. **定義 Command 介面**：至少有 `Execute()`，需要復原時再加 `Undo()`
2. **實作具體 Command**：在建構時接收參數和 Receiver，`Execute` 時呼叫 Receiver
3. **Invoker 只依賴介面**：負責觸發，也可以負責保存歷史
4. **（選用）保存歷史**：把執行過的 Command 推進堆疊，`Undo` 時彈出來

## 實戰：後台批次調價與復原

營運人員在後台把某個分類的商品一次調價，按錯了要能復原，而且每一次調價都要留紀錄

### 使用前：按鈕直接改價格

```cs
public class PricingController(AppDbContext db) : ControllerBase
{
    [HttpPost("categories/{id}/adjust-price")]
    public async Task<IActionResult> Adjust(int id, decimal percentage)
    {
        var products = await db.Products.Where(p => p.CategoryId == id).ToListAsync();
        foreach (var product in products)
            product.Price = Math.Round(product.Price * (1 + percentage / 100), 0, MidpointRounding.AwayFromZero);
        await db.SaveChangesAsync();
        return Ok();
    }
}
```

### 問題點

- **沒辦法復原**：原本的價格沒有被保存，而且四捨五入過，靠百分比也反算不回來
- **沒有紀錄**：誰、什麼時候、調了哪些商品，事後完全查不到
- **沒辦法排程**：營運想要「明天零點生效」，只能另外寫一套

### 使用後：調價是一個 Command

**步驟 1：Command 介面**

```cs
public interface IUndoableCommand
{
    string Description { get; }
    Task ExecuteAsync(CancellationToken ct);
    Task UndoAsync(CancellationToken ct);
}
```

**步驟 2：具體 Command 保存復原需要的資訊**

```cs
public class AdjustCategoryPriceCommand(IProductRepository products, int categoryId, decimal percentage)
    : IUndoableCommand
{
    private Dictionary<int, (decimal Original, decimal Adjusted)> _changes = new();

    public string Description =>
        $"分類 {categoryId} 調價 {percentage}%：" +
        string.Join("、", _changes.Select(c => $"商品 {c.Key} {c.Value.Original} → {c.Value.Adjusted}"));

    public async Task ExecuteAsync(CancellationToken ct)
    {
        var items = await products.GetByCategoryAsync(categoryId, ct);
        // 記下調價前後的價格，而不是靠反算；Math.Round 預設逢五取偶，四捨五入要明確指定
        _changes = items.ToDictionary(p => p.Id, p => (
            Original: p.Price,
            Adjusted: Math.Round(p.Price * (1 + percentage / 100), 0, MidpointRounding.AwayFromZero)));
        foreach (var product in items)
            product.ChangePrice(_changes[product.Id].Adjusted);
        await products.SaveAsync(ct);
    }

    public async Task UndoAsync(CancellationToken ct)
    {
        var items = await products.GetByIdsAsync(_changes.Keys, ct);
        foreach (var product in items)
        {
            var (original, adjusted) = _changes[product.Id];
            if (product.Price == adjusted)   // 之後又被別人改過價的就跳過，不要蓋掉
                product.ChangePrice(original);
        }
        await products.SaveAsync(ct);
    }
}
```

**步驟 3：Invoker 負責執行、記錄與復原**

```cs
public class CommandInvoker(ICurrentUser user, ILogger<CommandInvoker> logger)
{
    private readonly Stack<IUndoableCommand> _history = new();

    public async Task RunAsync(IUndoableCommand command, CancellationToken ct)
    {
        await command.ExecuteAsync(ct);
        _history.Push(command);
        logger.LogInformation("{User} 已執行：{Command}", user.Name, command.Description);
    }

    public async Task UndoLastAsync(CancellationToken ct)
    {
        if (_history.TryPeek(out var command))
        {
            await command.UndoAsync(ct);
            _history.Pop();   // 復原成功才移除，失敗還能再試
            logger.LogInformation("{User} 已復原：{Command}", user.Name, command.Description);
        }
    }
}
```

**步驟 4：Client 建立 Command，交給 Invoker**

```cs
var command = new AdjustCategoryPriceCommand(products, categoryId: 3, percentage: 10);
await invoker.RunAsync(command, ct);

await invoker.UndoLastAsync(ct);   // 按錯了，復原
```

這是單一使用者、單一行程內的簡化版本，`_history` 放在記憶體裡，重新啟動就沒了，Web 後台更不能這樣用：`CommandInvoker` 註冊成 Scoped，每個請求拿到的都是空的歷史，註冊成 Singleton，所有人共用同一份，會復原到別人的操作，`Stack<T>` 也不是執行緒安全的，真實的後台要把操作者、Command 的參數和前後價格存進資料庫，復原時再讀回來重建 Command，但結構是一樣的

## .NET 裡的 Command

- **`System.Windows.Input.ICommand`**：WPF、.NET MAUI 的 MVVM 寫法，按鈕綁定到一個有 `Execute` 和 `CanExecute` 的物件，View 完全不知道按下去會做什麼，這是最接近 GoF 原版的實作
- **`DbCommand`**：把一段 SQL 和參數封裝成物件，交給連線執行，名字和精神都是 Command
- **背景工作框架**：Hangfire 這類函式庫把「呼叫某個方法」序列化存進資料庫，再由背景行程取出執行，本質上是把 Command 持久化

## CQRS 與 MediatR 的 Command

在 CQRS 裡，Command 是「改變系統狀態的意圖」，例如 `PlaceOrderCommand`，搭配 MediatR 時長這樣：

```cs
public record PlaceOrderCommand(CustomerId CustomerId, IReadOnlyList<OrderLineDto> Lines) : IRequest<OrderId>;

public class PlaceOrderHandler(IOrderRepository orders) : IRequestHandler<PlaceOrderCommand, OrderId>
{
    public async Task<OrderId> Handle(PlaceOrderCommand command, CancellationToken ct)
    {
        var order = Order.Place(command.CustomerId, command.Lines);
        await orders.AddAsync(order, ct);
        return order.Id;
    }
}
```

和 GoF 版本的差別是：**資料和執行分開了**，`PlaceOrderCommand` 只是一個 `record`，執行邏輯在 Handler，由 MediatR 這個[中介者](/posts/mediator/)負責配對，這樣 Command 可以輕易序列化送進佇列，代價是失去了「Command 自己知道怎麼 Undo」的能力

## 現代 C#：先問自己需要哪一種

- **要復原**：用 GoF 原版，Command 自己保存狀態並實作 `Undo`
- **要排隊、跨行程**：用「資料加 Handler」的 CQRS 版本，Command 必須是可序列化的純資料
- **只是想把 Controller 和業務邏輯分開**：一個 Application Service 的方法就夠了，不一定要每個動作都變成 Command 類別，Henry 看過太多專案為了「統一架構」，讓一個簡單的操作也要經過 Command、Handler、Validator、Behavior 四個檔案

## 導入與測試

- **先搬進 `ExecuteAsync`**：把 `Adjust` 裡的調價邏輯搬進 `AdjustCategoryPriceCommand`，Action 只負責建立並交給 `CommandInvoker`，復原和排程等真的需要再加
- **測執行再復原**：一筆正常復原，一筆在中間被別人改過價，確認後者會跳過，價格挑會進位的數字，才測得出復原用的是保存的原價
- **重試會調價兩次**：`ExecuteAsync` 從目前的價格算起，佇列重送一次，100 元加 10% 就變成 121，`_changes` 也被第二次蓋掉，復原只能回到 110，送進佇列的 Command 要帶識別碼，和價格更新存在同一個交易，處理過就略過，做法見[消費端的冪等](/posts/ddd-domain-event-outbox/)
- **兩個人同時調價**：兩邊讀到同一個原價，後存的會蓋掉前面的，商品要加版本欄位，存檔時對不上就請後面的人重新載入，做法見[樂觀並行控制](/posts/ddd-aggregate-design/)

## 優缺點

- **觸發者和執行者解耦**
- **請求變成資料**：可以排隊、排程、重試、記錄、重播
- **支援復原與重做**
- **開放封閉**：新增操作只是新增一個 Command 類別
- **類別數量增加**：每個操作一個類別，系統的檔案數會明顯變多

## 相關模式

- **[備忘錄（Memento）](/posts/memento/)**：Command 的 `Undo` 需要的「原本的狀態」，可以用 Memento 來保存
- **[責任鏈（Chain of Responsibility）](/posts/chain-of-responsibility/)**：鏈上傳遞的請求常常就是一個 Command
- **[策略（Strategy）](/posts/strategy/)**：兩者都把行為包成物件，Strategy 是「同一件事的不同做法」，Command 是「不同的事」
- **[原型（Prototype）](/posts/prototype/)**：需要把 Command 存進歷史紀錄時，有時要先複製一份
