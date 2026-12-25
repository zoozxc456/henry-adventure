---
title: 原型模式（Prototype）
description: "從範本複製一份報價單，改了新單的品項，結果範本也跟著變了，用 5W1H 拆解 Prototype：讓物件自己負責複製自己，看懂 MemberwiseClone、record 的 with 與深淺複製的坑"
pubDate: 2026-06-07
tags: [design-patterns, csharp, creational]
series: design-patterns
seriesOrder: 5
---

前面三篇都在處理「怎麼 new」，Prototype 換個角度：如果手上已經有一個設定好的物件，何不直接複製一份？聽起來很簡單，難的是「複製」這兩個字在 C# 裡有深有淺，複製錯了，bug 會在很遠的地方才冒出來

## What：是什麼？

- **定義**：一種建立型模式，透過複製一個既有的物件（原型）來建立新物件，而不是從類別重新建構
- **核心本質**：把「怎麼複製」的知識放在物件自己身上，呼叫端不必知道它的具體類別，也不必知道它有哪些私有欄位
- **兩個角色**：Prototype（宣告 `Clone` 方法的介面或基底類別）、Concrete Prototype（實作自己的複製邏輯）

## Why：為什麼？

**為什麼會發生（成因）**

- **建立成本高**：物件要讀資料庫、算一堆預設值才建得出來，每次都從頭來太浪費
- **設定組合太多**：同一個類別有幾十種常用配置，為每種配置寫一個子類別或工廠方法並不划算
- **呼叫端只拿得到介面**：手上只有 `IShape`，不知道具體類別，自然沒辦法 `new` 一個一樣的

**為什麼手動複製是個問題（壞處）**

- **漏欄位**：在外面一個欄位一個欄位抄，類別多一個欄位，複製的地方就默默漏掉
- **碰不到私有狀態**：外部程式碼看不到私有欄位，根本無法完整複製
- **共用參考**：只複製了外層物件，裡面的集合還是同一個，改新的連舊的一起改

**為什麼要用 Prototype**

- **複製的責任回到物件本身**：只有物件自己最清楚哪些東西要深複製、哪些可以共用
- **用資料取代子類別**：準備幾個設定好的原型放在登錄表裡，就能取代一堆只差在預設值的子類別

## When：何時使用？

- **物件建立成本明顯高於複製成本**
- **需要大量「差不多、只改幾個欄位」的物件**：範本、預設配置、測試資料
- **程式碼不該依賴要複製的具體類別**：只透過介面操作，卻需要一個一模一樣的新物件

## Where：從哪裡下手？

- **「從範本建立」的功能**：報價單範本、通知信範本、預設的報表設定
- **外部逐欄位複製的程式碼**：看到 `new Foo { A = old.A, B = old.B, ... }`，就是該把複製收回類別裡的訊號
- **含集合或巢狀物件的複製**：這是深淺複製 bug 的高發區

## Who：誰該負責？

**類別的作者**最清楚每個欄位的語意，由作者決定複製時要深要淺並寫進 `Clone`，**Code Reviewer** 特別檢查集合和參考型別的欄位有沒有處理對

## How：如何實作？

1. **宣告複製方法**：在介面或基底類別定義 `Clone()`，回傳型別最好是具體型別或泛型，別回傳 `object`
2. **實作複製邏輯**：先做淺複製，再針對可變的參考型別欄位做深複製
3. **（選用）建立原型登錄表**：把常用的原型用名字登錄起來，需要時取出來複製

## 實戰：從範本建立報價單

業務希望能從「標準方案」範本快速建立報價單，再針對客戶調整品項

### 使用前：MemberwiseClone 的淺複製陷阱

```cs
public class Quote
{
    public string CustomerName { get; set; } = "";
    public List<QuoteLine> Lines { get; set; } = new();

    public Quote Clone() => (Quote)MemberwiseClone();
}

var template = new Quote { Lines = { new("基本方案", 1, 30000m) } };

var quote = template.Clone();
quote.CustomerName = "Henry 商行";
quote.Lines.Add(new QuoteLine("加購模組", 1, 8000m));

Console.WriteLine(template.Lines.Count);   // 2，範本被改了
```

### 問題點

- **`MemberwiseClone` 只做淺複製**：`Lines` 這個參考被原封不動抄過去，新報價單和範本共用同一個 `List`
- **bug 離現場很遠**：下一個從範本建立報價單的業務，才會發現範本裡多了一個莫名其妙的品項
- **`ICloneable` 也幫不上忙**：它的 `Clone()` 回傳 `object`，又沒說是深複製還是淺複製，Microsoft 的框架設計準則本身就建議公開 API 不要實作它

### 使用後：物件自己決定怎麼複製

