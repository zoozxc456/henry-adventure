---
title: 無用的程式碼（Dead Code）
description: "永遠不會被執行的方法、變數和分支，就像城市裡的廢棄建築，用 5W1H 拆解 Dead Code，再用 C# 範例和 .NET 分析器示範怎麼安心地刪掉它"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 19
---

## What：是什麼？

- **定義**：程式碼庫裡任何**永遠不會被執行到**的變數、參數、欄位、方法，甚至一整個類別或檔案，它們就像城市裡的廢棄建築，佔著空間卻沒有任何用途
- **核心問題**：無用的程式碼是系統裡的噪音和垃圾，不產生任何價值，只會增加理解與維護的成本

## Why：為什麼？

**為什麼會發生（成因）**

- **需求變更**：最常見的原因，舊功能被修改或移除，當時的負責人沒時間或忘了回頭清理
- **不完整的重構**：把邏輯搬到新地方之後，忘了刪掉舊的、不再被呼叫的程式碼
- **到不了的分支**：其他地方的邏輯改了，讓某個 `if` 永遠不可能成立，裡面的程式碼就死了

**為什麼必須重視**

1. **數位腐爛，增加認知負擔**：之後的人看到它，會花大把心力想「這是做什麼的？哪裡有用到？重要嗎？」，就像在堆滿廢棄工具的工廠裡找東西
2. **維護風險**：可能有人花時間去「維護」或「修復」一段根本沒在跑的程式碼，更糟的是，看到它就以為某個功能還在運作，對系統行為做出錯誤的假設
3. **浪費資源**：影響通常很小，但它仍然佔空間、拖慢編譯，在某些情況下還會被載入記憶體
4. **掩蓋系統的真實狀態**：專案看起來比實際更龐大、更複雜，讓時程估算和規劃變得更難

## When：何時處理？

- **警覺時機**：用 IDE 的「Find All References」，結果是 0
- **行動訊號**：
  - 確定某個 `if` 的條件永遠不可能成立
  - 剛完成一次重構，就該立刻回頭檢查舊程式碼是不是可以安全移除

## Where：從哪裡下手？

- 對應到**已經棄用功能**的舊程式碼
- 複雜的**條件判斷**內部
- **工具類別**或**父類別**裡，可能已經被新實作取代的舊方法

## Who：誰該負責？

**每一位開發者**，看到無用的程式碼就順手清掉，讓營地比你來的時候更乾淨，也就是所謂的「童子軍規則」（Boy Scout Rule）

## How：如何解決？

核心思想非常簡單：**勇敢地刪掉它**

1. **善用工具**：Visual Studio、Rider 這些 IDE 很擅長偵測無用的程式碼，通常會把它顯示成灰色或給出警告，這是找到它最快的方法
2. **直接刪除**：無用的變數、參數、方法、檔案，最直接的處理就是刪掉
3. **無用的類別**：功能已被別的類別吸收就用**內聯類別**（Inline Class），是無用的父類別或子類別就用**摺疊繼承體系**（Collapse Hierarchy）
4. **無用的參數**：用**移除參數**（Remove Parameter）

> **安全網是版本控制**：刪之前確認專案有 Git，就算刪錯了，也隨時能從歷史紀錄找回來，所以「先註解掉留著，以防萬一」沒有必要，被註解掉的程式碼本身也是一種 Dead Code

**何時可以忽略**

- **還在過渡期的公開 API**：已經標上 `[Obsolete]`、也公布了移除日期，就留到那一天
- **還沒開放的新功能**：藏在功能開關後面、有明確上線計畫的程式碼，只是還沒輪到它執行

### 讓編譯器幫你盯著

.NET 的分析器本來就能抓到不少 Dead Code，例如：

- **IDE0051**：未使用的 private 成員
- **IDE0052**：只有寫入、從未被讀取的 private 成員
- **IDE0059**：指派了卻從未使用的值
- **IDE0060**：未使用的參數
- **CS0162**：偵測到無法執行到的程式碼

IDE 開頭的規則預設通常只是提示，想讓它們在 build 時就跳出來，可以在 `.editorconfig` 調高嚴重性（規則編號和預設值可能隨 SDK 版本調整，以官方文件為準）：

