---
title: Kubernetes 叢集管理實戰：Control Plane、核心資源、網路路由與儲存
description: "從 Control Plane 與 Worker Node 的分工、一次 kubectl apply 的完整旅程，到 Pod 的 Probe 與優雅終止、Deployment 與 StatefulSet、Service 與 Ingress 與 Gateway API、NetworkPolicy、ConfigMap 與 Secret 與 PVC，需不需要自己架叢集、多環境的 YAML 用純 YAML 或 Kustomize 或 Helm 管，最後用 k3s 做一輪串起所有概念的 Lab"
pubDate: 2026-11-06
tags: [kubernetes, devops, container, infrastructure]
series: architect-handbook
draft: true
seriesOrder: 12
---

主機一多，「哪個容器跑在哪台機器」、「機器掛了容器搬去哪」、「流量導到哪些副本」就不能再靠人工決定，Kubernetes 把這些決策自動化：你宣告「我要 5 個副本、每個 0.5 核 CPU」，剩下的由叢集持續維持，代價是叢集本身也要有人維運，三五台主機不一定划算（怎麼判斷見下方[需不需要自己架 K8s](#when需不需要自己架-k8s)），Henry 是從 .NET 服務被丟進 K8s 開始碰它的，所以這篇會多留意 ASP.NET Core 那一側要配合的地方

## What：叢集架構

Kubernetes 是一套**宣告式**系統：你只描述期望狀態（Desired State），各個 Controller 不斷比對實際狀態並修正，這個「觀察、比對、修正」的無限迴圈叫 **Reconcile Loop**，是理解 K8s 一切行為的鑰匙，對照命令式的「建立 3 個容器」做完就結束、壞了沒人管，宣告式的「我要 3 個副本」會在容器掛掉或 Node 掛掉時自動補回

<figure class="diagram" tabindex="0">
  <img src="/diagrams/kubernetes-cluster/architecture.svg" alt="Kubernetes 架構：使用者與 CI 透過 kubectl 連到 Control Plane 的 kube-apiserver，apiserver 是唯一讀寫 etcd 的元件，scheduler、controller-manager、cloud-controller-manager 都只和 apiserver 溝通，Worker Node 上的 kubelet 與 kube-proxy 也只連 apiserver，kubelet 透過 CRI 讓 containerd 啟動 Pod" width="600" height="404" loading="lazy" decoding="async">
  <figcaption>所有元件都只和 API Server 說話，彼此之間沒有直接呼叫</figcaption>
</figure>

**Control Plane**

| 元件 | 職責 | 維運重點 |
| --- | --- | --- |
| kube-apiserver | 所有請求的唯一入口：認證、授權、Admission、寫入 etcd，並提供 Watch | 無狀態，可水平擴展放在 LB 後面，也是稽核日誌的來源 |
| etcd | 以 Raft 保存整個叢集狀態的分散式 Key-Value 資料庫 | 奇數節點、低延遲磁碟、**定期備份**，只有 API Server 能直接存取 |
| kube-scheduler | 監看尚未指派 Node 的 Pod，經 Filter 與 Score 選出最適合的 Node | 規則來自 requests、nodeSelector、Affinity、Taints / Tolerations、Topology Spread |
| kube-controller-manager | 執行數十個 Controller（Deployment、ReplicaSet、Node、Job、EndpointSlice…） | 同時只有一個 Leader 實際工作 |
| cloud-controller-manager | 與雲端整合：建 LoadBalancer、管 Node 生命週期、路由 | 自建機房可用 MetalLB 等取代 LoadBalancer 功能 |

**Worker Node**

| 元件 | 職責 |
| --- | --- |
| kubelet | 每台 Node 的代理人：接收分派到本機的 Pod，透過 CRI 呼叫 Container Runtime 建容器、執行 Probe、回報狀態 |
| Container Runtime | 真正建立容器的程式（containerd、CRI-O），1.24 已移除 dockershim，不再直接用 Docker Engine，但 Docker 建的映像檔完全相容 |
| kube-proxy | 監看 Service 與 EndpointSlice，在每台 Node 寫入 iptables 或 nftables 轉發規則（IPVS 模式已在 1.35 棄用），部分 eBPF CNI（如 Cilium）可完全取代它 |
| CNI Plugin | 為 Pod 配置網路介面與 IP、打通跨 Node 的 Pod 網路（Flannel、Calico、Cilium） |
| CSI Driver | 讓 K8s 能掛載各種儲存（雲端磁碟、NFS、Ceph） |

**etcd：叢集的心臟**

- **Quorum**：寫入需要過半節點同意，3 節點容忍 1 台故障、5 節點容忍 2 台，4 節點仍只容忍 1 台，所以永遠用奇數
- **對磁碟延遲極度敏感**：每次寫入都要 fsync，放 SSD，並避免和高 I/O 服務共用磁碟
- **備份就是叢集的保命符**：

```bash
# 在 Control Plane 節點上執行（kubeadm 叢集的預設憑證路徑）
sudo ETCDCTL_API=3 etcdctl snapshot save /var/backups/etcd-$(date +%F).db \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key

# 檢查快照
sudo etcdutl snapshot status /var/backups/etcd-$(date +%F).db -w table
```

> etcd 快照備份的是「叢集狀態」，不是「應用資料」，PVC 裡的資料庫內容要另外備份（Volume Snapshot、Velero 或應用層備份，PostgreSQL 的做法見 [高可用與災難復原](/posts/postgresql-ha-dr/)），另外 etcd 內含所有 Secret，備份檔本身必須加密並嚴格控管存取

## When：需不需要自己架 K8s

上面那兩張元件表，選自建就全部是你的工作，選託管則只剩一部分，先看清楚哪些責任會落在自己身上：

| 選項 | 自己要負責 | 適合 |
| --- | --- | --- |
| 單機 Docker Compose | 主機更新、備份，主機故障就是停機 | 一兩台主機、可以接受短暫停機的內部系統 |
| 託管容器服務（Cloud Run、ECS 搭配 Fargate、Azure Container Apps） | 映像檔、資源與擴縮設定、對外依賴 | 無狀態的 HTTP API 與背景工作，團隊沒有人專職維運平台 |
| 託管 K8s（GKE、EKS、AKS） | 工作負載、RBAC、NetworkPolicy、升級時程，節點歸誰管看模式 | 服務多、需要 Operator 或 DaemonSet、想保留跨雲的 YAML |
| 自建 K8s（k3s、RKE2、kubeadm） | 全部：etcd 備份與還原、憑證、升級、儲存、負載平衡 | 資料必須留在自己的機房，而且有人能處理控制平面故障 |

從上往下，選第一個能滿足需求的，說不出「Compose 或託管容器服務少了哪個功能」時，多半還不需要 K8s，需要 K8s 時先選託管，GKE 這類服務會接手 API Server 與 etcd 的可用性與修補（見 [GKE 的責任分工](https://cloud.google.com/kubernetes-engine/docs/concepts/shared-responsibility)），自建要另外確認兩件事：etcd 半夜壞掉時誰會還原，以及誰負責[每年至少一次的版本升級](/posts/kubernetes-day-2/)

> 從 Compose 起步不會白做：映像檔、健康檢查、環境變數注入這些功夫都能直接沿用（見 [Docker 容器化實戰](/posts/docker-containerization/)），之後要換的是描述部署的那份 YAML

## How：一次 kubectl apply 的旅程

1. `kubectl` 以 HTTPS 加憑證或 Token 把 Deployment 送給 API Server，API Server 依序做認證、RBAC 授權、Mutating Admission、Schema 驗證、Validating Admission，通過後寫入 etcd
2. Controller Manager Watch 到新 Deployment，建立 ReplicaSet，ReplicaSet Controller 再建立 3 個 Pod，此時 Pod 還沒有指派 Node
3. Scheduler Watch 到待排程的 Pod，Filter 與 Score 之後把結果寫入 `nodeName`
4. 目標 Node 的 kubelet Watch 到指派給自己的 Pod，透過 CRI 拉映像檔、建容器，CNI 配置 Pod IP，最後回報 Running 與 Ready

三個觀察重點：

- **所有元件只和 API Server 溝通**，彼此之間沒有直接呼叫，而是透過 Watch 事件串起整個流程
- **Admission 階段可以「改寫」或「拒絕」請求**：例如自動注入 Sidecar、補預設值，或由 Pod Security Admission 擋下特權容器
- **Scheduler 只寫入 `nodeName`**，它自己不會建立任何容器

## How：Pod 的生命週期

| Pod Phase | 意義 |
| --- | --- |
| Pending | 已被接受，但還沒排程成功，或映像檔仍在下載 |
| Running | 已綁定 Node，至少一個容器正在執行（或正在啟動、重啟） |
| Succeeded | 所有容器正常結束且不會重啟（Job 常見） |
| Failed | 所有容器已結束，且至少一個以非 0 結束 |
| Unknown | 無法取得狀態，通常是 Node 失聯 |

容器本身有 `Waiting`、`Running`、`Terminated` 三種狀態，**`CrashLoopBackOff` 不是 Phase**，而是容器反覆啟動失敗時 Waiting 狀態的 Reason，kubelet 以指數退避（最長 5 分鐘）延後重啟

**Init Container 與原生 Sidecar**

- **Init Container**：在主容器啟動前依序執行、必須成功結束，適合等待依賴的服務、下載設定，資料庫 Migration 不要放這裡，因為每個 Pod 啟動都會各跑一次，多副本時會重複甚至同時執行，應該用獨立的 Pipeline Job 跑（見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)）
- **原生 Sidecar**：在 `initContainers` 設 `restartPolicy: Always`，它會在主容器之前啟動、與主容器並行、在主容器結束後才被終止，1.29 起預設啟用、1.33 GA，解決了過去 Sidecar（Log 收集、Service Mesh Proxy）啟動與關閉順序不可控、讓 Job 無法結束的問題

```yaml
spec:
  initContainers:
    - name: log-shipper
      image: fluent/fluent-bit:3.1
      restartPolicy: Always        # 這行讓它成為原生 Sidecar
  containers:
    - name: app
      image: myapp:1.0
```

**三種 Probe**

| Probe | 失敗時的後果 | 適合檢查什麼 |
| --- | --- | --- |
| startupProbe | 成功前暫停另外兩種 Probe，超過門檻視為啟動失敗並重啟容器 | 啟動很慢的應用（Java、大型模型載入） |
| livenessProbe | **重啟容器** | 程式是否卡死、是否還能回應 |
| readinessProbe | **不接 Service 流量**（在 EndpointSlice 標為未就緒），但不重啟 | 這個 Pod 是否已準備好服務（快取載入完、必要的依賴可用） |

```yaml
containers:
  - name: api
    image: myapi:1.4.2
    ports:
      - containerPort: 8080
    startupProbe:
      httpGet: { path: /healthz, port: 8080 }
      failureThreshold: 30
      periodSeconds: 2          # 最多給 60 秒啟動
    livenessProbe:
      httpGet: { path: /healthz, port: 8080 }
      periodSeconds: 10
      failureThreshold: 3
    readinessProbe:
      httpGet: { path: /ready, port: 8080 }
      periodSeconds: 5
      failureThreshold: 6       # 連續失敗約 30 秒才停止接流量，容忍依賴短暫抖動
```

> livenessProbe 千萬不要檢查外部依賴（資料庫、下游 API），資料庫短暫抖動時，所有 Pod 會同時被判定死亡並一起重啟，把一次小故障放大成全站中斷，readinessProbe 檢查所有副本共用的資料庫也有類似風險：所有 Pod 同時變成未就緒，Service 就沒有任何可用後端，所以只檢查「少了它這個 Pod 就完全無法服務」的依賴，並放寬 `failureThreshold`，其餘由應用以逾時、熔斷器與降級處理

ASP.NET Core 的 Health Checks 剛好對得上這個分工，用 tag 把「活著」和「準備好」分成兩個端點，這裡假設每個請求都要用到資料庫，才把它放進 `/ready`：

```cs
builder.Services.AddHealthChecks()
    .AddCheck("self", () => HealthCheckResult.Healthy(), tags: ["live"])
    .AddNpgSql(connectionString, tags: ["ready"]);   // 需要 AspNetCore.HealthChecks.NpgSql 套件

app.MapHealthChecks("/healthz", new() { Predicate = r => r.Tags.Contains("live") });
app.MapHealthChecks("/ready",   new() { Predicate = r => r.Tags.Contains("ready") });
```

**優雅終止**

Pod 被刪除時，API Server 把它標成 Terminating（開始計算 `terminationGracePeriodSeconds`，預設 30 秒），**同時**做兩件事：在 EndpointSlice 把它標為終止中、不再導入新流量，以及通知 kubelet 執行 preStop Hook 並送出 SIGTERM，容器處理完進行中的請求後自行結束，寬限期到了還沒結束就 SIGKILL

關鍵是「停止導入流量」與「送 SIGTERM」是**同時發生**的，各節點更新轉發規則需要一點時間，應用若收到 SIGTERM 立刻退出，仍會有少量請求被導到已關閉的 Pod 而出現 502，常見作法是加一個短暫的 preStop 等待：

```yaml
spec:
  terminationGracePeriodSeconds: 45
  containers:
    - name: api
      lifecycle:
        preStop:
          sleep:
            seconds: 10
```

`sleep` 動作由 kubelet 執行（1.30 起預設啟用、1.34 GA），不需要映像檔裡有任何工具，舊文章常見的 `exec` 加 `sh -c "sleep 10"` 是在容器內執行，chiseled 這類沒有 shell 的映像檔會直接失敗，等於完全沒有等待

應用本身也要正確處理 SIGTERM，並確保主程式是 PID 1 或用 `exec` 啟動，否則訊號傳不進去（Dockerfile 寫法見 [Docker 容器化實戰](/posts/docker-containerization/)），.NET 的 Generic Host 預設就會接 SIGTERM 觸發關閉，要注意的是關閉逾時：

```cs
builder.Services.Configure<HostOptions>(o => o.ShutdownTimeout = TimeSpan.FromSeconds(30));
// 必須小於 terminationGracePeriodSeconds，扣掉 preStop 的等待時間
```

**requests、limits 與 QoS**

| 設定 | 影響 |
| --- | --- |
| `requests` | **排程依據**：Scheduler 只會把 Pod 放到剩餘可分配資源大於等於 requests 的 Node |
| `limits.cpu` | 超過時被 CFS **節流**，程式變慢但不會被殺 |
| `limits.memory` | 超過時被核心 **OOM Kill**，容器以 exit code 137 結束、顯示 `OOMKilled` |

| QoS 等級 | 條件 | Node 資源不足時 |
| --- | --- | --- |
| Guaranteed | 每個容器 CPU 與記憶體的 requests 等於 limits | 通常最後才被驅逐 |
| Burstable | 至少一個容器有設 requests 或 limits，但不符合 Guaranteed | 超用 requests 時優先被驅逐 |
| BestEffort | 完全沒設定 | **通常最先被驅逐** |

kubelet 其實不看 QoS 等級，而是依序比較「用量是否超過 requests」、Pod Priority、「超用多少」，上表是這個排序通常會有的結果

```yaml
resources:
  requests:
    cpu: "250m"        # 0.25 核
    memory: "256Mi"
  limits:
    memory: "512Mi"    # 記憶體一定要設上限
```

**記憶體一定要設 limits**，避免單一 Pod 吃光整台 Node，CPU limits 則依團隊策略取捨，過低的 CPU limits 常造成延遲尖峰卻難以察覺，可以用 LimitRange 為 Namespace 設預設值、ResourceQuota 限制總量，requests 也是自動擴縮的計算基準，設得太高或太低都會讓 HPA 判斷錯誤，算法見 [Kubernetes 維運](/posts/kubernetes-day-2/)，.NET 執行階段會讀 cgroup 的記憶體上限來決定 GC heap 大小，所以 limits 設太低時除了 OOMKilled，還會讓 GC 變得更頻繁

## How：選對工作負載控制器

| 控制器 | Pod 身分 | 典型用途 | 關鍵特性 |
| --- | --- | --- | --- |
| Deployment | 隨機名稱、可互換 | Web、API 等無狀態服務 | 滾動更新、一鍵回滾 |
| StatefulSet | 固定序號（`db-0`、`db-1`） | 資料庫、Kafka、etcd | 穩定網路身分、每個 Pod 專屬 PVC、依序啟動與終止 |
| DaemonSet | 每台 Node 一個 | Log Agent、Node Exporter、CNI、儲存驅動 | 新 Node 加入時自動部署 |
| Job | 執行到成功為止 | 資料遷移、批次運算 | `completions`、`parallelism`、`backoffLimit` |
| CronJob | 依排程建立 Job | 定期報表、備份、清理 | `schedule`、`concurrencyPolicy`、`timeZone` |

**Deployment：滾動更新與回滾**

Deployment 管理 ReplicaSet，ReplicaSet 再管理 Pod，每次修改 Pod 範本（例如換映像檔）都會產生新的 ReplicaSet，舊的保留下來作為回滾依據：

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 4
  revisionHistoryLimit: 10        # 保留多少個舊 ReplicaSet 供回滾
  minReadySeconds: 10             # Ready 後需穩定多久才算可用
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1                 # 更新期間最多多出幾個 Pod（預設 25%）
      maxUnavailable: 0           # 更新期間最多幾個不可用（預設 25%）
  selector:
    matchLabels: { app: api }
  template:
    metadata:
      labels: { app: api }
    spec:
      containers:
        - name: api
          image: myapi:1.4.2
```

```bash
kubectl set image deployment/api api=myapi:1.4.3   # 觸發滾動更新，只適合 Lab，原因見下方
kubectl rollout status deployment/api              # 等待完成
kubectl rollout history deployment/api             # 版本歷史
kubectl rollout undo deployment/api                # 回到上一版
kubectl rollout undo deployment/api --to-revision=3
kubectl rollout restart deployment/api             # 不改設定、逐一重建 Pod
```

`maxUnavailable: 0` 加 `maxSurge: 1` 是最保守的零停機**發布**設定：永遠先起一個新 Pod、等它 Ready 才砍一個舊 Pod，前提是 readinessProbe 必須正確，否則「新 Pod 還沒準備好就接流量」依然會出錯，這兩個值只管發布，節點維護時的驅逐不看它們，要另外設 [PodDisruptionBudget](/posts/kubernetes-day-2/)，藍綠與金絲雀等進階發布策略見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

> `kubectl set image` 只改叢集裡的物件，Git 裡的 YAML 還是舊版，下一次有人 `kubectl apply` 就會把映像檔改回去，正式環境應該改 YAML，再由 Pipeline 套用，`rollout undo` 同理，救急之後要把 Git 補成一致

**StatefulSet：有狀態服務的穩定身分**

```yaml
apiVersion: v1
kind: Service
metadata:
  name: db
spec:
  clusterIP: None                 # Headless Service：不分配虛擬 IP
  selector: { app: db }
  ports:
    - port: 5432
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db
  replicas: 3
  selector:
    matchLabels: { app: db }
  template:
    metadata:
      labels: { app: db }
    spec:
      containers:
        - name: postgres
          image: postgres:17
          env:
            - name: POSTGRES_PASSWORD   # 沒有設定時容器會拒絕啟動
              valueFrom:
                secretKeyRef: { name: db-secret, key: password }   # 需先建立這個 Secret
            - name: PGDATA              # 磁碟根目錄可能有 lost+found，initdb 會拒絕使用，所以放子目錄
              value: /var/lib/postgresql/data/pgdata
          volumeMounts:
            - name: data
              mountPath: /var/lib/postgresql/data
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        accessModes: ["ReadWriteOnce"]
        resources:
          requests:
            storage: 20Gi
```

- **穩定名稱**：Pod 固定叫 `db-0`、`db-1`、`db-2`，重建後名字不變
- **穩定 DNS**：搭配 Headless Service，每個 Pod 有自己的 DNS 名稱 `db-0.db.<namespace>.svc.cluster.local`，應用可以明確連到主節點
- **專屬儲存**：`volumeClaimTemplates` 為每個 Pod 建各自的 PVC（`data-db-0`…），Pod 被重建到別的 Node 也會掛回同一個 PVC
- **有序操作**：預設依序建立（0、1、2）、反序終止

> StatefulSet 不會幫你做資料複製與 Failover，它只保證身分與儲存穩定，主從複製、選主、自動切換仍需 Patroni 這類高可用管理程式，或 CloudNativePG 這類 Operator（它不用 StatefulSet，自己管理 Pod 與 PVC），另外刪除 StatefulSet 或縮減副本時，PVC 預設會保留避免誤刪資料，可用 `persistentVolumeClaimRetentionPolicy` 調整

**DaemonSet 與 CronJob**

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: node-exporter
  namespace: monitoring
spec:
  selector:
    matchLabels: { app: node-exporter }
  template:
    metadata:
      labels: { app: node-exporter }
    spec:
      tolerations:
        - operator: Exists          # 連帶有 Taint 的 Node（含 Control Plane）也部署
      hostNetwork: true             # 沒有這幾項，量到的會是容器自己的網路與檔案系統
      hostPID: true
      containers:
        - name: node-exporter
          image: quay.io/prometheus/node-exporter:v1.8.2
          args: ["--path.rootfs=/host"]
          ports:
            - containerPort: 9100
          volumeMounts:
            - { name: root, mountPath: /host, readOnly: true, mountPropagation: HostToContainer }
      volumes:
        - name: root
          hostPath: { path: / }
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-report
spec:
  schedule: "0 2 * * *"
  timeZone: "Asia/Taipei"           # 未設定時依 kube-controller-manager 的時區
  concurrencyPolicy: Forbid         # 上一次還沒跑完就跳過這次
  startingDeadlineSeconds: 600
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 3
  jobTemplate:
    spec:
      backoffLimit: 2               # 失敗重試次數
      activeDeadlineSeconds: 3600   # 最長執行時間
      ttlSecondsAfterFinished: 86400
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: report
              image: myorg/report:2.1
              args: ["--date", "yesterday"]
```

和 Linux 的 Cron 加 `flock` 相比，`concurrencyPolicy: Forbid` 直接解決任務重疊問題（Linux 那一側的做法見 [Linux 系統與 CLI 自動化](/posts/linux-cli-automation/)），執行紀錄與日誌也都能用 kubectl 查詢

## How：網路與路由

K8s 網路模型有三條規則：每個 Pod 有自己獨立的 IP、所有 Pod 不經 NAT 就能直接互通（不論是否在同一台 Node）、Node 上的代理程式能和該 Node 上所有 Pod 通訊，這些由 CNI Plugin 實作，但 Pod 會隨時被重建、IP 會變，所以需要 **Service** 提供穩定的存取點

| 類型 | 存取方式 | 實作原理 | 用途 |
| --- | --- | --- | --- |
| ClusterIP（預設） | 叢集內的虛擬 IP 加 DNS 名稱 | kube-proxy 在每台 Node 寫 DNAT 規則，把 VIP 轉到後端 Pod IP | 服務間內部呼叫 |
| NodePort | 每台 Node 的 IP 加固定 Port（預設 30000 到 32767） | 在 ClusterIP 之上多開 Node Port 再 DNAT | 測試、搭配外部 LB |
| LoadBalancer | 雲端 LB 的外部 IP | 在 NodePort 之上，由 cloud-controller-manager 建雲端 LB | 對外公開服務 |
| ExternalName | 回傳 CNAME | 純 DNS，不做轉發 | 把外部服務包裝成叢集內名稱 |
| Headless（`clusterIP: None`） | DNS 直接回傳所有 Pod IP | 不經 kube-proxy | StatefulSet、客戶端自行負載平衡 |

外部流量的路徑是：雲端 LoadBalancer、任一 Node 的 NodePort、Service ClusterIP（kube-proxy DNAT）、再分到後端各個 Pod，Service 透過 `selector` 找到帶有對應 Label 的 Pod，EndpointSlice 會記錄每個 Pod 的 ready 狀態，**只有 readinessProbe 通過的 Pod** 才接收流量，這就是 DNAT 的同一套機制（原理見 [網路基石與通訊協定](/posts/network-protocols-http/)），所以 Service 的 ClusterIP `ping` 不通但 `curl` 連得上，因為它只是對特定 Port 的轉發規則，不是真的網卡

- **kube-proxy 模式**：傳統 `iptables` 模式在 Service 很多時規則更新變慢，`nftables` 模式在較新版本（1.33 起）已 GA，更新效能更好，`ipvs` 模式則在 1.35 棄用、預計 1.43 移除，新叢集不要再選，Cilium 等 eBPF CNI 則可完全取代 kube-proxy
- **`externalTrafficPolicy: Local`**：只把流量送給本機上的 Pod，可保留客戶端真實 IP，代價是流量可能分佈不均
- **叢集 DNS**：CoreDNS 為每個 Service 提供 `<service>.<namespace>.svc.cluster.local` 名稱，`ndots:5` 造成的大量無效查詢見 [DNS 完整技術手冊](/posts/dns-handbook/)

**Ingress 與 Gateway API**

Service 是 L4，不能依 Host 或 Path 分流，也不處理 TLS，**Ingress** 是 L7 路由規則，但它只是一份設定，必須有 **Ingress Controller**（Traefik、HAProxy、各雲端的 LB Controller 等）讀取並實際處理流量：

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt   # 需先安裝 cert-manager 並建立這個 ClusterIssuer
spec:
  ingressClassName: traefik
  tls:
    - hosts: ["app.example.com"]
      secretName: app-example-tls     # 由 cert-manager 自動簽發
  rules:
    - host: app.example.com
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend:
              service: { name: api, port: { number: 80 } }
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
```

Ingress 的規格很陽春，進階功能（權重分流、Header 比對、改寫）只能靠各家 Controller 自訂的 Annotation，設定無法移植，**Gateway API**（v1.0 於 2023 年 GA）是官方的後繼標準，它不是 Kubernetes 內建資源，要先安裝 CRD 與支援它的 Controller，並把職責拆給不同角色：

| 資源 | 負責角色 | 說明 |
| --- | --- | --- |
| GatewayClass | 平台、基礎設施團隊 | 宣告使用哪一種實作（類似 IngressClass） |
| Gateway | 叢集維運團隊 | 實際的入口：監聽 Port、TLS 憑證、允許哪些 Namespace 掛路由 |
| HTTPRoute / GRPCRoute | 應用團隊 | 路由規則：Host、Path、Header 比對、權重分流 |

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: api-canary
spec:
  parentRefs:
    - name: public-gateway
  hostnames: ["api.example.com"]
  rules:
    - backendRefs:
        - name: api-v1
          port: 80
          weight: 90
        - name: api-v2           # 10% 流量給新版本：原生支援金絲雀發布
          port: 80
          weight: 10
```

> ingress-nginx 已退役：Kubernetes 社群在 2025 年 11 月宣布社群維護的 ingress-nginx 專案退役，盡力維護期至 2026 年 3 月為止，此後不再釋出新版本與安全修補，仍在使用的團隊應規劃遷移，或直接轉向 Gateway API 實作，注意這指的是 `kubernetes/ingress-nginx`，與 NGINX 官方的商業或開源 Controller 是不同專案

## How：NetworkPolicy，Pod 之間的防火牆

沒有任何 NetworkPolicy 時，**任何 Pod 都能連到叢集內任何 Pod**，只要有一個 Pod 被某個 Policy 選中（`podSelector`），該方向（Ingress 或 Egress）就變成「只允許 Policy 明確列出的流量」，多個 Policy 之間是**聯集**，沒有「deny 規則」這回事

> NetworkPolicy 需要 CNI 支援才會生效，Calico、Cilium 等會實際執行規則，單純的 Flannel 不支援，YAML 能成功建立卻完全沒效果，這是最危險的「假安全」，k3s 內建了 NetworkPolicy Controller，所以本文 Lab 可以直接驗證

從 default-deny 開始，再逐一放行：

```yaml
# 1. Namespace 內所有 Pod：預設拒絕所有進入流量
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-ingress
  namespace: shop
spec:
  podSelector: {}
  policyTypes: ["Ingress"]
---
# 2. 只允許 frontend 連到 api 的 8080
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-frontend-to-api
  namespace: shop
spec:
  podSelector:
    matchLabels: { app: api }
  policyTypes: ["Ingress"]
  ingress:
    - from:
        - podSelector:
            matchLabels: { app: frontend }
      ports:
        - protocol: TCP
          port: 8080
```

- 若也對 Egress 設 default-deny，**記得放行 DNS**（到 `kube-system` 的 CoreDNS，UDP 與 TCP 53），否則所有服務名稱都解析不了
- Ingress Controller 通常在其他 Namespace，要用 `namespaceSelector` 放行，否則外部流量會被擋下
- `namespaceSelector` 可搭配每個 Namespace 自動帶有的 Label `kubernetes.io/metadata.name: <namespace>`

## How：配置與儲存

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: api-config
data:
  LOG_LEVEL: info
  app.yaml: |
    cache:
      ttl: 300
---
apiVersion: v1
kind: Secret
metadata:
  name: api-secret
type: Opaque
stringData:                         # 寫明文，API Server 存成 Base64
  DB_PASSWORD: change-me
---
# 在 Pod 中使用
spec:
  containers:
    - name: api
      envFrom:
        - configMapRef: { name: api-config }
      env:
        - name: DB_PASSWORD
          valueFrom:
            secretKeyRef: { name: api-secret, key: DB_PASSWORD }
      volumeMounts:
        - name: config
          mountPath: /etc/api
          readOnly: true
  volumes:
    - name: config
      configMap: { name: api-config }
```

| 使用方式 | 更新 ConfigMap 後 | 適用情境 |
| --- | --- | --- |
| 環境變數（`env`、`envFrom`） | **不會更新**，需重啟 Pod | 簡單設定值 |
| Volume 掛載 | kubelet 一段時間後同步檔案內容（`subPath` 掛載除外） | 設定檔、支援熱重載的應用 |

.NET 這邊有個小對應：環境變數用雙底線表示巢狀，`ConnectionStrings__Default` 會被 `IConfiguration` 讀成 `ConnectionStrings:Default`，所以 Secret 與 ConfigMap 不必改程式就能蓋掉 `appsettings.json` 的值

> Secret 只是 Base64 編碼，不是加密，任何能讀取該 Secret 的人（或能在 Namespace 建立 Pod 的人）都能取得明文，最少要做到：用 RBAC 嚴格限制 `get` 與 `list` secrets 的權限、在 API Server 啟用 etcd 靜態加密（EncryptionConfiguration）、不要把 Secret YAML 提交到 Git，進階做法是整合 Vault 或 External Secrets Operator，見[機密管理](/posts/secrets-management/)

不會變動的設定可以加 `immutable: true`，防止誤改，也降低 API Server 的 Watch 負擔

**PV、PVC 與 StorageClass**

- **PV（PersistentVolume）**：叢集中的一塊實際儲存資源，可由管理員手動建立，或由 StorageClass 動態佈建
- **PVC（PersistentVolumeClaim）**：應用對儲存的申請單，只描述需求（容量、存取模式），不關心底層是什麼
- **StorageClass**：定義「怎麼建立 PV」，例如雲端磁碟類型、IOPS、回收策略

Pod 引用 PVC，PVC 向 StorageClass 申請，StorageClass 透過 CSI Driver 建出磁碟（PV）並綁定

```yaml
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: fast-ssd
provisioner: ebs.csi.aws.com          # 依環境替換為對應的 CSI Driver
parameters:
  type: gp3
reclaimPolicy: Retain
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
```

| 設定 | 選項 | 說明 |
| --- | --- | --- |
| accessModes | `ReadWriteOnce`（RWO） | 同一時間只能被一台 Node 以讀寫掛載，區塊儲存多半只支援這個 |
| | `ReadWriteOncePod`（RWOP） | 只能被單一 Pod 掛載（1.29 GA），比 RWO 更嚴格 |
| | `ReadOnlyMany`（ROX）/ `ReadWriteMany`（RWX） | 多 Node 同時掛載，需要 NFS、CephFS、雲端檔案儲存等支援 |
| reclaimPolicy | `Delete` | PVC 刪除時連底層磁碟一起刪（動態佈建的預設值） |
| | `Retain` | PVC 刪除後保留 PV 與資料，需人工清理，**正式環境的資料庫建議使用** |
| volumeBindingMode | `Immediate` | PVC 建立時立刻佈建 PV |
| | `WaitForFirstConsumer` | 等 Pod 排程後才佈建，確保磁碟建在 Pod 所在的可用區 |

> 多可用區叢集的經典陷阱：使用 `Immediate` 時，磁碟可能先建在 Zone A，而 Pod 因為資源或 Affinity 被排到 Zone B，結果 Pod 永遠卡在 Pending（雲端區塊磁碟無法跨 Zone 掛載），多 Zone 環境一律用 `WaitForFirstConsumer`

## How：多環境的 YAML 管理

測試與正式環境的 YAML 九成相同，差在副本數、網域、資源與映像檔，複製兩份各自改，幾個月後就沒人說得出兩邊差在哪，三種管法：

| 做法 | 差異怎麼表達 | 優點 | 代價 |
| --- | --- | --- | --- |
| 純 YAML | 每個環境一份 | 沒有額外工具，看到的就是套用的 | 重複，改一處要記得改每一份 |
| Kustomize | 共用 base，overlay 只寫差異 | 內建在 `kubectl apply -k`，檔案仍是合法 YAML | 沒有迴圈與條件判斷 |
| Helm | 範本加上每個環境的 values | 可參數化、能打包版本給別人安裝，有 release 紀錄 | 範本是文字拼接，縮排與引號容易出錯 |

怎麼選：只有一個環境就用純 YAML，自家服務要部署到兩個以上的環境用 Kustomize，安裝別人的軟體（Ingress Controller、Prometheus）或要把服務包給其他團隊裝才用 Helm，兩者可以並存

Kustomize 的目錄與正式環境的 overlay 長這樣：

```text
deploy/
├── base/
│   ├── kustomization.yaml      # resources: [deployment.yaml, service.yaml]
│   ├── deployment.yaml         # 容器的 image 寫 api，由 overlay 換成真正的位址
│   └── service.yaml
└── overlays/
    ├── staging/kustomization.yaml
    └── production/kustomization.yaml
```

```yaml
# deploy/overlays/production/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: shop-production
resources:
  - ../../base
images:
  - name: api                               # 對應 base 裡的 image: api
    newName: ghcr.io/my-org/shop-api
    digest: sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
configMapGenerator:
  - name: api-config                        # 產生的名稱會帶內容雜湊，引用處自動跟著改
    literals:
      - LOG_LEVEL=Warning
patches:
  - target: { kind: Deployment, name: api }
    patch: |
      - op: replace                         # base 已經寫了 replicas 才能用 replace
        path: /spec/replicas
        value: 4
```

```bash
kubectl kustomize deploy/overlays/production       # 只印出結果，不套用
kubectl diff -k deploy/overlays/production         # 和叢集現況比對
kubectl apply -k deploy/overlays/production
```

`configMapGenerator` 順便解掉上一節「改 ConfigMap 不會更新環境變數」的問題：內容一變名稱就變，Deployment 的 Pod 範本跟著變，自動觸發滾動更新，誰來執行最後那行 `apply`，是 Pipeline 還是叢集裡的 Argo CD，見 [GitOps 部署](/posts/gitops-deployment/)

## How：排錯工具箱

| 症狀 | 第一個指令 | 常見原因 |
| --- | --- | --- |
| Pod 卡在 `Pending` | `kubectl describe pod <pod>` 看 Events | `Insufficient cpu/memory`、PVC 未綁定、Taint 沒有對應 Toleration、Affinity 無法滿足 |
| `ErrImagePull` / `ImagePullBackOff` | `kubectl describe pod <pod>` | 映像檔 Tag 打錯、私有 Registry 缺 `imagePullSecrets`、Registry 限流 |
| `CrashLoopBackOff` | `kubectl logs <pod> --previous` | 程式啟動即崩潰、設定或 Secret 缺漏、livenessProbe 太嚴格 |
| `OOMKilled`（exit code 137） | `kubectl describe pod <pod>` 看 Last State | 記憶體 limits 太低或記憶體洩漏 |
| Running 但 `READY 0/1` | `kubectl describe pod <pod>` 看 Probe 失敗訊息 | readinessProbe 路徑或 Port 錯誤、依賴的服務未就緒 |
| Service 連不到 | `kubectl get endpointslices -l kubernetes.io/service-name=<svc> -o yaml` 看 `conditions.ready`（預設輸出連未就緒的 IP 也會列） | `selector` 與 Pod Label 不符、Pod 沒有 Ready、`targetPort` 錯誤 |
| 滾動更新期間零星 502 | 檢查 preStop 與 readinessProbe | 終止時沒等轉發規則更新、應用沒處理 SIGTERM |
| Node `NotReady` | 到該 Node 執行 `journalctl -u kubelet -n 200`（k3s 改看 `k3s` 或 `k3s-agent`，RKE2 看 `rke2-server` 或 `rke2-agent`） | kubelet 停止、磁碟或記憶體壓力、Container Runtime 異常、憑證過期 |

```bash
kubectl get pods -o wide                               # 看 Pod 在哪台 Node、Pod IP
kubectl describe pod <pod>                             # 事件、Probe、重啟原因：排錯第一步
kubectl logs <pod> -c <container> --previous           # 上一次崩潰前的日誌
kubectl logs deploy/api -f --since=10m                 # 追蹤 Deployment 底下某個 Pod 的日誌
kubectl get events -n <ns> --sort-by=.lastTimestamp    # 依時間排序的事件
kubectl top nodes && kubectl top pods -n <ns>          # 需要 metrics-server
kubectl exec -it <pod> -- sh                           # 進入容器
kubectl debug -it <pod> --image=busybox:1.36 --target=<container>   # 對沒有 shell 的精簡映像掛臨時除錯容器
kubectl port-forward svc/api 8080:80                   # 繞過 Ingress，直接從本機測試 Service
kubectl get pod <pod> -o yaml                          # 看 API Server 實際保存的完整規格（含預設值）
kubectl explain deployment.spec.strategy               # 查欄位說明，不必翻文件
kubectl auth can-i list secrets -n shop --as=system:serviceaccount:shop:default   # 驗證 RBAC 權限
```

排錯順序建議：**Events、日誌、資源規格、網路**，很多 Pod 問題在 `kubectl describe` 最下方的 Events 就能找到答案，用 chiseled 映像檔（沒有 shell）時，`kubectl debug` 幾乎是唯一能進去看的辦法

## Lab：以 k3s 部署完整應用

在一台 Ubuntu 24.04 VM（建議 2 vCPU、4GB RAM 以上）用 k3s 建單節點叢集，完成四件事：部署帶 Probe 與資源限制的 Deployment 並經 Service 與 Ingress 對外、做滾動更新並模擬錯誤版本回滾、用 default-deny NetworkPolicy 隔離再逐步放行、部署帶 PVC 的 StatefulSet 驗證身分與資料在 Pod 重建後不變，選 k3s 是因為單一指令就能安裝，且內建 Traefik、local-path StorageClass、metrics-server 與 NetworkPolicy Controller，剛好涵蓋本文所有主題

**Step 1：安裝 k3s**

```bash
curl -sfL https://get.k3s.io | sh -

mkdir -p ~/.kube
# 存成獨立檔案，不要覆蓋既有的 ~/.kube/config
sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/k3s-lab.yaml
sudo chown "$USER": ~/.kube/k3s-lab.yaml
chmod 600 ~/.kube/k3s-lab.yaml
export KUBECONFIG=~/.kube/k3s-lab.yaml      # 開新的終端機要重新執行這行

kubectl get nodes
kubectl get pods -A
kubectl get storageclass
```

預期 Node 狀態為 `Ready`，`kube-system` 中有 `coredns`、`traefik`、`local-path-provisioner`、`metrics-server` 等 Pod，StorageClass 有一個標示 `(default)` 的 `local-path`

**Step 2：部署 Deployment、Service 與 Ingress**

```bash
kubectl create namespace lab

kubectl apply -n lab -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  strategy:
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      terminationGracePeriodSeconds: 30
      containers:
        - name: nginx
          image: nginx:1.27-alpine
          ports:
            - containerPort: 80
          readinessProbe:
            httpGet: { path: /, port: 80 }
            periodSeconds: 5
          livenessProbe:
            httpGet: { path: /, port: 80 }
            periodSeconds: 10
          lifecycle:
            preStop:
              sleep: { seconds: 5 }
          resources:
            requests: { cpu: "50m", memory: "32Mi" }
            limits: { memory: "64Mi" }
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: { app: web }
  ports:
    - port: 80
      targetPort: 80
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
spec:
  ingressClassName: traefik
  rules:
    - host: demo.local
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: web, port: { number: 80 } }
EOF

