---
title: Entity 與 Value Object：Strongly-typed ID 與 record
description: "Guid 參數傳反了編譯器也不會說話，用 Strongly-typed ID 和 C# record 寫出 Value Object，順便避開 with 繞過驗證、集合比較錯誤這些坑"
pubDate: 2026-12-18
tags: [ddd, architecture, csharp]
series: ddd
seriesOrder: 3
---

[上一篇](/posts/ddd-bounded-context/)把邊界畫好了，這篇進到 Context 內部，從最小、也最常被寫錯的兩個建構塊開始：Entity 和 Value Object

## What：Entity 與 Value Object 差在哪？

只要問一個問題：**兩個屬性完全一樣的東西，業務會把它們當成同一個嗎？**

- **Entity（實體）**：不會，兩位都叫王小明的客戶是兩個人，所以靠唯一識別碼分辨
- **Value Object（值物件）**：會，兩張 100 元台幣的鈔票對結帳來說沒差別，所以靠屬性值比較
- **可變性**：Entity 會隨時間改變狀態，Value Object 不可變，要改就換一個新的
- **生命週期**：Entity 有自己的生命週期，Value Object 依附在 Entity 上
- **常見例子**：Entity 有 `Order`、`Customer`，Value Object 有 `Money`、`Email`、`Address`、`DateRange`

同一個概念在不同 Context 可能落在不同邊，`Address` 在訂單裡是 Value Object，只是一個收件地址；但在「地址簿管理」的 Context 裡，使用者會編輯、刪除、設為預設，它就變成 Entity 了

## Why：Primitive Obsession 的代價

先看一段非常常見的程式碼：

```cs
public Task TransferAsync(Guid fromAccountId, Guid toAccountId, decimal amount, string currency);

public Task PlaceOrderAsync(Guid customerId, Guid orderId);
```

呼叫的時候寫成這樣：

```cs
await orderService.PlaceOrderAsync(orderId, customerId);   // 參數順序反了
await bank.TransferAsync(from, to, amount, "twd");         // 幣別大小寫不一致
```

兩行都能編譯，也都能跑，要等到資料錯了才會發現，問題出在用 `Guid`、`decimal`、`string` 這些基本型別表達業務概念，這就是 Code Smell 裡的 **Primitive Obsession（基本型別偏執）**：

- **型別系統幫不上忙**：所有 ID 都是 `Guid`，編譯器分不出誰是誰
- **驗證到處重複**：每個收 `string email` 的地方都要再檢查一次格式
- **規則沒有家**：「金額不能跨幣別相加」這條規則，只能靠每個人記得

## How：Strongly-typed ID

最便宜的改善，是幫每一種 ID 包一個型別，`readonly record struct` 很適合，沒有額外的 heap 配置，相等比較也自動寫好了：

```cs
public readonly record struct OrderId(Guid Value)
{
    public static OrderId New() => new(Guid.CreateVersion7());

    public override string ToString() => Value.ToString();
}

public readonly record struct CustomerId(Guid Value)
{
    public static CustomerId New() => new(Guid.CreateVersion7());

    public override string ToString() => Value.ToString();
}
```

```cs
public Task PlaceOrderAsync(CustomerId customerId, OrderId orderId);

await orderService.PlaceOrderAsync(orderId, customerId);   // 編譯錯誤，傳反了直接擋下來
```

`Guid.CreateVersion7()` 是 .NET 9 加入的，產生的 ID 依時間排序，在 PostgreSQL 當主鍵時比隨機的 v4 友善，索引比較不會碎裂，SQL Server 的 `uniqueidentifier` 排序規則不同，v7 沒有這個好處，要改用 EF Core 的 `SequentialGuidValueGenerator` 這類循序 GUID

**讓它在各層都能用**

Strongly-typed ID 要跟 EF Core、ASP.NET Core、JSON 都打交道，各需要一點設定，下面幾段都是加在同一個 `OrderId` 上：

```cs
// EF Core：存成一般的 uuid 欄位
builder.Property(o => o.Id)
    .HasConversion(id => id.Value, value => new OrderId(value));
```

