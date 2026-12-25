---
title: PostgreSQL 連線池與分區表：PgBouncer 設定到大表搬遷
description: "連線數為什麼一擴容就爆、PgBouncer 的 Transaction 模式會弄丟什麼、Npgsql 該怎麼配，分區表怎麼裁剪與歸檔，以及一張已經很大、又不能停機的表要怎麼搬進分區表：建新表、同步、分批回填、比對、切換到回滾，每一步都附可跑的 SQL"
pubDate: 2026-12-25
tags: [postgresql, database, performance, devops]
series: architect-handbook
draft: true
seriesOrder: 10
---

想像兩個場景：促銷一開始，應用從 4 個 Pod 擴到 20 個，每個都帶著上限 100 的 Npgsql 連線池，資料庫 CPU 還沒上來，`sorry, too many clients already` 就先到了，另一邊，一張寫了三年的日誌表要刪掉一個月的舊資料，`DELETE` 跑了一整晚還沒完，還順便產生一堆等著 VACUUM 的死元組

兩個都不是 SQL 寫得慢，補索引救不了，[效能調優那篇](/posts/postgresql-performance/) 處理的是「單一查詢」，這篇處理「連線太多」和「表太大」

範例以 PostgreSQL 17 為主，在 `postgres:17`、`postgres:18` 和 PgBouncer 1.26 上都跑過，行為不同的地方會標註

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
| `SET statement_timeout`、`SET work_mem` 這類 Session 層級設定 | 留在後端連線上，被下一個客戶端用到 | 交易內用 `SET LOCAL`，或 `ALTER ROLE ... SET` 設成角色預設值 |
| `LISTEN` / `NOTIFY` 的接收端 | 無法可靠接收 | LISTEN 端改直連 PostgreSQL 或另開 Session 模式的連線池 |
| Session 層級 Advisory Lock | 鎖綁在不確定的後端連線上，也可能沒人釋放 | 改用 `pg_advisory_xact_lock` |
| `WITH HOLD` 游標 | 不支援 | 交易內用一般游標 |
| 暫存表 | 跨交易時可能找不到 | 同一個交易內建立、使用並刪除 |
| SQL 層級 `PREPARE` / `EXECUTE` | 不支援 | 用驅動程式的協定層級 Prepared Statement |

第一列實際看一次，A 設完就斷線，B 是全新的連線，卻拿到 A 的設定：

```txt
A=> SET search_path = tenant_a;
A=> SET timezone = 'Asia/Taipei';
A=> SET statement_timeout = '7s';

B=> SHOW search_path;         tenant_a      ← 外洩（後端是 PostgreSQL 17）
B=> SHOW timezone;            Etc/UTC       ← 沒有外洩
B=> SHOW statement_timeout;   7s            ← 外洩
```

`timezone` 沒事，是因為 PgBouncer 會替每個客戶端記住並還原 PostgreSQL 主動回報的參數（`client_encoding`、`DateStyle`、`TimeZone`、`application_name` 等），PostgreSQL 18 起 `search_path` 也在回報之列，同一組指令換成 18 就不會外洩，但**不要靠這個差異寫程式**，用 `search_path` 切租戶的系統，外洩代表 A 租戶的請求讀到 B 租戶的表，一律在交易裡用 `SET LOCAL`

> PgBouncer 1.21 起 Transaction 模式支援「協定層級」的 Prepared Statement（多數驅動使用的方式），需要把 `max_prepared_statements` 設成大於 0（1.21 到 1.23 預設 0，1.24 起預設 200），SQL 指令層級的 `PREPARE` 仍不支援

**Npgsql 要改的設定**

Npgsql 預設就有自己的連線池，重用連線時會先送 `DISCARD ALL` 清掉狀態，前面接 PgBouncer 的 Transaction 模式時，這個動作清的是「剛好分到的那條後端連線」，沒有意義還有害，用 40 個並行工作跑 5,000 次同一支查詢，結果是：

