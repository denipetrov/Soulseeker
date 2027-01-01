# Soulseeker — capabilities reference

Backend-for-frontend for the Rankwarden data. It reads Rankwarden's MongoDB, fetches
specific players on demand from Blizzard and Raider.io, caches in Redis, pushes
corrections back to Rankwarden, and protects its API with OAuth 2.0 tokens it issues
itself.

This document is written for agents that need to test or extend the service. It wins
over [README.md](README.md) and the online human handbook ([Soulseeker Handbook](https://claude.ai/artifact/NinpdHpweHpZmjF6N5kmxv))
where they differ in detail. The data model and its traps are Rankwarden's: read its
handbook and `SKILLS.md` §5 and §9 before writing a query.

**Where to start:**

- To **test** the service (live or in the suite), read §13, the testing playbook. It has
  the commands, a smoke test of every endpoint, the invariants to assert, and the traps.
- To **deploy** or check a deployment, read §14.
- To **change an endpoint**, read its section in §6–§7, then §12 and §13.
- After changing a route's parameters or response, update its section here, the
  endpoint tables in README.md, and its block in the online handbook (a claude.ai artifact: edit it there, no local copy is kept).

---

## Scope

**In scope:**

- Serving the front end: everything it reads goes through this service.
- On-demand lookups of single characters from Blizzard and Raider.io, within
  **Soulseeker's own** request budgets.
- Pushing fresher character data to Rankwarden's sync endpoints.
- Issuing and checking access tokens: the authorization server and the API guards, for
  anonymous visitors, Battle.net logins and Farseer's server renderer.
- What a logged-in player owns: their characters (`/me/characters`) and their Looking for
  group listings and requests, kept in Rankwarden's `lfg_listings` (§7, Looking for group).
- Its own deployment: Dockerfile, Helm charts for itself and its Redis, scripts, CI.

**Out of scope:**

- **Writing MongoDB.** Never. The database user cannot, and corrections go through
  Rankwarden's sync endpoints.
- **Bulk ingestion.** Ladders, archives and passes are Rankwarden's jobs. Soulseeker
  looks up one character at a time, because a person asked for it.
- **The database structure.** Collections and indexes belong to Rankwarden's schema
  step. A query that needs a new index is a change in Rankwarden.
- **Shared logging and health logic**, which is in `@denipetrov/spirit-link`, and
  **Blizzard OAuth** for the upstream, which is in `@denipetrov/blizz-auth`.

---

## Agent directives

- **Do not commit, push or merge** unless asked.
- **Never write a credential anywhere it persists**: not in `.npmrc`, not in a committed
  file, not in `production.env` (the chart refuses to render one), not in a log or health
  payload. Tokens go through environment variables or BuildKit secrets.
- **Never use Rankwarden's Blizzard client or Raider.io key.** Soulseeker has its own, so
  the two services never compete for one quota.
- **Tests touch only `soulseeker_test_*` databases and `sstest_*` Redis keys.** The
  harness refuses anything else.
- **No write to MongoDB, ever.** `MongoService.collection()` takes only names from
  `src/database/collections.ts`, and that file lists only collections a reader uses.
- **Keep the sync DTO mirrors in step** with Rankwarden's
  (`src/rankwarden/dto/*.dto.ts` ↔ Rankwarden's `src/sync/dto/`). A 400 from Rankwarden
  is logged at `error` because it means they drifted.
- **Every route needs a token** unless it is a health probe (`@Public()`).
- **Never modify the Rankwarden repository.** Reading it is fine. A change Soulseeker needs
  there (an index, a sync field, a NetworkPolicy entry) is written up as a proposal for the
  user to make.
- **Never print a credential** to the terminal or a report: not the `.env` values, not a
  decoded Secret, not a token. Show lengths or fingerprints instead.
- **The Kubernetes namespace is `soulseeker`**, never `backend`.

---

## 1. Stack

Same as Rankwarden, on purpose: Node 24 (engines ≥ 22), TypeScript 6 strict ESM
(`nodenext`, `.js` import suffixes), NestJS 12 on Express, native `mongodb` 7, `got` 16,
`zod` 4, Vitest 4 with SWC, ESLint 10 flat config, Prettier. Added: `redis` (node-redis
6), `oidc-provider` 9 (certified OpenID Connect server, Koa inside), `jose` 6, `helmet`.

`@denipetrov/spirit-link` 0.6: `logLevelsFor`, `withRunId`, `RunLogger`,
`DependencyHealth`, `probeObservation`, `worstOf`, `hostOf`; `searchNameOf`
(`/search`); `REPRESENTATION_MIN_RATINGS`, `RaidDifficulty`, and (0.6) `SPECIALIZATIONS`,
`SpecRole` and `SpecSubRole` (`/constants`): the spec table's seed and the only source
of melee and ranged (§7, The spec table).
`@denipetrov/blizz-auth` 0.1: the Blizzard OAuth token for the upstream.

## 2. Module map

| Module | Provides |
| --- | --- |
| `AppConfigModule` (global) | `ConfigService<Env, true>`; one zod schema, `src/config/env.schema.ts` |
| `DatabaseModule` (global) | `MongoService`: typed read collections, cached `ping()` |
| `RedisModule` (global) | `RedisService` (client, `key()`, `ping()`), `SharedFlight` (one load per key across replicas), `CacheService` (`getOrLoad`), `RefreshCooldown` |
| `CommonModule` (global) | `DependencyHealth`, `BlizzardBudget`, `RaiderIoBudget`, the global `BudgetSpentFilter` |
| `AuthModule` | the OIDC provider, `SessionController`, global `AccessTokenGuard` then `RateLimitGuard` |
| `BattleNetModule` | the Battle.net login (`/auth/bnet/*`, `BattleNetOAuthClient`), `/me/characters` (`AccountCharactersService`, `AccountStandings`) |
| `BlizzardModule` | `ProfileApi` (profile, specializations, PvP, media, statistics, equipment, achievements, raid encounters) |
| `RaiderIoModule` | `RaiderIoCharacterApi`, `RaiderIoGuildApi`, `RaiderIoMythicPlusApi` (run details, cutoff analysis) |
| `RankwardenModule` | `RankwardenSyncClient` |
| `SeasonsModule` | `CurrentSeasons` (PvP and M+ current season per region, 60 s in memory, one read at a time), `PveCatalogue` (raids and M+ seasons, in Redis), `BossIcons` (boss icon URLs, in Redis) |
| `SearchModule` | `/search/suggestions` |
| `PvpModule` | every `/pvp/*` route; `PvpSeasonsService`, `BoardEnricher`, `PvpSeasonRewardsService` |
| `SpecsModule` | `SpecsJob`: Blizzard's classes, specs, races, expansions and PvP tiers, daily; `/classes-and-specs`, `/races`, `/expansions`, `/pvp/tiers` (`PlayableController`); `PvpTalentsJob` (PvP talent names and icons, daily); `/items-and-spells` |
| `GuildLogosModule` | `GuildLogosJob` (small logo copies, daily), `GuildLogos` (their addresses), `/guild-logos/:file` |
| `SiteValuesModule` | `/site-values` |
| `PveModule` | every `/pve/*` route; `MplusSeasonResolver`, `GuildRefs`, `MplusSeasonsService`, `MplusRunsService`, `MplusSeasonRewardsService`, `BossIconsJob` (daily boss icon pass) |
| `CharactersModule` | read-side entities (`src/characters/entities/`), the shared identity DTO and favorite keys; `AccountAlts` (alts of an account), `OtherModePresence` (`hasPvEData`, `hasPvPData`); embellishments and race ids |
| `LocalizationModule` | `/i18n/names` (`GameNamesService`) |
| `HiddenModule` | `HiddenList` (read by every route that filters), `/admin/hidden` behind `AdminKeyGuard` |
| `NewsModule` | `/news/*`; `ForumApi` (Blizzard's forums, one post at a time), `NewsService` |
| `TwitchModule` | `/twitch/streams`; `TwitchApi` (Helix, app token in Redis), `TwitchStreamsService` |
| `HealthModule` | `/health`, `/health/ready` |
| `LfgModule` | `/lfg/*`; `ListingsStore` (reads `lfg_listings`, writes through `RankwardenLfgClient`), `ListingsService`, `CharacterCards` |

`configureApp()` (`src/configure-app.ts`) is shared by `main.ts` and the test harness.
It sets up the middleware in this order: trust proxy, request logging, response
compression, helmet, **the OIDC provider at `/oidc`**, then CORS for the API. The provider
must be mounted before Nest registers its body parsers in `init()`, because oidc-provider
parses its own form bodies. It also answers its own CORS, which is why the API's CORS
layer comes after it.

**Response compression** (`compression` middleware, in the same file):

- Brotli for clients that accept it, gzip for the rest, chosen by `Accept-Encoding`; the
  response carries `Vary: Accept-Encoding`. Brotli runs at quality 4, the library's default.
- Measured on real answers: an 850 KB boss kill becomes 68 KB (brotli, ~3 ms) or 128 KB
  (gzip, ~8 ms); a 356 KB guild roster becomes 22 KB.
- Answers under 1 KB are sent as they are.
- `/health*` (probes gain nothing) and `/oidc*` (small answers that carry tokens) are
  never compressed.
- Every endpoint gets it, the docs included. A CDN or gateway added later can pass the
  compressed answers through.

## 3. Upstream budgets

These are separate from Rankwarden's, and shared across replicas through Redis.

| Provider | Windows (usable = limit × utilisation) | Defaults |
| --- | --- | --- |
| Blizzard | rolling hour (60 buckets) **and** rolling second (10 buckets) | 32,400/h, 90/s |
| Raider.io | rolling minute (12 buckets) | 900/min |

- `RedisRollingWindow` checks every window and charges them all in one Lua script, so
  two replicas cannot both take the last slot. The script reads Redis's clock (`TIME`), not
  the pod's, so replicas whose clocks drift apart still agree on the current bucket.
  `usage()` (the health report) still uses the pod's clock.
- **Every attempt is charged, retries included**: `budget.acquire()` runs in got's
  `beforeRequest` hook, which runs again for each retry.
- A spent window shorter than `BUDGET_WAIT_MS` (the per-second one) is waited out. A
  spent hour or minute throws `BudgetExhaustedError` at once, and the caller should
  serve stored data. `budgetErrorOf()` unwraps it from got's `RequestError`.
- Budgets **fail closed**: if Redis is down, no upstream request is sent. Rate limits
  **fail open**: if Redis is down, the request is let through and a warning is logged.
- A 404 from Blizzard, or a 400/404 from Raider.io, means "no such character". It
  resolves to `null` and is recorded as a *successful* upstream call.
- **A spent budget with nothing kept** throws `BudgetSpentException(upstream, subject)`
  (`src/common/quota/budget-spent.exception.ts`). `subject` names what is not cached:
  `this character`, `this guild`, `this run`, `this cutoff analysis`. The global
  `BudgetSpentFilter` answers it as 503 with `Retry-After: 60` on every route. Throw it;
  never set the header in a controller (two routes once forgot it).

### One fetch across replicas

`SharedFlight` (`src/redis/shared-flight.service.ts`) makes an upstream load happen once per
key across every replica, not just per process. Without it, one new page asked on two
replicas at once cost twice the budget and was synced to Rankwarden twice, which rotated
`previousRating` a second time (prodlike report ISSUE-01, 2026-11-16).

- `run(key, load, peek)` returns `{ value, loaded }`.
  - The first caller claims `<prefix>lock:<key>` with `SET NX PX` (30 s) and runs `load`.
  - Every other caller polls `peek` every 150 ms until it answers.
  - If the lock disappears and `peek` has nothing (the load failed, or found nothing), the
    waiter claims the lock and loads itself.
  - **Heartbeat.** The holder renews the lock every 10 s (token-checked `PEXPIRE`), so a load
    slower than 30 s (retries with backoff) never lets a second replica in.
  - **Found nothing.** A load that answers null leaves `<prefix>flight-none:<key>` for 10 s
    (`FLIGHT_NONE_MS`). Waiters, and callers within those 10 s on any replica, answer null
    from it with `loaded: false` instead of loading again. A 404 is re-asked after 10 s.
  - **Deadline.** A waiter still waiting after 30 s loads for itself, but with
    `loaded: false`: the holder, still renewing, does the once-per-fetch work (the sync).
- **`load` must write its result to the cache before returning.** The lock is released
  after `load`, so a waiter that sees the lock gone always finds the result.
- **`peek` must accept only a result newer than the caller already had** (compare
  `fetchedAt`). Otherwise a forced refresh would take the copy it set out to replace.
- **`loaded` is true for exactly one caller.** Work done once per fetch keys off it: the
  PvP and PvE character syncs. Same-process callers that share a load get `false` too.
- **Fails open**: with Redis down, every caller loads, as before.
- **Used by:** the PvP character page (one flight for the parts it needs), the PvE
  character page (one per field set) and its bosses part, the cached guild widgets, and
  `CacheService.getOrLoad(…, { acrossReplicas: true })` for `/pve/mplus-run` and
  `/pve/mplus-cutoffs`. MongoDB-backed answers do not use it: the lock's round trips cost
  more than a duplicate read.
- **Not shared:** the guild's full roster is never cached, so it has nothing to peek. It
  keeps the per-process `SingleFlight`.
- **Reads started early.** Independent reads of one answer run together; one whose failure
  must not overtake a 400 or 404 is started with `startEarly` (`src/common/utils/`) and
  awaited where it was awaited before, so the error order is unchanged. The PvE character
  page reads the catalogue (raids with icons, Mythic+ seasons) once per answer and passes
  it down; the guild page reads Rankwarden's ids for the guild once, alongside Raider.io.
- **Shared helpers**, rather than a copy per service:
  - `upstreamFailure(upstream, subject, error)` (`src/common/quota/budget-spent.exception.ts`):
    the 503 for a spent budget, else the 502, with the reason for the log line.
  - `afterResponse(kind, work, onError)` (`src/common/logging/after-response.ts`): work after
    the answer (the character syncs, account linking), as its own run, never awaited. Each
    task is tracked until it ends; at shutdown `AfterResponseDrain` (`beforeApplicationShutdown`,
    before Mongo and Redis close) waits up to 15 s for them, and logs how many it left. Helm's
    `preStopSleepSeconds` (5) plus that drain fits the 30 s grace period.
  - `isEmptyBody`, `attemptsSpent`, `attemptsLabel` (`src/common/http/upstream-response.ts`) for
    the Blizzard and Raider.io clients, which keep their own catch blocks (statuses that count as
    an answer, and redaction, differ).
  - `RATING_COLLECTIONS` (`collections.ts`), `inRegions` (`src/pvp/world.ts`),
    `PvpSeasonsService.boardSeasons(board)` (the live seasons of a board, newest only on `world`,
    404 when none), `isoOrNull` and `sleep` (`src/common/utils/time.ts`).
- **Edge left open:** one new PvP character asked in two languages at once on two replicas
  takes two flights (`ratings:lasting:locale:en_US` and `ratings:lasting:locale:de_DE`), and
  so two syncs.
- Tests: `test/pvp-character.spec.ts`, "asked twice at once on one replica" and "asked on
  two replicas at once". Both fail on the per-process version.

## 4. Auth

- **Authorization server.** oidc-provider at `/oidc`. `OIDC_ISSUER` must end in `/oidc`.
  There is one public client, `soulseeker-web`, with `token_endpoint_auth_method: none`
  and grants `urn:soulseeker:grant-type:anonymous` and `refresh_token`.
- **Server renderer client** (Farseer's SSR), only when `RENDERER_CLIENT_ID` is set (with
  `RENDERER_CLIENT_SECRET`, at least 32 characters; production config refuses one without
  the other, or an id equal to `OIDC_CLIENT_ID`):
  - Confidential, `client_secret_basic`, one grant: `client_credentials`
    (`features.clientCredentials` is on only then). No redirect URIs, no refresh token.
  - `api:read` only: `getResourceServerInfo` answers this client a copy of the resource
    server with `scope: 'api:read'`, so `scope=api:read account` gets `api:read`. A client's
    own `scope` metadata cannot do it: oidc-provider accepts only OpenID scopes there (it
    refuses the client as `invalid_client_metadata`).
  - Its JWT's `sub` is `client:<id>` (`formats.customizers.jwt`, `clientSubject`), not
    oidc-provider's bare client id. `battleNetIdOf` reads it as no account, so LFG and
    `/me` treat it as anonymous; `/session` says `anonymous: false`.
  - The Origin gate lets a `POST` through without an Origin when its HTTP Basic header
    names this client (`basicClientId`, form-decoded as RFC 6749 says). oidc-provider
    then checks the secret (401 `invalid_client`). Any other client id without an Origin
    is still 403.
  - Not held to `RATE_LIMIT_TOKEN_PER_MINUTE`: that is the anonymous grant's
    `IssuancePolicy`, which this grant never runs.
  - `RateLimitGuard` gives its subject `RATE_LIMIT_RENDERER_PER_MINUTE` (3000) and no
    per-IP limit: every render comes from the few Farseer pods.
  - Refusals oidc-provider answers: another grant, or `client_credentials` by the browser
    client, is 400 `invalid_request` "requested grant type is not allowed for this
    client".
  - Tests: `test/renderer-client.spec.ts`; `basicClientId` in
    `src/auth/oidc/issuance-origins.spec.ts`.
- **Anonymous grant** (`src/auth/oidc/anonymous.grant.ts`):
  - A `resource` other than `OIDC_API_RESOURCE` (exactly) is 400 `invalid_target`
    (RFC 8707). Without one, the token is for the API.
  - It runs `IssuancePolicy.check` first: the Origin must be in `CORS_ORIGINS` (403
    otherwise), at most `RATE_LIMIT_TOKEN_PER_MINUTE` per IP (429 with Retry-After), and
    Turnstile when `TURNSTILE_ENABLED` (`turnstile_token` form parameter).
  - It then creates account `anon:<uuid>`, a Grant scoped to `OIDC_API_RESOURCE` /
    `api:read`, an access token and a refresh token.
  - The checks live in the grant, not in middleware, because the grant type is in a body
    only oidc-provider may parse.
- **Origin gate** (`tokenOriginGate`, `issuance-origins.ts`, installed with `provider.use`):
  `POST /oidc/token` and its `OPTIONS` preflight answer 403
  `{ error: 'access_denied', error_description: 'origin not allowed' }` unless `Origin` is
  an issuance origin. This covers both grants: the refresh grant needs an Origin too.
  - It runs before oidc-provider's own client-based CORS check. That check answered a
    foreign Origin with 400 `invalid_request`, let a missing one through, and reflected
    any origin on the preflight (prodlike report ISSUE-04 and ISSUE-06).
  - Discovery, JWKS and revocation are not gated.
- **Tokens:**
  - Access token: ES256 JWT, `typ: at+jwt`, `aud` = the API resource, 600 s.
  - Refresh token: opaque, 12 h, rotated on every use. Reuse revokes the grant.
  - The Grant lives at most `OIDC_SESSION_MAX_SECONDS` (30 days). After that the visitor
    gets a new anonymous session.
- **Storage.** `oidc-redis.adapter.ts` keeps everything under `<prefix>oidc:*`, with the
  provider's TTLs, and a per-grant index of keys so a revocation removes them all. The
  index's expiry is set in the same MULTI as the token (`EXPIRE NX`, then `GT`), so it only
  ever lengthens.
- **One use per refresh token.** `consume` sets `<key>:consumed` with `SET NX` (Lua, with the
  token's TTL), and `find` reads it back as `consumed`. The same refresh token (or code)
  presented to two replicas at once used to pass both; now the second gets `invalid_grant`.
  The grant is not revoked for it (two tabs refreshing together is not theft), but the
  front end must treat `invalid_grant` on refresh as "another tab refreshed": re-read its
  stored tokens, not log out.
- **API guard.** `AccessTokenGuard` verifies locally with `jose` against the public JWKS
  (issuer, audience, `ES256`, `at+jwt`, scope `api:read`) and sets `req.auth`. A route
  marked `@RequireScopes(...)` also needs those scopes: without them, 403
  `insufficient_scope` with `WWW-Authenticate: Bearer error="insufficient_scope"`. The
  guard makes no network or Redis call. The trade-off is that a revoked session's access token works
  until it expires, at most 10 minutes.
- **Keys.** `OIDC_JWKS` holds the private JWK set (required in production). Without it,
  development generates a key per process. To rotate without logging anyone out, put
  the new key first and keep the old one until the longest refresh token has expired.
- **Battle.net login** (`src/auth/bnet/`). The client also has `authorization_code` with PKCE,
  `response_types: ['code']` and `redirect_uris` from `OIDC_REDIRECT_URIS` (exact).
  - The flow:
    1. `/oidc/auth` sends the browser to the interaction, `/auth/bnet/login/:uid`
       (`interactions.url`).
    2. `BattleNetLoginController.start` keeps a nonce for the uid in Redis
       (`<prefix>bnet:login:<uid>`, 1 h). It redirects to `{BNET_OAUTH_BASE_URL}/authorize`
       with `scope=openid wow.profile`, `redirect_uri=BNET_REDIRECT_URI` and
       `state=<uid>.<nonce>`.
    3. `/auth/bnet/callback` finds the interaction by the uid in `state`, not by cookie:
       the interaction cookie is scoped to step 2's path. It spends the nonce (`GETDEL`,
       compared in constant time). It exchanges the code at `/token` (HTTP Basic with
       `BLIZZARD_CLIENT_ID`/`SECRET`) and reads `/userinfo`.
    4. It finishes the interaction with login `bnet:<id>` and a new Grant: `openid` plus
       `api:read account` on the API resource. Consent is implicit. The browser then
       resumes at `/oidc/auth/<uid>`, which needs its own resume cookie, and goes on to
       the front end's callback with the code.
  - **Errors** finish the interaction with an OAuth error, which the front end receives on
    its callback: cancelled or refused at Battle.net, or a nonce mismatch, give
    `access_denied`; a failed exchange gives `server_error`. A `state` naming no live
    interaction is a plain 400 JSON: there is no client to send it to.
  - **Every login goes to Battle.net** (`alwaysLogin` in the provider's interaction
    policy). A session cookie left from an earlier login would otherwise skip it, and no
    fresh Blizzard token would be stored.
  - **Account switch.** When the browser's session belongs to another account, the
    callback destroys that session (`dropOtherAccountSession`). Otherwise oidc-provider
    would show its own "log out first?" page.
  - **Token lifetime.** `expiresWithSession: () => false`: tokens live by their grant, not
    by the browser's session. oidc-provider's default ties code-flow tokens to the session.
  - **Scopes.** The token's scope is `api:read account`; `openid` only shapes the ID token,
    which the front end ignores. The anonymous grant never gets `account`.
  - **Storage.** `BattleNetAccounts` keeps, in Redis (`<prefix>bnet:account:<id>`, TTL
    `OIDC_SESSION_MAX_SECONDS` from the latest login): the BattleTag and the user's Blizzard
    token (24 h, no refresh token). The last character list is apart, in
    `<prefix>bnet:characters:<id>`, so a login and a list stored on two replicas never
    overwrite each other. A login is one MULTI (set the account, renew the list's expiry);
    a list is stored by a Lua script only while the account exists, expiring with it, so a
    list read before a logout cannot bring the account back. `AccountService.find`
    needs none of it: a `bnet:<digits>` subject is a valid account, so a logout on one
    device does not break another device's refresh.
  - **Logout.** Revoking the refresh token fires `grant.revoked`. The provider factory's
    `onAccountLogout` then deletes the account's Redis record, tested in
    `test/bnet-login.spec.ts`.
  - **`GET /session`** adds `battletag` for a `bnet:` subject while the record exists.
  - **`GET /me/characters`** (`AccountCharactersService`; `@RequireScopes('account')`):
    - It reads `profile/user/wow` with the user's token, through `BlizzardHttpService`'s
      `userToken` option (still charged to the budget), for us, eu, kr and tw in parallel.
    - A 403 or 404 is "no WoW account in that region". With a user token, 401 and 403
      count as Blizzard answering, not failing, for health.
    - Characters come back highest level first, then by name. `class` is the slug from
      `playable_class.id`; `faction` and `gender` are lowercase.
    - `guild` (`{ name, realmSlug }`, the guild's own realm, which a guild listing
      takes) is not in the account profile. Each fresh read also reads every character's
      own profile with the app token, 6 at a time (`readGuilds`), and keeps the guild
      with the list. No guild, no profile or a failed read gives null, and the list never
      fails for it. A list stored before this field existed answers `guild: null` until
      its next read. The cost is one Blizzard call per character per fresh list.
    - The list is kept for `BNET_CHARACTERS_CACHE_SECONDS` (600).
    - With the token expired, or any region failing, the answer is the last list with
      `stale: true`, or `[]` with `fetchedAt: null` if there was never one.
    - The login callback reads the list in the background, so the first request is
      usually a cache hit.
    - Each answer crosses the list with Rankwarden (`AccountStandings`, two indexed
      reads, never cached): `pvp` from `characters` in the region's current season
      (region + Blizzard id; every ladder with rating, `previousRating`, rank and record,
      highest first), `mplus` from `mplus_characters` in the current season (region +
      realm + name; score, `previousMythicScore`, best run per dungeon). Each null where
      absent. `accessible: false` when both are null or the player is hidden: the front
      end links nowhere for it.
  - **Account links in Rankwarden.** Every complete fresh list is sent, in the
    background, to Rankwarden's `POST /accounts/characters`
    (`RankwardenSyncClient.linkAccountCharacters`): `{ accountId, characters: [{ region,
    realmSlug, name, characterId }] }`. The list replaces the last one.
    - `accountId` is opaque: `accountLinkIdOf` (`src/auth/bnet/account-link-id.ts`),
      HMAC-SHA256 of `bnet:<id>` under `ACCOUNT_LINK_SECRET`, base64url, 22 characters.
      The leaderboards may show it to group a player's characters; the Battle.net id
      never leaves Soulseeker. The user's own routes keep the real id (`subject`).
    - Never rotate `ACCOUNT_LINK_SECRET`; `create-secrets.sh` generates it once and keeps
      it. Required in production; empty elsewhere sends no links (a warning per list).
    - A list missing a failed region is never sent, since it would unlink that region.
    - Rankwarden keeps the links in `account_links` and stamps `accountId` on
      `characters` (by region + `characterId`) and `mplus_characters` (by region + realm
      + name). Its body schema (`src/account-link/dto/account-characters.dto.ts` there) is
      kept identical to `src/rankwarden/dto/account-characters.dto.ts`: a 400 means they
      have drifted.
  - **Not done.** China, moving an anonymous session over to the account, and any stored
    user data.
- **What it does not do.** A public client cannot keep a secret, so anonymous tokens
  slow scraping and make it traceable per session; they do not prevent it. The
  per-IP and per-session limits and Turnstile are what set the cost.

## 5. MongoDB (read-only)

- Rankwarden's database, as `rankwarden_backend`. `readPreference: primaryPreferred`.
- Entities in `src/characters/entities/` mirror Rankwarden's document shapes.
- Reader rules from the Rankwarden handbook that bite:
  - Filter every query on season and region.
  - `ratings.<bracket>` queries need `{ $gt: 0 }`. Prefer the flat `*_ratings`
    collections for boards.
  - Paginate with a rating cursor, never `skip`.
  - Per-ladder hero talents come from `profile.talentLoadouts`.
  - PvP ↔ M+ characters join on region + realmSlug + lowercased name, never on an id.
  - Skip `mplus_runs` that carry `missedSince`.
  - Compare `mythicScore` only between characters with the same `dungeonsCovered`.
  - `2030-01-01` is the placeholder "still running" end date.

## 6. Search suggestions

`GET /search/suggestions?type=pvp|pve&q=<letters>` (`src/search/`):

- **Input.** `type` is case-insensitive. `q` is folded with spirit-link's `searchNameOf`
  (from `@denipetrov/spirit-link/search`), the function Rankwarden stores `searchName`
  with, and must then be at least 2 characters. Use the shared function, never a local
  copy, or some names stop being found.
- **Query.** It is `{ searchName: { $regex: '^' + escapeRegex(prefix) } }`: anchored, with
  no `i` flag, so MongoDB answers it as an index range.
- **Index hint.** Each query is pinned with `hint` to `character_search`,
  `mplus_character_search` or `guild_search` (`Indexes` in `collections.ts`). Without
  it, the current-season `$or` next to it would draw the planner to the season indexes.
  On the local data a search reads 4 keys and takes 0 ms.
- **What is searched.**
  - PvP: `characters` of the current season per region (`season_state`, cached 60 s in
    memory).
  - PvE: `mplus_characters` of the current season per region (`mplus_season_state`),
    and `guilds`.
  - At most 100 per list, in `searchName` order.
- **Results.**
  - Mythic+ characters have no hero talents, so `heroTalents` is always null for them.
  - PvP characters carry `profileStatus` (see Profile status); Mythic+ ones null.
  - PvP characters Rankwarden has not enriched yet answer null for class, spec, race
    and realm name.
  - Faction is lowercased for both.
  - Guilds carry `id` (Raider.io's, what `/pve/favorites` takes), `faction` (lowercase, as
    on characters; null when not stored) and `logo`: Raider.io's image URL as Rankwarden stores it on `guilds`
    (`https://cdn.raiderio.net/images/...`), null when it has none. It is the same field
    `GuildRefs` gives the raid and boss boards.
- **Cache.** Whole answers are cached in Redis per type and prefix for
  `SEARCH_CACHE_TTL_SECONDS` (60).

## 7. Endpoints

One subsection per route or service, PvP first, then PvE. Each gives the parameters, the
reads, the shape, the cache and the errors.

### PvP seasons and title cutoffs

`PvpSeasonsService` (`src/pvp/seasons/`) is what the leaderboard endpoint reads for season
detail and the cutoff of the ladder it shows, and what `GET /pvp/seasons` lists.

- **`GET /pvp/seasons`** (`pvp-seasons.controller.ts`, no parameters): `{ seasons }`,
  newest first, one entry per Blizzard season id (shared by every region):
  `{ seasonId, name, current, brackets, regions }`. `regions.<us|eu|kr|tw>` is
  `{ startsAt, endsAt, current, final, rewardsFetchedAt, brackets, cutoffs: { '3v3', rbg } }`,
  regions in that order, a region without a record absent.
  - `brackets`: the ladder families (`2v2`, `3v3`, `rbg`, `shuffle`, `blitz`, in that
    order) with at least one rated character, per region and their union per season. Read
    with each load (`withBrackets`): per region-season and family one `findOne` on an index
    prefix, `archive_board` (`bracket` exact, or `^shuffle-` / `^blitz-`) for a `final`
    season, the live ratings' `board_order` otherwise; ~300 single-key reads. On 16
    December 2026: Shuffle from 34, Blitz from 38 (Rankwarden archived none for 33 and 37,
    though Blizzard listed the ladders); KR has no RBG in 37.
  - `name` is the first non-null across regions; Blizzard left 40, 37 and 33 and older
    unnamed, so it is null there.
  - Seasons before 27 are not listed: Rankwarden marks them `unarchivable` (Blizzard does
    not serve them) and keeps them only for `/pvp/season-rewards`. The first is 27.
  - `current` at the top is "live in any region"; `final` is per region (archived).
  - Only the 3v3 and RBG cutoffs (`Cutoff`, same shape as the leaderboard's). The ~120
    per-spec Shuffle and Blitz cutoffs per season would make the list ~0.5 MB: they are
    on `/pvp/cutoffs` and the leaderboard.
  - Built by `listOf` (`pvp-season.mapper.ts`) and cached as `pvp:v2:season-list` with the
    other season keys, in the same transaction and TTL.

- **Methods.**
  - `season(region, id)`, `currentSeason(region)`, `seasons(region)` (newest first, no
    cutoffs).
  - Batched, one index read and one `MGET`: `currentSeasonsOf(regions)` (the world boards:
    cutoffs, tier list, hero talents) and `regionSeasons(region)`, every season with its
    cutoffs (the PvP character page's history). A season gone from Redis reloads them all,
    as `season` does.
  - `cutoff(region, id, bracket)`, by the ladder name: `3v3`, `rbg`, `shuffle-mage-fire`.
- **Where the data comes from.** Rankwarden's `season_state` (the live season, with its
  moving `rewards`) and `archive_seasons` (finished seasons, with final `rewards`), less
  the `unarchivable` ones, which have no ladder: every consumer (leaderboard, cutoffs, tier
  list, hero talents, character) then answers 404 for them. A
  season in both, because it ended and was archived but not yet replaced, is taken from
  the archive and still marked `current`.
- **New ladders are logged.** A `rewards` bracket `parseBracket` does not read (the
  `shuffle-overall` / `blitz-overall` aggregates aside) is left out of the cutoffs and
  named at warn on each load (`unknownBrackets`), as it needs this service and Rankwarden.
- **Cache.**
  - One Redis entry per region and season, `pvp:v2:season:<region>:<id>` (~15–23 KB), plus
    an index `pvp:v2:seasons` and the `/pvp/seasons` answer `pvp:v2:season-list`. The
    `v2` (`brackets`) changes with the shape, so a replica never reads an older one's.
  - All are written in one transaction with `PVP_SEASONS_CACHE_TTL_SECONDS` (3600), so
    they expire together.
  - A miss reads both collections whole (~64 documents, ~40 ms) and refills every
    entry. There is a single flight per replica.
  - The index tells "not cached" from "no such season", so unknown season ids never
    reach MongoDB.
  - **A rollover reloads it before the hour is up.** `CurrentSeasons` (60 s) moves search,
    favorites, alts and `hasPvPData` to a new season at once. So when a region's live
    season in `season_state` is not the index's `current` one, `seasons()`, `list()` and
    `season()` reload everything first, at most once a minute per replica
    (`PVP_SEASONS_RELOAD_COOLDOWN_MS`). A failed or throttled reload answers the old index.
    A season id a caller asks for triggers it only when it is a region's live season.
    Without this, the new season was a 404 and cutoffs, tier lists and hero talents
    stayed on the old one for up to an hour. Tested in `test/season-rollover.spec.ts`.
- **Shape.**
  - `cutoffs['2v2' | '3v3' | 'rbg']`.
  - `specCutoffs.shuffle | blitz['<class>-<spec>']`, keyed by the ladder name without its
    family.
  - Each cutoff is `{ rating, title, achievementId, factions }`.
- **Traps in the data.**
  - **2v2 never has a cutoff**: it awards no title, so it is always null.
  - **Factions.** RBG and Blitz always list Alliance and Horde (different titles, so far
    the same rating), and `factions` holds both. Up to season 33, 3v3 and RBG cutoffs
    really differ per faction (US s28 3v3: 3071 / 2953). Then `rating` is null and the
    front end must show `factions`.
  - **Gaps.** Solo Shuffle has cutoffs from season 34, Blitz from season 38, and TW
    season 37 has no rewards at all. A missing ladder is null, or absent from
    `specCutoffs`.
  - **Live cutoffs move** until the season ends; `final: false` marks them.

### PvP `world`

Every PvP endpoint that takes `region` (the leaderboard, title cutoffs, spec
representation with its history, and the tier list) also takes `region=world`: every
region together, as the Mythic+ and raid endpoints already do. The schema is
`pvpBoardSchema` (`src/pvp/world.ts`). `region` stays required, and `regionsOf(board)` lists
the regions a board covers. The character page is one character, so it has none.

- **One season everywhere.** Blizzard's PvP season ids are global (42 in every region), so
  a world board is the same season across regions: `region: { $in: [...] }` on Rankwarden's
  indexes, which lead with season then region. MongoDB merges the regions' ranges in rating
  order, with no in-memory sort.
- **Leaderboard.** The season is looked up per region, and a region without it is left out.
  At a rollover (live in one region, archived in another) the live regions form the board.
  - Rows are enriched per region (`BoardEnricher.entriesAcross`): character ids are unique
    only within a region.
  - Every entry now carries `region`, on single-region boards too. `inTitleRange` uses the
    entry's own region's cutoff.
  - The board's `cutoff` is null on `world`, and `regionCutoffs` gives each region's.
  - Archived rows are projected with their `region` for the same reason. Without it, a
    world archive judged no row in range.
- **Cutoffs.** Blizzard sets them per region (3v3: US 2954, EU 2982), so there is no world
  cutoff. Each region is counted against its own and the counts summed: Shuffle total
  1,196 = 464 + 458 + 151 + 123.
  - `cutoff` is null, and `regionCutoffs` (3v3/RBG) or each spec's `regionCutoffs`
    (Shuffle/Blitz) give each region's.
  - The class + spec list merges every region's qualifying characters by rating.
  - `final` means final in every region. `rewardsFetchedAt` is the oldest region's read.
  - A region without cutoffs yet is left out; only none at all is a 404. The regions used
    are those on the newest season.
- **Spec representation.** Rankwarden writes snapshots per region only, so a world day is
  that day's regional snapshots added up (`combineSnapshots`, `representation/combine.ts`,
  unit-tested).
  - `total`, `classified`, each spec's `count` and `heroTalentsClassified`, and each hero
    talent tree's `count` are summed, and the shares are worked out again from the sums,
    never averaged. Real data: 32,863 = 14,440 + 17,686 + 441 + 296, and the shares sum
    to 1.
  - Per region, a rollover day keeps the newer season. `computedAt` is the latest region's.
  - `regions` (now on every answer, and on each history day) lists the regions in it.
  - `latest` is the newest day any region has, combining the regions that have it.
    `availableDates` lists a day once if any region has classified specs on it.
- **Tier list.** Both reads run across every region on the current season: the top 5,000
  of all of them merged by rating, and every row at or above 1500. ~175 ms uncached for
  world Shuffle.
- Tests: `test/pvp-world.spec.ts`, with EU and US fixtures sharing a character id.

### The spec table

Every class and spec this service knows, in `src/pvp/specs.ts`: what validation, the role
filters, the tier lists, hero talents and every id ↔ slug lookup read. Kept in step with
Blizzard at runtime, so a class or spec Blizzard adds needs no deploy.

- **Shape.** Classes `{ id, slug, name }` and specs `{ id, slug, name, classId, class,
  role }`. Slugs are the English name in lowercase letters (`slugOfName`: `Death Knight` →
  `deathknight`, `Beast Mastery` → `beastmastery`), as Rankwarden spells them.
- **Seed.** spirit-link's `SPECIALIZATIONS` (13 classes, 40 specs): the table until
  Blizzard's is read, and its floor. `useSpecTable` lays Blizzard's over it by id, so the
  table never shrinks below spirit-link's.
- **Reading it.** Functions, never constants, so a caller always sees the current table:
  `classSlugs()`, `isClass()`, `specsOf(class)`, `allSpecs()`, `classSlugOf(id)`,
  `specSlugOf(id)`, `classIdOf(slug)`, `specIdOf(class, spec)`, `specOf(class, spec)`,
  `specByNames(className, specName)` (Raider.io's English names, for `/pve/character`).
  The query schemas use `classSchema` (`src/pvp/class.schema.ts`), a check against the
  table when the request arrives ("is not a known class"); Swagger lists the classes
  known at start.
- **`SpecsJob`** (`src/specs/specs.job.ts`, in `SpecsModule`).
  - Each replica, at start-up and every `SPECS_RETRY_SECONDS` (an hour), takes the table
    from Redis (`ss:cache:game:specs`, 30 days) and runs a pass unless one finished within
    `SPECS_REFRESH_SECONDS` (`ss:job:specs:done`). One replica runs it, holding
    `ss:job:specs:lock` (10 min). A failed pass stamps nothing and leaves the stored table
    alone. Both jobs use `DailyPass` (`src/redis/daily-pass.ts`).
  - A pass reads Blizzard's class and spec indexes (`BLIZZARD_PATH_PLAYABLE_CLASSES`,
    `…_SPECIALIZATIONS`), then every spec's record (`BLIZZARD_PATH_PLAYABLE_SPECIALIZATION`:
    class, role, hero talent trees), four at a time. A spec counts only with a class
    Blizzard lists; its class and role are the record's.
  - **Hero trees are cleaned** (`playableHeroTrees`): Blizzard's records carry placeholders
    named `… [DNT]` (druid 9–12) and every shaman tree three times (Totemic 54/71/74,
    Stormbringer 55/70/73, Farseer 56/72/75). Placeholders go; of a name listed twice the
    lowest id stays, the one characters carry. Every spec then has exactly 2, 80 in all
    (41 distinct ids, as on Rankwarden's characters).
  - **Icons**: every class's and released spec's media
    (`BLIZZARD_PATH_PLAYABLE_CLASS_MEDIA`, `…_SPECIALIZATION_MEDIA`; class media has one
    asset and no `key`), null on a 404. **Colours** are not in Blizzard's API: a hand table,
    `src/specs/class-colors.ts`, by class id; a class added since is `color: null`.
  - **PvP tiers**: the tier index (`BLIZZARD_PATH_PVP_TIERS`) and every tier's record
    (`BLIZZARD_PATH_PVP_TIER`: bracket type, rating band, localized name). Types map to the
    families (`ARENA_2v2` → `2v2`, `BATTLEGROUNDS` → `rbg`, …); an unknown type is logged
    and left out. `max_rating` 0 (the top tier) is `maxRating: null`.
  - On 16 December 2026: 219 requests, ~15 s, 13 classes and 40 specs, the same as
    spirit-link (names too), 31 races, 12 expansions, 45 PvP tiers (9 per family). Blizzard also lists Witch, Slayer and
    Inquisitor (1496–1498) but answers 404 for their records: not released, so not taken,
    and asked again each pass until they are.
  - **Races, in the same pass.** Blizzard's race index (`BLIZZARD_PATH_PLAYABLE_RACES`),
    then every race's record (`BLIZZARD_PATH_PLAYABLE_RACE`: faction, allied race, classes;
    unreleased classes, 14 and 15 today, dropped). A name the hand list in
    `src/characters/races.ts` lacks takes its id; one Blizzard lists twice (as Pandaren,
    Dracthyr, Earthen) is split by faction (neutral skipped, warn if not split). Stored as
    `ss:cache:game:races` (30 days) and applied with `useRaceIds`; the hand list always
    wins. On 16 December 2026 all 31 of Blizzard's races are in the hand list.
  - **Expansions, in the same pass.** The encounter journal's tiers
    (`BLIZZARD_PATH_JOURNAL_EXPANSIONS`), each tier's instances (`…_JOURNAL_EXPANSION`)
    and instances' home tier (`…_JOURNAL_INSTANCE`). "Current Season" (505) is a tier
    but no expansion: it lists 17 instances, 16 of them other tiers' too, so neither its
    name nor "all shared" tells it apart. A tier is kept when one of its instances names
    it as its expansion (least-shared instances asked first, so a real tier costs one
    request); a tier with no instances yet (just announced) is kept. Kept tiers in journal
    id order are numbered from 0: `expansionId` as Raider.io and Rankwarden have it
    (Midnight 516 → 11). The journal lists tiers out of order: never number by list order.
  - **`PlayableData`** (`src/specs/playable-data.ts`): class and spec names in every
    language and their icons, each spec's hero trees, the races, the expansions and the PvP
    tiers, stored as `ss:cache:game:playable:v2` (30 days; the version changes with the
    shape) and loaded into memory with the spec table (`usePlayableData`), hourly on every
    replica.
  - **Routes** (`PlayableController`, token, `?locale=` as on `/i18n/names`, answered from
    memory, never cached in Redis):
    - `GET /classes-and-specs`: the spec table itself, so exactly what validation
      accepts, by class, each with `color` and `iconUrl`; each spec with `role`, `subRole`
      (`rolesOf`), `iconUrl` and `heroTalents` (`{ id, name }`, by id). Before the first
      pass: English names, null icons, empty hero trees, `builtAt: null`. ~11 KB.
    - `GET /races`: every race by id (`raceId`), with `faction` (`alliance`, `horde`,
      `neutral`), `isAlliedRace` and `classIds`. 503 before the first pass.
    - `GET /expansions`: `{ id, journalId, name }`, newest first. 503 before the first
      pass. Names are the journal's, with `EXPANSION_NAME_CORRECTIONS` where Blizzard's
      own data elsewhere differs: 1 is "The Burning Crusade" (the journal drops "The") in
      every European locale; 0 is "Classico" in it_IT (journal: "Classiche") and
      "Classic" in es_ES (journal: "World of Warcraft"). European locales, Russian
      included, keep the English titles on purpose, as the game does (achievement
      category "Подземелья Legion"); zh_TW 艾澤拉斯 for Classic is Blizzard's own, kept.
    - `GET /pvp/tiers`: `{ brackets: { 2v2, 3v3, rbg, shuffle, blitz } }`, each family's
      tiers lowest first, `{ id, name, minRating, maxRating }`. Bands overlap by 25 as
      Blizzard lists them (Combatant I 975–1200, Combatant II 1175–1400). 503 before the
      first pass. ~3 KB.
  - `SPECS_ENABLED=false` (the tests) keeps spirit-link's list and the hand-kept races.
- **What Blizzard cannot give: melee and ranged.** Its record has a role (tank, healer,
  damage) but no sub-role. A damage spec spirit-link lacks matches `role=dps` but neither
  `subRole`, and each pass logs it at warn until a spirit-link release lists it.
- **Gaps that remain.** A PvP role modifier for a new role mix needs
  `tier-list.modifiers.ts` (a new bracket gets 1, and needs code and Rankwarden anyway).
- **Tests.** `src/pvp/specs.spec.ts`, `src/pvp/roles.spec.ts` (a new damage spec without a
  sub-role) and `test/specs.spec.ts` (a new class accepted by the filters after a pass,
  new races split by faction, one replica asking Blizzard, a failed pass).

### PvP talents, items and spells

- **`PvpTalentsJob`** (`src/specs/pvp-talents.job.ts`): every PvP talent's name in every
  language and its icon, as one Redis value (`ss:cache:game:pvp-talents:v1`), loaded into
  memory on each replica (`usePvpTalentData`). Scheduled as `SpecsJob` (`DailyPass`,
  `SPECS_*`). The index names the talents; a record per talent gives its spell, a media
  request per spell its icon: ~660 requests, 407 talents, 247 spells, all with an icon.
  - `iconUrl` is on every `pvpTalents[]` of `/pvp/leaderboard` and `/pvp/cutoffs`, and on
    each `pvpTalentSlots[]` of `/pvp/character`; null before the first pass. `locale` on the
    first two names the talents. Names and icons are added as an answer is served, so
    neither is in the cache or its key.
- **`GET /items-and-spells?items=&spells=&locale=`** (`src/specs/items-and-spells.*`): up to
  60 ids together, `{ locale, items, spells, complete }`, each `{ id, name, iconUrl }` in the
  order asked. One Redis value per id holds every language for `ITEMS_AND_SPELLS_TTL_SECONDS`
  (14 days). An id Blizzard does not have answers null for both and is kept a day.
  - At most `ITEMS_AND_SPELLS_LOOKUPS_PER_HOUR` (3000) ids an hour are looked up, over every
    caller, so it cannot spend the character pages' budget. An id not read (that ceiling, or
    Blizzard failing) is left out and `complete` is false: ask again later.
  - **Blizzard lacks many spells**: embellishment effects (1283697) and PvP talent spells
    (198144) are 404 there. Take those from the fields that carry them.
- **Embellishments** (`src/characters/embellishment.ts`): bonus id 8960 marks an embellished
  piece in every language. `/pvp/character` gives each item `embellishment: { spellId, name }
  | null`, from Blizzard's equipment, in the page's language. `/pve/character` gives it on
  each gear item, named in English: Raider.io says which piece, and one Blizzard equipment
  request (only for a character wearing one) says which effect. Both fields are null when
  Blizzard failed or shows another piece worn; the page never fails for it.
- **Tests.** `test/items-and-spells.spec.ts`, `src/characters/embellishment.spec.ts`.

### Guild logos

Every guild `logo` (raid and boss boards, favorites, search, and `guild.logo` on the `/pve/guild` summary) is a copy of Raider.io's, at most
128 px, WebP, served by `GET /guild-logos/<id>.webp`; null when Raider.io's CDN does not have
it. Until the first pass, and for a logo added since, it is the original address.

- **Why.** On 19 December 2026 the 10,800 guilds had 56 distinct addresses. 40 answered
  403, 404 or 410, and some of the others were over 2 MB. All the copies take ~160 KB of Redis.
- **Job.** `GuildLogosJob` (`src/guild-logos/`), a `DailyPass` fingerprinted by the addresses,
  so a new one is read within the hour. Only `GUILD_LOGO_HOSTS` (and subdomains) are asked,
  redirects are refused, 10 MB and 4096 × 4096 are the most it reads. 403, 404 and 410 store
  null; any other failure keeps the last copy and leaves the pass due. Two at a time: the
  process peaked ~50 MB above its resting size.
- **Image route.** Public, as an `<img>` sends no token; `immutable` for a year, since the id
  is the hash of the bytes; `Cross-Origin-Resource-Policy: cross-origin`.
- **`sharp`** is a native dependency: the lock file must keep its `linuxmusl` build, or the
  Alpine image fails to start.
- **Tests.** `test/guild-logos.spec.ts`. The harness sets `GUILD_LOGOS_ENABLED=false`.

### Site values

`GET /site-values` (`src/site-values/`) gives the front end the values it would otherwise copy,
read from the constants the validation uses: `lfg` (capacities, listing, window and text
limits, raid sizes, key levels, ratings), `representationRatings` (the snapshot ratings) and
`mplusArchive` (runs kept per board). Add a value here rather than repeating it in Farseer.
Not here: the Gladiator row thresholds, which are Farseer's own configuration.

### Role and sub-role filters

`/pvp/leaderboard`, `/pvp/cutoffs` and `/pve/mplus-leaderboard` take `role` (`tank`,
`healer`, `dps`) and `subRole` (`melee`, `ranged`). Everything shared is in
`src/pvp/roles.ts`; its unit tests are `src/pvp/roles.spec.ts`.

- **Source.** `rolesOf(class, spec)`: the role from the spec table (Blizzard's), the
  `subRole` from spirit-link's `SPECIALIZATIONS` by Blizzard spec id (null for tanks and
  healers, and for a damage spec spirit-link does not list yet). See The spec table.
- **Counts:** 6 tanks, 7 healers, 13 melee, 14 ranged (27 dps).
- **`specsMatching({ class, role, subRole })`** gives the class and spec pairs a filter
  names. Always use it: pairs, never spec names. Frost is melee for a death knight and
  ranged for a mage; Holy, Restoration and Protection each belong to two classes.
- **Schemas.** `roleSchema` and `subRoleSchema` are the query fields.
  `checkRoleFilters(query, ctx)` adds the shared 400s, on every class and spec filter
  (`/pvp/leaderboard`, `/pvp/cutoffs`, `/pve/mplus-leaderboard`):
  - a `spec` that is not one of its `class`'s ("is not a deathknight spec"), by `isSpecOf`
    on the live table: a spec belongs to the class Blizzard's spec record names. A spec
    ladder name (`shuffle-deathknight-discipline`) gets the same check, as a `bracket` 400;
  - a `subRole` with `role` other than `dps` ("is only for role dps");
  - a role with `spec` ("cannot be combined with spec");
  - a `class` with no spec of the role ("has no tank spec").
  - `subRole` alone means dps.
- **Answers** echo `role` and `subRole`, null when not given.
- **Query shapes, measured on the local data (2026-11-19).**
  - PvP rows: `$or` of `{ class, spec }` pairs. Each branch walks `spec_board`, and MongoDB
    merges them in rating order (SORT_MERGE), reading index keys only. US Shuffle melee:
    ~28 ms 5,000 deep, count ~10 ms.
  - `class $in` × `spec $in` was rejected: the planner sometimes took `class_board` and
    fetched ~9,300 documents for a 5,000-deep page, and the count took ~120 ms.
  - M+: `profile.specId $in` on the spec board (`mplus_spec_board` /
    `_region_board`), also a SORT_MERGE. World melee: ~20 ms 20,000 deep, count ~7 ms.

### Blizzard ids beside names

Wherever an answer names a class, spec, race or hero talent tree, it carries Blizzard's id
beside it, so the front end keys everything on one id (added 2026-11-19).

- **Helpers.** `classIdOf(slug)` and `specIdOf(classSlug, specSlug)` (`src/pvp/specs.ts`),
  from the spec table. Use them wherever a response is built from slugs.
- **PvP entries** (leaderboard, cutoff characters, `currentEntry` in
  `leaderboard.mapper.ts`): `classId` and `specId` from the slugs. `raceId` comes from
  `profile.race.id`, and `heroTalentId` from the same tree as `heroTalents`
  (`heroTalentTreeFor`: the ladder's spec loadout on Shuffle and Blitz, else the active
  tree). `BoardEnricher` projects whole `{ id, name }` objects for these. Archived rows have
  none of them.
- **Per-spec lists.** Cutoff counts, both tier lists (`TierListSpec`), hero talents (per
  class and per spec) and PvP spec representation all get `classId`/`specId`.
  - The representation ids are added on the way out (`withIds` in
    `representation.service.ts`); Rankwarden does not store them.
  - Unenriched cutoff entries answer null.
- **Search.** The PvP suggestion reads `profile.{class,spec,heroTalentTree,race}.id`; the
  M+ one reads `profile.classId/specId/raceId`. `heroTalentId` is always null for M+.
- **`/pve/character`.** Raider.io gives names only. These are worked out per answer in
  `responseOf`, so cached pages carry them too:
  - `classId` and `activeSpecId` come from the spec table (`specByNames`), by class and
    spec name together.
  - `raceId` comes from `raceIdOf(name, faction)` in `src/characters/races.ts`. Pandaren
    (25/26), Dracthyr (52/70), Earthen (85/84) and Haranir (86/91) are split by faction
    (alliance/horde), as Rankwarden's data showed. A race Blizzard adds is taken by
    `SpecsJob` (see "The spec table").
  - `heroTalents` and `heroTalentId` (whole page only) come from
    `talentLoadout.active_hero_tree`. Raider.io's hero tree ids are Blizzard's: Farseer is
    56 in both, checked against Rankwarden's stored trees.
- **Already there:** `/pvp/character` (Blizzard's `{ id, name }` objects), and the M+
  leaderboard profile, runs, compositions and `/pve/spec-representation`, which keep
  Rankwarden's stored ids.

### Profile status: `profileStatus`

Rankwarden records on each PvP character (`characters.profileStatus`) how its last read of
the Blizzard profile went: `ok`; `missing` (Blizzard answered 404: the character was
deleted, renamed, moved, or has not logged in for a long time); `unparseable` (an answer
Rankwarden could not read). Null before Rankwarden first asked. The front end marks the
character when it is not `ok`.

- **Where.** Every live PvP character Soulseeker answers from `characters`:
  `/pvp/leaderboard` and the `/pvp/cutoffs` character lists (`BoardEnricher`),
  `/search/suggestions?type=pvp`, `alts` on `/pvp/character`, `/pvp/favorites`, and each
  character's `pvp` on `/me/characters`. Typed `ProfileStatus` (`character.entity.ts`).
- **Where not.** Archived PvP rows (the archive keeps no profile); Mythic+ characters, which
  Rankwarden keeps no such record for (`null` on PvE suggestions); `/pvp/character` itself,
  which reads Blizzard live and answers 404 for a missing profile.
- **On real data** (21 December 2026, current seasons): 7,956 of 285,520 characters
  `missing` (2.8% in us, 2.5% in eu, 5.7% in kr, 8.0% in tw), none `unparseable`, none
  unchecked.

### Account links: `accountId` and `alts`

Rankwarden stamps `accountId` on `characters` and `mplus_characters` from the lists
Soulseeker sends after a Battle.net login (see §4). It is the opaque HMAC, never the
Battle.net id, so it is shown as is.

- **`accountId` on every live character row**: `/pvp/leaderboard` and `/pvp/cutoffs`
  (through `BoardEnricher`), `/pve/mplus-leaderboard`, and `/search/suggestions`. Null
  when linked to none. Not on archived rows: the archive has no account. Cache keys
  moved to `pvp:board:v2`, `pve:mplus-board:v2` and `search:v2`.
- **Character pages**: `accountId`, and `alts` only when it is set (`AccountAlts`,
  `src/characters/account-alts.service.ts`). Read on every answer, never cached:
  - `/pvp/character`: `accountId` from the same `character_identity` read as rank and
    `previousRating`. `alts`: every character of the account in `characters`, in each
    region's current season, hinted `character_account`, enough for an alts table: profile
    (class, active spec, hero tree, race, gender, level, `lastLoginAt`) and `brackets`,
    every ladder with `family`, the spec ladder's `class`/`spec`/`specId`, rating,
    `previousRating`, rank, played/won/lost (rounds on Shuffle and Blitz spec ladders, as
    synced) and `fetchedAt`; by family (2v2, 3v3, RBG, Shuffle, Blitz), best first within
    one; a 0 rating is no ladder.
  - `/pve/character`, whole page only (as `previousMythicScore`): `accountId` from the
    character's `mplus_characters` document in the region's current season (null when it
    is not on the board). `alts`: every character of the account on a current board,
    hinted `mplus_character_account`, with score, previous score, `dungeonsCovered`,
    Rankwarden's `profile` and `dungeonRuns`.
  - Both include the page's own character, first, flagged `current: true` (the front end
    highlights it); then best rating or score. Hidden players (`hidden` and the hidden
    list) and past seasons are left out. A failed read is logged and leaves the page
    without them.

### PvP leaderboard

`GET /pvp/leaderboard?region=&seasonId=&bracket=[&class=&spec=][&role=&subRole=][&page=&pageSize=][&locale=]`
(`src/pvp/leaderboard/`). The parameters:

- `bracket` is a family (`2v2`, `3v3`, `rbg`, `shuffle`, `blitz`) or one spec ladder by
  name (`shuffle-mage-fire`, the same as `bracket=shuffle&class=mage&spec=fire`).
- `class` and `spec` are slugs; `spec` needs `class`.
- `role` and `subRole` (above): with or without `class`, never with `spec` or a spec ladder
  name.
- `page` is 1-based; `pageSize` defaults to 50, at most 100, and no page may start past
  row 200,000.

How it reads each kind of season:

- **Current season** (`season.current`):
  - Rows come from the family's `*_ratings` collection, `rating` descending, through
    Rankwarden's `board_order`, `class_board` or `spec_board` index.
  - One batch read of `characters` (by season, region and `$in` ids) adds the name,
    realm, faction and `brackets[<row.bracket>]` (rank, played, won, lost). It also adds
    the profile: class, spec, gender, level, race, hero talents and `profileStatus`.
  - Hero talents come from the spec loadout on spec ladders, and from the active tree
    on 2v2, 3v3 and RBG.
  - `realmName` (`profile.realmName`) and `talentLoadouts`: every stored loadout as
    `{ spec (slug), specId, heroTalents, heroTalentId, talentLoadoutCode }`, `[]` before
    enrichment. They cost ~3 loadouts and ~300 characters of codes per character, ~15 KB a
    50-row page before compression (season 42, 2026-11-26). `BoardEnricher` projects the
    loadouts whole. The cutoff character lists get them too, through the same enricher.
  - Each loadout also carries `pvpTalents`, `[{ slot, id, name, spellId }]` in slot order,
    stored by Rankwarden since 2b07fb8 (2026-11-27). It is `[]` on documents whose specs
    Rankwarden last fetched before then. The `id` differs by spec for one talent (Smoke Bomb
    is 1209 for Subtlety and 3480 for Assassination), so group by `spellId`.
- **Archived season**:
  - Rows come from `archive_entries`, which carry everything inline and have no
    profile fields; those keys are absent, not null.
  - One archived ladder at a time, through `archive_board`. 2v2, 3v3 and RBG take no
    class or spec (400 if given).
  - Shuffle and Blitz are archived per spec only, so they must name both `class` and
    `spec`, which picks that spec's ladder. A whole-family board or a class alone is 400.
    The front end never asks for either.

The response and its fields:

- **`inTitleRange`** is `rating >= cutoff` of the row's own ladder (`cutoffOf(season,
  row.bracket)`). Where the cutoffs differ by faction, the character's faction decides.
  With no cutoff (2v2, no rewards recorded) it is false. The board-level `cutoff` is
  null for 2v2 and for a board mixing several specs.
- **`previousRating`** (current season only, like the profile fields) is
  `characters.brackets.<row.bracket>.previousRating`, which the enricher's batch read
  already fetches. It is Rankwarden's rating from before its latest write, equal to
  `rating` when nothing moved, and null on a character's first appearance on the ladder
  or with no character document. Archived rows have no such field (`archive_entries`
  stores none), so the key is absent there. The cutoff endpoint's `characters` list
  carries it too, through the same `BoardEnricher`.
- **`rank`** is Blizzard's rank on the row's ladder. On a live all-specs Shuffle or Blitz
  board it is the rank within that spec, not the position. The front end orders by
  `rating` and numbers such a board itself.
- **Paging** uses skip and limit, which read only index keys: 100,000 deep costs ~40 ms
  on the largest board (Shuffle, ~120,000 rows). `total` is a `countDocuments` on the
  same filter, and `totalPages` comes with it.
- **Cache.** Whole pages are cached in Redis for `LEADERBOARD_CACHE_TTL_SECONDS` (60).
- **Enrichment gaps.** On 2v2, 3v3 and RBG, rows only have a class once Rankwarden has
  enriched the character. A class filter there leaves the others out, and today every
  EU 3v3 row is unenriched, so `class=` returns nothing for EU. The same holds for a role.
- **Role.**
  - Live boards filter on the role's exact pairs (`$or`, see above).
  - Archived Shuffle and Blitz are stored per spec ladder, so a role there reads
    `bracket: { $in: [<family>-<class>-<spec>, …] }` through `archive_board`, merged by
    rating. An archived spec family now needs class and spec, or a role.
  - Archived 2v2, 3v3 and RBG have no class at all: a role there is 400.
  - `cutoff` is null on a role board (several specs, each with its own); every entry's
    `inTitleRange` still uses its own ladder.
  - Real data (US Shuffle, season 42): 121,300 rows, 30,729 healers, 45,181 melee,
    44,030 ranged.
  - The cache key carries `role` and `subRole`.

### PvP title cutoffs

`GET /pvp/cutoffs?region=&bracket=` (`src/pvp/cutoffs/`) returns the current season's
title cutoffs for one ladder family, and how many characters of each spec are at or above
them.

- **`bracket`** is `3v3`, `rbg`, `shuffle` or `blitz`. 2v2 awards no title and is a 400.
- **Cutoffs** come from the cached current season (`PvpSeasonsService.currentSeason`:
  Rankwarden's `season_state`, or the archive once the season is final). `seasonName`,
  `final` and `rewardsFetchedAt` come with them.
- **Counts** are read live, not cached. `rating >= cutoff` is a short index range, and a
  whole Shuffle answer reads ~600 index keys in ~45 ms.
  - **3v3 and RBG:** one cutoff, the top-level `cutoff`. The qualifying rows are grouped
    by the rows' `class` and `spec`, the active spec. Characters Rankwarden has not
    enriched are one entry with a null class and spec. Every EU 3v3 row is in that entry
    today.
  - **Shuffle and Blitz:** a cutoff per spec ladder, set on each `specs[]` entry with its
    title. There is one `countDocuments` per spec through `spec_board` (season, region,
    class, spec, rating), all run together. A single `$or` aggregation over the 40 specs
    was tried and scanned the whole region (125k keys, ~240 ms).
  - A spec with a cutoff but nobody in range answers `count: 0`.
- **Faction-split cutoffs.** Where these differ by faction (3v3 and RBG up to season 33,
  never a live season since), the count uses the lower one: rating rows carry no faction.
- **404** when the region has no current season, or no cutoffs recorded for the bracket
  yet (early in a season, before Rankwarden has read them).
- **With `role` or `subRole`**, the counts only:
  - Only the specs of that role are listed, and `total` is theirs.
  - `class` may come with a role (not alone), to narrow to that class's specs of it.
  - On 3v3 and RBG the not-enriched entry (null class and spec) is left out: its role is
    unknown.
  - On Shuffle and Blitz only the role's spec ladders are counted. A role whose specs have
    no cutoff recorded is a 200 with `specs: []`; the 404 stays for a season with no
    cutoffs at all.
  - The counts answer echoes `class`, `role` and `subRole`.
  - A role does not switch to a characters list: that still needs one class and spec.
    Offered as a later addition if the front end wants "every healer with the title".
- **With `class` and `spec`** (always together; a spec slug alone is ambiguous, as in
  `holy`, `frost`, `restoration`, `protection`): no counts. It returns `characters`, the
  spec's characters at or above the cutoff, best first.
  - Each entry is built by `BoardEnricher` (`src/pvp/leaderboard/`), which the
    leaderboard uses too, so an entry is byte-for-byte the leaderboard's for that
    character. That was checked on real data for six specs.
  - Not paged: a title cutoff is the top fraction of a percent of a ladder, a few dozen
    characters per spec. `total` is the list's length.
  - The cutoff counted against is the spec's own on Shuffle and Blitz, and the season's
    on 3v3 and RBG.
  - On 3v3 and RBG the spec is the active one, so only enriched characters can appear.
  - A pair the season has no spec ladder for (`paladin` + `fire`, `mage` + `bogus`) is
    404 on every bracket. The season's Shuffle and Blitz cutoffs serve as the list of
    specs that exist. A real spec nobody reaches is 200 with `characters: []`.

### PvP tier list

`GET /pvp/tier-list?region=&bracket=` (`src/pvp/tier-list/`) scores each spec of the
current season's ladder from 0 to 100 and cuts the specs into tiers. Any family: `2v2`,
`3v3`, `rbg`, `shuffle`, `blitz`.

- **Reads.** Two, run together on the family's `*_ratings` collection:
  - the top 5,000 rows' class and spec, best first, through `board_order`;
  - every row at or above 1500 with a spec, grouped by spec, with its count and mean
    rating. That is ~63,000 rows on EU Shuffle, ~70 ms.
- **Score** (`tier-list.scoring.ts`, pure and unit-tested):
  - **Top tier density, 45 points.** The spec's rows in the top 250, 500, 1,000, 2,500
    and 5,000 (cumulative), weighted 30/25/20/15/10 %. Each band is taken against the
    spec that leads it (`count / max`), so the spec that leads every band gets all 45.
  - **Representation, 35 points**, and **average rating, 20 points**, both from the rows
    at or above 1500, are split by order (`rankPoints`): the highest spec gets all the
    points, the lowest none, the rest evenly between. Ties share the mean of their places.
- **Tiers** (`assignTiers`). Ordered by score (a tie by slug), the specs are split by four
  lines. Each line starts at a baseline, `round(n × 0.10 / 0.35 / 0.65 / 0.90)` specs
  from the top (40 specs give 4 / 10 / 12 / 10 / 4).
  - From its baseline, each line moves up to `TIER_LINE_SLACK` (2) specs either way, to
    the widest score drop between two neighbours in that window. Specs that score close
    together then share a tier: on US Shuffle, Fire (80.58) and Restoration Druid (80.09)
    are both S, with the line at the 14.6-point drop to Assassination.
  - Equal drops (within 1e-9, as the scores are sums of fractions) go to the one nearer
    the baseline, then the higher.
  - A line stays below the one above it and short of the next one's baseline, so a tier
    is empty only when its baseline is.
  - Under 5 specs there is no S: 10 % rounds to none.
  - Real sizes: US Shuffle 5 / 11 / 11 / 8 / 5, US 3v3 6 / 6 / 16 / 7 / 5.
- **Role modifiers** (`tier-list.modifiers.ts`, `PVP_ROLE_MODIFIERS`, PvP only). The
  three factors' points (`baseScore`) are multiplied by the spec role's `modifier`, capped
  at 100, giving `score`, which orders and tiers the list (a tie at the cap falls back to
  `baseScore`, then the slug). The role is spirit-link's, through `rolesOf`.
  - **Arena tanks** (2v2, 3v3, Shuffle): `ARENA_TANK`, × 0.5 and `placedAgainstOthers`.
    The lines are drawn over every spec as before, so no other spec's tier moves; then a
    tank gets no better than the best tier above D whose non-tank specs' **average** score
    it reaches, else D (`assignTiersAround`). Without it, tanks filling the bottom spilled
    into C once D's 4 places were full (US 3v3 had four tanks in C). An escape needs a base
    score about twice a typical C spec's: an outlier.
  - **Battleground tanks and healers** (RBG, Blitz): `BATTLEGROUND_TANK` × 1.3,
    `BATTLEGROUND_HEALER` × 1.1. A team has one tank, two or three healers. The healer
    boost is light on purpose: per spec, healers already get more seats than damage
    dealers (RBG 4.3 % against 2.2 %; Blitz 3.6 % against 2.3 %), and Blitz US has ~1,155
    rated characters per healer spec against ~945 per damage spec. Tanks are the role the
    ladder undercounts (~114 per spec).
  - Effect on real data (27 November 2026, US and EU): every arena tank is D, every other
    spec keeps its tier; RBG US Guardian A (80.7), Protection Warrior and Blood C; Blitz
    US Guardian C (25.3).
  - Each entry carries `role`, `baseScore` and `modifier` (1 for a role not listed, and
    always on Mythic+). The cache keys are `pvp:tiers:v2:…` and `pve:tiers:v2:…` since
    these fields were added.
- **Specs.** Every pair of the spec table (`allSpecs()`, 40 pairs by class today) is always
  on the list, so a spec nobody plays (a tank spec on Shuffle) is not dropped: it scores 0
  on every factor and comes last.
  - A spec with no rows gets no points from the by-order factors, rather than sharing the
    bottom places with other empty specs.
  - A spec found in the data but missing from the table is still scored on PvP, and
    logged at warn. On Mythic+ Rankwarden stores ids, so an id the table lacks cannot be
    named: it is logged at warn ("class/spec ids missing from the spec table") and left
    out. With `SpecsJob` either means Blizzard has not released the spec yet.
  - A spec only in the top rows, below 1500 (on an RBG ladder, where the top 5,000 reaches
    down to ~200), has `averageRating.value: null` and gets nothing there.
- **Rounding.** `score` is rounded from the unrounded sum, so it can differ by 0.01 from
  adding up the three rounded factor scores.
- **Unclassified rows.** On 2v2, 3v3 and RBG, rows of characters Rankwarden has not
  enriched have no spec. They hold their place in the top bands but count for no spec.
  `topRows`, `topClassified` and `classified` say how much was known.
- **Average rating is weighed by count.** A spec is ranked by `averageRating.adjusted`,
  not by its plain mean (`value`):
  `(count × mean + 50 × 1500) / (count + 50)` (`adjustedAverage`,
  `AVERAGE_RATING_PRIOR_WEIGHT`). It is as if every spec had 50 more players at the 1500
  floor.
  - 1,000 players at 1800 stay ~1786; 5 at 1800 fall to ~1527. Every row is ≥ 1500, so
    more players always helps.
  - The floor is used rather than the ladder's mean on purpose: pulling toward the mean
    would reward a small spec that sits below it.
  - Before this, rank was by the plain mean and ignored count. 20 Protection Warriors at
    1932 took 17 of 20 points on US Shuffle and outscored Feral (660 players) and Frost DK
    (882). Now they adjust to ~1624 and score 2.
  - 50 was chosen on real ladders: it keeps a typical 3v3 spec (~80 rows) mostly its own,
    and pulls Shuffle and Blitz tank specs (3–30 rows) well down.
- **Cache.** The whole list is cached per region, season and bracket for
  `TIER_LIST_CACHE_TTL_SECONDS` (1 h), so `computedAt` stays the same until then. A ladder
  with no spec at all, however many specs are listed, is a **404** and is not cached; so is a region without a current
  season. The response is ~10 KB for Shuffle.

### PvP hero talents

`GET /pvp/hero-talents?region=&bracket=&top=` (`src/pvp/hero-talents/`) shows which hero
talent trees each spec's best players use, for a page like drustvar's hero-talents stats.

- **Parameters.** `region`: a region or `world`. `bracket`: `2v2`, `3v3`, `rbg`, `shuffle`
  or `blitz`. `top`: characters per spec, 1–500, default 50. Always the current season.
- **Reads.**
  - For every spec of the spec table, its top `top` rows of the family's ratings
    collection through `spec_board`: forty short index walks, run together. On `world` the
    regions are `$in` and merge by rating.
  - On 2v2, 3v3 and RBG a row's spec is the character's active one, known only once
    Rankwarden has enriched the character, so a spec there counts enriched characters only.
  - Then the characters' profiles: one `$in` per region (ids are unique only within a
    region), projected to `profile.heroTalentTree` and `talentLoadouts[].{spec.name,
    heroTalentTree}`.
- **Which tree** (`treeOf`, unit-tested): on Shuffle and Blitz, the loadout of the ladder's
  own spec, never the active spec's (Rankwarden's reader rule). On 2v2, 3v3 and RBG, the
  active spec's tree, which is the spec the row counts for.
- **Shape.**
  - `{ region, bracket, seasonId, seasonName, top, computedAt, classes }`, every class with
    every spec in the game's order. A spec nobody plays has zeros and nulls.
  - Per spec: `characters` (rows read, at most `top`), `covered` (those with a known tree;
    the rest are not enriched yet), `minRating` and `maxRating` over `characters`, and
    `heroTalents`.
  - Each tree has `{ id, name, count, share }`, with `share` of `covered`, most played first
    (equal counts by id).
- **Cost.** World 3v3 at top 50 takes ~90 ms uncached; US Blitz at top 100 ~160 ms. Cached
  in Redis per region, season, bracket and `top` for `HERO_TALENTS_CACHE_TTL_SECONDS`
  (15 min).
- **Local data.** EU characters are not enriched in the local database, so EU Shuffle shows
  25/0 covered and EU 3v3 has no rows with a spec. US 3v3 is fully covered; US Blitz is
  partly covered (Arms 35 of 100).

### PvP spec representation

`GET /pvp/spec-representation?region=&bracket=&rating=&date=[&returnAvailableDates=true]`
(`src/pvp/representation/`). It reads one snapshot from Rankwarden's
`spec_representation` straight from MongoDB.

- **Not cached, on purpose.** The collection is a few hundred small documents, and a
  request reads one, plus a `distinct` of at most 30 dates with `returnAvailableDates`.
- **Parameters.**
  - `rating` must be one of `REPRESENTATION_MIN_RATINGS` from
    `@denipetrov/spirit-link/constants` (≥ 0.3.0): `1500, 1800, 2100, 2300, 2700`.
    Rankwarden writes snapshots at exactly those, and the front end offers the same
    list.
  - `bracket` is a family (`2v2` … `blitz`).
  - `date` is a UTC day, `YYYY-MM-DD`; impossible days such as `2026-02-30` are 400.
  - `date=latest` answers the newest snapshot stored for that region, bracket and
    rating: the newest by `date`, whether or not it has classified specs. It covers the
    hours after midnight UTC before Rankwarden has computed the day. The response
    `date` is the day actually answered.
- **No season parameter.** Rankwarden deletes snapshots from before the current season,
  so a day names one season. On a rollover day the newer season wins.
- **404** when there is no snapshot: for a day (today before the daily job has run, or a
  day the job missed), or for `latest` with nothing stored at all. A 200 therefore
  always carries a real snapshot. The front end's first load should ask for
  `date=latest&returnAvailableDates=true`, which answers as soon as Rankwarden has
  written one day.
- **`availableDates`** (with `returnAvailableDates=true`; replaced `getEarliestDate` /
  `earliestDate` on 28 November 2026) is every day of the last 30 UTC days, today
  included (`AVAILABLE_DATES_DAYS`), whose snapshot has `classified > 0` for the same
  region, bracket and rating, as `YYYY-MM-DD`, oldest first. It is the date picker's
  list, so it is the same whichever `date` is asked for.
  - Snapshots from before Rankwarden enriched a 2v2, 3v3 or RBG ladder count players but
    name no spec, and the calendar should not offer them.
  - Days the job missed are absent, so the front end must not assume the days run on.
  - Empty, not absent, when no day in the window qualifies.
  - The window is fixed to today, so `date=2026-10-20` asked on 28 November lists
    nothing older than 30 October. The history endpoint covers 31 days.
  - `getEarliestDate` is no longer read: an old client sending it gets no error and no
    dates.
- **Order.** `specs` comes as stored, sorted by `count` descending. `share` is of
  `classified`, and each hero talent `share` is of the spec's `heroTalentsClassified`.

#### History, for a graph over time

`GET /pvp/spec-representation/history?region=&bracket=&rating=` returns each spec over
the last `HISTORY_DAYS` (31) UTC days, today included, as drawn by sites like
drustvar.com's "flavor of the month".

- **Parameters.** The daily endpoint's `region`, `bracket` and `rating`, picked from its
  schema so the two cannot drift. There is no date: the window always ends today (UTC).
- **Response.** `from` and `to` are the window, for the axis. `days` lists only days
  that have a snapshot, oldest first.
  - Days are missing when Rankwarden did not write them: today before its daily run, a
    day the job missed, or days before the current season, which Rankwarden deletes.
    `days[0].date` is where the data starts.
  - A spec is also missing from a day nobody played it on at that rating (EU Blitz 2700
    has 39 specs one day and 40 the next); the graph treats it as 0.
- **Per day:** `date`, `computedAt`, `total`, `classified`, and `specs`, most played
  first. Each spec is exactly the daily endpoint's entry for that date, hero talents
  included (`heroTalentsClassified`, `heroTalents[]`), checked on real data.
- **Size.** Hero talents make up most of the payload: a full Shuffle month is ~265 KB
  raw, against ~79 KB without them. The API compresses responses.
- **Unenriched 2v2, 3v3 and RBG** days are still listed, with `classified: 0` and empty
  `specs`.
- **Reading.** One range read through `snapshot_identity` (date first), at most 31
  documents. Not cached, like the daily endpoint. On a rollover day with two seasons,
  the newer one wins.
- **404** only when the whole window is empty.

### Favorites

`POST /pvp/favorites` and `POST /pve/favorites` (`src/pvp/favorites/`, `src/pve/favorites/`;
added 15 December 2026). A list the front end keeps, answered whole from Rankwarden in one
call. Read on every call, never cached, and Blizzard and Raider.io are never asked. Both
answer 200, not 201: they read, they create nothing.

- **Why a body, not a query.** 50 characters with long realm slugs or Korean, Taiwanese
  or Chinese names (9 bytes a letter URL-encoded) reach 6–7 KB of URL, near nginx's 8 KB
  default for the request line. Every call carries a Bearer token, so a `GET` would not be
  cached by browsers or CDNs anyway. CORS already allows `POST` and `content-type`. The
  body is documented in Swagger by `ApiZodBody` (`src/docs/zod-openapi.ts`).
- **Characters, the same on both.** `characters: [{ region, realmSlug, characterName }]`,
  at most 50 (`favoriteCharactersSchema`, `src/characters/dto/favorite-keys.ts`), validated
  as on the character pages. Any case; the name is NFC-normalised and lowercased, so each
  comes back with `key` (`region/realmSlug/name`) exactly as `mplusCharacterKey` builds
  it. Duplicates count once. PvP takes `us`, `eu`, `kr`, `tw`; PvE `cn` too. Not
  Blizzard's character id: `mplus_characters` has none, so both modes share the one
  identity they both store.
- **Guilds, PvE only.** `guilds: [id]`, Raider.io ids, at most 50. The front end gets them
  from the guild suggestions' `id` and the guild summary's `guildId`.
- **Answer.** Found ones in the order asked; the rest in `notFound` (PvE:
  `{ characters, guilds }`). Not found = not in the region's current season, hidden, or
  never stored. Both lists default to empty; an empty body answers empty, not 400.
- **PvP read.** One `find` on `characters`: `$or` per region of `{ region, seasonId,
  searchName $in }`, hinted `character_search`, then matched on the exact realm and name
  (as `OtherModePresence.hasPvp`). Two documents of one name and realm in a season (a
  character deleted and remade): the one written last. Each answer is `pvpAltOf` (profile
  and every rated ladder, as on alts) plus `key`, `seasonId`, `accountId`, `guild`,
  `title`, item levels and `updatedAt`. On the real data: 3 documents read for 2 found.
- **PvE characters.** One `find` on `mplus_characters` by `{ season, key $in }`
  (`mplus_character_identity`). Each is `mplusAltOf` plus `key`, `accountId`,
  `rioCharacterId` and `updatedAt`.
- **PvE guilds.** `guilds` by `id $in` (`guild_identity`), then one aggregation of the
  catalogue's current raid (`PveCatalogue.currentRaid`, answered as `raid`): `$filter`
  keeps only the asked guilds' rows of the `world` board and of their regions' boards, at
  every difficulty, so the ~180 KB boards stay in the database (on the real data: 14 KB,
  4 ms). `progress` per difficulty, hardest first, only where the guild is on a board:
  `worldRank` from `world`; `regionRank`, pulls and kills from the region's board (it
  reaches further down) else from `world`'s row; `bossesDefeated` counts the kills. Boards
  keep the top hundred, so most guilds have `progress: []`.

### PvP character

`GET /pvp/character?region=&realmSlug=&characterName=[&locale=en_US][&forceRefresh=true]`
(`src/pvp/character/`). One character, from Blizzard's Profile API.

- **`hasPvEData`** (`OtherModePresence.hasMplus`, `src/characters/other-mode.service.ts`):
  whether `mplus_characters` has the character (`season` + `key`) in its region's current
  Mythic+ season, not hidden. Read on every answer, never cached; the front end turns off
  the PvE toggle when false. A failed read answers true.
- **Parameters.** Region, realm slug and name are all required. The name is NFC-normalised
  and lowercased, letters only, 2–12 of them. `locale` is one of `LOCALES`
  (`blizzard.constants.ts`) and defaults to `en_US`.
- **Blizzard calls** (`CharacterLoader.load`). A full page costs 8 + one per ladder
  (~10; 1.65 ladders on average over the current ladders), in three parts:
  - `ratings`, read in `en_US`: pvp-summary, statistics, then one pvp-bracket per ladder
    pvp-summary lists (2 + ladders);
  - `lasting`, read in `en_US` (the history parses English names): character-media,
    achievements and achievement statistics (3);
  - `localized`, per language: profile, specializations and equipment (3).
  - **Profile first.** When the language part is due, the profile is asked alone first;
    every other call runs at once only once it exists. A character Blizzard does not have
    costs 1 request, not 8, at the price of one round trip on uncached loads. When only
    ratings or lasting are due, the fresh language part already shows the character
    exists, and no profile is asked.
  - pvp-summary lists exactly the ladders played this season, per-spec Shuffle and Blitz
    included, so nothing is spent on ladders the character never played.
- **Cache.** Each part is cached apart: `pvp:character:<region>:<realm>:<name>:ratings`,
  `…:lasting` and `…:locale:<locale>`. Only the parts due are fetched, so a second
  language costs 3 requests, and a refresh within a day 2 + ladders + 3.
  - `ratings` and the language part are fresh for `PVP_CHARACTER_CACHE_TTL_SECONDS` (6 h);
    `lasting` for `PVP_CHARACTER_LASTING_TTL_SECONDS` (24 h): render URLs, highest ratings
    and titles hardly move, and achievements are the largest payload. A title earned
    meanwhile shows up to a day late. Each judged by its own `fetchedAt`; Redis keeps each
    `PVP_CHARACTER_STALE_SECONDS` (24 h) past its freshness.
  - `fetchedAt` in the answer is the older of the ratings' and the language part's; the
    lasting part's is not shown.
  - `…:core`, ratings and lasting as one value before the split, is read in place of
    either when it is missing, so the release does not refetch every cached page. Those
    keys expire 30 h after the release; the fallback can go then.
  - **Missing characters.** A profile 404 leaves `…:missing` for
    `PVP_CHARACTER_MISSING_SECONDS` (1 h), and the character answers 404 without asking
    Blizzard until it expires (a fresh cached page still wins). `forceRefresh` asks anyway
    and clears it when the character is found. `SharedFlight`'s own 10-second memory of a
    miss still covers replicas waiting on the same load.
  - One flight across replicas for the parts a request needs (`SharedFlight`). Only the
    caller that fetched syncs.
  - `forceRefresh` claims `refresh:pvp:character:<id>` (`RefreshCooldown`) with `SET NX EX`
    (`PVP_CHARACTER_REFRESH_COOLDOWN_SECONDS`, 300). While the claim is held, it is
    ignored and the cache answers. Without Redis it is refused.
- **Load limit.** At most `PVP_CHARACTER_MAX_CONCURRENT_LOADS` (4) uncached pages load
  from Blizzard at once per replica (`LoadGate`, `common/quota/load-gate.ts`). One more
  waits up to `PVP_CHARACTER_LOAD_WAIT_MS` (2 s) for a slot, first come first served,
  with at most `PVP_CHARACTER_MAX_WAITING_LOADS` (16) waiting; a freed slot passes
  straight to the first waiter. Past that, or when the wait runs out, it is refused: the
  kept copy if every part exists, else a 503 with `Retry-After: 10`. A waiting load has
  read nothing, so waiting costs no memory to speak of. Production runs 6 loads, a 3 s wait
  and 6 waiting (25 Dec 2026): a load takes ~2.5 s, so a 2 s wait served 2 of 16 waiters
  in a 40-page burst, and Farseer's 4 s server wait bounds wait plus load anyway. Only the replica that loads takes
  a slot, after the flight's lock and its cache check. Without it a burst of uncached
  pages (25 Dec 2026) waited on the per-second budget holding ~2 MB of achievements each,
  until the pod was OOM-killed.
- **Failures.**
  - A profile 404 is a 404. Any other part's 404 makes that part null.
  - Any other failure fails the load, so a page is never cached with a gap. The kept
    copy is then served with `stale: true` if every part exists. Otherwise a spent budget
    is a 503 with `Retry-After: 60`, and anything else a 502.
- **Payload sizes.** Achievements (~2 MB) are cut down to the PvP history before caching.
  Specializations (~500 KB) keep only each spec's active loadout and PvP talents.
  Equipped items keep only `item`, `slot`, `name`, `media`, `level`, `quality`,
  `bonus_list`, `enchantments`, `sockets`, `set`, `transmog`, `limit_category` and
  `spells`: stats, armor, prices and requirements are dropped. Blizzard's API links
  (`_links`, `key.href`) are stripped everywhere. On a real character, `ratings` and
  `lasting` together are ~45 KB and `localized` ~95 KB (equipment ~21 KB).
- **Embellishments** carry `limit_category` (`Unique-Equipped: Embellished (2)`) and their
  effect in `spells`. Other items carry a `limit_category` too, such as the Gladiator's
  Medallion. The text is in the requested language.
- **Statistics.** Avoidance and speed have no `value`, so their `rating_bonus` stands in.
  `versatility` is the rating behind `versatilityDamageDoneBonus`.
- **Ladders.**
  - `rounds` is Solo Shuffle's round record (`season_round_statistics`); `played` / `won` /
    `lost` are matches. It is null on every other ladder.
  - `rank` and `previousRating` are read from Rankwarden's `characters.brackets.<ladder>`
    on every answer and never cached, because both move hourly. It is one lookup by
    season, region and character id, made **after** the answer's own sync (below). Both
    are null when Rankwarden does not track the character or ladder, or when the read
    fails.
  - `previousRating` is Rankwarden's rating from before its latest write, sweep or sync.
    It equals `rating` when nothing moved. Rankwarden's sync rotates it, so a page that
    fetched fresh ratings shows the rating before this very sync.
- **Highest ratings** (`highestRatings`) are achievement statistics 370, 595 and 596 (2v2,
  3v3, 5v5 personal), matched by id. Blizzard has none for RBG, Shuffle or Blitz. A 0, or
  Blizzard's 2^32 − 2 "never set", becomes null.
- **PvP history** (`pvp-history.ts`) is parsed from English names, account-wide:
  - **Tiers.** `<Tier>[ I| II]: [<Expansion> ]Season <N>`, where the tier is Combatant,
    Challenger, Rival, Duelist, Elite, Gladiator, Legend, Strategist or Battle Mender.
    This covers Warlords to now and `Challenger: Season 14`.
  - **Rank 1.** Recognised by the achievement ids in Rankwarden's season rewards, which
    give the season and ladder. One id shared by several spec ladders stands for the
    family (`shuffle`). For seasons Rankwarden lacks, recognised by name: `<Prefix>
    Gladiator|Legend|Marshal|Warlord: …`, `Hero of the Alliance|Horde: <Prefix>`, and the
    arena titles of seasons 2–13, which name no season (`Tyrannical Gladiator`).
  - **Left out on purpose:** Warlords' RBG ranks (`Soldier|Defender|Guardian of the
    Alliance|Horde: …`, no tier here) and season 1's plain `Gladiator`.
  - **New title formats are logged.** `PvpSeasonRewardsService` warns when a season's
    rewards hold a title `pvpTitleKind` reads nothing from, so the patterns can be widened.
    On 16 December 2026, over 42 seasons: 136 tiers, 96 Rank 1, 19 left out, none unread.
  - **`seasonId`.** For a tier, the Rankwarden season whose start is the latest before
    `completed_timestamp`; null before season 27.
  - **`earnedByThisCharacter`** is `criteria.is_completed`. Other entries were earned by
    another character on the account.
  - Look-alikes such as `Scholomance Challenger`, `Challenge Warlord: Gold` and
    `Cruel Elite` are ignored.
- **Sync.** Only when `ratings` were fetched fresh, and **before** the standings are read
  back, so `previousRating` reflects it:
  - One attempt, waited on for at most `RANKWARDEN_SYNC_INLINE_TIMEOUT_MS` (3 s), with
    no 409 retries.
  - A busy Rankwarden (409) has written nothing, so the sync is retried in the
    background with the full backoff, and the page shows the standings as they were.
  - A timeout or other failure is not retried: it may still have landed, and writing
    again would rotate `previousRating` a second time and hide the movement.
  - Every ladder from pvp-summary goes in `brackets`, without `rank`. Solo Shuffle sends
    its rounds as `played` / `won` / `lost`: that is what Blizzard's leaderboard, and so
    Rankwarden's sweep, counts.
  - The profile goes too, but only for `en_US`, so Rankwarden never stores translated
    names. Its fields are mapped as Rankwarden's enrichment maps them: `gender.type`,
    `realm.name`, `active_title.display_string`.
  - A character with no rating this season is not pushed.

### PvE character

`GET /pve/character?region=&realmSlug=&characterName=[&raidProgression=][&mplusSeasonScore=][&forceRefresh=true]`
(`src/pve/character/`). One character, from Raider.io's `characters/profile`, with per-boss
kills from Blizzard's `encounters/raids`.

- **`hasPvPData`** (`OtherModePresence.hasPvp`), on every answer, widgets too: whether
  `characters` has the character in its region's current PvP season, not hidden. Found by
  `searchName` through `character_search` (Raider.io names no Blizzard id), then matched on
  the exact realm and name. Always false in `cn`. Read on every answer, never cached; the
  front end turns off the PvP toggle when false. A failed read answers true.
- **Parameters.** Region (`cn` too), realm slug and name are required, with the same rules as
  PvP (`src/characters/dto/character-identity.ts`). There is no locale: Raider.io answers in
  English and the front end translates.
  - `raidProgression` must be a raid and `mplusSeasonScore` a season in the `PveCatalogue`.
    Otherwise the answer is a 400, and Raider.io is not asked.
- **What is asked for.** Each answer is one Raider.io request, for the fields of the parts it
  is missing:
  - **Whole page**, when neither parameter is given:
    - `gear`, `talents:categorized` and `guild`;
    - `raid_progression:current-expansion`, and `raid_achievement_curve:<…>` for the current
      expansion's raids from the catalogue;
    - `mythic_plus_scores_by_season:current:previous` (current first) and `mythic_plus_ranks`;
    - `mythic_plus_best_runs:all`, `mythic_plus_recent_runs`, `mythic_plus_highest_level_runs`,
      `mythic_plus_weekly_highest_level_runs` and
      `mythic_plus_previous_weekly_highest_level_runs`.
  - **`raidProgression=<slug>`**: `raid_progression:<slug>` and `raid_achievement_curve:<slug>`.
  - **`mplusSeasonScore=<slug>`**: `mythic_plus_scores_by_season:<slug>`.
  - Both parameters may be given together.
- **What is kept.**
  - **Base profile, in every answer:** name, race, class, active spec and role, gender,
    faction, realm (its display name), region, thumbnail, achievement points, profile banner,
    profile URL and `lastCrawledAt`.
  - **`character.media`** `{ avatar, mainRaw }`, the shape `/pvp/character` has, worked
    out per answer by `mediaOf` (`character.mapper.ts`) with no Blizzard call: `avatar` is
    the thumbnail, and `mainRaw` its path with `-avatar.jpg` replaced by `-main-raw.png`
    (a query string is kept). Blizzard's renders share one path; checked on a real
    character, the derived PNG answers 200 while `-inset.jpg` answers 403, so a variant can
    be missing and the front end falls back to the avatar. `mainRaw` is null when the
    thumbnail is not a `render.worldofwarcraft.com` avatar; `media` is null without a
    thumbnail. Works in `cn` too, as Raider.io sends the thumbnail there.
  - **Gear:** `item_level_equipped`, and per slot `item_id`, `item_level`, `name`, `icon`,
    `item_quality`, `tier`, `bonuses`, `enchants_detail` and `gems_detail`.
  - **Talents:** the whole `talentLoadout` (~34 KB). **Guild:** its name and realm.
  - **Raids:** everything Raider.io returns, keyed by raid slug. The curve is
    `[{ raid, aotc?, cutting_edge? }]`, and empty when neither was earned.
  - **Scores:** `season`, `scores`, and `colors` (each score's colour from Raider.io's
    `segments`). **Ranks:** everything.
  - **Top 0.1% / 1%:** `topPercent` on each score is worked out on every answer, not cached.
    It compares `scores.all` with the region's `p999` / `p990` minimum score in the
    catalogue: `{ percent: 0.1 | 1, minScore }`, or null below 1% or without cutoffs.
  - **Runs (all five lists)** drop `keystone_run_id`, `map_challenge_mode_id`, `short_name`,
    `zone_expansion_id` and `zone_id`. They keep `par_time_ms`, so the front end can show
    the time left. Affixes keep only `id`, `icon_url` and `wowhead_url`; the rest is in
    `mplus_affixes`. The spec keeps only its `id`.
- **Raid bosses** (`raidBosses`, for the whole page's current raids or the one asked for):
  - One Blizzard request (`encounters/raids`, in English), cached as
    `pve:character:<…>:bosses` for every catalogue raid (~9 KB). The page and every raid
    widget share it.
  - Bosses are matched to the catalogue's encounters by name, because Blizzard's encounter
    ids are not Raider.io's and `tier-mn-1` spans several Blizzard instances. The full
    name is tried first, then the short form (no leading "The", nothing after a comma):
    Blizzard's "Sikran, Captain of the Sureki" is Raider.io's "Sikran". On a real character
    every boss killed in the last two expansions matched.
  - Each boss has `kills` per `lfr` / `normal` / `heroic` / `mythic`: `{ count, lastKillAt }`.
    A boss never killed has `{}`.
  - Extra, not essential: a Blizzard failure serves the kept copy however old, or null, and
    never fails the page. China has no Blizzard API, so it is always null there. A season-only
    answer has no `raidBosses` field.
- **Cache.** One entry per part: `pve:character:<region>:<realm>:<name>:full`, `…:raid:<slug>`,
  `…:season:<slug>` and `…:bosses`. A widget never pays for the page, nor the page for a
  widget.
  - A part is fresh for `PVE_CHARACTER_CACHE_TTL_SECONDS` (1 h) and kept
    `PVE_CHARACTER_STALE_SECONDS` (24 h) longer.
  - `forceRefresh` goes through `RefreshCooldown` (`refresh:pve:character:<id>`,
    `PVE_CHARACTER_REFRESH_COOLDOWN_SECONDS`) and refetches the bosses too.
  - One flight across replicas per field set, and for the bosses (`SharedFlight`). Only
    the caller that fetched the whole page pushes it.
- **Failures.** Raider.io's 400 ("no such character") is a 404. Otherwise, as for PvP: stale
  if every Raider.io part asked for is kept, else 503 with `Retry-After: 60` for a spent
  budget and 502 for anything else.
- **Sync.** After a fresh whole page only, and on the next tick, the current season's best
  runs go to `POST /mplus/characters/sync`:
  - The season is the first one in `mythic_plus_scores_by_season`, which is the current one.
  - The dungeon is `zone_id`, the name, the slug from the run's url and `short_name`.
  - `timeRemainingMs` is `par_time_ms − clear_time_ms`.
  - Runs whose dungeon is not in the season's `dungeonIds` (from the catalogue) are left
    out, since one of them makes Rankwarden refuse the whole request.
  - The profile sends class, spec, race and role. The base profile's `HEALING` / `TANK` /
    `DPS` is spelled `healer` / `tank` / `dps`, as runs and Rankwarden spell it.
  - Nothing is pushed without a run in the season.
- **`previousMythicScore`** (whole page only). The order is: read Raider.io and the stored
  score together, answer, then sync.
  - While the full page is fetched from Raider.io, the character's stored `mythicScore` for
    the region's current season (`mplus_season_state`) is read from `mplus_characters` in
    parallel, by `key` (`region/realm/lowercased name`). That is the score before this
    page's push. `mythicPlusScores[0].scores.all`, Raider.io's, is the score now. The push
    that follows brings Rankwarden up to date, so the next fresh page compares against it.
  - It is cached with the full part, so a cached page answers the value it was fetched
    with. It is absent on widget answers (`raidProgression`, `mplusSeasonScore`).
  - It is null when Rankwarden has not stored the character for that season, or when
    Raider.io's current season is not the stored one (a rollover Rankwarden has not seen).
  - A failed read gives null and a warning; it never fails the page.
  - Real check: Rooiben (eu/sylvanas) had 4366.7 stored, and Raider.io answered 4378.1.
  - The two scores are not the same measure: Rankwarden's is summed over the runs it
    stores. Once the push lands Raider.io's best runs, a fully covered character's stored
    score follows Raider.io's.
- **Docker.** `docker-compose.yml` points the app at `http://host.docker.internal:3000` for
  Rankwarden, as it does for MongoDB. With `.env`'s `localhost:3000`, the container called
  itself and every push failed with `ECONNREFUSED`.

### PvE guild

`GET /pve/guild?region=&realmSlug=&guildName=[&showFullRoster=true | &raidEncounters=&difficulty=[&boss=]][&forceRefresh=true]`
(`src/pve/guild/`, in `PveModule`). One guild, from Raider.io's `guilds/profile` and
`guilds/boss-kill` (`RaiderIoGuildApi`).

- **Parameters.**
  - `region` (`cn` too), `realmSlug` and `guildName` are required, as for characters. The name is
    NFC-normalised, lowercased and has its spaces collapsed; it allows letters, spaces,
    apostrophes and hyphens, 2–24 characters.
  - `difficulty` is spirit-link's `RaidDifficulty` (`normal`, `heroic`, `mythic`); Raider.io
    ranks no LFR.
  - `raidEncounters` must be a catalogue raid and `boss` one of its encounters' slugs.
    Otherwise the answer is a 400, and Raider.io is not asked.
- **One widget per call.** Exactly one of the following; any other combination is a 400:
  - **Summary** (no options): `raid_progression:current-expansion`,
    `raid_rankings:current-expansion` and `members`. Only the members of ranks 0 and 1 are
    kept, guild master first: 99 of 948 for a large guild, ~39 KB.
  - **`showFullRoster=true`**: `members`, every one (~350 KB for 948 members). **Never
    cached**, so each call is one Raider.io request; concurrent calls share one per replica.
  - **`raidEncounters` + `difficulty`**: `raid_encounters:<raid>:<difficulty>`, each boss
    killed with `defeatedAt`, in kill order. Empty when none.
  - **`raidEncounters` + `boss` + `difficulty`**: `guilds/boss-kill`, returned as it comes.
    `kill` holds the times, duration and the group's item level. `roster` holds every
    player with talents, items and auras, ~850 KB for 20 players. Raider.io answers `{}` for
    a boss not killed yet, which becomes `kill: null, roster: []`.
- **From Rankwarden's boards** (`GuildBoards`, `guild-boards.service.ts`; added 4 December
  2026). Read on every answer, not cached with the Raider.io parts, so they follow
  Rankwarden's passes.
  - **The guild's id.** Raider.io's guild profile has none, and the boards are keyed by it,
    so it is looked up in `guilds` by `searchNameOf(guildName)`, region and realm slug
    (`guild_search`, also the hidden-guild check). A guild Rankwarden never stored is on
    no board: every figure below is null, with no further read. The summary answers it as
    `guildId` and `guild.logo` (the first, if two names fold alike; null when unknown), for the front end
    to save the guild as a favorite.
  - **`encounters[].worldRank` / `regionRank`** on the raid-encounters widget: the guild's
    `rank` on the boss's world and region boards at that difficulty, from `bosses`
    (`bossRankings.<board>.<difficulty>`, first 50 guilds each; one `find` by `raidSlug`).
    Null below the top 50, and `regionRank` always null in `cn`, which has no board.
    Raider.io has no per-boss guild rank: `raid_encounters` gives only slug, name and
    `defeatedAt`, `raid_rankings` is per raid, and `raiding/boss-rankings` is the top 50
    with no paging (every paging parameter is a 400).
  - **`pulls`** on the boss kill: Raider.io's `numPulls` (pulls up to and including the
    kill) from the raid boards in `raids` (`guilds.<board>.<difficulty>`, top 100 each),
    the guild's region's board first, then `world`. Null with no kill, off both boards, or
    for a guild hiding its pulls. Not `bosses.attempts`: on The Venomous Abyss it
    disagreed with the board for 344 of the 633 guilds both list, often as 0.
  - **`vantusCount`** on the boss kill: roster entries with `vantus: true`
    (`vantusCountOf`), counted as served. Null with no kill. Raider.io has no death count:
    `kill` is only times, duration and item levels.
  - Real data (Echo, The Venomous Abyss Mythic): ranks on all 8 bosses, Nekzali
    `worldRank: null`, `regionRank: 32`; Ulatek `pulls: 335`.
