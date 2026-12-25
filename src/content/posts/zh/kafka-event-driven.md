---
title: Apache Kafka 事件驅動架構：KRaft、Partition 到流量削峰
description: "微服務之間需要一條事件高速公路，這篇拆解 Kafka 的 KRaft 架構、Partition 與 Offset、Producer 的 acks 與冪等、Consumer 的投遞語意、ISR 副本與 Rebalance，再落到 Outbox、流量削峰，用 Confluent.Kafka 寫 .NET 範例，最後架一個三節點 KRaft 叢集做故障演練"
pubDate: 2026-11-06
tags: [kafka, event-driven, dotnet, architecture]
series: architect-handbook
draft: true
seriesOrder: 5
---

訂單服務下單成功後，要通知庫存、物流、點數、通知、資料分析五個服務，用同步 HTTP 一個一個呼叫，任何一個變慢或掛掉，下單就跟著卡住，每多一個下游，訂單服務就要改一次程式，Henry 經手過這樣的系統，服務越多，呼叫關係越像一碗義大利麵

Kafka 把問題翻過來：訂單服務只負責發布「訂單已建立」這個事件，誰需要誰自己訂閱，發布者不需要知道訂閱者是誰、有幾個、處理快不快，本文以 Kafka 4.x（純 KRaft）為準，和 3.x 以前的差異會另外註明

## Why：Kafka 和傳統 MQ 差在哪

| 比較 | 傳統 MQ（RabbitMQ 的典型用法） | Kafka |
| --- | --- | --- |
| 資料模型 | 佇列，消費後就移除 | Commit Log，依保留策略留在磁碟 |
| 重播 | 原則上不支援 | 任何 Consumer 都能把 Offset 調回去重讀 |
| 多方訂閱 | 每個訂閱者一個佇列並複製訊息 | 多個 Consumer Group 各自讀同一份資料 |
| 順序 | 單一佇列有序 | 單一 Partition 有序 |
| 吞吐量 | 中高 | 極高 |
| 適用 | 任務分派、複雜路由、低延遲 RPC 式訊息 | 事件串流、日誌收集、資料管線、事件溯源 |

Kafka 本質是一個**分散式、可重播的 Commit Log**，寫磁碟還這麼快，靠的是四件事：

- **順序寫入**：只做 append，避開隨機 I/O
- **依賴 OS Page Cache**：Kafka 不自己快取，剛寫入的資料通常直接從記憶體被讀走
- **Zero-copy**：沒開 TLS 時，Broker 用 `sendfile()` 直接把 Page Cache 的資料送到網卡
- **批次與壓縮**：Producer 把多筆打包成 batch 再壓縮，網路和磁碟都以 batch 為單位

## What：Broker、Controller 與 KRaft

<figure class="diagram" tabindex="0">
  <img src="/diagrams/kafka-event-driven/cluster-overview.svg" alt="Kafka KRaft 叢集：訂單服務與會員服務寫入三台 Broker，Controller Quorum 管理 Partition Leader 與 ISR，orders 的三個 Partition 的 Leader 分散在三台 Broker，inventory-service 群組的兩個 Consumer 分攤 Partition，analytics 群組的一個 Consumer 讀全部 Partition" width="600" height="364" loading="lazy" decoding="async">
  <figcaption>Leader 分散在不同 Broker，兩個 Consumer Group 各自獨立讀同一份資料</figcaption>
</figure>

- **Broker**：存 Partition 資料、處理讀寫請求、在 Broker 之間複製資料
- **Controller**：管叢集中繼資料，有哪些 Topic、每個 Partition 的 Leader 是誰、ISR 名單、Broker 上下線
- **Producer**：寫訊息到 Topic，決定落在哪個 Partition
- **Consumer**：從 Partition **拉取**訊息，並提交自己讀到的 Offset

Consumer 是 Pull 模型，依自己的處理能力主動拉資料，這正是 Kafka 能當流量緩衝的根本原因，後端不會被瞬間流量灌爆

**ZooKeeper 的退場**

Kafka 2.8 以前，中繼資料存在外部的 ZooKeeper 叢集，痛點有三個：要同時維運兩套分散式系統、Controller 故障切換時新 Controller 要從 ZooKeeper 重載全部中繼資料（Partition 越多越慢）、中繼資料同時存在兩個地方偶爾不同步

