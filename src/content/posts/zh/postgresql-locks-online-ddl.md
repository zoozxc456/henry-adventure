---
title: PostgreSQL 鎖與線上變更 Schema：誰擋住誰、加欄位不停機
description: "EXPLAIN 只要 2 毫秒、線上卻逾時，多半是在等鎖，這篇教你查出誰擋住誰、讀懂死結日誌、設定 lock_timeout，再用實測整理哪些 ALTER TABLE 會重寫整張表，以及加欄位、NOT NULL、外鍵、唯一約束與索引時，不把線上服務卡住的做法"
pubDate: 2026-12-25
tags: [postgresql, database, performance, devops]
series: architect-handbook
draft: true
seriesOrder: 11
---

一支查詢在線上逾時，拿去跑 `EXPLAIN ANALYZE` 卻只要 2 毫秒，索引也有走到，這時繼續加索引不會有任何幫助，因為時間不是花在執行，是花在**等鎖**

最常見的劇本是這樣：某支報表開了交易忘記關，接著部署跑了一句 `ALTER TABLE orders ADD COLUMN note text`，這句本身只要幾毫秒，但它在等報表放手，而它等的時候，**後面所有對 `orders` 的查詢，連 `SELECT` 都排在它後面**，一個沒關的交易加一句無害的 DDL，就能讓整個服務停住

這篇先教怎麼查、怎麼解，再談怎麼改 Schema 才不會變成那句 `ALTER TABLE`，範例在 `postgres:17` 與 `postgres:18` 上都跑過

## What：兩種鎖與一條排隊隊伍

**表鎖**：每個語句都會對用到的表取鎖，連 `SELECT` 也有，衝不衝突看模式：

| 模式 | 誰會拿 | 擋讀 | 擋寫 |
| --- | --- | --- | --- |
| `ACCESS SHARE` | `SELECT` | 否 | 否 |
| `ROW EXCLUSIVE` | `INSERT`、`UPDATE`、`DELETE` | 否 | 否 |
| `SHARE UPDATE EXCLUSIVE` | `VACUUM`、`CREATE INDEX CONCURRENTLY`、`VALIDATE CONSTRAINT` | 否 | 否 |
| `SHARE` | `CREATE INDEX` | 否 | **是** |
| `SHARE ROW EXCLUSIVE` | 加外鍵、`CREATE TRIGGER` | 否 | **是** |
| `ACCESS EXCLUSIVE` | 多數 `ALTER TABLE`、`DROP`、`TRUNCATE`、`VACUUM FULL` | **是** | **是** |

**列鎖**：`UPDATE`、`DELETE`、`SELECT ... FOR UPDATE` 會鎖住碰到的列，只擋「也要改同一列」的人，不擋讀取（原因在 [MVCC](/posts/postgresql-memory-tuning/)）

兩種鎖都**持有到交易結束**，不是語句結束，所以交易開多久，鎖就佔多久，另外鎖的等待是先到先排，後來的請求即使和目前的持有者不衝突，只要和排在前面的人衝突，一樣要等，這就是開頭那個劇本的關鍵

## How：查誰擋住誰

`pg_blocking_pids()` 會直接回答「這個行程在等誰」，事故當下先跑這支：

```sql
SELECT a.pid,
       pg_blocking_pids(a.pid)            AS blocked_by,
       a.application_name                 AS app,
       a.state,
       a.wait_event_type || '/' || a.wait_event AS waiting,
       date_trunc('second', now() - a.xact_start) AS xact_age,
       left(a.query, 45)                  AS query
FROM pg_stat_activity a
WHERE cardinality(pg_blocking_pids(a.pid)) > 0
   OR a.pid IN (SELECT unnest(pg_blocking_pids(pid)) FROM pg_stat_activity)
ORDER BY a.xact_start;
```

重現開頭的劇本，結果是：

