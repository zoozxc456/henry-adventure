---
title: Linux 系統與 CLI 自動化：權限、systemd 到排錯工具箱
description: "維運每天只做三件事：搞懂系統怎麼運作、把重複工作自動化、出事時查得出來，這篇從 FHS、權限、行程、systemd 講到生產級 Bash、Cron 與 systemd Timer，再整理一套分層排錯 SOP，服務活著卻 CPU 滿載、卡住或記憶體一直漲時怎麼看進 .NET 行程，最後是一個完整 Lab"
pubDate: 2026-11-06
tags: [linux, bash, systemd, devops]
series: architect-handbook
draft: true
seriesOrder: 1
---

.NET 應用從 IIS 搬到 Linux 之後，Henry 發現真正難的不是程式碼，而是半夜 on-call 時，面對一台陌生主機不知道從哪裡查起，這篇把維運最常用的三件事整理起來：系統怎麼運作、重複的工作怎麼自動化、出事時怎麼查

範例以 Ubuntu 24.04 LTS 為準，RHEL / Rocky 系列有差異的地方會另外註明

## What：FHS 與「一切皆檔案」

剛接手一台伺服器，最常問的是「設定檔在哪？日誌在哪？這程式裝去哪了？」Linux 用 FHS（Filesystem Hierarchy Standard）規定每個目錄的用途，記住規則，任何一台機器都能很快上手

| 目錄 | 用途 | 常見操作 |
| --- | --- | --- |
| `/etc` | 系統與服務設定檔 | `nginx/`、`ssh/sshd_config`、`systemd/system/` |
| `/var/log` | 日誌 | `syslog`、`auth.log`、`nginx/access.log` |
| `/var/lib` | 服務的持久化資料 | `postgresql/`、`docker/` |
| `/usr/bin`、`/usr/sbin` | 套件管理器裝的執行檔 | `which nginx` 查位置 |
| `/usr/local` | 自己編譯或手動安裝的程式 | 自製腳本放 `/usr/local/bin` |
| `/opt` | 第三方獨立套件 | 商用軟體、解壓即用的應用 |
| `/home`、`/root` | 使用者與 root 的家目錄 | `~/.ssh/authorized_keys` |
| `/tmp` | 暫存，重開機可能被清掉 | 權限是 `1777`（Sticky Bit） |
| `/run` | 執行期資料（tmpfs，重開即清） | PID 檔、Socket 檔 |
| `/proc`、`/sys` | 核心與硬體資訊的虛擬檔案系統 | `/proc/cpuinfo`、`/proc/<pid>/` |
| `/dev` | 裝置檔 | `/dev/sda`、`/dev/null` |

Linux 把硬碟、終端機、行程資訊甚至 Socket 都抽象成檔案，所以同一套 `cat`、`grep`、`ls` 就能看幾乎所有系統狀態：

```bash
cat /proc/loadavg                              # 系統負載
head /proc/meminfo                             # 記憶體細節
sudo ls /proc/$(pgrep -o nginx)/fd | wc -l     # nginx master 開了多少檔案描述符
df -h                                          # 各掛載點容量
sudo du -sh /var/log/* | sort -h               # 哪個日誌目錄最肥
lsblk                                          # 磁碟與分割區
```

> 磁碟明明還有空間卻寫不進檔案？每個檔案都佔一個 inode，大量小檔（Session、快取）可能先把 inode 用完，用 `df -i` 檢查，反過來，`df` 顯示滿了但 `du` 加總不到，通常是檔案被 `rm` 掉了卻還被行程開著，用 `sudo lsof +L1` 找出來，重啟那個行程空間才會真的釋放

## What：權限是「誰 × 能做什麼」

以 `-rwxr-x--- 1 deploy www-data 4096 Nov 6 10:00 deploy.sh` 為例：

- **第 1 字元**：檔案類型，`-` 一般檔、`d` 目錄、`l` 符號連結
- **第 2–4 字元**：擁有者（u）權限，這裡是 `rwx`
- **第 5–7 字元**：群組（g）權限，這裡是 `r-x`
- **第 8–10 字元**：其他人（o）權限，這裡是 `---`
- **第 3、4 欄**：擁有者 `deploy`、群組 `www-data`

r / w / x 在檔案和目錄上的意思不一樣，這是最常被誤解的地方：

| 權限 | 數字 | 對檔案 | 對目錄 |
| --- | --- | --- | --- |
| r | 4 | 讀取內容 | 列出目錄裡的檔名（`ls`） |
| w | 2 | 修改內容 | 在目錄裡新增、刪除、改名（要搭配 x） |
| x | 1 | 執行 | **進入目錄**（`cd`）並存取裡面的檔案 |

> Nginx 403 的經典成因：檔案本身是 `644`，但上層某個目錄少了 `x`，worker 沒辦法「穿越」路徑，用 `namei -l /var/www/app/index.html` 一次列出整條路徑每一層的權限，另外記得：能不能刪檔案看的是**目錄**的 w，不是檔案本身

**chmod / chown 常用寫法**

