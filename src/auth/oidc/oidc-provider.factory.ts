import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import Provider, {
  errors,
  interactionPolicy,
  type ClientMetadata,
  type KoaContextWithOIDC,
  type ResourceServer,
} from 'oidc-provider';

import type { Env } from '../../config/env.schema.js';
import type { RedisService } from '../../redis/redis.service.js';
import {
  ACCOUNT_SCOPE,
  ANONYMOUS_GRANT_TYPE,
  API_READ_SCOPE,
  clientSubject,
  SIGNING_ALG,
} from '../auth.constants.js';
import type { AccountService } from './account.service.js';
import { ANONYMOUS_GRANT_PARAMS, anonymousGrantHandler } from './anonymous.grant.js';
import type { IssuancePolicy } from './issuance-policy.service.js';
import { issuanceOrigins, tokenOriginGate } from './issuance-origins.js';
import { redisAdapterFactory } from './oidc-redis.adapter.js';
import type { SigningKeys } from './signing-keys.js';

/** Where the provider sends the browser to log in: `BattleNetLoginController`. */
export const loginInteractionPath = (uid: string) => `/auth/bnet/login/${uid}`;

/**
 * The login prompt, asked on every authorization request: a session cookie
 * left from an earlier login must not skip Battle.net, since a login is what
 * stores a fresh Blizzard token. Satisfied only by the login this very
 * request's interaction returned.
 */
function alwaysLogin() {
  const policy = interactionPolicy.base();
  policy
    .get('login')!
    .checks.add(
      new interactionPolicy.Check(
        'battle_net_login',
        'every login goes through Battle.net',
        (ctx) =>
          ctx.oidc.result?.login
            ? interactionPolicy.Check.NO_NEED_TO_PROMPT
            : interactionPolicy.Check.REQUEST_PROMPT,
      ),
    );

  return policy;
}

/**
 * The OAuth 2.0 authorization server, configured for this service.
 *
 * One public client, the front end: no secret (a browser cannot keep one), and
 * three grants:
 *
 * - the anonymous one, for every visitor (`api:read`);
 * - `authorization_code` with PKCE, a Battle.net login: the interaction sends
 *   the browser to Battle.net (`BattleNetLoginController`), and the account is
 *   `bnet:<id>` (`api:read account`);
 * - `refresh_token`, for both.
 *
 * And, when `RENDERER_CLIENT_ID` is set, one confidential client: the front
 * end's server renderer (SSR). It authenticates with its secret (HTTP Basic)
 * and has one grant, `client_credentials`, which gives it `api:read` and
 * never `account`; its tokens' subject is `client:<id>`. It renders pages as
 * an anonymous visitor sees them.
 *
 * Access tokens are JWTs for one resource, the API, so the API verifies them
 * locally against the public keys without a call back here.
 */
