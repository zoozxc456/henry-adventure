---
title: Docker 容器化實戰：Namespace、Cgroups、Dockerfile 到 Compose
description: "容器不是輕量級 VM，而是被隔離的 Linux 行程，這篇從 Namespace 與 Cgroups 講起，拆解映像檔分層與 BuildKit，整理多階段建置、映像檔瘦身、Volume 與 Compose 編排的生產級寫法，也回答容器裡連 localhost 為什麼連不到資料庫、Mac 建的映像檔為什麼到伺服器跑不起來、日常開發怎麼用 Compose，最後用一個 Lab 全部串起來"
pubDate: 2026-11-06
tags: [docker, containers, dotnet, devops]
series: architect-handbook
draft: true
seriesOrder: 5
---

「在我電腦上明明可以跑」是軟體交付最古老的難題，程式碼一樣，但 OS 版本、函式庫、環境變數各不相同，容器把程式和所有執行期依賴打包成一個不可變的映像檔，讓開發、測試、正式環境跑的是同一份東西，前提是 CPU 架構也要對得上，用 Apple 晶片的 Mac 建置前先看下面的「CPU 架構」

Henry 剛開始用 Docker 時，把它當成「比較快的 VM」，直到遇到容器記憶體吃光整台主機、`docker stop` 每次都要等 10 秒、映像檔肥到 1GB，才回頭把原理補齊，範例以 Ubuntu 24.04 加官方 apt 套件庫的 Docker Engine 為準，主機使用 cgroup v2

## What：容器是被隔離的行程

| 比較 | 虛擬機 | 容器 |
| --- | --- | --- |
| 隔離層級 | 硬體虛擬化，每台有自己的核心 | 作業系統層級，**與主機共用核心** |
| 啟動時間 | 數十秒到數分鐘 | 毫秒到數秒，只是啟動一個行程 |
| 映像大小 | GB 等級 | MB 到數百 MB |
| 資源開銷 | 每台都要預留記憶體給 Guest OS | 幾乎等同直接執行行程 |
| 安全邊界 | 強，Hypervisor 隔離 | 較弱，核心漏洞可能影響所有容器 |
| 跨 OS | Linux 主機可以跑 Windows VM | Linux 容器需要 Linux 核心，Mac / Windows 上的 Docker Desktop 背後其實跑了一台 Linux VM |

**Docker 的元件鏈**

`docker` CLI 透過 `/var/run/docker.sock` 呼叫 dockerd，dockerd 用 gRPC 交給 containerd，containerd 為每個容器起一個 shim，shim 再呼叫 runc，runc 建立 Namespace、設定 Cgroups，然後 `exec` 你的程式

- **dockerd**：接收 CLI 請求，管理網路、Volume、建置
- **containerd**：拉映像檔、管理容器生命週期，Kubernetes 也直接使用它
- **shim**：讓 dockerd 或 containerd 重啟時，容器不會跟著死
- **runc**：依 OCI 規範實際建立容器，完成後就退出

> `docker` 群組等同 root：能碰 `docker.sock` 的人，就能 `docker run -v /:/host` 掛載整個主機檔案系統，只把真正需要的人加進群組，也**永遠不要把 docker.sock 掛進一般容器**，更多容器安全議題在 [DevSecOps 與容器安全](/posts/devsecops-container-security/)

## How：Namespace 決定看得到什麼

容器裡的行程以為自己是 PID 1、有自己的網卡和 hostname，其實它只是主機上一個普通行程

| Namespace | 隔離什麼 | Docker 預設 | 容器內的效果 |
| --- | --- | --- | --- |
| PID | 行程編號 | 獨立 | 主程式是 PID 1，看不到主機其他行程 |
| NET | 網卡、IP、路由、Port | 獨立（bridge） | 自己的 `eth0` 和 IP |
| MNT | 掛載點 | 獨立 | `/` 是映像檔內容 |
| UTS | hostname | 獨立 | 預設是容器 ID 前 12 碼 |
| IPC | 共享記憶體、訊息佇列 | 獨立 | 無法和其他容器共享記憶體 |
| USER | UID / GID 對應 | **預設不啟用** | 容器內的 root 就是主機的 root |
| CGROUP | cgroup 樹的視角 | cgroup v2 下預設 private | 只看到自己的 cgroup |

`--network host`、`--pid host` 這類參數會讓容器共用主機的 Namespace，等於拆掉那道牆，除錯方便但要謹慎

```bash
docker run -d --name ns-demo nginx:stable
PID=$(docker inspect -f '{{.State.Pid}}' ns-demo)   # 容器主程式在主機上的 PID

sudo ls -l /proc/$PID/ns          # 每個 Namespace 都是一個檔案
sudo lsns -p $PID                 # 列出它屬於哪些 Namespace
ps -o pid,user,cmd -p $PID        # 在主機上看，就是一個普通的 nginx

# nsenter：用主機的工具進入容器的 Namespace
sudo nsenter -t $PID -n ip addr   # 看容器的網卡與 IP
sudo nsenter -t $PID -u hostname  # 看容器的 hostname
```

`nsenter` 是除錯極簡映像檔的利器，Distroless 裡沒有 `sh`、`curl`、`ip`，`docker exec` 派不上用場，`nsenter -t <PID> -n` 只進入網路 Namespace，用的卻是主機上的工具，`ss -tlnp`、`curl`、`tcpdump` 都能在容器的網路環境裡直接跑

## How：Cgroups 決定能用多少