- **Cache.**
  - `guild:<region>:<realm>:<name>:summary` and `…:raid:<raid>:<difficulty>` are fresh for
    `GUILD_CACHE_TTL_SECONDS` (1 h).
  - `…:boss:<raid>:<boss>:<difficulty>` is fresh for `GUILD_BOSS_KILL_CACHE_TTL_SECONDS`
    (24 h), since a kill is history. A boss not killed yet keeps only the shorter TTL.
  - Every part is kept `GUILD_STALE_SECONDS` (24 h) longer. `forceRefresh` goes through
    `RefreshCooldown` (`refresh:guild:<id>`, `GUILD_REFRESH_COOLDOWN_SECONDS`).
- **Failures.** Raider.io's 400 ("Could not find requested guild") is a 404, for every
  widget, and nothing is cached. Otherwise the kept part is served stale; without one, a
  spent budget is a 503 with `Retry-After: 60` and anything else a 502. The roster has
  nothing kept, so it always fails that way.
- **No sync.** Rankwarden has no guild sync endpoint; its `guilds` are only written by its
  raid rankings job.

### PvE catalogue

`PveCatalogue` (`src/seasons/pve-catalogue.service.ts`, exported by `SeasonsModule`) holds
every raid and Mythic+ season Rankwarden catalogues, for the PvE character lookups.

