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
  pvpSeasonRewardsQuerySchema,
  type PvpSeasonRewardsQuery,
} from './dto/pvp-season-rewards-query.dto.js';
import type { PvpSeasonRewardsResponse } from './pvp-season-rewards.types.js';
import { PvpSeasonRewardsService } from './pvp-season-rewards.service.js';

const EXAMPLE: PvpSeasonRewardsResponse = {
  season: {
    seasonId: 42,
    label: 'Midnight Season 2',
    expansion: 'Midnight',
    achievements: [
      {
        achievementId: 62922,
        name: 'Venomous Gladiator: Midnight Season 2',
        reward: 'Character Title: Venomous Gladiator',
        title: 'Venomous Gladiator',
        mount: null,
        item: null,
      },
      {
        achievementId: 62930,
        name: 'Gladiator: Midnight Season 2',
        reward: 'Seasonal Character Title: Gladiator',
        title: 'Gladiator',
        mount: {
          id: 2821,
          name: 'Venomous Gladiator’s Goredrake',
          creatureDisplayId: 139090,
          image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-139090.jpg',
        },
        item: { id: 275302, name: 'Venomous Gladiator’s Goredrake' },
      },
      {
        achievementId: 62911,
        name: 'Rival II: Midnight Season 2',
        reward: 'Weapon Illusion: Venomous',
        title: null,
        mount: null,
        item: { id: 275062, name: 'Illusion: Venomcoil' },
      },
    ],
    provisional: true,
  },
  seasons: [
    { seasonId: 42, label: 'Midnight Season 2', expansion: 'Midnight' },
    { seasonId: 41, label: 'Midnight Season 1', expansion: 'Midnight' },
    { seasonId: 1, label: null, expansion: null },
  ],
};

@ApiTags('pvp')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('pvp')
export class PvpSeasonRewardsController {
  constructor(private readonly rewards: PvpSeasonRewardsService) {}

  /** `GET /pvp/season-rewards?season=42&includeSeasons=true` */
  @Get('season-rewards')
  @ApiOperation({
    summary: 'What a PvP season awarded: its titles and mounts, by achievement',
    description:
      'One season’s achievements that award something — a title, a mount (with its model id ' +
      'and render), or another item — as Blizzard describes them, the same in every region, ' +
      'from The Burning Crusade Season 1 on (seasons before 27 from Rankwarden’s own data, ' +
      'with no label yet). The rating each title took is on `GET /pvp/seasons`. Without ' +
      '`season`, the newest season. `includeSeasons=true` adds every season with rewards, ' +
      'newest first, for a season picker: request it once, then ask for a season at a time. ' +
      '`provisional` is true for the running season, which Rankwarden re-reads until it ' +
      'ends. Cached for an hour.',
  })
  @ApiZodQuery(pvpSeasonRewardsQuerySchema)
  @ApiOkResponse({ description: 'The season’s rewards.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({ description: 'An invalid parameter; every one is listed.' })
  @ApiNotFoundResponse({ description: 'No rewards for that season.' })
  seasonRewards(
    @Query(new ZodValidationPipe(pvpSeasonRewardsQuerySchema, 'PvP season rewards query'))
    query: PvpSeasonRewardsQuery,
  ): Promise<PvpSeasonRewardsResponse> {
    return this.rewards.rewards(query);
  }
}
