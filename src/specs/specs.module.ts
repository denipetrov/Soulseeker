import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { SpecsJob } from './specs.job.js';

/** Keeps the spec table in step with Blizzard (`SpecsJob`). */
@Module({
  imports: [BlizzardModule],
  providers: [SpecsJob],
  exports: [SpecsJob],
})
export class SpecsModule {}
