---
title: 抽象工廠模式（Abstract Factory）
description: "Windows 的按鈕配上 Mac 的核取方塊，介面就崩了，用 5W1H 拆解 Abstract Factory：一次建立一整組彼此相容的產品家族，再對照 .NET 的 DbProviderFactory 與它的最大弱點"
pubDate: 2026-06-07
tags: [design-patterns, csharp, creational]
series: design-patterns
seriesOrder: 3
---

[上一篇的 Factory Method](/posts/factory-method/) 一次只建立一種產品，可是真實系統常常要「一組」產品，而且這組產品必須互相搭配：Windows 的按鈕要配 Windows 的核取方塊，SQL Server 的連線要配 SQL Server 的命令，混搭就出事，Abstract Factory 就是用來守住這件事

## What：是什麼？

- **定義**：一種建立型模式，提供一個介面來建立一系列相關或相互依賴的物件，而不必指定它們的具體類別
- **核心本質**：把「產品家族」的建立抽象化，重點不在建立單一產品，而在讓建立出來的這一組產品風格一致、彼此相容
- **四個角色**：Abstract Product（每種產品的介面）、Concrete Product（某個家族的具體產品）、Abstract Factory（宣告每種產品的建立方法）、Concrete Factory（某個家族的具體工廠）

<figure class="diagram" tabindex="0">
  <img src="/diagrams/abstract-factory/participants.svg" alt="Abstract Factory 類別圖：IGUIFactory 宣告 CreateButton 與 CreateCheckbox，WinFactory 與 MacFactory 實作它，各自只建立同家族的 Button 與 Checkbox" width="600" height="384" loading="lazy" decoding="async">
  <figcaption>每個具體工廠只會建立自己家族的產品，虛線箭頭是「建立」</figcaption>
</figure>

## Why：為什麼？

**為什麼會發生（成因）**

- **產品之間有配套關係**：系統要同時建立好幾種相關產品，例如按鈕加核取方塊，而且它們必須屬於同一個主題
- **判斷散落各處**：客戶端自己檢查環境設定，再一個一個 `new` 出元件，程式碼充滿重複又脆弱的條件判斷

**為什麼是個問題（壞處）**

- **混搭的風險**：不小心把 Windows 按鈕和 Mac 核取方塊放在一起，編譯器不會提醒你，畫面直接壞掉
- **耦合太高**：業務邏輯和每一個具體產品的實作細節綁在一起

**為什麼要用 Abstract Factory**

- **維持相容**：配對只寫在具體工廠裡，只要工廠寫對，客戶端拿到的一定是同一個家族
- **徹底解耦**：客戶端只認得抽象介面，完全不知道現在用的是哪個家族

## When：何時使用？

- **有多個產品家族**：多種主題風格、多家雲端服務供應商、多種資料庫
- **產品有強烈的配套關係**：某幾種產品一定要成套使用，不能各挑各的
- **不想讓客戶端依賴具體類別**：家族的選擇應該集中在一個地方決定，而不是散在每個使用點

## Where：從哪裡下手？

- **應用程式啟動時**：根據設定決定要載入哪一個具體工廠，再把它注入到需要的元件裡，整個系統只在這裡做一次選擇
- **需要同時取得多個相關物件的地方**：UI 框架的渲染引擎、同時需要儲存體和訊息佇列的雲端整合層

## Who：誰該負責？

**系統架構師**定義產品家族的抽象介面，確保新增家族時必要的產品都有涵蓋，**開發者**透過注入的抽象工廠拿產品，不在客戶端自己配對

## How：如何實作？

1. **定義抽象產品**：為家族裡的每種產品宣告介面，例如 `IButton`、`ICheckbox`
2. **定義抽象工廠**：宣告一組方法，每種產品一個建立方法
3. **實作具體工廠**：每個家族（Windows、Mac）一個具體工廠，實作全部的建立方法
4. **客戶端依賴注入**：客戶端只透過抽象介面拿到工廠，由啟動時決定注入哪一個

## 實戰：跨平台 UI 套件

UI 框架要同時產出 `Button` 和 `Checkbox`，而且兩者的風格必須一致

### 使用前：容易出錯的配置邏輯

