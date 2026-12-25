---
title: Vue 元件的 TypeScript 型別：defineProps、defineEmits 與泛型元件
description: "父元件傳錯 props 型別，為什麼要到執行期才發現？defineProps、defineEmits、defineModel 與 generic 元件怎麼寫？這篇用一個可以通過 vue-tsc 檢查的範例，把元件的輸入與輸出都交給編譯器檢查"
pubDate: 2026-12-21
tags: [vue, typescript, frontend]
series: vue
seriesOrder: 6
---

元件是 Vue 應用最常被重複使用的單位，它的 props（輸入）與 emits（輸出）就是它對外的合約，如果這份合約只存在文件或工程師的記憶裡，父元件傳錯型別、或是忘了接事件，錯誤通常要到畫面出問題才會被發現

用 TypeScript 寫 `<script setup>`，可以把這份合約直接寫成型別，讓 `vue-tsc` 在編譯階段就檢查父子元件之間的呼叫方式，這一篇的範例都能用 `vue-tsc --noEmit` 通過檢查，後面也會談既有的 JavaScript 專案怎麼逐步導入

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
- Vue 3.5 起也可以在解構時直接寫預設值：`const { label, tone = 'info', count = 0 } = defineProps<{ ... }>()`，解構出來的變數仍有響應，陣列或物件的預設值也不需要工廠函式，3.4 以前解構會失去響應，才必須用 `withDefaults`
- `tone` 的型別是字串聯合，父元件寫 `tone="warning"` 會直接報錯，不再需要在執行期猜
- 型別參數裡的 `boolean` 欄位，寫成 `disabled?: boolean` 時，`<Badge disabled />` 會自動被視為 `true`，這是 Vue 的 boolean casting 行為

## 用型別宣告 emits

`defineEmits` 的具名元組寫法（Vue 3.3 起），可以讓事件名稱與 payload 一起被檢查，替上面的 `Badge.vue` 加上點擊時送出的 `select` 事件：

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

const emit = defineEmits<{
  select: [payload: { label: string; count: number }]
}>()

function onClick() {
  emit('select', { label: props.label, count: props.count })
}
</script>

<template>
  <button type="button" :class="['badge', `badge--${props.tone}`]" @click="onClick">
    {{ props.label }} · {{ props.count }}
  </button>
</template>
```

元組語法 `[payload: { ... }]` 表示事件的參數列表，父元件若寫 `@select="(n: number) => ..."`，`vue-tsc` 會指出型別不符，子元件內把事件名稱拼錯（例如 `emit('selectt', ...)`）也會報錯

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

元件上的 `v-model` 本質上是 `modelValue` 加上 `update:modelValue` 事件的組合，Vue 3.4 起的 `defineModel` 把這層包裝省下來：

```vue
<script setup lang="ts">
const open = defineModel<boolean>('open', { required: true })
</script>

<template>
  <button type="button" :aria-expanded="open" @click="open = !open">
    {{ open ? '收合' : '展開' }}
  </button>
</template>
```

父元件用 `<Panel v-model:open="isOpen" />` 即可，`isOpen` 的型別必須符合這裡宣告的 `boolean`，否則 `vue-tsc` 會報錯，`defineModel` 回傳的是一個 ref，所以在子元件內直接賦值就會通知父元件，不需要手動 `emit('update:open', ...)`，這裡用 `required` 而不是 `default: false`，因為父元件綁的 ref 是 `undefined` 時，預設值只會出現在子元件，兩邊會不同步

## defineExpose：父元件要呼叫子元件的方法

props 與 emits 之外還有第三種對外介面：公開方法，後台很常見，例如多步驟表單，父元件按「下一步」時要叫子表單先驗證，`<script setup>` 的元件預設是關起來的，父元件拿到模板 ref 也看不到裡面的東西，要用 `defineExpose` 明確公開：

```vue
<!-- UserForm.vue -->
<script setup lang="ts">
import { ref } from 'vue'

const props = defineProps<{ initialName: string }>()

const name = ref(props.initialName)
const error = ref('')

function validate(): boolean {
  error.value = name.value.trim() ? '' : '姓名必填'
  return !error.value
}

function reset() {
  name.value = props.initialName
  error.value = ''
}

defineExpose({ validate, reset })
</script>

<template>
  <label>姓名 <input v-model="name" /></label>
  <p v-if="error" role="alert">{{ error }}</p>
</template>
```

父元件用 Vue 3.5 的 `useTemplateRef` 取得，參數對應模板上的 `ref` 名稱，`vue-tsc` 會自己推導出型別，不用標註，更不用 `any`：

```vue
<script setup lang="ts">
import { useTemplateRef } from 'vue'
import UserForm from './UserForm.vue'

const form = useTemplateRef('form')

function next() {
  if (form.value?.validate()) console.log('下一步')
}
</script>

