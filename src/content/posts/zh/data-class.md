---
title: 純資料類別（Data Class）
description: "只有屬性和 getter、setter 的類別，讓業務邏輯全流到外面的 Service，用 5W1H 拆解 Data Class 與貧血模型，再用 C# 矩形範例示範把行為物歸原主"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 18
---

## What：是什麼？

- **定義**：一個類別裡幾乎只有欄位，以及存取這些欄位的 getter、setter（在 C# 裡就是一排 `{ get; set; }`），本身沒有任何業務邏輯或行為，只是一個被動的資料容器
- **核心問題**：物件導向的精髓是**把資料和操作資料的行為封裝在一起**，純資料類別反其道而行，把資料和行為拆開，走回程序式設計的老路，讓物件名存實亡

## Why：為什麼？

**為什麼會發生（成因）**

- 這通常是類別剛建立時的初始狀態：先定義好要存的資料，卻忘了（或沒有）把相關的行為一起放進來
- 把物件只當成「資料結構」，而不是有自己職責和行為的個體

**為什麼必須重視**

1. **導致貧血領域模型**（Anemic Domain Model）：系統裡充滿純資料類別時，業務邏輯只能散落到各種 Service、Manager，核心的領域物件（`Order`、`Product`）變得沒有靈魂，表達不出自己的業務能力
2. **違反 Tell, Don't Ask**：好的設計是「告訴」物件去做事（`order.ApplyDiscount()`），而不是「詢問」它的資料再自己算（`newPrice = order.Price * 0.9m`），純資料類別只能用後者，於是操作它的邏輯在外面一再重複
3. **邏輯四處散落、難以維護**：資料和行為分開，操作同一個物件的邏輯就散在每個使用它的地方，規則一改（例如訂單總價的算法），得找出所有地方一起改
4. **破壞封裝**：每個欄位都有公開的 setter，等於把內部狀態整個攤開給外界，誰都能隨意修改，類別自己卻無法保證資料的有效性與一致性

## When：何時處理？

- **警覺時機**：看到一個類別的公開成員清一色都是可讀可寫的屬性
- **行動訊號**：
  - 為了完成一個簡單的業務操作，總是要先從 A 物件取出好幾個值，再到 B 物件裡做一堆計算（這同時也是[依戀情結](/posts/feature-envy/)的徵兆）
  - 類別名稱以 `Data`、`Info`、`Dto` 結尾時要特別留意

> DTO（Data Transfer Object）本來就只是在邊界之間搬資料的，例如 API 的 Request / Response、CQRS 的讀取模型，它們是純資料類別完全合理，這個壞味道指的是**領域模型**也長成這樣

## Where：從哪裡下手？

- 應用程式的**領域模型**（Domain Model）或實體層（Entity Layer）
- 找出只有屬性的類別，再去找那些正在「外部」操作它的程式碼

## Who：誰該負責？

**每一位開發者**，在 Service 裡寫下「取出屬性、計算、再塞回去」時，先想想這段能不能由物件自己做

## How：如何解決？

核心思想是**把屬於它的行為從外面搬回類別裡，讓它從被動的資料袋變成主動的服務者**

1. **第一步：保護資料**
   用**封裝欄位**（Encapsulate Field），讓外部不能直接改內部狀態
2. **第二步：找出並搬移行為**
   - 檢查使用這個類別的程式碼，找出「取出一堆資料，然後做一堆計算」的邏輯
   - 用**搬移方法**（Move Method）把這些邏輯搬進類別，過程中可能要先用提煉方法（Extract Method）把邏輯獨立出來
3. **第三步：限制不必要的存取**
   - 類別有了自己的行為之後，很多 setter 就不必再公開
   - 用**移除設值方法**（Remove Setting Method）讓物件在建立後不可變
   - 用**隱藏方法**（Hide Method）把只給內部用的成員改成 `private`

**何時可以忽略**

