import { z } from 'zod';

import {
  DEFAULT_OAUTH_REGION,
  OAUTH_REGIONS,
  REGIONS,
  type Region,
} from '../blizzard/blizzard.constants.js';
import { placeholdersIn } from '../common/utils/path-template.js';
import { RAIDERIO_REGIONS, type RaiderIoRegion } from '../raiderio/raiderio.constants.js';

const split = (value: string) =>
  value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

const trimTrailingSlashes = (value: string) => {
  let trimmed = value;
  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);

  return trimmed;
};

const flag = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((value) => value === 'true');

/** A positive integer with a default; every count, size and duration here. */
const positiveInt = (fallback: number) => z.coerce.number().int().positive().default(fallback);
const nonNegativeInt = (fallback: number) =>
  z.coerce.number().int().nonnegative().default(fallback);

/**
 * The path of one upstream endpoint, relative to that upstream's host.
 *
 * Configuration rather than code, so a path the upstream renames can be
 * corrected in the deployment without a new build. A template must use each
 * placeholder the service fills in and no other, so a typo fails at boot
 * instead of on the first request. Same rules as Rankwarden's.
 */
const pathTemplate = (fallback: string, placeholders: readonly string[] = []) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      let path = trimTrailingSlashes(value.trim());
      while (path.startsWith('/')) path = path.slice(1);

      if (path.length === 0) {
        ctx.addIssue({ code: 'custom', message: 'must not be empty' });
        return z.NEVER;
      }

      if (/[\s?#]/.test(path) || path.includes('://')) {
        ctx.addIssue({
          code: 'custom',
          message: 'must be a path only: no host, query string, fragment or whitespace',
        });
        return z.NEVER;
      }

      const used = placeholdersIn(path);
      const braces = (names: readonly string[]) => names.map((name) => `{${name}}`).join(', ');
      const missing = placeholders.filter((name) => !used.includes(name));
      const unknown = used.filter((name) => !placeholders.includes(name));

      if (missing.length > 0 || unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message:
            `expects ${placeholders.length > 0 ? braces(placeholders) : 'no placeholders'}` +
            (missing.length > 0 ? `; missing ${braces(missing)}` : '') +
            (unknown.length > 0 ? `; unknown ${braces(unknown)}` : ''),
        });
        return z.NEVER;
      }

      return path;
    });

/** Comma-separated values that must each be one of `allowed`, deduplicated. */
const csvOf = <T extends string>(fallback: string, allowed: readonly T[], what: string) =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      const parts = split(value).map((part) => part.toLowerCase());

      if (parts.length === 0) {
        ctx.addIssue({ code: 'custom', message: `must name at least one ${what}` });
        return z.NEVER;
      }

      const unknown = parts.filter((part) => !(allowed as readonly string[]).includes(part));

      if (unknown.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message: `unknown ${what}(s) ${unknown.join(', ')}; expected any of ${allowed.join(', ')}`,
        });
        return z.NEVER;
      }

      return [...new Set(parts)] as T[];
    });

/** An absolute http(s) URL, without a trailing slash. */
const baseUrl = (fallback?: string) => {
  const base = fallback === undefined ? z.string() : z.string().default(fallback);

  return base.pipe(z.url({ protocol: /^https?$/ })).transform(trimTrailingSlashes);
};

/**
 * Exact browser origins, e.g. `https://rankwarden.gg`. Compared verbatim
 * against the `Origin` header, so a trailing slash or a path is a mistake that
 * would silently refuse every request: both are rejected here.
 */
const originCsv = z
  .string()
  .default('http://localhost:5173')
  .transform((value, ctx) => {
    const origins = split(value);

    for (const origin of origins) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        ctx.addIssue({ code: 'custom', message: `"${origin}" is not a URL` });
        return z.NEVER;
      }

      if (parsed.origin !== origin) {
        ctx.addIssue({
          code: 'custom',
          message: `"${origin}" is not a bare origin; expected "${parsed.origin}"`,
        });
        return z.NEVER;
      }
    }

    return origins;
  });

/**
 * The private signing keys of the authorization server, as a JWKS document
 * (`{"keys":[…]}`). Generated once by `npm run keys:generate` or
 * `deploy/scripts/create-secrets.sh`, and kept in the Secret.
 *
 * Empty is allowed outside production: the service then generates a key at
 * boot, which is fine for one developer process and wrong for anything else —
 * every restart would invalidate every token, and two replicas would each
 * refuse the other's.
 */
