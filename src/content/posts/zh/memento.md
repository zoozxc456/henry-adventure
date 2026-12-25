---
title: 備忘錄模式（Memento）
description: "為了做「還原上一步」，把類別的私有欄位全部改成 public，封裝就這樣破了，用 5W1H 拆解 Memento：在不破壞封裝的前提下保存與還原物件狀態，對照 EF Core 的 OriginalValues 與事件溯源"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 18
---

「還原上一步」聽起來很簡單：改之前存一份，要還原就把它放回去，難的是「存一份」：要存的通常是私有欄位，為了讓外面的人存得到，最省事的做法就是全部改成 `public`，然後封裝就沒了，Memento 解決的正是這個矛盾

## What：是什麼？

- **定義**：一種行為型模式，在不破壞封裝的前提下，擷取並保存物件的內部狀態，之後可以把物件還原到這個狀態
- **核心本質**：只有物件自己能建立和讀取自己的快照，保存快照的人只拿到一個不透明的盒子，看不到也改不了裡面的東西
- **三個角色**：Originator（狀態的主人，負責建立快照和從快照還原）、Memento（快照本身，對外不透明）、Caretaker（負責保管快照、決定何時還原，但從不查看快照內容）

## Why：為什麼？

**為什麼會發生（成因）**

- **需要復原、草稿、時間點還原**：編輯到一半想放棄、多步驟流程想回上一步、批次處理失敗想回滾
- **狀態在物件的私有欄位裡**：好的領域物件不會把欄位公開，外面的人無從保存

**為什麼是個問題（壞處）**

- **為了保存狀態而破壞封裝**：把欄位改成公開的 `get; set;`，從此任何人都能繞過業務規則直接改狀態
- **保存邏輯散在外面**：Caretaker 得知道 Originator 有哪些欄位，Originator 每加一個欄位，外面就要跟著改
- **漏存一個欄位**：還原之後看起來正常，其實有一個欄位停在新的值

**為什麼要用 Memento**

- **保存狀態的責任回到物件身上**：只有它知道哪些欄位構成「完整的狀態」
- **封裝不被破壞**：Caretaker 只能保管，不能偷看或竄改

## When：何時使用？

- **需要產生物件狀態的快照，以便之後還原**：復原、草稿、檢查點
- **直接存取物件的欄位會破壞封裝**
- **不該使用**：物件本身就是不可變的 `record`，那保存舊的參考就是快照了，不需要 Memento

## Where：從哪裡下手？

- **編輯器、表單精靈、設定畫面**：任何有「取消」或「上一步」按鈕的地方
- **[Command](/posts/command/) 的 `Undo`**：Command 需要原本的狀態才能復原，Memento 是保存它的好方法
- **長時間的批次處理**：每處理一段就存一個檢查點，失敗時從檢查點重來

## Who：誰該負責？

**Originator 的作者**決定快照包含哪些欄位，新增欄位時同步更新，**使用快照的開發者**注意記憶體成本，限制歷史紀錄的數量

## How：如何實作？

1. **在 Originator 加上 `Save()`**：回傳一個包含目前狀態的 Memento
2. **在 Originator 加上 `Restore(memento)`**：從 Memento 還原狀態
3. **讓 Memento 對外不透明**：C# 裡可以用巢狀的私有型別、`internal` 建構子，或只公開一個標記介面
4. **Caretaker 保管 Memento**：通常是一個堆疊或清單

## 實戰：商品編輯的復原功能

後台的商品編輯頁可以連續修改價格、上架狀態，每一步都要能復原

### 使用前：為了保存狀態公開所有欄位

```cs
public class Product
{
    public string Name { get; set; } = "";
    public decimal Price { get; set; }        // 原本只能透過 ChangePrice 修改
    public bool IsPublished { get; set; }     // 原本只能透過 Publish 修改
}

// Caretaker 自己抄欄位
var backup = new Product { Name = product.Name, Price = product.Price, IsPublished = product.IsPublished };
// ... 使用者編輯
product.Name = backup.Name;
product.Price = backup.Price;
product.IsPublished = backup.IsPublished;
```

### 問題點

- **業務規則被繞過**：`Price` 公開之後，任何人都能設成負數，`ChangePrice` 裡的驗證形同虛設
- **Caretaker 知道太多**：`Product` 多一個 `Stock` 欄位，這段備份程式碼就漏了

### 使用後：讓 Product 自己產生快照

```cs
public class Product
{
    public string Name { get; private set; }
    public decimal Price { get; private set; }
    public bool IsPublished { get; private set; }

    public Product(string name, decimal price) => (Name, Price) = (name, price);

    public void ChangePrice(decimal price)
    {
        if (price < 0) throw new ArgumentOutOfRangeException(nameof(price));
        Price = price;
    }

    public void Publish() => IsPublished = true;

    // Memento：外面拿得到型別，卻看不到也建不出內容
    public sealed class Snapshot
    {
        internal Snapshot(string name, decimal price, bool isPublished) =>
            (Name, Price, IsPublished) = (name, price, isPublished);

        internal string Name { get; }
        internal decimal Price { get; }
        internal bool IsPublished { get; }
    }

    public Snapshot Save() => new(Name, Price, IsPublished);

    public void Restore(Snapshot snapshot) =>
        (Name, Price, IsPublished) = (snapshot.Name, snapshot.Price, snapshot.IsPublished);
}
```

