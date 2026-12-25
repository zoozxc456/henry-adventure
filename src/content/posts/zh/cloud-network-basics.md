---
title: 雲端網路入門：VPC、子網、NAT 閘道與防火牆規則
description: "CIDR 怎麼算、網段怎麼規劃才不會撞在一起、公有子網和私有子網差在哪、沒有外部 IP 的機器怎麼上網、防火牆規則開了為什麼還是連不到、兩個 VPC 對等連線後為什麼第三個不通，以 GCP 為例並對照 AWS 用語，最後附一個從零建出私有網路的 Lab"
pubDate: 2026-12-25
tags: [network, gcp, aws, devops]
series: architect-handbook
draft: true
seriesOrder: 4
---

假設一個很常見的情境：服務要搬上雲，為了趕進度，資料庫直接給了外部 IP，防火牆對 `0.0.0.0/0` 開放 5432，網段沿用建立精靈的預設值，三個月後掃描機器人開始猜密碼，要和另一個專案的網路互連時，又發現兩邊的網段重疊，唯一的辦法是重建其中一邊

[上一篇](/posts/network-protocols-http/)講封包和協定，這篇講封包在雲端走的路：網段怎麼切、路由怎麼決定方向、誰能進誰能出，這些決定大多**建好之後很難改**，所以值得在建第一台機器之前想清楚，範例用 GCP，AWS 的對應用語一併列出，規格以 2026 年 12 月的官方文件為準

## What：CIDR 是在切多大一塊

`10.10.0.0/20` 的 `/20` 表示前 20 個位元固定，剩下 32 − 20 = 12 個位元可以自由變化，所以有 2¹² = 4096 個位址，**斜線後的數字越大，範圍越小**，每加 1 就少一半：

| CIDR | 位址數 | 大概能放什麼 |
| --- | --- | --- |
| `/16` | 65,536 | 一整個環境，或一個叢集的 Pod |
| `/20` | 4,096 | 一個區域的主機子網 |
| `/24` | 256 | 一個小子網，或 GKE 一個節點的 Pod |
| `/28` | 16 | 只放幾台機器的專用子網 |
| `/32` | 1 | 單一 IP，常用在防火牆規則 |

不確定就選大一點，私有位址不用錢，但子網裡不是每個位址都能用，GCP 每個主要網段保留 4 個，AWS 每個子網保留 5 個，所以 `/28` 在 AWS 實際只有 11 個可用

私有網路用 RFC 1918 的三段，它們不會出現在網際網路上：

- **`10.0.0.0/8`**：最大，雲端環境優先從這裡切
- **`172.16.0.0/12`**：Docker 預設 bridge 用了 `172.17.0.0/16`，避開它
- **`192.168.0.0/16`**：家用路由器和辦公室幾乎都用這段，雲端用了，VPN 連進來就會衝突

## How：先把網段規劃成一張表

兩個網段只要重疊，就沒辦法互連，因為路由器分不出 `10.10.8.5` 在哪一邊，而且這件事通常在很久之後、要接 VPN 或對等連線時才發現，所以**所有會互連的環境共用一張表**，包含辦公室、正式、測試，還有 Kubernetes 的 Pod 與 Service，用 Python 標準函式庫就能檢查：

```python
# check_cidr.py
from ipaddress import ip_network
from itertools import combinations

PLAN = {
    "台北辦公室": "192.168.0.0/16",
    "prod 節點": "10.10.0.0/20",
    "prod Pod": "10.20.0.0/16",
    "prod Service": "10.30.0.0/20",
    "staging 節點": "10.10.8.0/21",
    "Docker 預設": "172.17.0.0/16",
}

nets = {name: ip_network(cidr) for name, cidr in PLAN.items()}
for name, net in nets.items():
    print(f"{net!s:<17} {net[0]} - {net[-1]}  {net.num_addresses:>6} 個  {name}")

clashes = [(a, b) for a, b in combinations(nets, 2) if nets[a].overlaps(nets[b])]
for a, b in clashes:
    print(f"重疊：{a} {nets[a]} 與 {b} {nets[b]}")
raise SystemExit(bool(clashes))
```

```txt
192.168.0.0/16    192.168.0.0 - 192.168.255.255   65536 個  台北辦公室
10.10.0.0/20      10.10.0.0 - 10.10.15.255    4096 個  prod 節點
10.20.0.0/16      10.20.0.0 - 10.20.255.255   65536 個  prod Pod
10.30.0.0/20      10.30.0.0 - 10.30.15.255    4096 個  prod Service
10.10.8.0/21      10.10.8.0 - 10.10.15.255    2048 個  staging 節點
172.17.0.0/16     172.17.0.0 - 172.17.255.255   65536 個  Docker 預設
重疊：prod 節點 10.10.0.0/20 與 staging 節點 10.10.8.0/21
```

