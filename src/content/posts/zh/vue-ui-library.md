---
title: Vue UI 元件庫選型與封裝：後台表格、薄包裝與設計 token
description: "後台該選 Element Plus 這類有樣式的元件庫，還是無樣式元件自己上樣式？元件庫要不要包一層，屬性、事件、插槽與 v-model 怎麼轉送才不會越包越少？這篇用可以跑的假元件庫示範薄包裝、後台表格與設計 token 的接法"
pubDate: 2026-12-25
tags: [vue, frontend, design-system]
series: vue
seriesOrder: 13
---

假設一個後台有八十個頁面，每頁都直接用元件庫的表格，某天要把所有清單的空白提示從「No Data」改成「沒有符合條件的資料」，順便統一分頁列，就得改八十次，記取教訓的團隊會改成先包一層，結果包出來的輸入框少了 `placeholder`、少了清除按鈕，每缺一個功能就補一個 prop，最後大家又繞過它直接用原本的元件

兩種做法都會痛，差別在有沒有把「包什麼、怎麼轉送」想清楚，這一篇從選型開始，再用一個可以實跑的假元件庫示範薄包裝，元件本身怎麼拆，見[元件設計](/posts/vue3-component-design/)

## 先分清楚三種元件庫

| 類型 | 例子 | 拿到什麼 | 代價 |
| --- | --- | --- | --- |
| 有樣式的元件庫 | Element Plus、Vuetify、Naive UI、PrimeVue | 功能與外觀都做好，表格、日期、樹狀選單齊全 | 外觀要改得很不一樣時，會一直在覆寫樣式 |
| 無樣式元件 | Reka UI | 鍵盤操作、焦點、ARIA 屬性，外觀留白 | 每個元件都要自己上樣式，沒有資料表格 |
| 介於中間 | shadcn-vue、Nuxt UI | 以無樣式元件為底，附一套好看的預設樣式 | 建立在 Tailwind CSS 上，shadcn-vue 的程式碼會複製進專案，之後自己維護 |

怎麼選看產品給誰用：

- **內部後台**：選有樣式的元件庫，使用者在意的是表格好不好用，不是按鈕長得特不特別
- **對外的產品，設計師有完整的設計稿**：選無樣式或中間那一類，覆寫別人的樣式通常比自己上樣式更累
- **兩邊都有**：後台與前台各用各的，靠同一組[設計 token](/posts/design-system-tokens/) 維持一致，不必勉強共用一套元件

