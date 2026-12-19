import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { Public } from '../auth/public.decorator.js';
import { GUILD_LOGOS_PATH, GuildLogos } from './guild-logos.store.js';

/**
 * The small guild logos. Public: an `<img>` sends no token, and one raid page
 * shows a hundred, which the API's rate limit would count. Each request is one
 * Redis read; browsers and any CDN keep the answer for good.
 */
@Public()
@ApiTags('pve')
@Controller(GUILD_LOGOS_PATH)
export class GuildLogosController {
  constructor(private readonly logos: GuildLogos) {}

  /** `GET /guild-logos/<32 hex>.webp`, as the `logo` of a guild names it. */
  @Get(':file')
  @ApiOperation({
    summary: 'A guild’s logo, small',
    description:
      'The address a guild’s `logo` gives in other answers: a WebP of at most 128×128. No ' +
      'token needed. Its name is its content’s hash, so it can be cached for good.',
  })
  @ApiOkResponse({ description: 'The image.', content: { 'image/webp': {} } })
  @ApiNotFoundResponse({ description: 'No such logo.' })
  async logo(@Param('file') file: string, @Res() res: Response): Promise<void> {
    const id = /^([0-9a-f]{32})\.webp$/.exec(file)?.[1];
    const image = id ? await this.logos.image(id) : null;
    if (!image) throw new NotFoundException('No such logo');

    res.set({
      'Content-Type': 'image/webp',
      'Cache-Control': 'public, max-age=31536000, immutable',
      // Helmet's `same-origin` would keep the front end's pages from showing it.
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    res.send(image);
  }
}
