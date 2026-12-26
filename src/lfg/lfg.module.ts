import { Module } from '@nestjs/common';

import { BattleNetModule } from '../auth/bnet/bnet.module.js';
import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { HiddenModule } from '../hidden/hidden.module.js';
import { PveModule } from '../pve/pve.module.js';
import { RaiderIoModule } from '../raiderio/raiderio.module.js';
import { RankwardenModule } from '../rankwarden/rankwarden.module.js';
import { SeasonsModule } from '../seasons/seasons.module.js';
import { AdminLfgController } from './admin-lfg.controller.js';
import { CharacterCards } from './character-cards.service.js';
import { LfgController } from './lfg.controller.js';
import { ListingsService } from './listings.service.js';
import { ListingsStore } from './listings.store.js';

/**
 * Looking for group and guild recruitment (`/lfg/*`), kept in Rankwarden's
 * `lfg_listings` (read directly, written through Rankwarden's `/lfg/listings`),
 * and its moderation (`/admin/lfg/*`, admin key).
 */
@Module({
  imports: [
    BattleNetModule,
    BlizzardModule,
    RaiderIoModule,
    RankwardenModule,
    HiddenModule,
    PveModule,
    SeasonsModule,
  ],
  controllers: [LfgController, AdminLfgController],
  providers: [ListingsStore, ListingsService, CharacterCards],
})
export class LfgModule {}