Namespace 只隔離視角，不限制資源，一個失控的容器照樣能吃光整台主機的記憶體，Cgroups 負責配額與統計

Ubuntu 22.04 起預設使用 cgroup v2，Docker 在 cgroup v2 主機上預設用 systemd cgroup driver，每個容器對應一個 scope：`/sys/fs/cgroup/system.slice/docker-<容器ID>.scope/`

```bash
docker info --format '{{.CgroupDriver}} / cgroup v{{.CgroupVersion}}'   # 預期 systemd / cgroup v2
```

| docker run 參數 | cgroup v2 檔案 | 內容 |
| --- | --- | --- |
| `--memory 256m` | `memory.max` | `268435456`，超過就 OOM Kill |
| `--memory-swap 256m`（和 memory 相同） | `memory.swap.max` | `0`，禁止用 swap |
| `--memory-reservation 128m` | `memory.low` | 記憶體吃緊時優先保留的軟性下限 |
| `--cpus 0.5` | `cpu.max` | `50000 100000`，每 100ms 最多用 50ms |
| `--pids-limit 100` | `pids.max` | `100`，防 Fork Bomb |

`docker run --memory 256m --cpus 0.5` 說穿了，就是把數字寫進這幾個檔案

> 不設記憶體上限就是允許吃光主機，`memory.max` 預設是 `max`，容器記憶體洩漏時，最後由主機的 OOM Killer 依 `oom_score` 挑行程殺，記憶體用量大的資料庫往往先遭殃，不一定是洩漏的那個容器，被 cgroup OOM Kill 的容器以 **exit code 137** 結束，`docker inspect -f '{{.State.OOMKilled}}' <容器>` 會是 `true`

.NET 從 Core 3.0 起就會讀 cgroup 限制來決定 GC 堆積上限和執行緒數量，所以在容器裡設好 `--memory`，GC 會自己收斂，不用額外調參數

## What：映像檔是一疊唯讀層

Dockerfile 裡每個會改變檔案系統的指令（`RUN`、`COPY`、`ADD`）都產生一個唯讀層，容器啟動時 Docker 在最上面再疊一層可寫層，容器內所有寫入都落在這裡

<figure class="diagram" tabindex="0">
  <img src="/diagrams/docker-containerization/image-layers.svg" alt="映像檔分層：底下是 FROM、RUN、COPY 產生的唯讀層，OverlayFS 把它們當作 lowerdir，最上面的容器可寫層是 upperdir，兩者合併成 merged 視圖掛給容器，修改唯讀層的檔案時會先複製到可寫層" width="600" height="340" loading="lazy" decoding="async">
  <figcaption>唯讀層可被多個容器共用，寫入一律落在最上面的可寫層</figcaption>
</figure>

- **OverlayFS（overlay2）**：把多個目錄（唯讀的 lowerdir、可寫的 upperdir）合併成一個 merged 視圖給容器用
- **Copy-on-Write**：容器改唯讀層裡的檔案時，先把整個檔案複製到可寫層再改，所以不適合在容器裡頻繁改寫大檔案，資料庫檔案請用 Volume
- **層可共用**：100 個容器跑同一個映像檔，唯讀層在磁碟上只存一份
- **儲存後端在演進**：較新版本的 Docker Engine 逐步改用 containerd image store，實體路徑不同，但分層和 Copy-on-Write 原理一樣

```bash
docker history nginx:stable          # 每層由哪個指令產生、佔多少空間
docker image inspect nginx:stable --format '{{len .RootFS.Layers}} layers'
```

**常見誤解：刪檔不會讓映像檔變小**

```dockerfile
# ❌ 映像檔仍然包含那 500MB
RUN curl -fsSLo /tmp/sdk.tar.gz https://example.com/sdk.tar.gz
RUN tar -xzf /tmp/sdk.tar.gz -C /opt && rm /tmp/sdk.tar.gz
```

第一個 `RUN` 已經把壓縮檔封存進一層了，第二層的 `rm` 只是加一個刪除標記（whiteout），檔案仍在下層，**下載、使用、清理必須在同一個 `RUN` 完成**，或者改用多階段建置

**BuildKit**

Docker Engine 23.0 起 BuildKit 是預設建置器：

- **並行建置**：互不依賴的 Stage 同時建置，用不到的 Stage 直接跳過
- **Cache Mount**：`RUN --mount=type=cache` 讓套件下載快取跨建置保留，但不寫進映像檔
- **Secret Mount**：`RUN --mount=type=secret` 建置時安全使用私有 Token，不留在任何一層
- **遠端快取**：`--cache-to` / `--cache-from` 把快取推到 Registry，CI 每次都是新機器也能命中，CI 整合在 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

Dockerfile 第一行建議寫 `# syntax=docker/dockerfile:1`，讓 BuildKit 用最新的穩定版語法

## How：Dockerfile 最佳實踐

**快取規則：變動越少越往上放**

BuildKit 由上往下檢查每個指令，某一層的輸入（指令內容或被 COPY 的檔案）一變，這層和之後所有層都要重建，所以順序是：基礎映像檔、依賴清單、安裝依賴、原始碼、建置

```dockerfile
# ❌ 原始碼改一行，npm ci 整個重跑
COPY . .
RUN npm ci

# ✅ 只有 package*.json 變動才重裝依賴
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
```

**.dockerignore：建置的第一道過濾**

