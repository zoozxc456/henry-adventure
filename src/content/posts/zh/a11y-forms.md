---
title: 無障礙表單：label、錯誤訊息的關聯與送出失敗後的焦點
description: "placeholder 能不能代替 label？錯誤只用紅字，螢幕閱讀器怎麼知道是哪一欄錯？送出失敗後焦點要移到哪裡？autocomplete 要填什麼？這篇用 Vue 元件做出一套可重用的表單欄位與錯誤摘要，並把 ASP.NET Core 的 ValidationProblem 對應到正確的欄位"
pubDate: 2026-12-25
tags: [accessibility, forms, vue]
series: frontend-security-a11y
seriesOrder: 5
---

一張註冊表單，按下送出，Email 那欄出現一行紅字，看得到畫面的人馬上知道要改哪裡，用螢幕閱讀器的人聽到的是什麼都沒有：焦點還停在按鈕上，紅字沒有唸出來，他不知道是送出成功、還在處理，還是哪裡填錯了

[語意化 HTML](/posts/a11y-semantic-keyboard/) 與 [ARIA 狀態](/posts/a11y-aria-focus/)已經講完基本功，這一篇把它們用在前端最常寫的表單上，做出一個可重用的欄位元件，再處理送出失敗這個最常漏掉的時刻，範例用 Vitest 測元件，用 Playwright 在 Chromium 裡接上真正的 ASP.NET Core 後端確認焦點與名稱，螢幕閱讀器的實際朗讀會因軟體而異，上線前仍要自己聽一次

## 一個欄位需要哪些東西

| 資訊 | 寫法 | 漏掉會怎樣 |
| --- | --- | --- |
| 這欄是什麼 | `<label for>` | 只聽到「編輯文字」 |
| 必填 | `required`，選填的標「選填」 | 送出後才知道 |
| 說明 | `aria-describedby` | 看得到，聽不到 |
| 有錯 | `aria-invalid` | 只有紅框 |
| 錯在哪 | `aria-describedby` 指向錯誤文字 | 知道有錯，不知道怎麼改 |
| 填的是什麼資料 | `autocomplete` | 瀏覽器與輔助工具不能代填 |

**placeholder 不能代替 label**：開始打字它就消失了，填到一半忘記這欄要填什麼，只能刪掉重看，設計稿常用的淺灰字對比也不夠，範例格式適合寫在說明文字裡，一直看得到

