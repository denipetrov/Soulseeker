/**
 * Matching raid bosses to their "Mythic: <boss>" achievements, whose icons are
 * the bosses' icons (as Raider.io shows them). Pure: `BossIconsJob` fetches.
 *
 * A boss's achievement is found by name, then confirmed by its description,
 * which names the raid ("Defeat Il'gynoth, the Heart of Corruption, in the
 * Emerald Nightmare on Mythic difficulty."):
 *
 * - **Candidates**: achievements named `Mythic: …`, but not the `… Guild Run`
 *   copies, whose name equals the boss's, letters only, or one contains the
 *   other ("Hounds of Sargeras" in "Felhounds of Sargeras", "Sikran" in
 *   "Sikran, Captain of the Sureki"), at least three letters.
 * - **Choice**: an exact name scores 1 and a description naming the raid 2; a
 *   candidate scoring 0 (a loose name in another raid) is never taken. Highest
 *   first, then the lowest id. So a boss two raids share (Artificer Xy'mox in
 *   Castle Nathria and the Sepulcher) gets its own raid's, and a raid that
 *   bundles others (`tier-mn-1`: The Voidspire, The Dreamrift, March on
 *   Quel'Danas) still gets its exact names.
 * - **Re-releases** (Fated, Awakened) have no achievements of their own: their
 *   bosses and raid are matched under the original names.
 */

/** An achievement that could be a boss's: id, name, and the name's letters after `Mythic: `. */
export interface MythicAchievement {
  id: number;
  name: string;
  letters: string;
}

const MYTHIC = 'Mythic: ';
/** Shorter names would match by accident ("Zul" is the shortest boss). */
const MIN_LETTERS = 3;

/** Lowercase ASCII letters only, accents folded: "Il'gynoth, The Heart" → "ilgynoththeheart". */
export const lettersOf = (text: string): string =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z]/g, '');

/** "Fated Sludgefist" → "Sludgefist"; "Awakened Vault of the Incarnates" → "Vault of the Incarnates". */
export const originalName = (name: string): string => name.replace(/^(Fated|Awakened) /i, '');

/** The `Mythic: …` achievements of Blizzard's index, without the Guild Run copies. */
export function mythicAchievements(index: { id: number; name: string }[]): MythicAchievement[] {
  return index
    .filter((entry) => entry.name.startsWith(MYTHIC) && !/guild run/i.test(entry.name))
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      letters: lettersOf(entry.name.slice(MYTHIC.length)),
    }));
}

/** The achievements that could be this boss's, by name alone. */
export function candidatesFor(
  bossName: string,
  achievements: readonly MythicAchievement[],
): MythicAchievement[] {
  const name = originalName(bossName);
  const full = lettersOf(name);
  // Before any comma or leading "the": "Sikran, Captain of the Sureki" → "sikran".
  const short = lettersOf(name.split(',')[0]!.replace(/^the /i, ''));

  return achievements.filter(
    (achievement) =>
      achievement.letters === full ||
      (achievement.letters.length >= MIN_LETTERS &&
        (full.includes(achievement.letters) ||
          (short.length >= MIN_LETTERS && achievement.letters.includes(short)))),
  );
}

/**
 * Whether a candidate's description is needed to choose: unless it is the
 * only candidate and named exactly as the boss, which nothing could beat.
 */
export function needsDescriptions(bossName: string, candidates: readonly MythicAchievement[]) {
  const full = lettersOf(originalName(bossName));
  return !(candidates.length === 1 && candidates[0]!.letters === full);
}

/** The boss's achievement among its candidates, or null. */
export function chooseAchievement(
  bossName: string,
  raidName: string,
  candidates: readonly MythicAchievement[],
  descriptionOf: (id: number) => string | null | undefined,
): MythicAchievement | null {
  const full = lettersOf(originalName(bossName));
  const raid = lettersOf(originalName(raidName).replace(/^the /i, ''));

  const scored = candidates
    .map((achievement) => ({
      achievement,
      score:
        (achievement.letters === full ? 1 : 0) +
        (raid.length > 0 && lettersOf(descriptionOf(achievement.id) ?? '').includes(raid) ? 2 : 0),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.achievement.id - b.achievement.id);

  return scored[0]?.achievement ?? null;
}