- **幾乎沒有業務規則的 CRUD**：維護代碼表這類後台功能，純資料類別加一個 Service 就夠了，硬改成豐富模型只會多出一堆沒有規則可守的方法，判斷條件見[什麼時候不要用 DDD](/posts/ddd-strategic-tactical/)
- **設定類別**：綁定設定檔用的 Options 類別，本來就只負責把值帶進來

## 實戰：不會算自己面積的矩形

一個幾何計算程式需要 `Rectangle` 代表矩形，還要能計算面積

### 重構前

`Rectangle` 只負責存寬和高，計算面積的行為被放在外面的 `GeometryCalculator`：

```cs
public class Rectangle
{
    public double Width { get; set; }
    public double Height { get; set; }
}

public class GeometryCalculator
{
    // 先「詢問」Rectangle 的資料，再在外面計算
    public double CalculateRectangleArea(Rectangle rect) => rect.Width * rect.Height;
}
```

呼叫端得多建一個計算器，把物件當資料傳進去：

```cs
var rect = new Rectangle { Width = 10, Height = 5 };
var calculator = new GeometryCalculator();
var area = calculator.CalculateRectangleArea(rect);
```

### 問題點

- **違反封裝**：資料（`Width`、`Height`）和行為（算面積）被硬生生拆開
- **貧血模型**：`Rectangle` 連自己的面積都不會算
- **邏輯散落**：之後的周長、是否為正方形，也都會散在 `GeometryCalculator` 或其他類別
- **違反 Tell, Don't Ask**：呼叫端詢問狀態再自己處理，而不是直接叫矩形去算

### 重構後

用 **Move Method** 把行為搬回 `Rectangle`，再順手用 **Remove Setting Method** 收起 setter

**步驟 1：把行為搬進資料類別**

```cs
public class Rectangle
{
    public double Width { get; }
    public double Height { get; }

    public Rectangle(double width, double height)
    {
        // 收起 setter 之後，類別就有機會守住自己的規則
        if (width <= 0 || height <= 0)
            throw new ArgumentException("寬和高都必須大於零");

        Width = width;
        Height = height;
    }

    public double CalculateArea() => Width * Height;
}
```

搬移 `CalculateArea` 是純重構，收起 setter 和加上驗證則會**改變行為**：寬高為零或負數會開始丟例外，物件初始化語法也不能用了，要先確認呼叫端，最好分成兩次提交

**步驟 2：呼叫端直接「告訴」物件**

```cs
var rect = new Rectangle(10, 5);
var area = rect.CalculateArea();
```

**步驟 3：刪掉被搬空的 `GeometryCalculator`**

邏輯搬走之後它就沒有存在的價值了，留著只會變成[懶惰的類別](/posts/lazy-class/)

### 重構後的好處

- **封裝得到保障**：資料和行為都在 `Rectangle` 裡，而且外部再也改不出寬為負數的矩形
- **物件富含行為**：`Rectangle` 不再貧血，能處理自己的業務
- **邏輯集中、好維護**：跟矩形有關的規則都在同一個類別，規則變了只改一個地方
- **更直觀**：`rect.CalculateArea()` 比 `calculator.CalculateRectangleArea(rect)` 更能表達意圖

## 在 .NET 專案裡

- **規則需要別的資料時，不要在實體裡注入 Repository**：只用到自己資料的規則搬進類別，要查庫存、查客戶等級的，由 Service 先查好再傳進方法，做法見 [Aggregate 設計](/posts/ddd-aggregate-design/)
- **收起 setter 不影響 EF Core**：`private set` 的屬性可以照常讀寫，像 `Rectangle` 這樣只有 `get` 的屬性則不會自動對應，要在設定裡用 `Property` 指定，集合的寫法見 [Repository 與 EF Core](/posts/ddd-repository-ef-core/)
- **接收輸入仍然用 DTO**：`System.Text.Json` 預設不會填入 `private set` 的屬性，也不會報錯，值就默默停在預設值，所以 Request 用一個單純的 DTO 接，檢查過再建立領域物件
