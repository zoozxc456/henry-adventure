---
title: 從既有單體切出 Bounded Context
description: "手上是一個什麼都連在一起的大單體，第一步該動哪裡？用變更紀錄和寫入點挑第一個邊界，再用防腐層、schema 搬移、雙寫對帳和切換開關，一次切出一個 Context，每一步都能退回去"
pubDate: 2026-12-25
tags: [ddd, architecture, csharp, ef-core]
series: ddd
seriesOrder: 7
---

前六篇都是從零開始，邊界想好、專案開好、模型一個一個寫進去，但多數人手上是另一種情況：一個跑了好幾年的系統，八十張資料表全在同一個 schema，`OrderService` 三千行，`orders` 有四十個欄位，每個部門都在改它

看完目標架構再回頭看現況，最容易冒出來的念頭是「整個重寫」，這篇走另一條路：**系統照常上線，一次只切出一個 Context，每一步都能退回去**，範例沿用同一個訂單系統，假設要先把倉儲的揀貨切出來，全程待在同一個部署、同一個資料庫裡

## Why：為什麼不直接重寫

- **舊系統不會停下來等你**：重寫的那一年，業務照樣要新功能，每個功能都得寫兩次，或是乾脆凍結需求
- **規則沒有人記得**：為什麼週五下午四點後的單不進揀貨？答案只寫在某一行 `if` 裡，重寫時一定會漏
- **只有一次機會**：所有東西在同一天切換，出事就要整個退回去，期間產生的資料也要跟著處理

一次切一塊剛好相反，每一步都小到看得懂、可以在上線當天退回去，而且隨時可以停，切了一半的系統也還是能用的系統

整個過程是五步，後面一步一步來：

1. **挑第一個邊界**：找一塊切得動、切了有感的
2. **畫出接縫**：讓所有人都走同一個入口，行為完全不變
3. **寫新模型**：用防腐層把舊資料翻譯進來
4. **搬資料**：先雙寫、再補歷史、然後對帳
5. **切換與收尾**：讀寫逐步換到新的，確定不用退了才刪舊的

## Step 1：挑第一個邊界

邊界怎麼找在[第二篇](/posts/ddd-bounded-context/)，既有系統的好處是不用只靠討論，**程式碼和資料庫已經留下證據**

**看哪些檔案總是一起改**，Git 紀錄會告訴你需求實際上沿著哪條線走：

```bash
# 近一年改動次數最多的 20 個檔案
git log --since='1 year ago' --format= --name-only -- '*.cs' | sort | uniq -c | sort -rn | head -20

# 和某個檔案同一次 commit 一起改的檔案
git log --since='1 year ago' --format=%H -- src/Services/PickingService.cs |
  xargs -n1 git show --format= --name-only | sort | uniq -c | sort -rn | head -20
```

如果 `PickingService.cs` 每次都跟揀貨畫面、庫存一起改，很少碰到發票，代表倉儲這一塊在需求上已經是獨立的，只是程式碼還混在一起

**看每張資料表是誰在寫**，讀的人多沒關係，寫的人多才難切，把欄位照「哪支程式會改它」列出來：

| `orders` 的欄位 | 誰在寫 | 屬於 |
| --- | --- | --- |
| `customer_id`、`total` | 下單、改單 | Sales |
| `warehouse_code`、`picker_id`、`picked_at` | 揀貨 | Warehouse |
| `invoice_number` | 開發票 | Billing |
| `status` | 三邊都寫 | 要拆開 |

別忘了程式碼以外的寫入點：排程、預存程序、觸發程序、後台小工具、有人手動跑的 SQL，它們是後面對帳對不起來的主因

**第一個要挑中間的**，把候選的幾塊拿來比：

| 候選 | 詞彙清楚 | 寫入點 | 切了有感 | 切壞的代價 |
| --- | --- | --- | --- | --- |
| 寄信通知 | 清楚 | 1 個 | 低 | 低 |
| **倉儲揀貨** | 清楚，有自己的單據 | 3 個 | 高，每月都在改 | 中，可人工補單 |
| 下單與定價 | 規則還在吵 | 十幾個 | 高 | 很高 |

