---
title: DNS 完整技術手冊：從查詢流程、報文到 CoreDNS 實戰
description: "「是不是 DNS 的問題？」幾乎每次事故都會被問一次，這篇從遞迴與迭代查詢、記錄類型講到報文結構、EDNS0、DNSSEC、K8s 的 ndots 陷阱，最後用 CoreDNS 架一套有快取、DoT 轉發和監控的內部 DNS"
pubDate: 2026-11-06
tags: [dns, network, kubernetes, devops]
series: architect-handbook
draft: true
seriesOrder: 2
---

維運圈有句玩笑話：「It's always DNS」，Henry 自己踩過的就有：新機器上線但舊 IP 被快取了一整天、K8s 裡的服務查詢延遲莫名偏高、公司 VPN 內外網解析到不同地方，DNS 平常隱形，一出事就是全面性的，這篇從基礎一路走到 CoreDNS 實戰

## What：DNS 是網路的電話簿

網路上每台主機都靠 IP 位址（IPv4 的 `192.168.1.1`、IPv6 的 `2001:db8::`）溝通，但人記不住數字，DNS（Domain Name System）負責把 `www.example.com` 翻譯成 `203.0.113.10`

DNS 不是一台巨大的伺服器，而是分散式的樹狀階層：

- **根伺服器（Root）**：最上層，負責告訴你某個 TLD 該去問誰，全球共 13 組根伺服器名稱（a 到 m），每組背後透過 Anycast 有大量實體節點
- **TLD 伺服器**：管理 `.com`、`.org`、`.tw` 這類後綴
- **權威伺服器（Authoritative）**：由網域擁有者維護，存放該網域最準確的記錄

## How：一次查詢走過的七步

在瀏覽器輸入網址後：

1. **瀏覽器快取**：先看瀏覽器自己記不記得
2. **作業系統快取**：再問 OS 內建的 DNS 快取
3. **遞迴解析器**：交給 ISP 或公用 DNS（`8.8.8.8`、`1.1.1.1`），從這裡開始是**遞迴查詢**：客戶端只問一次，等最終答案
4. **問根伺服器**：遞迴解析器開始**迭代查詢**，根伺服器回答「`.com` 去問這幾台」
5. **問 TLD 伺服器**：拿到 `example.com` 的權威伺服器位址
6. **問權威伺服器**：拿到最終的 IP
7. **回傳並快取**：遞迴解析器把答案交給你的電腦，並依 TTL 快取

<figure class="diagram" tabindex="0">
  <img src="/diagrams/dns-handbook/resolution-flow.svg" alt="DNS 查詢流程：客戶端對遞迴解析器發出一次遞迴查詢，解析器再依序向根伺服器、TLD 伺服器、權威伺服器做迭代查詢，最後把 IP 回傳並依 TTL 快取" width="600" height="352" loading="lazy" decoding="async">
  <figcaption>客戶端只做一次遞迴查詢，遞迴解析器負責後面的迭代查詢</figcaption>
</figure>

TTL 是雙面刃：設長了快取命中率高，但換 IP 時舊記錄會留很久，做法是搬機器前一兩天先把 TTL 調到 300 秒，切換完再調回來

## What：常見記錄類型

| 記錄 | 名稱 | 功能 | 範例 |
| --- | --- | --- | --- |
| A | Address | 網域對應 IPv4 | `example.com -> 203.0.113.10` |
| AAAA | IPv6 Address | 網域對應 IPv6 | `example.com -> 2001:db8::10` |
| CNAME | Canonical Name | 別名指向另一個網域 | `www.example.com -> example.com` |
| MX | Mail Exchange | 處理郵件的伺服器 | `example.com -> mail.example.com`（優先級 10） |
| TXT | Text | 驗證與防垃圾信（SPF、DKIM、DMARC） | `v=spf1 include:_spf.google.com ~all` |
| NS | Name Server | 這個網域由哪些權威伺服器負責 | `example.com -> ns1.cloudflare.com` |

> 同一個名稱設了 CNAME 就不能再有其他記錄，所以網域頂點（`example.com` 本身，一定有 SOA 和 NS）不能用 CNAME，要用 A / AAAA，或 DNS 服務商提供的 ALIAS、CNAME Flattening，另外 MX 和 NS 的目標也不能是 CNAME

## Why：協定層的細節為什麼重要

**報文結構**

一個 DNS 查詢或回應由五段組成：

- **Header（固定 12 Bytes）**：16 bits 的 Transaction ID 用來配對請求與回應，16 bits 的 Flags 包含 QR、AA、TC、RD、RA、RCODE
- **Question**：QNAME（以長度前綴的 Label 格式表示網域）、QTYPE、QCLASS
- **Answer / Authority / Additional**：資源記錄（RR），欄位是 `NAME`、`TYPE`、`CLASS`、`TTL`、`RDLENGTH`、`RDATA`