| 連線字串多加的設定 | 送出的 `DISCARD ALL` | 失敗 |
| --- | --- | --- |
| （預設） | 4,981 | 0 |
| `No Reset On Close=true` | 1 | 0 |
| `Max Auto Prepare=20` | 4,983 | **1,658** |
| 兩個都加 | 1 | 0 |

第三列的錯誤是 `08P01: prepared statement did not exist`，`DISCARD ALL` 把別人準備好的陳述式一起清掉了，所以規則很簡單：**接 PgBouncer 就一定要加 `No Reset On Close=true`**，要開自動 Prepare（預設關閉）更不能漏，應用端的池子也設小一點，避免兩層都在排隊卻找不到瓶頸

```cs
// 應用端連線池設小，真正的上限交給 PgBouncer
var cs = "Host=pgbouncer;Port=6432;Database=appdb;Username=app;Password=...;"
       + "Maximum Pool Size=20;Minimum Pool Size=0;No Reset On Close=true";
```

執行 EF Core Migration 的連線則應該**直連 PostgreSQL**，不要走 PgBouncer，它會用到 Session 層級的 `SET lock_timeout`，原因見 [鎖與線上變更 Schema](/posts/postgresql-locks-online-ddl/)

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
psql -h 127.0.0.1 -p 6432 -U monitoring pgbouncer -c 'SHOW POOLS;'
psql -h 127.0.0.1 -p 6432 -U monitoring pgbouncer -c 'SHOW STATS;'
```

`SHOW POOLS` 的判讀：`cl_waiting`（排隊的客戶端）持續大於 0，代表連線池不夠用或有慢查詢佔住連線，`sv_active` 長期等於 `default_pool_size` 則代表伺服器連線已滿載，這時先查是誰佔著不放（[查阻塞鏈](/posts/postgresql-locks-online-ddl/)），再考慮加大池子

**Pool Size 怎麼抓**

- 起點可以用常見經驗公式：**伺服器連線數約等於 CPU 核心數 × 2 加有效磁碟數**，再依實測調整，關鍵是同時在執行的查詢數，不是應用開了多少連線
- 所有 PgBouncer 實例的連線總和（加上維運與複製用連線），必須小於 PostgreSQL 的 `max_connections`
- PgBouncer 是**單執行緒**，單一實例只用到一顆 CPU 核心，高流量時可用 `so_reuseport` 在同一台主機啟動多個實例，或在每個應用節點旁部署 Sidecar

## How：分區表

表長到數億列、數百 GB 時，問題往往不是單一查詢慢，而是**維護變困難**：VACUUM 跑不完、索引重建要好幾小時、刪一年前的資料要 `DELETE` 好幾天還產生大量 WAL，分區表讓你可以整個分區直接丟掉

| 分區方式 | 依據 | 典型場景 |
| --- | --- | --- |
| **RANGE** | 範圍（通常是時間） | 訂單、日誌、事件、IoT 時間序列 |
| **LIST** | 明確的值清單 | 依地區、租戶等級、狀態分區 |
| **HASH** | 雜湊取餘數 | 沒有自然分區鍵，只想把資料均勻打散 |

有保留期限的資料一律選 RANGE，因為只有它能靠丟掉整個分區來刪舊資料，LIST 與 HASH 的語法差別只在 `PARTITION BY LIST (region)` 配 `FOR VALUES IN ('TW')`、`PARTITION BY HASH (id)` 配 `FOR VALUES WITH (MODULUS 4, REMAINDER 0)`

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
```

`timestamptz` 的邊界會用**執行當下的 `TimeZone`** 解讀，兩個人用不同時區建分區，就會出現八小時的縫隙或重疊，把時區寫進字串（`'2026-10-01 00:00+08'`）或固定用同一個設定執行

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

## How：既有大表怎麼搬進分區表

上面都是從零建立，但會需要分區的人，手上幾乎都是一張已經很大的表，PostgreSQL 沒有「把普通表直接改成分區表」的指令，實務上有兩條路：

