---
title: 壓測、容量規劃與工程規範：k6、Little's Law、RTO / RPO 與 Code Review
description: "系統撐得住多少流量、機房掛了多久能恢復、團隊怎麼持續交付高品質程式碼：壓測類型與 Open Model、k6 與 Locust、USE 與 RED 定位瓶頸、Little's Law 容量估算，到 RTO / RPO 與四種災難復原策略，以及 Conventional Commits、Code Review、CODEOWNERS 與 Technical Spec，附找出延遲拐點的 Lab"
pubDate: 2026-11-06
tags: [load-testing, capacity, disaster-recovery, engineering]
series: architect-handbook
draft: true
seriesOrder: 16
---

「上線後流量是平常的 10 倍，系統會怎樣」，如果答案是「不知道，到時候再看」，那麼行銷活動當天就是你的壓力測試，Henry 待過的團隊都吃過這個虧：活動前一週才想到要壓測，結果發現連線池只有 20 條，這篇是系列最後一篇，處理上線前後最容易被忽略、卻最常在關鍵時刻出事的三件事：系統撐得住多少流量、機房掛了多久能恢復會掉多少資料、團隊怎麼用一致的規範持續交付

## What：壓測類型、負載模型與指標

壓測的目的是在可控的環境裡，提前回答三個問題：系統的極限在哪、在極限之前誰先倒下、倒下之後能不能自己站起來，不同問題對應不同類型：

| 類型 | 負載形狀 | 要回答的問題 | 典型時長 |
| --- | --- | --- | --- |
| Smoke Test | 極低負載（1 到 5 個 VU） | 腳本與環境是否正常？有沒有明顯錯誤？ | 1 到 2 分鐘 |
| Load Test | 爬升到「預期的正常尖峰」並維持 | 在預期流量下是否符合 SLO？ | 15 到 60 分鐘 |
| Stress Test | 逐步加壓超過預期尖峰 | 超載時哪個元件先出問題？會不會優雅降級？ | 15 到 60 分鐘 |
| Spike Test | 瞬間暴增再瞬間回落 | 秒殺、推播、整點搶票時撐不撐得住？Auto Scaling 來得及嗎？ | 5 到 15 分鐘 |
| Soak Test | 中等負載長時間維持 | 有沒有記憶體洩漏、連線洩漏、磁碟被日誌塞滿？ | 數小時到數天 |
| Breakpoint Test | 持續線性加壓直到失敗 | 系統的絕對上限在哪裡？ | 直到失敗為止 |

建議的節奏是每次部署在 CI 跑 Smoke、每個版本在 Staging 跑 Load、重大活動前跑 Stress 與 Spike、每季跑一次 Soak 與 Breakpoint，CI 整合見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

壓測工具產生流量的方式有兩種，選錯會讓結果失真：

- **Closed Model（封閉模型）**：固定 N 個虛擬使用者（VU），每個 VU 等上一個請求回來才發下一個，系統變慢時請求頻率會自動下降，壓力被工具自己吸收掉
- **Open Model（開放模型）**：固定「每秒到達多少請求」，不管前一個請求有沒有回來，這才是真實網路流量的樣子，使用者不會因為你的伺服器變慢就不點按鈕，系統變慢時請求在佇列堆積，延遲如實暴露

> Coordinated Omission（協同遺漏）：在 Closed Model 下，當伺服器卡住 5 秒，工具在這 5 秒內「剛好」也不送請求，於是那些本該發生、本該等很久的請求從來沒被量到，p99 看起來漂漂亮亮，對外服務的容量測試請使用 Open Model（k6 的 `constant-arrival-rate` 與 `ramping-arrival-rate` executor），Closed Model 適合模擬固定數量的批次 worker 或使用者行為劇本

| 指標 | 意義 | 為什麼重要 |
| --- | --- | --- |
| 吞吐量（RPS、QPS） | 每秒成功處理的請求數 | 容量的直接衡量 |
| p50 | 一半的請求比它快 | 「一般使用者」的體驗 |
| p95、p99 | 95% 與 99% 的請求比它快 | 長尾延遲，SLO 通常定在這裡 |
| 錯誤率 | 失敗請求比例（5xx、逾時、連線錯誤） | 延遲很漂亮但錯誤率 5%，等於沒過 |
| 飽和度 | CPU、連線池、佇列長度 | 預測「還能再加多少」 |

平均值會說謊：99 個請求 10ms、1 個請求 10 秒，平均約 110ms，看起來「還好」，但每 100 個使用者就有 1 個等了 10 秒，而且一個頁面通常會發出數十個請求，發 50 個就有約 **40%** 的機率至少撞到一次 p99，100 個超過 60%，所以長尾延遲就是使用者的真實體驗

## How：k6 與 Locust

k6 的腳本用 JavaScript 撰寫，但執行引擎是 Go，單機就能產生大量負載，核心概念有四個：**scenarios**（負載形狀）、**checks**（單一請求的驗證）、**thresholds**（整體通過條件）、**tags**（指標分組）

