---
title: Vue 3 響應式原理：Proxy、依賴追蹤與 ref、reactive 的陷阱
description: "改了一個值，Vue 怎麼知道哪些地方要更新？這篇用 40 行程式碼寫出迷你響應式系統，說明 track 與 trigger 的運作，並整理 ref、reactive、computed、shallowRef 最常踩的坑"
pubDate: 2026-12-21
tags: [vue, frontend, javascript]
series: vue
seriesOrder: 4
---

[Vue 2 那篇](/posts/vue2-options-api/)提過，Vue 2 靠 `Object.defineProperty` 偵測資料變動，所以抓不到新增的屬性，Vue 3 換成 `Proxy` 之後，這類限制消失了，但響應式的幾個「行為細節」依然是新手最常踩坑的地方，理解背後的機制，這些坑就不是玄學了

## 響應式的三個動作：追蹤、觸發、重新執行

整套機制可以濃縮成三件事：

- **追蹤（track）**：程式碼在 effect（例如模板渲染函式、`computed`、`watch`）內讀取響應式資料時，記下「這個 effect 依賴這筆資料」
- **觸發（trigger）**：資料被寫入時，查出所有依賴它的 effect
- **重新執行**：把這些 effect 重新跑一次，畫面或衍生值跟著更新

<figure class="diagram" tabindex="0">
  <img src="/diagrams/vue-reactivity-internals/track-trigger.svg" alt="讀取資料時 track 把目前的 effect 記進依賴表，寫入資料時 trigger 查依賴表並重新執行那些 effect" width="640" height="280" loading="lazy" decoding="async">
  <figcaption>依賴表以「物件、屬性、effect 集合」三層結構記錄誰用了什麼</figcaption>
</figure>

這張圖有一個關鍵：**依賴是在執行時動態收集的**，Vue 不會事先分析程式碼，而是 effect 跑起來時讀到什麼，就依賴什麼

## 用 40 行寫一個迷你版

下面這段是簡化的響應式核心，可以直接存成 `.mjs` 用 Node.js 執行：

```js
const targetMap = new WeakMap() // 物件 -> (屬性 -> effect 集合)
let activeEffect = null

function track(target, key) {
  if (!activeEffect) return
  let deps = targetMap.get(target)
  if (!deps) targetMap.set(target, (deps = new Map()))
  let dep = deps.get(key)
  if (!dep) deps.set(key, (dep = new Set()))
  dep.add(activeEffect)
}

function trigger(target, key) {
  targetMap.get(target)?.get(key)?.forEach(fn => fn())
}

function reactive(obj) {
  return new Proxy(obj, {
    get(target, key, receiver) {
      track(target, key)
      return Reflect.get(target, key, receiver)
    },
    set(target, key, value, receiver) {
      const ok = Reflect.set(target, key, value, receiver)
      trigger(target, key)
      return ok
    },
  })
}

function watchEffect(fn) {
  activeEffect = fn
  fn() // 執行時讀取資料，順便完成追蹤
  activeEffect = null
}

const state = reactive({ count: 0 })
watchEffect(() => console.log('count =', state.count))
state.count++
state.count++
```

輸出 `count = 0`、`count = 1`、`count = 2`，三個零件各司其職：

- **`Proxy` 的 `get`**：攔截讀取，呼叫 `track`
- **`Proxy` 的 `set`**：攔截寫入，呼叫 `trigger`
- **`watchEffect`**：把自己設成 `activeEffect` 再執行，讓執行期間的所有讀取都知道「是誰在讀」

這個版本是刻意簡化的，真正的 Vue 還處理了：巢狀物件在被讀取時才轉成響應式、effect 每次重跑都重新收集依賴並清掉不再用到的（迷你版只在第一次執行時收集，所以重現不了後面的陷阱三）、批次更新（同一個 tick 內多次修改只重新渲染一次）、陣列與 Map／Set 的特殊方法

## 為什麼 Proxy 比 defineProperty 好

`Object.defineProperty` 只能攔截「已存在屬性」的讀寫，`Proxy` 攔截的是對整個物件的操作：

| 操作 | Vue 2 | Vue 3 |
| --- | --- | --- |
| 新增屬性 | 偵測不到，需要 `$set` | 偵測得到 |
| 刪除屬性 | 偵測不到，需要 `$delete` | 偵測得到 |
| 用索引改陣列 | 偵測不到 | 偵測得到 |
| 初始化成本 | 一次走訪整棵物件樹 | 讀取到時才包裝，延遲處理 |