```cs
public class Application
{
    public void RenderUI(string osType)
    {
        if (osType == "Windows")
        {
            var button = new WinButton();
            var checkbox = new WinCheckbox();
            button.Paint();
            checkbox.Paint();
        }
        else if (osType == "Mac")
        {
            var button = new MacButton();
            var checkbox = new WinCheckbox();   // 手滑了，編譯照樣過
            button.Paint();
            checkbox.Paint();
        }
    }
}
```

### 問題點

- **一致性靠人眼維護**：上面那個 `WinCheckbox` 就是最真實的 bug，沒有任何機制擋住它
- **違反開放封閉原則**：每多一種作業系統（例如 Linux），`RenderUI` 就要再改一次
- **緊密耦合**：`Application` 認得所有具體類別

### 使用後：讓工廠負責家族一致

**步驟 1：定義抽象產品與抽象工廠**

```cs
public interface IButton { void Paint(); }
public interface ICheckbox { void Paint(); }

public interface IGUIFactory
{
    IButton CreateButton();
    ICheckbox CreateCheckbox();
}
```

**步驟 2：每個家族一個具體工廠**

```cs
public class WinFactory : IGUIFactory
{
    public IButton CreateButton() => new WinButton();
    public ICheckbox CreateCheckbox() => new WinCheckbox();
}

public class MacFactory : IGUIFactory
{
    public IButton CreateButton() => new MacButton();
    public ICheckbox CreateCheckbox() => new MacCheckbox();
}
```

**步驟 3：客戶端完全不知道家族是誰**

```cs
public class Application
{
    private readonly IButton _button;
    private readonly ICheckbox _checkbox;

    public Application(IGUIFactory factory)
    {
        _button = factory.CreateButton();
        _checkbox = factory.CreateCheckbox();
    }

    public void Paint()
    {
        _button.Paint();
        _checkbox.Paint();
    }
}
```

**步驟 4：只在啟動時選一次家族**

```cs
builder.Services.AddSingleton<IGUIFactory>(
    OperatingSystem.IsMacOS() ? new MacFactory() : new WinFactory());
```

客戶端再也沒有機會混搭：配對只寫在 `MacFactory` 一個地方，編譯器一樣擋不住你在裡面回傳 `WinCheckbox`，但要錯也只會錯在這裡，一個單元測試就能守住

## .NET 裡的 Abstract Factory

最經典的例子是 ADO.NET 的 `DbProviderFactory`，它就是一個抽象工廠，一次提供 `CreateConnection()`、`CreateCommand()`、`CreateParameter()` 等一整組建立方法，`SqlClientFactory`、`NpgsqlFactory` 則是各家資料庫的具體工廠：

```cs
DbProviderFactory factory = SqlClientFactory.Instance;

using DbConnection connection = factory.CreateConnection()!;
connection.ConnectionString = connectionString;

using DbCommand command = factory.CreateCommand()!;
command.Connection = connection;

DbParameter parameter = factory.CreateParameter()!;
```

換成 PostgreSQL，只要把 `SqlClientFactory.Instance` 換成 `NpgsqlFactory.Instance`，連線、命令、參數就會整組換掉，不會出現 SQL Server 的命令配 PostgreSQL 連線這種組合

## 現代 C#：先問自己有幾個家族

- **只有一個家族時是過度設計**：系統只跑在一種資料庫、一家雲端上，而且看不到換的可能，直接注入具體的服務就好，介面加工廠加產品只是多了三層間接
- **DI 已經做了一半**：在 DI 容器裡依設定註冊整組實作（例如用一個擴充方法 `AddAzureStorage()` 或 `AddAwsStorage()` 一次註冊多個服務），很多時候就達到「整組替換」的效果，不一定要真的寫出 `IXxxFactory`
- **真正需要它的訊號**：產品必須在執行期「成套」建立，而且建立時機不在啟動階段，例如每個租戶用不同的供應商，這時工廠介面才有存在的價值

### 每個租戶用不同的雲端

假設你的 SaaS 讓客戶自己指定雲端，A 租戶的發票要存 Azure、B 租戶要存 AWS，檔案和佇列還必須在同一朵雲上，這就不是啟動時註冊一次能解決的：

