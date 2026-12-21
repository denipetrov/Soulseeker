import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe.js';
import { BEARER_AUTH } from '../../docs/swagger.js';
import { ApiZodQuery } from '../../docs/zod-openapi.js';
import { PvpCharacterService } from './character.service.js';
import type { PvpCharacterResponse } from './character.types.js';
import { characterQuerySchema, type CharacterQuery } from './dto/character-query.dto.js';

const EXAMPLE: PvpCharacterResponse = {
  region: 'us',
  locale: 'en_US',
  seasonId: 42,
  character: {
    id: 203724421,
    name: 'Manongauz',
    realm: { id: 1286, slug: 'demon-soul', name: 'Demon Soul' },
    faction: 'alliance',
    level: 90,
    gender: { type: 'female', name: 'Female' },
    race: { id: 1, name: 'Human' },
    class: { id: 2, name: 'Paladin' },
    activeSpec: { id: 65, name: 'Holy' },
    activeTitle: {
      id: 411,
      name: 'Corrupted Gladiator',
      displayString: 'Corrupted Gladiator {name}',
    },
    guild: { id: 91360489, name: 'veow' },
    averageItemLevel: 306,
    equippedItemLevel: 291,
    lastLoginAt: '2026-10-20T18:04:42.000Z',
  },
  media: {
    avatar: 'https://render.worldofwarcraft.com/us/character/demon-soul/133/203724421-avatar.jpg',
    mainRaw:
      'https://render.worldofwarcraft.com/us/character/demon-soul/133/203724421-main-raw.png',
  },
  brackets: [
    {
      bracket: 'shuffle-paladin-holy',
      rating: 2729,
      played: 29,
      won: 28,
      lost: 1,
      specialization: { id: 65, name: 'Holy' },
      rounds: { played: 160, won: 95, lost: 65 },
      rank: 412,
      previousRating: 2704,
    },
  ],
  honor: { level: 1991, honorableKills: 10516 },
  specializations: {
    activeSpecialization: { id: 65, name: 'Holy' },
    activeHeroTalentTree: { id: 49, name: 'Lightsmith' },
    specializations: [
      {
        specialization: { id: 65, name: 'Holy' },
        pvpTalentSlots: [
          { slotNumber: 2, selected: { talent: { id: 640, name: 'Divine Vision' } } },
        ],
        loadout: {
          talentLoadoutCode: 'CEEAzbn3egSOtoSwvPw1U1vTLAAAALAwMAADWGmZMzyMjlZMDsxyMziZaiZZ',
          heroTalentTree: { id: 49, name: 'Lightsmith' },
          classTalents: [{ id: 99839, rank: 1 }],
          specTalents: [],
          heroTalents: [],
        },
      },
    ],
  },
  statistics: {
    avoidance: { value: 0, rating: 0 },
    lifesteal: { value: 0, rating: 0 },
    speed: { value: 8.52, rating: 98 },
    mastery: { value: 64.89, rating: 1208 },
    meleeCrit: { value: 11.63, rating: 121 },
    meleeHaste: { value: 0, rating: 0 },
    versatility: 1281,
    versatilityDamageDoneBonus: 23.72,
  },
  highestRatings: { '2v2': 2923, '3v3': 3486, '5v5': null },
  equipment: {
    items: [
      {
        item: { id: 271465 },
        slot: { type: 'HEAD', name: 'Head' },
        level: { value: 308, display_string: 'Item Level 308' },
        quality: { type: 'EPIC', name: 'Epic' },
      },
    ],
    sets: [{ item_set: { id: 1458, name: "Gladiator's Distinction" } }],
  },
  pvpHistory: [
    {
      achievementId: 40393,
      name: 'Gladiator: The War Within Season 1',
      tier: 'gladiator',
      division: null,
      expansion: 'The War Within',
      seasonNumber: 1,
      seasonId: 39,
      bracket: null,
      completedAt: '2025-01-25T00:00:00.000Z',
      earnedByThisCharacter: true,
    },
  ],
  accountId: 'q7Xk2mP9vR4sT1wY8zB3cD',
  hasPvEData: true,
  alts: [
    {
      region: 'us',
      characterId: 203724421,
      characterName: 'Petkick',
      realmSlug: 'tichondrius',
      realmName: 'Tichondrius',
      current: true,
      faction: 'horde',
      level: 90,
      gender: 'male',
      class: 'priest',
      classId: 5,
      spec: 'discipline',
      specId: 256,
      heroTalents: 'Oracle',
      heroTalentId: 18,
      race: 'Troll',
      raceId: 8,
      lastLoginAt: '2026-10-20T22:14:00.000Z',
      profileStatus: 'ok',
      brackets: [
        {
          bracket: '2v2',
          family: '2v2',
          class: null,
          spec: null,
          specId: null,
          rating: 2200,
          previousRating: 2180,
          rank: 610,
          played: 122,
          won: 70,
          lost: 52,
          fetchedAt: '2026-10-21T08:00:00.000Z',
        },
        {
          bracket: '3v3',
          family: '3v3',
          class: null,
          spec: null,
          specId: null,
          rating: 1248,
          previousRating: null,
          rank: null,
          played: 23,
          won: 9,
          lost: 14,
          fetchedAt: '2026-10-21T08:00:00.000Z',
        },
        {
          bracket: 'shuffle-priest-discipline',
          family: 'shuffle',
          class: 'priest',
          spec: 'discipline',
          specId: 256,
          rating: 2240,
          previousRating: 2231,
          rank: 812,
          played: 90,
          won: 52,
          lost: 38,
          fetchedAt: '2026-10-21T08:00:00.000Z',
        },
      ],
    },
    {
      region: 'us',
      characterId: 211000123,
      characterName: 'Petheals',
      realmSlug: 'tichondrius',
      realmName: 'Tichondrius',
      current: false,
      faction: 'horde',
      level: 90,
      gender: 'female',
      class: 'priest',
      classId: 5,
      spec: 'holy',
      specId: 257,
      heroTalents: 'Archon',
      heroTalentId: 19,
      race: 'Troll',
      raceId: 8,
      lastLoginAt: '2026-10-18T19:02:00.000Z',
      profileStatus: 'missing',
      brackets: [
        {
          bracket: '2v2',
          family: '2v2',
          class: null,
          spec: null,
          specId: null,
          rating: 946,
          previousRating: 946,
          rank: null,
          played: 40,
          won: 18,
          lost: 22,
          fetchedAt: '2026-10-21T08:00:00.000Z',
        },
      ],
    },
  ],
  fetchedAt: '2026-10-21T09:00:00.000Z',
  stale: false,
};

