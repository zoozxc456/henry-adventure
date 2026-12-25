---
title: 橋接模式（Bridge）
description: "兩種通知乘上三種管道，繼承寫出六個子類別，再加一種通知就變九個，用 5W1H 拆解 Bridge：把兩個會各自變化的維度拆開，用組合取代繼承"
pubDate: 2026-06-07
tags: [design-patterns, csharp, structural]
series: design-patterns
seriesOrder: 8
---

Bridge 是 GoF 裡名字最抽象的一個，「把抽象和實作分離」這句定義讀十遍都不會懂，換個說法就清楚了：當一個類別有兩個會各自變化的維度，不要用繼承把它們乘在一起，而是拆成兩個階層，中間用一個欄位接起來，那個欄位就是橋

## What：是什麼？

- **定義**：一種結構型模式，把一個大類別或一組緊密相關的類別，拆成「抽象」和「實作」兩個獨立的階層，讓兩邊可以各自演化
- **核心本質**：用組合取代繼承，抽象端持有一個實作端的參考，把實際工作委派過去
- **四個角色**：Abstraction（高層的控制邏輯，持有 Implementor）、Refined Abstraction（抽象端的變化）、Implementor（實作端的介面）、Concrete Implementor（實作端的變化）

這裡的「抽象」和「實作」不是 C# 的 `abstract` 和介面實作，而是「業務上要做什麼」和「底層怎麼做到」兩個維度

<figure class="diagram" tabindex="0">
  <img src="/diagrams/bridge/participants.svg" alt="Bridge 類別圖：Notification 持有 IMessageSender，OrderShippedNotification 與 PaymentFailedNotification 繼承 Notification，EmailSender、SmsSender、SlackSender 實作 IMessageSender" width="600" height="336" loading="lazy" decoding="async">
  <figcaption>左邊是「要通知什麼」，右邊是「從哪個管道送」，中間的欄位就是橋</figcaption>
</figure>

## Why：為什麼？

**為什麼會發生（成因）**

- **用繼承擴充兩個維度**：一開始只有一個維度，用繼承很自然，第二個維度出現時，又在子類別底下再繼承一層

**為什麼是個問題（壞處）**

- **類別數量相乘**：M 種通知乘上 N 種管道，就是 M × N 個子類別，每加一種管道都要補上 M 個新類別
- **重複的程式碼**：`OrderShippedEmail` 和 `OrderShippedSms` 的訊息組裝邏輯幾乎一樣，卻寫了兩次
- **改一個維度波及另一個**：寄信的方式改了，所有「XxxEmail」類別都要動

**為什麼要用 Bridge**

- **相加取代相乘**：M 種通知加上 N 種管道，只需要 M + N 個類別
- **兩邊各自演化**：新增通知類型不必碰管道，新增管道不必碰通知
- **執行期可以切換**：同一則通知，可以在執行期決定要走哪個管道

## When：何時使用？

- **類別有兩個（以上）獨立變化的維度**：形狀與顏色、報表與輸出格式、通知與管道
- **想在執行期切換實作**：依使用者偏好決定走 Email 還是簡訊
- **發現繼承階層開始出現 `XxxYyy` 這種兩個維度拼起來的類別名稱**

## Where：從哪裡下手？

- **類別名稱是兩個詞的笛卡兒積**：`PdfSalesReport`、`ExcelSalesReport`、`PdfInventoryReport`……看到這種命名就是訊號
- **一棵繼承樹裡混了兩個維度**：兩個維度各自獨立變化時，用 Bridge 拆成兩個階層，如果是兩個體系一一對應、加一邊就得補另一邊，那是[平行繼承體系（Parallel Inheritance Hierarchies）](/posts/parallel-inheritance-hierarchies/)，該做的是合併

## Who：誰該負責？

**架構師**辨認哪些維度會各自變化，決定哪邊是抽象、哪邊是實作，**開發者**擴充時守住邊界，不在 `Notification` 裡寫 `if (sender is SmsSender)` 這種判斷

## How：如何實作？

1. **找出兩個獨立的維度**：一個是業務邏輯（抽象），一個是平台或技術細節（實作）
2. **定義 Implementor 介面**：只放抽象端需要的底層操作
3. **建立 Abstraction**：持有 Implementor 的參考，把底層工作委派出去
4. **兩邊各自擴充**：Refined Abstraction 和 Concrete Implementor 各自增加，不互相影響

## 實戰：多管道通知系統

系統要發「訂單出貨」和「付款失敗」兩種通知，管道有 Email 和簡訊，最近還要加 Slack

### 使用前：兩個維度用繼承乘在一起

```cs
public abstract class Notification
{
    public abstract void Send(Order order);
}

public class OrderShippedEmail : Notification { ... }
public class OrderShippedSms : Notification { ... }
public class PaymentFailedEmail : Notification { ... }
public class PaymentFailedSms : Notification { ... }
// 加 Slack：OrderShippedSlack、PaymentFailedSlack
// 再加一種通知：又是三個類別
```

### 問題點