```txt
 pid | blocked_by |    app    |        state        |      waiting      | xact_age |                  query
-----+------------+-----------+---------------------+-------------------+----------+-----------------------------------------
 135 | {}         | report    | idle in transaction | Client/ClientRead | 00:00:05 | SELECT amount FROM orders WHERE id=1;
 141 | {135}      | migration | active              | Lock/relation     | 00:00:04 | ALTER TABLE orders ADD COLUMN note text
 152 | {141}      | api-2     | active              | Lock/relation     | 00:00:02 | UPDATE orders SET amount=1 WHERE id=3
 153 | {141}      | api-1     | active              | Lock/relation     | 00:00:02 | SELECT amount FROM orders WHERE id=2
```

順著 `blocked_by` 往上找，直到 `{}` 那一列，那才是源頭：API 被 Migration 擋住，Migration 被 `report` 擋住，而 `report` 什麼都沒在做，狀態是 `idle in transaction`，它的 `query` 欄位顯示的是**上一句執行完的 SQL**，不是正在跑的

線上同時有幾十個受害者時，用這支直接算出每個源頭害了幾個人：

```sql
WITH RECURSIVE edges AS (
  SELECT DISTINCT a.pid AS waiter, b AS blocker
  FROM pg_stat_activity a, unnest(pg_blocking_pids(a.pid)) b
),
chain AS (
  SELECT blocker AS root, waiter AS pid FROM edges
  WHERE blocker NOT IN (SELECT waiter FROM edges)
  UNION
  SELECT c.root, e.waiter FROM chain c JOIN edges e ON e.blocker = c.pid
)
SELECT c.root, a.application_name AS app, a.state,
       date_trunc('second', now() - a.xact_start) AS xact_age,
       count(*) AS victims,
       left(a.query, 45) AS last_query
FROM chain c JOIN pg_stat_activity a ON a.pid = c.root
GROUP BY c.root, a.application_name, a.state, a.xact_start, a.query
ORDER BY victims DESC;
```

```txt
 root |  app   |        state        | xact_age | victims |              last_query
------+--------+---------------------+----------+---------+---------------------------------------
  135 | report | idle in transaction | 00:00:05 |       3 | SELECT amount FROM orders WHERE id=1;
```

`waiting` 欄位告訴你在等什麼：

| 等待事件 | 意思 | 往哪裡查 |
| --- | --- | --- |
| `Lock/relation` | 等整張表的鎖 | 有人在跑 DDL，或 DDL 在等長交易 |
| `Lock/transactionid` | 等另一個交易結束，因為它改了同一列 | 熱點列，或交易太長 |
| `Lock/tuple` | 同一列已經有人在排隊，排在更後面 | 同上，而且排隊的人不只一個 |
| `Client/ClientRead` | 資料庫在等應用程式送下一句 | 應用開著交易去做別的事 |

**怎麼解除**

- **源頭是正在跑的查詢**：`SELECT pg_cancel_backend(135);` 取消那一句
- **源頭是 `idle in transaction`**：`pg_cancel_backend` 會回傳 `t` 卻沒有作用，因為沒有查詢可以取消，要用 `SELECT pg_terminate_backend(135);` 中斷連線，未提交的變更會回滾
- **源頭是 Migration**：通常先取消 Migration，後面的人立刻就通了，再去處理擋住它的那個交易

`application_name` 要自己設才看得出是哪個服務，Npgsql 在連線字串加 `Application Name=orders-api`，沒設的話，事故當下只會看到一排空白

**事後才來查**

等到有人回報，鎖早就放開了，讓 PostgreSQL 把等太久的紀錄寫進日誌：

```sql
ALTER SYSTEM SET log_lock_waits = on;   -- 19 起預設就是 on
SELECT pg_reload_conf();
```

等待超過 `deadlock_timeout`（預設 1 秒）就會留下紀錄，包含誰持有、誰在排隊：

```txt
LOG:  process 187 still waiting for AccessExclusiveLock on relation 16500 of database 16489 after 1001.916 ms
DETAIL:  Process holding the lock: 179. Wait queue: 187.
STATEMENT:  ALTER TABLE orders ADD COLUMN IF NOT EXISTS note text
```

`relation 16500` 用 `SELECT 16500::regclass;` 換回表名

## How：死結怎麼讀

