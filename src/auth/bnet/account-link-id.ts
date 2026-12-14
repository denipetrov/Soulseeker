import { createHmac } from 'node:crypto';

/**
 * The opaque id a Battle.net account is known by outside Soulseeker: in
 * Rankwarden's `accountId` fields and so on the leaderboards. It groups an
 * account's characters without revealing the account: without the secret it
 * cannot be turned back into the Battle.net id, nor computed for a known one.
 *
 * HMAC-SHA256 of `bnet:<id>`, base64url, cut to 22 characters (132 bits).
 * Stable for as long as the secret is: never rotate `ACCOUNT_LINK_SECRET`.
 */
export const ACCOUNT_LINK_ID_LENGTH = 22;

export function accountLinkIdOf(secret: string, battleNetId: number): string {
  return createHmac('sha256', secret)
    .update(`bnet:${battleNetId}`)
    .digest('base64url')
    .slice(0, ACCOUNT_LINK_ID_LENGTH);
}