```cs
public interface IPrototype<T>
{
    T Clone();
}

public sealed record QuoteLine(string Product, int Quantity, decimal UnitPrice);

public class Quote : IPrototype<Quote>
{
    public string CustomerName { get; set; } = "";
    public List<QuoteLine> Lines { get; private set; } = new();

    public Quote Clone()
    {
        var copy = (Quote)MemberwiseClone();   // 先淺複製所有欄位
        copy.Lines = new List<QuoteLine>(Lines);   // 再把可變的集合換成新的
        return copy;
    }
}
```

`QuoteLine` 是不可變的 `record`，在這個純記憶體的範例裡，新舊清單共用同一個 `QuoteLine` 實例沒有問題，只有「清單本身」需要複製一份，這就是為什麼複製的責任要在類別作者身上：只有作者知道哪裡可以共用

**再加一個原型登錄表**

```cs
public class QuoteTemplates
{
    private readonly Dictionary<string, Quote> _templates = new();

    public void Register(string name, Quote prototype) => _templates[name] = prototype;

    public Quote CreateFrom(string name) => _templates[name].Clone();
}

var quote = templates.CreateFrom("標準方案");
```

新增一種方案只是新增一筆資料，不需要新增類別

## .NET 裡的 Prototype

- **`record` 的 `with` 運算式**：`var vip = customer with { Level = "VIP" };` 背後是編譯器產生的複製方法，先複製再改指定的屬性，但它同樣是**淺複製**，`record` 裡放 `List<T>` 一樣會共用
- **`object.MemberwiseClone()`**：所有類別都繼承的 `protected` 方法，是自己實作 `Clone` 最常見的起點
- **`ICloneable`**：歷史悠久但語意模糊，`string`、陣列都實作了它，新的 API 很少再用

## 現代 C#：不可變物件讓 Prototype 幾乎消失

在 C# 裡寫一個完整的 Prototype 階層其實很少見，原因是不可變的設計讓「複製」這件事變得安全又便宜：

- **欄位都是不可變的 `record`** 時，`with` 就是現成的原型複製，淺複製也不會出事
- **集合改用 `ImmutableList<T>`**，就不會有人去改共用的集合，對外只露出 `IReadOnlyList<T>` 還不夠，它只是唯讀的檢視，底層是 `List<T>` 的話，複製之後仍然共用同一份
- **真的要深複製整個物件圖**，與其手寫遞迴，寧可先檢討模型為什麼可變的部分這麼多，用 JSON 序列化再還原看似省事，但還原時碰不到 `private set` 的屬性，上面的 `Quote` 這樣複製，`Lines` 會是空的，而且不會報錯

所以 Prototype 的精神「讓物件自己負責複製」仍然重要，但正式的 `IPrototype` 介面加登錄表，只在「執行期由資料決定有哪些範本」這種情境才值得搬出來

## 導入與測試

- **從外部逐欄位複製換過來**：先補一個測試，把每個欄位都填上非預設值再複製比對，然後把邏輯搬進 `Clone`，同一個測試還要通過，之後新增欄位也靠它提醒
- **複製後改新的，舊的不能變**：對新的 `Quote` 加品項，再檢查範本的 `Lines` 數量，淺複製的 bug 一測就現形
- **範本是 EF Core 實體時別直接用 `Clone`**：`MemberwiseClone` 會連主鍵一起抄，範本正被追蹤時 `Add` 會丟例外，就算替新單換了主鍵，`QuoteLine` 也是實體的話，被追蹤的明細會從範本改掛到新單，範本反而空了，改用 `AsNoTracking()` 讀範本，再逐筆 `new` 出新單和新明細
- **登錄表放在記憶體時**：每台主機各有一份 `QuoteTemplates`，業務在後台改了範本，其他台要重新載入才看得到

## 優缺點

- **不依賴具體類別**：只透過介面就能得到一個一模一樣的新物件
- **省下重複初始化的成本**：昂貴的設定做一次，之後都用複製的
- **用資料取代子類別**：範本是資料，新增範本不用新增類別
- **深淺複製很容易寫錯**：尤其是有循環參考或巢狀集合的物件
- **複製邏輯要跟著欄位維護**：類別新增可變欄位時，要記得回來更新 `Clone`

## 相關模式

- **[工廠方法（Factory Method）](/posts/factory-method/)**：Factory Method 靠子類別決定產品，Prototype 靠複製實例，後者不需要平行的 Creator 階層
- **[備忘錄（Memento）](/posts/memento/)**：保存物件狀態的快照時，常常需要用到同樣的複製技巧
- **[組合（Composite）](/posts/composite/)**、**[裝飾器（Decorator）](/posts/decorator/)**：這兩種結構複雜的物件，從原型複製往往比從頭組裝簡單
