---
title: Vue 的伺服器資料：快取鍵、存檔後失效與樂觀更新
description: "編輯頁存檔了，清單頁為什麼還是舊的？API 資料該放 Pinia 還是別的地方？這篇用一個可以實跑的 70 行快取說明共用、過期與失效的原理，再比較手寫 useFetch、TanStack Query、Pinia Colada 與 Nuxt useFetch，並整理快取鍵、存檔後失效與樂觀更新的寫法"
pubDate: 2026-12-25
tags: [vue, frontend, state-management]
series: vue
seriesOrder: 14
---

後台有個很常見的回報：「我把商品分類改名了，回到清單還是舊的，重新整理才對」，查下去通常是同一份分類在三個地方各存了一份，清單頁的 `ref`、篩選下拉選單的 `ref`，還有某人為了省請求放進 store 的那一份，存檔時只更新了其中一個

這不是哪一行寫錯，而是把伺服器的資料當成自己的狀態在管，這一篇先講清楚兩者差在哪裡，再用一個可以實跑的小快取說明原理，最後比較現成的選擇

## 伺服器資料為什麼要另外管

[Pinia 那篇](/posts/pinia-store-design/)把狀態分成四類，伺服器資料是其中一類，它和彈窗開關這種狀態有三個根本的不同：

- **你手上的只是副本**：真正的資料在後端，別人隨時可能改掉它，所以要回答「放多久算過期」
- **很多地方要同一份**：清單、下拉選單、明細頁都可能要分類資料，要回答「怎麼共用、怎麼不重複請求」
- **寫入之後副本就錯了**：存檔成功的那一刻，所有相關的副本都要更新，要回答「怎麼通知它們」

用 `ref` 或 store 存，這三題都得自己寫，而且每一頁寫得不太一樣，把它們集中解決的東西，就是資料請求函式庫的快取

## 用 70 行寫一個最小的快取

下面這個 `useQuery` 只靠 Vue，用來說明原理，不是要你拿去正式專案用：

```ts
import { computed, shallowReactive, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'

type Key = readonly (string | number)[]

interface Entry {
  key: Key
  data: unknown
  error: Error | null
  loading: boolean
  updatedAt: number // 0 代表還沒抓過，或已經失效
  users: number // 畫面上有幾個元件在用
  run: number // 第幾次請求，用來丟掉過期的回應
  load: () => Promise<unknown>
}

// 只適合純瀏覽器應用，SSR 時模組狀態會被所有請求共用
const entries = new Map<string, Entry>()

async function fetchEntry(e: Entry) {
  const run = ++e.run
  e.loading = true
  try {
    const data = await e.load()
    if (run !== e.run) return
    e.data = data
    e.error = null
    e.updatedAt = Date.now()
  } catch (err) {
    if (run === e.run) e.error = err as Error
  } finally {
    if (run === e.run) e.loading = false
  }
}

export function useQuery<T, const K extends Key>(options: {
  key: MaybeRefOrGetter<K>
  query: (key: K) => Promise<T>
  staleTime?: number
}) {
  const current = shallowRef<Entry>()

  watch(() => JSON.stringify(toValue(options.key)), (hash, _old, onCleanup) => {
    const key = toValue(options.key)
    let e = entries.get(hash)
    if (!e) {
      e = shallowReactive<Entry>({
        key, data: undefined, error: null, loading: false,
        updatedAt: 0, users: 0, run: 0, load: () => options.query(key),
      })
      entries.set(hash, e)
    }
    const entry = e
    entry.users++
    onCleanup(() => entry.users--) // 換鍵或元件卸載時都會執行
    current.value = entry
    const stale = Date.now() - entry.updatedAt >= (options.staleTime ?? 0)
    if (stale && !entry.loading) fetchEntry(entry)
  }, { immediate: true })

  return {
    data: computed(() => current.value?.data as T | undefined),
    error: computed(() => current.value?.error ?? null),
    loading: computed(() => current.value?.loading ?? false),
  }
}

export async function invalidate(prefix: Key) {
  const hit = [...entries.values()].filter(e => prefix.every((part, i) => e.key[i] === part))
  for (const e of hit) e.updatedAt = 0
  await Promise.all(hit.filter(e => e.users > 0).map(fetchEntry))
}
```

核心是一張表，以**快取鍵**對應到資料，其餘都圍著它轉：