`10.10.8.0` 看起來和 `10.10.0.0` 不一樣，但 `/20` 一路涵蓋到 `10.10.15.255`，用肉眼很容易漏，把 staging 改成 `10.11.0.0/20` 就通過，有重疊時腳本的結束代碼是 1，放進 CI 就能在合併前擋下來

**Kubernetes 最吃位址**

GKE 預設每個節點最多 110 個 Pod，會替每個節點切一塊 `/24`，所以 Pod 網段 `/16` 最多只能有 256 個節點，和節點子網有多大無關，Service 的網段建好叢集後不能改，這兩段在建叢集時就要一起放進表裡（[官方計算方式](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/alias-ips)）

## What：VPC、子網與路由表

VPC 是雲端上屬於你的一塊私有網路，子網是裡面的一段 CIDR，路由表決定封包往哪走，兩家的概念一樣，但範圍不同，這是從一家換到另一家最容易誤會的地方：

| 概念 | GCP | AWS |
| --- | --- | --- |
| VPC 的範圍 | 全球，一個 VPC 可以跨區域 | 一個區域 |
| 子網的範圍 | 一個區域，跨可用區 | 一個可用區 |
| 對外的出口 | 預設網際網路閘道 | Internet Gateway，要自己建 |
| 私有機器連外 | Cloud NAT | NAT Gateway |
| 主機防火牆 | VPC 防火牆規則 | Security Group |
| 子網防火牆 | 無對應 | Network ACL |
| VPC 互連 | VPC Network Peering | VPC Peering |
| 不靠公網連雲端服務 | Private Google Access | VPC Endpoint |

因為子網範圍不同，AWS 做高可用要在每個可用區各開一組子網，GCP 一個區域一個子網就能跨可用區

**路由：最精確的優先**

每個封包都拿目的 IP 去比路由表，符合的路由裡選斜線數字最大的那條：

| 目的網段 | 下一站 | 來源 |
| --- | --- | --- |
| `10.10.0.0/20` | 同一個 VPC | 子網自動產生 |
| `10.50.0.0/16` | 對等連線 | 建立對等後產生 |
| `0.0.0.0/0` | 網際網路閘道 | 預設路由 |

要連 `10.10.5.7` 時，第一條和第三條都符合，`/20` 比 `/0` 精確，所以走內網，`0.0.0.0/0` 就是「其他全部」

**公有子網和私有子網**

- **AWS**：看路由表，子網的 `0.0.0.0/0` 指到 Internet Gateway 就是公有子網，指到 NAT Gateway 或沒有這條就是私有子網
- **GCP**：沒有這個正式分類，同一個子網裡有外部 IP 的機器能直接對外，沒有的就不行，差別在機器不在子網

不管哪一家，原則都是**只有負載平衡器對外，應用和資料庫都不給外部 IP**，在 GCP 可以用組織政策 `compute.vmExternalIpAccess` 禁止建立有外部 IP 的機器，避免有人圖方便開一台

## How：沒有外部 IP 的機器怎麼上網

應用機器不需要被外面連進來，但還是要拉套件、呼叫金流 API，這就是 NAT 閘道的工作：**只允許從裡面發起的連線出去，外面不能主動連進來**，它把內部 IP 換成共用的外部 IP，所以對方要你提供白名單 IP 時，給的就是 NAT 的 IP

- **GCP 的 Cloud NAT**：一個區域設一個，掛在 Cloud Router 上，不是一台機器，沒有單點故障
- **AWS 的 NAT Gateway**：傳統做法是每個可用區各建一個，放在公有子網，現在也有[區域型](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateways-regional.html)，自動跨可用區，不需要公有子網

**只連雲端自家的服務就不要走 NAT**，GCP 在子網打開 Private Google Access，沒有外部 IP 的機器就能存取 Cloud Storage、Artifact Registry，AWS 對 S3 用 Gateway Endpoint，NAT 依流量收費，大量的備份和映像檔走這條可以省下來

