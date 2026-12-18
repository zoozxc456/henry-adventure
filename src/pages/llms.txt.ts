import { SITE, t } from '../site';
import { getPosts, postUrl, slugOf, type Post } from '../lib/posts';

const abs = (path: string) => new URL(path, SITE.url).href;
const list = (posts: Post[], lang: 'zh' | 'en') =>
  posts.map((p) => `- [${p.data.title}](${abs(postUrl(lang, slugOf(p)))}): ${p.data.description}`).join('\n');

export async function GET() {
  const body = `# ${SITE.name}

> ${t.zh.description} ${t.en.description}

## 文章（繁體中文）

${list(await getPosts('zh'), 'zh')}

## Posts (English)

${list(await getPosts('en'), 'en')}

## Pages

- [關於 / About](${abs('/about/')}): author, topics and FAQ
- [RSS 中文](${abs('/rss.xml')}) · [RSS English](${abs('/en/rss.xml')})
- [Sitemap](${abs('/sitemap-index.xml')})
`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
