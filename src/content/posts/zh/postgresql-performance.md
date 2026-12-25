---
title: PostgreSQL 效能調優與連線管理：EXPLAIN、索引、PgBouncer 與分區表
description: "查詢為什麼慢、連線為什麼爆、表為什麼大到難維護，這篇用量測、解讀、修正、驗證的循環，拆解 EXPLAIN (ANALYZE, BUFFERS) 的讀法、B-Tree 與 GIN 與 GiST 與 BRIN 的選擇、pg_stat_statements、PgBouncer 的 Transaction 模式陷阱，以及分區表的裁剪與歸檔"
pubDate: 2026-11-06
tags: [postgresql, database, performance, devops]
series: architect-handbook
draft: true
seriesOrder: 8
---

「資料庫好慢」是最模糊的抱怨，慢在 CPU、磁碟、鎖等待，還是連線池滿了在排隊，Henry 看過太多人沒量測就先去調參數，最後只是把問題換個地方出現，這篇走一條固定的路：**量測、解讀、修正、驗證**

文中範例以 PostgreSQL 17（Ubuntu 24.04 + PGDG 官方套件庫）為主，和 16、18 有差異的地方會另外標註

## What：調優的思考框架

先量測（`pg_stat_statements` 找出最耗時的 SQL），再解讀（`EXPLAIN (ANALYZE, BUFFERS)`），再修正（索引、改寫 SQL、更新統計、調整參數），最後用同一份 SQL 再跑一次 EXPLAIN 比對，然後回到第一步

| 優先順序 | 手段 | 說明 |
| --- | --- | --- |
| 1 | 改寫 SQL、補上正確索引 | 投資報酬率最高，常有數十到數百倍的改善 |
| 2 | 更新統計資訊 | 讓規劃器做出正確選擇（`ANALYZE`、`CREATE STATISTICS`） |
| 3 | 連線池 | 解決連線風暴與大量短連線的開銷 |
| 4 | 參數調整 | `work_mem`、`random_page_cost` 等，細節見 [記憶體調優](/posts/postgresql-memory-tuning/) |
| 5 | 架構調整 | 分區表、讀寫分離（見 [高可用與災難復原](/posts/postgresql-ha-dr/)）、快取 |

> 優化的對象是「總耗時」最高的 SQL，不是「單次最慢」的 SQL，一支每次 2ms、每天被呼叫一千萬次的查詢，比一支每次 10 秒、每天跑一次的報表更值得優化

## How：讀懂 EXPLAIN (ANALYZE, BUFFERS)

| 指令 | 是否真的執行 | 用途 |
| --- | --- | --- |
| `EXPLAIN SELECT ...` | 否 | 只看規劃器的預估計劃 |
| `EXPLAIN (ANALYZE) SELECT ...` | **是** | 預估加實際耗時與列數 |
| `EXPLAIN (ANALYZE, BUFFERS) SELECT ...` | **是** | 再加上讀了多少資料頁、命中快取或讀磁碟 |

> `EXPLAIN ANALYZE` 會真的執行 SQL，分析 `UPDATE`、`DELETE`、`INSERT` 時一定要包在交易裡再回滾：`BEGIN; EXPLAIN (ANALYZE, BUFFERS) DELETE FROM ...; ROLLBACK;`，另外 PostgreSQL 18 起 `EXPLAIN ANALYZE` 預設就附帶 BUFFERS，舊版要手動加

以下是 PostgreSQL 17 容器裡的一次輸出，查詢「已付款訂單與其客戶」，為了好讀先關掉並行查詢（`max_parallel_workers_per_gather = 0`）：

```txt
Hash Join  (cost=2839.00..46378.96 rows=505867 width=30) (actual time=35.841..644.967 rows=500331 loops=1)
  Hash Cond: (o.customer_id = c.id)
  Buffers: shared hit=12611 read=5190
  ->  Seq Scan on orders o  (cost=0.00..42212.00 rows=505867 width=30) (actual time=0.037..214.076 rows=500331 loops=1)
        Filter: (status = 'paid'::text)
        Rows Removed by Filter: 1499669
        Buffers: shared hit=12022 read=5190
  ->  Hash  (cost=1589.00..1589.00 rows=100000 width=16) (actual time=35.774..35.777 rows=100000 loops=1)
        Buckets: 131072  Batches: 1  Memory Usage: 6103kB
        Buffers: shared hit=589
        ->  Seq Scan on customers c  (cost=0.00..1589.00 rows=100000 width=16) (actual time=0.007..11.768 rows=100000 loops=1)
              Buffers: shared hit=589
Planning:
  Buffers: shared hit=6
Planning Time: 0.257 ms
Execution Time: 664.558 ms
```

**由最內層（縮排最深）往外讀**，資料從葉節點往上流到根節點，這個例子是：先掃 10 萬筆客戶並在記憶體建好雜湊表，建完才開始掃 200 萬筆訂單，過濾剩約 50 萬筆，逐列以 `customer_id` 探測雜湊表

