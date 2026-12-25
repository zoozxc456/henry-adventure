---
title: 工廠方法模式（Factory Method）
description: "物流系統從只有卡車到要加海運，一路長出 if-else，用 5W1H 拆解 Factory Method：把「要 new 哪個類別」交給子類別決定，再看 .NET 自己哪裡用了它，以及什麼時候 DI 就夠了"
pubDate: 2026-06-07
tags: [design-patterns, csharp, creational]
series: design-patterns
seriesOrder: 2
---

系列第一個模式，從最常見的痛開始：程式碼裡到處是 `new Truck()`，某天業務說要加海運，你才發現要改的地方散在五個檔案裡，Factory Method 處理的就是「建立物件」這件事該由誰決定

## What：是什麼？

- **定義**：一種建立型（Creational）模式，在父類別定義一個建立物件的方法，讓子類別決定實際要建立哪一個類別
- **核心本質**：把物件的「實例化」從業務邏輯裡剝出來，交給專門的工廠方法，讓「用物件的人」不必知道「物件是怎麼來的」
- **四個角色**：Product（產品介面）、Concrete Product（具體產品）、Creator（宣告工廠方法的基底類別）、Concrete Creator（覆寫工廠方法、回傳具體產品的子類別）

## Why：為什麼？

**為什麼會發生（成因）**

- **寫死的依賴**：業務程式碼直接 `new` 具體類別，客戶端和實作緊緊綁在一起
- **擴充困難**：每多一種產品，就要回頭修改所有建立產品的地方，違反開放封閉原則（Open/Closed Principle）

**為什麼是個問題（壞處）**

- **耦合太高**：業務邏輯和建立細節糾纏在一起，換一種產品就是一次大範圍修改
- **職責散落**：建立物件的邏輯分散在系統各處，建構子一改參數，所有呼叫端都要跟著改

**為什麼要用 Factory Method**

- **解耦**：客戶端只認得產品介面，不需要知道具體類別
- **好擴充**：新增產品只要新增一組子類別，再改挑選 Creator 的那一處，用到產品的業務流程不用動

## When：何時使用？

- **無法預知具體型別**：寫程式的當下，還不知道執行時會用到哪些具體產品
- **讓別人擴充你的框架**：你寫的是函式庫或框架，想讓使用者替換內部元件，又不想讓他們改你的原始碼
- **想控制建立過程**：希望重用既有物件（物件池、快取），而不是每次都 `new` 一個新的

## Where：從哪裡下手？

- **一堆 `new` 的地方**：客戶端程式碼裡大量 `new` 同一族類別，而且這族類別會隨需求增加，例如配送方式、付款方式、匯出格式
- **`switch` 判斷型別再 `new`**：看到 `if (type == "Truck") new Truck()` 這種寫法，就是最明確的訊號
- **Creator 的核心流程**：在基底類別裡找出「流程固定、只有建立的產品不同」的那段業務邏輯

## Who：誰該負責？

**架構師與資深開發者**判斷物件建立的複雜度值不值得抽出來，**每一位開發者**新增產品時沿著既有的工廠方法擴充，不在呼叫端再塞一個 `else if`

## How：如何實作？

1. **定義產品介面**：所有產品實作同一個介面，客戶端用一致的方式操作它們
2. **宣告工廠方法**：在 Creator 宣告一個抽象方法，回傳型別是產品介面
3. **建立具體 Creator**：每種產品各一個 Creator 子類別，覆寫工廠方法回傳對應的產品
4. **改寫客戶端**：原本直接 `new` 的地方，改成呼叫工廠方法

## 實戰：物流系統加入海運

系統一開始只支援卡車陸運（Truck），業務擴張之後要加上船舶海運（Ship）

### 使用前：充滿條件判斷的緊密耦合

```cs
public class LogisticsApp
{
    public void ShipCargo(string transportType)
    {
        // 客戶端必須知道所有具體類別，還要自己判斷
        if (transportType == "Truck")
        {
            var truck = new Truck();
            truck.Deliver();
        }
        else if (transportType == "Ship")
        {
            var ship = new Ship();
            ship.Deliver();
        }
    }
}
```

### 問題點

- **違反開放封閉原則**：每多一種運輸方式（例如空運），就要改 `ShipCargo`
- **緊密耦合**：`LogisticsApp` 認得每一個具體產品，`Truck` 的建構子多一個參數，它就得跟著改
- **維護惡夢**：`if-else` 鏈只會越來越長，讀起來累，改起來容易漏

### 使用後：讓子類別決定要建立什麼

**步驟 1：定義產品介面，具體產品各自實作**

```cs
public interface ITransport
{
    void Deliver();
}

public class Truck : ITransport
{
    public void Deliver() => Console.WriteLine("陸運送貨中");
}

public class Ship : ITransport
{
    public void Deliver() => Console.WriteLine("海運送貨中");
}
```

**步驟 2：基底 Creator 宣告工廠方法，具體 Creator 負責產生產品**

```cs
public abstract class Logistics
{
    // 工廠方法
    protected abstract ITransport CreateTransport();

    // 業務流程只跟介面互動
    public void PlanDelivery()
    {
        ITransport transport = CreateTransport();
        transport.Deliver();
    }
}

public class RoadLogistics : Logistics
{
    protected override ITransport CreateTransport() => new Truck();
}

public class SeaLogistics : Logistics
{
    protected override ITransport CreateTransport() => new Ship();
}
```

