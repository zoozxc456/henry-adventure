---
title: 獨立的讀取模型：跨 Context 的列表怎麼查
description: "資料拆進不同 Context 之後，訂單列表要同時顯示客戶、付款和出貨狀態，還要能篩選分頁，該怎麼查？比較當場組合、讀取模型與唯讀副本，並用事件投影做出一張可以亂序、重複、重建的查詢表"
pubDate: 2026-12-25
tags: [ddd, architecture, csharp, event-driven]
series: ddd
seriesOrder: 9
---

客服每天開著的那個畫面長這樣：訂單編號、客戶姓名、金額、付款狀態、出貨狀態，上面有搜尋框，可以找「姓王的客戶、已出貨的訂單」，由新到舊，每頁二十筆

還是單體的時候，這是一句五張表的 `JOIN`，切成 Sales、倉儲、帳務之後，[第二篇](/posts/ddd-bounded-context/)的規矩是不准跨 schema JOIN，這個畫面就不知道該找誰要資料了，很多團隊的邊界就是在這裡破功的：為了一個列表偷偷 JOIN 一次，接著第二次、第三次

這篇的做法是把這個列表當成一個獨立的東西來做：**一張專門給畫面查的表，由各個 Context 的事件更新**

## Why：為什麼不能當場查一查拼起來

最直覺的做法是先查 Sales 拿到二十筆訂單，再用這二十個 `OrderId` 一次去問倉儲和帳務，在程式裡組起來，這叫 API 組合（API Composition），**很多畫面這樣就夠了**，記得一次用整批 ID 查，不要一筆一筆問

但它遇到篩選就卡住：要找「已出貨」的訂單，出貨狀態在倉儲，Sales 不知道，只能先撈二十筆、問倉儲、發現只有三筆符合、再撈下一批，頁數和總筆數都算不出來，排序也一樣

| 做法 | 適合 | 做不到或要付的代價 |
| --- | --- | --- |
| 當場組合 | 單筆明細、只用一個 Context 的欄位篩選 | 不能用別人的欄位篩選、排序 |
| 讀取模型 | 要用好幾個 Context 的欄位篩選、排序、分頁 | 多一張表要維護，資料晚一點點 |
| 唯讀副本上跑報表 | 月報、對帳、給內部看的統計 | 直接依賴各模組的資料表，改欄位會壞 |

判斷只要問一句：**篩選、排序的欄位，是不是都在同一個 Context？** 是就當場組合，不是才做讀取模型，不要因為「讀寫分離聽起來比較好」就先做一套

[第六篇](/posts/ddd-repository-ef-core/)也有讀寫分離，但那是同一個 Context 裡不經過 Aggregate 直接查自己的表，資料是即時的，這篇則是另外存一份，兩者可以並存

## How：一張由事件拼出來的表

### 資料表照畫面設計

它不需要正規化，也不需要外鍵，畫面要什麼欄位就放什麼欄位：

```sql
CREATE SCHEMA order_list;

CREATE TABLE order_list.customers (
    customer_id uuid PRIMARY KEY,
    name        text   NOT NULL,
    seq         bigint NOT NULL
);

CREATE TABLE order_list.orders_v1 (
    order_id        uuid PRIMARY KEY,
    customer_id     uuid,
    placed_at       timestamptz,                          -- 還是 NULL 代表 OrderPlaced 還沒到
    total           numeric(18,2),
    currency        char(3),
    sales_status    text   NOT NULL DEFAULT 'Placed',
    sales_seq       bigint NOT NULL DEFAULT 0,            -- 每個來源各記自己最後處理到的序號
    billing_status  text   NOT NULL DEFAULT 'Unpaid',
    billing_seq     bigint NOT NULL DEFAULT 0,
    shipping_status text   NOT NULL DEFAULT 'Pending',
    shipping_seq    bigint NOT NULL DEFAULT 0
);
CREATE INDEX ON order_list.orders_v1 (placed_at DESC, order_id DESC);

-- 查詢一律走這個 View，重建時才能整張換掉
CREATE VIEW order_list.orders AS SELECT * FROM order_list.orders_v1;
```

- **自己一個 schema**：它不屬於 Sales、倉儲、帳務任何一方，放在 `order_list`，沒有人可以拿它來做決定
- **三組狀態各有一個 `seq`**：每一組只由一個來源更新，互不影響，用途下面說明
- **客戶姓名獨立一張小表**：改名時只改一列，不用更新他過去的幾千筆訂單，這兩張表同屬讀取模型，JOIN 沒問題，如果業務要的是「下單當時的姓名」，就反過來，直接存在訂單那一列、之後不再改
- **客戶建檔時也要發一次姓名**：只在改名時發 `CustomerRenamedIntegrationEvent` 的話，新客戶在列表上會一直沒有姓名，讀取模型上線前就有的客戶，則從 Sales 分批倒入一次，`seq` 填 0