- **共用**：相同的鍵拿到同一個項目，不管幾個元件在用，項目上的 `loading` 為真時不會再發一次請求
- **過期**：`updatedAt` 加上 `staleTime` 決定要不要重抓，還沒過期就直接用，已經過期的話先顯示舊資料，同時在背景更新
- **失效**：`invalidate` 把符合的項目標成過期，正在畫面上的立刻重抓，沒人在用的等下次用到再說
- **`run` 編號**：失效時可能有一個更早的請求還在路上，它帶回來的是存檔前的資料，編號對不上就丟掉
- **鍵當參數傳給 `query`**：查詢函式只看鍵，不從外面讀 `page.value`，這樣任何時候重抓，拿到的都是這把鍵該有的資料

用兩個畫面驗證，`effectScope` 在這裡代替兩個元件：

```ts
import { it, expect } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { effectScope, ref } from 'vue'
import { useQuery, invalidate } from './miniQuery'

let name = '飲料'
const calls: string[] = []
const listCategories = async (key: readonly (string | number)[]) => {
  calls.push(key.join('/'))
  return `${name}（第 ${key[1]} 頁）`
}

it('相同的鍵共用資料，失效後重抓', async () => {
  const page = ref(1)
  const screenA = effectScope()
  const screenB = effectScope()
  const use = (p: () => number) =>
    useQuery({ key: () => ['categories', p()], query: listCategories, staleTime: 60_000 })

  // 兩個畫面同時要第 1 頁，只發一次請求
  const a = screenA.run(() => use(() => 1))!
  const b = screenB.run(() => use(() => page.value))!
  await flushPromises()
  expect(calls).toEqual(['categories/1'])
  expect(a.data.value).toBe('飲料（第 1 頁）')

  // B 換到第 2 頁是另一把鍵，換回第 1 頁直接用快取
  page.value = 2
  await flushPromises()
  page.value = 1
  await flushPromises()
  expect(calls).toEqual(['categories/1', 'categories/2'])

  // 存檔後讓整組失效：正在顯示的第 1 頁立刻重抓，第 2 頁等下次用到才抓
  name = '冷飲'
  await invalidate(['categories'])
  expect(calls).toEqual(['categories/1', 'categories/2', 'categories/1'])
  expect(a.data.value).toBe('冷飲（第 1 頁）')
  expect(b.data.value).toBe('冷飲（第 1 頁）')

  page.value = 2
  await flushPromises()
  expect(b.data.value).toBe('冷飲（第 2 頁）')
  screenA.stop()
  screenB.stop()
})
```

真正的函式庫還處理了很多這裡沒有的事：沒人用的資料要清掉、失敗重試、切回視窗時更新、SSR、開發者工具，這也是不該把手寫版一直養大的原因

## 四種做法怎麼選

以下是 2026 年 12 月的狀況，TanStack Query 為 5.108 版，Pinia Colada 為 2.0 版，兩者都是 MIT 授權：

| | 手寫 `useFetch` | TanStack Query | Pinia Colada | Nuxt `useFetch` |
| --- | --- | --- | --- | --- |
| 共用與去除重複 | 沒有 | 鍵相同就共用 | 鍵相同就共用 | 不同元件要明寫同一個 `key` |
| 多久算過期 | 沒有這個概念 | 預設 0，立刻過期 | 預設 5 秒 | 沒有這個概念 |
| 自動重抓 | 網址改變時 | 掛載、切回視窗、恢復連線 | 掛載、切回視窗、恢復連線 | 參數改變時 |
| 沒人用之後 | 跟著元件消失 | 保留 5 分鐘 | 保留 5 分鐘 | 最後一個元件卸載就清掉 |
| 存檔後失效 | 自己通知 | 依鍵的前綴整組失效 | 依鍵的前綴整組失效 | `refreshNuxtData` 指定完整的鍵 |
| 失敗重試 | 沒有 | 預設 3 次 | 要另外裝外掛 | GET 遇到特定狀態碼重試 1 次 |

依專案挑：

