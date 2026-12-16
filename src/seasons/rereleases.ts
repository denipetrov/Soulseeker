/**
 * Season re-releases of older raids: Raider.io names them and their bosses
 * after the original, behind one word ("Fated Castle Nathria", "Fated
 * Sludgefist", "Awakened Amirdrassil, the Dream's Hope"). They have no journal
 * entry or achievements of their own, so names and icons are found under the
 * original names.
 *
 * The words are read from the catalogue: a raid named "<Word> <another raid's
 * name>" makes <Word> one. Fated and Awakened, the ones so far, are always
 * known, so a re-release whose original has left the catalogue is still read.
 */

/** The re-release words seen so far, known even without their originals. */
export const SEED_RERELEASE_PREFIXES: readonly string[] = ['Fated', 'Awakened'];

/** One word, letters only: "Fated", not "Mythic: " or "The". */
const PREFIX = /^[A-Z][a-z]+$/;

/** The seed words, and every one-word prefix a raid name puts before another raid's. */
export function rereleasePrefixes(raidNames: readonly string[]): string[] {
  const prefixes = new Map(SEED_RERELEASE_PREFIXES.map((prefix) => [prefix.toLowerCase(), prefix]));

  for (const name of raidNames) {
    for (const original of raidNames) {
      if (name.length <= original.length || !name.endsWith(` ${original}`)) continue;

      const prefix = name.slice(0, name.length - original.length - 1);
      if (PREFIX.test(prefix) && prefix !== 'The') prefixes.set(prefix.toLowerCase(), prefix);
    }
  }
  return [...prefixes.values()];
}

/** "Fated Sludgefist" → "Sludgefist"; a name with none of the prefixes is returned as it is. */
export function originalNameOf(name: string, prefixes: readonly string[]): string {
  const space = name.indexOf(' ');
  if (space <= 0) return name;

  const first = name.slice(0, space).toLowerCase();
  return prefixes.some((prefix) => prefix.toLowerCase() === first)
    ? name.slice(space + 1).trimStart()
    : name;
}
