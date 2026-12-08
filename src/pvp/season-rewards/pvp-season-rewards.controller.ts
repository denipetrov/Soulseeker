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
    viciousMounts: [
      {
        id: 3002,
        name: 'Vicious Lightbloom Boar',
        faction: 'ALLIANCE',
        creatureDisplayId: 144739,
        image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-144739.jpg',
      },
      {
        id: 3003,
        name: 'Vicious Lightbloom Boar',
        faction: 'HORDE',
        creatureDisplayId: 144740,
        image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-144740.jpg',
      },
    ],
    gear: {
      gladiatorSets: [
        {
          itemId: 278639,
          name: 'Ensemble: Venomous Gladiator’s Warrior Armor',
          classes: [{ id: 1, name: 'Warrior' }],
          seasonIds: [42],
          description: 'Midnight Season 2',
          useText: 'Use: Collect the appearances of the Venomous Gladiator’s Warrior armor set.',
        },
      ],
      eliteSets: [
        {
          itemId: 278641,
          name: 'Ensemble: Elite Venomous Gladiator’s Death Knight Armor',
          classes: [{ id: 6, name: 'Death Knight' }],
          seasonIds: [42],
          description: 'Midnight Season 2',
          useText:
            'Use: Collect the appearances of the Elite Venomous Gladiator’s Death Knight armor set.',
        },
      ],
      gladiatorWeapons: [
        {
          itemId: 278640,
          name: 'Arsenal: Venomous Gladiator’s Weapons',
          classes: [],
          seasonIds: [42],
          description: 'Midnight Season 2',
          useText: 'Use: Collect the appearances of the Venomous Gladiator’s weapon set.',
        },
      ],
      eliteWeapons: [
        {
          itemId: 278654,
          name: 'Arsenal: Elite Venomous Gladiator’s Weapons',
          classes: [],
          seasonIds: [42],
          description: 'Midnight Season 2',
          useText: 'Use: Collect the appearances of the Elite Venomous Gladiator’s weapon set.',
        },
      ],
    },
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
    summary:
      'What a PvP season awarded: titles and mounts, Vicious mounts, Gladiator and Elite gear',
    description:
      'One season’s achievements that award something — a title, a mount (with its model id ' +
      'and render), or another item — as Blizzard describes them, the same in every region, ' +
      'from The Burning Crusade Season 1 on (seasons before 27 from Rankwarden’s own data, ' +
      'with no label yet); its Vicious mounts (an Alliance and a Horde one, from Battle for ' +
      'Azeroth Season 1 on); and its gear: the Gladiator and Elite armour sets and weapon ' +
      'arsenals, each by Blizzard item id, with the classes that can use it. A set can span ' +
      'two seasons (`seasonIds`). The rating each title took is on `GET /pvp/seasons`. Without ' +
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
