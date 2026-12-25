---
title: 依戀情結（Feature Envy）
description: "一個方法老是在用別人的資料，自己的反而很少碰，它多半是住錯了地方，用 5W1H 拆解 Feature Envy，再用 C# 電話號碼格式化示範 Move Method"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 21
---

最後一組是「過度的耦合者」（The Couplers）：類別之間耦合過度、或訊息傳遞混亂所產生的壞味道，第一個登場的是最常見的 Feature Envy

## What：是什麼？

- **定義**：類別裡的某個方法，存取**另一個物件**資料的次數，比存取**自己**的資料還頻繁，看起來就像在「迷戀」或「嫉妒」另一個類別的內部資料，因此得名
- **核心問題**：這個方法的**職責放錯了位置**，它本來應該屬於它所依戀的資料所在的那個類別，這才是物件導向「資料與行為在一起」的本意

## Why：為什麼？

**為什麼會發生（成因）**

常常發生在重構之後：例如為了處理[資料泥團](/posts/data-clumps/)或[原始型別執念](/posts/primitive-obsession/)，把一組欄位提煉成新的資料類別，卻忘了把操作這些資料的行為一起搬過去

**為什麼必須重視**

1. **破壞封裝的基本原則**：物件導向的核心是把資料和操作它的方法封裝在一起，Feature Envy 剛好相反，把資料從物件裡拉出來在外面處理，等於把資料物件的內部細節暴露給外界
2. **增加不健康的耦合**：依戀的方法在兩個類別之間建立了緊密的耦合，資料類別的欄位一改，這個外部方法就很可能跟著壞掉
3. **邏輯放錯地方，很難找**：想改「訂單最終價格」的算法，要去 `Order` 找還是去 `OrderProcessor` 找？職責劃分變得模糊，只能到處猜
4. **違反 Tell, Don't Ask**：被迫寫出「詢問」式的程式碼（取出一堆資料在外面處理），而不是「告訴」物件去做事，呼叫端因此變得複雜又重複

## When：何時處理？

- **警覺時機**：讀一個方法時，發現它很少碰 `this`，卻對某個參數物件呼叫了一大堆屬性
- **行動訊號**：
  - 方法主體充滿 `other.A`、`other.B`、`other.C` 這樣的存取
  - 直覺覺得這個方法更像是某個參數的「一部分」，而不屬於它現在所在的類別

## Where：從哪裡下手？

- 各種 Service、Manager、Processor 類別，它們的工作就是操作 Model 或 Entity 的資料（如果那些 Model 本身是[純資料類別](/posts/data-class/)，兩個壞味道通常一起出現）
- 剛做完資料重構（例如提煉出新的資料類別）的程式碼周邊

## Who：誰該負責？

**每一位開發者**，需要操作某份資料時，先問「能不能讓持有這份資料的物件自己做？」

## How：如何解決？

核心思想很直接：**把程式碼搬到它依戀的資料那邊去**（Move the code to the data）

1. **主要手段：搬移方法（Move Method）**
   把整個依戀的方法，完整搬到它依戀的類別
2. **只有一部分在依戀**
   先用提煉方法（Extract Method）把依戀的那一段抽成獨立的小方法，再對它做 Move Method
3. **同時依戀好幾個類別**
   看這個方法**最主要**依戀哪個類別（用了誰的資料最多），就搬到那裡，這也可能代表方法本身職責太多，需要再拆

**何時可以忽略**

- **刻意使用某些設計模式**：[策略模式](/posts/strategy/)（Strategy）和[訪問者模式](/posts/visitor/)（Visitor）的目的就是把演算法和它操作的資料結構分開，換取彈性或擴充性，這是深思熟慮的設計，不是意外產生的壞味道
- **轉換與呈現**：把實體轉成 DTO、匯出 Excel、依語系組出畫面文字，本來就會大量讀別人的欄位，它們屬於系統的邊界，可以留在外面，要搬的是業務規則和計算，下面的電話格式不分畫面都通用，才適合放進 `PhoneNumber`

## 實戰：格式化電話號碼

