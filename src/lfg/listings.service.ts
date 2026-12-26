import { randomBytes } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AccountCharactersService } from '../auth/bnet/account-characters.service.js';
import { accountLinkIdOf } from '../auth/bnet/account-link-id.js';
import type { AccountCharacter } from '../auth/bnet/bnet-accounts.store.js';
import type { Env } from '../config/env.schema.js';
import { HiddenList } from '../hidden/hidden-list.service.js';
import { MplusSeasonsService } from '../pve/mplus-seasons/mplus-seasons.service.js';
import { CurrentSeasons } from '../seasons/current-seasons.service.js';
import { PveCatalogue } from '../seasons/pve-catalogue.service.js';
import { CharacterCards, type CardContext } from './character-cards.service.js';
import type {
  BrowseQuery,
  CreateListingBody,
  JoinRequestBody,
  OwnCharacter,
} from './dto/listing-body.dto.js';
import {
  BRACKET_CAPACITY,
  GUILD_CAPACITY,
  MAX_LISTINGS_PER_ACCOUNT,
  MAX_PENDING,
  MAX_REQUESTS_PER_ACCOUNT,
  MPLUS_CAPACITY,
} from './lfg.constants.js';
import type {
  CharacterCard,
  Difficulty,
  ListingsPage,
  ListingView,
  ModeratedListing,
  MplusDetails,
  MyListingsResponse,
  RequestView,
  StoredListing,
  StoredRequest,
} from './lfg.types.js';
import { ListingsStore, type NewListing } from './listings.store.js';
import { wantsPlayer } from './wanted.js';

const newId = () => randomBytes(9).toString('base64url');

const nameKey = (name: string) => name.normalize('NFC').toLocaleLowerCase();

/**
 * Looking-for-group listings: PvP, Mythic+ and raid groups, and guild
 * recruitment. A logged-in player posts as one of their own characters and
 * others ask to join as one of theirs; the poster approves or rejects.
 *
 * Who sees what: the poster's BattleTag is public, since it is how players
 * get in touch; an applicant's only to the poster; approved players' to the
 * poster and to one another.
 *
 * Listings live in Rankwarden's `lfg_listings` (`ListingsStore`). An account
 * is known there by its opaque `accountId` (`accountLinkIdOf`, as on the
 * account links), never by its Battle.net id, and that id never leaves these
 * answers either.
 */
@Injectable()
export class ListingsService {
  constructor(
    private readonly store: ListingsStore,
    private readonly accounts: AccountCharactersService,
    private readonly cards: CharacterCards,
    private readonly hidden: HiddenList,
    private readonly currentSeasons: CurrentSeasons,
    private readonly catalogue: PveCatalogue,
    private readonly mplusSeasons: MplusSeasonsService,
    config: ConfigService<Env, true>,
  ) {
    this.linkSecret = config.get('ACCOUNT_LINK_SECRET', { infer: true });
  }

  private readonly linkSecret: string;

  /**
   * The account as listings know it. Without `ACCOUNT_LINK_SECRET` (allowed
   * outside production only) there is none, and nothing can be posted.
   */
  private accountIdOf(battleNetId: number): string {
    if (!this.linkSecret) {
      throw new ServiceUnavailableException({
        message: 'Looking for group is not configured: ACCOUNT_LINK_SECRET is empty',
      });
    }
    return accountLinkIdOf(this.linkSecret, battleNetId);
  }

  /** The viewer as listings know it; null when anonymous (or not configured). */
  private viewerIdOf(battleNetId: number | null): string | null {
    return battleNetId === null || !this.linkSecret
      ? null
      : accountLinkIdOf(this.linkSecret, battleNetId);
  }

