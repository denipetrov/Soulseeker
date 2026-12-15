import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe.js';
import { MAX_FAVORITES } from '../../characters/dto/favorite-keys.js';
import { BEARER_AUTH } from '../../docs/swagger.js';
import { ApiZodBody } from '../../docs/zod-openapi.js';
import { pveFavoritesBodySchema, type PveFavoritesBody } from './dto/pve-favorites-body.dto.js';
import { PveFavoritesService } from './pve-favorites.service.js';
import type { PveFavoritesResponse } from './pve-favorites.types.js';

const EXAMPLE: PveFavoritesResponse = {
  raid: {
    slug: 'manaforge-omega',
    name: 'Manaforge Omega',
    icon: 'inv_112_raidtrinkets_manaforgetanktrinket',
    encounters: [
      {
        id: 3129,
        slug: 'plexus-sentinel',
        name: 'Plexus Sentinel',
        iconUrl: 'https://render.worldofwarcraft.com/us/icons/56/7137507.jpg',
      },
      { id: 3131, slug: 'loomithar', name: "Loom'ithar", iconUrl: null },
    ],
  },
  characters: [
    {
      key: 'us/area-52/skollcat',
      region: 'us',
      characterName: 'Skollcat',
      realmSlug: 'area-52',
      realmName: 'Area 52',
      faction: 'horde',
      season: 'season-mn-2',
      mythicScore: 3712.4,
      previousMythicScore: 3690.1,
      dungeonsCovered: 8,
      isFullyCovered: true,
      profile: {
        classId: 7,
        className: 'Shaman',
        specId: 262,
        specName: 'Elemental',
        raceId: 2,
        raceName: 'Orc',
        level: 90,
        role: 'dps',
      },
      dungeonRuns: [
        {
          dungeon: {
            id: 12660,
            name: 'Ara-Kara, City of Echoes',
            slug: 'arakara-city-of-echoes',
            shortName: 'ARAK',
          },
          keystoneRunId: 9031244,
          mythicLevel: 18,
          score: 476.2,
          clearTimeMs: 1658000,
          timeRemainingMs: 142000,
          numChests: 1,
          completedAt: '2026-12-12T20:41:09.000Z',
          specId: 262,
          role: 'dps',
        },
      ],
      accountId: null,
      rioCharacterId: 184512177,
      updatedAt: '2026-12-14T22:10:00.000Z',
    },
  ],
  guilds: [
    {
      id: 1047044,
      name: 'Echo',
      region: 'eu',
      realmSlug: 'tarren-mill',
      realmName: 'Tarren Mill',
      faction: 'horde',
      logo: null,
      progress: [
        {
          difficulty: 'mythic',
          bossesDefeated: 1,
          worldRank: 2,
          regionRank: 1,
          encountersPulled: [
            {
              encounterId: 3129,
              slug: 'plexus-sentinel',
              numPulls: 41,
              pullStartedAt: '2026-08-13T18:00:00.000Z',
              bestPercent: 0,
              isDefeated: true,
            },
          ],
          encountersDefeated: [
            {
              encounterId: 3129,
              slug: 'plexus-sentinel',
              firstDefeated: '2026-08-14T21:12:00.000Z',
              lastDefeated: '2026-08-14T21:12:00.000Z',
            },
          ],
        },
      ],
    },
  ],
  notFound: { characters: ['eu/kazzak/lesauceboss'], guilds: [316123] },
};

@ApiTags('pve')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('pve')
export class PveFavoritesController {
  constructor(private readonly favoritesService: PveFavoritesService) {}

  /** `POST /pve/favorites` `{ characters: [{ region, realmSlug, characterName }], guilds: [id] }` */
  @Post('favorites')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Favorite characters and guilds, with their Mythic+ and raid standing',
    description:
      `A JSON body of up to ${MAX_FAVORITES} characters, each by region, realm slug and name as ` +
      `on \`POST /pvp/favorites\`, and up to ${MAX_FAVORITES} guilds by Raider.io id, answered ` +
      'from Rankwarden. A character on its region’s current Mythic+ board: score (and ' +
      'before the latest write), coverage, profile, best run per dungeon, account link. A ' +
      'guild: name, realm, faction and logo, and its standing on the current raid (`raid`) ' +
      'per difficulty, hardest first: world and region rank, bosses killed, pulls and kills ' +
      'per boss — only where it is in the top hundred of a board. In the order asked, ' +
      'characters with their `key` (`region/realmSlug/name`, lowercased); ' +
      '`notFound` lists the rest, hidden players and guilds included. Read on every call.',
  })
  @ApiZodBody(pveFavoritesBodySchema)
  @ApiOkResponse({ description: 'The characters and guilds found.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({
    description: `A malformed character or guild id, or more than ${MAX_FAVORITES} of either.`,
  })
  favorites(
    @Body(new ZodValidationPipe(pveFavoritesBodySchema, 'PvE favorites request'))
    body: PveFavoritesBody,
  ): Promise<PveFavoritesResponse> {
    return this.favoritesService.favorites(body);
  }
}
