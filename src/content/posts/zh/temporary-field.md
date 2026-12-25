---
title: 暫時欄位（Temporary Field）
description: "只有某個方法執行時才有值的欄位，會讓物件狀態變得難以預測，還埋下執行緒安全的地雷，用 5W1H 拆解 Temporary Field，再用 C# 尋路演算法示範 Method Object"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 8
---

## What：是什麼？

- **定義**：類別裡的某個欄位不是隨時都有值、有意義，只在**特定演算法或特定條件下**才會被設值和使用，其他時候都是閒置、`null` 或無效的狀態
- **核心問題**：物件的欄位應該代表它整個生命週期中相對一致的**狀態**，暫時欄位破壞了這種一致性，讓物件的狀態難以預測

## Why：為什麼？

**為什麼會發生（成因）**

最常見的原因是**想避免寫出參數過多的方法**：某個演算法需要大量輸入，於是把這些輸入宣告成類別欄位，而不是用參數傳遞，方法看起來很「乾淨」，實際上只是把複雜度轉移並藏起來（把[過長參數列表](/posts/long-parameter-list/)藏進欄位，問題並沒有消失）

**為什麼必須重視**

1. **造成混淆、破壞預期**：使用物件的人會預期欄位都有意義，時有時無的欄位只會讓人困惑：「這個欄位做什麼的？為什麼現在是 `null`？我要先設定它嗎？」
2. **藏住方法真正的依賴**：用到暫時欄位的方法，簽名看不出它到底需要哪些資料，`Calculate()` 遠不如 `Calculate(CalculationParameters parameters)` 清楚
3. **很容易出現執行緒安全問題**：這是最致命的風險，多個執行緒同時對**同一個物件實例**呼叫這個演算法，會互相覆寫欄位的值，結果完全錯亂，而且是很難重現的併發 Bug
4. **通常是更大問題的症狀**：暫時欄位往往代表類別承擔了太多職責，或某個複雜演算法沒有被好好封裝，是該做更深層重構的訊號

## When：何時處理？

- **警覺時機**：某個欄位總是在某個方法被呼叫**之前**才被賦值
- **行動訊號**：
  - 在偵錯時觀察物件，發現大部分欄位長時間都是 `null` 或沒意義的初始值
  - 看到這樣的模式：設定物件的幾個欄位，呼叫一個方法，然後可能再把那幾個欄位清空

## Where：從哪裡下手？

- 包含複雜、多步驟演算法的類別
- 逐一檢查類別裡的每個欄位，問自己：「這個欄位在物件存活的任何時刻，都代表有效的狀態嗎？」

## Who：誰該負責？

**每一位開發者**，想用「加個欄位」省掉傳參數時，先確認它在物件的整個生命週期都有意義

## How：如何解決？

核心思想是**替這份暫時狀態和專屬的演算法，建立一個屬於它們自己的家**

1. **主要手段：提煉類別（Extract Class）**
   通常會走向**以方法物件取代方法**（Replace Method with Method Object）：把暫時欄位連同專門使用它們的演算法，一起搬到一個全新的類別，原本的類別不再持有這些欄位，而是建立這個「方法物件」並把工作委派給它
2. **簡化 `null` 檢查：引入 Null 物件（Introduce Null Object）**
   如果程式碼裡到處都在檢查暫時欄位是不是 `null`，可以建立一個代表「空狀態」的特殊物件，提供預設、無害的行為，消掉大量的 `if (field != null)`，例如 .NET 的 `NullLogger`，寫日誌時什麼都不做，但「查不到資料」不適合這樣處理，錯誤會被默默吞掉
3. **依狀態才有值的欄位：收成一個物件**
   `Order` 的 `CancelledAt`、`CancelReason` 只有取消後才有值，這和演算法無關，方法物件幫不上忙，把它們收成一個可為 `null` 的 `Cancellation`，要嘛整組都有，要嘛整組沒有，如果每個狀態的行為也不同，再看[狀態模式](/posts/state/)

**何時可以忽略**

- **算一次就留著的快取**：值算出來就不再改變，只是還沒算之前是空的，用 `Lazy<T>` 表達更清楚，寫法見[單例模式](/posts/singleton/)
- **專門用來收集資料的物件**：[建造者](/posts/builder/)的欄位在呼叫 `Build()` 之前本來就不完整，這正是它的工作

## 實戰：遊戲裡的尋路器