  async create(battleNetId: number, body: CreateListingBody): Promise<ListingView> {
    const accountId = this.accountIdOf(battleNetId);
    const { battletag, character } = await this.ownCharacter(battleNetId, body.character);

    const live = await this.store.ownedBy(accountId);
    if (live.length >= MAX_LISTINGS_PER_ACCOUNT) {
      throw new ConflictException({
        message: `At most ${MAX_LISTINGS_PER_ACCOUNT} listings at once; remove one first`,
      });
    }

    const now = new Date().toISOString();
    const base = {
      id: newId(),
      region: character.region,
      createdAt: now,
      updatedAt: now,
      language: body.language,
      faction: body.faction,
      roles: body.roles,
      specs: body.specs,
      message: body.message,
      discordUrl: body.discordUrl,
      pending: [],
      approved: [],
      rejected: [],
    };
    const owner = (card: CharacterCard) => ({ accountId, battletag, character: card });
    const lastEnd = (slots: { end: string }[]) =>
      slots.reduce((last, slot) => (slot.end > last ? slot.end : last), slots[0].end);

    let listing: NewListing;
    switch (body.type) {
      case 'pvp': {
        const { card } = await this.cards.read(character, { type: 'pvp', bracket: body.bracket });
        listing = {
          ...base,
          type: 'pvp',
          owner: owner(card),
          details: { bracket: body.bracket, minRating: body.minRating },
          slots: body.slots,
          expiresAt: lastEnd(body.slots),
          capacity: BRACKET_CAPACITY[body.bracket],
        };
        break;
      }
      case 'mplus': {
        const details = await this.mplusDetails(character.region, body);
        const { card } = await this.cards.read(character, { type: 'mplus' });
        listing = {
          ...base,
          type: 'mplus',
          owner: owner(card),
          details,
          slots: body.slots,
          expiresAt: lastEnd(body.slots),
          capacity: MPLUS_CAPACITY,
        };
        break;
      }
      case 'raid': {
        const raid = await this.catalogue.raid(body.raid);
        if (!raid) throw invalid('raid', `No raid ${body.raid}`);
        const { card } = await this.cards.read(character, { type: 'raid', raid: raid.slug });
        listing = {
          ...base,
          type: 'raid',
          owner: owner(card),
          details: {
            raid: { slug: raid.slug, name: raid.name },
            difficulty: body.difficulty as Difficulty,
            groupSize: body.groupSize,
          },
          slots: body.slots,
          expiresAt: lastEnd(body.slots),
          capacity: body.groupSize - 1,
        };
        break;
      }
      case 'guild': {
        const currentRaid = (await this.catalogue.currentRaid())?.slug ?? null;
        const { card, profile } = await this.cards.read(character, {
          type: 'guild',
          raid: currentRaid,
        });
        const guild = profile?.guild;
        if (
          !guild ||
          nameKey(guild.name) !== nameKey(body.guildName) ||
          (guild.realm?.slug ?? character.realm) !== body.guildRealmSlug
        ) {
          throw invalid(
            'guildName',
            profile
              ? `${character.name} is not in ${body.guildName} on ${body.guildRealmSlug}`
              : `Blizzard did not confirm ${character.name}'s guild; try again later`,
          );
        }
        listing = {
          ...base,
          type: 'guild',
          owner: owner(card),
          details: {
            guildName: guild.name,
            realmSlug: body.guildRealmSlug,
            days: body.days,
            hours: body.hours,
            timeZone: body.timeZone,
          },
          slots: null,
          expiresAt: body.endsAt,
          capacity: GUILD_CAPACITY,
        };
        break;
      }
    }

    return viewOf(await this.store.create(listing), accountId);
  }

