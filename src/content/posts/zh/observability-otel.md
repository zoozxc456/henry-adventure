---
title: 可觀測性三要素實戰：Prometheus、Loki 與 OpenTelemetry 分散式追蹤
description: "系統出事時，能多快回答哪裡壞了、為什麼壞：從 RED 與 USE 與 SLO 挑指標，Prometheus 的 Pull 模型與 PromQL 與 Alertmanager，ELK 與 Loki 的日誌取捨與 Grafana Alloy，到 OpenTelemetry 的 Trace Context 與 Collector 與 Sampling，用 trace_id 把三種訊號串起來，並回答錯誤預算燃燒率告警怎麼寫、.NET 怎麼加業務指標、既有的 Serilog 要不要換、該自架還是用託管，附完整 Lab"
pubDate: 2026-11-06
tags: [observability, opentelemetry, prometheus, devops]
series: architect-handbook
draft: true
seriesOrder: 17
---

使用者說「結帳要 3 秒」，請求穿過 Gateway、訂單、庫存、付款、PostgreSQL、Kafka，每個服務的平均延遲看起來都正常，Henry 第一次遇到這種案子時只有一堆各自為政的 log，查了一下午才發現是付款服務偶爾卡 2.6 秒，那之後才認真把可觀測性當成架構的一部分，不是上線後才補的東西

## What：監控與可觀測性

傳統監控是「預先知道要看什麼」：CPU 超過 90% 就告警，但在微服務架構下，一個請求可能穿越十幾個服務，真正的問題往往是事先沒想到的組合（某個版本加某個地區加某種輸入），**可觀測性**指的是只靠系統對外輸出的訊號（Metrics、Logs、Traces），就能回答任何關於內部狀態的問題，而不需要重新部署程式加 log

| 比較 | 監控 | 可觀測性 |
| --- | --- | --- |
| 回答的問題 | 有沒有壞？ | 為什麼壞、壞在哪？ |
| 面對的問題 | 已知的未知 | 未知的未知 |
| 主要手段 | 儀表板加閾值告警 | 高維度資料、任意切片查詢、訊號關聯 |
| 適用架構 | 單體、少量主機 | 微服務、雲原生、分散式系統 |

| 訊號 | 本質 | 擅長回答 | 成本特性 |
| --- | --- | --- | --- |
| Metrics | 定期取樣的數值時間序列 | 趨勢、告警、容量規劃：「錯誤率是否上升？」 | 便宜，儲存量與流量無關 |
| Logs | 離散事件的詳細紀錄 | 單一事件的細節：「這筆訂單為什麼失敗？」 | 隨流量線性成長，最貴 |
| Traces | 一個請求跨服務的因果鏈 | 延遲分佈與依賴關係：「慢在哪個服務？」 | 中等，通常需要取樣 |

三者串起來的排查路徑是：Metrics 告警（P95 延遲超過 500ms）、Traces 找出哪個 Span 最慢、Logs 看同一個 `trace_id` 的錯誤細節、定位根因（某個 SQL 缺少索引）

**該收哪些指標**

| 方法 | 適用對象 | 指標 |
| --- | --- | --- |
| **RED** | 服務（API、微服務） | Rate（每秒請求數）、Errors（錯誤率）、Duration（延遲分佈） |
| **USE** | 資源（CPU、磁碟、網卡、連線池） | Utilization（使用率）、Saturation（飽和度或排隊）、Errors（錯誤數） |
| **Four Golden Signals**（Google SRE） | 面向使用者的系統 | Latency、Traffic、Errors、Saturation |

**SLI、SLO 與錯誤預算**

- **SLI**：可量測的服務品質指標，例如「成功請求數除以總請求數」、「延遲小於 300ms 的請求比例」
- **SLO**：對 SLI 設定的目標，例如「30 天內可用性大於等於 99.9%」
- **SLA**：對外的合約承諾，通常比 SLO 寬鬆，違反時有賠償
- **錯誤預算**：`1 - SLO`，99.9% 的 30 天錯誤預算是 30 × 24 × 60 × 0.1% 約等於 **43.2 分鐘**，預算還多就大膽發布新功能，快用完就凍結發布、優先修穩定性

> 告警應該針對「症狀」而不是「原因」：「CPU 90%」不一定影響使用者，半夜叫醒人卻沒事可做，久了大家就會忽略告警，好的告警是「使用者正在受影響」的訊號，例如錯誤率上升、延遲超標、錯誤預算燃燒速度（Burn Rate）過快，CPU、磁碟這類原因指標放在儀表板上供排查即可

## How：Metrics 與 Prometheus

Prometheus Server 內含 Scrape、TSDB 與 Rule 評估，定期 Pull 各個目標（應用程式的 `/metrics`、`node_exporter` 主機指標、`postgres_exporter` 資料庫指標），Service Discovery 負責自動發現目標，觸發的告警交給 Alertmanager 分組、抑制、路由到 Slack、Email 或 PagerDuty，Grafana 以 PromQL 查詢，需要長期保存時用 `remote_write` 送到 Thanos、Mimir 或 VictoriaMetrics

- **Pull 模型**：Prometheus 主動定期（`scrape_interval`，常見 15s 到 30s）向目標的 HTTP `/metrics` 抓資料，好處是 Prometheus 掌握節奏、目標掛掉立刻知道（`up == 0`），短命的批次任務則可透過 Pushgateway 推送
- **Exporter**：把不會說 Prometheus 格式的系統翻成 `/metrics`，例如 `node_exporter`、`postgres_exporter`、`blackbox_exporter`（從外部探測 HTTP、TCP、ICMP）
- **TSDB**：本地時序資料庫，資料先寫入記憶體與 WAL，每 2 小時壓縮成一個 Block 落地，依 `--storage.tsdb.retention.time` 保留（預設 15 天）

> Prometheus 3.0（2024 年底發布）帶來新版 UI、UTF-8 指標名稱支援，以及原生的 OTLP 接收端（需以 `--web.enable-otlp-receiver` 開啟），讓 OpenTelemetry SDK 可以直接把指標推進 Prometheus

每條時間序列由「指標名稱加一組 Labels」唯一識別：

```txt
http_requests_total{method="GET", route="/api/orders", status="200"}  1027
http_request_duration_seconds_bucket{route="/api/orders", le="0.5"}   981
```