遊戲裡有個 `Pathfinder`，負責依地圖算出從起點到終點的最短路徑，尋路演算法（例如 A\*）在計算過程中需要暫存很多中間狀態，像是「待探索節點」、「已探索節點」

### 重構前

為了避免在演算法各步驟之間傳一堆參數，所有輸入和中間狀態都被宣告成 `Pathfinder` 的私有欄位：

```cs
public class Node
{
    public int X { get; set; }
    public int Y { get; set; }
}

public class Pathfinder
{
    // === 暫時欄位 ===
    // 只有 FindPath 執行期間才有意義，其他時候都是 null 或過期資料
    private List<Node> _map;
    private Node _startNode;
    private Node _endNode;
    private List<Node> _openList;   // 演算法的中間狀態
    private List<Node> _closedList; // 演算法的中間狀態

    public List<Node> FindPath(Node start, Node end, List<Node> map)
    {
        // 先把參數塞進欄位，讓演算法其他部分取用
        _map = map;
        _startNode = start;
        _endNode = end;
        _openList = new List<Node>();
        _closedList = new List<Node>();

        // ... 複雜的 A* 實作，大量讀寫 _openList、_closedList ...

        // 回傳結果，暫時欄位就留在物件裡，等下次呼叫被覆寫
        return new List<Node>();
    }
}
```

### 問題點

- **狀態混亂**：只有 `FindPath` **正在執行**的那一瞬間，這些欄位才有意義，其他時候都是過期的垃圾資料
- **隱藏的依賴**：`FindPath` 內部隱性地依賴物件狀態，難以追蹤
- **不是執行緒安全的**：最嚴重的問題，多個執行緒共用**同一個** `Pathfinder` 時會互相覆寫 `_openList`、`_closedList`，結果徹底錯亂，在 ASP.NET Core 裡把它註冊成 Singleton 就會直接踩到
- **違反單一職責**：`Pathfinder` 同時「提供尋路服務」又「保存某一次尋路任務的完整狀態」

### 重構後

用 **Replace Method with Method Object**，把演算法連同它需要的欄位封裝成專屬類別

**步驟 1：建立方法物件**

`PathfindingJob` 代表「一次獨立的尋路任務」，原本的暫時欄位在這裡變成正式的成員：

```cs
public class PathfindingJob
{
    private readonly List<Node> _map;
    private readonly Node _startNode;
    private readonly Node _endNode;
    private readonly List<Node> _openList = new();
    private readonly List<Node> _closedList = new();

    // 這次任務需要的所有資料都從建構子進來
    public PathfindingJob(Node start, Node end, List<Node> map)
    {
        _map = map;
        _startNode = start;
        _endNode = end;
    }

    public List<Node> Execute()
    {
        // ... 原本的 A* 實作搬到這裡，使用 _openList、_closedList ...
        return new List<Node>();
    }
}
```

**步驟 2：讓原本的類別只負責委派**

```cs
public class Pathfinder
{
    // 沒有任何欄位，是無狀態的服務
    public List<Node> FindPath(Node start, Node end, List<Node> map)
    {
        var job = new PathfindingJob(start, end, map);
        return job.Execute();
    }
}
```

### 重構後的好處

- **狀態清楚又安全**：`PathfindingJob` 的生命週期就等於一次演算法的執行，不會有過期或混亂的狀態
- **執行緒安全**：每次尋路都建立新的 `PathfindingJob`，各執行緒有自己的資料，併發問題從根本上消失（前提是傳進來的地圖本身不會被同時修改）
- **職責單一**：`Pathfinder` 只是服務入口，`PathfindingJob` 專心完成一次尋路計算
- **更好理解**：一次尋路需要的資料全都寫在 `PathfindingJob` 的建構子上，不再有隱藏的狀態依賴

## 在 .NET 專案裡

- **註冊成 Scoped 也不保證安全**：同一個請求裡用 `Task.WhenAll` 同時算兩條路徑，用到的還是同一個 `Pathfinder`，欄位一樣會互相覆寫，讓服務沒有可變欄位才是根本的解法
- **編譯器會先提醒你**：開啟可為 null 參考型別後，重構前那種沒在建構子給值的 `_map`、`_openList` 會出現警告 CS8618，這時加上 `= null!` 只是把警告關掉，先想想它該不該是欄位
- **`Cancellation` 不必開新資料表**：用 EF Core 的 `OwnsOne` 就能存成 `Order` 那張表裡的幾個欄位，沒取消的訂單讀出來是 `null`
