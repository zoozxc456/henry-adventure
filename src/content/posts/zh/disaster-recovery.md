---
title: 災難復原：RTO、RPO、Runbook 與 Game Day
description: "機房整個斷線，多久能恢復、會掉多少資料？每個系統都需要異地雙活嗎？Runbook 要寫到多細，演練時誰負責做什麼？這篇從業務衝擊分級談到四種 DR 策略、跨區資料複寫與流量切換，再附一份 Runbook 範本，用 Docker 完整演練一次主區域失效：切換、量測真實的 RTO 與 RPO、補回遺失的訂單、再切回來"
pubDate: 2026-12-25
tags: [disaster-recovery, high-availability, postgresql, devops]
series: architect-handbook
draft: true
seriesOrder: 26
---

「我們有備份，也有異地備援」，接著問三個問題通常就會安靜下來：上一次真的切過去是什麼時候、花了多久、切過去之後少了幾筆訂單，沒有實測過的 RTO 只是一個願望，這篇談整個服務層級的決策與演練，資料庫本身怎麼備份、怎麼還原到誤刪前一刻、怎麼用 Patroni 在同一個區域內自動切換，見 [PostgreSQL 高可用與災難復原](/posts/postgresql-ha-dr/)

## What：先用 RTO 與 RPO 把系統分級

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

> 沒有還原過的備份，等於沒有備份，常見災難情境：備份腳本早就默默失敗、備份檔損毀、還原所需時間遠超過 RTO、還原步驟只存在某位已離職同事的腦中，請把「定期自動還原到測試環境並驗證資料」也列為排程任務

## When：四種 DR 策略怎麼選

| 策略 | 做法 | RTO | RPO | 成本 |
| --- | --- | --- | --- | --- |
| Backup & Restore | 定期備份到異地，災難時從零建置環境再還原 | 數小時以上 | 數小時（取決於備份頻率） | 💲 |
| Pilot Light | 異地只維持最核心的資料庫複寫，其他元件災難時才啟動 | 數十分鐘 | 數分鐘 | 💲💲 |
| Warm Standby | 異地運行縮小規模但完整可用的環境，災難時擴容並切換流量 | 數分鐘 | 數秒到數分鐘 | 💲💲💲 |
| Multi-site Active-Active | 多個區域同時承接正式流量，任一區域失效時流量自動移轉 | 接近 0 | 接近 0（取決於資料複寫方式） | 💲💲💲💲 |

選法是先看 RTO，再看人，數小時可以接受就用 Backup & Restore，但要用 Terraform 把環境的重建也自動化，否則「從零建置」會是最久的一段，要在一小時內恢復就至少是 Pilot Light，要在幾分鐘內恢復才需要 Warm Standby，Active-Active 除了機器加倍，更貴的是每個功能都要考慮兩邊同時寫入，沒有專職團隊不要選，同一個系統也可以拆開來選，下單走 Warm Standby、報表走 Backup & Restore

選了之後，備援區的容量要說清楚，縮小規模的 Warm Standby 切過去之後得先擴容，擴容依賴的雲端控制台，在大規模故障時往往正是最不可靠的部分，AWS 的建議也是切換時盡量只用資料平面的操作，不要在當下才去建立資源，所以備援區至少要撐得住核心功能，其餘用降級處理，見[服務韌性](/posts/service-resilience/)

## How：跨區域最難的是資料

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
- **備援區的機密與憑證**：最常在演練時才發現備援區的 Secret 是三個月前的舊值，憑證也過期了，讓它們和主區域走同一套流程，見[機密管理](/posts/secrets-management/)

## How：寫一份照著做就能切換的 Runbook

Runbook 的標準是「一個沒參與過設計的值班工程師，在凌晨三點照著做也能完成」，所以指令要能直接複製貼上，每一步都寫清楚看到什麼才算成功，下面的日期與數字都是示意：

