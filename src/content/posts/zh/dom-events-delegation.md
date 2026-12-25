---
title: DOM 事件機制：冒泡、捕獲、事件委派與 passive 選項
description: "點擊一個按鈕，事件其實經過了哪些元素？為什麼點一下執行了兩次？stopPropagation 與 preventDefault 差在哪？事件委派怎麼處理動態新增的項目，在 Vue 裡還需要嗎？addEventListener 的 once、passive、signal 選項各自解決什麼？這篇用可以在 jsdom 執行的例子說明"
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

## 點一下為什麼執行了兩次

最常見的原因就是冒泡，例如一張可以點的商品卡片，裡面還有一顆收藏按鈕：

```html
<article class="card">
  <h3>無線滑鼠</h3>
  <button type="button" class="favorite">收藏</button>
</article>
```

卡片與按鈕各綁一個 `click`，點收藏時，事件先在按鈕執行，再冒泡到卡片，結果收藏了商品，也開啟了商品頁

直覺的解法是在按鈕裡呼叫 `stopPropagation()`，但它擋掉的是整條往上的路，不只卡片，頁面若用 `document` 上的監聽器做「點選單外面就關閉」，點這顆按鈕時選單就關不掉了，下面是在瀏覽器實測的結果：

| 處理方式 | 按鈕 | 卡片 | `document` |
| --- | --- | --- | --- |
| 不處理 | 執行 | 執行 | 執行 |
| 按鈕呼叫 `stopPropagation()` | 執行 | 沒收到 | 沒收到 |
| 按鈕呼叫 `preventDefault()` | 執行 | 執行 | 執行 |
| 卡片用 `closest` 判斷後略過 | 執行 | 收到但略過 | 執行 |

第三列說明了這兩個方法管的是不同的事：`stopPropagation()` 讓事件不再往其他元素傳，`preventDefault()` 取消瀏覽器的預設行為（跳轉、送出表單、勾選），事件照樣往上傳

用 `closest` 判斷時，由卡片自己決定要不要理會，事件仍然走完整條路：

```ts
card.addEventListener('click', (event) => {
  if ((event.target as Element).closest('a, button')) return // 點到裡面的控制項，交給它自己處理
  openDetail()
})
```

更好的是改結構，讓卡片不需要綁 `click`，把標題做成連結，再用偽元素把連結的可點範圍撐滿整張卡片：

```html
<article class="card">
  <h3><a class="card-link" href="/products/42">無線滑鼠</a></h3>
  <button type="button" class="favorite">收藏</button>
</article>
```

```css
.card { position: relative; }
.card-link::after { content: ''; position: absolute; inset: 0; }
.favorite { position: relative; z-index: 1; } /* 疊在連結範圍上面，才點得到 */
```

點卡片空白處會走連結，點收藏只會觸發收藏，兩者不再是父子關係，就沒有冒泡的問題，鍵盤操作與在新分頁開啟也都是連結本來就有的行為，所以新寫的卡片優先改結構，HTML 改不動時用 `closest`，`stopPropagation()` 留給確定上層沒有人需要這個事件的情況

如果沒有巢狀的監聽器還是執行兩次，檢查綁定的程式是不是跑了兩遍：同一個函式重複綁在同一個元素只算一次，但每次執行都重新產生的匿名函式會被當成不同的監聽器

## 事件委派：一個監聽器管整個清單

冒泡也有好用的一面，假設頁面有一份待辦清單，每一列都有刪除與切換狀態的按鈕，最直覺的寫法是每一列各綁一次事件，但這樣有兩個問題：列表很長時會綁很多次，而且之後動態新增的列需要重新綁定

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

## 在 Vue 裡還需要事件委派嗎

一般的列表不需要，`v-for` 裡直接寫 `@click` 就好，新增的列由 Vue 綁定，移除的列由 Vue 解除，前面說的漏綁問題不存在：

```vue
<li v-for="todo in todos" :key="todo.id">
  {{ todo.title }}
  <button type="button" @click="removeTodo(todo.id)">刪除</button>
</li>
```

