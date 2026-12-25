---
title: CSS 層疊與 @layer：用 cascade layers 管理大型樣式表的優先順序
description: "樣式衝突時，為什麼有時候改 selector 的權重反而更亂？@layer 怎麼把 reset、base、components 與 utilities 排成明確的優先順序？未分層的樣式為什麼會贏過所有分層的樣式？Vue 的 scoped 樣式放在哪一層？既有專案怎麼導入？這篇用一個已在瀏覽器實測的例子說明 cascade layers 的規則"
pubDate: 2026-12-21
tags: [css, architecture, frontend]
series: frontend-browser
seriesOrder: 7
---

大型專案的 CSS 常見的困擾是優先順序失控：為了蓋過某個樣式，有人加上 `!important`，有人把 selector 寫得很長，有人乾脆在 ID 上下手，久了每個樣式都在互相較勁，改一個地方，其他地方跟著壞掉

Cascade layers（`@layer`）提供另一個維度來解決這件事：不是比 selector 的權重，而是先決定「這一組樣式整體比那一組優先」，層與層之間的順序由宣告的先後決定，權重只在同一層內比較

這一篇的範例已在瀏覽器實測過，測試時的結果也都標在文中，如果專案不大、衝突只是不同元件剛好取了同名的 class，可能只需要元件的 scoped 樣式，先看後面與 BEM、scoped 的對照表再決定

## 層的宣告與順序

```css
@layer reset, base, components;

@layer base {
  p {
    color: rgb(0, 0, 255);
  }
}

@layer components {
  .btn {
    color: rgb(0, 128, 0);
  }
}

.btn {
  color: rgb(255, 0, 0);
}
```

第一行 `@layer reset, base, components;` 先宣告了三個層的順序，後面的層優先於前面的層，之後的 `@layer base` 與 `@layer components` 把樣式放進對應的層，順序在宣告時已經決定，與程式碼的先後位置無關

最後那條 `.btn` 沒有放在任何層裡，它屬於「未分層」（unlayered）的樣式，規則是：**未分層的樣式優先於所有分層的樣式**，不論分層的順序如何（`!important` 例外，後面會說明）

測試結果如下：

- `p` 的顏色是 `rgb(0, 0, 255)`，只有 `base` 層有規則，所以生效
- `.btn` 的顏色是 `rgb(255, 0, 0)`，雖然 `components` 層也有 `.btn`，但未分層的那一條勝出

第二點是最容易讓人意外的地方，它意味著一旦某處忘了分層，就會蓋過整個樣式系統，實務上可以把「所有樣式都放進層裡」當作團隊規範，未分層的樣式只留給第三方的覆寫或是刻意的例外

### !important 的順序是反過來的

上面的規則只適用一般宣告，加了 `!important` 之後順序會整個反轉：越先宣告的層越優先，未分層的 `!important` 反而最弱，以上面的宣告來說，`reset` 層的 `!important` 會贏過 `components` 層與未分層的 `!important`，這讓低層能保護不該被覆寫的規則，但也代表前面的層一旦用了 `!important`，後面的層加上 `!important` 也蓋不過它

## 層內仍然比權重

同一層內的規則仍然依照一般的權重、來源順序比較，所以層的意義是把大問題切開：`components` 層中的 `.btn` 與 `base` 層的 `p` 不會因為權重而互相比較，層的先後順序就已經決定了勝負

## 一個實際的分層方式

常見的做法是依職責切分層：

```css
@layer reset, base, layout, components, utilities;
```

- **reset**：正規化瀏覽器的預設樣式
- **base**：全站的元素樣式，例如 `body`、`h1`、`a`
- **layout**：頁面的版面結構，例如 Grid 與 Flex 的容器
- **components**：可重用的元件，例如按鈕、卡片
- **utilities**：最高優先的單一用途工具類，例如 `.hidden`、`.mt-4`，需要蓋過元件時才會用到

層的順序由後往前優先，所以 `utilities` 可以覆寫 `components` 的樣式，而不需要提高權重

## 第三方函式庫的處理

可以把第三方 CSS 包進一個較低的層，例如 `vendor`，讓專案自己的一般宣告都優先，不必為了覆寫它而使用 `!important`：

```css
@layer vendor, reset, base, layout, components, utilities;
@import url('vendor.css') layer(vendor);
```

第一行要先宣告層的順序，否則順序由首次出現的位置決定，第三方樣式只要比專案的層晚載入，就會變成較高的層，覆寫跟著失效，另外，第三方若自己用了 `!important`，放進最低的層反而更難蓋過，引入前先確認

## Vue 的 scoped 樣式屬於未分層

用 Vue 單檔元件時，這是最容易踩到的一點：`<style scoped>` 只是替選擇器加上 `[data-v-xxxx]` 屬性，並不會放進任何層，所以它是未分層的樣式，會贏過所有的層，包含 `utilities`：

```vue
<!-- AppButton.vue -->
<template>
  <button class="btn"><slot /></button>
</template>

<style scoped>
.btn { padding: 12px; }
</style>
```

假設 `utilities` 層有 `.p-0 { padding: 0; }`，使用時寫 `<AppButton class="p-0">`，實測內距仍然是 12px，工具類沒有作用，看起來像 `@layer` 壞了，其實是元件的樣式在層外，把它包進 `components` 層就會變成 0：

```vue
<style scoped>
@layer components {
  .btn { padding: 12px; }
}
</style>
```