```bash
# 數字法：r=4, w=2, x=1，u / g / o 各自加總
chmod 640 /etc/app/config.yaml        # rw-r-----：擁有者讀寫、群組唯讀
chmod 750 /srv/app                    # rwxr-x---：群組可進入、其他人禁止
chmod 600 ~/.ssh/id_ed25519           # 私鑰只能自己讀，否則 ssh 會拒用

# 符號法：只改某一位
chmod u+x deploy.sh
chmod -R g+rX /srv/app                # 大寫 X：只對目錄（或已可執行的檔案）加 x

# 目錄和檔案分開設
find /srv/app -type d -exec chmod 750 {} +
find /srv/app -type f -exec chmod 640 {} +
chmod 750 /srv/app/bin/server          # 上一行會拿掉所有檔案的 x，執行檔要補回來

# 擁有者與群組
chown -R deploy:www-data /srv/app
chown :www-data /srv/app/storage      # 只改群組

# 檢查
stat -c '%a %U:%G %n' /srv/app/*
namei -l /srv/app/public/index.html
```

**umask：新檔案的預設權限**

- **基準**：新檔案從 `666` 開始、新目錄從 `777` 開始，再遮掉 umask 指定的位元
- **`022`**：檔案 `644`、目錄 `755`，root 和 systemd 服務的預設值
- **`002`**：檔案 `664`、目錄 `775`，適合多人共用，Ubuntu 一般使用者登入後通常就是這個值
- **systemd 服務**：unit file 寫 `UMask=0027`，服務產生的檔案預設不給其他人讀

**特殊權限：SUID、SGID、Sticky Bit**

| 名稱 | 數字 | 設在 | 效果 | 經典例子 |
| --- | --- | --- | --- | --- |
| SUID | 4 | 執行檔 | 以檔案擁有者身分執行 | `/usr/bin/passwd`（`-rwsr-xr-x`） |
| SGID | 2 | 目錄 | 裡面新建的檔案繼承目錄的群組 | 團隊共用目錄 |
| Sticky Bit | 1 | 目錄 | 只有擁有者能刪自己的檔案 | `/tmp`（`drwxrwxrwt`） |

```bash
chmod 2775 /srv/shared                    # SGID + rwxrwxr-x
sudo find / -perm -4000 -type f 2>/dev/null   # 資安稽核：列出所有 SUID 程式，沒 sudo 會漏掉讀不到的目錄
```

當「一個擁有者加一個群組」不夠用，例如 CI Runner 要讀部署目錄，但不想把它加進群組，就用 ACL：

```bash
setfacl -R -m u:ci-runner:rX /srv/app     # 既有的目錄與檔案：額外授權讀取與進入
setfacl -R -d -m u:ci-runner:rX /srv/app  # 預設 ACL：之後新增的檔案自動繼承
getfacl /srv/app                          # ls -l 權限尾端會多一個 +
```

**最小權限原則的實踐清單**

- **服務用專屬系統帳號**：`useradd --system --no-create-home --shell /usr/sbin/nologin app`
- **起點是 `750` / `640`**：目錄 750、檔案 640，永遠不要 `chmod 777`
- **sudo 權限放 `/etc/sudoers.d/`**：用 `visudo -f` 編輯，語法錯了才不會把自己鎖在門外

## What：行程、狀態與訊號

每個行程都有 PID 和父行程 PPID，PID 1 是 systemd，是所有使用者空間行程的祖先，行程用 `fork()` 複製自己、`exec()` 載入新程式，結束後由父行程呼叫 `wait()` 回收

| 狀態 | 代碼 | 說明 | 維運意義 |
| --- | --- | --- | --- |
| Running / Runnable | R | 在 CPU 上或排隊等 CPU | 長期多於核心數代表 CPU 不夠 |
| Interruptible Sleep | S | 等事件（網路、計時器） | 絕大多數行程的常態 |
| Uninterruptible Sleep | D | 等 I/O，訊號打不斷 | 大量 D 代表磁碟或 NFS 有問題，`kill -9` 也殺不掉 |
| Stopped | T | 被 SIGSTOP 或 Ctrl+Z 暫停 | 用 `fg` 或 SIGCONT 恢復 |
| Zombie | Z | 已結束但父行程還沒回收 | 不佔 CPU 和記憶體，但會佔一個 PID，大量出現代表父程式有 bug，PID 用完就開不了新行程 |

狀態之間的轉換：fork 之後進入 R，等網路或計時器就進 S、等磁碟 I/O 就進 D，事件到了再回 R，收到 SIGSTOP 進 T、SIGCONT 回 R，結束後變成 Z，直到父行程 `wait` 回收

| 訊號 | 編號 | 預設行為 | 使用時機 |
| --- | --- | --- | --- |
| SIGHUP | 1 | 終止 | 很多守護程式約定為「重新載入設定」，例如 Nginx reload |
| SIGINT | 2 | 終止 | 終端機按 Ctrl+C |
| SIGKILL | 9 | 強制終止，不能攔截 | 最後手段，程式來不及清理，可能留下壞資料 |
| SIGTERM | 15 | 終止，可攔截 | **優雅關閉的標準訊號**，`kill` 和 `systemctl stop` 的預設 |
| SIGSTOP / SIGCONT | 19 / 18 | 暫停 / 繼續 | 除錯時凍結行程 |

ASP.NET Core 的 Generic Host 收到 SIGTERM 會觸發 `IHostApplicationLifetime.ApplicationStopping`，正在處理的請求有機會跑完，這也是為什麼 `kill -9` 要留到最後