| 欄位 | 意義 | 判讀重點 |
| --- | --- | --- |
| `cost=2839.00..46378.96` | 啟動成本到總成本（抽象單位） | 只拿來比較同一查詢的不同計劃，不等於毫秒 |
| `rows=505867`（第一組括號） | 規劃器**預估**列數 | 和實際值比較 |
| `width=30` | 預估每列平均位元組數 | `SELECT *` 會讓它變大 |
| `actual time=35.841..644.967` | 第一列到最後一列的產出時間（ms） | 找時間跳最多的節點 |
| `rows=500331`（actual） | **實際**回傳列數 | 與預估差 10 倍以上就懷疑統計資訊 |
| `loops=1` | 這個節點執行幾次 | actual time 與 rows 是每次的平均，要乘上 loops |
| `Rows Removed by Filter` | 讀了但被條件丟掉的列 | 數字很大代表缺少適合的索引 |
| `Buffers: shared hit` | 從 shared_buffers 命中的資料頁數（8KB 一頁） | 先看 hit + read 的總頁數有沒有變少，總數相同時 hit 佔比越高越好 |
| `Buffers: shared read` | 從 OS 快取或磁碟讀進來的頁數 | 偏高代表 I/O 重 |
| `temp read / written` | 溢出到暫存檔的頁數 | 排序或 Hash 超過 `work_mem` |
| `Batches: 1` | Hash 分批數 | 大於 1 代表放不進記憶體 |

**成本單位從哪來**

規劃器用一組相對成本估算每種操作的代價：

| 參數 | 預設值 | 意義 |
| --- | --- | --- |
| `seq_page_cost` | 1.0 | 循序讀一個資料頁 |
| `random_page_cost` | 4.0 | 隨機讀一個資料頁 |
| `cpu_tuple_cost` | 0.01 | 處理一列 |
| `cpu_index_tuple_cost` | 0.005 | 處理一筆索引項目 |
| `cpu_operator_cost` | 0.0025 | 執行一次運算子或函式 |

> `random_page_cost = 4.0` 是為機械硬碟設計的，SSD、NVMe 或雲端區塊儲存上隨機讀幾乎和循序讀一樣快，常見做法是調降到 `1.1` 左右讓規劃器更願意用索引，調整前後請用 EXPLAIN 實際比對

**預估失準的三個常見根因**

```sql
-- 1. 統計資訊過期：大量匯入或刪除後 autovacuum 還沒來得及 ANALYZE
ANALYZE orders;

-- 2. 欄位之間有相關性：規劃器預設假設欄位彼此獨立
--    例如 city = 'Taipei' AND zip_code = '100' 高度相關，預估會嚴重偏低
CREATE STATISTICS st_addr (dependencies, ndistinct) ON city, zip_code FROM addresses;
ANALYZE addresses;

-- 3. 資料分佈不均：提高單一欄位的統計取樣精度（預設 100）
ALTER TABLE orders ALTER COLUMN status SET STATISTICS 1000;
ANALYZE orders;

-- 查看規劃器目前掌握的欄位分佈
SELECT attname, n_distinct, most_common_vals, most_common_freqs
FROM pg_stats
WHERE tablename = 'orders' AND attname = 'status';
```

## How：Scan 與 Join，規劃器怎麼選

| Scan 類型 | 運作方式 | 規劃器何時選它 |
| --- | --- | --- |
| **Seq Scan** | 從頭到尾讀整張表 | 要取回的比例高、表很小、或沒有可用索引 |
| **Index Scan** | 走索引找位置，再回表讀整列 | 取回極少量資料，或需要依索引順序輸出（`ORDER BY ... LIMIT`） |
| **Index Only Scan** | 所需欄位全在索引裡，不回表 | 索引涵蓋所有欄位，且 Visibility Map 顯示資料頁全部可見 |
| **Bitmap Heap Scan** | 先掃索引建位置點陣圖，再依實體順序批次回表 | 取回中等比例的資料，或要合併多個索引條件 |

比例門檻沒有固定數字，取決於成本參數、資料實體排列的相關性（`pg_stats.correlation`）與表大小，**有索引卻不走索引不一定是錯的**，要讀 30% 的資料時，循序掃描往往真的比較快

- **`Heap Fetches` 很高**：Index Only Scan 底下看到這個，代表 Visibility Map 不夠新，要 `VACUUM` 才能真正免回表
- **`Heap Blocks` 出現 `lossy=N`**：代表 `work_mem` 不足、Bitmap Heap Scan 的點陣圖退化成頁層級，那些頁要重新檢查每一列，`Recheck Cond` 則是固定會印的一行，不是警訊

| Join 類型 | 運作方式 | 適合情境 | 注意事項 |
| --- | --- | --- | --- |
| **Nested Loop** | 外層每一列都去內層找一次 | 外層很小、內層有索引 | 外層預估太少、實際很多時會變災難（loops 爆量） |
| **Hash Join** | 小表建雜湊表，大表逐列探測 | 等值 Join、兩邊都不小、無適用索引 | 受 `work_mem`（與 `hash_mem_multiplier`）限制，`Batches > 1` 代表溢出 |
| **Merge Join** | 兩邊依 Join 鍵排序後合併 | 兩邊都已排序（例如都有索引），或資料量都很大 | 若要額外排序，成本可能比 Hash Join 高 |

決策大致是：非等值條件只能 Nested Loop，等值條件且外層很小、內層有索引也選 Nested Loop，兩邊都已排序選 Merge Join，其餘選 Hash Join

> 最經典的效能事故：Nested Loop 加預估失準，規劃器以為外層只有 1 列選了 Nested Loop，實際卻有 10 萬列，內層被執行 10 萬次（`loops=100000`），解法是修正統計資訊，不是關掉演算法，`SET enable_nestloop = off` 只適合在 Session 中臨時驗證假設，絕對不要寫進全域設定

## How：索引策略

