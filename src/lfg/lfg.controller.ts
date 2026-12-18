import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import type { AuthenticatedRequest } from '../auth/access-token.guard.js';
import { ACCOUNT_SCOPE, battleNetIdOf } from '../auth/auth.constants.js';
import { RequireScopes } from '../auth/require-scopes.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { BEARER_AUTH } from '../docs/swagger.js';
import { ApiZodBody, ApiZodQuery } from '../docs/zod-openapi.js';
import {
  browseQuerySchema,
  createListingSchema,
  idSchema,
  joinRequestSchema,
  type BrowseQuery,
  type CreateListingBody,
  type JoinRequestBody,
} from './dto/listing-body.dto.js';
import {
  MAX_LISTING_DAYS,
  MAX_LISTINGS_PER_ACCOUNT,
  MAX_PENDING,
  MAX_REQUESTS_PER_ACCOUNT,
} from './lfg.constants.js';
import type { ListingsPage, ListingView, MyListingsResponse } from './lfg.types.js';
import { ListingsService } from './listings.service.js';

const CARD = {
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
  guild: { name: 'Example Guild', realmSlug: 'tarren-mill' },
  pvpRating: 2210,
  mplusScore: null,
  mplusScoreColor: null,
  raidProgress: null,
  fetchedAt: '2026-12-17T18:00:00.000Z',
} as const;

const EXAMPLE: ListingView = {
  id: 'q3Zk1fP0aB9x',
  type: 'pvp',
  region: 'eu',
  createdAt: '2026-12-17T18:00:00.000Z',
  updatedAt: '2026-12-17T18:20:00.000Z',
  expiresAt: '2026-12-18T22:00:00.000Z',
  owner: { battletag: 'Somename#2187', character: CARD },
  language: 'en',
  faction: 'horde',
  roles: ['dps'],
  specs: [{ class: 'rogue', spec: null }],
  message: 'Disc LF rogue for 3s, chill, voice preferred.',
  discordUrl: 'https://discord.gg/abc123',
  details: { bracket: '3v3', minRating: 2000 },
  slots: [{ start: '2026-12-18T18:00:00.000Z', end: '2026-12-18T22:00:00.000Z' }],
  capacity: 2,
  full: false,
  approved: [
    {
      id: 'Hc8m2Lq0sT1v',
      character: {
        ...CARD,
        characterName: 'Stabbyone',
        class: 'rogue',
        spec: 'subtlety',
        role: 'dps',
        pvpRating: 2150,
      },
      battletag: null,
      note: null,
      requestedAt: '2026-12-17T18:10:00.000Z',
      decidedAt: '2026-12-17T18:20:00.000Z',
    },
  ],
  pendingCount: 1,
  pending: null,
  viewer: { isOwner: false, request: null },
};

const VIEWING =
  'Each character comes as a short card read from Blizzard and Raider.io when it was put on ' +
  'the listing, so characters Rankwarden has never seen show too: spec and role, item level, ' +
  'guild and, by type, the rating in the bracket (PvP), the season’s Raider.io score and its ' +
  'colour (Mythic+, guild) or the raid progress (raid: that raid; guild: the current one). ' +
  'A field its source had nothing for is null. The poster’s BattleTag is public; an ' +
  'applicant’s is shown to the poster only, an approved player’s to the poster and the other ' +
  'approved players. `pending` is the poster’s only (others see `pendingCount`); `viewer` says ' +
  'whether the caller is the poster and where their own request stands. `message` and `note` ' +
  'are plain text: render them as text, never as HTML.';

/**
 * Looking for group: PvP, Mythic+ and raid groups, and guild recruitment.
 * Reading takes any token; posting and asking to join take a Battle.net
 * login (`account` scope).
 */
@ApiTags('lfg')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('lfg')
export class LfgController {
  constructor(private readonly listings: ListingsService) {}

  /** `GET /lfg/listings?type=mplus&role=healer&dungeon=murder-row&page=1` */
  @Get('listings')
  @ApiOperation({
    summary: 'Listings, newest first, a page at a time',
    description:
      'Every filter is optional. `type` keeps to one kind (`pvp`, `mplus`, `raid`, `guild`); ' +
      '`role`, `class` and `spec` keep listings that would take such a player. A listing’s ' +
      '`roles` and `specs` are separate wishes (“a healer, and a fire mage”): a player meets ' +
      'one by a class or spec it names, or by a spec whose own role it names, so a listing ' +
      'for a healer is no match for `class=deathknight`; ' +
      '`faction` keeps listings of it or of either; `bracket` (PvP), `dungeon` (Mythic+, a ' +
      'listing for any dungeon included), `raid` and `difficulty` (raid) keep to their type. ' +
      'Listings of hidden players are left out; full listings stay, with `full: true`. ' +
      VIEWING,
  })
  @ApiZodQuery(browseQuerySchema)
  @ApiOkResponse({
    description: 'A page of listings.',
    schema: {
      example: {
        page: 1,
        pageSize: 20,
        total: 1,
        totalPages: 1,
        listings: [EXAMPLE],
      } satisfies ListingsPage,
    },
  })
  @ApiBadRequestResponse({ description: 'An unknown filter value.' })
  browse(
    @Req() req: AuthenticatedRequest,
    @Query(new ZodValidationPipe(browseQuerySchema, 'listings query')) query: BrowseQuery,
  ): Promise<ListingsPage> {
    return this.listings.browse(viewerOf(req), query);
  }

