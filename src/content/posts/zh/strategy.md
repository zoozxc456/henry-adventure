---
title: 策略模式（Strategy）
description: "運費計算寫成一個 switch，每加一家物流就改一次，用 5W1H 拆解 Strategy：把可替換的演算法抽成獨立的物件，再看 Func 委派、DI 與 Keyed Services 怎麼讓它在現代 C# 裡縮得很小"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 21
---

Strategy 大概是日常工作裡最常用到、也最容易被過度包裝的模式，它的核心只有一句話：同一件事有好幾種做法，把「做法」抽成物件，讓呼叫端可以替換，在 C# 裡，很多時候一個 `Func<>` 委派就是 Strategy，不需要任何介面或類別

## What：是什麼？

- **定義**：一種行為型模式，定義一組演算法，把每一個封裝起來，讓它們可以互相替換
- **核心本質**：把「用演算法的人」和「演算法本身」分開，Context 只依賴一個介面，具體用哪個演算法由外部決定
- **三個角色**：Strategy（演算法的共同介面）、Concrete Strategy（各種具體的演算法）、Context（使用 Strategy 的物件）

## Why：為什麼？

**為什麼會發生（成因）**

- **同一個問題有多種解法**：運費依物流商計算、折扣依活動類型計算、排序依不同欄位
- **解法用 `switch` 或 `if` 在同一個方法裡選**：每多一種做法就多一個分支

**為什麼是個問題（壞處）**

- **類別越來越肥**：所有演算法的細節都擠在同一個類別裡
- **違反開放封閉**：新增一種演算法，就要修改既有、已經測試過的方法
- **難以單獨測試**：要測黑貓的運費，得先走過其他物流商的分支

**為什麼要用 Strategy**

- **演算法可以獨立演化和測試**
- **執行期替換**：同一個訂單，可以依條件挑不同的做法
- **消除條件判斷**

## When：何時使用？

- **有多種做同一件事的方式**，並且需要在執行期選擇
- **有一個大的 `switch`，每個分支都是一整段演算法**
- **想把演算法的細節和使用它的程式碼隔開**
- **不該使用**：只有兩種做法、而且不太可能再增加，一個 `if` 更直接

## Where：從哪裡下手？

- **`switch (type)` 或 `if (type == ...)` 後面各自接一大段邏輯**
- **計算類的規則**：運費、稅額、折扣、手續費、評分
- **可替換的外部行為**：付款方式、通知管道、匯出格式、驗證規則

## Who：誰該負責？

**架構師**判斷哪些變化點值得抽成 Strategy、挑選的邏輯放在哪裡，**開發者**讓每個 Strategy 只做一件事，彼此不知道對方存在

## How：如何實作？

1. **找出變化的部分**：哪一段邏輯會因為情況不同而有不同做法
2. **定義 Strategy 介面**：只包含那一段邏輯需要的輸入與輸出
3. **每種做法一個實作**
4. **Context 依賴介面**：由建構子、方法參數或 DI 提供具體的 Strategy

## 實戰：運費計算

### 使用前：一個 switch 裝下所有物流商

```cs
public class ShippingCalculator
{
    public decimal Calculate(Order order, string carrier)
    {
        switch (carrier)
        {
            case "BlackCat":
                return 100 + order.TotalWeight * 10;
            case "PostOffice":
                return order.TotalWeight <= 5 ? 80 : 80 + (order.TotalWeight - 5) * 15;
            case "Express":
                return order.Total >= 3000 ? 0 : 150;
            default:
                throw new NotSupportedException(carrier);
        }
    }
}
```

### 問題點

- **新增物流商要改這個類別**：而且每個分支的規則只會越來越複雜
- **規則混在一起**：改黑貓的規則時，不小心碰到郵局的分支

### 使用後：每種算法一個類別

**步驟 1：Strategy 介面與具體實作**

```cs
public interface IShippingStrategy
{
    string Carrier { get; }
    decimal Calculate(Order order);
}

public class BlackCatShipping : IShippingStrategy
{
    public string Carrier => "BlackCat";
    public decimal Calculate(Order order) => 100 + order.TotalWeight * 10;
}

public class PostOfficeShipping : IShippingStrategy
{
    public string Carrier => "PostOffice";
    public decimal Calculate(Order order) =>
        order.TotalWeight <= 5 ? 80 : 80 + (order.TotalWeight - 5) * 15;
}

public class ExpressShipping : IShippingStrategy
{
    public string Carrier => "Express";
    public decimal Calculate(Order order) => order.Total >= 3000 ? 0 : 150;
}
```

**步驟 2：Context 依 key 選擇 Strategy**

