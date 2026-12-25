---
title: PostgreSQL 核心架構與記憶體調優：shared_buffers、MVCC 到 WAL
description: "PostgreSQL 調校最常碰的三件事：記憶體參數、MVCC 與 Vacuum、WAL 與 Checkpoint，這篇從行程與記憶體架構講起，拆解 work_mem 的 OOM 陷阱、Dead Tuple 與膨脹、XID Wraparound、Checkpoint 調校與 WAL 歸檔，最後用 Lab 親手製造膨脹再用 pg_repack 收回來"
pubDate: 2026-11-06
tags: [postgresql, database, performance]
series: architect-handbook
draft: true
seriesOrder: 7
---

Henry 的 .NET 服務幾乎都跑在 PostgreSQL 上，最常被叫起來處理的事故不是 SQL 寫錯，而是「資料庫突然變慢」：表膨脹到原本的三倍、某個報表把主機推進 OOM、`pg_wal` 把磁碟塞滿，這些問題的根源都在 PostgreSQL 的三個核心：記憶體、MVCC、WAL

範例以 PostgreSQL 17（Ubuntu 24.04 + PGDG 官方套件庫）為主，和 16、18、19 有差異的地方會另外標註，跑在容器或 RDS、Cloud SQL 這類代管服務上，原理相同，但改參數的地方和記憶體怎麼算都不一樣，先看下面的對照表

## What：一個連線一個行程

PostgreSQL 是 Process-per-connection：主行程 postmaster 監聽 5432，每來一個客戶端就 fork 一個專屬的 backend 行程，所以 PostgreSQL 的連線很貴，高併發一定要搭連線池（PgBouncer 在 [連線池與分區表](/posts/postgresql-connections-partitioning/) 細講），Npgsql 自己也有客戶端連線池，`Max Pool Size` 乘上服務的實例數，就是你可能開到資料庫的連線上限

<figure class="diagram" tabindex="0">
  <img src="/diagrams/postgresql-memory-tuning/process-memory.svg" alt="PostgreSQL 行程與記憶體架構：客戶端連到 postmaster，postmaster 為每個連線 fork 一個 backend 行程，backend 各自有 work_mem 等私有記憶體，共用 shared_buffers 與 WAL buffers，背景行程 checkpointer、background writer、walwriter、autovacuum 負責把資料寫回資料檔與 WAL 檔並清理 Dead Tuple，archiver 把寫滿的 WAL 段檔歸檔" width="600" height="440" loading="lazy" decoding="async">
  <figcaption>私有記憶體跟著連線數放大，共享記憶體啟動時配置一次</figcaption>
</figure>

| 背景行程 | 職責 | 相關參數 |
| --- | --- | --- |
| checkpointer | 定期把 shared_buffers 的髒頁全部寫回資料檔，建立 Checkpoint | `checkpoint_timeout`、`max_wal_size` |
| background writer | 平時少量持續寫出髒頁，讓 backend 不必自己寫磁碟 | `bgwriter_delay`、`bgwriter_lru_maxpages` |
| walwriter | 定期把 WAL buffers 寫入 WAL 檔 | `wal_writer_delay` |
| autovacuum launcher / workers | 挑出需要 VACUUM / ANALYZE 的表並派工 | `autovacuum_max_workers`、`autovacuum_naptime` |
| archiver | 把寫滿的 WAL 段檔歸檔 | `archive_mode`、`archive_command` |
| walsender / walreceiver | 主從複寫時傳送與接收 WAL | `max_wal_senders` |

PostgreSQL 15 拿掉了獨立的 stats collector 行程，統計資訊改存在共享記憶體，PostgreSQL 18 引入非同步 I/O（`io_method`，預設用 I/O worker 行程），所以 18 版 `ps` 會多看到 io worker

```bash
ps -ef --forest | grep [p]ostgres
```

| 記憶體類型 | 配置時機 | 代表參數 | 估算方式 |
| --- | --- | --- | --- |
| 共享記憶體 | 啟動時一次配置 | `shared_buffers`、`wal_buffers` | 固定值 |
| 每連線私有 | 查詢執行時按需配置 | `work_mem`、`temp_buffers` | 連線數 × 排序或雜湊節點數 × 單位大小 |
| 維護作業 | VACUUM、CREATE INDEX 時 | `maintenance_work_mem`、`autovacuum_work_mem` | 同時執行的維護作業數 × 單位大小 |
| OS Page Cache | Linux 核心管理 | （間接）`effective_cache_size` | 剩下的實體記憶體 |

讀資料會經過**兩層快取**：先找 `shared_buffers`，沒有再向作業系統 `read()`，作業系統可能直接從 Page Cache 回傳，所以 `shared_buffers` 不建議超過實體記憶體一半，兩層快取會重複存同樣的資料頁

## How：四個記憶體參數

**shared_buffers：資料頁的共享快取**

- **作用**：快取表與索引的 8KB 資料頁，所有 backend 共用
- **預設**：`128MB`，對任何正式環境都太小
- **建議起點**：專用主機實體記憶體的 **25%**，超過 40% 通常沒有額外好處
- **修改要重啟**

```sql
-- 快取命中率，OLTP 通常應高於 99%
SELECT datname,
       blks_hit,
       blks_read,
       round(blks_hit * 100.0 / nullif(blks_hit + blks_read, 0), 2) AS hit_ratio
FROM pg_stat_database
WHERE datname = current_database();
```

想知道 shared_buffers 裡裝了哪些表，用內建的 `pg_buffercache`：

