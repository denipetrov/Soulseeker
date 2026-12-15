import { Module } from '@nestjs/common';

import { BlizzardModule } from '../blizzard/blizzard.module.js';
import { CharactersModule } from '../characters/characters.module.js';
import { RankwardenModule } from '../rankwarden/rankwarden.module.js';
import { SeasonsModule } from '../seasons/seasons.module.js';
import { PvpCharacterController } from './character/character.controller.js';
import { CharacterLoader } from './character/character.loader.js';
import { PvpCharacterService } from './character/character.service.js';
import { CutoffsController } from './cutoffs/cutoffs.controller.js';
import { CutoffsService } from './cutoffs/cutoffs.service.js';
import { PvpFavoritesController } from './favorites/pvp-favorites.controller.js';
import { PvpFavoritesService } from './favorites/pvp-favorites.service.js';
import { HeroTalentsController } from './hero-talents/hero-talents.controller.js';
import { HeroTalentsService } from './hero-talents/hero-talents.service.js';
import { BoardEnricher } from './leaderboard/board-enricher.service.js';
import { LeaderboardController } from './leaderboard/leaderboard.controller.js';
import { LeaderboardService } from './leaderboard/leaderboard.service.js';
import { RepresentationController } from './representation/representation.controller.js';
import { RepresentationService } from './representation/representation.service.js';
import { PvpSeasonRewardsController } from './season-rewards/pvp-season-rewards.controller.js';
import { PvpSeasonRewardsService } from './season-rewards/pvp-season-rewards.service.js';
import { PvpSeasonsController } from './seasons/pvp-seasons.controller.js';
import { PvpSeasonsService } from './seasons/pvp-seasons.service.js';
import { TierListController } from './tier-list/tier-list.controller.js';
import { TierListService } from './tier-list/tier-list.service.js';

/**
 * The PvP leaderboards, the seasons and title cutoffs they show, spec
 * representation, title cutoffs with who reaches them, spec tier lists, each season's
 * rewards (mounts and class sets), character pages from Blizzard, and a list
 * of favorite characters from Rankwarden.
 */
@Module({
  imports: [BlizzardModule, RankwardenModule, SeasonsModule, CharactersModule],
  controllers: [
    LeaderboardController,
    RepresentationController,
    PvpCharacterController,
    CutoffsController,
    TierListController,
    HeroTalentsController,
    PvpSeasonsController,
    PvpSeasonRewardsController,
    PvpFavoritesController,
  ],
  providers: [
    PvpSeasonsService,
    BoardEnricher,
    LeaderboardService,
    RepresentationService,
    CharacterLoader,
    PvpCharacterService,
    CutoffsService,
    TierListService,
    HeroTalentsService,
    PvpSeasonRewardsService,
    PvpFavoritesService,
  ],
  exports: [PvpSeasonsService],
})
export class PvpModule {}
