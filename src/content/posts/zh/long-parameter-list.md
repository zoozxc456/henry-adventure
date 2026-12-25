---
title: 過長參數列表（Long Parameter List）
description: "參數超過三個就該停下來想想，用 5W1H 拆解 Long Parameter List，再用 C# 航班搜尋範例示範 Introduce Parameter Object"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 5
---

## What：是什麼？

- **定義**：一個方法的簽名裡塞了太多參數
- **判斷標準**：一般來說，參數**超過三個**就構成這個壞味道

## Why：為什麼？

**為什麼會發生（成因）**

- **把多種演算法合在一起**：想讓一個方法處理多種情境，於是加了一堆參數當開關或設定，控制內部流程
- **為了降低耦合**：為了讓類別更獨立，把「建立依賴物件」的責任從方法內部移到呼叫端，結果這些建好的物件全都得從參數傳進來

**為什麼必須重視**

1. **可讀性大幅下降**：`Process(true, false, 10, "TYPE_A", null)` 幾乎沒人能一眼看懂，只能來回對照方法定義
2. **容易出錯**：好幾個參數型別相同時，非常容易把順序搞混，編譯器抓不到，執行時才變成難追的 Bug
3. **脆弱又不穩定**：方法內部只要多需要一個資料，就得改簽名，這個小改動會擴散到**所有**呼叫端
4. **掩蓋了該出現的物件**：長參數列表常常是某個物件在等你發現的訊號，`(street, city, state, zipCode)` 其實就是 `Address`，`(startDate, endDate)` 其實就是 `DateRange`

## When：何時處理？

- **警覺時機**：參數超過 **3 個**（事不過三）
- **行動訊號**：
  - 你或同事呼叫某個方法時，**得一直回去查定義**才能確定參數順序
  - 好幾個參數都是從同一個物件裡取出來，再一起傳進方法
  - 只是加一個小功能，卻得改一整條呼叫鏈

## Where：從哪裡下手？

- **方法簽名**：全面檢視專案裡參數過多的方法
- **資料來源**：這些參數從哪裡來？是不是來自同一個物件？是不是代表一個可以封裝的獨立概念？（如果同一組參數在好幾個方法重複出現，那就是[資料泥團](/posts/data-clumps/)）
- **可計算的參數**：有沒有參數其實能從其他參數或物件算出來，根本不必傳

## Who：誰該負責？

**每一位團隊成員**，想替方法加一個參數之前，先問自己它是不是該屬於某個物件

## How：如何解決？

核心思想是**減少參數數量，讓物件自己傳遞資訊**

1. **主要手段：引入參數物件（Introduce Parameter Object）**
   把一群邏輯上相關的參數封裝成專門的物件，例如 `(x, y, color, size)` 變成 `DrawOptions options`
2. **保持物件完整（Preserve Whole Object）**
   從 `user` 取出 `Name`、`Email`、`Phone` 再分別傳進去，不如直接傳整個 `user`，讓方法自己拿需要的資料
3. **以方法呼叫取代參數（Replace Parameter with Method Call）**
   某個參數的值能從方法內部可存取的物件輕易取得，就在方法內部自己呼叫，不要讓呼叫端傳
4. **以明確方法取代參數（Replace Parameter with Explicit Methods）**
   某個 `bool` 只是用來切換兩種行為，就拆成兩個名字清楚的方法，例如 `Export(data, true)` 變成 `ExportWithHeader(data)` 和 `ExportWithoutHeader(data)`，這種開關包進參數物件沒有用，方法裡的 `if` 一個都沒少

**何時可以忽略**

如果上面的重構會讓兩個原本無關的類別產生不必要的依賴，保留較長的參數列表反而是可以接受的權衡

## 實戰：航班搜尋條件

航班搜尋系統裡有個 `FlightSearchService`，使用者要提供出發地、目的地、去回程日期、乘客人數、艙等等條件才能搜尋

### 重構前

```cs
public class Flight
{
    public string FlightNumber { get; set; }
}

public class FlightSearchService
{
    // 7 個參數，又長又難用
    public List<Flight> SearchFlights(
        string origin,
        string destination,
        DateTime departureDate,
        DateTime returnDate,
        int numberOfAdults,
        int numberOfChildren,
        string cabinClass)
    {
        Console.WriteLine($"出發地: {origin}, 目的地: {destination}");
        Console.WriteLine($"日期: {departureDate:d} - {returnDate:d}");
        Console.WriteLine($"乘客: {numberOfAdults} 成人, {numberOfChildren} 孩童");
        Console.WriteLine($"艙等: {cabinClass}");

        // ... 複雜的搜尋邏輯 ...

        return new List<Flight>();
    }
}
```

