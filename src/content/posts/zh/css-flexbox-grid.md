---
title: CSS 版面配置：Flexbox 與 Grid 的分工，以及最常踩的 min-width 陷阱
description: "Flexbox 與 Grid 到底該用哪一個？左側固定、右側填滿怎麼寫，flex: 1 是什麼意思？卡片列表為什麼用 auto-fill 比寫死欄數好？後台的頁首、側欄與內容怎麼切？子元素的文字撐破容器是怎麼發生的？這篇用在瀏覽器實測過的版面，整理兩者的分工、選擇方式與常見陷阱"
pubDate: 2026-12-21
tags: [css, layout, frontend]
series: frontend-browser
seriesOrder: 5
---

版面配置是 CSS 最常被寫得亂的部分：同樣的排版，有人用 float，有人用定位，有人用一堆 margin 硬湊，現在的主流工具只有兩個，Flexbox 與 Grid，它們各自解決的問題不同，搞清楚分工，大部分的版面都能用幾行解決

這一篇的範例都在瀏覽器實際測過，數值來自 DevTools 的計算結果，不是憑印象寫的

## 分工：一維與二維

- **Flexbox 處理一維**：一列或一欄的排列，重點是元素之間如何分配空間，適合導覽列、按鈕群、單獨一列的標籤與輸入框
- **Grid 處理二維**：列與欄同時存在，重點是定義版面的格線，適合卡片牆、後台的主要版面、需要對齊多列的內容

判斷的方式很簡單：如果你會想「這些東西要排成一排」，用 Flexbox；如果你會想「這些東西要對齊到幾欄幾列」，用 Grid，兩者也經常一起用，外層 Grid 切版面，內層 Flexbox 排元件

## Flexbox：導覽列

```css
.nav {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
}
```

```html
<nav class="nav">
  <span>Logo</span>
  <span>Menu</span>
</nav>
```

`justify-content: space-between` 把兩個子元素推到兩端，中間的空間平均分配，`align-items: center` 讓它們在交叉軸（垂直方向）置中，`gap` 則設定子元素之間的間距，取代以前用 `margin` 手動處理的寫法

測試中導覽列的 `display` 是 `flex`，`justify-content` 是 `space-between`，左側的 Logo 在畫面左邊 8px 處，右側的 Menu 貼齊容器的右邊緣，符合預期，位置會隨視窗寬度改變

## Flexbox：空間怎麼分配

`space-between` 只是把剩下的空間放在元素之間，要讓某個元素吃掉剩下的空間，例如左側選單固定、右側內容填滿，靠的是子元素的 `flex`：

```css
.layout {
  display: flex;
  gap: 1rem;
}
.sidebar { flex: 0 0 15rem; }           /* 不放大、不縮小，固定 15rem */
.content { flex: 1; min-width: 0; }     /* 吃掉剩下的全部空間 */
```

容器寬 800px 時，側欄是 240px，扣掉 16px 的間距，內容區得到剩下的 544px

`flex` 是三個屬性的縮寫，分配時依序回答三個問題：

- **`flex-basis`**：分配之前，這個元素先算多寬，`auto` 表示看 `width`，沒設就看內容
- **`flex-grow`**：還有剩餘空間時，它分幾份，`0` 表示不要
- **`flex-shrink`**：空間不夠時，它要不要縮，`0` 表示不縮

實際上只需要記住四種寫法，下表最後一欄是在 600px 的容器放兩個元素、寬度分別設為 100px 與 300px 的實測結果：

| 寫法 | 等於 | 行為 | 實測寬度 |
| --- | --- | --- | --- |
| 不寫 | `0 1 auto` | 不放大，不夠時會縮 | 100、300 |
| `flex: 1` | `1 1 0` | 忽略原本的寬度，全部空間平分 | 300、300 |
| `flex: auto` | `1 1 auto` | 保留原本的寬度，只平分剩下的 | 200、400 |
| `flex: none` | `0 0 auto` | 不放大也不縮小 | 100、300 |

要等寬用 `flex: 1`，要填滿剩餘空間也用 `flex: 1`，不准變形的元素（側欄、圖示、頭像）用 `flex: none` 或 `flex: 0 0 固定寬度`

`flex-shrink` 常被漏掉：它的預設值是 `1`，所以**只寫 `width: 240px` 並不保證是 240px**，在 600px 的容器裡，旁邊放一個 900px 寬的元素，側欄實測被壓到 126px，加上 `flex: none` 才會維持 240px