```md
# Runbook：訂單服務切換到備援區域

最後演練：2026-11-20，實測 RTO 22 分鐘，RPO 40 秒

## 觸發條件（兩項都成立）
- 主區域的入口探測連續 5 分鐘失敗，且從外部網路也確認失敗
- 雲端供應商狀態頁有公告，或主區域的控制台連不上

## 誰可以決定
值班主管，15 分鐘內聯絡不上時由技術長決定，不必等第三人

## 溝通
開事故頻道，指定一人專門對外說明，每 15 分鐘更新一次，操作的人不回訊息

## 步驟
| # | 動作 | 指令 | 看到什麼算成功 |
| --- | --- | --- | --- |
| 1 | 量資料落差 | （查詢最後重放時間的 SQL） | 回報數字，超過 5 分鐘要請主管再次確認 |
| 2 | 隔離主區域 | （關閉入口、停用寫入帳號） | 從外部寫入主區域會失敗 |
| 3 | 升級備援資料庫 | （升級指令） | `pg_is_in_recovery()` 回傳 `f` |
| 4 | 切換流量 | （改 DNS 或 GSLB） | 新訂單出現在備援區 |
| 5 | 啟動排程與背景任務 | （啟動指令） | 只有備援區在跑 |

## 不可逆點
完成第 3 步之後不能直接切回，主區域恢復後要重建成備援

## 收尾
找出主區域有、備援區沒有的資料並補回，排定回切時間
```

三個常被省略、實際上最重要的部分：

- **不可逆點**：讓做決定的人知道，過了哪一步就沒有「先試試看」了
- **決策的時限**：切換本身可能只要 10 分鐘，等人點頭卻花了 40 分鐘，RTO 是從故障開始算，不是從決定切換開始算
- **最後演練日期與實測數字**：超過半年沒更新的 Runbook，要當成草稿看待

自動切換還是人工確認？同一個區域內的資料庫切換交給 Patroni 自動做，跨區域則建議由人按下按鈕，指令本身全部自動化，因為跨區的誤判代價是兩邊同時寫入，資料合不回來

## How：Game Day，讓演練量得出真實數字

Game Day 是在公告過的時段刻意製造故障，由團隊依 Runbook 實際操作，和真的事故一樣計時，角色要分開，否則就變成一個人自問自答：

| 角色 | 做什麼 | 不能做什麼 |
| --- | --- | --- |
| 主持人 | 事先設計故障、在約定時段內注入、必要時喊停 | 不提示原因 |
| 操作員 | 只照 Runbook 做，最好是沒寫過這份 Runbook 的人 | 不憑記憶跳步驟 |
| 記錄員 | 記下每一步的時間、卡住的地方、Runbook 寫錯的地方 | 不動手幫忙 |

第一次不要直接關掉正式環境，順序是先在會議室照著 Runbook 口頭走一遍（通常光這一步就會找出一堆問題），再到 Staging 實際切換，最後才在離峰時段對正式環境做，事先寫好中止條件，例如「錯誤率超過 20% 持續 5 分鐘就停止演練並回切」，演練後寫無責檢討，每個發現都要有負責人與期限，下一次演練的第一件事，就是確認上次的改善真的做了

## Lab：演練一次主區域失效

環境需求：Docker 與 Compose，不需要雲端帳號，兩個 PostgreSQL 扮演兩個區域，非同步複寫走獨立的 `wan` 網路，Nginx 扮演 GSLB，另外有一個客戶端每 0.2 秒下一筆訂單，並記下「客戶端收到成功回應」的編號，這份紀錄才是計算遺失的依據，不是資料庫自己說了算

> 設定裡的密碼都是刻意寫明的假值，這套環境只用來演練流程，不要當成部署範本

**準備檔案**

```bash
mkdir -p ~/dr-lab/init ~/dr-lab/entry && cd ~/dr-lab
echo 'server region-a:5432;' > entry/upstream.conf
```

