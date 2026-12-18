import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { LANGS, SITE, t, type Lang } from '../../site';
import { getPosts, langPaths, postUrl, slugOf } from '../../lib/posts';

export const getStaticPaths = langPaths;

export async function GET(context: APIContext) {
  const lang = context.props.lang as Lang;
  const posts = await getPosts(lang);
  return rss({
    title: `${SITE.name} (${LANGS[lang].label})`,
    description: t[lang].description,
    site: context.site!,
    items: posts.map((p) => ({
      title: p.data.title,
      description: p.data.description,
      pubDate: p.data.pubDate,
      link: postUrl(lang, slugOf(p)),
      categories: p.data.tags,
    })),
    customData: `<language>${LANGS[lang].html}</language>`,
  });
}
