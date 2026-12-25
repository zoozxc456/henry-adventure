---
title: GitOps 部署：Pipeline 直推與 Argo CD、Flux 怎麼選
description: "CI 建好映像檔之後，誰來改叢集：比較 kubectl、Helm、Argo CD、Flux 四種做法的憑證放在哪、有人手動改了怎麼辦、怎麼回滾，並把 Pipeline 產出的 digest 接到設定 Repo，回答小團隊需不需要 GitOps、HPA 與 GitOps 為什麼會互相打架、Secret 能不能放 Git"
pubDate: 2026-12-25
tags: [kubernetes, cicd, devops, deployment]
series: architect-handbook
draft: true
seriesOrder: 16
---

假設正式環境半夜出事，值班的人用 `kubectl edit` 把記憶體上限調高救了回來，三天後有人照常發布，Pipeline 套用 Git 裡的舊設定，同一個事故在白天又發生一次，問題不在誰忘了回寫，而是叢集現況與 Git 之間沒有任何東西在比對，[上一篇](/posts/cicd-release-strategy/)的 `deploy.sh` 只在部署的那一刻把叢集改成 Git 的樣子，這篇談另一種做法：讓叢集裡的程式持續負責這件事

## What：push 與 pull

| 比較 | push 式 | pull 式（GitOps） |
| --- | --- | --- |
| 誰改叢集 | Pipeline 執行 `kubectl` 或 `helm` | 叢集裡的控制器自己拉設定下來套用 |
| 什麼時候改 | 有人觸發部署時 | Git 有變更時，而且持續比對 |
| Pipeline 的終點 | 部署完成、Smoke Test 通過 | 把新的 digest 寫進 Git |

GitOps 不是「YAML 放在 Git」，那 push 式也做得到，關鍵在後半段：Git 裡寫的是**期望狀態**，叢集裡有控制器**自動拉取**並**持續修正**差異，這和 [Kubernetes 的 Reconcile Loop](/posts/kubernetes-cluster/) 是同一個想法，只是期望狀態的來源從 etcd 往前推到 Git

四種常見做法放在一起看：

| 做法 | 叢集寫入憑證在哪 | 有人手動改叢集 | 回滾 |
| --- | --- | --- | --- |
| Pipeline 加 `kubectl` | Runner | 不知道，下次部署才蓋掉，YAML 沒寫到的欄位會留著 | `rollout undo`，再補 Git |
| Pipeline 加 Helm | Runner | 不知道，下次 `upgrade` 才處理 | `helm rollback` 回到某個 release，再補 Git |
| Argo CD | 叢集內 | 標成 OutOfSync，開了 `selfHeal` 才自動改回 | `git revert` |
| Flux | 叢集內 | 預設就會改回（Helm 的部分要另外開） | `git revert` |

先講結論：一個叢集、幾個服務、部署的人就是那兩三個，用 push 式就夠，叢集或團隊變多、需要回答「正式環境現在到底是什麼、誰改的」時，再換成 GitOps，下面逐項說明差在哪，最後再回到怎麼選

## How：憑證放在哪

push 式的 Runner 要能寫叢集，代表兩件事：叢集的 API Server 要讓 Runner 連得到，而且任何能改 Workflow 的人、任何被入侵的第三方 Action，都有機會拿到這把憑證，至少要做到：

- 用 OIDC 換短期憑證，不要把 kubeconfig 存成 Secret（做法見[上一篇](/posts/cicd-release-strategy/)）
- 對應到只能改單一 Namespace 的 Role，不要給 `cluster-admin`（RBAC 的寫法見[機密管理](/posts/secrets-management/)）
- API Server 不開放到公網，改用放在內網的 Runner

pull 式把方向反過來：叢集只要能**往外**讀 Git 與 Registry，不必讓任何外部系統連進來，Pipeline 也不再持有叢集憑證

但憑證不是消失，是換了位置：

