import { Injectable } from '@nestjs/common';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import type { AccountCharacter } from '../auth/bnet/bnet-accounts.store.js';
import { ProfileApi } from '../blizzard/profile.api.js';
import type { CharacterProfilePayload } from '../blizzard/schemas/character-profile.schema.js';
import { describeError } from '../common/utils/errors.js';
import { specById } from '../pvp/specs.js';
import { RaiderIoCharacterApi } from '../raiderio/character.api.js';
import type { RaiderIoCharacterPayload } from '../raiderio/schemas/character-profile.schema.js';
import type { ListingBracket } from './lfg.constants.js';
import type { CharacterCard } from './lfg.types.js';

/** What a card is read for: which standing the listing cares about. */
export type CardContext =
  | { type: 'pvp'; bracket: ListingBracket }
  | { type: 'mplus' }
  | { type: 'raid'; raid: string }
  | { type: 'guild'; raid: string | null };

export interface ReadCard {
  card: CharacterCard;
  /** Blizzard's profile, for the guild check; null when it could not be read. */
  profile: CharacterProfilePayload | null;
}

/**
 * A character's short card for a listing, read straight from Blizzard and
 * Raider.io, so a character Rankwarden has never seen still shows. Two to
 * three upstream requests, in parallel; a source that fails leaves its
 * fields null and never fails the listing.
 */
@Injectable()
export class CharacterCards {
  private readonly logger = new RunLogger(CharacterCards.name);

  constructor(
    private readonly profiles: ProfileApi,
    private readonly raiderIo: RaiderIoCharacterApi,
  ) {}

  async read(character: AccountCharacter, context: CardContext): Promise<ReadCard> {
    const who = `${character.region}/${character.realm}/${character.name}`;
    const soft = <T>(source: string, read: () => Promise<T | null>): Promise<T | null> =>
      read().catch((error: unknown) => {
        this.logger.warn(`LFG card of ${who}: ${source} failed: ${describeError(error)}`);
        return null;
      });

    const [profile, bracket, raiderIo] = await Promise.all([
      soft('profile', () =>
        this.profiles.getProfile(character.region, character.realm, character.name),
      ),
      context.type === 'pvp'
        ? soft('pvp bracket', () =>
            this.profiles.getPvpBracket(
              character.region,
              character.realm,
              character.name,
              context.bracket,
            ),
          )
        : Promise.resolve(null),
      context.type === 'pvp'
        ? Promise.resolve(null)
        : soft('raider.io', () =>
            this.raiderIo.getProfile(
              character.region,
              character.realm,
              character.name,
              raiderIoFields(context),
            ),
          ),
    ]);

    const spec = profile?.active_spec ? specById(profile.active_spec.id) : null;
    const answered = profile !== null || bracket !== null || raiderIo !== null;
    const raid = context.type === 'raid' || context.type === 'guild' ? context.raid : null;

    return {
      profile,
      card: {
        region: character.region,
        realmSlug: character.realm,
        realmName: character.realmName,
        characterName: profile?.name ?? character.name,
        class: character.class,
        spec: spec?.slug ?? null,
        role: spec?.role ?? null,
        level: profile?.level ?? character.level,
        faction: character.faction,
        race: character.race,
        gender: genderOf(profile?.gender?.type) ?? character.gender,
        itemLevel: profile?.equipped_item_level ?? null,
        guild: profile?.guild
          ? { name: profile.guild.name, realmSlug: profile.guild.realm?.slug ?? null }
          : null,
        pvpRating: bracket?.rating ?? null,
        ...mplusScoreOf(context.type === 'mplus' || context.type === 'guild' ? raiderIo : null),
        raidProgress: raid ? raidProgressOf(raiderIo, raid) : null,
        fetchedAt: answered ? new Date().toISOString() : null,
      },
    };
  }
}

function genderOf(type: string | undefined): CharacterCard['gender'] {
  const folded = type?.toLowerCase();
  return folded === 'male' || folded === 'female' ? folded : null;
}

function raiderIoFields(context: Exclude<CardContext, { type: 'pvp' }>): string[] {
  const fields = context.type === 'raid' ? [] : ['mythic_plus_scores_by_season:current'];
  const raid = context.type === 'mplus' ? null : context.raid;
  if (raid) fields.push(`raid_progression:${raid}`);
  return fields;
}

function mplusScoreOf(
  payload: RaiderIoCharacterPayload | null,
): Pick<CharacterCard, 'mplusScore' | 'mplusScoreColor'> {
  const season = payload?.mythic_plus_scores_by_season?.[0];
  if (!season) return { mplusScore: null, mplusScoreColor: null };

  const color = season.segments?.all?.color;
  return { mplusScore: season.scores.all, mplusScoreColor: color ?? null };
}

function raidProgressOf(
  payload: RaiderIoCharacterPayload | null,
  raid: string,
): CharacterCard['raidProgress'] {
  const summary = payload?.raid_progression?.[raid]?.summary;
  return typeof summary === 'string' && summary ? { raid, summary } : null;
}