授權也要看，而且要看**現在這一版**，2026 年 12 月查證時，Element Plus、Vuetify、Naive UI、Reka UI 都是 MIT，PrimeVue 則從第 5 版起改成[自訂授權](https://unpkg.com/primevue/LICENSE.md)，需要授權金鑰，年營收、人數與募資金額都低於門檻的組織可以免費申請社群授權，其他要按開發者人數付費，第 4 版以前才是 MIT，看舊文章選型的話會漏掉這件事

## 用最難的那張表格試做

後台選型的勝負幾乎都在表格，按鈕和輸入框哪一家都夠用，先挑系統裡最複雜的一張清單，用候選的元件庫各做一次，檢查這幾項：

- **後端分頁與排序**：排序事件拿不拿得到欄位與方向，還是只能排目前這一頁的資料
- **跨頁勾選**：換頁再回來，剛才勾的還在不在，批次操作拿不拿得到其他頁的 id
- **固定欄與橫向捲動**：左邊固定單號、右邊固定操作欄，欄寬變動時有沒有錯位
- **資料量**：一次要顯示上千列時表現如何，例如 Element Plus 的文件自己就提醒，一般表格放到一千筆就會變慢，另有[虛擬化表格](https://element-plus.org/en-US/component/table-v2.html)，但到 2026 年 12 月仍標示為測試中
- **只用鍵盤操作**：能不能走到操作欄的按鈕，開了對話框再關掉，焦點有沒有回到原位
- **型別**：欄位名稱打錯、插槽拿到的資料型別不對，`vue-tsc` 會不會報錯

上千列的需求先回頭確認是不是真的，多數後台用後端分頁就解決了，做法見[渲染效能](/posts/vue-rendering-performance/)

用無樣式元件時，表格要另外找，常見的搭配是 TanStack Table，它只算排序、篩選、分頁的結果，`<table>` 自己畫

## 哪些要包，哪些不用

不是每個元件都值得包，判斷標準是「有沒有團隊自己的規則要放進去」：

| 元件 | 建議 | 理由 |
| --- | --- | --- |
| 表格、分頁 | 包 | 空白、載入、錯誤、分頁列每頁都一樣 |
| 表單欄位 | 包 | 標籤、錯誤訊息、無障礙屬性要綁在一起 |
| 對話框、確認框 | 包 | 按鈕順序與文案要統一 |
| 日期選擇 | 包 | 格式、時區、送出的型別容易各寫各的 |
| 按鈕、圖示、排版格線 | 先不包 | 沒有規則要加，換主題用 token 就夠 |

包裝還有一個好處是換版時只改一個檔案，但不要為了「以後可能換一家元件庫」把介面全部重新設計，各家的表格差異太大，換家時頁面照樣要改，先付的成本多半收不回來

## 薄包裝：該轉送的全部轉送

下面的 `LibInput.vue` 假裝是元件庫提供的輸入框，有自己的 props、事件、插槽與公開方法，只用到 Vue，可以直接跑：

```vue
<script setup lang="ts">
import { useTemplateRef } from 'vue'

withDefaults(defineProps<{
  size?: 'small' | 'default' | 'large'
  clearable?: boolean
  showLimit?: boolean
}>(), { size: 'default', showLimit: true })
const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ clear: [] }>()
defineOptions({ inheritAttrs: false })

const input = useTemplateRef('input')

function clear() {
  model.value = ''
  emit('clear')
}
defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
  <span :class="['lib-input', `lib-input--${size}`]">
    <slot name="prefix" />
    <input ref="input" v-model="model" v-bind="$attrs" />
    <small v-if="showLimit">{{ model.length }}</small>
    <button v-if="clearable" type="button" aria-label="清除" @click="clear">×</button>
    <slot name="suffix" :length="model.length" />
  </span>
</template>
```

先看最常見的錯誤包法：

```vue
<script setup lang="ts">
import LibInput from './lib/LibInput.vue'

defineProps<{ label: string; showLimit?: boolean }>()
const model = defineModel<string>()
</script>

<template>
  <div class="app-field">
    <label>{{ label }}</label>
    <LibInput v-model="model" size="small" :show-limit="showLimit" />
  </div>
</template>
```

呼叫端寫 `<NaiveInput label="關鍵字" placeholder="單號" clearable />`，渲染出來是這樣：

```html
<div class="app-field" placeholder="單號" clearable="true">
  <label>關鍵字</label>
  <span class="lib-input lib-input--small"><input></span>
</div>
```

壞了三件事，而且都沒有錯誤訊息：

- **屬性掉在外層**：沒宣告的屬性預設會落到根元素，`placeholder` 和 `clearable` 都跑到 `<div>` 上
- **字數不見了**：`LibInput` 的 `showLimit` 預設是 `true`，但外層宣告了 `showLimit?: boolean`，沒傳時 Vue 會把布林 props 補成 `false`，再往下傳就蓋掉元件庫的預設值
- **插槽和方法都沒了**：`prefix`、`suffix` 塞不進去，父元件也呼叫不到 `focus()`

正確的薄包裝只宣告自己要處理的東西，其餘原封不動往下傳：

```vue
<script setup lang="ts">
import { useId, useTemplateRef } from 'vue'
import LibInput from './lib/LibInput.vue'

defineOptions({ inheritAttrs: false })
defineProps<{ label: string; error?: string }>()

const id = useId()
const input = useTemplateRef('input')
defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
  <div class="app-field">
    <label :for="id">{{ label }}</label>
    <LibInput
      ref="input"
      size="small"
      v-bind="$attrs"
      :id="id"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="error ? `${id}-error` : undefined"
    >
      <template v-for="(_, name) in $slots" #[name]="slotProps">
        <slot :name="name" v-bind="slotProps ?? {}" />
      </template>
    </LibInput>
    <p v-if="error" :id="`${id}-error`">{{ error }}</p>
  </div>
</template>
```

每一段對應一種轉送：

- **屬性與事件**：`inheritAttrs: false` 關掉自動落到根元素的行為，再用 `v-bind="$attrs"` 指定給 `LibInput`，事件監聽器也在 `$attrs` 裡（`@clear` 會變成 `onClear`），不用另外處理
- **`v-model`**：它就是 `modelValue` 加 `onUpdate:modelValue`，沒有宣告就會留在 `$attrs` 一起傳下去，連 `v-model.trim` 的修飾符都有效，外層需要讀或改這個值時，才用 `defineModel` 接起來
- **插槽**：走訪 `$slots` 逐一轉送，`slotProps` 是元件庫給作用域插槽的資料，沒傳回去的話，使用端就拿不到
- **方法**：模板 ref 拿到的是外層元件，要用 [`defineExpose`](/posts/vue-typescript-components/) 把需要的方法接出來，只接用得到的，不要整包公開
- **順序有意義**：同名屬性後寫的贏，`size="small"` 放在 `$attrs` 前面，是團隊的預設值，個別頁面可以改，`:id` 放在後面，因為它要和 `<label>` 對上，不能被蓋掉

使用端就和直接用元件庫一樣：

```vue
<AppInput v-model.trim="keyword" label="關鍵字" placeholder="單號或客戶" clearable @clear="search">
  <template #suffix="{ length }">{{ length }} 字</template>
</AppInput>
```

有一點要先講好：`class` 也在 `$attrs` 裡，會跟著跑到裡面的輸入框，用來排版的寬度和間距，就包在外面的容器上，不要寫在 `AppInput`

如果真的要宣告元件庫的布林 props，用 `withDefaults` 把預設值設成 `undefined`，才不會蓋掉元件庫自己的預設

### 讓型別檢查看得到轉送的屬性

這種寫法有個代價：`placeholder` 打成 `placeholdr`、`size` 寫成 `huge`，`vue-tsc` 預設都不會報錯，因為它不知道 `$attrs` 去了哪裡，在 `tsconfig.json` 加上兩個選項就會檢查：

```json
{
  "vueCompilerOptions": {
    "fallthroughAttributes": true,
    "checkUnknownProps": true
  }
}
```

第一個讓它從 `v-bind="$attrs"` 推導出可以傳哪些屬性，第二個把不認得的屬性當成錯誤，兩個要一起開，只開第二個會連合法的屬性都報錯，用 `vue-tsc` 3.4 實測，兩個都開時 `v-model.trim` 這種帶修飾符的寫法仍會誤報，解法是外層改用 `defineModel<string, 'trim'>()` 把允許的修飾符列出來，再用 `v-model` 接到裡面

## 後台表格：把每頁都一樣的部分收進來

表格的包裝比輸入框多一點責任：空白、載入、錯誤與分頁都由它決定，欄位長什麼樣仍然交給頁面，假的元件庫表格：

```vue
<script setup lang="ts" generic="T extends { id: string | number }">
defineProps<{
  rows: T[]
  columns: { key: keyof T & string; title: string }[]
}>()
defineSlots<{
  [K in keyof T & string as `cell-${K}`]?: (props: { row: T; value: T[K] }) => unknown
} & { empty?: () => unknown }>()
</script>

<template>
  <table>
    <thead>
      <tr><th v-for="c in columns" :key="c.key" scope="col">{{ c.title }}</th></tr>
    </thead>
    <tbody>
      <tr v-for="row in rows" :key="row.id">
        <td v-for="c in columns" :key="c.key">
          <slot :name="`cell-${c.key}`" :row="row" :value="row[c.key]">{{ row[c.key] }}</slot>
        </td>
      </tr>
      <tr v-if="rows.length === 0">
        <td :colspan="columns.length"><slot name="empty">No Data</slot></td>
      </tr>
    </tbody>
  </table>
</template>
```

包裝後的 `AppTable.vue`：

```vue
<script setup lang="ts" generic="T extends { id: string | number }">
import { computed } from 'vue'
import LibTable from './lib/LibTable.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  rows: T[]
  columns: { key: keyof T & string; title: string }[]
  total: number
  pageSize: number
  loading?: boolean
  error?: string
}>()
const page = defineModel<number>('page', { required: true })
const emit = defineEmits<{ retry: [] }>()
const slots = defineSlots<{
  [K in keyof T & string as `cell-${K}`]?: (props: { row: T; value: T[K] }) => unknown
} & { empty?: () => unknown }>()

const pageCount = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))
// 寫成函式，父層用 v-if 增減插槽時才會重新讀取
const slotNames = () => Object.keys(slots) as (keyof typeof slots)[]
</script>

<template>
  <div class="app-table" :aria-busy="loading">
    <p v-if="error" role="alert">
      {{ error }} <button type="button" @click="emit('retry')">重試</button>
    </p>
    <LibTable v-else :rows="rows" :columns="columns" v-bind="$attrs">
      <template v-for="name in slotNames()" #[name]="slotProps">
        <slot :name="name" v-bind="slotProps ?? {}" />
      </template>
      <template v-if="!$slots.empty" #empty>{{ loading ? '載入中' : '沒有符合條件的資料' }}</template>
    </LibTable>
    <nav aria-label="分頁">
      <button type="button" :disabled="page <= 1" @click="page--">上一頁</button>
      <span>第 {{ page }}／{{ pageCount }} 頁，共 {{ total }} 筆</span>
      <button type="button" :disabled="page >= pageCount" @click="page++">下一頁</button>
    </nav>
  </div>
</template>
```

頁面只剩下「有哪些欄、特別的欄怎麼畫」：

```vue
<script setup lang="ts">
import { ref } from 'vue'
import AppTable from './AppTable.vue'

interface Order { id: number; customer: string; amount: number }

const page = ref(1)
const rows = ref<Order[]>([
  { id: 1, customer: '王小明', amount: 1200 },
  { id: 2, customer: '李小華', amount: 860 },
])
</script>

<template>
  <AppTable
    v-model:page="page"
    :rows="rows"
    :columns="[{ key: 'customer', title: '客戶' }, { key: 'amount', title: '金額' }]"
    :total="42"
    :page-size="20"
  >
    <template #cell-amount="{ value }">NT$ {{ value.toLocaleString() }}</template>
  </AppTable>
</template>
```

- **欄位名稱有型別**：`key` 打成 `amuont`，或在 `#cell-amount` 裡把數字當字串用，`vue-tsc` 都會指出來，做法是[泛型元件](/posts/vue-typescript-components/)
- **表格不自己抓資料**：它只收 `rows` 與 `total`，資料從哪來、怎麼快取是頁面的事，見[伺服器資料](/posts/vue-server-state/)，表格裡一旦寫了 `fetch`，遇到兩個 API 合併的清單就用不了
- **頁碼由頁面保管**：用 `v-model:page` 交出去，頁面才能把它放進[網址](/posts/pinia-store-design/)，重新整理後還在同一頁
- **空白提示可以換掉**：頁面有給 `empty` 插槽就用頁面的，沒給才用預設文字

載入中保留舊資料、只加上 `aria-busy`，比整張表換成轉圈好，使用者不會因為換頁而失去原本的位置

## 無樣式元件怎麼接設計 token

無樣式元件只管行為，下面這個開關負責 `role`、`aria-checked` 與切換，一行樣式都沒有：

```vue
<script setup lang="ts">
const checked = defineModel<boolean>({ required: true })
</script>

<template>
  <button type="button" role="switch" :aria-checked="checked" @click="checked = !checked">
    <slot />
  </button>
</template>
```

包裝層負責外觀，樣式只引用 token 的名稱，狀態直接從 ARIA 屬性選取，不必再維護一個 `is-active` 的 class：

```vue
<script setup lang="ts">
import LibSwitch from './lib/LibSwitch.vue'

const checked = defineModel<boolean>({ required: true })
</script>

<template>
  <LibSwitch v-model="checked" class="app-switch">
    <slot />
    <span aria-hidden="true">{{ checked ? '開' : '關' }}</span>
  </LibSwitch>
</template>

<style scoped>
.app-switch {
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--color-text);
  background: var(--color-bg);
  color: var(--color-text);
}
.app-switch[aria-checked="true"] {
  background: var(--color-action);
  color: var(--color-on-action);
}
</style>
```

使用時寫 `<AppSwitch v-model="active">上架</AppSwitch>`，名稱固定不變，狀態由 `aria-checked` 告訴螢幕閱讀器，給眼睛看的「開」「關」用 `aria-hidden` 藏起來，才不會念兩次，也不必只靠顏色分辨

這裡用 `defineModel` 接起來，因為 `modelValue` 對 `LibSwitch` 是必填，不寫的話 `vue-tsc` 會說少了它，另外，scoped 樣式能作用到 `LibSwitch` 的根元素，更深的內層就選不到，真正的無樣式元件庫會把每個部位拆成獨立元件，讓你逐一加上 class

有樣式的元件庫則反過來，把它的變數指向你的 token，以 [Element Plus](https://element-plus.org/en-US/guide/theming.html) 為例：

```css
:root {
  --el-color-primary: var(--color-action);
}
```

兩個細節容易漏掉：

- **深淺色階不會自動跟著變**：Element Plus 滑過、停用等狀態用的是另外幾個深淺變數，只改這一個，按鈕平常是新顏色，滑過去又變回原本的藍色系，要一起設定或改用它的 SCSS 變數在建置時產生
- **只有一塊區域要深色時會失效**：寫在 `:root` 的變數，在 `:root` 就已經算成固定的顏色，底下某個 `<div data-theme="dark">` 改了 `--color-action`，元件庫的顏色不會變，把 `data-theme` 放在 `<html>` 就沒有這個問題，需要局部主題時，對應那一行也要在 `[data-theme]` 裡再寫一次

## 替包裝寫一個穿透測試

包裝最怕升級元件庫或重構之後，某一種轉送悄悄斷掉，寫一個測試把五種都走一遍，之後升版先跑它：

```ts
import { it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AppInput from './AppInput.vue'

it('屬性、事件、插槽、v-model、方法都要能穿過去', async () => {
  const onClear = vi.fn()
  const onUpdate = vi.fn()
  const w = mount(AppInput, {
    attachTo: document.body,
    props: { label: '關鍵字' },
    attrs: {
      placeholder: '單號或客戶',
      clearable: true,
      modelValue: 'A-001',
      'onUpdate:modelValue': onUpdate,
      onClear,
    },
    slots: { prefix: '找', suffix: ({ length }: { length: number }) => `${length} 字` },
  })
  const input = w.find('input')
  expect(input.attributes('placeholder')).toBe('單號或客戶')
  expect(input.element.value).toBe('A-001')
  expect(w.text()).toContain('5 字')

  await w.find('[aria-label="清除"]').trigger('click')
  expect(onUpdate).toHaveBeenLastCalledWith('')
  expect(onClear).toHaveBeenCalledOnce()

  w.vm.focus()
  expect(document.activeElement).toBe(input.element)
})
```

## 常見陷阱

- **包一層順便改名**：把元件庫的 `clearable` 改叫 `showClear`，查文件時對不起來，沒有特別理由就沿用原名
- **每缺一個功能就加一個 prop**：這是 `$attrs` 或插槽沒有轉送的徵兆，先補轉送，不要補 prop
- **有的頁面用包裝，有的直接用元件庫**：樣式會慢慢分岔，用 ESLint 的 `no-restricted-imports` 限制只有 `components/ui` 能匯入元件庫的那幾個元件，自動匯入的專案則要從匯入設定排除
- **把業務規則放進共用表格**：「已取消的訂單顯示灰色」屬於訂單頁，寫進 `AppTable` 之後，商品頁也得繞過它
- **全部匯入**：元件庫整包註冊最省事，但沒用到的也會進到打包檔，依元件庫文件設定按需匯入，再比較正式建置的檔案大小，Tree Shaking 與拆檔的原理見 [Vite 與前端效能](/posts/vite-performance/)

## 自我檢查

- 能說出有樣式、無樣式、介於中間三種元件庫各適合什麼產品嗎
- 能列出包一層輸入框時要轉送的五樣東西嗎
- 外層宣告了布林 props 又沒有人傳，為什麼會蓋掉元件庫的預設值
- `AppTable` 為什麼不該自己呼叫 API，頁碼又為什麼要交給頁面保管
- 改了品牌色之後，為什麼按鈕滑過去還是舊的顏色

表格的資料從哪裡來、存檔後怎麼更新，是[下一篇](/posts/vue-server-state/)的主題
