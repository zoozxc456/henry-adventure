---
title: 享元模式（Flyweight）
description: "一百萬筆物流事件，每筆都帶一份一模一樣的物流商資料，記憶體就這樣被吃光，用 5W1H 拆解 Flyweight：把重複的內在狀態抽出來共用，也說清楚為什麼大多數業務系統根本用不到它"
pubDate: 2026-06-07
tags: [design-patterns, csharp, structural]
series: design-patterns
seriesOrder: 12
---

Flyweight 是一個純粹為了效能而存在的模式，它不讓程式碼更好讀，通常還會讓程式碼更難讀，所以這篇的 When 段落比其他篇都重要：先量測，確認記憶體真的是被大量重複的物件吃掉，才輪得到它

## What：是什麼？

- **定義**：一種結構型模式，透過共用多個物件之間相同的部分，讓有限的記憶體能容納大量物件
- **核心本質**：把物件的狀態拆成兩半，**內在狀態**（Intrinsic State）是不變、可共用的部分，**外在狀態**（Extrinsic State）是每個物件各自不同的部分，前者只存一份，後者由呼叫端保存或傳入
- **三個角色**：Flyweight（只包含內在狀態的共用物件，必須不可變）、Flyweight Factory（管理共用池，相同的內在狀態只建立一次）、Client（保存外在狀態，使用時再和 Flyweight 搭配）

## Why：為什麼？

**為什麼會發生（成因）**

- **物件數量非常大**：幾十萬、幾百萬筆資料同時存在記憶體裡
- **每個物件都帶著一大塊重複的資料**：同一家物流商的名稱、網址範本、說明文字，被複製到每一筆事件裡

**為什麼是個問題（壞處）**

- **記憶體被重複資料佔滿**：真正不同的只有時間和地點，卻為了那幾個欄位複製了整份物流商資料
- **GC 壓力**：物件越多，垃圾回收越頻繁、停頓越久，整個服務的延遲都跟著變差

**為什麼要用 Flyweight**

- **記憶體用量從「物件數 × 物件大小」降到「物件數 × 外在狀態大小 + 共用物件大小」**

## When：何時使用？

- **同時滿足以下全部條件才考慮**：
  - 程式需要非常大量的相似物件
  - 這些物件已經量測證實佔用了大部分記憶體
  - 物件的狀態大部分可以抽成共用、不可變的內在狀態
- **不該使用**：一般的 CRUD 系統、一次只處理一個請求的幾十筆資料，Flyweight 只會增加複雜度，換不到任何好處

## Where：從哪裡下手？

- **記憶體分析工具的結果**：用 `dotnet-counters` 看 GC 和堆積大小，用記憶體分析工具找出數量最多的型別，看看裡面是不是有大量內容相同的字串或物件
- **大量資料的匯入、批次處理、記憶體快取**
- **重複的參考資料**：國家、幣別、物流商、商品分類，這些值的種類很少，卻在每一筆資料裡都存了一份

## Who：誰該負責？

**負責效能的資深開發者**根據量測結果決定要不要引入，**Code Reviewer** 盯住共用物件有沒有被偷偷加上可變的欄位

## How：如何實作？

1. **拆分狀態**：找出哪些欄位在大量物件之間是重複的（內在），哪些是每個物件獨有的（外在）
2. **把內在狀態做成不可變類別**：這就是 Flyweight
3. **建立 Flyweight Factory**：用字典快取，相同的內在狀態只建立一次
4. **原本的物件只保留外在狀態加一個 Flyweight 參考**

## 實戰：大量物流追蹤事件

批次作業要把一百萬筆物流追蹤事件載入記憶體做分析，物流商只有十幾家

### 使用前：每筆事件都帶一份完整的物流商資料

```cs
public class TrackingEvent
{
    public DateTime OccurredAt { get; set; }
    public string Location { get; set; } = "";
    public string Status { get; set; } = "";

    // 以下每筆都一樣，只要是同一家物流商
    public string CarrierName { get; set; } = "";
    public string CarrierCode { get; set; } = "";
    public string TrackingUrlTemplate { get; set; } = "";
    public string CustomerServicePhone { get; set; } = "";
}

var events = rows.Select(row => new TrackingEvent
{
    OccurredAt = row.OccurredAt,
    Location = row.Location,
    Status = row.Status,
    CarrierName = row.CarrierName,           // 每筆都是新的字串
    CarrierCode = row.CarrierCode,
    TrackingUrlTemplate = row.TrackingUrlTemplate,
    CustomerServicePhone = row.CustomerServicePhone,
}).ToList();
```

### 問題點

- **一百萬份重複的物流商字串**：從資料庫或檔案讀出來的字串，即使內容一樣，也是各自獨立的物件
- **大部分記憶體花在不會變的資料上**

### 使用後：物流商資料共用一份

