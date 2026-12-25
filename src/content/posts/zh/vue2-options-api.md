---
title: Vue 2 與 Options API：響應式限制、Mixins 與升級 Vue 3
description: "接手 Vue 2 舊專案該先看懂什麼？這篇整理 Options API 的結構與生命週期、Object.defineProperty 響應式為什麼抓不到新增屬性、Mixins 的隱性耦合，以及升級到 Vue 3 的路線與差異"
pubDate: 2026-12-21
tags: [vue, vue2, frontend, migration]
series: vue
seriesOrder: 2
---

[上一篇](/posts/vue-intro/)講了 Vue 的整體樣貌，這一篇回頭看 Vue 2，原因很實際：Vue 2 在 2023 年底已經停止維護（EOL），但現實中還有大量專案跑在它上面，接手這類舊系統時，讀不懂 Options API，連升級的評估都做不了

## Options API 長什麼樣

Vue 2 的元件是一個「選項物件」，不同種類的程式碼放進固定名稱的欄位：

```html
<!DOCTYPE html>
<html lang="zh-Hant">
<body>
  <div id="app">
    <input v-model="keyword" placeholder="搜尋" />
    <p>符合 {{ filtered.length }} 筆</p>
    <ul>
      <li v-for="item in filtered" :key="item">{{ item }}</li>
    </ul>
    <button @click="add">新增一筆</button>
  </div>

  <script src="https://cdn.jsdelivr.net/npm/vue@2.7.16/dist/vue.js"></script>
  <script>
    new Vue({
      el: '#app',
      data() {
        return { keyword: '', items: ['apple', 'banana', 'cherry'] }
      },
      computed: {
        filtered() {
          return this.items.filter(i => i.includes(this.keyword))
        },
      },
      watch: {
        keyword(newVal) {
          console.log('關鍵字變成', newVal)
        },
      },
      methods: {
        add() {
          this.items.push('item-' + (this.items.length + 1))
        },
      },
      mounted() {
        console.log('已掛載到 DOM')
      },
    })
  </script>
</body>
</html>
```

各欄位的分工：

- **`data`**：狀態，必須是回傳物件的函式，否則多個元件實例會共用同一份資料
- **`computed`**：有快取的衍生值，依賴沒變就不重算
- **`watch`**：資料變動時執行副作用
- **`methods`**：函式，內部用 `this` 存取其他欄位
- **生命週期鉤子**：`created`、`mounted`、`updated`、`beforeDestroy`、`destroyed`

Vue 3 把最後兩個改名為 `beforeUnmount` 與 `unmounted`，升級時最容易漏改

這種寫法的痛點在第 3 篇會詳細展開：同一個功能的程式碼散落在 `data`、`computed`、`methods`、`watch` 四個地方，元件一大就難以閱讀

## 響應式為什麼抓不到新增的屬性

Vue 2 的響應式建立在 `Object.defineProperty` 上，初始化元件時，Vue 會走訪 `data` 裡的每個屬性，把它轉成 getter 與 setter：

1. **getter**：被讀取時，記下「誰在用這個值」
2. **setter**：被寫入時，通知所有用到它的地方重新更新

問題出在「初始化時走訪一次」這個設計，之後才新增的東西 Vue 完全不知道：

```js
new Vue({
  el: '#app',
  data() {
    return { user: { name: 'Alice' }, list: ['a', 'b'] }
  },
  methods: {
    broken() {
      this.user.age = 30        // 新增屬性：畫面不會更新
      this.list[0] = 'z'        // 用索引改陣列：畫面不會更新
      this.list.length = 0      // 直接改長度：畫面不會更新
    },
    fixed() {
      this.$set(this.user, 'age', 30)  // 讓新屬性也變成響應式
      this.$set(this.list, 0, 'z')     // 或 this.list.splice(0, 1, 'z')
    },
  },
})
```

整理成一張表：

| 操作 | Vue 2 | 解法 |
| --- | --- | --- |
| 修改既有屬性 | 有效 | 不用處理 |
| 新增物件屬性 | 無效 | `this.$set` 或預先宣告屬性 |
| 刪除物件屬性 | 無效 | `this.$delete` |
| 用索引改陣列 | 無效 | `splice` 或 `this.$set` |
| `push`、`splice` 等方法 | 有效 | Vue 改寫了這些陣列方法 |

