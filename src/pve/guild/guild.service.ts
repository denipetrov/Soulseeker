import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';
import type { RaidDifficulty } from '@denipetrov/spirit-link/constants';

import { upstreamFailure } from '../../common/quota/budget-spent.exception.js';
import { describeError } from '../../common/utils/errors.js';
import { SingleFlight } from '../../common/utils/single-flight.js';
import { startEarly } from '../../common/utils/start-early.js';
import type { Env } from '../../config/env.schema.js';
import { RaiderIoGuildApi } from '../../raiderio/guild.api.js';
import { GuildLogos } from '../../guild-logos/guild-logos.store.js';
import { anonymizeRaiderIoRoster, isHiddenMember } from '../../hidden/anonymize.js';
import { HiddenList, type HiddenSet } from '../../hidden/hidden-list.service.js';
import { CacheService } from '../../redis/cache.service.js';
import { RefreshCooldown } from '../../redis/refresh-cooldown.service.js';
import { SharedFlight } from '../../redis/shared-flight.service.js';
import { BossIcons, bossIconKey } from '../../seasons/boss-icons.store.js';
import { PveCatalogue } from '../../seasons/pve-catalogue.service.js';
import type { GuildQuery } from './dto/guild-query.dto.js';
import { GuildBoards, type StoredGuild } from './guild-boards.service.js';
import {
  bossKillPartOf,
  guildBaseOf,
  membersOf,
  raidEncountersFields,
  raidEncountersPartOf,
  ROSTER_FIELDS,
  SUMMARY_FIELDS,
  summaryPartOf,
} from './guild.mapper.js';
import type {
  BossKillPart,
  GuildBossKillResponse,
  GuildRaidEncountersResponse,
  GuildResponse,
  GuildRosterResponse,
  GuildSummaryResponse,
  RaidEncountersPart,
  SummaryPart,
} from './guild.types.js';

/** A cached part and whether it was served past its freshness. */
interface Served<T> {
  part: T;
  stale: boolean;
}

/**
 * Guild pages, from Raider.io through Redis. One widget per call:
 *
 * - **summary** — progression, rankings, and the members of ranks 0 and 1:
 *   `guild:<region>:<realm>:<name>:summary`, fresh `GUILD_CACHE_TTL_SECONDS`;
 * - **raid encounters** — one raid's bosses killed on one difficulty:
 *   `…:raid:<raid>:<difficulty>`, same TTL; each boss with the guild's rank
 *   on its world and region boards, from Rankwarden (`GuildBoards`);
 * - **boss kill** — the guild's kill of one boss, with the full roster as
 *   Raider.io returns it (~870 KB): `…:boss:<raid>:<boss>:<difficulty>`, fresh
 *   `GUILD_BOSS_KILL_CACHE_TTL_SECONDS` since a kill does not change; with the
 *   guild's pulls from Rankwarden's raid boards and the roster's Vantus count. A boss not
 *   killed yet is kept only `GUILD_CACHE_TTL_SECONDS`: the guild may kill it;
 * - **full roster** — every member (~1,000 for a large guild), never cached.
 *
 * Cached parts are kept `GUILD_STALE_SECONDS` past their freshness, to be served
 * stale when the budget is spent.
 */
@Injectable()
export class GuildService {
  private readonly logger = new RunLogger(GuildService.name);
  private readonly ttlMs: number;
  private readonly bossKillTtlMs: number;
  private readonly staleSeconds: number;
  private readonly cooldownSeconds: number;
  /** The roster, never cached: one Raider.io request per guild at a time on this replica. */
  private readonly flights = new SingleFlight();

  constructor(
    private readonly raiderIo: RaiderIoGuildApi,
    private readonly catalogue: PveCatalogue,
    private readonly cache: CacheService,
    private readonly cooldown: RefreshCooldown,
    private readonly sharedFlights: SharedFlight,
    private readonly hidden: HiddenList,
    private readonly boards: GuildBoards,
    private readonly bossIcons: BossIcons,
    private readonly logos: GuildLogos,
    config: ConfigService<Env, true>,
  ) {
    this.ttlMs = config.get('GUILD_CACHE_TTL_SECONDS', { infer: true }) * 1000;
    this.bossKillTtlMs = config.get('GUILD_BOSS_KILL_CACHE_TTL_SECONDS', { infer: true }) * 1000;
    this.staleSeconds = config.get('GUILD_STALE_SECONDS', { infer: true });
    this.cooldownSeconds = config.get('GUILD_REFRESH_COOLDOWN_SECONDS', { infer: true });
  }

