---
title: 責任鏈模式（Chain of Responsibility）
description: "退款金額不同要不同層級簽核，if-else 一路寫到財務長，用 5W1H 拆解 Chain of Responsibility：讓請求沿著一串處理者傳遞，直到有人處理它，對照 ASP.NET Core 的 Middleware 管線"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 14
---

行為型模式的第一篇，先從每個 ASP.NET Core 工程師都用過、卻不一定知道名字的開始：Middleware 管線就是一條責任鏈，請求從第一個 Middleware 進來，每一個都可以處理、可以往下傳，也可以直接回應把鏈截斷

## What：是什麼？

- **定義**：一種行為型（Behavioral）模式，讓多個物件都有機會處理一個請求，把這些物件串成一條鏈，請求沿著鏈傳遞，直到有物件處理它為止
- **核心本質**：發送者不知道最後是誰處理了請求，每個處理者只決定兩件事：「我要不要處理」和「要不要交給下一個」
- **三個角色**：Handler（處理者介面，通常帶有指向下一個處理者的參考）、Concrete Handler（實際的處理邏輯）、Client（把請求送進鏈的開頭）

## Why：為什麼？

**為什麼會發生（成因）**

- **處理者是誰取決於請求內容**：金額大小、使用者身分、請求類型，不同的條件由不同的人或模組處理
- **規則會變**：今天主管可以簽五千，明天改成一萬，下個月多一個區經理的層級

**為什麼是個問題（壞處）**

- **一長串 `if-else`**：所有判斷都塞在一個方法裡，每次調整簽核層級就改一次
- **發送者和所有處理者耦合**：發起退款的程式碼，必須認得客服、主管、財務每一個角色
- **順序寫死**：想在中間插一個「詐騙偵測」步驟，就得在 `if-else` 裡找位置塞進去

**為什麼要用責任鏈**

- **發送者和接收者解耦**：發送者只認得鏈的開頭
- **每個處理者單一職責**：一個類別只管一個層級的規則
- **鏈可以重組**：新增、移除、調整順序，都不用改既有的處理者

## When：何時使用？

- **有多個物件可以處理同一個請求，而且由執行期的條件決定誰處理**
- **處理順序很重要，而且可能需要調整**
- **想讓請求依序經過一連串檢查**：驗證、授權、限流，任何一關不過就中止

## Where：從哪裡下手？

- **簽核與審批流程**：依金額、依類別決定由誰核准
- **請求前處理**：驗證、授權、日誌、例外處理
- **多來源的查找**：先查記憶體快取、再查分散式快取、最後查資料庫

## Who：誰該負責？

**架構師**決定哪些流程適合用鏈、鏈在哪裡組裝，**開發者**讓每個處理者只管自己的條件，並講清楚處理完要不要往下傳

## How：如何實作？

1. **定義處理者介面**：一個處理方法，加上設定下一個處理者的方式
2. **實作具體處理者**：能處理就處理，不能處理就交給下一個
3. **組裝鏈**：決定處理者的順序
4. **處理「沒人處理」的情況**：鏈的尾端要有預設行為，例如丟例外或拒絕

## 實戰：退款簽核流程

退款金額 1,000 以下客服可以直接核准，10,000 以下要主管，100,000 以下要財務，1,000,000 以下要財務長，再高就沒有人能核准

### 使用前：一個方法裡寫滿所有層級

```cs
public class RefundService
{
    public ApprovalResult Approve(RefundRequest request)
    {
        if (request.Amount <= 1_000)
            return ApprovalResult.ApprovedBy("客服");
        else if (request.Amount <= 10_000)
            return ApprovalResult.ApprovedBy("主管");
        else if (request.Amount <= 100_000)
            return ApprovalResult.ApprovedBy("財務");
        else if (request.Amount <= 1_000_000)
            return ApprovalResult.ApprovedBy("財務長");
        else
            return ApprovalResult.Rejected("沒有人能核准這筆退款");
    }
}
```

### 問題點

- **規則一改就動到全部**：調整主管的額度，要改的是一個所有人都在用的方法
- **想插入新關卡很痛**：例如「VIP 客戶的退款一律先經過客戶經理」，只能再塞一個 `if`
- **每個層級真實的規則遠比一行複雜**：主管核准前要查客戶歷史，財務核准要查當月額度，全部擠在這裡會變成 [Long Method](/posts/long-method/)

### 使用後：每個層級一個處理者

**步驟 1：處理者介面與基底類別**

```cs
public abstract class RefundApprover
{
    private RefundApprover? _next;

    public RefundApprover SetNext(RefundApprover next)
    {
        _next = next;
        return next;   // 回傳 next，讓組裝可以串起來寫
    }

    public ApprovalResult Handle(RefundRequest request) =>
        CanApprove(request)
            ? ApprovalResult.ApprovedBy(Role)
            : _next?.Handle(request) ?? ApprovalResult.Rejected("沒有人能核准這筆退款");

    protected abstract string Role { get; }
    protected abstract bool CanApprove(RefundRequest request);
}
```

**步驟 2：每個層級各自的規則**

```cs
public class CustomerServiceApprover : RefundApprover
{
    protected override string Role => "客服";
    protected override bool CanApprove(RefundRequest r) => r.Amount <= 1_000;
}

public class ManagerApprover(IRefundHistory history) : RefundApprover
{
    protected override string Role => "主管";
    protected override bool CanApprove(RefundRequest r) =>
        r.Amount <= 10_000 && history.CountThisMonth(r.CustomerId) < 3;
}

public class FinanceApprover : RefundApprover
{
    protected override string Role => "財務";
    protected override bool CanApprove(RefundRequest r) => r.Amount <= 100_000;
}

public class CfoApprover : RefundApprover
{
    protected override string Role => "財務長";
    protected override bool CanApprove(RefundRequest r) => r.Amount <= 1_000_000;
}
```