```js
// load.js
import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:8080';

export const options = {
  scenarios: {
    // 瀏覽商品：Open Model，爬升到每秒 200 個請求並維持 5 分鐘
    browse: {
      executor: 'ramping-arrival-rate',
      startRate: 50,
      timeUnit: '1s',
      preAllocatedVUs: 100,
      maxVUs: 1000,
      stages: [
        { target: 200, duration: '2m' },
        { target: 200, duration: '5m' },
        { target: 0, duration: '1m' },
      ],
      exec: 'browse',
    },
    // 結帳：固定每秒 20 筆
    checkout: {
      executor: 'constant-arrival-rate',
      rate: 20,
      timeUnit: '1s',
      duration: '8m',
      preAllocatedVUs: 50,
      maxVUs: 200,
      exec: 'checkout',
    },
  },
  // 把 SLO 寫成通過條件：任何一條不符合，k6 會以非 0 結束碼退出（CI 可直接判定失敗）
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{scenario:browse}': ['p(95)<300', 'p(99)<800'],
    'http_req_duration{scenario:checkout}': ['p(95)<500'],
    checks: ['rate>0.99'],
  },
};

export function browse() {
  const res = http.get(`${BASE_URL}/api/products?page=1`, {
    tags: { name: 'GET /api/products' },
  });
  check(res, { 'status is 200': (r) => r.status === 200 });
}

export function checkout() {
  const payload = JSON.stringify({ sku: 'A001', qty: 1 });
  const res = http.post(`${BASE_URL}/api/orders`, payload, {
    headers: { 'Content-Type': 'application/json' },
    tags: { name: 'POST /api/orders' },
  });
  check(res, { 'order created': (r) => r.status === 201 });
}
```

撰寫重點有四條：

1. **Arrival-rate executor 裡不要加 `sleep()`**：節奏由 executor 控制，sleep 只會讓 VU 被佔住、需要更多 VU
2. **`preAllocatedVUs` 與 `maxVUs` 要夠**：系統變慢時需要更多 VU 才能維持到達率，結果摘要出現 `dropped_iterations`，代表 VU 不夠，**目標流量其實沒有打出去**
3. 用 `tags: { name: ... }` 把帶參數的 URL 歸成同一組，避免每個 URL 各自一條指標造成高基數
4. thresholds 可以針對子集合（如 `{scenario:browse}`）分別設定，摘要中也會分開列出

```bash
# 方式一：已安裝 k6（安裝方式見官方文件）
k6 run -e BASE_URL=https://staging.example.com load.js

# 方式二：不安裝，直接用官方容器（Linux 上用 host 網路才能打到本機服務）
docker run --rm -i --network host grafana/k6 run - < load.js

# 輸出到 Prometheus（Prometheus 需以 --web.enable-remote-write-receiver 啟動）
K6_PROMETHEUS_RW_SERVER_URL=http://127.0.0.1:9090/api/v1/write \
K6_PROMETHEUS_RW_TREND_STATS='p(95),p(99),max' \
k6 run -o experimental-prometheus-rw load.js
```

把 k6 的指標和被測系統的 CPU、連線池、DB 指標放在同一個 Grafana Dashboard，才能看出「延遲開始上升的那一刻，是誰先飽和」，建置方式見 [可觀測性三要素實戰](/posts/observability-otel/)

Locust 以 Python 類別描述「使用者會做什麼」，適合模擬帶有登入、瀏覽、下單等流程的使用者劇本，也有即時的 Web UI：

```py
# locustfile.py
from locust import HttpUser, task, between


class ShopUser(HttpUser):
    # 每個使用者完成一個任務後，隨機思考 1 到 3 秒（Closed Model）
    wait_time = between(1, 3)

    @task(10)   # 權重 10：瀏覽的頻率是結帳的 10 倍
    def browse(self):
        self.client.get("/api/products?page=1", name="GET /api/products")

    @task(1)
    def checkout(self):
        with self.client.post(
            "/api/orders",
            json={"sku": "A001", "qty": 1},
            name="POST /api/orders",
            catch_response=True,
        ) as res:
            if res.status_code != 201:
                res.failure(f"unexpected status {res.status_code}")
```

```bash
# Ubuntu 24.04 的系統 Python 禁止直接 pip install（PEP 668），請用 venv
python3 -m venv .venv && source .venv/bin/activate
pip install locust

# 無介面模式：500 個使用者、每秒新增 50 個、跑 10 分鐘，輸出 CSV 與 HTML 報告
locust -f locustfile.py --headless -u 500 -r 50 -t 10m \
  --host https://staging.example.com --csv result --html report.html

# 分散式：一台 master 協調、多台 worker 產生負載
locust -f locustfile.py --master
locust -f locustfile.py --worker --master-host 10.0.0.10
```