```yaml
# docker-compose.yml
name: dr-lab
services:
  region-a:
    image: postgres:17
    environment: { POSTGRES_PASSWORD: labpass }
    volumes:
      - ./init:/docker-entrypoint-initdb.d:ro
      - a-data:/var/lib/postgresql/data
    networks: { lan: {}, wan: { aliases: [region-a-wan] } }

  region-b:
    image: postgres:17
    user: postgres
    environment: { PGPASSWORD: replpass }
    entrypoint:
      - bash
      - -c
      - |
        if [ ! -s "$$PGDATA/PG_VERSION" ]; then
          until pg_basebackup -h region-a-wan -U replicator -D "$$PGDATA" -X stream -R; do sleep 2; done
          chmod 700 "$$PGDATA"
        fi
        exec postgres
    volumes: [b-data:/var/lib/postgresql/data]
    networks: { lan: {}, wan: { aliases: [region-b-wan] } }

  entry:                      # 扮演 GSLB：所有客戶端只認得這個入口
    image: nginx:latest
    volumes:
      - ./nginx.conf:/etc/nginx/nginx.conf:ro
      - ./entry:/etc/nginx/entry:ro
    networks: [lan]
    depends_on: [region-a]

  client:
    image: postgres:17
    environment: { PGPASSWORD: labpass, PGCONNECT_TIMEOUT: "2" }
    entrypoint: ["bash", "/client.sh"]
    volumes: ["./client.sh:/client.sh:ro", "./log:/log"]
    networks: [lan]
    depends_on: [entry]
    profiles: [drill]

networks: { lan: {}, wan: {} }
volumes: { a-data: {}, b-data: {} }
```

```bash
# init/01-setup.sh
set -e
psql -v ON_ERROR_STOP=1 -U postgres <<'SQL'
CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'replpass';
CREATE TABLE orders (id bigint PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
SQL
echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
```

```nginx
# nginx.conf
events {}
stream {
    upstream db { include /etc/nginx/entry/upstream.conf; }
    server { listen 5432; proxy_pass db; proxy_connect_timeout 1s; }
}
```

```bash
# client.sh
# 每 0.2 秒下一筆訂單，把「客戶端收到成功回應」的編號與時間記下來
i=0
while true; do
  i=$((i + 1))
  if timeout 3 psql -h entry -U postgres -qc "INSERT INTO orders (id) VALUES ($i)" 2>/dev/null
  then echo "$(date +%s.%N) ok $i"
  else echo "$(date +%s.%N) fail $i"
  fi >> /log/client.log
  sleep 0.2
done
```

計分的腳本把客戶端的紀錄和資料庫比對，RTO 是中斷前最後一次成功到恢復後第一次成功，RPO 是遺失的訂單橫跨多長的時間：

```bash
# score.sh，用法：bash score.sh <目前的主區域>
docker compose exec -T "$1" psql -U postgres -Atc "SELECT id FROM orders" | sort > log/in-db.txt
awk '$2 == "ok" { print $3 }' log/client.log | sort > log/confirmed.txt
comm -23 log/confirmed.txt log/in-db.txt | sort -n > log/lost.txt

awk '$2 == "fail" && !down { down = last }
     $2 == "ok"  { if (down && !up) up = $1; if (!down) last = $1 }
     END { printf "實測 RTO：%.1f 秒\n", up - down }' log/client.log
awk 'NR == FNR { lost[$1]; next }
     $2 == "ok" && $3 in lost { if (!first) first = $1; end = $1; n++ }
     END { printf "實測 RPO：%.1f 秒，遺失 %d 筆已確認的訂單\n", end - first, n }' log/lost.txt log/client.log
```

**啟動，確認複寫與下單都正常**

```bash
mkdir -p log && : > log/client.log
docker compose up -d
until docker compose exec region-a psql -U postgres -Atc "SELECT state FROM pg_stat_replication" 2>/dev/null | grep -q streaming; do sleep 1; done
docker compose --profile drill up -d client      # 開始下單
sleep 5 && tail -3 log/client.log
```

**主持人注入故障**，存成 `inject.sh`，另一個人執行，操作員先不要看：

