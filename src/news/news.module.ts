import { Module } from '@nestjs/common';

import { ForumApi } from './forum/forum.api.js';
import { NewsController } from './news.controller.js';
import { NewsService } from './news.service.js';

/**
 * News: Blizzard's posts from the forums' Blue Tracker. The list from
 * Rankwarden's `forum_posts`; one post in full from the forum itself.
 */
@Module({
  controllers: [NewsController],
  providers: [ForumApi, NewsService],
})
export class NewsModule {}
