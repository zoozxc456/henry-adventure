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

## 系列目錄

### 模組一：臃腫者（The Bloaters）

> 因為體積過大或職責過多而產生的壞味道，最常見也最直觀

1. [過長方法（Long Method）](/posts/long-method/)
2. [巨大類別（Large Class）](/posts/large-class/)
3. [原始型別執念（Primitive Obsession）](/posts/primitive-obsession/)
4. [過長參數列表（Long Parameter List）](/posts/long-parameter-list/)
5. [資料泥團（Data Clumps）](/posts/data-clumps/)

### 模組二：物件導向的濫用者（The Object-Orientation Abusers）

> 違反封裝、繼承、多型等物件導向設計原則的壞味道

6. [Switch 陳述式（Switch Statements）](/posts/switch-statements/)
7. [暫時欄位（Temporary Field）](/posts/temporary-field/)
8. [拒絕的遺贈（Refused Bequest）](/posts/refused-bequest/)
9. [異曲同工的類別（Alternative Classes with Different Interfaces）](/posts/alternative-classes-with-different-interfaces/)
10. [不完整的程式庫類別（Incomplete Library Class）](/posts/incomplete-library-class/)

### 模組三：變更的妨礙者（The Change Preventers）

> 讓程式碼變得僵硬，一個小變更就得改很多地方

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

### 總結：建立持續改善的文化

> 回顧 23 種 Code Smells 的共通模式、把 5W1H 內化成日常的思考習慣、用靜態分析工具自動偵測，以及建立團隊 Code Review 與持續重構的文化，簡短的回顧收在[中間人](/posts/middle-man/)的最後
