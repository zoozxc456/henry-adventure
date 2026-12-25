---
title: 拒絕的遺贈（Refused Bequest）
description: "子類別繼承了父類別，卻把用不到的方法覆寫成丟例外，這個繼承關係就是一個謊言，用 5W1H 拆解 Refused Bequest，再用 C# 企鵝與鳥的例子修正繼承體系"
pubDate: 2026-06-07
tags: [code-smells, refactoring, csharp]
series: code-smells
seriesOrder: 9
---

## What：是什麼？

- **定義**：子類別繼承了父類別的方法和屬性，卻**不需要、不使用**，甚至**刻意覆寫成丟例外**或留空
- **核心問題**：要看拒絕的是什麼
  - **只是沒用到**某些繼承來的實作：子類別還是能替換父類別，通常很輕微，多半不必處理
  - **拒絕父類別的介面**（覆寫成丟例外或留空）：違反物件導向的**里氏替換原則**（Liskov Substitution Principle，LSP），沒辦法再安全地替換父類別，這才是要處理的情況

## Why：為什麼？

**為什麼會發生（成因）**

最根本的原因是**為了「程式碼複用」而濫用「繼承」**：只是想用父類別裡幾個方便的方法，就草率地建立繼承關係，但子類別和父類別之間其實不存在真正的「is-a」（是一種）關係

**為什麼必須重視**

1. **破壞繼承的契約**：繼承是很強烈的「is-a」承諾，宣告 `Penguin : Bird` 等於告訴全世界「企鵝是一種鳥」，如果 `Bird` 有 `Fly()`，`Penguin.Fly()` 卻丟出 `NotSupportedException`，這個繼承關係就是在說謊，誤導使用者，還會在執行期炸出意料外的錯誤
2. **造成混亂與誤解**：錯誤的繼承體系讓模型難以理解，經典例子是矩形與正方形問題：`Square` 繼承 `Rectangle` 之後，設定長寬會出現奇怪的副作用
3. **子類別背著不必要的包袱**：被迫繼承一堆用不到的方法和屬性，變得臃腫又不純粹
4. **維護困難**：父類別裡被拒絕的方法一旦改了，就算子類別沒用到，也可能冒出意想不到的編譯或執行問題

## When：何時處理？

- **警覺時機**：子類別覆寫了父類別的方法，內容卻是空的，或直接丟 `NotImplementedException`、`NotSupportedException`
- **行動訊號**：
  - 子類別只用了繼承下來的一小部分功能
  - 在子類別裡得用一些 hack 來「關掉」或「繞過」父類別的行為

## Where：從哪裡下手？

- **任何有繼承關係的類別體系**（`class Subclass : Superclass`）
- 特別留意那些看起來「不太對勁」的繼承，例如 `Dog` 繼承 `Chair`，只因為兩者都有四條腿

## Who：誰該負責？

**每一位開發者**，寫下 `class A : B` 之前，先問自己是真的「是一種」，還是只想借用幾個方法，後者用組合就好

## How：如何解決？

核心思想是**打破不正確的繼承關係，改用更合適的方式複用程式碼**

1. **主要手段：以委派取代繼承（Replace Inheritance with Delegation）**
   最常用的解法，不要讓子類別「是」一個父類別，而是讓它「擁有」一個想複用的類別實例，需要那個功能時把請求**委派**過去，這就是組合
2. **繼承合理但父類別太胖：下移方法、下移欄位（Push Down Method / Push Down Field）**
   子類別和父類別確實是「is-a」，只是父類別放了不是大家都有的成員，這時新增一個子類別，把那些成員往下移過去，父類別只留真正共通的部分
3. **同樣的情況，也可以往上抽：提煉父類別（Extract Superclass）**
   把真正共通的部分抽到一個更精簡的新父類別，讓原本的父類別和子類別都繼承它，形成更合理的層次

**何時可以忽略**

- **只是沒用到幾個成員**：`ControllerBase`、`DbContext` 這類框架基底類別提供很多功能，用不到其中一部分很正常，子類別還是能替換父類別
- **契約本來就允許不支援**：`Stream` 有 `CanSeek`、`CanWrite` 讓呼叫端先問，不能搜尋的串流在 `Seek` 丟 `NotSupportedException`，是約定好的行為

## 實戰：不會飛的企鵝

鳥類百科 App 要建立一套描述各種鳥的類別體系，一開始的 `Bird` 假設所有鳥都會飛

### 重構前