const jwks = z
  .string()
  .default('')
  .transform((value, ctx) => {
    if (value.trim() === '') return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be a JSON Web Key Set: {"keys":[...]}' });
      return z.NEVER;
    }

    const result = z
      .object({
        keys: z
          .array(
            z
              .object({ kty: z.string(), kid: z.string().min(1), d: z.string().min(1) })
              .passthrough(),
          )
          .min(1),
      })
      .safeParse(parsed);

    if (!result.success) {
      ctx.addIssue({
        code: 'custom',
        message: 'must hold at least one private key, each with a "kid" and its private part "d"',
      });
      return z.NEVER;
    }

    return result.data as { keys: Record<string, unknown>[] };
  });

export const envSchema = z.object({
  // Runtime.
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: positiveInt(3001),
  LOG_LEVEL: z.enum(['error', 'warn', 'log', 'debug', 'verbose']).default('log'),
  /**
   * Proxy hops in front of the service whose `X-Forwarded-For` is trusted: 1
   * behind the cluster gateway, 0 when hit directly. Every per-IP limit keys on
   * the address this yields, so too high lets a client pick its own address and
   * too low puts every visitor behind the gateway's one.
   */
  TRUST_PROXY_HOPS: nonNegativeInt(0),

  // MongoDB: read-only, as `rankwarden_backend`. Credentials go in the URI.
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().min(1).default('rankwarden'),
  MONGODB_SOCKET_TIMEOUT_MS: positiveInt(30_000),

  // Redis: cache, request budgets, rate limits and OAuth state.
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  /** Prefixed to every key, so one Redis can be shared without collisions. */
  REDIS_KEY_PREFIX: z
    .string()
    .regex(/^[a-z0-9_-]+:$/i, 'must be letters, digits, _ or -, ending in ":"')
    .default('ss:'),

  // Blizzard. Soulseeker's own API client: its own quota, never Rankwarden's.
  BLIZZARD_CLIENT_ID: z.string().min(1),
  BLIZZARD_CLIENT_SECRET: z.string().min(1),
  BLIZZARD_REGION: z.enum(OAUTH_REGIONS).default(DEFAULT_OAUTH_REGION),
  BLIZZARD_REGIONS: csvOf<Region>('us,eu,kr,tw', REGIONS, 'region'),
  BLIZZARD_LOCALE: z.string().default('en_US'),
  BLIZZARD_API_HOST_TEMPLATE: z
    .string()
    .default('https://{region}.api.blizzard.com')
    .refine((value) => value.includes('{region}'), 'must contain {region}')
    .transform(trimTrailingSlashes),
  BLIZZARD_PATH_CHARACTER_PROFILE: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_SPECIALIZATIONS: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/specializations',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_PVP_BRACKET: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/pvp-bracket/{bracket}',
    ['realmSlug', 'characterName', 'bracket'],
  ),
  BLIZZARD_PATH_CHARACTER_MEDIA: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/character-media',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_PVP_SUMMARY: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/pvp-summary',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_STATISTICS: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/statistics',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_EQUIPMENT: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/equipment',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_ACHIEVEMENTS: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/achievements',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_RAID_ENCOUNTERS: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/encounters/raids',
    ['realmSlug', 'characterName'],
  ),
  BLIZZARD_PATH_CHARACTER_ACHIEVEMENT_STATISTICS: pathTemplate(
    'profile/wow/character/{realmSlug}/{characterName}/achievements/statistics',
    ['realmSlug', 'characterName'],
  ),
  // Game Data indexes for translated names (`/i18n/names`). Asked with no
  // locale, each answers every name in every language at once.
  BLIZZARD_PATH_PLAYABLE_CLASSES: pathTemplate('data/wow/playable-class/index', []),
  BLIZZARD_PATH_PLAYABLE_SPECIALIZATIONS: pathTemplate(
    'data/wow/playable-specialization/index',
    [],
  ),
  /** One specialization's class, role and hero talent trees, for the spec table (`SpecsJob`). */
  BLIZZARD_PATH_PLAYABLE_SPECIALIZATION: pathTemplate(
    'data/wow/playable-specialization/{specializationId}',
    ['specializationId'],
  ),
  BLIZZARD_PATH_PLAYABLE_RACES: pathTemplate('data/wow/playable-race/index', []),
  /** One race's faction, allied-race flag and classes, for `GET /races` (`SpecsJob`). */
  BLIZZARD_PATH_PLAYABLE_RACE: pathTemplate('data/wow/playable-race/{raceId}', ['raceId']),
  BLIZZARD_PATH_TALENT_TREES: pathTemplate('data/wow/talent-tree/index', []),
  BLIZZARD_PATH_KEYSTONE_AFFIXES: pathTemplate('data/wow/keystone-affix/index', []),
  BLIZZARD_PATH_KEYSTONE_DUNGEONS: pathTemplate('data/wow/mythic-keystone/dungeon/index', []),
  BLIZZARD_PATH_JOURNAL_INSTANCES: pathTemplate('data/wow/journal-instance/index', []),
  BLIZZARD_PATH_JOURNAL_ENCOUNTERS: pathTemplate('data/wow/journal-encounter/index', []),
  // Expansions, for `GET /expansions` (`SpecsJob`): the journal's tiers, each
  // tier's instances, and an instance's home expansion, which tells a real
  // expansion from the "Current Season" tier.
  BLIZZARD_PATH_JOURNAL_EXPANSIONS: pathTemplate('data/wow/journal-expansion/index', []),
  BLIZZARD_PATH_JOURNAL_EXPANSION: pathTemplate('data/wow/journal-expansion/{expansionId}', [
    'expansionId',
  ]),
  BLIZZARD_PATH_JOURNAL_INSTANCE: pathTemplate('data/wow/journal-instance/{instanceId}', [
    'instanceId',
  ]),
  /** Class and spec icons, for `GET /classes-and-specs` (`SpecsJob`). */
  BLIZZARD_PATH_PLAYABLE_CLASS_MEDIA: pathTemplate('data/wow/media/playable-class/{classId}', [
    'classId',
  ]),
  BLIZZARD_PATH_PLAYABLE_SPECIALIZATION_MEDIA: pathTemplate(
    'data/wow/media/playable-specialization/{specializationId}',
    ['specializationId'],
  ),
  /** The rated PvP tiers and their rating bands, for `GET /pvp/tiers` (`SpecsJob`). */
  BLIZZARD_PATH_PVP_TIERS: pathTemplate('data/wow/pvp-tier/index', []),
  BLIZZARD_PATH_PVP_TIER: pathTemplate('data/wow/pvp-tier/{pvpTierId}', ['pvpTierId']),
  /** PvP talents: their names and the spell each grants (`PvpTalentsJob`). */
  BLIZZARD_PATH_PVP_TALENTS: pathTemplate('data/wow/pvp-talent/index', []),
  BLIZZARD_PATH_PVP_TALENT: pathTemplate('data/wow/pvp-talent/{pvpTalentId}', ['pvpTalentId']),
  /** Items and spells by id, for `GET /items-and-spells`; spell icons for PvP talents too. */
  BLIZZARD_PATH_ITEM: pathTemplate('data/wow/item/{id}', ['id']),
  BLIZZARD_PATH_ITEM_MEDIA: pathTemplate('data/wow/media/item/{id}', ['id']),
  BLIZZARD_PATH_SPELL: pathTemplate('data/wow/spell/{id}', ['id']),
  BLIZZARD_PATH_SPELL_MEDIA: pathTemplate('data/wow/media/spell/{id}', ['id']),
  // Achievements, for the raid bosses' icons (`BossIconsJob`): each boss's icon
  // is its "Mythic: <boss>" achievement's.
  BLIZZARD_PATH_ACHIEVEMENTS: pathTemplate('data/wow/achievement/index', []),
  BLIZZARD_PATH_ACHIEVEMENT: pathTemplate('data/wow/achievement/{achievementId}', [
    'achievementId',
  ]),
  BLIZZARD_PATH_ACHIEVEMENT_MEDIA: pathTemplate('data/wow/media/achievement/{achievementId}', [
    'achievementId',
  ]),
  /**
   * Short, because a person is waiting on the answer: a lookup that takes
   * longer than this is better served stale from Mongo than late.
   */
  BLIZZARD_REQUEST_TIMEOUT_MS: positiveInt(10_000),
  BLIZZARD_RETRY_LIMIT: nonNegativeInt(1),
  /** Blizzard's published ceilings for one client: 36,000 an hour, 100 a second. */
  BLIZZARD_HOURLY_LIMIT: positiveInt(36_000),
  BLIZZARD_PER_SECOND_LIMIT: positiveInt(100),
  /** Share of each ceiling actually planned against; the rest is headroom. */
  BLIZZARD_UTILISATION: z.coerce.number().positive().max(1).default(0.9),

  // Raider.io. Soulseeker's own key: its own minute window.
  RAIDER_IO_API_KEY: z.string().min(1),
  RAIDERIO_API_BASE_URL: baseUrl('https://raider.io/api/v1'),
  RAIDERIO_REGIONS: csvOf<RaiderIoRegion>('us,eu,kr,tw,cn', RAIDERIO_REGIONS, 'region'),
  RAIDERIO_PATH_CHARACTER_PROFILE: pathTemplate('characters/profile'),
  RAIDERIO_PATH_GUILD_PROFILE: pathTemplate('guilds/profile'),
  RAIDERIO_PATH_GUILD_BOSS_KILL: pathTemplate('guilds/boss-kill'),
  RAIDERIO_PATH_MPLUS_RUN_DETAILS: pathTemplate('mythic-plus/run-details'),
  RAIDERIO_PATH_MPLUS_CUTOFF_ANALYSIS: pathTemplate('mythic-plus/cutoff-analysis/summary'),
  /** Each season's score colours, for `GET /pve/mplus-seasons`. */
  RAIDERIO_PATH_MPLUS_SCORE_TIERS: pathTemplate('mythic-plus/score-tiers'),
  RAIDERIO_REQUEST_TIMEOUT_MS: positiveInt(10_000),
  RAIDERIO_RETRY_LIMIT: nonNegativeInt(1),
  RAIDERIO_MINUTE_LIMIT: positiveInt(1_000),
  RAIDERIO_UTILISATION: z.coerce.number().positive().max(1).default(0.9),

  /**
   * How long a request may wait for a short budget window (a second) to roll
   * before giving up. Longer windows are never waited on: a person is behind
   * every request, and a minute's wait is worse than a stale answer.
   */
  BUDGET_WAIT_MS: nonNegativeInt(2_000),

  /**
   * Blizzard's forums (Discourse), for the full text of a Blue Tracker post.
   * Public and keyless; the forum rate-limits anonymous clients by address, so
   * every post is cached and each is fetched once across replicas.
   */
  FORUM_BASE_URL: baseUrl('https://us.forums.blizzard.com/en/wow'),
  FORUM_REQUEST_TIMEOUT_MS: positiveInt(10_000),
  FORUM_RETRY_LIMIT: nonNegativeInt(1),

  /**
   * Twitch (Helix), for the live World of Warcraft streams widget. Soulseeker's
   * own application at dev.twitch.tv: an app access token from the client
   * credentials grant, kept in Redis until shortly before it expires.
   */
  TWITCH_CLIENT_ID: z.string().min(1),
  TWITCH_CLIENT_SECRET: z.string().min(1),
  TWITCH_API_BASE_URL: baseUrl('https://api.twitch.tv/helix'),
  TWITCH_AUTH_URL: baseUrl('https://id.twitch.tv/oauth2/token'),
  /** Twitch's category id for World of Warcraft: retail, Classic and Forever alike. */
  TWITCH_GAME_ID: z.string().regex(/^\d+$/).default('18122'),
  TWITCH_REQUEST_TIMEOUT_MS: positiveInt(10_000),
  TWITCH_RETRY_LIMIT: nonNegativeInt(1),

  // Rankwarden's sync endpoints, cluster-internal.
  RANKWARDEN_BASE_URL: baseUrl('http://localhost:3000'),
  RANKWARDEN_TIMEOUT_MS: positiveInt(10_000),
  /** Retries of a 409 (the owning job is running), with backoff. */
  RANKWARDEN_SYNC_RETRY_LIMIT: nonNegativeInt(3),
  RANKWARDEN_SYNC_RETRY_BASE_MS: positiveInt(5_000),
  /**
   * How long a character page waits for its own sync before answering. The
   * page reads `previousRating` after the sync, so it waits; but a person is
   * behind it, so not for long, and only for one attempt.
   */
  RANKWARDEN_SYNC_INLINE_TIMEOUT_MS: positiveInt(3_000),

  // OAuth 2.0 authorization server (oidc-provider), mounted at /oidc.
  /** The issuer: the public URL of the /oidc mount, e.g. https://api.rankwarden.gg/oidc */
  OIDC_ISSUER: baseUrl('http://localhost:3001/oidc'),
  OIDC_JWKS: jwks,
  /** Keys that sign the provider's cookies, newest first. Comma-separated. */
  OIDC_COOKIE_KEYS: z
    .string()
    .default('')
    .transform((value) => split(value)),
  OIDC_CLIENT_ID: z.string().min(1).default('soulseeker-web'),
  /** The API's resource indicator: the `aud` of every access token. */
  OIDC_API_RESOURCE: z.url().default('https://api.rankwarden.local'),
  OIDC_ACCESS_TOKEN_TTL_SECONDS: positiveInt(600),
  OIDC_REFRESH_TOKEN_TTL_SECONDS: positiveInt(43_200),
  /**
   * The longest one anonymous session lives however often it is refreshed.
   * A refresh rotates the token but not the grant behind it.
   */
  OIDC_SESSION_MAX_SECONDS: positiveInt(2_592_000),
  /**
   * Where the authorization server may send a logged-in browser back to: the
   * front end's `/auth/callback`, compared exactly. Comma-separated.
   */
  OIDC_REDIRECT_URIS: z
    .string()
    .default('http://localhost:5173/auth/callback')
    .transform((value, ctx) => {
      const uris = split(value);
      for (const uri of uris) {
        if (!z.url({ protocol: /^https?$/ }).safeParse(uri).success) {
          ctx.addIssue({ code: 'custom', message: `"${uri}" is not an http(s) URL` });
          return z.NEVER;
        }
      }
      return uris;
    }),
  /** Browser origins allowed to call the API and to obtain tokens. */
  CORS_ORIGINS: originCsv,
  /**
   * The front end's server renderer (SSR): a confidential client that obtains
   * `api:read` tokens with `client_credentials` and HTTP Basic. Empty turns it
   * off. Not a secret; its secret is `RENDERER_CLIENT_SECRET`.
   */
  RENDERER_CLIENT_ID: z.string().trim().default(''),
  /** The renderer client's secret, at least 32 characters. A secret. */
  RENDERER_CLIENT_SECRET: z
    .string()
    .trim()
    .default('')
    .refine((key) => key === '' || key.length >= 32, 'must be at least 32 characters, or empty'),

  // Battle.net login: the same Blizzard client as the API calls, on its OAuth host.
  /** Battle.net's OAuth host: `/authorize`, `/token` and `/userinfo` (not China's). */
  BNET_OAUTH_BASE_URL: baseUrl('https://oauth.battle.net'),
  /**
   * Where Battle.net sends the browser back: this service's
   * `/auth/bnet/callback`, exactly as registered on the Blizzard client.
   */
  BNET_REDIRECT_URI: z
    .url({ protocol: /^https?$/ })
    .default('http://localhost:3001/auth/bnet/callback'),
  /** How long a logged-in user's character list is served before Blizzard is asked again. */
  BNET_CHARACTERS_CACHE_SECONDS: positiveInt(600),
  /**
   * Turns a Battle.net account id into the opaque `accountId` Rankwarden
   * stores and the leaderboards may show (HMAC-SHA256). A secret, at least 32
   * characters. Never rotate it: every stored link would point at ids no
   * login produces any more. Empty (outside production only) sends no links.
   */
  ACCOUNT_LINK_SECRET: z
    .string()
    .trim()
    .default('')
    .refine((key) => key === '' || key.length >= 32, 'must be at least 32 characters, or empty'),

  // Anti-scraping on token issuance.
  TURNSTILE_ENABLED: flag('false'),
  TURNSTILE_SECRET: z.string().default(''),
  TURNSTILE_VERIFY_URL: baseUrl('https://challenges.cloudflare.com/turnstile/v0/siteverify'),

  // Rate limits, per minute.
  /** Anonymous token grants per client IP. */
  RATE_LIMIT_TOKEN_PER_MINUTE: positiveInt(10),
  /** API requests per token subject. */
  RATE_LIMIT_API_PER_MINUTE: positiveInt(120),
  /** API requests per client IP, across every subject behind it. */
  RATE_LIMIT_API_IP_PER_MINUTE: positiveInt(600),
  /**
   * API requests of the server renderer's token, which renders every
   * visitor's first page. It is exempt from the per-IP limit: every render
   * comes from the few addresses of the front end's pods.
   */
  RATE_LIMIT_RENDERER_PER_MINUTE: positiveInt(3000),

  // Cache.
  CACHE_DEFAULT_TTL_SECONDS: positiveInt(300),
  CACHE_CHARACTER_TTL_SECONDS: positiveInt(900),
  /** How long one search prefix's suggestions are reused. Short: ladders move hourly. */
  SEARCH_CACHE_TTL_SECONDS: positiveInt(60),
  /** PvP seasons and their title cutoffs: they change a few times a day at most. */
  PVP_SEASONS_CACHE_TTL_SECONDS: positiveInt(3_600),
  /** How long one leaderboard page is reused. Rankwarden rewrites the ladders hourly. */
  LEADERBOARD_CACHE_TTL_SECONDS: positiveInt(60),
  /**
   * How long one PvP tier list is reused. It reads every row above 1500 of a
   * ladder, and a spec's place moves over days, not within the hour.
   */
  TIER_LIST_CACHE_TTL_SECONDS: positiveInt(3_600),
  /** How long one hero talent breakdown (region, bracket, top) is reused. */
  HERO_TALENTS_CACHE_TTL_SECONDS: positiveInt(900),
  /**
   * How long a PvP character page's ratings, stats and profile are served
   * without asking Blizzard again. A whole page costs about 10 Blizzard
   * requests, so this is long on purpose.
   */
  PVP_CHARACTER_CACHE_TTL_SECONDS: positiveInt(21_600),
  /**
   * How long the slow-moving part of a PvP character page (render URLs, highest
   * ratings and the PvP title history: media, achievements and achievement
   * statistics, the largest payloads) is served without asking Blizzard again.
   * Saves 3 requests on each refresh within it; a title earned meanwhile shows
   * up to this late. `forceRefresh` reloads it too.
   */
  PVP_CHARACTER_LASTING_TTL_SECONDS: positiveInt(86_400),
  /**
   * How long a character Blizzard answered 404 for is answered 404 again
   * without asking (`forceRefresh` asks anyway). Repeated lookups of a name that
   * does not exist then cost nothing; a new or renamed character shows up this
   * late at worst.
   */
  PVP_CHARACTER_MISSING_SECONDS: positiveInt(3_600),
  /**
   * How long an expired page is kept past its TTL, to be served marked stale
   * when the Blizzard budget is spent.
   */
  PVP_CHARACTER_STALE_SECONDS: positiveInt(86_400),
  /**
   * PvP character pages one replica loads from Blizzard at once (~10 requests
   * each). Bounds the heap a burst of uncached pages can take; cached pages
   * never count. One more waits for a slot (below); past that it is served
   * stale if kept, else 503 with a 10-second Retry-After.
   */
  PVP_CHARACTER_MAX_CONCURRENT_LOADS: positiveInt(4),
  /**
   * How long a load past the limit waits for a slot before it is refused. A
   * waiting load has read nothing yet, so it costs no memory to speak of. 0
   * refuses at once.
   */
  PVP_CHARACTER_LOAD_WAIT_MS: nonNegativeInt(2_000),
  /** Loads that may wait for a slot at once, per replica; one more is refused at once. */
  PVP_CHARACTER_MAX_WAITING_LOADS: nonNegativeInt(16),
  /**
   * How long a PvE character page is served without asking Raider.io again. One
   * lookup is one Raider.io request, so this is shorter than the PvP page's.
   */
  PVE_CHARACTER_CACHE_TTL_SECONDS: positiveInt(3_600),
  /** How long an expired PvE page is kept past its TTL, to be served stale. */
  PVE_CHARACTER_STALE_SECONDS: positiveInt(86_400),
  /** The shortest gap between two `forceRefresh` lookups of one PvE character. */
  PVE_CHARACTER_REFRESH_COOLDOWN_SECONDS: positiveInt(300),
  /**
   * How long a guild's summary and raid encounters are served without asking
   * Raider.io again. The full roster is never cached.
   */
  GUILD_CACHE_TTL_SECONDS: positiveInt(3_600),
  /**
   * How long one boss board answer is reused. Rankwarden's rankings job rewrites
   * the boards a few times a day, and a first kill matters most while it is new.
   */
  BOSSES_CACHE_TTL_SECONDS: positiveInt(600),
  /** How long one raid board (top hundred guilds of a region and difficulty) is reused. */
  RAID_BOARD_CACHE_TTL_SECONDS: positiveInt(600),
  /** How long one Mythic+ leaderboard page is reused. Rankwarden refreshes M+ every few hours. */
  MPLUS_LEADERBOARD_CACHE_TTL_SECONDS: positiveInt(300),
  /**
   * How long the Mythic+ seasons answer (seasons, dungeons, cutoffs, affixes) is
   * reused. Short enough for a live season's cutoffs, which move every M+ pass.
   */
  MPLUS_SEASONS_CACHE_TTL_SECONDS: positiveInt(3_600),
  /** How long one Mythic+ run board page, and its composition counts, are reused. */
  MPLUS_RUNS_CACHE_TTL_SECONDS: positiveInt(300),
  /**
   * How long a run board's total is reused. Counting the live `world` board reads
   * every run (~0.5 s for ~800,000), and the total barely moves: a stale one only
   * shifts `totalPages` by a few.
   */
  MPLUS_RUNS_TOTAL_CACHE_TTL_SECONDS: positiveInt(3_600),
  /** How long one run's details from Raider.io are reused: a finished run does not change. */
  MPLUS_RUN_CACHE_TTL_SECONDS: positiveInt(86_400),
  /**
   * How long one page of the forum news list, and the list's total, are reused.
   * Rankwarden reads the Blue Tracker every few hours.
   */
  FORUM_POSTS_CACHE_TTL_SECONDS: positiveInt(300),
  /** How long one forum post's full text is reused. Blizzard edits posts, hotfix notes most. */
  FORUM_POST_CACHE_TTL_SECONDS: positiveInt(3_600),
  /** How long one language's live streams, and one featured list's, are reused. */
  TWITCH_STREAMS_CACHE_TTL_SECONDS: positiveInt(120),
  /** How long a streamer's profile picture is reused. */
  TWITCH_USERS_CACHE_TTL_SECONDS: positiveInt(86_400),
  /** How long one season and region's cutoff analysis from Raider.io is reused. */
  MPLUS_CUTOFFS_CACHE_TTL_SECONDS: positiveInt(3_600),
  /**
   * How long the PvP and Mythic+ season rewards (each list of seasons, and one
   * season's rewards) are reused. Rankwarden changes them only at a season's start and end.
   */
  SEASON_REWARDS_CACHE_TTL_SECONDS: positiveInt(3_600),
  /** A boss kill is history: it does not change once it happened. */
  GUILD_BOSS_KILL_CACHE_TTL_SECONDS: positiveInt(86_400),
  /** How long an expired guild part is kept past its TTL, to be served stale. */
  GUILD_STALE_SECONDS: positiveInt(86_400),
  /** The shortest gap between two `forceRefresh` lookups of one guild. */
  GUILD_REFRESH_COOLDOWN_SECONDS: positiveInt(300),
  /**
   * How long the raid and Mythic+ season lists stay in Redis before they are
   * read from Mongo again. A reload is ~35 KB and a few ms, once per TTL for
   * every replica, so a new raid's slug is known within minutes. A Mythic+
   * rollover reloads the seasons sooner (see `PveCatalogue`).
   */
  PVE_CATALOGUE_TTL_SECONDS: positiveInt(600),
  /**
   * The raid bosses' icons, found on Blizzard and kept in Redis (`BossIconsJob`):
   * one pass every `BOSS_ICONS_REFRESH_SECONDS` (a day) across every replica,
   * for the bosses still without one. Each replica looks whether a pass is due
   * at start-up and every `BOSS_ICONS_RETRY_SECONDS` (an hour), so a pass that
   * could not finish is retried within it. Off in tests, which count upstream
   * requests.
   */
  BOSS_ICONS_ENABLED: flag('true'),
  BOSS_ICONS_REFRESH_SECONDS: positiveInt(86_400),
  BOSS_ICONS_RETRY_SECONDS: positiveInt(3_600),
  /**
   * Blizzard's classes and specs, read into Redis (`SpecsJob`) so a class or
   * spec Blizzard adds is validated, filtered and listed without a deploy:
   * one pass every `SPECS_REFRESH_SECONDS` (a day) across every replica. Each
   * replica takes the stored table, and looks whether a pass is due, at
   * start-up and every `SPECS_RETRY_SECONDS` (an hour). Off in tests, which
   * run on spirit-link's list.
   */
  SPECS_ENABLED: flag('true'),
  SPECS_REFRESH_SECONDS: positiveInt(86_400),
  SPECS_RETRY_SECONDS: positiveInt(3_600),
  /**
   * How long an item's or spell's name and icon (`/items-and-spells`) are kept.
   * Blizzard changes them only with a patch.
   */
  ITEMS_AND_SPELLS_TTL_SECONDS: positiveInt(1_209_600),
  /**
   * Items and spells `/items-and-spells` may look up on Blizzard in one hour,
   * across every visitor, at two requests each: those not cached yet. A caller
   * asking for random ids then cannot spend the budget character pages need.
   */
  ITEMS_AND_SPELLS_LOOKUPS_PER_HOUR: positiveInt(3_000),
  /**
   * Small copies of the guild logos (`GuildLogosJob`), kept in Redis: one pass
   * every `GUILD_LOGOS_REFRESH_SECONDS` (a day) across every replica, and as
   * soon as a guild has a new logo. Each replica looks whether one is due at
   * start-up and every `GUILD_LOGOS_RETRY_SECONDS` (an hour). Off in tests.
   */
  GUILD_LOGOS_ENABLED: flag('true'),
  GUILD_LOGOS_REFRESH_SECONDS: positiveInt(86_400),
  GUILD_LOGOS_RETRY_SECONDS: positiveInt(3_600),
  /** Hosts logos are read from, subdomains included. Comma-separated; anything else is left as it is. */
  GUILD_LOGO_HOSTS: z
    .string()
    .default('raiderio.net')
    .transform((value) => split(value)),
  /**
   * How long the translated names (`/i18n/names`) count as fresh. They change
   * only with a patch, and a rebuild costs 8 Blizzard requests.
   */
  I18N_NAMES_TTL_SECONDS: positiveInt(604_800),
  /** How long past freshness they are kept, to serve when Blizzard cannot be asked. */
  I18N_NAMES_STALE_SECONDS: positiveInt(2_592_000),
  /**
   * How long the hidden list (Rankwarden's `hidden_entries`) is cached. A change
   * through `POST /admin/hidden` drops it at once; one made straight on
   * Rankwarden shows within this.
   */
  HIDDEN_LIST_TTL_SECONDS: positiveInt(60),
  /**
   * The key `POST /admin/hidden` needs in `X-Admin-Key`, at least 32
   * characters. A secret. Empty turns the admin endpoints off (404).
   */
  ADMIN_API_KEY: z
    .string()
    .trim()
    .default('')
    .refine((key) => key === '' || key.length >= 32, 'must be at least 32 characters, or empty'),
  /** The shortest gap between two `forceRefresh` lookups of one character. */
  PVP_CHARACTER_REFRESH_COOLDOWN_SECONDS: positiveInt(300),
});