A 鎖住第一列要第二列，B 鎖住第二列要第一列，誰都等不到，PostgreSQL 在等待超過 `deadlock_timeout` 後檢查，發現成環就挑一個交易取消：

```txt
ERROR:  deadlock detected
DETAIL:  Process 210 waits for ShareLock on transaction 836; blocked by process 211.
	Process 211 waits for ShareLock on transaction 835; blocked by process 210.
	Process 210: UPDATE stock SET qty=qty-1 WHERE sku='B';
	Process 211: UPDATE stock SET qty=qty-1 WHERE sku='A';
CONTEXT:  while updating tuple (0,2) in relation "stock"
```

- **前兩行是環**：210 等 211、211 等 210，`ShareLock on transaction` 就是在等對方那個交易結束，也就是列鎖
- **後兩行是各自卡住的那一句**：注意這是**第二句**，造成問題的第一句不會出現，要回程式碼找「這個交易在這之前還改了什麼」
- **SQL 內容只在伺服器日誌裡**：客戶端拿到的訊息只有前兩行，`HINT` 會叫你去看日誌

這個例子是兩筆訂單扣同樣兩個商品的庫存，一個先扣 A 再扣 B，另一個相反，修法是**所有交易都用同一個順序取鎖**：

```sql
-- 先依固定順序把要改的列一次鎖好，再逐筆更新
SELECT sku FROM stock WHERE sku IN ('B', 'A') ORDER BY sku FOR UPDATE;
```

順序統一也無法完全避免死結，所以應用端要能重試**整個交易**，SQLSTATE 是 `40P01`，EF Core 的 `EnableRetryOnFailure()` 會把它當成暫時性錯誤，自動重試單次查詢與 `SaveChanges`，自己開的 `BeginTransactionAsync()` 則要整段包在 `CreateExecutionStrategy().ExecuteAsync(...)` 裡，否則 EF Core 會直接丟例外，另外不要為了少看到錯誤去調大 `deadlock_timeout`，那只會讓兩邊卡更久

## How：四個逾時，不讓一個人拖垮全部

| 參數 | 限制什麼 | 建議 |
| --- | --- | --- |
| `lock_timeout` | 等一個鎖等多久 | DDL 一律設 `2s` 左右，一般交易可設 `5s` |
| `statement_timeout` | 單一語句總時間 | 依角色設，API 帳號 `30s`，報表帳號另計 |
| `idle_in_transaction_session_timeout` | 交易開著但沒在做事 | `30s` 到 `60s`，開頭的劇本靠它就能避免 |
| `transaction_timeout`（17+） | 整個交易總時間 | 給 API 帳號的最後一道防線 |

四個預設都是 0，也就是不限制，**設在角色上，不要設全域**，否則報表、建索引、回填這些本來就要跑很久的工作會一起被砍：

```sql
ALTER ROLE app SET lock_timeout = '5s';
ALTER ROLE app SET statement_timeout = '30s';
ALTER ROLE app SET idle_in_transaction_session_timeout = '60s';
```

被 `idle_in_transaction_session_timeout` 砍掉的連線會直接斷線，下一次使用才收到錯誤，這是好事，錯在那段程式，常見原因是在交易裡呼叫外部 API

**DDL 用短逾時加重試**

設了 `lock_timeout`，搶不到鎖就放棄，排在後面的查詢立刻放行，過一下再試，對線上的影響最多就是兩秒：

```bash
for i in $(seq 1 10); do
  if psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
       -c "SET lock_timeout = '2s'" \
       -c "ALTER TABLE orders ADD COLUMN IF NOT EXISTS note text"; then
    echo "第 $i 次成功"; break
  fi
  sleep $((i * 2))
done
```

```txt
ERROR:  canceling statement due to lock timeout
ERROR:  canceling statement due to lock timeout
ALTER TABLE
第 3 次成功
```

## How：哪些 DDL 會鎖很久

危險的不是 `ACCESS EXCLUSIVE` 這個模式，而是**拿著它的時間**，只改系統目錄的操作是毫秒級，要掃描或重寫整張表的，時間跟著資料量走，下表是在 200 萬列、約 300MB 的表上實測，看的是量級，不是絕對值：