- **What it keeps.**
  - From `raids`: each raid's `slug`, `name`, `shortName`, `expansionId`, `icon`, `starts`
    and `ends` per region (ISO strings), and `encounters` (`id`, `slug`, `name`, in boss
    order; `iconUrl` is added when served, see PvE boss icons). Raider.io's placeholder end
    for a raid still open with no end announced, `2030-01-01`, becomes `null`; an
    announced future end is kept as a date.
  - From `mplus_seasons`: each season's `slug`, `name`, `expansionId`, `dungeonIds`, and
    `cutoffs` per region. A region's cutoffs are the top 0.1% (`p999`) and top 1% (`p990`)
    minimum scores, from `cutoffs.<region>.quantiles.*.all.minScore`.
  - A projection keeps raid rankings, keystone-title cutoffs and archive progress from ever
    being read.
- **Order.** Newest expansion first, then the latest to open within it, by the earliest
  regional start. Unlisted entries are kept, since a character's history may name them.
- **In Redis, shared by every replica.** Two values: the raids under
  `ss:cache:pve:raids` (`RAIDS_CACHE_KEY`, ~32 KB) and the Mythic+ seasons under
  `ss:cache:pve:mplus-seasons` (`MPLUS_SEASONS_CACHE_KEY`, ~3.5 KB).
  - Each is filled on demand: the first call that finds its key missing reads Mongo and
    stores the list for `PVE_CATALOGUE_TTL_SECONDS` (10 minutes), through
    `CacheService.getOrLoad`. A reload costs a few ms and ~35 KB (the projection skips
    the rankings, most of the 59 MB `raids` collection), once per TTL for every replica.
    So a raid or season Rankwarden adds is known within 10 minutes; before, with a day,
    a new slug was a 400 on the character and guild pages until the value expired.
  - Nothing is loaded at startup, and nothing is held in memory. Concurrent misses on one
    replica share one read.
  - The top-percent cutoffs move through a live season, so they can be up to 10 minutes
    behind Rankwarden.
  - If Redis is down, each call reads Mongo. If Mongo fails too while a key is missing,
    the call fails (`GET /pve/raids` answers 503).
  - **A Mythic+ rollover reloads the seasons.** `CurrentSeasons` sees a new live season
    within 60 s, the stored list up to 10 minutes later. So `mplusSeasons()` checks the list
    against `mplus_season_state`; when a region's live season is missing, it reads Mongo
    again and stores the list for every replica. That happens at most once a minute per
    replica (`MPLUS_SEASONS_RELOAD_COOLDOWN_MS`), with concurrent callers sharing the read.
    A failed reload answers the old list. A slug a caller sends never triggers it, so a bad
    `season=` cannot cause Mongo reads. Without this, every `season=current` board
    answered 404 ("No Mythic+ season X in the catalogue") until the value expired.
  - To pick up a raid Rankwarden has just added at once, delete its key: the next call
    refills it.