```cs
// Minimal API：路由參數 /orders/{id} 需要 TryParse 才能繫結
public readonly record struct OrderId(Guid Value)
{
    public static bool TryParse(string? s, out OrderId id)
    {
        var ok = Guid.TryParse(s, out var guid);
        id = new OrderId(guid);
        return ok;
    }
}
```

```cs
// System.Text.Json：不加的話會序列化成 { "Value": "..." }
public sealed class OrderIdJsonConverter : JsonConverter<OrderId>
{
    public override OrderId Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        new(reader.GetGuid());

    public override void Write(Utf8JsonWriter writer, OrderId value, JsonSerializerOptions options) =>
        writer.WriteStringValue(value.Value);
}

[JsonConverter(typeof(OrderIdJsonConverter))]
public readonly record struct OrderId(Guid Value);
```

ID 型別一多，這些樣板會很煩，社群有原始碼產生器套件可以代勞，導入前看一下它產生的程式碼和授權就好

> 還要留意 `default(OrderId)` 的 `Value` 是 `Guid.Empty`，struct 沒辦法禁止別人用預設值建立，所以建立新 ID 一律走 `OrderId.New()`，收到外部傳入的 ID 時記得檢查是不是空的

## How：用 record 寫 Value Object

C# 的 `record` 天生是值相等，用來寫 Value Object 很順手，[第一篇](/posts/ddd-strategic-tactical/)的 `Money` 就是一例，這裡補上幣別檢查，前面 `"twd"` 那種寫法會自動轉成 `"TWD"`：

```cs
public sealed record Money(decimal Amount, string Currency)
{
    public string Currency { get; } = Normalize(Currency);

    public static Money Zero(string currency) => new(0m, currency);

    public Money Add(Money other)
    {
        if (other.Currency != Currency)
            throw new InvalidOperationException("Currency mismatch");

        return this with { Amount = Amount + other.Amount };
    }

    public Money Multiply(int quantity) => this with { Amount = Amount * quantity };

    private static string Normalize(string currency) =>
        currency?.Trim().ToUpperInvariant() is { Length: 3 } code
            ? code
            : throw new ArgumentException($"Invalid currency: {currency}", nameof(currency));
}
```

需要驗證的 Value Object 用「私有建構子加工廠方法」來建立，沒通過格式檢查就拿不到 `Email`：

```cs
public sealed record Email
{
    public string Value { get; }

    private Email(string value) => Value = value;

    public static Email Create(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            throw new ArgumentException("Email is required", nameof(raw));

        var normalized = raw.Trim().ToLowerInvariant();
        // TryCreate 也接受 "Bob <bob@x.com>"，要比對解析出來的位址才擋得掉
        if (!MailAddress.TryCreate(normalized, out var address) || address.Address != normalized)
            throw new ArgumentException($"Invalid email: {raw}", nameof(raw));

        return new Email(normalized);
    }

    public override string ToString() => Value;
}
```

之後所有方法簽章都收 `Email` 而不是 `string`，驗證只寫一次，拿到 `Email` 的人不用再檢查格式，信箱是不是真的存在，還是要靠寄驗證信

### 驗證失敗：丟例外，還是回傳結果？

`Email.Create` 遇到錯的格式就丟例外，在程式內部這樣剛好，但直接拿來驗證使用者填的表單會有兩個問題：第一個錯就中斷，填錯三格只看得到一格，沒有人接住的話還會變成 500，先分清楚是哪一種錯：

| | 輸入驗證 | 領域不變條件 |
| --- | --- | --- |
| 例子 | Email 格式錯、姓名沒填 | 已成立的訂單不能加品項 |
| 誰造成的 | 使用者，天天都會發生 | 程式漏檢查，或狀態剛好被別人改了 |
| 用什麼表達 | 回傳結果物件 | 丟例外 |
| API 回什麼 | 400，一次列出全部欄位 | 409 或 422，一句話說明原因 |

判斷方式是問「正常使用會不會走到這裡」，會就回傳結果，不會就丟例外，兩種可以放在同一個 Value Object 上，規則還是只寫一次：

