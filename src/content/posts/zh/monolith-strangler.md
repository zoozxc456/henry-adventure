---
title: 從單體拆出第一個服務：Strangler Fig
description: "主管要半年內全面改微服務，該不該答應？先判斷單體、模組化單體、微服務哪個合適，再談怎麼挑第一個服務、用 YARP 分流讓新舊並存、把資料所有權搬到新資料庫、怎麼退回，以及什麼時候該停手"
pubDate: 2026-12-25
tags: [architecture, microservices, api-gateway, postgresql]
series: architect-handbook
draft: true
seriesOrder: 24
---

假設團隊有一個五年的 .NET 單體，部署一次要兩小時，主管在會議上說「半年內全面改成微服務」，先別急著畫服務清單，問一句：**部署慢是因為大家擠在同一個程式裡，還是因為測試和建置本來就慢？** 後者拆成十個服務之後，會變成十條一樣慢的流水線

這篇先回答該不該拆，確定要拆之後，再把一個服務完整搬出去：流量怎麼分、資料怎麼搬、出事怎麼退，最後是什麼時候該停手

## When：單體、模組化單體還是微服務

| 比較 | 單體 | 模組化單體 | 微服務 |
| --- | --- | --- | --- |
| 部署單位 | 一個 | 一個 | 每個服務各自部署 |
| 模組邊界 | 常常不存在 | 依 Bounded Context 切模組，靠架構測試守住 | 由網路強制隔離 |
| 資料 | 共用一個資料庫 | 同一個資料庫，但每個模組有自己的 Schema | 每個服務擁有自己的資料 |
| 跨模組呼叫 | 函式呼叫 | 透過模組的公開介面或 In-process 事件 | 網路呼叫（HTTP、gRPC、訊息） |
| 一致性 | 資料庫交易 | 資料庫交易 | 最終一致（Saga、Outbox） |
| 維運成本 | 低 | 低 | 高：服務發現、分散式追蹤、版本相容 |
| 適合 | 小團隊、早期產品 | 多數成長中的產品 | 多團隊需要獨立部署、元件有不同擴展需求 |

**多數情況停在模組化單體就夠了**，它拿到了清楚的邊界，又不用付網路呼叫的代價（[上一篇](/posts/service-resilience/)整篇都是那個代價），要往下拆，至少要能說出一個具體的理由：

- **部署互相卡住**：兩個團隊的發布時程常常互相等，而且已經試過縮短流水線
- **資源需求差太多**：影像處理吃滿 CPU，拖慢下單，單獨擴展能省下可觀的機器
- **隔離要求不同**：金流或個資的範圍要縮小，方便稽核與權限管理
- **技術不相容**：某一塊一定要用別的語言或執行環境

「程式碼很亂」不在清單上，亂的程式碼拆出去，只會變成隔著網路的亂，那是模組化的問題

> 「分散式單體」是最糟的結果：服務拆開了，但彼此同步呼叫成串、共用資料庫、必須一起部署，擁有微服務的所有維運成本，卻沒有任何獨立性，判斷標準很簡單：如果你不能單獨部署某個服務而不通知其他團隊，它就不是微服務

## 開始之前：先有模組，才有服務

拆服務之前，要搬的那一塊必須已經是單體裡的一個獨立模組：有自己的 schema、沒有人跨 schema JOIN、所有呼叫都走同一個公開介面，怎麼挑邊界、收集寫入點、雙寫對帳，在 [從既有單體切出 Bounded Context](/posts/ddd-monolith-to-contexts/)，這篇接著它往下走，延用倉儲揀貨的例子

模組還沒切好就搬，等於同時處理兩個難題：邊界對不對、網路穩不穩，出了錯分不出是哪一個，在同一個程式裡改邊界是一次重構，跨服務改邊界要協調兩邊的部署和資料遷移

除了模組，另外三樣也要先到位：

