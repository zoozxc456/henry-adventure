import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import rehypeJournal from './src/lib/rehype-journal.mjs';

// rose-pine-dawn token colors darkened to reach 4.5:1 on its #faf4ed background (WCAG AA), same hues.
const AA_FIX = { '#56949F': '#45767F', '#9893A5': '#706D7A', '#D7827E': '#9B5E5B', '#EA9D34': '#966421' };

export default defineConfig({
  site: 'https://blog.henry-chiang.com',
  trailingSlash: 'always',
  integrations: [
    sitemap({
      i18n: { defaultLocale: 'zh', locales: { zh: 'zh-Hant-TW', en: 'en' } },
    }),
  ],
  markdown: {
    rehypePlugins: [rehypeJournal],
    shikiConfig: {
      theme: 'rose-pine-dawn',
      transformers: [{
        name: 'aa-contrast',
        span(node) {
          const s = node.properties.style;
          if (typeof s === 'string') node.properties.style = s.replace(/#[0-9a-f]{6}/gi, (c) => AA_FIX[c.toUpperCase()] ?? c);
        },
      }],
    },
  },
});
