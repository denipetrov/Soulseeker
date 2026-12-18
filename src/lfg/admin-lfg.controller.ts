import { Controller, Delete, Param, UseGuards } from '@nestjs/common';
import {
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { Public } from '../auth/public.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { ADMIN_KEY_HEADER, AdminKeyGuard } from '../hidden/admin-key.guard.js';
import { idSchema } from './dto/listing-body.dto.js';
import type { ModeratedListing } from './lfg.types.js';
import { ListingsService } from './listings.service.js';

const EXAMPLE: ModeratedListing = {
  id: 'q3Zk1fP0aB9x',
  type: 'pvp',
  region: 'eu',
  createdAt: '2026-12-17T18:00:00.000Z',
  owner: {
    battletag: 'Somename#2187',
    character: {
      region: 'eu',
      realmSlug: 'tarren-mill',
      realmName: 'Tarren Mill',
      characterName: 'Somename',
      class: 'priest',
      spec: 'discipline',
      role: 'healer',
      level: 90,
      faction: 'horde',
      race: 'Undead',
      gender: 'female',
      itemLevel: 712,
      guild: null,
      pvpRating: 2210,
      mplusScore: null,
      mplusScoreColor: null,
      raidProgress: null,
      fetchedAt: '2026-12-17T18:00:00.000Z',
    },
  },
  message: 'The removed message, as it was posted.',
  discordUrl: null,
  removedAt: '2026-12-17T19:05:00.000Z',
};

/**
 * Moderating LFG listings: removing one that breaks the rules (hate,
 * violence, harassment, spam), whoever posted it.
 *
 * Not a visitor route: no OAuth token, the admin key instead (`AdminKeyGuard`).
 */
@ApiTags('admin')
@ApiHeader({ name: ADMIN_KEY_HEADER, required: true, description: 'The admin key.' })
@ApiUnauthorizedResponse({ description: 'A missing or wrong admin key.' })
@Public()
@UseGuards(AdminKeyGuard)
@Controller('admin/lfg')
export class AdminLfgController {
  private readonly logger = new RunLogger(AdminLfgController.name);

  constructor(private readonly listings: ListingsService) {}

  /** `DELETE /admin/lfg/listings/:id` */
  @Delete('listings/:id')
  @ApiOperation({
    summary: 'Remove any LFG listing (moderation)',
    description:
      'Removes the listing at once, with its requests, whoever posted it; it is gone for ' +
      'everyone from the next request. Answers what was removed (poster, character, message), ' +
      'for the moderation record, and logs it.',
  })
  @ApiOkResponse({ description: 'Removed; what it was.', schema: { example: EXAMPLE } })
  @ApiNotFoundResponse({
    description: 'No such listing (it has ended, or was removed); or no admin key is configured.',
  })
  async remove(
    @Param('id', new ZodValidationPipe(idSchema, 'listing id')) id: string,
  ): Promise<ModeratedListing> {
    const removed = await this.listings.moderate(id);
    const owner = removed.owner.character;
    this.logger.log(
      `LFG listing ${removed.id} (${removed.type}) of ${removed.owner.battletag} ` +
        `(${owner.region}/${owner.realmSlug}/${owner.characterName}) removed by moderation`,
    );

    return removed;
  }
}