```cs
public class ShippingCalculator(IEnumerable<IShippingStrategy> strategies)
{
    private readonly Dictionary<string, IShippingStrategy> _byCarrier =
        strategies.ToDictionary(s => s.Carrier);

    public decimal Calculate(Order order, string carrier) =>
        _byCarrier.TryGetValue(carrier, out var strategy)
            ? strategy.Calculate(order)
            : throw new NotSupportedException($"不支援的物流商：{carrier}");
}

builder.Services.AddSingleton<IShippingStrategy, BlackCatShipping>();
builder.Services.AddSingleton<IShippingStrategy, PostOfficeShipping>();
builder.Services.AddSingleton<IShippingStrategy, ExpressShipping>();
builder.Services.AddSingleton<ShippingCalculator>();
```

新增一家物流商，就是新增一個類別加一行註冊，`ShippingCalculator` 完全不用改，這也是 [Switch Statements](/posts/switch-statements/) 這個壞味道最典型的解法之一

## 現代 C#：Strategy 可以小到只剩一個委派

如果演算法只是一個簡單的函式，根本不需要介面：

```cs
public class ShippingCalculator
{
    private static readonly Dictionary<string, Func<Order, decimal>> Rules = new()
    {
        ["BlackCat"] = o => 100 + o.TotalWeight * 10,
        ["PostOffice"] = o => o.TotalWeight <= 5 ? 80 : 80 + (o.TotalWeight - 5) * 15,
        ["Express"] = o => o.Total >= 3000 ? 0 : 150,
    };

    public decimal Calculate(Order order, string carrier) =>
        Rules.TryGetValue(carrier, out var rule)
            ? rule(order)
            : throw new NotSupportedException(carrier);
}
```

把函式當參數傳進去，就是在傳 Strategy，`List<T>.Sort` 的 `list.Sort((a, b) => a.Price.CompareTo(b.Price))` 傳進去的比較函式是一個策略，LINQ 的 `OrderBy(x => x.Name)` 的 key selector 也是

- **規則很短、沒有自己的依賴**：用 `Func<>` 加字典
- **規則有自己的依賴、要單獨測試、規則很複雜**：用介面加類別
- **想用 DI 依 key 取出**：.NET 8 起有 Keyed Services，`AddKeyedSingleton<IShippingStrategy, BlackCatShipping>("BlackCat")`，再用 `[FromKeyedServices("BlackCat")]` 或 `GetRequiredKeyedService` 取得，不必自己維護字典
- **規則本身是資料**：運費費率表放資料庫或設定檔，一個通用的計算器讀表就好，不需要為每家物流商寫一個類別，這時 Strategy 反而是多餘的

## .NET 裡的 Strategy

- **`IComparer<T>` 與 `IEqualityComparer<T>`**：`Array.Sort`、`Dictionary`、`HashSet` 都接受自訂的比較策略
- **`Comparison<T>`、`Func<>` 參數**：LINQ 和 `List<T>` 方法裡到處都是
- **`IPasswordHasher<T>`**：ASP.NET Core Identity 用 DI 抽換密碼雜湊的做法
- **`JsonNamingPolicy`**：System.Text.Json 的屬性命名規則，`CamelCase`、`SnakeCaseLower`（.NET 8 起）或自訂的規則擇一套用

## 導入與測試

- **一次搬一個 `case`**：字典裡查不到的物流商先退回舊的 `switch`，搬移期間用同一批訂單比對新舊運費，全部搬完再拿掉退路
- **邊界值跟著策略測**：郵局測剛好 5 公斤和超過一點，快遞測 2,999 和 3,000 元，不用再繞過其他物流商的分支
- **註冊要整組測一次**：兩個 Strategy 的 `Carrier` 重複時，`ToDictionary` 會丟例外，但要等到第一次解析 `ShippingCalculator` 才發生，`ValidateOnBuild` 也攔不到，在測試裡用正式的註冊解析一次就會現形
- **一次要套用多個時**：會員價、滿額折和優惠碼常常要一起算，依 key 查表只挑得到一個，改成讓每個規則自己回答適不適用，再由外層依固定順序套用，順序和互斥都寫在外層，並用測試鎖住

## 優缺點

- **消除條件判斷**
- **開放封閉**：新增策略不改既有程式碼
- **每個演算法可以獨立測試**
- **類別數量增加**：每個策略一個類別，規則很簡單時用委派更輕
- **呼叫端要知道有哪些策略**：選擇邏輯如果沒有收好，會散落在各處

## 相關模式

- **[狀態（State）](/posts/state/)**：結構一樣，差別在意圖：Strategy 是外部挑選、彼此獨立的做法，State 是物件自己依狀態切換、狀態之間會互相轉換
- **[樣板方法（Template Method）](/posts/template-method/)**：兩者都在處理演算法的變化，Template Method 用繼承改變演算法的某幾步，Strategy 用組合替換整個演算法
- **[橋接（Bridge）](/posts/bridge/)**：結構類似，Bridge 拆的是兩個長期演化的維度
- **[裝飾器（Decorator）](/posts/decorator/)**：Decorator 改變物件的外皮，Strategy 改變物件的內在
- **[命令（Command）](/posts/command/)**：Strategy 是同一件事的不同做法，Command 是不同的事