**步驟 3：組裝鏈**

```cs
var chain = new CustomerServiceApprover();
chain.SetNext(new ManagerApprover(history))
     .SetNext(new FinanceApprover())
     .SetNext(new CfoApprover());

var result = chain.Handle(new RefundRequest(CustomerId: "C001", Amount: 8_000));
```

和使用前相比，這裡刻意替主管多加了「本月退款次數」的條件，規則只動到 `ManagerApprover` 一個類別

## .NET 裡的責任鏈

- **ASP.NET Core Middleware**：每個 Middleware 拿到 `next`，可以處理後呼叫 `next(context)` 往下傳，也可以直接寫回應不呼叫 `next`，例如驗證失敗直接回 401，這正是責任鏈的「截斷」

```cs
var apiKey = app.Configuration["ApiKey"];
if (string.IsNullOrEmpty(apiKey))
    throw new InvalidOperationException("沒有設定 ApiKey");
var expected = Encoding.UTF8.GetBytes(apiKey);

app.Use(async (context, next) =>
{
    var provided = Encoding.UTF8.GetBytes(context.Request.Headers["X-Api-Key"].ToString());
    if (!CryptographicOperations.FixedTimeEquals(provided, expected))   // 比對內容，不能只看標頭在不在
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return;   // 鏈在這裡斷掉，後面的 Middleware 都不會執行
    }
    await next(context);
});
```

- **`HttpClient` 的 `DelegatingHandler`**：每個 handler 持有 `InnerHandler`，可以在本機直接回應（例如快取命中）而不送出請求
- **例外處理**：ASP.NET Core 的 `IExceptionHandler`（.NET 8 起）可以用 `AddExceptionHandler<T>()` 註冊多個，由 `UseExceptionHandler()` 依序嘗試，回傳 `true` 代表已處理，後面的就不會被呼叫

## 現代 C#：用 DI 注入一串處理者就好

GoF 原版用 `_next` 參考把處理者串成鏈結串列，在有 DI 的專案裡，更常這樣寫：

```cs
public interface IRefundApprover
{
    bool TryApprove(RefundRequest request, out ApprovalResult result);
}

public class RefundService(IEnumerable<IRefundApprover> approvers)
{
    public ApprovalResult Approve(RefundRequest request)
    {
        foreach (var approver in approvers)
        {
            if (approver.TryApprove(request, out var result))
                return result;
        }
        return ApprovalResult.Rejected("沒有人能核准這筆退款");
    }
}

builder.Services.AddScoped<IRefundApprover, CustomerServiceApprover>();
builder.Services.AddScoped<IRefundApprover, ManagerApprover>();
builder.Services.AddScoped<IRefundApprover, FinanceApprover>();
builder.Services.AddScoped<IRefundApprover, CfoApprover>();
```

`IEnumerable<T>` 的順序就是註冊的順序，鏈的組裝集中在 DI，處理者也不必知道「下一個」是誰，缺點是順序藏在註冊程式碼裡，最好加個測試鎖住它

## 導入與測試

- **一次搬一個分支**：先把客服那段搬成處理者，剩下的 `if-else` 整包放在鏈尾，全部搬完再拿掉
- **邊界和順序一起測**：1,000、1,001、10,000 各測一筆，而且要用正式的註冊建出整條鏈，`FinanceApprover` 排到最前面時，800 元的退款會變成財務核准，單獨測每個處理者看不出來
- **不核准不等於拒絕**：主管因為當月已退款三次而不核准時，請求會繼續往下傳，8,000 元最後由財務核准，業務要的如果是直接擋下，處理者就得能回傳拒絕
- **額度常變就放進資料**：各層只差金額時，調額度還要改程式再部署，和原本的 `if-else` 差不多，用一張額度表依序比對就好，像 `ManagerApprover` 這種有自己查詢的才留成類別
- **要等人簽核時**：這條鏈一次呼叫就算出誰有權限，沒有等待、退回，也不會逐級都簽，那種流程要把目前關卡和每一關的結果存進資料庫，用[狀態機](/posts/state/)推進，鏈只負責算出下一關是誰

## 優缺點

- **解耦發送者和接收者**：發送者只認得鏈的入口
- **單一職責**：每個處理者只管一種規則
- **開放封閉**：新增處理者不必修改既有的
- **可能沒人處理**：鏈的尾端一定要有預設行為，否則請求會默默消失
- **除錯較難**：要知道最後是誰處理的，得一個一個追下去，建議在結果裡記錄處理者

## 相關模式

- **[裝飾器（Decorator）](/posts/decorator/)**：結構很像，看意圖：Decorator 負責加料，一般會往下傳，但快取命中時可以不傳，責任鏈是在決定由誰處理，處理者隨時可以截斷
- **[命令（Command）](/posts/command/)**：鏈上傳遞的請求，常常就是一個 Command 物件
- **[組合（Composite）](/posts/composite/)**：在樹狀結構裡，子節點處理不了的請求往父節點傳，也是一條責任鏈
- **[中介者（Mediator）](/posts/mediator/)**、**[觀察者（Observer）](/posts/observer/)**：同樣在處理「發送者和接收者怎麼連起來」，責任鏈是依序傳遞直到有人處理，Observer 是廣播給所有訂閱者