**UDP、TCP 與 EDNS0**

- **512 Bytes 限制**：傳統 DNS over UDP 的訊息上限是 512 Bytes，超過時伺服器把 Header 的 TC（Truncated）設為 1，客戶端只好改走 TCP 53 重問一次，多付一次三向交握的延遲
- **EDNS0（RFC 6891）**：在 Additional 區段加一筆 `OPT` 偽記錄，宣告自己能收更大的 UDP 封包，大幅減少退回 TCP 的次數，建議值是 1232 Bytes（DNS Flag Day 2020），早年常見的 4096 容易被 IP 分片而掉包

**ECS 的效能與隱私衝突**

ECS（EDNS Client Subnet，RFC 7871）讓遞迴解析器把使用者的子網（例如 /24）夾帶給權威伺服器，CDN 才能把人導到最近的機房，代價是洩漏部分隱私，而且遞迴解析器的快取會依子網切碎，命中率跟著下降

## Where：安全、雲原生與高可用

**安全與加密**

- **DNSSEC**：用數位簽章（RRSIG、DNSKEY、DS）建立信任鏈，防止快取汙染與偽造回應
- **DoT / DoH**：分別透過 TLS（Port 853）和 HTTPS（Port 443）加密查詢，防止 ISP 監聽和中間人攻擊

**Kubernetes 與 CoreDNS**

- **Plugin Chain**：CoreDNS 是外掛串成的鏈，例如 `prometheus`、`cache`、`kubernetes`、`forward`，每個請求依序流過
- **ndots:5 陷阱**：K8s Pod 的 `resolv.conf` 預設 `ndots:5` 加上好幾個搜尋域，查一個外部網域可能先把每個搜尋域都試一遍才查到，無效查詢量暴增
- **conntrack 枯竭**：大量短命的 UDP 查詢會塞滿 Linux 的 `nf_conntrack` 表，常見解法是部署 NodeLocal DNSCache，在每個節點就近快取

對 .NET 服務來說，優先在 Pod 的 `dnsConfig` 調低 `ndots`，就能省掉一輪搜尋域的查詢，把網域寫成以 `.` 結尾的 FQDN（例如 `api.example.com.`）也有同樣效果，但結尾的點會一起送進 `Host` 標頭，有些服務會直接回 400（GitHub API 就是），用之前要先測，K8s 的部分在 [Kubernetes 叢集管理](/posts/kubernetes-cluster/) 那篇會再提

**Anycast 與 Split-Brain**

- **BGP Anycast**：多個機房宣告同一個 IP，使用者自動走到最近的節點，但機房網路抖動會造成路由頻繁切換（Flapping），查詢跟著逾時，要靠健康檢查主動撤回路由（Withdraw），並設定連續失敗才撤、穩定一段時間才重新宣告，不要指望上游的路由懲罰（Dampening），它可能把你的前綴一起壓掉，拉長中斷
- **Split-Brain DNS**：內網和外網用不同的權威解析，內網回私有 IP，外網回負載平衡器的公網 IP

## How：內外網解析不一致怎麼查

Split-Brain 用起來方便，出事時最容易混淆，排查順序：

```bash
resolvectl status                    # 這台機器實際在問哪台 DNS
dig app.example.com +short           # 用預設解析器查
dig @10.0.0.2 app.example.com +short # 指定內網 DNS 查
dig @1.1.1.1 app.example.com +short  # 指定公網 DNS 查
dig +trace app.example.com           # 從根一路追蹤，確認權威伺服器回什麼
```

三個結果一對照，就知道是內網 Zone 沒更新、公網記錄錯了，還是這台機器根本問錯 DNS

## Lab：雙節點 CoreDNS

目標：用 Docker Compose 跑兩個 CoreDNS 節點，提供一個內部 Zone、對外查詢用 DoT 加密轉發到 Cloudflare，並開放 Prometheus 指標，兩個節點在同一台主機，只用來觀察設定和行為，真正的高可用要放在兩台主機、各自聽 53，再把兩個 IP 都設給客戶端

**Step 1：自訂 Zone 檔案**

```txt
; zones/db.internal.lab
$ORIGIN internal.lab.
$TTL 3600
@   IN  SOA ns1.internal.lab. admin.internal.lab. (
            2026101601 ; Serial
            7200       ; Refresh
            3600       ; Retry
            1209600    ; Expire
            3600       ; Minimum TTL
)

@   IN  NS   ns1.internal.lab.
ns1 IN  A    192.168.50.10
app IN  A    10.0.10.100
db  IN  A    10.0.20.200
api IN  CNAME app.internal.lab.
```

