---
title: Pinia Store 設計：什麼該放進 store，setup store 怎麼寫，怎麼測試
description: "Vue 的 ref 與 reactive 已經能做響應式，為什麼還要 Pinia？哪些狀態應該放進 store，哪些留在元件？購物車的 setup store 怎麼寫、怎麼持久化、怎麼用 vitest 測試？這篇用一個可以跑通的例子說明"
pubDate: 2026-12-21
tags: [vue, pinia, state-management]
series: vue
seriesOrder: 7
---

上一篇講元件的型別，這一篇處理狀態：當同一份資料要被多個不相鄰的元件使用，光靠 props 一層一層往下傳會很痛苦，這時候就需要 store，Pinia 是 Vue 官方推薦的狀態管理函式庫，它的核心其實很薄，主要就是把 `ref`、`computed` 與函式組合成一個可以在任何地方取用的單例

範例可以在 Vitest 加上 jsdom 環境執行，不需要真的瀏覽器

## 什麼時候需要 store

不是所有狀態都應該放進 store，判斷的標準很簡單：

- **應該放進 store**：多個不相鄰的元件要讀寫、需要跨頁面保留（例如購物車、登入使用者）、需要在非元件的地方（路由守衛、API 攔截器）存取
- **應該留在元件**：只有這個元件會用的狀態，例如彈窗是否開啟、表單的草稿、輸入框的焦點

把所有狀態都丟進 store，會讓元件失去獨立性，而且每次改動都要追蹤是哪個地方寫入的，建議從元件開始，真的需要共享時再搬進 store

## setup store：用 Composition API 寫 store

Pinia 提供兩種寫法：options store（`state`、`getters`、`actions` 三個物件）與 setup store（傳入一個函式，像 `<script setup>` 一樣寫），setup store 與 Composition API 的寫法一致，型別推導也比較直接，這一篇使用它

```ts
import { defineStore, skipHydrate } from 'pinia'
import { ref, computed, watch } from 'vue'

export interface CartItem {
  id: string
  name: string
  price: number
  qty: number
}

const KEY = 'cart'

function load(): CartItem[] {
  if (typeof localStorage === 'undefined') return []
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}

export const useCartStore = defineStore('cart', () => {
  const items = ref<CartItem[]>(load())

  const total = computed(() => items.value.reduce((sum, it) => sum + it.price * it.qty, 0))
  const count = computed(() => items.value.reduce((n, it) => n + it.qty, 0))

  watch(
    items,
    (v) => {
      if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(v))
    },
    { deep: true },
  )

  function add(product: Omit<CartItem, 'qty'>) {
    const found = items.value.find((it) => it.id === product.id)
    if (found) found.qty++
    else items.value.push({ ...product, qty: 1 })
  }

  function remove(id: string) {
    items.value = items.value.filter((it) => it.id !== id)
  }

  // 結帳成功後扣掉已送出的數量，結帳期間新加的商品會留下
  function removeSent(sent: CartItem[]) {
    const sentQty = new Map(sent.map((it) => [it.id, it.qty]))
    items.value = items.value
      .map((it) => ({ ...it, qty: it.qty - (sentQty.get(it.id) ?? 0) }))
      .filter((it) => it.qty > 0)
  }

  function clear() {
    items.value = []
  }

  // skipHydrate：瀏覽器端保留 load() 讀到的內容，不被 SSR 傳來的空陣列覆蓋
  return { items: skipHydrate(items), total, count, add, remove, removeSent, clear }
})
```

對應到 options store 的概念：`ref` 是 state，`computed` 是 getters，函式是 actions，setup store 裡的一般函式不需要特別標記，只要 `return` 出去就會成為 action，state 也必須全部 `return`，漏掉的 `ref` 不會被 Pinia 當成 state，SSR、DevTools 與持久化外掛都會失效

`load()` 在 store 建立時讀取 localStorage，`watch` 則在資料變動時寫回去，兩個地方都先判斷 `localStorage` 是否存在，因為在伺服器端渲染（SSR）時沒有瀏覽器的儲存空間，Nuxt 這類框架會在每個請求建立獨立的 Pinia 實例，所以這個 store 不會在請求之間互相污染，但光有 `typeof` 的判斷還不夠：伺服器端的購物車一定是空的，瀏覽器接手時 Pinia 會用這個空陣列覆蓋 `load()` 讀到的內容，`watch` 再把空陣列寫回 localStorage，使用者的購物車就被清空了，`skipHydrate` 就是用來跳過這次覆蓋，另外，伺服器與瀏覽器的購物車內容不同，顯示它的元件要包在 `<ClientOnly>` 裡，避免 hydration 不一致

## 非同步 action 與錯誤處理

結帳是典型的非同步流程，需要 loading 與錯誤狀態，並且只有成功才把已結帳的商品移出購物車：

```ts
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { useCartStore, type CartItem } from './cart'

export const useCheckoutStore = defineStore('checkout', () => {
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function submit(send: (items: CartItem[]) => Promise<void>) {
    if (loading.value) return // 送出中，忽略重複點擊
    const cart = useCartStore()
    const sent = cart.items.map((it) => ({ ...it }))
    loading.value = true
    error.value = null
    try {
      await send(sent)
      cart.removeSent(sent)
    } catch (e) {
      error.value = (e as Error).message
    } finally {
      loading.value = false
    }
  }

  return { loading, error, submit }
})
```

幾個細節：

