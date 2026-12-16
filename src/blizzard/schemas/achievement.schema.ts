import { z } from 'zod';

/** `data/wow/achievement/index`, asked in English: every achievement's id and name (~9,200). */
export const achievementIndexSchema = z.looseObject({
  achievements: z.array(z.looseObject({ id: z.number().int(), name: z.string() })),
});

/** `data/wow/achievement/{id}`: only the description is read ("Defeat X in <raid> on Mythic…"). */
export const achievementSchema = z.looseObject({
  id: z.number().int(),
  description: z.string().nullish(),
});

/**
 * `data/wow/media/achievement/{id}`: the icon is the asset keyed `icon`, a URL
 * on Blizzard's render server by file id
 * (`https://render.worldofwarcraft.com/us/icons/56/1711328.jpg`).
 */
export const achievementMediaSchema = z.looseObject({
  assets: z
    .array(z.looseObject({ key: z.string(), value: z.string() }))
    .nullish()
    .transform((assets) => assets ?? []),
});

export type AchievementIndexEntry = z.infer<typeof achievementIndexSchema>['achievements'][number];