  async guild(query: GuildQuery): Promise<GuildResponse> {
    const hiddenRead = startEarly(this.hidden.current());
    await this.assertKnownSlugs(query);
    const hidden = await hiddenRead;

    // The guild as Rankwarden stores it, read once, alongside the cache or Raider.io:
    // for the hidden-guild check, and for every widget but the full roster.
    const stored =
      hidden.guilds.size > 0 || !query.showFullRoster
        ? startEarly(this.boards.stored(query))
        : null;

    // A hidden guild is not there: the same 404, before the cache or Raider.io.
    // Guilds are hidden by Raider.io id, which a request by name only meets in
    // Rankwarden's `guilds`: one it never stored cannot be told hidden, and
    // Rankwarden only hides guilds it has stored ids for.
    if (hidden.guilds.size > 0 && (await stored!).some(({ id }) => hidden.isGuildHidden(id))) {
      throw new NotFoundException('No such guild');
    }

    return this.withoutHiddenPlayers(await this.answer(query, stored), hidden, query.region);
  }

  /**
   * Hidden players out of what is shown: off the member lists, and anonymised
   * in a boss kill's roster, where the group is shown whole. Applied as the
   * answer is served, so cached parts follow the list at once.
   */
  private withoutHiddenPlayers(
    response: GuildResponse,
    hidden: HiddenSet,
    region: string,
  ): GuildResponse {
    if (hidden.characters.size === 0) return response;
    if ('members' in response) {
      return {
        ...response,
        members: response.members.filter((member) => !isHiddenMember(member, hidden, region)),
      };
    }
    if ('roster' in response) {
      return { ...response, roster: anonymizeRaiderIoRoster(response.roster, hidden, region) };
    }

    return response;
  }

  private async answer(
    query: GuildQuery,
    early: Promise<StoredGuild[]> | null,
  ): Promise<GuildResponse> {
    const id = `${query.region}:${query.realmSlug}:${query.guildName}`;
    const label = `${query.region}/${query.realmSlug}/${query.guildName}`;

    if (query.showFullRoster) return this.roster(query, id, label);

    const stored = early ?? this.boards.stored(query);
    const forced =
      query.forceRefresh && (await this.cooldown.claim(`guild:${id}`, this.cooldownSeconds));

    if (query.raidEncounters && query.boss) {
      return this.bossKill(query, id, label, forced, query.raidEncounters, query.boss, stored);
    }
    if (query.raidEncounters) {
      return this.raidEncounters(query, id, label, forced, query.raidEncounters, stored);
    }

    return this.summary(query, id, label, forced, stored);
  }

  private async summary(
    query: GuildQuery,
    id: string,
    label: string,
    forced: boolean,
    stored: Promise<StoredGuild[]>,
  ): Promise<GuildSummaryResponse> {
    const { part, stale } = await this.served<SummaryPart>(
      `guild:${id}:summary`,
      label,
      forced,
      () => this.ttlMs,
      async () => {
        const payload = await this.raiderIo.getProfile(
          query.region,
          query.realmSlug,
          query.guildName,
          SUMMARY_FIELDS,
        );
        return payload && summaryPartOf(payload, new Date());
      },
    );
    // Neither is in Raider.io's profile. Read per answer, so cached parts need no refresh.
    const [[guild], logoUrl] = await Promise.all([stored, this.logos.urls()]);

    return {
      region: query.region,
      realmSlug: query.realmSlug,
      guildId: guild?.id ?? null,
      guild: { ...part.guild, logo: logoUrl(guild?.logo) },
      raidProgression: part.raidProgression,
      raidRankings: part.raidRankings,
      members: part.members,
      fetchedAt: part.fetchedAt,
      stale,
    };
  }

  private async raidEncounters(
    query: GuildQuery,
    id: string,
    label: string,
    forced: boolean,
    raid: string,
    stored: Promise<StoredGuild[]>,
  ): Promise<GuildRaidEncountersResponse> {
    const difficulty = query.difficulty!;
    const { part, stale } = await this.served<RaidEncountersPart>(
      `guild:${id}:raid:${raid}:${difficulty}`,
      label,
      forced,
      () => this.ttlMs,
      async () => {
        const payload = await this.raiderIo.getProfile(
          query.region,
          query.realmSlug,
          query.guildName,
          raidEncountersFields(raid, difficulty),
        );
        return payload && raidEncountersPartOf(payload, new Date());
      },
    );

    const [ranks, icons] = await Promise.all([
      stored.then((guilds) =>
        this.boards.bossRanks(raid, difficulty, query.region, guilds.map(idOf)),
      ),
      this.bossIcons.all(),
    ]);

    return {
      region: query.region,
      realmSlug: query.realmSlug,
      guild: part.guild,
      raid,
      difficulty,
      encounters: part.encounters.map((encounter) => ({
        ...encounter,
        iconUrl: icons[bossIconKey(raid, encounter.slug)] ?? null,
        worldRank: ranks.get(encounter.slug)?.worldRank ?? null,
        regionRank: ranks.get(encounter.slug)?.regionRank ?? null,
      })),
      fetchedAt: part.fetchedAt,
      stale,
    };
  }

