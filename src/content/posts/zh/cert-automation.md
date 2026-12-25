---
title: 憑證自動化：ACME、cert-manager 與到期監控
description: "TLS 憑證的效期正一路縮短到 47 天，還在手動更新的服務要怎麼改？雲端代管憑證、Caddy、certbot 與 cert-manager 該選哪個？HTTP-01 和 DNS-01 差在哪？這篇說明 ACME 流程、cert-manager 的設定與排錯、續期後應用程式有沒有真的換上新憑證，以及怎麼監控才不會漏掉失敗的續期，附本機可做的 Lab"
pubDate: 2026-12-25
tags: [security, tls, kubernetes, devops]
series: architect-handbook
draft: true
seriesOrder: 19
---

憑證過期是少數「一年前就知道會在哪一天發生」卻還是會發生的事故：負責的人離職了、提醒信寄到沒人看的信箱、續期腳本三個月前就開始失敗但沒有人知道，結果是整個網站在瀏覽器裡變成一片紅色警告，而且修的人往往要先找出「這張憑證當初是誰、用什麼方式申請的」，上一篇處理[你是誰、能做什麼](/posts/security-oauth-vault/)，這篇處理傳輸這一段，TLS 握手與信任鏈的原理見 [網路基石與通訊協定](/posts/network-protocols-http/)

## What：為什麼手動更新已經行不通

公開信任的 TLS 憑證，最長效期由 CA/Browser Forum 規定，正在分階段縮短：

| 開始日期 | 最長效期 | 網域驗證結果可重用 |
| --- | --- | --- |
| 2026 年 3 月 15 日 | 200 天 | 200 天 |
| 2027 年 3 月 15 日 | 100 天 | 100 天 |
| 2029 年 3 月 15 日 | 47 天 | 10 天 |

Let's Encrypt 走得更快，預設效期目前是 90 天，已公告 2027 年 2 月 10 日改為 64 天、2028 年 2 月 16 日改為 45 天（2026 年 12 月查證），網域驗證的重用時間也會縮到 7 小時，等於每次續期都要重新證明一次網域是你的，它也已經在 2025 年 6 月停止寄送到期提醒信

這帶來兩個具體的影響：

- **寫死間隔的續期腳本會壞**：「每 60 天跑一次」在 90 天效期下沒問題，64 天時只剩 4 天緩衝，45 天時會先過期，續期要看剩餘效期的比例，不是看固定天數
- **驗證的管道要一直是通的**：申請完就把 DNS 的 API Token 收回、或把 80 Port 關掉，下次續期一定失敗

## When：先看憑證放在哪裡，再選工具

| 做法 | 憑證在哪裡終止 | 你要做的事 | 限制 |
| --- | --- | --- | --- |
| 雲端代管憑證 | 雲端負載平衡或 CDN | 設定一次 DNS 驗證 | 私鑰拿不出來，只能用在那家的服務上 |
| Caddy、Traefik 內建 ACME | 反向代理本身 | 填網域，保留它的資料目錄 | 多台代理要處理共用儲存 |
| certbot 等 ACME 工具 | 主機上的 Nginx、Apache | 設定排程與部署後的重新載入 | 每台主機各管各的 |
| cert-manager | Kubernetes 的 Ingress、Gateway、Pod | 安裝並維護 cert-manager | 只適合 Kubernetes |

選法是由上往下看，流量本來就先經過雲端負載平衡，就用代管憑證，不要為了憑證多養一個元件，單台或少數幾台主機用 Caddy 最省事，已經有現成的 Nginx 設定就用 certbot，服務跑在 Kubernetes、憑證數量多，或叢集內部也需要憑證時才用 cert-manager

用 certbot 的話，最常漏掉的是續期之後要重新載入 Nginx，新憑證躺在磁碟上，行程裡用的還是舊的：