Caretaker 只負責保管：

```cs
public class EditHistory(Product product)
{
    private readonly Stack<Product.Snapshot> _undo = new();

    public void Do(Action<Product> edit)
    {
        var snapshot = product.Save();
        edit(product);           // 編輯丟例外就不留快照
        _undo.Push(snapshot);
    }

    public void Undo()
    {
        if (_undo.TryPop(out var snapshot))
            product.Restore(snapshot);
    }
}

var history = new EditHistory(product);
history.Do(p => p.ChangePrice(399m));
history.Do(p => p.Publish());
history.Undo();   // 回到未上架
```

`internal` 是 C# 裡最實際的折衷：同一個 assembly 裡的程式碼仍然看得到快照內容，但跨 assembly 的 Caretaker 完全看不到，想要更嚴格，可以讓 `Snapshot` 成為 `Product` 的私有巢狀類別，只對外公開一個空的標記介面

這個範例的欄位都是數值和字串，直接指定就好，欄位如果是集合或可變物件，`Save` 和 `Restore` 都要複製一份內容，否則快照和原物件共用同一份資料，之後一改，快照也跟著變，深淺複製的差別可以看[原型模式](/posts/prototype/)

## .NET 裡的 Memento

- **EF Core 的 `OriginalValues`**：DbContext 追蹤實體時，會保存一份屬性值快照，`entry.CurrentValues.SetValues(entry.OriginalValues)` 就能把屬性還原成載入時或上次 `SaveChanges` 時的值，但不包含導覽屬性和集合，這份快照由 EF Core 從外面建立和保管，實體本身完全不知道，所以目的相同，嚴格說不是 GoF 的 Memento
- **序列化快照**：把物件序列化成 JSON 存起來、需要時再反序列化，是最常見的簡易做法，但要注意它通常需要公開的屬性或額外的設定，等於又在封裝上開了一個洞

## 現代 C#：不可變物件和事件溯源

- **不可變的 `record`**：如果 `Product` 本身是不可變的，每次修改都產生一個新物件，那「保存快照」只是保留舊的參考，Memento 自然消失
- **事件溯源（Event Sourcing）**：不保存狀態，而是保存每一次變化的事件，任何時間點的狀態都能重播出來，走的是和 Memento 相反的路，為了加速重播而定期存下的快照，才是 Memento，它是一整套架構決策，不是一個模式就能帶進來的
- **記憶體成本**：每一步都存完整快照，物件大、步驟多時會很可觀，必要時限制歷史深度，或改存差異

## 導入與測試

- **先加快照，再收回 setter**：替 `Product` 加上 `Save` 和 `Restore`，換掉外面抄欄位的程式碼，再把 `set` 改成 `private set`，編譯器會列出還在外面直接改的地方
- **存、改、還原走一圈**：測試裡把每個欄位都改成不同的值再 `Restore`，逐一比對，漏存的欄位會在這裡露出來
- **Web 後台不能照抄 `EditHistory`**：它放在記憶體裡，每個請求都建新的，歷史一定是空的，做成共用又會復原到別人的編輯，和 [Command](/posts/command/) 的歷史是同一個限制，編輯中的上一步留在瀏覽器端，要跨裝置保留的草稿才存資料庫
- **存檔的格式另外定義**：`Snapshot` 的屬性是 `internal`，直接交給 `System.Text.Json` 只會得到 `{}`，要存進資料庫就另外寫一個型別，並帶上版本號
- **舊草稿會遇到新欄位**：`Product` 加了 `Stock` 之後，還原舊草稿時，一般屬性會默默變成 0，標了 `required` 則會丟例外，讀取時依版本補值，或讓過期的草稿直接作廢

## 優缺點

- **不破壞封裝**：狀態的保存和還原都由物件自己負責
- **簡化 Originator**：歷史紀錄的管理交給 Caretaker
- **記憶體成本**：快照太多或太大時會吃掉大量記憶體
- **Caretaker 要管理快照的生命週期**：什麼時候丟掉舊的快照，需要明確的規則

## 相關模式

- **[命令（Command）](/posts/command/)**：Command 執行前先保存 Memento，`Undo` 時用它還原
- **[原型（Prototype）](/posts/prototype/)**：物件的狀態簡單時，直接複製一份整個物件，也是一種快照
- **[迭代器（Iterator）](/posts/iterator/)**：可以用 Memento 保存迭代的位置，之後從同一個地方繼續
- **[狀態（State）](/posts/state/)**：State 管理的是「物件現在處於哪個狀態」，Memento 保存的是「物件某個時間點的完整資料」