| 索引類型 | 擅長的運算 | 典型場景 |
| --- | --- | --- |
| **B-Tree**（預設） | `=`、`<`、`>`、`BETWEEN`、`IN`、`ORDER BY`、前綴 `LIKE 'abc%'` | 主鍵、外鍵、日期範圍、排序分頁 |
| **Hash** | 只有 `=` | 極少數只做等值比對的長字串，一般仍建議 B-Tree |
| **GIN** | 包含類運算：JSONB、陣列、全文檢索 | `attrs @> '{"vip": true}'`、`tags && ARRAY['sale']`、`tsvector @@ tsquery` |
| **GiST** | 重疊、相鄰、距離、範圍 | `tstzrange` 時段、PostGIS 地理資料、排他約束 |
| **SP-GiST** | 非平衡的空間分割 | IP 位址、電話號碼前綴、點資料 |
| **BRIN** | 記錄每個區塊範圍的最小與最大值 | 依時間持續追加、實體順序與欄位高度相關的超大表 |

**B-Tree 的複合索引：等值在前，範圍與排序在後**

索引 `(customer_id, created_at)` 可以同時服務 `WHERE customer_id = ? ORDER BY created_at DESC LIMIT 10`，反過來的 `(created_at, customer_id)` 就幾乎幫不上忙

```sql
-- 一個索引同時完成篩選、排序與取前 N 筆，不需要額外 Sort 節點
CREATE INDEX idx_orders_customer_created ON orders (customer_id, created_at DESC);

SELECT id, amount, created_at
FROM orders
WHERE customer_id = 4242
ORDER BY created_at DESC
LIMIT 10;
```

傳統上複合索引只有條件包含最左欄位才有效，PostgreSQL 18 起 B-Tree 支援 **Skip Scan**，前導欄位沒條件但不同值很少時也能利用後面的欄位，不過還是建議依查詢模式設計欄位順序，別依賴這個最佳化

**部分索引、表達式索引與覆蓋索引**

```sql
-- 部分索引：只索引真正會被查的資料，體積小、寫入成本低
CREATE INDEX idx_orders_pending ON orders (created_at) WHERE status = 'pending';
-- 查詢條件必須包含相同的 WHERE 才會用到
SELECT * FROM orders WHERE status = 'pending' AND created_at < now() - interval '1 day';

-- 表達式索引：查詢條件對欄位套用函式時
CREATE INDEX idx_users_email_lower ON users (lower(email));
SELECT * FROM users WHERE lower(email) = 'alice@example.com';

-- 覆蓋索引（11+）：INCLUDE 欄位不參與排序與搜尋，只為了達成 Index Only Scan
CREATE INDEX idx_orders_customer_cover ON orders (customer_id) INCLUDE (amount, status);
```

在非 `C` 的 Collation（例如 `en_US.UTF-8`）下，一般 B-Tree 無法加速 `LIKE 'abc%'`，要指定運算子類別，前後都模糊的 `LIKE '%關鍵字%'` 則完全無能為力，要改用 `pg_trgm` 加 GIN，或交給專用搜尋引擎：

```sql
CREATE INDEX idx_products_sku_prefix ON products (sku text_pattern_ops);
SELECT * FROM products WHERE sku LIKE 'TW-2026-%';
```

**GIN：JSONB 與全文檢索**

```sql
CREATE INDEX idx_orders_attrs ON orders USING gin (attrs);                 -- jsonb_ops（預設）
CREATE INDEX idx_orders_attrs_path ON orders USING gin (attrs jsonb_path_ops);

SELECT * FROM orders WHERE attrs @> '{"channel": "app", "vip": true}';
```

| 運算子類別 | 支援的運算子 | 特性 |
| --- | --- | --- |
| `jsonb_ops`（預設） | `@>`、`?`（鍵是否存在）及其他鍵存在運算子、`@?`、`@@` | 功能完整，索引較大 |
| `jsonb_path_ops` | `@>`、`@?`、`@@` | 不支援鍵是否存在，但索引更小、`@>` 更快 |

> 如果查詢永遠只針對 JSONB 裡的某一個鍵，例如 `attrs->>'channel' = 'app'`，GIN 反而不是最佳解，直接建表達式 B-Tree 索引 `CREATE INDEX ON orders ((attrs->>'channel'));` 更小也更快

```sql
-- 以 Generated Column 維護 tsvector（12+），寫入時自動更新
ALTER TABLE articles
  ADD COLUMN search_vec tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, ''))) STORED;

CREATE INDEX idx_articles_search ON articles USING gin (search_vec);

SELECT id, title
FROM articles
WHERE search_vec @@ websearch_to_tsquery('english', 'kafka consumer lag');
```

內建的全文檢索解析器**不會對中文斷詞**，中文搜尋要用額外的斷詞擴充（例如 zhparser）、n-gram 方案（例如 pg_bigm），或直接交給 Elasticsearch、OpenSearch

**GiST：範圍、幾何與排他約束**

```sql
-- 會議室預約：同一間會議室的時段不得重疊
CREATE EXTENSION IF NOT EXISTS btree_gist;   -- 讓 GiST 也能處理 room_id 的等值比較

CREATE TABLE room_bookings (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id  int NOT NULL,
  during   tstzrange NOT NULL,
  EXCLUDE USING gist (room_id WITH =, during WITH &&)
);

-- 查詢某時段內的所有預約（&& 代表重疊）
SELECT * FROM room_bookings
WHERE during && tstzrange('2026-11-06 09:00+08', '2026-11-06 12:00+08');
```

排他約束讓資料庫直接保證「不重疊」，比在應用層先查再寫可靠得多，也沒有競態條件，這是 .NET 端很容易漏掉的一招，Henry 以前都在 C# 裡先 `AnyAsync` 再 `Add`，併發一來就破功

**BRIN：超大時間序列表的輕量索引**

```sql
CREATE INDEX idx_logs_created_brin ON access_logs USING brin (created_at);
```