| 做法 | 舊表整張掛成一個分區 | 建新表搬資料 |
| --- | --- | --- |
| 搬動資料 | 不搬 | 全部重寫一次 |
| 額外空間 | 一個索引 | 約等於舊表加索引 |
| 所需時間 | 建索引與掃描一次 | 依資料量，數小時到數天 |
| 舊資料能否按月刪 | 不行，要等整塊過期 | 可以 |
| 適合 | 只要新資料分區就好 | 舊資料現在就要能按月淘汰 |

**先問舊資料需不需要按月刪**，答案是「保留期限一到，整塊丟掉就好」，走第一條路省事非常多，需要立刻清掉其中幾個月，才值得走第二條

**兩條路都要先盤點這幾件事**，它們決定能不能搬：

- **主鍵會從 `(id)` 變成 `(id, created_at)`**：其他表指向 `id` 的外鍵、程式裡的 `ON CONFLICT (id)` 都不能再用，要先改掉
- **每支查詢有沒有帶分區鍵**：只用 `id` 找資料會去每個分區的索引各查一次，EF Core 可以把主鍵改成複合鍵，`UPDATE` 與 `DELETE` 就會帶上 `created_at`
- **附著在表上的東西**：權限、觸發器、RLS、邏輯複製的 Publication 不會自己跟過去
- **磁碟與 Standby**：第二條路會多出一整份資料和對應的 WAL，先確認空間，搬的時候盯著 [複製延遲](/posts/postgresql-ha-dr/)

```cs
b.Entity<AccessLog>(e =>
{
    e.ToTable("access_logs");
    e.HasKey(x => new { x.Id, x.CreatedAt });
    e.Property(x => x.Id).ValueGeneratedOnAdd();   // 複合鍵不會自動當成 identity，要自己標
});
```

以下範例的舊表長這樣，200 萬筆、橫跨 2026 年 9 月到 12 月：

```sql
CREATE TABLE access_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  user_id     bigint NOT NULL,
  path        text NOT NULL,
  status      int NOT NULL
);
CREATE INDEX idx_access_logs_user ON access_logs (user_id, created_at);
```

**做法一：舊表整張掛成一個分區**

`ATTACH PARTITION` 平常要掃整張表確認資料都落在範圍內，也要建缺少的索引，都是在鎖住表的情況下做，訣竅是先在線上把這兩件事做完，切換時就只剩改系統目錄

```sql
-- 準備：一句一句執行（CONCURRENTLY 不能放在交易裡），只有 ADD CONSTRAINT 會短暫鎖表
CREATE UNIQUE INDEX CONCURRENTLY access_logs_hist_pkey ON access_logs (id, created_at);
SET lock_timeout = '2s';
ALTER TABLE access_logs ADD CONSTRAINT access_logs_before_2027
  CHECK (created_at < '2027-01-01') NOT VALID;
ALTER TABLE access_logs VALIDATE CONSTRAINT access_logs_before_2027;

CREATE TABLE access_logs_p (
  LIKE access_logs INCLUDING DEFAULTS INCLUDING IDENTITY,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
CREATE INDEX idx_access_logs_p_user ON access_logs_p (user_id, created_at);
CREATE TABLE access_logs_2027_01 PARTITION OF access_logs_p
  FOR VALUES FROM ('2027-01-01') TO ('2027-02-01');

-- 切換：2,000,000 筆的表，整段實測約 15 毫秒
BEGIN;
SET LOCAL lock_timeout = '2s';
LOCK TABLE access_logs IN ACCESS EXCLUSIVE MODE;
SELECT setval(pg_get_serial_sequence('access_logs_p', 'id'), (SELECT max(id) FROM access_logs));
ALTER TABLE access_logs ALTER COLUMN id DROP IDENTITY;
ALTER TABLE access_logs DROP CONSTRAINT access_logs_pkey;
ALTER TABLE access_logs ADD PRIMARY KEY USING INDEX access_logs_hist_pkey;
ALTER TABLE access_logs RENAME TO access_logs_history;
ALTER TABLE access_logs_p ATTACH PARTITION access_logs_history
  FOR VALUES FROM (MINVALUE) TO ('2027-01-01');
ALTER TABLE access_logs_p RENAME TO access_logs;
COMMIT;
```