`docker build .` 會把整個目錄當 Build Context 送給 BuildKit，沒有 `.dockerignore` 時，`.git`、`node_modules`、`bin/`、`obj/`、本機的 `.env` 全被送進去，拖慢建置、讓 `COPY . .` 快取一直失效，還可能把機密打包進映像檔

```txt
# .dockerignore
.git
.gitignore
**/node_modules
**/dist
**/bin
**/obj
**/*.log
**/.env
**/.env.*
Dockerfile*
compose*.yaml
.vscode
coverage
```

規則以 Context 根目錄為準，只寫 `bin` 或 `.env` 擋不到 `Api/bin`、`Api/.env`，要加 `**/` 才會比對每一層，尤其 `obj` 沒擋掉時，`COPY . .` 會用本機的版本蓋掉容器裡剛還原的結果

**多階段建置**

一個 Dockerfile 可以有多個 `FROM`，前面的 Stage 負責編譯，最後一個 Stage 只用 `COPY --from` 撿走成品，編譯器、原始碼、測試工具都不會進到最終映像檔

Go 服務靜態編譯加 Distroless 的版本：

```dockerfile
# syntax=docker/dockerfile:1
FROM golang:1.27 AS build
WORKDIR /src

COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download

COPY . .
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/app .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/app /app
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/app"]
```

- **`CGO_ENABLED=0`**：產出不依賴 glibc 的靜態執行檔，才能放進沒有任何函式庫的 `static` 映像檔
- **`-ldflags="-s -w"`**：拿掉除錯符號，再小一圈
- **`:nonroot`**：Distroless 內建 UID 65532 的非 root 使用者
- **標籤會更新**：Distroless 會隨 Debian 新版推出對應映像檔，選用前到官方 Repo 確認目前建議的版本

ASP.NET Core 也是同樣的思路，用 SDK 映像檔編譯、用精簡的 runtime 映像檔執行：

```dockerfile
# syntax=docker/dockerfile:1
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

# 先還原套件，只有 csproj 變動才重跑
COPY Api/Api.csproj Api/
RUN --mount=type=cache,target=/root/.nuget/packages dotnet restore Api/Api.csproj

COPY . .
RUN --mount=type=cache,target=/root/.nuget/packages \
    dotnet publish Api/Api.csproj -c Release -o /out --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled
WORKDIR /app
COPY --from=build /out .
USER $APP_UID
EXPOSE 8080
ENTRYPOINT ["dotnet", "Api.dll"]
```

chiseled 映像檔沒有 Shell 和套件管理器，概念上和 Distroless 一樣，.NET 8 起的官方映像檔預設聽 8080，並內建非 root 的 `app` 使用者（`$APP_UID`）

> 一般的 chiseled 映像檔不含 ICU 和時區資料，只能跑 Globalization Invariant 模式，`TimeZoneInfo.FindSystemTimeZoneById("Asia/Taipei")` 會丟例外，需要時區或多語系格式就改用 `aspnet:10.0-noble-chiseled-extra`

Node.js 則把正式依賴和建置分成兩個 Stage，讓 BuildKit 並行跑：

```dockerfile
# syntax=docker/dockerfile:1
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
RUN npm run build

FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
```

**建置時要用私有 Token：Secret Mount**

```dockerfile
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci
```

```bash
docker build --secret id=npmrc,src=$HOME/.npmrc -t myapp .
```

> 不要用 `ARG` 或 `ENV` 傳 Token，它們會留在映像檔的 metadata 和 `docker history` 裡，拿到映像檔的人都看得到，私有 NuGet feed 的帳密也是一樣，用 Secret Mount 掛 `nuget.config`

**CPU 架構：Mac 建的映像檔，伺服器跑不起來**

映像檔裡是編譯好的執行檔，有架構之分，Docker 預設替建置的這台機器建，Apple 晶片的 Mac 建出來是 `linux/arm64`，推到 x86 伺服器會出現 `exec format error` 或 `no matching manifest for linux/amd64`，先確認手上的是哪一種：

```bash
docker image inspect myapp --format '{{.Os}}/{{.Architecture}}'   # linux/arm64
docker buildx imagetools inspect nginx:stable                      # 遠端映像檔支援哪些平台
```

建置時用 `--platform linux/amd64` 指定目標，但不要整個 Dockerfile 都用模擬跑，QEMU 編譯很慢，而且 .NET 官方不支援在 QEMU 底下執行，正確做法是**編譯 Stage 用本機架構，由編譯器輸出目標架構**，前面的 .NET Dockerfile 改三行：

```dockerfile
FROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0 AS build
ARG TARGETARCH
WORKDIR /src

COPY Api/Api.csproj Api/
RUN --mount=type=cache,target=/root/.nuget/packages \
    dotnet restore Api/Api.csproj -a $TARGETARCH

COPY . .
RUN --mount=type=cache,target=/root/.nuget/packages \
    dotnet publish Api/Api.csproj -c Release -a $TARGETARCH -o /out --no-restore
# 最後的執行 Stage 不寫 --platform，會自動用目標架構
```

```bash
docker build --platform linux/amd64 -t myapp .
```

Go 的寫法一樣，在編譯指令前加 `GOARCH=$TARGETARCH`，最後一個 Stage 要跑 `RUN` 的話仍然需要模擬，所以盡量只放 `COPY`，最省事的是**正式映像檔一律由 CI 建**，在和伺服器同架構的 Runner 上跑，本機建的只拿來開發，流程見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

**基礎映像檔怎麼選**