### 投影：把事件翻譯成一次更新

每個事件對應一句 `INSERT … ON CONFLICT`，這種程式常叫做 Projector，`OrderPlacedIntegrationEvent` 是[第五篇](/posts/ddd-domain-event-outbox/)定義的，其他事件用同樣的方式由各自的 Context 發出來：

```cs
public sealed class OrderListProjector(NpgsqlConnection connection, string table)
{
    // seq 是發送方 Outbox 的 Sequence，跟著訊息標頭一起送過來
    public Task OnAsync(object message, long seq, CancellationToken ct) => message switch
    {
        OrderPlacedIntegrationEvent e => UpsertPlacedAsync(e, seq, ct),
        OrderCancelledIntegrationEvent e => SetStatusAsync("sales", e.OrderId, "Cancelled", seq, ct),
        PaymentReceivedIntegrationEvent e => SetStatusAsync("billing", e.OrderId, "Paid", seq, ct),
        PaymentRefundedIntegrationEvent e => SetStatusAsync("billing", e.OrderId, "Refunded", seq, ct),
        ShipmentPreparedIntegrationEvent e => SetStatusAsync("shipping", e.OrderId, "Preparing", seq, ct),
        ShipmentDispatchedIntegrationEvent e => SetStatusAsync("shipping", e.OrderId, "Shipped", seq, ct),
        ShipmentReturnedIntegrationEvent e => SetStatusAsync("shipping", e.OrderId, "Returned", seq, ct),
        CustomerRenamedIntegrationEvent e => UpsertCustomerAsync(e, seq, ct),
        _ => Task.CompletedTask,   // 列表用不到的事件直接略過
    };

    private Task UpsertPlacedAsync(OrderPlacedIntegrationEvent e, long seq, CancellationToken ct) =>
        ExecuteAsync($"""
            INSERT INTO {table} AS t (order_id, customer_id, placed_at, total, currency, sales_status, sales_seq)
            VALUES (@OrderId, @CustomerId, @OccurredAt, @Total, @Currency, 'Placed', @seq)
            ON CONFLICT (order_id) DO UPDATE SET
                customer_id = excluded.customer_id, placed_at = excluded.placed_at,
                total = excluded.total, currency = excluded.currency,
                sales_status = CASE WHEN t.sales_seq < @seq THEN 'Placed' ELSE t.sales_status END,
                sales_seq = GREATEST(t.sales_seq, @seq)
            """, new { e.OrderId, e.CustomerId, e.OccurredAt, e.Total, e.Currency, seq }, ct);

    // source 只會是上面寫死的三個字串，不是外部輸入，才能直接拼進 SQL
    private Task SetStatusAsync(string source, Guid orderId, string status, long seq, CancellationToken ct) =>
        ExecuteAsync($"""
            INSERT INTO {table} AS t (order_id, {source}_status, {source}_seq)
            VALUES (@orderId, @status, @seq)
            ON CONFLICT (order_id) DO UPDATE SET
                {source}_status = excluded.{source}_status, {source}_seq = excluded.{source}_seq
            WHERE t.{source}_seq < excluded.{source}_seq
            """, new { orderId, status, seq }, ct);

    private Task UpsertCustomerAsync(CustomerRenamedIntegrationEvent e, long seq, CancellationToken ct) =>
        ExecuteAsync("""
            INSERT INTO order_list.customers AS t (customer_id, name, seq)
            VALUES (@CustomerId, @Name, @seq)
            ON CONFLICT (customer_id) DO UPDATE SET name = excluded.name, seq = excluded.seq
            WHERE t.seq < excluded.seq
            """, new { e.CustomerId, e.Name, seq }, ct);

    private Task ExecuteAsync(string sql, object args, CancellationToken ct) =>
        connection.ExecuteAsync(new CommandDefinition(sql, args, cancellationToken: ct));
```

每次更新都要比對 `seq`，是因為訊息有兩個躲不掉的特性：

- **會重複**：Outbox 保證至少一次，同一個事件可能來兩次
- **會亂序**：倉儲的「已出貨」可能比 Sales 的「已成立」先到，因為它們走不同的佇列，重送的舊訊息也可能比新的晚到

所以這裡不用第五篇的 Inbox，它只擋得住重複，擋不住亂序，改成**每個來源記住自己最後處理到的序號，比較舊的一律略過**，序號不用另外產生，發送方 Outbox 的 `Sequence` 就是現成的，把第五篇 `OutboxRelay` 呼叫的 `PublishAsync` 多帶一個 `message.Sequence`，放進訊息標頭就好，同一張訂單的變更有版本檢查，一定是一個存完才輪到下一個，所以序號一定越來越大