- **不要挑最核心的那塊**：下單最痛，但寫入點最多、規則最亂，拿它練習等於第一次開車就上高速公路
- **也不要挑沒人在意的那塊**：寄信最好切，但切完沒有任何人感覺變好，很難爭取到下一塊的時間
- **挑一個大家講得出名字、常常在改、寫入點數得完的**，這裡選倉儲揀貨

## Step 2：先畫出接縫，行為不變

動資料之前，先讓所有揀貨的程式都走同一個入口，在 `Warehouse.Contracts` 定義介面，方法名稱用倉儲的詞：

```cs
// Warehouse.Contracts
public interface IPicking
{
    Task StartAsync(Guid orderId, CancellationToken ct);
    Task MarkPickedAsync(Guid orderId, string pickerId, CancellationToken ct);
}
```

第一個實作就是舊程式，原封不動搬進來：

```cs
// 舊程式原封不動搬進來，只是多了一個介面
public sealed class LegacyPicking(LegacyDbContext db) : IPicking
{
    public async Task StartAsync(Guid orderId, CancellationToken ct)
    {
        var order = await db.Orders.SingleAsync(o => o.Id == orderId, ct);
        order.Status = 2;
        await db.SaveChangesAsync(ct);
    }

    public async Task MarkPickedAsync(Guid orderId, string pickerId, CancellationToken ct)
    {
        var order = await db.Orders.SingleAsync(o => o.Id == orderId, ct);
        order.Status = 3;
        order.PickerId = pickerId;
        order.PickedAt = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
    }
}
```

然後把每一個直接改 `order.Status = 3` 的地方，改成呼叫 `IPicking`，這一步沒有任何新功能，但它是整件事最花時間、也最值得的一步，**寫入點全部收進同一個入口之後，後面才有地方可以放開關**，做完就上線，跑一陣子確認沒事再往下走

有些寫入點收不進來，例如廠商直接連資料庫的程式，先記在清單上，Step 4 的對帳會用到

## Step 3：新模型與防腐層

接著照前六篇的方式寫 Warehouse 模組，`PickingList` 是聚合根，有自己的 `warehouse` schema，差別只有一個：它需要的訂單資料還在舊的 `orders` 裡

不要讓新程式直接用舊的 Entity，狀態碼、欄位名稱和奇怪的例外會一路帶進新模型，**讓一個類別專門負責翻譯，整個模組只有它看得到舊資料表**：

```cs
// 防腐層：整個倉儲模組只有這個類別看得到舊的 orders 資料表
public sealed class LegacyOrderTranslator(LegacyDbContext legacy)
{
    public async Task<PickingList> ToPickingListAsync(Guid orderId, CancellationToken ct)
    {
        var order = await legacy.Orders
            .AsNoTracking()
            .Include(o => o.Items)
            .SingleAsync(o => o.Id == orderId, ct);

        // 狀態碼的意思只在這裡出現，不能帶進新模型
        if (order.Status is 0 or 9)
            throw new InvalidOperationException($"Order {orderId} is not ready for picking");

        return PickingList.CreateFor(
            order.Id,
            order.Items.Select(i => new PickingLine(i.Sku.Trim().ToUpperInvariant(), i.Quantity)));
    }
}
```

[第一篇](/posts/ddd-strategic-tactical/)的防腐層是擋外部的 ERP，這裡擋的是自己公司的舊程式，道理一樣，等到 Sales 也切出來那天，只要把這個類別換成呼叫 `Sales.Contracts`，`PickingList` 一行都不用改

新的實作如下，`GetOrCreateAsync` 是為了切換當下已經在揀的單，新資料表裡還沒有它們：

```cs
public sealed class WarehousePicking(WarehouseDbContext db, LegacyOrderTranslator orders) : IPicking
{
    public async Task StartAsync(Guid orderId, CancellationToken ct)
    {
        await GetOrCreateAsync(orderId, ct);
        await db.SaveChangesAsync(ct);
    }

    public async Task MarkPickedAsync(Guid orderId, string pickerId, CancellationToken ct)
    {
        var list = await GetOrCreateAsync(orderId, ct);   // 切換當下已經在揀的單，新資料表裡還沒有
        list.MarkPicked(pickerId);
        await db.SaveChangesAsync(ct);
    }

    private async Task<PickingList> GetOrCreateAsync(Guid orderId, CancellationToken ct)
    {
        var list = await db.PickingLists.SingleOrDefaultAsync(p => p.SourceOrderId == orderId, ct);
        if (list is null)
        {
            list = await orders.ToPickingListAsync(orderId, ct);
            db.PickingLists.Add(list);
        }

        return list;
    }
}
```