最穩妥的做法是在 `data` 裡就把所有會用到的屬性先宣告出來，哪怕初始值是 `null`

Vue 3 改用 `Proxy`，攔截的是「對整個物件的操作」而不是個別屬性，所以新增、刪除、索引寫入都能偵測，`$set` 因此被移除，原理會在響應式原理那篇對照講

## Mixins 與 Vuex 的代價

Options API 沒有函式式的組合手段，要重用邏輯最常見的做法是 **Mixins**，把選項物件合併進元件：

```js
const loadingMixin = {
  data() {
    return { loading: false }
  },
  methods: {
    async withLoading(fn) {
      this.loading = true
      try {
        return await fn()
      } finally {
        this.loading = false
      }
    },
  },
}

export default {
  mixins: [loadingMixin],
  methods: {
    async load() {
      await this.withLoading(() => fetch('/api/items'))
    },
  },
}
```

Mixins 在規模變大後有三個結構性問題：

- **來源不明**：元件裡用到的 `this.loading` 從哪來，必須一個個 mixin 去翻
- **命名衝突**：兩個 mixin 都有 `loading`，後者靜默覆蓋前者，沒有任何錯誤訊息
- **隱性耦合**：mixin 偷偷依賴元件裡的某個欄位，改名就壞

Vue 3 的 Composable 用「函式回傳你要的東西」解決這三件事，這是系列後面會談的主題

全域狀態在 Vue 2 時代由 **Vuex** 負責，流程是 `dispatch` 一個 action，action 提交 mutation，mutation 才能改 state，所有的狀態變更都能在開發者工具裡追蹤，代價是樣板程式碼很多，Pinia 取代了它

## 升級 Vue 3 的路線與差異

直接從 Vue 2 跳到 Vue 3 風險高，比較穩妥的是分階段：

1. **升到 Vue 2.7**：它是 Vue 2 的最終版本，向後移植了 Composition API 與 `<script setup>`，可以先用新寫法寫新程式碼，但底層仍是 Vue 2 的 getter 與 setter，前面講的新增屬性、索引寫入抓不到的限制照樣存在
2. **用遷移建置版（`@vue/compat`）**：它讓 Vue 3 以相容模式執行 Vue 2 的程式碼，並對每個過時用法在 console 發出警告，逐一修完再關掉相容模式
3. **換掉周邊套件**：Vue Router 3 升 4、Vuex 換成 Pinia、UI 套件找支援 Vue 3 的版本，這一步往往比框架本身更花時間
4. **把建構工具換成 Vite**：Vue CLI 已進入維護模式

升級時必須處理的主要差異：

- **`v-model`**：元件上的 `v-model` 在 Vue 2 預設是 `value` 屬性加 `input` 事件，Vue 3 改成 `modelValue` 加 `update:modelValue`，`.sync` 修飾符也被 `v-model:title` 這種帶參數的寫法取代
- **事件匯流排**：`$on`、`$off`、`$once` 被移除，用 `new Vue()` 當 event bus 的寫法要換成外部函式庫或 Pinia
- **Filters**：整個移除，改用方法或 computed
- **根節點**：Vue 3 的模板可以有多個根節點，反過來，依賴「單一根元素會自動繼承 class」的程式碼要檢查
- **生命週期改名**：`beforeDestroy` 與 `destroyed` 改為 `beforeUnmount` 與 `unmounted`
- **`$set` 與 `$delete`**：移除，直接賦值即可

## 接手舊專案的兩個建議

- **新功能不要再用 Options API 寫**：就算專案還在 Vue 2.7，也用 Composition API 寫新元件，之後升級時這些元件要改的地方最少
- **先盤點再升級**：列出專案用到的所有周邊套件並確認 Vue 3 支援狀態，卡住的通常是某個沒人維護的 UI 套件，而不是 Vue 本身

## 自我檢查

- 能說出 Vue 2 為什麼偵測不到新增的物件屬性嗎
- 能舉出 Mixins 的三個結構性問題嗎
- 能列出 Vue 2 升級 Vue 3 時 `v-model` 的差異嗎
- 能說明為什麼先升 Vue 2.7 再做遷移比直接跳版本安全嗎
