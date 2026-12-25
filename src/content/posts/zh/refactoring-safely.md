---
title: 動手重構之前：先鎖住行為，再小步修改
description: "舊程式沒有測試，怎麼重構才不會改壞？重構和改功能可以放在同一個 PR 嗎？沿用 Long Method 的訂單範例，走一次特徵測試、小步提交、拆 PR 的完整流程"
pubDate: 2026-12-25
tags: [code-smells, refactoring, testing, csharp]
series: code-smells
seriesOrder: 25
---

前面 23 篇教的是「看到什麼味道、用什麼手法」，但很多人真的動手時會卡在另一件事：那段程式沒有測試，改完看起來更乾淨，上線後才發現金額算錯了

重構的定義是**不改變外部行為，只改善內部結構**，所以重點不在手法多熟，而是你怎麼知道行為沒變，這篇沿用[過長方法](/posts/long-method/)的 `OrderProcessor`，把整個流程走一遍

## 先決定值不值得改

- **接下來就要改這一塊**：先整理再加功能，花的時間馬上回本
- **常常改、又常常出錯**：每次修改都在付利息，值得排時間處理
- **很久沒人動，也沒有要動**：再難看都先放著，改了只有風險，沒有好處

同時看到很多味道、不知道先修哪個時，[系列目錄](/posts/code-smells-5w1h/)有排序的方法

## 步驟 1：用特徵測試記住現況

沒有測試的舊程式，第一步不是寫「應該要怎樣」的測試，而是寫「**現在是怎樣**」的測試，這叫特徵測試（Characterization Test），做法是先隨便填一個預期值，跑一次，再把實際結果抄回來：

```cs
public class OrderProcessorTests
{
    [SetUp]
    public void UseFixedCulture() => CultureInfo.CurrentCulture = new CultureInfo("zh-TW");

    [TestCase("C001", 2000, 2000)]        // 剛好 2000，沒有折扣
    [TestCase("C001", 2001, 1800.9)]      // 超過才打 9 折
    [TestCase("VIP01", 2000, 1900)]       // 只有 VIP 折扣
    [TestCase("VIP01", 2050, 1752.75)]    // 兩個折扣都有
    [TestCase("vip01", 2000, 2000)]       // 小寫不算 VIP，先照現況記下來
    public void 目前的金額(string customerId, decimal price, decimal expected)
    {
        var order = NewOrder(customerId, price);

        Run(order);

        Assert.That(order.TotalAmount, Is.EqualTo(expected));
    }

    [Test]
    public void 沒有品項時不計價也不存檔()
    {
        var order = new Order { OrderId = 1, CustomerId = "C001" };

        Assert.That(Run(order).Trim(), Is.EqualTo("錯誤：訂單必須包含至少一個品項。"));
    }

    private static Order NewOrder(string customerId, decimal price) => new()
    {
        OrderId = 1,
        CustomerId = customerId,
        Items = [new OrderItem { ProductId = "P1", Quantity = 1, Price = price }]
    };

    // 這個範例的存檔和寄信只有 Console 輸出，把輸出攔下來，就能確認做了哪些事
    private static string Run(Order order)
    {
        var original = Console.Out;
        using var writer = new StringWriter();
        Console.SetOut(writer);
        try { new OrderProcessor().ProcessOrder(order); }
        finally { Console.SetOut(original); }
        return writer.ToString();
    }
}
```

- **案例挑在分支的邊界**：2000 和 2001、VIP 和非 VIP，還有兩個條件同時成立的組合
- **看起來像 bug 的也照記**：`vip01` 沒有折扣也許是漏寫，但有人可能已經依賴它，記下來另外開單確認，不要順手改
- **固定會變的東西**：金額格式跟著語系走，所以測試裡指定 `zh-TW`，時間、亂數、自動產生的 ID 也要能固定

### 確認測試真的抓得到錯

測試全綠只代表它跑過，不代表它有用，動手之前先故意改壞一次，例如把 VIP 折扣搬到滿額折扣前面，這是抽方法時很容易犯的錯：

```text
目前的金額("VIP01",2050,1752.75)
  Expected: 1752.75m
  But was:  1947.50m
```

2050 元先打 95 折變成 1947.5 元，就不到 2000 元的門檻了，五筆金額案例裡**只有這一筆**會失敗，如果當初只測了 2000 和 3000 這種整數，這個錯會直接上線，確認抓得到之後，把程式改回來再開始

## 步驟 2：每次只做一種手法

一次抽完五個方法，測試紅了就不知道是哪一步弄壞的，拆小一點：