| 基礎映像檔 | 大小（約） | Shell / 套件管理器 | 適用 | 注意 |
| --- | --- | --- | --- | --- |
| `scratch` | 0 | ❌ | 完全靜態的執行檔 | 連 CA 憑證、時區資料都沒有 |
| `distroless/static` | 2MB | ❌ | Go、Rust 靜態執行檔 | 含 CA 憑證與 tzdata，除錯靠 nsenter 或 `:debug` 標籤 |
| `distroless/base`、`cc` | 20MB 起 | ❌ | 需要 glibc 的執行檔 | 一樣沒 Shell |
| `alpine` | 8MB | ✅ `apk` | 需要少量工具的小映像檔 | 使用 musl libc |
| `*-slim` | 75MB 起 | ✅ `apt` | 一般語言執行環境 | 相容性最好 |
| 完整版（如 `node:24`） | 數百 MB 到 1GB | ✅ | 建置 Stage | 不適合當最終映像檔 |

> Alpine 的 musl 陷阱：第一，依賴 glibc 編譯的執行檔或原生套件可能直接跑不起來，第二，Python 這類語言的預編譯套件不一定有 musl 版，可能退回從原始碼編譯，建置反而更慢、映像檔更大，第三，DNS 解析與記憶體配置行為和 glibc 有差異，沒驗證過相容性的話，`*-slim` 通常是比較穩的預設

**瘦身檢查清單**

1. **多階段建置**：最終 Stage 只放執行需要的檔案
2. **apt 寫在同一個 RUN**：`apt-get update && apt-get install -y --no-install-recommends <套件> && rm -rf /var/lib/apt/lists/*`
3. **下載、解壓、清理同一層**
4. **善用 `.dockerignore`**
5. **找出最肥的層**：`docker history <映像檔>`，開源工具 `dive` 能逐層看檔案
6. **固定版本標籤**：`node:24-slim` 而不是 `latest`，要完全可重現就鎖 digest（`@sha256:…`）

**不一定要手寫 Dockerfile**

| 做法 | 適合 | 限制 |
| --- | --- | --- |
| 手寫 Dockerfile | 要裝系統套件、多語言、前後端一起建 | 每個服務一份，要自己跟上最佳實踐 |
| .NET SDK 直接發布 | 很多結構相同的 .NET 服務 | 不能在映像檔裡執行指令裝套件 |
| Podman 等相容工具 | 不想在主機上跑 root 的 daemon | Compose 與周邊工具的相容性要自己測 |

只有 .NET 程式、沒有額外系統套件，就用 SDK 發布，建置時不需要 Docker，需要 `apt-get install` 再回到 Dockerfile，Podman 換的是執行工具，吃的是同一份 Dockerfile，和前兩者不衝突：

```bash
dotnet publish Api -c Release --os linux --arch x64 /t:PublishContainer \
  -p ContainerRegistry=registry.example.com -p ContainerRepository=team/api
```

