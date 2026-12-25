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

除了 5W1H，多數文章還會補上三件事：**.NET 自己哪裡用了這個模式**，讓你知道它不是紙上談兵；**現代 C# 裡是不是過度設計**，很多模式在語言和框架進步之後，已經縮成一行程式碼；以及**相關模式**，因為模式之間常常長得很像，放在一起比較才分得清楚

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
- **名字比結構重要**：在 Code Review 說一句「這裡可以用 Strategy」，比畫一張完整的類別圖更有用，模式最大的價值是讓團隊有共同的詞彙
- **搭配 Code Smells 一起讀**：很多模式正好是某種壞味道的解藥，例如 Switch Statements 常常用 [Strategy](/posts/strategy/) 或 [State](/posts/state/) 解決，可以和 [用 5W1H 來探索 Code Smells](/posts/code-smells-5w1h/) 對照著看