  private async bossKill(
    query: GuildQuery,
    id: string,
    label: string,
    forced: boolean,
    raid: string,
    boss: string,
    stored: Promise<StoredGuild[]>,
  ): Promise<GuildBossKillResponse> {
    const difficulty: RaidDifficulty = query.difficulty!;
    const { part, stale } = await this.served<BossKillPart>(
      `guild:${id}:boss:${raid}:${boss}:${difficulty}`,
      label,
      forced,
      // A kill is history; a boss not killed yet may be killed any day.
      (cached) => (cached.kill ? this.bossKillTtlMs : this.ttlMs),
      async () => {
        const payload = await this.raiderIo.getBossKill(
          query.region,
          query.realmSlug,
          query.guildName,
          raid,
          boss,
          difficulty,
        );
        return payload && bossKillPartOf(payload, new Date());
      },
    );

    const pulls = part.kill
      ? await this.boards.pulls(raid, boss, difficulty, query.region, (await stored).map(idOf))
      : null;

    return {
      region: query.region,
      realmSlug: query.realmSlug,
      guildName: query.guildName,
      raid,
      boss,
      difficulty,
      kill: part.kill,
      pulls,
      vantusCount: part.kill ? vantusCountOf(part.roster) : null,
      roster: part.roster,
      fetchedAt: part.fetchedAt,
      stale,
    };
  }

  /**
   * Every member. Never cached — a large guild's roster is ~350 KB and asked
   * for rarely — so every call is one Raider.io request; concurrent calls for
   * the same guild on a replica share it.
   */
  private async roster(query: GuildQuery, id: string, label: string): Promise<GuildRosterResponse> {
    let payload;
    try {
      payload = await this.flights.run(`guild:${id}:roster`, () =>
        this.raiderIo.getProfile(query.region, query.realmSlug, query.guildName, ROSTER_FIELDS),
      );
    } catch (error) {
      throw this.unavailable(label, error);
    }

    if (!payload) throw new NotFoundException('No such guild');

    return {
      region: query.region,
      realmSlug: query.realmSlug,
      guild: guildBaseOf(payload),
      members: membersOf(payload),
      fetchedAt: new Date().toISOString(),
      stale: false,
    };
  }

  /**
   * A part from the cache while fresh, otherwise from Raider.io and cached
   * again. When Raider.io cannot be asked, the kept copy however old;
   * without one, 503 for a spent budget and 502 for anything else. A guild
   * Raider.io does not know is a 404 and nothing is cached.
   */
  private async served<T extends { fetchedAt: string }>(
    key: string,
    label: string,
    forced: boolean,
    ttlMsOf: (part: T) => number,
    load: () => Promise<T | null>,
  ): Promise<Served<T>> {
    const cached = await this.cache.get<T>(key);
    if (cached && !forced && Date.now() - Date.parse(cached.fetchedAt) < ttlMsOf(cached)) {
      return { part: cached, stale: false };
    }

    let part: T | null;
    try {
      // One Raider.io request per part across every replica. Stored before the
      // flight ends, so a replica waiting on it finds it.
      ({ value: part } = await this.sharedFlights.run<T | null>(
        key,
        async () => {
          const loaded = await load();
          if (loaded) {
            await this.cache.set(
              key,
              loaded,
              Math.ceil(ttlMsOf(loaded) / 1000) + this.staleSeconds,
            );
          }
          return loaded;
        },
        async () => {
          const stored = await this.cache.get<T>(key);
          return stored && (!cached || Date.parse(stored.fetchedAt) > Date.parse(cached.fetchedAt))
            ? stored
            : null;
        },
      ));
    } catch (error) {
      if (cached) {
        this.logger.warn(`Serving ${label} stale: ${describeError(error)}`);
        return { part: cached, stale: true };
      }
      throw this.unavailable(label, error);
    }

    if (!part) throw new NotFoundException('No such guild');

    return { part, stale: false };
  }

  private unavailable(label: string, error: unknown): Error {
    const failure = upstreamFailure('Raider.io', 'this guild', error);
    this.logger.warn(`No answer for ${label}: ${failure.reason}`);
    return failure.exception;
  }

  /** A raid or boss the catalogue does not hold is a 400, not a Raider.io request. */
  private async assertKnownSlugs(query: GuildQuery): Promise<void> {
    if (!query.raidEncounters) return;

    const raid = await this.catalogue.raid(query.raidEncounters);
    const issues: { path: string; message: string }[] = [];

    if (!raid) {
      issues.push({ path: 'raidEncounters', message: 'is not a known raid' });
    } else if (query.boss && !raid.encounters.some((encounter) => encounter.slug === query.boss)) {
      issues.push({ path: 'boss', message: `is not a boss of ${raid.slug}` });
    }

    if (issues.length > 0) {
      throw new BadRequestException({ message: 'Invalid guild query', issues });
    }
  }
}

const idOf = (guild: StoredGuild): number => guild.id;

/** Roster entries whose `vantus` is true: Raider.io marks each player who used one on the kill. */
export function vantusCountOf(roster: readonly unknown[]): number {
  return roster.filter((entry) => (entry as { vantus?: unknown } | null)?.vantus === true).length;
}
