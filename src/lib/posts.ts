import { getCollection, type CollectionEntry } from 'astro:content';
import { LANGS, type Lang } from '../site';

export type Post = CollectionEntry<'posts'>;

// [...lang] routes: zh lives at the root (lang undefined), en under /en.
export const langPaths = () => [
  { params: { lang: undefined }, props: { lang: 'zh' as Lang } },
  { params: { lang: 'en' }, props: { lang: 'en' as Lang } },
];

export const slugOf = (p: Post) => p.id.split('/').slice(1).join('/');
export const langOf = (p: Post) => p.id.split('/')[0] as Lang;
export const postUrl = (lang: Lang, slug: string) => `${LANGS[lang].prefix}/posts/${slug}/`;
export const tagUrl = (lang: Lang, tag: string) => `${LANGS[lang].prefix}/tags/${tag}/`;

export async function getPosts(lang: Lang) {
  const all = await getCollection('posts', (p) => langOf(p) === lang && !p.data.draft);
  return all.sort(
    (a, b) =>
      b.data.pubDate.getTime() - a.data.pubDate.getTime() ||
      (b.data.seriesOrder ?? 0) - (a.data.seriesOrder ?? 0),
  );
}

// shortcut: ~450 CJK chars or ~220 words per minute, good enough for a label.
export const readingMinutes = (p: Post) => {
  const body = p.body ?? '';
  const cjk = (body.match(/[㐀-鿿]/g) ?? []).length;
  const words = body.replace(/[㐀-鿿]/g, ' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(cjk / 450 + words / 220));
};

// Hidden until posts carry their real written dates (all imported posts share the migration date).
export const SHOW_DATES = false;

export const formatDate = (d: Date, lang: Lang) =>
  new Intl.DateTimeFormat(LANGS[lang].date, { year: 'numeric', month: 'short', day: 'numeric' }).format(d);

export const seriesParts = (posts: Post[], series: string) =>
  posts.filter((p) => p.data.series === series).sort((a, b) => (a.data.seriesOrder ?? 0) - (b.data.seriesOrder ?? 0));

export function tagCounts(posts: Post[]) {
  const counts = new Map<string, number>();
  posts.forEach((p) => p.data.tags.forEach((tag) => counts.set(tag, (counts.get(tag) ?? 0) + 1)));
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
