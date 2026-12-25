---
title: Vue 渲染效能：響應式範圍、computed 快取與大資料的處理策略
description: "Vue 3 的響應式會替巢狀物件建立 Proxy，資料很大時這筆成本由誰負擔？computed 與 method 在模板裡差在哪裡？表格點一列為什麼整頁都重算？shallowRef、防抖與分頁各自解決什麼問題？這篇用可以測試的例子說明，並提醒先量測再優化"
pubDate: 2026-12-21
tags: [vue, performance, frontend]
series: vue
seriesOrder: 9
---

效能問題常常出現在資料變大之後：列表有幾千筆、表格有幾萬個儲存格、搜尋框每打一個字就重算一次，Vue 的響應式系統已經幫我們做了大部分的工作，但有些預設行為在資料很大時會變成成本，理解它們，才知道什麼時候該動手

這一篇的原則是**先量測，再優化**：用 Vue DevTools 的 Timeline 分頁或瀏覽器的 Performance 面板找出真正慢的地方，然後才選擇下面的手法，這一篇只處理渲染慢，如果是頁面載入慢，先看 [Vite 與前端效能](/posts/vite-performance/)和[圖片優化](/posts/image-optimization/)，分不清楚是哪一種，就從 [LCP 與 INP 的量測](/posts/inp-lcp-debugging/)開始，範例可以用 Vitest 驗證行為，不需要真的瀏覽器

## 響應式會替巢狀資料建立 Proxy

`ref` 與 `reactive` 會在讀取到巢狀物件時逐層包成 Proxy，讓深層的修改都能被追蹤，這很方便，但資料量大、而且只整批替換不逐一修改時，走訪每一列都要經過 Proxy 並追蹤依賴，就是多餘的成本：

```ts
import { ref, shallowRef, isReactive } from 'vue'

const deep = ref({ rows: [{ a: 1 }] })
const shallow = shallowRef({ rows: [{ a: 1 }] })

isReactive(deep.value.rows[0]) // true，深層物件也被包成 Proxy
isReactive(shallow.value.rows[0]) // false，只有最外層的 .value 被追蹤
```

`shallowRef` 只追蹤 `.value` 的替換，內部的物件保持原樣，適合的情境是「從 API 拿到一大包資料，整批替換、不逐一修改」，例如報表或圖表的原始資料，如果之後真的要修改內部某一列，直接改內部的屬性不會觸發更新，要把 `.value` 換成新的物件，或改完後呼叫 `triggerRef(shallow)` 手動觸發

## 縮小重新渲染的範圍

`shallowRef` 省的是追蹤成本，更常見的問題是範圍：明明只改了一列，整張表都重新渲染，Vue 以元件為單位更新，元件讀到的狀態變了、或收到的 props 變了，就會重跑一次，所以要看的是「這個狀態被誰讀到」

典型的例子是可以點選的表格，把 `activeId` 直接傳給每一列：

```vue
<!-- 不好：activeId 一變，每一列的 props 都變了 -->
<OrderRow
  v-for="row in rows"
  :key="row.id"
  :row="row"
  :active-id="activeId"
  @select="activeId = $event"
/>

<!-- 好：先在父元件算成布林值，只有兩列的 props 真的改變 -->
<OrderRow
  v-for="row in rows"
  :key="row.id"
  :row="row"
  :active="row.id === activeId"
  @select="activeId = $event"
/>
```

用 2000 列實測正式建置的版本，點一次的更新數從 2000 列變成 2 列，在 Chromium 把 CPU 降速 4 倍時，點擊到 Vue 更新完成的中位數從 15.8 毫秒降到 1.8 毫秒，沒有算上瀏覽器排版與繪製，列裡的內容越多，差距越大

同樣的想法可以排出順序：

1. **狀態放到用它的元件裡**：搜尋框的 `keyword` 放在頁面層，每打一個字整頁的模板都要重跑，把搜尋框拆成元件，防抖後才用事件通知頁面，打字時就只更新它自己
2. **讓傳下去的 props 保持穩定**：傳算好的布林值或字串，不要傳整包共用狀態讓子元件自己比對
3. **`v-memo` 當最後手段**：改不了列元件時（例如來自套件），`v-memo="[row, row.id === activeId]"` 也能做到只更新兩列，但依賴陣列漏寫一個，那一列就停在舊畫面，而且不會有警告

