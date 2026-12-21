import { Module } from '@nestjs/common';

import { GuildLogosController } from './guild-logos.controller.js';
import { GuildLogosJob } from './guild-logos.job.js';
import { GuildLogos } from './guild-logos.store.js';

/** Small copies of the guild logos (`GuildLogosJob`), and where they are served. */
@Module({
  controllers: [GuildLogosController],
  providers: [GuildLogos, GuildLogosJob],
  exports: [GuildLogos],
})
export class GuildLogosModule {}