- BRIN 只記錄每段資料頁範圍（預設 128 頁）的最小與最大值，體積通常只有 B-Tree 的千分之一等級
- 前提是**資料的實體順序與欄位值高度相關**，例如只追加不更新的日誌表，可從 `pg_stats.correlation` 接近 1 或 -1 判斷
- 資料被大量更新或亂序寫入時，BRIN 會失去篩選能力

**索引不是免費的**

| 成本 | 說明 |
| --- | --- |
| 寫入放大 | 每次 `INSERT` 都要更新所有索引，`UPDATE` 若改到被索引的欄位就無法使用 HOT 更新（16 起只被 BRIN 索引的欄位除外） |
| 空間與快取 | 索引佔磁碟，也和資料搶 shared_buffers |
| 維護 | 索引同樣會膨脹，需要 `REINDEX` |

```sql
-- 線上建立索引，不鎖住寫入（不能放在交易區塊中）
CREATE INDEX CONCURRENTLY idx_orders_status ON orders (status);

-- 建立失敗會留下 INVALID 索引，必須刪掉重建
SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;

-- 線上重建膨脹的索引（12+）
REINDEX INDEX CONCURRENTLY idx_orders_status;

-- 找出從來沒被使用過的索引（排除主鍵與唯一約束）
SELECT s.relname AS table_name,
       s.indexrelname AS index_name,
       s.idx_scan,
       pg_size_pretty(pg_relation_size(s.indexrelid)) AS index_size
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE s.idx_scan = 0 AND NOT i.indisunique
ORDER BY pg_relation_size(s.indexrelid) DESC;
```

> `idx_scan = 0` 的統計從上次重設或建立索引起算，而且**只反映這台主機**，有唯讀副本時，某些索引可能只在副本被報表查詢使用，刪除前請確認所有節點的統計

## How：慢查詢排查

`pg_stat_statements` 會把參數不同、結構相同的 SQL 正規化成同一筆紀錄（例如 `WHERE id = $1`），累計呼叫次數、總耗時與 I/O，啟用要重啟：

```bash
# Ubuntu：寫在 conf.d，避免直接改主設定檔
echo "shared_preload_libraries = 'pg_stat_statements'" | sudo tee /etc/postgresql/17/main/conf.d/pg_stat_statements.conf
sudo systemctl restart postgresql
sudo -u postgres psql -d labdb -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"
```

> `shared_preload_libraries` 只能有一個值，後面的設定會覆蓋前面的，已經載入其他模組（例如 `auto_explain`、`pg_cron`）時，要寫成逗號分隔的完整清單：`shared_preload_libraries = 'pg_stat_statements,auto_explain'`

```sql
-- Top 10：依總耗時排序
SELECT left(query, 80)                         AS query,
       calls,
       round(total_exec_time::numeric, 1)      AS total_ms,
       round(mean_exec_time::numeric, 2)       AS mean_ms,
       rows,
       round(100.0 * shared_blks_hit / nullif(shared_blks_hit + shared_blks_read, 0), 1) AS cache_hit_pct
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 10;
```

| 觀察角度 | 排序欄位 | 能找到什麼 |
| --- | --- | --- |
| 總耗時 | `total_exec_time` | 對整體負載影響最大的 SQL，優先處理 |
| 單次耗時 | `mean_exec_time` | 使用者體感最慢的 SQL |
| 呼叫次數 | `calls` | N+1 查詢、缺少快取的熱點 |
| I/O | `shared_blks_read` | 讀磁碟最多、最可能需要索引的 SQL |
| 暫存檔 | `temp_blks_written` | 排序或 Hash 溢出，`work_mem` 不足 |

欄位名稱在 PostgreSQL 13 有變動：舊版的 `total_time`、`mean_time` 改為 `total_exec_time`、`mean_exec_time`，並新增 `total_plan_time`，調整完可以用 `SELECT pg_stat_statements_reset();` 重設統計再觀察

`pg_stat_statements` 告訴你哪支 SQL 慢，`auto_explain` 則把當下的執行計劃直接寫進日誌，特別適合抓「偶爾才慢」的查詢：

```bash
# 以 session_preload_libraries 載入，只對新連線生效，不需重啟
sudo tee /etc/postgresql/17/main/conf.d/auto_explain.conf > /dev/null <<'EOF'
session_preload_libraries = 'auto_explain'
auto_explain.log_min_duration = '500ms'
auto_explain.log_analyze = on
auto_explain.log_buffers = on
auto_explain.log_timing = off
EOF
sudo systemctl reload postgresql

sudo tail -f /var/log/postgresql/postgresql-17-main.log
```

> `auto_explain.log_analyze = on` 會對**每一個**查詢收集實際執行資訊，不只慢查詢，會有額外負擔，`log_timing = off` 能大幅降低成本，生產環境先用較高的 `log_min_duration` 並觀察 CPU

.NET 端如果已經接了 OpenTelemetry，Npgsql 的追蹤能把「哪個 API 呼叫了哪支 SQL」對起來，和 `pg_stat_statements` 互補，見 [可觀測性三要素](/posts/observability-otel/)

## How：連線管理與 PgBouncer

PostgreSQL 是 **Process-per-Connection**：每條連線都由 postmaster `fork()` 出一個獨立的 backend 行程，每個行程有自己的記憶體（包含 `work_mem` 等執行期配置），連線越多，記憶體與 Context Switch 成本越高，建立連線本身又要 fork、SCRAM 認證，可能還有 TLS 握手，短連線應用會把大量時間花在連線而不是查詢，連線數遠超過 CPU 核心數時，吞吐量不升反降