```cs
public sealed record Result<T>(T? Value, string? Error) where T : class
{
    public static Result<T> Ok(T value) => new(value, null);

    public static Result<T> Fail(string error) => new(null, error);
}

public sealed record Email
{
    public string Value { get; }

    private Email(string value) => Value = value;

    // 給 API 邊界用：使用者會填錯，填錯不是例外狀況
    public static Result<Email> Parse(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return Result<Email>.Fail("請填寫 Email");

        var normalized = raw.Trim().ToLowerInvariant();
        if (!MailAddress.TryCreate(normalized, out var address) || address.Address != normalized)
            return Result<Email>.Fail("Email 格式不正確");

        return Result<Email>.Ok(new Email(normalized));
    }

    // 給程式內部用：走到這裡還不合法，就是程式寫錯了
    public static Email Create(string raw) =>
        Parse(raw) is { Value: { } email } ? email : throw new ArgumentException($"Invalid email: {raw}", nameof(raw));
}
```

端點把每一格的結果收集起來再一起回報：

```cs
app.MapPost("/customers", (RegisterCustomerRequest request) =>
{
    var errors = new Dictionary<string, string[]>();

    if (string.IsNullOrWhiteSpace(request.Name))
        errors["name"] = ["請填寫姓名"];
    var email = Email.Parse(request.Email);
    if (email.Error is not null)
        errors["email"] = [email.Error];

    if (errors.Count > 0)
        return Results.ValidationProblem(errors);   // 400，一次回報全部欄位

    // 到這裡都是合法的值，接著 Customer.Register(request.Name!, email.Value!) 再存檔
    return Results.NoContent();
});
```

姓名空白、Email 填 `bob@` 時，回應是標準的 Problem Details 格式，前端照 `errors` 的 key 就能把訊息放回對應的欄位：

```json
{
  "type": "https://tools.ietf.org/html/rfc9110#section-15.5.1",
  "title": "One or more validation errors occurred.",
  "status": 400,
  "errors": {
    "name": ["請填寫姓名"],
    "email": ["Email 格式不正確"]
  }
}
```

.NET 10 的 Minimal API 也有內建驗證，註冊 `AddValidation()` 後會依 DTO 上的 `[Required]`、`[EmailAddress]` 自動回 400，必填和長度這類檢查交給它很省事，但它只看得到 DTO，進到領域模型的那一關還是要由 Value Object 自己守

違反不變條件的例外，用一個全域的 `IExceptionHandler` 轉成 409，不要在每個端點寫 `try`：

```cs
public sealed class DomainException(string message) : Exception(message);

public sealed class DomainExceptionHandler(IProblemDetailsService problems) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext context, Exception exception, CancellationToken ct)
    {
        if (exception is not DomainException)
            return false;   // 其他例外照樣是 500，不要遮住程式的 bug

        context.Response.StatusCode = StatusCodes.Status409Conflict;
        return await problems.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = context,
            ProblemDetails = { Title = exception.Message, Status = StatusCodes.Status409Conflict },
        });
    }
}
```

```cs
builder.Services.AddProblemDetails();
builder.Services.AddExceptionHandler<DomainExceptionHandler>();

// 建好 app 之後
app.UseExceptionHandler();
```

這裡特地用自己的 `DomainException`，這個系列的範例為了短，都直接丟 `InvalidOperationException`，但 .NET 和 EF Core 自己也會丟它，全部轉成 409 會把真正的 bug 藏起來，正式專案建議換成自己的型別

### 坑一：`with` 會繞過驗證

positional record 很方便，但驗證寫錯地方就形同虛設：

```cs
public sealed record Quantity(int Value)
{
    public int Value { get; init; } = Value > 0 ? Value : throw new ArgumentOutOfRangeException(nameof(Value));
}

var q = new Quantity(3);
var broken = q with { Value = -1 };   // 不會丟例外，驗證被繞過了
```

