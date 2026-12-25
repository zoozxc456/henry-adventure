// Renders IG carousels from the drafts in social/ig/ddd (git-ignored). Run: node scripts/ig.mjs 2-1 3-7
// One carousel is one wide map; every slide is a 1080x1350 window onto it, so the trail runs on across each swipe.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import siteConfig from '../astro.config.mjs';
import { EXPLORER_SVG } from '../src/lib/explorer.js';

const HANDLE = ''; // IG handle, shown on the last slide once the account exists
const SITE = 'blog.henry-chiang.com';
const DOTNET = ['3-7', '6-1', '6-7'];
// shortcut: macOS Chrome only, change the path when this runs elsewhere
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SRC = 'social/ig/ddd';
const OUT = 'social/ig/out';
const W = 1080, H = 1350;

const md = await createMarkdownProcessor({ shikiConfig: siteConfig.markdown.shikiConfig });

function loadPosts() {
  const posts = new Map();
  for (const file of readdirSync(SRC).filter((f) => f.endsWith('.md'))) {
    for (const part of readFileSync(join(SRC, file), 'utf8').split(/^## /m).slice(1)) {
      const id = part.split(' ', 1)[0];
      const [art, caption] = part.split('**內文**');
      const [front, takeaway = ''] = art.split(/^- 結尾：/m);
      const slides = front.split(/^- (?:封面|\d+)：/m).slice(1).map((s) => s.replace(/^ {2}/gm, '').trim());
      if (!slides.length || !caption?.trim()) throw new Error(`${id}: 缺少圖或內文`);
      posts.set(id, { id, slides, takeaway: takeaway.trim(), caption: caption.trim() });
    }
  }
  return posts;
}

const trailY = (x) => 1236 + 26 * Math.sin(x / 390 + 0.6) + 12 * Math.sin(x / 171);

function map(count) {
  const blob = 'M0-100C60-110 110-50 100 10C95 70 40 105-20 95C-80 85-115 30-100-30C-90-75-40-95 0-100Z';
  const hill = (x, y, scale, turn) => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${scale})">${
    [1, 0.8, 0.62, 0.45, 0.29].map((s) => `<path d="${blob}" transform="scale(${s})" vector-effect="non-scaling-stroke"/>`).join('')}</g>`;
  // hills sit on the slide edges, so each swipe reveals the other half of one
  const hills = Array.from({ length: count + 1 }, (_, i) =>
    hill(i * W + (i % 2 ? 40 : -60), i % 2 ? 1330 : 1300, i % 2 ? 2.8 : 2.4, i * 67)).join('');
  const line = (from, to) => {
    let d = '';
    for (let x = from; x <= to; x += 12) d += `${d ? 'L' : 'M'}${x} ${trailY(x).toFixed(1)}`;
    return d;
  };
  const stops = Array.from({ length: count - 2 }, (_, k) => {
    const i = k + 1, x = i * W + 900, y = trailY(x);
    // walked part is solid, the part ahead is dashed; both are drawn per slide so each slide shows its own progress
    return `<path class="walked" d="${line(i * W, x)}"/><path class="ahead" d="${line(x, (i + 1) * W)}"/>
      <circle cx="${x}" cy="${y}" r="30" fill="#f6f5ea" stroke="#1f5c8f" stroke-width="6"/><circle cx="${x}" cy="${y}" r="14" fill="#e8a317"/>
      <text x="${x}" y="${y - 50}" text-anchor="middle">${i + 1}/${count}</text>`;
  }).join('');
  const last = (count - 1) * W;
  return `<svg class="map" width="${count * W}" height="${H}" aria-hidden="true"><g class="hills">${hills}</g>
    <path class="ahead" d="${line(760, W)}"/><path class="walked" d="${line(last, last + 420)}"/>${stops}</svg>`;
}

async function slideHtml(text) {
  const { code } = await md.render(text);
  // the first paragraph is the headline; each clause starts its own line, so Chinese never breaks right after a comma
  return code.replace(/<p>(.+?)<\/p>/s, (_, headline) =>
    `<h2>${headline.split(/(?<=，)/).map((c) => `<span>${c}</span>`).join('')}</h2>`);
}

async function carousel({ id, slides, takeaway }) {
  const count = slides.length + 1;
  const explorer = `<svg class="explorer" viewBox="0 0 240 240" aria-hidden="true">${EXPLORER_SVG}</svg>`;
  const hat = '<svg class="hat" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="7" fill="#17261f"/><path d="M6.2 14C6.2 6.8 17.8 6.8 17.8 14Z" fill="#d8b97c"/><path d="M6.3 12.2C9.5 13.3 14.5 13.3 17.7 12.2L17.8 13.8C14.5 14.9 9.5 14.9 6.2 13.8Z" fill="#c8743f"/><ellipse cx="12" cy="14.6" rx="9.6" ry="2.4" fill="#d8b97c"/></svg>';
  const label = `<header>${hat}DDD 手記${DOTNET.includes(id) ? '<b>.NET</b>' : ''}</header>`;
  const bodies = await Promise.all(slides.map(slideHtml));
  const end = await slideHtml(`存起來，下次用得到\n\n${takeaway}`);
  const sections = [
    ...bodies.map((b, i) => `<section class="${i ? 'inner' : 'cover'}">${i ? '' : label}<div class="body">${b}</div>${i ? '' : explorer}</section>`),
    `<section class="end"><div class="body">${end}<p class="site">${[HANDLE, SITE].filter(Boolean).join('<br>')}</p></div>${explorer}</section>`,
  ];
  return `<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8"><title>${id}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500&family=LXGW+WenKai+TC:wght@700&family=Noto+Sans+TC:wght@500;700&display=block">
