/**
 * The body of Rankwarden's `POST /accounts/characters`. Validated here before
 * it is sent, so a payload Rankwarden would refuse with a 400 is caught as the
 * bug it is on this side. Kept identical to Rankwarden's
 * `src/account-link/dto/account-characters.dto.ts`.
 */
import { z } from 'zod';

import { REGIONS } from '../../blizzard/blizzard.constants.js';

/** One character of the account: named as `POST /hidden` names a player, plus Blizzard's id. */
const accountCharacter = z.object({
  region: z.enum(REGIONS),
  realmSlug: z.string().trim().min(1),
  /** As Blizzard spells it; Rankwarden compares it lowercased, as `/hidden` does. */
  name: z.string().trim().min(1),
  /** Blizzard's character id in its region: what `characters.characterId` holds. */
  characterId: z.number().int().positive(),
});

/**
 * The whole list of a Battle.net account's WoW characters, every region.
 * Replaces what Rankwarden held for the account: a character no longer listed
 * is unlinked, one listed under another account moves to this one.
 */
export const accountCharactersSchema = z.object({
  /**
   * The account's opaque id (`accountLinkIdOf`): an HMAC of the Battle.net id,
   * never the id itself. Safe to show; it only groups characters.
   */
  accountId: z.string().regex(/^[\w-]{22}$/),
  characters: z.array(accountCharacter).max(1000),
});

export type AccountCharactersInput = z.infer<typeof accountCharactersSchema>;