`with` 是先複製一份，再呼叫 `init` setter 改值，屬性初始化運算式只在建構子裡跑，所以完全不會被檢查，解法是不要給 `init`，像上面的 `Email` 一樣只留 `get`，`with` 就改不到它

### 坑二：集合成員比的是參考

```cs
public sealed record Tags(IReadOnlyList<string> Values);

var a = new Tags(new[] { "ddd", "csharp" });
var b = new Tags(new[] { "ddd", "csharp" });

Console.WriteLine(a == b);   // False，兩個陣列是不同的參考
```

record 自動產生的相等比較，對每個欄位用 `EqualityComparer<T>.Default`，集合就只比參考，Value Object 裡有集合時要自己寫，順便複製一份，不然呼叫端事後改了陣列，值也會跟著變：

```cs
public sealed record Tags(IReadOnlyList<string> Values)
{
    public IReadOnlyList<string> Values { get; } = [.. Values];

    public bool Equals(Tags? other) =>
        other is not null && Values.SequenceEqual(other.Values);

    public override int GetHashCode() =>
        Values.Aggregate(0, (hash, tag) => HashCode.Combine(hash, tag));
}
```

### 坑三：持久化別讓 Value Object 長出 ID

Value Object 存進資料庫時，很多人會順手幫它加一個 `Id` 好對應資料表，這等於把它變成 Entity 了，EF Core 8 起可以用 Complex Type，直接把屬性攤平在擁有者的資料表裡：

```cs
public sealed record Address(string City, string District, string Street, string PostalCode);

builder.ComplexProperty(o => o.ShippingAddress);
// 產生 ShippingAddress_City、ShippingAddress_District... 欄位，沒有額外的資料表與 ID
```

早期版本的 Complex Type 不支援 null，可選的 Value Object 要確認你用的 EF Core 版本，或改用 Owned Type

## How：Entity 用 ID 判斷相等

Entity 剛好相反，屬性全變了還是同一個東西，所以相等比較只看 ID，寫一個小小的基底類別：

```cs
public abstract class Entity<TId> where TId : struct
{
    public TId Id { get; protected init; }

    public override bool Equals(object? obj) =>
        obj is Entity<TId> other && GetType() == other.GetType() && Id.Equals(other.Id);

    public override int GetHashCode() => Id.GetHashCode();
}
```

Entity 的狀態改變要透過有業務意義的方法，而不是公開的 setter：

```cs
public sealed class Customer : Entity<CustomerId>   // 第四篇會改成繼承 AggregateRoot<CustomerId>
{
    private Customer() { }   // 給 EF Core 用

    public string Name { get; private set; } = "";
    public Email Email { get; private set; } = null!;
    public bool IsEmailVerified { get; private set; }

    public static Customer Register(string name, Email email) =>
        new() { Id = CustomerId.New(), Name = name, Email = email };

    public void ChangeEmail(Email newEmail)
    {
        if (newEmail == Email)
            return;

        Email = newEmail;
        IsEmailVerified = false;   // 換信箱就要重新驗證，這條規則跟著 Entity 走
    }
}
```

如果是 `public Email Email { get; set; }`，任何人改了信箱都會忘記把 `IsEmailVerified` 設回 `false`，`ChangeEmail` 把「換信箱」這個業務動作和它的副作用綁在一起，這就是 Entity 該做的事

## When：怎麼選？

- **業務靠「哪一個」來分辨**：用 Entity，例如訂單、客戶、揀貨單
- **業務只在意「值是多少」**：用 Value Object，例如金額、數量、期間、地址
- **拿不定主意**：先當 Value Object，它比較簡單、不可變、好測試，真的需要追蹤身分時再升級成 Entity
- **原本是 `string`、`decimal`、`Guid` 的參數**：有格式規則、有單位、或容易傳錯，就值得包成型別

實務上 Value Object 應該比 Entity 多很多，一個健康的領域模型，Entity 負責「誰」和「狀態轉換」，大部分的規則和計算都待在 Value Object 裡

Entity 和 Value Object 湊在一起，還需要有人負責維持它們之間的一致性，這就是[下一篇](/posts/ddd-aggregate-design/)的 Aggregate
