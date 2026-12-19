import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { BEARER_AUTH } from '../docs/swagger.js';
import { SITE_VALUES, type SiteValues } from './site-values.js';

@ApiTags('game')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller()
export class SiteValuesController {
  /** `GET /site-values` */
  @Get('site-values')
  @ApiOperation({
    summary: 'Limits and thresholds this service applies',
    description:
      'What a group finder form may send (`lfg`), the ratings spec representation is kept at, ' +
      'and how many runs the Mythic+ archive holds per season. Changes only with a deploy.',
  })
  @ApiOkResponse({ description: 'The values.', schema: { example: SITE_VALUES } })
  values(): SiteValues {
    return SITE_VALUES;
  }
}
