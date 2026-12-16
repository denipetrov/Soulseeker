import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { BEARER_AUTH } from '../docs/swagger.js';
import { ApiZodQuery } from '../docs/zod-openapi.js';
import {
  forumPostQuerySchema,
  forumPostsQuerySchema,
  type ForumPostQuery,
  type ForumPostsQuery,
} from './dto/forum-posts-query.dto.js';
import { NewsService } from './news.service.js';
import type {
  ForumCategoriesResponse,
  ForumPostPreview,
  ForumPostResponse,
  ForumPostsResponse,
} from './news.types.js';

const PREVIEW: ForumPostPreview = {
  id: 31190437,
  topicId: 2227871,
  topicTitle: 'Hotfixes: December 4, 2026',
  topicSlug: 'hotfixes-december-4-2026',
  url: 'https://us.forums.blizzard.com/en/wow/t/hotfixes-december-4-2026/2227871/1',
  postsCount: 41,
  author: 'Kaivax',
  categoryId: 171,
  postType: 1,
  createdAt: '2026-12-05T02:24:43.897Z',
};

const LIST: ForumPostsResponse = {
  categoryId: null,
  page: 1,
  pageSize: 20,
  total: 500,
  totalPages: 25,
  posts: [PREVIEW],
};

const POST: ForumPostResponse = {
  ...PREVIEW,
  postNumber: 1,
  updatedAt: '2026-12-05T02:24:43.897Z',
  authorTitle: 'Community Manager',
  avatarUrl:
    'https://us.forums.blizzard.com/en/wow/user_avatar/us.forums.blizzard.com/kaivax/120/948_2.png',
  html: '<p><strong>December 4, 2026</strong></p>\n<ul>\n<li>Fixed an issue …</li>\n</ul>',
  markdown: '**December 4, 2026**\n\n* Fixed an issue …',
  replyCount: 12,
  fetchedAt: '2026-12-05T09:00:00.000Z',
};

const CATEGORIES: ForumCategoriesResponse = {
  categories: [
    {
      id: 171,
      name: 'Blizzard Tracker',
      slug: 'blizzard-tracker',
      parentId: null,
      color: '#0088cc',
      textColor: '#ffffff',
      position: 3,
    },
  ],
};

@ApiTags('news')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('news')
export class NewsController {
  constructor(private readonly news: NewsService) {}

  /** `GET /news/forum-posts?page=1&pageSize=20[&categoryId=171]` */
  @Get('forum-posts')
  @ApiOperation({
    summary: 'Blizzard’s latest forum posts (Blue Tracker), a page at a time',
    description:
      'Previews of the posts Blizzard staff made on the World of Warcraft forums (US), ' +
      'newest first, as Rankwarden keeps them: the latest few hundred, re-read every few ' +
      'hours. No text: `GET /news/forum-post?id=` has the post in full. `categoryId` ' +
      'narrows to one forum category. Cached for five minutes.',
  })
  @ApiZodQuery(forumPostsQuerySchema)
  @ApiOkResponse({ description: 'One page of posts.', schema: { example: LIST } })
  @ApiBadRequestResponse({ description: 'An invalid parameter; every one is listed.' })
  posts(
    @Query(new ZodValidationPipe(forumPostsQuerySchema, 'forum posts query'))
    query: ForumPostsQuery,
  ): Promise<ForumPostsResponse> {
    return this.news.posts(query);
  }

  /** `GET /news/forum-post?id=31190437` */
  @Get('forum-post')
  @ApiOperation({
    summary: 'One Blizzard forum post in full',
    description:
      'A post from `/news/forum-posts` with its text, read from the forum: `html` as the ' +
      'forum renders it (links and images made absolute; sanitize it before inserting it ' +
      'into a page) and `markdown` as it was written, plus the author’s title and avatar ' +
      'and when it was last edited. Only posts on the list are served. Cached for an hour.',
  })
  @ApiZodQuery(forumPostQuerySchema)
  @ApiOkResponse({ description: 'The post.', schema: { example: POST } })
  @ApiBadRequestResponse({ description: 'A missing or invalid `id`.' })
  @ApiNotFoundResponse({
    description: 'Not a post on the list, or the forum no longer shows it.',
  })
  @ApiBadGatewayResponse({ description: 'The forum could not be reached.' })
  post(
    @Query(new ZodValidationPipe(forumPostQuerySchema, 'forum post query')) query: ForumPostQuery,
  ): Promise<ForumPostResponse> {
    return this.news.post(query);
  }

  /** `GET /news/categories` */
  @Get('categories')
  @ApiOperation({
    summary: 'The forum’s categories, to name and colour a post’s `categoryId`',
    description:
      'Every category of the World of Warcraft forums (US), in the forum’s order: id, name, ' +
      'slug, the parent of a subcategory (`parentId`), and the forum’s colours (`#0088cc`). ' +
      'Read from the forum’s `site.json`; cached for a day.',
  })
  @ApiOkResponse({ description: 'The categories.', schema: { example: CATEGORIES } })
  @ApiBadGatewayResponse({ description: 'The forum could not be reached.' })
  categories(): Promise<ForumCategoriesResponse> {
    return this.news.categories();
  }
}