```bash
ps aux --sort=-%cpu | head -10     # CPU 前 10 名
ps aux --sort=-%mem | head -10     # 記憶體前 10 名
ps -ef --forest                    # 樹狀顯示父子關係
pgrep -a nginx                     # 依名稱找 PID
kill -15 <PID>                     # 先禮
kill -9 <PID>                      # 後兵
sudo lsof -p <PID>                 # 該行程開了哪些檔案與連線
sudo lsof -i :8080                 # 誰佔了 8080
sudo renice +10 -p <PID>           # 降低優先權
```

**top 怎麼讀**

```txt
top - 10:15:02 up 12 days,  3:41,  1 user,  load average: 3.52, 2.10, 1.05
Tasks: 213 total,   2 running, 211 sleeping,   0 stopped,   0 zombie
%Cpu(s): 35.2 us,  6.1 sy,  0.0 ni, 40.3 id, 17.8 wa,  0.0 hi,  0.6 si,  0.0 st
MiB Mem :   7951.2 total,    312.4 free,   4120.8 used,   3518.0 buff/cache
MiB Swap:   2048.0 total,   2048.0 free,      0.0 used.   3502.6 avail Mem
```

- **load average**：1、5、15 分鐘平均負載，要和 `nproc` 比，4 核心 3.5 還可以，但三個數字由右往左遞增代表壓力在累積，Linux 的 load 也算進 D 狀態，所以 I/O 卡住也會推高 load
- **us / sy**：使用者態和核心態 CPU，sy 偏高常見於大量系統呼叫、網路中斷、context switch
- **wa**：iowait，這裡 17.8% 偏高，CPU 在等磁碟，接著用 `iostat -x 1` 或 `iotop` 找元兇
- **st**：雲端 VM 被宿主機拿走的時間，長期偏高代表鄰居太吵或規格不夠
- **avail Mem**：真正可用的記憶體，`free` 很低是正常的，Linux 會把閒置記憶體拿去當快取
- **RES vs VIRT**：RES 是實際佔用的實體記憶體，判斷記憶體洩漏看 RES 的趨勢，要知道是什麼佔著，得看進行程裡面，做法在後面的排錯工具箱

htop 常用鍵：`F4` 過濾、`F5` 樹狀、`F6` 選排序欄位、`F9` 送訊號

## How：服務一律交給 systemd

systemd 是 PID 1，負責開機、服務生命週期、日誌（journald）、排程（timer）和資源限制（cgroups），所有東西都用 Unit 描述：`.service`、`.timer`、`.socket`、`.target`、`.mount`

一個生產級的 service unit 長這樣，部署 .NET 服務時 `ExecStart` 換成 `dotnet /srv/app/Api.dll`，並**刪掉 `ExecReload`**，ASP.NET Core 沒有處理 SIGHUP，收到就直接結束，而 systemd 把 SIGHUP 當成正常結束，`Restart=on-failure` 不會把它拉回來：

```ini
# /etc/systemd/system/app.service
[Unit]
Description=My API Service
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=simple
User=app
Group=www-data
WorkingDirectory=/srv/app
EnvironmentFile=-/etc/app/app.env
ExecStart=/srv/app/bin/server --port 8080
ExecReload=/bin/kill -HUP $MAINPID
Restart=on-failure
RestartSec=5s
TimeoutStopSec=35s
UMask=0027

# 資源限制
LimitNOFILE=65535
MemoryMax=1G

# 安全強化
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/srv/app/storage /var/log/app

[Install]
WantedBy=multi-user.target
```

- **`After` + `Wants`**：等網路就緒才啟動，只寫 `After` 只管順序，不會主動拉起依賴
- **`User` / `Group`**：用專屬帳號執行，群組設 `www-data`，才進得去前面設成 `deploy:www-data`、`750` 的 `/srv/app`
- **`Type=simple`**：`ExecStart` 本身就是主行程，會自己 fork 到背景的傳統程式才用 `forking`
- **`Restart=on-failure`**：異常結束自動重啟，搭配 `StartLimitBurst` 避免無限重啟風暴
- **`EnvironmentFile=-`**：從檔案讀環境變數，`-` 表示檔案不存在也不報錯，機密不要直接寫進 unit file
- **`ProtectSystem=strict`**：整個檔案系統對服務唯讀，只有 `ReadWritePaths` 可寫，列出的目錄要先建好，不存在的話服務會啟動失敗
- **`TimeoutStopSec`**：超過就送 SIGKILL，要比應用自己的關機等待時間長，ASP.NET Core 預設是 30 秒
- **`NoNewPrivileges=true`**：禁止透過 SUID 程式提權
- **`MemoryMax`**：用 cgroups 限制記憶體，超過就被 OOM Kill，不會拖垮整台機器

寫完可以跑 `systemd-analyze security app.service` 看暴露分數，逐項補強

```bash
sudo install -d -o app -g www-data -m 750 /srv/app/storage /var/log/app   # 先建好可寫目錄
sudo systemctl daemon-reload          # 改了 unit file 一定要做
sudo systemctl enable --now app       # 開機自啟並立即啟動
systemctl status app                  # 狀態 + 最近幾行日誌
sudo systemctl restart app            # 重啟，會中斷既有連線
sudo systemctl reload app             # 重新載入設定，要有 ExecReload 且程式會處理該訊號
systemctl is-active app               # 腳本判斷用
systemctl list-units --type=service --state=failed
systemctl cat app                     # 最終生效的內容（含 drop-in）
sudo systemctl edit app               # 建 drop-in 覆寫檔
```

