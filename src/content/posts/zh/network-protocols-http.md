---
title: 網路基石與通訊協定：OSI、TLS 握手到 HTTP/3
description: "一個 HTTPS 請求怎麼穿越網路？這篇從 OSI 與 TCP/IP 分層、TCP 連線生命週期、NAT 與 Port 轉發講起，拆解 TLS 1.3 握手和憑證信任鏈，再比較 HTTP/1.1、HTTP/2、HTTP/3 怎麼一步步解決隊頭阻塞，也回答 SSE 和 WebSocket 怎麼選、Nginx 後面的 SignalR 為什麼連不上或 60 秒就斷"
pubDate: 2026-11-06
tags: [network, http, tls, nginx]
series: architect-handbook
draft: true
seriesOrder: 3
---

Henry 早年寫 .NET 時，每個請求都 `new HttpClient()`，壓測一開就噴 `SocketException`，那時才知道 TIME_WAIT 是什麼，網路協定看起來離應用程式很遠，但連線怎麼建、怎麼關、怎麼加密，每一層都會回頭影響你的服務

這篇以「一個 HTTPS 請求怎麼穿越網路」為主線，DNS 的部分請看上一篇 [DNS 完整技術手冊](/posts/dns-handbook/)，`curl`、`ss` 的基礎在 [Linux 系統與 CLI 自動化](/posts/linux-cli-automation/)

## What：OSI 7 層與 TCP/IP 4 層

網路要處理電訊號、路由、可靠傳輸、加密、資料格式，性質完全不同的問題，分層讓每一層只管一件事，所以換掉 Wi-Fi 不影響 HTTP，升級 HTTP/2 也不用換路由器，OSI 是大家溝通用的語言，TCP/IP 是實際的實作

| OSI 層 | TCP/IP 層 | 資料單位 | 代表協定 | 代表設備 | 排錯工具 |
| --- | --- | --- | --- | --- | --- |
| L7 應用層 | 應用層 | Data | HTTP、DNS、SSH、SMTP | L7 LB、WAF、API Gateway | `curl`、`dig` |
| L6 表現層 | 應用層 | Data | 加密、編碼、壓縮 | — | `openssl s_client` |
| L5 會議層 | 應用層 | Data | Session、RPC | — | — |
| L4 傳輸層 | 傳輸層 | Segment / Datagram | TCP、UDP、QUIC（在 UDP 上） | L4 LB、防火牆 | `ss`、`nc`、`tcpdump` |
| L3 網路層 | 網際網路層 | Packet | IP、ICMP、IPsec | 路由器 | `ping`、`mtr`、`ip route` |
| L2 資料鏈結層 | 網路存取層 | Frame | Ethernet、ARP、VLAN | 交換器、網卡 | `ip link`、`ip neigh` |
| L1 實體層 | 網路存取層 | Bit | 電訊號、光纖、無線電 | 網路線 | `ethtool` |

TLS 屬於哪一層一直有爭議，常被放在 L5 到 L6 之間，在 TCP/IP 模型裡則算應用層，重點不是背層數，而是知道它**在 TCP 之上、HTTP 之下**

**封裝：資料怎麼被一層層包起來**

1. **L7**：HTTP 請求 `GET /api/orders`
2. **L4**：加上 TCP Header（來源 Port 52344 到目的 Port 443），變成 Segment
3. **L3**：加上 IP Header（10.0.0.5 到 203.0.113.10），變成 Packet
4. **L2**：加上 Ethernet Header（MAC 位址）和 FCS，變成 Frame
5. **L1**：轉成電或光訊號送出

接收端反過來逐層拆封，設備「看得多深」取決於它在哪一層：交換器只看 MAC，路由器看 IP，Nginx 這種 L7 代理會整包拆開讀 HTTP，這直接決定負載平衡器能做什麼：

| 比較 | L4 負載平衡 | L7 負載平衡 |
| --- | --- | --- |
| 判斷依據 | IP + Port | Host、Path、Header、Cookie |
| TLS | 通常直接轉送（Passthrough） | 可以終結 TLS 再轉給後端 |
| 效能 | 極高，幾乎不解析內容 | 要解析 HTTP，成本較高 |
| 能力 | 單純分流 | 路徑路由、金絲雀發布、改寫標頭、WAF |
| 代表 | LVS、AWS NLB、HAProxy TCP mode | Nginx、Envoy、Traefik、AWS ALB |

## What：TCP 連線的一生

| 比較 | TCP | UDP |
| --- | --- | --- |
| 連線 | 要交握 | 無連線 |
| 可靠性 | 保證送達、順序、自動重傳 | 掉了就掉了 |
| 流量控制 | 滑動視窗 + 壅塞控制 | 無 |
| Header | 20–60 Bytes | 8 Bytes |
| 典型應用 | HTTP/1.1、HTTP/2、SSH、資料庫 | DNS、影音串流、遊戲、QUIC |

