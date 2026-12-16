import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe.js';
import { BEARER_AUTH } from '../../docs/swagger.js';
import { ApiZodQuery } from '../../docs/zod-openapi.js';
import {
  mplusSeasonRewardsQuerySchema,
  type MplusSeasonRewardsQuery,
} from './dto/mplus-season-rewards-query.dto.js';
import type { MplusSeasonRewardsResponse } from './mplus-season-rewards.types.js';
import { MplusSeasonRewardsService } from './mplus-season-rewards.service.js';
import { RaidRewardsService } from './raid-rewards.service.js';

const EXAMPLE: MplusSeasonRewardsResponse = {
  season: {
    slug: 'season-mn-2',
    name: 'MN Season 2',
    label: 'Midnight Season 2',
    expansionId: 11,
    achievements: [
      {
        achievementId: 62446,
        name: 'Midnight Keystone Conqueror: Season 2',
        reward: 'Title: The Venomous',
        title: 'The Venomous',
        mount: null,
        item: null,
      },
      {
        achievementId: 62447,
        name: 'Midnight Keystone Master: Season 2',
        reward: 'Mount: Breath of Blight',
        title: null,
        mount: {
          id: 3063,
          name: 'Breath of Blight',
          creatureDisplayId: 145433,
          image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-145433.jpg',
        },
        item: { id: 262011, name: 'Breath of Blight' },
      },
      {
        achievementId: 62436,
        name: 'Venomous Hero: Midnight Season 2',
        reward: 'Title: The Venomous Hero',
        title: 'The Venomous Hero',
        mount: null,
        item: null,
      },
    ],
    pvpSeasonId: 42,
    provisional: true,
  },
  seasons: [
    { slug: 'season-mn-2', name: 'MN Season 2', label: 'Midnight Season 2', expansionId: 11 },
    { slug: 'season-mn-1', name: 'MN Season 1', label: 'Midnight Season 1', expansionId: 11 },
  ],
  raid: {
    slug: 'the-venomous-abyss',
    name: 'The Venomous Abyss',
    shortName: 'VA',
    expansionId: 11,
    icon: '8039569',
    achievements: [
      {
        achievementId: 63476,
        name: "Mythic: Ula'tek",
        reward: "Title: Venom's End",
        title: "Venom's End",
        mount: null,
        item: null,
      },
      {
        achievementId: 63609,
        name: 'No Egg Scramble',
        reward: "Companion Pet: Ula'took",
        title: null,
        mount: null,
        item: { id: 279387, name: "Ula'took" },
      },
    ],
    feats: [
      {
        achievementId: 63650,
        name: "Ahead of the Curve: Ula'tek",
        kind: 'ahead-of-the-curve',
        encounterName: "Ula'tek",
      },
      {
        achievementId: 63651,
        name: "Cutting Edge: Ula'tek",
        kind: 'cutting-edge',
        encounterName: "Ula'tek",
      },
    ],
    mounts: [
      {
        encounterId: 197170,
        encounterSlug: 'ulatek',
        encounterName: "Ula'tek",
        item: { id: 275658, name: 'Primeval Skyfriend' },
        mount: {
          id: 3030,
          name: 'Primeval Skyfriend',
          creatureDisplayId: 144856,
          image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-144856.jpg',
        },
      },
    ],
    provisional: true,
  },
  raids: [
    {
      slug: 'the-venomous-abyss',
      name: 'The Venomous Abyss',
      shortName: 'VA',
      expansionId: 11,
      icon: '8039569',
    },
    {
      slug: 'tier-mn-1',
      name: 'MN Tier 1 (VS / DR / MQD)',
      shortName: 'VS/DR/MQD',
      expansionId: 11,
      icon: 'inv_achievement_raid_darkwell',
    },
  ],
};

@ApiTags('pve')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('pve')
export class MplusSeasonRewardsController {
  constructor(
    private readonly rewards: MplusSeasonRewardsService,
    private readonly raidRewards: RaidRewardsService,
  ) {}

  /** `GET /pve/season-rewards?season=season-mn-2&includeSeasons=true&raid=current&includeRaids=true` */
  @Get('season-rewards')
  @ApiOperation({
    summary: 'What a Mythic+ season and a raid award: titles, mounts, feats',
    description:
      'One Mythic+ season’s achievements that award something — the Keystone tiers’ titles ' +
      'and mounts and the top 0.1% title — as Blizzard describes them, the same in every ' +
      'region. Seasons Blizzard serves nothing for (Legion, Battle for Azeroth Season 1) are ' +
      'not listed. Without `season`, the newest season. `includeSeasons=true` adds every ' +
      'season with rewards, newest first, for a season picker. `provisional` is true until ' +
      'the season is over and Rankwarden has read it a last time. With `raid` (a slug or ' +
      '`current`), also what that raid awards: its achievements that award something (the ' +
      'end boss’s Mythic title, pets, toys…), its Ahead of the Curve and Cutting Edge, and ' +
      'the mounts its bosses drop, each with the boss’s id and slug as `GET /pve/raids` has ' +
      'them and the item for a Wowhead link. A re-release (Fated, Awakened) awards what its ' +
      'original did. `includeRaids=true` adds every raid with rewards, newest first, for a ' +
      'raid picker. Cached for an hour.',
  })
  @ApiZodQuery(mplusSeasonRewardsQuerySchema)
  @ApiOkResponse({ description: 'The season’s and raid’s rewards.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({ description: 'An invalid parameter; every one is listed.' })
  @ApiNotFoundResponse({ description: 'No rewards for that season or raid.' })
  seasonRewards(
    @Query(new ZodValidationPipe(mplusSeasonRewardsQuerySchema, 'Mythic+ season rewards query'))
    query: MplusSeasonRewardsQuery,
  ): Promise<MplusSeasonRewardsResponse> {
    return this.answer(query);
  }

  private async answer(query: MplusSeasonRewardsQuery): Promise<MplusSeasonRewardsResponse> {
    const [season, raid, raids] = await Promise.all([
      this.rewards.rewards(query),
      query.raid === undefined ? null : this.raidRewards.rewards(query.raid),
      query.includeRaids ? this.raidRewards.raids() : null,
    ]);

    return { ...season, raid, raids };
  }
}
