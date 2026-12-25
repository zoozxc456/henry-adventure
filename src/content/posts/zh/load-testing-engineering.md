---
title: 壓測與容量規劃：k6、Open Model 與 Little's Law
description: "活動流量是平常的 10 倍，系統撐得住嗎？要準備幾台、開多少條連線？Auto Scaling 來得及嗎？這篇從壓測類型、Open Model 與 Closed Model 的差別，到用 k6 寫出有登入、有測試資料的腳本，再談 .NET 執行緒池不足等瓶頸怎麼定位，以及怎麼用 Little's Law 估算容量與擴展的提前量，附一個量出延遲曲線拐點的 Lab"
pubDate: 2026-11-06
tags: [load-testing, capacity, performance, devops]
series: architect-handbook
draft: true
seriesOrder: 25
---

「上線後流量是平常的 10 倍，系統會怎樣」，如果答案是「不知道，到時候再看」，那麼行銷活動當天就是你的壓力測試，Henry 待過的團隊都吃過這個虧：活動前一週才想到要壓測，結果發現連線池只有 20 條，這篇回答兩個問題：系統現在撐得住多少，以及要撐住目標流量得準備多少，撐不住時怎麼保住核心功能，見[服務韌性](/posts/service-resilience/)，整個機房都沒了怎麼辦，留給[災難復原](/posts/disaster-recovery/)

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
import exec from 'k6/execution';
import { SharedArray } from 'k6/data';
import { check, fail } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:8080';

// 所有 VU 共用同一份，不會每個 VU 各複製一次
const users = new SharedArray('users', () => JSON.parse(open('./users.json')));   // [{ "username": "...", "password": "..." }]
const skus = new SharedArray('skus', () => JSON.parse(open('./skus.json')));      // ["A001", "A002"]

export const options = {
  setupTimeout: '3m',   // 預設 60 秒，要登入的帳號多就得放寬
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
    'http_req_failed{scenario:browse}': ['rate<0.01'],
    'http_req_failed{scenario:checkout}': ['rate<0.01'],
    'http_req_duration{scenario:browse}': ['p(95)<300', 'p(99)<800'],
    'http_req_duration{scenario:checkout}': ['p(95)<500'],
    checks: ['rate>0.99'],
  },
};