- **類別爆炸**：2 × 3 = 6 個類別，而且只會越來越多
- **組訊息的邏輯重複**：`OrderShippedEmail` 和 `OrderShippedSms` 都在組同一段「訂單已出貨」的內容
- **管道邏輯也重複**：每個 `XxxEmail` 都在處理 SMTP

### 使用後：拆成兩個階層，中間用欄位接起來

**步驟 1：實作端，只管「怎麼送出去」**

```cs
public interface IMessageSender
{
    Task SendAsync(string recipient, string title, string body, CancellationToken ct);
}

public class EmailSender(SmtpClient smtp) : IMessageSender { ... }
public class SmsSender(ISmsSender sms) : IMessageSender { ... }
public class SlackSender(HttpClient http) : IMessageSender { ... }
```

**步驟 2：抽象端，只管「要說什麼」**

```cs
public abstract class Notification(IMessageSender sender)
{
    protected abstract string Title { get; }
    protected abstract string BuildBody(Order order);

    public Task SendAsync(Order order, CancellationToken ct) =>
        sender.SendAsync(order.ContactOf(sender), Title, BuildBody(order), ct);
}

public class OrderShippedNotification(IMessageSender sender) : Notification(sender)
{
    protected override string Title => "訂單已出貨";
    protected override string BuildBody(Order order) => $"訂單 {order.Id} 已於今天出貨";
}

public class PaymentFailedNotification(IMessageSender sender) : Notification(sender)
{
    protected override string Title => "付款失敗";
    protected override string BuildBody(Order order) => $"訂單 {order.Id} 付款失敗，請重新付款";
}
```

**步驟 3：執行期決定怎麼組合**

```cs
IMessageSender sender = customer.PreferredChannel switch
{
    Channel.Sms => smsSender,
    Channel.Slack => slackSender,
    _ => emailSender,
};

await new OrderShippedNotification(sender).SendAsync(order, ct);
```

加 Slack 只多一個 `SlackSender` 類別，再改挑選管道的那個 `switch`，加一種通知只多一個 `Notification` 子類別，從相乘變成相加

`order.ContactOf(sender)` 這一行是故意留下的缺口：不同管道需要不同的收件資訊，加 Slack 時這裡也要跟著補，抽象端還是得知道一點點實作端的差異，真實專案裡可以把「收件人」也抽成一個型別交給管道自己解析，重點是別讓這種判斷散在每個子類別裡

## 現代 C#：你可能已經在用，只是不叫它 Bridge

- **建構子注入，加上兩邊都會變化，就是橋**：`ReportService(IReportExporter exporter)` 這種寫法，如果 `ReportService` 有自己的子類別，`IReportExporter` 也有 PDF、Excel 各種實作，本質上就是 Bridge
- **Bridge 是事前的設計**：和 [Adapter](/posts/adapter/) 相反，Bridge 是在一開始就預期兩個維度會各自變化，所以刻意拆開
- **只有一個維度時不需要**：通知只有一種、管道有好幾種，那就只是一般的介面加 DI，用不著特別叫它 Bridge，硬拆出抽象端的階層只是多一層繼承
- **通知只差標題和內文時，連子類別都不用**：一個裝著標題和內文的 `record` 交給 `IMessageSender` 就好，文案要讓營運自己改，再搬進資料庫，各通知有自己的流程或依賴時，才需要 `Notification` 這一層

## 導入與測試

- **一次拆一個管道**：先把 `OrderShippedEmail` 和 `PaymentFailedEmail` 裡的寄信邏輯搬進 `EmailSender`，兩個類別改成呼叫它，簡訊也照做，最後才把 `XxxEmail`、`XxxSms` 併成一個 `Notification` 子類別
- **兩邊分開測**：通知這邊塞一個假的 `IMessageSender`，檢查標題和內文，管道這邊只測送不送得出去，測試數量也跟著從相乘變相加
- **`ContactOf` 要有專屬的測試**：每加一個管道，它就要多認得一種收件資訊，把所有 `IMessageSender` 實作都跑一遍，漏補的會在這裡先失敗
- **一次送多個管道時**：各管道的失敗要分開處理和記錄，Slack 送不出去時整批重試，已經寄出的 Email 就會再寄一次

## 優缺點

- **類別數量從相乘變相加**：兩個維度各自擴充
- **開放封閉**：新增抽象或實作，都不影響另一邊
- **單一職責**：抽象端專注業務邏輯，實作端專注平台細節
- **執行期可以切換實作**
- **一開始比較難設計**：要先看出哪兩個維度會獨立變化，看錯了，拆出來的介面反而綁手綁腳

## 相關模式

- **[轉接器（Adapter）](/posts/adapter/)**：Adapter 讓已經存在、介面不合的類別接得上，Bridge 是事前就把兩邊拆開
- **[抽象工廠（Abstract Factory）](/posts/abstract-factory/)**：可以用 Abstract Factory 建立一組彼此搭配的 Implementor
- **[策略（Strategy）](/posts/strategy/)**：結構幾乎一樣，都是持有一個介面再委派，差別在意圖：Strategy 替換的是演算法，Bridge 拆開的是兩個長期演化的維度