```bash
# 放在這個目錄的腳本，只有真的換了新憑證時才會執行
sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh > /dev/null <<'EOF'
#!/bin/sh
nginx -t && systemctl reload nginx
EOF
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh

# 對 Staging 環境演練一次續期，不會存下任何憑證，預設也不會執行 deploy 腳本
sudo certbot renew --dry-run
```

## How：cert-manager 的流程與資源

cert-manager 的流程是：Ingress 或 Gateway 的 annotation（或直接宣告 Certificate 資源）、`Certificate`、`CertificateRequest`、`Order`（ACME）、`Challenge`（HTTP-01 或 DNS-01）、ACME CA（例如 Let's Encrypt）、最後寫進 Secret（`tls.crt` 與 `tls.key`）供入口使用

| 資源 | 作用 |
| --- | --- |
| `Issuer` | 只能在所屬 Namespace 內簽發憑證 |
| `ClusterIssuer` | 整個叢集共用的簽發者，最常見 |
| `Certificate` | 宣告「我要一張包含哪些網域、存放在哪個 Secret 的憑證」 |
| `CertificateRequest` / `Order` / `Challenge` | cert-manager 內部自動產生的中間資源，排錯時用 `kubectl describe` 逐層查看 |

cert-manager 預設在憑證效期過了三分之二時續期，也就是 90 天的憑證會在剩 30 天時換新，要調整的話用 `renewBeforePercentage` 比 `renewBefore` 好，它照實際簽下來的效期算比例，日後 CA 把效期縮短，不會變成「提前續期的天數比憑證效期還長」而一直重簽

**HTTP-01 還是 DNS-01**

| 比較 | HTTP-01 | DNS-01 |
| --- | --- | --- |
| 驗證方式 | CA 存取 `http://網域/.well-known/acme-challenge/...` | CA 查詢 `_acme-challenge.網域` 的 TXT 記錄 |
| 前提 | 網域可從公網以 80 Port 存取 | cert-manager 擁有 DNS 服務的 API 權限 |
| 萬用字元憑證 | ❌ 不支援 | ✅ 支援 `*.example.com` |
| 內網、私有叢集 | ❌ CA 連不到 | ✅ 不需對外開放 |
| 風險 | 低 | DNS API Token 外洩可能被拿來竄改 DNS，權限要限縮到單一 Zone |

一般對外的網站選 HTTP-01，不用把 DNS 的權限放進叢集，只有需要萬用字元憑證，或服務不對外開放時才用 DNS-01，用 DNS-01 時可以把 `_acme-challenge` 以 CNAME 指到另一個只放驗證紀錄的 Zone，solver 加上 `cnameStrategy: Follow`，這樣就算 Token 外洩，也改不到正式網域的紀錄

Let's Encrypt 對正式環境有速率限制，最容易踩到的是「同一組網域名稱每週最多 5 張」與「每個網域每小時最多 5 次驗證失敗」，設定錯誤反覆重試很快就會被鎖，而且同一組名稱的上限沒辦法申請放寬，務必先用 Staging 環境測通再切到 Production，兩邊的 `solvers` 要一樣，Staging 測通才有意義：

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-staging
spec:
  acme:
    server: https://acme-staging-v02.api.letsencrypt.org/directory
    email: ops@example.com
    privateKeySecretRef:
      name: letsencrypt-staging-account-key
    solvers:
      # 萬用字元網域走 DNS-01（以 Cloudflare 為例）
      - selector:
          dnsZones:
            - example.com
        dns01:
          cloudflare:
            apiTokenSecretRef:
              name: cloudflare-api-token
              key: api-token
---
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-prod
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: ops@example.com
    privateKeySecretRef:
      name: letsencrypt-prod-account-key
    solvers:                             # 與 Staging 相同
      - selector:
          dnsZones:
            - example.com
        dns01:
          cloudflare:
            apiTokenSecretRef:
              name: cloudflare-api-token
              key: api-token
