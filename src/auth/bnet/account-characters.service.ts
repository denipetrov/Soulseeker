import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { REGIONS, type Region } from '../../blizzard/blizzard.constants.js';
import { BlizzardApiError } from '../../blizzard/http/blizzard-api.error.js';
import { ProfileApi } from '../../blizzard/profile.api.js';
import { accountCharacterSchema } from '../../blizzard/schemas/account-profile.schema.js';
import { afterResponse } from '../../common/logging/after-response.js';
import { RunKind } from '../../common/logging/run-kind.js';
import { describeError } from '../../common/utils/errors.js';
import { SingleFlight } from '../../common/utils/single-flight.js';
import type { Env } from '../../config/env.schema.js';
import { classSlugOf } from '../../pvp/specs.js';
import { RankwardenSyncClient } from '../../rankwarden/rankwarden-sync.client.js';
import {
  BattleNetAccounts,
  type AccountCharacter,
  type AccountGuild,
  type BattleNetAccount,
  type StoredCharacters,
} from './bnet-accounts.store.js';
import { accountLinkIdOf } from './account-link-id.js';
import {
  AccountStandings,
  type AccountCharacterWithStandings,
} from './account-standings.service.js';

export interface MyCharactersResponse {
  /** Each with its current PvP and Mythic+ standing in Rankwarden, read on every request. */
  characters: AccountCharacterWithStandings[];
  /** When Blizzard was last read; null when it never has been for this account. */
  fetchedAt: string | null;
  /**
   * True when the list could not be read fresh: the Blizzard token has expired
   * (24 h after the login) or Blizzard failed. The front end offers to log in
   * again.
   */
  stale: boolean;
}

/** A token this close to expiry is treated as expired: it may lapse mid-read. */
const TOKEN_EXPIRY_MARGIN_MS = 30_000;

/** Character profiles read at once for the guilds: an account can have dozens of characters. */
const GUILD_READS_AT_ONCE = 6;

const lower = <T extends string>(value: string | null | undefined, allowed: readonly T[]) => {
  const folded = value?.toLowerCase();
  return (allowed as readonly string[]).includes(folded ?? '') ? (folded as T) : null;
};

/** One region's characters, the answer's fields only; an entry that does not parse is skipped. */
export function accountCharactersOf(
  region: Region,
  accounts: readonly { characters: readonly unknown[] }[],
): AccountCharacter[] {
  return accounts.flatMap((account) =>
    account.characters.flatMap((raw) => {
      const parsed = accountCharacterSchema.safeParse(raw);
      if (!parsed.success) return [];
      const character = parsed.data;

      return [
        {
          region,
          id: character.id,
          realm: character.realm.slug,
          realmName: character.realm.name ?? character.realm.slug,
          name: character.name,
          level: character.level ?? 0,
          class: character.playable_class ? classSlugOf(character.playable_class.id) : null,
          race: character.playable_race?.name ?? null,
          gender: lower(character.gender?.type, ['male', 'female'] as const),
          faction: lower(character.faction?.type, ['alliance', 'horde'] as const),
          // Not in the account profile: `AccountCharactersService` reads it per character.
          guild: null,
        },
      ];
    }),
  );
}

/** Highest level first, then by name. */
export const byLevelThenName = (a: AccountCharacter, b: AccountCharacter) =>
  b.level - a.level || a.name.localeCompare(b.name) || a.region.localeCompare(b.region);

/**
 * A logged-in user's WoW characters in us, eu, kr and tw, read from
 * Blizzard's account-level Profile API with the user's own token, which only
 * a login provides (24 h, no refresh token).
 *
 * The list is kept with the account (`BattleNetAccounts`) and served for
 * `BNET_CHARACTERS_CACHE_SECONDS`; after that the next request reads Blizzard
 * again. With the token expired, the last list comes back `stale`.
 *
 * Every complete fresh list is also sent to Rankwarden
 * (`POST /accounts/characters`), which links the characters to the account's
 * opaque id (`accountLinkIdOf`), never to the Battle.net id.
 * A list missing a region Blizzard failed for is never sent: as a replacement,
 * it would unlink that region's characters.
 */
@Injectable()
export class AccountCharactersService {
  private readonly logger = new RunLogger(AccountCharactersService.name);
  private readonly flights = new SingleFlight();
  private readonly cacheMs: number;
  private readonly linkSecret: string;

  constructor(
    private readonly accounts: BattleNetAccounts,
    private readonly profile: ProfileApi,
    private readonly rankwarden: RankwardenSyncClient,
    private readonly standings: AccountStandings,
    config: ConfigService<Env, true>,
  ) {
    this.cacheMs = config.get('BNET_CHARACTERS_CACHE_SECONDS', { infer: true }) * 1000;
    this.linkSecret = config.get('ACCOUNT_LINK_SECRET', { infer: true });
  }

  async characters(battleNetId: number): Promise<MyCharactersResponse> {
    const { characters, fetchedAt, stale } = await this.list(battleNetId);

    return { characters: await this.standings.of(characters), fetchedAt, stale };
  }