**步驟 3：客戶端只挑 Creator，不碰具體產品**

```cs
Logistics logistics = order.IsOverseas ? new SeaLogistics() : new RoadLogistics();
logistics.PlanDelivery();
```

要加空運，就是新增 `Plane` 和 `AirLogistics` 兩個類別，再改步驟 3 挑選 Creator 的那一行，`Logistics.PlanDelivery` 一行都不用改，條件判斷沒有消失，只是從散落各處收斂到一個地方

> 注意 `PlanDelivery` 才是重點：Factory Method 不是「一個會 new 東西的方法」而已，而是基底類別裡有一段共用流程，流程中需要的那個物件交給子類別決定

## .NET 裡的 Factory Method

這個模式在 .NET 基礎類別庫裡其實很常見，只是你平常不會特別注意：

- **`IEnumerable<T>.GetEnumerator()`**：`List<T>`、`HashSet<T>`、`Dictionary<TKey, TValue>` 各自回傳自己的列舉器，`foreach` 只認得 `IEnumerator<T>`，這正是工廠方法，也是[迭代器模式](/posts/iterator/)的入口
- **`DbConnection.CreateCommand()`**：公開方法內部呼叫 `protected abstract DbCommand CreateDbCommand()`，`SqlConnection` 回傳 `SqlCommand`，Npgsql 的連線回傳 `NpgsqlCommand`，和上面的 `Logistics` 是同一個結構

## 現代 C#：多數時候 DI 就夠了

GoF 原版要求每種產品配一個 Creator 子類別，在有 DI 容器的 ASP.NET Core 專案裡，這常常是過度設計，比較常用的是下面兩種寫法：

```cs
// 1. 註冊時用委派決定要建立什麼
builder.Services.AddScoped<ITransport>(sp =>
{
    var options = sp.GetRequiredService<IOptions<ShippingOptions>>().Value;
    return options.Mode == "Sea" ? new Ship() : new Truck();
});

// 2. .NET 8 之後的 Keyed Services，用 key 取不同實作
builder.Services.AddKeyedScoped<ITransport, Truck>("road");
builder.Services.AddKeyedScoped<ITransport, Ship>("sea");

public class DispatchService([FromKeyedServices("sea")] ITransport transport) { }
```

框架裡的 `IHttpClientFactory`、`IOptionsFactory<TOptions>` 名字裡都有 Factory，它們是「把建立過程集中管理」的工廠，但不是靠子類別覆寫的 GoF Factory Method，別混為一談

日常說的「工廠」還有兩種也不是它：**靜態工廠方法**像 [Value Object 的建立方法](/posts/ddd-entity-value-object/)，用途是擋掉不合法的物件，**簡單工廠**是一個裝著 `switch` 的方法，把挑選收在一處，兩者都沒有子類別覆寫，Code Review 時先講清楚是哪一種，免得為了驗證參數蓋出一整套 Creator

什麼時候還值得用原版的子類別寫法？當基底類別真的有一段**共用流程**，而且你寫的是要給別人擴充的框架或函式庫，例如上面的 `DbConnection`，如果只是「依設定決定 new 哪個類別」，一個註冊委派就解決了

## 導入與測試

- **從散落的 `new` 開始收**：先把各處的 `new Truck()`、`new Ship()` 搬進同一個方法，行為不變，之後再決定要不要拆成 Creator 子類別，只是挑型別的話停在這一步就好
- **每張訂單各自挑產品時**：上面兩種 DI 寫法，一個看設定、一個把 key 寫死在建構子，都不看訂單內容，要依 `order.IsOverseas` 決定，就把 `GetRequiredKeyedService<ITransport>(key)` 收進一個專門挑選的類別，或用[策略模式](/posts/strategy/)依 key 查表的寫法，別讓業務程式碼到處注入 `IServiceProvider`
- **測流程**：在測試裡寫一個 `Logistics` 的子類別，`CreateTransport` 回傳會記錄呼叫的替身，就能驗證 `PlanDelivery` 有沒有呼叫 `Deliver`
- **測挑選**：key 沒註冊時編譯照樣過，解析的那一刻才丟例外，所以每個 key 都要在測試裡解析一次

## 優缺點

- **消除緊密耦合**：Creator 和具體產品解耦，客戶端只認介面
- **單一職責**：建立物件的邏輯集中在工廠方法裡
- **開放封閉**：新增產品不影響既有的業務流程，只有挑選 Creator 的地方要改
- **代價是類別變多**：每種產品都要一個 Creator 子類別，產品種類一多，結構就變得冗長

## 相關模式

- **[抽象工廠（Abstract Factory）](/posts/abstract-factory/)**：要建立的是「一組彼此搭配的產品」時，就從 Factory Method 升級到 Abstract Factory，它的每個建立方法通常就是一個工廠方法
- **[樣板方法（Template Method）](/posts/template-method/)**：`PlanDelivery` 固定流程、子類別填空的寫法，本身就是 Template Method，Factory Method 可以看成它專門處理「建立物件」那一步的特例
- **[原型（Prototype）](/posts/prototype/)**：不想為每種產品寫一個 Creator 子類別時，改成複製一個現成的原型物件也是一條路
