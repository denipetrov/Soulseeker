import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { PlayableController } from './playable.controller.js';
import { SpecsJob } from './specs.job.js';

/**
 * Keeps the spec table, races and expansions in step with Blizzard (`SpecsJob`),
 * and serves them: `/classes-and-specs`, `/races`, `/expansions`.
 */
@Module({
  imports: [BlizzardModule],
  controllers: [PlayableController],
  providers: [SpecsJob],
  exports: [SpecsJob],
})
export class SpecsModule {}