- **Which raid is open is decided per call** (`isOpen`): started in some region and not
  ended there, so no end or one still ahead. Neither the end alone nor the placeholder
  tells it. On 16 December 2026 The Venomous Abyss is in progress with its announced end
  (2027-02-23), and The Worldcore, catalogued ahead of its release that day, has the
  placeholder. Treating only the placeholder as open made `current` The Worldcore two
  months early. Since the dates are compared with the clock on each call, a raid
  catalogued ahead becomes current on its release day without a reload, and the 2030
  placeholder year means nothing.
- **API.** `raids()`, `currentExpansionRaids()`, `mplusSeasons()`,
  `raidSlugs()`, `mplusSeasonSlugs()`, `raid(slug)` and `mplusSeason(slug)`.

### PvE boss icons

Every boss on the PvE routes carries `iconUrl`: the icon of its "Mythic: <boss>"
achievement on Blizzard's render server
(`https://render.worldofwarcraft.com/us/icons/56/<fileId>.jpg`), or null. This replaces
the front end's build-time `boss-icons.mjs` script, so a new raid needs no redeploy.

- **Where it appears.** Catalogue encounters (`/pve/raids`, `/pve/raid`, the `raid` of
  `/pve/favorites`), each boss of `/pve/bosses`, `raidBosses` on `/pve/character`, and the
  raid encounters on `/pve/guild`. It is added when the answer is served: the catalogue
  and the cached answers in Redis hold no icons, so an icon found later shows at once.