kubectl -n lab rollout status deployment/web
kubectl -n lab get pods -o wide
kubectl -n lab get endpointslices -l kubernetes.io/service-name=web
curl -s -H 'Host: demo.local' http://127.0.0.1/ | grep -o '<title>.*</title>'
```

預期 3 個 Pod 皆為 `1/1 Running`，EndpointSlice 列出 3 個 Pod IP，curl 回傳 `<title>Welcome to nginx!</title>`

**Step 3：滾動更新與回滾**

```bash
# 正常更新
kubectl -n lab set image deployment/web nginx=nginx:1.28-alpine
kubectl -n lab rollout status deployment/web
kubectl -n lab rollout history deployment/web

# 模擬發布了一個不存在的映像檔
kubectl -n lab set image deployment/web nginx=nginx:9.99-does-not-exist
kubectl -n lab get pods
```

預期新的 Pod 卡在 `ErrImagePull` 或 `ImagePullBackOff`，但**原本的 3 個 Pod 仍正常運作**，因為 `maxUnavailable: 0` 保證新 Pod 沒 Ready 之前不會刪舊 Pod，服務完全不受影響：

```bash
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: demo.local' http://127.0.0.1/   # 200

kubectl -n lab rollout undo deployment/web
kubectl -n lab rollout status deployment/web
kubectl -n lab get deployment web -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'   # nginx:1.28-alpine
```

**Step 4：NetworkPolicy 隔離**

```bash
# 目前預設全通：從測試 Pod 連線成功
kubectl -n lab run client --image=busybox:1.36 --rm -it --restart=Never -- \
  wget -qO- -T 3 http://web | head -4

