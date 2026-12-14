import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { RaiderIoModule } from '../raiderio/raiderio.module.js';
import { RankwardenModule } from '../rankwarden/rankwarden.module.js';
import { SeasonsModule } from '../seasons/seasons.module.js';
import { AccountAlts } from './account-alts.service.js';

/**
 * Character lookups for the front end: what Rankwarden stored, refreshed on
 * demand from Blizzard and Raider.io, cached in Redis, and pushed back to
 * Rankwarden. Provides `AccountAlts`, a character's other characters, to both
 * character pages.
 */
@Module({
  imports: [BlizzardModule, RaiderIoModule, RankwardenModule, SeasonsModule],
  providers: [AccountAlts],
  exports: [AccountAlts],
})
export class CharactersModule {}