CRM 系統裡有個 `PhoneNumber`，存著電話的國碼、區碼和號碼，`Customer` 持有一個 `PhoneNumber`，我們需要顯示格式化後的完整電話，例如 `+886 2 21234567`（國際格式要去掉區碼開頭的 0）

### 重構前

格式化的邏輯被放在 `Customer`，但它完全沒用到 `Customer` 自己的任何資料：

```cs
public class PhoneNumber
{
    public string CountryCode { get; set; }
    public string AreaCode { get; set; }
    public string Number { get; set; }
}

public class Customer
{
    public string Name { get; set; }
    public PhoneNumber Phone { get; set; }

    // 100% 都在存取 Phone 的資料，完全沒碰 Customer 自己的欄位
    public string GetFormattedPhoneNumber()
        => $"+{Phone.CountryCode} {Phone.AreaCode} {Phone.Number}";
}
```

### 問題點

- **職責錯位**：格式化電話號碼應該是 `PhoneNumber` 自己的事，而不是由 `Customer` 越俎代庖
- **破壞封裝**：`Customer` 知道 `PhoneNumber` 由哪三個部分組成，`PhoneNumber` 的內部結構一改，`Customer` 也得跟著改
- **高耦合**：兩個類別因此產生不健康的緊密耦合
- **貧血模型**：`PhoneNumber` 成了沒有行為的資料袋，`Customer` 卻扛著不屬於它的職責

### 重構後

用 **Move Method**，把方法搬回它真正的歸屬 `PhoneNumber`

**步驟 1：把依戀的方法搬到它依戀的類別**

搬過去之後可以換一個更貼切的名字：

```cs
public class PhoneNumber
{
    public string CountryCode { get; set; }
    public string AreaCode { get; set; }
    public string Number { get; set; }

    // 直接使用自己的欄位，內聚性很高
    public string ToFormattedString() => $"+{CountryCode} {AreaCode} {Number}";
}
```

**步驟 2：原本的類別改成委派**

```cs
public class Customer
{
    public string Name { get; set; }
    public PhoneNumber Phone { get; set; }

    // 只是轉發，不再關心電話的內部細節
    public string GetFormattedPhoneNumber() => Phone.ToFormattedString();
}
```

呼叫端**完全不用改**：

```cs
var customer = new Customer
{
    Name = "林小姐",
    Phone = new PhoneNumber { CountryCode = "886", AreaCode = "2", Number = "21234567" },
};

Console.WriteLine($"客戶電話: {customer.GetFormattedPhoneNumber()}");
```

> `Customer.GetFormattedPhoneNumber()` 現在只是一行轉發，保留它可以讓呼叫端不用改，但如果這種轉發越來越多，就要小心變成[中間人](/posts/middle-man/)，那時讓呼叫端直接寫 `customer.Phone.ToFormattedString()` 也許更好

### 重構後的好處

- **職責回歸、內聚性高**：`PhoneNumber` 自己負責格式化自己，資料和行為在一起
- **封裝得到保障**：`Customer` 不必知道 `PhoneNumber` 的內部結構，`PhoneNumber` 可以自由調整實作
- **降低耦合**：兩個類別的關係更健康
- **更直觀**：想找電話格式化的邏輯，自然會去 `PhoneNumber` 找，而不是在看起來無關的 `Customer` 裡翻

## 在 .NET 專案裡

- **DTO 的轉換寫在 DTO 那一側**：用 `CustomerResponse.From(customer)`，不要在 `Customer` 上加 `ToResponse()`，否則領域類別會反過來依賴 API 的格式
- **查詢裡的投影留在原地**：`Select(c => new { c.Name })` 只會查一個欄位，改成 `Select(c => c.GetFormattedPhoneNumber())`，EF Core 看不懂方法內容，會先把 `Customer` 的欄位都讀出來，再到記憶體裡計算
- **搬不進去時用擴充方法**：依戀的對象來自第三方套件或工具產生的程式碼，就把方法寫成擴充方法放在一起，見[不完整的程式庫類別](/posts/incomplete-library-class/)
