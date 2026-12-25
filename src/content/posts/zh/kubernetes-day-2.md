---
title: Kubernetes 日常維運：自動擴縮、節點維護與版本升級
description: "服務部署上去之後才是開始：HPA 為什麼沒反應、requests 設多少會影響擴縮、副本變多為什麼把資料庫連線用光、kubectl drain 為什麼卡住、節點維護怎麼做到不中斷，以及叢集版本升級的順序與檢查清單，附三節點 k3s Lab"
pubDate: 2026-12-25
tags: [kubernetes, devops, container, infrastructure]
series: architect-handbook
draft: true
seriesOrder: 13
---

假設一個 API 平常跑 4 個副本，活動開始後流量變成三倍，HPA 照設定把副本加到 10 個，結果 API 沒有變快，反而開始噴資料庫連線錯誤，隔週要更新節點的作業系統，`kubectl drain` 跑了半小時還停在同一個 Pod，這兩件事都不是 K8s 壞掉，而是少了幾個上線時沒人想到的設定，[上一篇](/posts/kubernetes-cluster/)把服務部署上去，這篇處理部署之後每個月都會遇到的事：流量變動、節點維護、版本升級

## What：誰會動到你的 Pod

| 事件 | 觸發者 | 保護手段 |
| --- | --- | --- |
| 發布新版本 | 你 | Deployment 的 `maxUnavailable` 與 `maxSurge` |
| 流量變動 | HPA | `minReplicas`、縮容的穩定時間 |
| 節點維護、節點縮減（自願中斷） | `kubectl drain`、節點自動擴縮 | PodDisruptionBudget |
| 節點故障（非自願中斷） | 硬體、網路、核心 | 副本分散到不同節點與可用區 |

四件事各有各的設定，互不代勞，最常見的誤會是以為 `maxUnavailable: 0` 就什麼都不會斷，它只管第一列，drain 完全不看它

## How：HPA 與 requests 的關係

HPA（HorizontalPodAutoscaler）預設每 15 秒比對一次指標，用一條算式決定副本數：

```txt
期望副本數 = ceil(目前副本數 × 目前指標 ÷ 目標指標)
```

指標用 CPU 使用率時，**使用率的分母是 `requests`，不是 limits，也不是節點的 CPU**，所以 requests 填錯，擴縮就跟著錯，假設流量總共需要 1200m CPU、平均分給所有副本，HPA 目標 70%、下限 2、上限 20：

| `requests.cpu` | 每個 Pod 用到多少就開始擴 | 最後穩定在幾個副本 | 結果 |
| --- | --- | --- | --- |
| 100m | 70m | 18 | 太低，稍有流量就擴到接近上限 |
| 250m | 175m | 7 | 合理 |
| 1000m | 700m | 2 | 太高，每個 Pod 已經用掉 600m，HPA 仍認為只有 60% |
| 沒設定 | 無法計算 | 不變 | HPA 對這個指標不做任何動作 |

最後一列最容易踩到：Pod 裡**任何一個容器**沒設 CPU requests，整個 Pod 的使用率就算不出來，常見原因是後來才加的 Sidecar 忘了設，要設多少才合理，用[壓力測試](/posts/load-testing-engineering/)量出單一 Pod 在延遲還能接受時的 CPU 用量，拿那個值附近當 requests

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: api
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: api
  minReplicas: 3                    # 少一個還撐得住平常流量
  maxReplicas: 10                   # 由資料庫連線數決定，見下一節
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 70
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 300   # 預設值：取過去 5 分鐘建議值中最大的，避免來回抖動
      policies:
        - type: Percent
          value: 50                     # 每分鐘最多縮掉一半
          periodSeconds: 60