建立連線是三次交握，花一個 RTT：Client 送 SYN、Server 回 SYN-ACK、Client 再回 ACK，關閉連線是四次揮手：FIN、ACK、FIN、ACK，主動關閉的一方最後進入 TIME_WAIT，Linux 固定 60 秒

**TIME_WAIT：高併發的隱形殺手**

- **為什麼存在**：確保最後一個 ACK 送達，也讓網路上殘留的舊封包自然過期
- **怎麼出事**：高併發短連線（每個請求都新開連線打後端）會累積大量 TIME_WAIT，耗盡本機可用 Port，出現 `Cannot assign requested address`
- **正解是重用連線**：HTTP Keep-Alive、資料庫連線池、Nginx `upstream keepalive`，而不是亂調核心參數

在 .NET 裡，重用連線就是不要每次 `new HttpClient()`，交給 `IHttpClientFactory` 或共用一個長壽的 `HttpClient`：

```cs
builder.Services.AddHttpClient("orders", c => c.BaseAddress = new Uri("https://api.example.com"))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        // 連線會被重用，又能定期汰換以跟上 DNS 變化
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });
```

```bash
ss -tan state time-wait | wc -l    # 目前 TIME_WAIT 數量
ss -s                              # 各狀態總覽
```

> 網路上的舊文章常叫你開 `net.ipv4.tcp_tw_recycle`，請不要照做，它在 NAT 環境下會讓連線隨機失敗，Linux 4.12 已經移除，`net.ipv4.tcp_tw_reuse` 只影響對外發起的連線，相對安全

**Port 與五元組**

- **範圍**：0–65535，0–1023 是 Well-known Port，綁定要 root 或 `CAP_NET_BIND_SERVICE`（systemd 用 `AmbientCapabilities=` 給，不必為了 Port 用 root 跑服務），例如 22 SSH、53 DNS、80 HTTP、443 HTTPS
- **常見服務**：3306 MySQL、5432 PostgreSQL、6379 Redis、9092 Kafka
- **Ephemeral Port**：客戶端發起連線用的隨機 Port，`cat /proc/sys/net/ipv4/ip_local_port_range` 查，Linux 預設 32768–60999
- **五元組**：協定、來源 IP、來源 Port、目的 IP、目的 Port，唯一識別一條 TCP 連線

## How：Port 轉發的本質是 NAT

- **SNAT**：內網主機出網時，把來源 IP 改成閘道的公網 IP，`MASQUERADE` 是自動抓介面 IP 的 SNAT
- **DNAT**：外部連進來時，把目的 IP:Port 改寫成內部主機，也就是俗稱的 Port 轉發

外部用戶連 `198.51.100.1:8080`，Gateway 把目的位址改成內網的 `10.0.0.20:80`，核心的 conntrack 會記住這條被改寫的連線，回程封包才能被反向改寫送回用戶

```bash
# 1. 開啟 IP 轉發（持久化寫進 /etc/sysctl.d/99-forward.conf）
sudo sysctl -w net.ipv4.ip_forward=1

# 2. DNAT：eth0 的 8080 轉給內網 10.0.0.20:80
sudo iptables -t nat -A PREROUTING -i eth0 -p tcp --dport 8080 \
  -j DNAT --to-destination 10.0.0.20:80

# 3. 允許轉發，MASQUERADE 讓回程經過本機
sudo iptables -A FORWARD -p tcp -d 10.0.0.20 --dport 80 -j ACCEPT
sudo iptables -A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
sudo iptables -t nat -A POSTROUTING -p tcp -d 10.0.0.20 --dport 80 -j MASQUERADE

# 檢查
sudo iptables -t nat -L -n -v
sudo conntrack -L | head        # 要裝 conntrack 套件
```

> `MASQUERADE` 會把來源 IP 換成閘道的 IP，後端的日誌、限流和 IP 白名單看到的全是同一個位址，後端的預設閘道如果本來就是這台，回程自然會經過，最後那條就不要加，才留得住真實來源 IP

**Docker Port Mapping 的真相**

`docker run -p 8080:80 nginx` 做的事，就是在 `nat` 表的 `DOCKER` chain 加一條 DNAT，把主機 8080 轉給容器的 80，K8s 的 NodePort（kube-proxy 的 iptables / IPVS 模式）也是同一個原理