> 不要直接改套件提供的 unit file（`/usr/lib/systemd/system/`），升級時會被蓋掉，用 `sudo systemctl edit nginx` 建立 `/etc/systemd/system/nginx.service.d/override.conf`，只寫要覆寫的設定

**journalctl：統一查日誌**

```bash
journalctl -u app -f                          # 即時追蹤
journalctl -u app -n 200 --no-pager           # 最近 200 行
journalctl -u app --since "1 hour ago"
journalctl -u app --since "2026-11-06 09:00" --until "2026-11-06 10:00"
journalctl -u app -p warning                  # warning 以上
journalctl -p err -b                          # 本次開機以來所有 error
journalctl -b -1 -e                           # 上一次開機（查當機原因）
journalctl -k | grep -i -E 'oom|killed process'   # OOM Killer 殺了誰
journalctl -u app -o json-pretty -n 1         # 結構化輸出
journalctl --disk-usage
sudo journalctl --vacuum-time=14d             # 只留 14 天
```

Ubuntu 預設會建立 `/var/log/journal` 持久化日誌，如果在其他發行版 `-b -1` 查不到東西，要在 `/etc/systemd/journald.conf` 設定 `Storage=persistent`

## How：生產級 Bash Script

預設的 Bash 對錯誤非常寬容：指令失敗繼續往下跑、未定義的變數當成空字串、管線中間的失敗被吞掉，經典災難是 `rm -rf "$BUILD_DIR/"*`，變數沒設定就變成 `rm -rf /*`

所以每支腳本的起手式都是：

```bash
#!/usr/bin/env bash
set -Eeuo pipefail
```

- **`-e`**：任何指令回傳非 0 就結束
- **`-u`**：用到未定義的變數直接報錯，擋下上面的災難
- **`-o pipefail`**：管線任何一段失敗，整條就算失敗
- **`-E`**：讓 `ERR` trap 在函式和子 shell 裡也生效

> `set -e` 有例外：指令出現在 `if` / `while` 條件、`&&` / `||` 串接裡、或前面加了 `!`，失敗都不會結束腳本，要明確處理失敗就寫 `if ! cmd; then ...; fi`，危險的刪除可以再加一層：`rm -rf -- "${BUILD_DIR:?}/"*`，變數為空會直接報錯

一支備份加輪替的腳本範本：

```bash
#!/usr/bin/env bash
# /usr/local/bin/backup-app.sh：打包資料目錄，只保留最近 N 天
set -Eeuo pipefail

readonly SRC_DIR="${SRC_DIR:-/srv/app/storage}"
readonly BACKUP_DIR="${BACKUP_DIR:-/var/backups/app}"
readonly RETENTION_DAYS="${RETENTION_DAYS:-7}"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
TMP_FILE=""

log() {
  # 時間 [等級] 訊息，寫到 stderr，stdout 保持乾淨
  printf '%s [%s] %s\n' "$(date -Is)" "$1" "$2" >&2
}

cleanup() {
  local exit_code=$?
  if [[ -n "$TMP_FILE" && -f "$TMP_FILE" ]]; then
    rm -f -- "$TMP_FILE"
  fi
  if (( exit_code != 0 )); then
    log ERROR "backup failed (exit=${exit_code})"
  fi
}
trap cleanup EXIT

main() {
  if [[ ! -d "$SRC_DIR" ]]; then
    log ERROR "source not found: ${SRC_DIR}"
    exit 1
  fi
  mkdir -p -- "$BACKUP_DIR"

  # 先寫暫存檔，成功才改名，永遠不會留下半成品
  TMP_FILE="$(mktemp "${BACKUP_DIR}/.backup.XXXXXX")"
  log INFO "archiving ${SRC_DIR}"
  tar -czf "$TMP_FILE" -C "$(dirname -- "$SRC_DIR")" -- "$(basename -- "$SRC_DIR")"
  mv -- "$TMP_FILE" "${BACKUP_DIR}/app-${TIMESTAMP}.tar.gz"
  TMP_FILE=""

  log INFO "removing backups older than ${RETENTION_DAYS} days"
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'app-*.tar.gz' -mmin +"$(( RETENTION_DAYS * 1440 ))" -delete

  log INFO "done: ${BACKUP_DIR}/app-${TIMESTAMP}.tar.gz"
}

main "$@"
```

**這支腳本的六個設計重點**

1. **變數全加雙引號**：路徑參數前加 `--`，檔名以 `-` 開頭也不會被當成選項
2. **設定可覆寫**：寫成 `${VAR:-default}`，測試和不同環境都能重用
3. **暫存檔加改名**：`mv` 在同一個檔案系統內是原子操作，讀到的備份一定完整
4. **`trap cleanup EXIT`**：成功、失敗、被 Ctrl+C 中斷都會清掉暫存檔
5. **日誌寫 stderr**：交給 systemd 或 cron 統一收集
6. **冪等**：`mkdir -p`、重複執行不會壞事

> 備份途中檔案還在變動時，GNU tar 會回傳 1，這支腳本會當成失敗並刪掉暫存檔，要備份持續寫入的目錄，先停止寫入，或對檔案系統快照打包

上線前用 ShellCheck 把關：

