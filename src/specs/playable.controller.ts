import { Controller, Get, Query, ServiceUnavailableException } from '@nestjs/common';
import { SpecRole, SpecSubRole } from '@denipetrov/spirit-link/constants';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { BEARER_AUTH } from '../docs/swagger.js';
import { ApiZodQuery } from '../docs/zod-openapi.js';
import { playableQuerySchema, type PlayableQuery } from './dto/locale-query.dto.js';
import {
  classesAndSpecs,
  expansions,
  pvpTiers,
  races,
  type ClassesAndSpecsResponse,
  type ExpansionsResponse,
  type PvpTiersResponse,
  type RacesResponse,
} from './playable-data.js';

const CLASSES_EXAMPLE: ClassesAndSpecsResponse = {
  locale: 'en_US',
  builtAt: '2026-12-16T10:00:00.000Z',
  classes: [
    {
      id: 3,
      slug: 'hunter',
      name: 'Hunter',
      color: '#AAD372',
      iconUrl: 'https://render.worldofwarcraft.com/us/icons/56/classicon_hunter.jpg',
      specs: [
        {
          id: 253,
          slug: 'beastmastery',
          name: 'Beast Mastery',
          role: SpecRole.Dps,
          subRole: SpecSubRole.Ranged,
          iconUrl:
            'https://render.worldofwarcraft.com/us/icons/56/ability_hunter_bestialdiscipline.jpg',
          heroTalents: [
            { id: 43, name: 'Pack Leader' },
            { id: 44, name: 'Dark Ranger' },
          ],
        },
      ],
    },
  ],
};

const RACES_EXAMPLE: RacesResponse = {
  locale: 'en_US',
  builtAt: '2026-12-16T10:00:00.000Z',
  races: [
    {
      id: 1,
      name: 'Human',
      faction: 'alliance',
      isAlliedRace: false,
      classIds: [1, 2, 3, 4, 5, 6, 8, 9, 10, 13],
    },
    {
      id: 52,
      name: 'Dracthyr',
      faction: 'alliance',
      isAlliedRace: false,
      classIds: [1, 3, 4, 5, 8, 9, 13],
    },
  ],
};

const EXPANSIONS_EXAMPLE: ExpansionsResponse = {
  locale: 'ko_KR',
  builtAt: '2026-12-16T10:00:00.000Z',
  expansions: [
    { id: 11, journalId: 516, name: '한밤' },
    { id: 10, journalId: 514, name: '내부 전쟁' },
  ],
};

const tierExample = (id: number, name: string, minRating: number, maxRating: number | null) => ({
  id,
  name,
  minRating,
  maxRating,
});

const PVP_TIERS_EXAMPLE: PvpTiersResponse = {
  locale: 'en_US',
  builtAt: '2026-12-16T10:00:00.000Z',
  brackets: {
    '2v2': [],
    '3v3': [
      tierExample(10, 'Unranked', 0, 1000),
      tierExample(11, 'Combatant I', 975, 1200),
      tierExample(18, 'Elite', 2275, null),
    ],
    rbg: [],
    shuffle: [],
    blitz: [],
  },
};

const NOT_READ =
  'Not read from Blizzard yet (the first daily pass is still running); retry shortly.';

/**
 * The game's lists, live from Blizzard (`SpecsJob`): classes with their specs
 * and hero talent trees, races, expansions and rated PvP tiers. Served from memory.
 */
