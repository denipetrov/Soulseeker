# Soulseeker

Soulseeker is the API behind the Rankwarden website. [Rankwarden](../Rankwarden) collects
World of Warcraft rankings into MongoDB; Soulseeker turns that data into what the front
end shows: PvP ladders, title cutoffs, tier lists, Mythic+ boards, raid races and
character pages.

What it reads, and what it does with it:

- It **reads** Rankwarden's MongoDB, read-only.
- It **looks up** single characters, guilds and runs on demand from Blizzard and Raider.io,
  with its own API keys and request budgets.
- It **caches** in Redis.
- It **sends** fresh character data back to Rankwarden, so every page visit improves the
  shared database.

Every API call needs an OAuth 2.0 access token, which Soulseeker issues itself.

| | |
| --- | --- |
| Runtime | Node 24, NestJS 12, TypeScript (ESM) |
| Reads | MongoDB `rankwarden`, as the read-only `rankwarden_backend` user |
| Writes | Redis (cache, budgets, rate limits, OAuth state, boss icons, guild logos); Rankwarden's endpoints (PvP characters, Mythic+ characters, account links, hidden list, Looking for group listings) |
| Upstreams | Blizzard (Profile and Game Data APIs, Battle.net login) and Raider.io, **with Soulseeker's own credentials and budget**; Twitch Helix; Blizzard's WoW forums |
| Auth | OAuth 2.0 server at `/oidc`: anonymous sessions, Battle.net login, and a confidential client for Farseer's server renderer |
| Hosting | DigitalOcean Kubernetes, namespace `soulseeker`, 2–6 replicas behind the Gateway API, public at `api.rankwarden.gg` |

## Documentation

