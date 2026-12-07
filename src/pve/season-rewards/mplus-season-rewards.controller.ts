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

const EXAMPLE: MplusSeasonRewardsResponse = {
  season: {
    slug: 'season-mn-2',
    name: 'MN Season 2',
    label: 'Midnight Season 2',
    expansion: 'Midnight',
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
    { slug: 'season-mn-2', name: 'MN Season 2', label: 'Midnight Season 2', expansion: 'Midnight' },
    { slug: 'season-mn-1', name: 'MN Season 1', label: 'Midnight Season 1', expansion: 'Midnight' },
  ],
};

@ApiTags('pve')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('pve')
export class MplusSeasonRewardsController {
  constructor(private readonly rewards: MplusSeasonRewardsService) {}

  /** `GET /pve/season-rewards?season=season-mn-2&includeSeasons=true` */
  @Get('season-rewards')
  @ApiOperation({
    summary: 'What a Mythic+ season’s achievements awarded: titles and mounts',
    description:
      'One Mythic+ season’s achievements that award something — the Keystone tiers’ titles ' +
      'and mounts and the top 0.1% title — as Blizzard describes them, the same in every ' +
      'region. Seasons Blizzard serves nothing for (Legion, Battle for Azeroth Season 1) are ' +
      'not listed. Without `season`, the newest season. `includeSeasons=true` adds every ' +
      'season with rewards, newest first, for a season picker. `provisional` is true until ' +
      'the season is over and Rankwarden has read it a last time. Cached for an hour.',
  })
  @ApiZodQuery(mplusSeasonRewardsQuerySchema)
  @ApiOkResponse({ description: 'The season’s rewards.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({ description: 'An invalid parameter; every one is listed.' })
  @ApiNotFoundResponse({ description: 'No rewards for that season.' })
  seasonRewards(
    @Query(new ZodValidationPipe(mplusSeasonRewardsQuerySchema, 'Mythic+ season rewards query'))
    query: MplusSeasonRewardsQuery,
  ): Promise<MplusSeasonRewardsResponse> {
    return this.rewards.rewards(query);
  }
}