PgBouncer 擋在中間：應用層數百到數千條客戶端連線進來，後面實際只維持 `default_pool_size` 條伺服器連線

| 模式 | 伺服器連線何時歸還連線池 | 重用率 | 相容性 |
| --- | --- | --- | --- |
| **session** | 客戶端斷線時 | 低（只省建立連線的成本） | 完全相容 |
| **transaction** | 每個交易結束時 | 高，生產環境最常用 | Session 層級的狀態會失效 |
| **statement** | 每個 SQL 結束時 | 最高 | 不允許多語句交易，僅適合極特殊場景 |

Transaction 模式下，同一個客戶端的兩個交易**可能落在不同的後端連線**，任何「跨交易的 Session 狀態」都不可靠：

| 功能 | Transaction 模式下的行為 | 替代方案 |
| --- | --- | --- |
| `SET search_path` / `SET timezone`（Session 層級） | 殘留給下一個使用該連線的客戶端，或在下個交易消失 | 交易內用 `SET LOCAL`，或 `ALTER ROLE ... SET` 設成角色預設值 |
| `LISTEN` / `NOTIFY` 的接收端 | 無法可靠接收 | LISTEN 端改直連 PostgreSQL 或另開 Session 模式的連線池 |
| Session 層級 Advisory Lock | 鎖綁在不確定的後端連線上 | 改用 `pg_advisory_xact_lock` |
| `WITH HOLD` 游標 | 不支援 | 交易內用一般游標 |
| 暫存表 | 跨交易時可能找不到 | 同一個交易內建立、使用並刪除 |
| SQL 層級 `PREPARE` / `EXECUTE` | 不支援 | 用驅動程式的協定層級 Prepared Statement |

> PgBouncer 1.21 起 Transaction 模式支援「協定層級」的 Prepared Statement（多數驅動使用的方式），需要把 `max_prepared_statements` 設成大於 0（1.21 到 1.23 預設 0，1.24 起預設 200），SQL 指令層級的 `PREPARE` 仍不支援

.NET 的坑在這裡：Npgsql 預設就有自己的連線池，前面再接 PgBouncer 的 Transaction 模式時，必須加上 `No Reset On Close=true`，關掉 Npgsql 重用連線時送出的 `DISCARD ALL`，應用端的池子也可以設小一點，避免兩層都在排隊卻找不到瓶頸，自動 Prepare 則預設關閉（`Max Auto Prepare` 為 0），要啟用得先確認 PgBouncer 的 `max_prepared_statements` 大於 0

```cs
// 應用端連線池設小，真正的上限交給 PgBouncer
var cs = "Host=pgbouncer;Port=6432;Database=appdb;Username=app;Password=...;"
       + "Maximum Pool Size=20;Minimum Pool Size=0;No Reset On Close=true";
```

`pgbouncer.ini` 的生產級範例：

```ini
[databases]
; 客戶端連到 PgBouncer 的 appdb，實際轉給本機 PostgreSQL 的 appdb
appdb = host=127.0.0.1 port=5432 dbname=appdb

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt

pool_mode = transaction
; 註解要自成一行，PgBouncer 不支援行尾註解，會把它當成設定值而啟動失敗
; 最多接受多少條客戶端連線
max_client_conn = 1000
; 每個「資料庫加使用者」組合的伺服器連線數
default_pool_size = 20
; 尖峰時可額外借用的連線
reserve_pool_size = 5
; 客戶端等待超過 3 秒才啟用 reserve pool
reserve_pool_timeout = 3
; 協定層級 Prepared Statement（1.21+）
max_prepared_statements = 200

server_idle_timeout = 600
; 客戶端排隊等連線的上限，避免無止盡堆積
query_wait_timeout = 30

admin_users = pgbouncer_admin
stats_users = monitoring
```

```bash
sudo systemctl restart pgbouncer
psql -h 127.0.0.1 -p 6432 -U monitoring pgbouncer -c 'SHOW POOLS;'
psql -h 127.0.0.1 -p 6432 -U monitoring pgbouncer -c 'SHOW STATS;'
```

`SHOW POOLS` 的判讀：`cl_waiting`（排隊的客戶端）持續大於 0，代表連線池不夠用或有慢查詢佔住連線，`sv_active` 長期等於 `default_pool_size` 則代表伺服器連線已滿載

**Pool Size 怎麼抓**

- 起點可以用常見經驗公式：**伺服器連線數約等於 CPU 核心數 × 2 加有效磁碟數**，再依實測調整，關鍵是同時在執行的查詢數，不是應用開了多少連線
- 所有 PgBouncer 實例的連線總和（加上維運與複寫用連線），必須小於 PostgreSQL 的 `max_connections`
- PgBouncer 是**單執行緒**，單一實例只用到一顆 CPU 核心，高流量時可用 `so_reuseport` 在同一台主機啟動多個實例，或在每個應用節點旁部署 Sidecar

## How：分區表

表長到數億列、數百 GB 時，問題往往不是單一查詢慢，而是**維護變困難**：VACUUM 跑不完、索引重建要好幾小時、刪一年前的資料要 `DELETE` 好幾天還產生大量 WAL，分區表讓你可以整個分區直接丟掉

| 分區方式 | 依據 | 典型場景 |
| --- | --- | --- |
| **RANGE** | 範圍（通常是時間） | 訂單、日誌、事件、IoT 時間序列 |
| **LIST** | 明確的值清單 | 依地區、租戶等級、狀態分區 |
| **HASH** | 雜湊取餘數 | 沒有自然分區鍵，只想把資料均勻打散 |

