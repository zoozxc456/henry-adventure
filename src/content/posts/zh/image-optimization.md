---
title: 圖片優化：格式、srcset、懶載入與尺寸預留，一次講清楚
description: "頁面慢，圖片常常是原因之一，WebP、AVIF 該怎麼選？srcset 與 sizes 讓瀏覽器自己挑尺寸的規則是什麼？loading=lazy 用在哪裡會變成反效果？這篇用一個在瀏覽器實測的例子，說明瀏覽器如何選擇圖片，以及怎麼避免版面跳動"
pubDate: 2026-12-21
tags: [performance, image, frontend]
series: frontend-performance
seriesOrder: 3
---

網站首頁載入的資料裡，圖片通常佔最多位元組（[2025 年 Web Almanac](https://almanac.httparchive.org/en/2025/page-weight) 的行動版首頁中位數，圖片 911 KB、JavaScript 632 KB），圖片優化做得好，首屏會快很多，還能避免版面在載入時跳來跳去，這篇的重點不是哪一種格式最好，而是讓瀏覽器有足夠的資訊，自己挑出最適合的那一張

## 格式的選擇

圖示、標誌這類向量圖形優先用 SVG，照片與截圖這類點陣圖常見的格式有四種，各自的定位不同：

| 格式 | 特性 | 建議用途 |
| --- | --- | --- |
| JPEG | 有損壓縮，照片的相容性最好 | 照片的保底格式 |
| PNG | 無損，支援透明 | 需要無損的截圖，或需要透明的圖 |
| WebP | 同畫質下比 JPEG 與 PNG 小，支援透明 | 大多數情況的預設選擇 |
| AVIF | 壓縮率更好，編碼較慢 | 要追求最小體積時，搭配 WebP 作為後備 |

格式選擇的原則是：**用 `<picture>` 提供多個來源，讓瀏覽器挑它支援的第一個**，最後一個 `<img>` 保留 JPEG 或 PNG 作為保底：

```html
<picture>
  <source srcset="hero.avif" type="image/avif">
  <source srcset="hero.webp" type="image/webp">
  <img src="hero.jpg" alt="產品示意圖" width="1200" height="675">
</picture>
```

`<picture>` 的 `<source>` 可以用 `type` 與 `media` 選擇檔案，不需要 JavaScript，這類轉檔通常交給建置工具或圖片服務處理，不需要手動一張一張轉

## srcset 與 sizes：讓瀏覽器挑尺寸

手機與桌機的螢幕寬度差很多，同一張一千六百像素寬的圖在手機上是浪費，`srcset` 列出同一張圖的不同尺寸，`sizes` 告訴瀏覽器這張圖在版面中會佔多寬，瀏覽器據此挑選最合適的一張：

```html
<img
  id="hero"
  src="s-800.webp"
  srcset="s-400.webp 400w, s-800.webp 800w, s-1600.webp 1600w"
  sizes="(max-width: 600px) 100vw, 50vw"
  width="512"
  height="300"
  alt="示意圖"
>
```

`w` 描述符告訴瀏覽器每個檔案的實際寬度，`sizes` 則給出圖片在版面中的顯示寬度，瀏覽器把顯示寬度乘上螢幕的像素密度（device pixel ratio），得到需要的實體像素數，再挑選寬度最接近而且不小於它的那一張

實測的結果是：視窗寬 1024px、`sizes` 命中 `50vw`，圖片渲染寬度是 512 CSS px，因為螢幕的 devicePixelRatio 是 2，所需的實體像素是 1024，瀏覽器選了 `s-1600.webp`，這是正確的，因為 800 的檔案在這個螢幕上會被放大，看起來模糊

這裡的關鍵是 `sizes` 要寫對，如果圖片在版面中實際是 300px 寬，卻寫成 `100vw`，瀏覽器會下載過大的圖片，浪費頻寬，而且這是很常見的錯誤

## 懶載入：不要用在首屏的圖片

`loading="lazy"` 讓圖片在接近視窗時才載入，對頁面下方的圖片很有效，但如果它用在首屏的主要圖片（也就是 LCP 元素），反而會讓這張圖延後載入，拖慢最大內容繪製的時間

```html
<!-- 首屏主圖：不要懶載入，並提高載入優先順序 -->
<img src="hero.webp" alt="產品示意圖" width="1200" height="675" fetchpriority="high">

<!-- 頁面下方的圖片：懶載入 -->
<img src="feature.webp" alt="功能說明" width="600" height="400" loading="lazy" decoding="async">
```

`decoding="async"` 讓瀏覽器在背景解碼圖片，避免阻塞主執行緒，`fetchpriority="high"` 則告訴瀏覽器這張圖比其他資源更重要

## 預留尺寸：避免版面跳動

圖片載入前，如果瀏覽器不知道它的高度，就無法保留空間，等圖片出現時下方的內容會被推開，造成 CLS（累積版面位移），解法是在 `<img>` 上寫明 `width` 與 `height`，瀏覽器會根據比例先保留空間，CSS 可以再把寬度改成 `100%` 或 `max-width`，並加上 `height: auto`，高度才會依比例跟著調整

## 常見陷阱

- **首屏主圖用 `loading="lazy"`**：LCP 會變差，應該用 `fetchpriority="high"` 取代
- **`sizes` 寫錯或省略**：省略時瀏覽器預設以視窗寬度計算，常會下載過大的圖片
- **只轉格式，不縮尺寸**：把一張四千像素寬的 JPEG 改成 WebP，體積仍然很大，要先縮到實際需要的尺寸
- **忘了寫 `alt`**：純裝飾性的圖片用 `alt=""` 讓螢幕閱讀器略過，有資訊的圖片則必須寫出內容

## 自我檢查

- 能說明 `<picture>` 與 `<img>` 的 `srcset` 在選擇圖片上的差別嗎
- 能解釋 `sizes` 與 devicePixelRatio 如何一起決定瀏覽器選哪張圖嗎
- 能指出哪些圖片不應該使用 `loading="lazy"` 嗎
- 能說明 `width` 與 `height` 如何避免版面跳動嗎