```

- **前提是 metrics-server**：沒有它，`kubectl get hpa` 的 TARGETS 會顯示 `<unknown>`，k3s 內建，其他發行版不一定有
- **差距在 10% 以內不會動作**：目標 70% 時，76% 不會擴，這是預設的容忍範圍，不是壞掉
- **不是瞬間**：擴容要經過指標收集、下一輪計算、拉映像檔、通過 readinessProbe，瞬間尖峰要靠 `minReplicas` 留餘裕，或在活動前先調高
- **記憶體通常不適合當指標**：多加副本不會讓既有 Pod 的記憶體降下來，容易一路擴到上限
- **瓶頸不在 CPU 時換指標**：消費 Kafka 的服務看累積量、API 大多在等外部服務的看每個 Pod 的請求數，需要 Prometheus Adapter 或 [KEDA](https://keda.sh/) 提供這些指標，選法是找「副本加倍時會跟著減半」的那個數字

**用了 HPA，YAML 裡就不要寫 `replicas`**

否則每次 `kubectl apply` 都會把 HPA 算出來的副本數改回 YAML 的值，等於尖峰時段發布一次就縮容一次，但既有的 Deployment 不能直接刪掉這一行：用 client-side apply 管理的物件，欄位消失後會退回預設值 1，[官方的做法](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#migrating-deployments-and-statefulsets-to-horizontal-autoscaling)是先把它從上次套用的紀錄裡拿掉：

```bash
kubectl apply edit-last-applied deployment/api    # 在編輯器中刪掉 spec.replicas 後存檔
# 再從 Git 的 YAML 與 Kustomize overlay 中刪掉 replicas，之後照常 apply
```

## How：副本變多，資料庫連線也變多

每個 Pod 都有自己的連線池，Npgsql 的 `Maximum Pool Size` 預設是 100，PostgreSQL 的 `max_connections` 預設也是 100，只要一個 Pod 把池子用滿，其他 Pod 就連不上了，用 PostgreSQL 18 的預設值實際開滿連線池：

```txt
max_connections = 100
superuser_reserved_connections = 3
4 replicas x pool 20 = 80: ok 80, rejected 0
5 replicas x pool 20 = 100: ok 97, rejected 3 53300: remaining connection slots are reserved for roles with the SUPERUSER attribute
10 replicas x pool 20 = 200: ok 97, rejected 103 53300: remaining connection slots are reserved for roles with the SUPERUSER attribute
10 replicas x pool 9 = 90: ok 90, rejected 0
```

平常 4 個副本完全正常，擴到第 5 個就開始報錯，所以 `maxReplicas` 不能只看 CPU，要先過這條算式：

```txt
（maxReplicas + maxSurge）× 每個 Pod 的連線池上限 ≤ max_connections − 保留連線 − 其他程式用的連線
```

`maxSurge` 要算進去，因為發布時新舊 Pod 會同時存在，以上面的 HPA 為例，`maxReplicas` 10 加 `maxSurge` 1，扣掉保留的 3 條與留給維運、排程的 17 條，每個 Pod 只能用 80 ÷ 11，也就是 7 條

算出來不夠用時，依序考慮：先把連線池調小（多數 API 用不到 20 條），再在中間放 PgBouncer，讓很多應用連線共用少量資料庫連線，最後才調高 `max_connections`，因為每條連線都是一個吃記憶體的程序，做法見 [PostgreSQL 連線管理與分區](/posts/postgresql-connections-partitioning/)

> 如果瓶頸本來就在資料庫，加副本只會讓它更慢，擴容前先看資料庫的 CPU 與等待事件，資料庫已經滿載時，該做的是快取、調 SQL 或限流

## How：節點擴縮

HPA 加了 Pod，節點卻放不下時，Pod 會停在 `Pending`，這時才輪到節點擴縮：

| 比較 | Cluster Autoscaler | Karpenter |
| --- | --- | --- |
| 怎麼加機器 | 從事先設定好的節點群組加 | 依 Pod 的需求挑規格直接開 |
| 支援範圍 | 多數雲端 | 較少，以 AWS、Azure 為主 |
| 適合 | 規格固定、節點群組已經管好 | 工作負載差異大、想省去管理節點群組 |

用託管 K8s 時先用平台內建的節點擴縮，規格種類多到節點群組管不動才換 Karpenter，自建在固定幾台實體機上的叢集沒有機器可加，要改成預留容量，並在節點的可分配資源用到七八成時告警

不管哪一種，**判斷依據都是 requests，不是實際用量**（見[官方說明](https://kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/)），requests 灌水時，節點的 CPU 只用 10% 也會一直加機器，縮容時同樣用 requests 判斷能不能把 Pod 擠到別台，再用驅逐的方式清空節點，所以接下來的副本分散與 PDB，在有節點擴縮的叢集裡是每天都會用到的設定

## How：把副本分散到不同節點

3 個副本如果剛好都排在同一台，那台故障就是整個服務停機，`topologySpreadConstraints` 要求排程器平均分配：

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  selector:
    matchLabels: { app: api }
  template:
    metadata:
      labels: { app: api }
    spec:
      topologySpreadConstraints:
        - maxSkew: 1                              # 各節點的副本數最多差 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: DoNotSchedule
          nodeTaintsPolicy: Honor                 # 計算時排除被 cordon 的節點
          labelSelector:
            matchLabels: { app: api }
          matchLabelKeys: [pod-template-hash]     # 發布時只計算新版本的 Pod
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: ScheduleAnyway       # 盡量分散，做不到也照樣排
          labelSelector:
            matchLabels: { app: api }
          matchLabelKeys: [pod-template-hash]
      containers:
        - name: api
          image: ghcr.io/my-org/shop-api:1.4.2
          resources:
            requests: { cpu: 250m, memory: 256Mi }
            limits: { memory: 512Mi }
```