const validatedEnvSchema = envSchema.superRefine((env, ctx) => {
  if (env.NODE_ENV === 'production') {
    if (!env.OIDC_JWKS) {
      ctx.addIssue({
        code: 'custom',
        path: ['OIDC_JWKS'],
        message:
          'is required in production: without it every restart invalidates every token, ' +
          "and replicas refuse each other's",
      });
    }

    if (env.OIDC_COOKIE_KEYS.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['OIDC_COOKIE_KEYS'],
        message: 'is required in production',
      });
    }

    if (env.ACCOUNT_LINK_SECRET === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['ACCOUNT_LINK_SECRET'],
        message: 'is required in production',
      });
    }

    if (!env.OIDC_ISSUER.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['OIDC_ISSUER'],
        message: 'must be https in production',
      });
    }

    if (!env.BNET_REDIRECT_URI.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['BNET_REDIRECT_URI'],
        message: 'must be https in production',
      });
    }

    if (env.OIDC_REDIRECT_URIS.some((uri) => !uri.startsWith('https://'))) {
      ctx.addIssue({
        code: 'custom',
        path: ['OIDC_REDIRECT_URIS'],
        message: 'must all be https in production',
      });
    }
  }

  if (env.TURNSTILE_ENABLED && env.TURNSTILE_SECRET.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['TURNSTILE_SECRET'],
      message: 'is required when TURNSTILE_ENABLED is true',
    });
  }

  if (!env.OIDC_ISSUER.endsWith('/oidc')) {
    ctx.addIssue({
      code: 'custom',
      path: ['OIDC_ISSUER'],
      message: 'must end in /oidc, where the authorization server is mounted',
    });
  }

  if (Boolean(env.RENDERER_CLIENT_ID) !== Boolean(env.RENDERER_CLIENT_SECRET)) {
    ctx.addIssue({
      code: 'custom',
      path: [env.RENDERER_CLIENT_ID ? 'RENDERER_CLIENT_SECRET' : 'RENDERER_CLIENT_ID'],
      message: 'RENDERER_CLIENT_ID and RENDERER_CLIENT_SECRET go together',
    });
  }
  if (env.RENDERER_CLIENT_ID && env.RENDERER_CLIENT_ID === env.OIDC_CLIENT_ID) {
    ctx.addIssue({
      code: 'custom',
      path: ['RENDERER_CLIENT_ID'],
      message: 'must differ from OIDC_CLIENT_ID',
    });
  }

  if (env.OIDC_REFRESH_TOKEN_TTL_SECONDS > env.OIDC_SESSION_MAX_SECONDS) {
    ctx.addIssue({
      code: 'custom',
      path: ['OIDC_REFRESH_TOKEN_TTL_SECONDS'],
      message: 'must not exceed OIDC_SESSION_MAX_SECONDS',
    });
  }

  if (env.OIDC_ACCESS_TOKEN_TTL_SECONDS >= env.OIDC_REFRESH_TOKEN_TTL_SECONDS) {
    ctx.addIssue({
      code: 'custom',
      path: ['OIDC_ACCESS_TOKEN_TTL_SECONDS'],
      message: 'must be shorter than OIDC_REFRESH_TOKEN_TTL_SECONDS',
    });
  }

  // The per-second ceiling cannot be reached inside an hour that is smaller
  // than it: one of the two would be decorative.
  if (env.BLIZZARD_PER_SECOND_LIMIT > env.BLIZZARD_HOURLY_LIMIT) {
    ctx.addIssue({
      code: 'custom',
      path: ['BLIZZARD_PER_SECOND_LIMIT'],
      message: 'must not exceed BLIZZARD_HOURLY_LIMIT',
    });
  }
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = validatedEnvSchema.safeParse(raw);

  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }

  return result.data;
}
