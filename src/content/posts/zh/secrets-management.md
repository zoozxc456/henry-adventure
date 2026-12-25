---
title: 機密管理：user-secrets、雲端 Secret Manager 到 Vault
description: "資料庫密碼不能寫在 appsettings.json，那該放哪裡？只有三個服務的團隊需要架 Vault 嗎？Kubernetes Secret 為什麼不算加密？這篇由輕到重分成四階：開發機的 user-secrets、CI 的環境 Secret、雲端 Secret Manager 加工作負載身分、Vault 動態帳號，說明何時該往下一階走，以及怎麼輪替密碼而不停機，附 RBAC 與 Vault 兩組 Lab"
pubDate: 2026-12-25
tags: [security, vault, kubernetes, dotnet]
series: architect-handbook
draft: true
seriesOrder: 20
---

`appsettings.json` 裡躺著正式資料庫的連線字串，而且好幾年沒換過，這幾乎是每個 .NET 舊專案都有的狀況，更麻煩的是它不會只在一個地方：同一組密碼出現在 `.env`、Git 歷史、CI 變數、聊天訊息與 Wiki 上，任何一處外洩都得全面更換，但沒人知道到底有哪些系統在用它，於是大家選擇不換

解法常常被講成「導入 Vault」，但只有幾個服務的團隊為了三組密碼去維運一套需要解封、備份、升級的系統，多半撐不久，這篇由輕到重分四階，先做到適合自己的那一階就好，[上一篇](/posts/cert-automation/)產生的私鑰與 DNS Token，也是用同樣的方式保管

## What：四階做法，以及何時往下一階走

| 階 | 做法 | 解決什麼 | 出現這些訊號就往下走 |
| --- | --- | --- | --- |
| 1 | 開發機 user-secrets | 密碼不進 Git | 要部署到任何一台共用的機器 |
| 2 | CI 的環境 Secret | 部署流程拿得到，開發者拿不到 | 同一組密碼要貼到好幾個 Repo，或想知道誰讀過 |
| 3 | 雲端 Secret Manager 加工作負載身分 | 集中存放、權限、版本、稽核，而且不用再存一把金鑰去讀它 | 要求每個實例有專屬的短效帳號，或橫跨多個雲與地端 |
| 4 | Vault（或 OpenBao） | 動態帳號、內部 CA、加解密服務 | 沒有下一階，但要有人專職維運 |

前兩階每個專案都該有，第三階是多數團隊的終點，第四階是為了明確的需求才去，不是因為比較專業，四階不是互相取代，做到第四階時，開發機照樣用 user-secrets

不管在哪一階，有兩件事先做：

- **先讓密碼換得掉**：列出每一組密碼有誰在用、換一次要幾分鐘，換不掉的密碼放在哪裡都一樣危險
- **外洩時先撤銷再清理**：密碼進過 Git 就當作已經外洩，刪 commit 沒有用，完整的處理順序與掃描工具見 [DevSecOps 應用與容器安全](/posts/devsecops-container-security/)

## How：第一階，開發機的 user-secrets

`dotnet user-secrets` 把設定值存到使用者目錄底下，專案資料夾裡只留一個識別碼，所以不可能被 commit 進去：

```bash
dotnet user-secrets init
dotnet user-secrets set "ConnectionStrings:Orders" "Host=localhost;Database=orders;Username=dev;Password=dev-only"
dotnet user-secrets list
```

程式碼不用改，`WebApplication.CreateBuilder` 在 `Development` 環境會自動載入，同一個鍵值後面的來源蓋過前面的，順序是 `appsettings.json`、`appsettings.{環境}.json`、user-secrets、環境變數、命令列參數，兩個常見的誤會：

- **它沒有加密**：只是一個放在別處的 JSON 檔，目的是避免誤傳到 Git，所以開發機只放開發環境的密碼，正式環境的一組都不要有
- **它不會跟著部署**：`Production` 環境不會載入，部署後讀到的還是 `appsettings.json` 裡的值，所以那個檔案應該留空，讓程式啟動時就因為缺設定而失敗，而不是默默連到錯的地方

新人加入時怎麼拿到這些值，寫一支腳本從第三階的 Secret Manager 讀開發環境的那幾組，再 `dotnet user-secrets set` 進去，不要用聊天軟體傳

