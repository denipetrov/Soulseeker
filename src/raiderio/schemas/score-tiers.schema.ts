import { z } from 'zod';

/**
 * GET /mythic-plus/score-tiers?season=
 *
 * The colours Raider.io paints scores in for one season: one entry per score
 * step, highest first (4375 `#ff8000` … 200 `#ffffff` in Midnight season 2),
 * 100 to 300 of them. A score takes the colour of the highest step at or
 * below it. Every catalogued season has them, Legion's `season-7.2.0` the
 * oldest; Raider.io answers 500 for a season it does not know.
 */
export const raiderIoScoreTiersSchema = z.array(
  z.looseObject({ score: z.number(), rgbHex: z.string() }),
);

export type RaiderIoScoreTiersPayload = z.infer<typeof raiderIoScoreTiersSchema>;
