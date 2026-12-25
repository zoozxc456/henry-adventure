---
title: 猜測性通用（Speculative Generality）
description: "以後可能會用到，所以先抽一層抽象，結果未來長得跟你猜的完全不一樣，用 5W1H 拆解 Speculative Generality 與 YAGNI，再用 C# 報表產生器示範 Collapse Hierarchy"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 20
---

## What：是什麼？

- **定義**：為了「以備不時之需」而寫、**當下卻完全用不到**的程式碼，包括多餘的類別、方法、欄位或參數，它們存在的理由，都是對「未來可能需求」的猜測
- **核心問題**：嚴重違反 **YAGNI**（You Ain't Gonna Need It，你不會需要它）原則，是一種過度設計（Over-engineering），為了遙遠又不確定的未來，犧牲了當下的簡潔

## Why：為什麼？

**為什麼會發生（成因）**

通常來自過度的「前瞻性」思考：想預測未來所有可能的需求，建立一個龐大又通用的架構來應對，而不是專注在解決眼前的問題

**為什麼必須重視**

1. **它是一種「善意」的[無用程式碼](/posts/dead-code/)**：出發點是好的，但當下完全沒被使用，所以 Dead Code 的缺點它全都有：增加認知負擔、讓程式碼庫混亂、拖慢大家理解系統的速度
2. **無謂地增加複雜度**：為了「通用」，程式碼往往比實際需要的更抽象、更複雜，你會看到只有一個實作的抽象類別、用不到的父類別、塞滿預留參數的方法，簡單的問題被解得很複雜
3. **浪費開發成本**：花在設計、撰寫、測試這些「未來功能」的時間，在那個未來到來之前都是**完全的浪費**
4. **反而讓未來的修改更困難**：諷刺的是，這種想「擁抱變化」的設計，常讓未來的修改**更難**，真正的需求來了，你會發現它跟當初猜的完全不一樣，得先拆掉或繞過那個錯誤的舊架構，才能開始做真正要的功能

## When：何時處理？

- **警覺時機**：看到一個抽象類別或介面，卻**只有一個**實作
- **行動訊號**：
  - 某個方法的參數從來沒被用過，或永遠傳入同一個值
  - 某個方法或類別唯一的使用者，是它自己的測試
  - 問「這段為什麼寫得這麼複雜？」，得到的答案是「因為以後可能要支援……」

## Where：從哪裡下手？

- 應用程式的基礎框架或核心模組裡，被設計得「過於通用」的部分
- 帶著一大堆用不到的設定或參數的方法

## Who：誰該負責？

**每一位開發者**，加上抽象之前先說出「現在」是誰需要它，說不出來就先不要加

## How：如何解決？

核心思想是**移除所有不必要的抽象和複雜度，讓程式碼回歸簡潔**

| 目標 | 重構手法 |
| --- | --- |
| 只有一個子類別的抽象類別 | **摺疊繼承體系**（Collapse Hierarchy），把父類別和子類別合併 |
| 只是在轉發請求的多餘類別 | **內聯類別**（Inline Class），拿掉這個[中間人](/posts/middle-man/) |
| 沒被呼叫的方法 | 直接刪除，如果只是當中間層就用**內聯方法**（Inline Method） |
| 沒用到的參數 | **移除參數**（Remove Parameter） |
| 沒用到的欄位 | 直接刪除 |

**何時可以忽略**

- **在開發框架或函式庫**：本來就該提供一些你自己用不到、但使用者會需要的擴充點
- **測試用的輔助程式**：用來協助測試正式功能的程式碼可以留，但如果正式程式碼沒人用，只有它自己的測試在呼叫，就連同測試一起刪
- **事後很難改的決定**：對外 API 的格式、事件的內容、金額要不要帶幣別，等有了外部使用者或大量資料才改會很痛苦，值得先想清楚，但要先想的是資料的形狀，不是先寫好擴充點

