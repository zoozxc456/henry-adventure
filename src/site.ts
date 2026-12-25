export type Lang = 'zh' | 'en';

export const SITE = {
  name: 'Henry\'s Adventure',
  url: 'https://blog.henry-chiang.com',
  author: { zh: 'Henry', en: 'Henry' },
  // Public LinkedIn URL; empty = link hidden on the About page.
  linkedin: 'https://www.linkedin.com/in/mingyu-chiang/',
  // Public contact email; empty = hidden on the About page.
  email: 'zoozxc456@gmail.com',
  // Fill these from https://giscus.app (needs a public GitHub repo with Discussions on). Empty = comments hidden.
  giscus: { repo: 'zoozxc456/henry-adventure', repoId: 'R_kgDOWYZzXw', category: 'Announcements', categoryId: 'DIC_kwDOWYZzX84DNxxq' },
};

export const LANGS: Record<Lang, { html: string; prefix: string; label: string; date: string }> = {
  zh: { html: 'zh-Hant-TW', prefix: '', label: '中文', date: 'zh-TW' },
  en: { html: 'en', prefix: '/en', label: 'English', date: 'en-US' },
};

export const SERIES: Record<string, { total: number; title: Record<Lang, string>; blurb: Record<Lang, string> }> = {
  'code-smells': {
    total: 25,
    title: { zh: '用 5W1H 探索 Code Smells', en: 'Code Smells through 5W1H' },
    blurb: {
      zh: '23 種壞味道，每種都用 What、Why、When、Where、Who、How 六個問題拆解，落到具體的重構手法，最後談怎麼安全地動手',
      en: '23 code smells, each broken down with What, Why, When, Where, Who and How, ending in concrete refactorings and how to apply them safely.',
    },
  },
  ddd: {
    total: 9,
    title: { zh: '領域驅動設計 DDD 實戰', en: 'Domain-Driven Design in Practice' },
    blurb: {
      zh: '沿著同一個 C# 訂單系統，從 Bounded Context 的邊界切分，一路寫到 Aggregate、Outbox，再到既有單體怎麼拆、跨 Context 的長流程與讀取模型',
      en: 'One C# ordering system, from Bounded Context lines to Aggregates and the Outbox, then splitting a monolith, long-running flows and read models.',
    },
  },
  'design-patterns': {
    total: 23,
    title: { zh: '用 5W1H 探索 Design Patterns', en: 'Design Patterns through 5W1H' },
    blurb: {
      zh: 'GoF 23 種設計模式中的 22 種（略過 Interpreter），每種都從一段會痛的 C# 程式碼出發，用 5W1H 講清楚它解決什麼、什麼時候不該用',
      en: '22 of the 23 GoF patterns (all but Interpreter), each starting from C# code that hurts and broken down with 5W1H, including when not to use it.',
    },
  },
  vue: {
    total: 15,
    title: { zh: 'Vue 從入門到實戰', en: 'Vue from First Steps to Production' },
    blurb: {
      zh: '從 Vue 是什麼、Vue 2 的 Options API，一路讀到 Vue 3 的響應式原理、Composable、Pinia、效能與測試，再到元件庫、伺服器資料與後台登入',
      en: 'From what Vue is and the Vue 2 Options API to Vue 3 reactivity, composables, Pinia, performance and testing, then UI libraries, server state and admin login.',
    },
  },
  'frontend-lang': {
    total: 6,
    title: { zh: 'JavaScript 與 TypeScript', en: 'JavaScript and TypeScript' },
    blurb: {
      zh: '事件迴圈、非同步、型別收窄、泛型、執行期驗證與 Web Worker，把前端語言層面最容易踩的坑一個一個拆開',
      en: 'The event loop, async patterns, narrowing, generics, runtime validation and web workers: the language-level traps of frontend work.',
    },
  },
  'frontend-browser': {
    total: 8,
    title: { zh: '瀏覽器與 CSS', en: 'The Browser and CSS' },
    blurb: {
      zh: '從渲染管線、事件與儲存、CORS，到 Flexbox、Grid、Cascade Layers 與設計系統的 token',
      en: 'From the rendering pipeline, events, storage and CORS to Flexbox, Grid, cascade layers and design tokens.',
    },
  },
  'frontend-performance': {
    total: 5,
    title: { zh: '前端效能與渲染', en: 'Frontend Performance and Rendering' },
    blurb: {
      zh: 'SSR 與 CSR 的渲染選型、Vite 建構與 Webpack 遷移、圖片優化，以及用 DevTools 和 RUM 找出 LCP 與 INP 的瓶頸',
      en: 'SSR vs CSR, Vite builds, moving off Webpack, image optimization, and finding LCP and INP bottlenecks with DevTools and RUM.',
    },
  },
  'frontend-security-a11y': {
    total: 5,
    title: { zh: '前端安全與無障礙', en: 'Frontend Security and Accessibility' },
    blurb: {
      zh: 'XSS、CSP、CSRF 與 Cookie 的 SameSite，加上語意化 HTML、鍵盤操作、ARIA、焦點管理與表單',
      en: 'XSS, CSP, CSRF and SameSite cookies, plus semantic HTML, keyboard support, ARIA, focus management and forms.',
    },
  },
  'frontend-quality': {
    total: 5,
    title: { zh: '前端套件、測試與部署', en: 'Frontend Packages, Testing and Delivery' },
    blurb: {
      zh: '套件管理器與依賴安全、測試策略、Playwright 端對端測試，靜態資源的快取與 CDN 發布，以及 pnpm monorepo',
      en: 'Package managers and dependency safety, testing strategy, Playwright end-to-end tests, caching and CDN delivery, and pnpm monorepos.',
    },
  },
  'architect-handbook': {
    total: 27,
    title: { zh: '全端與 DevOps 架構師修煉手冊', en: 'Full-Stack & DevOps Architect Handbook' },
    blurb: {
      zh: '從 Linux、Docker、Kafka、PostgreSQL、Kubernetes 一路到 CI/CD、資安、系統架構、壓測與災難復原的實戰筆記',
      en: 'Field notes on Linux, Docker, Kafka, PostgreSQL, Kubernetes, CI/CD, security, architecture, load testing and disaster recovery.',
    },
  },
};