- **能改設定 Repo 的人就能部署**：設定 Repo 的 `main` 要設分支保護與必要審核，否則等於把正式環境的寫入權給了所有有 Repo 權限的人
- **控制器本身權限很大**：Argo CD 與 Flux 預設都接近叢集管理員，要用 Argo CD 的 AppProject 或 Flux 的 `serviceAccountName` 縮小
- **Argo CD 管多個叢集時，其他叢集的憑證都存在它那裡**，那個叢集被攻破等於全部被攻破，Flux 通常每個叢集各裝一份，沒有這個集中點

## How：把 digest 接到設定 Repo

設定與程式碼放在不同的 Repo：設定的變更不該觸發重新建置，改設定的人和改程式的人權限也常常不同，結構沿用 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/)的 Kustomize：

```text
shop-config/
├── bump.sh
└── apps/api/
    ├── base/                       # deployment.yaml、service.yaml、kustomization.yaml
    └── overlays/
        ├── staging/kustomization.yaml
        └── production/kustomization.yaml
```

Pipeline 只做一件事，把 `build` 產出的 digest 寫進對應環境的 `kustomization.yaml`：

```bash
#!/usr/bin/env bash
# bump.sh <staging|production> <image@sha256:...>，在設定 Repo 的根目錄執行
set -Eeuo pipefail

target="${1:?target}"
ref="${2:?image@sha256:...}"
[[ "$ref" =~ ^[^@]+@sha256:[0-9a-f]{64}$ ]] || { echo "not pinned by digest: $ref" >&2; exit 2; }

for attempt in 1 2 3; do
  git fetch -q origin main
  git reset -q --hard origin/main          # 每次都從最新的 main 重做，不必處理衝突
  (cd "apps/api/overlays/$target" && kustomize edit set image "api=$ref")
  if git diff --quiet; then echo "already deployed: $ref"; exit 0; fi
  git commit -qam "chore(deploy): api $target ${ref: -12}"
  if git push -q origin HEAD:main; then exit 0; fi
  echo "push rejected, retry $attempt" >&2
done
exit 1
```

兩個服務同時發布時，第二個 `git push` 會被拒絕，這是最常見的失敗，所以腳本每次都從最新的 `main` 重做一次再推，用兩個本機 Repo 模擬搶先推送，第一次被拒、第二次成功，重跑同一個 digest 則會直接結束，不會多出空的 commit

上一篇 Workflow 的 `deploy-staging` 換成這個 Job，`deploy-production` 同理，仍然用 Environment 的 Required reviewers 擋著：

```yaml
  release-staging:
    needs: build
    runs-on: ubuntu-24.04
    environment: staging
    concurrency:
      group: release-staging
      cancel-in-progress: false
    steps:
      # GITHUB_TOKEN 只能寫自己的 Repo，跨 Repo 用 GitHub App 換短期權杖
      - id: app-token
        uses: actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e # v3.5.0
        with:
          client-id: ${{ vars.CONFIG_APP_CLIENT_ID }}
          private-key: ${{ secrets.CONFIG_APP_PRIVATE_KEY }}
          repositories: shop-config
          permission-contents: write

      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0
        with:
          repository: my-org/shop-config
          token: ${{ steps.app-token.outputs.token }}

      - env:
          IMAGE_REF: ${{ needs.build.outputs.image }}@${{ needs.build.outputs.digest }}
        run: |
          git config user.name "shop-deploy[bot]"
          git config user.email "shop-deploy[bot]@users.noreply.github.com"
          ./bump.sh staging "$IMAGE_REF"

      # Pipeline 不再知道部署何時完成，改成等線上回報新版本
      - run: |
          for i in $(seq 60); do
            [ "$(curl -fsS https://staging.example.com/version || true)" = "$GITHUB_SHA" ] && exit 0
            sleep 10
          done
          echo "staging is not running $GITHUB_SHA after 10 minutes" >&2
          exit 1
```

最後一步假設應用有 `/version` 端點回報建置時的 commit SHA，少了它，Pipeline 會在 Git 推送成功時就亮綠燈，但新版可能根本沒起來，這是從 push 換到 pull 最容易漏掉的一塊，另外設定 Repo 的分支保護要把這個 GitHub App 列為例外，人則一律走 PR

## How：Argo CD