| 類型 | 特性 | 典型用途 | 正確用法 |
| --- | --- | --- | --- |
| Counter | 只增不減（重啟歸零） | 請求數、錯誤數、傳輸位元組 | 一定要搭配 `rate()` 或 `increase()`，看原始值沒有意義 |
| Gauge | 可增可減的當下值 | 記憶體用量、佇列長度、連線數 | 直接看值，或用 `avg_over_time()` 平滑 |
| Histogram | 依 `le` 分桶累計，加 `_sum`、`_count` | 延遲、回應大小 | 用 `histogram_quantile()` 在伺服器端算分位數，**可跨實例聚合** |
| Summary | 客戶端直接算好分位數 | 單一實例的精確分位數 | 分位數**無法跨實例聚合**，多實例服務優先用 Histogram |

**PromQL 必備語法**

```txt
# 每秒請求數（過去 5 分鐘平均），依路由加總
sum by (route) (rate(http_requests_total[5m]))

# 錯誤率（5xx 佔比）
sum(rate(http_requests_total{status=~"5.."}[5m]))
  /
sum(rate(http_requests_total[5m]))

# P95 延遲：先 rate 每個 bucket，再依 le 聚合，最後算分位數
histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))

# 主機 CPU 使用率（扣掉 idle）
100 * (1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])))

# 磁碟可用空間低於 10%
node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes < 0.1

# 哪些目標抓不到
up == 0
```

| 函式 | 說明 | 使用時機 |
| --- | --- | --- |
| `rate(x[5m])` | 區間內的每秒平均增加率，自動處理 Counter 重置 | 告警、儀表板的預設選擇 |
| `irate(x[5m])` | 只用區間內最後兩個樣本算瞬時速率 | 想看劇烈波動的短期圖表，**不適合告警** |
| `increase(x[1h])` | 區間內的總增加量 | 「過去一小時有幾筆失敗」 |
| `sum by (label)` | 依指定 Label 聚合，其他 Label 丟掉 | 從實例層級彙整到服務層級 |

> `rate()` 的區間至少要是抓取間隔的 4 倍：`scrape_interval` 為 15s 時用 `[1m]` 以上，區間太短會因為樣本不足而出現斷線或數值跳動，另外**務必先 `rate()` 再 `sum()`**，反過來做會讓 Counter 重置的修正失效

**Recording Rule 與 Alerting Rule**

Recording Rule 把昂貴的查詢預先算好存成新指標，命名慣例是 `level:metric:operations`，Alerting Rule 則在條件成立時送出告警，前面說好的告警要看錯誤預算的燃燒速度，寫成規則長這樣（SLO 為 30 天 99.9%，錯誤預算 0.1%）：

```yaml
groups:
  - name: orders-api
    rules:
      - record: route:http_request_duration_seconds:p95_5m
        expr: histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))

  - name: orders-api-slo
    rules:
      # 同一條算式，算五個時間窗的錯誤率
      - record: job:http_requests:error_ratio_5m
        expr: |
          sum by (job) (rate(http_requests_total{status=~"5.."}[5m]))
            / sum by (job) (rate(http_requests_total[5m]))
      - record: job:http_requests:error_ratio_30m
        expr: |
          sum by (job) (rate(http_requests_total{status=~"5.."}[30m]))
            / sum by (job) (rate(http_requests_total[30m]))
      - record: job:http_requests:error_ratio_1h
        expr: |
          sum by (job) (rate(http_requests_total{status=~"5.."}[1h]))
            / sum by (job) (rate(http_requests_total[1h]))
      - record: job:http_requests:error_ratio_6h
        expr: |
          sum by (job) (rate(http_requests_total{status=~"5.."}[6h]))
            / sum by (job) (rate(http_requests_total[6h]))
      - record: job:http_requests:error_ratio_3d
        expr: |
          sum by (job) (rate(http_requests_total{status=~"5.."}[3d]))
            / sum by (job) (rate(http_requests_total[3d]))

      # 快燒：馬上叫人，門檻是「燃燒率 × 錯誤預算」
      - alert: ErrorBudgetFastBurn
        expr: |
          (
            job:http_requests:error_ratio_1h > (14.4 * 0.001)
            and job:http_requests:error_ratio_5m > (14.4 * 0.001)
          )
          or
          (
            job:http_requests:error_ratio_6h > (6 * 0.001)
            and job:http_requests:error_ratio_30m > (6 * 0.001)
          )
        labels:
          severity: critical
        annotations:
          summary: "{{ $labels.job }} is burning its error budget too fast"
          runbook_url: "https://wiki.example.com/runbooks/error-budget-burn"

      # 慢燒：開單，上班時間處理
      - alert: ErrorBudgetSlowBurn
        expr: |
          job:http_requests:error_ratio_3d > (1 * 0.001)
          and job:http_requests:error_ratio_6h > (1 * 0.001)
        labels:
          severity: warning
        annotations:
          summary: "{{ $labels.job }} will miss its SLO at the current error rate"
```