<template>
  <UserForm ref="form" initial-name="Alice" />
  <button type="button" @click="next">下一步</button>
</template>
```

- **`?.` 不能省**：元件掛載前、或被 `v-if` 拿掉時，值是 `null`
- **沒公開的讀不到**：寫 `form.value?.name` 會直接報錯，因為 `name` 不在 `defineExpose` 裡
- **推導不出來時手動標**：在 `.ts` 檔裡，或是 3.4 以前用 `ref(null)`，寫成 `InstanceType<typeof UserForm> | null`，泛型元件不能用 `InstanceType`，要改用 `vue-component-type-helpers` 的 `ComponentExposed<typeof X>`

公開方法只留給「叫它做一件事」：驗證、重設、聚焦、捲動，如果父元件是想**讀子元件的資料**，用 `defineModel` 或事件，想**控制子元件的狀態**，用 props，父元件開始透過 ref 改子元件內部的值時，資料流就又變得追不到來源了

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

元件收到的 props 如果要傳給 composable，composable 的參數型別應該用 `MaybeRefOrGetter<T>`（見 [Vue 系列的 Composable 設計](/posts/vue-composables-patterns/)），內部再用 `toValue` 取值，呼叫時要傳 getter：`useUser(() => props.id)`，直接寫 `useUser(props.id)` 只會傳入當下的值，之後 props 改變也不會更新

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

## 既有 JavaScript 專案怎麼逐步加型別

上面的 `strict: true` 是給新專案的，舊後台直接打開會冒出大量錯誤，CI 全紅，最後整個放棄，比較走得下去的順序是：

1. **先讓兩種檔案共存**：`allowJs` 讓 TypeScript 檔可以匯入舊的 `.js`，`checkJs: false` 讓舊的 JavaScript 不會報錯，沒寫 `lang="ts"` 的 `.vue` 也一樣，這時 CI 就可以加上 `vue-tsc --noEmit`，從第一天起就是綠的
2. **新檔案一律用 TypeScript**：新元件寫 `<script setup lang="ts">`，舊元件不用特地改
3. **先轉 API 層，再轉共用元件**：這兩處被最多地方引用，型別的效果擴散得最快，單一頁面最後再說
4. **逐個資料夾收緊**：轉完的資料夾用另一份設定開 `strict`，CI 兩份都跑，新增的錯誤會被擋下，舊的不受影響

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM"],
    "allowJs": true,
    "checkJs": false,
    "strict": false,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*"]
}
```

`strict: false` 要明確寫出來，TypeScript 6.0 起[預設值改成了 `true`](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html)，省略會直接套用嚴格檢查，收緊用的 `tsconfig.strict.json` 只列已經轉完的資料夾：

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "strict": true },
  "include": ["src/api/**/*"]
}
```

```bash
npx vue-tsc --noEmit
npx vue-tsc --noEmit -p tsconfig.strict.json
```

要注意 `include` 只是起點，`src/api` 匯入的其他 TypeScript 檔也會一起用嚴格模式檢查，所以要從不依賴別人的那一層開始，這也是 API 層排第一的原因，等 `include` 涵蓋整個 `src`，就把兩份設定合併成前一節的樣子

## 常見陷阱

- **把 props 直接改掉**：props 是唯讀的，子元件要改值應該用 `defineModel` 或 emit 事件讓父元件決定
- **`defineProps` 的型別參數不是什麼型別都能放**：編譯器只從語法樹推導，同檔的型別與 `import type`（Vue 3.3 起）都可以，但整包 props 不能是條件型別這類需要型別運算的寫法，另外，`withDefaults` 的預設值不能引用 `<script setup>` 裡宣告的區域變數，字面值常數除外
- **`withDefaults` 裡陣列或物件的預設值要用工廠函式**：`items: () => []` 每次建立元件都會拿到新陣列，直接寫 `items: []` 會讓所有實例共用同一份參考
- **忘了選填欄位的預設值**：`count?: number` 沒有預設值時，值是 `undefined`，在模板中直接相加會得到 `NaN`，要用 `withDefaults` 或解構預設值補上
- **以為 API 回應的型別有被檢查**：把回應標成 `User[]` 再傳給 props，編譯器只相信這個宣告，後端少給一個欄位它不會知道，要在資料進來的地方做[執行期驗證](/posts/ts-runtime-validation/)

## 自我檢查

- 能說出 `withDefaults` 與 Vue 3.5 解構時直接寫預設值的差別嗎
- 能寫出一個事件，型別是 payload 物件的 `defineEmits` 嗎
- 能解釋 `defineModel` 替代了哪一組手寫的程式碼嗎
- 能說出為什麼列表元件適合用 `generic` 而不是寫死成某一型別嗎
- 能說明 `vue-tsc` 與 `tsc` 的差別嗎
- 父元件要觸發子表單的驗證，怎麼做才不用 `any`
- 舊的 JavaScript 專案要加型別，第一步該改什麼設定
