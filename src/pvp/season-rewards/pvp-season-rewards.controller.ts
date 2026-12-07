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

const render = (id: number) =>
  `https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-${id}.jpg`;

const EXAMPLE: PvpSeasonRewardsResponse = {
  season: {
    seasonId: 40,
    name: 'The War Within Season 3',
    expansion: 'The War Within',
    expansionSeason: 3,
    prefix: 'Astral',
    gladiatorMount: {
      mountId: 2326,
      name: 'Astral Gladiator’s Fel Bat',
      spellId: 472157,
      faction: null,
      achievementId: 41049,
      achievementName: 'Gladiator: The War Within Season 3',
      creatureDisplayId: 136759,
      image: render(136759),
    },
    viciousMounts: [
      {
        mountId: 2570,
        name: 'Vicious Void Creeper',
        spellId: 1234820,
        faction: 'ALLIANCE',
        achievementId: null,
        achievementName: null,
        creatureDisplayId: 129220,
        image: render(129220),
      },
      {
        mountId: 2571,
        name: 'Vicious Void Creeper',
        spellId: 1234821,
        faction: 'HORDE',
        achievementId: null,
        achievementName: null,
        creatureDisplayId: 129221,
        image: render(129221),
      },
    ],
    sets: [
      {
        transmogSetId: 4124,
        name: 'Astral Gladiator’s Plate Armor',
        elite: true,
        classes: [{ id: 1, name: 'Warrior' }],
        pieces: [
          {
            slot: 'HEAD',
            appearanceId: 112345,
            displayId: 681234,
            icon: 'https://render.worldofwarcraft.com/us/icons/56/6987654.jpg',
            itemIds: [230613, 230632],
          },
          {
            slot: 'SHOULDER',
            appearanceId: 112346,
            displayId: 681235,
            icon: 'https://render.worldofwarcraft.com/us/icons/56/6987655.jpg',
            itemIds: [230614],
          },
        ],
      },
    ],
    provisional: false,
  },
  seasons: [
    {
      seasonId: 42,
      name: 'Midnight Season 2',
      expansion: 'Midnight',
      expansionSeason: 2,
      prefix: 'Venomous',
    },
    {
      seasonId: 40,
      name: 'The War Within Season 3',
      expansion: 'The War Within',
      expansionSeason: 3,
      prefix: 'Astral',
    },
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
    summary: 'What a PvP season awarded: the Gladiator and Vicious mounts and the class sets',
    description:
      'One season’s rewards beyond its titles and cutoffs (those are on `GET /pvp/seasons`), ' +
      'the same in every region, from The Burning Crusade Season 1 on. Without `season`, ' +
      'the newest season. `includeSeasons=true` adds every season with rewards, newest ' +
      'first, for a season picker: request it once, then ask for a season at a time. ' +
      'Each set lists its `pieces` in paper-doll order: the slot, an icon, and the `displayId` a ' +
      '3D model viewer takes for that slot. `provisional` is true while the running season’s rewards may still change. ' +
      'Cached for an hour.',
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
