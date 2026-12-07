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

const SEASON = 'Midnight Keystone';

const EXAMPLE: MplusSeasonRewardsResponse = {
  season: {
    slug: 'season-mn-2',
    name: 'Midnight Season 2',
    expansion: 'Midnight',
    expansionSeason: 2,
    rewards: [
      {
        achievementId: 62446,
        achievementName: `${SEASON} Conqueror: Season 2`,
        tier: 'conqueror',
        description: 'Title: The Venomous',
        title: 'The Venomous',
        mount: null,
        item: null,
      },
      {
        achievementId: 62447,
        achievementName: `${SEASON} Master: Season 2`,
        tier: 'master',
        description: 'Mount: Breath of Blight',
        title: null,
        mount: {
          mountId: 3063,
          name: 'Breath of Blight',
          spellId: 1301070,
          faction: null,
          achievementId: 62447,
          achievementName: `${SEASON} Master: Season 2`,
          creatureDisplayId: 145433,
          image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-145433.jpg',
        },
        item: null,
      },
      {
        achievementId: 62436,
        achievementName: 'Venomous Hero: Midnight Season 2',
        tier: 'title',
        description: 'Title: The Venomous Hero',
        title: 'The Venomous Hero',
        mount: null,
        item: null,
      },
    ],
    provisional: false,
  },
  seasons: [
    { slug: 'season-mn-2', name: 'Midnight Season 2', expansion: 'Midnight', expansionSeason: 2 },
    { slug: 'season-mn-1', name: 'Midnight Season 1', expansion: 'Midnight', expansionSeason: 1 },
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
      'One Mythic+ season’s rewards, by achievement, in tier order (explorer, conqueror, ' +
      'master, hero, legend, myth, then the top 0.1% `title` and the `champion` mount), the ' +
      'same in every region, from Battle for Azeroth Season 4 on. Without `season`, the ' +
      'newest season. `includeSeasons=true` adds every season with rewards, newest first, ' +
      'for a season picker. `provisional` is true while the running season’s rewards may ' +
      'still change. Cached for an hour.',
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
