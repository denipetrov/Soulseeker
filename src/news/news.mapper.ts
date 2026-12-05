import type { ForumPostPreview } from './news.types.js';

/** A `forum_posts` document, as Rankwarden writes it. */
export interface ForumPostDocument {
  id: number;
  topicId: number;
  topicTitle: string;
  topicSlug: string;
  /** Relative to the forum's locale root: `/t/<topic slug>/<topic id>/<post number>`. */
  url: string;
  postsCount: number;
  name: string;
  categoryId: number;
  postType: number;
  /** Absent on posts stored before Rankwarden kept it. */
  createdAt?: Date | null;
}

/** The size the avatar URL asks for; the forum serves any size from its template. */
export const AVATAR_SIZE = 120;

/** `forumBase` is the forum's locale root, e.g. `https://us.forums.blizzard.com/en/wow`. */
export function previewOf(post: ForumPostDocument, forumBase: string): ForumPostPreview {
  return {
    id: post.id,
    topicId: post.topicId,
    topicTitle: post.topicTitle,
    topicSlug: post.topicSlug,
    url: `${forumBase}${post.url.startsWith('/') ? '' : '/'}${post.url}`,
    postsCount: post.postsCount,
    author: post.name,
    categoryId: post.categoryId,
    postType: post.postType,
    createdAt: post.createdAt instanceof Date ? post.createdAt.toISOString() : null,
  };
}

/**
 * One link from the forum made absolute: `//host/x` gets `https:`, `/x` the
 * forum's origin, and anything else (absolute, `#anchor`, `mailto:`) is kept.
 */
export function absoluteUrl(url: string, origin: string): string {
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('/')) return `${origin}${url}`;

  return url;
}

const URL_ATTRIBUTE = /\b(href|src|data-download-href|data-src)="([^"]*)"/g;
const SRCSET_ATTRIBUTE = /\bsrcset="([^"]*)"/g;

/**
 * The forum's HTML with every root- and protocol-relative link and image made
 * absolute, so it renders the same off the forum. Nothing else is changed:
 * this is not sanitizing.
 */
export function absoluteHtml(html: string, origin: string): string {
  return html
    .replace(URL_ATTRIBUTE, (_, name: string, url: string) => {
      return `${name}="${absoluteUrl(url, origin)}"`;
    })
    .replace(SRCSET_ATTRIBUTE, (_, set: string) => {
      const candidates = set.split(',').map((candidate) => {
        const [url = '', ...descriptor] = candidate.trim().split(/\s+/);
        return [absoluteUrl(url, origin), ...descriptor].join(' ');
      });
      return `srcset="${candidates.join(', ')}"`;
    });
}

/** The author's avatar from Discourse's `{size}` template, absolute. */
export function avatarUrlOf(template: string | null | undefined, origin: string): string | null {
  if (!template) return null;

  return absoluteUrl(template.replace('{size}', String(AVATAR_SIZE)), origin);
}