## Step 4：搬資料，新舊並行

### 開關與雙寫

現在有兩個 `IPicking`，用一個開關決定誰上場，中間多兩個並行的階段：

| 階段 | 寫舊的 | 寫新的 | 畫面讀誰 | 退回去的方式 |
| --- | --- | --- | --- | --- |
| `Legacy` | ✓ | | 舊 | 不用退 |
| `DualWrite` | ✓ | ✓，失敗不擋 | 舊 | 改設定 |
| `NewFirst` | ✓ | ✓，失敗就擋 | 新 | 改設定，舊資料一直是最新的 |
| `New` | | ✓ | 新 | 要先把資料補回舊的 |

```cs
public enum PickingMode { Legacy, DualWrite, NewFirst, New }

public sealed class PickingOptions
{
    public PickingMode Mode { get; set; }
}

public sealed class PickingSwitch(
    LegacyPicking legacy, WarehousePicking modern,
    LegacyDbContext legacyDb, WarehouseDbContext warehouseDb,
    IOptionsSnapshot<PickingOptions> options, ILogger<PickingSwitch> logger) : IPicking
{
    public Task StartAsync(Guid orderId, CancellationToken ct) =>
        RunAsync(orderId, p => p.StartAsync(orderId, ct), ct);

    public Task MarkPickedAsync(Guid orderId, string pickerId, CancellationToken ct) =>
        RunAsync(orderId, p => p.MarkPickedAsync(orderId, pickerId, ct), ct);

    private async Task RunAsync(Guid orderId, Func<IPicking, Task> action, CancellationToken ct)
    {
        var mode = options.Value.Mode;
        if (mode is PickingMode.Legacy or PickingMode.New)
        {
            await action(mode is PickingMode.Legacy ? legacy : modern);
            return;
        }

        // 同一個資料庫、同一條連線，所以兩邊可以一起成功、一起失敗
        await using var tx = await legacyDb.Database.BeginTransactionAsync(ct);
        await warehouseDb.Database.UseTransactionAsync(tx.GetDbTransaction(), ct);

        await action(legacy);
        await tx.CreateSavepointAsync("modern", ct);
        try
        {
            await action(modern);
        }
        catch (Exception ex) when (mode is PickingMode.DualWrite && !ct.IsCancellationRequested)
        {
            // 這個階段舊資料才是準的，新的寫壞了不能拖累倉庫作業，留給對帳抓
            await tx.RollbackToSavepointAsync("modern", ct);
            logger.LogWarning("New picking failed for {OrderId}: {Error}", orderId, ex.GetBaseException().Message);
        }

        await tx.CommitAsync(ct);
    }
}
```

[第五篇](/posts/ddd-domain-event-outbox/)說過雙寫會漏資料，那是因為資料庫和 Broker 不能放進同一個交易，這裡兩邊在**同一個資料庫**，只要共用同一條連線就能放進同一個交易，這也是先留在同一個部署裡切的最大好處，註冊時要讓兩個 DbContext 拿到同一條連線：

```cs
// 兩個 DbContext 共用同一條連線，才能放進同一個交易
builder.Services.AddScoped(_ => new NpgsqlConnection(builder.Configuration.GetConnectionString("Shop")));
builder.Services.AddDbContext<LegacyDbContext>((sp, options) =>
    options.UseNpgsql(sp.GetRequiredService<NpgsqlConnection>()));
builder.Services.AddDbContext<WarehouseDbContext>((sp, options) =>
    options.UseNpgsql(sp.GetRequiredService<NpgsqlConnection>(),
        npgsql => npgsql.MigrationsHistoryTable("__EFMigrationsHistory", "warehouse")));

builder.Services.Configure<PickingOptions>(builder.Configuration.GetSection("Picking"));
builder.Services.AddScoped<LegacyPicking>();
builder.Services.AddScoped<WarehousePicking>();
builder.Services.AddScoped<IPicking, PickingSwitch>();
```

