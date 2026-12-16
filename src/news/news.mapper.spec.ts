import { describe, expect, it } from 'vitest';

import { absoluteHtml, absoluteUrl, avatarUrlOf, previewOf } from './news.mapper.js';

const ORIGIN = 'https://us.forums.blizzard.com';
const BASE = `${ORIGIN}/en/wow`;

describe('absoluteUrl', () => {
  it('prefixes root-relative links with the origin, protocol-relative ones with https', () => {
    expect(absoluteUrl('/en/wow/uploads/x.png', ORIGIN)).toBe(`${ORIGIN}/en/wow/uploads/x.png`);
    expect(absoluteUrl('//cdn.example/x.png', ORIGIN)).toBe('https://cdn.example/x.png');
  });

  it('keeps absolute links, anchors and mailto as they are', () => {
    for (const url of ['https://example.com/a', '#p-1-heading', 'mailto:a@b.c']) {
      expect(absoluteUrl(url, ORIGIN)).toBe(url);
    }
  });
});

describe('absoluteHtml', () => {
  it('rewrites href, src and every srcset candidate, and nothing else', () => {
    const html =
      '<p>See <a href="/en/wow/t/x/1">this</a> and <a href="#top">top</a>.</p>' +
      '<img src="//cdn.example/a.png" srcset="//cdn.example/a.png, /en/wow/b.png 2x">' +
      '<a href="https://example.com">ext</a>';

    expect(absoluteHtml(html, ORIGIN)).toBe(
      `<p>See <a href="${ORIGIN}/en/wow/t/x/1">this</a> and <a href="#top">top</a>.</p>` +
        `<img src="https://cdn.example/a.png" srcset="https://cdn.example/a.png, ${ORIGIN}/en/wow/b.png 2x">` +
        '<a href="https://example.com">ext</a>',
    );
  });
});

describe('avatarUrlOf', () => {
  it('fills the size and makes the template absolute', () => {
    expect(avatarUrlOf('/en/wow/user_avatar/x/kaivax/{size}/948_2.png', ORIGIN)).toBe(
      `${ORIGIN}/en/wow/user_avatar/x/kaivax/120/948_2.png`,
    );
    expect(avatarUrlOf(null, ORIGIN)).toBeNull();
  });
});

describe('previewOf', () => {
  const post = {
    id: 1,
    topicId: 2,
    topicTitle: 'Hotfixes',
    topicSlug: 'hotfixes',
    url: '/t/hotfixes/2/1',
    postsCount: 3,
    name: 'Kaivax',
    categoryId: 171,
    postType: 1,
  };

  it('makes the url absolute and the date a string', () => {
    expect(previewOf({ ...post, createdAt: new Date('2026-12-04T00:00:00Z') }, BASE)).toEqual({
      id: 1,
      topicId: 2,
      topicTitle: 'Hotfixes',
      topicSlug: 'hotfixes',
      url: `${BASE}/t/hotfixes/2/1`,
      postsCount: 3,
      author: 'Kaivax',
      categoryId: 171,
      postType: 1,
      createdAt: '2026-12-04T00:00:00.000Z',
    });
  });

  it('answers a null createdAt for a post stored without one', () => {
    expect(previewOf(post, BASE).createdAt).toBeNull();
  });
});