```

在 Gateway 上加一行 annotation，cert-manager 就會自動建立對應的 Certificate，前提是先裝好 Gateway API 的 CRD，並在安裝 cert-manager 時開啟支援（1.21 起是 `--set config.gatewayAPI.enabled=true`，更早的版本欄位叫 `enableGatewayAPI`），這個支援預設關閉，只加 annotation 不會有任何反應：

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: public-gw
  namespace: shop
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
spec:
  gatewayClassName: envoy            # 換成叢集裡實際的 GatewayClass
  listeners:
    - name: http
      protocol: HTTP
      port: 80
    - name: https
      hostname: shop.example.com     # 會成為憑證的 dnsNames，不可留空
      protocol: HTTPS
      port: 443
      tls:
        mode: Terminate
        certificateRefs:
          - name: shop-example-com-tls
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: shop
  namespace: shop
spec:
  parentRefs:
    - name: public-gw
      sectionName: https
  hostnames:
    - shop.example.com
  rules:
    - backendRefs:
        - name: shop-web
          port: 80
```

**強制 HTTPS**：HTTP 轉 HTTPS 的轉址在入口層（Ingress Controller、Gateway、Nginx）統一以 301 或 308 處理，應用程式不必各自處理，**HSTS** 則回應 `Strict-Transport-Security` 標頭，讓瀏覽器在有效期內直接以 HTTPS 連線，避免第一個明文請求被攔截降級，先用較短的 `max-age` 試行，確認所有子網域都支援 HTTPS 後再拉長，`preload` 一旦提交很難撤回，在 Gateway API 用一條 HTTPRoute 就能統一轉址：

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: http-to-https
  namespace: shop
spec:
  parentRefs:
    - name: public-gw
      sectionName: http
  rules:
    - filters:
        - type: RequestRedirect
          requestRedirect:
            scheme: https
            statusCode: 301
```

> 很多教學還在用的 ingress-nginx（Kubernetes 社群版）已於 2026 年 3 月退役並封存，之後發現的漏洞不會再修，還在用的叢集應遷移到 Gateway API 的實作，或仍在維護的 Ingress Controller（例如 Traefik），沿用 Ingress 時，`cert-manager.io/cluster-issuer` annotation 一樣有效

## How：續期成功不等於已經換上新憑證

cert-manager 的工作到「更新 Secret」為止，之後有沒有人重新讀取，要看憑證在哪裡被用掉：

- **Ingress Controller、Gateway**：會監看 Secret 並自動換上，不用處理
- **Pod 自己掛載憑證**：kubelet 會更新掛載的檔案，但程式若只在啟動時讀一次，就會一直用舊的到過期為止，要嘛讓程式偵測檔案變更，要嘛用 Reloader 這類工具在 Secret 變動時觸發滾動更新
- **以 `subPath` 掛載**：檔案永遠不會更新，不要用這種方式掛憑證
- **複製到叢集外的憑證**：手動貼到 CDN 或硬體設備的那一份不會跟著變，這種地方要改用該平台自己的代管憑證

叢集內部服務之間的加密（mTLS）不要用 Let's Encrypt，它在 2026 年已經停止簽發可用於客戶端驗證（TLS Client Authentication）的憑證，拿來當客戶端憑證會被對方拒絕，內部服務交給自己的 CA（cert-manager 的 CA Issuer）或 Service Mesh 自動簽發短效憑證，Lab 用的就是自建 CA

## How：監控要抓的是「該續期卻沒續」

常見的告警是「剩 14 天到期」，它和效期綁在一起，憑證換成 45 天時，正常的續期點是剩 15 天，告警只比續期晚一天，換成 6 天效期的憑證則會永遠在告警，更穩定的寫法是看 cert-manager 自己算出來的續期時間，過了一天還沒換就通知：

```yaml
- alert: CertificateRenewalOverdue          # 該續期卻沒成功，還有時間處理
  expr: time() - certmanager_certificate_renewal_timestamp_seconds > 24 * 3600
  for: 1h
  labels:
    severity: warning
  annotations:
    summary: "憑證 {{ $labels.name }}（{{ $labels.namespace }}）超過預定續期時間一天仍未更新"