KRaft（KIP-500）把中繼資料也變成 Kafka 內部的一份 Log（`__cluster_metadata`），由 3 或 5 台 Controller 用 Raft 共識選出 Active Controller 並複製這份 Log，Broker 再向 Active Controller 拉增量

- **切換更快**：Follower Controller 手上已經有完整的 Metadata Log，選出新 Leader 就能接手
- **只剩一套系統**：部署、安全、監控都統一
- **部署模式**：生產環境建議 Controller 和 Broker 分開（`process.roles=controller` 與 `process.roles=broker`），開發或小型環境可用 Combined 模式（`process.roles=broker,controller`）
- **Quorum 大小**：Raft 需要過半存活，3 台容忍 1 台故障、5 台容忍 2 台

| 版本 | 里程碑 |
| --- | --- |
| 2.8 | KRaft Early Access |
| 3.3 | KRaft 可用於新叢集的生產環境 |
| 3.x 後期 | 提供 ZooKeeper 到 KRaft 的線上遷移工具 |
| 4.0（2025） | **完全移除 ZooKeeper**，KIP-848 新 Consumer Group 協定 GA |

> 還在跑 ZooKeeper 的舊叢集不能直接升到 4.x，要先升到支援遷移的 3.x（官方建議 3.9 這個橋接版本），完成遷移、確認純 KRaft 穩定之後才能升 4.x，動手前以官方 Upgrade 文件為準，並在測試環境完整演練一次

## What：Topic、Partition 與 Offset

- **Topic**：事件的邏輯分類，例如 `orders`、`payments`
- **Partition**：Topic 的實體切片，每個都是獨立、有序、只能附加的 Log，分散在不同 Broker 上讓讀寫水平擴展
- **Record**：Key、Value、Headers、Timestamp，Key 決定分區

```txt
Topic: orders（3 個 Partition）

Partition 0:  [0] [1] [2] [3] [4] [5] [6]  ← 新訊息一律附加在尾端
Partition 1:  [0] [1] [2] [3]
Partition 2:  [0] [1] [2] [3] [4]
               ↑
              Offset：每個 Partition 內從 0 開始遞增
```

**Partition 是並行度與順序保證的最小單位**：同一個 Partition 內嚴格有序，跨 Partition 不保證

**Segment 與保留策略**

每個 Partition 在磁碟上是一個目錄，切成多個 Segment（`.log` 加 `.index`、`.timeindex`），只有最新的 Active Segment 會被寫，舊的寫滿就關閉，之後依保留策略刪除或壓實

| 設定 | 預設 | 說明 |
| --- | --- | --- |
| `log.segment.bytes` | 1 GiB | 單一 Segment 上限 |
| `log.retention.hours` | 168（7 天） | 依時間保留，Topic 層級用 `retention.ms` 覆寫 |
| `log.retention.bytes` | -1（不限） | 依每個 Partition 的總大小保留 |
| `cleanup.policy` | `delete` | `delete` 過期即刪，`compact` 每個 Key 只留最新一筆 |

Log Compaction 適合「最新狀態」型資料，例如會員資料、商品價格，送出 Value 為 null 的訊息（Tombstone）代表刪掉這個 Key，Kafka 內部的 `__consumer_offsets` 就是 compact Topic

**訊息會落在哪個 Partition**

| 情境 | 分發方式 | 結果 |
| --- | --- | --- |
| 指定 Partition | 直接寫入 | 應用程式完全控制 |
| 有 Key | Key 雜湊後對分區數取餘數 | **同一個 Key 永遠進同一個 Partition** |
| 無 Key | Sticky 分區（3.3 起為 Uniform Sticky） | 先填滿一個 batch 再換下一個 Partition |
| 自訂 Partitioner | 實作介面 | 例如 VIP 客戶導向專屬 Partition |

> Java Client 用 murmur2 雜湊 Key，librdkafka（也就是 Confluent.Kafka 底層）預設的 partitioner 不一樣，如果同一個 Topic 同時有 Java 和 .NET 的 Producer，又依賴「同 Key 同 Partition」，要把 .NET 端的 `Partitioner` 設成 `Murmur2Random`

> 增加 Partition 會打亂 Key 的對應，因為公式是雜湊值對分區數取餘數，從 6 擴到 12，同一個 Key 可能換到別的 Partition，擴容前後的順序就沒保證了，而且 **Partition 只能增加不能減少**，需要依 Key 保序的 Topic，建立時就要預留足夠的數量

**Partition 數量怎麼抓**