# 套用 default-deny
kubectl apply -n lab -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-ingress
spec:
  podSelector: {}
  policyTypes: ["Ingress"]
EOF

# 再測一次：預期連線失敗，k3s 會直接拒絕（Connection refused），換成直接丟棄封包的 CNI 則是逾時
kubectl -n lab run client --image=busybox:1.36 --rm -it --restart=Never -- \
  wget -qO- -T 3 http://web

# 從外部經 Ingress：預期同樣失敗（Traefik 在 kube-system，也被擋下）
curl -s -o /dev/null -m 5 -w '%{http_code}\n' -H 'Host: demo.local' http://127.0.0.1/
```

接著逐步放行帶有 `role=client` Label 的 Pod，以及 Ingress Controller 所在的 kube-system Namespace：

```bash
kubectl apply -n lab -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-web
spec:
  podSelector:
    matchLabels: { app: web }
  policyTypes: ["Ingress"]
  ingress:
    - from:
        - podSelector:
            matchLabels: { role: client }
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
      ports:
        - protocol: TCP
          port: 80
EOF

# 帶 Label 的 Pod：成功
kubectl -n lab run client --labels=role=client --image=busybox:1.36 --rm -it --restart=Never -- \
  wget -qO- -T 3 http://web | head -4

# 經 Ingress：恢復 200
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: demo.local' http://127.0.0.1/
```

注意 `from` 底下的兩個項目是「或」的關係，如果把 `podSelector` 與 `namespaceSelector` 寫在**同一個** `-` 項目裡，就變成「且」，這是 NetworkPolicy 最容易寫錯的地方

**Step 5：StatefulSet 與 PVC**

```bash
kubectl apply -n lab -f - <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: counter
spec:
  clusterIP: None
  selector: { app: counter }
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: counter
spec:
  serviceName: counter
  replicas: 2
  selector:
    matchLabels: { app: counter }
  template:
    metadata:
      labels: { app: counter }
    spec:
      terminationGracePeriodSeconds: 5
      containers:
        - name: app
          image: busybox:1.36
          command: ["sh", "-c", "echo \"$(hostname) started at $(date)\" >> /data/history.log && exec sleep 3600"]
          volumeMounts:
            - name: data
              mountPath: /data
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        accessModes: ["ReadWriteOnce"]
        resources:
          requests:
            storage: 100Mi