| 操作 | 鎖 | 做了什麼 | 實測 |
| --- | --- | --- | --- |
| 加可為 NULL 的欄位 | `ACCESS EXCLUSIVE` | 只改目錄 | 3 ms |
| 加 `NOT NULL DEFAULT 0` | `ACCESS EXCLUSIVE` | 只改目錄（11+） | 1 ms |
| 加 `DEFAULT now()` | `ACCESS EXCLUSIVE` | 只改目錄，舊列都是同一個時間 | 1 ms |
| 加 `DEFAULT gen_random_uuid()` | `ACCESS EXCLUSIVE` | **重寫整張表** | 3.5 秒 |
| 加 `GENERATED ... STORED` | `ACCESS EXCLUSIVE` | **重寫整張表** | 3.3 秒 |
| 刪欄位、改名、改預設值 | `ACCESS EXCLUSIVE` | 只改目錄 | 1 ms |
| `varchar(20)` 改成 `varchar(50)` 或 `text` | `ACCESS EXCLUSIVE` | 只改目錄 | 1–13 ms |
| `text` 改成 `varchar(50)`、長度改短 | `ACCESS EXCLUSIVE` | **重寫整張表** | 2.5–5.7 秒 |
| `int` 改成 `bigint` | `ACCESS EXCLUSIVE` | **重寫整張表** | 7 秒 |
| `numeric(10,2)` 改成 `numeric(12,2)` | `ACCESS EXCLUSIVE` | 只改目錄 | 2 ms |
| `numeric(12,2)` 改成 `numeric(12,4)` | `ACCESS EXCLUSIVE` | **重寫整張表** | 7 秒 |
| `SET NOT NULL` | `ACCESS EXCLUSIVE` | **掃描整張表** | 0.4 秒 |
| 加 `CHECK` | `ACCESS EXCLUSIVE` | **掃描整張表** | 0.2 秒 |
| 加外鍵 | 兩張表都 `SHARE ROW EXCLUSIVE` | **掃描整張表**，擋寫入 | 0.2 秒 |
| 加 `UNIQUE` 約束 | `ACCESS EXCLUSIVE` | **建索引** | 0.4 秒 |
| `CREATE INDEX` | `SHARE` | **建索引**，擋寫入 | 0.5 秒 |

7 秒看起來還好，但表大一百倍就是十幾分鐘全站不能讀寫，判斷方式只有一句：**做了什麼那一欄不是「只改目錄」，就不能直接在線上執行**，改用下一節的寫法

不在表上的操作，在測試庫比對檔案編號就知道會不會重寫：

```sql
SELECT pg_relation_filenode('orders');   -- 執行 DDL 前後各查一次，數字變了就是重寫
```

## How：安全的寫法

共通的思路是**拆成兩段**：需要重鎖的那段只改目錄，需要掃描的那段只拿不擋讀寫的鎖，每一步各自提交，別包成一個交易，否則鎖會一路持有到最後

**加欄位，舊資料要有值**

```sql
-- 1. 只改目錄，瞬間完成
ALTER TABLE orders ADD COLUMN channel text;

-- 2. 分批回填，每批各自提交
DO $$
DECLARE lo bigint := 0; top bigint;
BEGIN
  SELECT max(id) INTO top FROM orders;
  WHILE lo < top LOOP
    UPDATE orders SET channel = attrs->>'channel'
    WHERE id > lo AND id <= lo + 5000 AND channel IS NULL;
    COMMIT;
    lo := lo + 5000;
  END LOOP;
END $$;
```

固定的預設值直接寫 `DEFAULT 0` 就好，不需要回填，每一列都不同的值才走這條路，例如 `gen_random_uuid()`：先加欄位、再 `ALTER COLUMN ... SET DEFAULT gen_random_uuid()` 讓新資料有值，最後回填舊的，一次 `UPDATE` 全表則會讓整張表的列都被鎖住、死元組暴增，200 萬列分批跑了 19 秒，過程中其他交易照常進行

**加 `NOT NULL`**