- **`DoNotSchedule` 還是 `ScheduleAnyway`**：前者排不進去就停在 `Pending`，後者只是偏好，節點層用前者，可用區層用後者，某個可用區整個故障時，替補的 Pod 才能擠進剩下的可用區
- **`nodeTaintsPolicy: Honor` 不要漏**：預設會把被 cordon 的節點也算進去，三台節點維護其中一台時，那台是 0 個副本，另外兩台各 1 個，第三個 Pod 放哪都會讓差距變成 2，於是一直 `Pending`
- **只在排程當下有效**：縮容或節點恢復之後不會自動重新平衡，要等下一次發布，或用 [Descheduler](https://github.com/kubernetes-sigs/descheduler)

## How：PodDisruptionBudget

PDB 告訴叢集「自願中斷時，最多可以同時少幾個」，`drain` 與節點自動擴縮都會遵守：

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: api
spec:
  maxUnavailable: 1
  selector:
    matchLabels: { app: api }
  unhealthyPodEvictionPolicy: AlwaysAllow     # 本來就壞掉的 Pod 不要擋住維護
```

`minAvailable` 與 `maxUnavailable` 只能擇一，優先用 `maxUnavailable`，副本數改變時不必跟著調，三種會出事的寫法：

| 寫法 | 後果 |
| --- | --- |
| 只有 1 個副本，`minAvailable: 1` | 一個都不能少，drain 永遠不會結束 |
| `maxUnavailable: 0` | 同上，不管幾個副本 |
| 兩個 PDB 選到同一個 Pod | 驅逐請求直接被拒絕，要合併成一個 |

- **PDB 不是保命符**：節點直接斷電時它沒有作用，靠的是上一節的分散
- **單一副本沒有不中斷的維護**：驅逐是先刪舊的、再由控制器在別台補新的，中間一定有空窗，要不中斷就至少 2 個副本
- **有多數決的服務另外算**：3 個節點的 etcd、Kafka 或 PostgreSQL 高可用叢集同一時間只能少 1 個，用 Operator 安裝時通常已經附 PDB，先查再補

## How：節點維護，cordon 與 drain

`cordon` 只是不再排新的 Pod 進來，`drain` 會先 cordon 再逐一驅逐，順序是一次一台，前一台恢復之後才動下一台：

```bash
# 1. 動手前：其他節點都 Ready、沒有 Pod 停在 Pending、PDB 都還有餘額
kubectl get nodes
kubectl get pods -A --field-selector=status.phase=Pending
kubectl get pdb -A                       # ALLOWED DISRUPTIONS 是 0 的先處理

# 2. 清空節點
kubectl cordon node-2
kubectl drain node-2 --ignore-daemonsets --delete-emptydir-data --timeout=10m

# 3. 維護：更新、重開機

# 4. 放回去，確認 Ready 而且服務正常，再做下一台
kubectl uncordon node-2
kubectl get nodes
```

| 選項 | 作用 | 要注意 |
| --- | --- | --- |
| `--ignore-daemonsets` | 跳過 DaemonSet 的 Pod | 幾乎一定要加，否則直接中止 |
| `--delete-emptydir-data` | 允許刪除用到 `emptyDir` 的 Pod | 裡面的資料會消失，先確認只是快取 |
| `--timeout` | 等太久就放棄 | 不設就會無限等下去 |
| `--force` | 連沒有控制器的 Pod 也刪 | 那些 Pod 不會被重建 |
| `--disable-eviction` | 改用刪除，**略過 PDB** | 等於把保護關掉，只在確定可以停機時用 |

**drain 卡住時**，先看是誰擋住：`kubectl get pdb -A` 找餘額是 0 的，通常是上一節表格裡的寫法，或是有副本一直沒 Ready，處理好那個服務 drain 就會繼續，不要急著加 `--disable-eviction`，用本機磁碟（例如 k3s 的 `local-path`）的 StatefulSet 則是另一種情況，它被驅逐後只能回到同一台，會停在 `Pending` 直到 uncordon，要當成有停機的維護來安排

> uncordon 之後，搬走的 Pod 不會自己搬回來，剛維護完的節點會是空的，下一次發布才會重新分配，急著平衡就對無狀態服務執行 `kubectl rollout restart`

## How：版本升級

Kubernetes 同時維護最近三個次版本，每個版本大約有 14 個月的更新，例如 1.38 在 2026 年 12 月發布、2028 年 2 月結束支援（[版本列表](https://kubernetes.io/releases/)，2026 年 12 月查證），一年至少要升一次，而且 API Server **不能跳過次版本**，落後三版就得連升三次，所以小步常升比兩年一次大遷移便宜

順序由[版本差距規則](https://kubernetes.io/releases/version-skew-policy/)決定，先控制平面、後工作節點：

| 元件 | 相對於 kube-apiserver |
| --- | --- |
| 其他 kube-apiserver（高可用） | 最多差 1 個次版本 |
| controller-manager、scheduler | 不能比它新，最多舊 1 個 |
| kubelet、kube-proxy | 不能比它新，最多舊 3 個 |
| `kubectl` | 前後各 1 個 |

**升級前**

- 讀完目標版本的 Changelog 與[被移除的 API 清單](https://kubernetes.io/docs/reference/using-api/deprecation-guide/)，搜尋 Git 裡的 YAML 與 Helm chart 有沒有用到
- 查叢集裡還有誰在呼叫即將移除的 API，指標是 `apiserver_requested_deprecated_apis`，YAML 改完了，舊版 Operator 仍可能在用
- 確認 CNI、CSI、Ingress Controller、cert-manager、監控元件都支援目標版本，不支援的先升它們
- 節點使用 cgroup v2，1.35 起 kubelet 預設不在 cgroup v1 的節點上啟動
- 先升到目前次版本的最新修補版
- 做一次 etcd 快照並複製到叢集外，確認真的能還原，步驟見 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/)
- 在測試叢集用同一套步驟走過一次，並檢查前面提到的 PDB 不會卡住 drain

**升級中**

- 控制平面一次一台，每一台恢復 Ready 再動下一台
- 工作節點一台一台 drain、升級、uncordon，不要在有 Pod 執行時直接升 kubelet 的次版本
- 每升完一台就看服務的錯誤率與延遲，不是只看節點 Ready

**升級後**

- 所有節點的版本一致，不要長期停在混版，kubelet 落後太多會擋住下一次升級
- 更新本機與 Runner 的 `kubectl`

**沒有真正的「降版」**：控制平面升級後不支援退回舊的次版本，出事時的退路是用升級前的快照還原，還原會連帶丟掉之後所有的變更，所以前面的檢查才值得花時間，工作節點則可以換回舊版的機器，只要還在版本差距之內

| 叢集類型 | 誰來做 |
| --- | --- |
| 託管 K8s | 控制平面由雲端升級，你要處理被移除的 API、節點群組的升級時程與 PDB |
| k3s、RKE2 | 換掉執行檔並重啟服務，先 server 後 agent，安裝程式**不會**阻止你跳版本，用 Rancher 建立的叢集從 Rancher 升（見 [RKE2 手動升級](https://docs.rke2.io/upgrades/manual)） |
| kubeadm | `kubeadm upgrade plan`、`kubeadm upgrade apply`，再逐台升 kubelet |

## Lab：三節點 k3s 走一次擴縮與 drain

用 [Multipass](https://canonical.com/multipass) 開三台 Ubuntu 24.04 VM，完成三件事：看 HPA 依 requests 擴縮、在副本分散且有 PDB 時 drain 一台、故意寫錯 PDB 讓 drain 卡住，需要約 6 vCPU 與 6 GB 記憶體

**Step 1：建立叢集**

```bash
for n in s1 a1 a2; do multipass launch 24.04 --name "k3s-$n" --cpus 2 --memory 2G --disk 10G; done

multipass exec k3s-s1 -- bash -c 'curl -sfL https://get.k3s.io | sh -'
IP=$(multipass info k3s-s1 | awk '/IPv4/ {print $2}')
TOKEN=$(multipass exec k3s-s1 -- sudo cat /var/lib/rancher/k3s/server/node-token)

for n in a1 a2; do
  multipass exec "k3s-$n" -- bash -c "curl -sfL https://get.k3s.io | K3S_URL=https://$IP:6443 K3S_TOKEN=$TOKEN sh -"
done

multipass shell k3s-s1
```

```bash
# 以下都在 k3s-s1 裡執行
alias kubectl='sudo k3s kubectl'
kubectl get nodes        # 預期三台都是 Ready
```

**Step 2：部署服務、HPA 與 PDB**

```bash
cat > web.yaml <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:                                  # 刻意不寫 replicas，交給 HPA
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: DoNotSchedule
          nodeTaintsPolicy: Honor
          labelSelector:
            matchLabels: { app: web }
          matchLabelKeys: [pod-template-hash]
      containers:
        - name: nginx
          image: nginx:1.28-alpine
          resources:
            requests: { cpu: 100m, memory: 32Mi }
            limits: { memory: 64Mi }
          readinessProbe:
            httpGet: { path: /, port: 80 }
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: web
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: web }
  minReplicas: 3
  maxReplicas: 6
  metrics:
    - type: Resource
      resource:
        name: cpu
        target: { type: Utilization, averageUtilization: 70 }
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web
spec:
  maxUnavailable: 1
  selector:
    matchLabels: { app: web }
  unhealthyPodEvictionPolicy: AlwaysAllow