```sql
-- RANGE：依月份分區
CREATE TABLE events (
  id          bigint NOT NULL,
  created_at  timestamptz NOT NULL,
  event_type  text NOT NULL,
  payload     jsonb,
  PRIMARY KEY (id, created_at)          -- 主鍵與唯一約束必須包含分區鍵
) PARTITION BY RANGE (created_at);

CREATE TABLE events_2026_10 PARTITION OF events
  FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');   -- 下界包含、上界不包含
CREATE TABLE events_2026_11 PARTITION OF events
  FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');
CREATE TABLE events_default PARTITION OF events DEFAULT;

-- 在父表建索引，會自動建到每個分區（11+）
CREATE INDEX idx_events_type_created ON events (event_type, created_at);

-- LIST：依地區
CREATE TABLE customers_by_region (
  id bigint NOT NULL, region text NOT NULL, name text
) PARTITION BY LIST (region);
CREATE TABLE customers_tw PARTITION OF customers_by_region FOR VALUES IN ('TW');
CREATE TABLE customers_jp PARTITION OF customers_by_region FOR VALUES IN ('JP');

-- HASH：均勻打散成 4 份
CREATE TABLE sessions (id uuid NOT NULL, data jsonb) PARTITION BY HASH (id);
CREATE TABLE sessions_p0 PARTITION OF sessions FOR VALUES WITH (MODULUS 4, REMAINDER 0);
CREATE TABLE sessions_p1 PARTITION OF sessions FOR VALUES WITH (MODULUS 4, REMAINDER 1);
CREATE TABLE sessions_p2 PARTITION OF sessions FOR VALUES WITH (MODULUS 4, REMAINDER 2);
CREATE TABLE sessions_p3 PARTITION OF sessions FOR VALUES WITH (MODULUS 4, REMAINDER 3);
```

**分區裁剪（Partition Pruning）**

- **規劃期裁剪**：規劃時就知道條件的值（常數，或 custom plan 帶入的參數值），被略過的分區根本不會出現在 EXPLAIN 裡
- **執行期裁剪**：規劃時還不知道值（子查詢，或 Prepared Statement 換成 generic plan 後的 `$1`），執行時才排除分區，EXPLAIN 會顯示 `Subplans Removed: N` 或 `(never executed)`
- **前提是查詢條件必須包含分區鍵**，沒帶 `created_at` 的查詢會掃描全部分區，反而比單一大表更慢

EF Core 的 `Where(e => e.CreatedAt >= from && e.CreatedAt < to)` 帶的是參數，一般仍會用實際值在規劃期裁剪，只有 Prepared Statement 換成 generic plan 後才走執行期裁剪，兩種都有效，記得別在分區鍵上套函式

**歸檔與生命週期**

```sql
-- 把舊分區從父表分離，變成一張獨立的普通表（可備份、搬到便宜儲存後再刪除）
ALTER TABLE events DETACH PARTITION events_2026_10;

-- 14+ 可改用不阻塞查詢的寫法，但不能在交易區塊中執行，父表也不能有 DEFAULT 分區
-- 上面的 events 有 events_default，直接執行會報錯，沒有 DEFAULT 分區的表才能用：
-- ALTER TABLE events DETACH PARTITION events_2026_10 CONCURRENTLY;

-- 直接刪除：瞬間完成，不產生大量 WAL，也沒有需要 VACUUM 的死元組
DROP TABLE events_2026_10;
```

分區表的四個常見陷阱：

- **主鍵與唯一約束必須包含分區鍵**：無法對「只有 id」做全域唯一
- **`DETACH ... CONCURRENTLY` 不能用在有 DEFAULT 分區的父表**
- **DEFAULT 分區要保持接近空**：新增分區時，若 DEFAULT 裡已有落在新範圍的資料，建立會失敗，而且要掃描 DEFAULT 分區檢查，要設告警監控
- **分區數量過多（上千個）**：會拉長規劃時間與鎖的負擔，粒度依資料量與保留期限設計（日、週或月）

手動建未來的分區很容易忘，資料寫入時沒有對應分區就會掉進 DEFAULT（沒有 DEFAULT 則直接寫入失敗），`pg_partman` 擴充可以預先建立未來 N 個分區、依保留策略自動 DETACH 或 DROP 舊分區，並搭配排程定期維護，分區與備份的關係（DETACH 後的歸檔與 PITR）見 [高可用與災難復原](/posts/postgresql-ha-dr/)

## Lab：索引、慢查詢、連線池與分區裁剪

在 Ubuntu 24.04 VM 上用 PGDG 套件庫的 PostgreSQL 17，完成四件事：產生 200 萬筆測試資料並比較索引前後的計劃、用 `pg_stat_statements` 找最耗時的 SQL、架 PgBouncer 用 pgbench 比較短連線 TPS、建立時間分區表驗證裁剪

**Step 1：安裝與建立測試資料庫**

```bash
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh    # 加入 PGDG 套件庫
sudo apt install -y postgresql-17 pgbouncer

sudo -u postgres psql -c "CREATE ROLE app LOGIN PASSWORD 'app_pass';"
sudo -u postgres createdb -O app labdb

export PGPASSWORD=app_pass
psql -h 127.0.0.1 -U app -d labdb -c 'SELECT version();'
```

**Step 2：產生測試資料**