編譯後是 `@layer components { .btn[data-v-xxxx] { … } }`，scoped 的隔離效果不變，CSS Modules 的 `<style module>` 同樣是未分層，處理方式相同

接著要確定層的順序宣告**比任何元件的樣式更早出現**，把它放在全域樣式檔，並在進入點第一個載入：

```ts
// main.ts
import './main.css' // 第一行是 @layer reset, base, components, utilities;
import { createApp } from 'vue'
import App from './App.vue'

createApp(App).mount('#app')
```

如果把 `main.css` 寫在 `App.vue` 後面，打包出來的 CSS 會先出現元件的 `@layer components`，它因此變成最低的層，用 Vite 實測，開發與正式建置都是這個結果，連舊樣式的層都會蓋過它

工具類若由框架產生，層的名稱與順序要跟框架對齊，以下在 2026 年 12 月查證：

- **Tailwind CSS v4**：`@import "tailwindcss"` 本身就使用原生的層，[順序是](https://tailwindcss.com/docs/preflight) `theme, base, components, utilities`，自己的元件放進 `components` 就能被工具類覆寫，需要多加層時，在 `@import` 之前先宣告完整的順序
- **UnoCSS**：預設不輸出原生的層，要[開啟 `outputToCssLayers`](https://unocss.dev/config/layers)，否則工具類是未分層的，本來就會贏過所有放進層裡的元件樣式

## 既有專案怎麼導入

舊專案不能直接從「新樣式放進層」開始，舊的樣式表全都沒有分層，會贏過所有新樣式，新寫的元件看起來全部沒有生效，順序要反過來，先處理舊的：

1. **把舊樣式整包放進最低的層**：舊樣式內部的相對順序不變，新的層則全部優先於它

   ```css
   @layer legacy, reset, base, components, utilities;
   @import './legacy.css' layer(legacy);
   ```

2. **找出還在層外的樣式**：scoped 樣式、第三方 CSS、頁面裡的 `<style>`，它們現在會贏過整個 `legacy`，原本靠較高權重蓋過它們的舊規則會失效，這一步要逐頁比對畫面，差異大的先包進對應的層
3. **盤點 `!important`**：用 `grep -rn '!important' src` 列出來，舊樣式搬進最低的層之後，它的 `!important` 會從最弱變成最強，實測 `utilities` 層的 `!important` 也蓋不過，新元件會碰到的那幾條要先拿掉，新的層本來就優先，不需要靠它，但拿掉後舊樣式彼此的勝負可能改變，要一起比對畫面
4. **逐塊搬出**：改到哪個元件，就把它的規則從 `legacy.css` 剪到 `components` 層，同時把過長的選擇器縮短，每次只搬一塊並比對畫面，`legacy.css` 清空後再刪掉這一層

前三步做完就可以上線，不必等全部搬完，之後新功能就能用正常的權重撰寫，不用再和舊樣式比長度

## 和 BEM、scoped、CSS Modules 與工具類怎麼搭配

這些做法常被拿來互相比較，但它們解決的是兩個不同的問題，一個是名稱互相撞到，一個是誰該贏過誰：

| 做法 | 解決什麼 | 適合的情況 | 與 `@layer` 併用 |
| --- | --- | --- | --- |
| BEM | 命名衝突，靠團隊自律 | 沒有元件框架的網站 | 可以，權重低，放進層裡很單純 |
| Vue scoped | 命名衝突，由編譯器保證 | Vue 專案的預設選擇 | 可以，要自己包 `@layer` |
| CSS Modules | 命名衝突，由編譯器保證 | 跨框架，或要在程式裡取用 class 名稱 | 可以，要自己包 `@layer` |
| 工具類 | 少寫自訂 class，間接減少衝突 | 團隊接受在模板裡寫樣式 | 可以，放在最高的層 |
| `@layer` | 優先順序 | 有全域樣式、第三方與元件互相覆寫 | — |

選法是看衝突的來源：只是不同元件取了同名的 class，用 scoped 就夠了，不必引入分層規範，開始出現「為了蓋過某個樣式而加 `!important` 或加長選擇器」，才是優先順序的問題，這時再加 `@layer`，兩者可以同時存在，scoped 管範圍，層管順序

## 常見陷阱

- **忘了宣告層的順序**：如果直接寫 `@layer base { ... }` 而沒有先宣告，順序由第一次出現的位置決定，之後很難追蹤
- **在層外寫了一條規則**：未分層的一般宣告會贏過所有層，這條規則若是臨時寫的，就會變成之後最難找的問題
- **以為 scoped 樣式會自動進到元件層**：它是未分層的，會蓋過所有工具類，要自己包 `@layer components`
- **舊樣式還沒分層，就先把新樣式放進層**：舊樣式會全部勝出，要先把舊的放進最低的層
- **誤以為層會取代權重**：層只決定層與層之間的順序，同一層內選擇器的權重仍然有效

## 自我檢查

- 能說明為什麼未分層的樣式會贏過所有分層的樣式嗎
- 能寫出一組 `@layer` 的宣告，並說明後面的層如何覆寫前面的層嗎
- 能解釋同一層內的規則仍然比權重的原因嗎
- 能設計一個適合團隊使用的分層順序嗎
- 能說明 Vue 的 scoped 樣式為什麼會蓋過 `utilities` 層，以及怎麼修正嗎
- 能說出既有專案導入 `@layer` 的第一步是什麼嗎
