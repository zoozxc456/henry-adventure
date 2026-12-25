---
title: 建造者模式（Builder）
description: "new Car(2, true, false, \"V8\") 裡的 true 和 false 到底是什麼？用 5W1H 拆解 Builder：分步驟組出複雜物件，對照 .NET 的 WebApplicationBuilder，也說清楚什麼時候 object initializer 和 required 就夠了"
pubDate: 2026-06-07
tags: [design-patterns, csharp, creational]
series: design-patterns
seriesOrder: 4
---

前兩篇的工廠都是「一次就把物件交給你」，可是有些物件不是一行 `new` 就能好好生出來的：參數一大串、有的可選、有的有順序，Builder 把建立過程拆成一個一個步驟，讓你只做需要的那幾步

## What：是什麼？

- **定義**：一種建立型模式，讓你分步驟建構複雜的物件
- **核心本質**：把物件的「建構過程」和「物件本身的表示」分開，同一套步驟可以產出不同的表現形式，同時避免一個塞滿參數的巨大建構子
- **四個角色**：Builder（宣告建構步驟的介面）、Concrete Builder（實作步驟並保存半成品）、Director（選用，封裝常用的步驟順序）、Product（最後拿到的成品）

## Why：為什麼？

**為什麼會發生（成因）**

- **伸縮建構子（Telescoping Constructor）**：物件有很多可選參數，只好寫一堆多載的建構子，或是一個有十幾個參數的建構子
- **初始化有順序**：有些物件要經過好幾個有先後的步驟才算完成，例如蓋房子要先牆、再地板、再門、最後屋頂，全塞在建構子裡就很亂

**為什麼是個問題（壞處）**

- **難用**：呼叫端得替用不到的參數傳 `null` 或預設值，程式碼又醜又容易傳錯位置
- **組合爆炸**：要支援各種配置組合，最後可能變成一大串子類別

**為什麼要用 Builder**

- **分步驟建構**：只做需要的步驟，物件還沒完成前不會被別人拿去用
- **建構過程可以重用**：同一套步驟交給不同的 Builder，可以產出完全不同的產品，例如木造屋和石造屋

## When：何時使用？

- **建構子參數多到難以管理**：超過四、五個，而且有好幾個是可選的
- **初始化需要多個步驟，而且順序重要**
- **同一套建構流程要產出不同表現形式**：例如同樣的配置，要產出一台車，也要產出它的使用手冊

## Where：從哪裡下手？

- **複雜物件的建立點**：那些初始化狀態很複雜的 Service 或 Entity，建立它們的地方就是候選
- **重複的組裝流程**：好幾個地方都在用相同的順序組同一種物件，就把流程抽成 Director，把步驟抽成 Builder 介面
- **測試程式碼**：每個測試都在 `new` 一個欄位很多的物件，只為了改其中一個值，這是 Test Data Builder 的好場合

## Who：誰該負責？

**系統架構師**定義複雜物件有哪些建構步驟，**開發者**把初始化流程收進 Builder，不讓建構細節干擾業務程式碼

## How：如何實作？

1. **定義 Builder 介面**：宣告建構物件需要的共同步驟，例如 `SetSeats()`、`SetEngine()`
2. **實作具體 Builder**：每種產品變體一個 Builder，各自實作建構步驟
3. **建立 Director（選用）**：把常用的步驟順序封裝起來，讓客戶端一個呼叫就拿到常見配置
4. **取得成品**：最後透過 Builder 的 `GetResult()` 拿到建構完成的物件

## 實戰：車輛製造系統

`Car` 可以有不同數量的座椅、不同的引擎、要不要 GPS，我們不想要一個什麼都收的超級建構子

### 使用前：巨大建構子

```cs
public class Car
{
    public Car(int seats, bool hasGps, bool hasTripComputer, string engineType)
    {
        // 屬性越多，這個建構子就越難用
    }
}

// 呼叫端：true 和 false 各代表什麼？
var car = new Car(2, true, false, "V8");
```