## How：第二階，CI 的環境 Secret

GitHub 的 Secret 有 Repository 與 Environment 兩層，部署用的一律放 Environment，只有指定該 Environment 的 Job 讀得到，還能限制哪些分支可以部署：

```yaml
jobs:
  deploy:
    runs-on: ubuntu-24.04
    environment: production            # 沒寫這行就讀不到 production 的 Secret
    steps:
      - name: 執行資料庫 Migration
        env:
          ConnectionStrings__Orders: ${{ secrets.ORDERS_DB }}
        run: ./efbundle --connection "$ConnectionStrings__Orders"
```

- **用 `env` 傳進腳本**：不要把 `${{ secrets.X }}` 直接拼進 `run` 的指令裡，內容有特殊字元時會壞掉，也比較容易整段被印出來
- **不要在 Build 時把密碼放進映像檔**：`ARG` 與 `ENV` 都會留在映像檔裡，密碼在執行期才給
- **方案限制先查**：GitHub Free 的私有 Repo 不能用 Environment Secret，「部署前要有人核准」這個保護規則在私有 Repo 需要 Enterprise 方案（2026 年 12 月查證，以[官方文件](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)為準）
- **雲端的金鑰根本不要存**：部署到雲端用 OIDC 換短期憑證，做法見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

這一階的極限是只能寫不能讀、也查不到誰用過，服務一多，同一組資料庫密碼貼在五個 Repo，換一次要改五個地方，漏掉一個就是事故，該往下一階走了

## How：第三階，雲端 Secret Manager 加工作負載身分

機密集中放在雲端，應用程式執行時去拿，關鍵在「憑什麼拿得到」，如果為了讀 Secret Manager 又發一把服務帳號金鑰放在主機上，只是把問題換了一個檔名，**工作負載身分**的做法是平台直接擔保「這個 Pod 是 `shop` Namespace 的 `orders-api`」，權限授給這個身分，從頭到尾沒有金鑰可以外洩

以 GKE 與 Google Secret Manager 為例，先建立機密，再授權給 Kubernetes 的 ServiceAccount：

```bash
gcloud secrets create orders-db --replication-policy=automatic
gcloud secrets versions add orders-db --data-file=orders-db.txt   # 檔案內容就是連線字串，用完刪掉

gcloud secrets add-iam-policy-binding orders-db \
  --role=roles/secretmanager.secretAccessor \
  --member="principal://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$PROJECT_ID.svc.id.goog/subject/ns/shop/sa/orders-api"
```

叢集開啟 Secret Manager 附加元件後，用 CSI Volume 把機密掛成檔案，不會經過 Kubernetes Secret：

```yaml
apiVersion: secrets-store.csi.x-k8s.io/v1
kind: SecretProviderClass
metadata:
  name: orders-secrets
  namespace: shop
spec:
  provider: gke
  parameters:
    secrets: |
      - resourceName: "projects/my-project/secrets/orders-db/versions/3"
        path: "ConnectionStrings__Orders"
---
apiVersion: v1
kind: Pod                                  # 實際上寫在 Deployment 的 template 裡
metadata:
  name: orders-api
  namespace: shop
spec:
  serviceAccountName: orders-api           # 就是剛才授權的那個身分
  containers:
    - name: api
      image: registry.example.com/orders-api@sha256:<digest>
      volumeMounts:
        - name: secrets
          mountPath: /mnt/secrets
          readOnly: true
  volumes:
    - name: secrets
      csi:
        driver: secrets-store-gke.csi.k8s.io
        readOnly: true
        volumeAttributes:
          secretProviderClass: orders-secrets
```

.NET 這邊一行，檔名的 `__` 會變成 `:`，檔尾的換行也會去掉，程式裡沒有任何雲端 SDK，換平台時不用改：

```cs
builder.Configuration.AddKeyPerFile("/mnt/secrets", optional: true);   // 開發機沒有這個目錄
```

它加在最後，所以會蓋過環境變數與 `appsettings.json`

