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
import { pvpFavoritesBodySchema, type PvpFavoritesBody } from './dto/pvp-favorites-body.dto.js';
import { PvpFavoritesService } from './pvp-favorites.service.js';
import type { PvpFavoritesResponse } from './pvp-favorites.types.js';

const EXAMPLE: PvpFavoritesResponse = {
  characters: [
    {
      key: 'eu/kazzak/lesauceboss',
      seasonId: 42,
      region: 'eu',
      characterId: 251718823,
      characterName: 'Lesauceboss',
      realmSlug: 'kazzak',
      realmName: 'Kazzak',
      faction: 'horde',
      level: 90,
      gender: 'male',
      class: 'monk',
      classId: 10,
      spec: 'windwalker',
      specId: 269,
      heroTalents: 'Shado-Pan',
      heroTalentId: 66,
      race: 'Orc',
      raceId: 2,
      lastLoginAt: '2026-12-08T12:18:07.000Z',
      profileStatus: 'ok',
      brackets: [
        {
          bracket: '2v2',
          family: '2v2',
          class: null,
          spec: null,
          specId: null,
          rating: 2200,
          previousRating: 2184,
          rank: 1532,
          played: 106,
          won: 61,
          lost: 45,
          fetchedAt: '2026-12-14T21:03:11.000Z',
        },
        {
          bracket: 'shuffle-monk-windwalker',
          family: 'shuffle',
          class: 'monk',
          spec: 'windwalker',
          specId: 269,
          rating: 2240,
          previousRating: 2240,
          rank: 3120,
          played: 90,
          won: 51,
          lost: 39,
          fetchedAt: '2026-12-14T21:05:40.000Z',
        },
      ],
      accountId: 'eVhNLWArAvfVdUrjitUSXJ',
      guild: { id: 91360489, name: 'veow' },
      title: 'Duelist',
      averageItemLevel: 289,
      equippedItemLevel: 288,
      updatedAt: '2026-12-14T21:05:40.000Z',
    },
  ],
  notFound: ['us/area-52/skollcat'],
};

@ApiTags('pvp')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('pvp')
export class PvpFavoritesController {
  constructor(private readonly favoritesService: PvpFavoritesService) {}

  /** `POST /pvp/favorites` `{ characters: [{ region, realmSlug, characterName }] }` */
  @Post('favorites')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Favorite characters, with their profiles and every ladder they stand on',
    description:
      `A JSON body of up to ${MAX_FAVORITES} characters, each by region, realm slug and name as ` +
      'on `POST /pve/favorites` (a body: 50 characters do not fit a URL safely), answered from Rankwarden: each character of its region’s ' +
      'current season with its profile (class, spec, hero talents, race, guild, title, item ' +
      'level, last login), its account link and every ladder it is on — rating, the rating ' +
      'before the latest write, rank and games (rounds on Solo Shuffle and Blitz). In the ' +
      'order asked, each with its `key` (`region/realmSlug/name`, lowercased); `notFound` lists ' +
      'the keys on no current ladder, and hidden players. ' +
      'Read on every call.',
  })
  @ApiZodBody(pvpFavoritesBodySchema)
  @ApiOkResponse({ description: 'The characters found.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({
    description: `A malformed character, a region without ladders, or more than ${MAX_FAVORITES} characters.`,
  })
  favorites(
    @Body(new ZodValidationPipe(pvpFavoritesBodySchema, 'PvP favorites request'))
    body: PvpFavoritesBody,
  ): Promise<PvpFavoritesResponse> {
    return this.favoritesService.favorites(body);
  }
}