// 開跑前登入一次，回傳值會交給每個 scenario
export function setup() {
  return users.map((user) => {
    const res = http.post(`${BASE_URL}/api/login`, JSON.stringify(user), {
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.status !== 200) fail(`${user.username} 登入失敗：${res.status}`);
    return res.json('accessToken');
  });
}

export function browse() {
  const res = http.get(`${BASE_URL}/api/products?page=1`, {
    tags: { name: 'GET /api/products' },
  });
  check(res, { 'status is 200': (r) => r.status === 200 });
}

export function checkout(tokens) {
  const n = exec.scenario.iterationInTest;   // 整個 scenario 遞增，每一輪都不同
  const payload = JSON.stringify({ sku: skus[n % skus.length], qty: 1 });
  const res = http.post(`${BASE_URL}/api/orders`, payload, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokens[n % tokens.length]}`,
    },
    tags: { name: 'POST /api/orders' },
  });
  check(res, { 'order created': (r) => r.status === 201 });
}
```

撰寫重點有六條：

1. **Arrival-rate executor 裡不要加 `sleep()`**：節奏由 executor 控制，sleep 只會讓 VU 被佔住、需要更多 VU
2. **`preAllocatedVUs` 與 `maxVUs` 要夠**：系統變慢時需要更多 VU 才能維持到達率，結果摘要出現 `dropped_iterations`，代表 VU 不夠，**目標流量其實沒有打出去**
3. 用 `tags: { name: ... }` 把帶參數的 URL 歸成同一組，避免每個 URL 各自一條指標造成高基數
4. **登入放在 `setup()`**：每一輪都登入的話，量到的是登入 API 與密碼雜湊的速度，Token 效期要比整個測試長，帳號數量抓幾百個就好，因為回傳值會複製給每個 VU
5. **每一輪換一個帳號與商品**：全部用同一個帳號，會撞到同一筆購物車的鎖，全部買同一個商品，庫存那一列會變成假的瓶頸，或讓快取命中率好看得不真實，商品分佈最好照正式環境的比例，熱門商品本來就比較擠
6. thresholds 可以針對子集合（如 `{scenario:browse}`）分別設定，這裡連錯誤率也分開，免得 `setup()` 的登入與大量瀏覽請求稀釋了結帳的失敗

測試帳號由種子資料的腳本建立，只存在 Staging，不要從正式環境複製真實會員，結帳會呼叫的金流、簡訊、電子發票，在 Staging 換成自己寫的替身，替身要**照真實的延遲回應**，例如多數 300ms、少數 3 秒，再偶爾回一次錯誤，如果替身 1ms 就回，連線與執行緒被佔住的時間就少了一大截，測出來的容量會比正式環境漂亮很多

```bash
# 方式一：已安裝 k6（安裝方式見官方文件）
k6 run -e BASE_URL=https://staging.example.com load.js

# 方式二：不安裝，直接用官方容器（Linux 上用 host 網路才能打到本機服務）
docker run --rm --network host -v "$PWD:/scripts:ro" grafana/k6 run /scripts/load.js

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
| .NET 執行緒池不足 | CPU 很低、延遲很高，執行緒數每秒慢慢往上加，流量一停就恢復 | `dotnet-counters` 看執行緒數與佇列長度 |
| 資料庫鎖 | 特定寫入 API 變慢，DB CPU 不高 | `pg_stat_activity` 的 `wait_event`、`pg_locks` |
| 慢查詢 | DB CPU 或 I/O 高 | `pg_stat_statements`、`EXPLAIN (ANALYZE, BUFFERS)` |
| GC 停頓 | 延遲呈週期性尖刺 | GC 日誌、runtime 指標（.NET 可用 `dotnet-counters`） |
| 網路與連線 | 錯誤出現 `connect timeout`、大量 TIME_WAIT | `ss -s`、`ss -tan state time-wait` |

執行緒池不足是 .NET 服務最常見、也最容易誤判的一種，因為 CPU 很閒，看起來像是下游變慢，原因幾乎都是在非同步的路徑上用了 `.Result`、`.Wait()` 或同步的資料庫呼叫，執行緒被卡著等 I/O，池子只能一點一點補新的執行緒，追不上進來的請求，壓測時同時開著這個指令：

```bash
dotnet tool install -g dotnet-counters
dotnet-counters monitor -n Orders.Api --counters System.Runtime
```

看 `dotnet.thread_pool.thread.count` 是不是在流量固定的情況下一直增加，`dotnet.thread_pool.queue.length` 是不是長時間大於 0，後者不一定每次都明顯，前者比較可靠，再用 `dotnet-stack report -n Orders.Api` 看大量執行緒停在哪個方法，修法是把那條路徑改成從頭到尾 `await`，調高 `ThreadPool.SetMinThreads` 只能當作修好之前的止血

資料庫層的分析見 [PostgreSQL 效能調優](/posts/postgresql-performance/)，連線數先撐不住則看 [連線池與分區表](/posts/postgresql-connections-partitioning/)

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

## How：Auto Scaling 來不來得及，要算提前量

上面算的是固定台數，用 Auto Scaling 時還要多回答一題：從流量開始上升，到新的 Pod 真的能接流量，中間這段時間誰來撐，這段時間由四段加起來，每一段都量得到：

| 階段 | 時間花在哪 | 怎麼縮短 |
| --- | --- | --- |
| 偵測 | 指標收集加上 HPA 每 15 秒評估一次 | 改看每秒請求數或佇列長度，比 CPU 更早反應 |
| 排程 | 節點不夠時，要等新節點開機加入 | 預留低優先度的佔位 Pod，或維持一台備用節點 |
| 啟動 | 拉映像檔、程式啟動、通過 readiness | 縮小映像檔，啟動時不要做 Migration |
| 暖機 | JIT、連線池、快取都是冷的 | readiness 通過前先打幾次自己的核心 API |

需要的提前量是「流量每秒增加多少 × 這段時間」，例如活動開始後 5 分鐘內從 900 QPS 爬到 2,400 QPS，等於每秒多 5 QPS，從偵測到能接流量共 90 秒，擴展追上之前會多出 5 × 90 = **450 QPS**，現有的 Pod 必須先吃得下，所以平常的使用率不能超過 900 ÷ (900 + 450) = **67%**，HPA 的目標就不能設到 80%，反過來看，把 90 秒縮到 45 秒，目標就能放寬到 80%

- **整點開賣、推播這種瞬間暴增**：流量在幾秒內就到頂，任何自動擴展都追不上，只能提前把 `minReplicas` 調高，或用排隊頁把流量攤平
- **擴了應用，換資料庫倒**：最大副本數乘上每個 Pod 的連線池上限，要小於資料庫能接受的連線數，算法見 [PostgreSQL 連線管理與分區](/posts/postgresql-connections-partitioning/)
- **縮容也要壓**：Spike 測試的後半段同樣要看錯誤率，縮容時沒有等請求處理完就關掉 Pod，錯誤會出現在流量下降之後

HPA 的設定與節點自動擴展見 [Kubernetes 維運](/posts/kubernetes-day-2/)，壓測時把 Pod 數量和 p99 畫在同一張圖，就能直接量出從流量上升到延遲恢復正常花了幾秒，用這個實測值取代上面的 90 秒

## Lab：量出延遲曲線的拐點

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

## 自我檢查

**知識**

- 用固定 200 個 VU 的 Closed Model 壓測，p99 只有 300ms，改用每秒 200 個請求的 Open Model 後，p99 變成 3 秒，哪一個比較接近真實？請用 Coordinated Omission 解釋原因
- 一個 API 平均延遲 80ms，尖峰預估 2,500 RPS，每個請求會使用 1 條 DB 連線約 20ms，請用 Little's Law 估算應用層需要的併發處理能力，以及 DB 連線池的合理大小
- CPU 只有 15%，p99 卻從 200ms 升到 8 秒，執行緒數從 30 緩慢增加到 200，最可能是什麼問題？要看什麼來確認？

**技能**

- 為團隊最核心的一支 API 寫 k6 腳本，用 `setup()` 取得 Token、用 `SharedArray` 輪替測試資料，把 SLO 寫成 thresholds，並接入 CI 做為每次發布前的 Smoke 加 Load 檢查
- 把 Lab 的 `SERVICE_TIME` 改成 0.1，先用 Little's Law 算出新的上限，再跑一次壓測，確認拐點的位置與預測相符

**情境**

- 雙 11 前兩週，行銷部門預估流量是去年的 3 倍，而去年尖峰時資料庫 CPU 已達 85%，提出一份容量評估與準備計畫，必須包含：壓測方式與通過條件、瓶頸假設與驗證方法、擴容的提前量、降級方案（哪些功能可以先關），以及當天的監控與 On-call 安排

## 重點整理

- **壓測**：依問題選擇測試類型，對外服務一律用 Open Model 並盯緊 `dropped_iterations`，以 p95、p99 與錯誤率定義 SLO，寫成 thresholds 讓 CI 自動判定
- **腳本**：登入放在 `setup()`，每一輪換帳號與商品，外部服務的替身要有真實的延遲
- **瓶頸**：壓測時同步觀察被測系統的 USE 指標，找出最先飽和的資源，CPU 很閒卻很慢時，先查連線池與 .NET 執行緒池
- **容量**：用 Little's Law 估算併發與連線數，用壓測找出拐點，再預留 30 到 40% Headroom，用 Auto Scaling 時，Headroom 要撐得過擴展完成前的那段時間

參考：[Grafana k6](https://grafana.com/docs/k6/latest/)、[k6 SharedArray](https://grafana.com/docs/k6/latest/javascript-api/k6-data/sharedarray/)、[Locust](https://docs.locust.io/)、[The USE Method](https://www.brendangregg.com/usemethod.html)、[.NET 執行緒池不足的診斷](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/debug-threadpool-starvation)、[Kubernetes HPA](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)、[Google SRE Books](https://sre.google/books/)

知道系統撐得住多少之後，再往壞處想一步，整個區域都不見了怎麼辦，[下一篇](/posts/disaster-recovery/)把它變成一次真的能做的演練