```sql
-- 1. 先加不檢查舊資料的約束，新寫入立刻受到限制
ALTER TABLE orders ADD CONSTRAINT orders_channel_nn CHECK (channel IS NOT NULL) NOT VALID;
-- 2. 檢查舊資料，只拿 SHARE UPDATE EXCLUSIVE，不擋讀寫
ALTER TABLE orders VALIDATE CONSTRAINT orders_channel_nn;
-- 3. PostgreSQL 發現已有約束能證明沒有 NULL，跳過掃描，瞬間完成
ALTER TABLE orders ALTER COLUMN channel SET NOT NULL;
ALTER TABLE orders DROP CONSTRAINT orders_channel_nn;
```

第 1 步會讓沒寫這個欄位的新資料立刻失敗，所以要等線上**所有版本**的程式都會寫它才能加，同一張表直接 `SET NOT NULL` 要 0.4 秒，這樣做第 3 步只要 0.5 毫秒，PostgreSQL 18 起可以省掉替身約束：

```sql
ALTER TABLE orders ADD CONSTRAINT orders_channel_nn NOT NULL channel NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT orders_channel_nn;
```

**加外鍵與 `CHECK`**

```sql
ALTER TABLE orders ADD CONSTRAINT fk_orders_customer
  FOREIGN KEY (customer_id) REFERENCES customers (id) NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT fk_orders_customer;
```

外鍵會同時鎖**兩張表**，第一句雖然瞬間完成，仍要搶到兩邊的鎖，`lock_timeout` 不能省，驗證失敗代表舊資料本來就有孤兒列，約束會留著 `NOT VALID`，清完再驗證一次就好

**加索引**

```sql
SET lock_timeout = 0;
CREATE INDEX CONCURRENTLY idx_orders_status ON orders (status);
```

`CONCURRENTLY` 不擋讀寫，換來三個限制：

- **不能放在交易裡**：會報 `cannot run inside a transaction block`
- **會等舊交易結束**：它要等到所有可能看到舊狀態的交易都離開，連只讀**別張表**的長交易也算，建 200 萬列的索引平常約 1 秒，被一個開著的報表交易拖到 7 秒，`pg_stat_progress_create_index` 會顯示它在等誰
- **`lock_timeout` 要設 0**：和其他 DDL 相反，它等待時不會擋到別人，設了短逾時反而會中途失敗，留下無效索引

```txt
 pid |           phase           | lockers_total | lockers_done | current_locker_pid | locker
-----+---------------------------+---------------+--------------+--------------------+--------
 268 | waiting for old snapshots |             1 |            0 |                262 | report
```

**失敗會留下無效索引**

唯一索引遇到重複資料、逾時或被取消，索引都不會自動清掉：

```txt
labdb=# CREATE UNIQUE INDEX CONCURRENTLY uq_users_email ON users (email);
ERROR:  could not create unique index "uq_users_email"
DETAIL:  Key (email)=(u77@example.com) is duplicated.

labdb=# SELECT indexrelid::regclass, indisvalid, indisready FROM pg_index WHERE NOT indisvalid;
   indexrelid   | indisvalid | indisready
----------------+------------+------------
 uq_users_email | f          | f

labdb=# CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_email ON users (email);
NOTICE:  relation "uq_users_email" already exists, skipping
CREATE INDEX
```

最後一句是最容易中的陷阱：**`IF NOT EXISTS` 只看名字，看到無效索引就跳過並回報成功**，Pipeline 是綠的，查詢卻用不到它，唯一性也沒有生效，正確的重試方式是先刪再建：

```sql
DROP INDEX CONCURRENTLY IF EXISTS uq_users_email;
-- 清掉重複資料之後
CREATE UNIQUE INDEX CONCURRENTLY uq_users_email ON users (email);
```

**加唯一約束**

先用 `CONCURRENTLY` 建好唯一索引，再把它升級成約束，第二句只改目錄：

```sql
ALTER TABLE users ADD CONSTRAINT uq_users_email UNIQUE USING INDEX uq_users_email;
```

**改型別、改名、刪欄位**