`IOptionsSnapshot` 每個請求重新讀設定，改 `appsettings.json` 不用重新部署就能切換，也就是退回去只要幾秒，用環境變數設定的話就要重啟

### 補歷史資料

順序很重要：**先開雙寫，再補歷史**，反過來的話，補完到開雙寫中間進來的單會兩頭落空

```sql
-- 先開雙寫，再補歷史資料，順序反過來中間會漏單
WITH moved AS (
    INSERT INTO warehouse.picking_lists (id, source_order_id, status, picker_id)
    SELECT uuidv7(), o.id, CASE o.status WHEN 2 THEN 'Open' ELSE 'Picked' END, o.picker_id
    FROM public.orders o
    WHERE o.status IN (2, 3, 4)
    ON CONFLICT (source_order_id) DO NOTHING      -- 雙寫已經建好的不要蓋掉
    RETURNING id, source_order_id
)
INSERT INTO warehouse.picking_lines (picking_list_id, sku, quantity)
SELECT m.id, upper(trim(i.sku)), i.quantity
FROM moved m
JOIN public.order_items i ON i.order_id = m.source_order_id;
```

`ON CONFLICT DO NOTHING` 讓這段可以重複執行，資料量大的話用 `o.id` 分批，不要一次鎖太久，`uuidv7()` 是 PostgreSQL 18 才有的，舊版改用 `gen_random_uuid()`

### 每天對帳

雙寫期間最重要的不是程式跑得動，而是**證明兩邊一樣**，寫一支查詢，正常時應該一筆都沒有：

```sql
SELECT o.id, o.status AS legacy_status, p.status AS new_status, o.picker_id AS legacy_picker, p.picker_id AS new_picker
FROM public.orders o
FULL JOIN warehouse.picking_lists p ON p.source_order_id = o.id
WHERE (o.status IN (2, 3, 4) OR p.id IS NOT NULL)        -- 只比進到倉儲流程的單
  AND (CASE o.status WHEN 2 THEN 'Open' WHEN 3 THEN 'Picked' WHEN 4 THEN 'Picked' END
           IS DISTINCT FROM p.status
       OR o.picker_id IS DISTINCT FROM p.picker_id);
```

在本機故意繞過 `IPicking`，直接用 SQL 把一張單改成已揀貨，模擬沒人記得的後台工具，對帳立刻抓到：

```txt
id                                    legacy_status  new_status  legacy_picker  new_picker
00000000-0000-7000-8000-000000000003  3              Open        P09
```

這就是要雙寫一段時間的原因，漏網的寫入點只有真的跑起來才會現形，每出現一筆就去找是誰寫的，收進 `IPicking` 再繼續，**連續對帳為零，而且至少跨過一次月結，再加上那種一個月只跑一次的排程，才換下一個階段**

## Step 5：拆資料表

### 整張都是自己的：直接搬 schema

`stock_items` 只有倉儲在寫，整張搬過去就好，舊程式還在用原本的名字，先留一個 View 頂著：

```sql
BEGIN;
SET LOCAL lock_timeout = '2s';                          -- 拿不到鎖就放棄重試，不要讓後面的查詢排隊
ALTER TABLE public.stock_items SET SCHEMA warehouse;    -- 只改目錄，不搬資料
CREATE VIEW public.stock_items AS                       -- 舊程式還在用的名字，先留一個 View 頂著
    SELECT * FROM warehouse.stock_items;
COMMIT;
```

