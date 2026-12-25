---
title: 無障礙的進階：ARIA 狀態、對話框的焦點管理與動態內容的通知
description: "對話框打開時焦點該去哪裡？關閉後又該回到哪裡？展開的選單要怎麼告訴螢幕閱讀器它的狀態？這篇用可以測試的範例，說明 ARIA 狀態屬性、焦點陷阱與 live region 的用法，並提醒第一條 ARIA 規則：能用原生元素就不要用 ARIA"
pubDate: 2026-12-21
tags: [accessibility, aria, frontend]
series: frontend-security-a11y
seriesOrder: 4
---

語意化 HTML 解決了大部分的角色問題，但動態的互動仍然需要額外的資訊：對話框是否打開、選單是否展開、保存成功的訊息要不要通知使用者，這些狀態要靠 ARIA（Accessible Rich Internet Applications）屬性告訴輔助科技，而焦點的位置則要靠程式碼管理

這一篇延續上一篇的概念，處理三件更進階的事：ARIA 狀態、對話框的焦點管理，以及動態訊息的通知，範例都可以在 jsdom 中執行

## 第一條規則：能用原生元素就不要用 ARIA

W3C《Using ARIA》的第一條規則是：**如果原生的 HTML 能做到，就不要用 ARIA**，`<button>` 已經是按鈕，加上 `role="button"` 是多餘的；`<dialog>` 已經有對話框的語意，只有在原生元素不適合時才需要自己做

ARIA 是補充，不是替代，它只會改變輔助科技看到的資訊，不會改變行為，所以你寫了 `aria-expanded="true"` 之後，還是要自己實作展開與收合的邏輯

## ARIA 狀態：讓螢幕閱讀器知道現在的狀態

一個可展開的選單，除了視覺上的開關，還要讓輔助科技知道它的狀態與控制的對象：

```html
<button type="button" aria-expanded="false" aria-controls="menu">選單</button>
<ul id="menu" hidden>
  <li><a href="/profile">個人資料</a></li>
</ul>
```

`aria-expanded` 告訴使用者按鈕控制的內容是展開還是收合，`aria-controls` 指向被控制的元素，它固定不變，切換時要一起更新的是 `aria-expanded` 與選單的顯示狀態：

```ts
function toggleMenu(button: HTMLButtonElement, menu: HTMLElement) {
  const expanded = button.getAttribute('aria-expanded') === 'true'
  button.setAttribute('aria-expanded', String(!expanded))
  menu.hidden = expanded
}
```

常見的錯誤是只改了視覺（例如切換 class），卻忘了更新 `aria-expanded`，螢幕閱讀器的使用者就會聽到錯誤的狀態

## 對話框的焦點管理

對話框打開時，焦點應該移到對話框內；關閉時，焦點應該回到打開它的按鈕，如果焦點留在背後的頁面，鍵盤使用者會不知道發生了什麼

焦點也不應該跑出對話框，所以需要「焦點陷阱」（focus trap）：Tab 到最後一個元素時回到第一個，Shift+Tab 反過來，下面的函式實作了這個行為：

```ts
export function trapFocus(dialog: HTMLElement) {
  const focusable = () =>
    [...dialog.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]')]
      .filter((el) => !el.matches(':disabled, [type="hidden"], [tabindex="-1"]') && !el.closest('[hidden]'))

  const onKeydown = (e: KeyboardEvent) => {
    if (e.key !== 'Tab') return
    const items = focusable()
    if (items.length === 0) {
      e.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    // 焦點可能在對話框容器本身，往回 Tab 也要留在裡面
    if (e.shiftKey && (active === first || active === dialog)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && active === last) {
      e.preventDefault()
      first.focus()
    }
  }

  dialog.addEventListener('keydown', onKeydown)
  return () => dialog.removeEventListener('keydown', onKeydown)
}
```

函式回傳的清理函式很重要，對話框關閉時要呼叫它，否則監聽器會殘留，測試確認 Tab 在最後一個元素時會回到第一個：

```ts
it('Tab 在對話框內循環，不會跳出去', () => {
  document.body.innerHTML = '<button id="out">外面</button><div id="dlg" role="dialog" aria-modal="true" aria-label="範例"><button id="a">A</button><button id="z">Z</button></div>'
  const dlg = document.querySelector<HTMLElement>('#dlg')!
  const cleanup = trapFocus(dlg)
  const z = document.querySelector<HTMLElement>('#z')!
  z.focus()
  z.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  expect(document.activeElement?.id).toBe('a')
  cleanup()
})
```

這個範例只處理了 Tab 循環，也沒有排除用 CSS 隱藏的元素，完整的對話框還要設定 `aria-modal="true"` 與名稱（`aria-labelledby` 或 `aria-label`）、把背景設成 `inert`、處理 Escape 關閉、開啟時把焦點放到第一個可操作元素、關閉時把焦點還給觸發按鈕，如果可以，直接用原生的 `<dialog>` 與 `showModal()`，瀏覽器會自動處理大部分的焦點行為與背景的 inert 狀態，名稱仍要自己加

## 動態訊息：aria-live

當頁面上的內容在沒有焦點變化的情況下改變（例如「已儲存」的提示、搜尋結果的數量），螢幕閱讀器預設不會通知使用者，`aria-live` 區域可以解決這個問題：

```html
<p aria-live="polite" id="status"></p>
```

```ts
document.querySelector('#status')!.textContent = '已儲存'
```

`polite` 表示等使用者停下來再通知，不會打斷他們正在聽的內容；錯誤訊息如果需要立即通知，才用 `assertive`，要注意 live 區域本身要在頁面載入時就存在，動態插入的 live 區域常常不會被朗讀

## 常見陷阱

- **為了 ARIA 而 ARIA**：`<div role="button" aria-label="按鈕">` 不如直接用 `<button>`，多餘的 ARIA 會增加出錯的機會
- **狀態只在視覺上改變**：`aria-expanded`、`aria-selected`、`aria-checked` 必須與畫面同步
- **關閉對話框後焦點消失**：焦點被丟到 `body`，鍵盤使用者要重新從頁首開始找
- **live 區域動態建立**：螢幕閱讀器可能根本不會監聽到它，應該在頁面中固定存在

## 自我檢查

- 能說出 ARIA 第一條規則的內容，並舉出一個不需要 ARIA 的例子嗎
- 能寫出展開選單時同步更新 `aria-expanded` 的程式碼嗎
- 能解釋對話框打開與關閉時，焦點應該怎麼處理嗎
- 能說明 `aria-live="polite"` 與 `assertive` 的差別嗎