## Flexbox：換行

預設所有子元素會擠在同一排，不夠放也不換行，標籤、篩選條件這類數量不固定的內容要加 `flex-wrap`：

```css
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
```

放不下的標籤會移到下一排，`gap` 同時管左右與上下的間距，不必另外處理每排最後一個的 `margin`

要注意換行之後，每一排是各自分配空間的，用 `flex-wrap` 加 `flex: 1 1 16rem` 做卡片牆，在 900px 的容器放四張卡片，前三張各 289px，落到第二排的第四張卻撐滿 900px，每一排的欄要對齊時，就該換成下面的 Grid

## 最常踩的陷阱：min-width 與內容撐破

Flexbox 子元素的 `min-width` 預設是 `auto`，意思是不會縮得比內容的最小寬度還窄，所以就算 `flex-shrink` 是 `1`，遇到長網址、寬表格這類不能折行的內容，子元素還是會撐開，把整個版面推出容器，前面的 `.content` 若沒有 `min-width: 0`，裡面放一個 1000px 寬的表格，它就會變成 1000px，加上之後才會回到 544px

`min-width: 0` 只是允許子元素縮小，裡面的內容仍然會溢出，要再決定溢出的部分怎麼處理：

```css
/* 單行文字：截斷並顯示刪節號 */
.row { display: flex; }
.row > .title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 長網址：允許在任意位置斷行 */
.content { min-width: 0; overflow-wrap: anywhere; }

/* 寬表格：讓它在自己的外框裡橫向捲動 */
.table-wrap { overflow-x: auto; }
```

Flex 容器裡再放 Flex 容器時，從外到內每一層都要允許縮小，只改最裡面那一層沒有用

Grid 也有同樣的問題，`1fr` 等同於 `minmax(auto, 1fr)`，會被內容撐開，要允許縮小時寫成 `minmax(0, 1fr)`，下面的後台版面就是這樣寫的

## Grid：響應式卡片牆

```css
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
  gap: 1rem;
}
```

`repeat(auto-fill, minmax(16rem, 1fr))` 的意思是：盡量塞入每欄至少 16rem 寬的卡片，剩餘的空間平均分給每一欄，視窗變寬就多一欄，變窄就少一欄，不需要任何媒體查詢，它只管一列放幾欄，卡片內部的排版也要跟著寬度改變時，用下一篇的[容器查詢](/posts/css-container-queries-responsive/)

在 1024px 寬的視窗中，四張卡片被排成三欄（`gridTemplateColumns` 的計算結果是三個值），符合 `minmax(16rem, 1fr)` 的計算，如果改成寫死 `repeat(3, 1fr)`，視窗變窄時就會擠壓到看不清楚，這是寫死欄數最常見的問題

`auto-fill` 與 `auto-fit` 的差別在於：卡片數量少於能放的欄數時，`auto-fill` 會保留空的欄位，`auto-fit` 則會把空欄收合，讓現有的卡片撐滿，卡片牆通常用 `auto-fill`，因為能讓卡片寬度在數量變化時保持一致

## Grid：後台的二維版面

卡片牆只定義了欄，Grid 真正的長處是欄與列一起定義，後台常見的外框是頁首橫跨整個寬度，下面左邊是選單、右邊是內容，用 Flexbox 要包兩層容器才湊得出來，用 `grid-template-areas` 則可以直接把版面畫出來：

```html
<div class="admin">
  <header class="admin-header">
    <strong>後台</strong>
    <input class="search" type="search" aria-label="搜尋">
    <button type="button">登出</button>
  </header>
  <nav class="admin-nav" aria-label="主選單">選單</nav>
  <main class="admin-main">內容</main>
</div>
```

```css
* { box-sizing: border-box; }
body { margin: 0; }

/* 窄螢幕：單欄，由上而下 */
.admin {
  display: grid;
  grid-template-areas:
    "header"
    "nav"
    "main";
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto auto 1fr;
  min-height: 100dvh;
}

.admin-header { grid-area: header; display: flex; align-items: center; gap: 1rem; padding: 0.75rem 1rem; }
.admin-nav { grid-area: nav; padding: 1rem; }
.admin-main { grid-area: main; padding: 1rem; }

/* 頁首內部是一維的，用 Flexbox：搜尋框填滿剩下的空間 */
.search { flex: 1; min-width: 0; }

/* 寬螢幕：側欄加內容 */
@media (min-width: 60rem) {
  .admin {
    grid-template-areas:
      "header header"
      "nav    main";
    grid-template-columns: 15rem minmax(0, 1fr);
    grid-template-rows: auto 1fr;
  }
}
```

