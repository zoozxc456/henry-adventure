---
title: 迭代器模式（Iterator）
description: "呼叫外部 API 要自己處理分頁游標，每個用到的地方都寫一次 while 迴圈，用 5W1H 拆解 Iterator：把「怎麼走訪」藏起來，看懂 IEnumerable、yield return 與 IAsyncEnumerable 怎麼把這個模式變成語言內建"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 16
---

Iterator 是 GoF 裡被程式語言「吃掉」最徹底的模式，在 C# 裡你幾乎不需要自己實作它，`foreach`、LINQ、`yield return` 全都建立在它上面，所以這篇的重點不是教你寫一個迭代器類別，而是看懂它解決了什麼，然後把 `yield return` 用在對的地方

## What：是什麼？

- **定義**：一種行為型模式，提供一種方法依序存取一個集合裡的元素，而不暴露集合的內部結構
- **核心本質**：把「走訪」這件事從集合裡拆出來，成為一個獨立的物件，集合只負責「給你一個迭代器」，迭代器負責「下一個是誰、還有沒有下一個」
- **四個角色**：Iterator（`MoveNext`、`Current` 的介面）、Concrete Iterator（記住目前走到哪裡）、Aggregate（可以產生迭代器的集合介面）、Concrete Aggregate（實際的集合）

在 C# 裡，這四個角色分別就是 `IEnumerator<T>`、各集合內部的列舉器、`IEnumerable<T>`，以及 `List<T>` 這些具體集合

## Why：為什麼？

**為什麼會發生（成因）**

- **資料的結構各不相同**：陣列、鏈結串列、樹、分頁的 API、資料庫游標，每種的走訪方式都不一樣
- **呼叫端直接操作內部結構**：用索引、用 `Next` 指標、用分頁游標，自己寫迴圈

**為什麼是個問題（壞處）**

- **走訪邏輯重複**：每個用到資料的地方，都重寫一次分頁或遞迴的迴圈
- **呼叫端綁定資料結構**：集合從 `List` 換成樹，所有走訪它的程式碼都要改
- **一次全部載入**：為了方便走訪，先把所有資料讀進一個 `List`，資料量一大就爆記憶體

**為什麼要用 Iterator**

- **統一的走訪方式**：不管底下是什麼，呼叫端都是 `foreach`
- **延遲執行**：需要下一筆時才去拿，可以處理無限長或非常大的資料
- **同時多個走訪**：每個迭代器各自記住位置，互不干擾

## When：何時使用？

- **想隱藏集合的內部結構**，只讓外界依序讀取
- **資料是分批取得的**：分頁 API、資料庫游標、檔案逐行讀取
- **需要多種走訪方式**：同一棵樹，有時要前序、有時要廣度優先
- **不該自己實作 `IEnumerator<T>` 類別**：除非你在寫高效能的集合函式庫，否則 `yield return` 就夠了

## Where：從哪裡下手？

- **重複的分頁迴圈**：`while (cursor != null) { var page = await api.GetAsync(cursor); ... }` 出現在好幾個地方
- **回傳 `List<T>` 但呼叫端只是 `foreach`**：可以改成回傳 `IEnumerable<T>` 或 `IAsyncEnumerable<T>`，讓資料串流出去，來源是資料庫的話，先看後面的第四個坑
- **遞迴走訪樹狀結構的程式碼**：[Composite](/posts/composite/) 的節點走訪，很適合包成迭代器

## Who：誰該負責？

**提供資料的一方**把分頁和游標的細節藏起來，**Code Reviewer** 注意 `IEnumerable<T>` 有沒有被多次列舉、資源釋放後才開始列舉

## How：如何實作？

在 C# 裡，實作 Iterator 幾乎只有一步：

1. **寫一個回傳 `IEnumerable<T>` 或 `IAsyncEnumerable<T>` 的方法，用 `yield return` 一筆一筆交出元素**

編譯器會替你產生一個狀態機類別，實作 `IEnumerator<T>`，記住執行到哪一行、區域變數的值是多少，下一次 `MoveNext()` 就從上次停下的地方繼續

## 實戰：走訪外部 API 的分頁資料

外部的會員系統用游標分頁，每次最多回傳 100 筆，同步程式要處理所有會員

### 使用前：每個呼叫端自己處理分頁

```cs
public async Task SyncMembersAsync(CancellationToken ct)
{
    string? cursor = null;
    do
    {
        var page = await _memberApi.ListAsync(cursor, pageSize: 100, ct);
        foreach (var member in page.Items)
        {
            await UpsertAsync(member, ct);
        }
        cursor = page.NextCursor;
    } while (cursor is not null);
}

// 匯出報表、寄送生日券、統計人數……每個地方都有一份一樣的 do-while
```

### 問題點

- **分頁細節到處都是**：游標的欄位名稱、結束條件、每頁大小，散在每個呼叫端
- **容易寫錯**：有人忘記更新 `cursor`，就是一個無窮迴圈
- **想先載入全部再處理**：有人為了方便寫成先讀進 `List`，十萬名會員就是一次十萬筆在記憶體裡

