---
title: 中介者模式（Mediator）
description: "倉儲、物流、發票、通知四個元件一個呼叫一個，改流程就要翻遍每個元件，用 5W1H 拆解 Mediator：讓物件不再直接對話，改由一個中介者協調，也談談 MediatR 到底算不算 Mediator"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 17
---

機場的塔台就是 Mediator：飛機之間不互相喊話決定誰先降落，全部聽塔台的，程式碼裡也一樣，當一群物件彼此呼叫成一張蜘蛛網，改任何一個都牽一髮動全身，Mediator 把網狀的關係收成星狀，每個物件只跟中心說話

## What：是什麼？

- **定義**：一種行為型模式，用一個中介物件封裝一組物件之間的互動，讓這些物件不需要直接參照彼此
- **核心本質**：把「誰該在什麼時候通知誰」的協調邏輯，從各個物件身上抽出來，集中到一個地方，N 個物件之間原本最多 N × (N - 1) 條依賴，變成 N 條
- **兩個角色**：Mediator（定義溝通介面、負責協調）、Colleague（參與者，只認得 Mediator，有事就通知它）

## Why：為什麼？

**為什麼會發生（成因）**

- **流程一步一步長出來**：倉儲揀貨完成要通知物流，物流出貨要通知發票和客戶，每加一步就在上一步的類別裡多注入一個服務
- **元件之間直接呼叫最快**：當下最省事的寫法，就是在 A 裡面呼叫 B

**為什麼是個問題（壞處）**

- **網狀依賴**：每個元件都認得好幾個其他元件，改一個要檢查一圈
- **元件無法重用**：倉儲元件裡寫死了「完成後要叫物流」，換一個不需要物流的流程（例如門市自取）就用不了
- **流程散落各處**：要回答「出貨的完整流程是什麼」，得在四個類別之間跳來跳去

**為什麼要用 Mediator**

- **元件之間解耦**：每個元件只知道 Mediator，可以單獨重用和測試
- **流程集中**：協調邏輯只有一個地方，讀它就看懂整個流程

## When：何時使用？

- **一組物件之間的溝通複雜，依賴關係混亂而且難以理解**
- **想重用某個元件，但它參照了太多其他元件**
- **協調規則經常改變**：調整流程時，希望只改一個地方
- **不該使用**：只有兩三個物件、互動很單純時，Mediator 只是多一層繞路

## Where：從哪裡下手？

- **建構子注入了好幾個「同層級」服務的服務**：例如 `WarehouseService` 注入了 `ShippingService`，`ShippingService` 又注入了 `InvoiceService`
- **循環依賴**：DI 容器報出循環依賴的錯誤，常常代表協調邏輯散在元件裡，不過改用中介者之後，Colleague 和 Mediator 仍然互相依賴，DI 的循環還是要另外打破，後面的範例會示範
- **UI 表單**：欄位之間互相影響（選了國家才能選城市、勾選某項才能輸入某欄），這是 GoF 書裡的經典場景，在 Vue 裡通常由父元件或 [composable](/posts/vue-composables-patterns/) 擔任中介者，欄位只發出事件

## Who：誰該負責？

**架構師**辨認哪些元件的互動該集中協調，**開發者**守住 Mediator 的範圍，它只管誰通知誰，業務規則留在各個元件裡

## How：如何實作？

1. **定義 Mediator 介面**：通常是一個「通知」方法，Colleague 用它回報發生了什麼事
2. **Colleague 只持有 Mediator**：做完自己的事，就通知 Mediator
3. **具體 Mediator 持有所有 Colleague**：根據收到的通知，決定接下來呼叫誰
4. **移除 Colleague 之間的直接參照**

## 實戰：訂單出貨流程

### 使用前：元件直接呼叫下一個

```cs
public class WarehouseService(ShippingService shipping)
{
    public async Task PickAsync(Order order, CancellationToken ct)
    {
        // ... 揀貨
        await shipping.DispatchAsync(order, ct);   // 揀完就叫物流
    }
}

public class ShippingService(InvoiceService invoice, NotificationService notification)
{
    public async Task DispatchAsync(Order order, CancellationToken ct)
    {
        // ... 建立物流單
        await invoice.IssueAsync(order, ct);
        await notification.NotifyShippedAsync(order, ct);
    }
}
```

### 問題點

- **門市自取不需要物流**：`WarehouseService` 卻寫死了揀完就呼叫物流
- **發票改成付款時開立**：得去改 `ShippingService`，一個和發票毫無關係的類別
- **完整流程看不到**：出貨流程分散在每個服務的最後一行

### 使用後：元件只通知中介者

**步驟 1：Mediator 介面**

```cs
public interface IFulfillmentMediator
{
    Task NotifyAsync(object sender, FulfillmentEvent evt, Order order, CancellationToken ct);
}

public enum FulfillmentEvent { Picked, Dispatched }
```

**步驟 2：Colleague 做完自己的事就回報**

```cs
public class WarehouseService(IFulfillmentMediator mediator)
{
    public async Task PickAsync(Order order, CancellationToken ct)
    {
        // ... 揀貨
        await mediator.NotifyAsync(this, FulfillmentEvent.Picked, order, ct);
    }
}

public class ShippingService(IFulfillmentMediator mediator)
{
    public async Task DispatchAsync(Order order, CancellationToken ct)
    {
        // ... 建立物流單
        await mediator.NotifyAsync(this, FulfillmentEvent.Dispatched, order, ct);
    }
}

// InvoiceService、NotificationService 只做自己的事，不認得任何其他服務
```

