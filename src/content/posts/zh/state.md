---
title: 狀態模式（State）
description: "訂單狀態一多，每個方法裡都是 switch (Status)，用 5W1H 拆解 State：把「每個狀態該怎麼反應」拆成獨立的類別，也比較 enum 加規則表、Stateless 套件與 DDD 聚合裡的做法"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 20
---

每個做過訂單、工單、請假單的人，都寫過 `switch (order.Status)`，剛開始只有三個狀態，一切都很美好，半年後狀態變成九個，每個方法裡都有一個九個分支的 `switch`，State 模式處理的就是這件事，但它不是唯一的解法，這篇也會誠實比較

## What：是什麼？

- **定義**：一種行為型模式，讓物件在內部狀態改變時改變它的行為，看起來就像換了一個類別
- **核心本質**：把「這個狀態下，每個操作該怎麼處理」收進各自的類別，原本物件裡的 `switch` 變成多型呼叫
- **三個角色**：Context（持有目前狀態的物件，把行為委派給狀態物件）、State（狀態介面，宣告各狀態下的操作）、Concrete State（每個狀態一個類別，實作該狀態下的行為，也決定下一個狀態是誰）

<figure class="diagram" tabindex="0">
  <img src="/diagrams/state/participants.svg" alt="State 類別圖：Order 持有 IOrderState，PendingState、PaidState、ShippedState 實作 IOrderState，每個狀態類別決定轉換到下一個狀態" width="600" height="348" loading="lazy" decoding="async">
  <figcaption>Order 把行為交給目前的狀態物件，狀態物件決定下一個狀態是誰</figcaption>
</figure>

## Why：為什麼？

**為什麼會發生（成因）**

- **狀態驅動行為**：同一個操作，在不同狀態下的結果不同，例如「取消」在待付款時直接取消，在已付款時要退款，在已出貨時不允許
- **狀態一個一個長出來**：每個新狀態都在既有方法裡加一個 `case`

**為什麼是個問題（壞處）**

- **到處都是 `switch`**：`Pay`、`Ship`、`Cancel` 每個方法都有一個，新增一個狀態要改所有方法，漏一個就是 bug
- **規則散落**：想知道「已出貨狀態能做什麼」，得翻遍每個方法的對應分支
- **非法轉換難以防止**：沒有一個地方明確定義哪些轉換是合法的

**為什麼要用 State**

- **一個狀態一個類別**：規則集中，要看「已出貨」能做什麼，只讀一個類別
- **新增狀態影響範圍小**：只有能轉進新狀態的類別要改，其他狀態類別不用動
- **非法操作自然被擋**：狀態類別沒實作的操作，預設就是拒絕

## When：何時使用？

- **物件的行為取決於它的狀態，而且狀態在執行期會改變**
- **有大量依賴狀態的條件判斷**：同一組 `switch (Status)` 重複出現在好幾個方法
- **狀態轉換有明確的規則**
- **不該使用**：只有兩三個狀態、規則很簡單，一個 `enum` 加幾行 `if` 反而清楚得多

## Where：從哪裡下手？

- **有 `Status` 欄位的 Entity**：訂單、付款、工單、請假、簽核流程
- **重複的 `switch (Status)` 或 `if (Status == ...)`**：在 Code Smells 裡就是 [Switch Statements](/posts/switch-statements/) 這個味道
- **狀態轉換規則寫在 Service 裡而不是 Entity 裡**：這是貧血模型的典型症狀

## Who：誰該負責？

**領域模型的設計者**和業務釐清狀態轉換表，這張表比任何程式碼都重要，**開發者**把規則放在領域物件裡，不在 Service 裡判斷狀態

## How：如何實作？

1. **畫出狀態轉換表**：有哪些狀態、哪些操作會造成哪些轉換
2. **定義 State 介面**：每個會依狀態變化的操作都是一個方法
3. **每個狀態一個類別**：實作該狀態下合法的操作，非法的操作丟出明確的例外
4. **Context 持有目前狀態並委派**：狀態物件負責呼叫 Context 的方法切換到下一個狀態

## 實戰：訂單的狀態

訂單有「待付款」、「已付款」、「已出貨」、「已取消」四個狀態，規則是：待付款可以付款或取消，已付款可以出貨或取消（需退款），已出貨什麼都不能再做，已取消的訂單重複取消就當作成功，其他操作不允許

### 使用前：每個方法一個 switch