基礎映像檔、標籤、使用者都寫在 csproj 的屬性，多個服務共用時放進 `Directory.Build.props` 就好，見[官方說明](https://learn.microsoft.com/dotnet/core/containers/sdk-publish)

## How：資料持久化

容器的可寫層會隨容器刪除消失，要留的資料都得掛到容器外

| 比較 | Named Volume | Bind Mount | tmpfs |
| --- | --- | --- | --- |
| 存放位置 | Docker 管理的目錄 | 主機上指定路徑 | 記憶體 |
| 生命週期 | 獨立於容器，要手動刪 | 跟著主機檔案 | 容器停止就消失 |
| 適用 | 資料庫、上傳檔案等**正式環境狀態資料** | 開發時掛原始碼、掛入設定檔 | 暫存檔、Session、不能落地的敏感資料 |
| 可攜性 | 高 | 低，路徑寫死在主機 | — |
| 權限 | 第一次掛載會複製映像檔裡該目錄的內容與權限 | 直接用主機的 UID / GID，常和容器內使用者不一致 | — |

```bash
# Named Volume
docker volume create pgdata
docker run -d --name pg -e POSTGRES_PASSWORD=secret \
  -v pgdata:/var/lib/postgresql/data postgres:17

# Bind Mount（唯讀掛設定檔）
docker run -d -v "$PWD/nginx.conf:/etc/nginx/nginx.conf:ro" -p 127.0.0.1:8080:80 nginx:stable

# tmpfs
docker run -d --tmpfs /tmp:size=64m myapp

# 腳本裡推薦用 --mount，參數錯了會直接報錯
docker run -d --mount type=volume,source=uploads,target=/data myapp
```

> 資料庫的 Volume 同一時間只能掛給一個執行中的資料庫容器，PostgreSQL 靠鎖檔防止重複啟動，但兩個容器的 PID 和 IPC Namespace 各自獨立，這道檢查可能失效，兩個實例同時寫同一份 `pgdata` 會毀損資料，要換容器先停掉舊的

> Bind Mount 的 UID 不一致：容器內以 UID 1000 執行，寫入主機上 UID 1001 的目錄就會 Permission denied，解法是讓兩邊 UID 對齊（`docker run --user "$(id -u):$(id -g)"`），或改用 Named Volume，權限觀念見 [Linux 系統與 CLI 自動化](/posts/linux-cli-automation/)

**Volume 備份與還原**

```bash
# 備份：臨時容器同時掛 Volume 和主機目錄
docker run --rm \
  -v pgdata:/data:ro \
  -v "$PWD":/backup \
  alpine tar -czf /backup/pgdata-$(date +%F).tar.gz -C /data .

# 還原到新的 Volume
docker volume create pgdata-restore
docker run --rm \
  -v pgdata-restore:/data \
  -v "$PWD":/backup:ro \
  alpine tar -xzf /backup/pgdata-2026-11-06.tar.gz -C /data
```

資料庫請優先用原生工具，直接打包執行中的資料目錄可能拿到不一致的檔案，PostgreSQL 用 `pg_dump` 或 `pg_basebackup`（細節在 [PostgreSQL 高可用與災難復原](/posts/postgresql-ha-dr/)），或者備份前先停容器

> `docker volume prune` 的行為在 Docker 23.0 改了：預設只刪匿名 Volume，加 `-a` 才會刪所有沒被使用的 Named Volume，在正式主機跑任何 `prune -a` 之前，先 `docker volume ls` 看清楚

## How：容器之間怎麼連線

程式放進容器後最常見的第一個錯誤，是連線字串還寫 `Host=localhost`，每個容器有自己的 NET Namespace，**容器裡的 localhost 是容器自己**，不是主機，也不是隔壁的資料庫，結果就是 Connection refused

| 從哪裡連到哪裡 | 位址寫什麼 |
| --- | --- |
| 容器到容器 | 容器或服務名稱，加容器內的 Port：`db:5432` |
| 主機或外部到容器 | `ports` 對外的那個 Port：`127.0.0.1:15432` |
| 容器到主機上的程式 | `host.docker.internal:<主機 Port>` |

先問「連線從哪裡發起」就選得出來，`ports` 只給容器外面用，容器之間互連不需要它，資料庫沒有外部要連就不要寫

**名稱只在自訂網路裡解析得到**，`docker run` 沒指定網路時用的是預設 bridge，只能用 IP 互連，而 IP 重建容器後就可能換掉，所以要自己建一個：

```bash
docker network create backend
docker run -d --name db --network backend -e POSTGRES_PASSWORD=secret postgres:17
docker run --rm --network backend postgres:17 pg_isready -h db   # 用名稱就連得到
```

Compose 會自動替每個專案建一個自訂網路，服務名稱直接就能用：

```yaml
services:
  api:
    environment:
      # db 是服務名稱，5432 是容器內的 Port
      ConnectionStrings__Default: Host=db;Port=5432;Database=app;Username=app;Password=${DB_PASSWORD}
    extra_hosts:
      - "host.docker.internal:host-gateway"   # Linux 要加，Docker Desktop 內建
```

從容器連回主機時，主機上的程式不能只聽 `127.0.0.1`，在 Linux 上封包是從 bridge 網卡進來的，連不到就先用 `ss -tlnp` 看它綁在哪，`ports` 對外開放和 ufw 擋不住的問題，見[網路協定與 HTTP](/posts/network-protocols-http/)

## How：Docker Compose 編排

**Compose v2 的現況**

- **指令**：`docker compose`（Go 寫的 CLI Plugin），舊的 Python 版 `docker-compose` 已停止維護
- **檔名**：預設 `compose.yaml`，仍相容 `docker-compose.yml`
- **`version:` 欄位**：已過時，Compose 會忽略並警告，新檔案直接省略

**啟動順序不等於服務就緒**

`depends_on` 只寫服務名稱時，只保證先啟動容器，不保證資料庫已經能連，應用一啟動就連線失敗是最常見的問題，正解是搭配 `healthcheck`：

```yaml
services:
  api:
    build: .
    depends_on:
      db:
        condition: service_healthy   # db 健康檢查通過才啟動 api
        restart: true                # 用 Compose 重啟或更新 db 時，api 跟著重啟
  db:
    image: postgres:17
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U app -d app"]
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 10s
```

Compose 先啟動 db，每 5 秒跑一次 `pg_isready`，回報 healthy 之後才啟動 api，`-h 127.0.0.1` 不能省，官方映像檔第一次初始化時會先起一個只聽 Unix Socket 的暫時伺服器，不指定的話會太早回報 healthy

`service_healthy` 只管第一次啟動，db 之後當掉、由 restart policy 自動拉起時，api 不會跟著重啟，應用本身仍要有連線重試

| condition | 意義 |
| --- | --- |
| `service_started` | 依賴容器已啟動（預設） |
| `service_healthy` | 依賴容器的 healthcheck 回報 healthy |
| `service_completed_successfully` | 依賴容器跑完且 exit code 0，適合資料庫 Migration 這種一次性任務，例如 EF Core 的 migration bundle |

**`.env` 和 `env_file` 不一樣**

| 機制 | 作用對象 | 用途 |
| --- | --- | --- |
| 專案目錄的 `.env` | **Compose 檔案本身** | 替換 `compose.yaml` 裡的 `${VAR}`，例如映像檔標籤、Port |
| `env_file:` | **容器內的環境變數** | 把檔案內容注入容器 |
| `environment:` | **容器內的環境變數** | 直接在 YAML 宣告 |

```bash
docker compose config    # 輸出替換後的最終設定，查「變數到底有沒有生效」的第一步
```

**Profiles、Secrets 與資源限制**

- **Profiles**：除錯工具、管理介面標上 `profiles: ["debug"]`，平常 `up` 不啟動，需要時 `docker compose --profile debug up -d`
- **Secrets**：密碼放檔案，以 `secrets:` 掛到 `/run/secrets/<名稱>`，搭配官方映像檔支援的 `*_FILE` 變數（如 `POSTGRES_PASSWORD_FILE`），比寫在 `environment:` 安全
- **資源限制**：`deploy.resources.limits` 的 `cpus` 和 `memory` 在一般 `docker compose up` 下也生效

```bash
docker compose up -d --wait        # 等所有服務 healthy 才返回，適合 CI 和部署腳本
docker compose ps
docker compose logs -f api
docker compose exec db psql -U app
docker compose up -d --build api   # 只重建並重啟 api
docker compose down                # 刪容器和網路，保留 Volume
docker compose down -v             # 連 Volume 一起刪，資料會消失
```

**日常開發：不要每改一行就重建映像檔**

最省事的做法是**只把資料庫、Redis 這類依賴放進容器，應用在本機跑**，除錯器、熱重載都照舊，`docker compose up -d db` 之後 `dotnet watch`，連線字串用 `Host=localhost`，因為這次連線是從主機發起的

應用也要在容器裡跑時（例如依賴 Linux 才有的套件），把開發設定放進 `compose.override.yaml`，`docker compose up` 會自動合併它，正式的 `compose.yaml` 不用動：

```yaml
# compose.override.yaml：只給開發用
services:
  db:
    ports:
      - "127.0.0.1:5432:5432"      # 讓本機的程式和資料庫工具連進來
  api:
    build:
      target: build                # 停在有 SDK 的 Stage
    command: dotnet watch run --project Api --no-launch-profile
    environment:
      ASPNETCORE_ENVIRONMENT: Development
      ASPNETCORE_HTTP_PORTS: 8080
    volumes:
      - nuget:/root/.nuget/packages
    develop:
      watch:
        - action: sync             # 改程式碼：同步進容器，由 dotnet watch 熱重載
          path: ./Api
          target: /src/Api
          ignore: [bin/, obj/]
        - action: rebuild          # 改套件：重建映像檔
          path: ./Api/Api.csproj

volumes:
  nuget:
```

```bash
docker compose up --watch                       # 開發：自動合併 override
docker compose -f compose.yaml up -d --wait     # 正式：明確指定檔案，不會讀到 override
```

`compose watch` 負責把檔案送進容器，`dotnet watch` 負責重新編譯，兩個搭配才有熱重載，實測改一行約 3 秒後生效，伺服器上部署一定要加 `-f compose.yaml`，或根本不要把 override 檔放上去

Compose 適合單機部署、開發和測試，需要跨主機排程、自動擴縮、滾動更新時，就輪到 [Kubernetes](/posts/kubernetes-cluster/) 了

## Where：維運必知的三件事

**日誌會塞爆磁碟**

預設的 `json-file` 日誌驅動**不會自動輪替**，在 `/etc/docker/daemon.json` 設全域預設值：

```json
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  }
}
```

```bash
sudo systemctl restart docker   # 會停掉所有容器，設定只對之後新建的容器生效，既有容器要重建
```

> 重啟 Docker daemon 預設會停掉這台主機上**所有**執行中的容器，沒設 restart policy 的不會自己回來，正式環境要排維護時段，或先在 `daemon.json` 加 `"live-restore": true`，用 `sudo systemctl reload docker` 載入，之後重啟 daemon 時容器會繼續跑

也可以改用 `"log-driver": "local"`，預設就會輪替並壓縮，要集中收集日誌請看 [可觀測性三要素](/posts/observability-otel/)

**磁碟清理**

```bash
docker system df                              # 映像檔、容器、Volume、建置快取各佔多少
docker image prune                            # 懸空映像檔
docker image prune -a --filter "until=168h"   # 超過 7 天且沒被使用的映像檔
docker builder prune --reserved-space 10GB    # 建置快取只留 10GB，舊版參數叫 --keep-storage
docker container prune                        # 已停止的容器
```

**PID 1 與優雅關閉**

`docker stop` 先送 SIGTERM，等 10 秒（`-t` 可調）再送 SIGKILL，容器內的 PID 1 有兩個特殊之處：

1. **核心不會對 PID 1 套用訊號的預設行為**：程式沒自己註冊 SIGTERM 處理，SIGTERM 會被忽略，只能等 10 秒被強制殺掉
2. **PID 1 要負責回收殭屍行程**：主程式產生子行程卻不 `wait()`，殭屍會越積越多

| 寫法 | PID 1 是誰 | 結果 |
| --- | --- | --- |
| `CMD node server.js`（Shell form） | `/bin/sh -c` | sh 不會轉發 SIGTERM，要等滿 10 秒，有些 Shell 會直接 exec 成 node，行為不固定，不要賭 |
| `CMD ["node", "server.js"]`（Exec form） | node | 收得到 SIGTERM，但程式要自己處理 |
| Exec form + `docker run --init`（Compose 寫 `init: true`） | tini | tini 轉送訊號並回收殭屍，最省心 |

```javascript
// Node.js：收到 SIGTERM 停止接新請求，處理完再結束
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
```

ASP.NET Core 的 Generic Host 預設就會處理 SIGTERM，但要用 Exec form 啟動，而且關機等待時間 `HostOptions.ShutdownTimeout` 預設是 30 秒（.NET 6 起），比 `docker stop` 的 10 秒長，跑得久的請求會被 SIGKILL 砍斷，要嘛用 `docker stop -t 35`（Compose 寫 `stop_grace_period: 35s`），要嘛把 `ShutdownTimeout` 降到 10 秒以下

| `--restart` | 行為 | 建議 |
| --- | --- | --- |
| `no` | 不自動重啟（預設） | 一次性任務 |
| `on-failure[:N]` | exit code 非 0 才重啟，可限次數 | 批次任務 |
| `unless-stopped` | 除非手動停止，否則一律重啟（含主機重開機） | 單機長駐服務的常用選擇 |
| `always` | 一律重啟，手動停止後 daemon 重啟時仍會再啟動 | 很少需要 |

## Lab：瘦身、資源限制到 Compose 編排

目標：用多階段建置瘦身並驗證快取、看 cgroup v2 檔案、用 nsenter 進 Namespace、觸發一次 OOM Kill、用 Compose 編排 App 加 PostgreSQL，Lab 用 Go 寫服務，因為靜態執行檔最能看出瘦身效果

**Step 0：環境確認**

```bash
docker version --format 'Engine {{.Server.Version}}'
docker compose version
docker info --format '{{.CgroupDriver}} / cgroup v{{.CgroupVersion}}'
mkdir -p ~/docker-lab && cd ~/docker-lab
```

**Step 1：最小的 Go 服務**

```go
// main.go
package main

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"time"
)

func main() {
	// 映像檔裡沒有 curl，讓執行檔自己提供健康檢查子命令
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		client := http.Client{Timeout: 2 * time.Second}
		resp, err := client.Get("http://127.0.0.1:8080/healthz")
		if err != nil || resp.StatusCode != http.StatusOK {
			os.Exit(1)
		}
		os.Exit(0)
	}

	host, _ := os.Hostname()
	http.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintln(w, "ok")
	})
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "hello from %s\n", host)
	})
	log.Println("listening on :8080")
	log.Fatal(http.ListenAndServe(":8080", nil))
}
```

```txt
// go.mod
module demo

go 1.27
```

```txt
# .dockerignore
.git
*.tar.gz
db_password.txt
```

**Step 2：單階段 vs 多階段**

```dockerfile
# Dockerfile.naive
FROM golang:1.27
WORKDIR /src
COPY . .
RUN go build -o /app .
CMD ["/app"]
```

```dockerfile
# syntax=docker/dockerfile:1
# Dockerfile（syntax 一定要在第一行，前面有註解就會失效）
FROM golang:1.27 AS build
WORKDIR /src
# 這個範例沒有外部依賴，有依賴的專案要一併 COPY go.sum 並先 go mod download
COPY go.mod ./
COPY *.go ./
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/app .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/app /app
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/app"]
```

```bash
docker build -f Dockerfile.naive -t demo-app:naive .
docker build -t demo-app:multistage .
docker images demo-app
```

`naive` 會在 800MB 以上，`multistage` 在 10MB 以內（實際數字依版本和儲存後端略有差異），再只改原始碼看快取：

```bash
echo '// trigger rebuild' >> main.go
docker build --progress=plain -t demo-app:multistage . 2>&1 | grep -E 'CACHED|\[build'
```

`FROM` 和 `COPY go.mod` 會顯示 `CACHED`，只有 `COPY *.go` 之後重跑，`go build` 因為有 Cache Mount，也只重編變動的部分

**Step 3：資源限制與 cgroup 檔案**

```bash
docker run -d --name limited \
  --memory 256m --memory-swap 256m --cpus 0.5 --pids-limit 100 \
  -p 127.0.0.1:8080:8080 demo-app:multistage

curl -s http://127.0.0.1:8080/          # hello from <容器 ID>

CID=$(docker inspect -f '{{.Id}}' limited)
CG=/sys/fs/cgroup/system.slice/docker-$CID.scope
cat $CG/memory.max $CG/memory.swap.max $CG/cpu.max $CG/pids.max
docker stats --no-stream limited
```

```txt
268435456
0
50000 100000
100
```

**Step 4：沒有 Shell 的容器怎麼除錯**

```bash
docker exec -it limited sh
# 失敗：exec: "sh": executable file not found in $PATH

PID=$(docker inspect -f '{{.State.Pid}}' limited)
sudo lsns -p $PID
sudo nsenter -t $PID -n ss -tlnp         # 用主機的 ss 看容器內的監聽狀態
sudo nsenter -t $PID -u hostname         # 容器 ID 前 12 碼
```

**Step 5：觸發並辨識 OOM Kill**

```bash
docker run --name oom-demo --memory 64m --memory-swap 64m alpine sh -c 'tail /dev/zero'
echo "exit code: $?"                                         # 137
docker inspect -f 'OOMKilled={{.State.OOMKilled}}' oom-demo  # OOMKilled=true
sudo journalctl -k --since "5 min ago" | grep -i -m 3 'out of memory'
```

`tail /dev/zero` 會一直找永遠不會出現的換行字元，持續把資料塞進記憶體，是測記憶體上限的經典手法，137 = 128 + 9（SIGKILL）

**Step 6：Compose 編排 App + PostgreSQL**

```yaml
# compose.yaml
name: demo

services:
  app:
    build: .
    image: demo-app:multistage
    ports:
      - "127.0.0.1:8080:8080"
    depends_on:
      db:
        condition: service_healthy
    healthcheck:
      test: ["CMD", "/app", "healthcheck"]
      interval: 10s
      timeout: 3s
      retries: 3
      start_period: 5s
    deploy:
      resources:
        limits:
          cpus: "0.50"
          memory: 128M
    restart: unless-stopped

  db:
    image: postgres:17
    environment:
      POSTGRES_USER: app
      POSTGRES_DB: app
      POSTGRES_PASSWORD_FILE: /run/secrets/db_password
    secrets:
      - db_password
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h 127.0.0.1 -U app -d app"]
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 10s
    restart: unless-stopped

  adminer:
    image: adminer
    profiles: ["debug"]
    ports:
      - "127.0.0.1:8081:8080"
    depends_on:
      db:
        condition: service_healthy

volumes:
  pgdata:

secrets:
  db_password:
    file: ./db_password.txt
```

> `postgres:18` 起官方映像檔的預設資料目錄改成帶版本號的路徑，並建議把 Volume 掛到 `/var/lib/postgresql` 而不是 `/var/lib/postgresql/data`，升級主版本前一定要讀映像檔的 Release Notes，掛錯路徑資料會寫進容器的可寫層，容器一刪就沒了，這個 Lab 用 `postgres:17` 和傳統路徑

```bash
docker rm -f limited                    # Step 3 的容器還佔著 8080，不移除 app 會啟動失敗
openssl rand -base64 24 > db_password.txt
docker compose up -d --build --wait
docker compose ps                       # app 和 db 都是 (healthy)
curl -s http://127.0.0.1:8080/
```

這個 Go 服務沒有真的連資料庫，換成你的服務時，連線位址就寫 `db:5432`，`db` 沒有 `ports`，從主機是連不到的，要看資料就用 `docker compose exec` 或 adminer，登入頁的伺服器欄位一樣填 `db`

驗證 Volume 持久化：

```bash
docker compose exec db psql -U app -d app \
  -c "CREATE TABLE notes (id serial PRIMARY KEY, body text);" \
  -c "INSERT INTO notes (body) VALUES ('persist me');"

docker compose down                     # 容器和網路刪了，Volume 還在
docker volume ls | grep pgdata          # demo_pgdata
docker compose up -d --wait
docker compose exec db psql -U app -d app -c "SELECT * FROM notes;"   # 資料還在
```

開 debug Profile，並在停機狀態備份 Volume：

```bash
docker compose --profile debug up -d    # adminer 在 http://127.0.0.1:8081

docker compose stop db
docker run --rm -v demo_pgdata:/data:ro -v "$PWD":/backup alpine \
  tar -czf /backup/pgdata.tar.gz -C /data .
docker compose start db
ls -lh pgdata.tar.gz
```

**清理**

```bash
docker compose --profile debug down -v
docker rm -f limited oom-demo ns-demo 2>/dev/null
docker image rm demo-app:naive demo-app:multistage
cd ~ && rm -rf ~/docker-lab
```

## 自我檢查

**知識**

- 容器內 `ps` 看到主程式是 PID 1，在主機上卻是 PID 23817，是哪個 Namespace 造成的？兩個數字是什麼關係？
- 在第二個 `RUN` 刪掉第一個 `RUN` 下載的 500MB 檔案，為什麼映像檔沒變小？提出兩種解法
- `depends_on: [db]` 和 `condition: service_healthy` 差在哪？為什麼前者常讓應用啟動失敗？
- API 和資料庫都在 Compose 裡，連線字串寫 `Host=localhost;Port=15432` 會連到哪裡？應該怎麼寫？

**技能**

- 把團隊某個服務的 Dockerfile 改寫成多階段建置，比較前後的映像檔大小和 CI 建置時間，用 `docker history` 說明瘦身來自哪幾層
- 不用 `docker exec`，在一個 Distroless 容器的網路 Namespace 裡，用主機的 `tcpdump` 抓它對外的 HTTP 請求

**情境**

- 同事用 Mac 建好映像檔推上去，伺服器出現 `exec format error`，說明原因，並提出一個立刻能用的解法和一個長期做法
- 凌晨告警，一台 Docker 主機磁碟突破 95%，`du` 顯示 `/var/lib/docker` 最大，列出 15 分鐘內的排查與止血 SOP，涵蓋 `docker system df`、容器日誌、懸空映像檔、建置快取、Volume，並標出哪些操作不可逆、執行前要誰確認

## 重點整理

- **核心原理**：容器是被 Namespace 隔離、被 Cgroups 限制的行程，懂這點就能用 `nsenter`、`/proc`、`/sys/fs/cgroup` 除錯，每個正式容器都要設記憶體上限，把 exit code 137 加 `OOMKilled=true` 納入告警
- **Dockerfile**：多階段建置、Distroless 或 slim、非 root 使用者三件套，指令依變動頻率排列，搭配 `.dockerignore` 和 Cache Mount，機密只走 Secret Mount，正式映像檔由 CI 依伺服器架構建置
- **網路**：容器裡的 localhost 是自己，互連用服務名稱加容器內 Port，`ports` 只給外部用
- **資料與編排**：狀態放 Named Volume，資料庫備份用原生工具，Compose 用 `healthcheck` 加 `service_healthy` 管啟動順序，`daemon.json` 設日誌輪替，定期看 `docker system df`

參考：[Building best practices](https://docs.docker.com/build/building/best-practices/)、[Multi-stage builds](https://docs.docker.com/build/building/multi-stage/)、[Compose file reference](https://docs.docker.com/reference/compose-file/)、[Control Group v2](https://docs.kernel.org/admin-guide/cgroup-v2.html)、[distroless](https://github.com/GoogleContainerTools/distroless)

容器跑起來了，[下一篇](/posts/kafka-event-driven/)用容器架一套 Kafka，進入事件驅動架構