  async browse(viewerId: number | null, query: BrowseQuery): Promise<ListingsPage> {
    const viewer = this.viewerIdOf(viewerId);
    const [hidden, newest] = await Promise.all([this.hidden.current(), this.store.newest(query)]);
    // Mongo has applied the other filters; role, class and spec go through the spec table.
    const matching = newest.filter(
      (listing) =>
        !hidden.isCharacterHidden(
          listing.region,
          listing.owner.character.realmSlug,
          listing.owner.character.characterName,
        ) && wantsPlayer(listing, { class: query.class, spec: query.spec, role: query.role }),
    );

    const total = matching.length;
    const start = (query.page - 1) * query.pageSize;
    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
      listings: matching
        .slice(start, start + query.pageSize)
        .map((listing) => viewOf(listing, viewer)),
    };
  }

  async listing(viewer: number | null, id: string): Promise<ListingView> {
    return viewOf(await this.find(id), this.viewerIdOf(viewer));
  }

  /**
   * The poster changes their listing. The body is a whole listing, as posted;
   * what the cards on it were read for stays: the type, the poster, the PvP
   * bracket, the raid, the guild and the Mythic+ season. Requests stay as
   * they are, whatever changed. New `slots` (or a guild's `endsAt`) move the
   * listing's end.
   */
  async edit(battleNetId: number, id: string, body: CreateListingBody): Promise<ListingView> {
    const accountId = this.accountIdOf(battleNetId);
    const before = await this.find(id);
    if (before.owner.accountId !== accountId) throw notOwner();
    const owner = before.owner.character;
    if (
      body.character.region !== owner.region ||
      body.character.realmSlug !== owner.realmSlug ||
      nameKey(body.character.characterName) !== nameKey(owner.characterName)
    ) {
      throw invalid('character', 'The poster of a listing cannot change');
    }
    if (body.type !== before.type) {
      throw invalid('type', `A ${before.type} listing cannot become ${body.type}`);
    }
    // Read before the change: it may call Raider.io's catalogue.
    const mplus =
      body.type === 'mplus' && before.type === 'mplus'
        ? await this.mplusDetailsIn(before.details.season, body)
        : null;

    const updated = await this.store.update(id, (listing) => {
      const now = new Date().toISOString();
      const common = {
        updatedAt: now,
        language: body.language,
        faction: body.faction,
        roles: body.roles,
        specs: body.specs,
        message: body.message,
        discordUrl: body.discordUrl,
      };
      const lastEnd = (slots: { end: string }[]) =>
        slots.reduce((last, slot) => (slot.end > last ? slot.end : last), slots[0].end);

      let next: StoredListing;
      if (body.type === 'pvp' && listing.type === 'pvp') {
        if (body.bracket !== listing.details.bracket) {
          throw invalid('bracket', 'The bracket cannot change: post a new listing');
        }
        next = {
          ...listing,
          ...common,
          details: { ...listing.details, minRating: body.minRating },
          slots: body.slots,
          expiresAt: lastEnd(body.slots),
        };
      } else if (body.type === 'mplus' && listing.type === 'mplus') {
        next = {
          ...listing,
          ...common,
          details: mplus!,
          slots: body.slots,
          expiresAt: lastEnd(body.slots),
        };
      } else if (body.type === 'raid' && listing.type === 'raid') {
        if (body.raid !== listing.details.raid.slug) {
          throw invalid('raid', 'The raid cannot change: post a new listing');
        }
        const capacity = body.groupSize - 1;
        if (capacity < listing.approved.length) {
          throw new ConflictException({
            message: `${listing.approved.length} players are approved: groupSize must be at least ${listing.approved.length + 1}`,
          });
        }
        next = {
          ...listing,
          ...common,
          details: {
            ...listing.details,
            difficulty: body.difficulty as Difficulty,
            groupSize: body.groupSize,
          },
          slots: body.slots,
          expiresAt: lastEnd(body.slots),
          capacity,
        };
      } else if (body.type === 'guild' && listing.type === 'guild') {
        if (
          nameKey(body.guildName) !== nameKey(listing.details.guildName) ||
          body.guildRealmSlug !== listing.details.realmSlug
        ) {
          throw invalid('guildName', 'The guild cannot change: post a new listing');
        }
        next = {
          ...listing,
          ...common,
          details: {
            ...listing.details,
            days: body.days,
            hours: body.hours,
            timeZone: body.timeZone,
          },
          expiresAt: body.endsAt,
        };
      } else {
        throw invalid('type', `A ${listing.type} listing cannot become ${body.type}`);
      }
      return { listing: next, result: null };
    });
    if (!updated) throw gone(id);

    return viewOf(updated.listing, accountId);
  }

  async remove(battleNetId: number, id: string): Promise<void> {
    const accountId = this.accountIdOf(battleNetId);
    const listing = await this.find(id);
    if (listing.owner.accountId !== accountId) throw notOwner();
    if (!(await this.store.delete(id))) throw gone(id);
  }

  /**
   * Moderation: removes any listing, whoever posted it, a hidden poster's
   * included. Answers what was removed, for the moderator's record.
   */
  async moderate(id: string): Promise<ModeratedListing> {
    const listing = await this.store.get(id);
    if (!listing || !(await this.store.delete(id))) throw gone(id);

    return {
      id: listing.id,
      type: listing.type,
      region: listing.region,
      createdAt: listing.createdAt,
      owner: { battletag: listing.owner.battletag, character: withGender(listing.owner.character) },
      message: listing.message,
      discordUrl: listing.discordUrl,
      removedAt: new Date().toISOString(),
    };
  }

  async mine(battleNetId: number): Promise<MyListingsResponse> {
    const accountId = this.accountIdOf(battleNetId);
    const [own, requested] = await Promise.all([
      this.store.ownedBy(accountId),
      this.store.requestedBy(accountId),
    ]);
    const newestFirst = (a: StoredListing, b: StoredListing) =>
      b.createdAt.localeCompare(a.createdAt);

    return {
      listings: own.sort(newestFirst).map((listing) => viewOf(listing, accountId)),
      requests: requested
        .filter((listing) => requestOf(listing, accountId))
        .sort(newestFirst)
        .map((listing) => viewOf(listing, accountId)),
    };
  }

  async requestToJoin(
    battleNetId: number,
    id: string,
    body: JoinRequestBody,
  ): Promise<ListingView> {
    const accountId = this.accountIdOf(battleNetId);
    const { battletag, character } = await this.ownCharacter(battleNetId, body.character);
    const before = await this.find(id);
    canAsk(before, accountId, character);

    // Open requests: pending or approved. A rejected one no longer counts.
    const open = (await this.store.requestedBy(accountId)).filter(
      (listing) => requestOf(listing, accountId)?.status !== 'rejected',
    );
    if (open.length >= MAX_REQUESTS_PER_ACCOUNT) {
      throw new ConflictException({
        message: `At most ${MAX_REQUESTS_PER_ACCOUNT} open requests at once; withdraw one first`,
      });
    }

    const { card } = await this.cards.read(character, await this.contextOf(before));
    const now = new Date().toISOString();
    const request: StoredRequest = {
      id: newId(),
      accountId,
      battletag,
      character: card,
      note: body.note,
      requestedAt: now,
      decidedAt: null,
    };

    const updated = await this.store.update(id, (listing) => {
      canAsk(listing, accountId, character);
      return {
        listing: { ...listing, updatedAt: now, pending: [...listing.pending, request] },
        result: null,
      };
    });
    if (!updated) throw gone(id);

    return viewOf(updated.listing, accountId);
  }

  /** Withdraws the caller's pending request, or leaves the group once approved. */
  async withdraw(battleNetId: number, id: string): Promise<void> {
    const accountId = this.accountIdOf(battleNetId);
    const updated = await this.store.update(id, (listing) => {
      const mine = (request: StoredRequest) => request.accountId === accountId;
      if (!listing.pending.some(mine) && !listing.approved.some(mine)) {
        throw new NotFoundException({ message: 'No open request of yours on this listing' });
      }
      return {
        listing: {
          ...listing,
          updatedAt: new Date().toISOString(),
          pending: listing.pending.filter((request) => !mine(request)),
          approved: listing.approved.filter((request) => !mine(request)),
        },
        result: null,
      };
    });
    if (!updated) throw gone(id);
  }

  /** The owner takes a pending request into the group; the card is read again. */
  async approve(battleNetId: number, id: string, requestId: string): Promise<ListingView> {
    const accountId = this.accountIdOf(battleNetId);
    const before = await this.find(id);
    if (before.owner.accountId !== accountId) throw notOwner();
    const asked = before.pending.find((request) => request.id === requestId);
    if (!asked) throw noRequest(requestId, 'pending');

    const fresh = await this.cards.read(cardSource(asked.character), await this.contextOf(before));
    const updated = await this.store.update(id, (listing) => {
      const request = listing.pending.find((entry) => entry.id === requestId);
      if (!request) throw noRequest(requestId, 'pending');
      if (listing.approved.length >= listing.capacity) {
        throw new ConflictException({ message: 'The listing is full' });
      }
      const now = new Date().toISOString();
      const character = fresh.card.fetchedAt ? fresh.card : request.character;
      return {
        listing: {
          ...listing,
          updatedAt: now,
          pending: listing.pending.filter((entry) => entry.id !== requestId),
          approved: [...listing.approved, { ...request, character, decidedAt: now }],
        },
        result: null,
      };
    });
    if (!updated) throw gone(id);

    return viewOf(updated.listing, accountId);
  }

  /** The owner turns down a pending request, or removes an approved player. */
  async reject(battleNetId: number, id: string, requestId: string): Promise<ListingView> {
    const accountId = this.accountIdOf(battleNetId);
    const updated = await this.store.update(id, (listing) => {
      if (listing.owner.accountId !== accountId) throw notOwner();
      const request =
        listing.pending.find((entry) => entry.id === requestId) ??
        listing.approved.find((entry) => entry.id === requestId);
      if (!request) throw noRequest(requestId, 'pending or approved');

      const now = new Date().toISOString();
      return {
        listing: {
          ...listing,
          updatedAt: now,
          pending: listing.pending.filter((entry) => entry.id !== requestId),
          approved: listing.approved.filter((entry) => entry.id !== requestId),
          rejected: [...listing.rejected, { ...request, decidedAt: now }],
        },
        result: null,
      };
    });
    if (!updated) throw gone(id);

    return viewOf(updated.listing, accountId);
  }

  /** A listing, or a 404: also for one whose poster is hidden. */
  private async find(id: string): Promise<StoredListing> {
    const listing = await this.store.get(id);
    if (!listing) throw gone(id);

    const hidden = await this.hidden.current();
    const owner = listing.owner.character;
    if (hidden.isCharacterHidden(listing.region, owner.realmSlug, owner.characterName)) {
      throw gone(id);
    }
    return listing;
  }

  /** The account's BattleTag and the named character, which must be one of its own. */
  private async ownCharacter(
    battleNetId: number,
    wanted: OwnCharacter,
  ): Promise<{ battletag: string; character: AccountCharacter }> {
    const account = await this.accounts.account(battleNetId);
    if (!account) {
      throw new ForbiddenException({ message: 'The Battle.net login has ended; log in again' });
    }

    const name = nameKey(wanted.characterName);
    const character = account.characters.find(
      (entry) =>
        entry.region === wanted.region &&
        entry.realm === wanted.realmSlug &&
        nameKey(entry.name) === name,
    );
    if (!character) {
      throw invalid(
        'character',
        `${wanted.characterName} on ${wanted.region}/${wanted.realmSlug} is not one of your characters`,
      );
    }

    const hidden = await this.hidden.current();
    if (hidden.isCharacterHidden(character.region, character.realm, character.name)) {
      throw invalid('character', `${character.name} is hidden on this site`);
    }
    return { battletag: account.battletag, character };
  }

  /** What a card on the listing shows. */
  private async contextOf(listing: StoredListing): Promise<CardContext> {
    switch (listing.type) {
      case 'pvp':
        return { type: 'pvp', bracket: listing.details.bracket };
      case 'mplus':
        return { type: 'mplus' };
      case 'raid':
        return { type: 'raid', raid: listing.details.raid.slug };
      case 'guild':
        return { type: 'guild', raid: (await this.catalogue.currentRaid())?.slug ?? null };
    }
  }

  private async mplusDetails(
    region: string,
    body: Extract<CreateListingBody, { type: 'mplus' }>,
  ): Promise<MplusDetails> {
    const season = (await this.currentSeasons.mplusSeasons()).find(
      (state) => state.region === region,
    )?.season;
    if (!season) throw invalid('dungeons', `No Mythic+ season is running in ${region}`);

    return this.mplusDetailsIn(season, body);
  }

  /** The listing's dungeons, each checked to be one of `season`'s. */
  private async mplusDetailsIn(
    season: string,
    body: Extract<CreateListingBody, { type: 'mplus' }>,
  ): Promise<MplusDetails> {
    const bySlug = new Map(body.dungeons.map((entry) => [entry.dungeon, entry.keyLevel]));
    const dungeons = await Promise.all(
      [...bySlug].map(async ([slug, keyLevel]) => {
        const dungeon = await this.mplusSeasons.dungeon(season, slug).catch(() => {
          throw invalid('dungeons', `${slug} is not a dungeon of ${season}`);
        });
        return { slug, name: dungeon.name ?? slug, keyLevel };
      }),
    );

    return { season, dungeons, minKeyLevel: body.minKeyLevel };
  }
}

