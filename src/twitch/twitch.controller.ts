import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadGatewayResponse,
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
  twitchStreamsQuerySchema,
  type TwitchStreamsQuery,
} from './dto/twitch-streams-query.dto.js';
import { TwitchStreamsService } from './twitch-streams.service.js';
import type { TwitchStreamsResponse } from './twitch.types.js';

const EXAMPLE: TwitchStreamsResponse = {
  locale: 'de_DE',
  language: 'de',
  streams: [
    {
      rank: 1,
      source: 'language',
      userId: '30104304',
      login: 'examplestreamer',
      displayName: 'ExampleStreamer',
      title: 'Mythic+ push, 15er Schlüssel',
      viewerCount: 5342,
      startedAt: '2026-12-07T08:01:12Z',
      language: 'de',
      gameName: 'World of Warcraft',
      thumbnailUrl:
        'https://static-cdn.jtvnw.net/previews-ttv/live_user_examplestreamer-440x248.jpg',
      profileImageUrl:
        'https://static-cdn.jtvnw.net/jtv_user_pictures/examplestreamer-profile_image-300x300.png',
      url: 'https://www.twitch.tv/examplestreamer',
      tags: ['Deutsch', 'MythicPlus'],
      isMature: false,
    },
  ],
};

@ApiTags('twitch')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('twitch')
export class TwitchController {
  constructor(private readonly streamsService: TwitchStreamsService) {}

  /** `GET /twitch/streams?locale=de_DE&featured=login1,login2` */
  @Get('streams')
  @ApiOperation({
    summary: 'The ten live World of Warcraft streams with the most viewers, in a language',
    description:
      'From Twitch. In order: the `featured` streamers who are live (any language or game); ' +
      'then World of Warcraft streams in the language of `locale`, most viewers right now ' +
      'first; then English ones when the language has too few. `source` on each says which. ' +
      'Twitch has one World of Warcraft category for retail, Classic and Forever. Cached for ' +
      'two minutes.',
  })
  @ApiZodQuery(twitchStreamsQuerySchema)
  @ApiOkResponse({ description: 'Up to ten streams.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({ description: 'An unknown locale, or a malformed `featured` list.' })
  @ApiBadGatewayResponse({ description: 'Twitch could not be reached.' })
  streams(
    @Query(new ZodValidationPipe(twitchStreamsQuerySchema, 'Twitch streams query'))
    query: TwitchStreamsQuery,
  ): Promise<TwitchStreamsResponse> {
    return this.streamsService.streams(query);
  }
}