- alert: CertificateExpiringSoon            # 最後防線，直接叫人
  expr: certmanager_certificate_expiration_timestamp_seconds - time() < 3 * 24 * 3600
  for: 15m
  labels:
    severity: critical
  annotations:
    summary: "憑證 {{ $labels.name }}（{{ $labels.namespace }}）將在 3 天內到期"
```

如果用了 6 天效期的憑證，第二條的 3 天也要再縮短

這兩條看的都是 Secret 裡的憑證，上一節說的「換了但沒載入」、以及不歸 cert-manager 管的憑證，它們都看不到，所以還要從外面真的連一次，Blackbox Exporter 探測 HTTPS 網址時會輸出 `probe_ssl_earliest_cert_expiry`，對所有對外網域設一條同樣的到期告警，手動申請的舊憑證也會一起現形，告警與指標的設計見 [可觀測性三要素實戰](/posts/observability-otel/)

臨時要查一個網址現在用的是哪張憑證：

```bash
openssl s_client -connect shop.example.com:443 -servername shop.example.com </dev/null 2>/dev/null \
  | openssl x509 -noout -issuer -dates
```

**續期失敗時的排查順序**

| 看哪裡 | 常見原因 |
| --- | --- |
| `kubectl describe certificate` | 事件會指出目前卡在哪一個 CertificateRequest |
| `kubectl describe clusterissuer` | ACME 帳號註冊失敗、Secret 名稱打錯 |
| `kubectl describe order` | 速率限制，錯誤訊息會寫何時可以再試 |
| `kubectl describe challenge` | HTTP-01 被防火牆或轉址擋住，DNS-01 的 Token 沒權限或紀錄還沒生效 |

## Lab：用自建 CA 跑完一次簽發與續期

環境需求：Ubuntu 24.04、Docker、`kind`、`kubectl`、`helm`，不需要真的網域

```bash
kind create cluster --name sec-lab

helm repo add jetstack https://charts.jetstack.io --force-update
helm install cert-manager jetstack/cert-manager \
  --namespace cert-manager --create-namespace \
  --set crds.enabled=true

kubectl -n cert-manager rollout status deploy/cert-manager-webhook
```

```yaml
# ca-issuer.yaml：以 Self-signed Issuer 建立 Lab 專用的根 CA，再建立 CA ClusterIssuer
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: selfsigned-bootstrap
spec:
  selfSigned: {}
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: lab-root-ca
  namespace: cert-manager
spec:
  isCA: true
  commonName: lab-root-ca
  secretName: lab-root-ca-secret
  privateKey:
    algorithm: ECDSA
    size: 256
  issuerRef:
    name: selfsigned-bootstrap
    kind: ClusterIssuer
    group: cert-manager.io
---
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: lab-ca-issuer
spec:
  ca:
    secretName: lab-root-ca-secret
```

```yaml
# demo-cert.yaml：申請一張服務憑證
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: demo-tls
  namespace: default
spec:
  secretName: demo-tls
  duration: 2160h      # 90 天
  renewBefore: 360h    # 到期前 15 天續期
  dnsNames:
    - demo.lab.local
  issuerRef:
    name: lab-ca-issuer
    kind: ClusterIssuer
```

```bash
kubectl apply -f ca-issuer.yaml
kubectl apply -f demo-cert.yaml
kubectl get clusterissuer               # 預期兩個 Issuer 皆為 READY True
kubectl get certificate demo-tls        # 預期 READY True

kubectl get secret demo-tls -o jsonpath='{.data.tls\.crt}' | base64 -d \
  | openssl x509 -noout -subject -issuer -dates -ext subjectAltName
