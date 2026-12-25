---
title: 轉接器模式（Adapter）
description: "換了一家簡訊商，結果整個系統都在呼叫舊 SDK 的方法，用 5W1H 拆解 Adapter：把別人的介面轉成你的介面，讓第三方套件和老系統待在邊界外，順便對照 DDD 的防腐層"
pubDate: 2026-06-07
tags: [design-patterns, csharp, structural]
series: design-patterns
seriesOrder: 7
---

結構型模式的第一篇，從最實用的一個開始，出國帶的萬用轉接頭就是 Adapter：插座的形狀你改不了，電器的插頭你也改不了，中間加一個轉接頭兩邊就接上了，程式碼裡最常遇到的「改不了的插座」，就是第三方 SDK 和老系統

## What：是什麼？

- **定義**：一種結構型（Structural）模式，把一個類別的介面轉換成客戶端期望的另一個介面，讓原本介面不相容的類別可以一起工作
- **核心本質**：不改動任何一邊，在中間加一層翻譯，客戶端只認得自己定義的介面，被轉接的類別也完全不知道自己被包了起來
- **三個角色**：Target（客戶端期望的介面）、Adaptee（介面不相容、但你想用的既有類別）、Adapter（實作 Target，把呼叫翻譯給 Adaptee）

## Why：為什麼？

**為什麼會發生（成因）**

- **介面不是你定的**：第三方套件、外部 API、別的團隊的服務，它們的方法名稱、參數、例外都照它們的習慣來
- **老程式碼不能動**：一段穩定運作多年的類別，介面不合用，但改它的風險太高

**為什麼是個問題（壞處）**

- **外部型別滲進業務邏輯**：到處 `new VendorSmsClient()`、到處處理它的錯誤碼，供應商一換，整個系統都要改
- **測試綁著外部服務**：業務邏輯直接呼叫 SDK，單元測試就得連到真的簡訊商，或是寫一堆難懂的 Mock

**為什麼要用 Adapter**

- **把變動關在一個類別裡**：換供應商只要換一個 Adapter
- **業務邏輯說自己的語言**：用自己定義的介面和型別思考，不被外部的命名和錯誤碼牽著走

## When：何時使用？

- **想用一個既有類別，但它的介面和你需要的不一樣**
- **要整合多個做同一件事、但介面各不相同的供應商**：例如好幾家金流、好幾家簡訊商
- **不該使用**：兩邊的程式碼都是你自己的，直接改介面比較乾淨，不要為了自己的程式碼再包一層

## Where：從哪裡下手？

- **第三方 SDK 的呼叫點**：在 Application 或 Domain 層看到供應商的命名空間，就是該加 Adapter 的地方
- **外部 API 的 DTO**：外部回傳的 JSON 結構直接被傳進業務邏輯，也是一個訊號
- **系統邊界**：Adapter 的位置通常就在 Infrastructure 層，和 Hexagonal Architecture（又稱 Ports and Adapters）的 Adapter 是同一個概念

## Who：誰該負責？

**架構師**決定系統邊界在哪裡，定義「我們希望外部服務長什麼樣子」，**負責整合的開發者**把外部的命名、型別、錯誤碼全部翻譯掉，不讓任何外部型別漏出去

## How：如何實作？

1. **定義 Target 介面**：從客戶端的需求出發，用業務的語言命名，不要照抄供應商的 API
2. **建立 Adapter 類別**：實作 Target，內部持有 Adaptee 的實例
3. **翻譯呼叫**：把參數、回傳值、例外都轉換成 Target 的形式
4. **在 DI 註冊**：客戶端只注入 Target 介面

## 實戰：整合第三方簡訊服務

訂單出貨時要發簡訊通知，簡訊商提供的 SDK 長這樣：

```cs
// 第三方 SDK，改不了
public class AcmeSmsClient
{
    public Task<AcmeSendResult> SendMessageAsync(
        string apiKey, string mobile, string content, int encoding, CancellationToken ct) { ... }
}

public class AcmeSendResult
{
    public int StatusCode { get; set; }   // 0 成功，其他是錯誤碼
    public string? ErrorMessage { get; set; }
}
```

### 使用前：SDK 直接寫在業務邏輯裡

```cs
public class ShippingService
{
    public async Task ShipAsync(Order order, CancellationToken ct)
    {
        // ... 出貨邏輯
        var client = new AcmeSmsClient();
        var result = await client.SendMessageAsync(_apiKey, order.Phone.Value, $"訂單 {order.Id} 已出貨", 8, ct);
        if (result.StatusCode != 0)
            throw new Exception(result.ErrorMessage);
    }
}
```

### 問題點

- **供應商細節漏進業務邏輯**：`ShippingService` 知道 API Key、編碼參數 `8`、錯誤碼 `0` 代表成功
- **換供應商就是全面修改**：每個發簡訊的地方都長這樣，換一家就要全部找出來改
- **無法單元測試**：`new AcmeSmsClient()` 寫死在方法裡，測試沒辦法替換

