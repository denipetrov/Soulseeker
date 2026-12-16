import { SPECIALIZATIONS, SpecRole, SpecSubRole } from '@denipetrov/spirit-link/constants';
import { z } from 'zod';

import { allSpecs, isSpecOf, specOf } from './specs.js';

/** `tank`, `healer`, `dps`: spirit-link's `SpecRole`, as Raider.io and Rankwarden spell roles. */
export const ROLES = Object.values(SpecRole);
/** `melee`, `ranged`: spirit-link's `SpecSubRole`, which splits dps only. */
export const SUB_ROLES = Object.values(SpecSubRole);

export type Role = SpecRole;
export type SubRole = SpecSubRole;

export interface SpecPair {
  class: string;
  spec: string;
}

export interface SpecRoles {
  role: Role;
  /**
   * Null for tanks and healers, and for a damage spec spirit-link does not
   * list yet: Blizzard has no melee and ranged, so a new one matches `role=dps`
   * but neither sub-role until spirit-link adds it (`SpecsJob` logs it).
   */
  subRole: SubRole | null;
}

/** spirit-link's sub-role by Blizzard spec id: the only source of melee and ranged. */
const SUB_ROLES_BY_ID = new Map<number, SubRole | null>(
  SPECIALIZATIONS.map((spec) => [spec.id, spec.subRole ?? null]),
);

/** Whether spirit-link knows a spec's sub-role: false for a damage spec newer than it. */
export const hasSubRole = (specId: number): boolean => SUB_ROLES_BY_ID.has(specId);

/**
 * A spec's role, from the spec table (Blizzard's, `SpecsJob`), and its
 * sub-role, from spirit-link by Blizzard's spec id; null for an unknown pair.
 */
export function rolesOf(cls: string, spec: string): SpecRoles | null {
  const entry = specOf(cls, spec);
  if (!entry) return null;

  const subRole = entry.role === SpecRole.Dps ? (SUB_ROLES_BY_ID.get(entry.id) ?? null) : null;

  return { role: entry.role, subRole };
}

/**
 * The class and spec pairs a filter names: every spec of `class` (or of every
 * class) that plays `role`, and `subRole` when given. A sub-role implies dps.
 */
export function specsMatching(filter: {
  class?: string | null;
  role?: Role | null;
  subRole?: SubRole | null;
}): SpecPair[] {
  return allSpecs().filter((pair) => {
    if (filter.class && pair.class !== filter.class) return false;
    const roles = rolesOf(pair.class, pair.spec);
    if (!roles) return false;
    if (filter.role && roles.role !== filter.role) return false;
    if (filter.subRole && roles.subRole !== filter.subRole) return false;
    return true;
  });
}

export const roleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum(ROLES))
  .optional()
  .meta({
    description: 'Only specs of this group role. With or without class; not with spec.',
    enum: [...ROLES],
  });

export const subRoleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum(SUB_ROLES))
  .optional()
  .meta({
    description:
      'Only damage dealers fighting in melee or from range. Implies role `dps`; with or ' +
      'without class; not with spec.',
    enum: [...SUB_ROLES],
  });

/**
 * The rules every class, spec and role filter shares, as validation issues: a
 * spec must be one of its class's (no Discipline Death Knight), a sub-role is a
 * kind of dps, a spec already has a role, and a class must have a spec that
 * fits (a priest has no tank spec). False when it added an issue.
 */
export function checkRoleFilters(
  query: {
    class?: string | null;
    spec?: string | null;
    role?: Role | null;
    subRole?: SubRole | null;
  },
  ctx: z.RefinementCtx,
): boolean {
  const { role, subRole } = query;

  if (query.class && query.spec && !isSpecOf(query.class, query.spec)) {
    ctx.addIssue({ code: 'custom', path: ['spec'], message: `is not a ${query.class} spec` });
    return false;
  }
  if (subRole && role && role !== SpecRole.Dps) {
    ctx.addIssue({ code: 'custom', path: ['subRole'], message: 'is only for role dps' });
    return false;
  }
  if (query.spec && (role || subRole)) {
    ctx.addIssue({
      code: 'custom',
      path: [role ? 'role' : 'subRole'],
      message: 'cannot be combined with spec',
    });
    return false;
  }
  if (query.class && (role || subRole) && specsMatching(query).length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['class'],
      message: `has no ${subRole ?? role} spec`,
    });
    return false;
  }

  return true;
}
