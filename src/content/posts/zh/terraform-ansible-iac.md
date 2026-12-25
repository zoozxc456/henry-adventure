---
title: 基礎設施即程式碼：Terraform 狀態與模組化 × Ansible 冪等組態管理
description: "為什麼伺服器不該再手動設定：用 Terraform 把資源建出來、用 Ansible 把機器設定好，涵蓋 Provider 版本鎖定、State 與遠端後端、moved 與 import 區塊、怎麼防止資料庫被刪掉重建、拆開的 State 怎麼互相取值、Module 與環境目錄、OpenTofu 與 Pulumi 與 Bicep 怎麼選，以及 Ansible 的 Inventory、Role、Handler 與冪等性，最後用零成本的 Lab 串起來"
pubDate: 2026-11-06
tags: [terraform, ansible, iac, devops]
series: architect-handbook
draft: true
seriesOrder: 14
---

「這台機器當初是誰、用什麼參數裝的？」「測試環境明明正常，為什麼正式環境不行？」手動點 Console、SSH 進去改設定，最終每台機器都會變成獨一無二的雪花伺服器（Snowflake Server），沒有人敢動，也沒有人能重建，Henry 的 .NET 服務放上雲之後，最早踩到的就是這個坑，這篇把 IaC 的兩把主力工具拆開講，以 Ubuntu 24.04 LTS 為準

## What：IaC 解決什麼、兩個工具怎麼分工

IaC 把基礎設施寫成程式碼，帶來四個價值：

| 價值 | 說明 |
| --- | --- |
| 可審查 | 變更走 Pull Request，`terraform plan` 的輸出就是變更清單 |
| 可重現 | 同一份程式碼可以建出一模一樣的 dev、staging、prod |
| 可追溯 | Git 歷史就是基礎設施的變更紀錄 |
| 可偵測漂移 | 定期比對程式碼與實際狀態，抓出有人手動改過的地方 |

**Terraform 管「有沒有」，Ansible 管「長怎樣」**：

| 比較 | Terraform | Ansible |
| --- | --- | --- |
| 主要定位 | Provisioning：建立、修改、刪除雲端資源 | Configuration Management：設定作業系統與應用 |
| 典型對象 | VPC、VM、負載平衡、DNS、IAM、託管資料庫 | 套件、設定檔、使用者、服務、部署腳本 |
| 狀態管理 | 有 State 檔，記錄資源與實體的對應 | 無狀態，每次執行時即時檢查目標主機 |
| 執行模型 | 呼叫雲端 API | 透過 SSH（或 WinRM）連到主機執行模組 |
| 刪除資源 | 從程式碼移除，`plan` 中出現 destroy | 需明確寫 `state: absent` |

宣告式（Declarative）描述「最終要長什麼樣子」，Terraform 是典型代表，程序式描述「依序執行哪些步驟」，Ansible 的 Playbook 是有順序的步驟清單，但每個模組本身是宣告式的（例如 `state: present`），所以仍可做到冪等，兩者常見的接法是：Terraform 建出 VM、輸出 IP 並產生 Inventory，再交給 Ansible 安裝套件、強化 SSH、部署服務

> 容器化與 Kubernetes 普及後，「機器內部長怎樣」越來越多由 Image 與 Manifest 決定（見 [Docker 容器化實戰](/posts/docker-containerization/) 與 [Kubernetes 叢集管理實戰](/posts/kubernetes-cluster/)），VM 也有同樣思路的做法：預先做好映像檔，更新時整台換掉（見下方「Terraform 以外的選擇」），但長期存在的 VM、裸機、資料庫主機、跳板機與 K8s 節點本身的設定，仍是 Ansible 的主場

## How：Terraform 核心流程

Terraform 由 **Core** 與 **Provider** 組成：Core 讀取設定檔與 State，建立資源依賴圖並算出要新增、修改、刪除什麼，Provider 是各平台的外掛，把指令翻成實際 API 呼叫，Terraform 本身不認識任何雲端，一切靠 Provider

```bash
terraform init               # 下載 Provider、初始化 Backend
terraform fmt -recursive     # 統一程式碼格式
terraform validate           # 語法與型別檢查
terraform plan -out=tfplan   # 計算變更並存成計畫檔
terraform apply tfplan       # 只套用「被審查過」的那份計畫
terraform output             # 查看輸出值
terraform destroy            # 刪除這份設定管理的所有資源（危險）
```