> Docker 和 ufw 的經典陷阱：DNAT 發生在 PREROUTING，封包之後走 FORWARD 而不是 INPUT，ufw 的規則主要在 INPUT，所以**就算下了 `ufw deny 8080`，容器的 Port 照樣對全世界開放**，解法是只綁本機 `-p 127.0.0.1:8080:80`，前面再放 Nginx，或把規則寫進 Docker 留給使用者的 `DOCKER-USER` chain

**SSH Tunnel：隨身的 Port 轉發**

| 模式 | 指令 | 用途 |
| --- | --- | --- |
| Local | `ssh -N -L 15432:db.internal:5432 user@bastion` | 本機 15432 經跳板機連到內網 DB |
| Remote | `ssh -N -R 9000:localhost:3000 user@public-host` | 把本機開發中的服務暴露到遠端 9000（預設只綁遠端 127.0.0.1） |
| Dynamic | `ssh -N -D 1080 user@bastion` | 建立 SOCKS5 代理，讓瀏覽器經跳板機存取內網 |

## What：HTTP 基礎

```txt
GET /api/orders?page=2 HTTP/1.1
Host: api.example.com
Accept: application/json
Authorization: Bearer eyJhbGciOi...
Connection: keep-alive

HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store
Content-Length: 512

{"items":[...],"page":2}
```

- **Request Line**：Method、Path、協定版本
- **Headers**：`Host` 讓同一個 IP 服務多個網站，是 HTTP/1.1 唯一必填的標頭
- **空行**：之後才是 Body

| Method | 用途 | 安全 | 冪等 |
| --- | --- | --- | --- |
| GET | 讀取 | ✅ | ✅ |
| POST | 建立或觸發動作 | ❌ | ❌ |
| PUT | 整筆取代 | ❌ | ✅ |
| PATCH | 部分更新 | ❌ | ❌（看實作） |
| DELETE | 刪除 | ❌ | ✅ |

只有冪等的請求能安全地自動重試，這也是為什麼 Nginx 的 `proxy_next_upstream` 預設不會把失敗的 POST 轉給下一台，避免重複下單，用 Polly 設重試策略時也是同一個道理

**維運視角的狀態碼**

| 狀態碼 | 意義 | 常見原因 |
| --- | --- | --- |
| 301 / 308 | 永久重導 | HTTP 轉 HTTPS、網域搬遷，308 保留原 Method |
| 304 | Not Modified | 快取命中，正常 |
| 400 | Bad Request | 參數格式錯、Header 或 Cookie 過大 |
| 401 / 403 | 未驗證 / 無權限 | Token 過期，檔案權限錯或被 WAF 擋 |
| 404 | Not Found | 路由錯、反向代理路徑改寫錯 |
| 413 | Content Too Large（舊稱 Payload Too Large） | Nginx `client_max_body_size` 太小 |
| 429 | Too Many Requests | 觸發限流 |
| 499 | Client Closed Request（Nginx 自訂） | 客戶端等不及先斷線，通常代表後端太慢 |
| 502 | Bad Gateway | 後端沒啟動、Port 錯、回應格式錯 |
| 503 | Service Unavailable | 過載、維護中、沒有可用 upstream |
| 504 | Gateway Timeout | 後端超過 `proxy_read_timeout` |

304 背後的 `Cache-Control` 與 `ETag` 怎麼搭配，見[前端快取與 CDN](/posts/frontend-caching-cdn/)，用 curl 打得通、瀏覽器卻說被 CORS 擋下，見[跨來源請求與 CORS](/posts/fetch-cors/)

HTTP 是無狀態的，每個請求彼此獨立，狀態靠 Cookie、Session 或 JWT 帶著走（JWT 在[登入與授權](/posts/security-oauth-vault/)細講），無狀態對水平擴展非常友善，服務不存狀態就能任意增減機器

## How：TLS 握手與憑證信任鏈

| 威脅 | TLS 提供的保護 | 對應技術 |
| --- | --- | --- |
| 竊聽 | 機密性 | 對稱加密（AES-GCM、ChaCha20-Poly1305） |
| 竄改 | 完整性 | AEAD 認證標籤 |
| 冒充 | 身分驗證 | X.509 憑證 + 數位簽章 |

非對稱加密（ECDHE 金鑰交換、RSA / ECDSA 簽章）只在握手時用，目的是安全地協商出一把對稱金鑰，之後真正傳資料都用快很多的對稱加密

<figure class="diagram" tabindex="0">
  <img src="/diagrams/network-protocols-http/tls13-handshake.svg" alt="TLS 1.3 握手時序：TCP 三次交握一個 RTT 之後，ClientHello 帶著 key_share、SNI、ALPN，ServerHello 回 key_share 並加密送出憑證與 Finished，客戶端回 Finished 同時送出第一個加密的 HTTP 請求" width="600" height="460" loading="lazy" decoding="async">
  <figcaption>TCP 一個 RTT，TLS 1.3 再一個 RTT，第二趟就能帶上 HTTP 請求</figcaption>
