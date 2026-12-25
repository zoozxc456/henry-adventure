---
title: 不適當的親密關係（Inappropriate Intimacy）
description: "一個類別把手伸進另一個類別的內部細節，兩個類別就變成分不開的連體嬰，用 5W1H 拆解 Inappropriate Intimacy，再用 C# 折扣計算示範把規則搬回它的主人身上"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 22
---

## What：是什麼？

- **定義**：一個類別過度深入另一個類別的**內部實作細節**，例如直接存取它的內部欄位、呼叫它的內部輔助方法，或對它的內部狀態與規則知道得太多
- **核心問題**：這是極端形式的**耦合**（Coupling），徹底破壞了物件導向設計的基石**封裝**（Encapsulation），兩個類別變得像連體嬰一樣難以分開

> 它和[依戀情結](/posts/feature-envy/)是近親：Feature Envy 是**一個方法**放錯了地方，Inappropriate Intimacy 則是**兩個類別**之間的界線整個糊掉了，常見的情況是 A 知道 B 的內部規則，嚴重時 B 也反過來依賴 A 的內部

## Why：為什麼？

**為什麼會發生（成因）**

一個類別需要的功能依賴另一個類別的內部資料時，走捷徑直接伸手進去拿資料自己處理，而不是請那個類別自己提供這個功能

**為什麼必須重視**

1. **程式碼變得極度脆弱**：最直接的傷害，被「侵犯」的類別完全失去修改自己內部實作的自由，改個欄位名稱或型別，那個過度親密的類別就馬上壞掉，任何重構或最佳化都寸步難行
2. **封裝蕩然無存**：物件應該像黑盒子，只要知道它的公開介面，不必管內部怎麼運作，過度親密打破了黑盒子，讓內部細節全攤在外面
3. **維護成本大幅上升**：兩個類別綁得這麼緊，就沒辦法單獨理解或修改其中一個，得同時把兩個都載入腦袋，思考任何改動對另一邊的影響
4. **這是一個「信任」問題**：好的類別設計就像人際關係，建立在信任和明確的界線上，一個類別應該相信另一個能管好自己的狀態，只透過公開、穩定的介面互動

## When：何時處理？

- **警覺時機**：發現**不看 B 的原始碼，就沒辦法完全理解 A 的行為**
- **行動訊號**：
  - A 大量存取 B 的屬性，目的不是單純讀值，而是在外面重現 B 的內部邏輯
  - 兩個類別之間有複雜的、不成文的互動「協議」，例如「呼叫 X 之前一定要先設定 Y」

## Where：從哪裡下手？

- 職責緊密相關的類別之間，例如 Controller 和 Service、Service 和 Repository
- 經過多人、長時間維護，邊界逐漸模糊的舊程式碼

## Who：誰該負責？

**每一位開發者**，需要別的類別的資料時，先看它有沒有提供對應的方法，沒有就替它加一個，不要自己伸手進去拿

## How：如何解決？

核心思想是**劃清界線，讓每個類別只管自己的事，透過正式的管道溝通**

1. **主要手段：搬移方法（Move Method）和搬移欄位（Move Field）**
   把過度親密的行為，從侵犯者完整搬到被侵犯的類別裡，讓**資料和操作資料的行為待在一起**
2. **建立正式關係：提煉類別（Extract Class）和隱藏委派（Hide Delegate）**
   某個類別的一部分和另一個類別特別親密時，把這部分提煉成新類別，在兩邊之間建立正式、受控的關係
3. **雙向的親密：把雙向關聯改成單向（Change Bidirectional Association to Unidirectional）**
   兩個類別**互相**過度親密是**非常危險**的訊號，先試著打斷其中一個方向的依賴
4. **親密發生在繼承體系裡**
   繼承很容易讓子類別知道太多父類別的細節，子類別開始依賴父類別的內部實作時，用**以委派取代繼承**（Replace Inheritance with Delegation）把兩者拆開

**何時可以忽略**

- **本來就是一體的類別**：同一個 Aggregate 裡的 `Order` 和 `OrderLine` 一起建立、一起修改，彼此知道得多一點很正常，界線要畫在整個 Aggregate 外面
- **刻意開放給特定對象**：例如[備忘錄模式](/posts/memento/)的快照，內容只給建立它的那個物件讀取，這是設計好的約定

## 實戰：知道太多客戶規則的折扣服務

電商系統裡有 `Customer` 存客戶的註冊日期、消費總額等資料，另外有一個 `DiscountService` 專門計算客戶的折扣率

> 這裡只有 `DiscountService` 單向知道 `Customer` 的規則，屬於親密的初期，從[依戀情結](/posts/feature-envy/)的角度看也成立，解法同樣是 Move Method

### 重構前

`DiscountService` 為了算折扣，知道了太多 `Customer` 的內部細節和業務規則：