function invalid(field: string, message: string) {
  return new UnprocessableEntityException({ message, field });
}

function gone(id: string) {
  return new NotFoundException({ message: `No listing ${id}` });
}

function notOwner() {
  return new ForbiddenException({ message: 'Only the poster can do this' });
}

function noRequest(id: string, state: string) {
  return new NotFoundException({ message: `No ${state} request ${id}` });
}

/** The request of an account on a listing, in any state. */
function requestOf(
  listing: StoredListing,
  accountId: string,
): { request: StoredRequest; status: 'pending' | 'approved' | 'rejected' } | null {
  for (const status of ['pending', 'approved', 'rejected'] as const) {
    const request = listing[status].find((entry) => entry.accountId === accountId);
    if (request) return { request, status };
  }
  return null;
}

/** Throws when the account cannot ask to join the listing as the character. */
function canAsk(listing: StoredListing, accountId: string, character: AccountCharacter): void {
  if (listing.owner.accountId === accountId) {
    throw invalid('character', 'You cannot ask to join your own listing');
  }
  const existing = requestOf(listing, accountId);
  if (existing) {
    throw new ConflictException({ message: `You already asked (${existing.status})` });
  }
  if (character.region !== listing.region) {
    throw invalid('character', `The listing is in ${listing.region}`);
  }
  if (listing.faction && character.faction && character.faction !== listing.faction) {
    throw invalid('character', `The listing is for ${listing.faction}`);
  }
  if (listing.approved.length >= listing.capacity) {
    throw new ConflictException({ message: 'The listing is full' });
  }
  if (listing.pending.length >= MAX_PENDING) {
    throw new ConflictException({ message: 'The listing has too many requests waiting' });
  }
}