- **一定要在邊界日之前切換**：`CHECK (created_at < '2027-01-01')` 加上去之後，跨過那天還沒切換，新資料就寫不進來
- **少了 `DROP IDENTITY` 會直接失敗**：錯誤是 `table being attached contains an identity column`
- **`LIKE ... INCLUDING IDENTITY` 用在分區表要 PostgreSQL 17 以上**：更舊的版本改用獨立 Sequence 加 `DEFAULT nextval(...)`
- **權限要自己補**：`GRANT` 掛在表上，改名後的父表是新的一張，切換前先授權

**做法二：建新表、同步、分批回填、切換**

核心是一個順序：**先讓新的寫入同時進兩邊，再補舊資料，比對一致才切換，切換後反方向繼續同步**，任何一步出錯都有路可退

**步驟 1：建好新表、所有分區、索引與權限**

```sql
CREATE TABLE access_logs_new (
  LIKE access_logs INCLUDING DEFAULTS INCLUDING IDENTITY INCLUDING CONSTRAINTS,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

DO $$
DECLARE m date;
BEGIN
  FOR m IN SELECT generate_series(date '2026-09-01', date '2027-02-01', interval '1 month') LOOP
    EXECUTE format('CREATE TABLE %I PARTITION OF access_logs_new FOR VALUES FROM (%L) TO (%L)',
                   'access_logs_' || to_char(m, 'YYYY_MM'), m, m + interval '1 month');
  END LOOP;
END $$;
CREATE TABLE access_logs_default PARTITION OF access_logs_new DEFAULT;

CREATE INDEX idx_access_logs_new_user ON access_logs_new (user_id, created_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON access_logs_new TO app;
```

索引與權限都要在這一步做完，下一步的觸發器是用**應用程式的帳號**執行，漏了 `GRANT`，線上寫入會立刻全部失敗，缺少對應分區也一樣，所以搬遷期間留著 DEFAULT 分區接住日期奇怪的舊資料，分區表的父表又不支援 `CREATE INDEX CONCURRENTLY`，之後才補索引會擋住寫入

**步驟 2：用觸發器把新的寫入同步過去**

```sql
CREATE FUNCTION access_logs_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    DELETE FROM access_logs_new WHERE id = OLD.id AND created_at = OLD.created_at;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO access_logs_new OVERRIDING SYSTEM VALUE VALUES (NEW.*);
  END IF;
  RETURN NULL;
END $$;

SET lock_timeout = '2s';
CREATE TRIGGER access_logs_sync AFTER INSERT OR UPDATE OR DELETE ON access_logs
  FOR EACH ROW EXECUTE FUNCTION access_logs_sync();
```

觸發器和原本的寫入在同一個交易裡，兩邊不會有一邊成功一邊失敗，代價是每次寫入變成兩倍工作，另外 `TRUNCATE` 不會觸發它，搬遷期間不能用

**步驟 3：分批回填舊資料**

```sql
CREATE TABLE access_logs_backfill AS
SELECT min(id) - 1 AS last_id, max(id) AS max_id FROM access_logs;

CREATE PROCEDURE access_logs_backfill_run(batch int, pause float8) LANGUAGE plpgsql AS $$
DECLARE lo bigint; hi bigint; top bigint;
BEGIN
  LOOP
    SELECT last_id, max_id INTO lo, top FROM access_logs_backfill;
    EXIT WHEN lo >= top;
    hi := least(lo + batch, top);

    INSERT INTO access_logs_new OVERRIDING SYSTEM VALUE
    SELECT * FROM access_logs WHERE id > lo AND id <= hi ORDER BY id FOR SHARE
    ON CONFLICT DO NOTHING;

    UPDATE access_logs_backfill SET last_id = hi;
    COMMIT;                       -- 每批各自提交，鎖與快照都很短
    PERFORM pg_sleep(pause);      -- 留時間給線上流量與 Standby
  END LOOP;
END $$;

CALL access_logs_backfill_run(5000, 0.05);
ANALYZE access_logs_new;
```

