---
title: 註解（Comments）
description: "註解常常是除臭劑，用來蓋住寫得不夠清楚的程式碼，用 5W1H 拆解 Comments 這個壞味道，分清楚好註解與壞註解，再用 C# 產生網址 slug 示範讓程式碼自己說話"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 15
---

進入第四組「可有可無者」（The Dispensables）：這一組壞味道都是可以被安全移除或簡化的多餘程式碼，第一個要談的，竟然是註解

## What：是什麼？

- **定義**：用註解來解釋一段複雜或意圖不明的程式碼，並不是所有註解都不好，而是當註解被拿來「補救」不夠清楚的程式碼時，它本身就成了壞味道
- **核心問題**：最好的註解是**不需要註解**，程式碼本身就該像一篇清楚的文章，能自我解釋，註解常常像「除臭劑」，用來蓋住程式碼本身散發的壞味道

## Why：為什麼？

**為什麼會發生（成因）**

通常出於善意：發現自己寫的程式碼不夠直觀，於是加上註解想幫下一個讀的人，但選擇了「解釋」，而不是「改善」

**為什麼必須重視**

1. **註解會說謊**（Comments Lie）：最嚴重的問題，程式碼會跟著需求一直改，註解卻常常被遺忘，過時又錯誤的註解比沒有註解更糟，會徹底誤導之後的維護者
2. **掩蓋了壞程式碼**：註解變成爛程式碼的拐杖，讓人心安理得地留下複雜晦澀的寫法，而不去重構
3. **增加維護負擔**：除了程式碼還要維護註解，每次改程式都得記得檢查相關的註解
4. **造成視覺混亂**：過多註解淹沒真正的邏輯，降低程式碼的訊噪比，讓人更難抓到重點

## When：何時處理？

- **警覺時機**：發現自己正準備寫一段註解，解釋「這段程式碼在做什麼」
- **行動訊號**：
  - 一個程式碼區塊前面，有一段註解在總結它的功能
  - 一行複雜的運算式或正規表達式旁邊，跟著一行解釋性的註解

## Where：從哪裡下手？

- [過長方法](/posts/long-method/)內部，一段段用註解分隔的區塊
- 複雜的條件判斷旁邊
- 命名不夠清楚的方法上方

## Who：誰該負責？

**每一位開發者**，寫註解之前先試著改名或拆方法，審查的人看到註解在解釋「做什麼」時，就建議改程式碼

## How：如何解決？

核心思想是**讓程式碼自己說話**

| 註解在解釋什麼 | 重構手法 | 做法 |
| --- | --- | --- |
| 一個複雜的運算式 | 提煉變數（Extract Variable） | 拆成幾個命名良好的中間變數，讀起來像在看公式推導 |
| 一個程式碼區塊 | 提煉方法（Extract Method） | 把區塊變成獨立的方法，用註解的內容替它命名 |
| 一個方法在做什麼 | 重新命名方法（Rename Method） | 給方法一個不言自明的名字 |
| 必要的前置條件 | 引入斷言（Introduce Assertion） | 用程式化的檢查取代「提醒」性質的註解，讓規則變成自動檢查的契約 |

**何時可以忽略：好的註解長什麼樣子**

以下這些註解是必要且有價值的：

- **解釋「為什麼」**：程式碼必須用**不直觀**的方式實作時（例如繞過某個函式庫的 Bug，或為了極致的效能），註解要說明「為什麼這樣做」，而不是「做了什麼」
- **解釋複雜的演算法**：實作公開又複雜的演算法（數學、密碼學），已經無法再簡化時，註解可以說明背後的理論或規格
- **API 文件**：C# 的 XML 文件註解（`///`）是寫給 API 使用者的契約，不可或缺
- **有人負責的 TODO**：附上工單編號就值得留，沒有編號、也沒人記得的 TODO，不是開一張單，就是刪掉

一個「為什麼」的註解大概長這樣：

```cs
// 金流商的 callback 偶爾會比交易完成更早送達，所以先等 3 秒再查一次狀態
// 對方修好之前不要拿掉，細節見內部工單
await Task.Delay(TimeSpan.FromSeconds(3), cancellationToken);
```

