---
title: Vue 元件的 TypeScript 型別：defineProps、defineEmits 與泛型元件
description: "父元件傳錯 props 型別，為什麼要到執行期才發現？defineProps、defineEmits、defineModel 與 generic 元件怎麼寫？這篇用一個可以通過 vue-tsc 檢查的範例，把元件的輸入與輸出都交給編譯器檢查"
pubDate: 2026-12-21
tags: [vue, typescript, frontend]
series: vue
seriesOrder: 6
---

元件是 Vue 應用最常被重複使用的單位，它的 props（輸入）與 emits（輸出）就是它對外的合約，如果這份合約只存在文件或工程師的記憶裡，父元件傳錯型別、或是忘了接事件，錯誤通常要到畫面出問題才會被發現

用 TypeScript 寫 `<script setup>`，可以把這份合約直接寫成型別，讓 `vue-tsc` 在編譯階段就檢查父子元件之間的呼叫方式，這一篇的範例都能用 `vue-tsc --noEmit` 通過檢查

## 用型別宣告 props

`defineProps` 可以直接傳入型別參數，不需要 runtime 的宣告物件：

```vue
<script setup lang="ts">
type Tone = 'info' | 'success' | 'danger'

const props = withDefaults(
  defineProps<{
    label: string
    tone?: Tone
    count?: number
  }>(),
  { tone: 'info', count: 0 },
)
</script>

<template>
  <span :class="['badge', `badge--${props.tone}`]">{{ props.label }} · {{ props.count }}</span>
</template>
```

幾個重點：

- 必填與選填用 `?` 區分，選填的預設值用 `withDefaults` 指定，陣列或物件的預設值要用工廠函式 `() => []`，直接寫字面值會讓所有實例共用同一份參考
- `tone` 的型別是字串聯合，父元件寫 `tone="warning"` 會直接報錯，不再需要在執行期猜
- 型別參數裡的 `boolean` 欄位，寫成 `disabled?: boolean` 時，`<Badge disabled />` 會自動被視為 `true`，這是 Vue 的 boolean casting 行為

## 用型別宣告 emits

`defineEmits` 的 call signature 寫法，可以讓事件名稱與 payload 一起被檢查：

```vue
<script setup lang="ts">
const emit = defineEmits<{
  remove: [id: string]
  select: [payload: { label: string; count: number }]
}>()

function onSelect(label: string, count: number) {
  emit('select', { label, count })
}
</script>
```

元組語法 `[id: string]` 表示事件的參數列表，父元件若寫 `@remove="(n: number) => ..."`，`vue-tsc` 會指出型別不符，子元件內把事件名稱拼錯（例如 `emit('removee', ...)`）也會報錯

## 父元件使用

```vue
<script setup lang="ts">
import Badge from './Badge.vue'

function onSelect(p: { label: string; count: number }) {
  console.log(p.label, p.count)
}
</script>

<template>
  <Badge label="Vue" tone="success" :count="3" @select="onSelect" />
  <Badge label="Vite" />
</template>
```

`<Badge label="Vue" :count="'3'" />` 會因為 `count` 應為 `number` 而報錯，這就是型別寫在元件上的價值：錯誤會出現在呼叫端的那一行，不是在 Badge 內部某個計算出 `NaN` 的地方

## defineModel：雙向綁定的語法糖

`v-model` 本質上是 `modelValue` 加上 `update:modelValue` 事件的組合，Vue 3.4 起的 `defineModel` 把這層包裝省下來：

```vue
<script setup lang="ts">
const open = defineModel<boolean>('open', { default: false })
</script>

<template>
  <button type="button" :aria-expanded="open" @click="open = !open">
    {{ open ? '收合' : '展開' }}
  </button>
</template>
```

父元件用 `<Panel v-model:open="isOpen" />` 即可，`open` 的型別會自動對應到 `isOpen` 的型別，`defineModel` 回傳的是一個 ref，所以在子元件內直接賦值就會通知父元件，不需要手動 `emit('update:open', ...)`

## 泛型元件：型別隨資料流進來

列表元件常常要處理不同的資料型別，寫死成某一種就只能用一次，Vue 3.3 起，`<script setup>` 可以宣告 `generic` 屬性，讓元件本身帶有型別參數：

```vue
<script setup lang="ts" generic="T extends { id: string | number }">
defineProps<{
  items: T[]
  selected?: T['id']
}>()

defineEmits<{
  pick: [item: T]
}>()
</script>

<template>
  <ul>
    <li
      v-for="item in items"
      :key="item.id"
      :class="{ on: item.id === selected }"
      @click="$emit('pick', item)"
    >
      <slot :item="item">{{ item.id }}</slot>
    </li>
  </ul>
</template>
```

父元件傳入 `users`（型別是 `{ id: number; name: string }[]`）時，`pick` 的 `item` 會自動推導為那個使用者型別，不需要任何標註，`T extends { id: string | number }` 是約束，確保 `:key` 與比對邏輯一定有 `id` 可用，這與 [TypeScript 泛型與工具型別](/posts/ts-generics-utility-types/) 談的泛型約束是同一個概念

## 與 composable 的型別銜接

元件內接收的 props 如果要傳給 composable，參數型別應該用 `MaybeRefOrGetter<T>`（見 [Vue 系列的 Composable 設計](/posts/vue-composables-patterns/)），這樣父元件傳入普通值、ref 或 getter 都能使用，元件內部再用 `toValue` 取值

## 工具鏈：vue-tsc

`.vue` 檔案不是標準的 TypeScript 檔，一般的 `tsc` 看不懂其中的模板，需要 `vue-tsc` 取代它，`tsconfig.json` 的基本設定如下：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*.ts", "src/**/*.vue"]
}
```

執行 `npx vue-tsc --noEmit` 就會檢查所有元件與模板中的型別，建議放進 CI，與 `pnpm build` 分開，讓型別錯誤可以單獨看到

## 常見陷阱

- **把 props 直接改掉**：props 是唯讀的，子元件要改值應該用 `defineModel` 或 emit 事件讓父元件決定
- **`defineProps` 的型別參數不能引用外部的變數**：編譯器需要在編譯時看見完整的型別，所以型別要寫在 `defineProps` 旁邊，或從其他檔案 `import type`
- **陣列或物件的預設值要用工廠函式**：`default: () => []` 每次建立元件都會拿到新陣列，直接寫 `default: []` 會讓所有實例共用同一份參考
- **忘了選填欄位的預設值**：`count?: number` 沒有預設值時，值是 `undefined`，在模板中直接相加會得到 `NaN`，要用 `withDefaults` 補上

## 自我檢查

- 能說出 `withDefaults` 與直接寫預設值的差別嗎
- 能寫出一個事件，型別是 payload 物件的 `defineEmits` 嗎
- 能解釋 `defineModel` 替代了哪一組手寫的程式碼嗎
- 能說出為什麼列表元件適合用 `generic` 而不是寫死成某一型別嗎
- 能說明 `vue-tsc` 與 `tsc` 的差別嗎