`plan` 輸出的符號：`+` 新增、`-` 刪除、`~` 原地修改、`-/+` 先刪後建（Replace），`+/-` 先建後刪，**看到 `-/+` 一定要停下來確認**，資料庫或有狀態的資源被 Replace 通常等於資料遺失，但變更一多，人眼會漏看，所以還要有下方[防止誤刪與重建](#how防止誤刪與重建)的設定擋住

團隊流程是：開發者改 `.tf`、開 PR、CI 跑 `fmt`、`validate`、`plan` 並把結果貼回 PR、Reviewer 核准後合併、由 CI 執行 `apply`，正式環境的 `apply` 應只由 CI 執行，個人電腦不持有 prod 的寫入權限，CI 的細節見 [CI/CD Pipeline 與發布策略](/posts/cicd-release-strategy/)

## How：Provider 設定

**鎖定版本**

```hcl
terraform {
  required_version = ">= 1.11"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    google = {
      source  = "hashicorp/google"
      version = "~> 8.0"
    }
  }
}
```

- **`~> 6.0`**：允許 `6.x`，但不會自動升到 `7.0`，避免 Major 版本的破壞性變更，`google` 的 `~> 8.0` 也是同樣道理
- **`.terraform.lock.hcl`**：`terraform init` 產生，記錄實際選用的 Provider 版本與雜湊值，**要提交進 Git**，確保團隊與 CI 用同一份 Provider
- **升級 Provider**：明確執行 `terraform init -upgrade`，並把 lock 檔的變更一起送審

**多區域：Provider Alias**

```hcl
provider "aws" {
  region = "ap-northeast-1"   # 預設 Provider：東京
}

provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"        # 第二組設定：維吉尼亞
}

# CloudFront 使用的 ACM 憑證必須建立在 us-east-1
resource "aws_acm_certificate" "cdn" {
  provider          = aws.us_east_1
  domain_name       = "www.example.com"
  validation_method = "DNS"
}

resource "aws_s3_bucket" "assets" {
  bucket = "acme-static-assets"   # 沒指定 provider，使用預設的東京
}
```

**跨雲：同一份設定宣告 AWS 與 GCP**

```hcl
provider "google" {
  project = "acme-prod"
  region  = "asia-east1"      # 彰化
}

# AWS：存放備份的 S3 Bucket
resource "aws_s3_bucket" "backup" {
  bucket = "acme-db-backup"
}

# GCP：存放分析資料的 GCS Bucket
resource "google_storage_bucket" "analytics" {
  name                        = "acme-analytics-raw"
  location                    = "ASIA-EAST1"
  uniform_bucket_level_access = true
}

output "backup_bucket_arn" {
  value = aws_s3_bucket.backup.arn
}
```

> 不要把雲端金鑰寫進 `.tf` 檔或提交進 Git，AWS Provider 會自動讀環境變數、`~/.aws` 或 IAM Role，Google Provider 讀 Application Default Credentials（`gcloud auth application-default login`），CI 環境優先用 OIDC 短期憑證（GitHub Actions 對 AWS 與 GCP 的 Workload Identity），不要放長期 Access Key

跨雲不代表「同一份程式碼可以無痛搬到另一朵雲」，`aws_s3_bucket` 和 `google_storage_bucket` 是完全不同的資源，Terraform 統一的是**工作流程與語言**，不是雲端抽象層

## How：State 管理

`terraform.tfstate` 是一份 JSON，記錄程式碼中的資源位址（如 `aws_instance.web`）對應到哪個實體 ID（如 `i-0abc...`）、每個資源最後讀到的完整屬性，以及依賴關係與輸出值，沒有 State，Terraform 就不知道哪些雲端資源是它管的，**State 遺失或損毀，等同失去整個環境的控制權**

| 問題 | 本機 State | 遠端 Backend |
| --- | --- | --- |
| 團隊共用 | 每人一份，必然衝突 | 單一真實來源 |
| 同時執行 | 兩人同時 apply 會互相覆蓋 | 鎖定機制擋下第二個人 |
| 遺失風險 | 電腦壞了就沒了 | 物件儲存加版本控制可還原 |
| 機密保護 | 明文躺在筆電 | 伺服器端加密加 IAM 權限控管 |

```hcl
# S3 Backend（含原生鎖定）
terraform {
  backend "s3" {
    bucket       = "acme-tfstate"
    key          = "prod/network/terraform.tfstate"
    region       = "ap-northeast-1"
    encrypt      = true
    use_lockfile = true
  }
}
```

- **`use_lockfile = true`**：利用 S3 的條件寫入，在 State 旁建立 `.tflock` 鎖定檔，Terraform 1.10 引入（實驗性）、1.11 起轉為正式功能
- **舊做法**是搭配 DynamoDB 表（`dynamodb_table`）鎖定，新版已標記 deprecated，既有專案可先兩者並用，再逐步移除
- **State Bucket 本身**務必開版本控制、封鎖公開存取，並限制只有 CI 角色能寫入

```hcl
# GCS Backend：內建鎖定，不需要額外資源
terraform {
  backend "gcs" {
    bucket = "acme-tfstate"
    prefix = "prod/network"
  }
}
```

> State 內含明文機密：資料庫密碼、私鑰等屬性會原封不動寫進 State，`sensitive = true` 只在 CLI 輸出時遮蔽，**不會**加密 State，對策是 State Bucket 嚴格限制讀取權限並啟用加密、機密盡量由 Secrets Manager 或 Vault 產生與保存（見[機密管理](/posts/secrets-management/)），較新版本的 Terraform 也提供 ephemeral 值與 write-only 參數，讓機密不落地到 State，`plan -out` 產生的計畫檔同樣含明文機密，不要提交進 Git，要存成 CI artifact 交給後面的 `apply` 時，得限制讀取權限並設短期保留

```bash
terraform state list                         # 列出所有被管理的資源位址
terraform state show aws_s3_bucket.backup    # 查看單一資源在 State 中的屬性
terraform force-unlock <LOCK_ID>             # CI 中斷導致鎖未釋放時，確認無人執行後才解鎖
```

`terraform state mv` 與 `state rm` 會直接改 State 且不經過 `plan` 審查，現在多半改用宣告式區塊，三種都會出現在 `plan` 中、可以被 Code Review：

```hcl
# 重新命名或搬進 Module（1.1+）：避免 Terraform 誤以為要「刪舊建新」
moved {
  from = aws_instance.web
  to   = module.web.aws_instance.this
}

# 把手動建立的既有資源納管（1.5+）
import {
  to = aws_s3_bucket.logs
  id = "acme-legacy-logs"
}

# 不再由 Terraform 管理、但不刪除實體資源（1.7+）
removed {
  from = aws_s3_bucket.legacy

  lifecycle {
    destroy = false
  }
}
```

```bash
# 讓 Terraform 依現況自動產生 import 對應的資源設定，再人工整理
terraform plan -generate-config-out=generated.tf
```

**漂移偵測**

```bash
# 只比對「實際狀態 vs State」，不提出任何變更
terraform plan -refresh-only

# 用於排程 CI：結束碼 0 = 無漂移、1 = 錯誤、2 = 有漂移
terraform plan -refresh-only -detailed-exitcode -lock=false
```

把第二個指令放進每日排程，結束碼為 2 時發出告警，就能抓到「有人半夜在 Console 手動改了 Security Group」這類漂移，少了 `-refresh-only` 的話，已合併但還沒 `apply` 的程式碼也會回傳 2，另外它只看得到 State 裡的資源，別人在 Console 另外新建的資源（包括用獨立資源管理規則時新增的 Security Group 規則）不會出現，要靠 AWS Config 或 CloudTrail 補上

## How：防止誤刪與重建

有狀態的資源至少疊三層保護，每一層擋的情況不同：

| 設定 | 擋下什麼 | 擋不住什麼 |
| --- | --- | --- |
| `lifecycle.prevent_destroy` | 計畫裡只要有刪除或重建，`plan` 直接報錯 | 整個 `resource` 區塊被刪掉時，這行保護也一起不見 |
| 雲端的刪除保護（如 RDS `deletion_protection`） | 任何人呼叫刪除 API，包括 Console | 有權限的人先關掉它 |
| 刪除前的最後快照 | 真的刪了還救得回來 | 快照之後的寫入，單筆誤刪也不歸它管 |

```hcl
resource "aws_db_instance" "main" {
  # ... 引擎、規格、儲存

  deletion_protection       = true                # Provider 預設是 false
  skip_final_snapshot       = false
  final_snapshot_identifier = "acme-prod-db-final"

  lifecycle {
    prevent_destroy = true
  }
}

# 無狀態、但不能中斷的資源：先建新的、切過去，再刪舊的
resource "aws_lb_target_group" "web" {
  name_prefix = "web-"      # 新舊會同時存在，名稱不能寫死
  port        = 8080
  protocol    = "HTTP"
  vpc_id      = var.vpc_id

  lifecycle {
    create_before_destroy = true
  }
}
```

前兩層都是可以改掉的設定，CI 再加一道檢查，把會被刪除或重建的資源列出來，有輸出就要求另一個人核准：

```bash
terraform show -json tfplan \
  | jq -r '.resource_changes[] | select(.change.actions | index("delete")) | .address'
```

`-/+`、`+/-` 與單純刪除的 `actions` 都含有 `delete`，所以一個條件就能抓到三種情況（見 [JSON 輸出格式](https://developer.hashicorp.com/terraform/internals/json-format)）

**`count` 刪中間項，後面的會跟著動**

`count` 用位置當識別，`for_each` 用鍵值當識別，假設有三台主機 `["api", "admin", "web"]`，要拿掉中間的 `admin`：

| 寫法 | 拿掉 `admin` 之後的計畫 |
| --- | --- |
| `count = length(var.names)` | `[1]` 從 admin 變成 web，`[2]` 被刪除，等於動到兩台，改到的屬性若不能原地修改，`[1]` 還會先刪後建 |
| `for_each = toset(var.names)` | 只刪 `["admin"]`，其他不動 |

```hcl
resource "aws_instance" "app" {
  for_each      = toset(["api", "web"])
  ami           = var.ami_id
  instance_type = "t3.small"
  tags          = { Name = each.key }
}

# 既有的 count 改成 for_each：要留下的索引各對應一個鍵，否則會全部重建，沒對應的 [1] 會被刪除
moved {
  from = aws_instance.app[0]
  to   = aws_instance.app["api"]
}
moved {
  from = aws_instance.app[2]
  to   = aws_instance.app["web"]
}
```

選法是：每一個都一樣、只會從尾端增減的用 `count`（後面 Lab 的容器就是這種），每一個有自己名字的用 `for_each`，`for_each` 的鍵必須在 `plan` 時就已知，不能用建立後才產生的 ID

## How：Module 與環境結構

任何包含 `.tf` 的目錄都是一個 Module，根目錄是 Root Module，被呼叫的是 Child Module，好的 Module 像函式：**輸入（variables）、封裝的資源、輸出（outputs）**

```txt
modules/web-service/
├── main.tf         # 資源定義
├── variables.tf    # 輸入參數
├── outputs.tf      # 輸出值
└── versions.tf     # required_providers
```

```hcl
# variables.tf
variable "name" {
  type        = string
  description = "服務名稱，用於資源命名"
}

variable "instance_type" {
  type    = string
  default = "t3.small"
}

variable "environment" {
  type = string
  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment 必須是 dev、staging 或 prod"
  }
}

# outputs.tf
output "instance_id" {
  value = aws_instance.this.id
}

output "private_ip" {
  value = aws_instance.this.private_ip
}
```

```hcl
# 本地路徑：同一個 Repo 內開發中
module "api" {
  source        = "../../modules/web-service"
  name          = "api"
  environment   = "prod"
  instance_type = "t3.medium"
}

# Git 來源：鎖定 Tag，讓 prod 不會因 Module 改版而意外變更
module "worker" {
  source      = "git::https://github.com/acme/terraform-modules.git//web-service?ref=v1.4.0"
  name        = "worker"
  environment = "prod"
}

output "api_ip" {
  value = module.api.private_ip
}
```

Module 設計原則：

1. **單一職責**：一個 Module 做一件事（網路、資料庫、單一服務），不要做「整個環境」的巨型 Module
2. **合理預設加必要驗證**：常用值給預設，關鍵參數用 `validation` 擋錯
3. **不在 Child Module 內宣告 Provider 設定**：由呼叫端傳入，Module 才能重用於不同區域與帳號
4. **語意化版本**：共用 Module 打 Tag，破壞性變更升 Major

| 比較 | 目錄分離（建議） | Workspace |
| --- | --- | --- |
| 結構 | `envs/dev`、`envs/prod` 各自一個 Root Module | 同一目錄，用 `terraform workspace select` 切換 |
| State | 各自獨立的 Backend key，可放不同帳號 | 同一個 Backend 下不同路徑 |
| 差異表達 | 每個環境明確寫出參數，一眼看清 | 靠 `terraform.workspace` 寫條件判斷 |
| 誤操作風險 | 低，要先 `cd` 到 prod 目錄 | 高，忘記切 Workspace 就套用到錯的環境 |
| 適用情境 | 長期存在、權限需隔離的環境 | 短期、結構完全相同的副本（如每個 PR 一套預覽環境） |

```txt
infra/
├── modules/
│   ├── network/
│   ├── database/
│   └── web-service/
└── envs/
    ├── dev/
    │   ├── main.tf        # 呼叫 modules，傳入 dev 參數
    │   └── backend.tf     # key = "dev/terraform.tfstate"
    ├── staging/
    └── prod/
        ├── main.tf
        └── backend.tf     # key = "prod/terraform.tfstate"
```

> 縮小爆炸半徑：不要把整個公司的基礎設施塞進同一個 State，依「環境 × 元件」拆分（例如 `prod/network`、`prod/database`、`prod/app`），一次 `apply` 出錯只影響一小塊，`plan` 也會快很多

拆開之後，`prod/app` 還是需要 `prod/network` 建出來的子網路 ID，把 ID 複製貼上會在網路重建後失效，三種取值方式：

| 方式 | 讀取端需要的權限 | 適合 |
| --- | --- | --- |
| 用標籤查 data source | 查詢雲端資源 | 對方是雲端資源，而且標籤有統一規則 |
| 寫進參數存放區（如 SSM） | 讀那幾個參數 | 跨團隊、跨帳號，或值查不出來（內部網址、命名） |
| `terraform_remote_state` | **讀整份 State** | 同一個團隊、同一組權限 |

```hcl
# 一、data source：envs/prod/app 直接用標籤找
data "aws_subnets" "private" {
  filter {
    name   = "tag:Name"
    values = ["acme-prod-private-*"]
  }
}

# 二、參數存放區：envs/prod/network 明確發布
resource "aws_ssm_parameter" "private_subnet_ids" {
  name  = "/acme/prod/network/private_subnet_ids"
  type  = "StringList"
  value = join(",", [for s in aws_subnet.private : s.id])
}

# envs/prod/app 讀取，insecure_value 不會被標成機密，plan 看得到實際的 ID
data "aws_ssm_parameter" "private_subnet_ids" {
  name = "/acme/prod/network/private_subnet_ids"
}

locals {
  private_subnet_ids = split(",", data.aws_ssm_parameter.private_subnet_ids.insecure_value)
}
```

先試 data source，查不到或標籤不可靠時改用參數存放區，`terraform_remote_state` 雖然只拿得到根模組的 `output`，但[官方文件](https://developer.hashicorp.com/terraform/language/state/remote-state-data)明講讀取端必須能存取整份 State，裡面的密碼也一起給了出去

不管用哪一種，依賴都只能單向（app 讀 network，network 不能回頭讀 app），而且沒有工具會自動通知：`network` 改了輸出值之後，要再對 `app` 跑一次 `plan` 才會生效

## When：授權變更與 OpenTofu

2023 年 8 月，HashiCorp 把 Terraform（1.6 之後的版本）授權由 MPL 2.0 改為 **BSL 1.1**，一般企業內部使用不受影響，但限制了與 HashiCorp 競爭的商業產品，社群因此從最後一個 MPL 版本分支出 **OpenTofu**，由 Linux Foundation 託管，指令是 `tofu`，與 Terraform 的 HCL 語法與 Provider 生態高度相容，並發展出自己的功能，例如 State 加密（1.7 起）

| 考量 | Terraform | OpenTofu |
| --- | --- | --- |
| 授權 | BSL 1.1 | MPL 2.0（開源） |
| 指令 | `terraform` | `tofu` |
| Provider | Terraform Registry | OpenTofu Registry（大多數 Provider 皆可用） |
| 商業支援 | HashiCorp（HCP Terraform） | 多家廠商與社群 |

> 從 Terraform 遷移到 OpenTofu 時，請從雙方都支援的版本開始並先備份 State，兩者分家後各自新增的功能（只有一方支援的語法或加密 State）會讓 State 無法再無痛切回去，團隊應統一選定一套工具與版本，不要混用

## When：Terraform 以外的選擇

| 工具 | 語言 | 範圍 | 狀態放哪裡 |
| --- | --- | --- | --- |
| Terraform / OpenTofu | HCL | 多雲與 SaaS | State 檔，自己管 Backend |
| [Pulumi](https://www.pulumi.com/docs/iac/concepts/state-and-backends/) | C#、TypeScript、Python、Go 等 | 多雲與 SaaS | 預設 Pulumi Cloud，也能放 S3、Azure Blob、GCS |
| [Bicep](https://learn.microsoft.com/azure/azure-resource-manager/bicep/overview) | 專用語法 | 只有 Azure | 不需要，由 Azure 保存 |
| [CloudFormation](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/Welcome.html) / [AWS CDK](https://docs.aws.amazon.com/cdk/v2/guide/languages.html) | YAML 或 JSON，CDK 可用 C# | 只有 AWS | 由 AWS 保存 |

怎麼選：只用 Azure 的 .NET 團隊先看 Bicep，少管一份 State，全在 AWS 又想寫 C# 的看 CDK，多雲、需要一起管 DNS 與監控 SaaS、或想要最多現成範例的用 Terraform 或 OpenTofu，Pulumi 適合真的需要迴圈、型別與單元測試的複雜平台，代價是審查者要讀懂程式才知道會建出什麼，更要依賴 `preview` 的輸出，另外「用 C# 寫 Terraform」的 CDK for Terraform 已在 2025 年 12 月 10 日[封存](https://github.com/hashicorp/terraform-cdk)，新專案不要選

**不可變的做法：先做好映像檔**

上面比的是「怎麼建資源」，機器內部的設定也有兩條路，一條是本篇的 Ansible：機器長期存在，反覆套用設定，另一條是用 [Packer](https://developer.hashicorp.com/packer/docs/intro) 先把套件與設定裝進 VM 映像檔，Terraform 只負責用新映像檔換掉舊機器，誰都不登入改設定

| 比較 | 就地更新（Ansible） | 換掉整台（Packer 加 Terraform） |
| --- | --- | --- |
| 更新速度 | 改一行設定就能套用 | 要重做映像檔再輪替機器 |
| 漂移 | 會，靠定期重跑拉回來 | 少，機器壽命短 |
| 回滾 | 套用舊版 Playbook，不保證回到原樣 | 換回上一個映像檔 |
| 適合 | 資料庫主機、裸機、少量長壽機器 | 放在自動擴展群組後面的無狀態機器 |

兩者不互斥，Packer 製作映像檔時可以直接執行既有的 Playbook，有狀態的主機留給 Ansible，能隨時換掉的機器走映像檔

## How：Ansible

Ansible 是 **Agentless** 的推送模型：Control Node 上的 `ansible-playbook` 讀 Inventory（對誰做）、Playbook 或 Role（做什麼）、`group_vars` 與 `host_vars`（參數），透過 SSH 把暫存的 Python 模組傳到目標主機執行，回傳 JSON 結果（`ok`、`changed`、`failed`）後清除，受控主機只需要 SSH 與 Python 3，Control Node 需為 Linux 或 macOS（Windows 用 WSL）

```bash
sudo apt update && sudo apt install -y ansible   # Ubuntu 24.04 套件庫版本
ansible --version
```

**靜態 Inventory：INI 與 YAML**

```ini
; inventory/prod.ini
[web]
web-01 ansible_host=10.0.10.11
web-02 ansible_host=10.0.10.12

[db]
db-01 ansible_host=10.0.20.21

[prod:children]
web
db

[prod:vars]
ansible_user=deploy
ansible_python_interpreter=/usr/bin/python3
```

```yaml
# 同樣內容的 YAML 寫法
all:
  children:
    prod:
      vars:
        ansible_user: deploy
        ansible_python_interpreter: /usr/bin/python3
      children:
        web:
          hosts:
            web-01: { ansible_host: 10.0.10.11 }
            web-02: { ansible_host: 10.0.10.12 }
        db:
          hosts:
            db-01: { ansible_host: 10.0.20.21 }
```

```txt
inventory/
├── prod.ini
├── group_vars/
│   ├── all.yml        # 所有主機共用
│   ├── web.yml        # web 群組
│   └── db/            # db 群組：變數多或含機密時改用目錄
│       ├── vars.yml
│       └── vault.yml  # 用 ansible-vault 加密
└── host_vars/
    └── db-01.yml      # 只屬於 db-01 的參數
```

同一個群組不要同時放 `db.yml` 和 `db/` 目錄，Ansible 找到目錄就不會再讀 `db.yml`，而且沒有任何警告

變數優先順序很複雜，記住實務上最常用的規則：**host_vars 覆蓋 group_vars、子群組覆蓋父群組、`-e`（extra vars）永遠最大**，把環境差異放 group_vars，Playbook 本身保持不變

**動態 Inventory**

雲端主機的 IP 會變，手動維護不可行，用 Inventory Plugin 直接查詢雲端 API（檔名必須以 `aws_ec2.yml` 或 `aws_ec2.yaml` 結尾）：

```yaml
# inventory/aws_ec2.yml
plugin: amazon.aws.aws_ec2
regions:
  - ap-northeast-1
filters:
  tag:Environment: prod
  instance-state-name: running
keyed_groups:
  - key: tags.Role
    prefix: role
hostnames:
  - private-ip-address
```

```bash
ansible-galaxy collection install amazon.aws
ansible-inventory -i inventory/aws_ec2.yml --graph   # 依 Role 標籤自動分成 role_web、role_db 等群組
```

GCP 對應的是 `google.cloud.gcp_compute` Plugin，另一種常見做法是讓 Terraform 用 `output` 或 `local_file` 產生 Inventory

**Playbook、Handler 與 Jinja2**

```yaml
- name: Configure web servers
  hosts: web
  become: true
  vars:
    nginx_worker_connections: 1024

  tasks:
    - name: Install nginx
      ansible.builtin.apt:
        name: nginx
        state: present
        update_cache: true
        cache_valid_time: 3600

    - name: Deploy nginx.conf
      ansible.builtin.template:
        src: templates/nginx.conf.j2
        dest: /etc/nginx/nginx.conf
        owner: root
        group: root
        mode: "0644"
        validate: nginx -t -c %s
      notify: Reload nginx

    - name: Ensure nginx is running and enabled
      ansible.builtin.service:
        name: nginx
        state: started
        enabled: true

  handlers:
    - name: Reload nginx
      ansible.builtin.service:
        name: nginx
        state: reloaded
```

| 元素 | 作用 |
| --- | --- |
| `hosts` | 對 Inventory 中的哪些主機或群組執行 |
| `become: true` | 以 sudo 提權執行 |
| 模組 FQCN | 建議寫完整名稱如 `ansible.builtin.apt`，避免與其他 Collection 同名模組混淆 |
| `validate` | 寫入前先驗證暫存檔，語法錯誤的設定永遠不會覆蓋正式檔案 |
| `notify` 搭配 `handlers` | 只有 Task 真的產生變更時才觸發，且同一個 Handler 在 Play 結束前只執行一次 |

> Handler 預設要等 Task 都成功才執行，設定檔已經寫入、後面的 Task 卻失敗時，Handler 不會跑，修好後重跑因為設定檔沒有變更，也不會再觸發，服務就一直用著舊設定，對策是在驗證步驟之前加 `meta: flush_handlers`，或用 `--force-handlers` 執行

```txt
# templates/nginx.conf.j2（節錄）
user www-data;
worker_processes {{ ansible_facts['processor_vcpus'] | default('auto') }};

events {
    worker_connections {{ nginx_worker_connections }};
}

http {
    server_tokens off;
{% for upstream in nginx_upstreams | default([]) %}
    upstream {{ upstream.name }} {
{% for server in upstream.servers %}
        server {{ server }};
{% endfor %}
    }
{% endfor %}
    include /etc/nginx/conf.d/*.conf;
}
```

`ansible_facts` 裡的變數來自 **Facts**：Play 開始時 Ansible 自動蒐集主機資訊，可用 `ansible web-01 -m ansible.builtin.setup` 查看全部，舊寫法是直接用 `ansible_processor_vcpus` 這種頂層變數，ansible-core 2.20 起已棄用、2.24 起預設不再提供

**Role：可重用的設定單元**

```bash
ansible-galaxy role init roles/nginx
```

```txt
roles/nginx/
├── defaults/main.yml    # 預設變數（優先序最低，給使用者覆寫）
├── vars/main.yml        # Role 內部常數
├── tasks/main.yml       # 主要步驟
├── handlers/main.yml
├── templates/           # .j2 範本
├── files/               # 直接複製的靜態檔
└── meta/main.yml        # 依賴的 Role 與中繼資料
```

```yaml
# site.yml：以 Role 組合出整個環境
- name: Baseline for all servers
  hosts: all
  become: true
  roles:
    - common
    - ssh_hardening

- name: Web tier
  hosts: web
  become: true
  roles:
    - nginx
```

## How：冪等性與品質把關

同一份 Playbook 執行一次和執行一百次，結果完全相同，**第二次執行應該是 `changed=0`**，這代表 Playbook 描述的是「狀態」而不是「動作」，可以放心定期重跑來修正漂移

| 非冪等寫法 | 問題 | 冪等寫法 |
| --- | --- | --- |
| `shell: echo "vm.swappiness=10" >> /etc/sysctl.conf` | 每跑一次多一行 | `ansible.posix.sysctl` 或 `ansible.builtin.lineinfile` |
| `shell: apt-get install -y nginx` | 每次都回報 changed | `ansible.builtin.apt` 搭配 `state: present` |
| `command: useradd deploy` | 第二次因帳號已存在而失敗 | `ansible.builtin.user` 搭配 `state: present` |
| `command: systemctl restart nginx` | 每次都重啟，造成不必要的中斷 | `template` 搭配 `notify` Handler，只在設定變更時 reload |

不得不用 `command` 或 `shell` 時，有三種補救：

```yaml
# 1. 純查詢指令：告訴 Ansible 它不會改變任何東西
- name: Check nginx config syntax
  ansible.builtin.command: nginx -t
  changed_when: false

# 2. 一次性初始化：以標記檔判斷是否已執行過
- name: Initialize application data
  ansible.builtin.command: /opt/app/bin/init-db
  args:
    creates: /var/lib/app/.initialized

# 3. 依輸出判斷是否真的有變更
- name: Run migration
  ansible.builtin.command: /opt/app/bin/migrate
  register: migrate_result
  changed_when: "'No migrations to apply' not in migrate_result.stdout"
```

```bash
ansible-playbook -i inventory/prod.ini site.yml --check --diff     # 預覽會改哪些檔、改成什麼
ansible-playbook -i inventory/prod.ini site.yml --limit web-01     # 先在單台主機上驗證
```

> `--check` 不是萬能的：`command` 與 `shell` 模組在 check mode 下預設會被跳過，而依賴前一步結果的 Task（套件還沒裝、目錄還不存在）可能誤報錯誤，把 `--check --diff` 當成「設定檔差異預覽」，而不是完整的模擬執行

**機密用 ansible-vault**

```bash
# 加密整個變數檔
ansible-vault encrypt inventory/group_vars/db/vault.yml

# 只加密單一字串，貼進一般 YAML 中（依提示輸入變數名稱與密碼，不會留在 shell 歷史）
ansible-vault encrypt_string --prompt

# 執行時提供密碼
ansible-playbook -i inventory/prod.ini site.yml --ask-vault-pass
```

慣例是把機密放在 `vault.yml`、以 `vault_` 為前綴，再於同目錄的 `vars.yml` 引用（`db_password: "{{ vault_db_password }}"`），讓人不解密也能看出有哪些變數，CI 中可改用 `--vault-password-file` 搭配 CI 的 Secret

**品質把關**

```bash
sudo apt install -y ansible-lint
ansible-lint site.yml                           # 檢查最佳實踐：FQCN、冪等性、權限寫法等
ansible-playbook site.yml --syntax-check        # 語法檢查
```

進階可用 **Molecule**：自動建立測試用容器或 VM、套用 Role、再跑一次確認冪等（`changed=0`）、執行驗證、銷毀環境，是 Role 的單元測試框架，這個流程和 .NET 的整合測試用 Testcontainers 起一次性環境是同一種思路

## Lab：Terraform Docker Provider + Ansible

不花任何雲端費用，在一台 Ubuntu 24.04 VM 完成兩件事：用 Terraform 加 Docker Provider 宣告式地建立網路與多個 Nginx 容器，體驗 `plan`、`apply`、修改與漂移偵測，再用 Ansible 強化 SSH 並部署 Nginx，連續執行兩次證明冪等

**Step 0：準備 VM 與工具**

```bash
# 在你的電腦上（需先安裝 Multipass）
multipass launch 24.04 --name iac-lab --cpus 2 --memory 2G --disk 10G
multipass shell iac-lab
```

以下在 VM 內執行：

```bash
# Docker
sudo apt update && sudo apt install -y docker.io
sudo usermod -aG docker "$USER"
exit                      # 重新登入讓群組生效
```

```bash
multipass shell iac-lab

# Terraform（HashiCorp 官方 APT 套件庫）
wget -O - https://apt.releases.hashicorp.com/gpg | sudo gpg --dearmor -o /usr/share/keyrings/hashicorp-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/hashicorp-archive-keyring.gpg] https://apt.releases.hashicorp.com $(lsb_release -cs) main" \
  | sudo tee /etc/apt/sources.list.d/hashicorp.list
sudo apt update && sudo apt install -y terraform ansible

terraform -version
ansible --version
docker ps
```

**Step 1：Terraform 宣告容器**

```bash
mkdir -p ~/iac-lab/terraform && cd ~/iac-lab/terraform
```

```hcl
# main.tf
terraform {
  required_version = ">= 1.6"

  required_providers {
    docker = {
      source  = "kreuzwerker/docker"
      version = "~> 3.0"
    }
  }
}

provider "docker" {}

variable "web_count" {
  type    = number
  default = 2
}

resource "docker_network" "lab" {
  name = "iac-lab"
}

resource "docker_image" "nginx" {
  name         = "nginx:stable-alpine"
  keep_locally = true
}

resource "docker_container" "web" {
  count = var.web_count
  name  = "iac-web-${count.index}"
  image = docker_image.nginx.image_id

  networks_advanced {
    name = docker_network.lab.name
  }

  ports {
    internal = 80
    external = 8081 + count.index
  }
}

output "urls" {
  value = [for c in docker_container.web : "http://localhost:${c.ports[0].external}"]
}
```

```bash
terraform init            # 下載 Provider，產生 .terraform.lock.hcl
terraform fmt && terraform validate
terraform plan -out=tfplan
```

預期 `plan` 結尾是 `Plan: 4 to add, 0 to change, 0 to destroy.`（1 個網路、1 個映像檔、2 個容器）

```bash
terraform apply tfplan
terraform output urls
curl -sI http://localhost:8081 | head -1     # 預期：HTTP/1.1 200 OK
cat terraform.tfstate | head -30             # 觀察 State：資源位址對應容器 ID
```

**Step 2：修改與漂移偵測**

```bash
# 宣告式擴充：改變數，Terraform 自己算出差異
terraform plan -var web_count=3          # 預期：Plan: 1 to add
terraform apply -var web_count=3 -auto-approve

# 模擬「有人手動刪了容器」
docker rm -f iac-web-1
terraform plan -var web_count=3 -detailed-exitcode
echo "exit code = $?"                    # 預期 2：偵測到漂移，plan 會提出重建 iac-web-1

terraform apply -var web_count=3 -auto-approve   # 回到程式碼描述的狀態
```

真實專案中，這份 State 會放在前面講的 S3 或 GCS 遠端 Backend，`plan` 與 `apply` 由 CI 執行，`-auto-approve` 只適合 Lab，CI 直接 `terraform apply tfplan` 套用已審查過的計畫檔，本來就不會詢問確認，不需要也不該加這個參數

**Step 3：Ansible 專案結構**

```bash
mkdir -p ~/iac-lab/ansible/{group_vars,templates} && cd ~/iac-lab/ansible
```

```ini
; inventory.ini
[web]
localhost ansible_connection=local ansible_python_interpreter=/usr/bin/python3
```

```yaml
# group_vars/web.yml
ssh_password_authentication: false
ssh_max_auth_tries: 3
nginx_welcome: "Hello from Ansible"
```

```txt
# templates/00-hardening.conf.j2
# Managed by Ansible - do not edit by hand
PermitRootLogin no
PasswordAuthentication {{ 'yes' if ssh_password_authentication else 'no' }}
MaxAuthTries {{ ssh_max_auth_tries }}
X11Forwarding no
```

```html
<!-- templates/index.html.j2 -->
<h1>{{ nginx_welcome }}</h1>
<p>host: {{ ansible_facts['hostname'] }}</p>
```

**Step 4：Playbook**

```yaml
# site.yml
- name: Harden SSH and deploy Nginx
  hosts: web
  become: true

  tasks:
    - name: Install nginx
      ansible.builtin.apt:
        name: nginx
        state: present
        update_cache: true
        cache_valid_time: 3600

    - name: Deploy SSH hardening drop-in
      ansible.builtin.template:
        src: templates/00-hardening.conf.j2
        dest: /etc/ssh/sshd_config.d/00-hardening.conf
        owner: root
        group: root
        mode: "0644"
        validate: /usr/sbin/sshd -t -f %s
      notify: Reload ssh

    - name: Deploy landing page
      ansible.builtin.template:
        src: templates/index.html.j2
        dest: /var/www/html/index.html
        owner: root
        group: root
        mode: "0644"

    - name: Ensure nginx is running and enabled
      ansible.builtin.service:
        name: nginx
        state: started
        enabled: true

    - name: Reload changed services before verification
      ansible.builtin.meta: flush_handlers

    - name: Verify landing page
      ansible.builtin.uri:
        url: http://127.0.0.1/
        return_content: true
      register: page
      changed_when: false
      failed_when: nginx_welcome not in page.content

  handlers:
    - name: Reload ssh
      ansible.builtin.service:
        name: ssh
        state: reloaded
```

> 為什麼檔名是 `00-hardening.conf`？Ubuntu 的 `sshd_config` 會先 Include `sshd_config.d/*.conf`，且 sshd 採「第一個出現的值生效」，以 `00-` 開頭可確保排在 cloud-init 產生的 `50-cloud-init.conf` 之前，另外 Multipass 以 SSH 金鑰登入，關閉密碼登入不會把自己鎖在門外，在其他環境操作前，**務必確認已能用金鑰登入**，若 `validate` 回報 `Missing privilege separation directory`，先執行 `sudo mkdir -p /run/sshd`

**Step 5：執行兩次，證明冪等**

```bash
ansible-inventory -i inventory.ini --graph
ansible -i inventory.ini web -m ansible.builtin.ping

ansible-playbook -i inventory.ini site.yml        # 第一次
```

第一次的 PLAY RECAP 預期類似 `ok=7 changed=4 unreachable=0 failed=0`（數字依環境可能略有不同），再跑第二次：

```bash
ansible-playbook -i inventory.ini site.yml        # 第二次
```

第二次預期 `ok=6 changed=0`，而且 Handler 沒有被觸發（SSH 沒有被多餘地 reload），這就是冪等

```bash
sudo sshd -T | grep -E 'permitrootlogin|passwordauthentication|maxauthtries'
curl -s http://127.0.0.1/
```

**Step 6：用 --check --diff 預覽變更**

```bash
sed -i 's/Hello from Ansible/Hello from IaC Lab/' group_vars/web.yml
ansible-playbook -i inventory.ini site.yml --check --diff
```

預期看到 `index.html` 的差異預覽（`-` 舊內容、`+` 新內容），檔案尚未被修改，`Verify landing page` 則會顯示 `skipping`，因為 `uri` 模組不支援 check mode，所以預覽結果不包含驗證，確認無誤後再正式套用：

```bash
ansible-playbook -i inventory.ini site.yml        # 預期 changed=1
```

**清理**

```bash
cd ~/iac-lab/terraform && terraform destroy -var web_count=3 -auto-approve
docker image rm nginx:stable-alpine                 # keep_locally = true，destroy 不會刪除映像檔
exit
```

```bash
# 在你的電腦上：直接刪除整台 VM
multipass delete iac-lab && multipass purge
```

## 自我檢查

**知識**

- 為什麼 `sensitive = true` 不足以保護資料庫密碼？Terraform State 應該如何保護？
- 把 `aws_instance.web` 搬進 `module.web` 時，若沒有寫 `moved` 區塊，`plan` 會出現什麼結果？對正式環境的影響是什麼？
- dev、staging、prod 三個環境，為什麼通常建議「目錄分離加獨立 State」，而不是用 Workspace 切換？
- 資料庫設了 `prevent_destroy`，但有人把整個 `resource` 區塊刪掉，`plan` 會報錯嗎？還有哪些保護會生效？
- 一個 Ansible Task 每次執行都回報 `changed`，可能是什麼原因？列出至少三種修正方式

**技能**

- 把 Lab 的 Docker 容器資源抽成 `modules/web`，改用 `for_each` 以名稱參數化，並用 `moved` 區塊完成重構，確認 `plan` 顯示 `0 to add, 0 to destroy`
- 把 Lab 的 Playbook 拆成 `ssh_hardening` 與 `nginx` 兩個 Role，通過 `ansible-lint` 且第二次執行 `changed=0`

**情境**

- CI 在 `terraform apply` 途中被取消，之後所有 Pipeline 都卡在 `Error acquiring the state lock`，同時有同事說「我剛在 Console 手動改了 Security Group 修線上問題」，寫出處理順序：如何安全地解鎖、如何確認 State 沒有損毀、如何把手動變更收回程式碼，以及事後要補上哪些防護（漂移偵測、權限、流程）

## 重點整理

- **Terraform**：Provider 鎖版本並提交 `.terraform.lock.hcl`，`apply` 只套用審查過的 `plan`，State 一律放遠端 Backend（S3 `use_lockfile` 或 GCS）並開版本控制、加密與最小讀取權限，依「環境 × 元件」拆 State、彼此用 data source 或參數存放區取值，有狀態的資源疊上 `prevent_destroy`、刪除保護與最後快照，有名字的多個資源用 `for_each`，重構用 `moved`、納管用 `import`、退場用 `removed`，排程跑 `plan -refresh-only -detailed-exitcode` 偵測漂移，團隊統一一套工具
- **Ansible**：Inventory 分環境、差異放 `group_vars`，雲端主機用動態 Inventory，只用宣告式模組，`command` 與 `shell` 必加 `creates` 或 `changed_when`，設定檔變更透過 Handler reload，機密用 ansible-vault，品質用 ansible-lint 與 Molecule，**第二次執行必須 `changed=0`**
- **協作流程**：Terraform 建資源、輸出 Inventory、Ansible 設定主機，全部進 Git、走 PR、由 CI 執行，禁止在 Console 或 SSH 手動改正式環境，緊急變更事後必須回寫程式碼

參考：[Terraform 官方文件](https://developer.hashicorp.com/terraform/docs)、[Terraform S3 Backend](https://developer.hashicorp.com/terraform/language/backend/s3)、[lifecycle](https://developer.hashicorp.com/terraform/language/meta-arguments/lifecycle)、[Docker Provider](https://registry.terraform.io/providers/kreuzwerker/docker/latest/docs)、[OpenTofu](https://opentofu.org/docs/)、[Ansible 官方文件](https://docs.ansible.com/ansible/latest/)、[ansible-lint](https://ansible.readthedocs.io/projects/lint/)

基礎設施能被程式碼建出來之後，應用怎麼被穩定地送上去，[下一篇](/posts/cicd-release-strategy/)談 CI/CD 與發布策略
