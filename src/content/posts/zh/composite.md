---
title: 組合模式（Composite）
description: "套組裡有商品，套組裡還有套組，算總價時一路 if (item is Bundle) 判斷下去，用 5W1H 拆解 Composite：讓單一物件和組合物件用同一個介面，樹狀結構一個遞迴就走完"
pubDate: 2026-06-07
tags: [design-patterns, csharp, structural]
series: design-patterns
seriesOrder: 9
---

只要資料是一棵樹，Composite 遲早會出現：組織圖、選單、權限群組、檔案系統，還有電商最常見的「套組裡有商品，套組裡又有套組」，這個模式的重點只有一句：讓呼叫端分不出眼前這個是葉子還是樹枝

## What：是什麼？

- **定義**：一種結構型模式，把物件組合成樹狀結構來表示「部分與整體」的階層，讓客戶端用一致的方式對待單一物件和組合物件
- **核心本質**：葉子和容器實作同一個介面，容器把工作遞迴地交給自己的子節點，呼叫端只要對根節點下一次指令
- **三個角色**：Component（共同介面）、Leaf（沒有子節點的單一物件）、Composite（持有子節點集合的容器，本身也是 Component）

<figure class="diagram" tabindex="0">
  <img src="/diagrams/composite/participants.svg" alt="Composite 類別圖：Product 與 Bundle 都實作 ICartItem，Bundle 持有多個 ICartItem 子節點，形成遞迴結構" width="600" height="360" loading="lazy" decoding="async">
  <figcaption>Bundle 既是一個 ICartItem，又裝著一群 ICartItem，遞迴就從這裡來</figcaption>
</figure>

## Why：為什麼？

**為什麼會發生（成因）**

- **資料本身就是樹**：業務需求本來就有巢狀結構，例如套組可以包含套組
- **葉子和容器被當成兩種東西處理**：每個操作都要先問「你是單品還是套組」

**為什麼是個問題（壞處）**

- **型別判斷到處都是**：算價格、算重量、檢查庫存，每個功能都寫一次 `if (item is Bundle)`
- **巢狀深度被寫死**：只處理了兩層，客戶某天建了一個三層的套組，金額就算錯了
- **新增節點類型要改所有遍歷的地方**

**為什麼要用 Composite**

- **呼叫端變簡單**：對整棵樹只要一個呼叫，不管裡面有幾層
- **遞迴是自然發生的**：容器把工作交給子節點，子節點如果也是容器就再往下交，深度不用寫死在程式碼裡

## When：何時使用？

- **要表示部分與整體的樹狀階層**
- **希望客戶端忽略單一物件和組合物件的差異**
- **不該使用**：資料其實是平的，或是葉子和容器的操作差異很大，硬塞進同一個介面只會出現一堆 `throw new NotSupportedException()`

## Where：從哪裡下手？

- **遞迴的型別判斷**：`if (node is Folder folder) foreach (var child in folder.Children) ...` 這種程式碼散在好幾個地方
- **有 `ParentId` 欄位的資料表**：分類、組織、選單、權限群組，載入記憶體後通常就是一個 Composite
- **UI 元件樹與規則樹**：條件組合（AND、OR 底下還有 AND、OR）的篩選器和權限規則

## Who：誰該負責？

**領域建模的開發者**判斷資料是不是真的遞迴、Component 介面該放哪些操作，**Code Reviewer** 看到遍歷樹的程式碼在外面寫了第二次，就提醒收回 Composite 裡

## How：如何實作？

1. **定義 Component 介面**：只放葉子和容器都說得通的操作，例如 `GetPrice()`
2. **實作 Leaf**：直接回傳自己的結果
3. **實作 Composite**：持有子節點集合，操作時遞迴地呼叫每個子節點再彙總
4. **讓客戶端只依賴 Component**

## 實戰：電商的商品套組

商品可以單買，也可以組成套組，套組有自己的折扣，而且套組裡可以再放套組

### 使用前：到處判斷型別

```cs
public decimal CalculateTotal(List<object> cartItems)
{
    decimal total = 0;
    foreach (var item in cartItems)
    {
        if (item is Product product)
        {
            total += product.Price;
        }
        else if (item is Bundle bundle)
        {
            decimal bundleTotal = 0;
            foreach (var inner in bundle.Products)   // 只處理一層
                bundleTotal += inner.Price;
            total += bundleTotal * (1 - bundle.Discount);
        }
    }
    return total;
}
```

### 問題點

- **套組裡的套組被忽略**：`bundle.Products` 只能裝 `Product`，業務一要求巢狀就得重寫
- **同樣的判斷會出現在算重量、算運費、檢查庫存的每個地方**
- **`List<object>`**：型別系統完全幫不上忙

### 使用後：單品和套組用同一個介面

**步驟 1：Component 介面**

```cs
public interface ICartItem
{
    string Name { get; }
    decimal GetPrice();
}
```

**步驟 2：Leaf**

```cs
public sealed record Product(string Name, decimal Price) : ICartItem
{
    public decimal GetPrice() => Price;
}
```

