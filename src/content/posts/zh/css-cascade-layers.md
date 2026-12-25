---
title: CSS 層疊與 @layer：用 cascade layers 管理大型樣式表的優先順序
description: "樣式衝突時，為什麼有時候改 selector 的權重反而更亂？@layer 怎麼把 reset、base、components 與 utilities 排成明確的優先順序？未分層的樣式為什麼會贏過所有分層的樣式？這篇用一個已在瀏覽器實測的例子說明 cascade layers 的規則"
pubDate: 2026-12-21
tags: [css, architecture, frontend]
series: frontend-browser
seriesOrder: 7
---

大型專案的 CSS 常見的困擾是優先順序失控：為了蓋過某個樣式，有人加上 `!important`，有人把 selector 寫得很長，有人乾脆在 ID 上下手，久了每個樣式都在互相較勁，改一個地方，其他地方跟著壞掉

Cascade layers（`@layer`）提供另一個維度來解決這件事：不是比 selector 的權重，而是先決定「這一組樣式整體比那一組優先」，層與層之間的順序由宣告的先後決定，權重只在同一層內比較

這一篇的範例已在瀏覽器實測過，測試時的結果也都標在文中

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

## 常見陷阱

- **忘了宣告層的順序**：如果直接寫 `@layer base { ... }` 而沒有先宣告，順序由第一次出現的位置決定，之後很難追蹤
- **在層外寫了一條規則**：未分層的一般宣告會贏過所有層，這條規則若是臨時寫的，就會變成之後最難找的問題
- **誤以為層會取代權重**：層只決定層與層之間的順序，同一層內選擇器的權重仍然有效

## 自我檢查

- 能說明為什麼未分層的樣式會贏過所有分層的樣式嗎
- 能寫出一組 `@layer` 的宣告，並說明後面的層如何覆寫前面的層嗎
- 能解釋同一層內的規則仍然比權重的原因嗎
- 能設計一個適合團隊使用的分層順序嗎
