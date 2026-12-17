import { specOf, specsOf } from '../pvp/specs.js';
import type { Role, WantedSpec } from './lfg.types.js';

/** A class and one of its specs. */
interface Pair {
  class: string;
  spec: string;
}

/** What a listing is looking for: empty lists mean anyone. */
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
 * Whether a listing takes the spec: it is among the listing's classes or specs
 * (when it names any) and fills one of its roles (when it names any). Roles
 * are the spec's own, from the spec table: a death knight has no healer spec,
 * so a listing for a healer never takes one.
 */
function takes(wanted: Wanted, pair: Pair): boolean {
  const inSpecs =
    wanted.specs.length === 0 ||
    wanted.specs.some(
      (entry) => entry.class === pair.class && (entry.spec === null || entry.spec === pair.spec),
    );
  if (!inSpecs) return false;
  if (wanted.roles.length === 0) return true;

  const role = roleOf(pair);
  return role !== null && wanted.roles.includes(role);
}

/**
 * Whether a listing could take a player of this class, spec and role. Without
 * a class, the classes the listing names are tried, or, when it names none,
 * only the role is compared.
 */
export function wantsPlayer(wanted: Wanted, player: Player): boolean {
  if (!player.class && !player.role) return true;

  const candidates = player.class
    ? pairsOf(player.class, player.spec)
    : wanted.specs.flatMap((entry) => pairsOf(entry.class, entry.spec));

  // No class asked and none named: any class, so only the roles count.
  if (!player.class && wanted.specs.length === 0) {
    return wanted.roles.length === 0 || wanted.roles.includes(player.role!);
  }

  return candidates.some(
    (pair) => takes(wanted, pair) && (!player.role || roleOf(pair) === player.role),
  );
}

/**
 * Whether a wanted class or spec can fill any of `roles`: posting a healer
 * listing that asks for death knights is refused, as no one could answer it.
 */
export function fillsAnyRole(entry: WantedSpec, roles: readonly Role[]): boolean {
  if (roles.length === 0) return true;
  return pairsOf(entry.class, entry.spec).some((pair) => {
    const role = roleOf(pair);
    return role !== null && roles.includes(role);
  });
}