改 Zone 時一定要把 Serial 往上加，CoreDNS 的 `file` 外掛預設每分鐘檢查一次，Serial 變了才會重新載入，沒加就不會生效，傳統主從架構的次要伺服器也是靠它判斷要不要同步

**Step 2：Corefile**

```txt
.:53 {
    prometheus 0.0.0.0:9153
    log . {
        class denial error
    }
    errors

    cache {
        success 9984 3600
        denial 9984 300
    }

    file /etc/coredns/zones/db.internal.lab internal.lab

    forward . tls://1.1.1.1 tls://1.0.0.1 {
        tls_servername cloudflare-dns.com
        health_check 5s
        policy random
        max_fails 3
        expire 10s
    }

    reload 30s
}
```

- **`cache`**：兩個數字依序是容量（筆數）和 TTL 上限（秒），成功回應最多快取 3600 秒，否定回應（查無此網域）300 秒，記錄本身的 TTL 更短時以它為準
- **`file`**：`internal.lab` 這個 Zone 由本機的檔案回答
- **`forward`**：其他網域一律以 DoT 轉發給 Cloudflare，每 5 秒健康檢查
- **`reload`**：每 30 秒檢查 Corefile 有沒有變，不用重啟，Zone 檔不歸它管，看的是 Serial

**Step 3：雙節點 Compose**

```yaml
services:
  coredns-primary:
    image: coredns/coredns:latest
    container_name: coredns-primary
    restart: always
    command: -conf /etc/coredns/Corefile
    ports:
      - "127.0.0.1:53:53/udp"
      - "127.0.0.1:53:53/tcp"
      - "127.0.0.1:9153:9153/tcp"
    volumes:
      - ./Corefile:/etc/coredns/Corefile
      - ./zones:/etc/coredns/zones

  coredns-secondary:
    image: coredns/coredns:latest
    container_name: coredns-secondary
    restart: always
    command: -conf /etc/coredns/Corefile
    ports:
      - "127.0.0.1:5354:53/udp"
      - "127.0.0.1:5354:53/tcp"
    volumes:
      - ./Corefile:/etc/coredns/Corefile
      - ./zones:/etc/coredns/zones
```

> Port 刻意只綁 `127.0.0.1`，寫成 `53:53` 會綁所有網卡，在 Ubuntu 上會和佔用 `127.0.0.53:53` 的 systemd-resolved 衝突而啟動失敗，更嚴重的是這份 Corefile 對任何來源都轉發，53 一旦對公網開放就成了開放式解析器，會被拿去做 DNS 放大攻擊，而且 ufw 擋不住 Docker 發布的 Port，要給內網用就改綁內網 IP（例如 `192.168.50.10:53:53/udp`），不要綁公網介面

> 實驗用 `latest` 沒關係，正式環境請釘住版本號，Docker 的細節在 [Docker 容器化實戰](/posts/docker-containerization/) 那篇

**Step 4：驗證**

```bash
dig @127.0.0.1 api.internal.lab +short            # 內部 CNAME + A
dig @127.0.0.1 -p 5354 api.internal.lab +short    # 次要節點也要答得出來
dig @127.0.0.1 google.com                         # 走 DoT 轉發
curl -s http://127.0.0.1:9153/metrics | grep coredns_dns_requests_total
sudo tcpdump -nnvvv -i any port 53                # 看封包
```

## 自我檢查

**知識**

- 一個 DNS 回應有 1400 Bytes，而且沒有啟用 EDNS0，作業系統和解析器會發生什麼事？從 TC Flag、TCP 三向交握一路描述延遲成本
- 在 5000 個 Pod 以上的叢集，為什麼預設的 `ndots:5` 會讓 CoreDNS CPU 飆高？從 `getaddrinfo()` 怎麼套用搜尋域來解釋

**技能**

- 用 `tcpdump` 抓一個帶 CNAME 鏈的查詢，指出客戶端和遞迴解析器之間互動了幾次
- 用 `dnsperf` 對 CoreDNS 打 50,000 QPS，觀察 `dmesg` 有沒有 `nf_conntrack: table full`，再透過核心參數和快取策略把錯誤率壓到 0

**情境**

- 某天早上公司核心網域在部分地區解析中斷，權威伺服器正常、IP 沒變，請列出 15 分鐘內的排查 SOP，要涵蓋 BGP Anycast 路由、TLD 授權狀態、DNSSEC 簽章是否過期、快取是否被汙染

網域解析清楚了，[下一篇](/posts/network-protocols-http/)往下看封包怎麼走：OSI 模型、TLS 握手和 HTTP 的演進