export function createOidcProvider(
  config: ConfigService<Env, true>,
  redis: RedisService,
  accounts: AccountService,
  policy: IssuancePolicy,
  keys: SigningKeys,
  onAccountLogout: (accountId: string) => Promise<void> = async () => undefined,
): Provider {
  const issuer = config.get('OIDC_ISSUER', { infer: true });
  const resource = config.get('OIDC_API_RESOURCE', { infer: true });
  const origins = issuanceOrigins(config);
  const accessTokenTtl = config.get('OIDC_ACCESS_TOKEN_TTL_SECONDS', { infer: true });
  const refreshTokenTtl = config.get('OIDC_REFRESH_TOKEN_TTL_SECONDS', { infer: true });
  const sessionMax = config.get('OIDC_SESSION_MAX_SECONDS', { infer: true });

  let cookieKeys = config.get('OIDC_COOKIE_KEYS', { infer: true });
  if (cookieKeys.length === 0) {
    // Required in production by the configuration: signs the login flow's
    // interaction and session cookies.
    cookieKeys = [randomBytes(32).toString('base64url')];
  }

  const api: ResourceServer = {
    // A logged-in account is granted both; an anonymous one `api:read` only.
    scope: `${API_READ_SCOPE} ${ACCOUNT_SCOPE}`,
    audience: resource,
    accessTokenTTL: accessTokenTtl,
    accessTokenFormat: 'jwt',
    jwt: { sign: { alg: SIGNING_ALG } },
  };

  const rendererId = config.get('RENDERER_CLIENT_ID', { infer: true }) || null;
  // What the renderer may hold: the resource's scopes narrowed to `api:read`.
  // A client's own `scope` cannot say it: oidc-provider takes OpenID scopes
  // only there, never a resource server's.
  const rendererApi: ResourceServer = { ...api, scope: API_READ_SCOPE };
  const renderer: ClientMetadata | null = rendererId
    ? {
        client_id: rendererId,
        client_secret: config.get('RENDERER_CLIENT_SECRET', { infer: true }),
        token_endpoint_auth_method: 'client_secret_basic',
        grant_types: ['client_credentials'],
        response_types: [],
        redirect_uris: [],
        // No ID token ever, but the metadata must name an enabled alg.
        id_token_signed_response_alg: SIGNING_ALG,
      }
    : null;

  const provider = new Provider(issuer, {
    adapter: redisAdapterFactory(redis.client, config.get('REDIS_KEY_PREFIX', { infer: true })),
    clients: [
      {
        client_id: config.get('OIDC_CLIENT_ID', { infer: true }),
        token_endpoint_auth_method: 'none',
        grant_types: [ANONYMOUS_GRANT_TYPE, 'authorization_code', 'refresh_token'],
        response_types: ['code'],
        // Exact: the front end's `/auth/callback`, outside its language paths.
        redirect_uris: config.get('OIDC_REDIRECT_URIS', { infer: true }),
        // The provider's default is RS256; the keys here are ES256 only.
        id_token_signed_response_alg: SIGNING_ALG,
      },
      ...(renderer ? [renderer] : []),
    ],
    jwks: keys.privateJwks as never,
    cookies: { keys: cookieKeys },
    findAccount: (_ctx, sub) => accounts.find(sub),
    // `openid` only: the ID token says `sub` and nothing else. API access is
    // a resource scope, on the resource server below.
    scopes: ['openid'],
    claims: {},
    // Battle.net is the only login, and consent is first-party and implicit:
    // the login controller hands back the login and the grant at once.
    interactions: {
      url: (_ctx, interaction) => loginInteractionPath(interaction.uid),
      policy: alwaysLogin(),
    },
    // Tokens live by their grant, as the anonymous ones do, not by the
    // browser's session with this server, which only a login uses.
    expiresWithSession: () => false,
    features: {
      devInteractions: { enabled: false },
      revocation: { enabled: true },
      // The server renderer's grant; no other client is allowed it.
      clientCredentials: { enabled: rendererId !== null },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resource,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, indicator, client) => {
          if (indicator !== resource) throw new errors.InvalidTarget();
          return rendererId && client.clientId === rendererId ? rendererApi : api;
        },
      },
    },
    formats: {
      customizers: {
        // A client's own token says so in its subject, `client:<id>`, rather
        // than oidc-provider's bare client id: no account id has that form.
        jwt: (_ctx, token, jwt) => {
          if (token.kind === 'ClientCredentials') {
            jwt.payload.sub = clientSubject(String(jwt.payload.client_id));
          }
        },
      },
    },
    ttl: {
      AccessToken: accessTokenTtl,
      RefreshToken: refreshTokenTtl,
      // The grant is the session: refreshing rotates the token, not the grant,
      // so this is the longest an anonymous session lives however active.
      Grant: sessionMax,
      Session: sessionMax,
    },
    // Rotate on every use; oidc-provider revokes the whole grant when a
    // rotated-out token is presented again.
    rotateRefreshToken: true,
    // Configuring this is also what switches the `refresh_token` grant on. The
    // anonymous grant mints its own refresh token; this decides for the
    // Battle.net login's authorization-code flow.
    issueRefreshToken: (_ctx, client) => client.grantTypeAllowed('refresh_token'),
    // The code flow only: the Battle.net login.
    responseTypes: ['code'],
    clientBasedCORS: (_ctx, origin) => origins.has(origin),
    enabledJWA: { authorizationSigningAlgValues: [SIGNING_ALG] },
    pkce: { required: () => true },
    renderError: (ctx, out) => {
      ctx.type = 'application/json';
      ctx.body = out;
    },
  });

  // Behind the gateway the client address is in X-Forwarded-For, and only the
  // last `hops` entries are ours: earlier ones are whatever the client sent.
  const hops = config.get('TRUST_PROXY_HOPS', { infer: true });
  if (hops > 0) {
    provider.proxy = true;
    provider.app.maxIpsCount = hops;
  }

  // Before the provider's own routing: see `tokenOriginGate`.
  provider.use(tokenOriginGate(origins, rendererId));

  provider.registerGrantType(
    ANONYMOUS_GRANT_TYPE,
    anonymousGrantHandler(provider, accounts, policy, { resource, info: api }),
    ANONYMOUS_GRANT_PARAMS,
  );

  const logger = new Logger('Oidc');
  // Server-side errors only: a client's invalid_grant is routine, not news.
  provider.on('server_error', (_ctx, error: Error) =>
    logger.error(`OIDC server error: ${error.message}`),
  );
  // Logout (revocation of the refresh token) also forgets what is kept about
  // the account: its Blizzard token, BattleTag and characters.
  provider.on('grant.revoked', (ctx: KoaContextWithOIDC, grantId: string) => {
    logger.debug(`Grant revoked: ${grantId}`);

    const entities = ctx.oidc?.entities;
    const accountId = entities?.RefreshToken?.accountId ?? entities?.AccessToken?.accountId;
    if (accountId) {
      onAccountLogout(accountId).catch((error: unknown) =>
        logger.warn(`Forgetting ${accountId} on logout failed: ${String(error)}`),
      );
    }
  });

  return provider;
}
