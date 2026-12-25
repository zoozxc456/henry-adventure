---
title: 懶惰的類別（Lazy Class）
description: "一個類別做的事少到不值得維護它，就該把它併回去，用 5W1H 拆解 Lazy Class，再用 C# 聯絡人範例示範 Inline Class，順便說清楚它和 Value Object 的界線"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 17
---

## What：是什麼？

- **定義**：一個類別做的事太少，存在的價值撐不起維護它的成本，可能只有一兩個簡單的方法，或是幾乎沒有行為的資料容器
- **核心問題**：系統裡每個類別都該有明確、必要的職責，懶惰的類別就像無所事事的員工，佔了一個位子（增加系統複雜度），卻沒什麼貢獻

## Why：為什麼？

**為什麼會發生（成因）**

- **重構後的殘留物**：類別一開始功能很完整，經過幾次重構，大部分職責被搬到別的類別之後，就沒事可做了（例如處理[霰彈式修改](/posts/shotgun-surgery/)時搬空的那些類別）
- **為未來而設計**：為了「以後可能會用到」先建好這個類別，那個以後卻一直沒來，違反 YAGNI（You Ain't Gonna Need It），這也是[猜測性通用](/posts/speculative-generality/)的典型產物

**為什麼必須重視**

1. **無謂地增加結構複雜度**：每個類別都會增加理解系統的心智負擔，幾乎沒用的類別一樣要被理解、被記住，系統看起來比實際更複雜，也更難導覽
2. **增加維護成本**：再小也是一個要維護的檔案，會出現在搜尋結果裡、參與編譯、在之後的重構裡被納入考量，就像程式碼裡的雜物，雖然無害，卻佔空間又得時不時清理
3. **機會成本**：花在理解和維護它的每一分鐘，本來都可以花在真正創造價值的程式碼上

## When：何時處理？

- **警覺時機**：看著一個類別，很難用一句話說清楚它的核心職責
- **行動訊號**：
  - 類別只有一兩個公開方法，裡面又幾乎沒有邏輯（Handler、Strategy 這類只有一個方法、但職責完整的類別不算）
  - 類別的全部功能可以輕鬆被另一個類別吸收，而且不會讓後者變得太複雜

## Where：從哪裡下手？

- 經歷過大量重構的模組
- 為「未來」功能預留、卻從沒實作的部分
- 繼承體系裡的某些子類別，它們的邏輯可能早就被完全上提到父類別了

## Who：誰該負責？

**每一位開發者**，重構搬走職責之後，順手看看原本的類別還剩下什麼

## How：如何解決？

核心思想是**消除這個不必要的抽象層，把它的功能併回真正需要它的地方**

1. **主要手段：內聯類別（Inline Class）**
   把懶惰類別裡為數不多的方法和欄位，直接搬到最常使用它的類別，然後安全地刪掉它
2. **懶惰的是子類別：摺疊繼承體系（Collapse Hierarchy）**
   子類別和父類別幾乎沒有差別，或子類別沒增加什麼新功能，就把兩者合併成一個類別

**何時可以忽略**

類別雖小，但已經在表達**當下**的領域概念或提供型別安全（例如強型別的 `OrderId`），就值得保留，只是替未來佔位子的空類別不算

## 實戰：只包著一個字串的電話號碼

聯絡人管理系統要存聯絡人的姓名和電話，初期的設計認為「電話號碼」是一個獨立概念，替它建立了 `PhoneNumber` 類別，但過了很久，它都沒有長出格式化、驗證這些功能，只是一個單純的字串容器

### 重構前

```cs
// 除了包著一個 string，什麼都沒做
public class PhoneNumber
{
    public string Number { get; set; }
}

public class Person
{
    public string Name { get; set; }
    public PhoneNumber Phone { get; set; }
}
```

使用時多了一層：

```cs
var person = new Person
{
    Name = "陳先生",
    Phone = new PhoneNumber { Number = "0912-345678" }, // 為了一個字串多建一個物件
};

Console.WriteLine($"聯絡人: {person.Name}, 電話: {person.Phone.Number}");
```

### 問題點

- **不必要的複雜度**：為了一個簡單字串，多了一個要理解和維護的類別
- **沒有提供額外價值**：沒有驗證、沒有格式化，只是 `string` 的包裝
- **存取更冗長**：得寫 `person.Phone.Number`，而不是直接的 `person.PhoneNumber`

### 重構後

用 **Inline Class** 把它併進 `Person`，再刪掉

**步驟 1：把欄位搬到使用它的類別**

```cs
public class Person
{
    public string Name { get; set; }
    public string PhoneNumber { get; set; }
}
```

**步驟 2：更新所有使用端**

```cs
var person = new Person
{
    Name = "陳先生",
    PhoneNumber = "0912-345678",
};

Console.WriteLine($"聯絡人: {person.Name}, 電話: {person.PhoneNumber}");
```

**步驟 3：確認沒有任何地方再引用 `PhoneNumber`，刪掉它**

在 Visual Studio 或 Rider 用「Find All References」確認引用數是零，再刪除檔案

### 重構後的好處

- **結構更簡單**：少一個不必要的類別，系統更扁平
- **降低維護成本**：少一個要維護的檔案
- **存取更直接**：`person.PhoneNumber` 比 `person.Phone.Number` 好讀
- **消除雜訊**：清掉雜物，讓其他人更容易看懂系統真正的核心元件

### 等等，這不是跟原始型別執念相反嗎？

在[原始型別執念](/posts/primitive-obsession/)那篇，我們反而**建立**了 `PhoneNumber`，兩篇並不衝突，差別在於它有沒有承載規則：

- 那邊的 `PhoneNumber` 在建構子裡**驗證**格式，保證拿到的值一定有效，它有行為、有存在的理由，是 Value Object
- 這邊的 `PhoneNumber` 只是一個可以隨便改的 `Number` 屬性，什麼規則都沒有，才是懶惰的類別

所以判斷的問題不是「類別小不小」，而是「它有沒有替這個概念守住什麼」，等哪天電話真的需要驗證或格式化，再把它請回來也不遲

## 在 .NET 專案裡

- **內容很少，但型別本身就有用**：`OrderNotFoundException` 可能只有一個建構子，但 `catch` 靠它分辨錯誤，掃描組件用的標記型別也一樣，這些都不是懶惰的類別
- **併回去會改變 JSON 的形狀**：`Person` 如果直接當成 API 回應，電話會從 `{ "phone": { "number": "..." } }` 變成 `{ "phoneNumber": "..." }`，有外部使用者時要先安排過渡
- **資料表欄位也可能跟著改名**：EF Core 裡原本對應到 `Phone_Number` 的欄位會變成 `PhoneNumber`，產生 Migration 後要打開來看是改名，還是刪掉舊欄位再新增，後者會遺失資料
