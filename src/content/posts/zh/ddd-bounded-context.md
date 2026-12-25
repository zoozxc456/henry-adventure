---
title: 統一語言與 Bounded Context：怎麼找到邊界
description: "邊界切錯，類別寫得再漂亮也救不回來，從一個「取消訂單」的 bug 出發，用統一語言、Event Storming 找出 Bounded Context，再落到 .NET 模組化單體的專案結構"
pubDate: 2026-12-18
tags: [ddd, architecture, csharp]
series: ddd
seriesOrder: 2
---

[上一篇](/posts/ddd-strategic-tactical/)說過，戰略設計的價值往往大於戰術，這篇就專心處理戰略那一半：詞彙怎麼對齊、邊界怎麼找、找到之後在 .NET 專案裡長什麼樣子

## Why：詞彙不一致會變成 bug

某天客服反映：「客戶取消訂單後，倉庫還是把貨寄出去了」，追下去發現三個部門講的「取消」根本不是同一件事：

- **客服的取消**：客戶還沒付款就反悔，訂單直接作廢
- **倉儲的取消**：貨已經揀出來了，要退回貨架
- **帳務的取消**：發票已經開了，要開折讓單

而程式碼裡只有一個萬用方法：

```cs
public async Task UpdateOrderStatusAsync(Guid orderId, int status)
{
    var order = await _db.Orders.FindAsync(orderId);
    order.Status = status;            // 5 是取消？還是退貨？要去翻 Wiki
    await _db.SaveChangesAsync();
}
```

`Status = 5` 對工程師來說是「取消」，但它沒有說是哪一種取消，倉儲的程式只看到狀態變了，不知道貨要不要攔下來，這不是誰寫錯，而是**模型裡根本沒有這些詞**

## What：統一語言要長在程式碼裡

Ubiquitous Language 不是一份放在 Confluence 上的詞彙表，而是**業務講的詞，直接就是類別和方法的名字**：

```cs
namespace Sales.Domain
{
    public sealed class Order
    {
        public void Cancel(string reason) { /* 訂單作廢 */ }
    }
}

namespace Warehouse.Domain
{
    public sealed class PickingList
    {
        public void ReturnToShelf() { /* 已揀貨品退回貨架 */ }
    }
}

namespace Billing.Domain
{
    public sealed class Invoice
    {
        public void IssueAllowance(Money amount) { /* 開折讓單 */ }
    }
}
```

三種取消變成三個方法，各自待在自己的 Context，在 Sales 裡 `Cancel` 就只有「訂單作廢」一個意思，業務在會議上說「這張單要開折讓」，工程師打開程式碼就能找到 `IssueAllowance`，中間不需要翻譯

**對齊詞彙的三個習慣**

- **詞彙表跟著 Context 走**：同一個詞在不同 Context 可以有不同定義，詞彙表要註明是哪個 Context 的
- **程式碼命名照抄業務用語**：業務說「下單」就是 `Place`，不要自己發明 `Submit`、`Commit`、`Process`
- **新詞出現就是訊號**：討論中冒出模型裡沒有的詞，代表模型缺了一塊，或是碰到另一個 Context 的邊界了

**看到這些名字要警覺**

- **`Manager`、`Helper`、`Processor`**：業務不會這樣說話，通常代表職責沒想清楚
- **`UpdateXxx`、`SetStatus`**：CRUD 動詞遮住了真正的業務意圖，要問「為什麼要改？」
- **`Data`、`Info`、`Item`**：太泛用的名字，往往裝了好幾個 Context 的東西

## How：用 Event Storming 找出邊界

詞彙對齊之後，下一步是把邊界畫出來，最實用的方法是 Event Storming，找業務、PM、工程師一起，拿便利貼在白板上把整個流程貼出來：

1. **橘色：領域事件**：每個人寫下流程中「已經發生」的事，用過去式，例如「訂單已成立」、「貨品已揀出」、「款項已收到」
2. **排出時間軸**：把事件由左到右排好，重複的合併，順序有爭議的地方特別標出來
3. **藍色：命令**：是什麼動作觸發這個事件，例如「下單」觸發「訂單已成立」
4. **黃色：參與者與聚合**：誰下的命令、哪個東西負責處理它
5. **紫色：政策**：「當 X 發生，就做 Y」的自動化規則，例如「訂單成立後，就產生揀貨單」、「訂單取消後，就攔下揀貨單」
6. **畫邊界**：找出詞彙改變的地方、負責的人改變的地方，那裡通常就是 Bounded Context 的邊界