- **並行度上限**：一個 Consumer Group 的有效 Consumer 數不會超過 Partition 數
- **吞吐估算**：大約取「目標吞吐 ÷ 單一 Partition 的寫入吞吐」和「目標吞吐 ÷ 單一 Consumer 的處理吞吐」兩者較大的，實際數字用 `kafka-producer-perf-test.sh` 在自己環境量
- **不要無限放大**：Partition 越多，檔案描述符、記憶體、Leader 選舉和複製的負擔越重，從預期尖峰的兩倍左右起步比較務實

**Offset 的四個位置**

- **Log End Offset（LEO）**：下一筆訊息將寫入的位置
- **High Watermark（HW）**：所有 ISR 都複製到的位置，**Consumer 只能讀到 HW 之前**，避免讀到之後可能因故障切換消失的資料
- **Committed Offset**：Consumer Group 提交的「下一筆要讀的位置」，存在 `__consumer_offsets`
- **Consumer Lag**：LEO 減 Committed Offset，代表還有多少沒處理

## How：Producer 的 acks、冪等與批次

應用程式 `send()` 時先序列化、決定 Partition，訊息進到記憶體裡的 RecordAccumulator 依 Partition 累積成 batch，等 batch 滿或 `linger.ms` 到期，Sender Thread 再把壓縮後的 batch 送給 Partition Leader，Leader 寫入本地 Log、Follower 來拉資料，最後依 `acks` 決定何時回應

| 設定 | 行為 | 可能遺失資料的情境 | 適用 |
| --- | --- | --- | --- |
| `acks=0` | 送出即成功 | 網路或 Broker 出錯時無聲遺失 | 可容忍遺失的指標 |
| `acks=1` | Leader 寫入就回應 | Leader 寫完、Follower 複製前掛掉 | 對延遲極敏感 |
| `acks=all` | 所有 ISR 寫入才回應 | 搭配 `min.insync.replicas=2` 時要同時失去所有已同步副本 | **生產環境預設** |

Java Client 從 Kafka 3.0 起預設就是 `acks=all` 加 `enable.idempotence=true`，很多舊文章寫「預設 acks=1」是 2.x 以前的行為，其他語言的 Client 預設值不一定相同，實務上在設定裡明寫，不依賴預設

**冪等 Producer**

網路逾時時，Producer 不知道上一個請求有沒有成功，只能重試，這就可能重複寫入，冪等 Producer 的做法：

- **Producer ID + Sequence Number**：Broker 為每個 Producer 分配 PID，Producer 為每個 Partition 的 batch 加上遞增序號
- **Broker 去重**：收到重複序號就丟棄並回成功，跳號就拒絕
- **範圍限制**：只保證單一 Producer Session、單一 Partition 內不重複，應用重啟拿到新 PID、或要跨 Partition 原子性，就要靠 Transaction

**批次、延遲與壓縮**

| 設定 | 預設（Java Client） | 調校方向 |
| --- | --- | --- |
| `batch.size` | 16 KiB | 調大到 64–256 KiB 提升吞吐，代價是記憶體 |
| `linger.ms` | 5（4.0 起，3.x 為 0） | 多等幾毫秒湊滿 batch，換更高吞吐和壓縮率 |
| `compression.type` | `none` | 建議 `lz4` 或 `zstd`，batch 越大效果越好 |
| `buffer.memory` | 32 MiB | 滿了 `send()` 會阻塞最多 `max.block.ms` |
| `delivery.timeout.ms` | 120000 | 一筆訊息從送出到放棄的總時限 |

在 .NET 用 Confluent.Kafka，以不遺失為優先的 Producer 長這樣：

```cs
var config = new ProducerConfig
{
    BootstrapServers = "localhost:29092,localhost:39092,localhost:49092",   // Lab 叢集開給主機的位址
    Acks = Acks.All,
    EnableIdempotence = true,
    CompressionType = CompressionType.Zstd,
    LingerMs = 20,
    BatchSize = 131072,
    MessageTimeoutMs = 120000,   // librdkafka 對應 delivery.timeout.ms 的設定
};

using var producer = new ProducerBuilder<string, string>(config).Build();

// 用 orderId 當 Key，同一筆訂單的事件永遠進同一個 Partition
var result = await producer.ProduceAsync("orders", new Message<string, string>
{
    Key = order.Id.ToString(),
    Value = JsonSerializer.Serialize(new OrderCreated(Guid.NewGuid(), order.Id, DateTimeOffset.UtcNow)),
});

logger.LogInformation("寫入 {TopicPartitionOffset}", result.TopicPartitionOffset);
```

