import { BadGatewayException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Filter } from 'mongodb';

import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { Collections, Indexes } from '../database/collections.js';
import { MongoService } from '../database/mongo.service.js';
import { CacheService } from '../redis/cache.service.js';
import type { ForumPostQuery, ForumPostsQuery } from './dto/forum-posts-query.dto.js';
import { ForumApi } from './forum/forum.api.js';
import { absoluteHtml, avatarUrlOf, previewOf, type ForumPostDocument } from './news.mapper.js';
import type {
  ForumCategoriesResponse,
  ForumCategory,
  ForumPostResponse,
  ForumPostsResponse,
} from './news.types.js';

/** The forum's categories in Redis, for every replica. */
export const FORUM_CATEGORIES_CACHE_KEY = 'news:forum-categories';
/** Categories change a few times a year; a day keeps the 450 KB read rare. */
const FORUM_CATEGORIES_TTL_SECONDS = 86_400;

/** `0088cc` → `#0088cc`; null for what is not a colour. */
const hexColor = (value: string | null | undefined): string | null =>
  value && /^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(value) ? `#${value.toLowerCase()}` : null;

/** What is cached of a post: what the forum said, not what `forum_posts` says. */
type ForumPostBody = Pick<
  ForumPostResponse,
  | 'postNumber'
  | 'updatedAt'
  | 'author'
  | 'authorTitle'
  | 'avatarUrl'
  | 'html'
  | 'markdown'
  | 'replyCount'
  | 'fetchedAt'
> & { createdAt: string };

const PREVIEW_PROJECTION = {
  _id: 0,
  id: 1,
  topicId: 1,
  topicTitle: 1,
  topicSlug: 1,
  url: 1,
  postsCount: 1,
  name: 1,
  categoryId: 1,
  postType: 1,
  createdAt: 1,
} as const;

/**
 * Blizzard's posts from the forums' Blue Tracker, for a news section.
 *
 * - **The list** reads `forum_posts`, which Rankwarden keeps to the latest few
 *   hundred posts, previews only. Newest first by `id`, which the forum assigns
 *   in posting order. A page and the list's total are cached for
 *   `FORUM_POSTS_CACHE_TTL_SECONDS`.
 * - **One post** is fetched in full from the forum, and only for a post in
 *   `forum_posts`: this is not a proxy for the whole forum. The forum's answer
 *   is cached per post for `FORUM_POST_CACHE_TTL_SECONDS`, once across
 *   replicas; the preview half is read from `forum_posts` every time, so a
 *   reply count or a renamed topic shows at once.
 * - **Categories** from the forum's `site.json`, once a day across replicas,
 *   so a post's `categoryId` can be named and coloured.
 */
@Injectable()
export class NewsService {
  private readonly logger = new Logger(NewsService.name);
  private readonly listTtlSeconds: number;
  private readonly postTtlSeconds: number;

  constructor(
    private readonly mongo: MongoService,
    private readonly cache: CacheService,
    private readonly forum: ForumApi,
    config: ConfigService<Env, true>,
  ) {
    this.listTtlSeconds = config.get('FORUM_POSTS_CACHE_TTL_SECONDS', { infer: true });
    this.postTtlSeconds = config.get('FORUM_POST_CACHE_TTL_SECONDS', { infer: true });
  }

  async posts(query: ForumPostsQuery): Promise<ForumPostsResponse> {
    const collection = this.mongo.collection<ForumPostDocument>(Collections.ForumPosts);
    const filter: Filter<ForumPostDocument> =
      query.categoryId === null ? {} : { categoryId: query.categoryId };
    const hint = query.categoryId === null ? Indexes.ForumPostId : Indexes.ForumPostCategory;
    const board = `news:forum-posts:${query.categoryId ?? '-'}`;

    const [posts, total] = await Promise.all([
      this.cache.getOrLoad(
        `${board}:${query.page}:${query.pageSize}`,
        async () => {
          const documents = await collection
            .find(filter, { projection: PREVIEW_PROJECTION, hint })
            .sort({ id: -1 })
            .skip((query.page - 1) * query.pageSize)
            .limit(query.pageSize)
            .toArray();

          return documents.map((post) => previewOf(post, this.forum.base));
        },
        this.listTtlSeconds,
      ),
      this.cache.getOrLoad(
        `${board}:total`,
        () => collection.countDocuments(filter, { hint }),
        this.listTtlSeconds,
      ),
    ]);

    return {
      categoryId: query.categoryId,
      page: query.page,
      pageSize: query.pageSize,
      total: total!,
      totalPages: Math.ceil(total! / query.pageSize),
      posts: posts!,
    };
  }

  async post(query: ForumPostQuery): Promise<ForumPostResponse> {
    const key = `news:forum-post:${query.id}`;
    // The kept body is read alongside the preview; the forum is still asked
    // only for a post the preview read finds.
    const [stored, kept] = await Promise.all([
      this.mongo
        .collection<ForumPostDocument>(Collections.ForumPosts)
        .findOne({ id: query.id }, { projection: PREVIEW_PROJECTION, hint: Indexes.ForumPostId }),
      this.cache.get<ForumPostBody>(key),
    ]);

    if (!stored) throw new NotFoundException({ message: `No news post ${query.id}` });

    const body =
      kept ??
      (await this.cache.getOrLoad(key, () => this.fetch(query.id), this.postTtlSeconds, {
        acrossReplicas: true,
      }));

    if (!body) {
      throw new NotFoundException({ message: `Post ${query.id} is no longer on the forum` });
    }

    const preview = previewOf(stored, this.forum.base);

    return { ...preview, ...body, createdAt: preview.createdAt ?? body.createdAt };
  }

  /** The forum's categories, in its order. */
  async categories(): Promise<ForumCategoriesResponse> {
    const categories = await this.cache.getOrLoad(
      FORUM_CATEGORIES_CACHE_KEY,
      () => this.fetchCategories(),
      FORUM_CATEGORIES_TTL_SECONDS,
      { acrossReplicas: true },
    );

    return { categories: categories! };
  }

  private async fetchCategories(): Promise<ForumCategory[]> {
    let categories;
    try {
      categories = await this.forum.categories();
    } catch (error) {
      this.logger.warn(`Forum categories not fetched: ${describeError(error)}`);
      throw new BadGatewayException('The forum could not be reached; retry later.');
    }

    return categories
      .map((category) => ({
        id: category.id,
        name: category.name,
        slug: category.slug,
        parentId: category.parent_category_id ?? null,
        color: hexColor(category.color),
        textColor: hexColor(category.text_color),
        position: category.position ?? null,
      }))
      .sort(
        (a, b) =>
          (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) ||
          a.id - b.id,
      );
  }

  /** The post's text and author from the forum; null when the forum no longer shows it. */
  private async fetch(id: number): Promise<ForumPostBody | null> {
    let post;
    try {
      post = await this.forum.post(id);
    } catch (error) {
      this.logger.warn(`Forum post ${id} not fetched: ${describeError(error)}`);
      throw new BadGatewayException('The forum could not be reached; retry later.');
    }

    if (!post || post.deleted_at || post.hidden) return null;

    const origin = this.forum.origin;

    return {
      postNumber: post.post_number ?? null,
      createdAt: post.created_at,
      updatedAt: post.updated_at ?? null,
      author: post.name || post.username,
      authorTitle: post.user_title || null,
      avatarUrl: avatarUrlOf(post.avatar_template, origin),
      html: absoluteHtml(post.cooked, origin),
      markdown: post.raw ?? null,
      replyCount: post.reply_count ?? null,
      fetchedAt: new Date().toISOString(),
    };
  }
}