`autocomplete` 不只是方便，WCAG 2.2 的 AA 等級要求[收集使用者本人資料的欄位標明用途](https://www.w3.org/WAI/WCAG22/Understanding/identify-input-purpose.html)（1.3.5），常用的值是 `name`、`email`、`tel`、`username`、`current-password`、`new-password`、`one-time-code`，後台替客戶建檔時，填的不是使用者自己的資料，不在這條規範內，而且瀏覽器可能代入登入者自己的 Email，這種表單可以改成 `autocomplete="off"`，但瀏覽器不一定照做

## 把關聯寫進欄位元件

每一頁自己接 `id` 一定會漏，把它收進一個元件，之後就不用再想：

```vue
<script setup lang="ts">
import { computed } from 'vue'

defineOptions({ inheritAttrs: false }) // type、autocomplete 要落在 input，不是外層的 div

const props = defineProps<{
  name: string
  label: string
  hint?: string
  error?: string
  required?: boolean
}>()
const model = defineModel<string>({ required: true })

// 只列出真的有顯示的元素，指向不存在的 id 不會有任何提示
const describedBy = computed(
  () =>
    [props.hint && `${props.name}-hint`, props.error && `${props.name}-error`]
      .filter(Boolean)
      .join(' ') || undefined,
)
</script>

<template>
  <div class="field">
    <label :for="name">{{ label }}<span v-if="!required">（選填）</span></label>
    <p v-if="hint" :id="`${name}-hint`">{{ hint }}</p>
    <input
      v-bind="$attrs"
      :id="name"
      v-model="model"
      :name="name"
      :required="required"
      :aria-invalid="error ? true : undefined"
      :aria-describedby="describedBy"
    />
    <p v-if="error" :id="`${name}-error`" class="error">錯誤：{{ error }}</p>
  </div>
</template>

<style scoped>
.error {
  color: #b00020;
}
input[aria-invalid='true'] {
  border: 2px solid #b00020;
}
</style>
```

- **`v-bind="$attrs"` 放在 `input`**：`type`、`autocomplete`、`inputmode` 這些原生屬性直接從外面傳，元件不用一個一個宣告 prop
- **說明與錯誤都在 `aria-describedby`**：焦點到這一欄時，會先聽到名稱，再聽到這兩段說明
- **錯誤文字有「錯誤：」開頭**：不只靠紅色區分，色盲的人與黑白列印都看得懂
- **`name` 同時當 `id`**：同一頁放兩張表單時會重複，那時要加上前綴

單選鈕與核取方塊是一組選項共用一個問題，要用 `fieldset` 包起來，否則聽到「月結」時不知道在問什麼：

```html
<fieldset>
  <legend>付款方式</legend>
  <label><input type="radio" name="payment" value="monthly"> 月結</label>
  <label><input type="radio" name="payment" value="cash"> 現金</label>
</fieldset>
```

如果用的是 [UI 元件庫](/posts/vue-ui-library/)，先用開發者工具檢查它輸出的 `input` 有沒有這些屬性，有些元件庫的錯誤文字只是一段沒有關聯的 `div`

## 送出失敗後，焦點要去哪裡

兩種做法都可行：

| 做法 | 適合 | 代價 |
| --- | --- | --- |
| 移到第一個錯誤的欄位 | 三、四欄以內的短表單 | 不知道總共錯幾個 |
| 移到表單上方的錯誤摘要 | 欄位多、要捲動、有後端錯誤 | 要多做一個摘要 |

實務上的表單常常要捲動，而且有些錯誤不屬於任何一欄，所以這裡用錯誤摘要，做法參考英國政府的 [GOV.UK Design System](https://design-system.service.gov.uk/components/error-summary/)：焦點移到摘要，每一條都連到對應的欄位，文字和欄位旁的錯誤一致

```vue
<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef } from 'vue'
import FormField from './FormField.vue'
import { mapServerErrors } from './serverErrors'

const form = reactive({ name: '', email: '', phone: '' })
const errors = ref<Record<string, string>>({})
const others = ref<string[]>([])
const submitting = ref(false)
const saved = ref('')
const summary = useTemplateRef<HTMLElement>('summary')

const hasErrors = computed(() => Object.keys(errors.value).length + others.value.length > 0)

function validate() {
  const e: Record<string, string> = {}
  if (!form.name.trim()) e.name = '請填寫姓名'
  if (!form.email.trim()) e.email = '請填寫 Email'
  return e
}

async function showErrors(fields: Record<string, string>, rest: string[] = []) {
  errors.value = fields
  others.value = rest
  await nextTick() // 等摘要出現在畫面上才能移動焦點
  summary.value?.focus()
}

async function submit() {
  if (submitting.value) return // 送出中，忽略重複點擊
  saved.value = ''
  const local = validate()
  if (Object.keys(local).length) return showErrors(local)

  submitting.value = true
  try {
    const res = await fetch('/api/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    })
    if (res.ok) {
      errors.value = {}
      others.value = []
      saved.value = '註冊完成'
      return
    }
    const body = res.status === 400 ? await res.json().catch(() => null) : null
    const mapped = mapServerErrors(body, Object.keys(form))
    const unknown = !Object.keys(mapped.fields).length && !mapped.others.length
    await showErrors(mapped.fields, unknown ? ['送出失敗，請稍後再試'] : mapped.others)
  } catch {
    await showErrors({}, ['連線失敗，資料還沒送出，請再試一次'])
  } finally {
    submitting.value = false
  }
}

const focusField = (name: string) => document.getElementById(name)?.focus()
</script>

<template>
  <form novalidate @submit.prevent="submit">
    <div v-if="hasErrors" ref="summary" class="summary" tabindex="-1" role="group" aria-labelledby="summary-title">
      <h2 id="summary-title">有內容需要修正</h2>
      <ul>
        <li v-for="(message, name) in errors" :key="name">
          <a :href="`#${name}`" @click.prevent="focusField(name)">{{ message }}</a>
        </li>
        <li v-for="message in others" :key="message">{{ message }}</li>
      </ul>
    </div>

    <FormField
      v-model="form.name"
      name="name"
      label="姓名"
      :error="errors.name"
      required
      autocomplete="name"
    />
    <FormField
      v-model="form.email"
      name="email"
      label="Email"
      type="email"
      hint="用來寄送訂單通知"
      :error="errors.email"
      required
      autocomplete="email"
    />
    <FormField
      v-model="form.phone"
      name="phone"
      label="電話"
      type="tel"
      :error="errors.phone"
      autocomplete="tel"
    />

    <button type="submit" :aria-disabled="submitting">{{ submitting ? '送出中' : '註冊' }}</button>
    <p role="status">{{ saved }}</p>
  </form>
</template>
```

幾個容易寫錯的地方：

- **`tabindex="-1"`**：摘要不是互動元素，加上它才能用程式移動焦點，又不會多佔一個 Tab 停留點
- **先 `await nextTick()` 再 `focus()`**：`v-if` 剛變成 `true` 時元素還不存在
- **`novalidate`**：關掉瀏覽器內建的錯誤泡泡，改用自己的訊息，`required` 仍然留著，螢幕閱讀器才會唸出必填
- **連結攔下預設行為**：直接用 `#email` 跳轉會改到網址，用 Vue Router 時還會多一次導航
- **送出中不要用 `disabled`**：按鈕正拿著焦點，一停用焦點就掉到 `body`，在 Chromium 實測，之後恢復可用也不會回來，改用 `aria-disabled` 加上函式開頭的判斷擋住重複送出
- **成功訊息放在固定存在的 `role="status"`**：成功時焦點沒有移動，要靠它通知

錯誤只在送出時更新，不要每打一個字就檢查，Email 才打到第二個字就聽到「格式不正確」，只會干擾，真的需要提早提示，也等離開欄位時再檢查

## 把後端的錯誤放回欄位

前端檢查只是省一次來回，「這個 Email 已經註冊過」只有後端知道，ASP.NET Core 會用固定格式回傳欄位錯誤，.NET 10 的 Minimal API 只要加上 `AddValidation()`，就會自動檢查標在型別上的規則：

```csharp
using System.ComponentModel.DataAnnotations;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddValidation();
var app = builder.Build();

app.MapPost("/api/customers", (RegisterCustomer req) =>
{
    // 要查資料庫才知道的規則，用同一個格式回傳
    if (req.Email == "used@example.com")
        return Results.ValidationProblem(new Dictionary<string, string[]>
        {
            [nameof(req.Email)] = ["這個 Email 已經註冊過"],
        });
    return Results.Created("/api/customers/1", new { id = 1 });
});

app.Run();

public record RegisterCustomer(
    [Required(ErrorMessage = "請填寫姓名")] string Name,
    [Required(ErrorMessage = "請填寫 Email")]
    [EmailAddress(ErrorMessage = "Email 格式不正確，例如 name@example.com")] string Email,
    string? Phone);
```

送出空白姓名與錯誤的 Email，實際的回應是 400：

```json
{
  "title": "One or more validation errors occurred.",
  "errors": {
    "Name": ["請填寫姓名"],
    "Email": ["Email 格式不正確，例如 name@example.com"]
  }
}
```

注意 `errors` 的 key 是 **C# 的屬性名稱**，開頭大寫，和請求裡的 `name`、`email` 不同，直接用 `errors.email` 去拿永遠是 `undefined`，畫面上就是「送出沒反應」，巢狀物件則是 `Address.Zip` 這種路徑，所以要轉一次：

```ts
// C# 屬性名稱轉成前端欄位名稱：Email → email，Address.Zip → address.zip
const toField = (key: string) =>
  key
    .split('.')
    .map((part) => part.charAt(0).toLowerCase() + part.slice(1))
    .join('.')

export function mapServerErrors(body: unknown, known: string[]) {
  const errors = (body as { errors?: Record<string, string[]> } | null)?.errors ?? {}
  const fields: Record<string, string> = {}
  const others: string[] = []
  for (const [key, messages] of Object.entries(errors)) {
    const name = toField(key)
    if (known.includes(name)) fields[name] = messages.join('、')
    else others.push(...messages) // 畫面上沒有的欄位也要讓使用者看到
  }
  return { fields, others }
}
```

對不上的錯誤也要放進摘要，否則後端新增一條規則、前端還沒有那個欄位時，使用者只會看到按了沒反應

用 Controller 的話，`[ApiController]` 自動回傳的 key 是同樣的格式，但型別不對（例如數字欄位送了文字）時，key 會變成 `$.age`，還多一個動作方法的參數名稱，訊息是給工程師看的英文，要換成固定的文案，不要直接顯示

## 測試關聯與焦點

元件測試確認 `id` 有接上，這是最容易在改版時弄斷的地方：

```ts
import { expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import FormField from './FormField.vue'

it('錯誤訊息與欄位用 id 連在一起', () => {
  const w = mount(FormField, {
    props: {
      name: 'email',
      label: 'Email',
      hint: '用來寄送訂單通知',
      error: '請填寫 Email',
      modelValue: '',
    },
  })
  const input = w.get('input')
  expect(input.attributes('aria-invalid')).toBe('true')
  expect(input.attributes('aria-describedby')).toBe('email-hint email-error')
  expect(w.get('#email-error').text()).toBe('錯誤：請填寫 Email')
})
```

但它測不到「頁面忘了把 `errors.email` 傳給欄位」，焦點也要真的瀏覽器才準，這兩件事用 [Playwright](/posts/playwright-e2e/) 檢查，`toHaveAccessibleDescription` 讀的是瀏覽器算出來的說明，不是屬性字串：

```js
test('空白送出：焦點到摘要，連結帶到欄位', async ({ page }) => {
  await page.goto('/register')
  await page.getByRole('button', { name: '註冊' }).press('Enter')

  const summary = page.getByRole('group', { name: '有內容需要修正' })
  await expect(summary).toBeFocused()

  await page.getByRole('link', { name: '請填寫 Email' }).press('Enter')
  const email = page.getByRole('textbox', { name: 'Email' })
  await expect(email).toBeFocused()
  await expect(email).toHaveAccessibleDescription('用來寄送訂單通知 錯誤：請填寫 Email')
})
```

## 常見陷阱

- **label 只是長得像 label**：用 `<span>` 或 `<div>` 顯示欄位名稱，點它不會聚焦輸入框，螢幕閱讀器也讀不到
- **`aria-describedby` 指向不存在的 `id`**：不會有任何錯誤訊息，錯誤元素用 `v-if` 時，屬性也要跟著出現與消失
- **錯誤只用 toast 顯示**：幾秒後消失，也沒說是哪一欄，欄位錯誤要留在欄位旁邊
- **登入頁禁止貼上密碼**：密碼管理器會失效，也可能違反 WCAG 2.2 的 3.3.8（AA）
- **送出後清空整張表單再顯示錯誤**：使用者要全部重填，失敗時保留所有輸入

## 自我檢查

- 能說明 `aria-invalid` 與 `aria-describedby` 各自補上哪一段資訊嗎
- 能解釋為什麼移動焦點前要等 `nextTick`，以及摘要為什麼要 `tabindex="-1"` 嗎
- 能說出送出中的按鈕用 `disabled` 會讓鍵盤使用者遇到什麼問題嗎
- 能把後端的 `Address.Zip` 對應到前端欄位，並處理對不上的錯誤嗎