```sql
CREATE TABLE customers (
  id   bigint PRIMARY KEY,
  city text NOT NULL
);
INSERT INTO customers
SELECT g, (ARRAY['Taipei','Taichung','Kaohsiung','Tainan'])[1 + g % 4]
FROM generate_series(1, 100000) AS g;

CREATE TABLE orders (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id bigint NOT NULL,
  status      text NOT NULL,
  amount      numeric(10,2) NOT NULL,
  created_at  timestamptz NOT NULL,
  attrs       jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO orders (customer_id, status, amount, created_at, attrs)
SELECT 1 + (random() * 99999)::bigint,
       (ARRAY['paid','pending','shipped','cancelled'])[1 + (random() * 3)::int],
       round((random() * 5000)::numeric, 2),
       now() - random() * interval '365 days',
       jsonb_build_object('channel', (ARRAY['web','app','pos'])[1 + (random() * 2)::int],
                          'vip', random() < 0.001)
FROM generate_series(1, 2000000);

ANALYZE customers;
ANALYZE orders;
```

**Step 3：比較索引前後的執行計劃**

```sql
-- 3-1 沒有索引：預期 Parallel Seq Scan，以及很大的 Rows Removed by Filter
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, amount, created_at FROM orders
WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 10;

-- 3-2 建立複合索引（等值欄位在前、排序欄位在後）
CREATE INDEX CONCURRENTLY idx_orders_customer_created
  ON orders (customer_id, created_at DESC) INCLUDE (amount);
VACUUM (ANALYZE) orders;   -- 更新 Visibility Map，讓 Index Only Scan 生效

-- 3-3 再跑一次：預期改走新索引，且不再需要 Sort 節點
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, amount, created_at FROM orders
WHERE customer_id = 4242
ORDER BY created_at DESC LIMIT 10;
```

3-3 的 `id` 也是回傳欄位，但不在索引裡，所以實際可能顯示 Index Scan，把 SELECT 改成只取 `amount, created_at` 再跑一次，就能看到 Index Only Scan 與 `Heap Fetches` 的差異，這正是「覆蓋索引必須涵蓋所有回傳欄位」的最佳示範

```sql
-- 3-4 JSONB 包含查詢：建立 GIN 前後比較
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM orders WHERE attrs @> '{"channel": "app", "vip": true}';

CREATE INDEX CONCURRENTLY idx_orders_attrs ON orders USING gin (attrs jsonb_path_ops);

-- 預期：Bitmap Index Scan on idx_orders_attrs，再接 Bitmap Heap Scan
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM orders WHERE attrs @> '{"channel": "app", "vip": true}';
```

| 查詢 | 索引前 | 索引後（示意，依硬體而定） |
| --- | --- | --- |
| 單一客戶最新 10 筆 | Parallel Seq Scan，數十到上百 ms | Index Scan 或 Index Only Scan，1 ms 以下 |
| JSONB 包含查詢 | Parallel Seq Scan 全表 | Bitmap Heap Scan，時間顯著下降 |

JSONB 查詢變快的前提是符合的列夠少，這裡只有約萬分之 5，符合的列若多到散在大多數資料頁，走 GIN 可能比 Parallel Seq Scan 還慢

**Step 4：啟用 pg_stat_statements**

```bash
echo "shared_preload_libraries = 'pg_stat_statements'" \
  | sudo tee /etc/postgresql/17/main/conf.d/pg_stat_statements.conf
sudo systemctl restart postgresql
sudo -u postgres psql -d labdb -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"
sudo -u postgres psql -d labdb -c "GRANT pg_read_all_stats TO app;"
```

```sql
-- 刻意製造負載
SELECT count(*) FROM orders WHERE status = 'pending' AND amount > 4000;
SELECT count(*) FROM orders WHERE status = 'pending' AND amount > 4500;
SELECT avg(amount) FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.city = 'Tainan';

-- 依總耗時排序
SELECT left(query, 70) AS query, calls,
       round(total_exec_time::numeric, 1) AS total_ms,
       round(mean_exec_time::numeric, 2)  AS mean_ms
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = 'labdb')
ORDER BY total_exec_time DESC
LIMIT 5;
```

預期兩支 `status = 'pending' AND amount > ...` 的查詢會被正規化成同一筆 `status = $1 AND amount > $2`，`calls = 2`

**Step 5：架設 PgBouncer 並用 pgbench 比較**

```bash
sudo cp /etc/pgbouncer/pgbouncer.ini /etc/pgbouncer/pgbouncer.ini.orig

sudo tee /etc/pgbouncer/pgbouncer.ini > /dev/null <<'EOF'
[databases]
labdb = host=127.0.0.1 port=5432 dbname=labdb

[pgbouncer]
listen_addr = 127.0.0.1
listen_port = 6432
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
pool_mode = transaction
max_client_conn = 500
default_pool_size = 20
stats_users = app
logfile = /var/log/postgresql/pgbouncer.log
pidfile = /var/run/postgresql/pgbouncer.pid
EOF

# Lab 用明文密碼，生產環境改存 SCRAM 雜湊或使用 auth_query
echo '"app" "app_pass"' | sudo tee /etc/pgbouncer/userlist.txt > /dev/null
sudo chown postgres:postgres /etc/pgbouncer/userlist.txt
sudo chmod 640 /etc/pgbouncer/userlist.txt

sudo systemctl restart pgbouncer
sudo ss -tlnp | grep 6432
```

`-C` 代表每個交易都重新建立連線，模擬沒有連線池的短連線應用：

```bash
export PGPASSWORD=app_pass
PGBENCH=/usr/lib/postgresql/17/bin/pgbench

$PGBENCH -i -s 20 -h 127.0.0.1 -p 5432 -U app labdb

# A. 直連 PostgreSQL，每個交易都新建連線
$PGBENCH -h 127.0.0.1 -p 5432 -U app -c 50 -j 4 -T 30 -S -C labdb

# B. 經過 PgBouncer，每個交易都新建「客戶端」連線
$PGBENCH -h 127.0.0.1 -p 6432 -U app -c 50 -j 4 -T 30 -S -C labdb

psql -h 127.0.0.1 -p 6432 -U app pgbouncer -c 'SHOW POOLS;'
```