`grid-template-areas` 的每一個字串是一列，字串裡的每個名稱是一欄，同一個名稱連續出現就代表跨欄，子元素用 `grid-area` 指定自己屬於哪一區，換版面時只改容器這幾行，子元素完全不動

列的 `auto 1fr` 表示頁首依內容決定高度，剩下的高度全部給下面那一列，內容很少時選單與內容區也會延伸到底，1280px 寬的視窗實測，側欄是 240px、內容區 1040px，縮到 375px 時變成單欄，三塊都是 375px 寬

這就是前面說的搭配：外層用 Grid 切區塊，頁首裡面用 Flexbox 排元件

### 跨欄與跨列

不需要命名區域時，直接指定子元素要占幾格，例如四欄的統計區塊：

```css
.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1rem; }
.stats .wide { grid-column: span 2; }   /* 占兩欄 */
.stats .full { grid-column: 1 / -1; }   /* 從第一條格線到最後一條，占滿整列 */
```

`1 / -1` 只算得到 `grid-template-columns` 明確定義的欄，跨列用 `grid-row`，寫法相同

### 讓不同卡片的內容互相對齊

一排卡片裡，有的標題一行、有的兩行，下面的說明文字就會高低不齊，因為每張卡片各自排版，不知道隔壁的標題多高，`subgrid` 讓卡片直接使用外層的列：

```css
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
  gap: 1rem;
}
.card {
  display: grid;
  grid-row: span 3;            /* 標題、說明、按鈕各占一列 */
  grid-template-rows: subgrid; /* 列高由同一排的卡片共同決定 */
  gap: 0.5rem;
}
```

實測同一排兩張卡片，標題分別是一行與兩行，沒有用 `subgrid` 時說明文字的位置差了 19px，用了之後完全對齊，`span` 的數字要等於卡片裡的子元素數量，主流瀏覽器從 2023 年 9 月起都[支援 `subgrid`](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_grid_layout/Subgrid)

## 兩者都能做時怎麼選

| 版面 | 建議 | 理由 |
| --- | --- | --- |
| 導覽列、工具列 | Flexbox | 只有一排，寬度由內容決定 |
| 固定側欄加填滿的內容 | 都可以 | 只有左右兩塊用 Flexbox，還有頁首頁尾就用 Grid |
| 標籤列、篩選條件 | Flexbox 加 `flex-wrap` | 每個標籤寬度不同，不需要上下對齊 |
| 多列的標籤與輸入框 | Grid | 每一列的標籤欄要一樣寬 |
| 卡片牆 | Grid 的 `auto-fill` | 最後一排也要對齊上面的欄 |
| 後台外框 | Grid 的 `grid-template-areas` | 欄與列同時存在 |
| 卡片內容跨卡對齊 | Grid 的 `subgrid` | 列高要由整排卡片共同決定 |

猶豫時看換行後的樣子：**第二排需要和第一排的欄對齊就用 Grid，各排各的就用 Flexbox**，另一個線索是誰決定寬度，由內容決定用 Flexbox，由版面決定用 Grid

## 什麼時候不要用 Grid 或 Flexbox

這兩者都是版面工具，不應該用來取代語意化的 HTML，如果只是要把一段文字放在中間，`text-align: center` 就夠了，沒有必要建立一個 Flex 容器，另外，用 `order` 之類的屬性調整視覺順序時，螢幕閱讀器與鍵盤導覽仍然照 HTML 的順序走，兩者會對不上，`grid-template-areas` 同樣可以把區塊任意搬動，也有同樣的問題，應該讓 HTML 的順序就是閱讀順序，再用 CSS 微調位置

## 自我檢查

- 能說明 Flexbox 與 Grid 各自處理的是一維還是二維嗎
- 能寫出左側固定、右側填滿的版面，並說明 `flex: 1` 與 `flex: none` 的差別嗎
- 能寫出 `repeat(auto-fill, minmax(16rem, 1fr))` 並說明它的效果嗎
- 能解釋為什麼 Flexbox 子元素會因為長字串而撐破容器，以及怎麼修正嗎
- 能說明 `auto-fill` 與 `auto-fit` 在數量不足時的差別嗎
- 能用 `grid-template-areas` 寫出後台外框，並在窄螢幕改成單欄嗎
- 能判斷標籤列與卡片牆各自該用哪一個，並說出理由嗎