**步驟 3：Composite**

```cs
public sealed class Bundle(string name, decimal discount) : ICartItem
{
    private readonly List<ICartItem> _items = new();

    public string Name => name;

    public Bundle Add(ICartItem item)
    {
        _items.Add(item);
        return this;
    }

    // 不管子節點是單品還是套組，都只是呼叫 GetPrice
    public decimal GetPrice() => _items.Sum(item => item.GetPrice()) * (1 - discount);
}
```

**步驟 4：客戶端只對根節點下指令**

```cs
var office = new Bundle("辦公套組", discount: 0.1m)
    .Add(new Product("螢幕", 6000m))
    .Add(new Bundle("鍵鼠組", discount: 0.05m)
        .Add(new Product("鍵盤", 2000m))
        .Add(new Product("滑鼠", 1000m)));

IReadOnlyList<ICartItem> cart = [office, new Product("延長線", 300m)];
decimal total = cart.Sum(item => item.GetPrice());
```

巢狀幾層都用同一段程式碼，`CalculateTotal` 這個方法甚至不需要存在了

## Composite 的兩種設計取捨

`Add`、`Remove` 這些管理子節點的方法，要放在哪裡？GoF 書裡就討論過兩種做法：

| 做法 | 放在哪裡 | 好處 | 代價 |
| --- | --- | --- | --- |
| 透明性優先 | Component 介面 | 客戶端完全不用分辨葉子或容器 | 葉子的 `Add` 只能丟例外，違反介面隔離 |
| 安全性優先 | 只放在 Composite | 型別安全，葉子不會有無意義的方法 | 建構樹時要知道自己拿的是 Composite |

GoF 書裡比較偏向透明性，上面的範例選的是安全性優先：**建樹**的時候本來就知道哪個是套組，**用樹**的時候才需要一視同仁

## .NET 裡的 Composite

- **`CompositeFileProvider`**：把多個 `IFileProvider` 組成一個，對外仍然是 `IFileProvider`
- **`CompositeChangeToken`**：把多個 `IChangeToken` 合成一個，任何一個變了就算變了
- **`IConfiguration`**：設定本身就是一棵樹，`GetSection("Logging")` 回傳的 `IConfigurationSection` 一樣可以再往下取 `GetSection`

## 現代 C#：要注意的三件事

- **循環與深度**：套組被加進自己底下，或 `ParentId` 繞成一圈時，`GetPrice()` 會無限遞迴，.NET 的堆疊溢位 `try/catch` 攔不住，整個行程會直接終止，樹的內容可以由使用者編輯時，存檔前要檢查循環並限制深度
- **遞迴與效能**：樹很深或很大時，每次 `GetPrice()` 都重算整棵樹，需要時再加快取，別一開始就做
- **持久化**：樹狀結構存進關聯式資料庫時，通常是一張有 `ParentId` 的表，EF Core 可以設定自我參考的關聯，但一次載入整棵樹要注意查詢次數，必要時用遞迴 CTE 一次撈完再在記憶體裡組回來

## 導入與測試

- **一次收一種操作**：先只把 `GetPrice()` 收進 `ICartItem`，算重量、檢查庫存的 `if (item is Bundle)` 暫時留著，跑穩再搬下一個
- **新舊對照**：換掉 `CalculateTotal` 之前，用同一批購物車比對新舊總價，沒有巢狀套組時，兩邊連折扣的小數都要一樣
- **測試要有三層的樹和空套組**：只測兩層，看不出遞迴有沒有寫對，套組可以由使用者編輯的話，再加一個把自己放進自己底下的案例，確認存檔前就被擋下
- **回傳給前端前先轉成 DTO**：把 `ICartItem` 清單直接交給 `System.Text.Json`，只會輸出介面上的 `Name`，價格和子節點都不見，也不會報錯，改用帶 `type` 和 `children` 的 DTO，前端再依 `type` 分支，寫法見 [TypeScript 的判別聯合](/posts/ts-narrowing-unions/)

## 優缺點

- **呼叫端簡單**：一個呼叫處理整棵樹
- **開放封閉**：新增節點類型，不必修改遍歷的程式碼
- **不必寫死深度**：巢狀多一層，程式碼不用改
- **介面容易變得太籠統**：葉子和容器的差異很大時，共同介面要嘛太空泛，要嘛塞滿葉子不支援的方法

## 相關模式

- **[迭代器（Iterator）](/posts/iterator/)**：用來走訪 Composite 的每個節點，C# 的 `yield return` 寫起來特別順
- **[訪問者（Visitor）](/posts/visitor/)**：要在一棵 Composite 樹上加很多種操作，又不想每次都改節點類別時，就輪到 Visitor
- **[裝飾器（Decorator）](/posts/decorator/)**：結構很像，都是遞迴地包住 Component，但 Decorator 只有一個子節點，目的是加行為，Composite 有很多子節點，目的是彙總
- **[建造者（Builder）](/posts/builder/)**：建立複雜的 Composite 樹時，可以用 Builder 讓程式碼更好讀
