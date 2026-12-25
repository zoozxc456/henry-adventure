---
title: 門面模式（Facade）
description: "Controller 為了結帳要注入庫存、金流、物流、通知四個服務，還得記得呼叫順序，用 5W1H 拆解 Facade：替複雜的子系統開一個簡單的入口，對照 File.ReadAllText 與 DDD 的 Application Service"
pubDate: 2026-06-07
tags: [design-patterns, csharp, structural]
series: design-patterns
seriesOrder: 11
---

Facade 是 GoF 裡最「不像模式」的模式，它沒有複雜的繼承，也沒有巧妙的介面，只是一個類別，把一串散落的呼叫收起來，給外面一個好用的入口，正因為太普通，它也最常被做壞：一個什麼都管的 `XxxFacade`，最後變成全系統最肥的類別

## What：是什麼？

- **定義**：一種結構型模式，替一個由很多類別組成的複雜子系統，提供一個簡化的統一介面
- **核心本質**：把「怎麼協調子系統」的知識集中在一個地方，客戶端只需要知道一個入口，不必認識子系統裡的每個類別
- **兩個角色**：Facade（提供簡單介面，把請求轉給子系統裡適當的物件）、Subsystem Classes（實際做事的類別，它們不知道 Facade 的存在）

## Why：為什麼？

**為什麼會發生（成因）**

- **子系統本來就複雜**：結帳要扣庫存、刷卡、建物流單、發通知，每一步都是獨立的服務
- **呼叫順序是隱性知識**：一定要先保留庫存、存好訂單才能刷卡，刷卡失敗要釋放庫存，這些規則只存在於寫的人腦中

**為什麼是個問題（壞處）**

- **客戶端和子系統高度耦合**：Controller 注入四、五個服務，任何一個服務改了簽章，所有呼叫端都要改
- **流程被複製**：網頁結帳、App 結帳、門市平板結帳，三個地方各寫一次同樣的流程，然後慢慢長得不一樣
- **很難測試**：要測 Controller，得先 Mock 一整排服務

**為什麼要用 Facade**

- **降低耦合**：客戶端只依賴 Facade，子系統內部可以自由重構
- **流程只寫一次**：協調的規則集中在一個地方
- **分層**：替每一層定義清楚的入口，層與層之間只透過 Facade 溝通

## When：何時使用？

- **要替一個複雜的子系統提供簡單的入口**，而大多數客戶端只需要其中一小部分功能
- **想把系統分層**：每一層對外只露出一個 Facade
- **整合老系統或第三方套件**：子系統的 API 很瑣碎，你的程式只需要其中三個操作

## Where：從哪裡下手？

- **建構子注入一長串服務的 Controller**：而且 Action 裡的程式碼是在協調這些服務
- **重複的呼叫序列**：好幾個地方都在「先 A、再 B、失敗就 C」
- **第三方 SDK 的使用點**：每次用都要先建立 Client、設定選項、處理認證

## Who：誰該負責？

**架構師**決定子系統的邊界和對外的入口，**開發者**讓 Facade 只做協調，業務規則留在子系統或領域模型裡

## How：如何實作？

1. **找出客戶端真正需要的操作**：通常只有幾個，例如「結帳」
2. **建立 Facade**：持有需要的子系統物件，把操作翻譯成一串對子系統的呼叫
3. **讓客戶端只依賴 Facade**
4. **子系統保持可直接存取**：Facade 是捷徑，不是牢籠，進階需求仍然可以直接使用子系統

## 實戰：結帳流程

### 使用前：Controller 自己協調所有服務

```cs
[ApiController]
public class CheckoutController(
    IInventoryService inventory,
    IPaymentGateway payment,
    IShippingService shipping,
    INotificationService notification,
    IOrderRepository orders) : ControllerBase
{
    [HttpPost("checkout")]
    public async Task<IActionResult> Checkout(CheckoutRequest request, CancellationToken ct)
    {
        var reservation = await inventory.ReserveAsync(request.Items, ct);
        var order = Order.Create(request.CustomerId, reservation);
        await orders.AddAsync(order, ct);   // 先存待付款的訂單，再刷卡

        // 從刷卡開始不再用請求的 ct，免得使用者關掉頁面，流程停在一半
        var charge = await payment.ChargeAsync(
            request.CardToken, reservation.Total, idempotencyKey: order.Id, CancellationToken.None);
        if (!charge.Succeeded)
        {
            order.MarkPaymentFailed();
            await orders.UpdateAsync(order, CancellationToken.None);
            await inventory.ReleaseAsync(reservation.Id, CancellationToken.None);
            return BadRequest(charge.Error);
        }

        order.MarkPaid(charge.TransactionId);
        await orders.UpdateAsync(order, CancellationToken.None);
        await shipping.CreateShipmentAsync(order, CancellationToken.None);
        await notification.SendOrderConfirmedAsync(order, CancellationToken.None);

        return Ok(order.Id);
    }
}
```

### 問題點

- **Controller 知道太多**：它知道結帳要經過哪些服務、什麼順序、失敗要怎麼補償
- **流程無法重用**：App 和門市平板結帳要再寫一次
- **測試要 Mock 五個依賴**

### 使用後：結帳的協調收進 Facade

