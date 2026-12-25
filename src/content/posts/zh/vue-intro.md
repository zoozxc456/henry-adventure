---
title: Vue 入門：漸進式框架、模板語法與單向資料流
description: "第一次碰 Vue 要先搞懂什麼？這篇用後端工程師熟悉的 MVVM 與資料繫結做對照，從漸進式框架的定位、模板語法與指令、單檔元件，一路講到官方生態與單向資料流"
pubDate: 2026-12-21
tags: [vue, frontend, javascript]
series: vue
seriesOrder: 1
---

對有 C# 與 WPF 經驗的人來說，第一眼看到 Vue 的 `v-model`，很容易聯想到 `{Binding Name, Mode=TwoWay}`，大方向沒錯，但細節處處不同，這篇當作整個 Vue 系列的起點，先把地圖畫出來，後面每一篇再各自深入

## 為什麼需要前端框架

先看不用框架時，一個最簡單的計數器怎麼寫，存成 HTML 檔直接開啟就能執行：

```html
<!DOCTYPE html>
<html lang="zh-Hant">
<body>
  <button id="btn">按了 0 次</button>
  <p id="msg"></p>

  <script>
    let count = 0
    const btn = document.getElementById('btn')
    const msg = document.getElementById('msg')

    function render() {
      btn.textContent = `按了 ${count} 次`
      msg.textContent = count >= 3 ? '按太多次了' : ''
      document.title = `(${count}) 計數器`
    }

    btn.addEventListener('click', () => {
      count++
      render()
    })
  </script>
</body>
</html>
```

這段程式碼沒有問題，但它藏著前端開發的核心難題：**狀態只有一份，畫面卻有好幾處依賴它，每次狀態改變，都得由開發者記得去更新每一處**

- **同步成本隨功能線性增加**：多一個依賴 `count` 的地方，就多一行要手動維護的更新程式碼，漏掉一處就是畫面與資料不一致的 bug
- **列表更難**：資料陣列新增、刪除、排序時，要自己決定哪些 DOM 節點該建立、移除或搬移，輸入框的焦點與捲動位置也要自己顧
- **邏輯與畫面糾纏**：事件處理函式裡混著 DOM 操作，想測試「按三次會顯示警告」這條規則，必須連 DOM 一起準備
- **無法重用**：同一個計數器要出現在兩個頁面，通常只能複製貼上

前端框架解決的就是這件事，做法是把責任切開：

- **開發者**：描述「狀態長這樣時，畫面應該長怎樣」
- **框架**：負責偵測狀態改變，並用最小的 DOM 操作把畫面更新到位

同一個計數器用 Vue 寫是這樣：

```html
<!DOCTYPE html>
<html lang="zh-Hant">
<body>
  <div id="app">
    <button @click="count++">按了 {{ count }} 次</button>
    <p v-if="count >= 3">按太多次了</p>
  </div>

  <script type="module">
    import { createApp, ref, watchEffect } from 'https://unpkg.com/vue@3/dist/vue.esm-browser.prod.js'

    createApp({
      setup() {
        const count = ref(0)
        watchEffect(() => {
          document.title = `(${count.value}) 計數器`
        })
        return { count }
      },
    }).mount('#app')
  </script>
</body>
</html>
```

沒有任何一行在「找元素、改文字」，`render()` 函式不見了，因為「什麼時候該重新渲染」這件事交給框架追蹤，另外，框架通常還帶來元件化（把畫面切成可重用的單元）、路由、建構工具等工程化能力，這些是專案變大後才會體會到的價值

## Vue 的定位與對應的後端概念

前端框架很多，Vue 的定位可以用一句話說完：**把資料變動自動反映到畫面上，而且你可以只採用其中一部分**

- **漸進式**：一個 `<script>` 標籤就能在舊頁面裡長出一塊互動區域，專案變大再逐步加上路由、狀態管理、建構工具
- **宣告式渲染**：描述「資料長這樣時畫面該長怎樣」，不用手寫 `document.createElement` 去同步 DOM
- **學習曲線平緩**：模板就是 HTML，有後端模板引擎（Razor、Thymeleaf）經驗的人很快就能讀懂

對照 .NET 世界的概念會更好上手：