</figure>

1. **ClientHello**：客戶端直接「猜」伺服器會接受的金鑰交換演算法，附上自己的 `key_share`，這是 TLS 1.3 省下一個 RTT 的關鍵，同時帶 SNI（要連哪個網域）和 ALPN（想用 h2 還是 http/1.1）
2. **ServerHello**：伺服器回自己的 `key_share`，雙方已經能算出金鑰，之後的握手訊息全部加密，連憑證都加密，TLS 1.2 做不到
3. **Certificate + CertificateVerify**：出示憑證，並用私鑰對握手內容簽章，證明自己真的有這把私鑰
4. **Finished**：確認握手沒被竄改，客戶端緊接著送出第一個 HTTP 請求

| 比較 | TLS 1.2 | TLS 1.3 |
| --- | --- | --- |
| 完整握手 | 2-RTT | 1-RTT |
| 連線恢復 | Session ID / Ticket（1-RTT） | PSK 1-RTT，可選 0-RTT |
| 金鑰交換 | RSA 或 (EC)DHE | 完整握手只允許 (EC)DHE，具前向保密 |
| Cipher Suites | 數十種，含 CBC、RC4 等弱演算法 | 只有 5 種，全是 AEAD |
| 憑證傳輸 | 明文 | 加密 |
| 移除的功能 | — | RSA 金鑰交換、壓縮、重新協商、SHA-1 簽章、靜態 DH |

**前向保密**：每條連線用臨時產生的 ECDHE 金鑰，就算伺服器私鑰日後外洩，攻擊者也解不開過去錄下的流量，例外是只靠 PSK 恢復的連線和 0-RTT 資料，沒有前向保密

> 0-RTT（Early Data）的代價：恢復連線時第一個封包就能帶 HTTP 請求，但這份資料可能被錄下來重放，只適合冪等的 GET，Nginx 的 `ssl_early_data` 預設關閉，真要開就加 `proxy_set_header Early-Data $ssl_early_data;`，讓後端辨識並以 `425 Too Early` 拒絕非冪等請求

**憑證信任鏈**

伺服器憑證（Leaf）由中繼 CA 簽發，中繼 CA 再由根 CA 簽發，根 CA（例如 ISRG Root X1）預裝在作業系統和瀏覽器的信任庫裡，瀏覽器從 Leaf 一路往上驗簽章直到信任庫，所以**伺服器必須同時送出 Leaf 和中繼憑證**，Root 由客戶端自己持有

| 錯誤訊息 | 原因 | 解法 |
| --- | --- | --- |
| `unable to get local issuer certificate` | 只送了 Leaf，少了中繼憑證 | `ssl_certificate` 指向 `fullchain.pem` 而不是 `cert.pem` |
| `certificate has expired` | 過期 | 自動續期（certbot timer、cert-manager）+ 到期告警 |
| `no alternative certificate subject name matches` | SAN 沒包含使用者連的網域 | 重簽正確 SAN 的憑證或萬用字元憑證 |
| `self-signed certificate` | 自簽憑證不在信任庫 | 內部服務改用內部 CA，把 CA 憑證加進客戶端信任庫 |

> 公開 TLS 憑證的效期正在縮短，CA/Browser Forum 在 2025 年通過決議：2026 年 3 月起最長 200 天、2027 年 3 月起 100 天、2029 年 3 月起只剩 47 天，手動換憑證的時代結束了，自動續期是必選項

- **SNI**：在 ClientHello 帶上網域，讓同一個 IP 服務多個 HTTPS 網站並回對的憑證，SNI 預設還是明文，要加密得靠 ECH（Encrypted Client Hello，2026 年 3 月標準化為 RFC 9849），客戶端和伺服器都支援才有效
- **ALPN**：握手時就協商好要用 `h2` 還是 `http/1.1`，不用額外往返，瀏覽器只支援跑在 TLS 上的 HTTP/2，所以 ALPN 是啟用 HTTP/2 的前提

## Why：HTTP/1.1、HTTP/2、HTTP/3 在解決什麼

三代協定最根本的差異在堆疊：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/network-protocols-http/http-stacks.svg" alt="三代 HTTP 的協定堆疊：HTTP/1.1 是文字協定、選用 TLS、跑在 TCP 上，HTTP/2 是二進位分幀加 HPACK、TLS 1.2 以上、跑在 TCP 上，HTTP/3 用 QPACK、跑在內建 TLS 1.3 的 QUIC 上，QUIC 再跑在 UDP 上" width="600" height="264" loading="lazy" decoding="async">
  <figcaption>HTTP/3 把可靠傳輸和加密一起搬進 QUIC，底下換成 UDP</figcaption>
