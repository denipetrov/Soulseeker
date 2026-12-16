import { Controller, Get, Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { describeError } from '../../common/utils/errors.js';
import { BEARER_AUTH } from '../../docs/swagger.js';
import {
  currentRaidOf,
  PveCatalogue,
  type CatalogueRaid,
} from '../../seasons/pve-catalogue.service.js';
import { originalNameOf, rereleasePrefixes } from '../../seasons/rereleases.js';

export interface RaidsResponseRaid extends CatalogueRaid {
  /** The raid in progress, as every route takes it when no raid is asked: one raid at most. */
  current: boolean;
  /** A season re-release of an older raid ("Fated Castle Nathria"). */
  rerelease: boolean;
  /** The re-release's original raid (`castle-nathria`); null on others, and when it is not catalogued. */
  originalSlug: string | null;
}

export interface RaidsResponse {
  /** Newest expansion first, then the latest to open within it. */
  raids: RaidsResponseRaid[];
}

/** `raids` with which is current and which are re-releases of which. */
export function describeRaids(raids: readonly CatalogueRaid[], now: number): RaidsResponseRaid[] {
  const current = currentRaidOf(raids, now);
  const prefixes = rereleasePrefixes(raids.map((raid) => raid.name));
  const slugByName = new Map(raids.map((raid) => [raid.name.toLowerCase(), raid.slug]));

  return raids.map((raid) => {
    const original = originalNameOf(raid.name, prefixes);
    const rerelease = original !== raid.name;
    return {
      ...raid,
      current: raid.slug === current?.slug,
      rerelease,
      originalSlug: rerelease ? (slugByName.get(original.toLowerCase()) ?? null) : null,
    };
  });
}

const EXAMPLE: RaidsResponse = {
  raids: [
    {
      slug: 'the-unbinding-of-kithix',
      name: "The Unbinding of Kith'ix",
      shortName: 'UOK',
      expansionId: 11,
      icon: 'inv_1215_raid_achievement_kithix',
      current: true,
      rerelease: false,
      originalSlug: null,
      starts: {
        us: '2026-10-13T15:00:00.000Z',
        eu: '2026-10-14T04:00:00.000Z',
        tw: '2026-10-14T23:00:00.000Z',
        kr: '2026-10-14T23:00:00.000Z',
        cn: '2026-10-14T23:00:00.000Z',
      },
      ends: { us: null, eu: null, tw: null, kr: null, cn: null },
      encounters: [
        {
          id: 197189,
          slug: 'kithix',
          name: "Kith'ix",
          iconUrl: 'https://render.worldofwarcraft.com/us/icons/56/7137507.jpg',
        },
      ],
    },
    {
      slug: 'nerubar-palace',
      name: 'Nerub-ar Palace',
      shortName: 'NP',
      expansionId: 10,
      icon: 'inv_achievement_raid_nerubarpalace',
      current: false,
      rerelease: false,
      originalSlug: null,
      starts: { us: '2024-09-10T15:00:00.000Z', eu: '2024-09-11T04:00:00.000Z' },
      ends: { us: '2025-02-25T15:00:00.000Z', eu: '2025-02-26T04:00:00.000Z' },
      encounters: [
        {
          id: 2902,
          slug: 'ulgrax-the-devourer',
          name: 'Ulgrax the Devourer',
          iconUrl: 'https://render.worldofwarcraft.com/us/icons/56/5779391.jpg',
        },
        {
          id: 2922,
          slug: 'queen-ansurek',
          name: 'Queen Ansurek',
          iconUrl: 'https://render.worldofwarcraft.com/us/icons/56/5779390.jpg',
        },
      ],
    },
  ],
};

@ApiTags('pve')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('pve')
export class RaidsController {
  private readonly logger = new Logger(RaidsController.name);

  constructor(private readonly catalogue: PveCatalogue) {}

  /** `GET /pve/raids` */
  @Get('raids')
  @ApiOperation({
    summary: 'Every raid Rankwarden catalogues',
    description:
      'Each raid with its bosses in order, its icon and when it opened and closed in each ' +
      'region. Newest expansion first, then the latest to open within it. `ends` is null ' +
      'for a region where the raid is still open. `icon` is as Raider.io names it — an icon ' +
      'name or, on some raids, a numeric file id — and null before Battle for Azeroth. ' +
      '`current` marks the raid in progress, the one every route takes when none is asked ' +
      '(of the current expansion’s raids open now, the one with the most bosses). ' +
      '`rerelease` marks a season re-release (Fated, Awakened), `originalSlug` its ' +
      'original raid (null when that is not catalogued). ' +
      'Served from Redis, shared by every replica and read from Rankwarden when missing; ' +
      'up to a day behind it.',
  })
  @ApiOkResponse({ description: 'The raids.', schema: { example: EXAMPLE } })
  @ApiServiceUnavailableResponse({
    description: 'The raids are not in Redis and could not be read from Rankwarden.',
  })
  async raids(): Promise<RaidsResponse> {
    try {
      return { raids: describeRaids(await this.catalogue.raids(), Date.now()) };
    } catch (error) {
      // Only when the list is missing from Redis and Mongo could not be read.
      this.logger.warn(`Raids not served, none cached and none read: ${describeError(error)}`);
      throw new ServiceUnavailableException({ message: 'The raid catalogue is not available' });
    }
  }
}