省下的效能也很有限，用 Vue 3.5 的正式版建置在本機的 Chromium 掛載同一份列表，1,000 列時每列 `@click` 與委派都約 10 毫秒，10,000 列時兩者都在 100 毫秒以上，差距比每次量測的誤差還小，成本主要在產生這麼多 DOM，列數多到有感時，該先做的是分頁或虛擬捲動，不是改寫事件

值得用委派的是 Vue 沒有管到的 HTML，例如 `v-html` 輸出的文章內容，裡面的元素無法寫 `@click`，只能在外層接：

```vue
<script setup lang="ts">
defineProps<{ html: string }>() // 必須是已經清理過的 HTML
const emit = defineEmits<{ openUser: [id: string] }>()

function onContentClick(event: MouseEvent) {
  const link = (event.target as Element).closest<HTMLElement>('a[data-user-id]')
  if (!link) return
  event.preventDefault() // 不跳頁，改由應用程式處理
  emit('openUser', link.dataset.userId!)
}
</script>

<template>
  <div v-html="html" @click="onContentClick"></div>
</template>
```

`v-html` 的內容要先清理，做法見 [XSS 與 CSP](/posts/xss-csp/)

前一節的兩個方法在 Vue 有對應的修飾子，`@click.stop` 是 `stopPropagation()`，`@click.prevent` 是 `preventDefault()`，寫起來短，副作用一樣，`.stop` 同樣會讓外層「點外面關閉」收不到事件，只想在點到元素本身時才處理，可以在外層用 `@click.self`

## addEventListener 的選項

第三個參數可以是物件，常用的有四個選項：

```ts
// once：只執行一次，執行後自動移除
button.addEventListener('click', handler, { once: true })

// passive：承諾不會呼叫 preventDefault()，讓瀏覽器不必等待腳本就能開始滾動
document.addEventListener('touchstart', onTouch, { passive: true })

// capture：在捕獲階段監聽，同上
outer.addEventListener('click', handler, { capture: true })

// signal：交出一個 AbortSignal，中止時自動移除
window.addEventListener('resize', onResize, { signal: controller.signal })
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

`signal` 解決的是移除的麻煩：`removeEventListener` 必須傳入當初綁定的同一個函式，匿名函式根本移不掉，改用 `AbortController`，一次就能解除整組監聽器，匿名函式也可以：

```ts
const controller = new AbortController()
const { signal } = controller

window.addEventListener('resize', () => updateLayout(), { signal })
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeMenu()
}, { signal })

// 不再需要時，兩個一起移除
controller.abort()
```

這與取消 `fetch` 用的是同一個 `AbortController`，請求的用法見 [JavaScript 非同步實戰](/posts/js-async-patterns/)的取消一節，中止過的 `signal` 不能重複使用，要重新綁定時得建立新的 controller

## 常見陷阱

- **手寫 DOM 時在每一列重複綁定事件**：動態新增的列容易漏綁，改用事件委派，用 Vue 的 `v-for` 加 `@click` 則不必改
- **到處加 `stopPropagation()`**：當下看起來修好了，之後點外面關閉選單、點擊追蹤這類綁在上層的功能會在那幾顆按鈕上失效
- **忘了移除監聽器**：綁在 `window`、`document` 等長壽物件上的監聽器，元件卸載時沒有移除，處理函式會繼續執行，元件的資料也無法回收，Vue 的 `onUnmounted` 或 `onScopeDispose` 就是放這類清理的地方，監聽器多時在裡面呼叫一次 `controller.abort()` 就好
- **用 `event.target` 直接比對**：按鈕內的圖示會讓 `target` 變成圖示元素，改用 `closest` 找出帶有 `data-action` 的按鈕
- **在 `passive: true` 的監聽器裡呼叫 `preventDefault()`**：瀏覽器會忽略這個呼叫並在主控台警告，因為 passive 就是承諾不會阻止

## 自我檢查

- 能說出事件的捕獲、目標與冒泡三個階段的順序嗎
- 能說明卡片與內部按鈕都可點時，為什麼會執行兩次，以及三種處理方式的差別嗎
- 能寫出一個事件委派的監聽器，處理動態新增的列，並說明在 Vue 裡什麼時候才需要它嗎
- 能解釋 `closest` 為什麼比 `event.target` 直接比對更可靠嗎
- 能說明 `passive: true` 為什麼能改善捲動效能嗎
