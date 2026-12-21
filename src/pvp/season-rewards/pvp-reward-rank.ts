export type PvpRewardRankKey =
  | 'rank-one-shuffle'
  | 'rank-one-arena'
  | 'rank-one-blitz'
  | 'rank-one-rbg'
  | 'gladiator'
  | 'legend'
  | 'strategist'
  | 'battle-mender'
  | 'elite'
  | 'duelist'
  | 'rival'
  | 'challenger'
  | 'combatant';

/** The rank a PvP season's achievement stands for. */
export interface PvpRewardRank {
  key: PvpRewardRankKey;
  /** 1 or 2 for "Rival I" and "Rival II", 2 the higher; null where a rank has none. */
  division: 1 | 2 | null;
}

/** "Rival II: …", "Battle Mender: …", "Gladiator: …", and season 1's plain "Gladiator". */
const TIER =
  /^(Gladiator|Legend|Strategist|Battle Mender|Elite|Duelist|Rival|Challenger|Combatant)(?: (I{1,2}))?(?:: |$)/;
/** The season's own title, "Venomous Gladiator: …", by the ladder it is for. */
const TITLED = /^\S+ (Gladiator|Legend|Strategist): /;
const RANK_ONE = {
  Gladiator: 'rank-one-arena',
  Legend: 'rank-one-shuffle',
  Strategist: 'rank-one-blitz',
} as const;
const RATED_BATTLEGROUNDS = /^(?:Hero of the (?:Alliance|Horde)|\S+ (?:Marshal|Warlord))(?:: |$)/;
/** Before Warlords a title names no season: "Deadly Gladiator" is that season's Gladiator. */
const LEGACY_GLADIATOR = /^\S+ Gladiator$/;

/**
 * An achievement's rank by its English name; null for one that is no rank (a
 * legacy mount's, Warlords' battleground titles).
 */
export function pvpRewardRankOf(name: string): PvpRewardRank | null {
  const tier = TIER.exec(name);
  if (tier) {
    return {
      key: tier[1]!.toLowerCase().replace(' ', '-') as PvpRewardRankKey,
      division: tier[2] ? (tier[2].length as 1 | 2) : null,
    };
  }
  if (RATED_BATTLEGROUNDS.test(name)) return { key: 'rank-one-rbg', division: null };

  const titled = TITLED.exec(name)?.[1] as keyof typeof RANK_ONE | undefined;
  if (titled) return { key: RANK_ONE[titled], division: null };

  return LEGACY_GLADIATOR.test(name) ? { key: 'gladiator', division: null } : null;
}