```bash
docker network disconnect dr-lab_wan dr-lab-region-b-1   # 跨區線路先斷，複寫停住
sleep 8
docker compose kill region-a                             # 接著整個 A 區消失
```

真實的區域災難很少是一瞬間全滅，常見的是線路先不穩、複寫開始落後，過一陣子才整個消失，這 8 秒就是在模擬這件事，也是遺失資料的來源

**操作員照 Runbook 切換**，先確認狀況：

```bash
# 1. 確認災難：入口連續失敗，而且 A 真的不在了，不是監控自己壞掉
tail -3 log/client.log
docker compose ps -a region-a

# 2. 量落差：B 的資料停在什麼時候，這個數字要先報給決策者
docker compose exec region-b psql -U postgres -c \
  "SELECT pg_is_in_recovery(), now() - pg_last_xact_replay_timestamp() AS behind"
```

```text
1798168343.335450763 fail 57
1798168344.557731837 fail 58
1798168345.797661013 fail 59

 pg_is_in_recovery |     behind
-------------------+-----------------
 t                 | 00:00:13.038425
```

`behind` 是距離最後一筆重放的交易過了多久，包含 A 已經停擺、本來就沒有新訂單的那幾秒，所以是資料落差的上限，接著切換：

```bash
# 3. 隔離舊主庫：確保 A 就算自己恢復，也不會再接到流量
docker compose kill region-a 2>/dev/null

# 4. 升級 B，再把入口切過去，順序不能反
docker compose exec region-b psql -U postgres -Atc "SELECT pg_promote()"
echo 'server region-b:5432;' > entry/upstream.conf
docker compose exec entry nginx -s reload

# 5. 驗證：新訂單真的寫得進去
sleep 3 && tail -3 log/client.log
```

**計分**

```bash
bash score.sh region-b
```

```text
實測 RTO：6.4 秒
實測 RPO：8.0 秒，遺失 34 筆已確認的訂單
```

這是把指令一口氣貼上去跑出來的數字，真的由人邊看邊做會是好幾分鐘，多出來的時間都花在發現、判斷與等待決定，請用碼表記下你自己的結果，RPO 則和手速無關，它在 A 消失的那一刻就決定了，有 34 位客戶看過「訂單成立」，新的主庫裡卻沒有這些訂單

**補回遺失的訂單**，A 的磁碟還在，把 B 沒有的那幾筆撈回來，注意 A 重新啟動後也是一個可寫的主庫，這裡沒有流量會連到它，正式環境要先確認已經隔離：

```bash
docker compose start region-a && sleep 3
docker compose exec -T region-a psql -U postgres -c \
  "COPY (SELECT * FROM orders WHERE id IN ($(paste -sd, log/lost.txt))) TO STDOUT" > log/recovered.tsv

docker compose exec -T region-b psql -U postgres \
  -c "CREATE TEMP TABLE recovered (LIKE orders)" \
  -c "COPY recovered FROM STDIN" \
  -c "INSERT INTO orders SELECT * FROM recovered ON CONFLICT DO NOTHING" < log/recovered.tsv

bash score.sh region-b
```

```text
CREATE TABLE
COPY 34
INSERT 0 34
實測 RTO：6.4 秒
實測 RPO：0.0 秒，遺失 0 筆已確認的訂單
```

這個 Lab 的編號由客戶端產生，所以不會撞號，實際系統如果用資料庫的自增編號，切換後 B 會從落後的號碼繼續發，同一個編號就代表兩張不同的訂單，沒辦法直接寫回去，這是核心單據用 UUID 或客戶端產生的唯一鍵的一個很實際的理由，如果 A 的磁碟也毀了，就只剩金流商的對帳檔、訊息佇列、應用日誌可以拼湊，值得事先想好從哪裡找

**重建 A 為備援，再計畫性切回**，A 的歷史已經和 B 分岔，要清空重做一次基礎備份：