YAML

kubectl apply -f web.yaml
kubectl get pods -o wide        # 等到 3 個 Pod，預期分散在三台節點
kubectl get hpa web             # TARGETS 一開始是 <unknown>，約一分鐘後出現數值
```

**Step 3：製造負載，看副本變化**

```bash
# 在其中一個 Pod 裡空轉 3 分鐘
POD=$(kubectl get pod -l app=web -o jsonpath='{.items[0].metadata.name}')
kubectl exec "$POD" -- timeout 180 sh -c 'while :; do :; done' &

kubectl get hpa web --watch     # Ctrl+C 離開
```

一個 Pod 用掉將近一顆核心（1000m），另外兩個接近 0，平均約 333m，除以 requests 的 100m 就是 333%，遠高於 70%，預期副本升到上限 6 個，負載停止後要再等 5 分鐘的穩定時間才會縮回 3 個，把 requests 改成 `1000m` 重做一次，平均只剩約 33%，預期完全不會擴

**Step 4：drain 一台節點**

```bash
kubectl get pdb web             # 預期 ALLOWED DISRUPTIONS 為 1
kubectl drain k3s-a1 --ignore-daemonsets --delete-emptydir-data --timeout=3m
kubectl get pods -o wide        # 預期 web 都在另外兩台，而且全部 Running
kubectl uncordon k3s-a1
```

**Step 5：讓 drain 卡住，再解開**

```bash
kubectl patch pdb web --type merge -p '{"spec":{"maxUnavailable":0}}'
kubectl drain k3s-a2 --ignore-daemonsets --delete-emptydir-data --timeout=30s
kubectl get pdb web             # 預期 ALLOWED DISRUPTIONS 為 0
```

預期 drain 反覆重試驅逐 web 的 Pod，30 秒後因為 `--timeout` 失敗結束，而且 `k3s-a2` 仍停在 `SchedulingDisabled`，這也是實務上常忘的一步：drain 失敗不會自動 uncordon

```bash
kubectl patch pdb web --type merge -p '{"spec":{"maxUnavailable":1}}'
kubectl drain k3s-a2 --ignore-daemonsets --delete-emptydir-data --timeout=3m
kubectl uncordon k3s-a2
```

**清理**

```bash
exit
multipass delete k3s-s1 k3s-a1 k3s-a2 && multipass purge    # purge 會清掉所有已刪除的 VM
```

## 自我檢查

**知識**

- HPA 目標是 CPU 70%，Pod 的 `requests.cpu` 是 200m、`limits.cpu` 是 1000m，平均用量到多少會開始擴？同一個 Pod 加了一個沒設 requests 的 Sidecar 之後呢？
- `maxUnavailable: 0` 的 Deployment，為什麼 drain 時仍然可能中斷服務？
- PDB 與 `topologySpreadConstraints` 分別保護哪一種中斷？

**技能**

- 找一個自己的服務，用「（maxReplicas + maxSurge）× 連線池上限」算出尖峰連線數，確認有沒有超過資料庫的上限
- 照升級檢查清單，列出目前叢集要升到下一個次版本時，哪些附加元件要先處理

**情境**

- 週五下午要替三台節點更新作業系統，drain 第一台時卡住 20 分鐘，同事建議加 `--disable-eviction` 趕快做完，說明你會先查什麼、什麼情況下可以同意，以及事後要改哪些設定

## 重點整理

- **自動擴縮**：使用率的分母是 requests，任何一個容器沒設就不會動作，用了 HPA 就把 `replicas` 從 YAML 拿掉，節點擴縮同樣看 requests 而不是實際用量
- **連線數**：副本上限要先過資料庫連線數那條算式，不夠用時先縮小連線池，再用 PgBouncer
- **節點維護**：至少 2 個副本、分散到不同節點、PDB 用 `maxUnavailable: 1`，一次只動一台，drain 卡住先查 PDB，不要直接略過它
- **版本升級**：不能跳次版本，先控制平面後節點，升級前查移除的 API、附加元件相容性與 etcd 快照，因為控制平面沒有降版這條路

參考：[Horizontal Pod Autoscaling](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/)、[Node Autoscaling](https://kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/)、[Pod Topology Spread Constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/)、[PodDisruptionBudget](https://kubernetes.io/docs/tasks/run-application/configure-pdb/)、[Safely Drain a Node](https://kubernetes.io/docs/tasks/administer-cluster/safely-drain-node/)、[Version Skew Policy](https://kubernetes.io/releases/version-skew-policy/)、[RKE2 備份與還原](https://docs.rke2.io/datastore/backup_restore)

叢集與節點本身的設定，也不該靠記憶與手動指令維持，[下一篇](/posts/terraform-ansible-iac/)談 Terraform 與 Ansible