EOF

kubectl -n lab rollout status statefulset/counter
kubectl -n lab get pods -l app=counter
kubectl -n lab get pvc
```

預期 Pod 名稱為 `counter-0`、`counter-1`，PVC `data-counter-0`、`data-counter-1` 狀態為 `Bound`，驗證身分與資料在重建後保持不變：

```bash
kubectl -n lab delete pod counter-0
kubectl -n lab wait --for=condition=Ready pod/counter-0 --timeout=60s
kubectl -n lab exec counter-0 -- cat /data/history.log
```

預期重建後的 Pod 名稱仍是 `counter-0`，且 `history.log` 有**兩行**紀錄（第一次與重建後各一行），證明掛回了同一個 PVC，`terminationGracePeriodSeconds: 5` 的原因是容器內 PID 1 是 `sleep`，它不處理 SIGTERM，每次刪除 Pod 都會等滿寬限期才被 SIGKILL，正式應用應該正確處理 SIGTERM，而不是靠縮短寬限期

**Step 6：觀察與除錯**

```bash
kubectl -n lab get events --sort-by=.lastTimestamp | tail -20
kubectl top pods -n lab
kubectl -n lab describe pod -l app=web | grep -A3 -E 'Readiness|Liveness'

# kubectl debug 只接受 Pod 或 Node，不能像 logs 那樣指定 deploy/web
POD=$(kubectl -n lab get pod -l app=web -o jsonpath='{.items[0].metadata.name}')
kubectl -n lab debug -it "$POD" --image=busybox:1.36 --target=nginx -- sh
```

**清理**

```bash
kubectl delete namespace lab          # 一次刪除 Lab 的所有資源（含 PVC）
/usr/local/bin/k3s-uninstall.sh       # 完整移除 k3s
rm -f ~/.kube/k3s-lab.yaml && unset KUBECONFIG
```

## 自我檢查

**知識**

- 一個 3 節點的 etcd 叢集掛了 2 台，剩下的 1 台還能讀寫嗎？已經在運行的 Pod 會受到什麼影響？此時還能部署新版本嗎？
- livenessProbe 與 readinessProbe 失敗時的後果有何不同？為什麼 livenessProbe 不應該檢查資料庫連線？
- Service 的 ClusterIP 為什麼 `ping` 不通，但 `curl` 卻能連上？請從 kube-proxy 的運作原理解釋

**技能**

- 設計一組 NetworkPolicy，讓 `shop` Namespace 內只有 `frontend` 能連 `api`、只有 `api` 能連 `db`，且所有 Pod 的 Egress 只允許 DNS 與必要的內部連線，並用測試 Pod 逐一驗證
- 把 Lab 中的 Ingress 改寫成 Gateway API 的 Gateway 加 HTTPRoute，以權重 90 比 10 把流量分給兩個版本的 Deployment（k3s 附的 Traefik 預設沒開 Gateway API，要先用 HelmChartConfig 設定 `providers.kubernetesGateway.enabled: true`）

**情境**

- 每次發布新版本，監控都出現持續數秒的 502 尖峰，但新版本本身沒有錯誤，列出排查思路，必須涵蓋 readinessProbe、preStop、`terminationGracePeriodSeconds`、應用對 SIGTERM 的處理，以及 Ingress Controller 與 EndpointSlice 的更新時差

## 重點整理

- **架構與維運**：先確認真的需要 K8s，需要時優先選託管，自建的正式環境 Control Plane 至少 3 節點，etcd 用 SSD 並定期備份、定期演練還原，記住「所有元件都透過 API Server 與 Watch 溝通」，排錯時就知道該看哪個元件的日誌
- **工作負載**：每個容器都設 requests 與記憶體 limits，三種 Probe 各司其職，處理好 SIGTERM 與 preStop，無狀態用 Deployment、有狀態用 StatefulSet 或專用 Operator、節點代理用 DaemonSet、批次用 Job 與 CronJob
- **多環境**：自家服務用 Kustomize 的 base 與 overlay，安裝第三方軟體用 Helm，映像檔版本改在 Git 裡，不要在叢集上直接改
- **網路與安全**：每個 Namespace 從 default-deny NetworkPolicy 開始並確認 CNI 真的會執行，新專案的流量入口優先評估 Gateway API，Secret 視為敏感資料，多可用區的 StorageClass 用 `WaitForFirstConsumer`，重要資料用 `Retain`

參考：[Kubernetes Components](https://kubernetes.io/docs/concepts/overview/components/)、[Pod Lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/)、[Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)、[Persistent Volumes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/)、[Gateway API](https://gateway-api.sigs.k8s.io/)、[Kustomize](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/)、[k3s Documentation](https://docs.k3s.io/)

服務跑起來之後，接著要面對流量變動、節點維護與版本升級，[下一篇](/posts/kubernetes-day-2/)談 Kubernetes 的日常維運