</figure>

**HTTP/1.1：應用層隊頭阻塞**

- **一問一答**：Keep-Alive 預設開啟，但同一條連線上的請求必須依序完成，前一個慢後面全卡住
- **補救方式**：瀏覽器對同一網域開 6 條左右的連線，衍生出 Domain Sharding、CSS Sprite、合併檔案這些「優化技巧」

**HTTP/2：二進位分幀與多工**

- **Binary Framing**：訊息切成 Frame，每個 Frame 標上所屬的 Stream ID
- **多工**：單一 TCP 連線上交錯傳多個請求與回應，解決應用層的隊頭阻塞
- **HPACK**：靜態表 + 動態表 + Huffman 編碼壓縮標頭，重複的 Cookie、User-Agent 不用每次重送

> HTTP/2 沒有消滅隊頭阻塞，只是把它從應用層推到傳輸層，所有 Stream 共用一條 TCP，掉一個封包，TCP 為了保證順序會暫停交付後面所有資料，所有 Stream 一起等重傳，在高掉包的行動網路上，HTTP/2 有時反而比開多條連線的 HTTP/1.1 慢

**HTTP/3：QUIC 重新發明傳輸層**

- **建在 UDP 上**：在使用者空間實作可靠傳輸和壅塞控制，不受核心和中間設備的僵化限制
- **Stream 彼此獨立**：每個 Stream 自己處理重傳，A 掉包時 TCP 那種全部 Stream 一起等的情況不再發生，只剩單一 Stream 內要等重傳
- **握手合併**：QUIC 內建 TLS 1.3，傳輸與加密握手合併成 1-RTT，恢復連線可到 0-RTT
- **連線遷移**：用 Connection ID 而不是五元組識別連線，手機從 Wi-Fi 切到行動網路不用重連
- **QPACK**：為「封包可能亂序到達」重新設計的標頭壓縮
- **怎麼被發現**：瀏覽器第一次通常先用 HTTP/2，從回應的 `Alt-Svc` 或 DNS 的 HTTPS 記錄（RFC 9460）得知支援 h3，下次才改用

| 送出第一個請求前的往返 | TCP + TLS 1.2 | TCP + TLS 1.3 | QUIC |
| --- | --- | --- | --- |
| 首次連線 | 3 RTT | 2 RTT | 1 RTT |
| 恢復連線 | 2 RTT | 1 RTT（0-RTT 時） | 0 RTT |

**HTTP/3 的代價**

- **UDP 可能被擋**：部分企業防火牆封鎖或限速 UDP 443，瀏覽器會退回 HTTP/2，所以 HTTP/2 一定要保留
- **CPU 成本較高**：加解密和傳輸控制都在使用者空間跑
- **觀測工具不成熟**：連 QUIC 的封包標頭大多加密了，`tcpdump` 看得到的很有限

| 比較 | HTTP/1.1 | HTTP/2 | HTTP/3 |
| --- | --- | --- | --- |
| 標準 | RFC 9112 | RFC 9113 | RFC 9114 |
| 傳輸層 | TCP | TCP | QUIC（UDP） |
| 加密 | 選用 | 實務上必須 | 強制（內建 TLS 1.3） |
| 格式 | 文字 | 二進位 Frame | 二進位 Frame |
| 多工 | ❌ 要開多條連線 | ✅ | ✅ 且 Stream 互不阻塞 |
| 隊頭阻塞 | 應用層 + 傳輸層 | 傳輸層 | 僅限單一 Stream 內 |
| 標頭壓縮 | 無 | HPACK | QPACK |
| 連線遷移 | ❌ | ❌ | ✅ |
| 適用情境 | 內部服務、相容性底線 | 目前的主流基準 | 行動網路、高延遲或高掉包 |

## Where：架構師怎麼選

- **對外入口（Nginx、CDN、LB）**：同時開 HTTP/2 和 HTTP/3，讓客戶端自己協商
- **反向代理到後端**：Nginx 1.29.7 以前的 `proxy_pass` 預設用 HTTP/1.0 且不重用連線（Ubuntu 24.04 內建的 1.24 就是），一定要設 `proxy_http_version 1.1`、清空 `Connection` 標頭，再加 `upstream keepalive`，不然高流量下 TIME_WAIT 會堆滿，1.29.7 起這些已經是預設
- **微服務之間（gRPC）**：用 HTTP/2，Nginx 改用 `grpc_pass`
- **淘汰舊優化**：Domain Sharding、大量合併檔案在 HTTP/2 下反而降低快取效率和多工效益