貼完之後，整理成這張圖：

<figure class="diagram" style="--w:800px" tabindex="0">
  <img src="/diagrams/ddd-bounded-context/event-storming-flow.svg" alt="Event Storming 事件流：銷售下單產生訂單已成立，政策觸發倉儲指派揀貨員，貨品已出庫後政策再觸發帳務開立發票，最後款項已收到；訂單已取消則由另一條政策觸發倉儲退回貨架" width="800" height="448" loading="lazy" decoding="async">
  <figcaption>每個 Context 一條泳道，詞彙在跨過泳道時換掉</figcaption>
</figure>

「訂單」這個詞在銷售之後就消失了，倉儲講的是「揀貨單」、帳務講的是「發票」，詞彙換掉的那一刻就是邊界，開頭那個 bug 的答案也在圖上：「訂單已取消」一定要有一條政策接到倉儲，少了它貨就會照樣寄出去，程式碼在[第五篇](/posts/ddd-domain-event-outbox/)，想深入 Event Storming 的流程，推薦這篇 [Event Storming Part 1：簡介與事前準備](https://ithelp.ithome.com.tw/articles/10219177)

### 人找不齊時的縮小版

上面的做法假設業務、PM、工程師都到得了場，接案或三五個人的團隊常常湊不齊，縮小版只要一位懂流程的業務和一位工程師，工程師先把功課做完，業務只負責糾正：

1. **從單據反推事件**：把流程用到的每張單據、表單、Excel、通知信各拿一份，一張單據的出現通常就對應一個事件，出貨單對應「貨品已出庫」，折讓單對應「發票已折讓」
2. **從客服問題反推例外**：翻最近幾十則客服紀錄，「取消了還是收到貨」這種抱怨，就是流程圖上少掉的政策
3. **從程式碼反推狀態**：列出訂單狀態欄位的每一個值，查是哪支程式寫進去的，沒有人說得出意思的值先標起來
4. **約業務四十五分鐘**：帶著貼好的時間軸去，只問三件事：順序對不對、漏了什麼、這一步是誰負責，請他改錯比請他從頭想快得多
5. **沒確定的寫成假設**：每一條假設註明要問誰，不要自己補完當成事實

這樣找到的邊界比較粗，例外流程也容易漏，所以先用在專案和 schema 的切分上，改起來還不貴，等下一次業務改需求時再回來對一次，如果連一位業務都約不到，那就只能從單據和程式碼整理現況，這時候先不要急著切

**其他找邊界的訊號**

- **同一個詞有不同定義**：會議中常出現「你說的訂單是哪一種？」
- **同一個類別被不同部門輪流修改**：這也是 Divergent Change 這個 Code Smell 的根源
- **變更節奏不同**：促銷規則每週改，帳務規則一年改一次，硬放在一起只會互相拖累
- **一致性需求不同**：一張訂單的品項和金額要同時正確，但畫面上的庫存晚幾秒沒關係，下單和扣庫存之間也能接受最終一致，扣不到再補償
- **團隊不同**：Conway's Law，系統結構最後會長得像組織的溝通結構

## Where：Bounded Context 在 .NET 專案裡長什麼樣子

找到邊界之後，不用急著拆成微服務，先做**模組化單體（Modular Monolith）**：一次部署，但每個 Context 是一組獨立的專案，下面是最後的樣子，手上已經有一個大單體的話，不用一次搬到位，怎麼一塊一塊切過去在[第七篇](/posts/ddd-monolith-to-contexts/)

```txt
Shop/
├── src/
│   ├── Shop.Api/                        # 組裝根，唯一同時認識所有模組的地方
│   └── Modules/
│       ├── Sales/
│       │   ├── Sales.Domain/
│       │   ├── Sales.Application/
│       │   ├── Sales.Infrastructure/    # 只碰 sales schema
│       │   └── Sales.Contracts/         # 對外公開的事件與查詢介面
│       ├── Warehouse/
│       │   ├── Warehouse.Domain/
│       │   ├── Warehouse.Application/
│       │   ├── Warehouse.Infrastructure/
│       │   └── Warehouse.Contracts/
│       └── Billing/
│           └── ...
└── tests/
    └── Shop.ArchitectureTests/
```

**模組之間的三條規矩**

- **只能引用別人的 Contracts**：Warehouse 可以引用 `Sales.Contracts`，但不能碰 `Sales.Domain`
- **資料各管各的**：同一個資料庫沒關係，但每個模組有自己的 schema，不准跨 schema JOIN，列表真的要一次看到好幾個模組的資料，用[第九篇](/posts/ddd-read-model/)的讀取模型
- **溝通靠事件或公開查詢**：不直接呼叫別人的 Repository

Contracts 專案只放「對外承諾」的東西，而且都是簡單的資料型別：

```cs
namespace Sales.Contracts;

public sealed record OrderPlacedIntegrationEvent(
    Guid OrderId,
    Guid CustomerId,
    IReadOnlyList<OrderPlacedLine> Lines,
    decimal Total,
    string Currency,
    DateTime OccurredAt);

public sealed record OrderPlacedLine(string Sku, int Quantity);

public interface ISalesQueries
{
    Task<OrderSnapshot?> GetOrderAsync(Guid orderId, CancellationToken ct);
}

public sealed record OrderSnapshot(Guid OrderId, string Status, decimal Total, string Currency);
```

每個模組的 DbContext 用自己的 schema：

```cs
public sealed class SalesDbContext(DbContextOptions<SalesDbContext> options) : DbContext(options)
{
    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.HasDefaultSchema("sales");
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(SalesDbContext).Assembly);
    }
}
```

規矩只靠 Code Review 很容易被一句「先這樣寫比較快」打破，所以要寫成架構測試放進 CI，這裡用 NetArchTest 加 NUnit：

```cs
[TestFixture]
public class ModuleBoundaryTests
{
    [Test]
    public void Warehouse_ShouldOnlyDependOnSalesContracts()
    {
        // 三個專案都要掃，最容易偷引用的其實是 Application 和 Infrastructure
        var assemblies = new[] { "Warehouse.Domain", "Warehouse.Application", "Warehouse.Infrastructure" }
            .Select(name => Assembly.Load(name));

        var result = Types.InAssemblies(assemblies)
            .ShouldNot()
            .HaveDependencyOnAny("Sales.Domain", "Sales.Application", "Sales.Infrastructure")
            .GetResult();

        Assert.That(result.IsSuccessful, Is.True);
    }
}
```

## Who：Context Map 與團隊關係

Context 之間的關係，其實就是團隊之間的關係，把它畫出來，大家才知道誰要配合誰：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/ddd-bounded-context/context-map.svg" alt="Context Map：身分以 OHS 提供給銷售，銷售以 Customer / Supplier 供應倉儲與帳務，帳務以防腐層隔離老 ERP，出貨遵循物流商 API" width="600" height="392" loading="lazy" decoding="async">
  <figcaption>箭頭由上游指向下游，標籤是兩個 Context 之間的關係</figcaption>
</figure>

- **Customer / Supplier**：Warehouse 是下游客戶，可以向 Sales 提需求，例如事件裡要多帶 SKU，Sales 要排進自己的開發計畫
- **Open Host Service**：Identity 提供一套穩定、有文件的 API，所有人都用同一份，不為個別 Context 客製
- **Conformist**：物流商的 API 改不了，Shipping 就直接用它的模型，省下翻譯成本
- **Anti-Corruption Layer**：老 ERP 的模型太亂，Billing 用一層 Translator 把它擋在外面，[上一篇](/posts/ddd-strategic-tactical/)有完整範例
- **Shared Kernel**：兩個 Context 共用一小塊程式碼，例如 `Money`，改動要雙方同意，能不用就不用

Shared Kernel 最容易被濫用，一開始只放 `Money`，半年後 `Shop.Shared` 裡面有 `Order`、`Customer`、各種 Helper，邊界就這樣被吃掉了，原則是：**寧可重複幾個小型別，也不要共用領域模型**

## When：什麼時候拆成微服務？

模組化單體跑穩了，邊界也經過幾輪需求驗證，才考慮把某個 Context 拆出去：

- **需要獨立部署**：某個模組改得特別頻繁，每次都要整包部署，拖慢其他團隊
- **擴展需求不同**：搜尋要開 20 台，帳務 2 台就夠
- **技術需求不同**：某個 Context 需要不同的語言、資料庫或執行環境
- **團隊規模到了**：一個模組有自己的團隊，跨團隊協調成本已經高過拆分成本

反過來，如果拆完之後服務之間還要同步呼叫成串、共用資料庫、必須一起部署，那就是「分散式單體」，擁有微服務的所有維運成本，卻沒有任何獨立性，判斷標準很簡單：**不能單獨部署某個服務而不通知其他團隊，它就還不是微服務**

邊界畫好之後，[下一篇](/posts/ddd-entity-value-object/)進到 Context 內部，從最小的建構塊 Entity 和 Value Object 開始