| 比較項目 | k6 | Locust |
| --- | --- | --- |
| 腳本語言 | JavaScript（執行引擎為 Go） | Python |
| 單機負載能力 | 高 | 中（受 Python 效能限制，靠分散式擴展） |
| 負載模型 | Open 與 Closed 皆原生支援（arrival-rate executor） | 以使用者加等待時間的 Closed Model 為主 |
| 通過條件 | thresholds 原生支援，非常適合 CI | 需自行從結果判定 |
| 介面 | CLI 為主，搭配 Grafana | 內建即時 Web UI |
| 適合情境 | API 容量測試、SLO 驗證、CI 自動化 | 複雜使用者劇本、團隊熟悉 Python |

> 壓測的三條紅線：① 壓測機本身不能是瓶頸，同時監控壓測機的 CPU 與網路，CPU 超過 80% 的結果不可信 ② 不要在未協調的情況下壓正式環境，也不要壓第三方 API（金流、簡訊），請用 Mock 或沙箱 ③ 測試資料要接近真實，只壓同一個商品 ID 會讓快取命中率 100%，測出來的數字毫無意義

## How：瓶頸定位與容量估算

兩把尺：**USE**（Brendan Gregg）看資源：CPU、記憶體、磁碟、網路、連線池，三個指標是 Utilization、Saturation、Errors，**RED**（Tom Wilkie）看服務：API、微服務，三個指標是 Rate、Errors、Duration，先用 RED 找到「哪個服務變慢」，再用 USE 找到「那個服務的哪個資源飽和」，**飽和度比使用率更重要**：CPU 使用率 70% 但 run queue 一直很長，代表已經在排隊了

壓測中 p99 開始上升時，照這個順序排查：

1. 壓測機 CPU 與網路正常嗎？不正常就先擴充壓測機，結果不可信
2. 應用伺服器 CPU 飽和？Profiling 找熱點（序列化、加解密、GC）
3. 連線池或 worker 等待數上升？DB 或下游變慢，或池子太小
4. DB 慢查詢或鎖等待增加？`EXPLAIN` 分析索引、鎖競爭、Vacuum
5. GC 停頓或記憶體壓力？調整 Heap 或物件配置，檢查記憶體洩漏
6. 都不是？檢查網路與外部依賴：TIME_WAIT、DNS、第三方 API 延遲

| 常見瓶頸 | 現象 | 驗證方式 |
| --- | --- | --- |
| CPU | CPU 接近 100%、延遲隨負載急遽上升 | `top`、`pidstat`、應用層 Profiler |
| 連線池與 Worker 數 | CPU 不高，但延遲突然跳升、出現「等待取得連線」 | 連線池指標（active、idle、pending） |
| 資料庫鎖 | 特定寫入 API 變慢，DB CPU 不高 | `pg_stat_activity` 的 `wait_event`、`pg_locks` |
| 慢查詢 | DB CPU 或 I/O 高 | `pg_stat_statements`、`EXPLAIN (ANALYZE, BUFFERS)` |
| GC 停頓 | 延遲呈週期性尖刺 | GC 日誌、runtime 指標（.NET 可用 `dotnet-counters`） |
| 網路與連線 | 錯誤出現 `connect timeout`、大量 TIME_WAIT | `ss -s`、`ss -tan state time-wait` |

資料庫層的分析見 [PostgreSQL 效能調優與連線管理](/posts/postgresql-performance/)

**Little's Law** 是容量估算的萬用公式：`L = λ × W`，系統中的平均併發數（L）等於平均到達率（λ）乘以平均停留時間（W），不依賴任何分佈假設，只要系統處於穩態就成立，它有三種用法：

- **反推需要多少併發能力**：每秒 500 個請求、每個請求平均 200ms，系統內同時有 500 × 0.2 = **100** 個請求在處理，同步模型的 worker 或執行緒至少要 100，非同步的服務等 I/O 時不佔執行緒，DB 連線則要用查詢時間另外估（見下面第 7 步）
- **反推吞吐上限**：連線池只有 20 條、每次查詢平均 10ms，DB 層最多 20 ÷ 0.01 = **2,000 次查詢每秒**（對 .NET 來說，這就是 Npgsql 連線字串裡 `Maximum Pool Size` 該怎麼估的依據）
- **驗證壓測結果**：壓測工具回報 RPS 與平均延遲，相乘就是系統內併發數，要拿來對 VU 數，W 得用整輪迭代的時間（包含思考時間），這樣還對不上，才要懷疑有請求在別處排隊

QPS 通常指每秒請求數，TPS 指每秒完成的「交易」，可能是一筆 DB 交易，也可能是一個由多個 API 組成的業務流程（例如一次下單等於 4 個 API 請求），**在容量文件中務必先定義清楚**，否則同一個數字會差好幾倍

**容量估算實例**：電商 App 日活躍使用者 50 萬，每人每天平均發出 40 個 API 請求，大促尖峰約為平均的 5 倍

