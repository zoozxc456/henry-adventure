---
title: 用 5W1H 來探索 Design Patterns
description: "用 What、Why、When、Where、Who、How 六個問題，拆解 GoF 23 種設計模式中的 22 種：每種都從一段會痛的 C# 程式碼出發，講清楚它解決什麼、在現代 C# 裡怎麼寫，以及什麼時候不該用"
pubDate: 2026-06-07
tags: [design-patterns, csharp, architecture]
series: design-patterns
seriesOrder: 1
---

設計模式不是背起來就會用的公式，而是前人遇過同一種痛之後，留下來的解法和名字，這個系列想做的是把順序倒過來：先看一段會痛的 C# 程式碼，再看模式怎麼解，最後誠實地問一句，在有 DI、`record`、LINQ 的現代 C# 裡，這個模式還值不值得整套搬出來

## 核心方法論

每一種模式都有一篇獨立的文章，固定用 **5W1H 分析框架**來拆解：

- **What**：是什麼？（定義、核心本質、參與的角色）
- **Why**：為什麼？（沒有它時程式碼會怎麼痛，用了它換到什麼）
- **When**：何時使用？（該出手的訊號，有些篇也會列出不該出手的情況）
- **Where**：從哪裡下手？（程式碼裡哪些地方最常需要它）
- **Who**：誰該負責？（架構師、類別作者、Code Reviewer 各自的角色）
- **How**：如何實作？（步驟，加上一個使用前、使用後的 C# 實戰）

除了 5W1H，多數文章還會補上四件事：**.NET 自己哪裡用了這個模式**，讓你知道它不是紙上談兵；**現代 C# 裡是不是過度設計**，很多模式在語言和框架進步之後，已經縮成一行程式碼；**導入與測試**，舊程式怎麼一步一步換過去、怎麼測，多台主機或重試時會出什麼事；以及**相關模式**，因為模式之間常常長得很像，放在一起比較才分得清楚

## 適合誰讀

1. **初階開發者**
   - 痛點：被各種模式的定義搞混，知道名字卻不知道什麼時候該用
   - 收穫：掌握每個模式背後的「為什麼」，寫程式時多一套判斷依據
2. **中階開發者**
   - 痛點：程式碼耦合太高，改一個地方牽動一堆，想擴充卻不知道從哪裡拆
   - 收穫：學會用模式拆解複雜的邏輯，讓程式碼更有彈性、也更好測試
3. **資深開發者與技術領袖**
   - 痛點：擔心團隊過度設計，要在「彈性」和「簡單」之間做取捨，還得說服別人
   - 收穫：一套可以拿來討論的共同詞彙和評估方式，讓架構決策有憑有據

## 從症狀找模式

常用程度以一般的 ASP.NET Core 後端來看，是大方向的判斷，不是統計，寫框架、編輯器或遊戲的人會很不一樣：

| 遇到的狀況 | 模式 | 現代 C# 的最小寫法 | 常用程度 |
| --- | --- | --- | --- |
| 演算法有好幾種，每加一種就改 `switch` | [Strategy](/posts/strategy/) | 字典對應到委派 | 常用 |
| 想加日誌、快取、重試，又不想動原本的類別 | [Decorator](/posts/decorator/) | 同介面再包一層，用 DI 組起來 | 常用 |
| 第三方 SDK 的型別滲進業務邏輯 | [Adapter](/posts/adapter/) | 自己的介面加一個翻譯類別 | 常用 |
| Controller 要協調一堆服務 | [Facade](/posts/facade/) | 一個 Application Service | 常用 |
| 全系統只該有一份 | [Singleton](/posts/singleton/) | `AddSingleton` | 常用 |
| 一件事完成後，好幾個地方要跟著反應 | [Observer](/posts/observer/) | Domain Event 加 Handler | 常用 |
| 請求要依序經過好幾道處理 | [Chain of Responsibility](/posts/chain-of-responsibility/) | ASP.NET Core 的 Middleware | 常用 |
| 資料一筆一筆來，不想全部載入 | [Iterator](/posts/iterator/) | `yield return`、`IAsyncEnumerable<T>` | 常用 |
| 操作要能排隊、重送、復原 | [Command](/posts/command/) | 一個 `record` 加一個 Handler | 常用 |
| 狀態不同，同一個操作的反應就不同 | [State](/posts/state/) | `enum` 加一張轉換規則表 | 偶爾 |
| 流程一樣，只有中間幾步不同 | [Template Method](/posts/template-method/) | 注入不同的那一步 | 偶爾 |
| 依條件決定要建立哪個類別 | [Factory Method](/posts/factory-method/) | DI 註冊委派、Keyed Services | 偶爾 |
| 物件參數很多，還要分步驟組 | [Builder](/posts/builder/) | `required` 加 object initializer | 偶爾 |
| 部分和整體要用同一種方式處理 | [Composite](/posts/composite/) | 介面加遞迴的子清單 | 偶爾 |
| 存取前要檢查權限，或延後載入 | [Proxy](/posts/proxy/) | 同介面再包一層 | 偶爾 |
| 好幾個元件互相呼叫，流程看不清楚 | [Mediator](/posts/mediator/) | 一個協調流程的類別 | 偶爾 |
| 一組產品必須成套更換 | [Abstract Factory](/posts/abstract-factory/) | 依設定整組註冊 | 少見 |
| 兩個維度各自增加，類別數量相乘 | [Bridge](/posts/bridge/) | 建構子注入其中一個維度 | 少見 |
| 要從範本複製出新物件 | [Prototype](/posts/prototype/) | `record` 的 `with` | 少見 |
| 要能回到上一個版本 | [Memento](/posts/memento/) | 保留舊的不可變 `record` | 少見 |
| 幾百萬個物件，內容大量重複 | [Flyweight](/posts/flyweight/) | 字典共用同一個實例 | 少見 |
| 節點種類固定，一直加新的操作 | [Visitor](/posts/visitor/) | `switch` 運算式 | 少見 |