- **一兩個頁面、資料不共用**：手寫的 [`useFetch`](/posts/vue-composables-patterns/) 就夠
- **內容型的 Nuxt 網站**：用[內建的 `useFetch`](/posts/nuxt3-data-fetching/)，它的重點是伺服器抓過的資料不要在瀏覽器再抓一次，不是跨頁快取
- **後台，清單與編輯頁來回切**：TanStack Query 或 Pinia Colada，互動多的 Nuxt 後台也適合，兩者都支援 SSR
- **兩個之間猶豫**：團隊也寫 React，或希望重試、輪詢直接內建，選 TanStack Query，已經用 Pinia，想要更小、更貼近 Vue 寫法的，選 Pinia Colada，2.0 版需要 Vue 3.5.41 以上

觀念完全相通，差在名稱，`queryKey` 與 `queryFn` 在 Pinia Colada 叫 `key` 與 `query`，官方有一份[對照表](https://pinia-colada.esm.dev/cookbook/migration-tvq.html)

下面的程式碼以 TanStack Query 為主，Pinia Colada 不同的地方另外標出，這幾段依官方文件撰寫，沒有像前面的小快取那樣附測試

## 快取鍵：查詢用到什麼，鍵就放什麼

```ts
// queries/products.ts
import { toValue, type MaybeRef } from 'vue'
import { useQuery, keepPreviousData } from '@tanstack/vue-query'
import { fetchProduct, fetchProducts, type ProductFilters } from '@/api/products'

export function useProductList(filters: MaybeRef<ProductFilters>) {
  return useQuery({
    queryKey: ['products', 'list', filters],
    queryFn: ({ signal }) => fetchProducts(toValue(filters), signal),
    staleTime: 60_000,
    placeholderData: keepPreviousData, // 換頁時先留著上一頁，不要閃成空白
  })
}

export function useProduct(id: MaybeRef<number>) {
  return useQuery({
    queryKey: ['products', 'detail', id],
    queryFn: ({ signal }) => fetchProduct(toValue(id), signal),
  })
}
```

- **從大到小排**：資源、種類、參數，之後才能用 `['products']` 讓整組失效，或只針對 `['products', 'detail', 7]`
- **會影響結果的參數都要在鍵裡**：漏掉排序欄位的話，換了排序還是拿到舊的那份，這是最常見的錯
- **鍵裡放 `ref`，不要放 `.value`**：寫成 `filters.value` 就只剩當下的值，條件改變也不會重抓，Pinia Colada 相反，鍵裡不能放 `ref`，要整個寫成函式 `key: () => ['products', 'list', filters.value]`
- **型別要一致**：`7` 和 `'7'` 是不同的鍵，路由參數永遠是字串，進來時先轉成數字
- **集中寫在一個檔案**：查詢都包成 `useProductList` 這種 Composable，頁面不要自己拼鍵，否則失效時會漏掉拼錯的那一個

`fetchProducts` 裡要自己檢查 `res.ok` 並拋出錯誤，`fetch` 遇到 404 或 500 不會拋錯，函式庫會以為成功了，把錯誤訊息當成資料存起來

重試也要調整，預設會重試三次，間隔從一秒開始加倍，404 或 403 再試幾次都一樣，使用者卻要多等好幾秒才看到錯誤，假設 API 層拋出帶有 `status` 的 `HttpError`：

```ts
retry: (failureCount, error) =>
  !(error instanceof HttpError && error.status < 500) && failureCount < 3,
```

## 存檔後：讓相關的快取失效

```ts
import { useMutation, useQueryClient } from '@tanstack/vue-query'
import { saveProduct, type Product } from '@/api/products'

export function useSaveProduct() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (product: Product) => saveProduct(product),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['products'] }),
  })
}
```

一行就取代了「通知清單頁、通知下拉選單」，所有 `['products', …]` 開頭的查詢都會標成過期，畫面上正在用的立刻重抓，其他的等下次打開，Pinia Colada 的寫法是 `useQueryCache().invalidateQueries({ key: ['products'] })`

- **寧可多失效，不要漏**：多失效只是多一次請求，漏掉就是開頭那個問題，先用最大的範圍，真的太多請求再縮小
- **別的資源也可能受影響**：改分類名稱時，商品清單上也印著分類名，兩組都要失效
- **把 Promise 回傳**：`onSuccess` 回傳 `invalidateQueries` 的結果，`isPending` 會等到清單重抓完才變回 `false`，按鈕恢復時資料已經是新的
- **失效只在這個瀏覽器分頁有效**：別的使用者改的資料要靠過期時間、切回視窗時重抓，或伺服器推播

用 Nuxt 內建的 `useFetch` 時，清單要明寫 `key: 'products'`，存檔後呼叫 `refreshNuxtData('products')`，它比對的是完整的鍵，沒有前綴這回事，不同篩選條件各用一把鍵時就得自己列出來

### 編輯表單要複製一份

查詢的結果是共用的快取，直接改它，等於還沒存檔就動到其他畫面在看的那一份，所以不要拿來綁 `v-model`，TanStack Query 也把結果設成唯讀，綁了也改不動，進編輯頁時複製一份當草稿，存檔成功再失效：

```ts
const { data: product } = useProduct(id)
const draft = ref<Product>()

watch(product, (p) => {
  if (p && draft.value?.id !== p.id) draft.value = structuredClone(toRaw(p))
}, { immediate: true })
```

條件裡比對 `id` 是必要的，切回視窗時函式庫會在背景重抓，少了這個判斷，使用者打到一半的內容會被新資料蓋掉

## 樂觀更新：先改畫面，失敗再退回

切換上架狀態這種小動作，等一趟網路才有反應會覺得卡，樂觀更新是先改快取、再等伺服器回應：

```ts
import { useMutation, useQueryClient } from '@tanstack/vue-query'
import { setProductActive, type Product } from '@/api/products'

export function useToggleProduct() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: number; active: boolean }) => setProductActive(input),
    onMutate: async (input) => {
      const queryKey = ['products', 'detail', input.id]
      await queryClient.cancelQueries({ queryKey })
      const previous = queryClient.getQueryData<Product>(queryKey)
      queryClient.setQueryData<Product>(queryKey, (old) => old && { ...old, active: input.active })
      return { previous }
    },
    onError: (_error, input, result) => {
      if (result?.previous) queryClient.setQueryData(['products', 'detail', input.id], result.previous)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['products'] }),
  })
}
```

四個步驟缺一不可：

1. **先取消進行中的查詢**：不然較早送出的請求回來時，會把剛改好的畫面蓋回去
2. **留下舊值**：失敗時才有東西可以退，更新快取要產生新物件，不能直接改舊的
3. **失敗就退回**：同時要讓使用者知道，畫面自己跳回去卻沒有訊息，比慢半秒更糟
4. **不管成敗都失效**：最後以伺服器的資料為準

這個範例只先改了明細，清單會等失效後重抓才變，如果開關就在清單上，還有更省事的做法：不碰快取，送出期間用 mutation 的 `variables` 顯示新值，成功後失效，失敗時畫面自然回到原樣，不用寫退回

適合樂觀更新的是**幾乎不會失敗、失敗了也沒關係**的動作，例如按讚、切換開關、調整排序，付款、扣庫存、送審這類要等伺服器判斷的，就老實顯示處理中，使用者看到成功就離開了，之後才反悔很難補救

## 常見陷阱

- **把查詢結果再抄進 Pinia**：抄完就有兩份，失效只會更新其中一份，其他地方要用就再呼叫一次同一個 `useProduct`，鍵相同，拿到的就是同一份
- **登出後沒有清快取**：下一個人在同一個分頁登入，會先看到上一個人的資料，登出時呼叫 `queryClient.clear()`，或整頁重新載入，和登入流程怎麼搭配見[後台登入與權限](/posts/vue-admin-auth/)
- **看到重複請求就把 `staleTime` 調成無限大**：先弄清楚是哪個預設行為造成的，很少變的分類、縣市可以設長一點，訂單狀態這種會被別人改的維持短的
- **SSR 共用同一個快取**：伺服器端每個請求都要有自己的 `QueryClient`，放在模組頂層會讓使用者看到彼此的資料，Pinia Colada 在 Nuxt 用官方的 `@pinia/colada-nuxt` 模組
- **什麼都放進來**：彈窗開關、購物車草稿不是伺服器資料，留在元件或 store

## 自我檢查

- 能說出伺服器資料和元件狀態的三個差別嗎
- 清單有篩選、排序、分頁，快取鍵裡要放哪些東西
- 存檔後呼叫失效，畫面上正在用的和沒在用的查詢各會怎樣
- 編輯表單為什麼不能直接綁查詢結果，背景重抓時又為什麼要比對 `id`
- 能說明樂觀更新的四個步驟，以及哪些操作不該用嗎

資料和元件都有了，後台還差最後一塊：誰可以看到什麼，見[下一篇的登入與權限](/posts/vue-admin-auth/)
