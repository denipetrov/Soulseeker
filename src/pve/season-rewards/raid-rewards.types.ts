import type {
  SeasonAchievement,
  SeasonMount,
  StoredSeasonAchievement,
} from '../../seasons/season-rewards.js';

/** One raid in the raid picker. */
export interface RewardRaid {
  /** The raid's slug, as `GET /pve/raids` has it. */
  slug: string;
  /** Raider.io's name: "The Venomous Abyss", "MN Tier 1 (VS / DR / MQD)". */
  name: string;
  /** "VA"; null where Raider.io gives none. */
  shortName: string | null;
  /** The expansion, in Blizzard's numbering (11 Midnight), as `GET /pve/raids` has it. */
  expansionId: number;
  /** As `GET /pve/raids` has it: an icon name or a numeric file id; null before Battle for Azeroth. */
  icon: string | null;
}

/** Ahead of the Curve (Heroic) or Cutting Edge (Mythic): the end boss killed while the raid was current. */
export type RaidFeatKind = 'ahead-of-the-curve' | 'cutting-edge';

/** An Ahead of the Curve or Cutting Edge achievement. It awards nothing but the feat. */
export interface RaidFeat {
  achievementId: number;
  /** As Blizzard names it: "Cutting Edge: Ula'tek". */
  name: string;
  kind: RaidFeatKind;
  /** The boss it is for, as Blizzard names it. */
  encounterName: string;
}

/** A mount a boss of the raid drops. */
export interface RaidMountDrop {
  /** The boss, as `GET /pve/raids` lists the raid's encounters; null where Rankwarden matched none. */
  encounterId: number | null;
  encounterSlug: string | null;
  /** The boss as Blizzard's Adventure Guide names it. */
  encounterName: string;
  /** The item that teaches the mount: for its icon and a Wowhead link. */
  item: { id: number; name: string };
  /** The mount, with its model and render; null where Blizzard's mount index has none by that name. */
  mount: SeasonMount | null;
}

/** What one raid awards. */
export interface RaidRewards extends RewardRaid {
  /**
   * The raid's achievements that award something, as a season's: the end
   * boss's Mythic title ("Mythic: Ula'tek" → Venom's End), pets, toys and
   * other titles. By achievement id.
   */
  achievements: SeasonAchievement[];
  /** Its Ahead of the Curve and Cutting Edge, by achievement id. */
  feats: RaidFeat[];
  /** The mounts its bosses drop, in the raid's boss order. */
  mounts: RaidMountDrop[];
  /** True while the raid runs: Rankwarden reads it again each day until it ends. */
  provisional: boolean;
}

/** `raids`, the fields read here. */
export interface RaidRewardsDocument {
  slug: string;
  name: string;
  shortName?: string | null;
  expansionId: number;
  icon?: string | null;
  starts?: Record<string, Date>;
  encounters?: { id: number; slug: string; name: string }[];
  /** Rankwarden's `RaidRewards`: what Blizzard says the raid awards. */
  rewards?: {
    status?: 'ok' | 'missing';
    achievements?: StoredSeasonAchievement[];
    feats?: Partial<RaidFeat>[];
    mounts?: {
      encounterId?: number | null;
      encounterName?: string;
      item?: { id: number; name: string } | null;
      mount?: Partial<SeasonMount> | null;
    }[];
    finalised?: boolean;
  };
}