> NAT 的 Port 會用完，而且症狀很難聯想，Cloud NAT 預設每台 VM 只分到 64 個 Port，代表同一台機器對**同一個**外部 IP 和 Port 最多 64 條連線，而且剛關閉的連線還會佔住 Port 一段時間（預設 30 或 120 秒，看閘道建立的時間），所以不停開關短連線的服務最先遇到，症狀是間歇性逾時，本機怎麼測都正常，先確認程式有重用連線（.NET 用 `IHttpClientFactory`，不要每次 `new HttpClient()`），再開動態分配，並監控 `dropped_sent_packets_count` 裡的 `OUT_OF_RESOURCES`，GKE 節點上所有 Pod 共用節點的額度，更容易碰到

```bash
gcloud compute routers nats update lab-nat --router=lab-router --region=asia-east1 \
  --enable-dynamic-port-allocation --min-ports-per-vm=64 --max-ports-per-vm=4096
```

## How：防火牆規則

雲端防火牆作用在每一台機器的網卡上，不是只守在網路邊界，同一個子網的兩台機器互連也要經過它，兩家都是**有狀態**的：允許了進來的連線，回應會自動放行

| 比較 | GCP 防火牆規則 | AWS Security Group | AWS Network ACL |
| --- | --- | --- | --- |
| 套用對象 | 整個 VPC、標籤或服務帳號 | 掛上它的機器 | 整個子網 |
| 能不能拒絕 | 可以 | 只能允許 | 可以 |
| 判斷順序 | 優先權數字小的先 | 全部規則取聯集 | 編號小的先 |
| 有狀態 | 是 | 是 | 否，回應也要開 |

日常控制用 GCP 防火牆規則或 Security Group 就夠了，Network ACL 只在要整個子網一起擋時用，它沒有狀態，只開進來、忘了開回應用的高位 Port，連線一樣不會通

GCP 有兩條看不到的預設規則：**進來全部拒絕、出去全部允許**，優先權最低，你寫的規則預設是 1000，數字越小越優先，同樣數字時拒絕贏過允許，不過專案自帶的 `default` 網路另外開好了對全世界的 SSH 和 RDP，正式環境不要用它，自己建

**規則寫「誰」，不要寫「哪個 IP」**

機器會增減、IP 會變，用身分描述才不會過期，GCP 用服務帳號或網路標籤，AWS 直接寫另一個 Security Group 的 ID：

```bash
# 只有應用能連資料庫，其他機器就算在同一個子網也不行
gcloud compute firewall-rules create allow-app-to-db \
  --network=lab-vpc --direction=INGRESS --allow=tcp:5432 \
  --source-tags=app --target-tags=db
```

標籤寫起來簡單，但有權編輯機器的人就能替自己加上 `app` 標籤，正式環境改用 `--source-service-accounts` 和 `--target-service-accounts`，誰能用哪個服務帳號由 IAM 管，同一條規則不能混用標籤和服務帳號

**三條最常漏的規則**