| 步驟 | 計算 | 結果 |
| --- | --- | --- |
| 1. 平均 QPS | 500,000 × 40 ÷ 86,400 秒 | 約 231 QPS |
| 2. 尖峰 QPS | 231 × 5 | 約 1,160 QPS |
| 3. 單機可承受量 | 壓測得知單機在 p99 小於 300ms 下最多 300 QPS | 300 QPS |
| 4. 預留 Headroom | 單機只跑到 70%：300 × 0.7 | 210 QPS |
| 5. 需要的機器數 | 1,160 ÷ 210 約 5.5 | 6 台 |
| 6. 可用區容錯（N+1） | 分佈在 3 個 AZ，掛掉 1 個 AZ 時剩下 2 個 AZ 仍要有 6 台 | 每個 AZ 3 台，共 9 台 |
| 7. DB 連線估算 | 每個請求平均 2 次查詢、每次 5ms：1,160 × 2 × 0.005 | 同時約 12 條連線在使用中 |

第 7 步說明了為什麼連線池「開到 500 條」通常沒有幫助：Little's Law 算出平均只用到約 12 條，但池子不能剛好開 12 條，同樣要留 Headroom，12 ÷ 0.7 約 17，開 20 條左右就夠，多出來的連線只會增加 DB 的記憶體與 context switch 負擔，真正該做的是讓每次查詢更快

> 為什麼要留 30 到 40% 的 Headroom：根據排隊理論，使用率越接近 100%，排隊時間會非線性暴增（使用率從 70% 到 90%，等待時間可能變成數倍），延遲曲線上開始急遽上升的點稱為「拐點（Knee）」，容量規劃的目標就是讓尖峰流量落在拐點之前，Lab 會帶你親手量出這個拐點

## How：災難復原，RTO、RPO 與 Multi-Region

- **RTO（Recovery Time Objective）**：從災難發生到服務恢復，最多能停多久
- **RPO（Recovery Point Objective）**：恢復後的資料最多可以回到多久以前，也就是最多能接受遺失多久的資料

舉例：每天凌晨 2 點做一次全量備份，下午 5 點機房失火，若從備份還原，RPO 是 15 小時（這 15 小時的訂單全部遺失），還原花了 6 小時，RTO 是 6 小時，這兩個數字是否可以接受要問業務，不是問工程師，所以先做業務衝擊分析，把系統分級，不需要每個系統都做到 Active-Active：

| 等級 | 範例系統 | 停機的代價 | RTO 目標 | RPO 目標 |
| --- | --- | --- | --- | --- |
| Tier 0 | 金流、交易核心 | 每分鐘直接損失營收、法規風險 | 分鐘級以內 | 接近 0 |
| Tier 1 | 會員登入、商品瀏覽、下單 | 營收與商譽受損 | 15 到 60 分鐘 | 數分鐘 |
| Tier 2 | 推薦系統、報表、通知 | 體驗下降，可延後處理 | 數小時 | 1 小時 |
| Tier 3 | 內部工具、測試環境 | 影響內部效率 | 1 個工作天 | 24 小時 |

表中的數字是常見的參考範圍，實際目標應由業務方依營收損失、合約 SLA 與法規要求共同決定，並寫進服務的 Technical Spec

| 策略 | 做法 | RTO | RPO | 成本 |
| --- | --- | --- | --- | --- |
| Backup & Restore | 定期備份到異地，災難時從零建置環境再還原 | 數小時以上 | 數小時（取決於備份頻率） | 💲 |
| Pilot Light | 異地只維持最核心的資料庫複寫，其他元件災難時才啟動 | 數十分鐘 | 數分鐘 | 💲💲 |
| Warm Standby | 異地運行縮小規模但完整可用的環境，災難時擴容並切換流量 | 數分鐘 | 數秒到數分鐘 | 💲💲💲 |
| Multi-site Active-Active | 多個區域同時承接正式流量，任一區域失效時流量自動移轉 | 接近 0 | 接近 0（取決於資料複寫方式） | 💲💲💲💲 |

> 沒有還原過的備份，等於沒有備份，常見災難情境：備份腳本早就默默失敗、備份檔損毀、還原所需時間遠超過 RTO、還原步驟只存在某位已離職同事的腦中，請把「定期自動還原到測試環境並驗證資料」也列為排程任務，PostgreSQL 的備份與 PITR 實作見 [PostgreSQL 高可用與災難復原](/posts/postgresql-ha-dr/)

跨區域架構最難的不是應用程式，而是**資料**，架構上是 GSLB 或 DNS Failover（健康檢查加地理路由）把使用者導向 Region A，Region A 失效時切到 Region B，主資料庫非同步複寫到備援資料庫，物件儲存跨區複寫：

