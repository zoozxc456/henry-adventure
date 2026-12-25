---
title: 設計系統的 Design Tokens：用 CSS 變數分層管理顏色、間距與深色模式
description: "顏色與間距散落在各處，改一次主色要全站搜尋？Design token 把數值分成基礎、語意與元件三層，CSS 變數如何讓深色模式只改語意層？怎麼跟隨系統偏好、記住使用者的選擇，又不在載入時閃一下？這篇用一個已在瀏覽器實測的例子說明三層 token 的結構，以及為什麼元件不該直接使用基礎色"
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
  color-scheme: dark; /* 讓瀏覽器原生的控制項也換成深色 */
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

`:root` 定義基礎值與預設的語意對應，`[data-theme="dark"]` 覆寫語意層的兩個變數，而 `.surface` 與 `.action` 這類元件樣式完全不需要知道有深色模式的存在

## 深色模式：只改語意層

這個結構的好處在於，深色模式不需要重寫任何元件，在瀏覽器中把 `data-theme` 設為 `dark`，語意層的值就會切換，所有使用 `var(--color-bg)` 的地方都會跟著變：

| 元素 | 亮色模式 | 深色模式 |
| --- | --- | --- |
| `.surface` 背景 | `rgb(246, 245, 234)` | `rgb(15, 26, 20)` |
| `.surface` 文字 | `rgb(23, 38, 31)` | `rgb(246, 245, 234)` |
| `.action` 背景 | `rgb(31, 92, 143)` | `rgb(31, 92, 143)`（不變） |
| `.action` 文字 | `rgb(246, 245, 234)` | `rgb(246, 245, 234)`（不變） |

測試中，`.action` 的背景沒有改變，因為它的語意變數 `--color-action` 沒有在深色模式中被覆寫；文字顏色則用獨立的 `--color-on-action`，它不在深色模式中被覆寫，所以文字維持淺色，如果文字改用 `--color-bg`，深色模式下會變成深色字配藍底，對比只有約 2.5:1，未達 WCAG AA 的 4.5:1，這說明了語意變數要依用途設計，切換主題後也要逐一檢查對比

`color-scheme: dark` 處理的是自訂變數管不到的部分：捲軸、下拉選單、日期欄位這些由瀏覽器繪製的控制項，少了這一行，它們在深色頁面裡仍然是亮的，實測加上之後，日期欄位的預設背景從白色變成 `rgb(59, 59, 59)`，不必逐一覆寫樣式

切換主題只需要改一個屬性：

```js
document.documentElement.dataset.theme = 'dark'
```

## 記住選擇、跟隨系統，並避免載入時閃爍

只改屬性的話，重新整理就會回到亮色，真正上線還要處理三件事：沒有選過的人跟隨系統偏好、選過的人記住選擇、而且在畫面第一次出現之前就決定好

第三件最容易漏掉，如果等到應用程式的 JavaScript 載入才設定主題，深色模式的使用者會先看到一瞬間的亮色，用延遲載入的腳本實測，背景確實先是 `rgb(246, 245, 234)`，才變成 `rgb(15, 26, 20)`，解法是在 `<head>` 裡、樣式表之前放一小段內嵌腳本：

```html
<script>
  (() => {
    let theme = null
    try {
      theme = localStorage.getItem('theme')
    } catch {}
    if (theme !== 'light' && theme !== 'dark') {
      theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    document.documentElement.dataset.theme = theme
  })()
</script>
<link rel="stylesheet" href="/tokens.css">
```

它必須是傳統的內嵌腳本，不能加 `type="module"`，因為 [module 會延後到解析完才執行](/posts/browser-rendering-pipeline/)，加上這段之後，第一個畫格就是正確的顏色

切換的部分放在一般的程式碼裡，提供亮色、深色與跟隨系統三個選項：

```js
// theme.js
const systemDark = matchMedia('(prefers-color-scheme: dark)')

function savedTheme() {
  try {
    const value = localStorage.getItem('theme')
    return value === 'light' || value === 'dark' ? value : null
  } catch {
    return null
  }
}

function applyTheme() {
  document.documentElement.dataset.theme = savedTheme() ?? (systemDark.matches ? 'dark' : 'light')
}

export function setTheme(choice) { // 'light'、'dark' 或 'system'
  try {
    if (choice === 'system') localStorage.removeItem('theme')
    else localStorage.setItem('theme', choice)
  } catch {}
  applyTheme()
}

systemDark.addEventListener('change', applyTheme) // 使用者改了系統設定
window.addEventListener('storage', applyTheme) // 使用者在其他分頁改了主題
```

「跟隨系統」是把紀錄刪掉，而不是存下當時的結果，否則系統晚上自動切成深色時，網站不會跟著變，`storage` 事件的行為見[瀏覽器儲存機制](/posts/browser-storage/)

### 伺服器渲染時用 Cookie

伺服器讀不到 localStorage，但讀得到 Cookie，把偏好改存在 Cookie，伺服器就能直接輸出帶有 `data-theme` 的 `<html>`，在 Nuxt 裡是這樣：