```cs
public class Customer
{
    public string Name { get; set; }
    public DateTime RegistrationDate { get; set; }
    public decimal TotalPurchases { get; set; }
    public DateTime LastPurchaseDate { get; set; }
}

public class DiscountService
{
    public decimal GetDiscountPercentage(Customer customer)
    {
        decimal discount = 0;

        // 親密 1：知道「註冊超過兩年算老客戶」
        if (customer.RegistrationDate < DateTime.Now.AddYears(-2))
            discount += 5;

        // 親密 2：知道「消費總額」的級距
        if (customer.TotalPurchases > 5000)
            discount += 10;

        // 親密 3：知道「最近一個月有消費算活躍」
        if (customer.LastPurchaseDate > DateTime.Now.AddMonths(-1))
            discount += 3;

        return discount;
    }
}
```

### 問題點

- **破壞封裝**：`DiscountService` 直接讀 `Customer` 的多個欄位並據此判斷，`Customer` 的內部細節完全暴露
- **極度耦合**：`Customer` 只要調整任何一個欄位，例如把 `TotalPurchases` 換成更複雜的物件，`DiscountService` 就馬上壞掉
- **邏輯散落**：「什麼樣的客戶算老客戶、大戶、活躍客戶」是客戶領域的核心規則，現在卻散在外部的服務裡
- **維護困難**：其他服務也需要「老客戶」的定義時，只能各自再寫一次，定義一改就很容易漏

### 重構後

用 **Move Method** 把規則「物歸原主」搬回 `Customer`，`DiscountService` 只負責呼叫

**步驟 1：把親密的邏輯搬回它所屬的類別**

順手把每條規則抽成有名字的屬性，讓 `Customer` 自己說清楚「老客戶」、「大戶」、「活躍」各是什麼意思：

```cs
public class Customer
{
    public string Name { get; set; }
    public DateTime RegistrationDate { get; set; }
    public decimal TotalPurchases { get; set; }
    public DateTime LastPurchaseDate { get; set; }

    private bool IsLoyal => RegistrationDate < DateTime.Now.AddYears(-2);
    private bool IsBigSpender => TotalPurchases > 5000;
    private bool IsRecentlyActive => LastPurchaseDate > DateTime.Now.AddMonths(-1);

    public decimal CalculateDiscountPercentage()
    {
        decimal discount = 0;
        if (IsLoyal) discount += 5;
        if (IsBigSpender) discount += 10;
        if (IsRecentlyActive) discount += 3;
        return discount;
    }
}
```

**步驟 2：外部類別只呼叫公開方法，不再窺探內部**

```cs
public class DiscountService
{
    public decimal GetDiscountPercentage(Customer customer)
        => customer.CalculateDiscountPercentage();
}
```

> 這樣搬的前提是折扣規則很少變，如果百分比常常跟著行銷活動調整，就只把 `IsLoyal` 這類判斷公開在 `Customer`，百分比留在 `DiscountService`，免得每次改促銷都要動到 `Customer`
>
> 再往下一步，只剩一行轉發的 `DiscountService` 就是[中間人](/posts/middle-man/)，可以考慮直接移除，讓呼叫端直接 `customer.CalculateDiscountPercentage()`，另外，`DateTime.Now` 寫死在裡面會讓測試很難控制時間，.NET 8 起可以注入 `TimeProvider`，或把「今天」當參數傳進去

### 重構後的好處

- **封裝變好**：老客戶、大戶的定義收在 `Customer` 裡，外界不需要再知道，把公開的 setter 也收起來，封裝才算完整
- **耦合大幅降低**：`DiscountService` 只依賴公開的 `CalculateDiscountPercentage()`，`Customer` 可以自由調整內部實作
- **邏輯集中、內聚性高**：客戶折扣相關的規則都在同一個地方
- **更好維護**：老客戶的定義改了，只要改 `Customer` 一個地方

## 在 .NET 專案裡

- **雙向的導覽屬性，先切掉一邊**：`Customer.Orders` 和 `Order.Customer` 互相持有時，讓 `Order` 只留 `CustomerId`，需要某位客戶的訂單就用查詢取得，這也避開了序列化成 JSON 時的循環參照例外，理由見 [Aggregate 之間只用 ID 參照](/posts/ddd-aggregate-design/)
- **兩個 Service 互相注入**：內建的 DI 容器會丟出 `InvalidOperationException`，指出循環依賴，改注入 `IServiceProvider` 繞過去只是把問題藏起來，把兩邊都需要的部分提煉成第三個類別，或用[中介者](/posts/mediator/)協調
- **放大到模組，就是直接讀別人的資料表**：帳務模組去 JOIN 訂單模組的表，訂單改一個欄位帳務就壞，讓每個模組有自己的 schema，型別預設用 `internal`，再用架構測試守住，見 [Bounded Context](/posts/ddd-bounded-context/)
