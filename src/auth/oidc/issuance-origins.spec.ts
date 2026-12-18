import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';

import type { Env } from '../../config/env.schema.js';
import { docsEnabled } from '../../docs/swagger.js';
import { basicClientId, issuanceOrigins } from './issuance-origins.js';

const config = (env: Partial<Env>) =>
  ({
    get: (key: keyof Env) =>
      ({
        CORS_ORIGINS: ['https://rankwarden.gg'],
        OIDC_ISSUER: 'https://api.rankwarden.gg/oidc',
        ...env,
      })[key as string],
  }) as unknown as ConfigService<Env, true>;

describe('docs and the origins that may obtain tokens', () => {
  it('serves no docs in production, and admits only the front end', () => {
    const production = config({ NODE_ENV: 'production' });

    expect(docsEnabled(production)).toBe(false);
    expect([...issuanceOrigins(production)]).toEqual(['https://rankwarden.gg']);
  });

  it("serves docs elsewhere, and admits the service's own origin for them", () => {
    const development = config({
      NODE_ENV: 'development',
      OIDC_ISSUER: 'http://localhost:3001/oidc',
    });

    expect(docsEnabled(development)).toBe(true);
    expect([...issuanceOrigins(development)]).toEqual([
      'https://rankwarden.gg',
      'http://localhost:3001',
    ]);
  });
});

describe('the client an HTTP Basic header names', () => {
  const basic = (raw: string) => `Basic ${Buffer.from(raw).toString('base64')}`;

  it('reads the form-encoded client id, never minding the secret', () => {
    expect(basicClientId(basic('farseer-renderer:secret'))).toBe('farseer-renderer');
    expect(basicClientId(basic('farseer%2Drenderer:a:b'))).toBe('farseer-renderer');
    expect(basicClientId(`basic  ${Buffer.from('a+b:x').toString('base64')}`)).toBe('a b');
  });

  it('answers null for anything else', () => {
    expect(basicClientId('')).toBeNull();
    expect(basicClientId('Bearer abc')).toBeNull();
    expect(basicClientId(basic('no-colon'))).toBeNull();
    expect(basicClientId(basic(':secret-only'))).toBeNull();
    expect(basicClientId(basic('%E0%A4%A:x'))).toBeNull();
  });
});