`producer` 整個應用共用一個實例，送不出去時 `ProduceAsync` 會丟 `ProduceException`，要接住處理，不能當作已送出

逐筆 `await ProduceAsync` 只有在 ASP.NET 這種同時處理很多請求的場景才會自然湊成 batch，寫在單一迴圈裡，每筆都要等 `linger.ms` 加一次往返，吞吐很低，大量寫入改用 `Produce` 加 delivery handler，結束前呼叫 `Flush`

librdkafka 的部分預設值（例如 `batch.size`、`linger.ms`）和 Java Client 不同，調校時以 librdkafka 的 CONFIGURATION 文件為準

**順序保證**

- **Partition 內有序**：跨 Partition 沒有全域順序
- **冪等 + in-flight 5**：開了冪等，`max.in.flight.requests.per.connection` 到上限 5，重試也不會打亂同一 Partition 的順序
- **實體 ID 當 Key**：同一筆訂單的建立、付款、出貨要有序，就用訂單 ID 當 Key
- **全域順序代價很大**：只能用單一 Partition，等於放棄水平擴展，先確認業務真的需要

## How：Consumer 的 Offset 與投遞語意

Consumer 的核心是不斷 `poll()` 的迴圈：拉一批、處理、提交 Offset，提交的時機決定故障時會漏處理還是重複處理

| 設定 | 預設 | 說明 |
| --- | --- | --- |
| `enable.auto.commit` | `true` | 背景定期自動提交 |
| `auto.commit.interval.ms` | 5000 | 自動提交間隔 |
| `auto.offset.reset` | `latest` | 沒有已提交 Offset 時從哪開始 |
| `max.poll.records` | 500 | 單次最多幾筆（Java Client） |
| `max.poll.interval.ms` | 300000 | 兩次 poll 間隔超過就被踢出 Group 並觸發 Rebalance，設了 `group.instance.id` 的成員會延到 Session Timeout 到期才重分配 |

> 新服務上線卻收不到舊訊息？`auto.offset.reset` 預設是 `latest`，全新的 Consumer Group 只讀上線之後的新訊息，要補處理歷史資料就設 `earliest`，或上線前用 `kafka-consumer-groups.sh --reset-offsets` 指定起點

| 語意 | 做法 | 故障時 | 適用 |
| --- | --- | --- | --- |
| At-most-once | 先提交再處理 | 處理到一半當掉，訊息**遺失** | 可容忍遺失的監控資料 |
| At-least-once | 處理成功才提交 | 處理完、提交前當掉，訊息**重複** | **最常見**，搭配冪等消費 |
| Exactly-once | 把輸出和提交 Offset 綁進同一個 Transaction | 不漏不重，但只限 Kafka 讀寫 Kafka | 金額統計、Kafka Streams |

At-least-once 加冪等消費是預設組合，Confluent.Kafka 的寫法：

```cs
var config = new ConsumerConfig
{
    BootstrapServers = "localhost:29092",
    GroupId = "inventory-service",
    EnableAutoCommit = false,                       // 處理成功才手動提交
    AutoOffsetReset = AutoOffsetReset.Earliest,
    PartitionAssignmentStrategy = PartitionAssignmentStrategy.CooperativeSticky,
    GroupInstanceId = Environment.MachineName,      // Static Membership，名稱要固定且不重複
};

using var consumer = new ConsumerBuilder<string, string>(config).Build();
consumer.Subscribe("orders");

try
{
    while (true)
    {
        var cr = consumer.Consume(stoppingToken);
        try
        {
            await handler.HandleAsync(cr.Message.Value, stoppingToken);   // 內部以 eventId 去重，並做有限次重試
        }
        catch (Exception) when (!stoppingToken.IsCancellationRequested)
        {
            // 重試後仍失敗：寫進死信 Topic，寫成功才往下提交，producer 同前一段
            await producer.ProduceAsync("orders.dlt", cr.Message, stoppingToken);
        }
        consumer.Commit(cr);
    }
}
catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
{
    // 正常停機
}
finally
{
    consumer.Close();   // 正常離開 Group，不要只靠 Dispose
}
```

> Commit 記的是「讀到哪裡」，不是「哪幾筆成功」，把例外吞掉繼續跑，下一次提交就會蓋過失敗的那筆，訊息等於遺失，反過來完全不處理例外，一筆壞訊息就會讓整個 Partition 一直卡在原地，死信 Topic 是折衷，代價是那筆訊息脫離原本的順序

