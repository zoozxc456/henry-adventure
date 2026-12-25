---
title: 異曲同工的類別（Alternative Classes with Different Interfaces）
description: "兩個類別做的事情一樣，名字和方法卻各說各話，用 5W1H 拆解 Alternative Classes with Different Interfaces，再用 C# 通知系統示範 Extract Interface 統一介面"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 10
---

## What：是什麼？

- **定義**：系統裡有兩個或更多類別，**功能或職責相同（或非常相近）**，介面卻**不一樣**，例如方法名稱或簽名不同
- **具體症狀**：一個類別叫 `DataFetcher`，有個方法叫 `RetrieveData()`，另一個類別叫 `InfoProvider`，有個功能完全相同的方法卻叫 `GetInformation()`

## Why：為什麼？

**為什麼會發生（成因）**

最常見的原因是**團隊溝通不足、資訊不對稱**：A 在做某個功能時，不知道 B 早就在專案另一個角落寫了一個幾乎一樣的類別，這是一種無意的、意外的重複

**為什麼必須重視**

1. **隱性的程式碼重複**：最直接的傷害，名字不同，裡面的邏輯卻常常重複，任何修 Bug 或改邏輯都得在每個「雙胞胎」類別同步做一次，花雙倍工時還容易漏（本質上就是[重複的程式碼](/posts/duplicate-code/)，只是換了件衣服）
2. **讓開發者困惑**：第三個人看到兩個功能相近的類別，馬上卡住：「我該用 `UserManager` 還是 `UserServant`？它們有什麼微妙的差別嗎？」這種不確定會浪費大量時間
3. **破壞 API 的一致性**：使用者（就算是內部開發者）被迫學兩種方式來做同一件事，這是很糟的 API 設計
4. **擋住了抽象和多型**：這些類別沒有共通的介面或父類別，沒辦法放進同一個集合、統一呼叫同一個方法，嚴重限制了彈性與複用

## When：何時處理？

- **警覺時機**：準備實作某個功能時，發現系統裡好像已經有兩個不同的類別都能做這件事
- **行動訊號**：
  - 仔細讀兩個類別的原始碼後，驚訝地發現內部邏輯幾乎一模一樣
  - 正在做大規模重構或程式碼盤點，能鳥瞰整個系統的元件

## Where：從哪裡下手？

- 大型專案裡，**由不同團隊或在不同時期開發的模組**之間
- 缺乏清楚文件或良好溝通的專案

## Who：誰該負責？

本質上是**團隊層級**的問題，每個人新增類別前先搜尋有沒有現成的，資深開發者則負責把共用的介面和命名慣例定下來

## How：如何解決？

核心思想是**統一介面、消除重複，讓它們可以互相替換**

1. **第一步：統一介面**
   - 用**重新命名方法**（Rename Method），讓功能相同的方法在所有類別裡同名
   - 視情況用**加入參數**（Add Parameter）或**參數化方法**（Parameterize Method），讓簽名也完全一致
2. **第二步：合併邏輯**
   - 介面統一後，如果實作也變得完全相同，就**刪掉其中一個**，把所有引用換成留下來的那個
   - 如果只有**部分**重複，用**提煉父類別**（Extract Superclass），把共通的欄位和方法抽到新的父類別，消除重複的同時也建立正確的抽象層次
3. **同步團隊認知**
   - 利用 Code Review 讓大家知道彼此寫了什麼，避免互相不知情
   - 寫清楚的開發文件，讓團隊知道已經有哪些現成的方法可用

**何時可以忽略**

這些相似的類別如果在你**無法修改的第三方函式庫**裡，就沒辦法直接合併，這時可以用[轉接器模式](/posts/adapter/)（Adapter Pattern），在自己的程式碼裡替它們包出一個統一的介面（無法修改的外部類別該怎麼擴充，可以接著看[不完整的程式庫類別](/posts/incomplete-library-class/)）

## 實戰：Email 與簡訊通知

通知系統要支援 Email 和簡訊（SMS）兩種方式，初期兩個功能由不同的人在不同時間完成，結果長出兩個用途相同（把訊息發給使用者）、介面卻完全不同的類別，兩個管道的實作本來就不一樣，所以這裡只需要統一介面，不用合併或刪掉其中一個

### 重構前