預期 B 的 TPS 通常明顯高於 A，`average connection time` 也大幅下降，因為 PgBouncer 與客戶端之間的連線很便宜，背後只維持少量長駐的伺服器連線，`SHOW POOLS` 的 `sv_active` 加 `sv_idle` 不會超過 `default_pool_size`

再額外試一次不加 `-C` 的長連線測試：A 與 B 的差距會縮小甚至反轉，因為多經過一層代理本身也有成本，這說明了**連線池解決的是連線建立成本與連線數量的問題，不是讓每個查詢變快**

**Step 6：分區表與分區裁剪**

```sql
CREATE TABLE events (
  id          bigint NOT NULL,
  created_at  timestamptz NOT NULL,
  event_type  text NOT NULL,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE events_2026_08 PARTITION OF events FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
CREATE TABLE events_2026_09 PARTITION OF events FOR VALUES FROM ('2026-09-01') TO ('2026-10-01');
CREATE TABLE events_2026_10 PARTITION OF events FOR VALUES FROM ('2026-10-01') TO ('2026-11-01');
CREATE TABLE events_2026_11 PARTITION OF events FOR VALUES FROM ('2026-11-01') TO ('2026-12-01');

-- 122 * 24 小時涵蓋 8 月 1 日到 11 月 30 日，資料均勻落在四個分區
INSERT INTO events (id, created_at, event_type)
SELECT g,
       timestamptz '2026-08-01' + (g % (122 * 24)) * interval '1 hour',
       (ARRAY['login','view','purchase'])[1 + g % 3]
FROM generate_series(1, 1000000) AS g;
ANALYZE events;

-- 預期：計劃中只出現 events_2026_10，其他分區被裁剪
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM events
WHERE created_at >= '2026-10-01' AND created_at < '2026-11-01';

-- 對照組：沒有帶分區鍵，掃描全部 4 個分區
EXPLAIN SELECT count(*) FROM events WHERE event_type = 'purchase';

-- 歸檔最舊的分區（本例沒有 DEFAULT 分區，可以用 CONCURRENTLY）
ALTER TABLE events DETACH PARTITION events_2026_08 CONCURRENTLY;
SELECT count(*) FROM events_2026_08;   -- 資料仍在，已是獨立表
```

**清理**

```bash
sudo cp /etc/pgbouncer/pgbouncer.ini.orig /etc/pgbouncer/pgbouncer.ini
sudo rm -f /etc/pgbouncer/userlist.txt
sudo systemctl restart pgbouncer

sudo -u postgres dropdb labdb
sudo -u postgres psql -c "DROP ROLE app;"
sudo rm -f /etc/postgresql/17/main/conf.d/pg_stat_statements.conf
sudo systemctl restart postgresql
```

## 自我檢查

**知識**

- 一個 Nested Loop 節點的內層顯示 `actual time=0.050..0.052 rows=3 loops=80000`，實際花了多少時間、回傳多少列？規劃器當初為什麼選 Nested Loop？
- 查詢 `WHERE status = 'paid'`（佔全表 60%）時，即使 `status` 有 B-Tree 索引，規劃器仍選 Seq Scan，這是錯誤嗎？
- PgBouncer 在 Transaction 模式下，應用執行 `SET search_path = tenant_a;` 之後，下一個交易可能發生什麼事？該怎麼改寫？

**技能**

- 從 `pg_stat_statements` 找出總耗時前 3 名的 SQL，為每一支寫出索引前後的 EXPLAIN 比較，並說明是否會增加寫入成本
- 把一張既有的單一大表（例如 `access_logs`）遷移成按月分區的分區表，寫出不停機或最小停機的遷移步驟與回滾計畫

**情境**

- 上線新版本後資料庫 CPU 飆到 95%，應用開始出現 `remaining connection slots are reserved` 錯誤，列出 15 分鐘內的處置順序：如何止血（連線、慢查詢）、如何找出是哪支 SQL（`pg_stat_activity`、`pg_stat_statements`）、如何驗證修正，以及事後要補上哪些監控與防線

## 重點整理

- **執行計劃**：先用 `pg_stat_statements` 依總耗時找目標，再用 `EXPLAIN (ANALYZE, BUFFERS)` 找最耗時的節點，預估與實際差距大時優先處理統計資訊，不是關掉規劃器的演算法
- **索引**：複合索引等值在前、範圍與排序在後，善用部分索引、表達式索引與 INCLUDE，JSONB 與全文用 GIN、範圍與排他約束用 GiST、追加寫入的大表用 BRIN，線上環境一律 `CREATE INDEX CONCURRENTLY` 並定期清理沒在用的索引
- **連線與擴展**：生產環境以 PgBouncer Transaction 模式為預設，事先盤點應用是否依賴 Session 狀態，池大小以同時執行的查詢數與 CPU 核心數為基準，分區表用於生命週期管理與裁剪，查詢務必帶分區鍵並用 pg_partman 自動化維護

參考：[Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html)、[Index Types](https://www.postgresql.org/docs/current/indexes-types.html)、[pg_stat_statements](https://www.postgresql.org/docs/current/pgstatstatements.html)、[Table Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html)、[PgBouncer Configuration](https://www.pgbouncer.org/config.html)、[pg_partman](https://github.com/pgpartman/pg_partman)

資料庫這一層到這裡告一段落，[下一篇](/posts/kubernetes-cluster/)往上走到 Kubernetes，看這些服務怎麼被編排起來