1. 抽出 `ValidateOrder`，跑測試，提交
2. 抽出 `CalculateTotalAmount`，跑測試，提交
3. 抽出 `ApplyDiscounts`，跑測試，提交
4. 抽出 `SaveOrderToDatabase` 和 `SendNotifications`，跑測試，提交

- **用 IDE 的重構功能**：抽方法、改名、搬移交給工具，比手動剪貼少漏改，透過反射、字串或 JSON 用到的名稱，工具不一定找得到，要自己搜尋一次
- **紅了就退回上一個提交**：每一步都很小，退回去重做通常比在一團修改裡找原因快
- **隨時可以停**：每個提交都能編譯、測試都過，做到一半要去救火，剩下的下次再做，不會卡著一個改到一半的分支

## 步驟 3：重構和改行為分開提交

整理完之後，才輪到真正的需求，例如 VIP 折扣從 95 折改成 92 折，這時程式只要改 `ApplyDiscounts` 的一個數字，測試也只改兩筆預期值，審查的人一眼就看得出行為變了什麼：

```text
refactor(orders): extract order validation
refactor(orders): extract total calculation
refactor(orders): extract discount rules
refactor(orders): extract persistence and notification
feat(orders): raise VIP discount to 8%
```

判斷的方法很簡單：**提交標成重構，測試的預期值就不該變**，需要改預期值，代表行為變了，請拆成另一個提交，`vip01` 要不要算 VIP 也一樣，確認之後用自己的提交處理

## 步驟 4：讓 PR 好審

- **重構自己一個 PR**：先合併重構，再開功能的 PR，很小的整理可以放在同一個 PR，但提交還是要分開，並請審查的人逐個提交看
- **先說不會變的是什麼**：PR 描述寫清楚「行為不變，由哪些測試保證」，再列出手法，審查的人就知道重點是檢查有沒有漏
- **搬移和修改不要混在一起**：檔案改名或搬資料夾單獨一個提交，Git 靠內容相似度判斷改名，同時大改內容會被看成刪掉一個、新增一個，歷史也跟著斷掉

抽方法的差異常常是一大片紅綠，讓 Git 把「只是搬過去」的行變淡，剩下有顏色的才需要細看：

```bash
git diff main --color-moved=dimmed-zebra --color-moved-ws=ignore-all-space
```

`--color-moved-ws` 讓縮排不同的搬移也認得出來，抽方法時幾乎都需要它

## 程式碰到資料庫、時間、外部服務時

範例只有 Console 輸出，真實的舊程式往往一執行就會寫資料庫、寄信，連測試都跑不起來，這時要先做最小的改動，讓它可以被替換：

- **把外部呼叫移到可以替換的地方**：把寄信那幾行抽成 `protected virtual` 方法，測試用子類別覆寫，或抽一個介面從建構子傳進來，這一步沒有測試保護，只用 IDE 工具做，不要順便整理別的
- **時間用 `TimeProvider`**：把 `DateTime.Now` 換成注入的 `TimeProvider`，測試就能給固定的時間
- **資料庫用真的**：查詢和交易的行為很難用替身模擬，開一個測試用的資料庫，從外層呼叫、檢查寫進去的資料
- **從外層測也可以**：類別糾纏到拆不開時，先對整個 API 端點寫幾個測試，進去什麼、出來什麼，等裡面整理好再補細的

## 改動太大，一個 PR 放不下時

要換掉一個被幾十處使用的類別，不要開一條長期分支慢慢改，主線每天在動，最後的合併會比重構本身還難：

1. 新的寫法和舊的並存，舊的標上 `[Obsolete]`
2. 呼叫端分批搬，每一批都是可以上線的小 PR
3. 沒有人用舊的之後，再把它當成[無用的程式碼](/posts/dead-code/)刪掉

中途停下來，系統也能正常運作，只是新舊同時存在，所以要在工單上寫清楚還剩哪些、誰負責收尾，不然它會永遠停在一半

## 常見的錯誤

- **邊重構邊修 bug**：上線後金額不對，分不出是重構改壞的，還是那個 bug 修錯了
- **為了測試把所有東西改成 `public`**：測試跟著內部細節走，下次重構就會壞一片，從原本就公開的方法測起
- **特徵測試寫完就永遠留著**：它記的是「當時的樣子」，包含不合理的地方，整理完之後，換成描述業務規則的測試，名稱也改成讀得懂的規則
- **等一個「重構週」**：很難排進去，也不好驗收，跟著需求一次整理一小塊比較做得到

## 自我檢查

- 改動前後，是哪些測試在保證行為一樣
- 故意改壞一行，這些測試會不會失敗
- 每個提交是不是都能編譯、測試都過
- 審查的人能不能分出哪裡是搬移、哪裡改了行為