進度記在表裡，中斷了再 `CALL` 一次就會接著做，`ON CONFLICT DO NOTHING` 處理「觸發器已經寫過」的列

> `FOR SHARE` 不能省：回填讀到某一列、還沒寫進新表的空檔，如果線上剛好刪掉它，觸發器會去新表刪一筆還不存在的資料，接著回填才把它寫進去，新表就多出一筆已經被刪的幽靈資料，拿掉 `FOR SHARE` 就能重現，加上去之後刪除會等這一批提交才執行，代價是這一批的列短暫不能更新，所以批次要小

**步驟 4：比對，一致才往下走**

```sql
SELECT *
FROM (SELECT date_trunc('month', created_at) AS month, count(*) AS old_rows,
             sum(hashtextextended(t::text, 0)) AS old_hash
      FROM access_logs t GROUP BY 1) o
FULL JOIN
     (SELECT date_trunc('month', created_at) AS month, count(*) AS new_rows,
             sum(hashtextextended(t::text, 0)) AS new_hash
      FROM access_logs_new t GROUP BY 1) n USING (month)
WHERE (old_rows, old_hash) IS DISTINCT FROM (new_rows, new_hash);
```

回傳 0 列才算過，有列就代表那個月份對不起來，整支查詢只用一個快照，寫入還在進行也比得準，比筆數不夠，內容雜湊才抓得到「筆數一樣但漏了更新」，它會完整掃描兩張表，挑離峰跑

**步驟 5：切換，同時建立反向同步**

```sql
CREATE FUNCTION access_logs_sync_back() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    DELETE FROM access_logs_old WHERE id = OLD.id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO access_logs_old OVERRIDING SYSTEM VALUE VALUES (NEW.*);
  END IF;
  RETURN NULL;
END $$;

BEGIN;
SET LOCAL lock_timeout = '2s';
LOCK TABLE access_logs IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER access_logs_sync ON access_logs;
SELECT setval(pg_get_serial_sequence('access_logs_new', 'id'), (SELECT max(id) FROM access_logs));
ALTER TABLE access_logs RENAME TO access_logs_old;
ALTER TABLE access_logs_new RENAME TO access_logs;
CREATE TRIGGER access_logs_sync_back AFTER INSERT OR UPDATE OR DELETE ON access_logs
  FOR EACH ROW EXECUTE FUNCTION access_logs_sync_back();
COMMIT;
```

`lock_timeout` 逾時就整段回滾、稍後再試，不要讓它排在長交易後面把所有查詢堵住，`setval` 漏掉的話，新表的 id 會從 1 重新發號，和舊資料撞在一起

**步驟 6：觀察期與回滾**

反向觸發器讓舊表一直是最新的，發現計劃變差或程式有問題，做一次相反的交換就回去了，切換後寫入的資料一筆不少：

```sql
BEGIN;
SET LOCAL lock_timeout = '2s';
LOCK TABLE access_logs IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER access_logs_sync_back ON access_logs;
SELECT setval(pg_get_serial_sequence('access_logs_old', 'id'), (SELECT max(id) FROM access_logs));
ALTER TABLE access_logs RENAME TO access_logs_new;
ALTER TABLE access_logs_old RENAME TO access_logs;
CREATE TRIGGER access_logs_sync AFTER INSERT OR UPDATE OR DELETE ON access_logs
  FOR EACH ROW EXECUTE FUNCTION access_logs_sync();
COMMIT;
```

| 停在哪一步 | 怎麼退回去 | 影響 |
| --- | --- | --- |
| 切換之前 | 先刪觸發器，再刪新表 | 線上沒有感覺 |
| 切換之後、舊表還在 | 上面的反向交換 | 短暫鎖表 |
| 舊表刪掉之後 | 只能從備份還原 | 不可逆 |

跨過至少一個完整的業務週期（例如月結報表跑過一次），再刪觸發器和 `access_logs_old`，刪之前留一份備份