代價是 `Proxy` 無法被舊瀏覽器模擬，所以 Vue 3 不支援 IE 11

## ref 與 reactive 怎麼選

- **`ref`**：可以包任何型別，基本型別只能用 `ref`，讀寫要透過 `.value`，在模板中，頂層的 `ref` 會自動解開，不需要寫 `.value`，包在普通物件裡的 `ref` 則不會
- **`reactive`**：只能包物件（含陣列、Map、Set），讀寫不用 `.value`，看起來更像一般物件

`reactive` 有三個需要留意的限制：只能包物件、解構會失去響應、不能整個換掉

實務上單一規則比較省事：**預設一律用 `ref`**，雖然多打 `.value`，但行為一致，而且 `ref` 包物件時內部會自動用 `reactive`，深層同樣有響應式

## 四個最常見的陷阱

### 陷阱一：解構會失去響應

```js
import { reactive, toRefs } from 'vue'

const state = reactive({ count: 0 })

let { count } = state // 這一步只是把當下的數字 0 複製出來
state.count++
console.log('解構後的 count', count, '原物件', state.count)
// 解構後的 count 0 原物件 1

const { count: countRef } = toRefs(state) // 每個屬性變成指向原物件的 ref
state.count++
console.log('toRefs', countRef.value)
// toRefs 2
```

原因是響應式靠「讀取時經過 Proxy」才能追蹤，解構取出的是一個普通數字，早已離開 Proxy，要解構就用 `toRefs`，或是乾脆改用 `ref`，唯一的例外是 Vue 3.5 起的 `const { foo } = defineProps()`，編譯器會把 `foo` 改寫成 `props.foo`，所以仍有響應，但傳給 `watch` 或 Composable 時要寫成 `() => foo`

### 陷阱二：換掉整個 reactive 物件

```js
import { reactive, watchEffect, nextTick } from 'vue'

let state = reactive({ n: 1 })
watchEffect(() => console.log('n =', state.n))
await nextTick()

state = reactive({ n: 2 }) // 變數換成新物件
state.n++
await nextTick()
console.log('換物件後 effect 沒再執行')
```

只會印出一次 `n = 1`，因為 effect 當初追蹤的是**舊物件**，新物件是另一個 Proxy，沒有人依賴它，改用 `ref` 就沒有這個問題，替換時寫 `s.value = { n: 2 }`，依賴的是 `s.value` 這個讀取動作

```js
import { ref, watchEffect, nextTick } from 'vue'

const s = ref({ n: 1 })
watchEffect(() => console.log('ref n =', s.value.n))
await nextTick()
s.value = { n: 2 } // 會觸發，輸出 ref n = 2
```

### 陷阱三：以為依賴是固定的

`computed` 與 `watchEffect` 只依賴「這一次執行時實際讀到的資料」：

```js
import { ref, watchEffect, nextTick } from 'vue'

const flag = ref(true)
const x = ref('X')
const y = ref('Y')

watchEffect(() => console.log(flag.value ? x.value : y.value))
await nextTick() // 印出 X，此時依賴 flag 與 x

y.value = 'Y2'
await nextTick() // 沒有輸出，因為 y 還沒被讀過

flag.value = false
await nextTick() // 印出 Y2，這時依賴變成 flag 與 y
```

這是優點也是陷阱：條件分支沒走到的資料不會造成多餘更新，但如果 effect 提前 return，後面的資料在條件改變、effect 重跑之前都不會被追蹤，要是那個條件是普通變數而不是響應式資料，就永遠等不到重跑

### 陷阱四：把外部函式庫的實例放進 ref

圖表、地圖、編輯器這類函式庫會給你一個類別實例，順手存進 `ref`，它就被包成 Proxy，問題常常要到呼叫方法時才出現，而且錯誤訊息完全沒提到 Vue：

```js
import { ref, shallowRef } from 'vue'

class Chart {
  #points = []
  add(n) {
    this.#points.push(n)
    return this.#points.length
  }
}

const deep = ref(new Chart())
try {
  deep.value.add(1)
} catch (e) {
  console.log(e.message)
  // Cannot read private member #points from an object whose class did not declare it
}

const chart = shallowRef(new Chart())
console.log(chart.value.add(1)) // 1

const raw = new Chart()
console.log(ref(raw).value === raw, shallowRef(raw).value === raw) // false true
```

