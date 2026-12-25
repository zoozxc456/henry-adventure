---
title: DOM 事件機制：冒泡、捕獲、事件委派與 passive 選項
description: "點擊一個按鈕，事件其實經過了哪些元素？為什麼清單裡每一列都綁一次事件是浪費？事件委派怎麼處理動態新增的項目？addEventListener 的 once、passive 選項各自解決什麼？這篇用可以在 jsdom 執行的例子說明"
pubDate: 2026-12-21
tags: [browser, javascript, dom]
series: frontend-browser
seriesOrder: 2
---

前端的互動幾乎都是事件驅動的，但事件怎麼流動、綁在哪裡最划算，很多人只是照範本寫，理解事件的傳遞順序，才能解釋「為什麼點了沒反應」、「為什麼點一下執行了兩次」這類問題

範例都可以放進 Vitest 的 jsdom 環境執行；事件傳遞與委派的邏輯與瀏覽器一致，但 jsdom 沒有排版與捲動，涉及這些的行為仍要在瀏覽器中確認

## 事件的三個階段

當你點擊一個元素，瀏覽器會把事件沿著 DOM 樹傳遞，分成三個階段：

1. **捕獲（capture）**：從 `window` 往下，一路傳到目標元素的父元素
2. **目標（target）**：到達真正被點擊的元素
3. **冒泡（bubble）**：從目標元素往上，一路回傳到 `window`

預設的 `addEventListener` 監聽的是冒泡階段，下面的例子確認三者的順序：

```ts
document.body.innerHTML = '<div id="outer"><button id="btn">按鈕</button></div>'
const log: string[] = []
const outer = document.querySelector<HTMLElement>('#outer')!
const btn = document.querySelector<HTMLElement>('#btn')!
outer.addEventListener('click', () => log.push('capture'), { capture: true })
outer.addEventListener('click', () => log.push('bubble'))
btn.addEventListener('click', () => log.push('target'))
btn.click()
// log: ['capture', 'target', 'bubble']
```

在 `outer` 上同時註冊了捕獲與冒泡的監聽器，所以捕獲階段先執行，到達按鈕時執行目標的監聽器，最後才回到 `outer` 的冒泡監聽器，大多數情況下只需要冒泡階段，捕獲階段在需要攔截事件、或是要在子元素處理之前先做判斷時才會用到

## 事件委派：一個監聽器管整個清單

假設頁面有一份待辦清單，每一列都有刪除與切換狀態的按鈕，最直覺的寫法是每一列各綁一次事件，但這樣有兩個問題：列表很長時會綁很多次，而且之後動態新增的列需要重新綁定

事件委派（event delegation）的做法是只在父元素綁一次，點擊時再用 `event.target` 判斷是哪個按鈕：

```ts
export function setupTodoList(
  list: HTMLElement,
  removeTodo: (id: string) => void,
  toggleTodo: (id: string) => void,
) {
  list.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-action]')
    if (!button || !list.contains(button)) return
    const id = button.closest<HTMLElement>('li')?.dataset.id
    if (!id) return
    if (button.dataset.action === 'remove') removeTodo(id)
    if (button.dataset.action === 'toggle') toggleTodo(id)
  })
}
```

這裡用 `closest` 而不是直接比對 `target`，是因為按鈕裡面可能有圖示或文字節點，真正被點到的 `target` 不一定是按鈕本身，`list.contains(button)` 則確保找到的元素確實在清單之內，避免誤觸清單外、但有相同 `data-action` 屬性的元素

下面的測試驗證動態新增的列也能正常運作，不需要再綁定任何事件：

```ts
it('事件委派：新加入的項目不需要再綁定事件', () => {
  document.body.innerHTML = '<ul id="todo"><li data-id="1"><button data-action="remove">刪</button></li></ul>'
  const list = document.querySelector<HTMLElement>('#todo')!
  const removed: string[] = []
  setupTodoList(list, (id) => removed.push(id), () => {})

  const li = document.createElement('li')
  li.dataset.id = '2'
  li.innerHTML = '<button data-action="remove">刪</button>'
  list.appendChild(li)

  list.querySelector<HTMLElement>('li[data-id="2"] button')!.click()
  list.querySelector<HTMLElement>('li[data-id="1"] button')!.click()
  expect(removed).toEqual(['2', '1'])
})
```

事件委派也能減少記憶體消耗，因為監聽器的數量與列表長度無關，需要注意的是，有些事件（例如 `focus`、`blur`）不會冒泡，要委派這類事件應該改用 `focusin` 與 `focusout`

## addEventListener 的選項

第三個參數可以是物件，常用的有三個選項：

```ts
// once：只執行一次，執行後自動移除
button.addEventListener('click', handler, { once: true })

// passive：承諾不會呼叫 preventDefault()，讓瀏覽器不必等待腳本就能開始滾動
document.addEventListener('touchstart', onTouch, { passive: true })

// capture：在捕獲階段監聽，同上
outer.addEventListener('click', handler, { capture: true })
```

`once` 的測試如下，連續點擊兩次，處理函式只執行一次：

```ts
import { it, expect, vi } from 'vitest'

it('once 選項只執行一次', () => {
  const btn = document.createElement('button')
  const fn = vi.fn()
  btn.addEventListener('click', fn, { once: true })
  btn.click()
  btn.click()
  expect(fn).toHaveBeenCalledTimes(1)
})
```

`passive` 對捲動效能很重要：瀏覽器預設要等 `touchstart`、`wheel` 等事件的處理函式執行完，才知道要不要捲動，如果監聽器不會呼叫 `preventDefault()`，宣告 `passive: true` 就能讓捲動立即開始，在 Chrome 中，`touchstart` 與 `wheel` 在 `window`、`document` 等根節點上預設就是 passive，但在其他節點上仍需自己宣告

## 常見陷阱

- **在列表的每一列重複綁定事件**：長列表會浪費記憶體，動態新增的列也容易漏綁，改用事件委派
- **忘了移除監聽器**：綁在 `window`、`document` 等長壽物件上的監聽器，元件卸載時沒有移除，處理函式會繼續執行，元件的資料也無法回收，Vue 的 `onUnmounted` 或 `onScopeDispose` 就是放這類清理的地方
- **用 `event.target` 直接比對**：按鈕內的圖示會讓 `target` 變成圖示元素，改用 `closest` 找出帶有 `data-action` 的按鈕
- **在 `passive: true` 的監聽器裡呼叫 `preventDefault()`**：瀏覽器會忽略這個呼叫並在主控台警告，因為 passive 就是承諾不會阻止

## 自我檢查

- 能說出事件的捕獲、目標與冒泡三個階段的順序嗎
- 能寫出一個事件委派的監聽器，處理動態新增的列嗎
- 能解釋 `closest` 為什麼比 `event.target` 直接比對更可靠嗎
- 能說明 `passive: true` 為什麼能改善捲動效能嗎