| 複寫方式 | RPO | 代價 | 適用情境 |
| --- | --- | --- | --- |
| 非同步複寫 | 大於 0（主庫掛掉時，尚未送達的交易會遺失） | 寫入延遲不受影響 | 大多數 Warm Standby 與 Active-Passive |
| 同步複寫 | 0 | 每次寫入都要等跨區確認，增加一個跨區 RTT（通常數十毫秒以上） | 同城雙機房、金融核心 |
| 多主寫入 | 接近 0 | 需處理寫入衝突（Last-Write-Wins、CRDT、依使用者分區寫入） | 全球化 Active-Active |

> 這是 CAP 與 PACELC 取捨的具體展現：發生網路分區時，要選擇「繼續服務但資料可能不一致」還是「停止寫入以確保一致」，即使沒有分區，也要在延遲與一致性之間取捨，Active-Active 的常見務實作法是依使用者或租戶分區：每個使用者的資料只在一個主區域寫入，避免跨區衝突

> Split-Brain（腦裂）風險：自動切換時若舊主庫其實還活著、只是網路斷了，兩邊都可能接受寫入，資料將難以合併，自動 Failover 必須搭配仲裁機制（Quorum）與 Fencing（確保舊主庫被隔離），或對跨區切換採用「人工確認後執行」

流量切換的重點：

- **DNS Failover**：DNS 服務商對各區域做健康檢查，失效時改回應備援區域的 IP，要點是事先把 TTL 設低（如 60 秒），但仍要考慮部分客戶端與中間解析器不遵守 TTL、快取更久，細節見 [DNS 完整技術手冊](/posts/dns-handbook/)
- **GSLB 與 Anycast**：依地理位置、延遲與健康狀態分配流量，切換速度通常比單純改 DNS 更快、更可控
- 切換不是只有流量：資料庫升級為主庫、背景任務與排程只能在一個區域執行、第三方服務的 IP 白名單都要一併考慮

**Runbook** 至少要包含五件事：觸發條件（什麼情況下宣告災難、誰有權限決定）、聯絡清單與溝通管道、逐步操作指令（可直接複製貼上，不依賴任何人的記憶）、驗證步驟（怎麼確認切換成功、資料完整）、回切流程，**Game Day** 則是定期在預先公告的時段刻意製造故障（關掉一個 AZ、讓主庫失效、封鎖某個下游服務），由團隊依 Runbook 實際操作並量測真實的 RTO 與 RPO，演練後寫無責檢討，把發現的問題變成改善項目，沒有演練過的 DR 計畫等於沒有計畫

## How：工程團隊規範，Commit、Code Review 與 Technical Spec

**Conventional Commits** 讓 Commit 歷史可讀、可自動化（這個系列每一批文章的 commit 也是這樣寫的）：

```txt
<type>(<scope>): <subject>

<body>

<footer>
```

```txt
feat(order): 新增出貨前取消訂單的 API

使用者可在訂單狀態為「待出貨」時取消訂單，系統自動退回已折抵的點數

Closes #482
BREAKING CHANGE: GET /v1/orders/{id} 的回應移除 legacy_status 欄位
```

| type | 用途 | 對版本號的影響 |
| --- | --- | --- |
| `feat` | 新功能 | MINOR |
| `fix` | 修正錯誤 | PATCH |
| `perf` | 效能改善 | 依團隊設定（常見為 PATCH） |
| `refactor` | 重構，不改變外部行為 | 無 |
| `docs`、`test`、`style` | 文件、測試、格式調整 | 無 |
| `build`、`ci`、`chore` | 建置、CI 設定、雜項維護 | 無 |
| 任何 type 加上 `!` 或 footer 寫 `BREAKING CHANGE:` | 不相容變更 | MAJOR |

Conventional Commits 規格本身只定義了 `feat`、`fix` 與 `BREAKING CHANGE`，其他 type 來自廣泛使用的 `@commitlint/config-conventional`（源自 Angular 慣例），好的 commit 訊息原則：subject 用祈使語氣描述「做了什麼」，body 說明「為什麼」，一個 commit 只做一件事，方便 revert 與 cherry-pick

**SemVer** 是 `MAJOR.MINOR.PATCH`：不相容變更升 MAJOR、向下相容的新功能升 MINOR、向下相容的修正升 PATCH，有了 Conventional Commits，就能由工具自動決定下一個版本號並產生 Changelog，常見工具有 release-please、semantic-release、Changesets，發布流程如何接進 Pipeline 見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

**Code Review 流程**：作者先自我審查並寫 PR 描述（背景、做法、測試方式）、開 PR 觸發 Lint 與測試與安全掃描、CODEOWNERS 自動指派 Reviewer、Reviewer 依 Checklist 審查並把 Blocking 與 Nit 分開標示、作者修正、Approve、Squash Merge（PR 標題即 Conventional Commit）

PR 盡量控制在數百行以內、只做一件事，大型 PR 的審查品質會急遽下降，Reviewer 傾向「看起來沒問題就過」，大功能請拆成多個可獨立合併的小 PR，搭配 Feature Flag 控制上線時機