### 使用後：用 IAsyncEnumerable 把分頁藏起來

```cs
public class MemberClient(IMemberApi api)
{
    public async IAsyncEnumerable<Member> GetAllAsync(
        [EnumeratorCancellation] CancellationToken ct = default)
    {
        string? cursor = null;
        do
        {
            var page = await api.ListAsync(cursor, pageSize: 100, ct);
            foreach (var member in page.Items)
                yield return member;
            cursor = page.NextCursor;
        } while (cursor is not null);
    }
}
```

呼叫端完全不知道分頁的存在：

```cs
await foreach (var member in memberClient.GetAllAsync(ct))
{
    await UpsertAsync(member, ct);
}
```

- **分頁邏輯只有一份**
- **一次只有一頁在記憶體裡**：處理完一頁，才去拿下一頁
- **提早結束就不再請求**：只想找第一個符合條件的會員，找到就 `break`，後面的頁面根本不會被請求

`[EnumeratorCancellation]` 讓呼叫端用 `WithCancellation(ct)` 傳進來的取消權杖，也能傳到這個方法裡，這是寫非同步迭代器時很容易漏掉的細節

## .NET 裡的 Iterator

- **`IEnumerable<T>` 與 `IEnumerator<T>`**：整個 .NET 集合體系的基礎，`foreach` 背後就是呼叫 `GetEnumerator()` 再反覆 `MoveNext()`，而 `GetEnumerator()` 本身是一個[工廠方法](/posts/factory-method/)
- **LINQ to Objects**：`Where`、`Select` 大多是用迭代器實作的延遲執行，串起來的時候不會產生中間集合
- **`IAsyncEnumerable<T>`**（C# 8 起）：非同步版本，EF Core 的 `AsAsyncEnumerable()`、ASP.NET Core 直接回傳串流 JSON 都用到它
- **`File.ReadLines`**：和 `File.ReadAllLines` 不同，它逐行讀取，不會一次把整個檔案載入

## 現代 C#：四個常見的坑

- **多次列舉**：`IEnumerable<T>` 每 `foreach` 一次就重新執行一次，如果來源是資料庫查詢或 API，就是重複查詢，需要多次使用時先 `ToList()`
- **延遲執行遇上 `using`**：在 `using` 區塊裡回傳一個尚未列舉的查詢，等呼叫端真正列舉時，連線已經被釋放了
- **例外延後拋出**：用 `yield return` 寫的方法，參數驗證要等到第一次 `MoveNext()` 才會執行，需要立即驗證時，拆成一個一般方法做驗證，再呼叫內部的迭代器方法
- **`IEnumerable<T>` 和 `IQueryable<T>` 的 `Where` 不一樣**：EF Core 的查詢一旦當成 `IEnumerable<T>` 回傳，呼叫端接的 `Where` 就在記憶體裡執行，整張表會先被讀回來，篩選條件要當成方法參數帶進查詢，也別為了讓外面加條件就露出 `IQueryable<T>`，原因見 [Repository 與 EF Core](/posts/ddd-repository-ef-core/)

## 導入與測試

- **一個呼叫端一個呼叫端換**：先寫好 `GetAllAsync`，只替換 `SyncMembersAsync` 的 `do-while`，確認筆數一致，再換匯出報表和寄送生日券
- **用假的 `IMemberApi` 測分頁**：準備三頁資料，驗證拿到全部會員、最後一頁之後就停，再測只取第一筆就 `break` 時，`ListAsync` 只被呼叫一次
- **中途斷線會從頭來**：游標藏在迭代器裡，重跑就是從第一頁開始，`UpsertAsync` 重做沒關係，寄送生日券就會重複寄，需要續傳時，改成一次交出一整頁和下一個游標，由呼叫端處理完再存進度

## 優缺點

- **單一職責**：走訪邏輯和集合本身分開
- **開放封閉**：新增一種走訪方式，不必修改集合
- **延遲執行**：可以處理非常大甚至無限的資料
- **對簡單集合是殺雞用牛刀**：只是一個 `List`，直接用就好，不需要再包一層
- **延遲執行帶來的意外**：多次列舉、資源已釋放、例外延後，都是延遲執行的副作用

## 相關模式

- **[組合（Composite）](/posts/composite/)**：用迭代器走訪 Composite 樹，呼叫端不必寫遞迴
- **[工廠方法（Factory Method）](/posts/factory-method/)**：`GetEnumerator()` 讓每種集合產出自己專屬的迭代器
- **[訪問者（Visitor）](/posts/visitor/)**：Iterator 負責「依序走到每個元素」，Visitor 負責「對每種元素做什麼」，兩者常常一起出現
- **[備忘錄（Memento）](/posts/memento/)**：保存迭代器目前的位置，之後從同一個地方繼續，例如把分頁游標存起來做斷點續傳