**步驟 1：內在狀態做成不可變的 Flyweight**

```cs
public sealed record Carrier(string Code, string Name, string TrackingUrlTemplate, string CustomerServicePhone);
```

**步驟 2：Flyweight Factory 確保同一家物流商只建立一次**

```cs
public class CarrierFactory
{
    private readonly Dictionary<string, Carrier> _carriers = new();

    public Carrier Get(string code, Func<Carrier> create)
    {
        if (!_carriers.TryGetValue(code, out var carrier))
        {
            carrier = create();
            _carriers[code] = carrier;
        }
        return carrier;
    }
}
```

**步驟 3：事件只保留外在狀態加一個參考**

```cs
public readonly record struct TrackingEvent(DateTime OccurredAt, string Location, string Status, Carrier Carrier);

var carriers = new CarrierFactory();
var events = rows.Select(row => new TrackingEvent(
    row.OccurredAt,
    row.Location,
    row.Status,
    carriers.Get(row.CarrierCode, () => new Carrier(
        row.CarrierCode, row.CarrierName, row.TrackingUrlTemplate, row.CustomerServicePhone))
)).ToList();
```

一百萬筆事件，`Carrier` 物件只有十幾個，`TrackingEvent` 改成 `record struct` 存在 `List` 的陣列裡，也省下了每筆一個物件標頭的成本

這個 `CarrierFactory` 是單執行緒的版本，批次作業裡夠用，多執行緒共用時改成 `ConcurrentDictionary` 的 `GetOrAdd`

## .NET 裡的 Flyweight

- **字串駐留（String Interning）**：程式碼裡的字串常值會被駐留，內容相同的常值共用同一個實例，執行期產生的字串可以用 `string.Intern` 手動駐留，但駐留的字串通常不會被回收，用在種類有限的值上才安全
- **`CultureInfo.GetCultureInfo("zh-TW")`**：回傳快取起來的唯讀實例，同樣的文化名稱拿到的是同一個物件，和 `new CultureInfo("zh-TW")` 每次建立新的不一樣
- **列舉與小型值型別**：把重複的字串狀態改成 `enum` 或小的 `struct`，在 C# 裡常常比正式的 Flyweight 更簡單有效

## 現代 C#：大多數時候你不需要它

Henry 在業務系統裡真正寫過 Flyweight 的次數屈指可數，因為：

- **ORM 和序列化通常不需要這種優化**：一個 API 請求處理幾十筆資料，重複的字串根本不構成問題
- **很多資料不必全部載入**：只是加總或逐筆處理的話，在資料庫裡彙總，或用 [`IAsyncEnumerable<T>`](/posts/iterator/) 串流讀取，記憶體問題就先消失了
- **有更輕量的替代**：`enum`、`record struct`、把重複資料正規化成一個 ID 再查表
- **先量再做**：沒有記憶體分析的數字就動手，十之八九是在優化不存在的問題

它真正有價值的地方是遊戲引擎、文字編輯器（每個字元共用字型資訊）、大量資料的記憶體內分析這類情境

## 導入與測試

- **前後各量一次**：用同一批資料，載入完成、`events` 還在使用時呼叫 `GC.GetTotalMemory(forceFullCollection: true)`，比較改寫前後的差距，省下的量撐不起這份複雜度就退回去
- **使用端不用一次全改**：`TrackingEvent` 換成持有 `Carrier` 之後，先留一個轉呼叫 `Carrier.Name` 的唯讀屬性 `CarrierName`，讀取的程式碼照舊能用，再慢慢清掉
- **測共用要比參考**：`record` 的 `==` 比的是內容，兩個各自建立的 `Carrier` 也會相等，要驗證 `CarrierFactory` 真的只建一次，得用 `ReferenceEquals`
- **共用池只進不出**：批次作業結束就跟著回收，搬進長期執行的服務就不同了，物流商改了客服電話，池子裡還是舊的，key 的種類沒有上限時，記憶體也會一直長

## 優缺點

- **大幅節省記憶體**：物件數量越大，效果越明顯
- **降低 GC 壓力**
- **程式碼變複雜**：狀態被拆成兩半，讀程式的人要理解哪些在共用池裡、哪些由呼叫端保存
- **用 CPU 換記憶體**：建立物件時要多查一次共用池，或在每次呼叫時傳入外在狀態
- **共用物件必須不可變**：一旦有人修改，所有引用它的地方都會受影響

## 相關模式

- **[單例（Singleton）](/posts/singleton/)**：Singleton 整個類別只有一個實例，Flyweight 則是每一種內在狀態一個實例，而且一定不可變
- **[組合（Composite）](/posts/composite/)**：Composite 樹的葉子節點，常常可以做成共用的 Flyweight
- **[工廠方法（Factory Method）](/posts/factory-method/)**：Flyweight Factory 就是一個帶快取的工廠