| 面向 | 檢查重點 |
| --- | --- |
| 正確性 | 是否滿足需求？邊界條件、空值、併發、錯誤處理有沒有考慮？ |
| 安全性 | 輸入驗證、SQL Injection、權限檢查、機密有沒有寫死在程式碼或日誌中 |
| 測試 | 新邏輯有對應測試嗎？測試能在邏輯錯誤時真的失敗嗎？ |
| 可觀測性 | 關鍵路徑有沒有日誌、指標、Trace？錯誤訊息足以排查嗎？ |
| 效能 | N+1 查詢、迴圈內呼叫外部服務、缺少索引、無上限的查詢 |
| 可讀性與命名 | 命名表達意圖、函式職責單一、沒有不必要的複雜度 |
| 相容性 | API 與 Schema 變更是否向下相容？Migration 能否回滾？ |

可讀性與壞味道的辨識見 [用 5W1H 看 Code Smells](/posts/code-smells-5w1h/)，設計層面的審查原則見 [軟體架構與設計模式](/posts/software-architecture-patterns/)，Review 的禮儀與 SLA 有四條：

- **對事不對人**：用提問取代命令，「這裡如果 user 為 null 會發生什麼事」優於「你沒處理 null」
- **標示嚴重度**：用 `Blocking:`、`Suggestion:`、`Nit:` 前綴，讓作者知道哪些必須改
- **約定回應時間**：例如工作時間內 4 小時內給第一次回應、1 個工作天內完成審查，避免 PR 卡住造成大量 Merge Conflict
- **風格交給工具**：格式與排版由 Formatter 與 Linter 在 CI 自動處理，人只專注在邏輯與設計

`.github/CODEOWNERS`（GitLab 也支援類似機制）把檔案路徑對應到審查者：

```txt
# 預設：所有檔案由後端團隊審查
*                       @my-org/backend

# 後面出現的規則優先權較高
/infra/                 @my-org/platform
/.github/workflows/     @my-org/platform
/src/payment/           @my-org/payment-team @my-org/security
*.sql                   @my-org/dba
```

分支保護（GitHub Branch Protection 或 Rulesets）建議：禁止直接 push 到 `main`、至少 1 位（核心模組 2 位）Approve 並要求 Code Owners 審查、必須通過指定的 CI 檢查、有新 commit 推上來時舊的 Approve 自動失效、禁止 Force Push 與刪除受保護分支

**Technical Spec** 在預估超過一到兩週的工作量、跨團隊、涉及資料結構或對外 API 變更、或有多個可行方案需要取捨時要寫，目的是在寫程式之前，用最便宜的方式（文字）找出錯誤：

```markdown
# [功能名稱] Technical Spec

- 作者 / 審查者 / 狀態（Draft → In Review → Approved → Implemented）/ 最後更新日期

## 1. 背景（Context）
為什麼要做？現況的問題是什麼？附上數字或使用者回饋

## 2. 目標與非目標（Goals / Non-Goals）
- 目標：可量測的結果（例如：匯出 10 萬筆訂單的時間 < 30 秒）
- 非目標：這次明確不做的事，避免範圍蔓延

## 3. 提案設計（Proposal）
架構圖、資料流、API 定義、資料表變更、關鍵演算法

## 4. 替代方案（Alternatives Considered）
至少列出一個替代方案，以及不採用的原因

## 5. 風險與緩解（Risks & Mitigations）
效能、安全、資料一致性、依賴服務、維運成本

## 6. 上線計畫（Rollout Plan）
Feature Flag、漸進式發布比例、資料遷移步驟、回滾方式

## 7. 監控與成功指標（Metrics）
上線後看哪些指標判斷成功？告警條件是什麼？

## 8. 未決問題（Open Questions）
```

**ADR（Architecture Decision Record）** 記錄「為什麼這樣決定」，Spec 描述要怎麼做，每個關鍵架構決策一份短文件，存放在程式碼庫中（例如 `docs/adr/`），一旦接受就不修改，決策改變則新增一份 ADR 取代舊的：

```markdown
# ADR-0007：訂單事件改用 Kafka 取代 RabbitMQ

- 狀態：Accepted（取代 ADR-0003）
- 日期：2026-11-06

## Context
訂單事件需要被多個下游服務重複消費，並支援事件重播（Replay）……

## Decision
採用 Kafka，Topic 依訂單 ID 分區以保證同一訂單的事件順序……

## Consequences
- 正面：可重播事件、下游新增消費者不影響上游
- 負面：團隊需要學習 Kafka 維運，需新增監控 Consumer Lag
```

> Spec 的審查重點是「替代方案」與「非目標」：沒有替代方案的 Spec 通常代表作者還沒認真思考取捨，沒有非目標的 Spec 則會在實作過程中不斷膨脹，Spec 審查通過後，把連結放進每個相關 PR 的描述，Reviewer 才能對照設計意圖審查程式碼

