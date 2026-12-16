import { Controller, Get, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { BEARER_AUTH } from '../docs/swagger.js';
import type { AuthenticatedRequest } from './access-token.guard.js';
import { AccountKind, battleNetIdOf } from './auth.constants.js';
import { BattleNetAccounts } from './bnet/bnet-accounts.store.js';

/**
 * `GET /session`: who the presented token says the caller is. Lets the front
 * end confirm a token works before it relies on it, and is the simplest
 * protected route there is. For a Battle.net login it adds the BattleTag, for
 * the header.
 */
@ApiTags('auth')
@ApiBearerAuth(BEARER_AUTH)
@Controller('session')
export class SessionController {
  constructor(private readonly accounts: BattleNetAccounts) {}

  @Get()
  @ApiOperation({ summary: 'Who the access token says the caller is' })
  @ApiOkResponse({
    description:
      'The token is valid. `battletag` only for a Battle.net login, and only while this ' +
      'service still holds it (it is deleted on logout).',
    schema: {
      examples: {
        anonymous: {
          value: {
            subject: 'anon:0eede3d6-1a4b-4761-89b6-fba668ecc00a',
            anonymous: true,
            scopes: ['api:read'],
          },
        },
        battleNet: {
          value: {
            subject: 'bnet:123456',
            anonymous: false,
            scopes: ['api:read', 'account'],
            battletag: 'Name#1234',
          },
        },
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
  async current(@Req() req: AuthenticatedRequest) {
    const auth = req.auth!;
    const session = {
      subject: auth.subject,
      anonymous: auth.subject.startsWith(`${AccountKind.Anonymous}:`),
      scopes: [...auth.scopes],
    };

    const battleNetId = battleNetIdOf(auth.subject);
    if (battleNetId === null) return session;

    const account = await this.accounts.find(battleNetId);
    return account ? { ...session, battletag: account.battletag } : session;
  }
}
