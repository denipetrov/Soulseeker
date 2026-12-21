import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { PlayableController } from './playable.controller.js';
import { ItemsAndSpellsController } from './items-and-spells.controller.js';
import { ItemsAndSpellsService } from './items-and-spells.service.js';
import { PvpTalentsJob } from './pvp-talents.job.js';
import { SpecsJob } from './specs.job.js';

/**
 * Keeps the spec table, races and expansions in step with Blizzard (`SpecsJob`),
 * and serves them: `/classes-and-specs`, `/races`, `/expansions`. Also every PvP
 * talent's name and icon (`PvpTalentsJob`), and any item's or spell's by id
 * (`/items-and-spells`).
 */
@Module({
  imports: [BlizzardModule],
  controllers: [PlayableController, ItemsAndSpellsController],
  providers: [SpecsJob, PvpTalentsJob, ItemsAndSpellsService],
  exports: [SpecsJob],
})
export class SpecsModule {}
