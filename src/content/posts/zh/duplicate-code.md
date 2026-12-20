---
title: 重複的程式碼（Duplicate Code）
description: "複製貼上最快，修 Bug 時才發現要改五個地方，用 5W1H 拆解 Duplicate Code，整理重複出現在不同位置時各自的重構手法，再用 C# 報表頁首頁尾示範 Extract Method"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 16
---

## What：是什麼？

- **定義**：系統裡不同的地方，有兩處或更多**完全相同或極為相似**的程式碼片段，這是最常見、也最廣為人知的壞味道之一
- **核心問題**：直接違反軟體開發最基本的原則之一：**不要重複你自己**（Don't Repeat Yourself，DRY）

## Why：為什麼？

**為什麼會發生（成因）**

- **團隊協作的副作用**：大型專案裡，不同的人在不知情的情況下各自實作了相似的功能（名字還不一樣的話，就是[異曲同工的類別](/posts/alternative-classes-with-different-interfaces/)）
- **複製貼上寫程式**：最主要的成因，需要一個「差不多」的功能時，最省事的就是複製一段再稍微改改
- **時間壓力或便宜行事**：為了趕上線，明知道是重複也照做

**為什麼必須重視**

1. **「改一處、漏多處」的維護惡夢**：最致命的傷害，重複的程式碼裡有 Bug，你得找出**所有**副本一一修好，幾乎可以保證總有一兩處被漏掉，系統行為就不一致了
2. **程式碼體積與複雜度膨脹**：更多的程式碼代表更難導覽、更高的維護成本
3. **錯誤跟著被複製擴散**：原始那段本身有缺陷的話，每貼一次，缺陷就像病毒一樣散播到系統的新角落
4. **擋住了抽象化的機會**：重複是很明確的訊號，代表系統**少了一個該有的抽象**，例如一個共用方法、一個父類別或一個輔助類別

## When：何時處理？

- **警覺時機**：讀程式碼時有一種「似曾相識」的感覺
- **行動訊號**：
  - 發現自己正準備按下 Ctrl+C、Ctrl+V，這是很強烈的警告，該停下來想想有沒有更好的方法
  - 修一個 Bug 時，發現得在好幾個檔案做完全相同的修改

## Where：從哪裡下手？

重複可能出現在任何地方，位置不同，解法也不同：

| 重複出現在 | 重構手法 |
| --- | --- |
| 同一個類別的多個方法 | **提煉方法**（Extract Method），抽成 `private` 方法再到處呼叫 |
| 同一個父類別的兄弟子類別 | 先在兩邊各自 Extract Method，再用**方法上提**（Pull Up Method）拉到父類別 |
| 完全無關的類別，但可以有共通抽象 | **提煉父類別**（Extract Superclass） |
| 完全無關的類別，沒有共通抽象 | **提煉類別**（Extract Class），建立輔助類別或服務，讓兩邊都去用它 |
| `if` 和 `else` 的分支裡 | **合併重複的條件片段**（Consolidate Duplicate Conditional Fragments），把相同的部分移到判斷式外面 |

## Who：誰該負責？

**每一位有紀律的開發者**，要抵抗走捷徑的誘惑，願意花時間做適當的抽象，在 Code Review 裡檢查重複程式碼，也是每個審查者的基本職責

## How：如何解決？

核心思想是**替重複的邏輯找一個唯一、集中的家，讓所有地方都去呼叫它**，具體手法依重複的位置選擇，見上面的表格

**何時可以忽略**

極少數情況下，兩段程式碼只是**碰巧**長得一樣，代表的業務邏輯和未來演化方向卻完全不同，硬把它們合併反而會造成混亂，例如「會員折扣」和「員工折扣」今天剛好都是打九折，明天很可能各走各的路，這種判斷要很謹慎，但確實存在

## 實戰：報表的頁首與頁尾

報表產生器要輸出 PDF 和 CSV 兩種格式，不管哪一種，頁首和頁尾都完全一樣，只有中間的內容不同

### 重構前

```cs
public class ReportGenerator
{
    private readonly List<string> _data = new() { "Data1", "Data2", "Data3" };

    public void GeneratePdfReport()
    {
        // --- 重複區塊（頁首）---
        Console.WriteLine("====================================");
        Console.WriteLine("報表標題：月度銷售報告");
        Console.WriteLine($"產生時間：{DateTime.Now}");
        Console.WriteLine("====================================");

        // PDF 獨有的內容
        foreach (var item in _data)
        {
            Console.WriteLine($"- PDF Item: {item}");
        }

        // --- 重複區塊（頁尾）---
        Console.WriteLine("------------------------------------");
        Console.WriteLine("報表結束");
        Console.WriteLine($"© {DateTime.Now.Year} My Company Inc.");
    }

    public void GenerateCsvReport()
    {
        // --- 重複區塊（頁首）---
        Console.WriteLine("====================================");
        Console.WriteLine("報表標題：月度銷售報告");
        Console.WriteLine($"產生時間：{DateTime.Now}");
        Console.WriteLine("====================================");

        // CSV 獨有的內容
        Console.WriteLine(string.Join(",", _data));

        // --- 重複區塊（頁尾）---
        Console.WriteLine("------------------------------------");
        Console.WriteLine("報表結束");
        Console.WriteLine($"© {DateTime.Now.Year} My Company Inc.");
    }
}
```

### 問題點

- **違反 DRY**：頁首和頁尾的程式碼被原封不動地複製貼上
- **維護惡夢**：頁首要多一個「報表版本」欄位，就得記得在**兩個方法**都改
- **容易產生 Bug**：改的時候漏了一邊，兩種報表的頁首就不一致了
- **程式碼臃腫**：不必要的重複讓類別變長、變難讀

### 重構後

用 **Extract Method**，把重複的片段抽成共用的 `private` 方法

```cs
public class ReportGenerator
{
    private readonly List<string> _data = new() { "Data1", "Data2", "Data3" };

    public void GeneratePdfReport()
    {
        WriteHeader();
        foreach (var item in _data)
        {
            Console.WriteLine($"- PDF Item: {item}");
        }
        WriteFooter();
    }

    public void GenerateCsvReport()
    {
        WriteHeader();
        Console.WriteLine(string.Join(",", _data));
        WriteFooter();
    }

    private static void WriteHeader()
    {
        Console.WriteLine("====================================");
        Console.WriteLine("報表標題：月度銷售報告");
        Console.WriteLine($"產生時間：{DateTime.Now}");
        Console.WriteLine("====================================");
    }

    private static void WriteFooter()
    {
        Console.WriteLine("------------------------------------");
        Console.WriteLine("報表結束");
        Console.WriteLine($"© {DateTime.Now.Year} My Company Inc.");
    }
}
```

> 如果之後格式越來越多，「頁首、內容、頁尾」這個固定骨架本身也在重複，可以再進一步用 Template Method：父類別定義流程，子類別只覆寫 `WriteBody()`

### 重構後的好處

- **符合 DRY**：重複的邏輯只剩一份
- **維護集中又簡單**：要改頁首，**只要改 `WriteHeader` 一個方法**，所有報表自動跟上
- **降低出錯風險**：不再擔心漏改造成格式不一致
- **可讀性提升**：兩個報表方法變短、變聚焦，一眼就看出各自獨特的部分
