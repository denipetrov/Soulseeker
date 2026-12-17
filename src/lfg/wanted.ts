import { specOf, specsOf } from '../pvp/specs.js';
import type { Role, WantedSpec } from './lfg.types.js';

/** A class and one of its specs. */
interface Pair {
  class: string;
  spec: string;
}

/**
 * What a listing is looking for. `roles` and `specs` are separate wishes, as
 * for the two other players of a 3v3: "a healer, and a fire mage". A player
 * answers by meeting either; when neither names anything, anyone does.
 */
export interface Wanted {
  roles: readonly Role[];
  specs: readonly WantedSpec[];
}

/** What a player who could answer brings: each optional. */
export interface Player {
  class?: string;
  spec?: string;
  role?: Role;
}

const roleOf = (pair: Pair): Role | null => (specOf(pair.class, pair.spec)?.role as Role) ?? null;

/** Every spec of `cls`, or just `spec`. */
const pairsOf = (cls: string, spec?: string | null): Pair[] =>
  (spec ? [spec] : specsOf(cls)).map((each) => ({ class: cls, spec: each }));

/**
 * Whether a listing takes the spec: it names nothing, or the spec is one of
 * the classes or specs it names, or the spec's own role (from the spec table)
 * is one of the roles it names.
 */
function takes(wanted: Wanted, pair: Pair): boolean {
  if (wanted.roles.length === 0 && wanted.specs.length === 0) return true;

  const named = wanted.specs.some(
    (entry) => entry.class === pair.class && (entry.spec === null || entry.spec === pair.spec),
  );
  if (named) return true;

  const role = roleOf(pair);
  return role !== null && wanted.roles.includes(role);
}

/**
 * Whether a listing could take a player of this class, spec and role: some
 * spec of the class (or the spec) that the listing takes, in the role when
 * one is given. A healer listing takes no death knight: none of its specs
 * heals.
 */
export function wantsPlayer(wanted: Wanted, player: Player): boolean {
  if (!player.class && !player.role) return true;

  if (!player.class) {
    // A role alone: named outright, or the role of a class or spec named.
    if (wanted.roles.length === 0 && wanted.specs.length === 0) return true;
    if (wanted.roles.includes(player.role!)) return true;
    return wanted.specs.some((entry) =>
      pairsOf(entry.class, entry.spec).some((pair) => roleOf(pair) === player.role),
    );
  }

  return pairsOf(player.class, player.spec).some(
    (pair) => takes(wanted, pair) && (!player.role || roleOf(pair) === player.role),
  );
}