```sql
CREATE EXTENSION IF NOT EXISTS pg_buffercache;

SELECT c.relname,
       count(*) AS buffers,
       pg_size_pretty(count(*) * 8192) AS cached_size
FROM pg_buffercache b
JOIN pg_class c ON b.relfilenode = pg_relation_filenode(c.oid)
WHERE b.reldatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
GROUP BY c.relname
ORDER BY buffers DESC
LIMIT 10;
```

> shared_buffers 到數十 GB 時，開 Linux Huge Pages 能降低頁表開銷和 TLB Miss，PostgreSQL 預設 `huge_pages = try`，但作業系統要先設 `vm.nr_hugepages`，PostgreSQL 15 起可以在服務停止時用 `postgres ... -C shared_memory_size_in_huge_pages` 算出需要的頁數

**effective_cache_size：只是提示**

告訴規劃器「OS 加 shared_buffers 大概能快取多少」，影響它要不要選 Index Scan，**不會配置任何記憶體**，設錯也不會 OOM，建議實體記憶體的 50%–75%

**work_mem：最容易踩雷**

- **作用**：每個排序（ORDER BY、DISTINCT、Merge Join）或雜湊（Hash Join、Hash Aggregate）**節點**溢出到暫存檔前能用的上限
- **預設**：`4MB`
- **關鍵陷阱**：不是每個連線的上限，而是**每個連線、每個節點**各自的上限，並行查詢的每個 worker 也各自算
- **雜湊節點更多**：實際上限是 `work_mem × hash_mem_multiplier`，15 起預設 `2.0`

算一下最壞情境：`max_connections = 200`、每個複雜查詢約 4 個排序或雜湊節點、`work_mem = 64MB`，就是 200 × 4 × 64MB ≈ 50GB，雜湊節點還要再乘倍數，16GB 的主機直接觸發 OOM Killer

**調校策略：全域保守、局部放大**

1. 全域維持 `16MB`–`32MB`，並用上面的公式驗算過
2. 用 `EXPLAIN (ANALYZE)` 找出 `Sort Method: external merge  Disk:` 的查詢，代表排序溢出到磁碟
3. 只針對需要的情境調高

```sql
-- 報表帳號調高
ALTER ROLE report_user SET work_mem = '256MB';

-- 只在單一交易調高
BEGIN;
SET LOCAL work_mem = '512MB';
SELECT customer_id, sum(amount) FROM orders GROUP BY customer_id ORDER BY 2 DESC;
COMMIT;

-- 暫存檔用量持續成長，代表 work_mem 不夠的查詢很多
SELECT datname, temp_files, pg_size_pretty(temp_bytes) AS temp_size
FROM pg_stat_database
WHERE datname = current_database();
```

再搭配 `log_temp_files = 0`，日誌會直接記下是哪一條 SQL 溢出

**maintenance_work_mem 與 autovacuum_work_mem**

- **maintenance_work_mem**（預設 `64MB`）：VACUUM、CREATE INDEX、ADD FOREIGN KEY 用，同時跑的維護作業通常很少，可以大膽設到 `1GB` 左右
- **autovacuum_work_mem**（預設 `-1` 沿用上面）：每個 autovacuum worker 各自用，總量是 worker 數 × 單位大小，建議獨立設定

PostgreSQL 17 把 VACUUM 記錄 Dead Tuple 的結構改成更省記憶體的 TID Store，過去「最多只能用 1GB 記 Dead Tuple」的限制也取消了，大表在 16 以前可能要多輪掃描索引，17 之後效率明顯提升

**wal_buffers**

預設 `-1`，自動設為 shared_buffers 的 1/32，最小 64kB、最大一個 WAL 段（通常 16MB），絕大多數維持預設，高寫入、大量併發 COMMIT 的系統可以試 `64MB`，修改要重啟

**參考配置：16GB 專用 OLTP 主機**

| 參數 | 預設 | 建議 | 說明 |
| --- | --- | --- | --- |
| `shared_buffers` | 128MB | `4GB` | 25%，要重啟 |
| `effective_cache_size` | 4GB | `12GB` | 75%，只給規劃器參考 |
| `work_mem` | 4MB | `16MB` | 搭配 `max_connections = 100`（預設值）與連線池 |
| `maintenance_work_mem` | 64MB | `1GB` | 加速建索引與手動 VACUUM |
| `autovacuum_work_mem` | -1 | `512MB` | × 3 個 worker ≈ 1.5GB |
| `wal_buffers` | -1 | `-1` | 自動計算 |
| `huge_pages` | try | `try` | OS 要配置 `vm.nr_hugepages` |

用前面的公式驗算：100 × 4 × 16MB = 6.25GB，加上 shared_buffers 4GB、autovacuum 1.5GB 與一個手動維護作業 1GB，約 12.75GB，放得進 16GB，但雜湊節點多時 work_mem 這塊會翻倍，所以前面仍要用 PgBouncer 把同時執行的連線壓在二、三十條

PGDG 套件預設會載入 `/etc/postgresql/17/main/conf.d/`，調校值寫成獨立檔案，比對起來很清楚，但 [大版本升級](/posts/postgresql-ha-dr/) 時要記得自己複製過去：

```ini
# /etc/postgresql/17/main/conf.d/10-memory.conf
shared_buffers = 4GB
effective_cache_size = 12GB
work_mem = 16MB
maintenance_work_mem = 1GB
autovacuum_work_mem = 512MB
log_temp_files = 0
```

```sql
-- 目前值、單位、要不要重啟、設定來自哪個檔案
SELECT name, setting, unit, context, sourcefile
FROM pg_settings
WHERE name IN ('shared_buffers', 'work_mem', 'maintenance_work_mem', 'wal_buffers', 'effective_cache_size');

-- context = postmaster 要重啟，sighup 只要 reload
SELECT pg_reload_conf();
```