**燃燒率**是「目前錯誤率 ÷ 錯誤預算」，等於 1 代表剛好在 30 天用完，等於 14.4 代表一小時就燒掉整個月的 2%（14.4 × 1 小時 ÷ 720 小時），三組時間窗與門檻取自 [Google SRE Workbook](https://sre.google/workbook/alerting-on-slos/) 的建議值：

| 長時間窗 | 短時間窗 | 燃燒率 | 觸發時已用掉的預算 | 動作 |
| --- | --- | --- | --- | --- |
| 1 小時 | 5 分鐘 | 14.4 | 2% | 叫人 |
| 6 小時 | 30 分鐘 | 6 | 5% | 叫人 |
| 3 天 | 6 小時 | 1 | 10% | 開單 |

長時間窗確認「真的燒掉了有意義的量」，短時間窗確認「現在還在燒」，問題修好後幾分鐘告警就會解除，所以不需要再加 `for`，和「錯誤率超過 5% 持續 5 分鐘」這種固定門檻相比（假設流量穩定、錯誤率維持不變）：

| 錯誤率從 0 升到 | 燃燒率 | 預算多久用完 | 固定門檻 5% | 燃燒率規則 |
| --- | --- | --- | --- | --- |
| 100% | 1000 | 43 分鐘 | 5 分鐘多 | 約 1 分鐘叫人 |
| 5% | 50 | 14.4 小時 | 剛好壓在門檻，不一定會響 | 約 17 分鐘叫人 |
| 1% | 10 | 3 天 | 永遠不響 | 約 3.6 小時叫人 |
| 0.2% | 2 | 15 天 | 永遠不響 | 約 36 小時開單 |

兩個前提要先確認：3 天的時間窗需要 Prometheus 保留至少 3 天的資料，而且流量要夠，一小時只有 100 個請求的服務，失敗一筆就是 1% 錯誤率、燃燒率 10，這種服務要合併幾個相關服務一起算、補固定頻率的合成請求，或放寬 SLO，SLO 換成 99.5% 時，把所有 `0.001` 改成 `0.005` 即可，燃燒率的倍數不用動

**Alertmanager：分組、抑制與路由**

Prometheus 只負責判斷該不該告警，Alertmanager 負責告警要怎麼送、送給誰、要不要合併：

```yaml
route:
  receiver: team-default
  group_by: ["alertname", "service"]
  group_wait: 30s          # 同一組的第一則告警等 30 秒，收集同時發生的告警一起送
  group_interval: 5m       # 同一組有新告警時，最快每 5 分鐘送一次
  repeat_interval: 4h      # 問題持續未解時，每 4 小時提醒一次
  routes:
    - matchers: ['severity="critical"']
      receiver: oncall-pager
    - matchers: ['team="dba"']
      receiver: dba-slack

inhibit_rules:
  # 整台主機掛了，就不要再送這台主機上各服務的 warning 告警
  # node 是抓取時用 relabel 加上的主機名稱，instance 帶有 Port，同一台主機上各服務的值並不相同
  - source_matchers: ['alertname="NodeDown"']
    target_matchers: ['severity="warning"']
    equal: ["node"]
```

- **Grouping**：100 個 Pod 同時出錯，合併成一則通知，而不是 100 則
- **Inhibition**：根因告警觸發時，壓制它造成的下游告警
- **Silence**：維護期間在 UI 上暫時靜音特定告警

**Cardinality：Prometheus 的頭號殺手**

每一種 Label 值的組合都是一條獨立的時間序列，`route`（20 種）× `status`（10 種）× `instance`（50 台）等於 1 萬條，還算可控，但只要加上一個 `user_id`（100 萬種），最多會變成 100 億條，記憶體直接爆掉

> 禁止當作 Label 的值：user_id、email、request_id、trace_id、完整 URL（含查詢參數）、時間戳記、錯誤訊息全文，這些高基數資訊應該放在 Logs 或 Traces，路由請用樣板形式（`/api/orders/:id`），而不是實際路徑（`/api/orders/12345`），可在 Prometheus UI 的 Status 的 TSDB Status 查看哪些指標的序列數最多

單一 Prometheus 是單機架構，本地保留期有限、也不支援叢集，需要長期保存或跨叢集全域查詢時，透過 `remote_write` 搭配：

| 方案 | 特色 |
| --- | --- |
| Thanos | Sidecar 模式，把 Block 上傳到物件儲存（S3、GCS），提供全域查詢與降採樣 |
| Grafana Mimir | 水平擴展的多租戶長期儲存，接收 remote_write |
| VictoriaMetrics | 相容 PromQL 的高效能時序資料庫，資源用量低，單機版即可承載大量序列 |

## How：Grafana 儀表板與告警

Grafana 本身不儲存資料，而是統一的視覺化與查詢入口，同一個畫面可以混合 Prometheus（指標）、Loki（日誌）、Jaeger 與 Tempo（追蹤）、PostgreSQL 等資料來源，儀表板設計有五個原則：

1. **由上而下、由粗到細**：最上排放服務的 RED 與 SLO 狀態，往下才是各元件的 USE 指標，最底部是細節
2. **善用變數**：以 `$service`、`$instance`、`$env` 下拉選單切換，一份儀表板服務所有環境
3. **延遲看分位數，不看平均**：平均值會掩蓋長尾，至少同時呈現 P50、P95、P99
4. **儀表板即程式碼**：把 Dashboard JSON 與資料來源設定放進 Git，透過 Provisioning 自動載入，避免「只有某人知道怎麼改」
5. **從社群範本起步**：例如 node_exporter 的官方社群儀表板，再依團隊需求裁剪

| 比較 | Prometheus + Alertmanager | Grafana Alerting |
| --- | --- | --- |
| 資料來源 | 僅 PromQL | 可跨多種資料來源（含 Loki 日誌查詢） |
| 規則管理 | YAML 檔案，適合 GitOps | UI 設定，也支援 Provisioning 與 API |
| 適合情境 | 以 Prometheus 為核心的指標告警 | 需要對日誌或非 Prometheus 資料告警 |

同一類告警只在一個地方維護，避免兩邊重複觸發、互相打架

## How：Logging

```txt
# 非結構化：人看得懂，機器很難切欄位
2026-11-06 10:12:01 ERROR order 8812 failed for user 42: payment timeout after 3000ms

# 結構化 JSON：每個欄位都能直接過濾、統計、關聯
{"ts":"2026-11-06T10:12:01.532Z","level":"error","service":"orders-api","msg":"payment timeout","order_id":8812,"user_id":42,"duration_ms":3000,"trace_id":"4bf92f3577b34da6a3ce929d0e0e4736"}
```

- **固定欄位**：`ts`（ISO 8601、UTC）、`level`、`service`、`msg`、`trace_id`、`span_id`
- **`msg` 保持固定字串**：變動的值放到獨立欄位，才能用 `msg` 做分組統計
- **只寫 stdout 與 stderr**：收集與轉送交給平台（容器執行環境加收集代理）
- **絕不記錄**密碼、Token、完整信用卡號等敏感資訊

| 等級 | 使用時機 | 生產環境 |
| --- | --- | --- |
| DEBUG | 開發除錯的細節 | 預設關閉，必要時動態開啟 |
| INFO | 重要的業務事件（訂單建立、使用者登入） | 開啟 |
| WARN | 異常但可自動恢復（重試成功、降級） | 開啟 |
| ERROR | 需要人關注的失敗（請求失敗、外部服務錯誤） | 開啟，可作為告警來源 |

ELK 的流程是收集（Beats 或 Elastic Agent）、Logstash 解析轉換、Elasticsearch 全文倒排索引、Kibana 查詢視覺化，PLG 則是 Grafana Alloy（取代 Promtail）收集、Loki 只索引 Labels、Grafana 用 LogQL 查詢：

| 比較 | ELK（Elasticsearch） | PLG（Loki） |
| --- | --- | --- |
| 索引方式 | 對每個欄位與全文建立倒排索引 | **只對 Labels 建索引**，日誌內容壓縮後存入物件儲存 |
| 查詢能力 | 任意欄位全文搜尋、複雜聚合、極快 | 先用 Labels 縮小範圍，再對內容做過濾（類似分散式 grep） |
| 儲存成本 | 高，索引常與原始資料同等量級，需要大量 SSD 與記憶體 | 低，可放在 S3、GCS 等物件儲存 |
| 維運複雜度 | 高：分片、副本、JVM Heap、索引生命週期管理 | 較低，且與 Prometheus 的 Label 模型一致 |
| 適合情境 | 安全分析（SIEM）、需要全文檢索與複雜分析 | 雲原生維運日誌、成本敏感、已使用 Grafana 生態系 |

ELK 中的 Logstash 以 `input`、`filter`（grok、json、mutate）、`output` 管線處理日誌，輕量環境也常以 Fluent Bit 取代 Logstash 做收集與轉送（俗稱 EFK）

**Loki 的 Label 設計**

Loki 的效能完全取決於 Label 設計，原則和 Prometheus 一樣：**低基數**

| 適合當 Label | 不適合當 Label（放在日誌內容裡） |
| --- | --- |
| `env`、`cluster`、`namespace`、`app`、`container` | `trace_id`、`user_id`、`order_id`、`ip` |
| `level`（值固定只有幾種） | `msg` 全文、`url`、時間戳記 |

查詢時先用 Labels 選出 Stream，再用管線過濾內容：

```txt
# 選出 orders-api 的日誌中包含 timeout 的行
{app="orders-api", env="prod"} |= "timeout"

# 解析 JSON 後依欄位過濾
{app="orders-api"} | json | level="error" | duration_ms > 1000

# 用日誌產生指標：每分鐘錯誤數，依服務分組
sum by (app) (count_over_time({env="prod"} | json | level="error" [1m]))

# 用 trace_id 撈出同一個請求的所有日誌
{env="prod"} |= "4bf92f3577b34da6a3ce929d0e0e4736"
```

> Promtail 已於 2026 年 3 月 2 日結束支援，不會再有任何更新，包含安全修補，還在用的環境應盡快遷移到 **Grafana Alloy**，它是 Grafana 的 OpenTelemetry Collector 發行版，一個代理程式即可同時收集日誌、指標與追蹤，既有的 Promtail 設定可用 `alloy convert --source-format=promtail` 協助轉換

Alloy 使用宣告式的元件設定語法，每個元件把資料轉送（`forward_to`）給下一個元件，形成管線：

```txt
// 自動發現本機的 Docker 容器
discovery.docker "containers" {
  host = "unix:///var/run/docker.sock"
}

// 把容器名稱轉成 container label（去掉開頭的 /）
discovery.relabel "containers" {
  targets = discovery.docker.containers.targets
  rule {
    source_labels = ["__meta_docker_container_name"]
    regex         = "/(.*)"
    target_label  = "container"
  }
}

// 讀取容器日誌並送往 Loki
loki.source.docker "default" {
  host          = "unix:///var/run/docker.sock"
  targets       = discovery.docker.containers.targets
  relabel_rules = discovery.relabel.containers.rules
  forward_to    = [loki.write.local.receiver]
}

loki.write "local" {
  endpoint {
    url = "http://loki:3100/loki/api/v1/push"
  }
}
```

## How：Tracing 與 OpenTelemetry

**Trace** 是一個請求從進入系統到完成的完整旅程，由唯一的 `trace_id`（128 bit）識別，**Span** 是 Trace 中的一個工作單元（一次 HTTP 呼叫、一次 SQL 查詢），包含 `span_id`、`parent_span_id`、開始與結束時間、屬性、事件與狀態，所有 Span 依父子關係組成一棵樹，在 UI 上呈現為瀑布圖，以前面結帳的例子來看：Gateway 建立 Root Span 並產生 `trace_id`，帶 `traceparent` 標頭轉發給訂單服務，訂單服務查 PostgreSQL 是一個 Child Span，再帶 `traceparent` 呼叫付款服務，付款那個 Span 花了 2.6 秒，總耗時 3.1 秒，瀑布圖一眼就看到慢在哪

OpenTelemetry（OTel）是 CNCF 專案，由 OpenTracing 與 OpenCensus 合併而成，定義了與廠商無關的 **API、SDK、資料格式（OTLP）與 Collector**，程式只要用 OTel 寫一次，後端要換 Jaeger、Tempo 或商用 APM 都不必改程式碼：

| 元件 | 說明 |
| --- | --- |
| Signals | Traces、Metrics、Logs（Profiles 正在發展中） |
| API / SDK | 各語言的程式庫，負責產生遙測資料 |
| 自動埋點 | 不改程式碼，透過 Agent 或 Wrapper 自動為 HTTP 框架、資料庫驅動建立 Span（例如 Java Agent、Python 的 `opentelemetry-instrument`） |
| 手動埋點 | 在關鍵業務邏輯自行建立 Span 與屬性，補足自動埋點看不到的細節 |
| OTLP | OpenTelemetry Protocol，gRPC 預設 4317、HTTP 預設 4318 |
| Collector | 獨立部署的資料管線，負責接收、處理、轉送遙測資料 |
| Semantic Conventions | 屬性命名規範，例如 `http.request.method`、`db.system.name`，讓不同語言的資料可以一致查詢 |

**.NET 的接法**

在 ASP.NET Core 裡，OTel 的 Trace 直接建立在 .NET 內建的 `System.Diagnostics.Activity` 上，所以 `Activity` 就是 Span，要手動加 Span 用 `ActivitySource`，不需要另外學一套 API（以下為 OpenTelemetry 1.x 套件的寫法）：

```cs
// dotnet add package OpenTelemetry.Extensions.Hosting
// dotnet add package OpenTelemetry.Instrumentation.AspNetCore
// dotnet add package OpenTelemetry.Instrumentation.Http
// dotnet add package Npgsql.OpenTelemetry
// dotnet add package OpenTelemetry.Exporter.OpenTelemetryProtocol

builder.Services.AddOpenTelemetry()
    .ConfigureResource(r => r.AddService("orders-api"))
    .WithTracing(t => t
        .AddAspNetCoreInstrumentation()
        .AddHttpClientInstrumentation()
        .AddSource("Orders")          // 自己的 ActivitySource
        .AddNpgsql()                  // 每個 SQL 都成為 Child Span
        .AddOtlpExporter())           // 端點由 OTEL_EXPORTER_OTLP_ENDPOINT 環境變數決定
    .WithMetrics(m => m
        .AddAspNetCoreInstrumentation()
        .AddOtlpExporter());

// 日誌也走 OTel，會自動帶上目前 Activity 的 TraceId 與 SpanId
builder.Logging.AddOpenTelemetry(o =>
{
    o.IncludeFormattedMessage = true;
    o.AddOtlpExporter();              // 日誌要另外掛 exporter，否則不會送出
});
```

```cs
public class OrderService(NpgsqlDataSource db, ILogger<OrderService> logger)
{
    private static readonly ActivitySource Source = new("Orders");

    public async Task<Order> PlaceAsync(PlaceOrder cmd)
    {
        using var activity = Source.StartActivity("order.place");
        activity?.SetTag("order.items", cmd.Items.Count);   // 屬性可放 order_id 這類高基數值，Span 名稱才要低基數

        // 業務邏輯…
        logger.LogInformation("Order {OrderId} placed", order.Id);   // 這行日誌自動帶 trace_id
        return order;
    }
}
```

**自訂業務指標：IMeterFactory**

自動埋點只知道「HTTP 回了 200」，不知道「付款被拒」，後者在很多系統裡一樣回 200，要看結帳成功率就得自己加指標，.NET 用內建的 `System.Diagnostics.Metrics`，`IMeterFactory` 由主機自動註冊：

```cs
public sealed class CheckoutMetrics
{
    public const string MeterName = "Orders.Checkout";

    private readonly Counter<long> _attempts;
    private readonly Histogram<double> _duration;

    public CheckoutMetrics(IMeterFactory factory)
    {
        var meter = factory.Create(MeterName);          // Meter 的生命週期由 factory 管，不要自己 Dispose
        _attempts = meter.CreateCounter<long>("orders.checkout.attempts", unit: "{checkout}");
        _duration = meter.CreateHistogram<double>("orders.checkout.duration", unit: "s",
            advice: new InstrumentAdvice<double>
            {
                HistogramBucketBoundaries = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]
            });
    }

    public void Record(string outcome, TimeSpan elapsed)
    {
        // 標籤值只能是固定幾種：success、payment_declined、error
        var tag = new KeyValuePair<string, object?>("outcome", outcome);
        _attempts.Add(1, tag);
        _duration.Record(elapsed.TotalSeconds, tag);
    }
}
```

```cs
builder.Services.AddSingleton<CheckoutMetrics>();

// 接在前面的 WithMetrics 裡，漏掉這行不會報錯，只是什麼都收不到
.WithMetrics(m => m
    .AddAspNetCoreInstrumentation()
    .AddMeter(CheckoutMetrics.MeterName)
    .AddOtlpExporter());
```

用 .NET 10 送出 3 筆成功、1 筆付款被拒，SDK 匯出的內容是：

```txt
orders.checkout.attempts [{checkout}] outcome=success = 3
orders.checkout.attempts [{checkout}] outcome=payment_declined = 1
orders.checkout.duration [s] outcome=success count=3 sum=1.22
orders.checkout.duration [s] outcome=payment_declined count=1 sum=0.2
```

轉成 Prometheus 預設的命名後是 `orders_checkout_attempts_total` 與 `orders_checkout_duration_seconds`，結帳成功率就能直接拿來畫圖與告警：

```txt
sum(rate(orders_checkout_attempts_total{outcome="success"}[5m]))
  / sum(rate(orders_checkout_attempts_total[5m]))
```

標籤值一樣要守低基數原則，`outcome` 只放固定幾種結果，訂單編號與錯誤訊息放在 Span 或日誌

**已經有 Serilog 怎麼辦**

不必為了 OTel 重寫日誌，但**輸出路徑只能留一條**，兩條都開會收到重複的日誌，照現況選：

| 現況 | 做法 |
| --- | --- |
| Serilog 寫 stdout，已有代理收集 | 維持現狀，格式改成 JSON，不要再加 OTel 的日誌 Provider |
| 想改走 OTLP，保留 Serilog 的設定 | `AddSerilog(..., writeToProviders: true)` 加上前面的 `AddOpenTelemetry`，並拿掉 Serilog 的輸出端 |
| 新專案 | 只用 `ILogger` 加 OTel Provider |

```cs
// Serilog.AspNetCore，第一種做法：JSON 寫到 stdout，@tr 與 @sp 就是 trace_id 與 span_id
builder.Services.AddSerilog(lc => lc
    .Enrich.FromLogContext()
    .WriteTo.Console(new RenderedCompactJsonFormatter()));
```

這裡有個不會報錯的坑：`AddSerilog()` 預設會接管整個日誌工廠，前面寫的 `builder.Logging.AddOpenTelemetry` 一筆都收不到，實測（Serilog.AspNetCore 10.0）送 4 個請求，OTel 端收到 0 筆，加上 `writeToProviders: true` 才是 4 筆，程式裡用 `ILogger<T>` 寫的呼叫都不必改，另外第一種做法的欄位叫 `@tr` 不叫 `trace_id`，Grafana 的 Derived Fields 要跟著改

**Context Propagation：W3C Trace Context**

服務之間透過 HTTP 標頭傳遞 Trace Context，下游服務才能把自己的 Span 接在正確的父 Span 下面：

```txt
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             │  │                                │                └─ trace-flags：01 代表已取樣
             │  │                                └─ parent-id：呼叫方的 span_id（16 個十六進位字元）
             │  └─ trace-id：整個 Trace 的 ID（32 個十六進位字元）
             └─ version
```

- 這是 W3C 標準，OTel 預設使用，舊系統（Zipkin 生態）常見的是 B3 標頭（`X-B3-TraceId` 等），OTel 也支援
- 非同步訊息（Kafka、RabbitMQ）同樣要把 Context 放進訊息 Header，否則 Trace 會在佇列處斷掉（Kafka 的 Header 做法見 [Kafka 事件驅動架構](/posts/kafka-event-driven/)）
- 任何一個不轉傳標頭的中介元件（自製 Proxy、舊版 SDK）都會讓 Trace 斷成兩段

**OTel Collector：接收、處理、轉送**

Collector 的管線是 Receivers（otlp、zipkin、prometheus）、Processors（memory_limiter、filter、tail_sampling）、Exporters（otlp_grpc、prometheus_remote_write、debug），後面接 Jaeger 或 Tempo（Traces）、Prometheus 或 Mimir（Metrics）、Loki（Logs），部署模式有兩種：

- **Agent（Sidecar 或 DaemonSet）**：部署在每台主機或每個 Pod 旁，就近接收、補上主機資訊
- **Gateway**：集中式的 Collector 叢集，負責取樣、過濾敏感資料、統一轉送到後端

> Collector 版本注意：較新版本的 receiver 為了安全預設只監聽 `localhost`，在容器中運行時必須明確設定 `endpoint: 0.0.0.0:4317`，否則其他容器會連不進來，另外生產環境建議把 `memory_limiter` 放在 processors 的第一個，避免流量暴衝時把 Collector 撐爆，元件名稱也改過：`otlp` exporter 自 v0.144.0 改名 `otlp_grpc`，`prometheusremotewrite` 自 v0.154.0 改名 `prometheus_remote_write`，舊名只剩淘汰中的別名，`batch` processor 則自 v0.167.0（2026 年 12 月）起淘汰，批次改在 exporter 的 `sending_queue.batch` 設定

**Sampling：不是每個請求都要追蹤**

| 策略 | 決策時機 | 優點 | 缺點 |
| --- | --- | --- | --- |
| Head Sampling | 請求一進來（Root Span）就決定，例如只保留 10% | 簡單、開銷低，SDK 即可完成 | 決策時還不知道結果，**可能剛好丟掉出錯或很慢的請求** |
| Tail Sampling | 整個 Trace 完成後才決定，例如「保留所有錯誤、延遲超過 1 秒的，加其他 5%」 | 留下真正有價值的 Trace | 要在 Collector 暫存完整 Trace，**同一個 Trace 的所有 Span 必須送到同一台 Collector**（需搭配依 trace_id 分流的 load-balancing exporter） |

SDK 端常用 `ParentBased(TraceIdRatioBased(0.1))`：Root 依比例取樣，下游服務尊重上游的決定，確保 Trace 完整，Tail Sampling 由 Collector contrib 版本的 `tail_sampling` processor 提供

| 比較 | Jaeger | Zipkin |
| --- | --- | --- |
| 起源 | Uber 開源，CNCF 畢業專案 | Twitter 開源，歷史最久的開源追蹤系統 |
| 架構現況 | **Jaeger v2（2024 年底發布）直接以 OTel Collector 為核心重寫**，原生接收 OTLP，官方已宣布 v1 於 2025 年底停止維護，新部署請直接用 v2 | 單一 Java 服務即可運行，架構簡單 |
| 儲存後端 | Cassandra、Elasticsearch、OpenSearch、Badger、記憶體等 | Cassandra、Elasticsearch、MySQL、記憶體 |
| 傳遞格式 | W3C Trace Context（透過 OTel） | B3 為主 |
| 適合情境 | 新專案、以 OpenTelemetry 為標準的團隊 | 既有 Zipkin 生態、需要極輕量的部署 |

其他常見選擇是 Grafana Tempo（只依 trace_id 索引、使用物件儲存，與 Loki 同樣走低成本路線），以及各家商用 APM，只要程式端使用 OTel，切換後端只需要改 Collector 的 exporter，該自架還是買託管見下方[自架還是託管](#when自架還是託管)

## How：三要素串聯

三種訊號各自分散在不同系統時價值有限，真正的威力在於**一鍵跳轉**：

| 跳轉方向 | 實作機制 |
| --- | --- |
| Metrics 到 Traces | **Exemplars**：在 Histogram 的樣本上附帶一個 trace_id，從延遲圖上的尖峰點直接開啟該請求的 Trace（Prometheus 需開啟 exemplar storage 功能） |
| Traces 到 Logs | Grafana 的 Trace to Logs 設定：用 Span 的服務名稱與 trace_id，自動產生 Loki 查詢 |
| Logs 到 Traces | Loki 資料來源的 **Derived Fields**：用正規表達式從日誌抽出 trace_id，轉成可點擊的 Jaeger 或 Tempo 連結 |

**前提只有一個：每一行日誌都要帶 trace_id**，OTel 的各語言 SDK 都提供把目前 Span Context 注入日誌的方法，這是整個可觀測性平台最值得投資的一步，而且 .NET 這邊幾乎是白送的，只要日誌走 `Microsoft.Extensions.Logging` 加 OTel 的 Logging Provider，或是用前面的 Serilog JSON 格式

## When：自架還是託管

前面介紹的元件全部自己架起來，等於多養一套要備份、擴容、升級的分散式系統，先用四個問題決定值不值得：

| 考量 | 自架（Prometheus、Loki、Tempo） | 託管（雲端內建或商用 APM） |
| --- | --- | --- |
| 每日日誌量 | 付儲存與機器的錢，量大時單位成本低 | 多半依寫入量計費，量越大越貴 |
| 維運人力 | 要有人升級、擴容，半夜壞掉也要修 | 不用顧後端，但要有人控管用量 |
| 保留期 | 自己決定，加儲存空間就好 | 依方案，長期保留通常另外計費 |
| 鎖定程度 | 低，資料在自己手上 | 儀表板、告警規則與查詢語法搬不走 |

先把日誌量算出來再談價錢：假設每秒 100 個請求、每個請求 5 行、每行 500 bytes，一天就是 21.6 GB，拿這個數字乘上託管方案的單價，再和自架要花的機器與人力比

怎麼選：沒有人專職顧平台就先用託管，服務跑在哪朵雲就先看那朵雲內建的，日誌量大到帳單超過自架的機器加人力，或規定資料不能離開自己的網路，才改成自架，兩邊也可以混用，指標量小又常查，留在自架的 Prometheus，量最大的日誌另外決定

不論選哪一邊，**程式端都只用 OTel，資料先送到自己的 Collector**，換後端就只改 exporter，搬不走的只剩儀表板與告警，三大雲現在都能直接接收 OTLP 或提供 OTel 套件（[Google Cloud](https://cloud.google.com/stackdriver/docs/otlp/overview)、[Azure Monitor](https://learn.microsoft.com/azure/azure-monitor/app/opentelemetry-enable)、[CloudWatch](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-OpenTelemetry-Sections.html)，2026 年 12 月查證），送出去之前，在 Collector 先濾掉敏感欄位與沒人看的 DEBUG 日誌，也是最直接的省錢方法

## Lab：用 Docker Compose 打造完整可觀測性平台

在一台裝好 Docker Engine 與 Compose v2 的 Ubuntu 24.04 上，建立 orders-api（Flask 加 OTel 自動埋點）送 OTLP 到 Collector 再轉 Jaeger v2，Prometheus 抓 orders-api 的 8000 與 node_exporter 的 9100，Grafana Alloy 收 stdout JSON 送 Loki，Grafana 串起三個資料來源，完成「告警、找出慢請求、跳到對應日誌」的完整排查

**Step 1：建立目錄結構**

```bash
mkdir -p ~/o11y-lab/{app,prometheus,grafana/provisioning/datasources,alloy,otel}
cd ~/o11y-lab
```

**Step 2：範例應用程式**

一個會隨機變慢、偶爾出錯的訂單 API，同時輸出 Prometheus 指標與帶 trace_id 的 JSON 日誌：

```py
# app/app.py
import json
import random
import time

from flask import Flask
from opentelemetry import trace
from prometheus_client import Counter, Histogram, start_http_server

app = Flask(__name__)
tracer = trace.get_tracer("orders-api")

REQUESTS = Counter("http_requests", "HTTP requests", ["route", "status"])
LATENCY = Histogram(
    "http_request_duration_seconds", "Request latency", ["route"],
    buckets=(0.05, 0.1, 0.25, 0.5, 1, 2.5, 5),
)


def log(level, msg, **fields):
    ctx = trace.get_current_span().get_span_context()
    record = {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "level": level,
        "service": "orders-api",
        "msg": msg,
        "trace_id": format(ctx.trace_id, "032x") if ctx.is_valid else None,
        **fields,
    }
    print(json.dumps(record), flush=True)


@app.get("/api/orders")
def list_orders():
    start = time.perf_counter()
    with tracer.start_as_current_span("db.query_orders") as span:
        # 80% 很快、10% 稍慢、10% 非常慢
        delay = random.choice([0.02] * 8 + [0.3, 1.5])
        span.set_attribute("app.simulated_delay_s", delay)
        time.sleep(delay)

    status = "500" if random.random() < 0.05 else "200"
    duration = time.perf_counter() - start
    REQUESTS.labels(route="/api/orders", status=status).inc()
    LATENCY.labels(route="/api/orders").observe(duration)

    if status == "500":
        log("error", "failed to load orders", duration_ms=round(duration * 1000))
        return {"error": "internal error"}, 500
    log("info", "orders listed", duration_ms=round(duration * 1000))
    return {"items": [], "took_ms": round(duration * 1000)}


if __name__ == "__main__":
    start_http_server(8000)          # Prometheus 指標：:8000/metrics
    app.run(host="0.0.0.0", port=8080)
```

```dockerfile
# app/Dockerfile
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir flask prometheus-client opentelemetry-distro opentelemetry-exporter-otlp \
 && opentelemetry-bootstrap -a install
COPY app.py .
CMD ["opentelemetry-instrument", "python", "app.py"]
```

`opentelemetry-bootstrap -a install` 會偵測已安裝的套件（如 Flask）並安裝對應的自動埋點函式庫，`opentelemetry-instrument` 則在啟動時自動為每個 HTTP 請求建立 Span，手動建立的 `db.query_orders` 會自動成為它的 Child Span

**Step 3：OTel Collector 設定**

```yaml
# otel/config.yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

processors:
  memory_limiter:
    check_interval: 1s
    limit_mib: 256

exporters:
  otlp_grpc/jaeger:
    endpoint: jaeger:4317
    tls:
      insecure: true
    sending_queue:
      batch:
        enabled: true          # 取代已淘汰的 batch processor
  debug:
    verbosity: basic

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [memory_limiter]
      exporters: [otlp_grpc/jaeger, debug]
```

**Step 4：Prometheus 設定與告警規則**

```yaml
# prometheus/prometheus.yml
global:
  scrape_interval: 15s
  evaluation_interval: 15s

rule_files:
  - /etc/prometheus/rules.yml

scrape_configs:
  - job_name: prometheus
    static_configs:
      - targets: ["localhost:9090"]
  - job_name: node
    static_configs:
      - targets: ["node-exporter:9100"]
  - job_name: orders-api
    static_configs:
      - targets: ["orders-api:8000"]
```

```yaml
# prometheus/rules.yml
groups:
  - name: orders-api
    rules:
      - record: route:http_request_duration_seconds:p95_5m
        expr: histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket[5m])))

      - alert: OrdersApiHighLatencyP95
        expr: route:http_request_duration_seconds:p95_5m > 0.5
        for: 1m
        labels:
          severity: warning
        annotations:
          summary: "P95 latency of {{ $labels.route }} is above 500ms"
```

本 Lab 為了精簡沒有部署 Alertmanager，告警狀態直接在 Prometheus UI 的 Alerts 頁面觀察，生產環境請在 `alerting.alertmanagers` 設定 Alertmanager

**Step 5：Grafana Alloy 與 Grafana 資料來源**

`alloy/config.alloy` 的內容同前面 Alloy 的範例（Docker 容器探索、relabel、`loki.write`），資料來源以 Provisioning 載入：

```yaml
# grafana/provisioning/datasources/datasources.yaml
apiVersion: 1
datasources:
  - name: Prometheus
    type: prometheus
    uid: prometheus
    url: http://prometheus:9090
    isDefault: true

  - name: Loki
    type: loki
    uid: loki
    url: http://loki:3100
    jsonData:
      derivedFields:
        - name: TraceID
          datasourceUid: jaeger
          matcherRegex: '"trace_id": "(\w+)"'
          url: '$${__value.raw}'

  - name: Jaeger
    type: jaeger
    uid: jaeger
    url: http://jaeger:16686
```

Provisioning 檔案中的 `$` 會被當成環境變數展開，所以 Grafana 的內建變數 `${__value.raw}` 必須寫成 `$${__value.raw}`

**Step 6：docker-compose.yml**

```yaml
services:
  orders-api:
    build: ./app
    container_name: orders-api
    ports:
      - "8080:8080"
    environment:
      OTEL_SERVICE_NAME: orders-api
      OTEL_EXPORTER_OTLP_ENDPOINT: http://otel-collector:4317
      OTEL_EXPORTER_OTLP_PROTOCOL: grpc
      OTEL_TRACES_EXPORTER: otlp
      OTEL_METRICS_EXPORTER: none
      OTEL_LOGS_EXPORTER: none
    depends_on: [otel-collector]

  otel-collector:
    image: otel/opentelemetry-collector-contrib:latest
    command: ["--config=/etc/otelcol/config.yaml"]
    volumes:
      - ./otel/config.yaml:/etc/otelcol/config.yaml:ro
    depends_on: [jaeger]

  jaeger:
    image: jaegertracing/jaeger:latest
    ports:
      - "16686:16686"

  prometheus:
    image: prom/prometheus:latest
    ports:
      - "9090:9090"
    volumes:
      - ./prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - ./prometheus/rules.yml:/etc/prometheus/rules.yml:ro

  node-exporter:
    image: prom/node-exporter:latest
    command: ["--path.rootfs=/host"]
    pid: host
    volumes:
      - /:/host:ro,rslave

  loki:
    image: grafana/loki:latest
    ports:
      - "3100:3100"

  alloy:
    image: grafana/alloy:latest
    command: ["run", "--server.http.listen-addr=0.0.0.0:12345", "--storage.path=/var/lib/alloy/data", "/etc/alloy/config.alloy"]
    volumes:
      - ./alloy/config.alloy:/etc/alloy/config.alloy:ro
      - /var/run/docker.sock:/var/run/docker.sock:ro
    depends_on: [loki]

  grafana:
    image: grafana/grafana:latest
    ports:
      - "3000:3000"
    environment:
      GF_AUTH_ANONYMOUS_ENABLED: "true"
      GF_AUTH_ANONYMOUS_ORG_ROLE: Admin
    volumes:
      - ./grafana/provisioning:/etc/grafana/provisioning:ro
    depends_on: [prometheus, loki, jaeger]
```

> Lab 專用設定，切勿直接上生產：映像檔用 `latest` 只是為了方便練習，正式環境請固定版本號，Grafana 匿名 Admin、Prometheus 與 Loki 無認證對外開放都只適用於本機實驗，另外把 `docker.sock` 掛進容器等同給予主機 root 權限，生產環境應改用 Alloy 官方建議的部署方式並限制權限

**Step 7：啟動並產生流量**

```bash
docker compose up -d --build
docker compose ps                      # 全部服務應為 running

# 產生 300 個請求
for i in $(seq 1 300); do curl -s -o /dev/null http://localhost:8080/api/orders; done

# 8000 Port 沒有對外開放，從容器內檢查指標
docker compose exec orders-api python -c "import urllib.request;print(urllib.request.urlopen('http://localhost:8000/metrics').read().decode())" \
  | grep http_request_duration_seconds_bucket | head
```

也可以直接在 Prometheus UI 的 Status 的 Targets 確認 `orders-api` 為 UP

**Step 8：排查演練，告警、Trace、Log**

**① Metrics：確認告警**，打開 `http://localhost:9090`，查詢：

```txt
sum by (status) (rate(http_requests_total[1m]))
route:http_request_duration_seconds:p95_5m
```

約 10% 的請求耗時 1.5 秒，P95 會落在 1.5 秒左右的 bucket，大約 1 到 2 分鐘後 Alerts 頁面的 `OrdersApiHighLatencyP95` 會從 Pending 轉為 **Firing**

**② Traces：找出慢請求**，打開 Jaeger UI `http://localhost:16686`，Service 選 `orders-api`，Min Duration 填 `1s` 後搜尋，點開任一 Trace，可以看到 `GET /api/orders` 之下的 `db.query_orders` Span 佔了幾乎全部時間，屬性 `app.simulated_delay_s = 1.5`，記下 Trace ID

**③ Logs：跳到同一個請求的日誌**，打開 Grafana `http://localhost:3000` 的 Explore，資料來源選 Loki：

```txt
{container="orders-api"} | json | duration_ms > 1000
```

展開任一筆日誌，`trace_id` 欄位旁會出現 **TraceID** 連結（Derived Field），點擊即可在 Grafana 內開啟對應的 Jaeger Trace，反過來也可以用 `{container="orders-api"} |= "<Trace ID>"` 從 Trace 找回日誌

**④ 錯誤分析：用日誌產生指標**

```txt
sum by (level) (count_over_time({container="orders-api"} | json [1m]))
```

**清理**

```bash
docker compose down -v
cd ~ && rm -rf ~/o11y-lab
```

## 自我檢查

**知識**

- 為什麼多實例部署的服務，延遲分位數應該用 Histogram 而不是 Summary？`histogram_quantile()` 前為什麼一定要 `sum by (le)`？
- Loki 為什麼不建議把 `trace_id` 設為 Label？如果真的這樣做，會對 Loki 的索引與效能造成什麼影響？
- Head Sampling 與 Tail Sampling 各自的取捨是什麼？在多台 Collector 的架構下，Tail Sampling 需要額外解決什麼問題？

**技能**

- 為 Lab 中的 orders-api 定義一個「99% 請求在 500ms 內完成」的 SLO，寫出對應的 SLI PromQL，計算 30 天的錯誤預算，並寫出快燒與慢燒兩條告警規則
- 在 Collector 加上 `tail_sampling` processor，設定「保留所有錯誤 Trace、延遲超過 1 秒的 Trace、其他 10%」，並驗證 Jaeger 中 Trace 數量的變化

**情境**

- 某天 Prometheus 記憶體用量在一小時內暴增 5 倍並開始 OOM 重啟，列出排查步驟：如何找出是哪個指標、哪個 Label 造成序列數爆炸？短期止血與長期治本各要怎麼做？（提示：TSDB Status、`metric_relabel_configs`、與開發團隊的 Label 規範）

## 重點整理

- **指標**：以 RED 與 USE 為骨架挑指標，用 SLO 與錯誤預算驅動告警，以快燒加慢燒的多時間窗規則取代固定門檻，自動埋點之外補上結帳成功率這類業務指標，嚴守 Label 低基數原則，延遲一律用 Histogram 並看 P95 與 P99
- **日誌**：全面結構化 JSON，每行都帶 `trace_id`，Loki 的 Labels 只放低基數的維度，新部署直接用 Grafana Alloy，還在用 Promtail 的盡快遷移
- **追蹤**：以 OpenTelemetry 作為唯一的埋點標準，透過 Collector 解耦應用程式與後端，先用自動埋點快速覆蓋，再在關鍵業務路徑補手動 Span，確保訊息佇列與所有中介層都會傳遞 Context
- **平台**：沒有人專職維運就先用託管，程式端維持 OTel 加 Collector，之後才換得動，儀表板、告警規則、Collector 設定全部放進 Git，可觀測性平台本身也要被監控：Prometheus 的抓取失敗、Loki 的寫入錯誤、Collector 的丟棄量都應有告警

參考：[Prometheus Documentation](https://prometheus.io/docs/introduction/overview/)、[Grafana Loki](https://grafana.com/docs/loki/latest/)、[Grafana Alloy](https://grafana.com/docs/alloy/latest/)、[OpenTelemetry](https://opentelemetry.io/docs/)、[W3C Trace Context](https://www.w3.org/TR/trace-context/)、[Jaeger](https://www.jaegertracing.io/docs/)、[Google SRE Book：Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/)、[Google SRE Workbook：Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/)、[.NET 建立指標](https://learn.microsoft.com/dotnet/core/diagnostics/metrics-instrumentation)

看得見之後，還要守得住，[下一篇](/posts/security-oauth-vault/)從登入與授權開始
