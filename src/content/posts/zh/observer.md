---
title: 觀察者模式（Observer）
description: "訂單成立後要寄信、扣庫存、算積分，全寫在同一個方法裡，用 5W1H 拆解 Observer：讓發布者不認識訂閱者，對照 C# 的 event、IObservable<T> 與 DDD 的 Domain Event"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 19
---

「某件事發生了，有好幾個人想知道」是軟體裡最常見的需求之一，Observer 是它的標準解法，C# 甚至把它做進了語言：`event` 關鍵字就是 Observer，只是你平常不會這樣稱呼它

## What：是什麼？

- **定義**：一種行為型模式，定義物件之間一對多的依賴關係，當一個物件的狀態改變時，所有訂閱它的物件都會自動收到通知
- **核心本質**：發布者只負責「宣告發生了什麼事」，不知道、也不在乎有誰在聽，訂閱者各自決定要怎麼反應
- **四個角色**：Subject（發布者，維護訂閱者清單）、Observer（訂閱者介面，定義被通知時的回呼）、Concrete Subject、Concrete Observer

## Why：為什麼？

**為什麼會發生（成因）**

- **一件事引發多個後續動作**：訂單成立後，要寄確認信、扣庫存、加會員積分、通知倉儲
- **後續動作會越加越多**：行銷說成立訂單後要同步到 CRM，客服說要建立追蹤單

**為什麼是個問題（壞處）**

- **發布者認識所有下游**：`PlaceOrder` 方法注入了五個服務，每多一個需求就多一個依賴
- **核心流程被周邊拖累**：寄信失敗，整張訂單跟著失敗，雖然訂單本身沒有任何問題
- **新增反應就要改核心程式碼**：違反開放封閉原則

**為什麼要用 Observer**

- **發布者和訂閱者解耦**：新增反應只要新增訂閱者，不必碰發布者
- **關係可以動態調整**：訂閱和取消訂閱可以在執行期進行

## When：何時使用？

- **一個物件的變化需要連帶更新其他物件，而且你不知道（或不想知道）有幾個**
- **後續動作和核心流程可以鬆散連結**：不需要在同一個步驟、同一個交易裡完成
- **不該使用**：後續動作其實是流程的必要步驟、順序固定、失敗要整體回滾，那就是普通的方法呼叫，包成事件只會讓流程更難追

## Where：從哪裡下手？

- **方法最後一段是「順便做這些事」**：寄信、寫日誌、更新統計、同步外部系統
- **建構子注入了一堆只在某個方法尾端呼叫的服務**
- **UI 與狀態同步**：資料變了要更新多個畫面元件

## Who：誰該負責？

**架構師**決定哪些事件是公開契約、哪些只是內部通知，以及需要多可靠，**開發者**讓訂閱者處理自己的例外，並容忍事件重複送達

## How：如何實作？

1. **定義事件**：用過去式命名，描述「已經發生的事」，例如 `OrderPlaced`
2. **發布者提供訂閱的方式**：C# 用 `event`，或自己維護一份訂閱者清單
3. **狀態改變時通知所有訂閱者**
4. **訂閱者各自註冊**：用 `event` 時要訂閱在實際發布的那個物件上，用 Handler 介面時由 DI 在啟動時註冊

## 實戰：訂單成立後的後續動作

### 使用前：所有後續動作寫在同一個方法

```cs
public class OrderService(
    IOrderRepository orders,
    IEmailSender email,
    IInventoryService inventory,
    ILoyaltyService loyalty)
{
    public async Task PlaceAsync(Order order, CancellationToken ct)
    {
        await orders.AddAsync(order, ct);
        await email.SendConfirmationAsync(order, ct);   // 寄信失敗，整個方法就丟例外
        await inventory.DeductAsync(order, ct);
        await loyalty.AddPointsAsync(order, ct);
    }
}
```

### 問題點

- **依賴越來越多**：每個「順便做的事」都是一個注入進來的服務
- **失敗互相拖累**：郵件伺服器掛掉，就變成沒辦法下單
- **測試要 Mock 一排服務**

### 使用後：C# 的 event 寫法

**步驟 1：定義事件資料**

```cs
public sealed record OrderPlacedEventArgs(Order Order);
```

**步驟 2：發布者只宣告事實**

```cs
public class OrderService(IOrderRepository orders, IInventoryService inventory)
{
    public event EventHandler<OrderPlacedEventArgs>? OrderPlaced;

    public async Task PlaceAsync(Order order, CancellationToken ct)
    {
        await orders.AddAsync(order, ct);
        await inventory.DeductAsync(order, ct);   // 必要步驟，失敗就中止，實務上要和訂單放在同一個交易
        OrderPlaced?.Invoke(this, new OrderPlacedEventArgs(order));
    }
}
```

**步驟 3：訂閱者各自註冊**

```cs
orderService.OrderPlaced += (_, e) => emailSender.SendConfirmation(e.Order);
orderService.OrderPlaced += (_, e) => loyaltyService.AddPoints(e.Order);
```

扣庫存是下單的必要步驟，所以留在 `PlaceAsync` 直接呼叫，只有寄信和積分改成訂閱，`event` 的處理器沒有回傳值、不能被 `await`，這裡呼叫的是同步版本的 `SendConfirmation` 和 `AddPoints`

加一個「同步到 CRM」的需求，只多一行訂閱，`OrderService` 一個字都不用動

### 但 C# 的 event 有幾個必須知道的限制