整套流程在 PostgreSQL 17 與 18 各跑過一次，期間用 pgbench 持續對 `access_logs` 新增、更新、刪除，也包含把 `created_at` 改到另一個月：200 萬筆回填花 30 到 60 秒，切換、回滾、再切換，每次比對都是 0 列差異，客戶端失敗的交易為 0，最後筆數等於初始筆數加新增減刪除，你的表大一百倍，時間要用自己的批次大小在測試環境量

## Lab：連線池、狀態外洩、裁剪與線上搬遷

只需要 Docker（基礎見 [Docker 容器化實戰](/posts/docker-containerization/)），一台 PostgreSQL、一台 PgBouncer

**Step 1：啟動**

```bash
mkdir -p ~/pg-part-lab && cd ~/pg-part-lab
cat > pgbouncer.ini <<'EOF'
[databases]
labdb = host=lab-pg port=5432 dbname=labdb

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
pool_mode = transaction
max_client_conn = 500
default_pool_size = 20
stats_users = app
EOF

docker network create pg-part-lab
docker run -d --name lab-pg --network pg-part-lab \
  -e POSTGRES_USER=app -e POSTGRES_PASSWORD=app_pass -e POSTGRES_DB=labdb postgres:17
until docker exec lab-pg pg_isready -h 127.0.0.1 -U app; do sleep 1; done

# 直接取用 PostgreSQL 存的 SCRAM 雜湊，不必把明文密碼寫進檔案
docker exec lab-pg psql -U app -d labdb -Atc \
  "SELECT format('\"%s\" \"%s\"', rolname, rolpassword) FROM pg_authid WHERE rolname = 'app'" > userlist.txt

docker run -d --name lab-pgbouncer --network pg-part-lab \
  -v "$PWD:/etc/pgbouncer:ro" edoburu/pgbouncer:v1.26.2-p0
```

**Step 2：連線池解決的是什麼**

`-C` 代表每個交易都重新建立連線，模擬沒有連線池的短連線應用：

```bash
bench() { docker exec -e PGPASSWORD=app_pass lab-pg pgbench -n -U app -j 4 -T 15 -S "$@" labdb; }
docker exec lab-pg pgbench -i -s 20 -U app labdb

bench -h lab-pg        -p 5432 -c 50 -C     # A. 直連，每次重連
bench -h lab-pgbouncer -p 6432 -c 50 -C     # B. 經過 PgBouncer，每次重連
bench -h lab-pg        -p 5432 -c 50        # C. 直連，長連線
bench -h lab-pgbouncer -p 6432 -c 50        # D. 經過 PgBouncer，長連線
bench -h lab-pg        -p 5432 -c 200       # E. 直連，200 個客戶端
bench -h lab-pgbouncer -p 6432 -c 200       # F. 經過 PgBouncer，200 個客戶端

docker exec -e PGPASSWORD=app_pass lab-pg \
  psql -h lab-pgbouncer -p 6432 -U app pgbouncer -c 'SHOW POOLS;'
```

一次實測的結果，數字依機器而定，重點是相對關係：

| 測試 | 直連 | 經過 PgBouncer |
| --- | --- | --- |
| 每次重連，50 個客戶端 | 602 TPS | 682 TPS |
| 長連線，50 個客戶端 | 179,046 TPS | 60,829 TPS |
| 長連線，200 個客戶端 | 失敗，`too many clients already` | 56,536 TPS，後端只有 20 條連線 |

- 每次重連只快了一成多，因為 SCRAM 認證客戶端也要算，換掉後端省不了這一段，**真正的解法是應用端別一直重連**，Npgsql 的連線池已經做了這件事
- 長連線時多一層代理反而慢，**連線池不會讓單一查詢變快**
- 最後一列才是它存在的理由：200 個客戶端共用 20 條後端連線，沒有人被拒絕

**Step 3：看狀態外洩**

```bash
via() { docker exec -e PGPASSWORD=app_pass lab-pg psql -h lab-pgbouncer -p 6432 -U app labdb "$@"; }
via -c "SET statement_timeout = '7s'"
via -c "SHOW statement_timeout"      # 全新的連線，卻拿到 7s
via -c "SET statement_timeout = 0"   # 還原
```

