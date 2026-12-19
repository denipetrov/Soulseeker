import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe.js';
import { BEARER_AUTH } from '../../docs/swagger.js';
import { ApiZodQuery } from '../../docs/zod-openapi.js';
import {
  mplusSeasonSlugSchema,
  mplusSeasonsQuerySchema,
  type MplusSeasonsQuery,
} from './dto/mplus-seasons-query.dto.js';
import { MplusSeasonsService } from './mplus-seasons.service.js';
import type {
  MplusSeason,
  MplusSeasonsResponse,
  MplusSeasonSummariesResponse,
} from './mplus-seasons.types.js';

const band = (minScore: number, populationCount: number) => ({
  quantile: null,
  minScore,
  populationCount,
  populationFraction: null,
  totalPopulation: 722549,
});

const EXAMPLE: MplusSeasonsResponse = {
  seasons: [
    {
      slug: 'season-mn-2',
      name: 'MN Season 2',
      shortName: 'MN2',
      expansionId: 11,
      blizzardSeasonId: 18,
      starts: { us: '2026-08-18T15:00:00.000Z', eu: '2026-08-19T04:00:00.000Z' },
      ends: { us: null, eu: null },
      dungeons: [
        {
          id: 7805,
          slug: 'black-rook-hold',
          name: 'Black Rook Hold',
          shortName: 'BRH',
          challengeModeId: 199,
          keystoneTimerSeconds: 2160,
          iconUrl:
            'https://cdn.raiderio.net/images/wow/icons/large/achievement_dungeon_blackrookhold.jpg',
          backgroundImageUrl:
            'https://cdn.raiderio.net/images/dungeons/expansion6/base/black-rook-hold.jpg',
          expansionIds: [6, 9],
        },
      ],
      cutoffs: {
        us: {
          status: 'ok',
          updatedAt: '2026-11-05T10:00:47.000Z',
          keystones: {
            keystoneMaster: {
              score: 2000,
              alliance: null,
              horde: null,
              all: band(1999.84, 419801),
            },
          },
          quantiles: {
            p999: { score: null, alliance: null, horde: null, all: band(4044.34, 723) },
          },
        },
      },
      hasArchivedData: false,
      scoreColors: [
        { score: 4375, color: '#ff8000' },
        { score: 4310, color: '#fe7f0b' },
        { score: 200, color: '#ffffff' },
      ],
    },
  ],
  affixes: [
    {
      id: 10,
      name: 'Fortified',
      slug: 'fortified',
      description: 'Non-boss enemies have 20% more health and inflict up to 20% increased damage.',
      icon: 'ability_toughness',
    },
  ],
};

@ApiTags('pve')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('pve')
export class MplusSeasonsController {
  constructor(private readonly mplusSeasons: MplusSeasonsService) {}

  /** `GET /pve/mplus-seasons?details=none` */
  @Get('mplus-seasons')
  @ApiOperation({
    summary: 'Every Mythic+ season, with its dungeons and cutoffs, and every affix',
    description:
      'Seasons newest first, each with its regional dates (`ends` null while it runs), its ' +
      'dungeons in full (name, timer, icon and background art) and its title and top-percent ' +
      'cutoffs per region, empty before The War Within season 3. `hasArchivedData` says whether ' +
      'the archive holds the season’s characters or runs, false for the live season. `affixes` ' +
      'is every affix, by id; affixes are not tied to a season. `scoreColors` are the colours ' +
      'Raider.io paints the season’s scores in, highest first: a score takes the colour of the ' +
      'first step at or below it; null where Raider.io has none or could not be read. ' +
      'Cached for an hour; the colours for a day (30 days once a season ends). ' +
      '`details=none` leaves `cutoffs` and `scoreColors` out, most of the answer: read them for ' +
      'one season from `GET /pve/mplus-seasons/{season}`.',
  })
  @ApiOkResponse({ description: 'The seasons and affixes.', schema: { example: EXAMPLE } })
  @ApiZodQuery(mplusSeasonsQuerySchema)
  @ApiBadRequestResponse({ description: 'An unknown `details`.' })
  seasons(
    @Query(new ZodValidationPipe(mplusSeasonsQuerySchema, 'Mythic+ seasons query'))
    query: MplusSeasonsQuery,
  ): Promise<MplusSeasonsResponse | MplusSeasonSummariesResponse> {
    return query.details === 'none' ? this.mplusSeasons.summaries() : this.mplusSeasons.list();
  }

  /** `GET /pve/mplus-seasons/season-mn-2` */
  @Get('mplus-seasons/:season')
  @ApiOperation({
    summary: 'One Mythic+ season in full',
    description:
      'The season as `GET /pve/mplus-seasons` lists it, with its `cutoffs` and `scoreColors`: ' +
      'what `details=none` leaves out of the list.',
  })
  @ApiParam({ name: 'season', example: 'season-mn-2', description: 'The season’s slug.' })
  @ApiOkResponse({ description: 'The season.', schema: { example: EXAMPLE.seasons[0] } })
  @ApiBadRequestResponse({ description: 'Not a slug.' })
  @ApiNotFoundResponse({ description: 'No such season.' })
  season(
    @Param('season', new ZodValidationPipe(mplusSeasonSlugSchema, 'Mythic+ season'))
    season: string,
  ): Promise<MplusSeason> {
    return this.mplusSeasons.one(season);
  }
}
