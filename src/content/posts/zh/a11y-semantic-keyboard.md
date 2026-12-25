---
title: 無障礙入門：語意化 HTML、鍵盤操作與 focus 的可見性
description: "為什麼用 div 寫的按鈕對螢幕閱讀器與鍵盤使用者都是壞的？語意化 HTML 能省下多少 ARIA？自訂元件要怎麼補上鍵盤操作？這篇用一個可以在 jsdom 執行的範例，說明無障礙的基礎：先用對的元素，再補必要的互動"
pubDate: 2026-12-21
tags: [accessibility, html, frontend]
series: frontend-security-a11y
seriesOrder: 3
---

無障礙（accessibility）的常見誤解是它只跟視障使用者有關，實際上，它也涵蓋了只用鍵盤操作的人、暫時手受傷的人、在陽光下看螢幕的人，以及用語音控制的人，把網站做成無障礙，通常也會讓它的結構更清楚、更好測試

無障礙的第一步不是學 ARIA，而是**先用對的 HTML 元素**，瀏覽器已經為原生元素提供了角色、狀態與鍵盤操作，自己用 `div` 重做一次，就要補上所有這些東西

## 語意化：用對元素，就得到大部分的行為

下面兩種寫法在畫面上看起來一樣，但瀏覽器與螢幕閱讀器看到的完全不同：

```html
<!-- 不好：看起來是按鈕，但對輔助科技來說只是一段文字 -->
<div class="btn" onclick="remove()">刪除</div>

<!-- 好：原生按鈕自動有角色、可被 Tab 聚焦、Enter 與空白鍵會觸發 -->
<button type="button" class="btn" onclick="remove()">刪除</button>
```

原生的 `<button>` 免費提供了四樣東西：可以用 Tab 聚焦、按 Enter 或空白鍵會觸發點擊、螢幕閱讀器會報出「按鈕」的角色、用 `type` 屬性控制是否送出表單（沒寫時預設為 `submit`），`div` 要全部自己補，而且很容易漏掉其中一兩個

其他常見的對應：導覽用 `<nav>`，主要內容用 `<main>`，標題用 `<h1>` 到 `<h6>` 按層級排列，清單用 `<ul>` 或 `<ol>`，表單欄位搭配 `<label>`，這些元素讓螢幕閱讀器能快速跳到需要的區塊，使用者不必逐字聽完整頁

## 必要時才自己補互動

有些情況確實沒有合適的原生元素，例如自訂的選單或特殊的開關，這時候才需要自己補上角色與鍵盤操作，下面的函式示範了必要的最小集合：

```ts
export function makeKeyboardButton(el: HTMLElement, onActivate: () => void) {
  el.setAttribute('role', 'button')
  el.tabIndex = 0
  el.addEventListener('click', onActivate)
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onActivate()
    }
  })
}
```

三件事缺一不可：`role="button"` 讓輔助科技知道它是按鈕，`tabIndex = 0` 讓它能被 Tab 聚焦，鍵盤事件讓 Enter 與空白鍵能觸發，`e.preventDefault()` 避免空白鍵捲動頁面

測試中用 `<div>` 模擬自訂按鈕，確認兩種鍵盤操作都會觸發：

```ts
it('自訂的鍵盤按鈕可以用 Enter 與空白鍵觸發', () => {
  document.body.innerHTML = '<div id="fake">刪除</div>'
  const el = document.querySelector<HTMLElement>('#fake')!
  const fn = vi.fn()
  makeKeyboardButton(el, fn)
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
  expect(fn).toHaveBeenCalledTimes(2)
  expect(el.getAttribute('role')).toBe('button')
})
```

但這個測試只能證明寫對了這兩個按鍵，不能證明整個元件可用，真正的鍵盤測試要看 Tab 順序、焦點是否可見、有沒有陷入無法離開的狀態，能用原生按鈕就不要自己做，這是最省力也最穩定的做法

## focus 的可見性

鍵盤使用者靠焦點的位置知道自己在哪裡，如果 CSS 把 `:focus` 的外框拿掉（`outline: none`）卻沒有提供替代的樣式，鍵盤使用者就會迷路，正確做法是用 `:focus-visible` 提供清楚的樣式：

```css
button:focus-visible {
  outline: 3px solid #1a56db;
  outline-offset: 2px;
}
```

`:focus-visible` 由瀏覽器判斷何時需要顯示焦點，按鈕用鍵盤聚焦時會出現外框，用滑鼠點擊則不會，兼顧了美觀與可用性，文字輸入框則是用滑鼠點擊也會顯示

外框顏色要和頁面背景有足夠的對比，不要用 `currentColor`，白字按鈕放在白底頁面上時，外框會跟著變成白色而看不見，WCAG 2.2 的 AA 等級要求焦點可見（2.4.7）、外框對比至少 3:1（1.4.11），而且聚焦的元素不能被固定頁首之類的內容完全遮住（2.4.11），焦點外觀規範（2.4.13）對對比與面積有更細的要求，屬於 AAA 等級

## 跳過導覽連結

頁面的導覽列通常有很多連結，鍵盤使用者每次進入頁面都要按很多次 Tab 才能到主要內容，在頁面最前面放一個「跳到主要內容」的連結，平時隱藏、聚焦時才顯示，可以省下這些操作

## 常見陷阱

- **用 `div` 或 `span` 寫可點擊的元素，卻忘了鍵盤操作**：這是最常見的無障礙問題之一
- **`outline: none` 沒有替代樣式**：等於讓鍵盤使用者看不到焦點
- **`tabindex` 大於 0**：會打亂整個頁面的 Tab 順序，應該只用 0 或 -1
- **只靠顏色區分狀態**：紅色的錯誤與綠色的成功對色盲的人來說可能分不出來，應該搭配文字或圖示

## 自我檢查

- 能說明原生 `<button>` 相較於 `<div>` 免費提供了哪些行為嗎
- 能寫出自訂按鈕需要的最小鍵盤支援，並說明每一項的用途嗎
- 能解釋為什麼 `outline: none` 沒有替代樣式會造成問題嗎
- 能說出為什麼 `:focus-visible` 比 `:focus` 更適合設計焦點樣式嗎
