---
title: 用 5W1H 來探索 Code Smells
description: "用 What、Why、When、Where、Who、How 六個問題，系統化拆解 23 種 Code Smells：怎麼認出、為什麼有害、怎麼重構"
pubDate: 2026-06-07
tags: [code-smells, refactoring, code-review]
series: code-smells
seriesOrder: 1
---

這個系列提供一套系統化的方法，幫助開發者不只「識別」出程式碼中的壞味道，更能「理解」它的成因與危害，並掌握「解決」它的具體重構技巧。讀完之後，你會有一套能直接用在日常開發與 Code Review 的實戰框架

## 核心方法論

每一種 Code Smell 都有一篇獨立的文章，並固定用 **5W1H 分析框架**來拆解，讓學習過程結構清晰、容易吸收：

- **What**：是什麼？（定義與特徵）
- **Why**：為什麼？（成因與危害）
- **When**：何時察覺？（警訊與時機）
- **Where**：在哪裡尋找？（常見場景）
- **Who**：是誰的責任？（心態與文化）
- **How**：如何解決？（重構手法）

除了這六個問題，每篇還有兩段固定的內容：「**何時可以忽略**」說明哪些情況不必動手，「**在 .NET 專案裡**」說明套用到 EF Core、DI、JSON 這些真實環境時要注意什麼

## 適合誰讀

內容適合所有層級的軟體開發人員，但不同經驗的人會有不同收穫：

1. **初階開發者**
   - 痛點：正在學怎麼「讓程式動起來」，對「怎麼寫出好程式」還很模糊，容易無意間製造壞味道
   - 收穫：快速建立程式碼品質的基礎認知，在開發初期就避開常見錯誤，養成好的編碼習慣
2. **中階開發者**
   - 痛點：已經有一定經驗，會覺得某些程式碼「怪怪的」或「很難改」，但缺少系統性的詞彙和方法來描述、解決
   - 收穫：把模糊的感覺轉成清楚的定義，用專業術語（例如 Long Method、Data Clumps）和同事溝通，並掌握具體的重構技巧
3. **資深開發者與技術領袖**
   - 痛點：要為團隊的程式碼品質負責，花大量時間在 Code Review 指導他人，卻缺少一個能傳承經驗的框架
   - 收穫：得到一套教學與溝通工具（5W1H），能結構化地做 Code Review，幫團隊成員快速定位問題並理解背後原因

## 名稱與分類的出處

