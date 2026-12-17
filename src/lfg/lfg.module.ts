import { Module } from '@nestjs/common';

import { BattleNetModule } from '../auth/bnet/bnet.module.js';
import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { HiddenModule } from '../hidden/hidden.module.js';
import { PveModule } from '../pve/pve.module.js';
import { RaiderIoModule } from '../raiderio/raiderio.module.js';
import { SeasonsModule } from '../seasons/seasons.module.js';
import { CharacterCards } from './character-cards.service.js';
import { LfgController } from './lfg.controller.js';
import { ListingsService } from './listings.service.js';
import { ListingsStore } from './listings.store.js';

/** Looking for group and guild recruitment (`/lfg/*`), kept in Redis. */
@Module({
  imports: [
    BattleNetModule,
    BlizzardModule,
    RaiderIoModule,
    HiddenModule,
    PveModule,
    SeasonsModule,
  ],
  controllers: [LfgController],
  providers: [ListingsStore, ListingsService, CharacterCards],
})
export class LfgModule {}