> 在 ASP.NET Core 專案裡，`IOrderService` 只有一個 `OrderService` 實作是很常見的寫法，很多團隊是為了 DI 和在測試裡替換成 Test Double 刻意這樣做，這種介面有明確的「當下」用途，不算猜測性通用，要警覺的是那些既沒有第二個實作、測試也不需要替換，只是因為「以後也許會換」而存在的抽象

## 實戰：只會產生 PDF 的「通用」報表產生器

報表系統當下**只需要 PDF**，但開發者預期以後可能要支援 CSV、Excel，於是一開始就建立了抽象父類別 `ReportGenerator`，再替 PDF 建一個子類別

### 重構前

```cs
public abstract class ReportGenerator
{
    public string Title { get; }

    protected ReportGenerator(string title) => Title = title;

    public abstract void Generate();

    public void SaveToFile(string path) => Console.WriteLine($"將報表儲存到: {path}");
}

// 系統裡唯一的實作
public class PdfReportGenerator : ReportGenerator
{
    public PdfReportGenerator(string title) : base(title) { }

    public override void Generate()
    {
        Console.WriteLine($"正在產生 PDF 報表: {Title}");
        // ... 產生 PDF 的複雜邏輯 ...
    }
}

public class ReportingService
{
    public void CreateMonthlyReport()
    {
        // 型別宣告成抽象的父類別，實際上卻只能建出唯一的一種
        ReportGenerator report = new PdfReportGenerator("月度銷售報告");

        report.Generate();
        report.SaveToFile(@"C:\reports\monthly.pdf");
    }
}
```

### 問題點

- **違反 YAGNI**：為了不確定的未來，在**當下**付出代價
- **不必要的複雜度**：產生一份 PDF 這麼簡單的需求，卻多了抽象類別和繼承關係，新人也得多學一層
- **浪費開發時間**：設計、撰寫、維護這層抽象都是成本
- **阻礙未來變更**：真正的 CSV 需求來的時候，很可能發現當初猜的抽象根本不合用，反而要花時間拆

### 重構後

用 **Collapse Hierarchy** 把多餘的抽象層摺掉

**步驟 1：把子類別的實作合併進父類別，拿掉 `abstract`**

**步驟 2：刪掉多餘的子類別，並把留下的類別改成反映具體職責的名字**

```cs
public class PdfReportGenerator
{
    public string Title { get; }

    public PdfReportGenerator(string title) => Title = title;

    public void Generate()
    {
        Console.WriteLine($"正在產生 PDF 報表: {Title}");
        // ... 產生 PDF 的複雜邏輯 ...
    }

    public void SaveToFile(string path) => Console.WriteLine($"將報表儲存到: {path}");
}
```

**步驟 3：更新呼叫端**

```cs
public class ReportingService
{
    public void CreateMonthlyReport()
    {
        var report = new PdfReportGenerator("月度銷售報告");

        report.Generate();
        report.SaveToFile(@"C:\reports\monthly.pdf");
    }
}
```

### 重構後的好處

- **程式碼更簡單**：沒有不必要的繼承和抽象，結構扁平好懂
- **降低維護成本**：少一個要維護的類別
- **專注當下**：程式碼忠實反映**現在**的需求，不多也不少
- **未來反而更好改**：等 CSV **真的**要做的時候，再從這個簡單的基礎出發，依照真實需求提煉介面或父類別，會比在一開始就猜錯的架構上修改容易得多

## 在 .NET 專案裡

- **為了「以後可能換資料庫」而包的泛型 Repository**：EF Core 的 `DbSet` 本身就是一層抽象，再包一層 `IRepository<T>` 往往只多了轉手，真的要換資料存取方式時也擋不住影響，原因見 [Repository 與 EF Core](/posts/ddd-repository-ef-core/)
- **介面晚一點再抽很便宜**：呼叫端都在同一個方案裡時，用 IDE 的 Extract Interface 幾秒鐘就能從 `PdfReportGenerator` 抽出介面，真正要小心的是已經發布成 NuGet 套件的公開型別
- **永遠只有一個值的設定**：從來沒有人改過的 `appsettings.json` 選項也是預留的彈性，先寫成常數，真的有第二個環境需要不同的值再搬出去
