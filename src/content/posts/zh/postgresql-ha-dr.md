---
title: PostgreSQL 高可用與災難復原：PITR、Streaming Replication 到 Patroni
description: "資料庫的可靠性只看兩個數字：掉多少資料、多久恢復，這篇整理 PostgreSQL 的三道防線：pg_dump 與 pg_basebackup 備份加 PITR、Streaming 與 Logical Replication、Patroni + etcd 自動 Failover，也比較自架與代管怎麼選、大版本怎麼升級、哪些查詢可以走 Standby，最後用 Docker 演練同步陷阱、誤刪救援與手動 Failover"
pubDate: 2026-11-06
tags: [postgresql, database, high-availability, devops]
series: architect-handbook
draft: true
seriesOrder: 8
---

Henry 遇過最難受的一次事故，不是機器壞掉，而是有人在正式庫跑了一支沒加 `WHERE` 的 `DELETE`，Standby 毫秒內就跟著把資料刪光，那天才真正體會到：**複製不是備份**，HA 解決「機器掛了」，備份加 PITR 解決「人做錯了」，兩者缺一不可

## What：先定義 RPO 與 RTO

- **RPO（Recovery Point Objective）**：最多能接受遺失多久的資料，RPO = 5 分鐘代表災難時最多掉 5 分鐘的交易
- **RTO（Recovery Time Objective）**：從故障到服務恢復最多能等多久，RTO = 1 分鐘代表必須自動切換

「零停機、零掉資料」不是需求，是預算問題，RPO 與 RTO 越接近 0，架構越複雜、成本越高，先和業務方對齊這兩個數字，才能選對方案：

| 方案 | 典型 RPO | 典型 RTO | 複雜度 | 適用 |
| --- | --- | --- | --- | --- |
| 每日 `pg_dump` | 最多 24 小時 | 數小時 | 低 | 小型系統、開發測試 |
| Base Backup + WAL 歸檔 | 數分鐘（看 `archive_timeout`） | 還原加 WAL 重放時間 | 中 | 所有生產環境的底線 |
| 非同步 Streaming Replication | 數秒 | 數分鐘（人工 Promote） | 中 | 讀寫分離、熱備援 |
| 同步複製 + Patroni 自動 Failover | 趨近 0 | 約 30 秒到 1 分鐘 | 高 | 金流、訂單等核心交易 |

RPO 與 RTO 怎麼跟業務方談、跨區域怎麼切換，見 [災難復原](/posts/disaster-recovery/)

**先決定誰來維運**

最後一列的「自動 Failover」不一定要自己架，照本篇後半把 Patroni 建起來，是三台 PostgreSQL、三台 etcd 加上 HAProxy，每一個都要有人升級、監控、半夜處理，動手前先比較三條路：

| 比較 | 自架 Patroni | K8s Operator（如 CloudNativePG） | 代管資料庫（RDS、Cloud SQL 等） |
| --- | --- | --- | --- |
| 半夜誰處理 | 你，含 etcd 與 HAProxy | 你，含叢集與儲存 | 主機與切換歸供應商，查詢與容量仍歸你 |
| 能控制的程度 | 全部 | 參數與擴充大多可控 | 只有供應商開放的參數與擴充，沒有主機權限 |
| 自動切換時間 | 約 30 秒到 1 分鐘 | 自己量 | RDS 一般 60 到 120 秒，Cloud SQL 約 60 秒 |
| 還原到某個時間點 | 自己用 pgBackRest 做 | 從備份建立一座**新叢集** | 還原成一台**新執行個體** |
| 需要的人力 | 有人熟 PostgreSQL 與 Linux | 有人熟 Kubernetes 儲存 | 最少 |

