import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Account } from 'oidc-provider';

import { AccountKind, battleNetIdOf } from '../auth.constants.js';

/**
 * Who a token belongs to.
 *
 * - `anon:<uuid>`: a visitor without a login. Exists for as long as a grant
 *   names it, and is stored nowhere else: the grant is the session.
 * - `bnet:<id>`: a Battle.net account, by Blizzard's account id. The account
 *   itself needs nothing stored to exist either: its BattleTag and Blizzard
 *   token (`BattleNetAccounts`) are extras a logout deletes, and a grant on
 *   another device keeps working without them.
 */
@Injectable()
export class AccountService {
  createAnonymous(): string {
    return `${AccountKind.Anonymous}:${randomUUID()}`;
  }

  /** oidc-provider's `findAccount`: an account object, or undefined for an unknown id. */
  async find(accountId: string): Promise<Account | undefined> {
    const [kind] = accountId.split(':', 1);

    if (kind !== AccountKind.Anonymous && battleNetIdOf(accountId) === null) return undefined;

    return { accountId, claims: () => ({ sub: accountId }) };
  }
}