```bash
sudo apt install -y shellcheck
shellcheck /usr/local/bin/backup-app.sh   # 引號、未使用變數、常見陷阱
bash -n /usr/local/bin/backup-app.sh      # 只檢查語法
bash -x /usr/local/bin/backup-app.sh      # 逐行印出實際執行的指令
```

## When：Cron 還是 systemd Timer

**Cron 語法**

```txt
# ┌───────── 分 (0-59)
# │ ┌─────── 時 (0-23)
# │ │ ┌───── 日 (1-31)
# │ │ │ ┌─── 月 (1-12)
# │ │ │ │ ┌─ 星期 (0-7，0 和 7 都是週日)
# │ │ │ │ │
  0 2 * * * /usr/local/bin/backup-app.sh >> /var/log/backup-app.log 2>&1
```

| 表達式 | 意義 |
| --- | --- |
| `*/5 * * * *` | 每 5 分鐘 |
| `0 2 * * *` | 每天 02:00 |
| `0 9 * * 1-5` | 週一到週五 09:00 |
| `30 3 1 * *` | 每月 1 號 03:30 |
| `@reboot` | 開機後執行一次 |

```bash
crontab -e                 # 編輯自己的排程
crontab -l                 # 列出自己的排程
sudo crontab -u app -e     # 編輯指定使用者的排程
ls /etc/cron.d/            # 系統層級排程，多一個執行身分欄位
```

**Cron 的四個陷阱**

1. **PATH 極簡**：通常只有 `/usr/bin:/bin`，指令寫絕對路徑，或在 crontab 頂端宣告 `PATH=`
2. **`%` 是特殊字元**：在 crontab 裡代表換行，`date +%F` 要寫成 `date +\%F`
3. **輸出無聲消失**：沒導向的輸出會嘗試寄信，多數伺服器沒設郵件就直接不見，一律加 `>> /var/log/xxx.log 2>&1`，一般使用者寫不進 `/var/log`，重導向一失敗指令就不會執行，所以這類排程要放 root 的 crontab（`sudo crontab -e`），或導向自己有權限的路徑
4. **任務重疊**：上一輪還沒跑完下一輪就開始，用 `flock` 加鎖

```bash
*/5 * * * * /usr/bin/flock -n /run/lock/sync.lock /usr/local/bin/sync.sh >> /var/log/sync.log 2>&1
```

導向 `/var/log` 的檔案沒有人會自動清，journald 也管不到，一直附加下去就會變成開頭說的磁碟爆滿，用 Ubuntu 內建的 logrotate 輪替：

```txt
# /etc/logrotate.d/cron-scripts
/var/log/backup-app.log /var/log/sync.log {
    weekly
    maxsize 50M
    rotate 8
    compress
    missingok
    notifempty
}
```

保留 8 份壓縮檔，超過 50 MB 就不等一週，但 logrotate 本身預設一天只跑一次，跑之前還是可能超過，用 `sudo logrotate -d /etc/logrotate.conf` 預演，只印出會做什麼，不會真的動檔案，下面的 systemd Timer 輸出直接進 journald，就不用這一步

**systemd Timer**

一個 Timer 由兩個檔案組成，`.service` 說做什麼，`.timer` 說什麼時候做：

```ini
# /etc/systemd/system/backup-app.service
[Unit]
Description=Backup application data

[Service]
Type=oneshot
ExecStart=/usr/local/bin/backup-app.sh
Nice=10
IOSchedulingClass=idle
```

```ini
# /etc/systemd/system/backup-app.timer
[Unit]
Description=Run app backup daily at 02:00

[Timer]
OnCalendar=*-*-* 02:00:00
Persistent=true
RandomizedDelaySec=10min

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now backup-app.timer
systemctl list-timers --all                   # 每個 Timer 的下次執行時間
systemd-analyze calendar "*-*-* 02:00:00"     # 驗證時間表達式
sudo systemctl start backup-app.service       # 手動觸發一次
journalctl -u backup-app.service --since today
```

| 比較項目 | Cron | systemd Timer |
| --- | --- | --- |
| 設定難度 | 一行搞定 | 要兩個檔案 |
| 日誌 | 自己導向 | 自動進 journald |
| 錯過補跑 | 不支援（要 anacron） | `Persistent=true` 開機後補跑 |
| 防止重疊 | 要搭配 `flock` | 前一次還在跑就不會重複啟動 |
| 資源限制 | 無 | `Nice`、`MemoryMax`、`CPUQuota` |
| 失敗告警 | 自己處理 | `OnFailure=` 觸發另一個告警 unit |
| 適用情境 | 簡單、臨時任務 | 生產環境、需要可觀測性的任務 |

## How：分層排錯工具箱

接到「服務連不上」，不要直覺重開機，由內而外一層一層確認，每一步都能排除一大類原因：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/linux-cli-automation/troubleshooting-sop.svg" alt="分層排錯 SOP：依序確認服務是否 active、Port 是否 LISTEN、本機 curl 是否正常、外部 curl 是否正常，每一關失敗分別去查 journalctl、設定檔、應用日誌與防火牆，全部正常再用 dig 查 DNS" width="600" height="480" loading="lazy" decoding="async">
  <figcaption>由內而外：服務、Port、本機 HTTP、外部網路、DNS</figcaption>
</figure>

**curl：HTTP 層的萬用刀**