```cs
public interface ICheckoutFacade
{
    Task<CheckoutResult> CheckoutAsync(CheckoutRequest request, CancellationToken ct);
}

public class CheckoutFacade(
    IInventoryService inventory,
    IPaymentGateway payment,
    IShippingService shipping,
    INotificationService notification,
    IOrderRepository orders) : ICheckoutFacade
{
    public async Task<CheckoutResult> CheckoutAsync(CheckoutRequest request, CancellationToken ct)
    {
        var reservation = await inventory.ReserveAsync(request.Items, ct);
        var order = Order.Create(request.CustomerId, reservation);
        await orders.AddAsync(order, ct);   // 先存待付款的訂單，再刷卡

        // 從刷卡開始不再用請求的 ct，免得使用者關掉頁面，流程停在一半
        var charge = await payment.ChargeAsync(
            request.CardToken, reservation.Total, idempotencyKey: order.Id, CancellationToken.None);
        if (!charge.Succeeded)
        {
            order.MarkPaymentFailed();
            await orders.UpdateAsync(order, CancellationToken.None);
            await inventory.ReleaseAsync(reservation.Id, CancellationToken.None);
            return CheckoutResult.Failed(charge.Error);
        }

        order.MarkPaid(charge.TransactionId);
        await orders.UpdateAsync(order, CancellationToken.None);
        await shipping.CreateShipmentAsync(order, CancellationToken.None);
        await notification.SendOrderConfirmedAsync(order, CancellationToken.None);

        return CheckoutResult.Succeeded(order.Id);
    }
}

[ApiController]
public class CheckoutController(ICheckoutFacade checkout) : ControllerBase
{
    [HttpPost("checkout")]
    public async Task<IActionResult> Checkout(CheckoutRequest request, CancellationToken ct)
    {
        var result = await checkout.CheckoutAsync(request, ct);
        return result.IsSuccess ? Ok(result.OrderId) : BadRequest(result.Error);
    }
}

builder.Services.AddScoped<ICheckoutFacade, CheckoutFacade>();
```

程式碼看起來只是「搬家」，但搬家的意義在於：Controller 回到只處理 HTTP 的本分，測試時只要替換 `ICheckoutFacade` 一個依賴，結帳流程有了名字和唯一的位置，App 和門市平板結帳可以直接呼叫同一個 `CheckoutAsync`

這段只補償了「刷卡被拒絕」，刷卡逾時、或刷卡後某一步失敗時，訂單會停在待付款或已付款，正式環境還要有背景工作對帳、重試或退款，庫存保留也要設到期時間

> 這個 `CheckoutFacade` 在 DDD 裡有另一個名字：Application Service，它負責協調領域物件和基礎設施，自己不放業務規則，可以參考 [DDD 戰略與戰術設計](/posts/ddd-strategic-tactical/)裡的說明

## .NET 裡的 Facade

- **`File` 靜態類別**：`File.ReadAllTextAsync(path)` 一行背後是 `FileStream`、`StreamReader`、編碼偵測和資源釋放
- **`HttpClientJsonExtensions`**：`http.GetFromJsonAsync<T>(url)` 包起了送出請求、檢查狀態碼、讀取內容、`System.Text.Json` 反序列化
- **`WebApplication.CreateBuilder`**：把設定來源、日誌、DI、Kestrel 的預設組裝收成一個呼叫，進階需求仍然可以直接操作底下的每一塊

## 現代 C#：小心 Facade 長成上帝類別

- **一個 Facade 對一個用例或一個子系統**：`CheckoutFacade` 很好，`OrderFacade` 裡放了下單、退貨、查詢、報表四十個方法就不好了
- **不要放業務規則**：「VIP 免運」這種規則該在領域模型裡，Facade 只負責呼叫順序
- **只是轉手時不要包**：Facade 的方法如果只是原封不動呼叫某一個服務，那它只是一個[中間人（Middle Man）](/posts/middle-man/)，直接注入那個服務就好

## 導入與測試

- **先搬家再合併**：第一步把 Controller 的流程原封不動搬進 `CheckoutFacade`，App 和門市平板的版本再逐一併過來，內容不一樣的地方，先問清楚是刻意的還是漏改
- **流程測試寫在 Facade 上**：五個依賴換成替身，驗證刷卡被拒時有呼叫 `ReleaseAsync`、沒有建立物流單，Controller 只剩 HTTP 狀態碼要測
- **連按兩次會扣兩次款**：`idempotencyKey` 用的是每次新產生的 `order.Id`，只擋得住同一張訂單的重試，使用者送出兩次就是兩張訂單，要讓前端帶一個固定的請求編號，後端先查有沒有處理過
- **刷卡後的步驟交給事件**：`CreateShipmentAsync` 失敗時錢已經收了，把「訂單已付款」的事件和訂單更新存進同一個交易，出貨和通知由背景行程處理，失敗可以重試，做法見 [Domain Event 與 Outbox](/posts/ddd-domain-event-outbox/)

## 優缺點

- **隔離複雜度**：客戶端不必認識子系統的每個類別
- **降低耦合**：子系統內部重構不影響客戶端
- **流程集中**：協調規則有了唯一的位置
- **容易變成上帝類別**：什麼都往 Facade 裡加，最後它和系統的每個部分都耦合

## 相關模式

- **[轉接器（Adapter）](/posts/adapter/)**：Adapter 讓一個既有介面符合另一個既有介面，Facade 則是定義一個全新的、更簡單的介面
- **[中介者（Mediator）](/posts/mediator/)**：兩者都在協調多個物件，但 Facade 的子系統不知道 Facade 存在，Mediator 的同事物件則是主動透過 Mediator 溝通
- **[抽象工廠（Abstract Factory）](/posts/abstract-factory/)**：可以和 Facade 搭配，把子系統物件的建立也藏起來
- **[單例（Singleton）](/posts/singleton/)**：一個子系統通常只需要一個 Facade，但它依賴 Scoped 服務時，在 DI 裡要註冊成 Scoped，不能是 Singleton