```txt
[*.cs]
dotnet_diagnostic.IDE0051.severity = warning
dotnet_diagnostic.IDE0052.severity = warning
dotnet_diagnostic.IDE0059.severity = warning
dotnet_diagnostic.IDE0060.severity = warning
```

再在專案檔打開建置時的程式碼樣式檢查：

```xml
<PropertyGroup>
  <EnforceCodeStyleInBuild>true</EnforceCodeStyleInBuild>
</PropertyGroup>
```

要注意分析器只看得到靜態的引用關係，透過反射、序列化或 DI 容器掃描才會用到的成員，它也會當成沒人用，另外「Find All References」只查目前開啟的方案，`public` 成員如果會被其他 repo 或 NuGet 套件的使用者引用，結果是 0 也不能直接刪，要先查過使用者，必要時標上 `[Obsolete]` 過渡一段時間

## 實戰：清掉舊版的使用者狀態判斷

使用者管理系統原本有一套複雜的邏輯判斷使用者的「活躍狀態」，後來需求變更、判斷大幅簡化，舊的程式碼卻沒清乾淨

### 重構前

```cs
public class User
{
    public string Name { get; set; }
    public DateTime LastLoginDate { get; set; }
    public bool IsActive { get; set; }
}

public class UserService
{
    // 目前正在使用的方法
    public string GetUserStatus(User user)
    {
        // 被指派了卻從未使用的變數
        string statusDescription = "User status based on activity flag.";

        if (user.IsActive)
        {
            return "Active";
        }
        else
        {
            return "Inactive";
        }
    }

    // 新版 GetUserStatus 上線後，再也沒有人呼叫它
    private string CalculateLegacyStatus(User user)
    {
        if (user.LastLoginDate < DateTime.Now.AddYears(-1))
        {
            return "Dormant";
        }

        // 某次修改後，這個條件永遠是 false
        const bool enableExtraCheck = false;
        if (enableExtraCheck)
        {
            // 永遠到不了的分支
            return "Under Review";
        }

        return "Active-Legacy";
    }
}
```

### 問題點

- **增加認知負擔**：維護的人會花時間讀懂 `CalculateLegacyStatus`，想搞清楚它的用途和重要性
- **增加維護風險**：可能有人不小心去「修」或「重構」它，甚至依據它對系統行為做出錯誤假設，例如以為系統還有「Dormant」這個狀態
- **程式碼庫膨脹**：類別看起來比實際更複雜
- **藏住真實邏輯**：像雜訊一樣，干擾大家專注在真正在跑的程式碼

### 重構後

目標很直接：**安全地刪掉所有不再被使用、或到不了的程式碼**

1. 用 IDE 和分析器找出它們：`CalculateLegacyStatus` 會被標成未使用的 private 成員，`statusDescription` 會被標成未使用的值，`if (enableExtraCheck)` 裡面會被標成無法執行到的程式碼
2. 刪掉整個 `CalculateLegacyStatus` 和 `statusDescription`
3. 順手把剩下的判斷簡化

```cs
public class UserService
{
    public string GetUserStatus(User user) => user.IsActive ? "Active" : "Inactive";
}
```

### 重構後的好處

- **程式碼更精簡**：雜訊都清掉了，類別變小、意圖更清楚
- **降低維護成本**：不必再把時間浪費在沒在跑的程式碼上
- **更快理解系統**：程式碼庫裡只剩「真正在運作」的東西，新成員更容易看懂系統的真實行為
- **程式碼庫更健康**：定期清理是很好的程式碼衛生習慣，能有效防止數位腐爛

## 在 .NET 專案裡

- **沒人呼叫的 API 端點**：Action 是由框架呼叫的，IDE 看不出有沒有人在用，刪之前先看一段時間的存取紀錄，而且要涵蓋月結、年度報表這類很久才跑一次的用途
- **過期的功能開關**：新功能全面開放之後，舊的那條路就死了，但開關還在，分析器不會提醒你，建立開關時就把清理日期和負責人一起寫進工單
- **資料表欄位分兩次刪**：先部署一版不再讀寫它的程式，這段期間欄位要允許 `null` 或有預設值，否則新增資料會失敗，確認穩定後再用另一個 Migration 刪掉欄位
