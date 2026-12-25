---
title: 霰彈式修改（Shotgun Surgery）
description: "一個小需求要改十個檔案，改了九個就以為做完了，用 5W1H 拆解 Shotgun Surgery，再用 C# 訂單驗證示範 Extract Method 加 Move Method 把散落的職責收回來"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 13
---

## What：是什麼？

- **定義**：接到一個**單純的需求變更**，卻得像拿著霰彈槍一樣，在**許多不同的類別**裡各改一點點才能完成
- **核心問題**：典型的內聚力過低（Low Cohesion），一個**完整、單一的職責**被錯誤地拆開，散落在系統各個角落
- **和發散式變更的差別**：

| 壞味道 | 變更的原因 | 要改的地方 |
| --- | --- | --- |
| 霰彈式修改 | **一個**原因 | 散在**很多個**不同的類別 |
| [發散式變更](/posts/divergent-change/) | 很多種不同的原因 | 都落在**同一個**類別裡 |

兩者方向相反，根源都是**職責劃分不清**

## Why：為什麼？

**為什麼會發生（成因）**

常常是過度套用「關注點分離」的結果，例如處理發散式變更時拆過頭，把一個本來緊密相關的職責拆到不同的類別去了

**為什麼必須重視**

1. **很容易漏改，造成 Bug**：最危險的一點，一個變更要改 10 個檔案時，非常容易改了 9 個就以為做完，漏掉的那一處會讓系統狀態不一致，產生隱晦又難追的 Bug
2. **大量時間花在「找」**：得像偵探一樣在整個專案追蹤所有該改的地方，耗時又累人
3. **看不到功能的全貌**：邏輯被切成碎片，沒有任何一個地方能看到功能的完整實作，得拼湊好幾個類別的片段才能理解流程，新人接手特別痛苦
4. **讓程式碼變脆弱**：類別之間高度耦合，任何小變動都可能有霰彈般的「爆炸半徑」，你永遠不確定改了這裡會不會影響到看似無關的地方

## When：何時處理？

- **警覺時機**：接到一個看起來很簡單的需求，卻發現自己打開了好幾個檔案準備修改
- **行動訊號**：
  - 「新增一個欄位」或「改一條驗證規則」這種任務，要動到三個以上的類別（欄位只是逐層傳遞的話不算，見下方「何時可以忽略」）
  - 修一個 Bug 時，發現它的根源散布在好幾個類別，必須同步修正
  - 看 Git 提交紀錄，發現某幾個檔案總是一起被修改

## Where：從哪裡下手？

- 找出**總是一起變動的類別群組**，Git 歷史就是最好的線索：

```bash
# 在最近 200 個改到 OrderCreationService.cs 的 commit 裡，統計每個檔案一起出現的次數
git log -200 --full-diff --format= --name-only -- src/Orders/OrderCreationService.cs \
  | sort | uniq -c | sort -rn | head
```

`--full-diff` 讓每個 commit 列出所有被改的檔案，而不只是指定的那一個，排在前面、又不是它本人的，就是常常和它一起被改的夥伴

- 檢視那些職責很單薄、看起來像「輔助」或「工具」的類別，它們的邏輯可能應該屬於某個核心類別

## Who：誰該負責？

**每一位開發者**，發現一個小需求要改很多檔案時，把那份檔案清單記下來，熟悉整個系統的人再據此決定職責該收到哪裡

## How：如何解決？

核心思想是**把被拆散的職責，重新整合回一個單一、內聚的地方**

1. **主要手段：搬移方法（Move Method）和搬移欄位（Move Field）**
   把散在各類別的相關邏輯和資料，全部搬到最合適的那個類別
2. **建立新家：提煉類別（Extract Class）**
   現有類別都不適合當這個整合者的話，就替這個職責**建立一個全新的類別**，把相關程式碼都搬進去
3. **清理戰場：內聯類別（Inline Class）**
   職責搬走之後，原本那些類別如果變得很空洞、沒有存在必要，就把它們併進新的整合類別，徹底消除多餘的類別（這些空殼類別也就是[懶惰的類別](/posts/lazy-class/)）

**何時可以忽略**

- **同一個欄位經過好幾層**：新增一個欄位要動到 Migration、實體、DTO 和前端型別，是刻意分層的代價，每一層會因為不同的理由改變，合併反而會讓資料表一改、API 就跟著壞，該收攏的是**同一條規則**被寫了好幾次
- **工具一次就能做完的修改**：用 IDE 重新命名會動到很多檔案，但不會漏改，不代表職責放錯地方

