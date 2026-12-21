import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { BEARER_AUTH } from '../docs/swagger.js';
import { ApiZodQuery } from '../docs/zod-openapi.js';
import {
  itemsAndSpellsQuerySchema,
  MAX_LOOKUP_IDS,
  type ItemsAndSpellsQuery,
} from './dto/items-and-spells-query.dto.js';
import { ItemsAndSpellsService, type ItemsAndSpellsResponse } from './items-and-spells.service.js';

const EXAMPLE: ItemsAndSpellsResponse = {
  locale: 'en_US',
  items: [
    {
      id: 237834,
      name: "Spellbreaker's Bracers",
      iconUrl: 'https://render.worldofwarcraft.com/us/icons/56/7195194.jpg',
    },
  ],
  spells: [
    {
      id: 288855,
      name: 'Life and Death',
      iconUrl: 'https://render.worldofwarcraft.com/us/icons/56/348565.jpg',
    },
  ],
  complete: true,
};

@ApiTags('game')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller()
export class ItemsAndSpellsController {
  constructor(private readonly records: ItemsAndSpellsService) {}

  /** `GET /items-and-spells?items=237834,251513&spells=288855&locale=de_DE` */
  @Get('items-and-spells')
  @ApiOperation({
    summary: 'Names and icons of items and spells, by id',
    description:
      `Up to ${MAX_LOOKUP_IDS} ids, items and spells together, from Blizzard, kept in Redis for ` +
      'two weeks. Each list is in the order asked. An id Blizzard has no record of (some spells, ' +
      'crafted embellishments among them) answers with `name` and `iconUrl` null. `complete` is ' +
      'false when some ids could not be read now: they are left out, ask for them again later.',
  })
  @ApiZodQuery(itemsAndSpellsQuerySchema)
  @ApiOkResponse({ description: 'The items and spells.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({ description: 'No ids, too many, or one that is not a number.' })
  lookup(
    @Query(new ZodValidationPipe(itemsAndSpellsQuerySchema, 'items and spells query'))
    query: ItemsAndSpellsQuery,
  ): Promise<ItemsAndSpellsResponse> {
    return this.records.lookup(query);
  }
}