# 預期：issuer 為 lab-root-ca，SAN 包含 DNS:demo.lab.local
```

若 `READY` 一直是 `False`，依序查看中間資源找出卡住的環節：

```bash
kubectl describe certificate demo-tls
kubectl get certificaterequest
kubectl -n cert-manager logs deploy/cert-manager --tail=50
```

模擬續期，把 Secret 刪掉，cert-manager 發現目標不見就會重新簽發，比較前後的序號可以確認真的是新的一張：

```bash
serial() { kubectl get secret demo-tls -o jsonpath='{.data.tls\.crt}' | base64 -d | openssl x509 -noout -serial; }

serial
kubectl delete secret demo-tls
until kubectl get secret demo-tls > /dev/null 2>&1; do sleep 1; done
serial                                  # 序號與剛才不同
```

**清理**

```bash
kind delete cluster --name sec-lab
```

## 常見陷阱

- **直接拿 Production 測設定**：solver 寫錯會一直累積驗證失敗，為了除錯反覆刪掉重建 Certificate，則很快就用掉同一組名稱每週 5 張的額度，Staging 的額度寬鬆得多
- **刪掉 Certificate 以為憑證也沒了**：Secret 預設會留著，服務照常運作，只是再也沒有人續期，幾個月後才過期，刪之前先確認沒有服務還在用
- **HSTS 的 `preload` 開太早**：只要有一個子網域還沒有 HTTPS，它就會立刻連不上，而且很難撤回
- **私鑰跟著憑證被複製來複製去**：多個環境共用一張萬用字元憑證很方便，但任何一處外洩就要全部換掉，每個環境各自簽一張，自動化之後成本幾乎一樣

## 自我檢查

**知識**

- 為什麼效期縮短到 45 天之後，「每 60 天跑一次」的排程會失敗，而「剩三分之一時續期」不會？
- HTTP-01 為什麼不能用來申請 `*.example.com`？改用 DNS-01 之後，多了哪一個要保護的機密？

**技能**

- 在 Lab 的叢集中把 `demo-tls` 的 `duration` 改成 `1h`、`renewBefore` 改成 `50m`，觀察它大約多久換一次序號
- 列出你負責的所有對外網域，用上面的 `openssl` 指令記下每一張憑證的簽發者與到期日，找出沒有任何自動化在管的那幾張

**情境**

- 週一早上客戶回報 App 連不上，你發現是合作廠商要求的固定憑證（Certificate Pinning）在週末自動續期後不符，說明當下怎麼恢復服務，以及之後要固定什麼、怎麼和自動續期共存

## 重點整理

- **為什麼**：公開憑證效期在 2029 年降到 47 天，續期要依剩餘比例觸發，驗證管道要一直保持暢通
- **選工具**：先看憑證終止在哪裡，雲端負載平衡用代管憑證，主機用 Caddy 或 certbot，Kubernetes 用 cert-manager
- **cert-manager**：先 Staging 後 Production，一般網站用 HTTP-01，萬用字元與內網用 DNS-01 並縮小 DNS 權限
- **續期之後**：確認使用憑證的程式真的重新載入，告警看「逾期未續」，再從外部實際連線驗證一次

參考：[CA/Browser Forum Baseline Requirements](https://cabforum.org/working-groups/server/baseline-requirements/requirements/)、[Let's Encrypt：From 90 to 45](https://letsencrypt.org/2025/12/02/from-90-to-45)、[Let's Encrypt Rate Limits](https://letsencrypt.org/docs/rate-limits/)、[Certbot](https://eff-certbot.readthedocs.io/en/stable/using.html)、[cert-manager Certificate](https://cert-manager.io/docs/usage/certificate/)、[cert-manager Gateway](https://cert-manager.io/docs/usage/gateway/)

這篇提到的私鑰、DNS API Token，本身都是不能外洩的機密，[下一篇](/posts/secrets-management/)談它們該放在哪裡、怎麼輪替