```bash
curl -I https://example.com                    # 只看回應標頭
curl -v -o /dev/null https://example.com       # DNS、TCP、TLS、HTTP 完整過程
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/healthz

# 分段計時：慢在 DNS、TCP、TLS 還是後端
curl -sS -o /dev/null -w 'dns=%{time_namelookup}s connect=%{time_connect}s tls=%{time_appconnect}s ttfb=%{time_starttransfer}s total=%{time_total}s\n' https://example.com

# 繞過 DNS 直接打指定 IP，驗證新機器或 LB 後的單一節點
curl -v --resolve example.com:443:203.0.113.10 https://example.com

# 帶 Header 與 JSON 測 API
curl -sS -X POST https://api.example.com/v1/orders \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${TOKEN}" \
  -d '{"sku":"A001","qty":2}'
```

> `-w` 的時間都是從開始累計到該階段完成，`ttfb - tls` 約等於後端處理時間加一次網路往返，`connect - dns` 約等於一次網路往返，如果 `dns` 就花了好幾秒，問題不在你的服務

**ss：誰在聽、誰在連**

```bash
sudo ss -tulpn                                 # 所有監聽中的 Port 與行程
ss -tn state established '( dport = :5432 )'   # 目前連到 PostgreSQL 的連線
ss -tan state time-wait | wc -l                # TIME_WAIT 數量
ss -s                                          # 各狀態總覽
```

`Local Address` 是 `127.0.0.1:8080` 代表只接受本機，`0.0.0.0:8080` 或 `*:8080` 才是所有網卡，**服務只綁 127.0.0.1** 是「本機 curl 正常、外部連不上」最常見的原因，Kestrel 預設只聽 localhost，部署時記得設 `ASPNETCORE_URLS`

綁定位址沒問題、外部還是不通，就輪到防火牆：

```bash
sudo ufw status verbose             # 主機防火牆放行了哪些 Port
nc -vz -w 3 203.0.113.10 443        # 從另一台機器測 Port 通不通
```

雲端主機還有一層供應商的防火牆規則，`ufw` 看不到，要到主控台或 CLI 查，容器的 Port 則會繞過 `ufw`，原因見[網路基石與通訊協定](/posts/network-protocols-http/)

`netstat` 屬於已停止維護的 net-tools，新版發行版預設不裝，`ss` 直接問核心、比較快，常用參數幾乎相容

**dig：DNS 驗證**

```bash
dig example.com +short              # 只看結果
dig @1.1.1.1 example.com A          # 指定 DNS 伺服器，比對內外網差異
dig example.com CNAME +short
dig +trace example.com              # 從根伺服器追蹤委派
dig -x 203.0.113.10 +short          # 反查
resolvectl status                   # Ubuntu 本機實際用哪台 DNS
```

DNS 的完整原理請看下一篇 [DNS 完整技術手冊](/posts/dns-handbook/)

**五關都正常還是慢：看進 .NET 行程**

服務是 active、Port 有在聽、DNS 也對，但 CPU 滿載、請求卡住或記憶體一直漲，問題就在行程裡面，這時**先不要重啟，重啟會把現場一起清掉**，微軟的診斷工具可以直接附加到執行中的行程：

| 症狀 | 先用 dotnet-counters 看 | 再抓 | 要找的東西 |
| --- | --- | --- | --- |
| CPU 滿載 | `cpu.time`、`gc.collections` 的增加速度 | `dotnet-trace` | 停留最久的方法，或 GC 太頻繁 |
| 請求卡住、CPU 很低 | `thread_pool.queue.length`、`thread_pool.thread.count` 一直漲 | `dotnet-stack` | 一堆執行緒停在同一行，常見是 `.Result`、`.Wait()` 或等鎖 |
| 記憶體一直漲 | `gc.last_collection.heap.size` 有沒有跟著漲 | `dotnet-dump` | 哪個型別越來越多、誰還抓著它 |

先花幾秒跑 `dotnet-counters` 分辨是哪一種，再決定抓什麼，`heap.size` 平穩但 RES 一直漲，代表漲的是 GC 管不到的原生記憶體，看 heap 找不到答案（指標名稱以 .NET 9 以上為準，更早的版本顯示的是 `CPU Usage`、`ThreadPool Queue Length` 這類名稱）

```bash
# 伺服器不用裝 SDK，下載單一執行檔就好，ARM 主機換成 linux-arm64
for t in counters trace stack dump; do
  sudo curl -fsSL -o "/usr/local/bin/dotnet-$t" "https://aka.ms/dotnet-$t/linux-x64"
  sudo chmod 755 "/usr/local/bin/dotnet-$t"
done

PID=$(systemctl show -p MainPID --value app)
diag() { sudo env TMPDIR="/proc/$PID/root/tmp" "$@"; }

diag dotnet-counters monitor -p "$PID"                                   # 即時指標
diag dotnet-stack report -p "$PID" > stacks.txt                          # 所有執行緒停在哪
diag dotnet-trace collect -p "$PID" --duration 00:00:00:30 -o "$PWD/app.nettrace"
dotnet-trace report app.nettrace topN -n 10                              # 停留最久的 10 個方法
diag dotnet-dump collect -p "$PID" --type Heap -o /srv/app/storage/app.dmp
```