- **健康檢查**：負載平衡器從 Google 的網段來檢查後端，多數類型是 `35.191.0.0/16`，沒放行的話，服務明明正常，負載平衡器卻一直顯示不健康，各類型的網段見[官方清單](https://docs.cloud.google.com/load-balancing/docs/health-check-concepts)
- **SSH 走 IAP**：不要對外開 22，只放行 `35.235.240.0/20`，用 `gcloud compute ssh --tunnel-through-iap` 登入，先通過 Google 帳號和 IAM 檢查，機器不需要外部 IP，AWS 對應的是 Session Manager
- **閒置連線**：GCP 的連線追蹤要求每 10 分鐘至少有一個封包，閒置太久的連線會悄悄失效，下次使用才逾時，Npgsql 的連線池預設 300 秒就收掉閒置連線，通常碰不到，但設了 `Minimum Pool Size` 或用 `LISTEN` 長時間等通知時，要在連線字串加 `Keepalive=60`

## How：兩個 VPC 怎麼互連

不同環境、不同團隊各有 VPC，要用內部 IP 互通時最簡單的是對等連線，兩邊都要設定才會生效：

```bash
gcloud compute networks peerings create prod-to-shared \
  --network=prod-vpc --peer-project=shared-project --peer-network=shared-vpc
# 另一邊也要從 shared-vpc 建一條指回來
```

建好不代表就會通，四個常見的坑：

- **網段不能重疊**：重疊就建不起來，連之後新增子網造成重疊也會被擋，這就是前面那張表的用處
- **不會轉送**：A 接 B、B 接 C，A 還是到不了 C，要通就 A 和 C 也直接接一條，AWS 也是一樣的規則
- **防火牆各管各的**：對等只交換路由，兩邊要各自放行，而且不能引用對方的標籤或服務帳號，只能寫對方的網段
- **內部 DNS 名稱不通**：GCP 的機器名稱在對面解析不到，要用 Cloud DNS 的 Peering Zone 或私有 Zone，觀念見 [DNS 完整技術手冊](/posts/dns-handbook/)

**不會轉送最常踩到的是代管資料庫**，Cloud SQL 用私有 IP 時，資料庫其實在 Google 的網路裡，和你的 VPC 用對等連線接起來，所以另一個和你對等的 VPC 連不到它（[官方說明](https://docs.cloud.google.com/vpc/docs/private-services-access)），要從多個 VPC 連就改用 [Private Service Connect 的連法](https://docs.cloud.google.com/sql/docs/postgres/private-ip)

VPC 有三個以上要互連時，對等連線的數量會快速增加，10 個 VPC 全部互連要 45 條，改用中心輻射的做法：GCP 用 Network Connectivity Center 或 Shared VPC，AWS 用 Transit Gateway，如果只是要開放單一服務給對方，用 Private Service Connect（AWS 是 PrivateLink），不用讓整個網路互通，兩邊也不用協調網段

## Where：連不到時的排查順序

先看錯誤是哪一種，方向完全不同：

| 現象 | 代表 | 先查 |
| --- | --- | --- |
| Connection refused | 封包到了，但沒有程式在聽 | 服務有沒有啟動、是不是只綁 `127.0.0.1` |
| Connection timed out | 封包被丟掉，或沒有路 | 防火牆、路由、外部 IP 或 NAT |
| 有時通有時不通 | 額度或閒置問題 | NAT 的 Port、連線池閒置時間 |
| 名稱解析失敗 | 還沒到網路層 | 私有 Zone 有沒有掛到這個 VPC |

逾時的話照封包的方向走一遍：來源的對外規則、路由、對方的對內規則、回程的路由，GCP 的 Connectivity Tests 會用設定推算每一步，直接指出被哪條規則擋下，支援的路徑還會實際送探測封包，AWS 對應的是 Reachability Analyzer：

```bash
gcloud services enable networkmanagement.googleapis.com
gcloud network-management connectivity-tests create app-to-db \
  --source-instance=projects/PROJECT_ID/zones/asia-east1-b/instances/app-1 \
  --destination-instance=projects/PROJECT_ID/zones/asia-east1-b/instances/db-1 \
  --destination-port=5432 --protocol=TCP
gcloud network-management connectivity-tests describe app-to-db
```

它回答的是雲端網路這段通不通，顯示可到達也不保證連得上，機器裡面的 ufw 和服務有沒有啟動要另外查，那一段用[Linux 系統與 CLI 自動化](/posts/linux-cli-automation/)的分層排錯

## Lab：從零建一個沒有外部 IP 的網路

目標：建 VPC 和子網、兩台沒有外部 IP 的機器，親眼看到 NAT 開通前後的差別，再驗證防火牆只放行指定的機器，請用獨立的測試專案，機器和 NAT 開著就會計費，做完要清理

**Step 1：VPC 與子網**

```bash
gcloud config set project PROJECT_ID
gcloud config set compute/region asia-east1
gcloud config set compute/zone asia-east1-b
gcloud services enable compute.googleapis.com iap.googleapis.com

# custom 模式：只有自己建的子網，不會在每個區域自動長出一堆
gcloud compute networks create lab-vpc --subnet-mode=custom
gcloud compute networks subnets create lab-app \
  --network=lab-vpc --region=asia-east1 --range=10.10.0.0/20 \
  --enable-private-ip-google-access
```

**Step 2：只開 IAP 的 SSH，再建機器**

```bash
gcloud compute firewall-rules create allow-iap-ssh \
  --network=lab-vpc --direction=INGRESS --allow=tcp:22 --source-ranges=35.235.240.0/20

for vm in app-1:app db-1:db other-1:other; do
  gcloud compute instances create "${vm%%:*}" --subnet=lab-app --no-address \
    --tags="${vm##*:}" --machine-type=e2-micro \
    --image-family=debian-12 --image-project=debian-cloud
done

run() { gcloud compute ssh "$1" --tunnel-through-iap --command "$2"; }
```

登入的帳號需要 `roles/iap.tunnelResourceAccessor` 這個角色

**Step 3：NAT 開通前後**

```bash
run app-1 'curl -sS -m 5 https://checkip.amazonaws.com'      # 逾時：沒有外部 IP，也沒有 NAT

gcloud compute routers create lab-router --network=lab-vpc --region=asia-east1
gcloud compute routers nats create lab-nat --router=lab-router --region=asia-east1 \
  --auto-allocate-nat-external-ips --nat-all-subnet-ip-ranges --enable-logging

run app-1 'curl -sS -m 5 https://checkip.amazonaws.com'      # 回一個 IP，就是 NAT 的外部 IP
```

設定生效需要一點時間，剛建好還逾時就等一兩分鐘再試

**Step 4：防火牆只放行應用**

用 Python 內建的 HTTP 伺服器代替資料庫，聽在 5432：

```bash
run db-1 'nohup python3 -m http.server 5432 </dev/null >/dev/null 2>&1 &'

run app-1 'curl -sS -m 5 -o /dev/null -w "%{http_code}\n" http://db-1:5432'    # 逾時：同子網也預設拒絕

gcloud compute firewall-rules create allow-app-to-db \
  --network=lab-vpc --direction=INGRESS --allow=tcp:5432 \
  --source-tags=app --target-tags=db

run app-1   'curl -sS -m 5 -o /dev/null -w "%{http_code}\n" http://db-1:5432'  # 200
run other-1 'curl -sS -m 5 -o /dev/null -w "%{http_code}\n" http://db-1:5432'  # 仍然逾時
```

把 `db-1` 上的 Python 停掉再從 `app-1` 連一次，錯誤會從逾時變成 Connection refused，這就是上一節那張表的差別

**清理**

```bash
gcloud compute instances delete app-1 db-1 other-1 --quiet
gcloud compute routers nats delete lab-nat --router=lab-router --region=asia-east1 --quiet
gcloud compute routers delete lab-router --region=asia-east1 --quiet
gcloud compute firewall-rules delete allow-iap-ssh allow-app-to-db --quiet
gcloud compute networks subnets delete lab-app --region=asia-east1 --quiet
gcloud compute networks delete lab-vpc --quiet
```

手動建過一次了解每個零件之後，正式環境用 Terraform 管理，變更才看得到差異、也能重建，見[基礎設施即程式碼](/posts/terraform-ansible-iac/)

## 自我檢查

**知識**

- `10.10.0.0/20` 和 `10.10.8.0/21` 為什麼重疊？staging 要改成什麼才不會撞到？
- GCP 和 AWS 的子網範圍差在哪？做高可用時各要開幾個子網？
- VPC A 和 B 對等、B 和 C 對等，A 為什麼連不到 C？

**技能**

- 把公司現有的辦公室、VPN、各環境網段填進 `check_cidr.py`，找出重疊並提出調整順序
- 完成 Lab，再把 `allow-app-to-db` 改用服務帳號，確認替 `other-1` 加上 `app` 標籤也連不到

**情境**

- 服務上線後呼叫金流 API 偶爾逾時，流量越大越常發生，本機和測試環境都正常，列出你的假設、要看的指標和修法
- 交接時發現正式資料庫有外部 IP，防火牆對 `0.0.0.0/0` 開放 5432，寫出不中斷服務的收斂步驟

## 重點整理

- **網段**：所有會互連的環境共用一張 CIDR 表，建之前先檢查重疊，GKE 的 Pod 和 Service 網段一起算
- **對外**：只有負載平衡器有外部 IP，私有機器連外走 NAT，連雲端自家服務走 Private Google Access 或 VPC Endpoint
- **防火牆**：預設拒絕進來，用服務帳號或 Security Group 描述來源，別忘了健康檢查，SSH 走 IAP
- **互連**：對等連線不轉送、不共用防火牆，也不能重疊，多個 VPC 改用中心輻射或只開放單一服務
- **排錯**：refused 查服務，timed out 查防火牆與路由，時好時壞查 NAT 的 Port 和閒置連線

參考：[GCP VPC](https://docs.cloud.google.com/vpc/docs/vpc)、[GCP 防火牆規則](https://docs.cloud.google.com/firewall/docs/firewalls)、[Cloud NAT 的 Port 與位址](https://docs.cloud.google.com/nat/docs/ports-and-addresses)、[VPC Network Peering](https://docs.cloud.google.com/vpc/docs/vpc-peering)、[AWS Security Group 與 Network ACL 比較](https://docs.aws.amazon.com/vpc/latest/userguide/infrastructure-security.html)

網路鋪好了，[下一篇](/posts/docker-containerization/)進入容器化，從 Docker 的 Namespace 與 Cgroups 開始