```yaml
apiVersion: argoproj.io/v1alpha1
kind: AppProject
metadata:
  name: shop
  namespace: argocd
spec:
  sourceRepos:
    - https://github.com/my-org/shop-config.git
  destinations:                               # 只能部署到這兩個 Namespace
    - server: https://kubernetes.default.svc
      namespace: shop-staging
    - server: https://kubernetes.default.svc
      namespace: shop-production
---
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: api-production
  namespace: argocd
spec:
  project: shop
  source:
    repoURL: https://github.com/my-org/shop-config.git
    targetRevision: main
    path: apps/api/overlays/production
  destination:
    server: https://kubernetes.default.svc
    namespace: shop-production
  syncPolicy:
    automated:
      prune: true                             # Git 刪掉的資源，叢集也刪
      selfHeal: true                          # 有人手動改，就改回 Git 的樣子
    syncOptions:
      - RespectIgnoreDifferences=true
  ignoreDifferences:                          # 副本數交給 HPA
    - group: apps
      kind: Deployment
      jsonPointers:
        - /spec/replicas
```

- **`prune` 與 `selfHeal` 預設都是關的**：只寫 `automated: {}` 時，Git 刪掉的資源會留在叢集，手動改過的地方也只會標示、不會改回
- **多久生效**：預設每 2 到 3 分鐘檢查一次 Git，設 webhook 就會立刻觸發
- **不要用 `default` 專案**：它允許任何來源部署到任何地方
- **Helm chart 也能用**，但 Argo CD 只拿 Helm 產生 YAML，不會有 Helm release，所以 `helm ls` 看不到，也不能用 `helm rollback`

## How：Flux

同一件事在 Flux 是兩個資源，一個描述去哪裡拿，一個描述怎麼套用：

```yaml
apiVersion: source.toolkit.fluxcd.io/v1
kind: GitRepository
metadata:
  name: shop-config
  namespace: shop-production
spec:
  interval: 1m                    # 多久檢查一次 Git
  url: https://github.com/my-org/shop-config
  ref:
    branch: main
  secretRef:
    name: shop-config-auth        # 唯讀憑證
---
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: api
  namespace: shop-production
spec:
  interval: 10m                   # 多久比對一次叢集現況，並改回被手動改掉的地方
  path: ./apps/api/overlays/production
  prune: true
  wait: true                      # 等資源都就緒才算成功
  timeout: 5m
  serviceAccountName: deployer    # 用這個 Namespace 的帳號套用，不是叢集管理員
  sourceRef:
    kind: GitRepository
    name: shop-config
```

這裡的 `Kustomization` 是 Flux 的資源，和 `kustomization.yaml` 只是同名，用 `HelmRelease` 部署 chart 時，漂移修正預設是關的，要設 `spec.driftDetection.mode: enabled`

## How：漂移、HPA 與緊急處理

自動改回是 GitOps 的價值，也是最常嚇到人的地方：

**HPA 與 GitOps 搶同一個欄位**：Git 寫 `replicas: 4`，HPA 擴到 10，控制器又改回 4，流量尖峰時會反覆拉扯，最乾淨的解法是[把 `replicas` 從 YAML 拿掉](/posts/kubernetes-day-2/)，拿不掉的（例如別人的 chart）才用上面的 `ignoreDifferences`，而且要搭配 `RespectIgnoreDifferences=true`，否則只是畫面上不顯示差異，同步時照樣覆蓋

**緊急時要能暫停**：開了 `selfHeal` 之後，`kubectl edit` 幾秒內就會被改回去，值班手冊要先寫好暫停的指令：

```bash
# Argo CD：先關自動同步，處理完改 Git，再打開
argocd app set api-production --sync-policy none

# Flux：暫停與恢復
flux suspend kustomization api -n shop-production
flux resume kustomization api -n shop-production
```

暫停只是止血，**恢復之前要先把改動寫回 Git**，否則一恢復就回到出事前的設定，開頭那個故事會重演一次

## How：回滾與資料庫遷移

回滾就是把設定 Repo 退回上一個 commit，留下的紀錄和發布一樣完整：

