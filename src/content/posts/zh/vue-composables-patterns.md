---
title: Vue Composable 設計：重用狀態邏輯、清理副作用與取消請求
description: "Mixins 的來源不明與命名衝突，Composable 怎麼解？這篇用 useCounter、useMouse、useFetch 三個範例，整理 Composable 的寫法、副作用清理、請求競態處理、設計守則、怎麼用 Vitest 測試，以及什麼時候該把手寫的 useFetch 換掉"
pubDate: 2026-12-21
tags: [vue, frontend, typescript]
series: vue
seriesOrder: 5
---

[上一篇](/posts/vue-reactivity-internals/)講完響應式的原理，這一篇把它用在日常最常做的事：把「有狀態的邏輯」從元件裡抽出來重用，Vue 3 的答案是 **Composable**，本質上就是一個以 `use` 開頭、內部使用響應式 API 的普通函式

## Composable 是什麼

最簡單的例子是計數器：

```ts
import { ref, computed } from 'vue'

export function useCounter(initial = 0) {
  const count = ref(initial)
  const double = computed(() => count.value * 2)
  const inc = () => count.value++
  const reset = () => {
    count.value = initial
  }
  return { count, double, inc, reset }
}
```

它的特性很直接：

- **命名慣例**：以 `use` 開頭，例如 `useCounter`、`useMouse`
- **每次呼叫都建立獨立的狀態**：兩個元件各自呼叫 `useCounter()`，彼此不會互相影響，想要共用狀態時才需要把狀態放在函式外面，或是改用 Pinia，放在函式外面只適合純瀏覽器應用，SSR 時模組在伺服器上只初始化一次，所有使用者的請求會共用同一份狀態，造成資料外洩
- **回傳 ref 與函式的物件**：呼叫端可以解構取用，不會像 `reactive` 那樣失去響應

```ts
const a = useCounter(5)
a.inc()
console.log(a.count.value, a.double.value) // 6 12

const b = useCounter()
b.inc()
console.log(a.count.value, b.count.value) // 6 1，兩者互不影響
```

## 相較於 Mixins 解決了什麼

[Vue 2 那篇](/posts/vue2-options-api/)列了 Mixins 的三個結構性問題，Composable 逐一解掉：

| 問題 | Mixins | Composable |
| --- | --- | --- |
| 來源不明 | `this.loading` 不知道來自哪個 mixin | `const { loading } = useFetch()`，來源一目了然 |
| 命名衝突 | 同名屬性靜默覆蓋 | 解構時可以直接改名：`const { loading: userLoading } = ...` |
| 隱性耦合 | mixin 偷偷依賴元件的某個欄位 | 依賴只能透過參數傳進去，函式簽名就是契約 |

## 有副作用的 Composable：清理是責任

純狀態的 Composable 不需要收尾，但只要碰到事件監聽、計時器、WebSocket，就必須在不再使用時清掉，否則元件卸載後它還在背景跑，這是記憶體洩漏與詭異 bug 的主要來源

Vue 提供 `onScopeDispose`，在「目前的 effect 範圍」停止時執行清理，元件卸載時，它的範圍會被一併停止：

<figure class="diagram" tabindex="0">
  <img src="/diagrams/vue-composables-patterns/composable-scope.svg" alt="元件的 setup 呼叫多個 composable，各 composable 註冊的清理函式都歸屬同一個 Effect Scope，元件卸載時統一清理" width="640" height="230" loading="lazy" decoding="async">
  <figcaption>清理函式掛在 Effect Scope 上，不需要元件逐一記得呼叫</figcaption>
</figure>

```ts
import { ref, onScopeDispose } from 'vue'

// SSR 時沒有 window，target 會是 undefined，直接略過
const defaultWindow = typeof window === 'undefined' ? undefined : window

export function useEventListener<K extends keyof WindowEventMap>(
  target: EventTarget | undefined,
  type: K,
  handler: (e: WindowEventMap[K]) => void,
): void
export function useEventListener(
  target: EventTarget | undefined,
  type: string,
  handler: (e: Event) => void,
) {
  if (!target) return
  target.addEventListener(type, handler)
  onScopeDispose(() => target.removeEventListener(type, handler))
}

export function useMouse(target: EventTarget | undefined = defaultWindow) {
  const x = ref(0)
  const y = ref(0)
  useEventListener(target, 'mousemove', e => {
    x.value = e.clientX
    y.value = e.clientY
  })
  return { x, y }
}
```