**步驟 3：流程集中在中介者**

```cs
public class FulfillmentMediator(
    Lazy<ShippingService> shipping,
    InvoiceService invoice,
    NotificationService notification) : IFulfillmentMediator
{
    public async Task NotifyAsync(object sender, FulfillmentEvent evt, Order order, CancellationToken ct)
    {
        switch (evt)
        {
            case FulfillmentEvent.Picked when order.DeliveryMethod == DeliveryMethod.StorePickup:
                await invoice.IssueAsync(order, ct);   // 自取不經過物流，發票在這裡開
                await notification.NotifyReadyForPickupAsync(order, ct);
                break;
            case FulfillmentEvent.Picked:
                await shipping.Value.DispatchAsync(order, ct);
                break;
            case FulfillmentEvent.Dispatched:
                await invoice.IssueAsync(order, ct);
                await notification.NotifyShippedAsync(order, ct);
                break;
        }
    }
}
```

門市自取的分支、發票開立的時機，全部只改 `FulfillmentMediator`，`WarehouseService` 和 `ShippingService` 完全不知道流程長什麼樣子

`Lazy<ShippingService>` 是為了打破循環：`ShippingService` 依賴 Mediator，Mediator 又要呼叫 `ShippingService`，內建的 DI 容器不會自動處理 `Lazy<T>`，需要自己註冊，這也提醒我們：Colleague 和 Mediator 的雙向關係是這個模式天生的複雜之處

## MediatR 算不算 Mediator？

.NET 圈最有名的 Mediator 是 MediatR 這個套件，但它和 GoF 的 Mediator 不太一樣：

| | GoF Mediator | MediatR |
| --- | --- | --- |
| 協調的對象 | 一群彼此需要互動的 Colleague | 請求和它唯一的 Handler |
| 流程邏輯 | 寫在 Mediator 裡 | 沒有，它只負責找到對的 Handler |
| 解決的問題 | 物件之間的網狀依賴 | 讓 Controller 不直接依賴 Handler |

MediatR 比較接近「行程內的訊息分派器」，`Send` 對應一個 Handler，像 [Command](/posts/command/)，`Publish` 對應多個 Handler，像 [Observer](/posts/observer/)，它好用在 Pipeline Behavior 能統一處理驗證、日誌、交易，但如果專案只是把 `service.DoAsync()` 換成 `mediator.Send(new DoCommand())`，換到的只是更難追的呼叫鏈，另外，MediatR 從 v13（2025 年 7 月）起改為開源與商業雙授權，符合條件的個人和公司可以用免費的社群授權，v12.5 和更早的版本維持 Apache 2.0 但不再提供支援，新專案採用前要先確認授權條件

## 現代 C#：用事件取代中介者？

另一種常見的做法是讓 Colleague 發出 Domain Event，由各自的 Handler 訂閱，例如 `OrderPicked` 事件由物流的 Handler 處理，這樣連 Mediator 本身都不需要知道流程，但代價是「完整的流程」又散到各個 Handler 裡了，這是一個取捨：

- **流程要一眼看清楚、步驟之間有順序和條件**：用 Mediator，或更正式的流程協調器（Orchestration）
- **各個反應彼此獨立、不在乎順序**：用事件，可以參考 [Domain Event 與 Outbox](/posts/ddd-domain-event-outbox/)

## 導入與測試

- **一次搬一條呼叫**：先把 `WarehouseService` 對 `ShippingService` 的直接呼叫換成 `NotifyAsync`，`ShippingService` 維持原樣，跑穩再搬發票和通知
- **流程測在 `FulfillmentMediator` 上**：範例注入的是具體類別，要換成替身，得先替 `InvoiceService` 這些服務抽出介面，再驗證門市自取只開發票、不叫物流
- **`Lazy<T>` 要自己註冊**：寫法是 `AddScoped(sp => new Lazy<ShippingService>(() => sp.GetRequiredService<ShippingService>()))`，漏了這行，測試裡用 `ValidateOnBuild` 建一次容器就會失敗，不用等到第一張訂單
- **中間失敗會一路冒回去**：`NotifyAsync` 一層等一層，發票開立失敗，例外會回到 `WarehouseService.PickAsync`，物流單卻已經建好，客人也收不到通知，步驟跨服務或跨天的流程，要把進度存下來再逐步推進，可以從 [Outbox](/posts/ddd-domain-event-outbox/) 開始

## 優缺點

- **降低耦合**：Colleague 之間不再互相參照
- **單一職責**：協調邏輯集中在一個地方
- **元件可以重用**：同一個 `WarehouseService` 可以用在不同流程
- **Mediator 容易變成上帝類別**：所有流程都塞進同一個 Mediator，它就成了系統裡最難改的類別，一個流程一個 Mediator 比較健康

## 相關模式

- **[門面（Facade）](/posts/facade/)**：Facade 的子系統不知道 Facade 存在，是單向的，Mediator 的 Colleague 會主動通知 Mediator，是雙向的
- **[觀察者（Observer）](/posts/observer/)**：Mediator 常常用 Observer 的方式接收 Colleague 的通知，兩者的差別在於流程邏輯是集中還是分散
- **[責任鏈（Chain of Responsibility）](/posts/chain-of-responsibility/)**、**[命令（Command）](/posts/command/)**：都是在處理發送者和接收者之間怎麼連接