```cs
public interface ICloudFactory
{
    IFileStore CreateFileStore();
    IJobQueue CreateJobQueue();
}

public class AzureCloudFactory(string connection) : ICloudFactory
{
    // 客戶端跟著工廠活著，不是每次呼叫都新建
    private readonly AzureFileStore _files = new(connection);
    private readonly AzureJobQueue _queue = new(connection);

    public IFileStore CreateFileStore() => _files;
    public IJobQueue CreateJobQueue() => _queue;
}

// 依租戶挑工廠，全系統只有這裡認得供應商名稱
public class TenantCloudFactories(ITenantCloudSettings settings)
{
    private readonly ConcurrentDictionary<string, ICloudFactory> _factories = new();

    public ICloudFactory For(string tenantId) => _factories.GetOrAdd(tenantId, id =>
    {
        var cloud = settings.Get(id);
        return cloud.Provider switch
        {
            "azure" => new AzureCloudFactory(cloud.Connection),
            "aws" => new AwsCloudFactory(cloud.Connection),
            _ => throw new NotSupportedException($"租戶 {id} 的供應商 {cloud.Provider} 沒有對應的工廠")
        };
    });
}

public class InvoiceExporter(TenantCloudFactories clouds)
{
    public async Task ExportAsync(string tenantId, string path, Stream pdf)
    {
        var cloud = clouds.For(tenantId);   // 檔案和佇列一定來自同一朵雲
        await cloud.CreateFileStore().SaveAsync(path, pdf);
        await cloud.CreateJobQueue().SendAsync($"invoice-exported:{path}");
    }
}
```

`AzureFileStore`、`AzureJobQueue` 是自己寫的[轉接器](/posts/adapter/)，裡面才是各家 SDK，`TenantCloudFactories` 和它依賴的 `ITenantCloudSettings` 都註冊成 Singleton，連線才會真的重用：

- **換設定要記得清掉**：工廠建好就留在字典裡，租戶換了供應商或金鑰，要把那一筆移除，不然會一直用舊的連線
- **租戶很多時要有上限**：每個租戶都留著一組客戶端，幾千個租戶就要改用會過期的快取
- **同時第一次進來可能各建一個**：`GetOrAdd` 只保證大家拿到同一個，不保證只建立一次，多建的那個會被丟掉，客戶端建立時就會佔住連線的話，要改存 `Lazy<ICloudFactory>`

## 導入與測試

- **一個畫面一個畫面換**：先把各處 `osType` 判斷裡的 `new` 搬進 `WinFactory` 和 `MacFactory`，再讓畫面逐一改收 `IGUIFactory`，還沒換到的照舊可以運作
- **每個具體工廠一組測試**：驗證 `MacFactory` 建出來的是 `MacButton` 和 `MacCheckbox`，這是編譯器唯一擋不住的地方，新增家族時補上同一組檢查
- **執行期才挑家族時**：步驟 4 的註冊讓整個應用程式只有一個家族，如果每個租戶用不同的供應商，就要像 `TenantCloudFactories` 那樣依租戶設定取得工廠，並測試每一種供應商都拿得到成套的產品、不認得的供應商會丟例外
- **加產品種類時別先敷衍**：介面多了 `CreateScrollBar`，編譯器會列出每個還沒補的工廠，用 `throw new NotImplementedException()` 混過去，等於把編譯錯誤延到執行期才爆

## 優缺點

- **維持產品相容**：配對集中在具體工廠，客戶端沒有機會混搭
- **單一職責**：建立物件的程式碼集中在工廠裡
- **開放封閉**：新增一個家族，只要新增一個具體工廠和它的產品
- **類別數量多**：介面與類別一下子多出很多，前期成本高
- **新增產品種類很痛**：家族裡要多一種產品（例如 `IScrollBar`），抽象工廠介面和每一個具體工廠都要改，這是 Abstract Factory 最大的弱點：加「家族」容易，加「產品種類」困難

## 相關模式

- **[工廠方法（Factory Method）](/posts/factory-method/)**：Abstract Factory 的每個建立方法，通常就是一個工廠方法
- **[建造者（Builder）](/posts/builder/)**：Abstract Factory 立刻回傳一組產品，Builder 則是一步一步組出一個複雜的產品
- **[單例（Singleton）](/posts/singleton/)**：具體工廠通常沒有狀態，整個應用程式一個就夠，`SqlClientFactory.Instance` 就是這樣
- **[橋接（Bridge）](/posts/bridge/)**：Bridge 的實作端常常由 Abstract Factory 來建立