```bash
git log --oneline -5 -- apps/api/overlays/production
git revert --no-edit <要退回的 commit>
git push origin main
```

- **速度**：比 `rollout undo` 多了等控制器發現變更的時間，要快就設 webhook，或手動觸發同步
- **不要在 UI 上按回滾就算了**：Argo CD 開著自動同步時會拒絕回滾，因為下一輪同步又會把新版放回來，要退就退 Git
- **資料庫不會跟著退**：遷移仍要照[上一篇](/posts/cicd-release-strategy/)的 Expand-and-Contract 拆開

遷移該在哪裡跑，也因為 Pipeline 不再負責部署而要重新決定：Argo CD 可以用 `PreSync` Hook 在套用之前跑一個 Job，但它**每次同步都會執行**，包括自動修正漂移的那些，所以腳本必須能重複執行，團隊還不熟時，維持在 Pipeline 裡先跑遷移、成功才更新 digest，比較容易看懂順序

## How：Secret 不能放 Git，那放哪

GitOps 要求設定都在 Git，但 Secret 的 Base64 不是加密，常見做法有兩種：Git 裡只放「去哪裡拿」的參照，由 External Secrets Operator 從 Vault 或雲端的密鑰服務取回，或用 Sealed Secrets 把加密後的內容放進 Git，只有叢集解得開，已經有密鑰服務就選前者，沒有而且只有一個叢集才選後者，Argo CD 官方也建議[由目標叢集自己處理密鑰](https://argo-cd.readthedocs.io/en/stable/operator-manual/secret-management/)，不要在產生 YAML 時注入，因為產生的結果會以明文存在 Argo CD 的 Redis 快取裡，輪替與存取控制見 [機密管理](/posts/secrets-management/)

## When：怎麼選

| 情況 | 建議 |
| --- | --- |
| 一個叢集、少量服務、部署的人固定 | Pipeline 加 Kustomize，把憑證限制在單一 Namespace |
| 只有安裝第三方軟體時需要叢集權限 | Pipeline 加 Helm |
| 多個叢集或多個團隊、要有畫面讓開發者自己看狀態 | Argo CD |
| 想要輕量、一切用 YAML 與 CLI、每個叢集各自獨立 | Flux |
| 叢集在內網，外部 Runner 連不進去 | Argo CD 或 Flux |

GitOps 的代價是多一套要升級與備援的系統、多一個 Repo，以及除錯時要多看一層（Git 對了、控制器有沒有同步、Pod 有沒有起來），說不出現在的 push 式哪裡不夠用時，先不要換，倒是可以先做一半：設定改用 Kustomize 放進 Git、只接受 digest、不在叢集上直接改，日後要換成 GitOps，只需要把「誰執行 apply」換掉

> 用 push 式又想知道有沒有漂移，可以排程執行 `kubectl diff -k <overlay>`，結束碼 0 是沒有差異、1 是有差異、大於 1 是執行失敗，發現差異就發告警，成本遠低於導入一套 GitOps

## Lab：在 k3s 上體驗自動同步與修正

準備一台裝好 k3s 的 VM（安裝見 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/) 的 Lab），以及一個**公開**的 GitHub Repo `gitops-lab`，完成三件事：從 Git 部署、手動改叢集看它被改回、用 `git revert` 回滾

**Step 1：設定 Repo**

```bash
git clone https://github.com/<你的帳號>/gitops-lab.git && cd gitops-lab
mkdir -p apps/web

cat > apps/web/deployment.yaml <<'YAML'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      containers:
        - name: web
          image: web
          resources:
            requests: { cpu: 50m, memory: 32Mi }
            limits: { memory: 64Mi }
YAML

cat > apps/web/kustomization.yaml <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - deployment.yaml
images:
  - name: web
    newName: nginx
    newTag: 1.27-alpine
YAML

git add . && git commit -m "feat: add web" && git push origin HEAD:main
```

**Step 2：安裝 Argo CD 並建立 Application**