| 平台 | 身分從哪來 | 應用程式怎麼拿 |
| --- | --- | --- |
| GKE | Workload Identity Federation | 上面的 CSI 附加元件 |
| Cloud Run | 服務綁定的 Service Account | `--update-secrets` 掛成檔案或環境變數 |
| Azure | Managed Identity | `AddAzureKeyVault`，名稱用 `--` 分層 |
| 只有幾台 VM | 該雲的執行個體身分 | 啟動腳本讀出來寫進 tmpfs |

怎麼選很單純，機密放在應用程式所在的那個雲，用平台內建的掛載方式，平台沒有掛載方式才在程式裡裝 SDK，跨雲或已經有很多服務只認得 Kubernetes Secret 時，再考慮後面表格裡的 External Secrets Operator

- **版本寫死號碼，不要用 `latest`**：用 `latest` 時，新版本寫錯會讓重啟中的 Pod 陸續掛掉，而且沒有部署紀錄可以回復，寫死號碼的話，換密碼就是一次一般的部署，壞了可以退版
- **一個服務一個身分**：所有服務共用同一個 ServiceAccount，等於每個服務都讀得到全部機密，稽核紀錄也分不出是誰讀的
- **先開存取稽核**：Google Cloud 的資料存取稽核紀錄多數預設是關的，出事才開就太晚了

## How：機密進到 Kubernetes 之後

只要有任何一個機密變成 Kubernetes Secret，下面這些就要顧，不管它來自哪一階

Kubernetes Secret 不是加密，有讀取權限的人一行就能還原明文：

```bash
kubectl get secret orders-api-db -n shop -o jsonpath='{.data.password}' | base64 -d
```

防護必須同時做到三件事：

1. **etcd 靜態加密**：預設 Secret 以未加密的形式存放在 etcd，拿到 etcd 備份就拿到所有密碼
2. **RBAC 嚴格限制**：只有需要的 ServiceAccount 能 `get` 指定名稱的 Secret
3. **避免二次外洩**：不把 Secret 印到日誌、不寫進映像檔、不提交到 Git

自建叢集在 kube-apiserver 透過 `--encryption-provider-config` 指定加密設定，建議使用 KMS v2（Kubernetes 1.29 起 GA）把主金鑰交給外部 KMS 管理：

```yaml
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources:
      - secrets
    providers:
      - kms:
          apiVersion: v2
          name: cloud-kms
          endpoint: unix:///var/run/kmsplugin/socket.sock
      - identity: {}   # 放在最後：讓尚未加密的舊資料仍可被讀取
```

```bash
# 啟用後，把既有的 Secret 全部重新寫入一次，才會以新設定加密
kubectl get secrets --all-namespaces -o json | kubectl replace -f -
```

託管服務（EKS、GKE、AKS）通常提供以雲端 KMS 進行信封加密的選項，請確認叢集是否已啟用，並把 KMS 金鑰的存取權限一併納入稽核，另外以環境變數注入密碼很方便，但它會被子行程繼承、出現在 `/proc/<pid>/environ`，也常在錯誤回報或除錯頁面中被整包印出，較安全的做法是把 Secret 以唯讀 Volume 掛載成檔案，由程式在啟動時讀取（.NET 可用 `AddKeyPerFile` 把整個目錄當成設定來源）

**用 RBAC 限制誰能讀**

Kubernetes RBAC 有四個物件：

| 物件 | 作用範圍 | 說明 |
| --- | --- | --- |
| `Role` | 單一 Namespace | 定義在某個 Namespace 內能對哪些資源做哪些動作 |
| `ClusterRole` | 整個叢集 | 叢集層級資源（Node、PV），或可重複使用的權限範本 |
| `RoleBinding` | 單一 Namespace | 把 Role 或 ClusterRole 綁定給使用者、群組或 ServiceAccount |
| `ClusterRoleBinding` | 整個叢集 | 把 ClusterRole 綁定到所有 Namespace，權限最大，務必謹慎 |

一個執行時要透過 K8s API 讀取設定與特定 Secret 的服務，權限應該長這樣（只用 Volume 或環境變數拿 Secret 的 Pod 由 kubelet 代為取得，不需要這組 Role）：

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: orders-api
  namespace: shop
automountServiceAccountToken: true    # 這個服務要呼叫 K8s API 才掛 Token，不需要的一律設 false
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: orders-api-reader
  namespace: shop
