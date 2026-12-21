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
    label: 'Venomous',
    expansionId: 11,
    achievements: [
      {
        achievementId: 62922,
        name: 'Venomous Gladiator: Midnight Season 2',
        rank: { key: 'rank-one-arena', division: null },
        reward: 'Character Title: Venomous Gladiator',
        title: 'Venomous Gladiator',
        mount: null,
        item: null,
      },
      {
        achievementId: 62930,
        name: 'Gladiator: Midnight Season 2',
        rank: { key: 'gladiator', division: null },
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
        rank: { key: 'rival', division: 2 },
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
        // Blizzard cannot tell this pair's items apart: one of the two is Alliance's.
        itemId: null,
        itemCandidateIds: [275432, 275433],
        creatureDisplayId: 144739,
        image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-144739.jpg',
      },
      {
        id: 3003,
        name: 'Vicious Lightbloom Boar',
        faction: 'HORDE',
        itemId: null,
        itemCandidateIds: [275432, 275433],
        creatureDisplayId: 144740,
        image: 'https://render.worldofwarcraft.com/us/npcs/zoom/creature-display-144740.jpg',
      },
    ],
    gear: {
      // Every class has an Elite set and there is an Elite arsenal, so no Gladiator ones.
      gladiatorSets: [],
      eliteSets: [
        {
          itemId: 278641,
          name: 'Ensemble: Elite Venomous Gladiator’s Death Knight Armor',
          classes: [{ id: 6, name: 'Death Knight' }],
          seasonIds: [42],
          description: 'Midnight Season 2',
          useText:
            'Use: Collect the appearances of the Elite Venomous Gladiator’s Death Knight armor set.',
          faction: null,
        },
      ],
      gladiatorWeapons: [],
      eliteWeapons: [
        {
          itemId: 278654,
          name: 'Arsenal: Elite Venomous Gladiator’s Weapons',
          classes: [],
          seasonIds: [42],
          description: 'Midnight Season 2',
          useText: 'Use: Collect the appearances of the Elite Venomous Gladiator’s weapon set.',
          faction: null,
        },
      ],
      gladiatorTabards: [
        {
          itemId: 272005,
          name: 'Venomous Gladiator’s Tabard',
          classes: [],
          seasonIds: [42],
          description: 'Midnight Season 2',
          useText: null,
          faction: 'ALLIANCE',
        },
        {
          itemId: 272006,
          name: 'Venomous Gladiator’s Tabard',
          classes: [],
          seasonIds: [42],
          description: 'Midnight Season 2',
          useText: null,
          faction: 'HORDE',
        },
      ],
    },
    provisional: true,
  },
  seasons: [
    { seasonId: 42, label: 'Venomous', expansionId: 11 },
    { seasonId: 41, label: 'Galactic', expansionId: 11 },
    { seasonId: 8, label: 'Wrathful', expansionId: 2 },
    { seasonId: 1, label: null, expansionId: 1 },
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
      'arsenals and the Gladiator tabard, each by Blizzard item id, with the classes (and, for ' +
      'some tabards, the faction) that can use it. One look per class: where the season has an ' +
      'Elite set for a class, its Gladiator set is left out, and an Elite arsenal replaces the ' +
      'Gladiator one. `label` is the season’s word on its gear ' +
      'and titles ("Wrathful"); `expansionId` is Blizzard’s expansion number. A set can span ' +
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