  /**
   * The account's BattleTag and characters, as `characters` reads them
   * (standings aside): what routes acting as one of the characters check.
   * Null when the account is gone (logged out).
   */
  async account(
    battleNetId: number,
  ): Promise<{ battletag: string; characters: AccountCharacter[] } | null> {
    const account = await this.accounts.find(battleNetId);
    if (!account) return null;

    return { battletag: account.battletag, characters: (await this.list(battleNetId)).characters };
  }

  private async list(
    battleNetId: number,
  ): Promise<{ characters: AccountCharacter[]; fetchedAt: string | null; stale: boolean }> {
    const account = await this.accounts.find(battleNetId);
    // Logged out on another device: nothing is kept any more.
    if (!account) return { characters: [], fetchedAt: null, stale: true };

    const stored = account.characters;
    if (stored && Date.now() - Date.parse(stored.fetchedAt) < this.cacheMs) {
      return {
        characters: withGuildField(stored.characters),
        fetchedAt: stored.fetchedAt,
        stale: false,
      };
    }

    const fresh = await this.refresh(account);

    return fresh
      ? { ...fresh, stale: false }
      : {
          characters: withGuildField(stored?.characters ?? []),
          fetchedAt: stored?.fetchedAt ?? null,
          stale: true,
        };
  }

  /**
   * Reads the list from Blizzard now, stores it and sends it to Rankwarden.
   * Null when it cannot: the token has expired, or a region failed. Shared by
   * concurrent callers for one account. Never throws.
   */
  refresh(account: BattleNetAccount): Promise<StoredCharacters | null> {
    return this.flights.run(String(account.battleNetId), () => this.load(account));
  }

  private async load(account: BattleNetAccount): Promise<StoredCharacters | null> {
    if (account.token.expiresAt - TOKEN_EXPIRY_MARGIN_MS <= Date.now()) return null;

    const fetchedAt = new Date().toISOString();
    const answers = await Promise.allSettled(
      REGIONS.map((region) => this.profile.accountProfile(region, account.token.accessToken)),
    );

    const characters: AccountCharacter[] = [];
    for (const [index, answer] of answers.entries()) {
      const region = REGIONS[index];
      if (answer.status === 'rejected') {
        const error: unknown = answer.reason;
        const expired = error instanceof BlizzardApiError && error.statusCode === 401;
        this.logger.warn(
          `Characters of bnet:${account.battleNetId} in ${region} not read: ` +
            (expired ? 'the Blizzard token was refused' : describeError(error)),
        );
        return null;
      }
      characters.push(...accountCharactersOf(region, answer.value?.wow_accounts ?? []));
    }
    await this.readGuilds(characters);

    const result: StoredCharacters = { characters: characters.sort(byLevelThenName), fetchedAt };
    await this.accounts.setCharacters(account.battleNetId, result);
    afterResponse(
      RunKind.Sync,
      () => this.link(account.battleNetId, result.characters),
      (error) =>
        this.logger.warn(
          `Characters of bnet:${account.battleNetId} not linked: ${describeError(error)}`,
        ),
    );

    return result;
  }

  /**
   * Fills in each character's guild from its Blizzard profile, read with the
   * app's own token, a few at a time. A failed read leaves the guild null:
   * the list never fails for it.
   */
  private async readGuilds(characters: AccountCharacter[]): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < characters.length) {
        const character = characters[next++];
        character.guild = await this.guildOf(character);
      }
    };
    await Promise.all(Array.from({ length: GUILD_READS_AT_ONCE }, worker));
  }

  private async guildOf(character: AccountCharacter): Promise<AccountGuild | null> {
    try {
      const profile = await this.profile.getProfile(
        character.region,
        character.realm,
        character.name,
      );
      const guild = profile?.guild;
      return guild ? { name: guild.name, realmSlug: guild.realm?.slug ?? character.realm } : null;
    } catch (error) {
      this.logger.warn(
        `Guild of ${character.region}/${character.realm}/${character.name} not read: ` +
          describeError(error),
      );
      return null;
    }
  }

  /** In the background: a failed link is retried with the next fresh list. */
  private async link(battleNetId: number, characters: readonly AccountCharacter[]): Promise<void> {
    if (!this.linkSecret) {
      this.logger.warn(
        `Characters of bnet:${battleNetId} not linked: ACCOUNT_LINK_SECRET is empty`,
      );
      return;
    }

    const outcome = await this.rankwarden.linkAccountCharacters({
      accountId: accountLinkIdOf(this.linkSecret, battleNetId),
      characters: characters.map((character) => ({
        region: character.region,
        realmSlug: character.realm,
        name: character.name,
        characterId: character.id,
      })),
    });

    if (outcome.status !== 'written') {
      this.logger.warn(
        `Linking ${characters.length} characters of bnet:${battleNetId} in Rankwarden: ` +
          `${outcome.status} (${outcome.reason})`,
      );
    }
  }
}

/** A list stored before guilds were read has none: null until the next read. */
function withGuildField(characters: readonly AccountCharacter[]): AccountCharacter[] {
  return characters.map((character) => ({ ...character, guild: character.guild ?? null }));
}
