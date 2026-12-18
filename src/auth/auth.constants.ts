/** The grant a front-end visitor without an account uses to obtain tokens. */
export const ANONYMOUS_GRANT_TYPE = 'urn:soulseeker:grant-type:anonymous';

/** Every token's scope: read everything public. */
export const API_READ_SCOPE = 'api:read';

/** A logged-in Battle.net account's own data: the `/me/*` routes. Never granted anonymously. */
export const ACCOUNT_SCOPE = 'account';

/** Signing algorithm of every token the authorization server issues. */
export const SIGNING_ALG = 'ES256';

/** Where the authorization server is mounted. `OIDC_ISSUER` must end in it. */
export const OIDC_MOUNT_PATH = '/oidc';

/**
 * Token subjects are `<kind>:<id>`: `anon:<uuid>`, `bnet:<Battle.net account
 * id>`, or `client:<client id>` for a client acting for itself (the server
 * renderer), which is no account.
 */
export const AccountKind = {
  Anonymous: 'anon',
  BattleNet: 'bnet',
  Client: 'client',
} as const;

/** The subject of a token a client obtained for itself (`client_credentials`). */
export const clientSubject = (clientId: string) => `${AccountKind.Client}:${clientId}`;

/** The Battle.net account id in `bnet:<id>`, or null for any other subject. */
export function battleNetIdOf(subject: string): number | null {
  const match = /^bnet:(\d{1,15})$/.exec(subject);
  return match ? Number(match[1]) : null;
}

export const OIDC_PROVIDER = Symbol('OIDC_PROVIDER');
export const SIGNING_KEYS = Symbol('SIGNING_KEYS');