## 實戰：替文章標題產生網址 slug

部落格系統要替每篇文章的標題產生適合放在網址裡的 slug，步驟包括：轉小寫、移除特殊字元、空白換成橫線、截斷長度

> 這個範例只適用英文標題，中文字會被全部移除，純中文標題會得到空字串，要支援中文就得保留 Unicode 字母（`\p{L}`、`\p{N}`），並決定結果是空字串時怎麼辦

### 重構前

程式碼能動，但不好讀，於是用大量註解解釋每一步：

```cs
public class BlogPost
{
    public string Title { get; set; }

    public string GenerateSlug()
    {
        // 如果標題是空的，就回傳空字串
        if (string.IsNullOrWhiteSpace(Title))
            return "";

        // 步驟一：先把標題轉成全部小寫
        var slug = Title.ToLowerInvariant();

        // 步驟二：把所有非英文字母或數字的字元，都用空白取代
        slug = Regex.Replace(slug, @"[^a-z0-9\s-]", " ");

        // 步驟三：把連續的空白或橫線換成單一的橫線，並去掉頭尾的橫線
        slug = Regex.Replace(slug, @"[\s-]+", "-").Trim('-');

        // 步驟四：如果長度超過 50，就截斷到 50 個字元，並去掉結尾的橫線
        if (slug.Length > 50)
        {
            slug = slug.Substring(0, 50).TrimEnd('-');
        }

        return slug;
    }
}
```

### 問題點

- **註解只是在複述程式碼**：「步驟一」、「步驟二」只是用中文重講一次程式在做什麼，增加雜訊卻沒有新資訊
- **註解會說謊**：步驟二的註解說非英文字母或數字的字元都會被取代，正規表達式其實保留了空白和橫線，註解已經在誤導人了
- **意圖不明**：方法能動，但「產生一個對網址友善的 slug」這個核心意圖，沒有在結構或命名上表達出來
- **難以複用**：商品名稱也要 slug 的話，只能整段複製貼上

### 重構後

目標是拿掉所有解釋「做什麼」的註解，主要用 **Extract Method** 搭配 C# 的擴充方法，再用 **Extract Variable** 讓每一步都有名字

**步驟 1：提煉一個會自我說明的擴充方法**

```cs
public static class StringExtensions
{
    private const int MaxSlugLength = 50;

    public static string ToUrlSlug(this string value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return "";

        var lowerCase = value.ToLowerInvariant();
        var withoutSpecialChars = Regex.Replace(lowerCase, @"[^a-z0-9\s-]", " ");
        var dashed = Regex.Replace(withoutSpecialChars, @"[\s-]+", "-").Trim('-');

        return dashed.Length > MaxSlugLength ? dashed[..MaxSlugLength].TrimEnd('-') : dashed;
    }
}
```

**步驟 2：使用新方法**

```cs
public class BlogPost
{
    public string Title { get; set; }

    public string GenerateSlug() => Title.ToUrlSlug();
}
```

### 重構後的好處

- **程式碼即文件**：`Title.ToUrlSlug()` 本身就是最精準的說明，看到的人立刻知道它在做什麼
- **少了註解說謊的風險**：不必再維護一份會過時的說明，不過名字也會過時，改邏輯時要一起檢查命名
- **可讀性與內聚性提升**：產生 slug 的細節都封裝在同一個地方，`BlogPost` 只專注自己的職責
- **可以複用**：任何字串都能 `.ToUrlSlug()`，商品名稱也不必再複製貼上

## 在 .NET 專案裡

- **讓編譯器檢查 XML 註解**：打開 `GenerateDocumentationFile` 之後，參數改了名字、註解卻沒跟著改，就會出現警告 CS1572，至少擋得住一部分會說謊的註解
- **前置條件用真的檢查**：方法開頭寫 `ArgumentNullException.ThrowIfNull(order)`，不要用 `Debug.Assert` 擋使用者輸入，它在 Release 建置會被移除
- **正規表達式不必逐字解釋**：改用 `[GeneratedRegex]`，產生器會替方法附上這個模式的逐項說明，滑鼠移上去就看得到，自己的註解只要寫「為什麼要這樣比對」