Kestrel 本身也支援 HTTP/3（依賴 MsQuic，各平台與 .NET 版本的支援狀況請查官方文件），實務上讓 Nginx 或 CDN 在入口處理 HTTP/3，後端維持單純的 HTTP/1.1 或 HTTP/2

**伺服器要主動推資料時：長連線**

訂單狀態、聊天、處理進度這類需求，一問一答的 HTTP 不夠用：

| 做法 | 方向 | 底層 | 適合 | 代價 |
| --- | --- | --- | --- | --- |
| 短輪詢 | 客戶端定時問 | 一般 HTTP | 慢幾十秒也沒關係的更新 | 大部分請求是白問 |
| SSE | 伺服器到客戶端 | 不結束的 HTTP 回應 | 通知、進度、逐字輸出 | 單向、只有文字，HTTP/1.1 下佔用瀏覽器約 6 條的連線額度 |
| WebSocket | 雙向 | 從 HTTP/1.1 升級的 TCP 連線 | 聊天、協作編輯 | 代理要特別設定，斷線重連與補資料要自己處理 |
| gRPC streaming | 雙向 | HTTP/2 | 服務對服務 | 瀏覽器不能直接用 |

從上往下選，輪詢夠用就不要換，只有伺服器要推就用 SSE，瀏覽器的 `EventSource` 會自動重連，.NET 10 有 `TypedResults.ServerSentEvents`，客戶端也要頻繁送資料才用 WebSocket，ASP.NET Core 的 SignalR 會先試 WebSocket，不行再退回 SSE 和長輪詢，所以代理設錯時功能看起來正常，只是一直用比較差的方式連

長連線經過代理有三個地方會出事，下面 Lab 5 的設定都處理了：

- **升級標頭沒傳過去**：`Upgrade` 和 `Connection` 只對單一段連線有效，Nginx 不會自動轉給後端，少了它們，後端收到的只是普通 GET，WebSocket 握手失敗
- **閒置被切斷**：Nginx 的 `proxy_read_timeout` 預設 60 秒，後端這段時間沒送任何資料就斷線，SignalR 每 15 秒送一次心跳所以撐得住，ASP.NET Core 原生 WebSocket 的 `KeepAliveInterval` 預設是 2 分鐘，會被切掉，實測閒置的連線在第 60 秒斷開，客戶端收到 1006
- **回應被緩衝**：SSE 靠一小段一小段送，實測 Nginx 對 `text/event-stream` 開了 gzip 時，每秒一則的訊息會全部攢到最後才一次出現，關掉 `proxy_buffering` 就恢復即時

