---
title: 訊息鏈（Message Chains）
description: "customer.LastOrder.ShippingAddress.City 這樣一路點下去，呼叫端就和整條物件結構綁死了，用 5W1H 拆解 Message Chains 與迪米特法則，再用 C# 示範 Hide Delegate"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 23
---

## What：是什麼？

- **定義**：程式碼裡出現一長串連續的方法呼叫或屬性存取，例如 `a.B().C().D()`，就像在物件之間「導航」，從一個物件跳到下一個，再跳到下下一個
- **核心問題**：嚴重違反物件導向設計的**迪米特法則**（Law of Demeter），又稱**最少知識原則**：一個物件應該對其他物件知道得越少越好，只和自己的「密友」溝通，訊息鏈卻逼呼叫端知道整個物件結構的內部導航路徑

## Why：為什麼？

**為什麼會發生（成因）**

呼叫端需要某個深層物件的資料或功能時，最直接的做法就是一路「鑽」進去拿出來，沒有多想有沒有更封裝的方式

**為什麼必須重視**

1. **極度耦合又脆弱**：最嚴重的問題，呼叫端不只依賴 `a`，還依賴「`a` 有 `b`、`b` 有 `c`、`c` 有 `d`」這一整條**結構關係**，鏈上任何一環改變（例如 `b` 不再直接持有 `c`），所有依賴這條鏈的程式碼都會壞掉
2. **破壞封裝**：呼叫端被迫知道太多不該知道的內部細節，就像為了問朋友一個問題，得先知道他把手機放在哪個房間的哪個抽屜
3. **測試變得很難**：要替使用訊息鏈的程式碼寫單元測試，得建立一層層巢狀的 Mock：`mockA` 要回傳 `mockB`，`mockB` 要回傳 `mockC`……準備工作繁瑣又脆弱
4. **藏住了呼叫端的真正意圖**：一長串鏈只描述了「怎麼找到」那個東西，沒有說出呼叫端到底想要什麼，更好的做法是讓物件直接提供「呼叫端要的功能」，而不是「找到功能的路徑」

## When：何時處理？

- **警覺時機**：一行程式碼裡有好幾個 `.` 在做連續的導航
- **行動訊號**：
  - 為了拿一個簡單的資料，得寫一長串呼叫
  - 改了某個類別的內部結構，卻讓很多看似無關的外部程式碼跟著出錯

## Where：從哪裡下手？

- 任何和複雜、巢狀物件模型互動的呼叫端程式碼
- 常見於 UI 層想從深層的業務物件取資料，或在 Service 層裡穿梭好幾個領域實體

## Who：誰該負責？

**每一位開發者**，寫下第二個 `.` 時想一想：我要的是那個東西，還是只是在找路

## How：如何解決？

核心思想是**對呼叫端隱藏導航細節，讓物件自己處理內部的委派**

1. **主要手段：隱藏委派（Hide Delegate）**
   在鏈的起點物件 `a` 上建立一個新方法，例如 `GetFinalData()`，由它在內部完成 `B().C().D()` 這一串呼叫，呼叫端只要 `a.GetFinalData()`，不必再知道中間的 `b` 和 `c`，可以沿著鏈一段一段套用
2. **另一個思路：提煉並搬移方法（Extract Method、Move Method）**
   有時候訊息鏈的目的是在鏈的末端執行某個操作，這時更好的做法是把這個「操作」提煉成方法，一路搬到鏈上更合適的物件，甚至是鏈的末端，這更符合 Tell, Don't Ask

**何時可以忽略**

- **小心矯枉過正**：把**所有**委派都藏起來，起點物件 `a` 可能會變成只會轉發的[中間人](/posts/middle-man/)，這是另一個壞味道，短而穩定的鏈（一兩次呼叫）通常可以接受，要自己權衡
- **流式 API 不算**：LINQ 的 `orders.Where(...).Select(...).ToList()`、`builder.UseX().UseY()` 這類流式介面（Fluent Interface），每一步回傳的是同一種或設計好的型別，不是在鑽進別人的內部結構，不屬於這個壞味道
- **EF Core 的查詢條件**：在 `Where`、`Select` 裡沿著導覽屬性走，是在描述要 JOIN 哪些表，照寫就好
- **純資料結構**：API 回應、設定檔、DTO 沒有行為，也就沒有封裝可以破壞，不必替每一層包委派方法，在邊界轉換成自己的模型一次就好