壞味道與重構手法的名稱取自 Martin Fowler《Refactoring》第一版（1999），書中列了 22 種壞味道，第 23 種 Dead Code 和五大分類則來自 Mika Mäntylä 的[壞味道分類](https://mmantyla.github.io/BadCodeSmellsTaxonomy)，他的五類沒有收 Incomplete Library Class 和 Comments，這個系列分別放進模組二和模組四

第二版（2018）改了不少名字，手邊是第二版的話可以這樣對照：

| 本系列（第一版） | 第二版 |
| --- | --- |
| Long Method | Long Function |
| Switch Statements | Repeated Switches |
| Lazy Class | Lazy Element |
| Inappropriate Intimacy | Insider Trading |
| Parallel Inheritance Hierarchies、Incomplete Library Class | 未收錄 |
| Extract Method、Inline Method、Move Method | Extract Function、Inline Function、Move Function |
| Rename Method、Add Parameter、Remove Parameter | Change Function Declaration |
| Parameterize Method | Parameterize Function |
| Replace Method with Method Object | Replace Function with Command |
| Replace Parameter with Method Call | Replace Parameter with Query |
| Replace Parameter with Explicit Methods | Remove Flag Argument |
| Replace Data Value with Object、Replace Type Code with Class | Replace Primitive with Object |
| Replace Type Code with State/Strategy、Extract Subclass | Replace Type Code with Subclasses |
| Replace Inheritance with Delegation | Replace Superclass with Delegate |
| Introduce Null Object | Introduce Special Case |
| Encapsulate Field | Encapsulate Variable |
| Consolidate Duplicate Conditional Fragments | Slide Statements |
| Extract Interface、Hide Method、Replace Array with Object、Duplicate Observed Data、Introduce Foreign Method、Introduce Local Extension、Change Bidirectional Association to Unidirectional | 未收錄 |

## 從症狀找文章

還不知道味道的名字時，先從眼前的狀況找：

| 你看到的 | 先讀 |
| --- | --- |
| 一個方法要捲好幾頁，中間靠註解分段 | [過長方法](/posts/long-method/)、[註解](/posts/comments/) |
| 一個類別什麼都管，建構子注入一長串 | [巨大類別](/posts/large-class/) |
| 同一個類別，這週為了報表改、下週為了計價改 | [發散式變更](/posts/divergent-change/) |
| 一個小需求要改十個檔案 | [霰彈式修改](/posts/shotgun-surgery/) |
| 參數順序傳錯，編譯器卻沒說話 | [過長參數列表](/posts/long-parameter-list/)、[原始型別執念](/posts/primitive-obsession/) |
| 同樣幾個欄位到處一起出現 | [資料泥團](/posts/data-clumps/) |
| 多一種類型，就要找出每個 `switch` | [Switch 陳述式](/posts/switch-statements/) |
| 新增一個子類別，另一邊也要跟著加一個 | [平行繼承體系](/posts/parallel-inheritance-hierarchies/) |
| 有些欄位平常是 `null`，某個方法跑的時候才有值 | [暫時欄位](/posts/temporary-field/) |
| 子類別把方法覆寫成丟例外 | [拒絕的遺贈](/posts/refused-bequest/) |
| 兩個類別做一樣的事，方法名稱卻不同 | [異曲同工的類別](/posts/alternative-classes-with-different-interfaces/) |
| 套件少一個方法，各處自己補 | [不完整的程式庫類別](/posts/incomplete-library-class/) |
| 修好一個 bug，過幾天在另一處又出現 | [重複的程式碼](/posts/duplicate-code/) |
| Service 一直讀別的物件的屬性來計算 | [依戀情結](/posts/feature-envy/)、[純資料類別](/posts/data-class/) |
| 兩個類別互相改對方的內部資料 | [不適當的親密關係](/posts/inappropriate-intimacy/) |
| 一行程式碼連續點了四、五層 | [訊息鏈](/posts/message-chains/) |
| 追程式碼時，跳了好幾層都只是轉呼叫 | [中間人](/posts/middle-man/)、[懶惰的類別](/posts/lazy-class/) |
| 介面、參數、設定留給「以後」，到現在沒人用 | [猜測性通用](/posts/speculative-generality/)、[無用的程式碼](/posts/dead-code/) |

有四組味道會互相拉扯，修過頭就會變成另一種：

| 一端 | 另一端 | 停在哪裡 |
| --- | --- | --- |
| 訊息鏈 | 中間人 | 鏈短又穩定就直接走，結構常變才加一層委派 |
| 發散式變更 | 霰彈式修改 | 會一起改的放一起，改的理由不同才拆 |
| 原始型別執念 | 懶惰的類別 | 有規則要守、會和別的值搞混，才包成型別 |
| 重複的程式碼 | 猜測性通用 | 共通點看清楚了再抽，不替還沒出現的需求預留 |

## 味道這麼多，先修哪一個

拿這份清單去掃舊專案，會找到上百處，全部修不可能也不必要，用三個問題排順序：

1. **多常改**：最近幾個月一直在動的檔案，整理一次之後每次修改都受益
2. **多難改**：改的時候要花很久才敢動，或每次都改出新問題
3. **出錯的代價**：算錢、權限、庫存，比後台的小報表重要

常改又難改的先處理，常改但不難的順手整理，很難改卻一年沒人碰的就先放著，找出常改的檔案只要一行指令：

```bash
# 最近六個月，每個 .cs 檔案出現在幾個提交裡
git log --since='6 months ago' --format= --name-only -- '*.cs' | sort | uniq -c | sort -rn | head -20
```

產生的程式碼和 Migration 會混進來，看的時候跳過，拿前幾名對照最近的 bug 單，兩邊都出現的就是第一個目標，要向主管爭取時間時，「這個檔案半年改了 40 次、出過 6 個 bug」這種從自己專案查出來的數字，也比「程式碼很亂」有說服力

真正動手之前，先看[動手重構之前](/posts/refactoring-safely/)，裡面有沒有測試時怎麼保護自己、怎麼拆提交和 PR

## 系列目錄

### 模組一：臃腫者（The Bloaters）

> 因為體積過大或職責過多而產生的壞味道，最常見也最直觀

1. [過長方法（Long Method）](/posts/long-method/)
2. [巨大類別（Large Class）](/posts/large-class/)
3. [原始型別執念（Primitive Obsession）](/posts/primitive-obsession/)
4. [過長參數列表（Long Parameter List）](/posts/long-parameter-list/)
5. [資料泥團（Data Clumps）](/posts/data-clumps/)

### 模組二：物件導向的濫用者（The Object-Orientation Abusers）

> 沒有善用封裝、繼承、多型等物件導向特性的壞味道

6. [Switch 陳述式（Switch Statements）](/posts/switch-statements/)
7. [暫時欄位（Temporary Field）](/posts/temporary-field/)
8. [拒絕的遺贈（Refused Bequest）](/posts/refused-bequest/)
9. [異曲同工的類別（Alternative Classes with Different Interfaces）](/posts/alternative-classes-with-different-interfaces/)
10. [不完整的程式庫類別（Incomplete Library Class）](/posts/incomplete-library-class/)

### 模組三：變更的妨礙者（The Change Preventers）

> 變更的原因和要改的位置對不起來：一個類別為了很多種原因被改，或一個變更得改很多類別

11. [發散式變更（Divergent Change）](/posts/divergent-change/)
12. [霰彈式修改（Shotgun Surgery）](/posts/shotgun-surgery/)
13. [平行繼承體系（Parallel Inheritance Hierarchies）](/posts/parallel-inheritance-hierarchies/)

### 模組四：可有可無者（The Dispensables）

> 可以被安全移除或簡化的多餘程式碼

14. [註解（Comments）](/posts/comments/)
15. [重複的程式碼（Duplicate Code）](/posts/duplicate-code/)
16. [懶惰的類別（Lazy Class）](/posts/lazy-class/)
17. [純資料類別（Data Class）](/posts/data-class/)
18. [無用的程式碼（Dead Code）](/posts/dead-code/)
19. [猜測性通用（Speculative Generality）](/posts/speculative-generality/)

### 模組五：過度的耦合者（The Couplers）

> 類別之間過度耦合、或訊息傳遞混亂所產生的壞味道

20. [依戀情結（Feature Envy）](/posts/feature-envy/)
21. [不適當的親密關係（Inappropriate Intimacy）](/posts/inappropriate-intimacy/)
22. [訊息鏈（Message Chains）](/posts/message-chains/)
23. [中間人（Middle Man）](/posts/middle-man/)

### 動手之前

24. [先鎖住行為，再小步修改](/posts/refactoring-safely/)

### 總結：23 種壞味道的共通點

> 23 種 Code Smells 反覆指向的那幾件事，以及怎麼搭配靜態分析工具和 Code Review 持續小步重構，簡短的回顧收在[中間人](/posts/middle-man/)的最後