| Vue | 對應的後端概念 | 差異 |
| --- | --- | --- |
| 響應式資料 | WPF 的 `INotifyPropertyChanged` | Vue 自動追蹤誰用了這筆資料，不用自己通知 |
| 模板 | Razor View | 模板在瀏覽器端持續更新，不是產生一次就結束 |
| 元件 | UserControl／Razor Component | 一個檔案裡同時有結構、邏輯、樣式 |
| `v-model` | `Mode=TwoWay` 繫結 | 本質是「綁屬性加監聽事件」的語法糖，文字輸入框上就是 `:value` 加 `@input` |

## 與其他前端框架的比較

主流選擇有四個，下表只比較設計取向，沒有誰絕對比較好：

| | Vue | React | Angular | Svelte |
| --- | --- | --- | --- | --- |
| 定位 | 漸進式框架 | 專注 UI 的函式庫 | 完整的企業級框架 | 編譯期框架 |
| 寫畫面的方式 | 模板（HTML 加指令） | JSX（在 JavaScript 裡寫標記） | 模板加裝飾器 | 模板（`.svelte` 檔） |
| 狀態更新 | 自動追蹤依賴，改值就更新 | 呼叫 `setState`，以新值重新執行元件函式 | Signals 與 RxJS | 編譯期轉換程式碼，Svelte 5 起以 signals 在執行期追蹤依賴 |
| 官方附帶的功能 | 路由、狀態管理、建構工具皆有官方方案 | 核心很小，路由與狀態由社群方案或 Next.js 補上 | 路由、表單、依賴注入、HTTP 全包 | 搭配 SvelteKit 處理路由與 SSR |
| 學習曲線 | 平緩 | 中等，要適應 immutable 更新與 Hooks 規則 | 陡，概念多 | 平緩 |
| 語言 | JavaScript 或 TypeScript | JavaScript 或 TypeScript | TypeScript | JavaScript 或 TypeScript |

幾個選型時真正會影響結果的差異：

- **響應式模型**：Vue 的做法是「你改資料，框架知道誰用了它」，React 的做法是「你給一份新資料，框架重新跑一遍元件再比對差異」，前者寫起來接近直覺，後者對資料流的要求更嚴格，也更容易推理
- **官方整合度**：Vue 有官方的路由與狀態管理，Angular 有官方的路由、表單與 HTTP，狀態多用 Signals 加 service 或社群的 NgRx，React 的生態選項多但需要自己做組合
- **團隊背景**：Angular 的依賴注入、裝飾器、強型別對 C# 與 Java 背景的人很熟悉，上手快，但規範多、改版時的遷移成本也較高
- **人才與生態**：Vue、React、Angular 都有足夠的職缺與第三方套件，選型時要把團隊熟悉度與招募成本算進去
- **執行期成本**：Svelte 把部分工作移到編譯期，產出的程式碼小，但生態規模比前三者小

Vue 的位置落在中間：模板接近 HTML，比 React 容易讀，官方方案比 React 完整，規範又比 Angular 輕，這也是它常被推薦給後端轉前端的人的原因，不過，只要團隊熟悉度與生態需求不同，答案就會跟著變，系列後面有一篇專門[對照 Vue 與 React](/posts/vue-vs-react/) 的心智模型

## .NET 團隊先問：需要前後端分離嗎

上面比的都是 JavaScript 框架，但寫 .NET 的團隊手上還有兩個不必另開前端專案的選項，選型要先過這一關：

| 做法 | 適合 | 代價 |
| --- | --- | --- |
| Razor Pages 或 MVC，加少量 JavaScript | 表單、清單、報表為主的內部系統，團隊全是後端 | 互動一多，狀態同步的老問題會回來 |
| Blazor | 想用 C# 寫互動畫面，團隊不打算養 JavaScript 技能 | 前端套件與人才池比 JavaScript 小，還要選渲染模式 |
| 前後端分離的 Vue | 互動密集、同一組 API 還要給 App 用、有人專門維護前端 | 多一套建構與部署，還要處理登入狀態與跨來源 |