### 問題點

- **參數地獄**：讀程式的人看不出每個 `true`、`false` 是什麼意思
- **沒辦法彈性配置**：不需要行車電腦的車款，也得硬傳一個 `false`

### 使用後：分步驟精準建構

**步驟 1：產品改成可以逐步設定，再定義 Builder 介面**

```cs
public class Car
{
    public int Seats { get; set; }
    public string Engine { get; set; } = "";
    public bool HasGps { get; set; }
    public bool HasTripComputer { get; set; }
}

public class Manual
{
    private readonly List<string> _sections = new();

    public void AddSection(string text) => _sections.Add(text);
}

public interface ICarBuilder
{
    void Reset();
    void SetSeats(int number);
    void SetEngine(string engine);
    void SetGps(bool hasGps);
    void SetTripComputer(bool hasTripComputer);
}
```

**步驟 2：實作具體 Builder，車和手冊各一個**

```cs
public class CarBuilder : ICarBuilder
{
    private Car _car = new();

    public void Reset() => _car = new Car();
    public void SetSeats(int number) => _car.Seats = number;
    public void SetEngine(string engine) => _car.Engine = engine;
    public void SetGps(bool hasGps) => _car.HasGps = hasGps;
    public void SetTripComputer(bool hasTripComputer) => _car.HasTripComputer = hasTripComputer;

    public Car GetResult()
    {
        if (_car.Engine == "")
            throw new InvalidOperationException("還沒設定引擎");   // 半成品不交出去

        var result = _car;
        Reset();   // 交出成品後重置，下一台車從頭開始
        return result;
    }
}

public class CarManualBuilder : ICarBuilder
{
    private Manual _manual = new();

    public void Reset() => _manual = new Manual();
    public void SetSeats(int number) => _manual.AddSection($"本車有 {number} 個座位");
    public void SetEngine(string engine) => _manual.AddSection($"引擎：{engine}");
    public void SetGps(bool hasGps) => _manual.AddSection(hasGps ? "GPS 使用說明" : "本車未配備 GPS");
    public void SetTripComputer(bool hasTripComputer) => _manual.AddSection(hasTripComputer ? "行車電腦使用說明" : "本車未配備行車電腦");

    public Manual GetResult()
    {
        var result = _manual;
        Reset();
        return result;
    }
}
```

`GetResult()` 刻意不放進介面，因為車和手冊是兩種毫不相干的型別，硬要共用介面只會逼出 `object`

**步驟 3：用 Director 封裝常用配置**

```cs
public class Director
{
    public void ConstructSportsCar(ICarBuilder builder)
    {
        builder.Reset();
        builder.SetSeats(2);
        builder.SetEngine("Sport Engine");
        builder.SetGps(true);
        // 沒有行車電腦，這一步就不用呼叫
    }
}

var director = new Director();

var carBuilder = new CarBuilder();
director.ConstructSportsCar(carBuilder);
Car car = carBuilder.GetResult();

var manualBuilder = new CarManualBuilder();
director.ConstructSportsCar(manualBuilder);
Manual manual = manualBuilder.GetResult();
```

同一套「跑車」步驟，一次產出車，一次產出對應的手冊，這就是「建構過程和表示分離」的意思

## .NET 裡的 Builder

Builder 可能是 .NET 裡最常見的建立型模式，你每天都在用：

- **`WebApplication.CreateBuilder(args)`**：先拿到 `WebApplicationBuilder`，一步一步設定 `Services`、`Configuration`、`Logging`，最後 `Build()` 才得到 `WebApplication`
- **`StringBuilder`**：一段一段 `Append`，最後 `ToString()` 取得成品，避免反覆配置字串
- **`DbContextOptionsBuilder`、`ModelBuilder`**：EF Core 的設定和模型對應都是分步驟建構
- **`UriBuilder`、`SqlConnectionStringBuilder`**：用具名屬性組出一個格式容易寫錯的字串