不要用 `OccurredAt` 比先後，各台伺服器的時鐘有誤差，同一毫秒也可能有兩個事件

**還沒收到 `OrderPlaced` 就先收到出貨怎麼辦**，上面的寫法會先建一列只有出貨狀態的資料，`placed_at` 是空的，查詢時濾掉，等成立事件到了再補滿，不用報錯重試，也不用規定誰先到

實際拿一張訂單的六個事件，把 720 種到達順序全部跑過一次，每次再多重送一個，最後每一列的內容都一樣：

```txt
720 permutations -> 1 result
```

這種測試值得留在專案裡，亂序造成的錯誤在正式環境很難重現

### 查詢端很單純

複雜度都在寫入那邊付掉了，查詢就是一張表加一個 JOIN，用游標分頁：

```cs
public sealed record OrderListItem(
    Guid OrderId, string? CustomerName, DateTime PlacedAt, decimal Total,
    string SalesStatus, string BillingStatus, string ShippingStatus);

public sealed record OrderListCursor(DateTime PlacedAt, Guid OrderId);
public sealed record OrderListPage(IReadOnlyList<OrderListItem> Items, OrderListCursor? Next);

public sealed class OrderListQueries(NpgsqlConnection connection)
{
    public async Task<OrderListPage> SearchAsync(
        string? customerName, string? shippingStatus, OrderListCursor? after, int pageSize, CancellationToken ct)
    {
        pageSize = Math.Clamp(pageSize, 1, 100);

        const string sql = """
            SELECT o.order_id AS "OrderId", c.name AS "CustomerName", o.placed_at AS "PlacedAt", o.total AS "Total",
                   o.sales_status AS "SalesStatus", o.billing_status AS "BillingStatus", o.shipping_status AS "ShippingStatus"
            FROM order_list.orders o
            LEFT JOIN order_list.customers c ON c.customer_id = o.customer_id
            WHERE o.placed_at IS NOT NULL                                   -- 還沒湊齊的列先不顯示
              AND (@customerName::text IS NULL OR c.name LIKE '%' || @customerName || '%')
              AND (@shippingStatus::text IS NULL OR o.shipping_status = @shippingStatus)
              AND (@placedAt::timestamptz IS NULL OR (o.placed_at, o.order_id) < (@placedAt, @orderId))
            ORDER BY o.placed_at DESC, o.order_id DESC
            LIMIT @take
            """;

        var rows = (await connection.QueryAsync<OrderListItem>(new CommandDefinition(sql, new
        {
            customerName, shippingStatus, placedAt = after?.PlacedAt, orderId = after?.OrderId, take = pageSize + 1,
        }, cancellationToken: ct))).AsList();

        var items = rows.Take(pageSize).ToList();
        return new OrderListPage(items, rows.Count > pageSize ? new(items[^1].PlacedAt, items[^1].OrderId) : null);
    }
}
```

- **排序用 `(placed_at, order_id)` 兩個欄位**：同一秒可能成立好幾筆，只比時間會在換頁時漏掉
- **姓名用 `LIKE '%王%'` 不會走一般索引**：幾萬筆沒感覺，資料多了可以用 PostgreSQL 的 `pg_trgm` 索引
- **這張表可以自由加索引**：加再多也不會拖慢下單，這也是分開存的好處之一

## 資料會晚一點，畫面怎麼處理

從下單到列表看得到，中間隔著 Outbox 輪詢、Broker、投影，正常大約一兩秒到幾秒，多數人不會注意到，只有一種情況會被抱怨：**自己剛按下「取消訂單」，回到列表還是「已成立」**，對應的方法從便宜到貴：

1. **操作完不要跳回列表**：留在明細頁，明細直接問 Sales，看到的就是最新狀態
2. **用寫入端的回應更新畫面**：取消的 API 回傳新狀態，前端先把那一列改掉，不等列表重新查
3. **顯示處理中**：流程還在跑的訂單本來就需要這個狀態，例如[上一篇](/posts/ddd-saga-long-process/)的付款中
4. **標示更新時間**：給主管看的列表，在角落寫「資料更新於 10:32」，比偷偷慢幾秒讓人放心

如果有一個畫面真的一秒都不能晚，例如付款前最後一次確認金額，它就不該查讀取模型，去問擁有這份資料的 Context

晚多少要量得到，投影每處理一個事件，就把現在時間減掉 `OccurredAt` 記成一個指標，超過一分鐘告警，投影停掉時畫面不會報錯，只會安靜地停在昨天

## 重建：壞掉或要加欄位時怎麼辦

讀取模型是別人資料的複本，壞了就重做一份，這是它最大的優點，但前提是真的做得出來，遲早會用到：投影有 bug 寫錯一批資料、畫面要多一個「配送方式」欄位