```bash
docker network connect --alias region-b-wan dr-lab_wan dr-lab-region-b-1
docker compose stop region-a
docker compose run --rm --no-deps -T -u postgres -e PGPASSWORD=replpass --entrypoint bash region-a -c \
  'rm -rf "$PGDATA"/* && pg_basebackup -h region-b-wan -U replicator -D "$PGDATA" -X stream -R'
docker compose start region-a && sleep 3
docker compose exec region-b psql -U postgres -c \
  "SELECT state, pg_wal_lsn_diff(sent_lsn, replay_lsn) AS bytes_behind FROM pg_stat_replication"
```

```text
   state   | bytes_behind
-----------+--------------
 streaming |            0
```

切回和災難切換不一樣，時間由你選，可以先停止收單、等資料完全同步再切，所以一筆都不會掉：

```bash
mv log/client.log log/client-failover.log        # 這次停機另外計分
sleep 2
docker compose stop entry                        # 先停止收單，不再有新的寫入
docker compose stop region-b                     # 正常關機會把最後的 WAL 送完才結束
docker compose exec region-a psql -U postgres -Atc "SELECT pg_promote()"
echo 'server region-a:5432;' > entry/upstream.conf
docker compose start entry                       # B 保持關機，它現在也是一個主庫
sleep 3 && bash score.sh region-a
```

```text
實測 RTO：1.1 秒
實測 RPO：0.0 秒，遺失 0 筆已確認的訂單
```

**清理**

```bash
docker compose --profile drill down -v
cd ~ && rm -rf ~/dr-lab
```

## 常見陷阱

- **備援區依賴主區域**：映像檔倉庫、DNS 管理帳號、CI 或 Runbook 本身放在主區域，主區域一掛，連怎麼切換都查不到，Runbook 至少留一份離線的
- **舊主庫自己活過來**：主區域恢復供電，服務隨開機自動啟動，排程開始寫入，隔離要持續到重建完成為止，不是切換當下做一次就好
- **排程兩邊都在跑**：月結、寄信、扣款這類任務只能在一個區域執行，把「誰是主區域」做成單一設定，由任務自己檢查
- **只練切過去，不練切回來**：備援區長期當主區域用，容量與成本都不對，回切一樣要排進演練

## 自我檢查

**知識**

- Warm Standby 與 Pilot Light 的差異是什麼？為什麼非同步複寫的架構，RPO 不可能是 0？
- 為什麼切換時要先隔離舊主庫、再升級備援、最後才切流量？順序顛倒會發生什麼事？

**技能**

- 把 Lab 的 `sleep 8` 改成 30 再演練一次，先預測 RPO 與遺失的筆數，再和計分結果比較
- 替你負責的一個服務寫出 Runbook 的「觸發條件」與「誰可以決定」兩段，拿給同事看，請他說出凌晨三點遇到時會打給誰

**情境**

- 老闆要求「整個系統異地雙活，RTO 和 RPO 都是 0」，說明你會問哪些問題、怎麼把系統分級，以及提出一個預算只有三分之一的方案，並講清楚它做不到什麼

## 重點整理

- **目標**：先做業務衝擊分析，依系統等級決定 RTO、RPO 與 DR 策略，避免過度投資或投資不足
- **資料**：跨區非同步複寫一定會有落差，切換前先量，切換後要有補回資料的方法，順序固定是隔離、升級、切流量
- **Runbook**：寫明觸發條件、決策者、可複製的指令、成功的樣子與不可逆點
- **演練**：主持人、操作員、記錄員分開，用客戶端的紀錄量出真實的 RTO 與 RPO，切回也要練

參考：[Disaster Recovery of Workloads on AWS](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html)、[PostgreSQL Failover](https://www.postgresql.org/docs/current/warm-standby-failover.html)、[pg_basebackup](https://www.postgresql.org/docs/current/app-pgbasebackup.html)、[Google SRE Books](https://sre.google/books/)

Runbook 能不能派上用場，最後取決於團隊平常有沒有把事情寫下來的習慣，[下一篇](/posts/engineering-standards/)談 commit、Code Review、Spec 與 ADR，也是這個系列的最後一篇
