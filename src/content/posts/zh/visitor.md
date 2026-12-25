---
title: 訪問者模式（Visitor）
description: "運算式樹要加「計算」、「輸出字串」、「最佳化」三種操作，每加一種就得改所有節點類別，用 5W1H 拆解 Visitor：把操作搬出節點，再看 C# 的 switch 模式比對怎麼讓它在多數場合變成多餘"
pubDate: 2026-06-07
tags: [design-patterns, csharp, behavioral]
series: design-patterns
seriesOrder: 23
---

Visitor 是本系列 22 個模式裡最燒腦的一個，也是最常被說「現代語言不需要」的一個，它確實有它的位置：在一個穩定的類別階層上，新增很多種操作，又不想每次都改階層裡的每個類別，.NET 的 `ExpressionVisitor` 就是最真實的案例，這篇先看問題，再誠實地說 C# 的模式比對如何改變了答案

## What：是什麼？

- **定義**：一種行為型模式，把對一個物件結構裡各個元素的操作，抽出來放進一個獨立的物件（Visitor），讓你可以在不改變元素類別的前提下，定義新的操作
- **核心本質**：用「雙重分派」（Double Dispatch）解決一個問題：呼叫哪個方法，同時取決於 Visitor 的型別，和被訪問元素的型別，C# 的方法多載只看編譯期型別，所以元素要自己呼叫 `visitor.Visit(this)`，讓 `this` 的真實型別在編譯期就確定
- **四個角色**：Visitor（為每種元素宣告一個 `Visit` 方法）、Concrete Visitor（一種操作）、Element（宣告 `Accept(visitor)`）、Concrete Element（呼叫 `visitor.Visit(this)`）

<figure class="diagram" tabindex="0">
  <img src="/diagrams/visitor/participants.svg" alt="Visitor 類別圖：IExpr 宣告 Accept，NumberExpr 與 AddExpr 實作它並呼叫 visitor.Visit(this)，IExprVisitor 宣告對每種節點的 Visit，EvaluateVisitor 與 PrintVisitor 實作它" width="600" height="304" loading="lazy" decoding="async">
  <figcaption>元素用 Accept 把自己交給 Visitor，Visitor 依元素的真實型別進入對應的 Visit</figcaption>
</figure>

## Why：為什麼？

**為什麼會發生（成因）**

- **類別階層穩定，操作卻一直增加**：運算式的節點種類固定（數字、加法、乘法），但要對它做的事越來越多：計算、輸出、最佳化、型別檢查
- **把操作寫在節點類別裡**：每個節點類別都有 `Evaluate()`、`Print()`、`Optimize()`

**為什麼是個問題（壞處）**

- **節點類別越來越肥**：一個 `AddExpr` 同時負責計算、輸出、最佳化
- **新增一種操作要改所有節點**：違反開放封閉原則
- **相關的邏輯被切散**：「輸出」這件事的程式碼分散在每個節點類別裡，想讀懂它得開所有檔案

**為什麼要用 Visitor**

- **新增操作不改節點**：新寫一個 Visitor 類別就好
- **同一種操作的邏輯集中在一個類別裡**
- **Visitor 可以累積狀態**：走訪的過程中，記錄計數、收集結果

## When：何時使用？

- **有一個複雜、穩定的物件結構**（通常是樹），包含很多不同類型的節點
- **需要對這個結構做很多種不同、彼此無關的操作**
- **結構很少新增節點類型，但常常新增操作**
- **不該使用**：節點類型常常增加，Visitor 的介面每加一種節點就要改，所有 Visitor 都得跟著補

## Where：從哪裡下手？

- **語法樹與運算式樹**：編譯器、規則引擎、查詢解析器
- **文件結構**：HTML、Markdown、AST 的轉換與輸出
- **同一份資料要輸出成多種格式**：報表輸出成 PDF、Excel、HTML

## Who：誰該負責？

**寫解析器、編譯器、規則引擎的開發者**最有機會真的需要它，**一般的業務系統開發者**看到有人想引入時，先問節點類型會不會一直增加

## How：如何實作？

1. **確認結構穩定**：節點類型是不是固定的
2. **在 Visitor 介面為每種節點宣告一個 `Visit` 方法**
3. **每個節點實作 `Accept`**：呼叫 `visitor.Visit(this)`，這一步就是雙重分派
4. **每種操作寫一個 Visitor**

## 實戰：簡單的運算式