- **自動部署**：新服務要能自己上線、自己回滾，見 [CI/CD 與發布策略](/posts/cicd-release-strategy/)
- **追得到請求**：一個請求經過兩個服務，出錯時要看得到是哪一段，見[可觀測性](/posts/observability-otel/)
- **有人負責**：新服務半夜出事時，知道要打給誰

## How：第一個拆誰

第一個服務的目的有一半是練習，把部署、監控、權限、資料搬移整條路走通，所以要挑風險低、但真的有用的：

| 條件 | 為什麼 | 揀貨 | 訂單 | 寄信 |
| --- | --- | --- | --- | --- |
| 模組邊界已經穩定三個月以上 | 邊界還在變就先別搬 | ✓ | ✗ | ✓ |
| 別人當場等它回答的呼叫很少 | 每一個都會變成網路呼叫 | ✓ | ✗ | ✓ |
| 停一小時不會讓公司停擺 | 第一次多半會出事 | ✓ | ✗ | ✓ |
| 有前面那四個理由之一 | 不然做完沒有人有感 | ✓，倉庫團隊要自己排發布 | ✓ | ✗ |

這裡選揀貨，如果盤點完沒有任何一塊四項都符合，那就是還不到拆服務的時候

## How：用 Gateway 把流量一條一條移過去