@ApiTags('game')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@ApiBadRequestResponse({ description: 'An unknown locale.' })
@Controller()
export class PlayableController {
  /** `GET /classes-and-specs?locale=de_DE` */
  @Get('classes-and-specs')
  @ApiOperation({
    summary: 'Every class, its playable specs and each spec’s hero talent trees',
    description:
      'Exactly the classes and specs the filters accept (`class`, `spec`, `role`), from ' +
      "Blizzard's lists, read daily. Each class has its colour (`#C41E3A`, as the game " +
      'draws class names; null for a class added since) and icon; each spec its role, its ' +
      'sub-role (melee or ranged for damage specs spirit-link lists, else null), icon and ' +
      'hero talent trees: the two a player can take, by id, as characters carry them. ' +
      'Classes and specs are by slug. `builtAt` is null, every `iconUrl` null and every ' +
      '`heroTalents` empty before the first read from Blizzard: the names are then English.',
  })
  @ApiZodQuery(playableQuerySchema)
  @ApiOkResponse({ description: 'The classes.', schema: { example: CLASSES_EXAMPLE } })
  classesAndSpecs(
    @Query(new ZodValidationPipe(playableQuerySchema, 'classes and specs query'))
    query: PlayableQuery,
  ): ClassesAndSpecsResponse {
    return classesAndSpecs(query.locale);
  }

  /** `GET /races?locale=de_DE` */
  @Get('races')
  @ApiOperation({
    summary: 'Every playable race',
    description:
      "Blizzard's races by id, as `raceId` everywhere else: a race with a side per faction " +
      '(Pandaren, Dracthyr, Earthen, Haranir) has one id per faction, and Pandaren a ' +
      'neutral one besides. Each with its faction, whether it is an allied race, and the ' +
      'classes it can play (released classes only).',
  })
  @ApiZodQuery(playableQuerySchema)
  @ApiOkResponse({ description: 'The races.', schema: { example: RACES_EXAMPLE } })
  @ApiServiceUnavailableResponse({ description: NOT_READ })
  races(
    @Query(new ZodValidationPipe(playableQuerySchema, 'races query')) query: PlayableQuery,
  ): RacesResponse {
    const answer = races(query.locale);
    if (!answer) throw new ServiceUnavailableException(NOT_READ);
    return answer;
  }

  /** `GET /expansions?locale=de_DE` */
  @Get('expansions')
  @ApiOperation({
    summary: 'Every expansion, newest first, named in the language asked',
    description:
      '`id` is Blizzard’s expansion number, as `expansionId` on raids, Mythic+ seasons and ' +
      'season rewards: 0 Classic … 11 Midnight. `journalId` is the encounter journal’s id ' +
      'for it. Names are Blizzard’s own: European languages, Russian included, keep the ' +
      'English titles, as the game does.',
  })
  @ApiZodQuery(playableQuerySchema)
  @ApiOkResponse({ description: 'The expansions.', schema: { example: EXPANSIONS_EXAMPLE } })
  @ApiServiceUnavailableResponse({ description: NOT_READ })
  expansions(
    @Query(new ZodValidationPipe(playableQuerySchema, 'expansions query')) query: PlayableQuery,
  ): ExpansionsResponse {
    const answer = expansions(query.locale);
    if (!answer) throw new ServiceUnavailableException(NOT_READ);
    return answer;
  }

  /** `GET /pvp/tiers?locale=de_DE` */
  @Get('pvp/tiers')
  @ApiOperation({
    summary: 'The rated PvP tiers of each ladder family, with their rating bands',
    description:
      'Unranked, Combatant I … Elite, per family (`2v2`, `3v3`, `rbg`, `shuffle`, `blitz`), ' +
      'lowest first. Neighbouring bands overlap by 25, as Blizzard lists them. `maxRating` ' +
      'is null for the top tier.',
  })
  @ApiZodQuery(playableQuerySchema)
  @ApiOkResponse({ description: 'The tiers.', schema: { example: PVP_TIERS_EXAMPLE } })
  @ApiServiceUnavailableResponse({ description: NOT_READ })
  pvpTiers(
    @Query(new ZodValidationPipe(playableQuerySchema, 'PvP tiers query')) query: PlayableQuery,
  ): PvpTiersResponse {
    const answer = pvpTiers(query.locale);
    if (!answer) throw new ServiceUnavailableException(NOT_READ);
    return answer;
  }
}
