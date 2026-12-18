import { describe, expect, it } from 'vitest';

import { validateEnv } from './env.schema.js';

/** The smallest environment that validates. */
const REQUIRED = {
  MONGODB_URI: 'mongodb://localhost:27017',
  BLIZZARD_CLIENT_ID: 'id',
  BLIZZARD_CLIENT_SECRET: 'secret',
  RAIDER_IO_API_KEY: 'key',
  TWITCH_CLIENT_ID: 'twitch-id',
  TWITCH_CLIENT_SECRET: 'twitch-secret',
};

const PRODUCTION_KEYS = JSON.stringify({ keys: [{ kty: 'EC', kid: 'k1', d: 'private' }] });

describe('validateEnv', () => {
  it('fills every default from the six required variables', () => {
    const env = validateEnv(REQUIRED);

    expect(env.PORT).toBe(3001);
    expect(env.MONGODB_DB).toBe('rankwarden');
    expect(env.BLIZZARD_REGIONS).toEqual(['us', 'eu', 'kr', 'tw']);
    expect(env.OIDC_JWKS).toBeNull();
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173']);
    expect(env.TWITCH_GAME_ID).toBe('18122');
  });

  it('names every missing required variable at once', () => {
    expect(() => validateEnv({})).toThrow(
      /MONGODB_URI[\s\S]*BLIZZARD_CLIENT_ID[\s\S]*BLIZZARD_CLIENT_SECRET[\s\S]*RAIDER_IO_API_KEY[\s\S]*TWITCH_CLIENT_ID[\s\S]*TWITCH_CLIENT_SECRET/,
    );
  });

  it('refuses production without signing keys, cookie keys, link secret or https', () => {
    expect(() => validateEnv({ ...REQUIRED, NODE_ENV: 'production' })).toThrow(
      /OIDC_JWKS[\s\S]*OIDC_COOKIE_KEYS[\s\S]*ACCOUNT_LINK_SECRET: is required[\s\S]*OIDC_ISSUER: must be https[\s\S]*BNET_REDIRECT_URI: must be https[\s\S]*OIDC_REDIRECT_URIS: must all be https/,
    );
  });

  it('accepts a complete production configuration', () => {
    const env = validateEnv({
      ...REQUIRED,
      NODE_ENV: 'production',
      OIDC_JWKS: PRODUCTION_KEYS,
      OIDC_COOKIE_KEYS: 'a,b',
      ACCOUNT_LINK_SECRET: 'x'.repeat(32),
      OIDC_ISSUER: 'https://api.example.com/oidc',
      OIDC_REDIRECT_URIS: 'https://example.com/auth/callback',
      BNET_REDIRECT_URI: 'https://api.example.com/auth/bnet/callback',
    });

    expect(env.OIDC_JWKS?.keys).toHaveLength(1);
    expect(env.OIDC_COOKIE_KEYS).toEqual(['a', 'b']);
    expect(env.OIDC_REDIRECT_URIS).toEqual(['https://example.com/auth/callback']);
  });

  it('refuses an account link secret under 32 characters', () => {
    expect(() => validateEnv({ ...REQUIRED, ACCOUNT_LINK_SECRET: 'short' })).toThrow(
      /ACCOUNT_LINK_SECRET: must be at least 32 characters/,
    );
  });

  it('takes the renderer client with its secret only, never named as the browser client', () => {
    const secret = 'r'.repeat(32);
    expect(
      validateEnv({
        ...REQUIRED,
        RENDERER_CLIENT_ID: 'farseer-renderer',
        RENDERER_CLIENT_SECRET: secret,
      }),
    ).toMatchObject({
      RENDERER_CLIENT_ID: 'farseer-renderer',
      RATE_LIMIT_RENDERER_PER_MINUTE: 3000,
    });

    expect(() => validateEnv({ ...REQUIRED, RENDERER_CLIENT_ID: 'farseer-renderer' })).toThrow(
      /RENDERER_CLIENT_SECRET: RENDERER_CLIENT_ID and RENDERER_CLIENT_SECRET go together/,
    );
    expect(() => validateEnv({ ...REQUIRED, RENDERER_CLIENT_SECRET: secret })).toThrow(
      /RENDERER_CLIENT_ID: RENDERER_CLIENT_ID and RENDERER_CLIENT_SECRET go together/,
    );
    expect(() =>
      validateEnv({ ...REQUIRED, RENDERER_CLIENT_ID: 'x', RENDERER_CLIENT_SECRET: 'short' }),
    ).toThrow(/RENDERER_CLIENT_SECRET: must be at least 32 characters/);
    expect(() =>
      validateEnv({
        ...REQUIRED,
        RENDERER_CLIENT_ID: 'soulseeker-web',
        RENDERER_CLIENT_SECRET: secret,
      }),
    ).toThrow(/RENDERER_CLIENT_ID: must differ from OIDC_CLIENT_ID/);
  });

  it('refuses a front-end redirect URI that is not a URL', () => {
    expect(() =>
      validateEnv({ ...REQUIRED, OIDC_REDIRECT_URIS: 'http://localhost:5173/auth/callback,nope' }),
    ).toThrow(/OIDC_REDIRECT_URIS: "nope" is not an http\(s\) URL/);
  });

  it('refuses a key set without private keys', () => {
    expect(() =>
      validateEnv({ ...REQUIRED, OIDC_JWKS: JSON.stringify({ keys: [{ kty: 'EC', kid: 'k' }] }) }),
    ).toThrow(/OIDC_JWKS: must hold at least one private key/);
  });

  it('refuses an origin with a path or trailing slash', () => {
    expect(() => validateEnv({ ...REQUIRED, CORS_ORIGINS: 'https://example.com/' })).toThrow(
      /not a bare origin/,
    );
  });

  it('refuses an issuer that is not the /oidc mount', () => {
    expect(() => validateEnv({ ...REQUIRED, OIDC_ISSUER: 'http://localhost:3001' })).toThrow(
      /OIDC_ISSUER: must end in \/oidc/,
    );
  });

  it('refuses an unknown region', () => {
    expect(() => validateEnv({ ...REQUIRED, BLIZZARD_REGIONS: 'us,eur' })).toThrow(
      /unknown region/,
    );
  });

  it('refuses Turnstile without its secret', () => {
    expect(() => validateEnv({ ...REQUIRED, TURNSTILE_ENABLED: 'true' })).toThrow(
      /TURNSTILE_SECRET/,
    );
  });

  it('refuses a path template with a misspelt placeholder', () => {
    expect(() =>
      validateEnv({
        ...REQUIRED,
        BLIZZARD_PATH_CHARACTER_PROFILE: 'profile/wow/character/{realm}/{characterName}',
      }),
    ).toThrow(/missing \{realmSlug\}; unknown \{realm\}/);
  });

  it('refuses an access token that outlives its refresh token', () => {
    expect(() =>
      validateEnv({
        ...REQUIRED,
        OIDC_ACCESS_TOKEN_TTL_SECONDS: '3600',
        OIDC_REFRESH_TOKEN_TTL_SECONDS: '600',
      }),
    ).toThrow(/OIDC_ACCESS_TOKEN_TTL_SECONDS/);
  });
});