[Strangler Fig](https://martinfowler.com/bliki/StranglerFigApplication.html) 是 Martin Fowler 借熱帶絞殺榕取的名字，藤蔓沿著大樹長，最後取代它，做法是在單體前面放一層代理，一開始所有流量都原封不動送進單體，之後新服務接好一條路徑，就把那一條改指過去，使用者完全看不到差別

.NET 團隊用 [YARP](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/yarp/yarp-overview) 最順手，它是跑在 ASP.NET Core 裡的反向代理，本身只有幾行：

```cs
var builder = WebApplication.CreateBuilder(args);   // dotnet add package Yarp.ReverseProxy
builder.Services.AddReverseProxy()
    .LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"));

var app = builder.Build();
app.MapReverseProxy();
app.Run();
```

路由寫在 `appsettings.json`，先只讓帶特定標頭的請求走新服務，內部同事用它驗證：

```json
{
  "ReverseProxy": {
    "Routes": {
      "picking-canary": {
        "ClusterId": "warehouse",
        "Order": 1,
        "Match": {
          "Path": "/api/picking/{**rest}",
          "Headers": [ { "Name": "X-Canary", "Values": [ "warehouse" ] } ]
        }
      },
      "everything-else": {
        "ClusterId": "monolith",
        "Order": 100,
        "Match": { "Path": "{**catch-all}" }
      }
    },
    "Clusters": {
      "monolith": { "Destinations": { "d1": { "Address": "http://monolith:8080/" } } },
      "warehouse": {
        "HttpRequest": { "ActivityTimeout": "00:00:10" },
        "Destinations": { "d1": { "Address": "http://warehouse:8080/" } }
      }
    }
  }
}
```

標頭只用來選版本，不能當成權限，誰都可以自己加上去，`Order` 數字越小越優先，`ActivityTimeout` 預設 100 秒，對一般 API 太長，確認沒問題之後，拿掉 `Headers` 就是全部切過去，退回去則是刪掉那條路由，設定檔會自動重新載入，不用重啟

想先放 5% 的流量，YARP 沒有現成的權重設定，要自己在管線裡挑，先另外加一條比對 `/api/picking/{**rest}`、指向 `monolith` 的 `picking` 路由，再把其中一部分改派：

```cs
app.MapReverseProxy(pipeline =>
{
    pipeline.Use((context, next) =>
    {
        var route = context.GetReverseProxyFeature().Route.Config.RouteId;
        var lookup = context.RequestServices.GetRequiredService<IProxyStateLookup>();

        if (route == "picking" && IsInRollout(context, percent: 5)
            && lookup.TryGetCluster("warehouse", out var cluster))
            context.ReassignProxyRequest(cluster);

        return next();
    });
    pipeline.UseSessionAffinity();
    pipeline.UseLoadBalancing();
});
```

`IsInRollout` 要用使用者或倉庫代號算出固定的結果，不要用亂數，同一個人這次走新的、下次走舊的，畫面會跳來跳去，問題也很難重現

**切流量之前要先確認的事**

- **先切讀，再切寫**：讀錯了頂多畫面不對，切回去就好，寫錯了資料就在兩邊，寫入要等下一節的資料所有權搬完才能切
- **登入狀態兩邊都認得**：單體用 Cookie 的話，兩個 ASP.NET Core 應用程式要[共用 Data Protection 金鑰](https://learn.microsoft.com/en-us/aspnet/core/security/data-protection/configuration/overview)並設定相同的 `SetApplicationName` 與 Cookie 名稱，新服務才解得開，如果本來就用 JWT，讓新服務自己驗證 Token 就好
- **代理不能變成單點**：所有流量都經過它，至少要跑兩個執行個體，健康檢查和監控要比後面的服務先做好
- **網址先不要改**：對外的路徑和格式維持原樣，拆分和改 API 分兩次做

## What：Gateway 與 BFF 該做什麼

代理放上去之後，會很自然地想把其他事情也塞進來，先分清楚哪些該放：

**API Gateway** 是南北向流量（外部進來）的單一入口，職責有：

| 職責 | 說明 |
| --- | --- |
| 路由與版本管理 | `/api/v1/orders` 導向 Order Service，支援金絲雀發布與 Header 路由 |
| 認證與授權 | 在入口驗證 JWT 或 OAuth2 Token 並做粗粒度檢查，擋掉無效請求，後端服務仍要自行驗證 Token 並做資源層級的授權，不能只信任 Gateway 轉進來的標頭（見[登入與授權](/posts/security-oauth-vault/)） |
| 限流與配額 | 依 API Key、使用者或 IP 限制請求速率 |
| TLS 終結與協定轉換 | 對外 HTTPS 與 HTTP/2，對內可轉 gRPC |
| 可觀測性 | 統一的存取日誌、指標與 Trace 起點 |

常見選擇有 YARP（.NET 原生反向代理函式庫）、Kong、Envoy Gateway、Traefik，以及雲端代管的 AWS API Gateway 與 Azure API Management，**BFF（Backend for Frontend）** 則是「每種客戶端一個」的專屬後端，負責聚合多個服務的資料、裁剪成該前端需要的形狀，Gateway 處理橫切關注點，BFF 處理客戶端專屬的資料形狀，不要把業務邏輯放進 Gateway，否則它會變成新的單體

## How：搬資料所有權

流量好切，資料難搬，原則只有一條：**任何時間點，一筆資料只有一個地方可以寫**

[單體內切模組](/posts/ddd-monolith-to-contexts/)時可以雙寫，因為兩邊在同一個資料庫交易裡，跨資料庫就不行了，寫了一邊、另一邊失敗，沒有交易可以一起取消，所以這裡改用資料庫的複寫：舊的照常寫，新的跟著同步，準備好了再一次換手

| 階段 | 誰可以寫 | 誰讀新資料庫 | 怎麼退回 |
| --- | --- | --- | --- |
| 1. 程式先搬，資料不動 | 新服務，連舊資料庫的 `warehouse` schema | 沒有人 | 改路由 |
| 2. 開始同步 | 同上 | 只有對帳程式 | 刪掉訂閱 |
| 3. 新服務讀新的 | 同上，還是寫舊的 | 新服務的查詢 | 改連線設定 |
| 4. 換手 | 新服務，寫新資料庫 | 全部 | 靠反向同步 |
| 5. 收尾 | 同上 | 全部 | 不退了，刪舊表 |

- **第 1 階段是刻意的過渡**：新服務暫時借用舊資料庫，但只碰自己的 schema，單體不再直接寫，要做什麼一律呼叫新服務的 API，這樣就能先驗證網路、部署和監控，而不必同時擔心資料
- **第 3 階段會讀到慢一點的資料**：剛寫完馬上要讀的地方繼續讀舊的，只把列表、報表這類查詢切過來
- **第 4 階段才是真正的分界**，前面每一步都是改設定就能退

### 實際走一次換手

用兩個 PostgreSQL 18 容器當作舊、新資料庫，舊的要開 `wal_level=logical`，先搬結構，再讓資料同步過去：

```bash
# 只搬結構，邏輯複寫不會同步 DDL
pg_dump --schema-only --schema=warehouse --no-owner --no-privileges "$OLD_DB" | psql "$NEW_DB"
```

```sql
-- 舊資料庫
CREATE PUBLICATION warehouse_out FOR TABLES IN SCHEMA warehouse;

-- 新資料庫，會先複製現有資料，再持續跟上
CREATE SUBSCRIPTION warehouse_in
    CONNECTION 'host=old-db user=replicator dbname=shop'
    PUBLICATION warehouse_out;
```

正式環境為這條連線建立專用帳號，密碼不要寫進腳本，沒有主鍵的表要先補上主鍵，不然開始發布之後，舊資料庫的 `UPDATE` 和 `DELETE` 會直接失敗，準備換手時，照這個順序：

```sql
-- 1. 舊：收回寫入權限，從這一刻起沒有人能寫，停機時間開始算
REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA warehouse FROM warehouse_app;

-- 2. 舊：等到 lag_bytes 變成 0
SELECT slot_name, pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn) AS lag_bytes
FROM pg_replication_slots;

-- 3. 兩邊各跑一次，筆數和雜湊要一樣
SELECT count(*), md5(string_agg(source_order_id::text || status, ',' ORDER BY id))
FROM warehouse.picking_lists;

-- 4. 新：序號不會跟著同步，要自己補
SELECT setval(pg_get_serial_sequence('warehouse.picking_lists', 'id'),
              (SELECT max(id) FROM warehouse.picking_lists));

-- 5. 新：停止同步，再把服務的連線改過來
DROP SUBSCRIPTION warehouse_in;
```

第 4 步漏掉的話，測試環境的查詢全部正常，直到第一筆新增才爆掉，實際跳過它就會看到：

```txt
ERROR:  duplicate key value violates unique constraint "picking_lists_pkey"
DETAIL:  Key (id)=(1) already exists.
```

用 UUID 當主鍵的表沒有這個問題，第 1 步也要實測，收回權限之後，用同一個帳號試著改一筆，應該看到 `permission denied for table picking_lists`，superuser 完全不受 `REVOKE` 影響，擁有者則可以自己把權限加回來，所以應用程式不能用這兩種帳號連線

整段停寫的時間，練習過的話通常以分鐘計，大部分花在確認數字，揀貨可以挑倉庫下班後做，真的完全不能停，再去研究更複雜的做法

### 換手之後還退得回去

換手後新資料都寫在新資料庫，直接切回舊的，這段時間的單就不見了，所以在第 5 步之後、開放寫入之前，**馬上把方向反過來同步**，新的也要開 `wal_level=logical`：

```sql
-- 新資料庫
CREATE PUBLICATION warehouse_back FOR TABLES IN SCHEMA warehouse;

-- 舊資料庫，資料已經一樣，不用再複製一次
CREATE SUBSCRIPTION warehouse_back
    CONNECTION 'host=new-db user=replicator dbname=warehouse'
    PUBLICATION warehouse_back WITH (copy_data = false);
```

這樣要退回時，把同樣的五步反過來做一次就好，觀察一到兩週，跨過一次月結，再刪掉反向同步和舊表，同步還開著的期間，複寫槽會保留對方還沒收到的 WAL，對方停機太久，磁碟會被塞滿，落後量要設告警，更多細節見 [PostgreSQL 高可用與災難復原](/posts/postgresql-ha-dr/)

### 其他模組本來在讀這些資料

單體裡可能還有畫面要顯示揀貨狀態，模組切好的話已經都走公開介面，把介面的實作從函式呼叫換成 HTTP 就好，但每一個呼叫都要重新看一次：迴圈裡一筆一筆問的改成整批問，要篩選排序的改用事件更新的[讀取模型](/posts/ddd-read-model/)，所有呼叫都要補上[逾時和重試](/posts/service-resilience/)

## When：什麼時候停手

拆服務沒有「做完」這件事，一開始就要約定停止的條件，不然會為了拆而拆：

- **當初的理由已經解決**：倉庫團隊能自己排發布了，那就停下來，不必順便把帳務也拆出去
- **新服務老是跟單體一起改**：連續幾個需求都要兩邊同時部署，代表邊界切錯了，先停，考慮合回去
- **維運跟不上**：值班的人說不出每個服務掛掉時該做什麼，先補監控和文件，不要再加新服務
- **剩下的單體其實很好**：模組清楚、部署十分鐘、一個團隊就能維護，它就是一個好系統，留著

回到開頭「半年全面微服務」的要求，比較實際的提案是：前三個月切出模組邊界，並把部署從兩小時縮短，後三個月只拆一個服務，把整條路走通，**半年後用部署頻率、部署時間、改一個需求要動幾個團隊來回報成果，而不是服務數量**，再決定要不要拆第二個

## 常見陷阱

- **拆了程式沒拆資料庫**：第 1 階段停太久，兩個服務永遠共用一個資料庫，變成分散式單體
- **單體的功能沒有刪掉**：流量切走了，舊程式還在，半年後有人改錯地方，切換後兩週內刪掉
- **一次拆很多個**：第一個服務踩的坑，會在每一個服務上重複踩一次
- **先抽共用套件**：把領域類別做成 NuGet 給兩邊用，之後改一個欄位，兩邊又要一起升級，契約可以共用，領域模型不要

## 自我檢查

**知識**

- 為什麼在單體裡切模組可以雙寫，跨資料庫搬移卻不行？
- 分散式單體有哪些症狀？「不能單獨部署」為什麼是最好的判斷標準？
- 換手時哪些東西不會跟著邏輯複寫過去？

**技能**

- 用兩個 PostgreSQL 容器走一次換手，刻意漏掉序號那一步，看看錯誤訊息，再練習反向同步退回去
- 用 YARP 替一個現有的應用程式放一層代理，把其中一條唯讀路徑指到另一個服務，再退回來，量一下切換花了幾秒

**情境**

- 一個五年的 .NET 單體，八個人維護，部署一次兩小時，主管希望半年內改成微服務，寫出你的提案：前三個月做什麼、第一個拆誰、用什麼數字證明有效、什麼情況下建議不拆

## 重點整理

- **先問為什麼**：說不出部署、擴展、隔離、技術這四類理由之一，就停在模組化單體
- **先有模組才有服務**：邊界要在同一個程式裡先驗證過
- **流量一條一條移**：代理先放上去，先讀後寫，每一條都退得回來
- **資料只有一個寫入點**：用複寫而不是跨資料庫雙寫，換手後馬上建立反向同步，序號要自己補
- **約定停止條件**：衡量部署頻率和改動範圍，不要數服務有幾個

參考：[Strangler Fig Application](https://martinfowler.com/bliki/StranglerFigApplication.html)、[Azure Strangler Fig Pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/strangler-fig)、[YARP](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/servers/yarp/yarp-overview)、[PostgreSQL Logical Replication](https://www.postgresql.org/docs/18/logical-replication.html)、[API Gateway Pattern](https://microservices.io/patterns/apigateway.html)

不管最後是一個單體還是五個服務，扛不扛得住真實流量都要靠數字驗證，下一篇 [壓測與容量規劃](/posts/load-testing-engineering/)來量