```vue
<!-- app.vue -->
<script setup lang="ts">
const theme = useCookie<'light' | 'dark' | undefined>('theme', {
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
})
useHead({ htmlAttrs: { 'data-theme': theme } })
</script>
```

帶著 `theme=dark` 的請求，伺服器輸出的就是 `<html data-theme="dark">`，第一次來的訪客還沒有 Cookie，伺服器也不知道系統偏好，所以仍然需要 `<head>` 裡的腳本，只是改成「沒有 `data-theme` 才依系統偏好設定」，另外，頁面若是預先產生或放在 CDN 共用快取，所有人拿到的 HTML 都一樣，就不能用 Cookie 決定，要回到前面的腳本做法

### 內嵌腳本與 CSP

網站若設定了 `script-src 'self'` 這類 CSP，內嵌腳本會被擋下，主題退回閃爍的狀態，主控台會出現違規訊息，每次由伺服器產生的頁面替它加上 nonce，靜態頁面則在 CSP 加入這段腳本的 hash，不要為了它開放 `'unsafe-inline'`，做法見 [XSS 與 CSP](/posts/xss-csp/)，腳本內容改一個空白，hash 就要重算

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

## 舊專案怎麼換成 token

回到開頭的情況，三十個檔案各寫各的色碼，不要一次全部改掉，畫面同時變動太多，出了問題分不清是哪一處，照下面的順序，每一步都可以單獨上線：

1. **盤點**：列出目前用到的色碼與次數，`rgb()` 與 `hsl()` 的寫法再另外搜尋一次

   ```bash
   grep -rhoiE '#[0-9a-f]{3,8}\b' src --include='*.css' --include='*.vue' \
     | tr 'A-F' 'a-f' | sort | uniq -c | sort -rn
   ```

2. **合併近似值**：`#1f5c8f` 用了幾十次、`#1e5b8e` 只出現一次，後者多半是取色時的誤差，併到前者，看得出差別的就保留，並請設計師確認，這一步只決定對照表，還不改程式
3. **先建語意層**：把留下來的顏色定義成基礎層，再依用途命名語意變數，數值與現在的畫面相同，所以加進去不會有任何變化
4. **逐元件替換**：一次改一個元件，合併前後各截一張圖比對，可以用 [Playwright](/posts/playwright-e2e/) 的 `toHaveScreenshot()` 自動比對，同一個色碼在不同地方可能是不同用途，要依用途換成對應的語意變數，不能用全站取代
5. **禁止新增**：沒有這一步，寫死的色碼很快又會長回來，Stylelint 的 [`color-no-hex`](https://stylelint.io/user-guide/rules/color-no-hex/) 規則可以擋下，只對定義 token 的檔案放行

   ```json
   {
     "rules": { "color-no-hex": true },
     "overrides": [
       { "files": ["**/tokens.css"], "rules": { "color-no-hex": null } }
     ]
   }
   ```

要檢查 `.vue` 檔裡的樣式，需要再搭配社群的設定，例如 [`stylelint-config-html`](https://www.npmjs.com/package/stylelint-config-html)，既有的違規還很多時，可以先只對改完的資料夾啟用，或用 Stylelint 的 [`--suppress`](https://stylelint.io/user-guide/suppressions/)把既有問題記錄下來，只讓新增的違規失敗，這個功能在 2026 年 12 月仍標示為實驗性

深色模式放在最後做，等元件都改用語意變數之後，才會是「只改語意層」這麼簡單

## 工具與流程

Token 可以直接手寫成 CSS 變數，也可以用 JSON 或 YAML 作為來源，再用工具（例如 Style Dictionary）產生 CSS、Sass 或 Tailwind 的設定檔，選擇哪一種取決於團隊的規模：小型專案直接寫 CSS 變數就夠了，多平台共用同一套設計時，再引入來源檔與產生工具比較合理

## 常見陷阱

- **元件直接引用基礎層**：這會讓深色模式與主題切換失效，也讓用途無法追蹤
- **語意名稱綁定數值**：例如命名為 `--color-blue-button`，當按鈕改成其他顏色時，名稱就變成了謊言
- **深色模式用另一套元件樣式**：若每個元件都寫了 `.dark .btn { ... }`，語意層的好處就消失了，應該只改變數
- **等應用程式載入才設定主題**：深色模式的使用者會先看到亮色閃一下，要在 `<head>` 的內嵌腳本或伺服器輸出時就決定
- **忘了對比**：切換主題後要重新檢查文字與背景的對比度，尤其是 `.action` 這類用彩色背景的元件

## 自我檢查

- 能說明 primitive、semantic 與 component 三層各自回答的問題嗎
- 能寫出一組 `[data-theme="dark"]` 的覆寫，只改語意層而不動元件樣式嗎
- 能解釋為什麼元件不應該直接使用基礎層的顏色嗎
- 能說明為什麼設定主題的腳本要放在 `<head>`，而且不能用 `type="module"` 嗎
- 能說出舊專案換成 token 的順序，以及最後為什麼要加 lint 規則嗎
- 能判斷一個小專案是否需要引入來源檔與產生工具嗎