**Step 4：分區表與分區裁剪**

用 `docker exec -it lab-pg psql -U app -d labdb` 進去執行：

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

**Step 5：邊寫入邊搬遷**

先用前面 `access_logs` 的建表語法建舊表，再灌資料：

```sql
INSERT INTO access_logs (created_at, user_id, path, status)
SELECT timestamptz '2026-09-01' + g * interval '4 seconds', 1 + g % 50000, '/api/orders/' || g % 1000, 200
FROM generate_series(1, 2000000) AS g;
ANALYZE access_logs;
```

另開一個終端機持續寫入，三分鐘內依序執行做法二的步驟 1 到步驟 6：

```bash
docker exec -i lab-pg bash -c 'cat > /tmp/write.sql' <<'EOF'
\set r random(1, 100)
\set tid random(1, 2000000)
\if :r <= 60
INSERT INTO access_logs (user_id, path, status) VALUES (:tid % 50000 + 1, '/api/new', 201);
\elif :r <= 90
UPDATE access_logs SET status = 500 WHERE id = :tid;
\elif :r <= 95
UPDATE access_logs SET created_at = created_at + interval '20 days' WHERE id = :tid;
\else
DELETE FROM access_logs WHERE id = :tid;
\endif
EOF
docker exec lab-pg pgbench -n -U app -c 8 -j 2 -R 200 -T 180 -P 10 -f /tmp/write.sql labdb
```

看三個結果：pgbench 全程 `0 failed`、步驟 4 的比對回傳 0 列（切換後把表名換成 `access_logs_old` 與 `access_logs` 再比一次）、`access_logs_default` 是空的

**清理**

```bash
docker rm -f lab-pg lab-pgbouncer
docker network rm pg-part-lab
rm -rf ~/pg-part-lab
```

## 自我檢查

**知識**

- PgBouncer 在 Transaction 模式下，應用執行 `SET search_path = tenant_a;` 之後，下一個交易可能發生什麼事？該怎麼改寫？
- 應用有 20 個 Pod，每個 `Maximum Pool Size=20`，中間有兩個 PgBouncer 實例、`default_pool_size=20`，PostgreSQL 最多會看到幾條應用連線？
- 回填的 `SELECT` 為什麼要加 `FOR SHARE`？拿掉之後，比對查詢會看到什麼？

**技能**

- 把 Lab 的 `access_logs` 重置，改走「舊表整張掛成一個分區」，量切換那段交易花了多久
- 為 DEFAULT 分區寫一支告警查詢，只要有資料就通知

**情境**

- 一張 800GB 的訂單事件表，三個服務會寫入，另有兩張表用外鍵指向它的 `id`，保留期限是兩年，你會選哪一種做法？寫出搬遷前要先發布的程式變更、切換當天的步驟，以及每一步的回滾方式

## 重點整理

- **連線池**：以 PgBouncer Transaction 模式為預設，事先盤點應用是否依賴 Session 狀態，Npgsql 一定要加 `No Reset On Close=true`，池大小以同時執行的查詢數與 CPU 核心數為基準
- **分區表**：用於生命週期管理與裁剪，不是讓查詢變快的萬靈丹，查詢務必帶分區鍵，並用 pg_partman 自動化維護
- **既有大表**：舊資料不必按月刪就整張掛成一個分區，要按月刪才搬資料，搬的順序是先同步、再回填、比對一致才切換，切換後保留反向同步，直到確定不用回頭

參考：[PgBouncer Configuration](https://www.pgbouncer.org/config.html)、[PgBouncer Features](https://www.pgbouncer.org/features.html)、[Npgsql Compatibility Notes](https://www.npgsql.org/doc/compatibility.html)、[Table Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html)、[pg_partman](https://github.com/pgpartman/pg_partman)

切換那一段反覆出現 `lock_timeout`，因為只要一個長交易擋在前面，幾毫秒的 DDL 也能讓整個服務停住，[下一篇](/posts/postgresql-locks-online-ddl/)就來看鎖：誰擋住誰，以及改 Schema 怎麼不停機