`conf.d/` 很適合交給 Ansible 管（見 [Terraform × Ansible](/posts/terraform-ansible-iac/)），另外 `ALTER SYSTEM SET` 會寫進 `postgresql.auto.conf` 並**覆蓋**一般設定檔，團隊要約定只用其中一種，不然排查時會找不到真正生效的來源

**不是專用 VM 的時候**

上面的檔案路徑與比例都假設一台自己管理的專用主機，容器和代管服務要換一套做法，另外兩篇 PostgreSQL（[高可用](/posts/postgresql-ha-dr/)、[效能調優](/posts/postgresql-performance/)）的指令也適用這張表：

| 項目 | 自管 VM | 容器（Docker、K8s） | 代管（RDS、Cloud SQL 等） |
| --- | --- | --- | --- |
| 參數在哪改 | `conf.d/*.conf` | `-c` 啟動參數或掛載設定檔 | 參數群組、Database Flags |
| 記憶體以誰為準 | 主機實體記憶體 | **容器的記憶體上限** | 執行個體規格，已有預設值 |
| 裝擴充 | `apt install` | 換成含擴充的映像檔 | 只能用供應商清單裡的 |
| WAL 歸檔與備份 | 自己設 `archive_command` | 自己設，或交給 Operator | 供應商負責，你設保留天數 |
| 主機指令（`ps`、`tail` 日誌） | 可以 | `docker exec`、`docker logs` | 沒有，改看主控台或 SQL |

判斷順序是先問這台機器的**記憶體上限由誰決定**，再照那個數字套 25% 的公式

**容器：兩個上限都要自己設**

- **記憶體上限**：PostgreSQL 不會看 cgroup，`free` 與 `/proc/meminfo` 顯示的也是主機的量，照主機算就會超過，限制 512MB 的容器設 `shared_buffers=1GB`，**啟動時一切正常**，因為共享記憶體用到才算，等資料頁真的填滿，核心就砍掉行程，整個資料庫跟著重啟，做當機復原時又被砍一次，容器直接退出，所以要用**容器上限**的 25% 當 `shared_buffers`，並留空間給 `work_mem`
- **`/dev/shm`**：Docker 預設只有 64MB，並行查詢的 Hash Join 靠它共享資料，不夠時查詢會失敗：

```txt
ERROR:  could not resize shared memory segment "/PostgreSQL.4206013572" to 16777216 bytes: No space left on device
```

```bash
docker run --memory=4g --shm-size=1g postgres:17 -c shared_buffers=1GB -c work_mem=16MB
```