| Document | For |
| --- | --- |
| [Soulseeker Handbook](https://claude.ai/artifact/NinpdHpweHpZmjF6N5kmxv) (online) | Everyone. Every endpoint with its parameters and response, the architecture, configuration and deployment. |
| Swagger UI at `/docs` | Trying the API from a browser, outside production (see below) |
| [SKILLS.md](SKILLS.md) | Agents and maintainers: every decision, trap and test recipe in detail |
| [deploy/README.md](deploy/README.md) | Deploying to a cluster |

## Getting started

You need Node 24, Docker, and a GitHub token with `read:packages` in `~/.npmrc` for the
private `@denipetrov/*` packages. MongoDB is Rankwarden's: start Rankwarden's own
compose file first, or use the standalone MongoDB below.

```bash
cp .env.example .env            # fill in BLIZZARD_* and RAIDER_IO_API_KEY (Soulseeker's own, never Rankwarden's)
npm run keys:generate >> .env   # optional locally: a lasting OAuth signing key, so tokens survive restarts
npm install
npm run db:up                   # Redis (add MongoDB with: npm run db:up:standalone)
npm run start:dev               # http://localhost:3001
```

Check it is up, get a token, and call the API:

```bash
curl localhost:3001/health/ready

curl -X POST localhost:3001/oidc/token -H 'Origin: http://localhost:5173' \
  -d grant_type=urn:soulseeker:grant-type:anonymous -d client_id=soulseeker-web
# → { "access_token": "eyJ…", "refresh_token": "…", "expires_in": 600, … }

curl -H "Authorization: Bearer <access_token>" \
  "localhost:3001/pvp/leaderboard?region=eu&seasonId=42&bracket=3v3"
```

The token request must carry an `Origin` from `CORS_ORIGINS`, or it is refused with
403 "origin not allowed". The one exception is Farseer's server renderer, which
authenticates with its client secret instead:

```bash
curl -X POST localhost:3001/oidc/token -u "$RENDERER_CLIENT_ID:$RENDERER_CLIENT_SECRET" \
  -d grant_type=client_credentials -d scope=api:read
```

### In Docker

```bash
npm run docker:build            # image soulseeker:local; finds the npm token and any extra CA itself
npm run docker:up               # Redis + the app on :3001; MongoDB and Rankwarden from the host
npm run docker:logs
npm run docker:down
```

If an antivirus or proxy re-signs HTTPS on your machine (Avast does), set
`DOCKER_EXTRA_CA` in `.env` to its root certificate, or the container cannot reach
Blizzard and Raider.io.

### Swagger UI

Outside production, **http://localhost:3001/docs** documents every route.

1. Open `POST /oidc/token`, press **Try it out**, then **Execute**. The defaults are the
   anonymous grant.
2. Copy `access_token` from the response.
3. Press **Authorize** and paste the token. Every other route can now be tried. A token
   lasts 10 minutes; repeat step 1 for a new one.

## How a request is handled

1. The front end gets a token pair from `POST /oidc/token` with the anonymous grant. The
   request must come from an allowed `Origin`, is limited per IP, and can require a
   Cloudflare Turnstile token.
2. Every API call carries `Authorization: Bearer <access token>`, an ES256 JWT that is
   checked locally. It lives 10 minutes and is renewed with the refresh token, which
   rotates on every use and works once: a second use (another tab refreshing at the same
   moment) gets `invalid_grant`, and that tab should take the tokens the first one stored.
3. Each call is rate-limited per session and per IP, in Redis, so every replica shares the
   count.
4. Query parameters are validated. A bad one answers 400 and lists every problem.
5. Data comes from MongoDB, then the Redis cache, then Blizzard or Raider.io. Every
   upstream request is charged to Soulseeker's budget first. When the budget is spent, a
   cached copy is served (`"stale": true`), or the answer is 503 with `Retry-After`.
6. Fresh character data goes to Rankwarden (`POST /characters/sync`,
   `POST /mplus/characters/sync`); a Battle.net login's character list goes to
   `POST /accounts/characters`.

## Endpoints

All need a token except health, `/oidc`, the Battle.net login redirects
(`/auth/bnet/*`) and the guild logo images (`/guild-logos/*`). The two `/admin/*` routes
take `X-Admin-Key` instead of a token. Full parameters and responses are in the
[handbook](https://claude.ai/artifact/NinpdHpweHpZmjF6N5kmxv).

**Platform**

| Route | Purpose |
| --- | --- |
| `POST /oidc/token` | Anonymous grant, `authorization_code` (Battle.net login, PKCE) and `refresh_token` grant (Origin-checked; the anonymous grant rate-limited). With `RENDERER_CLIENT_ID` set, also `client_credentials` for Farseer's server renderer: HTTP Basic, no Origin, `api:read` only |
| `GET /oidc/auth` | Starts a Battle.net login: through `/auth/bnet/login/:uid` to Battle.net and back by `/auth/bnet/callback` |
| `GET /oidc/.well-known/openid-configuration`, `/oidc/jwks` | Discovery and public keys |
| `POST /oidc/token/revocation` | Revoke a refresh token (logout) |
| `GET /session` | Who the token says the caller is; the BattleTag for a Battle.net login |
| `GET /me/characters` | The logged-in user's WoW characters in us, eu, kr and tw (scope `account`; 403 for anonymous tokens), each with its guild (name and realm slug, for guild listings) and its current PvP and Mythic+ standing from Rankwarden, or `accessible: false` when Rankwarden has neither. Also links them to the account in Rankwarden |
| `GET /health`, `GET /health/ready` | Liveness; readiness (503 if MongoDB or Redis is down) |
| `GET /search/suggestions?type=pvp&q=biba` | Name suggestions while typing: PvP characters, or Mythic+ characters and guilds (with their `id`) |

**PvP**

| Route | Purpose |
| --- | --- |
| `GET /pvp/seasons` | Every PvP season, newest first: per region its dates, live/final flags, ladder families (`brackets`) and 3v3 and RBG title cutoffs |
| `GET /pvp/season-rewards?season=42&includeSeasons=true` | One season's titles and mounts by achievement, Vicious mounts, and Gladiator and Elite sets, arsenals and tabards (default: the newest); `includeSeasons=true` adds every season, for a picker |
| `GET /pvp/leaderboard?region=eu&seasonId=42&bracket=3v3&page=1` | A ladder page, live or archived; optional `class`/`spec`, or `role`/`subRole`. `locale` names the PvP talents, each with its `iconUrl` |
| `GET /pvp/cutoffs?region=eu&bracket=shuffle` | Title cutoffs and how many of each spec reach them, optionally for one `role`/`subRole`; with `class`+`spec`, the characters |
| `GET /pvp/tier-list?region=eu&bracket=shuffle` | Every spec scored 0–100 and ranked S to D; tanks × 0.5 in arena (kept in D unless an outlier), tanks × 1.3 and healers × 1.1 in RBG and Blitz |
| `GET /pvp/hero-talents?region=world&bracket=3v3&top=50` | Hero talent trees of each spec's top players |
| `GET /pvp/spec-representation?region=eu&bracket=3v3&rating=2100&date=latest` | Spec shares at a rating on one day; `returnAvailableDates=true` for the calendar (the last 30 days with data) |
| `GET /pvp/spec-representation/history?region=eu&bracket=shuffle&rating=2100` | The last 31 days of spec shares |
| `GET /pvp/character?region=us&realmSlug=tichondrius&characterName=Petkick` | One character from Blizzard; syncs ratings to Rankwarden. `hasPvEData` (on a current Mythic+ board), `accountId` and, when linked, `alts` (every PvP character of the account, each with its full standing on every ladder) |
| `POST /pvp/favorites` `{ characters: [{ region, realmSlug, characterName }] }` | Up to 50 favorite characters, from Rankwarden: profile and every rated ladder this season; `notFound` for the rest |

Every PvP board also takes `region=world`: all regions together.

**Role filters.** `/pvp/leaderboard`, `/pvp/cutoffs` and `/pve/mplus-leaderboard` take
`role` (`tank`, `healer`, `dps`) and `subRole` (`melee`, `ranged`, damage dealers only).
They work with or without `class`, never with `spec`. Classes, specs and roles come from
Blizzard, read daily into Redis (`SpecsJob`), so a new class or spec needs no deploy;
melee and ranged come from `@denipetrov/spirit-link` (`SPECIALIZATIONS`, 0.6.0), which
Blizzard does not say.
Example: `/pvp/leaderboard?region=us&seasonId=42&bracket=shuffle&subRole=melee`.

**Ids.** Wherever an answer names a class, spec, race or hero talent tree, it also carries
Blizzard's id (`classId`, `specId`, `raceId`, `heroTalentId`), the same on PvP and PvE.
Races Blizzard adds are read by the same daily job.

**PvE**

| Route | Purpose |
| --- | --- |
| `GET /pve/character?region=us&realmSlug=illidan&characterName=Bondd` | One character from Raider.io (whole page, or `raidProgression` / `mplusSeasonScore`); syncs runs. `hasPvPData` (on a current PvP ladder); the whole page has `accountId` and, when linked, `alts` (every Mythic+ character of the account, with score and best runs) |
| `GET /pve/guild?region=eu&realmSlug=tarren-mill&guildName=Echo` | One guild widget: summary (with `guildId` and `guild.logo`), `showFullRoster`, a raid, or one boss kill |
| `POST /pve/favorites` `{ characters: [...], guilds: [1047044] }` | Up to 50 favorite characters (as on PvP) and 50 guilds (by id), from Rankwarden: each character's current Mythic+ standing, each guild's standing on the current raid's boards |
| `GET /pve/raids` | Every catalogued raid, each boss with its `iconUrl`; the raid in progress marked `current`, re-releases with their `originalSlug` |
| `GET /pve/raid?raidSlug=current&region=world&difficulty=mythic` | One raid's top 100 guilds; without `difficulty`, the hardest with guilds |
| `GET /pve/bosses?region=world&raidSlug=current&top=10` | The first guilds to kill each boss |
| `GET /pve/mplus-seasons` | Every Mythic+ season with dungeons, cutoffs, `hasArchivedData` and Raider.io's score colours, and every affix; `details=none` leaves out cutoffs and colours (86 KB, not 339) |
| `GET /pve/mplus-seasons/season-mn-2` | One of those seasons in full |
| `GET /pve/mplus-leaderboard?region=world&season=current&class=mage&spec=arcane` | Mythic+ characters by score, paged; optional `class`/`spec`, or `role`/`subRole` |
| `GET /pve/mplus-runs?region=world&season=current&dungeon=murder-row` | Mythic+ runs by score, paged |
| `GET /pve/mplus-run?keystoneRunId=19324786` | One run's details and roster, from Raider.io |
| `GET /pve/mplus-compositions?region=world&top=1000` | The 50 most played party compositions |
| `GET /pve/spec-representation?region=world&dungeonSlug=all&season=current` | Spec shares in a season's best runs |
| `GET /pve/tier-list?region=world` | Every Mythic+ spec scored 0–100 and ranked S to D, over characters at or above the season's Keystone Master score (`minScore`) |
| `GET /pve/mplus-cutoffs?region=world&season=current` | Percentile cutoffs, day by day (Raider.io) |
| `GET /pve/season-rewards?season=season-mn-2&includeSeasons=true&raid=current&includeRaids=true` | One Mythic+ season's titles and mounts, by achievement (default: the newest); `includeSeasons=true` adds every season, for a picker. `raid` (a slug or `current`) adds what a raid awards: titles and other achievement rewards, Ahead of the Curve and Cutting Edge, boss mounts; `includeRaids=true` adds every raid with rewards |

**News**

| Route | Purpose |
| --- | --- |
| `GET /news/forum-posts?page=1&pageSize=20&categoryId=171` | Blizzard's latest forum posts (Blue Tracker), previews, newest first, paged |
| `GET /news/forum-post?id=31190437` | One of those posts in full (HTML and Markdown), from the forum, cached for an hour |
| `GET /news/categories` | The forum's categories (name, slug, parent, colours), to name a post's `categoryId`, cached for a day |

**Twitch**

| Route | Purpose |
| --- | --- |
| `GET /twitch/streams?locale=de_DE&featured=login1,login2` | The 10 live World of Warcraft streams with the most viewers in the site's language, English filling the rest; live featured streamers first |

**Looking for group** (`/lfg/*`; reading takes any token, the rest a Battle.net login)

| Route | Purpose |
| --- | --- |
| `GET /lfg/listings?type=&region=&role=&class=&spec=&bracket=&dungeon=&raid=&difficulty=&page=` | Listings, newest first, paged; every filter optional |
| `GET /lfg/listings/:id` | One listing |
| `POST /lfg/listings` | Post a PvP (2v2, 3v3, rbg), Mythic+, raid or guild listing as one of the caller's characters |
| `PUT /lfg/listings/:id` | Edit the caller's listing: the whole listing as posted; type, poster, bracket, raid and guild stay |
| `DELETE /lfg/listings/:id` | Remove the caller's listing |
| `POST /lfg/listings/:id/requests`, `DELETE /lfg/listings/:id/requests/mine` | Ask to join as one of the caller's characters; withdraw or leave |
| `POST /lfg/listings/:id/requests/:requestId/approve` \| `reject` | The poster decides a request (reject also removes an approved player) |
| `GET /lfg/mine` | The caller's listings, and the listings they asked to join |
| `DELETE /admin/lfg/listings/:id` | Moderation: remove any listing (hate, violence, spam), answering what it was. Needs `X-Admin-Key: <ADMIN_API_KEY>`, not a visitor token |

**Hidden players and guilds**

| Route | Purpose |
| --- | --- |
| `POST /admin/hidden` | Hide or show a player (`kind: character`, region, realm, name) or a guild (`guildId`, or region, realm, name). Needs `X-Admin-Key: <ADMIN_API_KEY>`, not a visitor token |

The change goes to Rankwarden's `POST /hidden`, which keeps the list. Every answer leaves
hidden players and guilds out from the next request:
- they drop off leaderboards and search;
- their character and guild pages answer 404;
- they are anonymised in run and boss-kill rosters.

To get the admin key in the cluster:
`kubectl -n soulseeker get secret soulseeker-app -o jsonpath='{.data.ADMIN_API_KEY}' | base64 -d`.

**Languages**

| Route | Purpose |
| --- | --- |
| `GET /i18n/names?locale=de_DE` | Class, spec, race, hero talent, affix, dungeon, raid and boss names in one language, from Blizzard, for translating what Raider.io sends in English |
| `GET /items-and-spells?items=275302&spells=2061&locale=de_DE` | Names and icons of up to 60 items and spells by id, from Blizzard, kept for 14 days |
| `GET /classes-and-specs?locale=de_DE` | Every class (colour, icon) with its playable specs (role, sub-role, icon) and each spec's two hero talent trees: exactly what the `class` and `spec` filters accept |
| `GET /races?locale=de_DE` | Every race by Blizzard id, with faction, allied-race flag and playable classes |
| `GET /expansions?locale=de_DE` | Every expansion, newest first: `id` as `expansionId` elsewhere (11 Midnight), the journal id and the name (Blizzard's; European languages keep the English titles) |
| `GET /pvp/tiers?locale=de_DE` | The rated PvP tiers (Unranked … Elite) of each ladder family, with their rating bands |

Raider.io answers in English only. The front end translates PvE names by looking them up
by the ids and slugs every answer carries. `/pvp/character` is already translated: it takes
`locale`. Languages: `en_US`, `es_ES`, `pt_BR`, `fr_FR`, `de_DE`, `ru_RU`, `ko_KR`, `zh_CN`,
and Blizzard's others.

**For the site**

| Route | Purpose |
| --- | --- |
| `GET /site-values` | The limits and fixed lists Soulseeker validates with (Looking for group limits, representation ratings, Mythic+ archive sizes), so the front end keeps no copy |
| `GET /guild-logos/<id>.webp` | A guild's logo at 128 px, copied daily from Raider.io's CDN. Public, for `<img>`; every `logo` already points here |

## Testing

| Command | What it runs | Needs |
| --- | --- | --- |
| `npm test` | Unit tests, `src/**/*.spec.ts` | nothing |
| `npm run test:int` | Integration tests, `test/**/*.spec.ts`: the real app on real MongoDB and Redis, with fake upstreams | `npm run db:up` (and a MongoDB) |
| `npm run test:all` | Both | |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint | |
| `npm run config:check` | The configuration check, without starting the app | |

Tests use only `soulseeker_test_*` databases and `sstest_*` Redis keys, and every
upstream points at a local fake, so they never touch your data or spend real quota.

## Deployment

Soulseeker deploys to the `soulseeker` namespace of the cluster Rankwarden runs in, as
two Helm releases: `redis` and `soulseeker` (with an autoscaler, 2–6 replicas).

```bash
git tag v0.1.0 && git push --tags          # publishes the image
# then run the Deploy workflow, or by hand:
bash deploy/scripts/create-secrets.sh      # with BLIZZARD_*, RAIDER_IO_API_KEY, TWITCH_*, GHCR_* set
bash deploy/scripts/deploy.sh v0.1.0
```

Rankwarden's network policies must admit the `soulseeker` namespace. See
[deploy/README.md](deploy/README.md) for prerequisites, secrets and a local-cluster
recipe.

## Layout

```
src/
  main.ts, configure-app.ts   bootstrap; middleware order (OIDC before the body parser)
  config/                     environment schema (zod)
  common/                     logging, health, upstream budgets, validation pipe, utils
  database/                   read-only MongoDB; Rankwarden's collection and index names
  redis/                      connection, cache, refresh cooldown
  auth/                       OAuth server, access-token and rate-limit guards;
                              bnet/: Battle.net login and /me/*
  blizzard/  raiderio/        upstream clients and their response schemas
  rankwarden/                 sync client and mirrored request schemas
  characters/                 shared character pieces: read-side entities, alts, favorite keys, embellishments
  seasons/                    current seasons, raid and Mythic+ catalogue
  search/                     /search/suggestions
  guild-logos/                GuildLogosJob: small copies of the guild logos, daily; /guild-logos
  site-values/                /site-values
  pvp/                        PvP endpoints; specs.ts holds the class and spec table
  specs/                      SpecsJob: Blizzard's classes, specs, races, expansions and PvP tiers, daily; /classes-and-specs, /races, /expansions, /pvp/tiers
  pve/                        PvE endpoints; shared/ holds the season resolver and guild join
  localization/               /i18n/names: translated game names from Blizzard
  news/                       /news/*: Blue Tracker posts (forum_posts) and the forum client
  twitch/                     /twitch/streams: the live streams widget, Twitch Helix client
  hidden/                     POST /admin/hidden, and the hidden list every reader checks
  lfg/                        /lfg/*: looking for group listings in Rankwarden's lfg_listings; /admin/lfg moderation
  health/  docs/              health endpoints; Swagger
test/                         integration suite and its harness (test/support/)
deploy/                       Helm charts (soulseeker, redis), scripts
```