其中 `StringBuilder` 和 `DbContextOptionsBuilder` 是**流暢介面**（Fluent Interface）版本，每個步驟回傳 Builder 自己，讓呼叫可以串起來，測試裡最常寫的就是這種 Test Data Builder：

```cs
public class OrderBuilder
{
    private string _customerId = "C001";
    private readonly List<OrderItem> _items = new();

    public OrderBuilder ForCustomer(string customerId)
    {
        _customerId = customerId;
        return this;
    }

    public OrderBuilder WithItem(string sku, int quantity, decimal price)
    {
        _items.Add(new OrderItem(sku, quantity, price));
        return this;
    }

    // 沒指定品項就給一筆預設的，每次都交出新的清單，不和 Builder 共用
    public Order Build() => new(
        _customerId,
        _items.Count > 0 ? [.. _items] : [new OrderItem("SKU-1", 1, 100m)]);
}

// 測試只寫出跟這個案例有關的部分，其他欄位都有合理預設值
var order = new OrderBuilder().ForCustomer("VIP001").Build();
```

## 現代 C#：先試 object initializer 和 required

C# 的語法已經幫忙解決了 Builder 原本要處理的一大半問題：

```cs
public class Car
{
    public required string Engine { get; init; }
    public int Seats { get; init; } = 4;
    public bool HasGps { get; init; }
    public bool HasTripComputer { get; init; }
}

var car = new Car { Engine = "V8", Seats = 2, HasGps = true };
```

- **具名初始化**解決了「`true` 是什麼意思」的問題
- **`required`**（C# 11 起）讓必填欄位漏寫時直接編譯失敗
- **`init`** 讓物件建立後不可再改
- **`record` 的 `with`** 可以從一個既有物件複製出改了幾個欄位的新物件

所以只是「參數很多」的話，用不到 Builder，真正值得用 Builder 的情況是：**步驟有順序或互相依賴**、**建立前要做整體驗證**、**同一套步驟要產出不同產品**，或是要給別人一個好讀的流暢 API

## 導入與測試

- **先看參數能不能收成型別**：幾個參數總是一起出現時，問題是[資料泥團](/posts/data-clumps/)，抽成[參數物件](/posts/long-parameter-list/)就會短很多，不一定輪得到 Builder
- **舊建構子留著過渡**：先替巨大建構子標上 `[Obsolete]`，呼叫端分批換成 `CarBuilder` 或 object initializer，編譯器的警告就是待辦清單，清空後再刪
- **測 `GetResult`**：沒呼叫 `SetEngine` 要丟例外，連續建兩台車時，第二台不能帶到第一台的設定，這兩件事最容易在改 Builder 時壞掉
- **Builder 不要共用**：`CarBuilder` 身上存著半成品，註冊成 Singleton 讓多個請求一起用，兩台車的設定會混在一起，用的時候再 `new` 一個就好

## 優缺點

- **分步建構**：精準控制建構順序，只執行必要的步驟
- **封裝複雜度**：龐大的初始化邏輯從業務類別裡移出去
- **重用建構流程**：同一個 Director 搭配不同 Builder，產出不同類型的產品
- **類別數量膨脹**：介面、Builder、Director 一下多出好幾個類別，物件本身不夠複雜時就是過度設計

## 相關模式

- **[抽象工廠（Abstract Factory）](/posts/abstract-factory/)**：Abstract Factory 一次交出一組產品，Builder 一步一步組出一個產品
- **[組合（Composite）](/posts/composite/)**：組裝樹狀結構的 Composite 物件，常常會用 Builder 來簡化
- **[原型（Prototype）](/posts/prototype/)**：`record` 的 `with` 其實就是「複製一個原型再改幾個欄位」，和 Builder 解決的是相近的問題