- `useCartStore()` 寫在 action 裡面而不是檔案頂層，因為 store 需要在 Pinia 實例已經啟用之後才能呼叫，寫在 action 裡會在實際使用時才取得
- 傳給 `send` 的是逐項複製的快照，只寫 `[...cart.items]` 不夠，因為裡面仍是同一批物件，使用者在 API 呼叫期間再加同一商品，`found.qty++` 會改到正在送出的數量
- 成功後用 `removeSent` 只扣掉已送出的數量，而不是 `clear()`，否則結帳期間新加的商品會一起消失
- 失敗時不清空購物車，這是有意的設計，使用者可以重試

## 解構會丟失響應式

這是 Pinia 最常見的錯誤：

```ts
const cart = useCartStore()
const { count } = cart // count 是一個數字，不再是 ref，之後不會更新
```

解構時 `count` 只拿到當下的值，之後 `cart.add(...)` 不會影響它，需要解構時用 `storeToRefs`，它只會保留 state 與 getters 的響應式，action 則直接取出函式：

```ts
import { storeToRefs } from 'pinia'

const cart = useCartStore()
const { items, count } = storeToRefs(cart) // count 仍然是 ref
const { add, remove } = cart // action 可以直接解構
```

## 測試：用 vitest 驗證 store

Store 不依賴元件，所以可以直接在 jsdom 環境測試，每個測試開始時清掉 localStorage 並建立新的 Pinia 實例，確保測試之間互不影響：

```ts
import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia, storeToRefs } from 'pinia'
import { nextTick } from 'vue'
import { useCartStore } from './stores/cart'
import { useCheckoutStore } from './stores/checkout'

const keyboard = { id: 'kb', name: '鍵盤', price: 990 }
const mouse = { id: 'ms', name: '滑鼠', price: 500 }

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})

describe('cart store', () => {
  it('同一商品加兩次只增加數量', () => {
    const cart = useCartStore()
    cart.add(keyboard)
    cart.add(keyboard)
    cart.add(mouse)
    expect(cart.items.length).toBe(2)
    expect(cart.count).toBe(3)
    expect(cart.total).toBe(990 * 2 + 500)
  })

  it('解構 store 會丟失響應式，storeToRefs 才保留', () => {
    const cart = useCartStore()
    const plainCount = cart.count
    const { count } = storeToRefs(cart)
    cart.add(keyboard)
    expect(plainCount).toBe(0)
    expect(count.value).toBe(1)
  })

  it('變動會寫入 localStorage', async () => {
    const cart = useCartStore()
    cart.add(mouse)
    await nextTick() // watch 預設在下一個 tick 才執行
    expect(JSON.parse(localStorage.getItem('cart')!)[0].id).toBe('ms')
  })
})

describe('checkout store', () => {
  it('送出成功會清空購物車', async () => {
    const cart = useCartStore()
    const checkout = useCheckoutStore()
    cart.add(keyboard)
    await checkout.submit(async () => {})
    expect(cart.items.length).toBe(0)
    expect(checkout.error).toBe(null)
    expect(checkout.loading).toBe(false)
  })

  it('結帳期間的變動不影響送出內容，新加的商品會留下', async () => {
    const cart = useCartStore()
    const checkout = useCheckoutStore()
    cart.add(keyboard)
    let sentQty = 0
    await checkout.submit(async (items) => {
      cart.add(keyboard)
      cart.add(mouse)
      sentQty = items[0].qty
    })
    expect(sentQty).toBe(1)
    expect(cart.items.map((it) => [it.id, it.qty])).toEqual([['kb', 1], ['ms', 1]])
  })

  it('送出失敗會保留購物車並記錄錯誤', async () => {
    const cart = useCartStore()
    const checkout = useCheckoutStore()
    cart.add(keyboard)
    await checkout.submit(async () => {
      throw new Error('付款失敗')
    })
    expect(cart.items.length).toBe(1)
    expect(checkout.error).toBe('付款失敗')
    expect(checkout.loading).toBe(false)
  })
})
```

`setActivePinia(createPinia())` 是測試時常用的寫法，它讓 `useCartStore()` 不需要在元件裡也能呼叫，`nextTick` 的等待也很重要，因為 `watch` 預設不會同步執行

## 常見陷阱

- **setup store 沒有 `$reset`**：options store 會自動提供 `$reset()`，setup store 則需要自己寫一個 `clear` 之類的 action，直接呼叫 `$reset()` 在開發模式會丟出錯誤，正式版則什麼都不做，也沒有任何提示
- **store 之間循環依賴**：A 與 B 在頂層互相呼叫，又直接讀對方的 state，其中一方會拿到還沒建立完成的 store，讀到 `undefined` 而且沒有錯誤訊息，把讀取放在 action 或 `computed` 裡，就能避開這個問題
- **把所有東西都放進 store**：表單草稿、彈窗開關這類只有單一元件使用的狀態，留在元件內比較好維護
- **直接改 state 而不經過 action**：小專案沒有問題，但隨著團隊變大，所有寫入都經過 action 會比較容易追蹤與測試

## 自我檢查

- 能說出哪些狀態應該放進 store，哪些應該留在元件嗎
- 能解釋為什麼解構 store 會丟失響應式，並用 `storeToRefs` 修正嗎
- 能說明為什麼 `useCheckoutStore` 裡要在 action 內才呼叫 `useCartStore` 嗎
- 能寫出測試，確認失敗的結帳不會清空購物車嗎