/** A card stored before `gender` was kept has none: null, so the field is always there. */
function withGender(card: CharacterCard): CharacterCard {
  return card.gender === undefined ? { ...card, gender: null } : card;
}

/** What a stored card needs to be read again. */
function cardSource(card: CharacterCard): AccountCharacter {
  return {
    region: card.region,
    id: 0,
    realm: card.realmSlug,
    realmName: card.realmName,
    name: card.characterName,
    level: card.level,
    class: card.class,
    race: card.race,
    gender: card.gender ?? null,
    faction: card.faction,
    guild: null,
  };
}

/** A listing as `viewer` (an `accountId`, null when anonymous) may see it. */
export function viewOf(listing: StoredListing, viewer: string | null): ListingView {
  const isOwner = viewer !== null && viewer === listing.owner.accountId;
  const own = viewer === null ? null : requestOf(listing, viewer);
  const seesApprovedTags = isOwner || own?.status === 'approved';
  const requestView = (request: StoredRequest, showTag: boolean): RequestView => ({
    id: request.id,
    character: withGender(request.character),
    battletag: showTag || request.accountId === viewer ? request.battletag : null,
    note: isOwner || request.accountId === viewer ? request.note : null,
    requestedAt: request.requestedAt,
    decidedAt: request.decidedAt,
  });

  return {
    id: listing.id,
    type: listing.type,
    region: listing.region,
    createdAt: listing.createdAt,
    updatedAt: listing.updatedAt,
    expiresAt: listing.expiresAt,
    owner: { battletag: listing.owner.battletag, character: withGender(listing.owner.character) },
    language: listing.language,
    faction: listing.faction,
    roles: listing.roles,
    specs: listing.specs,
    message: listing.message,
    discordUrl: listing.discordUrl,
    details: listing.details,
    slots: listing.slots,
    capacity: listing.capacity,
    full: listing.approved.length >= listing.capacity,
    approved: listing.approved.map((request) => requestView(request, seesApprovedTags)),
    pendingCount: listing.pending.length,
    pending: isOwner ? listing.pending.map((request) => requestView(request, true)) : null,
    viewer: {
      isOwner,
      request: own
        ? { id: own.request.id, status: own.status, requestedAt: own.request.requestedAt }
        : null,
    },
  };
}