**Exactly-once 的真相**

- **三個零件**：冪等 Producer、Transaction（設定 `transactional.id`，用 `sendOffsetsToTransaction()` 把 Offset 一起提交）、下游 `isolation.level=read_committed`
- **Kafka Streams**：設 `processing.guarantee=exactly_once_v2` 就自動套用
- **限制**：保證範圍只在「從 Kafka 讀、寫回 Kafka」，處理過程呼叫外部 API 或寫外部資料庫，Kafka Transaction 管不到，還是要靠冪等設計

**冪等消費者**

```sql
-- 以事件 ID 當唯一鍵，重複的事件會被資料庫擋下
CREATE TABLE processed_events (
    event_id     UUID PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 同一個資料庫交易：先記錄事件 ID，再執行業務邏輯
BEGIN;
INSERT INTO processed_events (event_id) VALUES ('3f6c...')
    ON CONFLICT (event_id) DO NOTHING;
-- 上一行影響 0 筆代表處理過了，應用程式直接 ROLLBACK 並提交 Offset
UPDATE inventory SET reserved = reserved + 2 WHERE sku = 'A001';
COMMIT;
```

## Where：Replication、ISR 與故障切換

- **Leader / Follower**：每個 Partition 有 `replication.factor` 份副本，Leader 負責讀寫，Follower 持續向 Leader 拉資料
- **ISR**：和 Leader 保持同步的副本集合（含 Leader），Follower 超過 `replica.lag.time.max.ms`（預設 30 秒）沒跟上就被移出
- **故障切換**：Leader 掛掉時，Controller 從 ISR 選新 Leader，保證新 Leader 有所有已確認的訊息

舉例：Broker 1 是 Leader，LEO 120，Broker 2 也到 120 還在 ISR 裡，Broker 3 落後到 87 被移出 ISR，High Watermark 就停在 120，Consumer 只能讀到這之前

| 設定 | 層級 | 建議 | 說明 |
| --- | --- | --- | --- |
| `replication.factor` | Topic | 3 | 分散在不同 Broker，最好不同機架或可用區 |
| `min.insync.replicas` | Topic / Broker | 2 | `acks=all` 時至少 2 個 ISR 寫入成功，否則拒絕 |
| `acks` | Producer | `all` | 等 ISR 全部確認 |
| `unclean.leader.election.enable` | Topic / Broker | `false`（預設） | 禁止不在 ISR 的落後副本當 Leader |
| `broker.rack` | Broker | 依機架或 AZ | 副本分散在不同故障域 |

RF=3 加 `min.insync.replicas=2` 的意思是：壞 1 台照常讀寫，同時壞 2 台，Producer 會收到 `NotEnoughReplicasException`，這是刻意的，**寧可暫停寫入，也不要假裝成功卻遺失資料**

`unclean.leader.election.enable=true` 會在 ISR 全滅時讓落後副本上任，恢復比較快，但落後那段訊息永久遺失，只有「寧可遺失、不能停擺」的資料才考慮

## How：Consumer Group 與 Rebalance

- **一個 Partition 同時只給 Group 裡的一個 Consumer**，一個 Consumer 可以負責多個 Partition
- **Share Group 是例外**：KIP-932，Kafka 4.2 起可用於生產環境，多個 Consumer 能共同消費同一個 Partition、逐筆確認，不保證順序，適合任務分派，本文講的都是傳統 Consumer Group
- **不同 Group 互不影響**：各自維護 Offset，一份資料多方訂閱
- **Consumer 比 Partition 多就會閒置**

| 6 個 Partition | 分配 |
| --- | --- |
| 1 個 Consumer | 一人包辦 6 個 |
| 3 個 Consumer | 每人 2 個 |
| 6 個 Consumer | 每人 1 個，並行度上限 |
| 8 個 Consumer | 6 人各 1 個，2 人閒置 |

Consumer 加入、離開、當掉或超過 `max.poll.interval.ms` 沒 poll，都會觸發 Rebalance：

| 協定 | 行為 | 影響 |
| --- | --- | --- |
| Eager（舊式） | 所有 Consumer 先放棄全部 Partition 再重分 | Stop-the-world，整個 Group 停止消費 |
| Cooperative（增量） | 只搬需要移轉的 Partition | 影響大幅縮小，用 `CooperativeStickyAssignor` |
| KIP-848（4.0 GA） | 分配邏輯移到 Broker 端的 Group Coordinator，Consumer 透過心跳增量同步 | 不再需要全組同步屏障，更快更穩 |