- **`TMPDIR` 不能省**：工具靠 `/tmp` 裡的 Socket 找到行程，前面的 unit 開了 `PrivateTmp=true`，服務的 `/tmp` 和你看到的不是同一個，不指過去就會逾時
- **dump 的路徑要服務寫得到**：檔案是目標行程自己寫的，`ProtectSystem=strict` 之下只能放 `ReadWritePaths` 列出的目錄
- **抓 dump 會讓行程停住**：寫完才繼續，行程越大停越久，檔案也很大，實測一個只有兩個端點的 API，完整 dump 就有 355 MB，先用 `df -h` 確認空間，多台就先把這台從負載平衡拿掉
- **小心撞到 `MemoryMax`**：抓 dump 會讓記憶體用量上升，已經接近上限就先放寬：`sudo systemctl set-property --runtime app MemoryMax=2G`
- **dump 裡有密碼和個資**：它是整份記憶體，當成正式資料庫的備份看待，分析完就刪

記憶體問題隔一段時間抓兩份，複製到另一台 Linux 用 `dotnet-dump analyze app.dmp` 打開，`dumpheap -stat` 比較哪個型別變多，再用 `gcroot <位址>` 看誰還參考著它，`clrstack -all` 和 `syncblk` 則用來查鎖，證據都留好了再重啟，詳細步驟見官方的[記憶體洩漏](https://learn.microsoft.com/dotnet/core/diagnostics/debug-memory-leak)和[高 CPU](https://learn.microsoft.com/dotnet/core/diagnostics/debug-highcpu) 教學

**awk：日誌統計**

Nginx combined 格式的一行：

```txt
203.0.113.7 - - [06/Nov/2026:10:12:01 +0800] "GET /api/orders HTTP/1.1" 502 157 "-" "curl/8.5.0"
```

用空白切開後，`$1` 是 IP、`$4` 是時間、`$7` 是路徑、`$9` 是狀態碼、`$10` 是回應大小：

```bash
LOG=/var/log/nginx/access.log

awk '{print $9}' "$LOG" | sort | uniq -c | sort -rn                 # 狀態碼分佈
awk '{print $1}' "$LOG" | sort | uniq -c | sort -rn | head -10      # 請求量前 10 的 IP
awk '$9 ~ /^5/ {print $7}' "$LOG" | sort | uniq -c | sort -rn | head  # 哪些路徑在噴 5xx
awk '{print substr($4, 2, 17)}' "$LOG" | uniq -c | tail -20         # 每分鐘請求量
awk '{sum += $10} END {printf "%.2f MB\n", sum / 1024 / 1024}' "$LOG"  # 總傳輸量
```

**sed：串流編輯與改設定檔**

```bash
sed -n '100,120p' app.log                                  # 第 100–120 行
sed -n '/2026-11-06T10:00/,/2026-11-06T10:10/p' app.log    # 某段時間區間
sed 's/password=[^& ]*/password=***/g' app.log             # 遮蔽敏感資訊再分享

# 就地修改，-i.bak 先留備份，動手前先確認有另一個 sudo 帳號能登入
sudo sed -i.bak 's/^#\?PermitRootLogin .*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo sshd -T | grep -i permitrootlogin                     # 確認最終生效的值
sudo sshd -t && sudo systemctl reload ssh                  # 先驗語法再套用（RHEL 系服務名為 sshd）
```

> `PermitRootLogin no` 會擋掉所有 root 連線，如果這台只有 root 能登入，套用後就再也進不去，先用另一個有 sudo 權限的帳號登入成功，套用時保留目前的連線，開新連線測過再關

> 兩個陷阱：第一，Ubuntu 的 `sshd_config` 開頭會 `Include /etc/ssh/sshd_config.d/*.conf`，而 sshd 是「第一個出現的值生效」，只改主檔可能沒用，一定要用 `sshd -T` 確認，第二，macOS 的 BSD sed 用 `-i` 時必須帶參數（`sed -i '' ...`），在 Mac 寫好的腳本搬到 Linux 前要注意

## Lab：部署、健康檢查、故障演練

在一台 Ubuntu 24.04 VM（Multipass、VirtualBox、雲端主機都行）上把上面的技能串起來：用最小權限部署服務、寫健康檢查加 Timer、模擬兩種故障、用 awk 統計結果

**Step 1：帳號、目錄與權限**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin demo

sudo mkdir -p /srv/demo
echo '<h1>Hello from demo</h1>' | sudo tee /srv/demo/index.html > /dev/null
sudo chown -R demo:demo /srv/demo
sudo chmod 750 /srv/demo
sudo chmod 640 /srv/demo/index.html
```

**Step 2：建立 systemd 服務**

```ini
# /etc/systemd/system/demo-web.service
[Unit]
Description=Demo static web server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=demo
Group=demo
ExecStart=/usr/bin/python3 -m http.server 8080 --bind 127.0.0.1 --directory /srv/demo
Restart=on-failure
RestartSec=3s
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now demo-web
systemctl status demo-web --no-pager
sudo ss -tlnp | grep 8080          # 預期 127.0.0.1:8080 由 python3 監聽
curl -sS http://127.0.0.1:8080/    # 預期 <h1>Hello from demo</h1>
```

**Step 3：健康檢查腳本加 Timer**

```bash
#!/usr/bin/env bash
# /usr/local/bin/healthcheck.sh，記得 sudo chmod 755
set -Eeuo pipefail

readonly URL="${1:-http://127.0.0.1:8080/}"

# 連線失敗 curl 會回非 0 且 http_code 為 000，用 || true 自己判斷
code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$URL" || true)"

if [[ "$code" == "200" ]]; then
  echo "OK url=${URL} code=${code}"
else
  echo "FAILED url=${URL} code=${code:-000}"
  exit 1
fi
```

```ini
# /etc/systemd/system/healthcheck.service
[Unit]
Description=Health check for demo-web

[Service]
Type=oneshot
DynamicUser=yes
ExecStart=/usr/local/bin/healthcheck.sh http://127.0.0.1:8080/
```

```ini
# /etc/systemd/system/healthcheck.timer
[Unit]
Description=Run demo-web health check every minute

[Timer]
OnCalendar=minutely
AccuracySec=1s

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now healthcheck.timer
systemctl list-timers healthcheck.timer
journalctl -u healthcheck.service -f -o cat     # 每分鐘一行 OK
```

`DynamicUser=yes` 讓 systemd 每次執行時臨時產生一個無權限帳號，結束就回收，是最小權限原則的極致版本

**Step 4：故障一，服務掛掉**

```bash
sudo systemctl stop demo-web
# 健康檢查開始出現 FAILED url=... code=000

systemctl status demo-web --no-pager                   # inactive (dead)
sudo ss -tlnp | grep 8080 || echo "port 8080 not listening"
curl -v http://127.0.0.1:8080/                         # Connection refused

sudo systemctl start demo-web                          # 修復
```

**Step 5：故障二，權限錯誤**

```bash
sudo chown root:root /srv/demo/index.html
sudo chmod 600 /srv/demo/index.html
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/   # 預期 404
```

服務活著、Port 也在聽，卻回 404，怎麼查：

```bash
journalctl -u demo-web -n 5 -o cat             # 服務自己的存取日誌
namei -l /srv/demo/index.html                  # 檔案變成 root 所有、權限 600
sudo -u demo cat /srv/demo/index.html          # 用服務身分重現：Permission denied

sudo chown demo:demo /srv/demo/index.html      # 修復
sudo chmod 640 /srv/demo/index.html
```

這個演練的重點：**權限錯誤不一定長成 403**，Python 的 http.server 打不開檔案回 404，其他應用可能回 500，永遠要用服務的身分重現問題

**Step 6：用 awk 統計健康檢查結果**

```bash
journalctl -u healthcheck.service --since "30 min ago" -o cat \
  | awk '/^OK/     { ok++ }
         /^FAILED/ { fail++; split($3, kv, "="); codes[kv[2]]++ }
         END {
           printf "OK=%d FAILED=%d\n", ok, fail
           for (c in codes) printf "  code %s: %d\n", c, codes[c]
         }'
```

```txt
OK=24 FAILED=6
  code 000: 3
  code 404: 3
```

**清理環境**

```bash
sudo systemctl disable --now healthcheck.timer demo-web
sudo rm /etc/systemd/system/demo-web.service /etc/systemd/system/healthcheck.service /etc/systemd/system/healthcheck.timer
sudo systemctl daemon-reload
sudo rm -rf /srv/demo /usr/local/bin/healthcheck.sh
sudo userdel demo
```

## 自我檢查

**知識**

- 目錄權限 `drwxr--r--`，群組成員 `ls` 看得到檔名卻 `cat` 不了任何檔案，為什麼？
- 一個 `D` 狀態的行程連 `kill -9` 都殺不掉，原因是什麼？該從哪裡下手？
- 4 核心主機 load average 8，`top` 卻顯示 CPU `id` 還有 70%，瓶頸最可能在哪？

**技能**

- 寫一支腳本，找出 `/var/log` 底下超過 100MB 的檔案並依大小排序，要通過 ShellCheck 且沒有任何警告
- 把一個現有的 Cron 任務改寫成 systemd Timer，加上 `Persistent=true`，並用 `OnFailure=` 在失敗時觸發告警 unit
- 在測試機寫一個會呼叫 `.Result` 的 API，壓測到它卡住，用 `dotnet-counters` 和 `dotnet-stack` 找出是哪一行

**情境**

- 凌晨告警「API 回應 502」，列出 10 分鐘內的排查順序，要用到 `systemctl`、`journalctl`、`ss`、`curl`，說明每一步確認什麼、看到什麼結果才走下一步

## 重點整理

- **系統操作**：服務專屬帳號、目錄 `750` 檔案 `640` 起跳，服務一律 systemd 化並用 `systemd-analyze security` 檢查
- **自動化**：腳本起手式 `set -Eeuo pipefail`，上線前過 ShellCheck，生產排程優先用 systemd Timer，用 Cron 就寫絕對路徑、導向日誌並設 logrotate、加 `flock`
- **排錯**：服務、Port、本機 HTTP、網路與防火牆、DNS，由內而外，都正常就看進行程，先留 stack 和 dump 再重啟，常用的 `curl -w`、`ss`、`awk` 整理成團隊 Runbook，下一次半夜 on-call 的你會感謝現在的自己

延伸閱讀：[Filesystem Hierarchy Standard 3.0](https://refspecs.linuxfoundation.org/FHS_3.0/fhs/index.html)、[systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)、[systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)、[ShellCheck](https://www.shellcheck.net/)

主機會操作了，[下一篇](/posts/dns-handbook/)看主機怎麼被找到：DNS 的查詢流程、狀態碼與自架