這裡示範了 Composable 的另一個優勢：**Composable 可以呼叫 Composable**，`useMouse` 把「註冊與移除監聽」委託給 `useEventListener`，自己只管座標

選擇 `onScopeDispose` 而不是 `onUnmounted` 有一個實際理由：前者不依賴元件，在元件之外，例如單元測試或手動建立的 `effectScope` 裡也能運作，用 Node.js 驗證時，停止範圍後事件就不會再更新狀態：

```js
import { effectScope } from 'vue'

const eventTarget = new EventTarget()
const scope = effectScope()
const mouse = scope.run(() => useMouse(eventTarget))
const move = (clientX, clientY) =>
  eventTarget.dispatchEvent(Object.assign(new Event('mousemove'), { clientX, clientY }))

move(10, 20)
console.log(mouse.x.value, mouse.y.value) // 10 20
scope.stop()
move(99, 99)
console.log(mouse.x.value, mouse.y.value) // 10 20，監聽已被移除
```

## 非同步 Composable：取消與競態

資料請求是最常見的 Composable，也是最容易寫出競態（race condition）的地方：使用者快速切換條件，先送出的慢請求比後送出的快請求更晚回來，畫面就被舊資料蓋掉

```ts
import { ref, shallowRef, watchEffect, toValue, type MaybeRefOrGetter } from 'vue'

export function useFetch<T>(url: MaybeRefOrGetter<string>) {
  const data = shallowRef<T | null>(null)
  const error = ref<Error | null>(null)
  const loading = ref(false)

  watchEffect(async onCleanup => {
    const controller = new AbortController()
    onCleanup(() => controller.abort()) // 依賴改變、重新執行前，取消上一次的請求
    loading.value = true
    error.value = null
    try {
      const res = await fetch(toValue(url), { signal: controller.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      data.value = await res.json()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') error.value = e as Error
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  })

  return { data, error, loading }
}
```

幾個細節是這段程式碼的重點：

- **`onCleanup`**：`watchEffect` 重新執行之前會先呼叫它，這裡用來 `abort()` 上一次還沒回來的請求
- **忽略 `AbortError`**：被主動取消不是錯誤，不應該顯示給使用者
- **`finally` 裡檢查 `aborted`**：被取消的舊請求不能把 `loading` 設回 `false`，否則新請求還在跑，畫面卻顯示完成
- **`shallowRef` 存資料**：回應通常整批替換，不需要深層響應式

用一個模擬的 `fetch` 驗證：先請求 `/slow`（100ms），20ms 後把網址換成 `/fast`（10ms），結果最終 `data` 是 `/fast` 的內容，`loading` 為 `false`，`error` 為 `null`，慢請求被取消，沒有蓋掉新資料

## 設計守則

- **參數用 `MaybeRefOrGetter`，內部用 `toValue`**：呼叫端可以傳字串、`ref` 或 getter，傳入 `ref` 就得到自動重新請求，這是上面 `useFetch` 能隨網址變動的原因
- **在 `setup` 的同步階段呼叫**：`onScopeDispose`、`onMounted` 這類 API 需要知道「目前屬於哪個範圍」，在一般 async 函式的 `await` 之後或事件處理函式裡呼叫就找不到範圍，會失效並出現警告，`<script setup>` 的頂層 `await` 是例外，編譯器會自動還原目前的元件
- **回傳「ref 組成的普通物件」**：不要回傳 `reactive` 物件，呼叫端解構就會失去響應
- **副作用一定要有清理**：寫下 `addEventListener`、`setInterval`、`new WebSocket` 的同時，就把對應的移除寫好
- **單一職責**：一個 Composable 只處理一件事，需要組合就讓 Composable 呼叫其他 Composable，例如 `useMouse` 呼叫 `useEventListener`
- **回傳值要有一致的形狀**：非同步類的固定回傳 `data`、`error`、`loading`，團隊裡的 Composable 才有統一的使用體驗

## 在元件裡使用

```vue
<script setup lang="ts">
import { ref, computed } from 'vue'
import { useFetch } from '@/composables/useFetch'

interface User {
  id: number
  name: string
}

const userId = ref(1)
const url = computed(() => `/api/users/${userId.value}`)
const { data: user, error, loading } = useFetch<User>(url)
</script>

<template>
  <button @click="userId++">下一位</button>
  <p v-if="loading">載入中</p>
  <p v-else-if="error">失敗：{{ error.message }}</p>
  <p v-else-if="user">{{ user.name }}</p>
</template>
```