### 使用後：定義自己的介面，Adapter 負責翻譯

**步驟 1：從業務需求定義 Target 介面**

```cs
public interface ISmsSender
{
    Task SendAsync(PhoneNumber to, string message, CancellationToken ct);
}
```

**步驟 2：Adapter 把呼叫翻譯給 SDK**

```cs
public class AcmeSmsAdapter(AcmeSmsClient client, IOptions<AcmeOptions> options) : ISmsSender
{
    private const int Ucs2 = 8;   // 中文簡訊用的編碼

    public async Task SendAsync(PhoneNumber to, string message, CancellationToken ct)
    {
        var result = await client.SendMessageAsync(options.Value.ApiKey, to.Value, message, Ucs2, ct);

        if (result.StatusCode != 0)
            throw new SmsDeliveryException($"Acme 回傳錯誤 {result.StatusCode}：{result.ErrorMessage}");
    }
}
```

**步驟 3：業務邏輯只認得 `ISmsSender`**

```cs
public class ShippingService(ISmsSender sms)
{
    public async Task ShipAsync(Order order, CancellationToken ct)
    {
        // ... 出貨邏輯
        await sms.SendAsync(order.Phone, $"訂單 {order.Id} 已出貨", ct);
    }
}

builder.Services.AddSingleton<AcmeSmsClient>();
builder.Services.AddScoped<ISmsSender, AcmeSmsAdapter>();
```

明年換簡訊商，就是新寫一個 `NewVendorSmsAdapter`，改一行註冊，`ShippingService` 一個字都不用動

## .NET 裡的 Adapter

- **`StreamReader`**：把位元組導向的 `Stream`，轉成字元導向的 `TextReader` 介面，讓你可以 `ReadLine()`
- **日誌提供者**：Serilog、NLog 這些第三方日誌框架都有對應的提供者套件，把自己的 logger 轉接成 `Microsoft.Extensions.Logging` 的 `ILogger`，所以業務程式碼注入 `ILogger<T>`，底下用哪套框架都可以換

## 和 DDD 防腐層的關係

在 [DDD 的 Bounded Context](/posts/ddd-bounded-context/) 裡提過的防腐層（Anti-Corruption Layer），可以看成放大版的 Adapter：單一 Adapter 翻譯的是一個介面，防腐層翻譯的是整個外部模型，把老 ERP 的資料結構、狀態碼、術語全部擋在邊界外，裡面通常由好幾個 Adapter 和 [Facade](/posts/facade/) 組成

## 現代 C#：該包的時候一定要包

Adapter 是少數「幾乎不會過度設計」的模式，只要是第三方 SDK 進到業務邏輯，就值得包一層，唯一要避免的是**包了但沒翻譯**：介面方法和 SDK 一模一樣、參數型別也是 SDK 的型別，那只是多了一層轉手，什麼都沒隔離到

## 導入與測試

- **先包住現在這家**：抽出 `ISmsSender`，第一個 Adapter 就包現在用的 Acme，行為不變，再逐一把 `AcmeSmsClient` 的使用處換掉，換完之後，它只該出現在 Adapter 和註冊那幾行
- **多家並存時別重複註冊**：同一個 `ISmsSender` 註冊兩次，建構子注入只會拿到最後那個，而且不會報錯，要依客戶或地區選供應商，在外面加一層挑選，寫法見[策略模式](/posts/strategy/)，Adapter 只管翻譯
- **Adapter 自己也要測**：業務邏輯用假的 `ISmsSender` 測，測不到編碼和錯誤碼翻得對不對，這部分要對供應商的測試環境跑少量整合測試
- **逾時和斷線也要翻譯**：範例只處理了 `StatusCode`，SDK 丟出的連線例外一樣要包成自己的例外，並標明能不能重試，簡訊逾時不代表沒送出，直接重送，客人可能收到兩則

## 優缺點

- **單一職責**：介面轉換的邏輯集中在 Adapter 裡，和業務邏輯分開
- **開放封閉**：新增供應商只要新增 Adapter，不必修改客戶端
- **好測試**：業務邏輯依賴自己的介面，測試時換成假的實作就好
- **多一層間接**：每個外部依賴都多一個介面和一個類別，整合的東西少時看起來有點囉嗦

## 相關模式

- **[橋接（Bridge）](/posts/bridge/)**：Bridge 是事前設計，讓抽象和實作分開演化，Adapter 是事後補救，讓已經存在的東西接得上
- **[裝飾器（Decorator）](/posts/decorator/)**：Decorator 不改介面、增加行為，Adapter 改變介面、不增加行為
- **[代理（Proxy）](/posts/proxy/)**：Proxy 提供一模一樣的介面，Adapter 提供不同的介面
- **[門面（Facade）](/posts/facade/)**：Facade 替一整個子系統定義新的簡單介面，Adapter 則是讓一個既有介面變成另一個既有介面