rules:
  - apiGroups: [""]
    resources: ["configmaps"]
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["secrets"]
    resourceNames: ["orders-api-db"]  # 只能讀這一個 Secret
    verbs: ["get"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: orders-api-reader
  namespace: shop
subjects:
  - kind: ServiceAccount
    name: orders-api
    namespace: shop
roleRef:
  kind: Role
  name: orders-api-reader
  apiGroup: rbac.authorization.k8s.io
```

```bash
SA=system:serviceaccount:shop:orders-api

kubectl auth can-i get configmaps -n shop --as="$SA"                 # yes
kubectl auth can-i get secret/orders-api-db -n shop --as="$SA"       # yes
kubectl auth can-i get secret/other-secret -n shop --as="$SA"        # no
kubectl auth can-i list secrets -n shop --as="$SA"                   # no
kubectl auth can-i delete pods -n shop --as="$SA"                    # no
kubectl auth can-i --list -n shop --as="$SA"                         # 列出所有可執行的動作
```

> Kubernetes RBAC 的高風險權限：① 對 Secret 的 `list` 與 `watch` 等同讀取該 Namespace 所有 Secret 的完整內容、② `pods/exec` 等於拿到容器的 Shell、③ `create pods` 可以掛載任意 Secret 或以特權模式啟動，形同提權、④ `escalate`、`bind`、`impersonate` 可以替自己加權限、⑤ 把 `cluster-admin` 綁給 CI/CD 的 ServiceAccount，審查 RBAC 時優先找這五項

自 Kubernetes 1.24 起，建立 ServiceAccount 不再自動產生永久有效的 Token Secret，Pod 內使用的是會自動輪替、有時效的 Projected Token，舊教學裡手動讀 `default-token-xxxxx` 的做法已過時，叢集本身的架構見 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/)

## How：第四階，Vault

**Vault 的核心概念**

| 概念 | 說明 |
| --- | --- |
| Auth Method | 用什麼方式證明身分：Kubernetes ServiceAccount、AppRole、OIDC、雲端 IAM 等 |
| Policy | 以路徑為單位定義權限（`read`、`create`、`update`、`delete`、`list`），預設全部拒絕 |
| Secrets Engine | 機密的來源：KV（靜態鍵值）、Database（動態帳號）、PKI（簽發憑證）、Transit（加解密即服務） |
| Token / Lease | 登入後拿到有 TTL 的 Token，動態機密附帶 Lease，可續約或撤銷 |
| Seal / Unseal | Vault 啟動後是封存狀態，需以 Shamir 分片金鑰或雲端 KMS（Auto-unseal）解封 |
| Audit Device | 記錄每一次存取，誰在何時讀了哪個機密都可追溯 |

| 比較 | KV v2（靜態） | Database Secrets Engine（動態） |
| --- | --- | --- |
| 密碼從哪來 | 由人寫入 | Vault 在請求當下於資料庫建立臨時帳號 |
| 生命週期 | 直到有人手動更換 | 有 TTL，到期或撤銷時自動刪除帳號 |
| 外洩衝擊 | 長期有效，影響範圍難以評估 | 最多到 TTL 為止，且可精準撤銷單一 Lease |
| 稽核 | 只知道誰讀過密碼 | 每個應用實例有專屬帳號，資料庫日誌可直接對應 |
| 版本管理 | 支援多版本與回復 | 不適用 |

動態憑證的流程是：應用以 Kubernetes ServiceAccount Token 登入 Vault（`auth/kubernetes`）、拿到綁定 Policy 且有 TTL 的 Vault Token、讀取 `database/creds/app-readonly`、Vault 在 PostgreSQL 建立帶 `VALID UNTIL` 的臨時帳號並回傳 username、password 與 `lease_id`（TTL 1h）、應用以臨時帳號連線、Lease 到期或被撤銷時 Vault 撤銷權限並刪除帳號

最小權限的 Policy 範例：

```hcl
path "database/creds/app-readonly" {
  capabilities = ["read"]
}

path "secret/data/orders-api/*" {
  capabilities = ["read"]
}
```

機密從 Vault 或雲端 Secret Manager 進到 Pod，在 Kubernetes 有四種常見做法，優先選不會落地成 Kubernetes Secret 的：

| 方式 | 運作原理 | 機密是否落地成 K8s Secret | 適用情境 |
| --- | --- | --- | --- |
| Vault Agent Injector | 以 Sidecar 登入 Vault，把機密寫成 Pod 內的檔案並自動續約 | 否 | 需要動態機密與自動更新 |
| Vault Secrets Operator | Operator 依 CRD 同步 Vault 機密到 K8s Secret | 是 | 應用只認得原生 Secret |
| Secrets Store CSI Driver | 以 CSI Volume 在 Pod 啟動時掛載機密 | 預設否（可選擇同步） | 多種後端（Vault、雲端 Secret Manager）統一介面 |
| External Secrets Operator | 依 CRD 從外部系統同步成 K8s Secret | 是 | 已使用雲端 Secret Manager、需要多後端支援 |

> 授權變更：HashiCorp 於 2023 年 8 月將 Vault、Terraform 等產品的授權由 MPL 2.0 改為 BSL 1.1，限制與 HashiCorp 構成競爭的商業用途，HashiCorp 其後由 IBM 收購，社群因此從 MPL 時期的 Vault 原始碼分支出 **OpenBao**，由 Linux Foundation 託管並維持 MPL 2.0，API 與 Vault 大致相容，一般企業內部自用多數不受影響，但若要把機密管理包裝進自家商業產品，請先與法務確認，同樣的情形也發生在 Terraform 與 OpenTofu，見 [Terraform × Ansible](/posts/terraform-ansible-iac/)

動態帳號最吸引人，但先想清楚代價，Vault 掛掉或封存時，新的 Pod 拿不到密碼就起不來，既有的 Pod 到租約到期也會斷線，所以它的可用性要求比任何一個應用都高，至少要三個節點、自動解封、有演練過的還原流程，團隊裡沒有人能負責這件事，就留在第三階，用下一節的方法定期輪替

## How：輪替密碼而不停機

直接改密碼一定會有一段時間，新密碼已經生效、舊的 Pod 還拿著舊密碼，解法是準備兩個帳號輪流用，任何時候都有一個是閒置的：

```sql
-- 權限給群組角色，兩個登入帳號只是它的成員
CREATE ROLE orders_app NOLOGIN;
GRANT SELECT, INSERT, UPDATE ON orders TO orders_app;
CREATE ROLE orders_app_a LOGIN PASSWORD '...' IN ROLE orders_app;
CREATE ROLE orders_app_b LOGIN PASSWORD '...' IN ROLE orders_app;
```

假設目前用的是 a，輪替一次的步驟：

1. 替閒置的 b 設定新密碼
2. 把 b 的連線字串寫成 Secret Manager 的新版本，部署清單改成新版本號，滾動更新
3. 確認 `pg_stat_activity` 裡已經沒有 `orders_app_a` 的連線，包含排程、報表這些不在同一個部署裡的程式
4. 把 a 的密碼改成一組沒有人知道的亂數，下次輪替時換它上場

第 3 步是整個流程的重點，還有連線就代表有一個你不知道的使用者，這時候發現比改掉之後才發現好得多，流程順了再寫成排程，對外的 API 金鑰也是同樣的道理，選擇允許同時存在兩把有效金鑰的廠商，換起來才不會停機

## Lab 1：驗證 RBAC 只讀得到自己的 Secret

環境需求：Ubuntu 24.04、Docker、`kind`、`kubectl`

```bash
kind create cluster --name sec-lab
```

把前面的 RBAC 範例存成 `orders-api-rbac.yaml`，建立兩個 Secret，確認 `orders-api` 只讀得到其中一個：

```bash
kubectl create namespace shop
kubectl -n shop create secret generic orders-api-db --from-literal=password=lab-only-db-password
kubectl -n shop create secret generic other-secret --from-literal=token=lab-only-token
kubectl apply -f orders-api-rbac.yaml

SA=system:serviceaccount:shop:orders-api
kubectl auth can-i get secret/orders-api-db -n shop --as="$SA"   # yes
kubectl auth can-i get secret/other-secret -n shop --as="$SA"    # no
kubectl auth can-i list secrets -n shop --as="$SA"               # no

# 親眼確認 Secret 只是 base64
kubectl -n shop get secret orders-api-db -o jsonpath='{.data.password}' | base64 -d
```

```bash
kind delete cluster --name sec-lab     # 清理
```

## Lab 2：Vault 動態簽發 PostgreSQL 臨時帳號

> 這裡用的是 Vault 的 dev server，資料存在記憶體、自動解封、直接給出 Root Token 且不啟用 TLS，嚴禁用於正式環境，範例中的密碼都是刻意寫明的假值

```bash
docker network create vault-lab

docker run -d --name pg --network vault-lab \
  -e POSTGRES_PASSWORD=lab-only-pg-password \
  -e POSTGRES_DB=appdb \
  postgres:17

docker run -d --name vault-dev --network vault-lab --cap-add=IPC_LOCK \
  -e VAULT_DEV_ROOT_TOKEN_ID=lab-only-root-token \
  -p 8200:8200 hashicorp/vault

v() { docker exec -e VAULT_ADDR=http://127.0.0.1:8200 -e VAULT_TOKEN=lab-only-root-token vault-dev vault "$@"; }
v status    # 預期 Sealed: false、Storage Type: inmem
```

在 PostgreSQL 建立給 Vault 使用的管理帳號與測試資料：

```bash
docker exec -i pg psql -U postgres -d appdb <<'SQL'
CREATE ROLE vault_admin WITH LOGIN PASSWORD 'lab-only-vault-admin' CREATEROLE;
CREATE TABLE orders (id serial PRIMARY KEY, item text);
INSERT INTO orders (item) VALUES ('keyboard'), ('mouse');
GRANT SELECT ON ALL TABLES IN SCHEMA public TO vault_admin WITH GRANT OPTION;
SQL
```

設定 Database Secrets Engine，`revocation_statements` 要自己寫，因為內建的撤銷流程會連 Sequence 的權限一起撤，`vault_admin` 對 `orders_id_seq` 沒有權限，那一步失敗後 Vault 就不會刪除帳號：

```bash
v secrets enable database

v write database/config/appdb \
  plugin_name=postgresql-database-plugin \
  allowed_roles=app-readonly \
  'connection_url=postgresql://{{username}}:{{password}}@pg:5432/appdb?sslmode=disable' \
  username=vault_admin \
  password=lab-only-vault-admin

v write database/roles/app-readonly \
  db_name=appdb \
  creation_statements="CREATE ROLE \"{{name}}\" WITH LOGIN PASSWORD '{{password}}' VALID UNTIL '{{expiration}}'; GRANT SELECT ON ALL TABLES IN SCHEMA public TO \"{{name}}\";" \
  revocation_statements="REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM \"{{name}}\"; DROP ROLE IF EXISTS \"{{name}}\";" \
  default_ttl=1h \
  max_ttl=24h

# 正式環境務必執行：讓 Vault 輪替管理帳號密碼，之後只有 Vault 知道
v write -force database/rotate-root/appdb
```

以最小權限的應用 Token 取得臨時帳號：

```bash
cat > orders-api.hcl <<'HCL'
path "database/creds/app-readonly" {
  capabilities = ["read"]
}
HCL
docker cp orders-api.hcl vault-dev:/tmp/orders-api.hcl
v policy write orders-api /tmp/orders-api.hcl

APP_TOKEN=$(v token create -policy=orders-api -ttl=15m -field=token)
app() { docker exec -e VAULT_ADDR=http://127.0.0.1:8200 -e VAULT_TOKEN="$APP_TOKEN" vault-dev vault "$@"; }

app read database/creds/app-readonly      # ✅ 取得 username、password、lease_id、lease_duration 1h
app kv get secret/anything                # ❌ 預期 permission denied
```

用臨時帳號連線，再撤銷 Lease：

```bash
# 將 <USER> 與 <PASS> 換成上一步取得的值
docker exec pg psql "postgresql://<USER>:<PASS>@localhost:5432/appdb" -c 'SELECT * FROM orders;'          # ✅ 可讀取
docker exec pg psql "postgresql://<USER>:<PASS>@localhost:5432/appdb" -c "INSERT INTO orders (item) VALUES ('x');"   # ❌ permission denied

v lease revoke -sync <LEASE_ID>   # -sync 等撤銷真的完成，失敗時會直接報錯
docker exec pg psql "postgresql://<USER>:<PASS>@localhost:5432/appdb" -c 'SELECT 1;'   # ❌ 帳號已被刪除，登入失敗
```

這就是動態機密的核心價值：每次取得的帳號都不同、只有讀取權限、一小時後自動消失，懷疑外洩時撤銷單一 Lease 即可，不必通知所有服務一起換密碼，在 .NET 這邊要注意動態帳號連 username 都會換，而 `NpgsqlDataSource` 的帳號是固定的，所以要在 Lease 到期前用新的帳號密碼重建一個 `NpgsqlDataSource` 再汰換舊的，如果只想輪替密碼，Vault 端改用 static role（帳號固定、定期換密碼），Npgsql 端搭配 `UsePeriodicPasswordProvider` 就夠了

**清理**

```bash
docker rm -f vault-dev pg
docker network rm vault-lab
rm -f orders-api.hcl
```

## 常見陷阱

- **設定類別整包印進日誌**：啟動時為了除錯把設定序列化輸出，連線字串就進了日誌系統，而日誌通常有更多人看得到
- **把讀 Secret 的權限給了 CI**：CI 只需要部署，不需要知道正式資料庫的密碼，執行 Migration 的帳號也該和應用程式的分開
- **備份忘了一起保護**：Secret Manager 管得很嚴，資料庫的備份檔卻放在大家都能讀的儲存桶，攻擊者會挑後者
- **以為 GitOps 可以放 base64**：GitOps 會把清單全部放進 Git，Kubernetes Secret 的 YAML 只是編碼不是加密，要放加密過的內容或只放參照，見 [GitOps 部署](/posts/gitops-deployment/)

## 自我檢查

**知識**

- 為什麼授予某個 ServiceAccount `list secrets` 權限，實際上比 `get` 單一 Secret 危險得多？
- 把服務帳號金鑰檔放在主機上，再用它去讀 Secret Manager，和直接把密碼放在主機上，差別在哪裡？
- Kubernetes Secret 已經開了 etcd 加密，為什麼 `kubectl get secret` 還是看得到明文？

**技能**

- 挑一個現有的 .NET 專案，把 `appsettings.json` 裡的密碼全部移到 user-secrets，並讓缺少設定時在啟動階段就失敗
- 在 Lab 2 的 PostgreSQL 用兩個帳號做一次完整輪替，過程中持續執行查詢，確認沒有任何一次連線失敗

**情境**

- 資安團隊通知你，某個服務的資料庫密碼被提交到公開的 GitHub Repo 已經三天，列出 1 小時內的處置步驟（撤銷、輪替、稽核日誌追查、Git 歷史清除），以及你的團隊目前在第幾階、要到哪一階才能讓這件事的影響縮到最小

## 重點整理

- **由輕到重**：user-secrets 與 CI 環境 Secret 是基本，雲端 Secret Manager 加工作負載身分是多數團隊的終點，Vault 留給動態帳號、跨雲與地端的需求
- **身分取代金鑰**：讓平台擔保工作負載是誰，不要為了讀機密再存一把金鑰
- **Kubernetes**：Secret 不是加密，要開 etcd 靜態加密（優先 KMS v2）、用 `resourceNames` 限縮讀取，以檔案掛載優先於環境變數
- **輪替**：兩個帳號輪流用，確認舊帳號沒有連線才停用，能定期換掉比藏得多深更重要

參考：[ASP.NET Core 開發階段的機密](https://learn.microsoft.com/en-us/aspnet/core/security/app-secrets)、[Azure Key Vault 設定來源](https://learn.microsoft.com/en-us/aspnet/core/security/key-vault-configuration)、[GKE Secret Manager 附加元件](https://docs.cloud.google.com/secret-manager/docs/secret-manager-managed-csi-component)、[Kubernetes RBAC](https://kubernetes.io/docs/reference/access-authn-authz/rbac/)、[Vault PostgreSQL Secrets Engine](https://developer.hashicorp.com/vault/docs/secrets/databases/postgresql)、[OpenBao](https://openbao.org/)

身分、傳輸、機密都有了去處，剩下的漏洞在應用程式與容器本身，[下一篇](/posts/devsecops-container-security/)談怎麼把檢查放進每天的交付流程