## 實戰：到處都在驗證的訂單

電商系統有一條核心規則：「訂單至少要有一個品項，而且總金額必須大於零」，這條規則要在建立訂單、更新訂單、出貨前都檢查一次

### 重構前

`Order` 只是資料容器，驗證邏輯散在每個需要它的服務裡：

```cs
public class Order
{
    public int OrderId { get; set; }
    public decimal TotalAmount { get; set; }
    public List<OrderItem> Items { get; set; } = new();
}

public class OrderCreationService
{
    public void CreateOrder(Order order)
    {
        if (!order.Items.Any() || order.TotalAmount <= 0)
            throw new InvalidOperationException("訂單無效：品項不得為空且金額必須為正數");

        // 建立訂單的邏輯...
    }
}

public class OrderUpdateService
{
    public void UpdateOrder(Order order)
    {
        // 同樣的驗證又寫了一次
        if (!order.Items.Any() || order.TotalAmount <= 0)
            throw new InvalidOperationException("訂單無效：品項不得為空且金額必須為正數");

        // 更新訂單的邏輯...
    }
}

public class ShippingService
{
    public void ShipOrder(Order order)
    {
        // 出貨前又又又驗證一次
        if (!order.Items.Any() || order.TotalAmount <= 0)
            throw new InvalidOperationException("訂單無效：品項不得為空且金額必須為正數");

        // 出貨的邏輯...
    }
}
```

### 問題點

- **霰彈式修改**：最核心的問題，之後要**加一條新規則**（例如「訂購人必須是會員」），就得到三個服務**各加一次**
- **很容易漏**：改的時候漏掉一兩個類別，系統的驗證邏輯就不一致了
- **程式碼重複**：完全相同的判斷在多處重複，違反 DRY
- **職責放錯地方**：「訂單是否有效」應該由 `Order` 自己回答，而不是讓外部服務各自判斷

### 重構後

先用 **Extract Method** 把服務裡的驗證片段抽成方法，再用 **Move Method** 整合回 `Order` 自己身上

**步驟 1：在 `Order` 建立集中的驗證方法**

```cs
public class Order
{
    public int OrderId { get; set; }
    public decimal TotalAmount { get; set; }
    public List<OrderItem> Items { get; set; } = new();

    // Order 自己負責驗證自己，新規則只要加在這裡
    public void Validate()
    {
        if (!Items.Any() || TotalAmount <= 0)
            throw new InvalidOperationException("訂單無效：品項不得為空且金額必須為正數");
    }
}
```

**步驟 2：所有服務改呼叫這個方法**

```cs
public class OrderCreationService
{
    public void CreateOrder(Order order)
    {
        order.Validate();
        // 建立訂單的邏輯...
    }
}

public class OrderUpdateService
{
    public void UpdateOrder(Order order)
    {
        order.Validate();
        // 更新訂單的邏輯...
    }
}

public class ShippingService
{
    public void ShipOrder(Order order)
    {
        order.Validate();
        // 出貨的邏輯...
    }
}
```

### 重構後的好處

- **維護變簡單**：新增或修改規則，**只要改 `Order.Validate()` 一個地方**，所有呼叫端立刻生效
- **降低風險**：真實的邏輯來源（Source of Truth）只有一個，不用再擔心漏改
- **消除重複**：重複的 `if` 判斷全部消失
- **職責回歸、內聚性高**：`Order` 不再是貧血的資料袋，能負責自己的驗證

> 再往前一步，可以把 `Items`、`TotalAmount` 的 setter 收起來，只透過 `AddItem()` 之類的方法修改，讓 `Order` 根本進不到無效狀態，這就是 DDD 裡 [Aggregate 守護不變條件](/posts/ddd-aggregate-design/)的做法

## 在 .NET 專案裡

- **每個操作都要做的事，搬移方法幫不上忙**：日誌、權限、快取散在二十個 Service 時，沒有哪個領域類別適合收留它們，用[裝飾器](/posts/decorator/)包在外面，或放進[責任鏈](/posts/chain-of-responsibility/)那樣的請求管線
- **DTO 的檢查和 `Order.Validate()` 不算重複**：DTO 上的 `[Required]` 管輸入格式，`Validate()` 管業務規則，兩者會因為不同的理由修改，各留一份是對的
- **經過好幾層的欄位，讓編譯器找出漏改的地方**：DTO 和參數物件用 `required`，漏填就編譯失敗，前端型別可以從 OpenAPI 文件產生，後端改名時前端也會在型別檢查時報錯