## 實戰：查最後一筆訂單的收貨城市

訂單系統裡有巢狀的物件結構：`Customer` 有一筆 `Order`，`Order` 又有一個 `Address`，現在要判斷某位客戶最後一筆訂單是不是寄到台北

### 重構前

```cs
public class Address
{
    public string Street { get; set; }
    public string City { get; set; }
    public string ZipCode { get; set; }
}

public class Order
{
    public int OrderId { get; set; }
    public Address ShippingAddress { get; set; }
}

public class Customer
{
    public string Name { get; set; }
    public Order LastOrder { get; set; }
}

public class ShippingService
{
    public bool IsShippingToTaipei(Customer customer)
    {
        // ShippingService 不只認識 Customer，還認識 Order 和 Address 的內部結構
        var city = customer.LastOrder.ShippingAddress.City;

        return string.Equals(city, "Taipei", StringComparison.OrdinalIgnoreCase);
    }
}
```

### 問題點

- **違反迪米特法則**：`ShippingService` 的密友是 `Customer`，不應該是 `Order` 或 `Address`
- **高度耦合又脆弱**：`ShippingService` 和三個類別的**結構**綁在一起，只要中間任何一環改變，例如 `LastOrder` 改名或改成訂單集合，所有用這條鏈的地方都會壞
- **破壞封裝**：`Customer` 怎麼管理訂單和地址，完全暴露給外界
- **測試困難**：測 `IsShippingToTaipei` 得組出完整的 `Customer`、`Order`、`Address` 巢狀結構

### 重構後

用 **Hide Delegate**，在物件之間建立委派方法，把整條導航鏈藏起來

**步驟 1：在鏈的第二個物件 `Order` 上建立委派**

讓 `Order` 自己提供「收貨城市」，外界不必碰它的 `ShippingAddress`：

```cs
public class Order
{
    public int OrderId { get; set; }
    public Address ShippingAddress { get; set; }

    public string ShippingCity => ShippingAddress.City;
}
```

**步驟 2：在鏈的起點 `Customer` 上建立委派**

```cs
public class Customer
{
    public string Name { get; set; }
    public Order LastOrder { get; set; }

    // 內部的鏈也變短了
    public string LastOrderShippingCity => LastOrder.ShippingCity;
}
```

客戶還沒下過單時 `LastOrder` 是 `null`，這裡和重構前一樣會丟 `NullReferenceException`，實務上要在委派屬性裡決定怎麼處理，例如回傳 `null`

**步驟 3：呼叫端只和密友說話**

```cs
public class ShippingService
{
    public bool IsShippingToTaipei(Customer customer)
        => string.Equals(customer.LastOrderShippingCity, "Taipei", StringComparison.OrdinalIgnoreCase);
}
```

> 如果「是不是寄到某個城市」這個判斷會在很多地方出現，還可以更進一步用 Move Method 把它搬到 `Customer`，變成 `customer.IsLastOrderShippingTo("Taipei")`，讓呼叫端直接「告訴」物件，而不是取出城市自己比對

### 重構後的好處

- **耦合大幅降低**：`ShippingService` 只依賴 `Customer`，不再和 `Order`、`Address` 的結構耦合
- **封裝得到保障**：只要 `LastOrderShippingCity` 的契約不變，`Customer` 內部怎麼改都不影響 `ShippingService`
- **符合迪米特法則**：每個物件都只和自己的密友溝通
- **好維護**：訂單或地址的結構改了，只要調整委派屬性，不過測試資料還是得組出巢狀結構，想連這個都省掉，就讓 `IsShippingToTaipei` 直接收城市字串

## 在 .NET 專案裡

- **委派屬性不能放進 EF Core 的查詢條件**：把 `Where(c => c.LastOrder.ShippingAddress.City == "Taipei")` 改成 `c.LastOrderShippingCity == "Taipei"`，編譯會過，執行時才丟出無法轉換成 SQL 的 `InvalidOperationException`，委派屬性只用在已經載入的物件上
- **`LastOrder` 是 `null`，不一定代表沒下過單**：也可能只是查詢時忘了 `Include`，把鏈藏進 `Customer` 之後更難看出來，載入資料的地方要負責把需要的關聯一起讀出來
- **`?.` 沒有解決耦合**：`customer.LastOrder?.ShippingAddress?.City` 只是不再丟例外，呼叫端還是認識整條結構，而且拿到 `null` 時分不出是哪一段斷了