這個錯誤不是磁碟滿了，也常常只在 `work_mem` 調大之後才出現，Kubernetes 沒有 `--shm-size`，要掛一個放在記憶體的 `emptyDir`，用掉的量會[算進容器的記憶體上限](https://kubernetes.io/docs/reference/storage/volume-types/)：

```yaml
spec:
  containers:
    - name: postgres
      resources:
        limits: {memory: 4Gi}
      volumeMounts:
        - {name: dshm, mountPath: /dev/shm}
  volumes:
    - name: dshm
      emptyDir: {medium: Memory, sizeLimit: 1Gi}
```

**代管服務：從預設值開始改**

- **先看現在是多少**：供應商已經依規格調過，例如 Cloud SQL 的 [`shared_buffers` 預設是記憶體的三分之一](https://docs.cloud.google.com/sql/docs/postgres/flags)（2026 年 12 月查證），不要直接套 25% 往下改，用 `pg_settings` 查完再決定
- **RDS 的預設參數群組不能改**：要先建自訂的[參數群組](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.PostgreSQL.CommonDBATasks.Parameters.html)再套用，`shared_buffers`、`max_connections` 是靜態參數，改完要重啟，設太高執行個體會起不來
- **還是要你自己做的**：`ALTER ROLE ... SET work_mem`、單表的 Auto-Vacuum 設定、長交易與廢棄 Slot 的監控，都是 SQL 層級，和自管完全一樣
- **`pg_repack` 要先查清單**：它需要伺服器端擴充，RDS 用 `SHOW rds.extensions;` 看有沒有，[用戶端工具](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.PostgreSQL.CommonDBATasks.pg_repack.html)在自己的機器上執行，版本要和伺服器端一致，並加 `-k` 跳過超級使用者檢查

## What：MVCC，讀不擋寫、寫不擋讀

如果讀寫共用同一份資料，讀要等寫、寫要等讀，高併發下大量互相阻塞，MVCC 讓每筆資料保留多個版本：寫入者建立新版本，讀取者看自己快照裡該看到的版本，預設的 Read Committed 每個語句取一次快照，Repeatable Read 以上才是整個交易共用一個

每一列都藏著隱藏欄位：

- **`xmin`**：建立這個版本的交易 ID（XID）
- **`xmax`**：刪除或更新掉這個版本的交易 ID，0 代表仍有效
- **`ctid`**：這個版本的實體位置（頁碼, 頁內序號）

```sql
SELECT ctid, xmin, xmax, id, status FROM orders WHERE id = 1;
--  ctid  | xmin | xmax | id | status
-- (0,1)  | 1001 |    0 |  1 | NEW

UPDATE orders SET status = 'PAID' WHERE id = 1;

SELECT ctid, xmin, xmax, id, status FROM orders WHERE id = 1;
--  ctid       | xmin | xmax | id | status
-- (16393,12)  | 1002 |    0 |  1 | PAID      ← 新版本在新位置，舊的 (0,1) 變成 Dead Tuple
```

ctid 和 XID 的數字只是示意，實際依環境而定

**UPDATE 的真相是標記死亡加寫入新版本**

交易 1002 執行 UPDATE：先把舊版本 (0,1) 的 `xmax` 設為 1002，再寫入新版本，`xmin` = 1002，這時同時進行的交易 1003 讀 id = 1，因為在它的快照裡 1002 還沒提交，所以看到的是舊版本 NEW，1002 提交後，舊版本對所有新交易都不可見，成為 Dead Tuple，在 VACUUM 回收前一直佔著空間

可見性的核心規則：一個版本對某個快照可見，當且僅當 **`xmin` 已提交且在快照之前**，並且 **`xmax` 為空、未提交、或在快照之後**

**HOT Update：減少索引膨脹**

- **一般 UPDATE**：新版本出現時，**所有索引**都要新增一筆指向新位置，索引跟著膨脹
- **HOT（Heap-Only Tuple）**：更新的欄位都**沒被任何索引使用**（16 起 BRIN 索引不算），且**同一頁還有空間**，新版本直接放同一頁，索引不用動
- **提高 HOT 比例**：不要對頻繁更新的欄位（`updated_at`、`view_count`）建不必要的索引，並對更新頻繁的表調低 `fillfactor`

```sql
ALTER TABLE orders SET (fillfactor = 85);   -- 只影響之後寫入的頁

SELECT relname, n_tup_upd, n_tup_hot_upd,
       round(n_tup_hot_upd * 100.0 / nullif(n_tup_upd, 0), 1) AS hot_ratio
FROM pg_stat_user_tables
ORDER BY n_tup_upd DESC
LIMIT 10;
```

讀寫互不阻擋，不代表兩個寫入不會互相蓋掉：兩個人先後讀到庫存 10，各自算完再寫回 9，就少扣了一次，這要靠應用程式比對版本才擋得住，完整做法見 [Aggregate 設計的樂觀並行控制](/posts/ddd-aggregate-design/)

EF Core 用 `[ConcurrencyCheck]` 或 RowVersion 時，常見的做法是在 PostgreSQL 上對應 `xmin` 這個系統欄位，Npgsql 的 EF Core Provider 有直接支援，不需要額外加一個會被頻繁更新的版本欄位

## How：VACUUM 與 ANALYZE

VACUUM 做的事：

1. **找 Dead Tuple**：掃描資料頁，找出對所有交易都不可見的版本
2. **清索引**：從所有索引移除指向它們的項目
3. **登記空間**：寫進 Free Space Map，之後的寫入可以重用
4. **更新 Visibility Map**：讓 Index-Only Scan 能跳過全部可見的頁
5. **凍結**：把夠老的 Tuple 標記為永遠可見，防止 XID Wraparound
6. **截斷尾端**：只有表尾端整頁是空的，才會把空間還給作業系統

| 比較 | VACUUM | VACUUM FULL | pg_repack |
| --- | --- | --- | --- |
| 鎖定 | SHARE UPDATE EXCLUSIVE，不擋讀寫 | ACCESS EXCLUSIVE，連 SELECT 都擋 | 只在開始與結束短暫取得 ACCESS EXCLUSIVE |
| 檔案大小 | 通常不縮小 | 重寫整張表，縮到最小 | 重建整張表，縮到最小 |
| 額外磁碟 | 幾乎不需要 | 約等於表 + 索引 | 約為表 + 索引的 2 倍 |
| 適用 | 日常維護 | 維護窗口內的小表 | 生產環境線上重整大表 |

PostgreSQL 19 起內建 `REPACK (CONCURRENTLY)`，同樣只在最後交換檔案時短暫取得 ACCESS EXCLUSIVE，不必另裝擴充套件

> 不要在上班時間對大表下 `VACUUM FULL`，它取得 ACCESS EXCLUSIVE 鎖，所有查詢都排隊，排在後面的請求又擋住更多請求，連線池很快塞滿，整個服務停擺

ANALYZE 則是抽樣資料，把值分佈、常見值、NULL 比例寫進 `pg_statistic` 給規劃器估算列數，抽樣精細度由 `default_statistics_target`（預設 100）控制，大量匯入或刪除後，**立刻手動 ANALYZE**，不要等 Auto-Vacuum

```sql
VACUUM (VERBOSE, ANALYZE) orders;
ANALYZE orders;
ALTER TABLE orders ALTER COLUMN status SET STATISTICS 500;   -- 分佈極不平均的欄位單獨調高
```

## How：Auto-Vacuum 與 XID Wraparound

launcher 每隔 `autovacuum_naptime`（預設 1 分鐘）檢查一輪：

- **VACUUM 觸發**：Dead Tuple > `autovacuum_vacuum_threshold`（50）+ `autovacuum_vacuum_scale_factor`（0.2）× 列數，18 起多了上限 `autovacuum_vacuum_max_threshold`（預設 1 億）
- **INSERT 觸發**（13 起）：新增列數 > `autovacuum_vacuum_insert_threshold`（1000）+ `autovacuum_vacuum_insert_scale_factor`（0.2）× 列數
- **ANALYZE 觸發**：變動列數 > `autovacuum_analyze_threshold`（50）+ `autovacuum_analyze_scale_factor`（0.1）× 列數
- **強制觸發**：距離 Wraparound 超過 `autovacuum_freeze_max_age`，即使 autovacuum 被關掉也會跑

**預設值對大表太保守**

`scale_factor = 0.2` 代表 1 億列的表要累積 **2,000 萬個 Dead Tuple** 才觸發，這時表已經嚴重膨脹，一次要清的量也大到要跑好幾個小時，解法是對大表個別設定：

```sql
-- 大表把比例調低，1 億列約 101 萬個 Dead Tuple 就觸發
ALTER TABLE orders SET (
  autovacuum_vacuum_scale_factor = 0.01,
  autovacuum_vacuum_threshold = 10000,
  autovacuum_analyze_scale_factor = 0.02
);

SELECT relname, reloptions FROM pg_class WHERE reloptions IS NOT NULL;
```

**讓 Auto-Vacuum 跑快一點**

Auto-Vacuum 用成本節流：每做一定量 I/O 就休息一下，避免影響線上查詢

| 參數 | 預設 | 建議 |
| --- | --- | --- |
| `autovacuum_max_workers` | 3 | 表很多可以加到 5–6（要重啟，18 起在 `autovacuum_worker_slots` 範圍內 reload 即可） |
| `autovacuum_vacuum_cost_limit` | -1（沿用 `vacuum_cost_limit` = 200） | SSD 可調到 1000–2000，注意這是**所有 worker 共用**的總預算 |
| `autovacuum_vacuum_cost_delay` | 2ms（12 起，之前 20ms） | 通常維持預設 |
| `log_autovacuum_min_duration` | 10min（15 起） | 調成 `1s` 之類，觀察每次耗時與成果 |

> 常見誤區：「Auto-Vacuum 吃資源，所以關掉」，關掉之後 Dead Tuple 越積越多，膨脹讓查詢變慢、XID 逼近 Wraparound，最後資料庫被迫停止寫入，正確做法永遠是**讓它更積極、更頻繁、每次做少一點**

**XID Wraparound：定時炸彈**

- **XID 是 32 位元**：可比較的「過去」與「未來」各約 21 億個
- **凍結**：Tuple 的 xmin 老到快超出範圍，會被誤判成未來的交易而突然消失，所以 VACUUM 要把夠老的 Tuple 凍結
- **強制 VACUUM**：最老的未凍結 XID 年齡超過 `autovacuum_freeze_max_age`（預設 2 億），系統強制發動 anti-wraparound VACUUM
- **最後防線**：持續無法凍結而逼近極限，PostgreSQL 會警告，最後**拒絕分配新的 XID，資料庫無法寫入**，14 起有 `vacuum_failsafe_age`（預設 16 億）緊急機制，跳過非必要工作全速凍結

```sql
-- 各資料庫距離 Wraparound 的年齡，超過 10 億就該警覺
SELECT datname, age(datfrozenxid) AS xid_age
FROM pg_database
ORDER BY xid_age DESC;

-- 最需要凍結的表
SELECT c.oid::regclass AS table_name, age(c.relfrozenxid) AS xid_age,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS size
FROM pg_class c
WHERE c.relkind IN ('r', 'm', 't')
ORDER BY age(c.relfrozenxid) DESC
LIMIT 10;
```

**Vacuum 為什麼清不掉：四大兇手**

VACUUM 只能回收對**所有**仍在執行的交易都不可見的 Dead Tuple，只要有一個很老的快照還活著，之後產生的 Dead Tuple 全都清不掉

| 兇手 | 怎麼確認 | 處理 |
| --- | --- | --- |
| 長時間交易 | `pg_stat_activity.xact_start` | 優化或終止 |
| `idle in transaction` | `pg_stat_activity.state` | 設 `idle_in_transaction_session_timeout`，修正忘記 COMMIT 的程式 |
| 廢棄的 Replication Slot | `pg_replication_slots.active = false` | 確認不用後 `pg_drop_replication_slot()` |
| 未完成的兩階段提交 | `pg_prepared_xacts` | `COMMIT PREPARED` 或 `ROLLBACK PREPARED` |

`idle in transaction` 在 .NET 專案裡最常見的成因，是開了 `BeginTransactionAsync()` 之後在交易裡呼叫外部 API 或做很久的運算，規矩是交易內只碰資料庫，外部呼叫一律移到交易外，需要一致性就用 [Outbox](/posts/ddd-domain-event-outbox/)

```sql
-- 擋住回收的連線：持有最老的快照，或持有最老的交易 ID
-- 寫過資料的 idle in transaction 通常只有 backend_xid，backend_xmin 是 NULL
SELECT pid, usename, state, backend_xmin, backend_xid,
       now() - xact_start AS xact_duration,
       left(query, 80) AS query
FROM pg_stat_activity
WHERE backend_xmin IS NOT NULL OR backend_xid IS NOT NULL
ORDER BY greatest(age(backend_xmin), age(backend_xid)) DESC
LIMIT 5;

-- 正在跑的查詢先 cancel，idle in transaction 沒有查詢可取消，要用 terminate
SELECT pg_cancel_backend(12345);
SELECT pg_terminate_backend(12345);
```

主從架構下，備庫開了 `hot_standby_feedback = on`，備庫上的長查詢也會擋住主庫回收，排查時別忘了看備庫

## How：膨脹偵測與 pg_repack

膨脹就是表或索引的實體大小遠大於有效資料需要的空間，Seq Scan 要讀更多頁、快取命中率下降、備份變大變慢，成因幾乎都是 Dead Tuple 產生速度大於回收速度，或曾經有長交易讓 Vacuum 長期回收不了

```sql
-- 方法一：快速篩選（統計值，非精確）
SELECT relname, n_live_tup, n_dead_tup,
       round(n_dead_tup * 100.0 / nullif(n_live_tup + n_dead_tup, 0), 1) AS dead_pct,
       last_vacuum, last_autovacuum
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC
LIMIT 10;

-- 方法二：pgstattuple 精確量測（完整掃描，大表離峰執行）
CREATE EXTENSION IF NOT EXISTS pgstattuple;
SELECT table_len, tuple_percent, dead_tuple_percent, free_percent
FROM pgstattuple('orders');

-- 大表用近似版
SELECT * FROM pgstattuple_approx('orders');

-- 索引膨脹：avg_leaf_density 越低越膨脹（B-Tree 新建約 90%）
SELECT avg_leaf_density, leaf_fragmentation FROM pgstatindex('orders_pkey');
```

`dead_tuple_percent` 高代表 Vacuum 跟不上，`dead_tuple_percent` 低但 `free_percent` 很高，代表已經回收但沒還給作業系統，這種虛胖只有重建才能縮小

**pg_repack 的六個步驟**

1. **建 log 表與觸發器**：記錄重整期間的變更
2. **建新表**：複製現有資料
3. **重建索引**：在新表上建所有索引
4. **套用變更**：把 log 表累積的變更套上去
5. **交換**：短暫取得排他鎖，交換新舊表的檔案
6. **清理**：刪除舊表與觸發器

**使用前提**（代管服務先確認擴充清單裡有它）

- **要有 Primary Key 或非 NULL 的 Unique Index**
- **要有額外磁碟空間**：約為表加索引的 2 倍
- **伺服器端擴充套件與客戶端工具版本要一致**
- **開始與結束會短暫鎖表**：有長交易佔著時會等待，超過 `--wait-timeout`（預設 60 秒）會取消擋路的查詢，再等不到就直接中斷那些連線，不想動到業務連線要加 `--no-kill-backend`，逾時改為跳過這張表
- **選在離峰**：大量寫入會讓 log 表一直變長

```bash
sudo apt install -y postgresql-17-repack
sudo -u postgres psql -d appdb -c 'CREATE EXTENSION IF NOT EXISTS pg_repack;'

sudo -u postgres pg_repack -d appdb -t public.orders --wait-timeout=60 --no-kill-backend    # 重整表與索引
sudo -u postgres pg_repack -d appdb -t public.orders --only-indexes                           # 只重建索引
```

只有索引膨脹時，也可以用 PostgreSQL 12 起內建的 `REINDEX INDEX CONCURRENTLY orders_pkey;`

## How：WAL、LSN 與 Full Page Writes

每次 COMMIT 都把散落各處的資料頁立刻寫回，隨機 I/O 會讓效能崩潰，不寫回又怕斷電遺失，WAL 的解法是：先把「做了什麼修改」**循序**寫進日誌並落盤，資料頁晚點再寫，當機重啟時從上一個 Checkpoint 重播 WAL 就能恢復一致

**寫入路徑**

1. **改資料頁**：backend 在 shared_buffers 裡修改，頁變成 Dirty
2. **寫 WAL record**：寫進 WAL buffers
3. **COMMIT 時 flush**：WAL fsync 到 `pg_wal`，然後才回應 COMMIT 成功
4. **資料頁稍後寫回**：由 background writer 或 checkpointer 寫回資料檔

核心原則：資料頁寫回磁碟之前，描述該修改的 WAL **一定**已經先落盤，這就是 Write-Ahead 的由來

**LSN：WAL 裡的座標**

- **格式**：WAL 裡的位元組位置，例如 `0/3A0001B8`
- **段檔**：預設 16MB，放在 `pg_wal/`，檔名如 `00000001000000000000003A`（時間軸 + 邏輯檔號 + 段號）
- **用途**：複寫延遲、PITR 目標點、Replication Slot 保留量都以 LSN 計算

```sql
SELECT pg_current_wal_lsn();
SELECT pg_walfile_name(pg_current_wal_lsn());
SELECT pg_size_pretty(pg_wal_lsn_diff('0/5000000', '0/3000000'));
```

**Full Page Writes**

- **頁撕裂**：OS 與磁碟的寫入單位（常見 4KB）比資料頁（8KB）小，斷電可能只寫了一半
- **`full_page_writes = on`**（預設，**請勿關閉**）：每次 Checkpoint 後，某頁第一次被修改時，把整頁內容寫進 WAL，復原時以此為基準
- **副作用**：Checkpoint 越頻繁，「第一次修改」越多，WAL 量越大，這是 Checkpoint 不宜太頻繁的主因
- **壓縮**：`wal_compression`（15 起支援 `lz4`、`zstd`）用少量 CPU 換 WAL 量下降

**synchronous_commit**

| 設定 | COMMIT 回應前的保證 | 適用 |
| --- | --- | --- |
| `on`（預設） | 本機 WAL 已落盤，有同步備庫時備庫也已落盤 | 一般交易資料 |
| `off` | WAL 只寫到記憶體，當機可能遺失最後幾百毫秒的交易，但**不會**損毀資料 | 可容忍少量遺失的日誌、統計類寫入 |
| `remote_apply` | 同步備庫已重放完成，比 `on` 更強（`remote_write`、`local` 則比 `on` 弱，見 [下一篇](/posts/postgresql-ha-dr/)） | 讀寫分離需要強一致 |

`synchronous_commit` 可以在 Session 或交易層級設，只對特定寫入放寬，比全域關閉安全得多

## How：Checkpoint 調校與 WAL 歸檔

Checkpoint 做三件事：把所有髒頁寫回並 fsync、在 WAL 寫入 Checkpoint 記錄（之後當機只需從這裡重播）、回收不再需要的 WAL 段檔，觸發條件是經過 `checkpoint_timeout`（預設 5min）、WAL 累積接近 `max_wal_size`（預設 1GB），或手動 `CHECKPOINT`

| 參數 | 預設 | 建議 |
| --- | --- | --- |
| `checkpoint_timeout` | 5min | 15–30min，減少 Full Page Image，代價是當機後復原變長 |
| `max_wal_size` | 1GB | 依尖峰寫入量調到 4–16GB，讓 Checkpoint 主要由時間觸發 |
| `min_wal_size` | 80MB | 保留可重用的段檔 |
| `checkpoint_completion_target` | 0.9（14 起） | 維持預設，把寫回平均分散到 90% 的間隔內 |
| `log_checkpoints` | on（15 起） | 保持開啟 |

> 日誌出現 `checkpoints are occurring too frequently (N seconds apart)`，代表 WAL 量在 `checkpoint_warning`（預設 30 秒）內就撐爆 `max_wal_size`，Checkpoint 是被迫觸發的，HINT 會建議調大 `max_wal_size`，這通常就是正解，調大後記得確認 `pg_wal` 所在的磁碟夠大

PostgreSQL 17 把 Checkpoint 統計從 `pg_stat_bgwriter` 拆到新的 `pg_stat_checkpointer`，16 以前都在 `pg_stat_bgwriter`（欄位如 `checkpoints_timed`、`checkpoints_req`），16 新增的 `pg_stat_io` 可以依行程類型看 I/O 細節

```sql
-- PostgreSQL 17 以上
SELECT num_timed, num_requested, buffers_written,
       round(write_time / 1000) AS write_sec,
       round(sync_time / 1000) AS sync_sec
FROM pg_stat_checkpointer;
-- num_requested 遠大於 num_timed：多半被 WAL 量逼出來，該調大 max_wal_size

-- 哪類行程在寫資料頁（16 以上）
SELECT backend_type, object, context, writes, fsyncs
FROM pg_stat_io
WHERE writes > 0
ORDER BY writes DESC;
```

`pg_stat_io` 顯示 `client backend` 自己寫了大量資料頁，代表 background writer 跟不上，backend 被迫在查詢路徑上寫磁碟，可以考慮調高 `bgwriter_lru_maxpages`

**WAL 歸檔：PITR 的前提**

段檔寫滿或 `archive_timeout` 到期，archiver 執行 `archive_command`，回傳 0 才標記為已歸檔、段檔才能回收，回傳非 0 就保留並重試

```ini
# /etc/postgresql/17/main/conf.d/20-archive.conf
wal_level = replica          # 預設就是 replica，歸檔與複寫的最低要求
archive_mode = on            # 要重啟
archive_command = 'test ! -f /var/lib/postgresql/wal_archive/%f && cp %p /var/lib/postgresql/wal_archive/%f'
archive_timeout = 300        # 寫入量低時，最多每 5 分鐘也強制切換段檔
```

- **`%p` 與 `%f`**：段檔路徑與檔名，`test ! -f` 避免覆蓋已存在的歸檔
- **`archive_library`**：15 起可載入歸檔模組取代 shell 指令
- **生產環境用專業工具**：pgBackRest 或 WAL-G 會處理壓縮、加密、並行上傳與完整性驗證，單純的 `cp` 不保證檔案已落盤

> 歸檔失敗會塞爆磁碟：archive_command 只要回非 0，段檔就不會回收，`pg_wal` 無限成長直到磁碟寫滿、資料庫停擺，一定要監控 `pg_stat_archiver.failed_count` 和 `pg_wal` 目錄大小，完整備份與 PITR 流程在 [下一篇](/posts/postgresql-ha-dr/)

## Lab：製造膨脹、回收、觀察 WAL

在 Ubuntu 24.04 VM 上：裝 PostgreSQL 17 與 pg_repack、親手製造膨脹、比較 VACUUM 和 pg_repack、量 WAL 產生量並觀察 Checkpoint、開啟 WAL 歸檔

**Step 1：安裝**

```bash
sudo apt install -y postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh    # 加入 PGDG 套件庫
sudo apt install -y postgresql-17 postgresql-17-repack

systemctl status postgresql@17-main --no-pager
sudo -u postgres psql -c 'SELECT version();'
```

**Step 2：測試資料**

```bash
sudo -u postgres createdb labdb
sudo -u postgres psql -d labdb
```

```sql
CREATE EXTENSION pgstattuple;
CREATE EXTENSION pg_repack;

-- 關掉這張表的 autovacuum 方便觀察（實驗後務必恢復）
CREATE TABLE orders (
  id         bigserial PRIMARY KEY,
  status     text NOT NULL,
  amount     numeric(10, 2) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
) WITH (autovacuum_enabled = false);

INSERT INTO orders (status, amount)
SELECT 'NEW', round((random() * 1000)::numeric, 2)
FROM generate_series(1, 1000000);

ANALYZE orders;
SELECT pg_size_pretty(pg_table_size('orders')) AS table_size;   -- 記下基準大小
```

**Step 3：觀察 Dead Tuple**

```sql
SELECT ctid, xmin, xmax, status FROM orders WHERE id = 1;
UPDATE orders SET status = 'PAID';        -- 更新全部 100 萬筆
SELECT ctid, xmin, xmax, status FROM orders WHERE id = 1;   -- ctid 與 xmin 都變了

SELECT n_live_tup, n_dead_tup FROM pg_stat_user_tables WHERE relname = 'orders';
-- n_dead_tup 約 1,000,000（統計值可能延遲幾秒）

SELECT pg_size_pretty(pg_table_size('orders')) AS table_size;   -- 約基準的 2 倍
SELECT dead_tuple_percent, free_percent FROM pgstattuple('orders');   -- dead 約 50%
```

**Step 4：VACUUM vs pg_repack**

```sql
VACUUM (VERBOSE) orders;

SELECT n_dead_tup FROM pg_stat_user_tables WHERE relname = 'orders';   -- 接近 0
SELECT pg_size_pretty(pg_table_size('orders')) AS table_size;          -- 大小幾乎沒變
SELECT dead_tuple_percent, free_percent FROM pgstattuple('orders');
-- dead 接近 0，free 約 50%：空間回收了但沒還給作業系統
\q
```

```bash
sudo -u postgres pg_repack -d labdb -t public.orders
sudo -u postgres psql -d labdb -c "SELECT pg_size_pretty(pg_table_size('orders'));"
# 回到接近 Step 2 的基準值
```

**Step 5：量 WAL 與觀察 Checkpoint**

```sql
SELECT pg_current_wal_lsn() AS lsn_before \gset

UPDATE orders SET status = 'SHIPPED';

SELECT pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), :'lsn_before')) AS wal_generated;
-- 一次全表 UPDATE 的 WAL 量，通常比表本身還大（含 Full Page Image 與索引變更）

SELECT num_timed, num_requested, buffers_written FROM pg_stat_checkpointer;
CHECKPOINT;
SELECT num_timed, num_requested, buffers_written FROM pg_stat_checkpointer;
-- num_requested 加 1，buffers_written 增加
```

```bash
sudo tail -n 5 /var/log/postgresql/postgresql-17-main.log
# LOG:  checkpoint complete: wrote N buffers ...
```

**Step 6：開啟 WAL 歸檔**

```bash
sudo -u postgres mkdir -p /var/lib/postgresql/wal_archive

sudo tee /etc/postgresql/17/main/conf.d/20-archive.conf > /dev/null <<'EOF'
archive_mode = on
archive_command = 'test ! -f /var/lib/postgresql/wal_archive/%f && cp %p /var/lib/postgresql/wal_archive/%f'
EOF

sudo systemctl restart postgresql@17-main
sudo -u postgres psql -c 'SHOW archive_mode;'                   # on
sudo -u postgres psql -c 'SELECT pg_switch_wal();'              # 強制切換段檔觸發歸檔
sudo -u postgres psql -c 'SELECT archived_count, last_archived_wal, failed_count FROM pg_stat_archiver;'
sudo ls -lh /var/lib/postgresql/wal_archive/                     # 出現 16MB 的段檔
```

加分題：把 archive_command 改成會失敗的 `/bin/false`，reload 後多跑幾次 `pg_switch_wal()`，看 `failed_count` 上升、`pg_wal` 持續變大，再改回來

**清理**

```bash
sudo -u postgres dropdb labdb
sudo rm /etc/postgresql/17/main/conf.d/20-archive.conf
sudo systemctl restart postgresql@17-main
sudo rm -rf /var/lib/postgresql/wal_archive
```

## 自我檢查

**知識**

- 32GB 主機設 `max_connections = 500`、`work_mem = 128MB`，平常正常，報表查詢上線後觸發 OOM，說明 work_mem 的實際算法，以及 `hash_mem_multiplier` 扮演的角色
- 為什麼一般 VACUUM 跑完，表的檔案大小通常不會縮小？什麼情況才會縮？
- 一張表的 Dead Tuple 持續增加，日誌顯示 Auto-Vacuum 有在跑，但每次回收不了多少，列出至少三個可能原因與查詢方式

**技能**

- 為一張 5,000 萬列、每天更新約 5% 的表設計 per-table Auto-Vacuum 參數，用 `log_autovacuum_min_duration` 驗證觸發頻率和耗時
- 用 `pg_stat_checkpointer`（16 以前用 `pg_stat_bgwriter`）和日誌判斷一台寫入密集主機的 Checkpoint 是時間還是 WAL 量觸發，提出 `max_wal_size` 建議與磁碟空間估算

**情境**

- 凌晨告警 `age(datfrozenxid)` 超過 15 億，同時發現一個停用多時的邏輯複寫 Slot，和一條 `idle in transaction` 了 3 天的連線，排出處理順序、說明每一步的風險，並設計之後的預防監控

## 重點整理

- **記憶體**：`shared_buffers` 25% 起跳、`effective_cache_size` 50%–75%，`work_mem` 全域保守、局部放大，用 `log_temp_files` 監控溢出，高併發一定要連線池，容器要以容器上限計算並加大 `/dev/shm`
- **MVCC 與 Vacuum**：永遠不關 Auto-Vacuum，大表用 per-table 參數，設 `idle_in_transaction_session_timeout`，監控長交易、廢棄 Slot 和 `age(datfrozenxid)`，線上重整用 `pg_repack` 或 `REINDEX CONCURRENTLY`
- **WAL 與 Checkpoint**：調大 `max_wal_size` 與 `checkpoint_timeout` 讓 Checkpoint 由時間觸發，`full_page_writes` 保持開啟，歸檔用 pgBackRest 或 WAL-G，監控歸檔失敗和 `pg_wal` 容量

參考：[Resource Consumption](https://www.postgresql.org/docs/current/runtime-config-resource.html)、[Routine Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html)、[MVCC](https://www.postgresql.org/docs/current/mvcc.html)、[WAL Configuration](https://www.postgresql.org/docs/current/wal-configuration.html)、[pg_repack](https://reorg.github.io/pg_repack/)

單機的底層搞懂了，[下一篇](/posts/postgresql-ha-dr/)處理另一個問題：機器壞了、資料被誤刪了，怎麼救回來