切換時間取自 [RDS Multi-AZ](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZ.Failover.html) 與 [Cloud SQL 高可用](https://docs.cloud.google.com/sql/docs/postgres/high-availability) 的官方說明（2026 年 12 月查證），RDS 也註明大交易與長時間復原會拉長，所以三種都要用自己的負載量一次

- **兩三個人的團隊，預設選代管**，省下來的是輪值人力，不是機器錢
- **已經在 Kubernetes 上跑有狀態服務**，而且有人熟儲存，才考慮 Operator，StatefulSet 本身不會幫你做複製與切換，原因見 [Kubernetes 那篇](/posts/kubernetes-cluster/)
- **法規要求地端、需要特定擴充或主機權限**，再自架 Patroni

代管**不代表不用演練**：誤刪資料一樣會同步到備援，要靠時間點還原，而還原出來的是另一台機器，連線位址不同（[Operator 也一樣](https://cloudnative-pg.io/docs/1.29/recovery)是建一座新的），[RDS](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html) 還會套用預設的參數群組，沒指定就等於調校全部消失，把「還原、改參數、搬回資料、切換連線」走過一次，記下實際花的時間，RTO 才算數，參數與擴充在三種環境的差異見 [記憶體調優那篇的對照表](/posts/postgresql-memory-tuning/)

## How：邏輯備份 pg_dump

`pg_dump` 以一般客戶端身分連線，在一致性快照中把資料匯出，備份期間不擋讀寫，但只備份**單一資料庫**，而且**不含角色與 Tablespace 這類全域物件**

| 格式 | 參數 | 特性 | 還原 |
| --- | --- | --- | --- |
| Plain SQL | `-Fp`（預設） | 純文字，可讀可改 | `psql -f` |
| Custom | `-Fc` | 壓縮、可挑表還原、可並行還原 | `pg_restore` |
| Directory | `-Fd` | 每張表一個檔案，**唯一支援並行備份**（`-j`） | `pg_restore` |
| Tar | `-Ft` | tar 封裝，不壓縮 | `pg_restore` |

```bash
# 自訂格式：壓縮、之後可挑表還原
pg_dump -h db.internal -U postgres -d app -Fc -f app_$(date +%F).dump

# 目錄格式加 4 個並行工作
pg_dump -h db.internal -U postgres -d app -Fd -j 4 -f app_dir/

# 全域物件：角色、密碼、Tablespace
pg_dumpall -h db.internal -U postgres --globals-only -f globals.sql

# 還原：先建全域物件，再並行還原
psql -U postgres -f globals.sql
createdb -U postgres app_restore
pg_restore -U postgres -d app_restore -j 4 --no-owner app_2026-11-06.dump

# 先列出內容、只還原某張表
pg_restore -l app_2026-11-06.dump | head
pg_restore -U postgres -d app_restore -t orders app_2026-11-06.dump
```

- **適合**：小型資料庫跨大版本、跨平台搬遷、只需要部分資料表、給開發環境的資料快照
- **不適合**：數百 GB 以上的資料庫，還原要重建所有索引，可能花數小時，也不適合要還原到「事故前一分鐘」的情境，它只能回到備份當下
- **跨版本升級**：用**新版本**的 pg_dump 去讀舊版本的資料庫，新版能正確處理舊語法，反過來不保證，資料量大時改用 `pg_upgrade`，見後面的大版本升級

## How：物理備份與 PITR

PostgreSQL 的每筆變更都先寫 WAL（原理在 [記憶體調優那篇](/posts/postgresql-memory-tuning/)），只要保留某個時間點的完整資料目錄副本（Base Backup）加上之後所有的 WAL，就能重放到之後任意一個時間點

<figure class="diagram" tabindex="0">
  <img src="/diagrams/postgresql-ha-dr/pitr-timeline.svg" alt="PITR 時間軸：週日 02:00 的 Base Backup 之後是連續的 WAL 檔，重放到週三 14:05:30 誤刪資料前一刻就停止，還原出的資料庫進入新的 Timeline 開始接受寫入" width="600" height="188" loading="lazy" decoding="async">
  <figcaption>Base Backup 加連續的 WAL，可以停在任意一個時間點</figcaption>
</figure>

**開啟 WAL 歸檔**

```ini
wal_level = replica              # 預設值，物理備份與 Streaming Replication 需要
archive_mode = on                # 要重啟
archive_command = 'test ! -f /archive/%f && cp %p /archive/%f'
archive_timeout = 300            # 低流量時也至少每 5 分鐘切換一次 WAL，控制 RPO
```

`archive_command` 成功要回傳 0，失敗時 PostgreSQL 會保留該 WAL 持續重試，15 起也可以改用 `archive_library`，生產環境通常交給 pgBackRest 的 `archive-push`

```sql
-- failed_count 持續增加就要立刻處理
SELECT archived_count, last_archived_wal, last_archived_time,
       failed_count, last_failed_wal, last_failed_time
FROM pg_stat_archiver;
```

> 歸檔失敗的 WAL 不會被回收，`pg_wal` 會持續長大，最後磁碟寫滿資料庫停擺，`pg_stat_archiver.failed_count` 和 `pg_wal` 目錄大小一定要納入告警

**pg_basebackup 取得 Base Backup**

```bash
# Plain 格式，同時串流 WAL，顯示進度、立即做 Checkpoint
pg_basebackup -h db.internal -U replicator -D /backup/base_$(date +%F) \
  -Fp -X stream -P --checkpoint=fast

# Tar + gzip，適合傳到異地
pg_basebackup -h db.internal -U replicator -D /backup/base_tar -Ft -z -P
```

| 參數 | 作用 |
| --- | --- |
| `-D` | 輸出目錄，必須不存在或為空 |
| `-Fp` / `-Ft` | 資料目錄原樣 / tar 檔 |
| `-X stream` | 備份期間同時串流 WAL，備份本身可獨立啟動 |
| `--checkpoint=fast` | 立即做 Checkpoint，不等排程 |
| `-R` | 寫入 `standby.signal` 與連線資訊，直接作為 Standby |
| `-C -S <slot>` | 建立並使用 Replication Slot |

PostgreSQL 17 起 `pg_basebackup` 支援原生增量備份，只複製上次備份後變更過的區塊：

```bash
# 前提：postgresql.conf 設 summarize_wal = on

pg_basebackup -U replicator -D /backup/full -c fast                                   # 1. 完整備份
pg_basebackup -U replicator -D /backup/incr1 --incremental=/backup/full/backup_manifest   # 2. 增量備份
pg_combinebackup /backup/full /backup/incr1 -o /restore/data                          # 3. 還原前合併
```

**PITR 流程**

1. 停止或隔離受損的資料庫，**保留現場的 `pg_wal`**，裡面可能有尚未歸檔的最新 WAL
2. 把 Base Backup 複製到新的資料目錄
3. 清空新資料目錄的 `pg_wal`，把步驟 1 保留的未歸檔 WAL 複製進去（用複製，不要搬移），漏掉這步會遺失最後一段還沒歸檔的交易
4. 在 `postgresql.conf` 或 `postgresql.auto.conf` 設還原參數
5. 在資料目錄建立空的 `recovery.signal`，啟動 PostgreSQL
6. 確認資料正確後，PostgreSQL 進入新的 **Timeline**，開始接受寫入

```ini
restore_command = 'cp /archive/%f %p'
recovery_target_time = '2026-11-04 14:05:30+08'
recovery_target_action = 'promote'
```

| 參數 | 說明 |
| --- | --- |
| `recovery_target_time` | 重放到指定時間點，最常用 |
| `recovery_target_lsn` | 重放到指定 WAL 位置，最精準 |
| `recovery_target_xid` | 重放到指定交易 ID |
| `recovery_target_name` | 重放到事先用 `pg_create_restore_point('before_migration')` 建的還原點 |
| `recovery_target = 'immediate'` | 達到一致狀態就停止，等同只還原 Base Backup |
| `recovery_target_action` | 到達目標後的動作：`pause`（預設）、`promote`、`shutdown` |

> PostgreSQL 12 起 `recovery.conf` 已被移除，還原參數改寫在 `postgresql.conf`，並以 `recovery.signal`（PITR）或 `standby.signal`（作為 Standby）觸發還原模式，網路上大量舊教學還在用 `recovery.conf`，新版會直接啟動失敗，另外 `recovery_target_action` 預設 `pause`，可以先登入檢查資料，確認無誤再 `SELECT pg_wal_replay_resume();`

**正式環境用 pgBackRest 或 Barman**

手寫 `cp` 腳本只適合學習，成熟工具解決了壓縮、加密、並行處理、保留策略、異地儲存和備份驗證：

| 比較 | pgBackRest | Barman |
| --- | --- | --- |
| 備份類型 | Full / Differential / Incremental | Full / Incremental（rsync 或 pg_basebackup） |
| 儲存後端 | 本機、SSH、S3、Azure、GCS | 本機、SSH，搭配 barman-cloud 上傳雲端 |
| 並行處理 | ✅ 多行程壓縮與傳輸 | 部分支援 |
| 從 Standby 備份 | ✅ | ✅ |
| 特色 | 效能與功能最完整，社群主流 | 集中式備份伺服器管理多個叢集 |

**備份的鐵律**

- **3-2-1**：至少 3 份副本、2 種儲存媒介、1 份放異地（不同區域或不同雲端帳號）
- **定期還原演練**：每月還原到隔離環境，量測實際 RTO，驗證資料筆數與關鍵查詢
- **備份也要監控**：最後一次成功備份時間、備份大小趨勢、歸檔延遲都要有告警

沒有演練過還原的備份，等於沒有備份

## How：Streaming Replication

Standby 的 **walreceiver** 主動連到 Primary，Primary 為它啟動 **walsender** 把新產生的 WAL 即時串流過去，Standby 的 **startup** 行程再把 WAL 重放到資料檔，Standby 預設開 `hot_standby`，可以承接唯讀查詢

<figure class="diagram" tabindex="0">
  <img src="/diagrams/postgresql-ha-dr/streaming-replication.svg" alt="Streaming Replication：Primary 的 backend 寫入交易並寫進 WAL，walsender 透過 TCP 5432 串流到 Standby 的 walreceiver，walreceiver 寫入本機 pg_wal，startup 行程重放 WAL 到資料檔並提供唯讀查詢，walreceiver 回報 write、flush、replay 位置" width="600" height="328" loading="lazy" decoding="async">
  <figcaption>Standby 回報的 write、flush、replay 三個位置，決定同步複製要等到哪一步</figcaption>
</figure>

**建立步驟**

Primary 端：

```sql
-- 1. 建立複製專用角色
CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'change-me';

-- 2. 建立實體 Replication Slot（可選，見下面）
SELECT pg_create_physical_replication_slot('standby1');
```

```txt
# 3. pg_hba.conf：database 欄位必須寫 replication，all 不涵蓋複製連線
host  replication  replicator  10.0.0.0/24  scram-sha-256
```

相關參數預設值已足以支援複製：`wal_level = replica`、`max_wal_senders = 10`、`max_replication_slots = 10`

Standby 端（Ubuntu 24.04 + PGDG 17 版）：

```bash
sudo systemctl stop postgresql
sudo -u postgres rm -rf /var/lib/postgresql/17/main
sudo -u postgres pg_basebackup \
  -d "host=10.0.0.11 user=replicator application_name=standby1" \
  -D /var/lib/postgresql/17/main -X stream -R -S standby1 -P
sudo systemctl start postgresql
```

`-R` 會自動建立 `standby.signal`，並把 `primary_conninfo` 與 `primary_slot_name` 寫進 `postgresql.auto.conf`，`application_name` 也會一起寫入，每台 Standby 要取不同名稱，下面設同步複製時會用到

**同步 vs 非同步**

預設是**非同步**：Primary 寫完本機 WAL 就回應 COMMIT 成功，不等 Standby，Primary 在 WAL 送出前當機，這段資料就遺失了，要啟用同步複製，在 Primary 設 `synchronous_standby_names`，再用 `synchronous_commit` 決定要等到什麼程度：

| `synchronous_commit` | COMMIT 回應前等待 | 資料安全性 | 寫入延遲 |
| --- | --- | --- | --- |
| `off` | 連本機 WAL flush 都不等 | 本機當機可能掉最近的交易，但不會損毀 | 最低 |
| `local` | 本機 WAL flush | 不等 Standby | 低 |
| `remote_write` | Standby 已寫入 OS，尚未 fsync | Standby 主機斷電仍可能遺失 | 中 |
| `on`（預設） | Standby 已 flush 到磁碟 | Primary 掛掉也不掉資料 | 中高 |
| `remote_apply` | Standby 已重放完成 | 寫完立刻能在 Standby 讀到 | 最高 |

沒設定 `synchronous_standby_names` 時，`on`、`remote_write`、`remote_apply` 都只等本機 flush，效果等同 `local`

```ini
# 依序挑第一個存活的 Standby 作為同步對象
synchronous_standby_names = 'FIRST 1 (standby1, standby2)'

# Quorum：任意 1 台確認即可，可用性更好
synchronous_standby_names = 'ANY 1 (standby1, standby2)'
```

名稱對應的是 Standby 連線時的 `application_name`（在 `primary_conninfo` 設定，用 `pg_stat_replication.application_name` 查），不是 Slot 名稱，沒設時預設是 `cluster_name`，再沒有才是 `walreceiver`，名稱對不上任何 Standby 時，所有 COMMIT 會一直等待，套用前先查一次

> 同步複製最大的陷阱：唯一的同步 Standby 掛了，Primary 上所有 COMMIT 都卡住等待，對外看起來就是整個資料庫停止寫入，正式環境至少準備 2 台 Standby 並用 `ANY 1 (...)`，或交給 Patroni 的 `synchronous_mode` 管理，`synchronous_commit` 也可以在 Session 或交易層級調整，例如只讓金流交易用 `remote_apply`

在 .NET 裡，Npgsql 可以對單一交易調整，不需要改全域：

```cs
await using var tx = await conn.BeginTransactionAsync();
await using (var cmd = new NpgsqlCommand("SET LOCAL synchronous_commit = 'remote_apply'", conn, tx))
    await cmd.ExecuteNonQueryAsync();
// 之後的寫入會等 Standby 重放完成才算 COMMIT
```

**Replication Slot：不漏 WAL 的雙面刃**

- **沒有 Slot**：Primary 依 `wal_keep_size` 保留 WAL，Standby 斷線太久，需要的 WAL 已被回收，沒設 `restore_command` 從歸檔補回的話，只能整台重建
- **有 Slot**：Primary 為該 Slot 保留所有尚未被消費的 WAL，但 Standby 長期離線，WAL 會無限累積直到磁碟寫滿

```ini
# 13 起可用：每個 Slot 最多保留的 WAL 量，超過就放棄該 Slot（預設 -1 為不限）
max_slot_wal_keep_size = 50GB
```

```sql
-- 每個 Slot 佔住多少 WAL，wal_status 為 lost 代表已失效
SELECT slot_name, slot_type, active, wal_status,
       pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) AS retained_wal
FROM pg_replication_slots;

SELECT pg_drop_replication_slot('standby_old');   -- 確定不再使用的要記得刪
```

**監控複製延遲**

```sql
-- Primary 端：每台 Standby 的狀態與延遲
SELECT application_name, client_addr, state, sync_state,
       pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)) AS replay_lag_bytes,
       write_lag, flush_lag, replay_lag
FROM pg_stat_replication;

-- Standby 端：連線狀態與最後重放的交易時間
SELECT status, sender_host, last_msg_receipt_time FROM pg_stat_wal_receiver;
SELECT pg_is_in_recovery(), now() - pg_last_xact_replay_timestamp() AS replay_delay;
```

- **`state = streaming`** 才是正常串流，`catchup` 代表正在追趕
- **`replay_delay` 在 Primary 沒有寫入時也會持續增加**，判斷延遲要搭配位元組差距一起看

> Standby 上的查詢被取消？WAL 重放需要清除舊資料列、而 Standby 剛好有長查詢在讀時就會衝突，超過 `max_standby_streaming_delay`（預設 30 秒）查詢會被取消，可以開 `hot_standby_feedback = on` 讓 Primary 延後清理，代價是 Primary 可能膨脹

## When：Logical Replication

| 比較 | Streaming（物理） | Logical（邏輯） |
| --- | --- | --- |
| 複製單位 | 整個叢集的 WAL 位元組 | 指定資料表的列變更 |
| 目標端 | 唯讀，與來源完全一致 | 可讀寫，可有額外的表與索引 |
| 跨大版本 | ❌ 必須相同大版本 | ✅ |
| DDL | ✅ 自動同步 | ❌ 兩邊手動執行 |
| Sequence | ✅ | ❌（19 起可用 `REFRESH SEQUENCES` 同步目前值） |
| 主要用途 | HA、讀寫分離、災難備援 | 大版本升級、部分資料同步、資料整合 |

```sql
-- 來源端（Publisher）：wal_level = logical（修改後要重啟，19 起維持 replica 也會自動啟用）
CREATE PUBLICATION orders_pub FOR TABLE orders, order_items;
-- 初始同步要讀表，複製角色只有 REPLICATION 權限不夠
GRANT SELECT ON orders, order_items TO replicator;
-- pg_hba.conf 另外開放連到 app 資料庫，前面的 replication 規則不涵蓋：
--   host  app  replicator  10.0.0.0/24  scram-sha-256

-- 目標端（Subscriber）：表結構要事先建立，例如 pg_dump --schema-only
CREATE SUBSCRIPTION orders_sub
  CONNECTION 'host=10.0.0.11 dbname=app user=replicator password=change-me'
  PUBLICATION orders_pub;

SELECT * FROM pg_stat_subscription;

-- 權限不足時 CREATE SUBSCRIPTION 一樣會成功，表卻是空的，要確認每張表都是 r（初始同步完成）
SELECT srrelid::regclass, srsubstate FROM pg_subscription_rel;
```

**限制**

- **DDL 不會複製**：新增欄位時，先在 Subscriber 加，再到 Publisher 加，避免複製中斷
- **Sequence 不會複製**（18 以前）：切換前要用 `setval()` 手動把目標端調到大於來源端的值
- **UPDATE / DELETE 需要 Replica Identity**：通常是 Primary Key，沒有主鍵的表要設 `REPLICA IDENTITY FULL`，效能較差
- **Large Object 不會複製**
- **邏輯 Slot 一樣會堆積 WAL**：每個 Subscription 都會在來源端建一個

## When：大版本升級選哪一種

小版本（17.11 到 17.12）換掉執行檔重啟就好，大版本（17 到 18）的資料目錄格式不相容，有三種做法：

| 比較 | `pg_dump` + `pg_restore` | `pg_upgrade` | 邏輯複製 |
| --- | --- | --- | --- |
| 停機時間 | 匯出加還原的全程 | 分鐘級，`--link` 幾乎與資料量無關 | 只有切換那幾分鐘 |
| 額外磁碟 | 備份檔加一整份新庫 | 複製模式一整份，`--link` 幾乎不用 | 一整份，加上保留的 WAL |
| 退回舊版 | 舊庫原封不動 | 複製模式可以，`--link` 啟動新版後不行 | 舊庫還在，但新寫入要另外同步回去 |
| 適用 | 幾十 GB 以內、要換平台 | **大多數情況** | 停機只能幾分鐘、資料又很大 |

**能接受一次短暫停機就用 `pg_upgrade`**，邏輯複製要處理前面列的每一項限制，只為了省幾分鐘停機通常不划算，用 500 萬列、約 700MB 的資料庫從 17 升 18 實測，`pg_upgrade` 兩種模式都不到 3 秒，同一份資料光是 `pg_restore -j 4` 就要 12 秒，資料越大差距越大

Ubuntu 與 Debian 的設定檔不在資料目錄裡，直接用套件附的 `pg_upgradecluster`，它會呼叫 `pg_upgrade`、搬設定檔、對調埠號，失敗時把舊叢集重新啟動：

```bash
sudo apt install -y postgresql-18              # 擴充套件也要裝 18 的版本，例如 postgresql-18-repack
pg_lsclusters                                  # 安裝時若自動建了空的 18/main，先 pg_dropcluster --stop 18 main

sudo pg_upgradecluster -v 18 --method=upgrade --check 17 main   # 只檢查，不動資料
sudo pg_upgradecluster -v 18 --method=upgrade 17 main           # 複製模式，舊叢集留著可退回
sudo cp /etc/postgresql/17/main/conf.d/*.conf /etc/postgresql/18/main/conf.d/
sudo systemctl restart postgresql@18-main

# 確認沒問題、過了觀察期再執行
sudo pg_dropcluster 17 main
```

其他環境直接跑 `pg_upgrade`，新舊兩版的執行檔都要在同一台機器上：

```bash
/usr/lib/postgresql/18/bin/initdb -D /data/18 --no-data-checksums     # 舊叢集沒開 checksum 時才加
/usr/lib/postgresql/18/bin/pg_upgrade --check \
  -b /usr/lib/postgresql/17/bin -B /usr/lib/postgresql/18/bin -d /data/17 -D /data/18
# 停掉舊叢集，拿掉 --check 再跑一次，要用硬連結就加 --link
/usr/lib/postgresql/18/bin/vacuumdb --all --analyze-in-stages --missing-stats-only
```

- **`conf.d/` 不會自動搬**：`pg_upgradecluster` 只複製主設定檔，調校值放在 `conf.d/` 的話，升級後會默默回到預設值，要像上面自己複製，再用 `SHOW work_mem;` 確認
- **checksum 要一致**：18 的 `initdb` 預設開啟資料頁 checksum，舊叢集沒開就會停在 `old cluster does not use data checksums but the new one does`，先照舊的設定升級，之後找停機時間用 `pg_checksums --enable` 打開
- **`--link` 是單行道**：新舊共用同一份檔案，新版一啟動，舊叢集就不能再用，退回只剩從備份還原，所以升級前一定要有剛驗證過的備份
- **統計資訊**：18 起會帶過去大部分，更舊的目標版本完全不帶，沒有補跑 `ANALYZE` 就開放流量，規劃器會亂選計劃，`CREATE STATISTICS` 建的則任何版本都要重算
- **Standby 不會跟著升級**：Primary 升完後重建，或照 [pg_upgrade 官方步驟](https://www.postgresql.org/docs/current/pgupgrade.html) 用 `rsync` 同步，重建完成前沒有備援，要算進維護窗口

**停機只能幾分鐘**才走邏輯複製：建立新版本叢集並匯入 schema、建立 Publication 與 Subscription 做初始資料同步、持續同步直到延遲歸零、停止應用寫入並同步 Sequence、切換連線到新叢集，PostgreSQL 17 另提供 `pg_createsubscriber`，能把現有的物理 Standby 直接轉成邏輯複製的 Subscriber，省去大型資料庫的初始同步

## How：Patroni + etcd 自動 Failover

走到這一節，代表前面的比較選了自架，PostgreSQL 本身只提供複製與手動 Promote，不會自己判斷 Primary 死了，也不會通知客戶端改連新的 Primary，Patroni 是跑在每個資料庫節點上的管理程式：

- **Leader 選舉**：透過 etcd 這類分散式設定儲存（DCS）選舉，確保同時間只有一個 Primary
- **自動化**：自動初始化、建立 Standby、Failover 後用 `pg_rewind` 讓舊 Primary 重新加入
- **健康檢查**：統一管理 PostgreSQL 參數，提供 REST API 給負載平衡器

<figure class="diagram" tabindex="0">
  <img src="/diagrams/postgresql-ha-dr/patroni-architecture.svg" alt="Patroni 參考架構：應用程式連到 HAProxy，5000 埠導向 Primary，5001 埠導向 Replicas，HAProxy 以 8008 埠的 Patroni REST API 做健康檢查，三個節點各有 Patroni 與 PostgreSQL，Patroni 與三節點 etcd 叢集互相同步 Leader Key" width="600" height="400" loading="lazy" decoding="async">
  <figcaption>應用程式只認 HAProxy，Patroni 靠 etcd 的 Leader Key 決定誰是 Primary</figcaption>
</figure>

**Failover 流程**

1. Primary 節點的 Patroni 每隔 `loop_wait`（預設 10 秒）更新 etcd 的 **Leader Key**，Key 帶 `ttl`（預設 30 秒）
2. Primary 當機或網路中斷，Leader Key 無法續約，TTL 到期後自動消失
3. 各 Replica 的 Patroni 發現沒有 Leader，彼此比較 WAL 位置，落後超過 `maximum_lag_on_failover` 的節點沒資格參選
4. 最健康的 Replica 搶到 Leader Key（etcd 保證只有一個成功），Promote 成新 Primary，其餘節點改向它複製
5. 舊 Primary 恢復後用 `pg_rewind` 重新加入成為 Replica

**Split-Brain 防護**

兩台機器同時認為自己是 Primary 各自接受寫入，資料從此分岔，是 HA 最嚴重的事故，Patroni 的防護：

- **Primary 自我降級**：在 `retry_timeout` 內無法更新 Leader Key（例如自己被網路隔離），會主動把 PostgreSQL 降為唯讀
- **Watchdog**：搭配 Linux watchdog（例如 `softdog`），Patroni 行程卡死時核心強制重啟主機，避免「Patroni 掛了但 PostgreSQL 還在寫」
- **同步模式**：開 `synchronous_mode`，Patroni 只會把同步 Standby 提升為 Primary，大幅降低 Failover 掉交易的風險，但 `synchronous_commit` 設成 `off` 或 `local` 的交易仍可能遺失，沒有同步 Standby 可用時會退回只寫 Primary，要改成寧可停止寫入，得再開 `synchronous_mode_strict`

**etcd 叢集規劃**

etcd 以 Raft 共識運作，過半數節點存活才能寫入：

| 節點數 | Quorum | 可容忍故障 |
| --- | --- | --- |
| 1 | 1 | 0，不可用於生產 |
| 3 | 2 | 1 |
| 5 | 3 | 2 |

- 使用奇數節點，4 台的容錯能力和 3 台一樣
- 3 個節點分散在不同機架或可用區
- etcd 對磁碟延遲敏感，放 SSD，並和高 I/O 的資料庫分開

```yaml
# patroni.yml（節錄）
scope: pg-cluster            # 叢集名稱，所有節點相同
name: pg-node1               # 節點名稱，每台不同

restapi:
  listen: 0.0.0.0:8008
  connect_address: 10.0.0.11:8008

etcd3:
  hosts: 10.0.0.21:2379,10.0.0.22:2379,10.0.0.23:2379

bootstrap:
  dcs:
    ttl: 30
    loop_wait: 10
    retry_timeout: 10
    maximum_lag_on_failover: 1048576   # 落後超過 1MB 的 Replica 不參與選舉
    synchronous_mode: true
    postgresql:
      use_pg_rewind: true
      parameters:
        wal_level: replica
        max_wal_senders: 10
        max_replication_slots: 10
        max_slot_wal_keep_size: 50GB

postgresql:
  listen: 0.0.0.0:5432
  connect_address: 10.0.0.11:5432
  data_dir: /var/lib/postgresql/17/main
  bin_dir: /usr/lib/postgresql/17/bin
  authentication:
    superuser:
      username: postgres
      password: change-me
    replication:
      username: replicator
      password: change-me

tags:
  nofailover: false
  noloadbalance: false
```

> `bootstrap.dcs` 的內容只在叢集**第一次初始化**時寫進 etcd，之後要改這些全域設定要用 `patronictl edit-config`，直接改 yml 不會生效

**客戶端怎麼找到 Primary**

方案一是 HAProxy 搭 Patroni REST API，`/primary` 只在 Primary 回 200，`/replica` 只在健康的 Replica 回 200：

```txt
listen postgres_primary
    bind *:5000
    option httpchk OPTIONS /primary
    http-check expect status 200
    default-server inter 3s fall 3 rise 2 on-marked-down shutdown-sessions
    server pg-node1 10.0.0.11:5432 maxconn 100 check port 8008
    server pg-node2 10.0.0.12:5432 maxconn 100 check port 8008
    server pg-node3 10.0.0.13:5432 maxconn 100 check port 8008

listen postgres_replicas
    bind *:5001
    balance roundrobin
    option httpchk OPTIONS /replica
    http-check expect status 200
    default-server inter 3s fall 3 rise 2 on-marked-down shutdown-sessions
    server pg-node1 10.0.0.11:5432 maxconn 100 check port 8008
    server pg-node2 10.0.0.12:5432 maxconn 100 check port 8008
    server pg-node3 10.0.0.13:5432 maxconn 100 check port 8008
```

`on-marked-down shutdown-sessions` 會在節點被判定失效時立刻切斷既有連線，讓應用程式盡快重連到新的 Primary

方案二是 vip-manager，監看 etcd 的 Leader Key，自動把浮動 VIP 綁到目前的 Primary，適合同一個 L2 網段的地端環境，方案三是 libpq 多主機連線字串，不需要額外元件：

```txt
postgresql://app@10.0.0.11:5432,10.0.0.12:5432,10.0.0.13:5432/app?target_session_attrs=read-write
```

Npgsql 也支援多主機，用 `BuildMultiHost()` 建立資料來源再指定要連的角色，把 `Target Session Attributes` 直接寫進連線字串交給 `NpgsqlDataSourceBuilder`，Npgsql 9 會丟例外，10 起才可以：

```cs
var builder = new NpgsqlDataSourceBuilder(
    "Host=10.0.0.11,10.0.0.12,10.0.0.13;Database=app;Username=app");
await using var multiHost = builder.BuildMultiHost();
var primary = multiHost.WithTargetSession(TargetSessionAttributes.Primary);   // 只連目前的 Primary
await using var conn = await primary.OpenConnectionAsync();
```

`target_session_attrs` 在 libpq 14 起還支援 `primary`、`standby`、`prefer-standby` 等值，其他語言驅動請先確認支援度，不管用哪個方案，應用程式都要具備斷線重連能力，Polly 的重試策略很適合包在這一層

**哪些查詢可以走 Standby**

有了唯讀入口，很容易想把所有 `SELECT` 都導過去，結果是使用者剛存檔、重新整理卻看到舊資料，非同步複製永遠有延遲，所以規則要看「讀的人能不能接受晚幾秒」，不是看它是不是 `SELECT`：

| 讀取情境 | 走哪裡 | 原因 |
| --- | --- | --- |
| 剛寫完、讀自己的資料 | Primary | Standby 可能還沒重放到 |
| 交易裡的任何讀取，或讀完要據此寫入 | Primary | 用舊值做決定會算錯，Standby 也不能寫 |
| 列表、搜尋、儀表板 | Standby | 晚幾秒沒有人在意 |
| 報表、匯出 | Standby | 不和線上交易搶資源 |

**預設走 Primary，明確標示的才走 Standby**，做法是註冊兩個 `DbContext`，要走 Standby 的服務自己注入 `ReportDbContext`，從建構子就看得出來，不要寫攔截器去猜 SQL 是不是 `SELECT`：

```cs
var multiHost = new NpgsqlDataSourceBuilder(
    "Host=10.0.0.11,10.0.0.12,10.0.0.13;Database=app;Username=app").BuildMultiHost();

builder.Services.AddDbContext<AppDbContext>(o => o
    .UseNpgsql(multiHost.WithTargetSession(TargetSessionAttributes.Primary)));

// Standby 全部不可用時，PreferStandby 會退回 Primary，報表不會跟著掛掉
builder.Services.AddDbContext<ReportDbContext>(o => o
    .UseNpgsql(multiHost.WithTargetSession(TargetSessionAttributes.PreferStandby))
    .UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking));

// 共用同一份模型設定，AppDbContext 要多一個接受 DbContextOptions 的 protected 建構子
public class ReportDbContext(DbContextOptions<ReportDbContext> options) : AppDbContext(options);
```

走 HAProxy 的話不需要多主機，兩個 `DbContext` 各自連 5000 與 5001 埠就好，把 Standby 重放刻意延後 1.5 秒，剛寫入就各讀一次的結果是：

```txt
primary : new  recovery=False
standby : old  recovery=True
```

- **長報表被取消不是程式錯**：錯誤是 `40001: canceling statement due to conflict with recovery`，原因見前面 Streaming Replication 的說明，Npgsql 會把它當成暫時性錯誤，開了 `EnableRetryOnFailure` 就會整支重跑，每次都跑超過 `max_standby_streaming_delay` 的報表會一直重試到失敗，要拆小或另外給一台延遲設得更長的 Standby
- **不小心寫到 Standby**：會收到 `25006: cannot execute INSERT in a read-only transaction`
- **`remote_apply` 是例外手段**：寫完必須馬上能從 Standby 讀到、又真的沒辦法改讀 Primary 時，才在那一筆交易用它，每次寫入都要等同步 Standby 重放完，而且只保證列在 `synchronous_standby_names` 的那幾台

**patronictl 日常操作**

```bash
patronictl -c /etc/patroni/patroni.yml list          # 成員、角色、Timeline、延遲
patronictl -c /etc/patroni/patroni.yml switchover    # 計畫性切換
patronictl -c /etc/patroni/patroni.yml failover      # 強制故障轉移，叢集不健康時使用
patronictl -c /etc/patroni/patroni.yml edit-config   # 修改 DCS 中的全域設定
patronictl -c /etc/patroni/patroni.yml reinit pg-cluster pg-node3   # 重建某個 Replica
patronictl -c /etc/patroni/patroni.yml pause         # 維護模式，暫停自動 Failover
patronictl -c /etc/patroni/patroni.yml resume
```

| 操作 | Switchover | Failover |
| --- | --- | --- |
| 時機 | 計畫性維護（升級、搬機） | 非預期故障 |
| 前提 | 目前 Primary 正常 | 目前 Primary 已失效 |
| 資料遺失 | 無，等 Replica 追上才切換 | 非同步模式下可能遺失未複製的交易 |
| 停機時間 | 數秒 | 主機失聯約 30 秒到 1 分鐘（TTL 加選舉與 Promote），只有 PostgreSQL 掛掉時 Patroni 會先嘗試原地重啟，最多等 `primary_start_timeout`（預設 300 秒）才切換 |

> 維護前先 `pause`：手動重啟 PostgreSQL、調整網路或升級作業系統時，沒先暫停 Patroni，它可能誤判故障而觸發 Failover，完成後記得 `resume`，並用 `patronictl list` 確認所有節點狀態

## Lab：主從複製、同步陷阱、PITR 救援與 Failover

在裝好 Docker 的 Ubuntu 24.04 上完成四個演練（Docker 基礎見 [Docker 容器化實戰](/posts/docker-containerization/)），固定使用 `postgres:17` 映像檔，`postgres:18` 起官方映像檔調整了預設資料目錄路徑，掛載位置會和本文不同

**Step 0：準備**

```bash
mkdir -p ~/pg-ha-lab/{init,archive,pitr} && cd ~/pg-ha-lab
chmod 777 archive      # 讓容器內的 postgres（UID 999）可寫入，僅限 Lab
```

```bash
#!/bin/bash
# init/01-replication.sh：Primary 初始化時建立複製角色並開放 pg_hba
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" <<-EOSQL
  CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'replpass';
EOSQL
echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
```

```yaml
# docker-compose.yml
services:
  pg-primary:
    image: postgres:17
    container_name: pg-primary
    environment:
      POSTGRES_PASSWORD: postgres
    command:
      - postgres
      - -c
      - archive_mode=on
      - -c
      - archive_command=test ! -f /archive/%f && cp %p /archive/%f
      - -c
      - archive_timeout=60
    volumes:
      - ./init:/docker-entrypoint-initdb.d:ro
      - ./archive:/archive
      - primary-data:/var/lib/postgresql/data

  pg-standby:
    image: postgres:17
    container_name: pg-standby
    depends_on:
      - pg-primary
    user: postgres
    environment:
      PGPASSWORD: replpass
    entrypoint:
      - bash
      - -c
      - |
        until pg_isready -h pg-primary -U postgres; do sleep 1; done
        sleep 3
        if [ ! -s /var/lib/postgresql/data/PG_VERSION ]; then
          pg_basebackup -h pg-primary -U replicator -D /var/lib/postgresql/data -X stream -R -C -S standby1 -P
          chmod 700 /var/lib/postgresql/data
        fi
        exec postgres
    volumes:
      - standby-data:/var/lib/postgresql/data

volumes:
  primary-data:
  standby-data:
```

Standby 啟動時用 `pg_basebackup -R -C -S standby1` 複製 Primary，同時建立名為 `standby1` 的 Slot，`sleep 3` 是為了避開 Primary 初始化完成後的那次重啟，Standby 啟動失敗就 `docker compose restart pg-standby`

**Step 1：驗證複製**

```bash
docker compose up -d
docker compose logs -f pg-standby     # 看到 "started streaming WAL from primary" 即成功

docker exec pg-primary psql -U postgres -c \
  "SELECT application_name, state, sync_state, replay_lag FROM pg_stat_replication;"
```

```txt
 application_name |   state   | sync_state | replay_lag
------------------+-----------+------------+------------
 walreceiver      | streaming | async      |
```

```bash
docker exec pg-primary psql -U postgres -c "CREATE TABLE ping(id int, at timestamptz DEFAULT now()); INSERT INTO ping VALUES (1);"
docker exec pg-standby psql -U postgres -c "SELECT * FROM ping;"            # 立即看到資料
docker exec pg-standby psql -U postgres -c "SELECT pg_is_in_recovery();"   # t

docker exec pg-standby psql -U postgres -c "INSERT INTO ping VALUES (2);"
# ERROR:  cannot execute INSERT in a read-only transaction
```

**Step 2：同步複製的陷阱**

```bash
# application_name 以 Step 1 實際查到的為準，預設通常是 walreceiver
docker exec pg-primary psql -U postgres -c "ALTER SYSTEM SET synchronous_standby_names = 'walreceiver';"
docker exec pg-primary psql -U postgres -c "SELECT pg_reload_conf();"
docker exec pg-primary psql -U postgres -c "SELECT application_name, sync_state FROM pg_stat_replication;"
# sync_state 變成 sync

docker stop pg-standby
docker exec -it pg-primary psql -U postgres -c "INSERT INTO ping VALUES (3);"
# 指令卡住不回應，按 Ctrl+C 取消
```

```txt
WARNING:  canceling wait for synchronous replication due to user request
DETAIL:  The transaction has already committed locally, but might not have been replicated to the standby.
```

注意 DETAIL：這筆交易其實**已經在本機 COMMIT**，只是沒有確認複製到 Standby，這正是只有一台同步 Standby 的風險

```bash
docker exec pg-primary psql -U postgres -c "ALTER SYSTEM RESET synchronous_standby_names;"
docker exec pg-primary psql -U postgres -c "SELECT pg_reload_conf();"
docker start pg-standby
```

**Step 3：誤刪資料的 PITR 救援**

```bash
# 3-1 取得 Base Backup，放在共用的 archive 目錄
docker exec -u postgres pg-primary pg_basebackup -U postgres -D /archive/base -Fp -X stream --checkpoint=fast

# 3-2 建立業務資料、記下時間，然後「不小心」刪掉
docker exec pg-primary psql -U postgres -c \
  "CREATE TABLE orders(id int PRIMARY KEY, note text); INSERT INTO orders SELECT g, 'order-' || g FROM generate_series(1, 1000) g;"

docker exec pg-primary psql -U postgres -Atc "SELECT now();"
# 例如 2026-11-06 06:05:30.123456+00，記下這個時間（容器時區為 UTC）

sleep 2
docker exec pg-primary psql -U postgres -c "DELETE FROM orders;"      # 事故發生
docker exec pg-primary psql -U postgres -c "SELECT pg_switch_wal();"  # 強制切換 WAL，讓含事故的檔案被歸檔
ls archive/
```

```bash
#!/usr/bin/env bash
# 3-3 建立還原腳本，存成 ~/pg-ha-lab/pitr/restore.sh
set -euo pipefail
TARGET_TIME="$1"
PGDATA=/tmp/pitr

cp -a /archive/base "$PGDATA"
chmod 700 "$PGDATA"

cat >> "$PGDATA/postgresql.auto.conf" <<EOF
restore_command = 'cp /archive/%f %p'
recovery_target_time = '${TARGET_TIME}'
recovery_target_action = 'promote'
archive_mode = 'off'
EOF

touch "$PGDATA/recovery.signal"
exec postgres -D "$PGDATA"
```

`archive_mode = 'off'` 很重要：還原出來的實例會進入新的 Timeline，絕不能讓它把 WAL 寫回正式環境的歸檔目錄，否則會污染歸檔

```bash
# 3-4 在獨立容器還原到事故前的時間點
docker run -d --name pg-pitr -u postgres \
  -v "$PWD/archive:/archive" -v "$PWD/pitr:/pitr:ro" \
  postgres:17 bash /pitr/restore.sh "2026-11-06 06:05:30.123456+00"

docker logs -f pg-pitr
```

```txt
LOG:  starting point-in-time recovery to 2026-11-06 06:05:30.123456+00
LOG:  restored log file "000000010000000000000004" from archive
LOG:  recovery stopping before commit of transaction 752, time 2026-11-06 06:05:32.481+00
LOG:  selected new timeline ID: 2
LOG:  database system is ready to accept connections
```

```bash
docker exec pg-pitr psql -U postgres -c "SELECT count(*) FROM orders;"     # 1000，救回來了
docker exec pg-primary psql -U postgres -c "SELECT count(*) FROM orders;"  # 0，正式環境仍是刪除後的狀態
```

實務上通常**不會**直接用還原實例取代正式環境，那會遺失事故後的新交易，而是從還原實例把被刪的資料匯出（`pg_dump -t orders --data-only`），再匯回正式環境

**Step 4：Primary 當機與手動 Failover**

```bash
docker rm -f pg-pitr
docker stop pg-primary

docker exec pg-standby psql -U postgres -c "SELECT pg_promote();"
docker exec pg-standby psql -U postgres -c "SELECT pg_is_in_recovery();"   # f
docker exec pg-standby psql -U postgres -c "INSERT INTO ping VALUES (4);"  # 寫入成功
```

> 此時千萬不要直接 `docker start pg-primary`：舊 Primary 重新啟動後仍會以 Primary 身分接受寫入，就形成 Split-Brain，舊節點必須用 `pg_rewind` 對齊新 Primary 或整台重建，才能以 Standby 身分回歸，這一連串判斷，正是 Patroni 替你自動化的部分

**清理**

```bash
docker rm -f pg-pitr 2>/dev/null || true
docker compose down -v
cd ~ && sudo rm -rf ~/pg-ha-lab      # archive 內的檔案屬於 UID 999，需要 sudo
```

## 自我檢查

**知識**

- 已經有 Streaming Replication 的 Standby，為什麼還需要 Base Backup 加 WAL 歸檔？舉一個 Standby 完全救不了的事故
- Replication Slot 解決什麼問題、造成什麼風險？`max_slot_wal_keep_size` 設太小與設太大各有什麼後果？
- 使用者改完個人資料後跳回個人頁，這支查詢該走 Primary 還是 Standby？後台的月營收報表呢？
- Patroni 的 Primary 被網路隔離但主機正常時會發生什麼事？說明 Leader Key TTL、`retry_timeout` 與自我降級的關係

**技能**

- 在 Lab 環境改用 `recovery_target_lsn` 完成 PITR（提示：誤刪前用 `SELECT pg_current_wal_lsn();` 記下位置）
- 用 3 個 etcd 節點、3 個 Patroni 節點和 HAProxy 建叢集，用 `patronictl switchover` 做計畫性切換，記錄應用程式端實際斷線的秒數

**情境**

- 凌晨 3 點告警「Primary 磁碟使用率 95% 且持續上升」，`pg_wal` 佔了 400GB，在 15 分鐘內列出 SOP：涵蓋 `pg_stat_archiver` 歸檔失敗檢查、`pg_replication_slots` 失效 Slot 的判斷，以及不造成資料遺失前提下釋放空間的順序

## 重點整理

- **備份**：Base Backup 加 WAL 歸檔是生產環境底線，用 pgBackRest 或 Barman 管理，`pg_dump` 作為跨版本和部分資料的補充，遵守 3-2-1，每月演練還原並記錄實際 RTO
- **複製**：依 RPO 選同步等級，一般業務非同步，核心交易用 `ANY 1 (...)` 並至少 2 台 Standby，用 Slot 一定要設 `max_slot_wal_keep_size`
- **高可用**：Patroni 加 3 節點 etcd，搭配 Watchdog 與 `synchronous_mode`，客戶端走 HAProxy 或 `target_session_attrs`，維護前先 `pause`，計畫性切換用 switchover，沒有專人維運就選代管，但還原一樣要自己演練
- **升級與讀寫分離**：大版本升級預設用 `pg_upgrade`，停機只能幾分鐘才用邏輯複製，查詢預設走 Primary，列表與報表才明確指定 Standby

參考：[Backup and Restore](https://www.postgresql.org/docs/current/backup.html)、[Continuous Archiving and PITR](https://www.postgresql.org/docs/current/continuous-archiving.html)、[Logical Replication](https://www.postgresql.org/docs/current/logical-replication.html)、[pg_upgrade](https://www.postgresql.org/docs/current/pgupgrade.html)、[Patroni Documentation](https://patroni.readthedocs.io/en/latest/)、[pgBackRest](https://pgbackrest.org/)、[etcd](https://etcd.io/docs/)

資料不會丟了，[下一篇](/posts/postgresql-performance/)處理另一個日常問題：查詢太慢怎麼辦