節點只有數字、加法、乘法三種，要對它做的操作有「計算結果」和「輸出成字串」

### 使用前：操作寫在節點裡

```cs
public interface IExpr
{
    double Evaluate();
    string Print();
    // 再加一個 Optimize()、Validate()……每個節點都要實作
}

public class NumberExpr(double value) : IExpr
{
    public double Evaluate() => value;
    public string Print() => value.ToString();
}

public class AddExpr(IExpr left, IExpr right) : IExpr
{
    public double Evaluate() => left.Evaluate() + right.Evaluate();
    public string Print() => $"({left.Print()} + {right.Print()})";
}
```

### 問題點

- **每一種新操作，每個節點都要改**
- **「輸出」的邏輯分散在每個節點類別裡**

### 使用後：每種操作一個 Visitor

**步驟 1：Visitor 介面與節點的 Accept**

```cs
public interface IExprVisitor<T>
{
    T Visit(NumberExpr expr);
    T Visit(AddExpr expr);
    T Visit(MultiplyExpr expr);
}

public interface IExpr
{
    T Accept<T>(IExprVisitor<T> visitor);
}

public record NumberExpr(double Value) : IExpr
{
    public T Accept<T>(IExprVisitor<T> visitor) => visitor.Visit(this);   // 雙重分派的關鍵
}

public record AddExpr(IExpr Left, IExpr Right) : IExpr
{
    public T Accept<T>(IExprVisitor<T> visitor) => visitor.Visit(this);
}

public record MultiplyExpr(IExpr Left, IExpr Right) : IExpr
{
    public T Accept<T>(IExprVisitor<T> visitor) => visitor.Visit(this);
}
```

**步驟 2：每種操作一個 Visitor**

```cs
public class EvaluateVisitor : IExprVisitor<double>
{
    public double Visit(NumberExpr e) => e.Value;
    public double Visit(AddExpr e) => e.Left.Accept(this) + e.Right.Accept(this);
    public double Visit(MultiplyExpr e) => e.Left.Accept(this) * e.Right.Accept(this);
}

public class PrintVisitor : IExprVisitor<string>
{
    public string Visit(NumberExpr e) => e.Value.ToString();
    public string Visit(AddExpr e) => $"({e.Left.Accept(this)} + {e.Right.Accept(this)})";
    public string Visit(MultiplyExpr e) => $"({e.Left.Accept(this)} * {e.Right.Accept(this)})";
}

IExpr expr = new AddExpr(new NumberExpr(2), new MultiplyExpr(new NumberExpr(3), new NumberExpr(4)));
Console.WriteLine(expr.Accept(new PrintVisitor()));      // (2 + (3 * 4))
Console.WriteLine(expr.Accept(new EvaluateVisitor()));   // 14
```

再加一個「最佳化」操作，只要新寫一個 `OptimizeVisitor`，三個節點類別都不用動

## 代價：節點類型一增加就全面崩潰

現在業務要新增一種「減法」節點，會發生什麼事：

- `IExprVisitor<T>` 要加一個 `Visit(SubtractExpr)`
- `EvaluateVisitor`、`PrintVisitor`、未來的每一個 Visitor 都要補上實作，否則編譯失敗

Visitor 把「新增操作」變容易，同時把「新增節點」變困難，這剛好是物件導向多型的相反方向，所以**使用前要先確定結構穩定**，這也是它最常被誤用的原因

## .NET 裡的 Visitor

- **`System.Linq.Expressions.ExpressionVisitor`**：最重要的真實案例，LINQ 運算式樹的節點種類固定（二元運算、方法呼叫、成員存取……），EF Core 要把 `Where(x => x.Price > 100)` 翻成 SQL，就是寫一個 Visitor 走訪運算式樹，覆寫 `VisitBinary`、`VisitMember` 這些方法，你自己也能用它改寫運算式，例如自動加上租戶條件
- **Roslyn 的 `CSharpSyntaxWalker` 與 `CSharpSyntaxRewriter`**：寫分析器和程式碼修正時走訪語法樹

```cs
public class ConstantCounter : ExpressionVisitor
{
    public int Count { get; private set; }

    protected override Expression VisitConstant(ConstantExpression node)
    {
        Count++;
        return base.VisitConstant(node);
    }
}

Expression<Func<Order, bool>> filter = o => o.Total > 1000 && o.Status == OrderStatus.Paid;
var counter = new ConstantCounter();
counter.Visit(filter);
Console.WriteLine(counter.Count);   // 2
```