外面還有雲端負載平衡器的話，它有自己的逾時，例如 GCP 的外部應用程式負載平衡器，後端服務逾時預設 30 秒，閒置的 WebSocket 會照這個時間被關掉（[官方說明](https://docs.cloud.google.com/load-balancing/docs/https/request-distribution)），後端有多台時，SignalR 還需要黏著連線（Nginx 用 `ip_hash`）和 Redis backplane，不然協商和後續請求會落在不同機器，見[官方的擴展說明](https://learn.microsoft.com/aspnet/core/signalr/scale)

## Lab：拆解一個 HTTPS 請求

**Lab 1：用 curl 看見每一層**

```bash
curl -v -o /dev/null https://example.com 2>&1 | grep -E '^\*|^> |^< '
```

輸出節錄（依 curl 版本略有不同）：

```txt
* Host example.com:443 was resolved.                       ← DNS 解析
* Connected to example.com (<IP>) port 443                 ← TCP 三次交握完成
* ALPN: curl offers h2,http/1.1                            ← ALPN 協商
* TLSv1.3 (OUT), TLS handshake, Client hello (1):          ← TLS 握手
* TLSv1.3 (IN), TLS handshake, Server hello (2):
* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384 / X25519 / RSASSA-PSS
* ALPN: server accepted h2                                 ← 結果：HTTP/2
> GET / HTTP/2                                             ← HTTP 請求
< HTTP/2 200                                               ← HTTP 回應
```

再量化每一段：

```bash
curl -sS -o /dev/null https://example.com -w '
  DNS 解析完成   : %{time_namelookup}s
  TCP 連線完成   : %{time_connect}s
  TLS 握手完成   : %{time_appconnect}s
  收到首位元組   : %{time_starttransfer}s
  總耗時         : %{time_total}s
  HTTP 版本      : %{http_version}
'
```

- **`time_connect - time_namelookup`**：TCP 握手，約 1 RTT
- **`time_appconnect - time_connect`**：TLS 握手，1.3 約 1 RTT、1.2 約 2 RTT
- **`time_starttransfer - time_appconnect`**：後端處理時間加 1 RTT

**Lab 2：用 tcpdump 看三次交握**

```bash
# 終端機 A：只抓 SYN / FIN / RST（tcp[...] 這種寫法只比對 IPv4）
sudo tcpdump -i any -nn 'tcp port 443 and (tcp[tcpflags] & (tcp-syn|tcp-fin|tcp-rst) != 0)'

# 終端機 B：-4 強制走 IPv4，不然走 IPv6 時 A 什麼都抓不到
curl -4 -sS -o /dev/null https://example.com
```

`[S]` 是 SYN、`[S.]` 是 SYN-ACK、`[F.]` 是 FIN + ACK、`[R]` 是 RST，**看到 `[R]` 通常代表對方 Port 沒在聽，或被防火牆以 Reject 拒絕**，只看到 `[S]` 一直重送沒有回應，多半是被防火牆 Drop

**Lab 3：檢查憑證與協定**

```bash
# 主體、簽發者、有效期限
echo | openssl s_client -connect example.com:443 -servername example.com 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates

# 完整憑證鏈，確認有沒有送中繼憑證
openssl s_client -connect example.com:443 -servername example.com -showcerts < /dev/null

# 是否支援 TLS 1.3 與使用的 Cipher
openssl s_client -connect example.com:443 -servername example.com -tls1_3 < /dev/null 2>/dev/null \
  | grep -E 'Protocol|Cipher'

# 完整稽核支援的協定與 Cipher Suites
nmap --script ssl-enum-ciphers -p 443 example.com
```

一定要加 `-servername`，沒帶 SNI 時，同一個 IP 上有多個網站的伺服器可能回預設憑證，讓你誤以為憑證設錯了

**Lab 4：比較 HTTP 版本**

```bash
URL=https://www.cloudflare.com/

for v in --http1.1 --http2 --http3; do
  printf '%-10s ' "$v"
  curl -sS -o /dev/null "$v" -w 'http_version=%{http_version} total=%{time_total}s\n' "$URL" \
    || echo "（此 curl 版本不支援）"
done

curl -sI "$URL" | grep -i alt-svc     # 是否宣告支援 HTTP/3
```

`--http3` 要 curl 編譯時有開 HTTP/3，用 `curl -V` 看 `Features` 有沒有 `HTTP3`，沒有的話改用瀏覽器 DevTools 的 Network 面板看 Protocol 欄位，`h3` 就是 HTTP/3

**Lab 5：Nginx HTTPS + HTTP/2 + HTTP/3 + WebSocket**

下面的設定會引用憑證檔，檔案不存在 `nginx -t` 就直接失敗，所以要先拿到憑證，網域已經指到這台、80 Port 從外面連得到之後，先只放 80 的 server：

```nginx
# /etc/nginx/conf.d/app.conf（第一階段）
server {
    listen 80;
    listen [::]:80;
    server_name app.example.com;

    location /.well-known/acme-challenge/ { root /var/www/acme; }
    location / { return 301 https://$host$request_uri; }
}
```

```bash
sudo snap install --classic certbot && sudo ln -s /snap/bin/certbot /usr/local/bin/certbot
sudo mkdir -p /var/www/acme && sudo nginx -t && sudo systemctl reload nginx

# 先演練，通過了再拿掉 --dry-run 跑一次，避免設定錯誤把正式環境的次數用完
sudo certbot certonly --webroot -w /var/www/acme -d app.example.com \
  --deploy-hook 'systemctl reload nginx' --dry-run

systemctl list-timers | grep certbot     # 自動續期的排程，snap 版會自己裝好
sudo certbot renew --dry-run             # 驗證續期真的會過
```

`--deploy-hook` 會記在續期設定裡，換好新憑證就重新載入 Nginx，少了它，檔案更新了，Nginx 還是拿著舊憑證直到過期，內網主機或萬用字元憑證沒辦法用 80 Port 驗證，要改走 DNS-01，兩種方式的比較，以及多台主機與 K8s 的憑證管理，見[憑證自動化](/posts/cert-automation/)

拿到憑證後換成完整設定，80 的 server 要留著，續期還會用到：

```nginx
# /etc/nginx/conf.d/app.conf
# 需要 Nginx 1.25.1 以上並內建 http_v3_module

# 有 Upgrade 標頭就升級，沒有就清空 Connection 重用連線
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      "";
}

upstream app_backend {
    server 127.0.0.1:8080;
    keepalive 32;
}

server {
    listen 80;
    listen [::]:80;
    server_name app.example.com;

    location /.well-known/acme-challenge/ { root /var/www/acme; }
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    listen 443 quic reuseport;
    listen [::]:443 quic reuseport;
    server_name app.example.com;

    http2 on;
    http3 on;

    ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    # 告訴瀏覽器這個網站也支援 HTTP/3
    add_header Alt-Svc 'h3=":443"; ma=86400' always;
    add_header Strict-Transport-Security "max-age=63072000" always;

    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    location / {
        proxy_pass http://app_backend;
    }

    # 長連線：SignalR、WebSocket、SSE，只放寬這個路徑
    location /hubs/ {
        proxy_pass http://app_backend;
        proxy_read_timeout 1h;
        proxy_buffering off;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
sudo ufw allow 443/udp                     # QUIC 走 UDP，雲端防火牆規則也要放行
sudo ss -tulpn | grep ':443'               # tcp 和 udp 的 443 都要看到
curl -sI https://app.example.com | grep -i -E '^HTTP|alt-svc'

# 模擬 WebSocket 握手，要看到 101 Switching Protocols，400 代表升級標頭沒傳到後端
curl -s -i -N --http1.1 --max-time 3 https://app.example.com/hubs/orders \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' | head -1
```

`proxy_set_header` 有個容易漏掉的規則：`location` 裡只要寫了任何一行，上層的就全部不繼承，所以這裡統一放在 `server`，要在某個 `location` 加標頭就得整組重寫，另外 `proxy_read_timeout` 只對 `/hubs/` 放寬，全站都設一小時的話，卡住的一般請求也會佔著連線一小時

> 版本注意：Ubuntu 24.04 官方套件庫的 Nginx 是 1.24，不支援 `http2 on;`（要寫成 `listen 443 ssl http2;`），也沒有 HTTP/3 模組，要 HTTP/3 請改用 nginx.org 官方套件庫的 stable 版，另外 HSTS 一送出，瀏覽器在 `max-age` 期間會對這個網域強制走 HTTPS，確認全站都支援再開，這份設定沒加 `includeSubDomains`，不影響子網域，要加之前先確認所有子網域也都支援

後端如果是 ASP.NET Core，記得在 `Program.cs` 加 `app.UseForwardedHeaders()` 並設定信任的 Proxy，`X-Forwarded-Proto` 才會被採用，不然產生的重導網址會是 `http://`

## 自我檢查

**知識**

- HTTP/2 已經能多工，為什麼在高掉包的行動網路上有時不如開 6 條連線的 HTTP/1.1？HTTP/3 怎麼解決？
- TLS 1.3 怎麼把握手從 2-RTT 減為 1-RTT？0-RTT 帶來什麼風險，伺服器端該怎麼防？
- 已經 `ufw deny 8080`，為什麼 `docker run -p 8080:80` 的容器仍然能從外網連到？從 iptables chain 的處理順序解釋

**技能**

- 用 `curl -w` 量測三個不同地區的網站，算出 DNS、TCP、TLS、後端處理各花多久，判斷瓶頸在哪一段
- 在測試機用 Nginx 同時開 HTTP/2 和 HTTP/3，用 DevTools 確認協商結果，再封鎖 UDP 443，看瀏覽器是否退回 HTTP/2

**情境**

- SignalR 在本機正常，上了 Nginx 之後瀏覽器開發者工具裡看不到 WebSocket，改用長輪詢在連，列出要檢查的設定與驗證指令
- 使用者回報「公司內網打得開，從外面打不開」，依 OSI 由下而上列出排查步驟和每一層的指令（提示：Split-Brain DNS、防火牆的 NAT 規則、TLS 的 SNI）

## 重點整理

- **網路模型**：用分層思維排錯，先看 L3 通不通（`ping`、`mtr`）、L4 Port 有沒有開（`ss`、`nc`），最後才看 L7（`curl`），Port 轉發的本質是 NAT，暴露服務前確認綁定位址與防火牆實際路徑，特別是 Docker
- **HTTPS**：TLS 1.2 以上、優先 1.3，`ssl_certificate` 一律用 fullchain，自動續期加到期監控是基本配備
- **HTTP**：對外同時開 HTTP/2 和 HTTP/3，保留 HTTP/2 當退路，到後端用 HTTP/1.1 Keep-Alive 連線池，長連線要另外設定升級標頭、逾時和緩衝

參考：[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110)、[RFC 9113](https://www.rfc-editor.org/rfc/rfc9113)、[RFC 9114](https://www.rfc-editor.org/rfc/rfc9114)、[RFC 9000 QUIC](https://www.rfc-editor.org/rfc/rfc9000)、[RFC 8446 TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446)、[Mozilla SSL Configuration Generator](https://ssl-config.mozilla.org/)

協定看完了，[下一篇](/posts/cloud-network-basics/)看這些封包在雲端的 VPC 裡怎麼走：CIDR 怎麼規劃、子網、NAT 閘道與防火牆規則