```cs
public class Order
{
    public OrderStatus Status { get; private set; } = OrderStatus.Pending;
    public bool NeedsRefund { get; private set; }   // 由後續的退款流程處理

    public void Pay()
    {
        switch (Status)
        {
            case OrderStatus.Pending: Status = OrderStatus.Paid; break;
            case OrderStatus.Paid: throw new InvalidOperationException("已經付過款");
            case OrderStatus.Shipped: throw new InvalidOperationException("已出貨");
            case OrderStatus.Cancelled: throw new InvalidOperationException("訂單已取消");
        }
    }

    public void Cancel()
    {
        switch (Status)
        {
            case OrderStatus.Pending: Status = OrderStatus.Cancelled; break;
            case OrderStatus.Paid: Status = OrderStatus.Cancelled; NeedsRefund = true; break;
            case OrderStatus.Shipped: throw new InvalidOperationException("已出貨不能取消");
            case OrderStatus.Cancelled: break;
        }
    }

    // Ship()……每個方法都是同樣的四個 case
}
```

### 問題點

- **新增「退貨中」狀態**：每個方法都要補一個 `case`
- **規則被切成橫條**：要理解「已付款」狀態，得讀每個方法的第二個 `case`
- **有人在 Service 裡直接改 `Status`**：繞過了所有規則

### 使用後：每個狀態一個類別

**步驟 1：State 介面和 Context**

```cs
public interface IOrderState
{
    void Pay(Order order);
    void Ship(Order order);
    void Cancel(Order order);
}

public class Order
{
    private IOrderState _state = new PendingState();

    public string StatusName => _state.GetType().Name.Replace("State", "");
    public bool NeedsRefund { get; private set; }

    public void Pay() => _state.Pay(this);
    public void Ship() => _state.Ship(this);
    public void Cancel() => _state.Cancel(this);

    internal void TransitionTo(IOrderState next) => _state = next;
    internal void RequestRefund() => NeedsRefund = true;
}
```

**步驟 2：基底類別預設拒絕，各狀態只覆寫自己合法的操作**

```cs
public abstract class OrderStateBase : IOrderState
{
    public virtual void Pay(Order order) => throw Invalid("付款");
    public virtual void Ship(Order order) => throw Invalid("出貨");
    public virtual void Cancel(Order order) => throw Invalid("取消");

    private InvalidOperationException Invalid(string action) =>
        new($"{GetType().Name} 狀態不能{action}");
}

public class PendingState : OrderStateBase
{
    public override void Pay(Order order) => order.TransitionTo(new PaidState());
    public override void Cancel(Order order) => order.TransitionTo(new CancelledState());
}

public class PaidState : OrderStateBase
{
    public override void Ship(Order order) => order.TransitionTo(new ShippedState());
    public override void Cancel(Order order)
    {
        order.RequestRefund();
        order.TransitionTo(new CancelledState());
    }
}

public class ShippedState : OrderStateBase { }     // 什麼都不能做
public class CancelledState : OrderStateBase
{
    public override void Cancel(Order order) { }   // 重複取消當作成功
}
```

新增「退貨中」要新增一個類別，在 `IOrderState`、`OrderStateBase` 和 `Order` 加上 `Return` 操作，再讓 `ShippedState` 覆寫它，其他狀態類別靠基底類別的預設拒絕，完全不用動

## 持久化的提醒

上面的 `_state` 是一個物件，沒辦法直接存進資料庫，實務上 Entity 會改成只保留 `Status` 欄位（enum 或字串），每次操作時再依它還原成對應的狀態物件，轉換時改的也是 `Status`，狀態類別裡的呼叫跟著變成 `order.TransitionTo(OrderStatus.Paid)`：

```cs
public OrderStatus Status { get; private set; } = OrderStatus.Pending;

public void Pay() => From(Status).Pay(this);   // Ship、Cancel 也一樣
internal void TransitionTo(OrderStatus next) => Status = next;

private static IOrderState From(OrderStatus status) => status switch
{
    OrderStatus.Pending => new PendingState(),
    OrderStatus.Paid => new PaidState(),
    OrderStatus.Shipped => new ShippedState(),
    OrderStatus.Cancelled => new CancelledState(),
    _ => throw new ArgumentOutOfRangeException(nameof(status)),
};
```

這是 State 模式在 ORM 專案裡最麻煩的地方，狀態物件越多，這張對照表就越要小心維護，所以下面這種寫法在實務上更常見

## 現代 C#：enum 加轉換規則表，往往更好

