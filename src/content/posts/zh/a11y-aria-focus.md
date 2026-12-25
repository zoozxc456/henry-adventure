---
title: 無障礙的進階：ARIA 狀態、對話框的焦點管理與動態內容的通知
description: "對話框打開時焦點該去哪裡？關閉後又該回到哪裡？展開的選單要怎麼告訴螢幕閱讀器它的狀態？用 Vue Router 換頁後為什麼沒有任何朗讀？這篇用可以測試的範例，說明 ARIA 狀態屬性、原生 dialog、換頁焦點與 live region 的用法，並提醒第一條 ARIA 規則：能用原生元素就不要用 ARIA"
pubDate: 2026-12-21
tags: [accessibility, aria, frontend]
series: frontend-security-a11y
seriesOrder: 4
---

語意化 HTML 解決了大部分的角色問題，但動態的互動仍然需要額外的資訊：對話框是否打開、選單是否展開、保存成功的訊息要不要通知使用者，這些狀態要靠 ARIA（Accessible Rich Internet Applications）屬性告訴輔助科技，而焦點的位置則要靠程式碼管理

這一篇延續上一篇的概念，處理幾件更進階的事：ARIA 狀態、對話框與換頁的焦點管理、需要方向鍵的元件，以及動態訊息的通知，焦點相關的範例都在 Chromium 用 Playwright 確認過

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

原生的 `<dialog>` 加上 `showModal()` 已經處理好這些事，先用它：

```html
<button type="button" id="open">刪除訂單</button>

<dialog id="confirm" aria-labelledby="confirm-title">
  <h2 id="confirm-title">確定要刪除訂單嗎</h2>
  <form method="dialog">
    <button value="cancel" autofocus>取消</button>
    <button value="delete">刪除</button>
  </form>
</dialog>
```

```ts
const dialog = document.querySelector<HTMLDialogElement>('#confirm')!

document.querySelector('#open')!.addEventListener('click', () => {
  dialog.returnValue = '' // 清掉上一次的結果，按 Escape 時才不會沿用
  dialog.showModal()
})

dialog.addEventListener('close', () => {
  if (dialog.returnValue === 'delete') deleteOrder()
})
```

用 Playwright 在 Chromium 實測，下面這些都不用自己寫：

- 打開時焦點移到對話框內，`autofocus` 指定的「取消」先拿到焦點，危險的操作不要當預設
- 背景自動變成 inert，Tab 走不到後面的頁面，只會在對話框的按鈕與瀏覽器自己的介面之間循環
- 按 Escape 會關閉，不論用哪種方式關閉，焦點都回到「刪除訂單」按鈕

自己要負責的只有三件事：

- **名稱**：用 `aria-labelledby` 指向標題，否則只會聽到「對話框」
- **結果**：`method="dialog"` 的表單不會送出，只會關閉並把按鈕的 `value` 放進 `returnValue`，Escape 不會改它，所以每次打開前要清空
- **先關閉再移除**：在 Vue 裡用 `v-if` 直接拿掉開著的 `<dialog>`，焦點會掉到 `body`，要先呼叫 `close()`

### 手寫的焦點陷阱要補哪些東西

舊專案或某些元件庫會看到手寫的版本，原理是攔截 Tab：在最後一個可聚焦元素按 Tab 就跳回第一個，Shift+Tab 反過來，但這只是其中一項，完整的還要有 `role="dialog"`、`aria-modal="true"` 與名稱、背景設成 `inert`、處理 Escape、打開時移動焦點、關閉時歸還焦點，還要排除停用與隱藏的元素，任何一項漏掉都會讓人卡住，新寫的對話框沒有理由從這裡開始

## 複合元件：分頁籤與選單的方向鍵

前面的「選單」其實只是一個展開區塊：按鈕加上一串連結，用 Tab 逐一走過，網站導覽這樣就對了，W3C 的[導覽範例](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/examples/disclosure-navigation/)也是這個做法，而且刻意不用 `role="menu"`