<style>
* { box-sizing: border-box; margin: 0; }
body { position: relative; display: flex; width: ${count * W}px; height: ${H}px; background: #e6e9d8; color: #17261f; font: 700 100px/1.32 'LXGW WenKai TC'; }
.map { position: absolute; inset: 0; fill: none; }
.hills { fill: #2f6b4f; fill-opacity: .045; stroke: #8fa07a; stroke-opacity: .6; stroke-width: 2.5; }
.walked, .ahead { stroke: #1f5c8f; stroke-width: 8; stroke-linecap: round; }
.ahead { stroke-dasharray: 4 24; stroke-opacity: .75; }
.map text { fill: #17261f; font: 700 40px 'LXGW WenKai TC'; }
section { position: relative; flex: none; width: ${W}px; height: ${H}px; padding: 88px 76px 0; overflow: hidden; }
header { display: flex; align-items: center; gap: 20px; height: 72px; margin-bottom: 40px; font-size: 46px; }
.hat { width: 72px; }
header b { margin-left: auto; padding: 6px 20px; border: 4px solid #17261f; border-radius: 10px; font: 500 34px/1.3 'JetBrains Mono'; }
.body { --b: 44px; display: flex; flex-direction: column; gap: 46px; height: 1000px; font: 500 var(--b)/1.55 'Noto Sans TC'; }
.body > * { flex: none; } /* never squeeze a block: hidden text would pass the height check */
.cover .body { height: 750px; }
.end .body { height: 590px; }
h2 { font: 700 100px/1.3 'LXGW WenKai TC'; -webkit-text-stroke: 2.5px; }
h2 span { display: block; text-wrap: balance; }
h2 code { -webkit-text-stroke: 0; }
.body > p, li, td { text-wrap: pretty; }
strong { font-weight: 700; white-space: nowrap; background: linear-gradient(transparent 58%, rgba(232, 163, 23, .5) 58% 92%, transparent 92%); }
.body > .site { font: 500 46px/1.6 'JetBrains Mono'; color: #1f5c8f; }
:not(pre) > code { font: 500 .88em 'JetBrains Mono'; padding: .06em .24em; border-radius: .2em; background: rgba(47, 107, 79, .16); white-space: nowrap; }
pre { margin-inline: -28px; padding: 34px 40px; border-radius: 22px; background: #fbfaf2 !important; border: 3px solid #17261f; font: 500 40px/1.5 'JetBrains Mono', 'Noto Sans TC'; font-variant-ligatures: none; white-space: pre; }
pre code { font: inherit; }
ul, ol { display: grid; gap: .6em; padding: 0; list-style: none; counter-reset: step; }
li { position: relative; padding-left: 1.7em; }
ul > li { padding-left: 1.1em; }
ul > li::before { content: ''; position: absolute; left: .1em; top: .6em; width: .4em; height: .4em; background: #e8a317; transform: rotate(45deg); }
ol > li { counter-increment: step; }
ol > li::before { content: counter(step); position: absolute; left: 0; top: .12em; width: 1.25em; height: 1.25em; border-radius: 50%; background: #17261f; color: #f6f5ea; font: 700 1em/1.25em 'LXGW WenKai TC'; text-align: center; }
table { width: 100%; border-collapse: collapse; }
th { padding: 0 24px 14px 0; font-size: .8em; font-weight: 500; text-align: left; color: #4b5a50; }
td { padding: 26px 24px 26px 0; border-top: 3px solid rgba(23, 38, 31, .3); vertical-align: top; }
td:first-child { font: 700 1.4em/1.1 'LXGW WenKai TC'; -webkit-text-stroke: 1.5px; white-space: nowrap; }
.explorer { position: absolute; right: 130px; bottom: -4px; width: 430px; }
.explorer .ex-trail { display: none; } /* the map draws the real trail */
.end .explorer { right: 190px; width: 660px; }
</style><body>${map(count)}${sections.join('')}</body></html>`;
}

// Runs in the page: size the headline to its lines and grow the text to fill the slide, then report anything that does not fit.
function fit() {
  const problems = [];
  document.querySelectorAll('section').forEach((section, i) => {
    const body = section.querySelector('.body');
    const h2 = body.querySelector('h2');
    const wide = (el) => el.scrollWidth > el.clientWidth + 1;
    const tall = () => body.scrollHeight > body.clientHeight;
    const oneLine = () => [...h2.children].every((s) => s.offsetHeight < parseFloat(h2.style.fontSize) * 2);
    let size = 112;
    const setHeadline = () => { h2.style.fontSize = `${size}px`; };
    for (setHeadline(); size > 84 && (!oneLine() || wide(h2)); setHeadline()) size -= 2;
    for (const pre of body.querySelectorAll('pre')) {
      let code = 50;
      const set = () => { pre.style.fontSize = `${code}px`; };
      for (set(); code > 34 && wide(pre); set()) code -= 1;
    }
    let text = 54;
    const setText = () => body.style.setProperty('--b', `${text}px`);
    for (setText(); text > 40 && tall(); setText()) text -= 1; // 40px is about 14px on a phone
    if (tall()) problems.push(`第 ${i + 1} 張太高`);
    // a table grows past the body instead of scrolling, so compare its own width
    if ([...body.children].some((el) => wide(el) || (el.tagName === 'TABLE' && el.offsetWidth > body.clientWidth))) problems.push(`第 ${i + 1} 張太寬`);
  });
  for (const family of ['LXGW WenKai TC', 'Noto Sans TC', 'JetBrains Mono']) {
    if (![...document.fonts].some((f) => f.family.replaceAll('"', '') === family && f.status === 'loaded')) problems.push(`字體沒載入：${family}`);
  }
  return problems;
}

async function openChrome() {
  const profile = mkdtempSync(join(tmpdir(), 'ig-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--hide-scrollbars', `--user-data-dir=${profile}`, 'about:blank']);
  const close = async () => {
    const gone = new Promise((r) => chrome.once('exit', r));
    chrome.kill();
    await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  const browser = await new Promise((resolve, reject) => {
    let log = '';
    chrome.once('error', reject);
    chrome.once('exit', () => reject(new Error(`Chrome 沒有啟動\n${log}`)));
    chrome.stderr.on('data', (d) => { log += d; const m = log.match(/ws:\/\/(\S+?)\//); if (m) resolve(m[1]); });
  });
  const tab = (await (await fetch(`http://${browser}/json`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let next = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const p = pending.get(id);
    if (p) error ? p.reject(new Error(error.message)) : p.resolve(result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++next, { resolve, reject });
    ws.send(JSON.stringify({ id: next, method, params }));
  });
  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  return { send, run, close };
}

const altText = (slide) => slide
  .replace(/```\w*\n?/g, '\n').replace(/^\|[-|\s]+\|$/gm, '').replace(/^\| | \|$/gm, '').replace(/ \| /g, '，')
  .replace(/^(?:- |\d+\. )/gm, '').replace(/\\$/gm, '').replace(/`|\*\*/g, '').replace(/\s*\n\s*/g, ' ').trim();

const posts = loadPosts();
const ids = process.argv.slice(2);
const unknown = ids.filter((id) => !posts.has(id));
if (!ids.length || unknown.length) {
  console.error(unknown.length ? `找不到：${unknown.join('、')}` : '用法：node scripts/ig.mjs 2-1 3-7');
  process.exit(1);
}

const { send, run, close } = await openChrome();
try {
  for (const id of ids) {
    const post = posts.get(id);
    const count = post.slides.length + 1;
    const dir = join(OUT, id);
    rmSync(dir, { recursive: true, force: true }); // drop slides left over from a longer draft
    mkdirSync(dir, { recursive: true });
    const page = join(dir, 'preview.html');
    writeFileSync(page, await carousel(post));

    const url = pathToFileURL(page).href;
    await send('Emulation.setDeviceMetricsOverride', { width: count * W, height: H, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url });
    await run(`new Promise((r) => { const t = setInterval(() => { if (location.href === ${JSON.stringify(url)} && document.readyState === 'complete') { clearInterval(t); r(); } }, 50); })`);
    await run('document.fonts.ready.then(() => {})');
    const problems = await run(`(${fit})()`);

    for (let i = 0; i < count; i++) {
      const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: i * W, y: 0, width: W, height: H, scale: 1 } });
      writeFileSync(join(dir, `${i + 1}.png`), Buffer.from(data, 'base64'));
    }
    writeFileSync(join(dir, 'caption.txt'), `${post.caption}\n`);
    writeFileSync(join(dir, 'alt.txt'), [...post.slides.map(altText), altText(`存起來，下次用得到\n${post.takeaway}\n${SITE}`)].map((t, i) => `${i + 1}. ${t}\n`).join(''));

    if (problems.length) { console.error(`${id}: ${problems.join('、')}`); process.exitCode = 1; }
    else console.log(`${id}: ${count} 張 → ${dir}`);
  }
} finally {
  await close();
}