export const t = {
  zh: {
    tagline: '在程式碼裡冒險的工程筆記',
    description: 'Henry 的技術部落格，Code Smells、設計模式、壓測與 Kubernetes 維運的實戰筆記',
    navLabel: '主要導覽', skip: '跳到主要內容', menu: '開啟選單', close: '關閉選單',
    posts: '文章', about: '關於', search: '搜尋', home: '首頁',
    latest: '最新文章', tags: '標籤', series: '系列',
    part: (n: number, total: number) => `第 ${n} 篇，共 ${total} 篇`,
    progress: (n: number, total: number) => `已發布 ${n} / ${total} 篇`,
    readMin: (n: number) => `${n} 分鐘閱讀`,
    prev: '上一篇', next: '下一篇', startSeries: '從第一篇開始讀',
    comments: '留言', copy: '複製程式碼', copied: '已複製',
    taggedTitle: (tag: string) => `標籤 #${tag}`,
    taggedDesc: (tag: string, n: number) => `${n} 篇標記為 #${tag} 的文章`,
    searchTitle: '搜尋文章', searchDesc: '用關鍵字搜尋 Henry\'s Adventure 的所有中文文章',
    searchMissing: '搜尋索引會在執行 pnpm build 後產生，開發模式下暫時無法搜尋',
    footer: '用 Astro 建置',
    empty: '這個語言還沒有文章',
    toc: '本文目錄',
    menuHints: ['所有筆記，由新到舊', '我寫什麼、寫給誰', '用關鍵字找文章'],
  },
  en: {
    tagline: 'Adventures in real code, written down',
    description: 'Henry\'s Adventure, an engineering blog: practical notes on code smells, design patterns, load testing and running Kubernetes.',
    navLabel: 'Main navigation', skip: 'Skip to content', menu: 'Open menu', close: 'Close menu',
    posts: 'Posts', about: 'About', search: 'Search', home: 'Home',
    latest: 'Latest posts', tags: 'Tags', series: 'Series',
    part: (n: number, total: number) => `Part ${n} of ${total}`,
    progress: (n: number, total: number) => `${n} of ${total} published`,
    readMin: (n: number) => `${n} min read`,
    prev: 'Previous', next: 'Next', startSeries: 'Start from part one',
    comments: 'Comments', copy: 'Copy code', copied: 'Copied',
    taggedTitle: (tag: string) => `Tagged #${tag}`,
    taggedDesc: (tag: string, n: number) => `${n} post${n === 1 ? '' : 's'} tagged #${tag}.`,
    searchTitle: 'Search posts', searchDesc: 'Search every English post on Henry\'s Adventure by keyword.',
    searchMissing: 'The search index is generated by pnpm build, so search is unavailable in dev mode.',
    footer: 'Built with Astro',
    empty: 'No posts in this language yet.',
    toc: 'On this page',
    menuHints: ['Every note, newest first', 'What I write, and for whom', 'Find a post by keyword'],
  },
} as const;