## Lab：找出延遲曲線的拐點、commitlint 與 Technical Spec

**Lab 1：量出延遲曲線的拐點**

先啟動一個容量已知的示範服務，它模擬「同時只能處理 10 個請求（例如連線池上限 10）、每個請求處理 50ms」的後端，依 Little's Law，理論吞吐上限為 10 ÷ 0.05 = **200 RPS**：

```py
#!/usr/bin/env python3
# demo_server.py：模擬「同時只能處理 10 個請求、每個請求處理 50ms」的後端
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WORKERS = threading.Semaphore(10)   # 模擬連線池 / worker 上限
SERVICE_TIME = 0.05                 # 每個請求實際處理 50ms


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        with WORKERS:               # 拿不到 worker 的請求會在這裡排隊
            time.sleep(SERVICE_TIME)
        body = b'{"ok":true}\n'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):   # 關閉逐筆存取日誌，避免影響效能
        pass


class Server(ThreadingHTTPServer):
    request_queue_size = 1024       # 放大 listen backlog，避免高併發時連線被拒
    daemon_threads = True


if __name__ == "__main__":
    Server(("127.0.0.1", 8080), Handler).serve_forever()
```

```bash
python3 demo_server.py &
curl -sS http://127.0.0.1:8080/      # 預期：{"ok":true}
```

用四個依序執行的 `constant-arrival-rate` scenario，分別以 100、150、190、250 RPS 各打 30 秒，thresholds 裡引用各 scenario 的子指標，是為了讓結果摘要把每一級的延遲分開列出：

```js
// knee.js
import http from 'k6/http';
import { check } from 'k6';

const levels = [100, 150, 190, 250];
const scenarios = {};
const thresholds = { http_req_failed: ['rate<0.05'] };

levels.forEach((rps, i) => {
  const name = `rps_${rps}`;
  scenarios[name] = {
    executor: 'constant-arrival-rate',
    rate: rps,
    timeUnit: '1s',
    duration: '30s',
    startTime: `${i * 35}s`,     // 每級之間間隔 5 秒，讓佇列清空
    preAllocatedVUs: 50,
    maxVUs: 1000,
  };
  // 子指標 threshold：主要目的是讓摘要分開顯示每一級的延遲
  thresholds[`http_req_duration{scenario:${name}}`] = ['p(95)<10000'];
});

export const options = {
  scenarios,
  thresholds,
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
};

export default function () {
  const res = http.get('http://127.0.0.1:8080/');
  check(res, { 'status is 200': (r) => r.status === 200 });
}
```

```bash
# 已安裝 k6
k6 run knee.js

# 或使用官方容器（host 網路才能打到 127.0.0.1）
docker run --rm -i --network host grafana/k6 run - < knee.js
```

預期結果的**趨勢**如下（實際數字會因 CPU、Python 執行緒排程而不同）：

| 到達率 | 理論使用率（RPS × 0.05 ÷ 10） | p95 延遲趨勢 | 觀察重點 |
| --- | --- | --- | --- |
| 100 RPS | 50% | 約 50 到 60ms，接近純處理時間 | 幾乎不排隊 |
| 150 RPS | 75% | 開始高於處理時間 | 偶爾出現排隊 |
| 190 RPS | 95% | 明顯上升，可能數百毫秒 | **拐點附近**：小幅增加流量就讓延遲大幅上升 |
| 250 RPS | 125%（超載） | 隨時間持續增加到數秒 | 到達率大於處理能力，佇列無限成長，觀察 `dropped_iterations` 與 VU 數暴增 |

用 Little's Law 驗證，以 150 RPS 那一級為例，若摘要中平均延遲約 0.06 秒：

```txt
系統內平均併發數 L = λ × W = 150 × 0.06 ≈ 9
其中正在「被處理」的平均數 = 150 × 0.05 = 7.5（佔 10 個 worker 的 75%）
其餘約 1.5 個請求在排隊
```

這個服務的「安全容量」不是 200 RPS，而是拐點之前、還能滿足 SLO 的到達率，若 SLO 是 p95 小於 100ms，安全容量可能只有 150 RPS 左右，再乘上 Headroom 才是容量規劃使用的數字

```bash
kill %1    # 清理
```

**Lab 2：用 commitlint 擋下不合規的 commit**，需要 Node.js 22.12 以上（commitlint 21 的最低要求）與 git：

```bash
mkdir commit-demo && cd commit-demo
git init
npm init -y
echo "node_modules" > .gitignore

npm install --save-dev @commitlint/cli @commitlint/config-conventional husky
echo "export default { extends: ['@commitlint/config-conventional'] };" > commitlint.config.mjs

# 初始化 husky（會新增 .husky/ 目錄與 package.json 的 prepare script）
npx husky init
rm .husky/pre-commit     # husky init 預設產生的 pre-commit 會跑 npm test，本 Lab 不需要
echo "npx --no -- commitlint --edit \$1" > .husky/commit-msg
```