`this` 變成 Proxy 之後，讀不到類別的私有欄位，就算函式庫沒用私有欄位，內部拿實例做比對（`===`）或當成 `Map` 的鍵時，Proxy 和原物件也不是同一個，行為會變得很奇怪

實例用 `shallowRef` 保存（下一節會細講），它只追蹤「換了一個實例」，要放進 `reactive` 物件的某個欄位時，改用 `markRaw(instance)` 標記它永遠不要被包裝，另外，這些函式庫多半自己註冊了事件與計時器，記得在 `onBeforeUnmount` 呼叫它的銷毀方法（例如 `destroy()` 或 `dispose()`，名稱看函式庫文件），否則換頁幾次就會累積好幾份

## computed 的快取與 shallowRef

`computed` 只在依賴改變後才重新計算，其餘時間直接回傳快取：

```js
import { ref, computed } from 'vue'

const a = ref(1)
const b = computed(() => {
  console.log('compute')
  return a.value * 2
})

b.value // 印出 compute
b.value // 命中快取，不印
a.value++
b.value // 依賴變了，再印一次 compute
```

因此 `computed` 內應該是**沒有副作用的純計算**，要發請求、改別的狀態，用 `watch` 或 `watchEffect`，兩者的差別見下一節

另一個和效能相關的工具是 `shallowRef`，它只追蹤 `.value` 本身被替換，不深入內部：

```js
import { shallowRef, watch, nextTick } from 'vue'

const data = shallowRef({ a: 1 })
watch(data, () => console.log('shallow triggered'))

data.value.a = 2 // 改內層，不觸發
await nextTick()
data.value = { a: 3 } // 整個替換才觸發，輸出 shallow triggered
```

適合存放大型且只會整批替換的資料，例如幾萬筆的列表或圖表資料，省去讀取時逐層包成 Proxy 並追蹤的成本，之後的效能篇會再用到

## watch 與 watchEffect 怎麼選

兩者都用來執行副作用，差別在依賴由誰決定：

| | `watch` | `watchEffect` |
| --- | --- | --- |
| 依賴 | 自己指定來源，回呼裡讀到的不算 | 同步執行期間讀到的全部都算 |
| 第一次 | 來源改變才執行，加 `immediate: true` 才會先跑 | 建立時立刻執行 |
| 舊值 | 拿得到新值與舊值 | 拿不到 |

- **會打 API 的優先用 `watch`**：觸發條件寫在第一個參數，一眼就看得出什麼時候會重抓
- **讀到的都該觸發時用 `watchEffect`**：例如 [Composable 那篇](/posts/vue-composables-patterns/)的 `useFetch`，裡面只讀網址，少寫一次來源比較省事

用 `watchEffect` 打 API 時最容易多讀到東西，下面的 `keyword` 只是順手印出來，它一變也會重跑：

```js
import { ref, watch, watchEffect, nextTick } from 'vue'

const id = ref(1)
const keyword = ref('')

watch(id, (now, old) => console.log('watch', old, '->', now, keyword.value))
watchEffect(() => console.log('watchEffect', id.value, keyword.value)) // 立刻印出 watchEffect 1

keyword.value = 'vue'
await nextTick() // 只有 watchEffect 重跑：watchEffect 1 vue

id.value = 2
await nextTick() // 兩個都跑：watch 1 -> 2 vue、watchEffect 2 vue
```

反過來也會漏：`watchEffect` 傳入非同步函式時，第一個 `await` 之後才讀的資料不會被追蹤

**執行時機**也有陷阱，兩者的回呼預設都在元件更新自己的 DOM **之前**執行，在裡面量高度、捲到底部，拿到的是更新前的畫面，需要更新後的 DOM 時加上 `flush: 'post'`：

```js
watch(messages, () => {
  list.value.scrollTop = list.value.scrollHeight // list 是清單元素的模板 ref
}, { flush: 'post' })
```

## 自我檢查

- 能用自己的話說出 track、trigger 各在什麼時機被呼叫嗎
- 能解釋為什麼 `let { count } = reactive(...)` 之後 `count` 不會更新嗎
- 能說出 `ref` 與 `reactive` 各自的限制，以及為什麼換掉整個 `reactive` 物件會失效嗎
- 能說明為什麼 `computed` 裡不應該放副作用嗎
- 圖表實例該用什麼保存，直接放進 `ref` 會怎樣
- 在 `watch` 裡量元素高度，為什麼拿到的是舊的，要怎麼改