呼叫端長這樣，`2, 1` 哪個是成人、哪個是孩童？只能回去翻定義：

```cs
var flights = service.SearchFlights("TPE", "NRT", departure, returnDate, 2, 1, "Economy");
```

### 問題點

- **可讀性差**：一長串參數讓人眼花，看不出每個值的意義
- **容易出錯**：未來如果再加起飛時間、降落時間這類 `DateTime` 參數，順序更容易搞混
- **缺乏彈性**：想加一個「是否直飛」條件，就得改簽名，所有呼叫端跟著改
- **隱藏了概念**：這串參數其實共同代表一個概念「航班搜尋條件」，程式碼卻沒有說出來

### 重構後

用 **Introduce Parameter Object**，把這組相關參數封裝成專屬物件

**步驟 1：建立參數物件**

C# 的 `record` 很適合拿來做不可變的參數物件，這個型別本身就清楚定義了「什麼是航班搜尋條件」，記得替必填屬性加上 `required`（C# 11 起），否則呼叫端漏填時不會有編譯錯誤，只會默默拿到 `null`、`0` 這類預設值：

```cs
public record FlightSearchCriteria
{
    public required string Origin { get; init; }
    public required string Destination { get; init; }
    public required DateTime DepartureDate { get; init; }
    public required DateTime ReturnDate { get; init; }
    public required int NumberOfAdults { get; init; }
    public required int NumberOfChildren { get; init; }
    public required string CabinClass { get; init; }
}
```

**步驟 2：讓方法只收一個參數**

```cs
public class FlightSearchService
{
    public List<Flight> SearchFlights(FlightSearchCriteria criteria)
    {
        Console.WriteLine($"出發地: {criteria.Origin}, 目的地: {criteria.Destination}");
        Console.WriteLine($"日期: {criteria.DepartureDate:d} - {criteria.ReturnDate:d}");
        Console.WriteLine($"乘客: {criteria.NumberOfAdults} 成人, {criteria.NumberOfChildren} 孩童");
        Console.WriteLine($"艙等: {criteria.CabinClass}");

        // ... 搜尋邏輯改用 criteria ...

        return new List<Flight>();
    }
}
```

呼叫端用物件初始化語法，每個值都有名字：

```cs
var criteria = new FlightSearchCriteria
{
    Origin = "TPE",
    Destination = "NRT",
    DepartureDate = departure,
    ReturnDate = returnDate,
    NumberOfAdults = 2,
    NumberOfChildren = 1,
    CabinClass = "Economy",
};

var flights = service.SearchFlights(criteria);
```

### 重構後的好處

- **可讀性高**：`SearchFlights(criteria)` 清楚表達「依這組條件搜尋航班」
- **減少錯誤**：每個值都有屬性名稱，不必再靠順序分辨，漏填 `required` 屬性時編譯器也會擋下來
- **彈性大增**：要加 `bool IsDirectFlight`，只要在 `FlightSearchCriteria` 加一個選填屬性，`SearchFlights` 的簽名和既有呼叫端都**不用動**
- **概念有了家**：「航班搜尋條件」這個領域概念，現在有一個明確的型別代表它

## 在 .NET 專案裡

- **建構子注入七八個服務，不要包成參數物件**：把它們收進一個 `ServiceBag` 只是把訊號蓋掉，這通常代表類別的職責太多，先看[巨大類別](/posts/large-class/)，如果它的工作就是協調好幾個服務，再考慮[門面模式](/posts/facade/)
- **只有一兩個呼叫端時，具名引數就夠了**：`SearchFlights(origin: "TPE", destination: "NRT", ...)` 不必多一個型別，也不會再搞混順序，同一組參數開始出現在好幾個方法時，才值得抽成物件
- **查詢字串可以直接繫結成參數物件**：Minimal API 用 `[AsParameters] FlightSearchCriteria criteria`，漏掉 `required` 的屬性會直接回 400，MVC 用 `[FromQuery]`，但漏掉 `NumberOfAdults` 這種 `int` 時不會報錯，會默默變成 0，要擋就宣告成 `int?` 再加 `[Required]`
- **`CancellationToken` 留在最後一個參數**：它屬於這一次呼叫，不是「航班搜尋條件」的一部分，不要放進 `FlightSearchCriteria`