很多文章說「把事件重播一次就好」，但第五篇的 Outbox 會定期清理，舊事件已經不在了，Kafka 也只留設定的天數，所以要改用**各 Context 目前的資料當作快照**，加上重建期間的即時事件，順序是：

1. **建一張新表**：`orders_v2`，結構照新的需求
2. **先讓即時事件開始寫新表**：舊表照常更新，兩邊同時在寫
3. **再倒入快照**：向每個 Context 的公開查詢分批拿目前狀態，寫進新表
4. **比對兩張表**，差異為零才往下走
5. **切換 View**，觀察幾天再刪掉舊表

第 2 步和第 3 步不能對調，先倒快照再接事件，中間發生的變更就永遠不見了，照這個順序則會遇到相反的問題：快照可能比已經收到的事件舊，所以倒入時把序號當成 0，**只要收過即時事件的狀態，就不讓快照蓋掉**：

```cs
// 快照的序號一律當成 0，已經收到的即時事件永遠比它新
public Task BackfillAsync(OrderSnapshot s, CancellationToken ct) =>
    ExecuteAsync($"""
        INSERT INTO {table} AS t (order_id, customer_id, placed_at, total, currency,
                                  sales_status, billing_status, shipping_status)
        VALUES (@OrderId, @CustomerId, @PlacedAt, @Total, @Currency,
                @SalesStatus, @BillingStatus, @ShippingStatus)
        ON CONFLICT (order_id) DO UPDATE SET
            customer_id = excluded.customer_id, placed_at = excluded.placed_at,
            total = excluded.total, currency = excluded.currency,
            sales_status    = CASE WHEN t.sales_seq    = 0 THEN excluded.sales_status    ELSE t.sales_status    END,
            billing_status  = CASE WHEN t.billing_seq  = 0 THEN excluded.billing_status  ELSE t.billing_status  END,
            shipping_status = CASE WHEN t.shipping_seq = 0 THEN excluded.shipping_status ELSE t.shipping_status END
        """, s, ct);
```

切換只有一句，因為查詢從一開始就走 View：

```sql
CREATE OR REPLACE VIEW order_list.orders AS SELECT * FROM order_list.orders_v2;
```

新表多了欄位時，要排在 `SELECT *` 的最後面，`CREATE OR REPLACE VIEW` 只允許在尾端加欄位，不能改順序或刪除，要刪就在同一個交易裡先 `DROP VIEW` 再建

上線前先在測試環境完整重建一次，記下花了多久，等到真的出事時才知道要等十分鐘還是十小時

## 常見陷阱

- **用讀取模型做判斷**：看列表顯示「未付款」就擋住出貨，它可能晚了幾秒，業務規則一律問擁有資料的 Context
- **直接改讀取模型的資料**：客服說某一筆顯示錯了，工程師順手 `UPDATE` 一下，下次重建又錯回來，要修的是來源或投影
- **投影裡寫業務規則**：「金額超過一萬算 VIP」這種規則寫在投影，跟寫在 Sales 的那份遲早不一樣，由 Sales 算好放進事件
- **一張表服務所有畫面**：客服列表、倉庫看板、主管報表塞在一起，最後長成另一個四十個欄位的 `orders`，一個用途一張，壞了也只壞一個
- **個資跟著複製**：讀取模型裡的姓名、電話也要遵守一樣的權限和刪除規則，畫面用不到的就不要放

## 自我檢查

- 這個畫面真的需要用好幾個 Context 的欄位篩選嗎？不需要就當場組合
- 同一個事件來兩次、或是先後顛倒，結果一樣嗎？有沒有測試？
- 現在落後幾秒，看得到數字嗎？
- 整張表刪掉，知道怎麼重建、要多久嗎？
- 有沒有任何業務規則在讀這張表？

## 系列總結

九篇走下來，順序其實就是做決定的順序：

1. **先切邊界**：[戰略設計](/posts/ddd-strategic-tactical/)決定力氣花在哪，[Bounded Context](/posts/ddd-bounded-context/) 決定誰管什麼
2. **再保護規則**：[Value Object](/posts/ddd-entity-value-object/) 擋住不合法的值，[Aggregate](/posts/ddd-aggregate-design/) 擋住不合法的變更，[Repository](/posts/ddd-repository-ef-core/) 讓資料庫不要反過來決定模型
3. **然後把它們接起來**：[Outbox](/posts/ddd-domain-event-outbox/) 讓事件不會漏，[流程狀態表](/posts/ddd-saga-long-process/)記住走到哪裡，讀取模型讓畫面看得到全貌
4. **手上是舊系統**：用[逐步切割](/posts/ddd-monolith-to-contexts/)的方法，一次一塊

不用九篇都做完才算 DDD，多數系統停在第一步和第二步就已經好很多，後面的每一樣都會多出要維護的東西，等到真的痛了再加
