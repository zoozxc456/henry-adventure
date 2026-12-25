---
title: 過長方法（Long Method）
description: "方法超過 10 行就該警覺，用 5W1H 拆解 Long Method 的成因與危害，再用 C# 訂單範例示範 Extract Method 重構"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 2
---

## What：是什麼？

- **定義**：一個方法（Function / Method）內部包含了過多的程式碼行數
- **核心問題**：方法承擔了太多職責，違反「單一職責原則」（Single Responsibility Principle）

## Why：為什麼？

**為什麼會發生（成因）**

- **只進不出**：習慣在現有方法上不斷疊加新功能，卻從不回頭精簡或移除舊邏輯
- **鴕鳥心態**：「只是加一兩行而已，沒必要多拆個方法吧？」這種想法累積起來，方法就變得臃腫

**為什麼是個問題（壞處）**

- **難以理解**：方法越長、邏輯越複雜，讀的人要花更多心力才搞得懂目的
- **難以維護**：改一個小功能，可能意外影響方法內其他邏輯，產生 Bug
- **難以複用**：龐大的方法裡常藏著可以重複使用的片段，但沒被獨立出來，其他地方只能複製貼上

**為什麼要重視**

- **提升可讀性與可維護性**：方法越短、職責越單一，就越容易理解和修改
- **促進程式碼複用**：拆成小方法後，會發現很多功能可以在不同地方重複使用

## When：何時處理？

- **警覺時機**：一個方法超過 **10 行**，就該開始思考是否需要重構
- **行動訊號**：
  - 你需要寫**註解**才能解釋某段程式碼在做什麼
  - 你想**複用**方法中的某段邏輯，卻沒辦法直接呼叫
  - 方法的**名稱**無法精準描述它的所有行為

## Where：從哪裡下手？

在過長的方法中，優先找這些區塊來抽取：

- **條件判斷式**：`if/else` 或 `switch` 區塊，通常代表一段獨立的業務邏輯或決策
- **迴圈**：`for` 或 `while` 迴圈內的處理邏輯，通常可以封裝成獨立方法
- **邏輯群組**：功能相關、可以用一句註解概括的連續幾行程式碼

## Who：誰該負責？

**每一位開發者**，在既有方法裡多加一兩行之前，先看一眼整個方法還說不說得出它在做什麼

## How：如何解決？

1. **主要手段：抽取方法（Extract Method）**
   把過長方法中的邏輯片段，提煉成一個個命名良好的小方法。這是最常用、也最核心的解法
2. **處理複雜參數：簡化傳遞**
   如果抽出來的新方法需要大量參數：
   - **引入參數物件（Introduce Parameter Object）**：把相關參數封裝成一個物件，做法見[過長參數列表](/posts/long-parameter-list/)
   - **保持物件完整（Preserve Whole Object）**：不要傳物件的多個屬性，直接傳整個物件
3. **處理複雜判斷式：分解條件（Decompose Conditional）**
   把複雜的 `if/else` 拆成多個更小、更清楚的判斷方法
4. **終極手段：方法物件化（Replace Method with Method Object）**
   如果方法極度複雜，上面的技巧都簡化不了，就把整個方法變成一個類別：把區域變數變成欄位，用方法劃分內部邏輯

**何時可以忽略**

行數只是提醒，真正的判準是「要停下來想，才知道這一段在做什麼」，這些情況可以留著：

- **平鋪直敘的程式碼**：DI 註冊、欄位對應、一長串設定，行數多但沒有分支，從上讀到下就懂
- **拆出來的名字比內容還難懂**：只用一次、本來就一眼看懂的片段，拆成方法只會讓人多跳一次

## 實戰：重構訂單處理流程

假設有一個訂單處理系統，`ProcessOrder` 方法負責整張訂單的流程：驗證訂單、計算總金額、套用折扣、儲存到資料庫、發送通知信

### 重構前

所有處理邏輯都塞在 `ProcessOrder` 裡，又長又難維護：

```cs
// 輔助類別 (Models)
public class OrderItem
{
    public string ProductId { get; set; }
    public int Quantity { get; set; }
    public decimal Price { get; set; }
}

public class Order
{
    public int OrderId { get; set; }
    public string CustomerId { get; set; }
    public List<OrderItem> Items { get; set; } = new List<OrderItem>();
    public decimal TotalAmount { get; set; }
}

// 有 Long Method 的類別
public class OrderProcessor
{
    public void ProcessOrder(Order order)
    {
        // 1. 驗證訂單資料的有效性
        if (order == null)
        {
            Console.WriteLine("錯誤：訂單物件不得為空。");
            return;
        }
        if (string.IsNullOrEmpty(order.CustomerId))
        {
            Console.WriteLine("錯誤：客戶 ID 不得為空。");
            return;
        }
        if (!order.Items.Any())
        {
            Console.WriteLine("錯誤：訂單必須包含至少一個品項。");
            return;
        }
        Console.WriteLine("訂單驗證通過...");

        // 2. 計算訂單總金額
        decimal total = 0;
        foreach (var item in order.Items)
        {
            total += item.Price * item.Quantity;
        }
        Console.WriteLine($"計算訂單原始總額為: {total:C}");

        // 3. 根據客戶等級或總金額套用折扣
        // 假設總額超過 2000 元打 9 折
        if (total > 2000)
        {
            total *= 0.9m;
            Console.WriteLine("套用滿額折扣後，金額為: " + total.ToString("C"));
        }
        // 假設 VIP 客戶再享 95 折
        if (order.CustomerId.StartsWith("VIP"))
        {
            total *= 0.95m;
            Console.WriteLine("套用VIP折扣後，最終金額為: " + total.ToString("C"));
        }
        order.TotalAmount = total;

        // 4. 將訂單資訊儲存到資料庫
        Console.WriteLine($"正在將訂單 {order.OrderId} 儲存到資料庫...");
        Console.WriteLine($"客戶: {order.CustomerId}, 最終金額: {order.TotalAmount:C}");
        // ... 此處應有實際的資料庫操作程式碼 ...
        Console.WriteLine("訂單儲存成功！");

        // 5. 發送確認 email 給客戶
        Console.WriteLine($"正在發送訂單確認信給客戶 {order.CustomerId}...");
        // ... 此處應有實際的 Email 發送程式碼 ...
        Console.WriteLine("Email 發送完成。");
    }
}
```