### 長得很像，怎麼分

這兩組的類別圖幾乎一樣，要看**為什麼**這樣寫：

| 都是包住另一個物件 | 介面有沒有變 | 目的 |
| --- | --- | --- |
| Adapter | 變了，翻譯成我要的 | 讓不相容的東西接得起來 |
| Decorator | 沒變 | 加上額外的行為，可以疊好幾層 |
| Proxy | 沒變 | 控制能不能用、什麼時候用 |
| Facade | 變簡單了，背後是好幾個物件 | 給複雜的子系統一個入口 |

| 都是把工作交給另一個物件 | 誰決定換成哪一個 | 目的 |
| --- | --- | --- |
| Strategy | 呼叫端或設定挑一個 | 同一件事的不同做法 |
| State | 物件自己依狀態切換 | 狀態不同，行為跟著變 |
| Bridge | 組裝時接好，之後很少換 | 讓兩個維度各自擴充 |

分不出來時，先問「拿掉這一層會少掉什麼」：少了翻譯是 Adapter，少了附加的功能是 Decorator，少了把關是 Proxy

## 系列目錄

GoF 原書一共收錄 23 種模式，本系列寫其中 22 種，略過 Interpreter（直譯器模式），因為一般應用很少需要自己定義一套語法再解譯執行，真的需要時多半直接用現成的解析器

### 模組一：建立型模式（Creational Patterns）

> 處理物件怎麼被建立，把「要 new 哪個類別」從業務邏輯裡拆出來，降低實例化的複雜度與耦合

1. [工廠方法模式（Factory Method）](/posts/factory-method/)
2. [抽象工廠模式（Abstract Factory）](/posts/abstract-factory/)
3. [建造者模式（Builder）](/posts/builder/)
4. [原型模式（Prototype）](/posts/prototype/)
5. [單例模式（Singleton）](/posts/singleton/)

### 模組二：結構型模式（Structural Patterns）

> 處理類別與物件怎麼組合，在不改動既有程式碼的前提下，組出更大、更有彈性的結構

6. [轉接器模式（Adapter）](/posts/adapter/)
7. [橋接模式（Bridge）](/posts/bridge/)
8. [組合模式（Composite）](/posts/composite/)
9. [裝飾器模式（Decorator）](/posts/decorator/)
10. [門面模式（Facade）](/posts/facade/)
11. [享元模式（Flyweight）](/posts/flyweight/)
12. [代理模式（Proxy）](/posts/proxy/)

### 模組三：行為型模式（Behavioral Patterns）

> 處理物件之間怎麼溝通、職責怎麼分配，讓演算法和流程可以替換、可以擴充

13. [責任鏈模式（Chain of Responsibility）](/posts/chain-of-responsibility/)
14. [命令模式（Command）](/posts/command/)
15. [迭代器模式（Iterator）](/posts/iterator/)
16. [中介者模式（Mediator）](/posts/mediator/)
17. [備忘錄模式（Memento）](/posts/memento/)
18. [觀察者模式（Observer）](/posts/observer/)
19. [狀態模式（State）](/posts/state/)
20. [策略模式（Strategy）](/posts/strategy/)
21. [樣板方法模式（Template Method）](/posts/template-method/)
22. [訪問者模式（Visitor）](/posts/visitor/)

## 讀之前的提醒

> 模式是用來溝通和解決問題的，不是用來收集的，看到一段程式碼就想套模式，往往比完全不懂模式更危險

- **先有痛，再有模式**：沒有遇到對應的問題，就不需要對應的解法，「不該用」的情況或要付的代價會寫在 When、現代 C# 或優缺點段落，套用之前先看一眼
- **套過頭也是壞味道**：只有一個實作、測試也不需要替換的抽象，是[猜測性通用](/posts/speculative-generality/)，只會轉手的包裝是[中間人](/posts/middle-man/)，看到就拆掉
- **名字比結構重要**：在 Code Review 說一句「這裡可以用 Strategy」，比畫一張完整的類別圖更有用，模式最大的價值是讓團隊有共同的詞彙
- **搭配 Code Smells 一起讀**：很多模式正好是某種壞味道的解藥，例如 Switch Statements 常常用 [Strategy](/posts/strategy/) 或 [State](/posts/state/) 解決，可以和 [用 5W1H 來探索 Code Smells](/posts/code-smells-5w1h/) 對照著看