```bash
kubectl create namespace argocd
kubectl create namespace gitops-lab
kubectl apply -n argocd --server-side --force-conflicts \
  -f https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.7/manifests/install.yaml
kubectl -n argocd wait --for=condition=Available deployment --all --timeout=5m

cat > app.yaml <<'YAML'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: web
  namespace: argocd
spec:
  project: default                 # Lab 才用 default
  source:
    repoURL: https://github.com/<你的帳號>/gitops-lab.git
    targetRevision: main
    path: apps/web
  destination:
    server: https://kubernetes.default.svc
    namespace: gitops-lab
  syncPolicy:
    automated: { prune: true, selfHeal: true }
YAML

kubectl apply -f app.yaml
kubectl -n argocd get application web --watch     # 預期變成 Synced、Healthy
```

**Step 3：手動改，看它被改回**

```bash
kubectl -n gitops-lab scale deployment/web --replicas=5
kubectl -n gitops-lab get deployment web --watch  # 預期幾秒內回到 2
```

**Step 4：發布與回滾都走 Git**

```bash
sed -i 's/newTag: .*/newTag: 1.28-alpine/' apps/web/kustomization.yaml
git commit -am "chore: bump web" && git push origin HEAD:main

# 最多等 3 分鐘，預期映像檔變成 nginx:1.28-alpine
kubectl -n gitops-lab get deployment web -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}' --watch

git revert --no-edit HEAD && git push origin HEAD:main   # 再等一次，預期回到 1.27-alpine
```

**清理**

```bash
kubectl delete -f app.yaml                  # 只刪 Application，部署出來的資源會留著
kubectl delete namespace gitops-lab argocd
```

`kubectl delete` 一個沒有設 finalizer 的 Application，不會連帶刪掉它部署的資源，正式環境要搬移或重建 Application 時，這個行為剛好是保護

## 自我檢查

**知識**

- 把部署設定放進 Git，再由 Pipeline 執行 `kubectl apply`，算不算 GitOps？少了什麼？
- 改用 GitOps 之後，Pipeline 不再持有叢集憑證，那麼現在誰有能力改動正式環境？要保護哪裡？
- Git 裡寫了 `replicas: 4`，同時又設了 HPA，在 Argo CD 開啟 `selfHeal` 時會發生什麼事？

**技能**

- 把 Lab 的 Application 改成放在自己的 AppProject，限制只能部署到 `gitops-lab`，再試著部署到另一個 Namespace，確認會被拒絕
- 為現有的 push 式部署加上每天一次的 `kubectl diff -k` 檢查，發現漂移時通知團隊

**情境**

- 團隊有一個正式叢集、三個服務、兩個人負責部署，有人提議導入 Argo CD，說明你會問哪些問題來判斷值不值得，以及如果先不導入，現在可以先補上哪些做法

## 重點整理

- **差別**：push 式只在部署時改叢集，GitOps 由叢集內的控制器持續比對並修正，重點是後者，不是 YAML 放在哪
- **憑證**：GitOps 讓 Pipeline 不必持有叢集憑證，但設定 Repo 的寫入權就變成部署權，要用分支保護與審核守住，控制器的權限也要縮小
- **接法**：Pipeline 建置一次、把 digest 寫進設定 Repo，再等線上回報新版本，才算部署完成
- **漂移與回滾**：HPA 管的欄位不要寫進 Git，緊急時先暫停同步，改完要回寫，回滾用 `git revert`
- **怎麼選**：一個叢集、少量服務用 push 式就好，多叢集、多團隊再評估 Argo CD 或 Flux

參考：[Argo CD Automated Sync](https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/)、[Argo CD Best Practices](https://argo-cd.readthedocs.io/en/stable/user-guide/best_practices/)、[Argo CD Diff Customization](https://argo-cd.readthedocs.io/en/stable/user-guide/diffing/)、[Flux Kustomization](https://fluxcd.io/flux/components/kustomize/kustomizations/)、[Flux HelmRelease](https://fluxcd.io/flux/components/helm/helmreleases/)、[Helm Upgrade](https://helm.sh/docs/helm/helm_upgrade/)、[create-github-app-token](https://github.com/actions/create-github-app-token)

新版本上去之後，系統到底健不健康要靠看得見，[下一篇](/posts/observability-otel/)談可觀測性三要素