`SET SCHEMA` 只改目錄，索引和限制條件會一起過去，不管資料多大都很快，但它要拿到整張表的獨占鎖，所以一定要設 `lock_timeout`，這種單純的 View 可以寫入，舊程式的 `UPDATE` 會落到新位置，等到 View 沒人用了再刪，SQL Server 對應的是 [`ALTER SCHEMA … TRANSFER`](https://learn.microsoft.com/en-us/sql/t-sql/statements/alter-schema-transact-sql) 加同義詞，要注意搬過去之後原本的權限會全部清掉

### 一張表好幾個人的：拆欄位

`orders` 就是這種，倉儲的三個欄位已經由 `picking_lists` 接手，等進入 `New` 階段、沒有人讀舊欄位了，再把 `picker_id`、`picked_at` 刪掉

`status` 比較麻煩，它同時是三個人的狀態，進入 `New` 之後倉儲不再寫 `status = 3`，但客服畫面還在看它，這時候由倉儲發出 `PickingCompleted` 事件，**舊系統自己訂閱、自己更新自己的欄位**，不要讓倉儲繼續幫忙寫，否則兩邊永遠分不開

### 跨 schema 的 JOIN 怎麼辦

資料表一搬，原本 `orders JOIN stock_items` 的查詢就跨了 schema，語法上跑得動，但只要還有 JOIN，倉儲改個欄位就會弄壞別人，先把這些查詢全部找出來，再依用途換掉：

| JOIN 的用途 | 換成 |
| --- | --- |
| 單筆明細頁要多顯示一點資料 | 呼叫對方的公開查詢，在程式裡組 |
| 寫入前檢查對方的狀態 | 呼叫公開查詢，或把需要的值當參數傳 |
| 列表要用對方的欄位篩選、排序 | 由事件更新的[讀取模型](/posts/ddd-read-model/) |
| 月報、對帳報表 | 先留著，改在唯讀副本或報表專用 View 上跑 |

數量最多的通常是第一種，先換掉它們，報表排最後，它只讀不寫，留著也不會擋到下一步，但要列在清單上，不要讓新的 JOIN 再長出來

靠大家記得不要寫 JOIN 是撐不久的，讓資料庫幫忙擋，**每個模組用自己的資料庫帳號，只給自己 schema 的權限**：

```sql
GRANT USAGE ON SCHEMA warehouse TO warehouse_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA warehouse TO warehouse_app;
GRANT SELECT ON public.orders, public.order_items TO warehouse_app;   -- 只留給防腐層讀
```

之後倉儲的程式只要 JOIN 到帳務的資料表，當場就會失敗：

```txt
42501: permission denied for schema billing
```

這一步要等開關走到 `New` 才能做，雙寫期間兩邊共用同一條連線，帳號當然也是同一個，最後那行例外等 Sales 也切出來、防腐層改呼叫 `Sales.Contracts` 之後就收回，程式碼那一側則用[第二篇](/posts/ddd-bounded-context/)的架構測試守住專案參照

## 收尾：刪掉才算切完

進入 `New` 之後，很多團隊就去做下一件事了，留下舊欄位、開關、兩套程式碼，半年後沒有人敢動，把收尾排進同一個計畫：

- **刪掉 `LegacyPicking`、`PickingSwitch` 和開關設定**，DI 直接註冊 `WarehousePicking`
- **刪掉舊欄位和相容用的 View**，先改名放一兩週，例如 `picker_id_unused`，有人在用會立刻報錯，改回來也只要一秒
- **刪掉補資料和對帳的腳本**，它們的任務結束了
- **把模組邊界加進架構測試**，不讓它慢慢長回去

## 常見陷阱

- **先拆服務，資料庫之後再說**：變成好幾個服務共用同一組資料表，誰都不敢改欄位，比單體更難維護
- **一次切兩塊**：對帳對不起來時，分不出是哪一塊的問題
- **順便改規則**：切換期間新舊的行為要一模一樣，發現舊規則有 bug 也先照抄，切完再改，不然對帳永遠有差異
- **沒有對帳就切換**：「測試環境都過了」不算數，測試環境沒有那支沒人記得的排程
- **開關只能開不能關**：每個階段上線前，先在測試環境實際退回去一次

## 自我檢查

- 說得出這一塊所有的寫入點嗎？包含排程、預存程序和手動跑的 SQL
- 現在這個階段如果出事，退回去要改什麼、多久、會不會掉資料？
- 對帳的差異是零，還是「大概是正常的」？
- 新模型裡還看得到舊的狀態碼嗎？看得到就代表防腐層漏了
- 切完的這一塊，舊程式刪了沒？沒刪就先不要切下一塊

切出兩三個 Context 之後，會遇到新的問題：原本一個資料庫交易就做完的「保留庫存、扣款、出貨」，現在分在三個模組裡，走到一半失敗怎麼辦，[下一篇](/posts/ddd-saga-long-process/)來處理