- **Store.** `BossIcons` (`src/seasons/boss-icons.store.ts`, exported by `SeasonsModule`):
  one JSON map `raidSlug/bossSlug` → URL under `ss:cache:pve:boss-icons`
  (`BOSS_ICONS_CACHE_KEY`, ~25 KB), kept 30 days and renewed by every pass. A boss
  missing from the map is served `iconUrl: null`; if Redis is down, every boss is.
- **Job.** `BossIconsJob` (`src/pve/boss-icons/boss-icons.job.ts`, in `PveModule`).
  - Each replica checks at start and every `BOSS_ICONS_RETRY_SECONDS` (an hour) whether a
    pass is due (`DailyPass`, `src/redis/daily-pass.ts`):
    - `ss:job:boss-icons:done`, for `BOSS_ICONS_REFRESH_SECONDS` (a day), holds a
      fingerprint of the catalogue's bosses at the last complete pass. A raid added since
      changes it, so its bosses are looked up within the hour, not the next day.
    - `ss:job:boss-icons:lock` (`SET NX`, 10 min) lets one replica run it. A pod killed
      mid-pass costs at most 10 minutes, not the day.
  - A pass looks up only the bosses the map lacks. It reads the achievement index
    (`BLIZZARD_PATH_ACHIEVEMENTS`, static namespace, `en_US`, ~1.3 MB), then, four at a
    time, the descriptions (`BLIZZARD_PATH_ACHIEVEMENT`) it needs and each match's media
    (`BLIZZARD_PATH_ACHIEVEMENT_MEDIA`).
  - Cost on today's 253 bosses: the first pass ~200 requests in ~12 s, finding 237;
    after that, 1 request a day (the index) until a raid is added.
  - The first failed request stops the pass. What it found is kept (merged over what
    Redis holds), and no done stamp is set, so the next hourly check retries.
  - `BOSS_ICONS_ENABLED=false` turns the job off (the tests do); icons already stored
    are still served.
- **Matching** (`src/pve/boss-icons/boss-icons.matcher.ts`, pure, unit-tested on real
  achievement ids).
  - Candidates: "Mythic: " achievements, not "Guild Run" copies, whose name's letters
    equal the boss's, or one contains the other (at least 3 letters, for Zul).
    Re-release prefixes are dropped from boss and raid names (`src/seasons/rereleases.ts`:
    read off the catalogue, a raid named "<Word> <another raid's name>", Fated and
    Awakened always).
  - Score: an exact name 1, a description naming the raid 2. Score 0 is never taken;
    best score wins, then the lowest id. Descriptions are fetched only when there is
    more than one candidate or the one is not exact.
  - The raid check tells apart a boss in two raids (Xy'mox, Il'gynoth). The exact-name
    point is needed for `tier-mn-1`, whose bosses' achievements name The Voidspire, The
    Dreamrift or March on Quel'Danas, never the tier.
  - 16 bosses have no icon: Blackrock Depths and the Worldcore have no "Mythic:" boss
    achievements. The front end's script had the same 237.
- **Why Blizzard's render server.** Raider.io's CDN serves icons by name only, and
  Blizzard gives numeric file ids. The 56 px images are the same pictures.
- **To refresh now:** delete `ss:job:boss-icons:done`; the next hourly check runs a pass.
  Deleting `ss:cache:pve:boss-icons` as well makes it look up every boss again.

### PvE raids

`GET /pve/raids` (`src/pve/raids/raids.controller.ts`) lists every raid in the catalogue:
`{ raids }`, each a `CatalogueRaid` plus `current`, `rerelease` and `originalSlug`, with all
32 raids today, ~32 KB before compression.

- **Source.** `PveCatalogue.raids()`: the list in Redis, shared by every replica, read
  from Mongo when it is missing. It is up to 10 minutes (`PVE_CATALOGUE_TTL_SECONDS`)
  behind Rankwarden.
- **Order.** Newest expansion first, then the latest to open within it. Unlisted raids
  are included.
- **Fields.**
  - `ends.<region>` is null while the raid is open there with no end announced; an
    announced end is a date, possibly in the future. Compare with `starts` and the clock.
  - `icon` is Raider.io's value as stored: an icon name (`inv_1215_raid_achievement_kithix`)
    or, on some raids, a numeric file id (`8039569`). It is null on Legion raids. The front
    end resolves it to an image.
  - `current`: the raid `PveCatalogue.currentRaid()` picks (`currentRaidOf`), so the
    same one every route takes when no raid is asked. One raid at most.
  - `rerelease`: a season re-release (`originalNameOf` with `rereleasePrefixes`: Fated,
    Awakened); `originalSlug` its original's slug, null when the original is not
    catalogued and on every other raid. Six today, all with their originals.
- **503** only when the list is missing from Redis and Mongo cannot be read.

### PvE Mythic+ runs

`GET /pve/mplus-runs` (`src/pve/mplus-runs/`) returns timed runs by `score`, best first,
one page at a time.

- **Parameters** (all optional):
  - `region`: `world` (default) or `us`, `eu`, `kr`, `tw`, `cn`.
  - `season`: a slug or `current` (default).
  - `dungeon`: a dungeon slug of that season.
  - `page` and `pageSize`: the same paging as the leaderboards.
- **Season.** `MplusSeasonResolver` (`src/pve/shared/`, shared with the M+ leaderboard)
  resolves `current` and says whether the season is live.
  - Live reads `mplus_runs` (~800,000 runs this season: 160k per region, 20k per dungeon
    per region). Any other season reads `mplus_archive_runs` (7–10k per season).
  - An unknown slug is a **404**.
- **Dungeon.** The slug is looked up among the season's dungeons in
  `MplusSeasonsService`'s cached list, and the board filters on its id (`dungeon.id`, which
  the indexes carry). A dungeon the season does not run is a **404**: Murder Row is not in
  MN 1.
- **Reads** are hinted by name (`MplusRunIndexes`).
  - Live: `run_board` or `run_dungeon_board`. On `world`, `region: { $in: [all five] }`
    merges the regions in score order.
  - Archive: `archive_run_board`, `archive_run_region_board` or
    `archive_run_dungeon_board`. There is no region + dungeon index, so that board walks
    the dungeon's range and checks the region.
  - Live runs with `missedSince` (about to be pruned by Rankwarden) are never listed, as
    Rankwarden's reader rules say.
- **Total.** The `missedSince` check means every run is fetched to count. The live `world`
  total costs ~0.5 s, against ~50 ms from the index alone. It is counted per board, not
  per page, and cached apart (`<board>:total`), so every page of a board shares one count.
  The first `world` request takes ~0.6 s; later ones ~30 ms. The total is kept for
  `MPLUS_RUNS_TOTAL_CACHE_TTL_SECONDS` (1 h), since it barely moves. `total=none` skips
  it (`total` and `totalPages` come back null), for a widget that does not page.
- **Paging** stops at row 200,000 (`MAX_OFFSET`, as on the other boards; ~0.4 s at that
  depth). `totalPages` is capped at the last reachable page, so the live `world` board
  shows 4,001 pages of 50, not 16,016. A page past it is a **400**.
- **Shape.** `{ region, season, current, dungeon, page, pageSize, total, totalPages, runs }`
  (`total` and `totalPages` null with `total=none`).
  - Each run has `rank` (its place on this board; the stored `rank` is the place on the
    Raider.io board it was read from, and is dropped), `keystoneRunId`, `region`, `score`,
    `dungeon` (`{ id, name, slug, shortName }`), `mythicLevel`, `clearTimeMs`,
    `keystoneTimeMs`, `timeRemainingMs`, `numChests`, `completedAt`, `affixIds`, `faction`
    and `roster` (five members, as stored).
  - `rosterKeys` and `fetchedAt` are Rankwarden's and are left out.
  - Affixes come by id: `/pve/mplus-seasons` lists them.
- **Cache.** Pages are kept in Redis for `MPLUS_RUNS_CACHE_TTL_SECONDS` (5 min), totals for
  `MPLUS_RUNS_TOTAL_CACHE_TTL_SECONDS` (1 h).
  A 100-run page is ~135 KB before compression.

### PvE Mythic+ run

`GET /pve/mplus-run?keystoneRunId=[&season=]` (`src/pve/mplus-run/`) returns one run's
details from Raider.io's `mythic-plus/run-details` (`RaiderIoMythicPlusApi`,
`RAIDERIO_PATH_MPLUS_RUN_DETAILS`).

- **The season matters.** Raider.io requires it, and run ids are per season: the wrong
  season does not fail but answers that season's run of the same id (19324786 is a Murder
  Row +22 in MN 2 and an Algeth'ar Academy +10 in MN 1). So the season sent is, in order:
  1. `season` when given, checked against the catalogue (404 if unknown);
  2. the run's season as Rankwarden stores it: `mplus_runs` (`run_identity`: season ×
     region `$in`, then the id) or `mplus_archive_runs` (`archive_run_identity`);
  3. the current season.
- **Shape.** Raider.io's own field names, as the guild boss kill: `season`,
  `keystone_run_id`, `dungeon`, `mythic_level`, `score`, `clear_time_ms`,
  `keystone_time_ms`, `time_remaining_ms`, `num_chests`, `completed_at`, `faction`,
  `weekly_modifiers` (affixes in full) and `roster`.
  - The roster is passed through as Raider.io gives it (character with talents, guild,
    role, items, ranks), like the boss kill's.
  - The other ~1 MB of Raider.io's answer (logged details, videos, permissions) is
    dropped.
- **Size and cost.** ~220 KB, ~28 KB with brotli. ~1.3 s for the first fetch, since
  Raider.io's answer is 1.2 MB, then ~40 ms. A finished run does not change, so it is
  cached per season and id for `MPLUS_RUN_CACHE_TTL_SECONDS` (a day).
- **Errors.**
  - **404** for a run Raider.io does not know (its 404 "could not find keystone run", or a
    400); not cached.
  - **503** when the Raider.io budget is spent, **502** when it fails.

### PvE Mythic+ cutoffs

`GET /pve/mplus-cutoffs?region=&season=` (`src/pve/mplus-cutoffs/`) is a proxy for
Raider.io's `mythic-plus/cutoff-analysis/summary` (`RaiderIoMythicPlusApi.getCutoffAnalysis`,
`RAIDERIO_PATH_MPLUS_CUTOFF_ANALYSIS`, sent with `format=json`).

- **Parameters.** `region`: `world` (default; Raider.io takes it as is) or `us`, `eu`,
  `kr`, `tw`, `cn`. `season`: `current` (default) or a slug, resolved by
  `MplusSeasonResolver`, so an unknown slug is a 404 before Raider.io is asked.
- **Answer.** Raider.io's JSON as it comes (~25–42 KB):
  - `populations`: overall, plus Horde and Alliance on a single region, each with the title
    cutoff and the 0.1 / 1 / 5 / 10 / 25 / 40 % scores;
  - `history`: one entry per day since the season started, with the population and the
    score at each percentile;
  - the snapshot date and update time.
  - Raider.io's quirks pass through: MN 1's `season` field reads `season-mn-1-cutoffs`.
- **404** when Raider.io has no analysis for the season or region (its 404 "Unknown cutoff
  season or region"): none for TWW 1 or Dragonflight, nor CN in TWW 3. Not cached. **503**
  for a spent budget, **502** when Raider.io fails.
- **Cache.** Per season and region for `MPLUS_CUTOFFS_CACHE_TTL_SECONDS` (1 h); Raider.io
  dates its snapshot by day. ~0.3–0.8 s uncached, ~10 ms cached.

### Season rewards (PvP and Mythic+)

`GET /pvp/season-rewards?season=&includeSeasons=` (`src/pvp/season-rewards/`) and
`GET /pve/season-rewards?season=&includeSeasons=&raid=&includeRaids=` (`src/pve/season-rewards/`): the titles
and mounts each season (and, on PvE, each raid) awards, by achievement, as Blizzard describes them. Rankwarden keeps
them with the seasons themselves; there are no reward collections. Shared pieces (the
achievement type and mapper) are in `src/seasons/season-rewards.ts`.

- **Sources.**
  - PvP: `achievements` on `archive_seasons` (finished seasons) and `season_state` (the
    live one). Per region, but the same in every region, so any region's document will do;
    the archive wins over a region still on a finished season. Seasons before 27 are
    `archive_seasons` documents Rankwarden writes from its own data (`achievementsSource:
    'static'`, `unarchivable`, no dates).
  - Mythic+: `mplus_seasons.rewards` (`status`, `pvpSeasonId`, `label`, `achievements`,
    `finalised`). A season with no achievements (`missing`: Legion, BfA 1) is not listed.
  - PvP only, beyond the achievements: Rankwarden's `mounts` (Vicious mounts, a pair per
    season from 26, by `seasonId`; a mount with `seasonId: null` is no season's and never
    shown) and `gear` (Gladiator and Elite armour sets, weapon arsenals and Gladiator
    tabards, one Blizzard item each, by the multikey `seasonIds`; each with its season's
    `label` word and, for some tabards, a `faction`). Read with the
    `mount_season` and `gear_season` indexes by name. A PvP season is listed when it has
    achievements, mounts or gear: one whose achievements are not read yet still shows its
    mounts and gear, with `achievements: []`.
- **Parameters.** `season`: `current` (default), the newest season with achievements, or a
  PvP season id / Mythic+ slug. `includeSeasons`: `true` adds `seasons`, newest first, for a
  season picker; otherwise `seasons` is null.