這三種問題不只是鎖：改名和刪欄位雖然瞬間完成，但**還在跑的舊版程式會立刻報錯**，改型別則會重寫整張表，做法都是加新欄位、雙寫、回填、切換讀取、最後才刪舊的，每一步對應一次部署，完整的六個階段在 [CI/CD 與發布策略的 Expand-and-Contract](/posts/cicd-release-strategy/)，那邊決定「分幾次部署」，這篇決定「每次部署的 SQL 怎麼下」，兩邊要一起看

## How：EF Core Migration 怎麼配合

EF Core 產生的 SQL 不會替你做上面這些事，上線前先看它要跑什麼：

```bash
dotnet ef migrations script <上一個已套用的 Migration> -o migrate.sql
```

索引在模型上標記，產生的 Migration 就會用 `CONCURRENTLY`，EF Core 會自動把它放到交易外面，但這種 Migration **不能用 `--idempotent` 產生腳本**，那種腳本把語句包進 `DO` 區塊，`CONCURRENTLY` 在裡面跑不動，Npgsql 會直接丟 `NotSupportedException`，改用一般腳本或 Migration Bundle：

```cs
b.Entity<Order>().HasIndex(o => o.Status).IsCreatedConcurrently();
```

重試要自己補，在產生的 Migration 裡、`CreateIndex` 之前加上刪除無效索引的步驟：

```cs
protected override void Up(MigrationBuilder migrationBuilder)
{
    migrationBuilder.Sql("SET lock_timeout = 0;", suppressTransaction: true);
    migrationBuilder.Sql("DROP INDEX CONCURRENTLY IF EXISTS ix_orders_status;", suppressTransaction: true);
    migrationBuilder.CreateIndex(name: "ix_orders_status", table: "orders", column: "status")
        .Annotation("Npgsql:CreatedConcurrently", true);
    migrationBuilder.Sql("RESET lock_timeout;", suppressTransaction: true);   // 回到連線字串給的值
}
```

執行 Migration 的連線另外給一組設定，和應用程式分開：

```txt
Host=db;Port=5432;Database=app;Username=migrator;Password=...;Options=-c lock_timeout=2s;Command Timeout=0
```

- **`Options=-c lock_timeout=2s`**：每一句 DDL 預設都有短逾時，逾時就讓 Pipeline Job 失敗重跑
- **`Command Timeout=0`**：Npgsql 預設 30 秒就取消指令，大表建索引會被砍在半路，留下無效索引
- **直連 PostgreSQL**：不要經過 PgBouncer 的 Transaction 模式，`SET` 會跑到別人的連線上（見 [連線池與分區表](/posts/postgresql-connections-partitioning/)）
- **一個 Migration 只做一件事**：EF Core 把一個 Migration 的多個 `ALTER` 包在同一個交易，鎖會持有到全部做完，建索引更要自己一個 Migration，它不在交易裡，失敗時前面做過的事不會回滾

`NOT VALID` 與 `VALIDATE` 沒有對應的 Fluent API，用兩個 Migration 各放一句 `migrationBuilder.Sql(...)`

## Lab：製造一次阻塞、一次死結、一個無效索引

```bash
docker run -d --name lab-locks -e POSTGRES_PASSWORD=postgres postgres:17 -c log_lock_waits=on
until docker exec lab-locks pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
docker exec -i lab-locks psql -U postgres <<'EOF'
CREATE TABLE orders (id bigint PRIMARY KEY, status text NOT NULL, amount numeric(10,2) NOT NULL);
INSERT INTO orders SELECT g, 'paid', 100 FROM generate_series(1, 2000000) g;
CREATE TABLE stock (sku text PRIMARY KEY, qty int NOT NULL);
INSERT INTO stock VALUES ('A', 10), ('B', 10);
CREATE TABLE users (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, email text NOT NULL);
INSERT INTO users (email) SELECT 'u' || g || '@example.com' FROM generate_series(1, 200000) g;
INSERT INTO users (email) VALUES ('u77@example.com');
EOF
```

開三個終端機，都執行 `docker exec -it lab-locks psql -U postgres`

**Step 1：阻塞鏈**