元件只剩下「要什麼資料、怎麼顯示」，請求、取消、錯誤處理全在 Composable 裡

## 用 Vitest 測試 Composable

寫法看它有沒有依賴元件，環境設定見 [Vue 元件測試](/posts/vue-testing/)

**只用響應式 API 與 `onScopeDispose` 的**，在 `effectScope` 裡呼叫就好，還能順便驗證清理，下面測的是前面的 `useFetch`：

```ts
import { it, expect, vi, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { effectScope, ref } from 'vue'
import { useFetch } from './useFetch'

afterEach(() => vi.unstubAllGlobals())

it('網址改變會重抓，scope 停止後不再抓', async () => {
  const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify({ url })))
  vi.stubGlobal('fetch', fetchMock)

  const url = ref('/a')
  const scope = effectScope()
  const { data } = scope.run(() => useFetch<{ url: string }>(url))!
  await flushPromises()
  expect(data.value).toEqual({ url: '/a' })

  url.value = '/b'
  await flushPromises()
  expect(data.value).toEqual({ url: '/b' })

  scope.stop()
  url.value = '/c'
  await flushPromises()
  expect(fetchMock).toHaveBeenCalledTimes(2)
})
```

**用到 `onMounted` 這類生命週期或 `inject` 的**，直接呼叫只會得到警告，`onMounted` 的內容不會執行，這不代表它不能測，只是需要一個元件當宿主，例如這個設定頁面標題的 Composable：

```ts
import { inject, onMounted, onUnmounted, type InjectionKey } from 'vue'

export const SiteNameKey: InjectionKey<string> = Symbol('siteName')

export function usePageTitle(title: string) {
  const siteName = inject(SiteNameKey, '後台')
  onMounted(() => { document.title = `${title}｜${siteName}` })
  onUnmounted(() => { document.title = siteName })
}
```

寫一個 `withSetup` 把它掛在空元件裡，`provide` 也從這裡給，卸載時的行為同樣測得到：

```ts
import { it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import { usePageTitle, SiteNameKey } from './usePageTitle'

function withSetup<T>(composable: () => T, provide: Record<symbol, unknown> = {}) {
  let result!: T
  const wrapper = mount(
    { setup() { result = composable(); return () => null } },
    { global: { provide } },
  )
  return { result, wrapper }
}

it('掛載時設定標題，卸載時還原', () => {
  const { wrapper } = withSetup(() => usePageTitle('訂單'), { [SiteNameKey]: '門市後台' })
  expect(document.title).toBe('訂單｜門市後台')
  wrapper.unmount()
  expect(document.title).toBe('門市後台')
})
```

## 先查 VueUse 再自己寫

常見的需求大多已有社群維護的實作：[VueUse](https://vueuse.org/) 是以 Composable 組成的工具集，涵蓋滑鼠與鍵盤、`localStorage`、媒體查詢、計時器等，自己動手前先看看有沒有現成的，它同時也是學習 Composable 寫法的好範本

## 什麼時候該把手寫的 useFetch 換掉

上面的 `useFetch` 每個元件各抓各的，沒有快取，對只在一頁用到的資料這樣就夠了，出現下面任一個訊號，就換成專門的函式庫，不要再往裡面加功能：

- **同一份資料有好幾個畫面在用**：同一頁發了好幾次一樣的請求，或切回上一頁又要等一次載入
- **存檔之後要通知別人重抓**：在編輯頁改了名稱，清單頁還是舊的，開始有人用事件或 store 互相通知
- **開始替它加選項**：快取時間、重試、切回視窗時更新，一個個加上去，就是在重寫別人維護好的東西

選項有 TanStack Query、Pinia Colada，用 Nuxt 的則先看內建的 `useFetch`，怎麼選、快取鍵怎麼設計、存檔後怎麼失效，見 [Vue 的伺服器資料](/posts/vue-server-state/)

## 自我檢查

- 能說出 Composable 如何解決 Mixins 的三個問題嗎
- 能解釋為什麼清理邏輯要放在 `onScopeDispose` 或 `onCleanup` 嗎
- 能說明請求競態怎麼發生，以及 `AbortController` 加 `onCleanup` 怎麼解決嗎
- 能講出為什麼 Composable 要在 `setup` 同步階段呼叫嗎
- 用到 `onMounted` 的 Composable 要怎麼測，直接呼叫會發生什麼事
- 能說出三個該把手寫 `useFetch` 換掉的訊號嗎