```cs
// 父類別假設所有鳥都會飛
public abstract class Bird
{
    public string Name { get; protected set; }

    public void Chirp() => Console.WriteLine($"{Name} is chirping...");

    public abstract void Fly(); // 強迫每個子類別實作飛行
}

public class Sparrow : Bird
{
    public Sparrow() { Name = "Sparrow"; }

    public override void Fly() => Console.WriteLine("Sparrow is flying high in the sky!");
}

public class Penguin : Bird
{
    public Penguin() { Name = "Penguin"; }

    // 為了滿足父類別的契約，被迫實作一個做不到的方法
    public override void Fly() => throw new NotSupportedException("Penguins can't fly!");

    public void Swim() => Console.WriteLine("Penguin is swimming gracefully.");
}
```

呼叫端只拿到 `Bird`，完全無法預料哪一隻會炸：

```cs
foreach (var bird in birds)
{
    bird.Fly(); // 輪到 Penguin 就丟出 NotSupportedException
}
```

### 問題點

- **違反 LSP**：在任何期望 `Bird` 的地方，都沒辦法安全地換成 `Penguin`
- **繼承體系在說謊**：「企鵝是一種鳥」沒錯，但這個模型同時暗示「企鵝是一種會飛的鳥」，這就錯了
- **意料外的錯誤**：呼叫端很難想到一個看起來正常的方法呼叫，會突然丟出例外
- **子類別的介面被污染**：`Penguin` 被迫實作一個對它毫無意義的方法

### 重構後

企鵝「是」一種鳥，問題出在父類別定義得太強勢，所以這裡不改用委派，而是用 **Push Down Method** 直接修正繼承鏈：「飛行」不是所有鳥的共通行為，就另外建立 `FlyingBird` 這一層，把 `Fly` 從 `Bird` 往下移過去

**步驟 1：讓 `Bird` 只保留真正共通的特性，並新增中間層**

```cs
public abstract class Bird
{
    public string Name { get; protected set; }

    public void Chirp() => Console.WriteLine($"{Name} is chirping...");
}

// 專門定義「飛行」契約的中間層
public abstract class FlyingBird : Bird
{
    public abstract void Fly();
}
```

**步驟 2：讓每個類別繼承正確的父類別**

```cs
// 麻雀是會飛的鳥
public class Sparrow : FlyingBird
{
    public Sparrow() { Name = "Sparrow"; }

    public override void Fly() => Console.WriteLine("Sparrow is flying high in the sky!");
}

// 企鵝是鳥，但不是會飛的鳥
public class Penguin : Bird
{
    public Penguin() { Name = "Penguin"; }

    public void Swim() => Console.WriteLine("Penguin is swimming gracefully.");
}
```

要讓鳥飛的程式碼，現在直接要求 `FlyingBird`，編譯器就會把企鵝擋在門外：

```cs
public void LetThemFly(IEnumerable<FlyingBird> birds)
{
    foreach (var bird in birds) bird.Fly();
}
```

### 重構後的好處

- **模型準確，符合 LSP**：`Sparrow` 可以安全地當成 `FlyingBird` 或 `Bird`，`Penguin` 可以安全地當成 `Bird`，不再有執行期錯誤
- **程式碼誠實**：`Penguin` 的介面只包含它真正有的行為
- **消除執行期例外**：不該存在的 `Fly` 拿掉了，`NotSupportedException` 的風險也從根本消失
- **設計更穩固**：之後要加鴕鳥，直接繼承 `Bird` 就好，不用再煩惱 `Fly` 該怎麼辦

## 在 .NET 專案裡

- **繼承 `List<T>` 是最常見的例子**：`class OrderLines : List<OrderLine>` 會把 `Clear`、`Insert` 全部公開出去，而且 `Add` 不是 `virtual`，想在加入時檢查規則也攔不住，改成內部持有一個 `List<OrderLine>`，只公開自己的 `Add` 和一個 `IReadOnlyList<OrderLine>`
- **一個類別有好幾種能力**：C# 只能繼承一個類別，鴨子會飛又會游泳，`FlyingBird` 這種中間層就不夠用，改成 `IFlyable`、`ISwimmable` 兩個小介面，需要哪種能力就實作哪一個
- **介面一樣會被拒絕**：只能讀的 Repository 被迫實作 `Save`，只好丟 `NotSupportedException`，解法是把介面拆成讀和寫兩個，.NET 自己也有這個例子，`List<T>.AsReadOnly()` 的結果可以轉成 `IList<T>`，呼叫 `Add` 卻會丟例外，所以只需要讀取的參數，型別就寫 `IReadOnlyList<T>`
