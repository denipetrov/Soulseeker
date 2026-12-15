import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { RaiderIoModule } from '../raiderio/raiderio.module.js';
import { RankwardenModule } from '../rankwarden/rankwarden.module.js';
import { SeasonsModule } from '../seasons/seasons.module.js';
import { AccountAlts } from './account-alts.service.js';
import { OtherModePresence } from './other-mode.service.js';

/**
 * Character lookups for the front end: what Rankwarden stored, refreshed on
 * demand from Blizzard and Raider.io, cached in Redis, and pushed back to
 * Rankwarden. Provides `AccountAlts`, an account's characters, and
 * `OtherModePresence`, whether the other game mode has the character, to both
 * character pages.
 */
@Module({
  imports: [BlizzardModule, RaiderIoModule, RankwardenModule, SeasonsModule],
  providers: [AccountAlts, OtherModePresence],
  exports: [AccountAlts, OtherModePresence],
})
export class CharactersModule {}
