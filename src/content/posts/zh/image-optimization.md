---
title: 圖片優化：格式、srcset、懶載入與尺寸預留，一次講清楚
description: "頁面慢，圖片常常是原因之一，WebP、AVIF 該怎麼選？srcset 與 sizes 讓瀏覽器自己挑尺寸的規則是什麼？loading=lazy 用在哪裡會變成反效果？這篇用一個在瀏覽器實測的例子，說明瀏覽器如何選擇圖片，多種尺寸該由誰產生，以及怎麼避免版面跳動"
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

`<picture>` 的 `<source>` 可以用 `type` 與 `media` 選擇檔案，不需要 JavaScript，轉檔不需要手動一張一張做，由誰負責見下面的[多種尺寸由誰產生](#多種尺寸由誰產生)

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

## 多種尺寸由誰產生

三種寬度乘上兩種格式就是六個檔案，靠人手準備一定會漏，做法取決於圖片從哪裡來：

| 圖片來源 | 誰來產生 | 成本 | 快取鍵 |
| --- | --- | --- | --- |
| 專案內的靜態圖 | 建置外掛或框架元件 | 建置時間變長 | 內容 hash 檔名 |
| 使用者上傳 | 後端背景工作 | 儲存空間、一個佇列 | 原圖 hash 加寬度 |
| 數量大、尺寸常變 | 圖片 CDN 即時轉換 | 按用量付費 | 網址加轉換參數 |

圖片跟著程式碼進版控就用第一種，使用者會上傳就用第二種，等到尺寸組合多到不想預先產生，或不想自己維護轉檔程式，再換第三種

**專案內的靜態圖**：Vite 專案可以用 [vite-imagetools](https://github.com/JonasKruckenberg/imagetools)，匯入時指定寬度與格式，拿到的就是組好的 `srcset`，Nuxt 專案用 [Nuxt Image](https://nuxt.com/modules/image) 的 `<NuxtImg>`：

```js
import avif from './hero.jpg?w=400;800;1600&format=avif&as=srcset'
import webp from './hero.jpg?w=400;800;1600&format=webp&as=srcset'
```

**使用者上傳的圖片**：上傳的請求只負責把原圖存到不公開的位置，再排一個背景工作，轉檔吃 CPU，放在請求裡做會讓使用者等，下面用 Node.js 的 [sharp](https://sharp.pixelplumbing.com/) 示範背景工作的內容，.NET 換成對應的影像函式庫，步驟相同：

```js
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

const WIDTHS = [400, 800, 1600]

export async function makeVariants(file, outDir) {
  const input = await readFile(file)
  const hash = createHash('sha256').update(input).digest('hex').slice(0, 12)
  await mkdir(outDir, { recursive: true })

  for (const width of WIDTHS) {
    const resized = sharp(input, { limitInputPixels: 50_000_000 }) // 擋掉檔案小、像素數極大的圖
      .autoOrient() // 依 EXIF 轉正，手機照片才不會躺著
      .resize({ width, withoutEnlargement: true }) // 原圖比較小就不放大
    await writeFile(`${outDir}/${hash}-${width}.webp`, await resized.clone().webp({ quality: 75 }).toBuffer())
    await writeFile(`${outDir}/${hash}-${width}.avif`, await resized.clone().avif({ quality: 50 }).toBuffer())
  }
  return hash // 存進資料庫，前端用它組出 srcset
}
```

- **尺寸固定幾種就好**：不要讓前端用參數指定任意寬度，否則有人把網址的數字改一輪，就能讓你產生幾千個檔案，用圖片 CDN 時同樣要限制允許的寬度與來源，若讓它依瀏覽器自動選格式，快取鍵也要包含格式
- **檔名用原圖的 hash**：同一張圖不會重複產生，換圖就是新網址，可以放心長期快取，日後調整壓縮品質，記得在檔名多加一段版本，否則使用者會一直拿到舊檔
- **不要直接公開原圖**：手機照片的 EXIF 可能帶有拍攝位置，sharp 轉出來的檔案預設不保留 EXIF，實測輸出確實沒有
- **轉檔完成前要有畫面**：背景工作還沒跑完時先顯示預留的底色，不要拿原圖頂著

## 懶載入：不要用在首屏的圖片

`loading="lazy"` 讓圖片在接近視窗時才載入，對頁面下方的圖片很有效，但如果它用在首屏的主要圖片（也就是 LCP 元素），反而會讓這張圖延後載入，拖慢最大內容繪製的時間

```html
<!-- 首屏主圖：不要懶載入，並提高載入優先順序 -->
<img src="hero.webp" alt="產品示意圖" width="1200" height="675" fetchpriority="high">

<!-- 頁面下方的圖片：懶載入 -->
<img src="feature.webp" alt="功能說明" width="600" height="400" loading="lazy" decoding="async">
```

`decoding="async"` 讓瀏覽器在背景解碼圖片，避免阻塞主執行緒，`fetchpriority="high"` 則告訴瀏覽器這張圖比其他資源更重要

## 首屏主圖不要寫成 CSS 背景圖

前面的 `alt`、`fetchpriority`、`loading`、`srcset` 都是 `<img>` 的屬性，主圖寫成 `background-image` 就全部用不上，而且瀏覽器要等 CSS 下載並套用之後，才知道有這張圖，下面在本機用固定延遲的伺服器（HTML 200ms、CSS 300ms、圖片 400ms）實測 LCP：

| 寫法 | 開始下載圖片前的等待 | LCP |
| --- | --- | --- |
| `<img fetchpriority="high">` | 5ms | 628ms |
| CSS `background-image` | 308ms | 924ms |
| `background-image` 加預載 | 7ms | 624ms |

差距就是那支 CSS 的下載時間，所以滿版主圖優先用 `<img>` 加 `object-fit`，視覺效果和 `background-size: cover` 一樣，文字用定位疊在上面：

```css
.hero { position: relative; height: 60vh; }
.hero img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
```

非用背景圖不可時（例如版型來自無法修改的 CMS），再補上預載，並用 `image-set()` 提供多種格式：

```html
<link rel="preload" as="image" href="/hero.avif" type="image/avif" fetchpriority="high">
```

```css
.hero {
  background-image: url("/hero.jpg"); /* 不支援 image-set 的瀏覽器用這行 */
  background-image: image-set(url("/hero.avif") type("image/avif"), url("/hero.webp") type("image/webp"));
  background-size: cover;
}
```

預載的網址必須和 CSS 最後選中的檔案相同，否則會下載兩張，`type` 讓不支援 AVIF 的瀏覽器略過這個預載，有資訊的圖片不適合當背景，螢幕閱讀器讀不到它

輪播、彈窗這類由元件動態插入的圖片也是同樣的道理，網址寫在 JavaScript 裡就要等腳本執行才會開始下載，輪播的第一張應該直接出現在 HTML，其他張再交給元件

## 預留尺寸：避免版面跳動

圖片載入前，如果瀏覽器不知道它的高度，就無法保留空間，等圖片出現時下方的內容會被推開，造成 CLS（累積版面位移），解法是在 `<img>` 上寫明 `width` 與 `height`，瀏覽器會根據比例先保留空間，CSS 可以再把寬度改成 `100%` 或 `max-width`，並加上 `height: auto`，高度才會依比例跟著調整

## 常見陷阱

- **首屏主圖用 `loading="lazy"`**：LCP 會變差，應該用 `fetchpriority="high"` 取代
- **`sizes` 寫錯或省略**：省略時瀏覽器預設以視窗寬度計算，常會下載過大的圖片
- **只轉格式，不縮尺寸**：把一張四千像素寬的 JPEG 改成 WebP，體積仍然很大，要先縮到實際需要的尺寸
- **忘了寫 `alt`**：純裝飾性的圖片用 `alt=""` 讓螢幕閱讀器略過，有資訊的圖片則必須寫出內容
- **換了圖但檔名不變**：瀏覽器和 CDN 可能繼續給舊圖，交給建置工具產生帶 hash 的檔名，就能放心設長時間快取，做法見[前端快取與 CDN](/posts/frontend-caching-cdn/)

## 自我檢查

- 能說明 `<picture>` 與 `<img>` 的 `srcset` 在選擇圖片上的差別嗎
- 能解釋 `sizes` 與 devicePixelRatio 如何一起決定瀏覽器選哪張圖嗎
- 使用者上傳一張四千像素寬的照片，從上傳到顯示，你會在哪一步產生哪些檔案
- 能指出哪些圖片不應該使用 `loading="lazy"` 嗎
- 能說明首屏主圖寫成 `background-image` 為什麼比較慢，以及怎麼補救嗎
- 能說明 `width` 與 `height` 如何避免版面跳動嗎