  /** `GET /lfg/listings/:id` */
  @Get('listings/:id')
  @ApiOperation({ summary: 'One listing', description: VIEWING })
  @ApiOkResponse({ description: 'The listing.', schema: { example: EXAMPLE } })
  @ApiNotFoundResponse({ description: 'No such listing, or it has ended.' })
  listing(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ZodValidationPipe(idSchema, 'listing id')) id: string,
  ): Promise<ListingView> {
    return this.listings.listing(viewerOf(req), id);
  }

  /** `POST /lfg/listings` */
  @Post('listings')
  @RequireScopes(ACCOUNT_SCOPE)
  @ApiOperation({
    summary: 'Post a listing',
    description:
      'As one of the logged-in player’s own characters (`character`, from `GET /me/characters`); ' +
      'their BattleTag comes from the login. By `type`: `pvp` (`bracket` 2v2, 3v3 or rbg, ' +
      '`minRating`), `mplus` (`dungeons` of the region’s live season, each with an optional ' +
      '`keyLevel`, empty for any; `minKeyLevel`), `raid` (`raid` slug, `difficulty`, ' +
      '`groupSize` with the poster, at most 20 on mythic), each with `slots`: availability ' +
      `windows of at most 24 hours ending within ${MAX_LISTING_DAYS} days; the listing ends ` +
      'with the last. `guild` posts name the guild and realm the character is in (checked with ' +
      'Blizzard), the `days`, the `hours` (HH:MM, in the IANA `timeZone`) and `endsAt`, within ' +
      `${MAX_LISTING_DAYS} days. \`message\` is plain text (no HTML), \`discordUrl\` a Discord ` +
      `invite. At most ${MAX_LISTINGS_PER_ACCOUNT} live listings per account.`,
  })
  @ApiZodBody(createListingSchema)
  @ApiCreatedResponse({ description: 'The listing.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({ description: 'A malformed body.' })
  @ApiForbiddenResponse({ description: 'Not a Battle.net login, or it has ended.' })
  @ApiUnprocessableEntityResponse({
    description:
      'Not the caller’s character, a hidden one, an unknown raid or dungeon, or not in the guild.',
  })
  @ApiConflictResponse({ description: `${MAX_LISTINGS_PER_ACCOUNT} live listings already.` })
  create(
    @Req() req: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createListingSchema, 'listing')) body: CreateListingBody,
  ): Promise<ListingView> {
    return this.listings.create(accountOf(req), body);
  }

  /** `PUT /lfg/listings/:id` */
  @Put('listings/:id')
  @RequireScopes(ACCOUNT_SCOPE)
  @ApiOperation({
    summary: 'Edit one of the caller’s listings',
    description:
      'The whole listing, as `POST /lfg/listings` takes it, prefilled from the listing. What the ' +
      'cards on it were read for cannot change, and answers 422: `type`, `character` (the ' +
      'poster), the PvP `bracket`, the `raid`, the guild (`guildName`, `guildRealmSlug`); a ' +
      'Mythic+ listing keeps its season, so its `dungeons` must be of that season. Everything ' +
      'else can: message, Discord, language, faction, roles and specs, minimum rating or key ' +
      'level, dungeons, raid difficulty and size, guild days and hours, and the times. New ' +
      '`slots` (or a guild’s `endsAt`) move the listing’s end, within ' +
      `${MAX_LISTING_DAYS} days of now. Requests stay as they are, whatever changed: the ` +
      'poster decides on them as before.',
  })
  @ApiZodBody(createListingSchema)
  @ApiOkResponse({ description: 'The listing.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({ description: 'A malformed body.' })
  @ApiForbiddenResponse({ description: 'Not the poster, or not a Battle.net login.' })
  @ApiNotFoundResponse({ description: 'No such listing, or it has ended.' })
  @ApiUnprocessableEntityResponse({
    description:
      'A change of type, poster, bracket, raid or guild, or a dungeon not of the season.',
  })
  @ApiConflictResponse({
    description: 'A raid `groupSize` too small for the players already approved.',
  })
  edit(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ZodValidationPipe(idSchema, 'listing id')) id: string,
    @Body(new ZodValidationPipe(createListingSchema, 'listing')) body: CreateListingBody,
  ): Promise<ListingView> {
    return this.listings.edit(accountOf(req), id, body);
  }

  /** `DELETE /lfg/listings/:id` */
  @Delete('listings/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(ACCOUNT_SCOPE)
  @ApiOperation({ summary: 'Remove one of the caller’s listings' })
  @ApiNoContentResponse({ description: 'Removed.' })
  @ApiForbiddenResponse({ description: 'Not the poster.' })
  @ApiNotFoundResponse({ description: 'No such listing, or it has ended.' })
  async remove(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ZodValidationPipe(idSchema, 'listing id')) id: string,
  ): Promise<void> {
    await this.listings.remove(accountOf(req), id);
  }

  /** `POST /lfg/listings/:id/requests` */
  @Post('listings/:id/requests')
  @RequireScopes(ACCOUNT_SCOPE)
  @ApiOperation({
    summary: 'Ask to join a listing',
    description:
      'As one of the caller’s own characters, of the listing’s region (and faction, when it ' +
      'names one), with an optional plain-text `note` for the poster. One request per account ' +
      'and listing: a rejected one stays rejected. Refused when the listing is full or has ' +
      `${MAX_PENDING} requests waiting; at most ${MAX_REQUESTS_PER_ACCOUNT} open requests per account.`,
  })
  @ApiZodBody(joinRequestSchema)
  @ApiCreatedResponse({
    description: 'The listing, with the request.',
    schema: { example: EXAMPLE },
  })
  @ApiNotFoundResponse({ description: 'No such listing, or it has ended.' })
  @ApiUnprocessableEntityResponse({
    description: 'Not the caller’s character, the own listing, another region or faction.',
  })
  @ApiConflictResponse({ description: 'Already asked, the listing is full, or too many requests.' })
  requestToJoin(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ZodValidationPipe(idSchema, 'listing id')) id: string,
    @Body(new ZodValidationPipe(joinRequestSchema, 'join request')) body: JoinRequestBody,
  ): Promise<ListingView> {
    return this.listings.requestToJoin(accountOf(req), id, body);
  }

  /** `DELETE /lfg/listings/:id/requests/mine` */
  @Delete('listings/:id/requests/mine')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireScopes(ACCOUNT_SCOPE)
  @ApiOperation({ summary: 'Withdraw the caller’s request, or leave the group once approved' })
  @ApiNoContentResponse({ description: 'Withdrawn.' })
  @ApiNotFoundResponse({ description: 'No such listing, or no open request of the caller’s.' })
  async withdraw(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ZodValidationPipe(idSchema, 'listing id')) id: string,
  ): Promise<void> {
    await this.listings.withdraw(accountOf(req), id);
  }

  /** `POST /lfg/listings/:id/requests/:requestId/approve` */
  @Post('listings/:id/requests/:requestId/approve')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(ACCOUNT_SCOPE)
  @ApiOperation({
    summary: 'Approve a pending request (poster only)',
    description: 'The character’s card is read again on approval.',
  })
  @ApiOkResponse({ description: 'The listing.', schema: { example: EXAMPLE } })
  @ApiForbiddenResponse({ description: 'Not the poster.' })
  @ApiNotFoundResponse({ description: 'No such listing or pending request.' })
  @ApiConflictResponse({ description: 'The listing is full.' })
  approve(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ZodValidationPipe(idSchema, 'listing id')) id: string,
    @Param('requestId', new ZodValidationPipe(idSchema, 'request id')) requestId: string,
  ): Promise<ListingView> {
    return this.listings.approve(accountOf(req), id, requestId);
  }

  /** `POST /lfg/listings/:id/requests/:requestId/reject` */
  @Post('listings/:id/requests/:requestId/reject')
  @HttpCode(HttpStatus.OK)
  @RequireScopes(ACCOUNT_SCOPE)
  @ApiOperation({
    summary: 'Reject a pending request, or remove an approved player (poster only)',
    description: 'The player sees the outcome and cannot ask again.',
  })
  @ApiOkResponse({ description: 'The listing.', schema: { example: EXAMPLE } })
  @ApiForbiddenResponse({ description: 'Not the poster.' })
  @ApiNotFoundResponse({ description: 'No such listing or request.' })
  reject(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ZodValidationPipe(idSchema, 'listing id')) id: string,
    @Param('requestId', new ZodValidationPipe(idSchema, 'request id')) requestId: string,
  ): Promise<ListingView> {
    return this.listings.reject(accountOf(req), id, requestId);
  }

  /** `GET /lfg/mine` */
  @Get('mine')
  @RequireScopes(ACCOUNT_SCOPE)
  @ApiOperation({
    summary: 'The caller’s listings, and the listings they asked to join',
    description: 'Live listings only, newest first; `requests` with where each request stands.',
  })
  @ApiOkResponse({
    description: 'The caller’s listings and requests.',
    schema: { example: { listings: [], requests: [EXAMPLE] } satisfies MyListingsResponse },
  })
  mine(@Req() req: AuthenticatedRequest): Promise<MyListingsResponse> {
    return this.listings.mine(accountOf(req));
  }
}

/** The Battle.net id behind the token; null for an anonymous one. */
function viewerOf(req: AuthenticatedRequest): number | null {
  return battleNetIdOf(req.auth!.subject);
}

/** The Battle.net id behind an `account`-scoped token, which only a login is granted. */
function accountOf(req: AuthenticatedRequest): number {
  const battleNetId = viewerOf(req);
  if (battleNetId === null) throw new ForbiddenException({ error: 'insufficient_scope' });
  return battleNetId;
}