### 問題點

- **違反單一職責原則**：一個方法做了驗證、計算、折扣、儲存、通知五件完全不同的事
- **可讀性差**：要從頭看到尾，才理解完整的業務流程
- **難以維護**：要改折扣邏輯，得在長方法裡找到對應程式碼，很容易波及不相關的部分
- **無法複用**：其他地方也需要「計算訂單總額」時，只能複製貼上
- **測試困難**：很難針對單一功能（例如折扣計算）寫單元測試

### 重構後

用 **Extract Method** 把每個獨立的邏輯區塊，抽成命名良好的 `private` 方法

**步驟 1：讓主要方法只負責流程**

公開的 `ProcessOrder` 變得非常簡潔，像一份高層次的流程說明書，只負責協調與呼叫：

```cs
public class RefactoredOrderProcessor
{
    public void ProcessOrder(Order order)
    {
        if (!ValidateOrder(order)) return;

        var total = CalculateTotalAmount(order);
        order.TotalAmount = ApplyDiscounts(total, order.CustomerId);

        SaveOrderToDatabase(order);
        SendNotifications(order);
    }
    // ... 其他提煉出來的方法如下 ...
}
```

**步驟 2：把每個職責提煉成專屬方法**

驗證邏輯：

```cs
private bool ValidateOrder(Order order)
{
    if (order == null)
    {
        Console.WriteLine("錯誤：訂單物件不得為空。");
        return false;
    }
    if (string.IsNullOrEmpty(order.CustomerId))
    {
        Console.WriteLine("錯誤：客戶 ID 不得為空。");
        return false;
    }
    if (!order.Items.Any())
    {
        Console.WriteLine("錯誤：訂單必須包含至少一個品項。");
        return false;
    }

    Console.WriteLine("訂單驗證通過...");
    return true;
}
```

計算總額：

```cs
private decimal CalculateTotalAmount(Order order)
{
    var total = order.Items.Sum(item => item.Price * item.Quantity);
    Console.WriteLine($"計算訂單原始總額為: {total:C}");
    return total;
}
```

折扣邏輯：

```cs
private decimal ApplyDiscounts(decimal total, string customerId)
{
    // 滿額折扣
    if (total > 2000)
    {
        total *= 0.9m;
        Console.WriteLine($"套用滿額折扣後，金額為: {total:C}");
    }

    // VIP 折扣
    if (customerId.StartsWith("VIP"))
    {
        total *= 0.95m;
        Console.WriteLine($"套用VIP折扣後，最終金額為: {total:C}");
    }

    return total;
}
```

資料庫儲存：

```cs
private void SaveOrderToDatabase(Order order)
{
    Console.WriteLine($"正在將訂單 {order.OrderId} 儲存到資料庫...");
    Console.WriteLine($"客戶: {order.CustomerId}, 最終金額: {order.TotalAmount:C}");
    // ... 實際的資料庫操作程式碼 ...
    Console.WriteLine("訂單儲存成功！");
}
```

郵件通知：

```cs
private void SendNotifications(Order order)
{
    Console.WriteLine($"正在發送訂單確認信給客戶 {order.CustomerId}...");
    // ... 實際的 Email 發送程式碼 ...
    Console.WriteLine("Email 發送完成。");
}
```

### 重構後的好處

- **可讀性高**：`ProcessOrder` 一眼就看出處理訂單的五個步驟，方法名稱本身就是最好的註解
- **職責單一**：每個 `private` 方法只專注做好一件事
- **易於維護**：要改折扣規則，只需要進 `ApplyDiscounts`，不必擔心影響其他邏輯
- **易於複用**：`CalculateTotalAmount` 目前是 `private`，但可以輕易改成 `public`，或移到更合適的類別（例如 `Order` 自己）來複用
- **可測試性提升**：`ApplyDiscounts`、`CalculateTotalAmount` 的輸入和輸出都很明確，之後移到獨立類別（或改成 `public`），就能各自寫單元測試

## 在 .NET 專案裡

- **接上真的資料庫和信箱之後**：`SaveOrderToDatabase` 和 `SendNotifications` 會變成回傳 `Task` 的非同步方法，`ProcessOrder` 也要跟著改成 `async` 並逐一 `await`，漏掉時編譯器只給警告 CS4014，存檔失敗的例外也不會傳回來
- **區域變數互相糾纏時**：直接 Extract Method 會得到一長串參數，甚至要用 `out`、`ref` 把值傳回來，先看能不能讓每一段只算出一個結果，真的拆不開再用方法物件，完整的前後對照見[暫時欄位](/posts/temporary-field/)
- **方法拆完，接著看類別**：`RefactoredOrderProcessor` 的方法都變短了，但驗證、計價、存檔、寄信還是全在同一個類別，接下來可以看[巨大類別](/posts/large-class/)和[發散式變更](/posts/divergent-change/)