- **Answer.** `{ season, seasons }`. A season has `achievements`, each `{ achievementId (null
  for TBC 1's Gladiator), name, reward, title, mount { id, name, creatureDisplayId, image },
  item { id, name } }`, by achievement id. Both carry `expansionId` (Blizzard's numbering,
  1 The Burning Crusade … 11 Midnight; the FE maps and translates it): PvP's from
  `archive_seasons` / `season_state` (any region's: Rankwarden sets it after a sweep, so a
  record may lack it), Mythic+'s from `mplus_seasons`. PvP adds `seasonId`, `label`,
  `viciousMounts` (`{ id, name, faction, itemId, itemCandidateIds, creatureDisplayId, image }`,
  Alliance first; empty before 26; `itemId` is the item that teaches it, for a Wowhead link as
  a Gladiator mount's `item.id`, null where Rankwarden cannot tell a same-named pair's items
  apart (season 42's Lightbloom Boars): then `itemCandidateIds` holds both, ascending, else
  `[]`) and `gear: { gladiatorSets, eliteSets, gladiatorWeapons, eliteWeapons,
  gladiatorTabards }`, each a list of `{ itemId, name, classes, seasonIds, description,
  useText, faction }` in class order, then Alliance before Horde (arsenals and tabards, which
  have no classes, by item id). `itemId` is Blizzard's ensemble, arsenal or tabard item, for
  its icon and appearances; a set can span two seasons (`seasonIds: [21, 22]`). Tabards run
  from season 6, with gaps (none for 9–12, 19, 20), one per faction in some seasons.
  One look per class (`seasonGearOf`): a Gladiator set is left out where an Elite set has the
  same classes, and the Gladiator arsenal where there is an Elite one, so seasons with Elite
  gear for every class answer `gladiatorSets: []` and `gladiatorWeapons: []`; a class with
  no Elite set keeps its Gladiator one. Tabards are untouched.
  Mythic+ adds `slug`, `name` (Raider.io's, "MN Season 2"), `label` and `pvpSeasonId`. The mapper picks fields down to the mount, so a new Rankwarden field stays
  out until it is added here. No tier sets: Rankwarden dropped them.
- **`rank`**, on PvP achievements: `{ key, division: 1 | 2 | null }` or null, read from the
  English name (`pvpRewardRankOf`): `combatant` … `gladiator`, `legend`, `strategist`,
  `battle-mender`, and `rank-one-arena`, `rank-one-shuffle`, `rank-one-blitz`,
  `rank-one-rbg`. Key on it, never on the name.
- **Labels.** PvP: the season's word on its gear and titles, "Wrathful", from `gear.label`
  (`seasonLabelOf` in the service). Only gear the season *owns* counts: a set earned in two
  seasons is its first season's (20 wore 19's Vindictive sets). Of those labels, the one its
  "<label> Gladiator" title carries wins (5 owns Hateful, Deadly and Savage gear alike: Deadly;
  24's tabards say Dominant and Dominating: Dominant), else the most frequent — `null`
  included, so season 1's ten plain "Gladiator's" sets outvote the arsenal it shares with
  Merciless and its label is null. A season that owns no gear takes the word from its
  Gladiator title (20: Fearless). Mythic+: `rewards.label` ("Midnight Season 2").
- **`provisional`.** PvP: the season has no `archive_seasons` document yet, so it is live
  and re-read.
  Mythic+: `rewards.finalised` is not true.
- **Order.** PvP by `seasonId` descending. Mythic+ by the catalogue's rule (`newestFirst`:
  newest expansion, then the latest to open).
- **404** for a season with no achievements, checked against the cached list before any
  read, and when nothing is stored. **400** for a malformed `season` or `includeSeasons`.
- **Cache.** The list (`pvp:season-rewards:v7:seasons`, `pve:season-rewards:v3:seasons`) and
  each season (`…:<seasonId>`, `…:<slug>`) apart, for `SEASON_REWARDS_CACHE_TTL_SECONDS`
  (1 h). One PvP season is ~3–9 KB (season 42 ~6 KB: 13 Elite sets, 1 arsenal, 2 tabards).
- **Raid rewards** (on `/pve/season-rewards`, `RaidRewardsService`). `raid`: a raid slug, as
  `/pve/raids` has it, or `current`; absent, `raid` is null. `includeRaids=true` adds `raids`
  (`{ slug, name, shortName, expansionId, icon }`, the catalogue's order, `newestFirst`);
  otherwise null. Read from `raids.rewards`, which Rankwarden's raid-rewards job writes from
  Blizzard's Adventure Guide (its §5.18): a raid is listed when it has any achievement, feat
  or mount (27 of 31 locally; one-boss events such as Kith'ix and Sporefall award nothing).
  `raid` is the list entry plus `achievements` (the season shape: the end boss's Mythic title,
  pets, toys; by achievement id), `feats` (`{ achievementId, name, kind:
  'ahead-of-the-curve' | 'cutting-edge', encounterName }`, by id; one without its id or kind
  is left out), `mounts` (`{ encounterId, encounterSlug, encounterName, item { id, name },
  mount | null }`, in the raid's boss order, a drop no boss matched last; `encounterSlug`
  from the raid's own `encounters`) and `provisional` (`rewards.finalised` not true).
  `current` is `PveCatalogue.currentRaid` (the open raid with the most bosses) when it is
  listed, else the newest listed. A re-release (Fated, Awakened) carries its original's
  rewards, as Rankwarden stores them. The season part still answers first: no Mythic+
  rewards is a 404 for the whole call. 404 `No rewards for raid <slug>` for an unknown raid
  or one that awards nothing. Cached apart: `pve:raid-rewards:v1:raids` and
  `pve:raid-rewards:v1:<slug>`, same TTL. The Venomous Abyss is ~2 KB.

### PvE Mythic+ compositions

`GET /pve/mplus-compositions` (`src/pve/mplus-compositions/`) returns the 50 most played
party compositions among a board's best runs.

- **Parameters.** `region`, `season` and `dungeon` are those of `/pve/mplus-runs` (one
  schema, `mplusRunBoardSchema`). `top` is how many of the board's best runs to count:
  default 1000, 1–10,000. There is no paging.
- **Same board as the runs.** `MplusRunsService.board()` resolves the season (live or
  archive), checks the dungeon (**404**), and gives the collection, filter and index hint.
  Both endpoints read exactly the same runs, `missedSince` excluded.
- **Composition.** The party's five class and spec pairs, whoever played them and in
  whatever roster order (`topCompositions`, `compositions.ts`, unit-tested).
  - Each roster is sorted tank, healer, damage dealers, then by class and spec id, so
    reordered rosters match.
  - Two specs of one class are different compositions. A member without a spec (rare) is
    kept, with null spec.
  - Equal counts rank by their best run: the runs are read best first, and the order of
    first appearance is kept.
- **Shape.** `{ region, season, current, dungeon, top, runs, compositions }`.
  - `runs` is the runs read (`top`, or fewer on a smaller board).
  - Each composition has `rank`, `count`, `share` (of `runs`, 0–1, four places) and
    `members`. Each member has `class` and `spec` slugs (from the spec table;
    null for an unknown id), plus the stored `classId`, `className`, `specId`, `specName`
    and `role`.
- **Reads.** One index walk of `top` runs, projected to `roster.classId`, `className`,
  `specId`, `specName` and `role`; grouping happens in the app. The default takes ~80 ms;
  `top=10000` ~0.4 s.
- **Cache.** Redis, per board and `top` (`pve:mplus-compositions:<region>:<season>:<dungeon>:<top>`),
  for `MPLUS_RUNS_CACHE_TTL_SECONDS` (5 min), as the runs.
- **Real data** (MN 2, world, top 1000): one party finished 52.6% of the runs (Blood DK,
  Holy Paladin, Arms, Subtlety, Elemental). The top 50 cover 96.5% of the runs.

### PvE spec representation

`GET /pve/spec-representation` (`src/pve/spec-representation/`) returns which specs a
Mythic+ season's best runs were played with, from Rankwarden's `mplus_spec_representation`.

- **Season-based, not dated.** Rankwarden keeps one document per season, region and
  dungeon. It recomputes the live season after every pass, overwriting it, and writes a
  finished season once from the archive. So where `/pvp/spec-representation` takes `date`
  and `returnAvailableDates`, this takes:
  - `season`: `current` (default) or a slug, resolved by `MplusSeasonResolver`;
  - `getSeasons=true`: the seasons with a snapshot for that region and dungeon, newest
    first, for a season picker.
  - A dated history would need Rankwarden to write daily snapshots, as it does for PvP. If
    it ever does, `date` can be added without breaking this.
- **Other parameters.** `region`: `world` (default; Rankwarden's `region: 'all'`) or `us`,
  `eu`, `kr`, `tw`, `cn`. `dungeonSlug`: `all` (default; `dungeonId: null`) or a dungeon
  of the season, checked by `MplusSeasonsService.dungeon()`, which the run boards use too.
- **Read.** One `findOne` by `mplus_representation_key` (season, region, dungeonId).
  `getSeasons` adds a `distinct` over the 162 documents. Not cached, like the PvP
  snapshot: ~25 ms.
- **Shape.**
  - `{ region, season, dungeon, source, computedAt, runs, slots, classified, roles, specs,
    seasons? }`. `source` is `live` (still moving) or `archive` (final).
  - Counted by roster slot, so a player in forty runs counts forty times, over the top of
    each region's board.
  - Each spec as stored: `classId`, `className`, `specId`, `specName`, `role`, `count`,
    `percent` (of classified slots) and `rolePercent` (of its role's slots, the figure to
    compare by), both **0–100**, unlike the PvP `share` (0–1). The `class` and `spec`
    slugs come from `classSlugOf` / `specSlugOf` in `src/pvp/specs.ts`. Most played first.
- **404** for a missing snapshot (`kr` before Rankwarden counts it, `season-tww-1`), a
  season the catalogue does not know, or a dungeon the season does not run.

### PvE tier list

`GET /pve/tier-list?region=` (`src/pve/tier-list/`) is the PvP tier list's rules and
shape, applied to the current Mythic+ season.

- **Same scoring.** `scoreTierList` from `src/pvp/tier-list/tier-list.scoring.ts`, unchanged:
  - top tier density 45, representation 35, average 20;
  - rank-based points;
  - the average weighed by count (50 phantom players at the floor);
  - every spec of the spec table listed;
  - S/A/B/C/D lines at 10/25/30/25/10 %, moved to the widest drop within 2 specs.
  The only changes are the floor, a parameter (`floor`, default `MIN_RATING` 1500), and
  the role modifiers, which Mythic+ does not pass: every M+ entry has `modifier: 1`.
  Unlike arena, an M+ group needs a tank, so nothing is cut.
- **Mythic+ mapping.**
  - The ladder is `mplus_characters` by `mythicScore`, each character counted once for its
    profile spec. Ids become slugs through `classSlugOf` / `specSlugOf`.
  - The floor is the season's **Keystone Master** score, PvP's 1500 counterpart: the
    catalogue's `keystoneMasterScore`, read from the first region's Keystone Master cutoff
    in `mplus_seasons` (`keystones.keystoneMaster.score`). 2000 in every season so far;
    `MPLUS_MIN_SCORE` (2000) when a season has none. The answer's `minScore` says which.
  - **Density** reads the board's top 5,000, everyone, as the leaderboard lists them
    (`mplus_score_board`, regions merged on `world`). Today all 5,000 are fully covered.
  - **Representation and average** count only **fully covered** characters at or above
    the floor (`mplus_covered_board` / `_region_board`). A partial score is a partial sum (443
    on average over one dungeon, against 3,691 over eight), so including them would rank
    specs by Rankwarden's coverage. The user chose both the coverage rule and the floor.
- **Parameters.** `region` only: `world` (default) or `us`, `eu`, `kr`, `tw`, `cn`. The
  season is always the current one, as on PvP.
- **Shape.** As PvP's, with `season` (slug) and `seasonName` in place of
  `bracket`/`seasonId`, and `minScore` in place of `minRating`. Each spec entry is exactly
  `TierListSpec`, so one front-end component draws both; `averageRating` holds the average
  score.
- **Cost.** ~150 ms uncached on `world` (95,885 covered characters grouped), ~45 ms for a
  region. Cached for `TIER_LIST_CACHE_TTL_SECONDS` (1 h) under `pve:tiers:v2:<region>:<season>`.
- **Real data (MN 2, world).** S tier: Arms, Subtlety, Holy Paladin, Elemental, Blood DK,
  the dominant composition. D: Destruction Warlock, Fire Mage.

### PvE Mythic+ seasons

`GET /pve/mplus-seasons` (`src/pve/mplus-seasons/`) returns every Mythic+ season with its
dungeons and cutoffs, plus every affix: `{ seasons, affixes }`. It reads three small
collections whole, and the season names of the two archives.

- **Two lighter forms.** `?details=none` leaves `cutoffs` and `scoreColors` out of every
  season (86 KB against 339, no Raider.io request); `GET /pve/mplus-seasons/:season` gives one
  season in full (32 KB), reading only its own colours, 404 for an unknown one. A page wants the
  light list plus its one season.
- **Seasons** come from `mplus_seasons`, newest first (the catalogue's `newestFirst`). Each
  has `slug`, `name`, `shortName`, `expansionId`, `blizzardSeasonId`, and `starts` and
  `ends` per region. A running season's `2030-01-01` end is null, as on `/pve/raids`. The
  `archive` marker is Rankwarden's bookkeeping and is left out.
- **Dungeons.** Each season's `dungeonIds` is replaced by the full `mplus_dungeons`
  documents in the season's order: `id`, `slug`, `name`, `shortName`, `challengeModeId`,
  `keystoneTimerSeconds`, `iconUrl`, `backgroundImageUrl`, `expansionIds`.
  - A dungeon runs in several seasons, so it repeats.
  - An id the collection lacks keeps its `id`, with nulls. No season has one today.
- **Cutoffs** per region as stored: `status`, `updatedAt`, `keystones` (title cutoffs) and
  `quantiles` (`p999`, `p990`), each with `alliance`, `horde` and `all`. The fetch
  bookkeeping (`fetchedAt`, `attempts`, `finalised`) is dropped. It is empty for a season
  Rankwarden has none for; today only TWW 3, MN 1 and MN 2 have cutoffs.
- **Affixes** from `mplus_affixes`, by id. They are not linked to seasons.
- **`hasArchivedData`** per season (added 29 November 2026): true when
  `mplus_archive_characters` or `mplus_archive_runs` has a document of that season, in any
  region. For the front end's season dropdown.
  - Read from the data, not the season's `archive` marker: a season archived in part counts
    (real data: `season-df-2` is `partial`, US only, so it is true although its EU board is
    empty), and one recorded with no rows would not.
  - False for the live season (nothing is archived until it ends), so the dropdown is the
    current season plus those with `hasArchivedData`.
  - Two `distinct('season')` reads over season-led indexes: 7 keys, no documents, 1–4 ms.
- **`scoreColors`** per season: Raider.io's `mythic-plus/score-tiers?season=`
  (`RAIDERIO_PATH_MPLUS_SCORE_TIERS`), `[{ score, color }]` highest first, 108–286 steps; a
  score takes the colour of the first step at or below it. Every catalogued season has
  them (Legion 7.2.0 the oldest). Null where Raider.io has none or fails.
  - Added only on `GET /pve/mplus-seasons` (`MplusSeasonsService.list`), never on the
    boards' reads (`seasons`, `dungeon`), which never ask Raider.io.
  - One Redis value per season, `pve:mplus-score-colors:<slug>`: a day for a running
    season, 30 days for a finished one, an hour after a failure (answered null). A cold
    cache costs one Raider.io request per season (21 today), ~750 ms.
- **Size and cache.** ~347 KB before compression (~237 KB without the colours), ~58 KB
  gzip, ~36 KB brotli. The answer less the colours is one Redis value,
  `ss:cache:pve:mplus-season-list:v3`, filled on demand and kept for
  `MPLUS_SEASONS_CACHE_TTL_SECONDS` (1 h), since a live season's cutoffs move every M+
  pass.
  - The key is deliberately not `pve:mplus-seasons`: that is `PveCatalogue`'s slim season
    list. The two once shared it, and each then served the other's shape. The test now
    fills the catalogue's key first, to keep it so.

### PvE Mythic+ leaderboard

`GET /pve/mplus-leaderboard` (`src/pve/mplus-leaderboard/`) returns Mythic+ characters by
`mythicScore`, best first, one page at a time.

- **Parameters** (all optional):
  - `region`: `world` (default), `us`, `eu`, `kr`, `tw` or `cn`. Raider.io covers China,
    unlike the PvP ladders.
  - `season`: a slug or `current` (default).
  - `class`, `spec`, `role`, `subRole`.
  - `page` and `pageSize`: the same paging as `/pvp/leaderboard` (default 50, max 100, rows
    up to 200,000).
- **Season.** `current` is the region's live season from `mplus_season_state`. On `world`
  it is the newest season any region is on (catalogue order).
  - That season reads `mplus_characters`. Any other reads `mplus_archive_characters`, and
    `current: false` says so. The archive keeps only the top of each region (~4,750
    characters for season-mn-1).
  - A slug the catalogue does not know is a **404**.
- **Filters** match the stored profile by Blizzard id: `profile.classId` (`classIdOf`) and
  `profile.specId` (`specIdOf`, both from the spec table), and `profile.role` (`tank`,
  `healer`, `dps`).
  - The slugs are the PvP endpoints'; the stored names (`Death Knight`, `Beast Mastery`)
    are never matched.
  - `spec` needs `class`, and must be one of its specs. A role or sub-role never comes
    with `spec`, and `class` with a role must have a spec of it (`checkRoleFilters`). Each
    of these is a **400**.
  - `class=mage&role=healer` used to answer an empty board. Since 2026-11-19 it is a 400,
    as on the PvP endpoints.
  - `subRole` reads the spec board with `profile.specId $in` the role's spec ids. Ids are
    unique across classes, so `class` only narrows the list. `profile.role` is not checked:
    a sub-role is always dps.
- **Reads** are hinted by name to Rankwarden's board index for the filter
  (`MplusBoardIndexes` in `src/database/collections.ts`, live and archive, world and
  region), so a page is an index walk in score order. The count uses the same hint.
  - The board is chosen in this order: the spec board with a spec or a sub-role; else the class board
    with a class (a `role` beside it is checked on the documents); else the role board;
    else the score board.
  - The live collection has no score board without region. On `world`,
    `region: { $in: [all five] }` lets `mplus_score_board`'s per-region ranges merge in
    order (`SORT_MERGE`) instead of an in-memory sort.
  - On the 269,722-character season, every page reads about one page of documents:
    unfiltered `world` p1 takes 6 ms (count 27 ms), and Fire mage on `world` takes 2 ms.
- **Coverage.** Every character is listed, and each entry carries `isFullyCovered`. The
  board is not filtered on it: the front end flags characters whose runs miss a dungeon
  of the season, whose `mythicScore` is therefore a partial sum.
  - About 36% of live characters are covered, and about 8% of the archive. The top of the
    board is covered; uncovered characters appear lower down (a Fire mage at #67, 7 of 8
    dungeons).
  - Rankwarden also has `*_covered_board` indexes, for a covered-only board if one is
    ever wanted. They are not used.
- **Shape.** `{ region, season, current, class, spec, role, page, pageSize, total,
  totalPages, entries }`.
  - Each entry has `rank` (its place on the filtered board), then `characterName`,
    `realmName`, `realmSlug`, `region`, `faction`, `mythicScore`, `previousMythicScore`,
    `isFullyCovered`, the stored `profile`, and
    `dungeonRuns` as stored (with `completedAt` as an ISO string).
  - Dungeons are not enriched from `mplus_dungeons`: the front end reads them separately.
- **`previousMythicScore`** is the `mythicScore` before Rankwarden's latest write: equal
  when the character gained nothing, lower when they climbed. It lets the front end show
  movement.
  - It is null on a character's first write, and always on archived seasons (written
    once). A document written before Rankwarden recorded it also answers null.
  - Only this endpoint carries it. The other PvE endpoints that return characters have no
    stored score: search suggestions and the run rosters have none, and `/pve/character`
    shows Raider.io's own score, which Rankwarden's previous score does not describe.
- **Ties.** Many characters share a score (several at 4265.1 at the top). The order among
  equal scores is the index's, stable from page to page.
- **Cache.** Pages are cached in Redis for `MPLUS_LEADERBOARD_CACHE_TTL_SECONDS` (5 min).

### PvE raid board

`GET /pve/raid?raidSlug=&region=&difficulty=` (`src/pve/raid/`) returns one raid and its
top hundred guilds, from the `guilds` boards on Rankwarden's `raids` documents.

- **Parameters.** `raidSlug` is required: a catalogue raid, or `current` (as on
  `/pve/bosses`). `region` defaults to `world` (or `us`, `eu`, `kr`, `tw`). `difficulty`
  defaults to the hardest with guilds in that region (`mythic` when none has any), as
  `/pve/bosses` picks it; one named is answered as asked, empty or not. `difficulty` in the
  answer says which.
- **Shape.**
  - `{ region, difficulty, raid, updatedAt, guilds }`. `raid` is `{ slug, name, icon,
    encounters }` from the catalogue, laid over the cached board as it is served, so boss
    icons found after the board was cached show at once.
  - `updatedAt` is when Rankwarden last read the board (`guildsUpdatedAt`).
  - Each of `guilds` keeps everything stored (`rank`, `regionRank`, `encountersPulled`,
    `encountersDefeated`, with dates as ISO strings), with `guildId` replaced by the
    `guild` object that `/pve/bosses` also uses.
- **Reads.** A `findOne` by `slug` (`raid_slug`), projected to the one board and its
  timestamp, so the other boards (~180 KB each) are never read. Then the board's guilds
  through `GuildRefs`.
- **Size.** ~220 KB before compression for 100 guilds with every pull and kill; ~40 ms
  uncached. Cached in Redis per region, raid and difficulty for
  `RAID_BOARD_CACHE_TTL_SECONDS` (10 min).
- A board Rankwarden has never read is a 200 with `guilds: []` and `updatedAt: null`.
  Old raids have empty `encountersPulled`, and The Emerald Nightmare's world board holds
  97 guilds, not 100.
- **404** for a raid the catalogue lacks.

`GuildRefs` (`src/pve/shared/guild-refs.service.ts`) is the guild join both boards use. It
reads the guilds of a board in one `$in` on `guilds` (`guild_identity`) and answers
`{ id, name, faction, logo, realm, realmSlug, region }`. An id not stored keeps its `id`,
with its other fields null.

### PvE bosses

`GET /pve/bosses` (`src/pve/bosses/`) returns the first guilds to kill each boss of a raid,
from Rankwarden's `bosses` collection. That collection holds one document per raid
encounter, with its boards (`bossRankings.<board>.<difficulty>`, the first 50 guilds).

- **Parameters** (all optional):
  - `region`: `world` (default), `us`, `eu`, `kr` or `tw`.
  - `raidSlug`: a catalogue raid, or `current` (default).
  - `bossSlug`: one boss of that raid.
  - `difficulty`: `mythic`, `heroic` or `normal`.
  - `top`: 1–50, default 50.
- **`current`** is `PveCatalogue.currentRaid()`: of the current expansion's raids open now
  in some region (`isOpen`: started, not ended), the one with the most bosses. Midnight
  has three open (The Venomous Abyss with 8 bosses, and two 1-boss raids beside it), so
  this picks the tier's main raid; The Worldcore, catalogued but not out until
  2027-02-23, is not open. The current expansion is the newest with a raid already
  started, so a new expansion's announced raids wait for their release. When none is
  open (between tiers), the expansion's started raids are taken. A tie goes to the newer
  raid.
- **Order.** The bosses come in the raid's `encounters` order from the catalogue, not
  Mongo's order. A boss is matched by encounter `id`, then by `slug`. A boss the catalogue
  lists but `bosses` lacks still appears, with `difficulty: null` and no rankings.
- **Difficulty is one for the whole answer**, at the top level next to `region`. A list
  must not mix mythic and heroic bosses.
  - Without one asked for, it is the first of mythic, heroic, normal on which any of the
    requested bosses has guilds on the region's board. Every boss is answered at it, so a
    boss nobody has killed there has an empty `bossRankings`, not an easier board.
  - Blackrock Depths has no mythic board at all, so it answers `heroic`.
  - A difficulty asked for is used even when every board is empty. `difficulty` is null
    only when no board of any difficulty has guilds.
- **Reads.** The raid's bosses are read by `{ raidSlug, slug: { $in } }` through
  `boss_raid_slug_name`, never by slug alone: a re-release's boss can share a slug with
  the original's. The projection keeps only `bossRankings.<region>.<difficulty>`. Then
  every guild on the chosen boards is read in one `$in` on `guilds` (`guild_identity`).
- **Shape.** `{ region, difficulty, bosses }`. Each boss has `bossName` and `bossSlug`; a
  `raid` object (`slug`, `name`, `icon`, `expansionId`); and `bossRankings`. Each ranking has `rank`,
  `itemLevelAvg`, `attempts` and `firstDefeated`, plus a `guild` object (`id`, `name`,
  `faction`, `logo`, `realm`, `realmSlug`, `region`).
  - `firstDefeated` and `attempts` are null for a guild ranked for progress without a
    kill. `attempts` is often null or 0, as Raider.io sends it.
  - A guild missing from `guilds` keeps its `id`, with its other fields null.
- **Cache.** Whole boards are cached in Redis per region, raid, boss and difficulty for
  `BOSSES_CACHE_TTL_SECONDS` (10 min). `top` slices the cached answer.
  - The current raid with every boss is ~113 KB before compression and takes ~50 ms
    uncached.
- **404** for a raid the catalogue lacks, or a boss the raid does not have.

### News (Blue Tracker)

`src/news/`. Blizzard staff posts from the US World of Warcraft forums' Blue Tracker.
Blizzard has no official API for them; the forums run on Discourse, whose pages answer
JSON. Rankwarden's news job reads the tracker feed every few hours into `forum_posts`
(the latest `NEWS_PAGES` × 20 posts, previews only, no text). Soulseeker serves:

- **`GET /news/forum-posts?page=&pageSize=&categoryId=`**: the previews from `forum_posts`,
  newest first by `id` (the forum assigns ids in posting order). `pageSize` defaults to
  20, at most 100. `categoryId` narrows to one forum category, i.e. the sub-forum the post
  was made in (171 is General Discussion, where the retail hotfix notes are posted). Hints `forum_post_id` without a category and `forum_post_category` with
  one. A page and the total are cached for `FORUM_POSTS_CACHE_TTL_SECONDS` (300).
  - Each post: `id`, `topicId`, `topicTitle`, `topicSlug`, `url` (made absolute with
    `FORUM_BASE_URL`), `postsCount`, `author`, `categoryId`, `postType`, `createdAt`.
  - `createdAt` is null for documents Rankwarden stored before it kept the date (all of the
    dev DB on 2026-12-05); its next run fills them in.
- **`GET /news/categories`**: every forum category, in the forum's order (`position`):
  `{ id, name, slug, parentId, color, textColor, position }`, colours as `#0088cc`
  (null when the forum gives none). From `<FORUM_BASE_URL>/site.json` (~450 KB, 214
  categories; answer ~30 KB), cached a day across replicas
  (`news:forum-categories`). 502 when the forum fails. For naming and colouring a
  post's `categoryId`.
- **`GET /news/forum-post?id=`**: one post in full. Only a post in `forum_posts`: anything
  else is a 404 without asking the forum, so this is not a proxy for the whole forum.
  - `ForumApi` reads `<FORUM_BASE_URL>/posts/<id>.json`: public, no key, no budget. The
    forum rate-limits anonymous clients by address, and a 429 is retried after its
    `Retry-After`. Health is reported as the `forum` upstream.
  - What the forum says is cached per post for `FORUM_POST_CACHE_TTL_SECONDS` (3600),
    once across replicas (`acrossReplicas`). The preview fields are read from
    `forum_posts` on every request. Blizzard edits posts (hotfix notes most of all), so
    the hour keeps edits reasonably fresh.
  - Adds `postNumber`, `updatedAt`, `authorTitle`, `avatarUrl` (120 px, absolute),
    `html`, `markdown`, `replyCount` and `fetchedAt`. `createdAt` falls back to the
    forum's date.
  - `html` is the forum's `cooked` HTML with root-relative and protocol-relative
    `href`/`src`/`srcset` made absolute. It is **not sanitized**: the front end must
    sanitize it (e.g. DOMPurify) before inserting it. `markdown` is the forum's `raw`.
  - A forum 404 or 403, or a post marked deleted or hidden, is a 404 and is not cached. Any
    other failure is a 502.
- **Tests:** `test/news.spec.ts` (a fake forum at `/forum/…`), `src/news/news.mapper.spec.ts`.

### Twitch streams

`GET /twitch/streams?locale=&featured=` (`src/twitch/`) feeds the front end's Twitch widget:
the 10 live World of Warcraft streams with the most viewers right now.

- **Order.** First the `featured` streamers who are live, by viewers, whatever their
  language or game. Then World of Warcraft streams in the site's language. Then, if there
  are fewer than 10, English ones. A streamer appears once. `source` on each stream is
  `featured`, `language` or `fallback`, and `rank` is 1–10.
- **`locale`** is the site's (Blizzard's `LOCALES`, any case, `-` or `_`; default `en_US`),
  parsed by the same `localeSchema` as `/i18n/names`. `TWITCH_LANGUAGE_OF`
  (`twitch.languages.ts`) maps it to Twitch's ISO 639-1 language. Twitch has no country
  variants: `pt_BR`/`pt_PT` → `pt`, `es_ES`/`es_MX` → `es`, `zh_CN`/`zh_TW` → `zh`,
  `en_GB` → `en`.
- **`featured`**: comma-separated Twitch logins, at most 10, lowercased, deduplicated and
  sorted (sorted so the cache key is stable). Offline ones are left out: Helix `streams`
  lists only live channels.
- **"Views"** means viewers right now (`viewer_count`). Twitch removed channel view totals
  from its API in 2022.
- **No retail/Forever filter.** Twitch has one World of Warcraft category (`TWITCH_GAME_ID`
  18122) for retail, Classic and Forever alike; streamers' own tags (`wowforever`,
  `classicwow`) are the only hint, and they are free text. Checked 2026-12-07.
- **Twitch.** `TwitchApi` uses Soulseeker's application (`TWITCH_CLIENT_ID`,
  `TWITCH_CLIENT_SECRET`, both required; in the `soulseeker-app` Secret) with the client
  credentials grant. The app token (about two months) is in Redis under `twitch:app-token`
  until an hour before it expires, shared by every replica. A 401 drops it, only if Redis
  still holds that same token (`CacheService.deleteIf`, compare-and-delete), and retries once
  with a new one: a replica holding an old token never drops the new one another replica
  stored. Helix allows 800 requests a minute per app.
- **Calls and cache.** One Helix `streams` request per language (20 streams, so the list
  still fills when featured streamers drop out of it), one for the featured logins, and one
  `users` request for the profile pictures not yet cached. Stream lists are cached for
  `TWITCH_STREAMS_CACHE_TTL_SECONDS` (120) across replicas, and the English list serves
  both English visitors and every fill. Pictures are cached per streamer for
  `TWITCH_USERS_CACHE_TTL_SECONDS` (a day).
- **Each stream**: `rank`, `source`, `userId`, `login`, `displayName`, `title`,
  `viewerCount`, `startedAt`, `language`, `gameName`, `thumbnailUrl` (the live preview,
  440×248), `profileImageUrl`, `url`, `tags`, `isMature`.
- **Failures.** Any Twitch failure is a 502. Health reports the `twitch` upstream.
- **Live check, 2026-12-07:** `de` had 100+ streams. `ko` had 5, filled with 5 English.
  The first answer took ~1.2 s; a cached one ~8 ms.
- **Tests:** `test/twitch.spec.ts` (a fake Twitch at `/twitch/…`: token, streams, users,
  401 refresh, fill, featured), `src/twitch/twitch.languages.spec.ts`.

### Looking for group

`src/lfg/` lets logged-in players post listings and ask to join others'. Four types:

- **`pvp`**: `bracket` 2v2, 3v3 or rbg (Shuffle and Blitz queue alone), `minRating`.
  Capacity besides the poster: 1, 2, 9.
- **`mplus`**: `dungeons` (each `{ dungeon, keyLevel? }`; empty for any), checked with
  `MplusSeasonsService.dungeon` against the live season of the character's region;
  `minKeyLevel`. Capacity 4.
- **`raid`**: `raid` (checked with `PveCatalogue.raid`), `difficulty`, `groupSize` with the
  poster (2–30, at most 20 on mythic). Capacity `groupSize − 1`.
- **`guild`**: `guildName`, `guildRealmSlug`, `days`, `hours` (`HH:MM`, an end before the
  start runs past midnight) in an IANA `timeZone` (checked with `Intl`), `endsAt`. The
  poster's Blizzard profile must name that guild and realm (the profile schema keeps the
  guild's realm slug, which can differ from the character's on connected realms).
  Capacity 50.

Common to all:

- **Fields.** `character` (the poster's own), `language`, `faction`, `roles` and `specs`
  (empty means any; pairs checked with the spec table), `message` (≤ 500), `discordUrl`.
  The BattleTag comes from the login, never the body. `roles` and `specs` are separate
  wishes, as for the two others of a 3v3: `roles: [healer]`, `specs: [mage/fire]` is "a
  healer, and a fire mage", not "a healing fire mage".
- **Windows.** `slots` (pvp, mplus, raid): 1–20 windows, each ≤ 24 h, ending in the future
  and within 30 days. The listing ends with the last one.
- **Plain text.** `plainTextSchema` (`plain-text.ts`) cleans `message` and the join `note`
  (≤ 200): NFC; invisible, control and bidi characters removed; blank lines capped. It
  refuses anything that reads as an HTML tag and `javascript:`/`vbscript:`/`data:`
  schemes. The front end must still render both as text. `discordUrl` takes only
  `discord.gg` / `discord.com/invite` / `discordapp.com/invite` invites, answered as
  `https://discord.gg/<code>`.
- **Own characters.** Poster and applicant characters must be on the account's list
  (`AccountCharactersService.account`), and not hidden. A logged-out account gets 403.
- **Character cards** (`CharacterCards`), not full pages, by the user's choice. Read straight from
  Blizzard (profile: spec, role, item level, guild; PvP bracket rating) and Raider.io
  (current score with its colour; raid progress on the listing's raid, or on the current
  raid for guild posts). Read on create, on request, and again on approval. A failing
  source leaves its fields null and never fails the call. `gender` is the profile's (it
  follows the barber), else the account list's; `viewOf` answers null for cards stored
  before it was kept (`withGender`).
- **Visibility** (`viewOf`). The poster's BattleTag is public. Applicants' BattleTags and
  notes go to the poster only. Approved players' BattleTags go to the poster and to one
  another. `pending` is the poster's; others get `pendingCount`. Accounts are stored by their
  opaque `accountId` (`accountLinkIdOf`, as on the account links), never the Battle.net
  id, and no answer carries either.
- **Requests.** One per account and listing, in the listing's region and faction. Refused
  when the listing is full or has 50 waiting. Rejected requests are kept, so the player
  sees the outcome and cannot ask again. `DELETE …/requests/mine` withdraws a request or
  leaves the group.
- **Editing.** `PUT /lfg/listings/:id` (`ListingsService.edit`), poster only, takes the whole
  listing as posted. What the cards on it were read for stays and answers 422 when changed:
  type, poster, PvP bracket, raid, guild name and realm; a Mythic+ listing keeps its season
  (`mplusDetailsIn`). A raid's `groupSize` below the approved players + 1 is 409. Requests
  are kept as they are. New `slots` or `endsAt` move the end (`expiresAt`); the TTL and the
  account indexes follow the document.
- **Limits.** 5 live listings and 20 open (pending or approved) requests per account. A
  rejected request no longer counts. The checks read, then write, so two posts at the
  same instant could pass one over; no lock, as before.
- **Moderation.** `DELETE /admin/lfg/listings/:id` (`admin-lfg.controller.ts`, `AdminKeyGuard`,
  `X-Admin-Key`) removes any listing, a hidden poster's included, for hate, violence or
  spam. It answers what was removed (id, type, poster's BattleTag and card, message, Discord
  link, `removedAt`) for the moderation record, and logs it. 404 once it has gone. Nothing
  else is kept: the answer is the only record.
- **Storage** (`ListingsStore`): Rankwarden's `lfg_listings`, one document per listing.
  The body schema is `src/rankwarden/dto/lfg-listing.dto.ts`; keep it and Rankwarden's
  mirror in step. `test/support/fake-rankwarden-lfg.ts` follows Rankwarden's endpoints
  and indexes.
  - **Reads** go straight to Mongo, hinted by name (`LfgListingIndexes`): `lfg_newest` /
    `lfg_type_newest` to browse, `lfg_owner` and `lfg_requester` (`requesterIds`, which
    Rankwarden derives from the three request lists) for `/lfg/mine` and the limits. Every
    read asks `expiresAt > now`: the TTL index (`lfg_expiry`) removes an ended listing
    only within a minute or so.
  - **Writes** go through Rankwarden (`RankwardenLfgClient`): `POST /lfg/listings`,
    `PUT /lfg/listings/:id` with the `version` read, `DELETE /lfg/listings/:id`. One
    attempt, `RANKWARDEN_TIMEOUT_MS`; a failure is a **502** "try again", and a 400 from
    Rankwarden is logged at error (the schemas drifted).
  - **Changes** are optimistic: read with `version`, apply, `PUT`. A **412** (another
    replica changed it first) reads again and redoes the change, 5 tries, then 409; a
    **404** is "no listing".
  - Rankwarden stores times at the top (`createdAt`, `updatedAt`, `expiresAt`) as dates;
    everything nested stays as sent (ISO strings).
  - Needs `ACCOUNT_LINK_SECRET`: without it (allowed outside production) every LFG call
    that needs the account answers 503, and browsing works anonymously.
- **Browsing.** `GET /lfg/listings` asks Mongo for the newest 1000 live listings matching
  `type`, `region`, `language`, `faction` (or neither), `bracket`, `dungeon` (or any),
  `raid` and `difficulty`, then filters by `role`, `class` and `spec` and hidden posters in
  memory, and pages the result. `role`, `class` and `spec` go through `wantsPlayer` (`wanted.ts`):
  a listing matches when it names nothing, or some spec of the asked class (or the asked
  spec) is one of the classes or specs it names, or has one of the roles it names (each
  spec's role from the spec table), in the asked `role` if any. A healer listing is no
  match for `class=deathknight`; a rogues-only listing is no match for `role=tank`.
  `bracket`, `dungeon`, `raid` and `difficulty` keep to their type;
  a listing for any dungeon matches every `dungeon`. Hidden posters are left out, and
  their listings answer 404.
- **Live check, 2026-12-17:** cards for a top eu M+ player took 0.2–3 s (Raider.io was
  the slowest): score 4449.6 `#ff8000`, `7/8 M`, and a guild on another realm than the
  character's. (Storage then was Redis; it moved to Mongo on 2026-12-26.)
- **Tests:** `test/lfg.spec.ts` (three Battle.net accounts, fake Blizzard and Raider.io,
  and `test/support/fake-rankwarden-lfg.ts`, a fake Rankwarden that follows the contract
  and writes the test database with the real indexes; it covers the 412 retry, an ended
  listing and a failing Rankwarden), `src/lfg/plain-text.spec.ts`,
  `src/lfg/dto/listing-body.dto.spec.ts`, `src/lfg/wanted.spec.ts`.

### Hidden players and guilds

Rankwarden can hide a player or a guild (`POST /hidden` there, commit 45f842f, 2026-11-25).
It keeps the list in `hidden_entries` and still collects their data. Soulseeker leaves them
out of every answer, and changes the list only through Rankwarden.

- **Endpoint.** `POST /admin/hidden` (`src/hidden/admin-hidden.controller.ts`).
  - Body: `{ kind: 'character', region, realmSlug, name, hidden }`, or
    `{ kind: 'guild', guildId | (region, realmSlug, name), hidden }`. A guild named by realm
    and name gets its id from `guilds` through `guild_search` (exact name wins): 404 if not
    stored.
  - Forwarded by `RankwardenSyncClient.setHidden` with one attempt. The DTO mirror is
    `src/rankwarden/dto/set-hidden.dto.ts`; keep it in step with Rankwarden's.
  - On success, `HiddenList.invalidate()`. Answers: 200 with Rankwarden's body, 400, 401,
    404, or 502 when Rankwarden failed and nothing changed.
- **Auth.** `@Public()` (no OAuth token: any visitor can get one) plus `AdminKeyGuard`: the
  `X-Admin-Key` header must equal `ADMIN_API_KEY`, compared through SHA-256 digests in
  constant time.
  - The key is at least 32 characters, a secret, redacted in health output, and generated
    and kept by `create-secrets.sh`.
  - With no key configured the route answers 404, so it is off, never open.
- **The list is the source of truth**, not the `hidden` flags Rankwarden copies onto
  `characters`, `mplus_characters` and `guilds`. The reasons:
  - the `*_ratings` rows and both archives carry no flag;
  - a local database may predate the flags;
  - `{ hidden: true }` without Rankwarden's `*_hidden` index would scan a whole season.
- **`HiddenList`** (`src/hidden/hidden-list.service.ts`, global module):
  - `current()` gives a `HiddenSet`: player keys `region/realmslug/nfc-lowercased-name`
    (Rankwarden's `mplusCharacterKey`, see `hiddenCharacterKey`) and guild ids. It is cached
    in Redis (`hidden:list`, `HIDDEN_LIST_TTL_SECONDS`, 60 s). Callers asking while a read
    is in flight share it (a world board asks once per region); a finished read is never
    reused, and `invalidate()` stops sharing one begun before it. `pvpCharacterIds()` is
    shared the same way.
  - `pvpCharacterIds()` maps hidden players to Blizzard character ids. It reads `characters`
    through `character_search` by folded name, then matches the exact key, as Rankwarden
    does. The ids are stable across seasons, so they filter live ladders and the archive
    alike.
  - `pvpExclusion(regions)` builds `$nor` on `{ region, characterId $in }`, or null when
    nobody is hidden there.
  - `invalidate()` drops the list, the ids and the cached answers filtered in the query
    (`pvp:board:`, `pve:mplus-board:`, `search:`), through `CacheService.deleteByPrefix`
    (SCAN, never KEYS). It purges again 10 s later (`HIDDEN_REPURGE_MS`): an answer another
    replica computed from the old list and stored just after the first purge goes too.
- **Where:**
  - **In the query**, so totals and paging stay exact: search (PvP `$nor` by id; M+ `key
    $nin`; guilds `id $nin`), `/pvp/leaderboard` live and archived, `/pvp/cutoffs` counts and
    lists, and `/pve/mplus-leaderboard` (`key $nin`, live and archive both carry `key`).
    Favorites (`hidden: { $ne: true }` on the read, then the list) answer them `notFound`.
  - **At serve time**, so cached answers follow the list at once:
    - runs (`anonymizeStoredRoster`), and run details and boss kills
      (`anonymizeRaiderIoRoster`);
    - guild member lists (`isHiddenMember`, realm slug from `profile_url` else `realmSlugOf`);
    - raid boards and bosses (hidden guilds filtered out; the rest keep their ranks).
  - **Before anything**, the same 404 as "no such character / guild": `/pvp/character` and
    `/pve/character` (no cache, upstream or sync), and `/pve/guild` when `guilds` holds it
    under a hidden id.
  - **Not filtered:** statistics that name nobody (tier lists, hero talents, both spec
    representations, compositions).
- **Anonymised** = Raider.io's own shape: `rioCharacterId: 0`, `characterName: 'Anonymous'`,
  `realmSlug: 'anonymous'`, `anonymized: true`. For Raider.io rosters, `character.id: 0`,
  `name: 'Anonymous'`, `anonymized: true`; class, spec, race, level, talents, role and items
  are kept; guild, ranks and `oldCharacter` are removed.
- **Tests:** `test/hidden.spec.ts` (a fake Rankwarden that writes `hidden_entries`; before and
  after, then shown again) and `src/hidden/anonymize.spec.ts`.

### Translated names

`GET /i18n/names?locale=` (`src/localization/`) gives the front end game names in one
language. Raider.io has no localization: tested 2026-11-25. `locale`, `lang` and the
like are refused with a 400 "Invalid request query input", and `Accept-Language` is
ignored. So the front end translates PvE names by id or slug.

- **Languages.** `LOCALES` (`blizzard.constants.ts`): Blizzard's 12 plus `zh_CN`, which was
  added the same day. It works on the global hosts for Game Data and Profile alike, so
  `/pvp/character?locale=zh_CN` works too. The user's languages are en_US, es_ES, pt_BR,
  fr_FR, de_DE, ru_RU, ko_KR and zh_CN; the rest cost nothing extra. The query takes any
  case and `-`.
- **Source.** `GameDataApi` (`src/blizzard/game-data.api.ts`) reads 8 indexes from
  `BLIZZARD_REGION` (US when that is `cn`), each with `locale: null`.
  `BlizzardHttpService.get` leaves the locale out for `null`, and Blizzard then names
  everything in every language at once (`{ en_US, de_DE, … }`).
  - Paths are configuration: `BLIZZARD_PATH_PLAYABLE_CLASSES`, `…_SPECIALIZATIONS`,
    `…_RACES` (and `…_RACE` for `SpecsJob`'s faction split), `…_TALENT_TREES` (hero trees), `…_KEYSTONE_AFFIXES`, `…_KEYSTONE_DUNGEONS`
    (the dynamic namespace), `…_JOURNAL_INSTANCES` and `…_JOURNAL_ENCOUNTERS`.
  - Validated with `src/blizzard/schemas/game-data-index.schema.ts`.
- **Builder** (`game-names.builder.ts`, pure, unit-tested): `buildGameNames` turns the
  indexes plus the catalogue (`PveCatalogue.raids()` and `mplus_dungeons`) into one
  document with every language. `namesIn` picks one language, falling back to English.
  - Classes, specs, races, hero trees and affixes are by Blizzard id.
  - Dungeons are by `challengeModeId`, which is Blizzard's keystone dungeon id, else by
    English name.
  - Raids and bosses are by English name through `nameKey` / `shortNameKey`
    (`src/common/utils/name-key.ts`, shared with the per-boss kills).
  - A re-release (Awakened, Fated, or a prefix read off the catalogue the same way as for
    boss icons, `rereleasePrefixes`) falls back to the original raid's and boss's name.
  - What finds no match is left out (the front end keeps its English) and logged at warn,
    with the list at debug.
- **Real data (2026-11-25).**
  - Everything matched except the `tier-mn-1` raid name and Halondrus (Blizzard has
    "Halondrus the Reclaimer").
  - One language is 11–16 KB.
  - The first build takes ~1.2 s; later answers take ~6 ms.
- **Cache.** `ss:cache:i18n:game-names`, one value for every language.
  - Fresh for `I18N_NAMES_TTL_SECONDS` (a week), and kept `I18N_NAMES_STALE_SECONDS`
    (30 days) more.
  - Rebuilt in one `SharedFlight` across replicas.
  - When Blizzard fails, the kept copy is served; with nothing kept, it is 502, or 503 for
    a spent budget.
  - To pick up a new patch's names now, delete the key.
- **Not covered:** item and spell names (gear, talents). The front end uses Wowhead
  tooltips for those.
- **Tests:** `src/localization/game-names.builder.spec.ts` and `test/i18n-names.spec.ts`. The
  integration test checks that the 8 requests carry no `locale`, the namespaces, every
  language from one build, the stale copy and the 502.

## 8. Rankwarden sync

`RankwardenSyncClient.pushPvpCharacter` / `pushMplusCharacter`, and on the same path
`linkAccountCharacters` (`POST /accounts/characters`, §4) and `setHidden`
(`POST /hidden`, §7, Hidden players and guilds). Looking for group writes have their own
client, `RankwardenLfgClient` (§7, Looking for group), since a person waits on each: one
attempt, and failures throw. The rest of this section is about the sync client:

- It validates against the mirrored DTOs, then POSTs to `RANKWARDEN_BASE_URL`.
- It never throws. It returns `written`, `invalid` (400), `not-tracked` (404), `busy`
  (409 after `RANKWARDEN_SYNC_RETRY_LIMIT` retries, backoff `base × 2^n`) or `failed`.
- With default options a 409 retries for ~35 s, so a page must never wait on that. Push
  after responding, or, as the PvP character page does to read `previousRating` back,
  wait on one attempt only: `{ retries: 0, timeoutMs }`. Wrap the call in
  `withRunId(RunKind.Sync, …)` for log correlation.
- Every sync is a write that rotates Rankwarden's `previousRating` (PvP) and
  `previousMythicScore` (M+). Never send the same data twice "to be sure".
- The PvP endpoint replaces every bracket at once, so send the whole document. The M+
  endpoint merges runs and never lowers a score. Rankwarden never creates characters.
- PvP brackets carry no `rank`: only the leaderboard has one, and Rankwarden keeps what its
  sweep stored.
- **Every `profile.talentLoadouts` entry carries `pvpTalents`.** Rankwarden defaults a
  missing list to `[]` and stores it, so a push without it would wipe the spec's stored PvP
  talents. `pvpTalentsOf` (`src/pvp/character/character.mapper.ts`) builds it from the
  cached `pvpTalentSlots` exactly as Rankwarden does: slot order, empty slots left out,
  `selected.talent` and `selected.spell_tooltip.spell.id`. The schema mirror is in
  `src/rankwarden/dto/character-sync.dto.ts`.

## 9. API docs (Swagger)

`@nestjs/swagger` (`src/docs/`), served at `/docs` (`/docs/openapi.json`) only when
`NODE_ENV` is not `production`. The docs map every route, and anonymous tokens exist to
make scraping harder.

- **Query parameters come from the zod schemas** through `ApiZodQuery(schema)`
  (`z.toJSONSchema`, `io: 'input'`, `target: 'openapi-3.0'`). They cannot drift from
  validation.
  - Fields that normalise before validating (`region`, `class`, `type`) lose their enum
    on the way, so they carry it in `.meta({ enum, description, example })`.
  - A new route documents its query with `@ApiZodQuery(itsSchema)`, plus
    `@ApiBearerAuth(BEARER_AUTH)` unless it is `@Public()`.
- **Responses** are TypeScript interfaces, so they are documented by example
  (`@ApiOkResponse({ schema: { example } })`).
- **The token endpoint** is oidc-provider's, not a Nest route, so `swagger.ts` adds it
  to the document by hand. That is what lets "Try it out" obtain a token.
- **Origin.** For that to work, outside production the service's own origin (from
  `OIDC_ISSUER`) is allowed to obtain tokens next to `CORS_ORIGINS`. See
  `issuance-origins.ts`, used by both the issuance policy and oidc-provider's CORS.
- **Helmet** gets a separate policy on `/docs` without `upgrade-insecure-requests`.
  Under plain http that directive sends the browser to `https://localhost` for the UI's
  own scripts, and the page stays blank. The API keeps the full policy.

## 10. Health and logging

- `/health` is liveness and touches nothing. `/health/ready` pings MongoDB and Redis
  (both hard dependencies, 503 if either is down). Blizzard, Raider.io, Rankwarden,
  the forum and Twitch are observed from real traffic: a `down` upstream degrades the status to `degraded`
  but keeps 200.
- The readiness body includes the budget usage. The public HTTPRoute redirects
  `/health/ready` to `/health`, so that detail stays inside the cluster.
- Each request runs under `withRunId('http')`, so every line it causes is tagged
  `[http a1b2c3]`. Requests are logged at `debug`; a 5xx is logged at `warn`. Query
  strings are never logged.
- The Blizzard OAuth check at boot logs an error and records a health failure, but does
  not stop the boot (Blizzard is a soft dependency here, unlike in Rankwarden).

## 11. Configuration

All variables are validated at start; `npm run config:check` runs the same validation
without starting. `.env.example` documents each one. Production refuses to start
without `OIDC_JWKS`, without `OIDC_COOKIE_KEYS`, without `ACCOUNT_LINK_SECRET`, with
an `http://` issuer, or with only one of `RENDERER_CLIENT_ID` and `RENDERER_CLIENT_SECRET`. Endpoint paths are configuration (`BLIZZARD_PATH_*`, `RAIDERIO_PATH_*`) with checked
placeholders, as in Rankwarden. The boss icons job reads `BOSS_ICONS_ENABLED` (default
`true`), `BOSS_ICONS_REFRESH_SECONDS` (86400) and `BOSS_ICONS_RETRY_SECONDS` (3600); the
spec table job `SPECS_ENABLED`, `SPECS_REFRESH_SECONDS` (86400) and `SPECS_RETRY_SECONDS`
(3600), which the PvP talents pass shares; the guild logos job `GUILD_LOGOS_ENABLED`,
`GUILD_LOGOS_REFRESH_SECONDS` (86400), `GUILD_LOGOS_RETRY_SECONDS` (3600) and
`GUILD_LOGO_HOSTS`. Every production value is in `deploy/helm/soulseeker/env/production.env`.

## 12. Test suite

- **Unit** (`src/**/*.spec.ts`): no services needed.
- **Integration** (`test/**/*.spec.ts`):
  - `bootTestApp()` boots the real `AppModule` through `configureApp()` against real
    MongoDB and Redis, with every upstream on one local `FakeUpstream` HTTP server
    (`/blizzard/{region}`, `/raiderio`, `/rankwarden`, `/turnstile`, `/forum`, `/twitch`;
    Battle.net's OAuth at `/bnet`, from `test/support/bnet.ts`).
  - Only the Blizzard token provider is replaced. Retries, budget hooks and key
    redaction run for real.
  - Two boots in one file that share the upstream represent two replicas
    (`test/budgets.spec.ts`).
- **One configuration per test file**: `ConfigModule` reads the environment once per
  module graph, and the harness refuses a second boot with different settings.
- `resetRedis(app)` clears the file's keys between tests.
- **CI's `test` job runs on `ubuntu-22.04`, not `ubuntu-latest`.** MongoDB 8.x refuses
  to start on Linux kernels 6.19 to 7.0.13 (SERVER-121912, a clash with its bundled
  TCMalloc). The ubuntu-24.04 image moved into that range on 2026-10-18, while 22.04 is
  on 6.8.
  - The job prints `uname -r` first, so a kernel change shows up on a green run before
    it breaks one.
  - Return to `ubuntu-latest` once MongoDB ships a fix or the runners reach 7.0.14+.
  - Same fix as Rankwarden's CI (83825fd).
  - The same limit applies to a local Docker VM. This machine's WSL2 kernel is 6.18,
    just below the range, so a WSL kernel update could stop the local MongoDB.

## 13. Testing playbook

For agents asked to test Soulseeker, whether the suites or a running instance. Everything
here can be run without asking, except what spends real upstream quota at scale or
touches a cluster: say what you will run first.

### 13.1 Choose the kind of test

| Kind | Proves | Touches | Use when |
| --- | --- | --- | --- |
| Unit (`npm test`) | pure logic: schemas, scoring, mappers, budgets, sync client | nothing | always, first |
| Integration (`npm run test:int`) | the real app end to end, with every upstream faked | local MongoDB + Redis, test databases only | after any change to a route |
| Live smoke (§13.4) | the running service against real data | the local `rankwarden` database (read), real Blizzard / Raider.io (a few calls), Rankwarden's sync (writes) | checking a build, a deploy, or real data shapes |

Report results as counts: files and tests passed and failed, with each failing test's name
and assertion. If a step was skipped (MongoDB down, no credentials), say so; do not call
it passed.

### 13.2 Prerequisites

```bash
node --version                 # 24.x
npm install                    # needs the read:packages token in ~/.npmrc
npm run db:up                  # Redis on 6379
# MongoDB on 27017: Rankwarden's compose (its data), or `npm run db:up:standalone` (empty)
npm run build                  # the suites do not need it; config:check and start:prod do
```

- The integration suite's global setup fails readably if MongoDB or Redis is down. It does
  not need Rankwarden's data: every file seeds its own. `TEST_MONGODB_URI` and
  `TEST_REDIS_URL` point it elsewhere.
- A live smoke test needs Rankwarden's data in MongoDB, `.env` filled in, and
  `npm run start:dev` (or `npm run docker:up`). Rankwarden on `:3000` is needed only to see
  syncs land; without it they fail quietly, and readiness shows `rankwarden: down`, which
  degrades the status but keeps 200.

### 13.3 Running the suites

```bash
npm run typecheck && npm run lint
npm test                                                        # unit
npm run test:int                                                # integration
npx vitest run --project integration test/pve-raid.spec.ts      # one file
npx vitest run --project integration -t "falls back to heroic"  # by test name
npm run test:cov                                                # unit coverage
```

Each endpoint has one integration file:

| Endpoint | File |
| --- | --- |
| `/oidc/*`, `/session`, guards | `test/auth.spec.ts` |
| Battle.net login, `/me/characters`, account links | `test/bnet-login.spec.ts` |
| Farseer's server renderer client (`client_credentials`, its rate limit) | `test/renderer-client.spec.ts` |
| budgets across replicas | `test/budgets.spec.ts` |
| replicas sharing Redis: `DailyPass`, `SharedFlight` found-nothing, refresh-token reuse, account list, `deleteIf` | `test/multi-pod.spec.ts` |
| compression | `test/compression.spec.ts` |
| Swagger | `test/docs.spec.ts` |
| `/health*` | `test/health.spec.ts` |
| `/search/suggestions` | `test/search.spec.ts` |
| `/pvp/seasons` | `test/pvp-seasons.spec.ts` |
| `/pvp/leaderboard` | `test/leaderboard.spec.ts` |
| `/pvp/cutoffs` | `test/cutoffs.spec.ts` |
| `/pvp/tier-list` | `test/tier-list.spec.ts` |
| `/pvp/hero-talents` | `test/pvp-hero-talents.spec.ts` |
| `/pvp/spec-representation` (+ history) | `test/spec-representation.spec.ts`, `test/spec-representation-history.spec.ts` |
| `/pvp/character` | `test/pvp-character.spec.ts` |
| PvP seasons service | `test/pvp-seasons.spec.ts` |
| `region=world` on PvP | `test/pvp-world.spec.ts` |
| `/pve/character` | `test/pve-character.spec.ts` |
| `/pve/guild` | `test/guild.spec.ts` |
| `/pvp/favorites`, `/pve/favorites` | `test/favorites.spec.ts` |
| Spec table and `SpecsJob`; `/classes-and-specs`, `/races`, `/expansions`, `/pvp/tiers`; hero tree cleanup, expansion corrections | `test/specs.spec.ts`, `src/pvp/specs.spec.ts` |
| `PvpTalentsJob`, `/items-and-spells`, `/site-values` | `test/items-and-spells.spec.ts` |
| Guild logos job and `/guild-logos` | `test/guild-logos.spec.ts` |
| PvE catalogue | `test/pve-catalogue.spec.ts`, `test/season-rollover.spec.ts` (Mythic+ and PvP rollovers, the current raid) |
| Boss icons job and store | `test/boss-icons.spec.ts`, `src/pve/boss-icons/boss-icons.matcher.spec.ts` |
| `/pve/raids`, `/pve/raid`, `/pve/bosses` | `test/pve-raids.spec.ts`, `test/pve-raid.spec.ts`, `test/pve-bosses.spec.ts` |
| `/pve/mplus-seasons` | `test/pve-mplus-seasons.spec.ts` |
| `/pve/mplus-leaderboard` | `test/pve-mplus-leaderboard.spec.ts` |
| `/pve/mplus-runs`, `/pve/mplus-run` | `test/pve-mplus-runs.spec.ts`, `test/pve-mplus-run.spec.ts` |
| `/pve/mplus-compositions` | `test/pve-mplus-compositions.spec.ts` |
| `/pve/spec-representation` | `test/pve-spec-representation.spec.ts` |
| `/pve/tier-list` | `test/pve-tier-list.spec.ts` |
| `/pve/mplus-cutoffs` | `test/pve-mplus-cutoffs.spec.ts` |
| `/news/forum-posts`, `/news/forum-post`, `/news/categories` | `test/news.spec.ts` |
| `/pvp/season-rewards`, `/pve/season-rewards` | `test/season-rewards.spec.ts` |
| `/twitch/streams` | `test/twitch.spec.ts` |
| `/lfg/*`, `/admin/lfg/*` | `test/lfg.spec.ts` (logins from `test/support/bnet.ts`) |

### 13.4 Live smoke test

Against `http://localhost:3001` (or a port-forward). Get a token first; the `Origin` must be
in `CORS_ORIGINS` (`http://localhost:5173` locally, `https://rankwarden.gg` in production):

```bash
BASE=http://localhost:3001
ORIGIN=http://localhost:5173
token() {
  curl -s -X POST "$BASE/oidc/token" -H "Origin: $ORIGIN" \
    -d grant_type=urn:soulseeker:grant-type:anonymous -d client_id=soulseeker-web | jq -r .access_token
}
T=$(token)                                   # lasts 10 min; call token() again after
get() { curl -s -w '\n%{http_code} %{time_total}s\n' -H "Authorization: Bearer $T" "$BASE$1"; }
get '/pvp/tier-list?region=us&bracket=shuffle'
```

Against a production-configured instance (issuer `https://api.rankwarden.gg/oidc`), use
`ORIGIN=https://rankwarden.gg` and also send
`--data-urlencode resource=https://api.rankwarden.gg`.

Each request below is answered from MongoDB unless marked. The figures are those of the
local data on 2026-11-16 and will move. **U** marks a real upstream call (Blizzard or
Raider.io quota); **S** marks a write to Rankwarden through its sync endpoint.

| Request | Expect |
| --- | --- |
| `/health/ready` (no token) | 200, `status` `ok` or `degraded`, `mongo` and `redis` `ok` |
| `/session` | 200, `subject` starts `anon:`, `scopes` `["api:read"]` |
| `/me/characters` (anonymous token) | 403, `WWW-Authenticate: Bearer error="insufficient_scope"` |
| `/search/suggestions?type=pvp&q=pe` | 200, `characters` ≤ 100, `guilds` `[]` |
| `/search/suggestions?type=pve&q=ec` | 200, `characters` and `guilds` |
| `/pvp/seasons` | 200, 16 seasons (42 → 27), 42 `current` with four regions, `endsAt: null`, 42 `brackets` all five |
| `/pvp/leaderboard?region=us&seasonId=42&bracket=3v3&pageSize=3` | 200, `current: true`, 3 entries, ratings non-increasing |
| `/pvp/leaderboard?region=world&seasonId=42&bracket=3v3` | 200, `cutoff: null`, `regionCutoffs`, each entry has `region` |
| `/pvp/leaderboard?region=us&seasonId=42&bracket=shuffle-mage-fire` | 200, every entry's `bracket` is `shuffle-mage-fire` |
| `/pvp/cutoffs?region=us&bracket=shuffle` | 200, `cutoff: null`, every spec has its own `cutoff` |
| `/pvp/cutoffs?region=us&bracket=3v3&class=rogue&spec=subtlety` | 200, every character at or above `cutoff.rating` |
| `/pvp/tier-list?region=us&bracket=shuffle` | 200, 40 specs, scores non-increasing, tiers S→D in order |
| `/pvp/hero-talents?region=world&bracket=3v3&top=50` | 200, 13 classes; every spec's `covered` ≤ `characters` ≤ 50 |
| `/pvp/spec-representation?region=eu&bracket=shuffle&rating=2100&date=latest&returnAvailableDates=true` | 200, `share`s sum to ~1, `availableDates` ascending, ≤ 30, includes `date` when it is in the window |
| `/pvp/spec-representation/history?region=eu&bracket=shuffle&rating=2100` | 200, `days` oldest first, all within `from`–`to` |
| `/pvp/character?region=us&realmSlug=tichondrius&characterName=Petkick` | 200 **U S**; `brackets` non-empty; Rankwarden logs "Synced us/Petkick" |
| `/pve/character?region=us&realmSlug=illidan&characterName=Bondd` | 200 **U S**; `previousMythicScore` key present; Rankwarden logs "Synced Mythic+ us/illidan/bondd" |
| `/pve/character?region=us&realmSlug=illidan&characterName=Bondd&mplusSeasonScore=season-mn-2` | 200 **U**, `mythicPlusScores` only: no run lists, no `previousMythicScore` |
| `/pve/guild?region=eu&realmSlug=tarren-mill&guildName=Echo` | 200 **U**, `members` of ranks 0 and 1 only |
| `/pve/raids` | 200, 32 raids, `ends` null for open raids, one `current`, six `rerelease` |
| `/pve/raid?raidSlug=current` | 200, `difficulty` the hardest with guilds, ≤ 100 guilds, `logo`s on `/guild-logos/` or null |
| `/pve/bosses?raidSlug=current&top=3` | 200, one `difficulty` for the whole answer, ≤ 3 rankings per boss |
| `/pve/mplus-seasons` | 200, 21 seasons, `affixes` non-empty, `scoreColors` on each |
| `/pve/mplus-seasons?details=none` | 200, the same seasons without `cutoffs` and `scoreColors` |
| `/pve/mplus-seasons/season-mn-2` | 200, one season with both |
| `/items-and-spells?items=275302&locale=de_DE` | 200, a German name and an icon, `complete: true` |
| `/site-values` | 200, `lfg`, `representationRatings`, `mplusArchive` |
| `/pve/mplus-leaderboard?region=world&pageSize=5` | 200, `current: true`, scores non-increasing, `isFullyCovered` on each entry |
| `/pve/mplus-leaderboard?subRole=melee&pageSize=5` | 200, `subRole: 'melee'`, every `profile.specId` a melee spec (81,004 on world) |
| `/pvp/leaderboard?region=us&seasonId=42&bracket=shuffle&role=healer` | 200, `role: 'healer'`, `cutoff: null`, every entry's `bracket` a healer ladder |
| `/pvp/leaderboard?region=us&seasonId=42&bracket=shuffle&subRole=ranged` | 200, Frost Mage present, no Frost Death Knight |
| `/pvp/cutoffs?region=us&bracket=shuffle&role=healer` | 200, only healer specs, `total` their sum |
| `/pve/mplus-runs?region=world&dungeon=murder-row&pageSize=5` | 200, every run's `dungeon.slug` is `murder-row`, `rank` 1..5 |
| `/pve/mplus-run?keystoneRunId=19324786` | 200 **U**, `dungeon.slug` `murder-row`, `mythic_level` 22 |
| `/pve/mplus-compositions?top=1000` | 200, ≤ 50 compositions of 5 members, `share`s sum to ≤ 1 |
| `/pve/spec-representation?region=world` | 200, `percent`s sum to ~100 |
| `/pve/tier-list?region=world` | 200, `minScore` 2000, 40 specs |
| `/pve/mplus-cutoffs?region=us` | 200 **U**, `populations` and `history` |
| `/pvp/season-rewards?includeSeasons=true` | 200, season 42 `provisional`, ~14 `achievements` with the Gladiator mount, two `viciousMounts` (`itemId` null, `itemCandidateIds` [275432, 275433]), 13 Elite sets, 1 Elite arsenal and 2 tabards (no Gladiator sets or arsenal), `label` Venomous, `expansionId` 11; `seasons` 42 → 1 |
| `/pve/season-rewards?includeSeasons=true&raid=current&includeRaids=true` | 200 once Rankwarden has read the Mythic+ rewards, `season-mn-2` first; `raid` the-venomous-abyss (Venom's End, AotC and CE, Primeval Skyfriend), 27 `raids` |

Send a second identical request to see the cache: the same body, much faster. A
`forceRefresh=true` repeated within 5 minutes is ignored. **Never loop the U rows**: each
costs real quota (a PvP page is ~14 Blizzard requests). Each S row rotates Rankwarden's
`previousRating` or `previousMythicScore`.

### 13.5 Negative cases

| Request | Expect |
| --- | --- |
| any API route without `Authorization` | 401 `invalid_request` |
| with a garbage or expired token | 401 `invalid_token` |
| `POST /oidc/token` without `Origin`, or with another (either grant) | 403 `access_denied` "origin not allowed" |
| `OPTIONS /oidc/token` with a foreign `Origin` | 403, no `Access-Control-Allow-Origin` |
| anonymous grant with `resource=https://evil.example` | 400 `invalid_target` |
| `/pvp/leaderboard?region=us&bracket=3v3` (no `seasonId`) | 400, `seasonId`: "is required" |
| `/pve/mplus-run?keystoneRunId=abc` | 400, "must be a number" |
| a Raider.io route with the minute budget spent and nothing cached | 503, `Retry-After: 60`, message naming the run, guild, character or cutoff analysis |
| 11 token requests in a minute from one IP | 429 with `Retry-After` |
| `/pvp/leaderboard?region=us&seasonId=42&bracket=3v3&spec=fire` | 400, spec needs class |
| `/pvp/leaderboard?region=us&seasonId=42&bracket=3v3&page=4002&pageSize=50` | 400, past row 200,000 |
| `/pvp/cutoffs?region=us&bracket=2v2` | 400 |
| `/pvp/cutoffs?region=us&bracket=3v3&class=paladin&spec=fire` | 404 |
| `/pvp/spec-representation?region=eu&bracket=3v3&rating=2000&date=latest` | 400, not a snapshot rating |
| `/pvp/spec-representation?region=eu&bracket=3v3&rating=2100&date=2026-02-30` | 400, not a calendar date |
| `/pvp/character?region=cn&realmSlug=x&characterName=abc` | 400, no Blizzard API in China |
| `/pvp/character?region=us&realmSlug=x&characterName=a1` | 400, letters only |
| `/pve/character?region=us&realmSlug=illidan&characterName=Bondd&raidProgression=nope` | 400, not in the catalogue; no Raider.io call |
| `/pve/guild?region=eu&realmSlug=tarren-mill&guildName=Echo&showFullRoster=true&raidEncounters=tier-mn-1` | 400, one widget per call |
| `/pve/mplus-leaderboard?class=mage&spec=fire&role=dps` | 400, spec and role never together |
| `/pvp/leaderboard?…&role=tank&subRole=melee` (any of the three endpoints) | 400, "is only for role dps" |
| `/pvp/leaderboard?region=eu&seasonId=42&bracket=shuffle&class=priest&role=tank` | 400, "has no tank spec" |
| `/pvp/leaderboard?region=eu&seasonId=42&bracket=shuffle&class=deathknight&spec=discipline` (or `/pvp/cutoffs`, `/pve/mplus-leaderboard`) | 400, "is not a deathknight spec" |
| `/pvp/leaderboard?region=eu&seasonId=42&bracket=shuffle-mage-fire&role=dps` | 400, a spec ladder already names a spec |
| `/pvp/leaderboard?region=eu&seasonId=41&bracket=3v3&role=dps` (an archived season) | 400, archived 3v3 has no class |
| `/pvp/cutoffs?region=eu&bracket=shuffle&class=mage` (class without spec or role) | 400 |
| `/pve/mplus-runs?season=season-nope` | 404 |
| `/pve/mplus-runs?season=season-mn-1&dungeon=murder-row` | 404, not run in MN 1 |
| `/pve/raid?raidSlug=nope` | 404 |
| `/pve/mplus-seasons/season-nope` | 404 |
| `/items-and-spells` (no ids, or over 60) | 400 |
| `/pve/bosses?raidSlug=current&bossSlug=nope` | 404 |

Every 400 body is `{ message: "Invalid <what>", issues: [{ path, message }] }`, and never
repeats the input. A required numeric parameter (`seasonId`, `rating`, `keystoneRunId`)
goes through `requiredNumber()` (`src/common/pipes/required-number.ts`), so a missing one
reads "is required", not "expected number, received NaN".

To spend a budget in a test, fill the current bucket in Redis: for Raider.io,
`redis.key('budget', 'raiderio', 'minute', Math.floor(Date.now() / 5000))`. For
Blizzard's hour, use one-minute buckets: `redis.key('budget', 'blizzard', 'hour',
Math.floor(Date.now() / 60000))`. The 503 test in `test/pve-mplus-run.spec.ts` does this.

### 13.6 Invariants worth asserting

- **Boards.** Ratings or scores non-increasing down a page; `entries.length ≤ pageSize`;
  `rank` on the M+ boards is `(page − 1) × pageSize + i + 1`; `totalPages` never points past
  row 200,000.
- **`world`.** Every PvP and M+ entry carries `region`. PvP world answers have
  `cutoff: null` and a `regionCutoffs` map.
- **Tier lists.** Exactly the 40 pairs of the spec table; `score` in 0–100 and non-increasing;
  tier order S, A, B, C, D for the specs with `modifier: 1`; each line within 2 specs of
  its baseline (4/10/12/10/4 for 40). `score` = min(100, `baseScore` × `modifier`) ±0.01.
  On 2v2, 3v3 and Shuffle every tank has `modifier: 0.5` and, today, tier D; on RBG and
  Blitz tanks have 1.3 and healers 1.1.
- **Shares.** PvP `share` is 0–1 and sums to ~1 over `specs`; M+ `percent` is 0–100;
  composition `share`s sum to at most 1.
- **Optional keys.** Archived PvP rows have no profile keys at all (absent, not null).
  `previousMythicScore` exists only on the whole `/pve/character` page. Each guild widget
  answers only its own shape.
- **Freshness.** `stale: false` unless an upstream failed; `fetchedAt` is ISO.
- **Compression.** An answer over 1 KB, asked with `Accept-Encoding: br`, has
  `Content-Encoding: br`; `/health*` and `/oidc*` are never compressed.

### 13.7 Writing an integration test

```ts
import { anonymousTokens, bootTestApp, resetRedis, type TestApp } from './support/app.js';
import { openTestDatabase } from './support/database.js';

let app: TestApp, db: Db, drop: () => Promise<void>, token: string;

beforeAll(async () => {
  app = await bootTestApp({ env: { RATE_LIMIT_API_PER_MINUTE: '1000', RAIDERIO_RETRY_LIMIT: '0' } });
  ({ db, drop } = await openTestDatabase(app.dbName));
  // Seed Rankwarden's shapes: catalogue, current-season state, the documents read.
  await db.collection('mplus_seasons').insertMany([/* … */]);
  await db.collection('mplus_season_state').insertMany([/* … */]);
  // Create every index the service hints by name, with Rankwarden's exact name and keys.
  await db.collection('mplus_runs').createIndexes([/* … */]);
  token = (await anonymousTokens(app)).access_token;
});
beforeEach(() => resetRedis(app)); // otherwise the cache answers with the last test's data
afterAll(async () => {
  await drop?.();
  await resetRedis(app);
  await app?.close();
});

it('answers the run', async () => {
  app.upstream.route((req) =>
    req.path === '/raiderio/mythic-plus/run-details' ? { status: 200, body: details } : undefined,
  );
  const res = await fetch(`${app.url}/pve/mplus-run?keystoneRunId=100`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(200);
  expect(app.upstream.requestsTo('/raiderio/mythic-plus/run-details')).toHaveLength(1);
});
```

The traps:

- **Hinted indexes must exist.** Board queries pass `hint` with Rankwarden's index name
  (`Indexes`, `MplusBoardIndexes`, `MplusRunIndexes` in `src/database/collections.ts`). On a
  test database without that index the query fails, and the route answers 500. Copy the
  name and keys from `collections.ts`.
- **One configuration per file.** `ConfigModule` reads the environment once per module
  graph, and `bootTestApp` refuses a second boot with different settings. A test that needs
  other settings goes in another file.
- **`CurrentSeasons` caches 60 s in memory**, per app. Seed `season_state` and
  `mplus_season_state` before the first request, and do not change the current season within
  a file.
- **Redis survives between tests** in a file. Call `resetRedis(app)` in `beforeEach`, or a
  cached answer hides the change. That includes the catalogue keys (`pve:raids`,
  `pve:mplus-seasons`).
- **Unrouted upstream calls answer 599.** Route every path the code calls; routes are tried
  newest first. `app.upstream.requestsTo(prefix)` counts calls: that is how "cached, not
  asked again" and "400 before any upstream call" are proved.
- **Upstream paths** on the fake: `/blizzard/<region>/…`, `/raiderio/…`, `/rankwarden/…`,
  `/turnstile`. A fake Rankwarden route may write to the test database before answering, to
  stand for a real sync.
- **Two replicas**: boot twice in one file with the same `env`, passing the same `upstream`,
  as `test/budgets.spec.ts` and `test/pvp-character.spec.ts` do. Each replica signs its
  own tokens in tests, so get a token from each (`anonymousTokens(replica)`). To make two
  requests overlap, add a route that holds its answer (`await` a timer) before returning.
- **Speed**: set `*_RETRY_LIMIT` to `0` in failure tests, or each failure waits for got's
  retry.
- **Dates** in seeds are `Date` objects, as Rankwarden stores them; answers carry ISO strings.

### 13.8 Testing in a local Kubernetes cluster

This machine has a kind cluster, `prodlike`, with Rankwarden deployed. Two local traps:

- Host `kubectl` fails TLS (antivirus interception, or a stale kubeconfig). Run `kubectl` and
  `helm` in a container on the docker `kind` network, with the kubeconfig's server set to
  `https://prodlike-control-plane:6443`.
- Load images with
  `docker save soulseeker:local | docker exec -i prodlike-control-plane ctr -n k8s.io images import -`
  when `kind load` is not available.

Then deploy as §14 says. To prove the NetworkPolicies, start throwaway pods with
`kubectl run --rm -i --restart=Never` in each namespace, with and without the
`soulseeker.io/redis-client=true` label, and try a TCP connect to each service:

- Rankwarden `:3000` and MongoDB `:27017`: open from `soulseeker`, refused from `default`.
- Readiness is per replica: each pod reports upstreams only from its own traffic. Check
  every pod; budgets read the same on all of them.
- Redis: open only to labelled pods in `soulseeker`.
- Soulseeker `:3001`: refused to everything but the gateway and `farseer` namespaces.

## 14. Deployment

Read [deploy/README.md](deploy/README.md) for the full procedure. What an agent needs:

- **Namespace `soulseeker`.** It is the default in both scripts (`NAMESPACE`). Rankwarden's
  NetworkPolicies must list it: `networkPolicy.allowedNamespaces` in its `rankwarden` chart,
  `allowedNamespaces` in its `mongodb` chart. That change is the user's, in Rankwarden.
- **Order.**
  1. `create-secrets.sh` creates the namespace, `redis-auth`, `soulseeker-app` and `ghcr`.
     It is idempotent and keeps generated passwords and keys.
  2. `deploy.sh <image tag>` installs the Redis release, waits for it, then installs the
     Soulseeker release and waits. `SKIP_REDIS=1` skips the Redis release.
- **Overrides** without editing charts: `REDIS_HELM_ARGS`, `SOULSEEKER_HELM_ARGS`. For one
  setting, `--set-string envOverrides.KEY=value`, e.g. adding a dev origin to `CORS_ORIGINS`.
- **Charts.**
  - `soulseeker`:
    - Deployment, with a `preStop` sleep (`preStopSleepSeconds`, 5; 0 turns it off) so a
      stopping pod serves while it leaves the load balancer.
    - HPA: 2–3 replicas at 70% CPU (6 until 2027-01-01; capped so the pods fit on two nodes). `autoscaling.enabled=false` falls back to `replicas`.
    - PDB: `minAvailable: 1` whenever at least two replicas run.
    - ConfigMap from `env/production.env`. A credential there fails the render.
    - HTTPRoute for `api.rankwarden.gg`, with `/health/ready` redirected to `/health`.
    - NetworkPolicy admitting the gateway namespace and `farseer` (its server renderer
      calls the in-cluster service) only.
  - `redis`:
    - A one-node StatefulSet with AOF on a 1 GiB volume, `volatile-lru` at 512 MB
      (memory limit 768 Mi), raised from 256 MB for LFG listings. Those carry a TTL too,
      so a Redis at its ceiling may evict one early: watch `evicted_keys`.
    - Password from `redis-auth`.
    - A NetworkPolicy for labelled clients only.
- **Checking a deploy.** Run `kubectl -n soulseeker get pods,hpa,pdb`, then a port-forward
  and the first rows of §13.4:
  - `/health/ready` must show `mongo` and `redis` `ok`;
  - a token must issue with the production origin and resource;
  - one PvP and one PvE character page must show their sync in Rankwarden's log.
- **Redis by hand.** The Secret is base64: decode it, and never print it. There is no named
  user: authenticate as `default`. A port-forward bypasses the NetworkPolicy.
- **Before the first deploy**, besides Rankwarden's NetworkPolicies: Soulseeker's Blizzard
  client must list `https://api.rankwarden.gg/auth/bnet/callback` among its redirect URLs,
  and after `create-secrets.sh` Farseer's Secret needs the same `RENDERER_CLIENT_SECRET`
  (deploy/README.md shows the copy without printing it).
- **Validated in CI**: Helm lint and render with `--namespace soulseeker`, the scripts parse,
  and `env/production.env` passes `config-check`. Locally on 21 December 2026 (no cluster):
  the image builds and `sharp` works in it as the pod runs it (user 1000, read-only root),
  `config-check` passes inside the image, and both charts lint and render. Without helm on
  the machine, run it in a container: `docker run --rm -v <repo>/deploy:/deploy -w /deploy
  alpine/helm:3 lint helm/soulseeker --set image.tag=ci`.
- **Not yet verified**: HPA scaling (no metrics-server locally), the Gateway and HTTPRoute,
  DigitalOcean storage, GHCR pulls, and the workflows.