```bash
git add -A
git commit -m "update stuff"
```

預期被擋下，輸出類似：

```txt
⧗   input: update stuff
✖   subject may not be empty [subject-empty]
✖   type may not be empty [type-empty]

✖   found 2 problems, 0 warnings
```

```bash
git commit -m "chore: initialize project with commitlint"   # 預期成功
git log --oneline
```

本機 hook 可以被 `git commit --no-verify` 略過，所以團隊專案還應在 CI 對 PR 標題或 commit 再檢查一次，才是真正的強制，做完後 `cd .. && rm -rf commit-demo` 清理

**Lab 3：為小功能填寫 Technical Spec**，用上面的範本為「後台訂單匯出 CSV」寫一份一頁以內的 Spec，至少要完成：

1. **目標與非目標**：例如「目標：10 萬筆訂單匯出小於 30 秒，非目標：本次不支援 Excel 格式、不做排程匯出」
2. **提案設計**：同步下載與非同步產生檔案後通知下載，畫出資料流
3. **替代方案**：至少一個（例如直接查詢主庫與讀取 Replica）以及不採用的理由
4. **風險**：大量匯出拖垮主庫、個資外洩（需權限控管與稽核日誌）
5. **上線計畫與指標**：Feature Flag 先開給內部帳號，監控匯出耗時與 DB 負載

自我檢查：把 Spec 交給一位沒參與討論的同事，他能否在 10 分鐘內說出「要做什麼、不做什麼、為什麼選這個做法」

## 自我檢查

**知識**

- 用固定 200 個 VU 的 Closed Model 壓測，p99 只有 300ms，改用每秒 200 個請求的 Open Model 後，p99 變成 3 秒，哪一個比較接近真實？請用 Coordinated Omission 解釋原因
- 一個 API 平均延遲 80ms，尖峰預估 2,500 RPS，每個請求會使用 1 條 DB 連線約 20ms，請用 Little's Law 估算應用層需要的併發處理能力，以及 DB 連線池的合理大小
- Warm Standby 與 Pilot Light 的差異是什麼？為什麼非同步複寫的架構，RPO 不可能是 0？

**技能**

- 為團隊最核心的一支 API 寫 k6 腳本，把 SLO 寫成 thresholds，並接入 CI 做為每次發布前的 Smoke 加 Load 檢查
- 為一個現有專案加上 commitlint、CODEOWNERS 與分支保護，並設定以 release-please 或 semantic-release 自動產生 Changelog

**情境**

- 雙 11 前兩週，行銷部門預估流量是去年的 3 倍，而去年尖峰時資料庫 CPU 已達 85%，提出一份容量評估與準備計畫，必須包含：壓測方式與通過條件、瓶頸假設與驗證方法、擴容與降級方案（哪些功能可以先關）、當天的監控與 On-call 安排，以及若主資料庫失效時的 RTO 與 RPO 承諾

## 重點整理

- **壓測**：依問題選擇測試類型，對外服務一律用 Open Model 並盯緊 `dropped_iterations`，以 p95、p99 與錯誤率定義 SLO，寫成 thresholds 讓 CI 自動判定，壓測時同步觀察被測系統的 USE 指標，找出最先飽和的資源
- **容量**：用 Little's Law 估算併發與連線數，用壓測找出拐點，再預留 30 到 40% Headroom，並考慮單一 AZ 或區域失效後剩下的容量是否足夠
- **災難復原**：先做業務衝擊分析，依系統等級決定 RTO、RPO 與 DR 策略，避免過度投資或投資不足，備份要定期還原驗證，Runbook 要可直接執行，並以 Game Day 量測真實數字
- **工程規範**：Conventional Commits 加 commitlint 加自動化版本與 Changelog，小 PR、Checklist、Review SLA、CODEOWNERS 與分支保護把品質要求變成流程，重大設計先寫 Technical Spec，關鍵決策以 ADR 留下脈絡

參考：[Grafana k6](https://grafana.com/docs/k6/latest/)、[Locust](https://docs.locust.io/)、[The USE Method](https://www.brendangregg.com/usemethod.html)、[Google SRE Books](https://sre.google/books/)、[Disaster Recovery of Workloads on AWS](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html)、[Conventional Commits](https://www.conventionalcommits.org/)、[commitlint](https://commitlint.js.org/)、[Semantic Versioning](https://semver.org/)、[Google Engineering Practices：Code Review](https://google.github.io/eng-practices/review/)、[Architecture Decision Records](https://adr.github.io/)

這是架構師修煉手冊的最後一篇，從 Linux 與網路、容器與資料庫，到 Kubernetes、IaC、可觀測性、安全與架構，每一層都是同一個問題的不同切面：怎麼讓系統在變化與故障中仍然站得住，想從頭走一遍的話，起點在 [Linux 系統與 CLI 自動化](/posts/linux-cli-automation/)