```cs
public class EmailSender
{
    public void SendEmail(string emailAddress, string subject, string body)
    {
        Console.WriteLine($"[SMTP] 收件人: {emailAddress}, 主旨: {subject}, 內容: {body}");
    }
}

public class SmsDispatcher
{
    public void DispatchMessage(string phoneNumber, string text)
    {
        Console.WriteLine($"[SMS 閘道] 手機號碼: {phoneNumber}, 訊息: {text}");
    }
}
```

使用它們的 `NotificationService` 被迫認識每一個類別，各自寫一套處理：

```cs
public class NotificationService
{
    public void SendNotification(string notifyType, string recipient, string message)
    {
        if (notifyType == "Email")
        {
            var emailSender = new EmailSender();
            emailSender.SendEmail(recipient, "來自系統的通知", message);
        }
        else if (notifyType == "Sms")
        {
            var smsDispatcher = new SmsDispatcher();
            smsDispatcher.DispatchMessage(recipient, message);
        }
    }
}
```

### 問題點

- **介面不統一**：要記住 `SendEmail` 和 `DispatchMessage` 兩種方法，才能做概念上同一件事
- **客戶端複雜**：`NotificationService` 塞滿 `if-else`，跟每個具體類別緊緊耦合
- **違反開閉原則**：要加第三種通知方式，就得回來改這串 `if-else`
- **無法使用多型**：沒有共通介面，就沒辦法把兩者當成同一種東西操作

### 重構後

用 **Extract Interface** 搭配 **Rename Method**，讓兩個類別有共通的介面，再用多型簡化客戶端

**步驟 1：建立共通介面**

```cs
public interface IMessageNotifier
{
    void Send(string recipient, string message);
}
```

**步驟 2：讓兩個類別實作介面，方法統一叫 `Send`**

```cs
public class EmailSender : IMessageNotifier
{
    public void Send(string recipient, string message)
    {
        // 主旨可以固定，或之後從 message 物件帶進來
        Console.WriteLine($"[SMTP] 收件人: {recipient}, 主旨: 來自系統的通知, 內容: {message}");
    }
}

public class SmsDispatcher : IMessageNotifier
{
    public void Send(string recipient, string message)
    {
        Console.WriteLine($"[SMS 閘道] 手機號碼: {recipient}, 訊息: {message}");
    }
}
```

**步驟 3：客戶端只依賴介面**

```cs
public class NotificationService
{
    // 不再有 if-else，不管拿到哪一種通知器都能正確運作
    public void SendNotification(IMessageNotifier notifier, string recipient, string message)
    {
        notifier.Send(recipient, message);
    }
}
```

實務上建立哪一個通知器，通常交給工廠或 DI 容器決定：

```cs
var service = new NotificationService();
service.SendNotification(new EmailSender(), "test@example.com", "您的訂單已出貨");
service.SendNotification(new SmsDispatcher(), "0912345678", "您的驗證碼是 1234");
```

### 重構後的好處

- **介面一致，好上手**：所有通知器都只有一個 `Send`
- **客戶端簡潔又解耦**：`NotificationService` 只依賴 `IMessageNotifier` 這個抽象，乾淨又穩定
- **符合開閉原則**：要加 LINE 通知，新增一個實作 `IMessageNotifier` 的類別就好，`NotificationService` **完全不用改**
- **充分利用多型**：不同的通知器可以互相替換，例如依使用者的偏好決定傳哪一個進來，不過 `recipient` 對 Email 是信箱、對簡訊是手機號碼，想用同一個迴圈對所有管道發送，要先把參數改成 `User` 這類物件，讓各通知器自己取需要的聯絡方式

## 在 .NET 專案裡

- **真的要合併兩個雙胞胎時**：先列出兩邊行為的差異，例如遇到 `null`、排序、找不到資料時怎麼反應，補齊要留下的那個，再讓舊類別改成轉呼叫並標上 `[Obsolete]`，呼叫端編譯時會看到警告 CS0618，全部搬完才刪掉
- **同一個介面註冊了好幾個實作**：`EmailSender` 和 `SmsDispatcher` 都註冊成 `IMessageNotifier` 時，直接注入只會拿到最後註冊的那一個，要注入 `IEnumerable<IMessageNotifier>` 再依管道名稱挑，做法和[策略模式](/posts/strategy/)依物流商挑運費算法一樣