## 現代 C#：switch 模式比對讓多數 Visitor 變成多餘

C# 的 `switch` 運算式加 `record`，可以直接寫出一樣的東西：

```cs
public abstract record Expr;
public sealed record Number(double Value) : Expr;
public sealed record Add(Expr Left, Expr Right) : Expr;
public sealed record Multiply(Expr Left, Expr Right) : Expr;

public static class ExprOps
{
    public static double Evaluate(Expr e) => e switch
    {
        Number n => n.Value,
        Add a => Evaluate(a.Left) + Evaluate(a.Right),
        Multiply m => Evaluate(m.Left) * Evaluate(m.Right),
        _ => throw new NotSupportedException(e.GetType().Name),
    };

    public static string Print(Expr e) => e switch
    {
        Number n => n.Value.ToString(),
        Add a => $"({Print(a.Left)} + {Print(a.Right)})",
        Multiply m => $"({Print(m.Left)} * {Print(m.Right)})",
        _ => throw new NotSupportedException(e.GetType().Name),
    };
}
```

- **不需要 `Accept`、不需要 Visitor 介面**：節點類別只是純資料
- **新增操作，加一個靜態方法就好**：和 Visitor 一樣容易
- **新增節點時，C# 14（.NET 10）和更早的編譯器幫不上忙**：就算基底是 `abstract`、子類別全部 `sealed`，編譯器也不認得分支已經列齊，不寫 `_` 會一直有 CS8509 警告，像上面寫了 `_`，遺漏的節點就變成執行期例外，要靠測試補
- **C# 15（.NET 11）起可以宣告封閉階層**：把基底改成 `public closed record class Expr;`（`closed` 隱含 `abstract`，不必再寫），`switch` 列齊所有直接子類別就不需要 `_`，之後新增節點卻漏了分支，編譯器會警告，TypeScript 的[判別聯合加 `never` 檢查](/posts/ts-narrowing-unions/)也是同一個用途
- **代價**：沒有 Visitor 的結構約束，每個操作自己決定怎麼走訪，也沒有地方統一累積走訪的狀態

所以建議：**自己的領域模型，優先用 switch 模式比對**；**要處理 .NET 已經提供的樹（運算式樹、Roslyn 語法樹）時，直接用框架給的 Visitor 基底類別**；只有在寫自己的編譯器、解析器這類真正需要的場合，才自己設計 Visitor 介面

## 導入與測試

- **一次搬一種操作**：先替節點加上 `Accept`，把 `Print()` 搬成 `PrintVisitor`，`Evaluate()` 暫時留在節點裡，用同一批運算式比對新舊輸出，一致了再刪掉舊方法
- **`switch` 版本要防漏**：寫了 `_` 之後，漏掉的節點要執行到才知道，在測試裡用反射列出 `Expr` 的所有子類別，確認每一種都有對應的案例，新增節點卻忘了補就會失敗
- **會累積狀態的 Visitor 用完就丟**：`ConstantCounter` 的 `Count` 不會自己歸零，拿同一個實例走第二棵樹會接著加，給多個請求共用還會互相干擾，每次走訪都 `new` 一個
- **樹來自使用者輸入時要限制深度**：不管是 `Accept` 還是 `switch` 都是遞迴，太深會堆疊溢位，`try/catch` 攔不住，在解析階段就要擋下

## 優缺點

- **開放封閉**：新增操作不改節點類別
- **單一職責**：同一種操作的邏輯集中在一個 Visitor
- **可以累積狀態**
- **新增節點類型很痛**：所有 Visitor 都要跟著改
- **破壞封裝**：Visitor 需要讀取節點的內部資料，節點往往得公開更多東西
- **雙重分派很難理解**：初學者常常搞不懂 `Accept` 和 `Visit` 為什麼要來回一次

## 相關模式

- **[迭代器（Iterator）](/posts/iterator/)**：Iterator 負責依序走到每個元素，Visitor 負責對每種元素做什麼，兩者常搭配使用
- **[組合（Composite）](/posts/composite/)**：Visitor 最常見的作用對象就是 Composite 樹，在樹上加操作而不改節點
- **[策略（Strategy）](/posts/strategy/)**：Strategy 是替換整個演算法，Visitor 是依元素型別分派的一組操作
- **[命令（Command）](/posts/command/)**：Visitor 可以看作一個作用於整個結構的 Command
