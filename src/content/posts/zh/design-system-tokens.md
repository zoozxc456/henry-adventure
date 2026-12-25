---
title: 設計系統的 Design Tokens：用 CSS 變數分層管理顏色、間距與深色模式
description: "顏色與間距散落在各處，改一次主色要全站搜尋？Design token 把數值分成基礎、語意與元件三層，CSS 變數如何讓深色模式只改語意層？這篇用一個已在瀏覽器實測的例子說明三層 token 的結構，以及為什麼元件不該直接使用基礎色"
pubDate: 2026-12-21
tags: [css, design-system, frontend]
series: frontend-browser
seriesOrder: 8
---

設計系統最常見的失控點是「數值」：同一個藍色在三十個檔案裡被寫成三種不同的十六進位碼，間距有 12px、14px 與 0.75rem 並存，要改主題時只能全站搜尋，Design tokens 的做法是把這些數值集中成一組有名字的變數，所有的元件只使用名字，不直接寫數值

在 CSS 中，最直接的實作是 custom properties（CSS 變數），這一篇用一個已在瀏覽器實測的例子，說明 token 怎麼分層，以及深色模式如何只靠改語意層完成

## 三層結構

Token 通常分成三層，每一層回答不同的問題：

1. **基礎層（primitive）**：這個色票叫什麼、它的數值是多少，例如 `--color-primitive-blue-600`，這一層不帶任何用途含義
2. **語意層（semantic）**：這個顏色用來做什麼，例如 `--color-action` 表示主要的互動元素，`--color-bg` 表示頁面背景
3. **元件層（component）**：特定元件用哪個語意，例如 `--button-bg: var(--color-action)` 表示按鈕的背景，這一層可選，小專案通常直接在元件中使用語意層

下面的 `tokens.css` 就是這個結構：

```css
:root {
  --color-primitive-blue-600: #1f5c8f;
  --color-primitive-paper-50: #f6f5ea;
  --color-primitive-ink-900: #17261f;
  --color-primitive-ink-950: #0f1a14;
  --color-bg: var(--color-primitive-paper-50);
  --color-text: var(--color-primitive-ink-900);
  --color-action: var(--color-primitive-blue-600);
  --color-on-action: var(--color-primitive-paper-50);
}

[data-theme="dark"] {
  --color-bg: var(--color-primitive-ink-950);
  --color-text: var(--color-primitive-paper-50);
}

.surface {
  background: var(--color-bg);
  color: var(--color-text);
}

/* 元件層：按鈕自己的 token 指向語意層 */
.action {
  --button-bg: var(--color-action);
  --button-text: var(--color-on-action);
  background: var(--button-bg);
  color: var(--button-text);
}
```

`:root` 定義基礎值與預設的語意對應，`[data-theme="dark"]` 只覆寫語意層的兩個變數，而 `.surface` 與 `.action` 這類元件樣式完全不需要知道有深色模式的存在

## 深色模式：只改語意層

這個結構的好處在於，深色模式不需要重寫任何元件，在瀏覽器中把 `data-theme` 設為 `dark`，語意層的值就會切換，所有使用 `var(--color-bg)` 的地方都會跟著變：

| 元素 | 亮色模式 | 深色模式 |
| --- | --- | --- |
| `.surface` 背景 | `rgb(246, 245, 234)` | `rgb(15, 26, 20)` |
| `.surface` 文字 | `rgb(23, 38, 31)` | `rgb(246, 245, 234)` |
| `.action` 背景 | `rgb(31, 92, 143)` | `rgb(31, 92, 143)`（不變） |
| `.action` 文字 | `rgb(246, 245, 234)` | `rgb(246, 245, 234)`（不變） |

測試中，`.action` 的背景沒有改變，因為它的語意變數 `--color-action` 沒有在深色模式中被覆寫；文字顏色則用獨立的 `--color-on-action`，它不在深色模式中被覆寫，所以文字維持淺色，如果文字改用 `--color-bg`，深色模式下會變成深色字配藍底，對比只有約 2.5:1，未達 WCAG AA 的 4.5:1，這說明了語意變數要依用途設計，切換主題後也要逐一檢查對比

切換主題的程式碼只需要改一個屬性：

```js
document.documentElement.dataset.theme = 'dark'
```

## 為什麼元件不該直接用基礎色

如果按鈕寫成 `background: var(--color-primitive-blue-600)`，之後要做深色模式時，你會發現按鈕的顏色不會跟著主題改變，而且你無法分辨這個藍色是「主要行動按鈕」還是「連結」，元件直接引用基礎層，等於把用途與數值綁死

基礎層的名稱應該描述「它是什麼」，語意層的名稱應該描述「它做什麼」，當品牌色更換時，只需要改基礎層的數值；當產品決定把「主要行動」改成另一個顏色時，只需要改語意層的對應

## 間距與字級也適用同一套邏輯

```css
:root {
  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-4: 1rem;
  --font-size-body: 1rem;
  --font-size-small: 0.875rem;
}
```

間距與字級同樣分成基礎值與語意名稱，例如 `--space-card-padding: var(--space-4)`，這讓整個系統的節奏可以集中調整，而不是逐一找 `padding: 14px` 這類散落的數字

## 工具與流程

Token 可以直接手寫成 CSS 變數，也可以用 JSON 或 YAML 作為來源，再用工具（例如 Style Dictionary）產生 CSS、Sass 或 Tailwind 的設定檔，選擇哪一種取決於團隊的規模：小型專案直接寫 CSS 變數就夠了，多平台共用同一套設計時，再引入來源檔與產生工具比較合理

## 常見陷阱

- **元件直接引用基礎層**：這會讓深色模式與主題切換失效，也讓用途無法追蹤
- **語意名稱綁定數值**：例如命名為 `--color-blue-button`，當按鈕改成其他顏色時，名稱就變成了謊言
- **深色模式用另一套元件樣式**：若每個元件都寫了 `.dark .btn { ... }`，語意層的好處就消失了，應該只改變數
- **忘了對比**：切換主題後要重新檢查文字與背景的對比度，尤其是 `.action` 這類用彩色背景的元件

## 自我檢查

- 能說明 primitive、semantic 與 component 三層各自回答的問題嗎
- 能寫出一組 `[data-theme="dark"]` 的覆寫，只改語意層而不動元件樣式嗎
- 能解釋為什麼元件不應該直接使用基礎層的顏色嗎
- 能判斷一個小專案是否需要引入來源檔與產生工具嗎