- **同步執行**：`Invoke` 會依序呼叫每個訂閱者，其中一個很慢，下單就跟著慢
- **例外會中斷後面的訂閱者**：第一個訂閱者丟例外，後面的就不會被呼叫，而且例外會冒回發布者
- **沒有非同步版本**：`async void` 的事件處理器丟出的例外沒有人接得住，是出名的陷阱
- **訂閱綁在單一實例上**：`OrderService` 如果註冊成 Scoped，每個請求都是新的實例，只在啟動時訂閱一次，後面的請求都不會通知到
- **記憶體洩漏**：訂閱者註冊了事件卻沒有取消，發布者的生命週期比較長時，訂閱者就永遠不會被回收

所以 `event` 適合 UI 和單一行程內、生命週期很短的情況，伺服器端的業務流程，通常需要更穩當的做法

## 伺服器端的做法：Domain Event 與 Outbox

在後端系統裡，Observer 最常見的形態是 Domain Event：Aggregate 在內部記錄發生了什麼事，交易提交之後再交給各個 Handler 處理，這樣寄信失敗就不會讓訂單失敗，而且可以搭配 Outbox 保證事件不會因為行程當掉而遺失，完整的做法寫在 [Domain Event 與 Outbox](/posts/ddd-domain-event-outbox/) 裡，這裡只列出最小的形狀：

```cs
public sealed record OrderPlaced(OrderId OrderId);   // 要能存進 Outbox，所以只帶 Id

public interface IDomainEventHandler<TEvent>
{
    Task HandleAsync(TEvent domainEvent, CancellationToken ct);
}

public class SendConfirmationEmail(IOrderRepository orders, IEmailSender email) : IDomainEventHandler<OrderPlaced>
{
    public async Task HandleAsync(OrderPlaced e, CancellationToken ct)
    {
        var order = await orders.GetAsync(e.OrderId, ct);
        await email.SendConfirmationAsync(order, ct);
    }
}

builder.Services.AddScoped<IDomainEventHandler<OrderPlaced>, SendConfirmationEmail>();
builder.Services.AddScoped<IDomainEventHandler<OrderPlaced>, AddLoyaltyPoints>();
```

DI 容器收集同一個事件的所有 Handler，分派器逐一呼叫，並各自處理失敗，這就是把 Observer 的「訂閱者清單」交給 DI 管理

## .NET 裡的 Observer

- **`event` 與 `EventHandler<T>`**：語言內建的版本，WinForms、WPF 的 `Click`、`PropertyChanged` 全是這個
- **`INotifyPropertyChanged`**：資料繫結的基礎，屬性一變，繫結的 UI 就收到通知
- **`IObservable<T>` 與 `IObserver<T>`**：BCL 內建的推送式介面，Rx（Reactive Extensions）建立在它上面，適合處理事件流，例如即時的感測器資料
- **`IChangeToken`**：ASP.NET Core 設定重新載入的機制，`IOptionsMonitor<T>` 的 `OnChange` 就是在訂閱設定檔的變化
- **`System.Threading.Channels`**：行程內的生產者與消費者佇列，不是 Observer，每筆訊息只會被一個消費者取走，不會廣播，但常拿來把「通知」和「處理」分開，消費者在背景慢慢處理

## 現代 C#：選擇哪一種

| 情境 | 建議 |
| --- | --- |
| UI 的狀態更新、元件之間的通知 | `event`，記得取消訂閱 |
| 伺服器端、訂閱者可能失敗、不想拖累主流程 | Domain Event 加 Handler，必要時加 Outbox |
| 跨服務的通知 | 訊息代理的發布／訂閱（Azure Service Bus 的 topic、RabbitMQ 的 exchange 這類），本質上是分散式的 Observer |
| 把變化推給瀏覽器 | SignalR 或 Server-Sent Events，由伺服器端的 Handler 轉送 |
| 連續的事件流、需要過濾合併 | Rx 的 `IObservable<T>` |
| 其實只有一個固定的下游 | 直接呼叫方法 |

## 導入與測試

- **一次搬一個後續動作**：先搬寄信這種失敗也不影響訂單的，搬之前確認它真的可以晚一點做，扣庫存這類必要步驟留在 `PlaceAsync`
- **發布和反應分開測**：測 `OrderService` 時自己訂閱 `OrderPlaced`，確認成功時有發、扣庫存失敗時沒發，寄信和積分各自測自己的 Handler
- **範例的 lambda 沒辦法取消訂閱**：之後用 `-=` 接一個寫得一模一樣的 lambda，移除不到原本那個，需要取消時，把處理器存成欄位或具名方法，在 `Dispose` 裡用同一個 `-=`
- **重複送達要無害**：走 Outbox 時，同一個事件可能送兩次，`AddLoyaltyPoints` 就會加兩次積分，要記下處理過的事件，做法見[消費端的冪等](/posts/ddd-domain-event-outbox/)

## 優缺點

- **解耦發布者和訂閱者**
- **開放封閉**：新增訂閱者不必修改發布者
- **執行期動態訂閱**
- **不要依賴通知順序**：C# 的 `event` 雖然依訂閱順序呼叫，模式本身和其他實作不保證
- **除錯困難**：從「下單」這一行看不出後面發生了什麼事，要去找所有的訂閱者
- **容易記憶體洩漏**：忘記取消訂閱

## 相關模式

- **[中介者（Mediator）](/posts/mediator/)**：Observer 是發布者廣播給不特定的訂閱者，Mediator 是集中協調一組已知的物件
- **[責任鏈（Chain of Responsibility）](/posts/chain-of-responsibility/)**：責任鏈依序傳遞直到有人處理，Observer 是通知所有人
- **[命令（Command）](/posts/command/)**：事件是「已經發生的事」，Command 是「想要做的事」，名稱用過去式還是命令式，就是最直接的區別
- **[狀態（State）](/posts/state/)**：狀態轉換時發出事件，是兩個模式最常見的搭配
