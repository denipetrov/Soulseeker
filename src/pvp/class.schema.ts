import { z } from 'zod';

import { classSlugs, isClass } from './specs.js';

/**
 * An optional class slug, checked against the spec table when the request
 * arrives, so a class Blizzard adds is accepted without a deploy (`SpecsJob`).
 * Documented with the classes known at start.
 */
export const classSchema = (description: string) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .refine(isClass, { message: 'is not a known class' })
    .optional()
    .meta({ description, enum: [...classSlugs()] });