```cs
public class Order
{
    private static readonly Dictionary<(OrderStatus From, OrderAction Action), OrderStatus> Transitions = new()
    {
        [(OrderStatus.Pending, OrderAction.Pay)] = OrderStatus.Paid,
        [(OrderStatus.Pending, OrderAction.Cancel)] = OrderStatus.Cancelled,
        [(OrderStatus.Paid, OrderAction.Ship)] = OrderStatus.Shipped,
        [(OrderStatus.Paid, OrderAction.Cancel)] = OrderStatus.Cancelled,
        [(OrderStatus.Cancelled, OrderAction.Cancel)] = OrderStatus.Cancelled,   // 重複取消當作成功
    };

    public OrderStatus Status { get; private set; } = OrderStatus.Pending;
    public bool NeedsRefund { get; private set; }

    private void Apply(OrderAction action)
    {
        if (!Transitions.TryGetValue((Status, action), out var next))
            throw new InvalidOperationException($"{Status} 狀態不能 {action}");
        Status = next;
    }

    public void Pay() => Apply(OrderAction.Pay);
    public void Ship() => Apply(OrderAction.Ship);

    public void Cancel()
    {
        var wasPaid = Status == OrderStatus.Paid;
        Apply(OrderAction.Cancel);
        if (wasPaid) NeedsRefund = true;   // 副作用放不進表格，寫在方法裡
    }
}
```

- **轉換規則一眼就看完**：整張表就是狀態圖
- **和資料庫自然對應**：`Status` 就是一個 enum 欄位
- **每個狀態的「行為」很少**：幾乎只有轉換、頂多像退款這樣一兩個副作用時，這個做法比類別簡單得多

**什麼時候才值得升級成 State 類別？** 當每個狀態都有大量各自不同的行為（不只是轉換），例如「已付款」狀態下要計算退款金額、「待付款」狀態下要計算逾期時間，邏輯多到塞不進表格時，才拆成類別

**另一個選項：Stateless 套件**，它提供流暢的 API 來宣告狀態機，包含進入與離開動作、條件式轉換，狀態圖可以直接匯出，適合狀態和轉換都很多的流程引擎，一般的訂單狀態用不到

## 放進 DDD 聚合裡

[聚合設計](/posts/ddd-aggregate-design/)那篇的 `Order` 沒有狀態類別，也沒有規則表，而是在每個方法的開頭先檢查狀態：

```cs
public void Place()
{
    EnsureDraft();   // 不是草稿就丟例外
    if (_lines.Count == 0)
        throw new InvalidOperationException("空訂單不能成立");

    Status = OrderStatus.Placed;
    Raise(new OrderPlaced(Id, CustomerId, _lines.ToList(), Total, DateTime.UtcNow));
}
```

| 做法 | 規則放在哪裡 | 適合 |
| --- | --- | --- |
| 方法開頭檢查 | 每個操作自己的方法 | 狀態少，前置條件不只看狀態，例如訂單要有品項 |
| 規則表 | 一張 `Transitions` | 狀態和轉換多，但每個狀態的行為很少 |
| 狀態類別 | 每個狀態一個類別 | 每個狀態都有一大段自己的行為 |

三種對外都一樣：`Status` 沒有公開的 setter，只能透過聚合根的方法改，所以可以先從方法開頭檢查寫起，狀態變多了再換成規則表，呼叫端不用動

## 導入與測試

- **先畫表再動程式**：把散在各個 `switch` 的規則整理成狀態乘操作的表格，和業務對過，再把 `Status` 改成 `private set`，編譯器會列出在 Service 裡直接改狀態的地方
- **所有組合都測**：四個狀態乘三個操作只有十二種，用參數化測試全部跑過，換成規則表或狀態類別的前後，都要通過同一組測試
- **兩個人同時操作**：一人出貨、一人取消，兩邊都讀到已付款，規則都會通過，後存的蓋掉前面的，也不會有例外，狀態規則只守得住單一物件，並行要靠版本欄位，做法見[樂觀並行控制](/posts/ddd-aggregate-design/)
- **按鈕別在前端重寫規則**：從 `Transitions` 篩出目前狀態能做的操作，放進 API 回應，前端照著顯示按鈕，後端收到請求時照樣再檢查一次

## 優缺點

- **單一職責**：每個狀態的規則集中在一個類別
- **接近開放封閉**：新增狀態時，只有能轉進它的狀態類別要改
- **消除大型的條件判斷**
- **類別數量多**：每個狀態一個類別，狀態很少時是過度設計
- **與持久化不太搭**：狀態物件需要對應資料庫裡的欄位

## 相關模式

- **[策略（Strategy）](/posts/strategy/)**：結構幾乎一樣，差別在於：Strategy 由外部選擇，彼此互不知道，State 的轉換由狀態自己觸發，狀態之間互相知道
- **[觀察者（Observer）](/posts/observer/)**：狀態轉換時發出事件，通知其他部分
- **[備忘錄（Memento）](/posts/memento/)**：保存某個時間點的狀態，以便還原
- **[單例（Singleton）](/posts/singleton/)**：沒有欄位的狀態物件可以共用一個實例，上面每次 `new` 只是為了讓範例簡單
