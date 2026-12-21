import { Controller, ForbiddenException, Get, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { BEARER_AUTH } from '../../docs/swagger.js';
import type { AuthenticatedRequest } from '../access-token.guard.js';
import { ACCOUNT_SCOPE, battleNetIdOf } from '../auth.constants.js';
import { RequireScopes } from '../require-scopes.decorator.js';
import {
  AccountCharactersService,
  type MyCharactersResponse,
} from './account-characters.service.js';

const EXAMPLE: MyCharactersResponse = {
  characters: [
    {
      region: 'eu',
      id: 210000001,
      realm: 'tarren-mill',
      realmName: 'Tarren Mill',
      name: 'Somename',
      level: 90,
      class: 'deathknight',
      race: 'Orc',
      gender: 'female',
      faction: 'horde',
      guild: { name: 'Example Guild', realmSlug: 'tarren-mill' },
      accessible: true,
      pvp: {
        seasonId: 42,
        profileStatus: 'ok',
        brackets: [
          {
            bracket: 'shuffle-deathknight-unholy',
            rating: 2410,
            previousRating: 2395,
            rank: 812,
            played: 64,
            won: 38,
            lost: 26,
          },
          {
            bracket: '3v3',
            rating: 2105,
            previousRating: 2105,
            rank: 4120,
            played: 120,
            won: 66,
            lost: 54,
          },
        ],
      },
      mplus: {
        season: 'season-mn-2',
        mythicScore: 3125.4,
        previousMythicScore: 3098.1,
        dungeonsCovered: 8,
        isFullyCovered: true,
        bestRuns: [
          {
            dungeon: { id: 12345, name: 'Murder Row', slug: 'murder-row', shortName: 'MR' },
            keystoneRunId: 9876543,
            mythicLevel: 15,
            score: 410.2,
            clearTimeMs: 1_850_000,
            timeRemainingMs: 250_000,
            numChests: 1,
            completedAt: '2026-12-12T20:14:00.000Z',
            specId: 252,
            role: 'dps',
          },
        ],
      },
    },
    {
      region: 'us',
      id: 98000002,
      realm: 'illidan',
      realmName: 'Illidan',
      name: 'Bankalt',
      level: 12,
      class: 'mage',
      race: 'Human',
      gender: 'male',
      faction: 'alliance',
      guild: null,
      accessible: false,
      pvp: null,
      mplus: null,
    },
  ],
  fetchedAt: '2026-12-14T12:00:00.000Z',
  stale: false,
};

/** The logged-in Battle.net account's own data. Never for an anonymous token. */
@ApiTags('account')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiForbiddenResponse({
  description: 'An anonymous token: no `account` scope (`WWW-Authenticate: insufficient_scope`).',
})
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@RequireScopes(ACCOUNT_SCOPE)
@Controller('me')
export class MeController {
  constructor(private readonly characters: AccountCharactersService) {}

  /** `GET /me/characters` */
  @Get('characters')
  @ApiOperation({
    summary: 'The logged-in user’s WoW characters in us, eu, kr and tw',
    description:
      'Read from Blizzard’s account Profile API with the user’s own Blizzard token, every ' +
      'region at once; a region without a WoW account is simply absent. Highest level ' +
      'first, then by name. `class` is the class slug used on every other route; `realm` ' +
      'the realm slug the character pages take; `faction` and `gender` lowercase; `race` ' +
      'in English. `guild` (name and the guild’s own realm slug, what a guild listing ' +
      'takes) is read from each character’s Blizzard profile with the list; null when it ' +
      'is in none or Blizzard did not say. Cached for 10 minutes per account. Blizzard’s token lasts 24 hours ' +
      'from the login: after that, and when Blizzard fails, the last list comes back with ' +
      '`stale: true` (empty if none was ever read), and logging in again refreshes it. ' +
      'Each character is crossed with Rankwarden on every request: `pvp` is its current ' +
      'PvP season (each ladder with rating, previous rating, rank and record, highest ' +
      'first), `mplus` its current Mythic+ season (score, previous score, best run per ' +
      'dungeon); each null when it is not there. `accessible` is false when it is on ' +
      'neither, or hidden: its character pages have nothing for it, so link nowhere.',
  })
  @ApiOkResponse({ description: 'The characters.', schema: { example: EXAMPLE } })
  myCharacters(@Req() req: AuthenticatedRequest): Promise<MyCharactersResponse> {
    const battleNetId = battleNetIdOf(req.auth!.subject);
    // The `account` scope is only ever granted to a Battle.net login.
    if (battleNetId === null) throw new ForbiddenException({ error: 'insufficient_scope' });

    return this.characters.characters(battleNetId);
  }
}