```txt
# Kafka 4.x Consumer 啟用 KIP-848 新協定
group.protocol=consumer
```

新協定需要 Broker 和 Client 都支援，舊 Client 繼續用 `group.protocol=classic`，.NET 端要看 Confluent.Kafka 和 librdkafka 的版本是否已支援，遷移前先查 Release Notes

**減少不必要的 Rebalance**

- **處理太慢**：調小 `max.poll.records`，或把重度處理移出 poll 迴圈
- **Static Membership**：設 `group.instance.id`，滾動重啟時用同一個 ID 在 Session Timeout 內回來就不會 Rebalance，Kubernetes 的 Deployment 每次部署 Pod 名稱都會變，要用 StatefulSet 才有固定名稱
- **監控頻率**：頻繁 Rebalance 通常代表 Consumer 不健康或處理時間不穩

## Where：實務應用

**微服務解耦**

- **事件是已經發生的事實**：用過去式命名，`OrderCreated`、`PaymentCompleted`，不是 `CreateOrder` 這種命令
- **Schema 要版本管理**：Schema Registry 搭配 Avro、Protobuf 或 JSON Schema，遵守向後相容，只新增選填欄位、不刪欄位、不改型別
- **必帶欄位**：`eventId` 給消費端去重，`occurredAt` 記錄時間，`aggregateId` 當 Key 保證順序

**Outbox Pattern：解決雙寫問題**

訂單服務先寫資料庫再發事件，如果資料庫成功、發事件前當掉，下游永遠不知道這筆訂單，反過來先發事件再寫資料庫，可能發出一個根本不存在的訂單

解法是把業務資料和事件寫在**同一個資料庫交易**裡（`orders` 和 `outbox` 兩張表同生共死），再由 Relay 把 outbox 的事件送進 Kafka，常見做法是 Debezium 透過 CDC 讀 PostgreSQL 的 WAL，Relay 可能重送，所以**消費端仍然必須冪等**

Outbox 在 .NET 和 EF Core 裡怎麼實作，DDD 系列的 [Domain Event 與 Outbox](/posts/ddd-domain-event-outbox/) 有完整的程式碼，這裡不重複

**日誌收集管線**

Fluent Bit、Vector、Filebeat 這類收集器把日誌送進 Kafka，下游再分別寫進 Elasticsearch 或 Loki、物件儲存、即時告警系統，日誌後端維護或變慢時，資料先堆在 Kafka，不會反壓到應用程式，前提是下游要在保留時間內追上，過期的 Segment 不管有沒有人消費過都會刪除，能容忍少量遺失的日誌 Topic，可以用 `acks=1` 和較短的保留時間換取更高吞吐

**流量削峰**

搶購尖峰每秒 50,000 筆請求，API 層只做輕量驗證、寫進 Kafka、立刻回應「排隊中」，訂單 Worker 依資料庫能承受的速度（例如每秒 5,000 筆）穩定消化，處理完再通知用戶，尖峰過後 Lag 逐漸歸零，資料庫全程不會被打爆

代價是**最終一致性**：用戶要等處理結果，UI 和業務流程都要支援「處理中」狀態

**Consumer Lag 是第一指標**

- **Lag 持續上升**：消費跟不上生產，在 Partition 數以內擴 Consumer，或優化處理邏輯，落後時間逼近 `retention.ms` 時要先調長保留時間（並確認磁碟夠用），否則還沒消費的訊息會直接被刪掉
- **收集方式**：Kafka Exporter 或 JMX Exporter 加 Prometheus，在 Grafana 設告警，細節在 [可觀測性三要素](/posts/observability-otel/)
- **建議告警**：Consumer Lag、Under-Replicated Partitions、Offline Partitions、Active Controller 數（應恆為 1）、請求延遲

## Lab：三節點 KRaft 叢集與故障演練

在裝好 Docker 與 Compose 的 Ubuntu 24.04 上，用官方 `apache/kafka` 映像檔建 Combined 模式的三節點叢集，觀察 Partition 分配、Rebalance、Lag 與節點故障時的 ISR 變化，Docker 基礎見 [Docker 容器化實戰](/posts/docker-containerization/)

**Step 1：compose.yaml**