依據是官方的[效能指南](https://vuejs.org/guide/best-practices/performance.html)

## computed 會快取，method 不會

模板中的表達式每次渲染都會重新執行，把昂貴的計算寫成 method，同一次渲染中呼叫多次就會重算多次；寫成 `computed` 則只要依賴沒有改變，結果就會被快取：

```ts
import { ref, computed } from 'vue'

let calls = 0
const x = ref(1)
const doubled = computed(() => {
  calls++
  return x.value * 2
})

doubled.value
doubled.value
// calls 仍然是 1，第二次直接用快取
x.value = 2
doubled.value // 4，依賴改變後才重算
```

快取的前提是計算是純粹的：只依賴響應式來源，而且不改變外部狀態，把有副作用的操作（例如送出請求、寫入 localStorage）放進 `computed` 會讓它在不該執行的時機執行，那種情境應該用 `watch`

## 防抖：減少觸發的次數

搜尋框每次輸入都發請求，會浪費頻寬，也更容易讓結果亂序，防抖（debounce）讓連續的輸入只在停止一段時間後才執行一次，下面是不依賴套件的寫法：

```ts
function debounce<T extends unknown[]>(fn: (...args: T) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = (...args: T) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
  run.cancel = () => clearTimeout(timer)
  return run
}

const calls: string[] = []
const search = debounce((q: string) => calls.push(q), 100)
search('a')
search('ab')
search('abc')
// 100ms 後只會有一次呼叫，參數是最後一次的 'abc'
```

防抖只減少次數，不保證順序，兩次請求仍可能後發先到，要搭配[取消舊請求](/posts/vue-composables-patterns/)，在元件裡使用時，記得在 `onScopeDispose` 呼叫 `search.cancel()`，否則元件卸載後計時器還是會觸發

防抖適合「使用者停下來才有意義」的操作，例如搜尋與自動儲存，如果需要固定頻率的回饋（例如滾動時更新進度條），應該用節流（throttle）

## 大列表：分頁或虛擬化

渲染一萬個 DOM 節點，無論怎麼調整響應式都會慢，因為瀏覽器排版與繪製的成本來自節點數量本身，兩種常見的解法：

- **分頁或無限捲動**：一次只載入一頁，後端分頁最有效，前端分頁只能減少渲染，不能減少資料傳輸
- **虛擬列表**：只渲染可視範圍內的元素，捲動時替換內容，像 `vue-virtual-scroller` 這類套件就是這個做法，引入前先確認套件的維護狀況

這兩者都會改變使用者的操作方式，例如搜尋與排序要跨頁處理，因此是產品層面的決定，不只是技術問題

## key 與重用

`v-for` 的 `key` 決定 Vue 如何對應新舊節點，用陣列索引當 `key` 時，列表一插入或刪除，Vue 就會重用錯的節點再逐一改內容，元件內部的狀態因此錯位，用亂數當 `key` 則會讓節點每次都全部重建：

```vue
<li v-for="item in items" :key="item.id">{{ item.name }}</li>
```

`key` 應該是資料本身的穩定識別碼，而不是當前的位置

## 從症狀找到手法

量測工具有三個：

- **Vue DevTools 的 Timeline 分頁**：記錄元件渲染與更新的耗時，找出哪個元件被頻繁重渲染
- **瀏覽器的 Performance 面板**：看主執行緒是否被長任務佔住，區分是 JavaScript 慢、排版慢還是繪製慢
- **`onRenderTriggered` 生命週期**：在開發環境印出是哪個響應式依賴觸發了重渲染，適合追蹤「為什麼這個元件一直在更新」

打開工具看到一堆長條時，先用症狀決定往哪裡看：

| 症狀 | 先看什麼 | 對應的做法 |
| --- | --- | --- |
| 打字延遲 | Timeline：每打一字更新了哪些元件 | 狀態下放、[防抖](#防抖減少觸發的次數) |
| 點選卡頓 | `onRenderTriggered`：每一列都觸發嗎 | [縮小渲染範圍](#縮小重新渲染的範圍) |
| 第一次顯示慢 | Performance：JavaScript 還是排版久 | 分頁、`shallowRef` |
| 捲動卡 | Performance：DOM 節點數與繪製 | [虛擬列表](#大列表分頁或虛擬化) |

以前面的表格為例，一輪完整的流程是：

1. **重現並記下數字**：用正式建置開頁面，在 Performance 面板把 CPU 降速 4 倍，點一列，記下那次點擊的耗時
2. **找出原因**：回到開發環境，在列元件加上 `onRenderTriggered(console.log)`，點一次印出 2000 筆，`key` 都是 `activeId`，就知道是 props 的問題，不是資料太大
3. **只改一個地方**：`activeId` 換成 `active`
4. **用同樣的條件再量一次**：確認更新數變成 2、耗時下降，沒有下降就還原，換下一個假設

更新數也能寫成測試，在列元件的 `onUpdated` 累加次數，斷言點一次只更新 2 列，之後有人改回去就會失敗，它比毫秒數穩定，適合放進 CI

## 常見陷阱

- **為了效能過早使用 `shallowRef`**：如果資料量其實不大，`shallowRef` 只會讓程式碼更難理解，先確認真的有問題
- **在模板裡建立新物件當 props**：`<Chart :options="{ color: c }" />` 每次渲染都會產生新物件，子元件的 props 比較每次都不相等，導致重渲染，這類情況可以把物件移到 `computed`
- **只在開發環境量測**：開發模式會加入額外的檢查，耗時會比正式版高，效能判斷要用正式建置（`pnpm build` 後的預覽）

## 自我檢查

- 能說明 `shallowRef` 與 `ref` 在巢狀物件上的差別嗎
- 能解釋為什麼傳 `active` 比傳 `activeId` 少更新很多列嗎
- 能解釋為什麼依賴不變時 `computed` 不會重算，而 method 會嗎
- 能說出防抖與節流的差別，並各舉一個適合的情境嗎
- 能指出渲染大列表時，分頁與虛擬化分別解決的是哪個成本嗎