Blazor 的代價要看用哪種渲染模式，[官方文件](https://learn.microsoft.com/en-us/aspnet/core/blazor/hosting-models)寫得很清楚：在伺服器執行的 Blazor Server 每次互動都要走一趟網路，連線斷了就不能操作，伺服器還要替每個開著的分頁保留狀態，在瀏覽器執行的 Blazor WebAssembly 沒有這個問題，但第一次要下載的檔案較大，載入較慢

判斷的順序可以很簡單：

- **後台只有幾個表單和清單**：留在 Razor Pages，某一頁需要即時計算或動態欄位時，用下一節的 `<script>` 寫法只在那一塊放 Vue，不需要另一個專案
- **整個系統都是高互動畫面，團隊只會 C#**：先評估 Blazor，用最複雜的那一頁和實際的網路環境試做
- **有前端人力，或前後端要各自發版**：才值得開獨立的 Vue 專案，前端與 API 放在同一個網域底下，用反向代理分流，可以省掉大半跨來源與 Cookie 的設定

主管問「為什麼不用 Blazor」時，能拿出來的理由應該是這張表裡的條件，而不是框架的流行程度

## 一個檔案就能跑的 Vue 應用

不需要任何建構工具，一個 HTML 檔案就能跑：

```html
<!DOCTYPE html>
<html lang="zh-Hant">
<body>
  <div id="app">
    <p>{{ message }}</p>
    <button @click="count++">按了 {{ count }} 次</button>
  </div>

  <script type="module">
    import { createApp, ref } from 'https://unpkg.com/vue@3/dist/vue.esm-browser.prod.js'

    createApp({
      setup() {
        const message = ref('哈囉，Vue')
        const count = ref(0)
        return { message, count }
      },
    }).mount('#app')
  </script>
</body>
</html>
```

這段程式碼已經包含 Vue 最基本的幾個概念：

- **應用實例**：`createApp` 建立應用，`mount` 把它掛到頁面上的某個元素
- **響應式狀態**：`ref` 包住的值一旦改變，用到它的地方會自動更新
- **模板插值**：`{{ }}` 在文字中放入表達式
- **事件綁定**：`@click` 是 `v-on:click` 的縮寫

## 模板語法與常用指令

指令是帶有 `v-` 前綴的特殊屬性，負責把資料和 DOM 連起來，入門階段先認得這幾個就夠用：

- **`v-bind`**（縮寫 `:`）：把屬性綁到表達式，例如 `:disabled="loading"`
- **`v-on`**（縮寫 `@`）：監聽事件，例如 `@submit.prevent="save"`，`.prevent` 是事件修飾符，等同呼叫 `preventDefault()`
- **`v-model`**：表單雙向繫結，文字輸入框上等於 `:value` 加 `@input`，checkbox 與 radio 是 `checked` 加 `change`，`select` 是 `value` 加 `change`，由 Vue 依元素決定
- **`v-if` / `v-else`**：條件渲染，條件不成立時元素不會存在於 DOM
- **`v-show`**：只切換 CSS 的 `display`，元素一直在 DOM 裡
- **`v-for`**：列表渲染，必須搭配 `:key` 讓 Vue 追蹤每一項

用一個待辦清單把它們全用一遍：

```vue
<script setup lang="ts">
import { ref } from 'vue'

interface Todo {
  id: number
  text: string
  done: boolean
}

const newText = ref('')
const todos = ref<Todo[]>([])
let nextId = 1

function addTodo() {
  const text = newText.value.trim()
  if (!text) return
  todos.value.push({ id: nextId++, text, done: false })
  newText.value = ''
}
</script>

<template>
  <form @submit.prevent="addTodo">
    <input v-model="newText" placeholder="要做什麼？" />
    <button :disabled="!newText.trim()">新增</button>
  </form>

  <p v-if="todos.length === 0">目前沒有待辦事項</p>
  <ul v-else>
    <li v-for="todo in todos" :key="todo.id">
      <label>
        <input type="checkbox" v-model="todo.done" />
        <span :style="{ textDecoration: todo.done ? 'line-through' : 'none' }">
          {{ todo.text }}
        </span>
      </label>
    </li>
  </ul>
</template>
```

兩個新手最常踩的地方：

- **`v-for` 的 `key` 要用穩定的唯一值**：用陣列索引當 key，在列表中間插入或刪除時，輸入框的內容與勾選狀態會錯位到別的項目上
- **`v-if` 與 `v-show` 的取捨**：很少切換用 `v-if`，頻繁切換用 `v-show`，避免反覆建立與銷毀 DOM

## 單檔元件與建構工具

上面範例的副檔名是 `.vue`，這就是單檔元件（Single-File Component），把一個元件的三種關注點放在同一個檔案：

- **`<template>`**：結構，宣告資料如何對應到畫面
- **`<script setup>`**：邏輯，狀態與函式，頂層宣告的變數可直接在模板使用
- **`<style scoped>`**：樣式，`scoped` 讓 CSS 只作用在這個元件

瀏覽器看不懂 `.vue` 檔案，所以需要建構工具把它編譯成一般的 JavaScript，這正是 Vite 出場的地方，用官方的腳手架建立專案：

```bash
npm create vue@latest
```

安裝過程會詢問是否加入 TypeScript、Vue Router、Pinia、Vitest 等選項，這些就是下一節要講的官方生態

## 官方生態與單向資料流

Vue 的核心只負責「資料到畫面」，其餘功能由官方維護或官方推薦的套件補上：

- **Vite**：開發伺服器與打包工具，負責編譯 `.vue` 檔案，效能面見 [Vite 與前端效能優化](/posts/vite-performance/)
- **Vue Router**：前端路由，網址對應到元件
- **Pinia**：全域狀態管理，取代舊的 Vuex
- **Nuxt**：建立在 Vue 之上的全端框架，處理 SSR、檔案式路由與資料取得，見 [SSR 還是 CSR？](/posts/ssr-csr-nuxt3/)

最後把資料流講清楚，這是 Vue 與 WPF 雙向繫結最大的不同，表單的 `v-model` 看起來像雙向，但整體架構是**單向資料流**：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/vue-intro/data-flow.svg" alt="單向資料流：State 經過 Template 渲染成 DOM，使用者操作觸發事件處理函式，再修改 State" width="640" height="200" loading="lazy" decoding="async">
  <figcaption>狀態只會從一個方向流向畫面，要改狀態必須透過事件</figcaption>
</figure>

在元件之間也是同一條規則：

- **父傳子用 props**：子元件不能直接改 props，只能讀
- **子傳父用事件**：子元件 `emit` 事件，由父元件決定要不要改自己的狀態

這個限制看起來麻煩，但換來的是「資料從哪裡被改的」永遠有跡可循，專案變大之後除錯會輕鬆許多

## 這個系列接下來讀什麼

這個系列接下來依序是：

1. 下一篇看 [Vue 2 的 Options API](/posts/vue2-options-api/)，因為很多現有專案仍在使用，讀得懂它才能維護與升級
2. 再進入 [Vue 3 的 Composition API 與元件設計](/posts/vue3-component-design/)
3. 之後逐篇深入[響應式原理](/posts/vue-reactivity-internals/)、[Composable](/posts/vue-composables-patterns/)、[TypeScript](/posts/vue-typescript-components/)、[Pinia](/posts/pinia-store-design/)、[路由](/posts/vue-router-data-loading/)、[效能](/posts/vue-rendering-performance/)與[測試](/posts/vue-testing/)
4. 接著是 [Nuxt 的資料取得](/posts/nuxt3-data-fetching/)，以及 [Vue 與 React 怎麼選](/posts/vue-vs-react/)
5. 最後三篇處理後台專案一定會碰到的題目：[UI 元件庫的選型與封裝](/posts/vue-ui-library/)、[伺服器資料的快取與失效](/posts/vue-server-state/)、[登入與權限](/posts/vue-admin-auth/)

不想照順序讀的話，可以依手上的專案挑：

- **做後台**：先讀元件設計、Pinia、路由，再讀元件庫、伺服器資料、登入與權限這三篇，最後補測試
- **做形象網站或需要 SEO 的頁面**：先讀 [SSR 還是 CSR](/posts/ssr-csr-nuxt3/) 決定渲染方式，再讀 Nuxt 的資料取得

## 自我檢查

- 能說出 `v-if` 與 `v-show` 的差別，以及各自適合的情境嗎
- 能解釋為什麼 `v-for` 不該用陣列索引當 `key` 嗎
- 能說明 `v-model` 在文字輸入框上是哪兩個東西的組合，換成 checkbox 又有什麼不同嗎
- 能講出父子元件之間資料傳遞的方向與限制嗎
- 能說出不用框架時，狀態與畫面同步為什麼會越來越難維護嗎
- 能對照 Vue、React、Angular 在響應式模型與官方整合度上的差異嗎
- 手上的 .NET 系統該用 Razor Pages、Blazor 還是獨立的 Vue 專案，能說出理由嗎