```yaml
x-kafka-env: &kafka-env
  KAFKA_PROCESS_ROLES: broker,controller
  KAFKA_LISTENERS: PLAINTEXT://:19092,CONTROLLER://:9093,PLAINTEXT_HOST://:9092
  KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT,PLAINTEXT_HOST:PLAINTEXT
  KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER
  KAFKA_INTER_BROKER_LISTENER_NAME: PLAINTEXT
  KAFKA_CONTROLLER_QUORUM_VOTERS: 1@kafka-1:9093,2@kafka-2:9093,3@kafka-3:9093
  CLUSTER_ID: 4L6g3nShT-eMCtK--X86sw
  KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 3
  KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 3
  KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 2
  KAFKA_DEFAULT_REPLICATION_FACTOR: 3
  KAFKA_MIN_INSYNC_REPLICAS: 2
  KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: 0

services:
  kafka-1:
    image: apache/kafka:4.1.0
    hostname: kafka-1
    container_name: kafka-1
    ports:
      - "127.0.0.1:29092:9092"
    environment:
      <<: *kafka-env
      KAFKA_NODE_ID: 1
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://kafka-1:19092,PLAINTEXT_HOST://localhost:29092

  kafka-2:
    image: apache/kafka:4.1.0
    hostname: kafka-2
    container_name: kafka-2
    ports:
      - "127.0.0.1:39092:9092"
    environment:
      <<: *kafka-env
      KAFKA_NODE_ID: 2
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://kafka-2:19092,PLAINTEXT_HOST://localhost:39092

  kafka-3:
    image: apache/kafka:4.1.0
    hostname: kafka-3
    container_name: kafka-3
    ports:
      - "127.0.0.1:49092:9092"
    environment:
      <<: *kafka-env
      KAFKA_NODE_ID: 3
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://kafka-3:19092,PLAINTEXT_HOST://localhost:49092
```

`PLAINTEXT` 給容器之間用，`PLAINTEXT_HOST` 給主機上的程式用，前面的 .NET 範例連的就是 `localhost:29092` 這組，映像檔版本請依 Docker Hub 上最新的穩定版調整

```bash
docker compose up -d
docker compose ps

# 在 kafka-1 容器內執行 Kafka CLI 的小函式
k() { docker exec -it kafka-1 /opt/kafka/bin/"$@"; }
BS="--bootstrap-server kafka-1:19092"
```

`k` 和 `BS` 只在目前的 Shell 有效，後面每開一個新終端機都要先貼一次這兩行

**Step 2：確認 Quorum**

```bash
k kafka-metadata-quorum.sh $BS describe --status
```

輸出裡的 `LeaderId` 是目前的 Active Controller，`CurrentVoters` 要包含 1、2、3

**Step 3：建立 Topic 看 Partition 分佈**

```bash
k kafka-topics.sh $BS --create --topic orders --partitions 6 --replication-factor 3
k kafka-topics.sh $BS --describe --topic orders
```

```txt
Topic: orders  PartitionCount: 6  ReplicationFactor: 3  Configs: min.insync.replicas=2
  Topic: orders  Partition: 0  Leader: 1  Replicas: 1,2,3  Isr: 1,2,3
  Topic: orders  Partition: 1  Leader: 2  Replicas: 2,3,1  Isr: 2,3,1
  Topic: orders  Partition: 2  Leader: 3  Replicas: 3,1,2  Isr: 3,1,2
  ...
```

Leader 平均分散在三台 Broker，每個 Partition 3 份副本全在 ISR 裡

**Step 4：驗證同 Key 同 Partition**

```bash
# 終端機 A：Consumer 印出 Partition 與 Key
k kafka-console-consumer.sh $BS --topic orders --group order-service \
  --property print.partition=true --property print.key=true

# 終端機 B：以 key:value 寫入
k kafka-console-producer.sh $BS --topic orders \
  --property parse.key=true --property key.separator=:
> order-1001:created
> order-1002:created
> order-1001:paid
> order-1001:shipped
```

`order-1001` 的三筆事件都出現在同一個 Partition，並依 created、paid、shipped 的順序被消費，Console 工具的參數名稱在不同 4.x 版本可能調整，提示 `--property` 已棄用時照提示改

**Step 5：觀察 Rebalance**

```bash
# 終端機 C：第二個同 Group 的 Consumer
k kafka-console-consumer.sh $BS --topic orders --group order-service \
  --property print.partition=true --property print.key=true

# 終端機 D：看分配
k kafka-consumer-groups.sh $BS --describe --group order-service
```

