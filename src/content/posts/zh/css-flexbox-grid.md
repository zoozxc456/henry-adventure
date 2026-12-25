---
title: CSS 版面配置：Flexbox 與 Grid 的分工，以及最常踩的 min-width 陷阱
description: "Flexbox 與 Grid 到底該用哪一個？導覽列為什麼要用 space-between，卡片列表為什麼用 auto-fill 比寫死欄數好？子元素的文字撐破容器是怎麼發生的？這篇用一個已在瀏覽器實測的版面範例，整理兩者的分工與常見陷阱"
pubDate: 2026-12-21
tags: [css, layout, frontend]
series: frontend-browser
seriesOrder: 5
---

版面配置是 CSS 最常被寫得亂的部分：同樣的排版，有人用 float，有人用定位，有人用一堆 margin 硬湊，現在的主流工具只有兩個，Flexbox 與 Grid，它們各自解決的問題不同，搞清楚分工，大部分的版面都能用一兩行解決

這一篇的範例都在瀏覽器實際測過，數值來自 DevTools 的計算結果，不是憑印象寫的

## 分工：一維與二維

- **Flexbox 處理一維**：一列或一欄的排列，重點是元素之間如何分配空間，適合導覽列、按鈕群、表單的標籤與輸入框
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

## Grid：響應式卡片牆

```css
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
  gap: 1rem;
}
```

`repeat(auto-fill, minmax(16rem, 1fr))` 的意思是：盡量塞入每欄至少 16rem 寬的卡片，剩餘的空間平均分給每一欄，視窗變寬就多一欄，變窄就少一欄，不需要任何媒體查詢

在 1024px 寬的視窗中，四張卡片被排成三欄（`gridTemplateColumns` 的計算結果是三個值），符合 `minmax(16rem, 1fr)` 的計算，如果改成寫死 `repeat(3, 1fr)`，視窗變窄時就會擠壓到看不清楚，這是寫死欄數最常見的問題

`auto-fill` 與 `auto-fit` 的差別在於：卡片數量少於能放的欄數時，`auto-fill` 會保留空的欄位，`auto-fit` 則會把空欄收合，讓現有的卡片撐滿，卡片牆通常用 `auto-fill`，因為能讓卡片寬度在數量變化時保持一致

## 最常踩的陷阱：min-width 與文字撐破

Flexbox 的子元素預設的 `min-width` 是 `auto`，它不會小於內容的最小寬度，當子元素裡有長字串（例如一串沒有空白的網址），子元素會撐開，把整個版面推出容器：

```css
/* 會撐破容器：子元素不會縮小到比長字串還窄 */
.row { display: flex; }

/* 修正：允許子元素縮小，並讓文字可以換行或被截斷 */
.row > * { min-width: 0; }
.row > .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
```

Grid 也有類似的問題，`1fr` 等同於 `minmax(auto, 1fr)`，同樣會被內容撐開，要允許縮小時可以寫成 `minmax(0, 1fr)`

## 什麼時候不要用 Grid 或 Flexbox

這兩者都是版面工具，不應該用來取代語意化的 HTML，如果只是要把一段文字放在中間，`text-align: center` 就夠了，沒有必要建立一個 Flex 容器，另外，用 `order` 之類的屬性調整視覺順序時，螢幕閱讀器與鍵盤導覽仍然照 HTML 的順序走，兩者會對不上，應該讓 HTML 的順序就是閱讀順序，再用 CSS 微調位置

## 自我檢查

- 能說明 Flexbox 與 Grid 各自處理的是一維還是二維嗎
- 能寫出 `repeat(auto-fill, minmax(16rem, 1fr))` 並說明它的效果嗎
- 能解釋為什麼 Flexbox 子元素會因為長字串而撐破容器，以及怎麼修正嗎
- 能說明 `auto-fill` 與 `auto-fit` 在數量不足時的差別嗎
