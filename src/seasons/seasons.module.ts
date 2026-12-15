import { Module } from '@nestjs/common';

import { BossIcons } from './boss-icons.store.js';
import { CurrentSeasons } from './current-seasons.service.js';
import { PveCatalogue } from './pve-catalogue.service.js';

/**
 * The current seasons, the PvE catalogue, and the raid bosses' icons
 * (`BossIcons`, in Redis, filled by `BossIconsJob` in `PveModule`).
 */
@Module({
  providers: [CurrentSeasons, PveCatalogue, BossIcons],
  exports: [CurrentSeasons, PveCatalogue, BossIcons],
})
export class SeasonsModule {}