6 個 Partition 被兩個 Consumer 平分，關掉終端機 C 再 `--describe`，所有 Partition 回到剩下那一個

**Step 6：製造 Lag**

```bash
# 先關掉所有 Consumer，灌 10 萬筆
k kafka-producer-perf-test.sh --topic orders --num-records 100000 \
  --record-size 200 --throughput -1 \
  --producer-props bootstrap.servers=kafka-1:19092 acks=all

k kafka-consumer-groups.sh $BS --describe --group order-service
```

每個 Partition 的 `LAG` 約 1.6 萬（10 萬 ÷ 6），`CONSUMER-ID` 是空的，重新啟動 Consumer 再查，Lag 逐步歸零

**Step 7：重設 Offset 重播**

```bash
# Group 沒有活躍成員才能重設，先 --dry-run 預覽
k kafka-consumer-groups.sh $BS --group order-service --topic orders \
  --reset-offsets --to-earliest --dry-run
k kafka-consumer-groups.sh $BS --group order-service --topic orders \
  --reset-offsets --to-earliest --execute
```

**Step 8：停掉一台 Broker**

```bash
docker stop kafka-2
k kafka-topics.sh $BS --describe --topic orders
```

原本 Broker 2 當 Leader 的 Partition 切到其他 Broker，每個 Partition 的 `Isr` 只剩兩個，仍滿足 `min.insync.replicas=2`，`acks=all` 寫入照樣成功

```bash
k kafka-topics.sh $BS --describe --under-replicated-partitions
docker start kafka-2     # 追上進度後重新回到 ISR
```

這個 Lab 每個節點也是 Controller，同時停兩台，Quorum 失去過半，整個叢集的中繼資料操作都會停擺，這正是生產環境要把 Controller 和 Broker 分開、放在不同故障域的原因

**清理**

```bash
docker compose down -v
```

## 自我檢查

**知識**

- 6 個 Partition 的 Topic，同一 Group 起了 8 個 Consumer，實際有幾個在工作？要提升並行度該怎麼做？有什麼副作用？
- RF=3、`min.insync.replicas=2`、`acks=all`，同時壞兩台 Broker 會怎樣？為什麼這是刻意的設計？
- Kafka 支援 Exactly-once，為什麼 Consumer 處理完呼叫外部支付 API 仍可能重複扣款？該怎麼設計？

**技能**

- 在 Lab 叢集把某個 Consumer 的處理時間拉長，觀察 `max.poll.interval.ms` 逾時造成的 Rebalance，再用調小 `max.poll.records` 或把重度處理移出 poll 迴圈消除它
- 做一個 Outbox 原型：同一個交易寫業務表和 outbox 表，Relay 把事件送進 Kafka，消費端用 `eventId` 去重

**情境**

- 雙 11 開始 5 分鐘，訂單 Topic 的 Lag 從 0 暴增到 300 萬還在漲，資料庫 CPU 90%，你會先看哪些指標、哪些手段能立刻做、哪些不能做（例如臨時大量增加 Partition 的風險），活動後怎麼做容量規劃

## 重點整理

- **架構**：新叢集一律 KRaft，生產環境 Controller 與 Broker 分開，Controller 3 或 5 台分散故障域，舊 ZooKeeper 叢集先在 3.x 遷移再升 4.x
- **可靠性**：RF=3、`min.insync.replicas=2`、`acks=all`、冪等 Producer，unclean leader election 保持關閉，預設 At-least-once 加冪等消費，跨系統一致性用 Outbox
- **擴展與維運**：依 Key 分區保序，Partition 數建立時預留，用 Cooperative 或 KIP-848 協定減少 Rebalance 衝擊，Consumer Lag 和 Under-Replicated Partitions 納入告警

參考：[Apache Kafka 官方文件](https://kafka.apache.org/documentation/)、[KIP-500](https://cwiki.apache.org/confluence/display/KAFKA/KIP-500%3A+Replace+ZooKeeper+with+a+Self-Managed+Metadata+Quorum)、[KIP-848](https://cwiki.apache.org/confluence/display/KAFKA/KIP-848%3A+The+Next+Generation+of+the+Consumer+Rebalance+Protocol)、[confluent-kafka-dotnet](https://github.com/confluentinc/confluent-kafka-dotnet)

Kafka 到這裡告一段落，[下一篇](/posts/postgresql-memory-tuning/)進入資料庫，從 PostgreSQL 的記憶體與 MVCC 開始