```sql
-- 終端機 1：開交易、不提交
BEGIN; SELECT amount FROM orders WHERE id = 1;

-- 終端機 2：卡住
ALTER TABLE orders ADD COLUMN note text;

-- 終端機 3：連 SELECT 都卡住，按 Ctrl+C 取消，改跑「查誰擋住誰」那支
SELECT amount FROM orders WHERE id = 2;
```

在終端機 3 用 `pg_cancel_backend` 對源頭試一次、再用 `pg_terminate_backend`，看終端機 2 什麼時候通過，接著重來一次，這次終端機 2 先執行 `SET lock_timeout = '2s';`

**Step 2：死結**

```sql
-- 終端機 1
BEGIN; UPDATE stock SET qty = qty - 1 WHERE sku = 'A';
-- 終端機 2
BEGIN; UPDATE stock SET qty = qty - 1 WHERE sku = 'B';
-- 終端機 1：等待
UPDATE stock SET qty = qty - 1 WHERE sku = 'B';
-- 終端機 2：其中一邊會收到 deadlock detected
UPDATE stock SET qty = qty - 1 WHERE sku = 'A';
```

兩邊都 `ROLLBACK;`，再用 `docker logs lab-locks | tail -20` 找到那段日誌，圈出環和各自卡住的語句

**Step 3：無效索引**

```sql
CREATE UNIQUE INDEX CONCURRENTLY uq_users_email ON users (email);                 -- 失敗
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_email ON users (email);   -- 假裝成功
SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;

DROP INDEX CONCURRENTLY uq_users_email;
DELETE FROM users a USING users b WHERE a.email = b.email AND a.id > b.id;
CREATE UNIQUE INDEX CONCURRENTLY uq_users_email ON users (email);
ALTER TABLE users ADD CONSTRAINT uq_users_email UNIQUE USING INDEX uq_users_email;
```

**清理**

```bash
docker rm -f lab-locks
```

## 自我檢查

**知識**

- 一句只要 1 毫秒的 `ALTER TABLE ... ADD COLUMN`，為什麼能讓整個服務停住 10 分鐘？
- `lock_timeout` 對一般 `ALTER TABLE` 要設短，對 `CREATE INDEX CONCURRENTLY` 卻要設 0，差別在哪？
- 死結日誌裡的兩句 SQL，為什麼通常不是「造成問題的第一句」？

**技能**

- 為既有的 `orders` 加一個必填的 `tenant_id`，並加外鍵指向 `tenants`，寫出每一步的 SQL、拿什麼鎖、哪幾步要分開部署
- 寫一支可以放進 CI 的檢查：Migration 跑完後，只要資料庫有無效索引就讓 Pipeline 失敗

**情境**

- 尖峰時段 API 大量逾時，資料庫 CPU 只有 10%，`pg_stat_activity` 有 80 條連線在 `Lock/relation`，寫出前 5 分鐘的處置順序，以及事後要補的設定

## 重點整理

- **先分清楚是慢還是在等**：`wait_event_type = 'Lock'` 就不要再加索引，用 `pg_blocking_pids` 往上找到源頭，`idle in transaction` 要用 `pg_terminate_backend`
- **逾時設在角色上**：`idle_in_transaction_session_timeout` 防長交易，DDL 用 `lock_timeout` 加重試，死結靠固定取鎖順序與重試整個交易
- **DDL 看它做了什麼**：只改目錄的可以直接跑，要掃描的拆成 `NOT VALID` 加 `VALIDATE`，建索引用 `CONCURRENTLY` 並檢查無效索引，要重寫的走 Expand-and-Contract

參考：[Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html)、[ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)、[CREATE INDEX](https://www.postgresql.org/docs/current/sql-createindex.html)、[Client Connection Defaults](https://www.postgresql.org/docs/current/runtime-config-client.html)、[Npgsql EF Core Indexes](https://www.npgsql.org/efcore/modeling/indexes.html)

資料庫這一層到這裡告一段落，[下一篇](/posts/kubernetes-cluster/)往上走到 Kubernetes，看這些服務怎麼被編排起來