`role="menu"`、`role="tablist"`、`role="combobox"` 是另一回事，加上它等於告訴使用者「這裡像桌面程式一樣操作」，他就會按方向鍵，只加角色卻沒有實作，比不加更糟，這類元件的[鍵盤規則](https://www.w3.org/WAI/ARIA/apg/practices/keyboard-interface/)是：Tab 只停一次，進去之後用方向鍵在項目之間移動，程式要把目前項目設成 `tabindex="0"`、其他設成 `-1`，再跟著移動焦點

| 需求 | 做法 |
| --- | --- |
| 網站導覽、手風琴 | 自己寫展開區塊 |
| 單選下拉 | 原生 `<select>` |
| 分頁籤 | 無樣式元件庫，或照 W3C 模式實作 |
| 可搜尋的下拉、日期選擇 | 一律用元件庫 |

判斷方式是「需不需要方向鍵」，不需要就用原生元素加展開區塊，需要就優先用已經處理好鍵盤的元件庫，後台通常已經有一套，挑選時怎麼檢查見 [UI 元件庫的選型與封裝](/posts/vue-ui-library/)

## 單頁應用換頁後的焦點

整頁載入時，螢幕閱讀器會讀出新頁面的標題，焦點也從頭開始，用 Vue Router 換頁時這兩件事都不會發生：畫面換了，使用者卻什麼都沒聽到，焦點還停在剛剛按的連結上，要自己補：

```ts
import { nextTick } from 'vue'
import { START_LOCATION, type Router } from 'vue-router'

export function announceNavigation(router: Router) {
  router.afterEach(async (to, from, failure) => {
    if (failure) return
    document.title = to.meta.title ? `${to.meta.title} | 後台` : '後台'
    // 首次載入由瀏覽器處理，只改查詢參數也不算換頁
    if (from === START_LOCATION || to.path === from.path) return
    await nextTick() // 等新頁面渲染完
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
  })
}
```

- **每一頁的 `<h1>` 加上 `tabindex="-1"`**：它才能接收焦點，移過去後螢幕閱讀器會讀出標題，下一個 Tab 就從新內容開始
- **標題放在路由的 `meta.title`**：分頁標題與歷史紀錄也會跟著正確
- **`preventScroll`**：捲動位置交給 Vue Router 的 `scrollBehavior`，不要兩邊搶
- **首次載入與只改查詢參數時跳過**：篩選列表時把焦點搶走，反而打斷操作

`main.ts` 裡在 `app.use(router)` 之前呼叫 `announceNavigation(router)` 就完成了，頁面有進場動畫，或 `<h1>` 要等資料回來才出現時，找不到標題就不會移動，讓標題先渲染出來，不要包在 `v-if` 的載入狀態裡

Nuxt 有內建的 [`<NuxtRouteAnnouncer>`](https://nuxt.com/docs/4.x/api/components/nuxt-route-announcer)，放在 `app.vue` 就會在換頁時朗讀頁面標題，前提是每頁都用 `useHead` 或 `useSeoMeta` 設定了標題，它只負責朗讀，不會移動焦點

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
- **關閉對話框後焦點消失**：焦點被丟到 `body`，鍵盤使用者要重新從頁首開始找，刪除成功後原本的按鈕已經不在時也一樣，要自己把焦點移到清單標題或下一筆
- **live 區域動態建立**：螢幕閱讀器可能根本不會監聽到它，應該在頁面中固定存在

## 自我檢查

- 能說出 ARIA 第一條規則的內容，並舉出一個不需要 ARIA 的例子嗎
- 能寫出展開選單時同步更新 `aria-expanded` 的程式碼嗎
- 能說出 `showModal()` 幫你處理了哪些事，以及還有哪些要自己做嗎
- 能解釋單頁應用換頁後，為什麼要自己更新標題與焦點嗎
- 能判斷一個元件需不需要方向鍵，以及為什麼不能只加 `role="menu"` 嗎
- 能說明 `aria-live="polite"` 與 `assertive` 的差別嗎
