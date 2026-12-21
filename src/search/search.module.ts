import { Module } from '@nestjs/common';

import { GuildLogosModule } from '../guild-logos/guild-logos.module.js';
import { SeasonsModule } from '../seasons/seasons.module.js';
import { SearchController } from './search.controller.js';
import { SearchService } from './search.service.js';

@Module({
  imports: [SeasonsModule, GuildLogosModule],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