@ApiTags('pvp')
@ApiBearerAuth(BEARER_AUTH)
@ApiUnauthorizedResponse({ description: 'No, an invalid or an expired access token.' })
@ApiTooManyRequestsResponse({ description: 'Rate limit reached; see Retry-After.' })
@Controller('pvp')
export class PvpCharacterController {
  constructor(private readonly characters: PvpCharacterService) {}

  /**
   * `GET /pvp/character?region=us&realmSlug=demon-soul&characterName=Manongauz&locale=en_US`
   *
   * Cached for hours; `forceRefresh=true` asks Blizzard again, at most once
   * per character every few minutes.
   */
  @Get('character')
  @ApiOperation({
    summary: 'One PvP character, from Blizzard',
    description:
      'Profile, ratings on every ladder played this season, talents, PvP talents, stats, ' +
      'equipment, render URLs and the PvP titles the account earned, in the language asked ' +
      'for. Cached; `stale` is true when an expired copy is served because Blizzard could ' +
      'not be asked. Read from Rankwarden on every answer: `hasPvEData`, whether the ' +
      "character is on its region's current Mythic+ board (false: turn off the PvE toggle); " +
      '`accountId`, the player account ' +
      'the character is linked to (null when none), and, only when it is set, `alts`: every ' +
      'character of the account on a current PvP ladder, this one first (`current: true`), ' +
      'then best rating first, each with its profile, `lastLoginAt` and every ladder it is on ' +
      '(rating, previous rating, rank, played/won/lost: rounds on Solo Shuffle and Blitz).',
  })
  @ApiZodQuery(characterQuerySchema)
  @ApiOkResponse({ description: 'The character.', schema: { example: EXAMPLE } })
  @ApiBadRequestResponse({ description: 'A missing or invalid parameter; every one is listed.' })
  @ApiNotFoundResponse({ description: 'Blizzard has no such character.' })
  @ApiBadGatewayResponse({ description: 'Blizzard failed and nothing is cached.' })
  @ApiServiceUnavailableResponse({
    description: 'The Blizzard budget is spent and nothing is cached; see Retry-After.',
  })
  async character(
    @Query(new ZodValidationPipe(characterQuerySchema, 'character query'))
    query: CharacterQuery,
  ): Promise<PvpCharacterResponse> {
    return this.characters.character(query);
  }
}
