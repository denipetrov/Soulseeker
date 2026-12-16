import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { CacheService } from '../redis/cache.service.js';
import {
  MAX_FEATURED,
  TOP_STREAMS,
  type TwitchStreamsQuery,
} from './dto/twitch-streams-query.dto.js';
import { TwitchApi } from './twitch.api.js';
import { FALLBACK_LANGUAGE, twitchLanguageOf } from './twitch.languages.js';
import type { TwitchStreamPayload } from './twitch.schemas.js';
import type { TwitchStream, TwitchStreamSource, TwitchStreamsResponse } from './twitch.types.js';

/** The preview size: a 16:9 card. */
const THUMBNAIL = { width: 440, height: 248 };

/**
 * Asked of Twitch per language: enough for the widget even when every
 * featured streamer is also on the list and drops out of it.
 */
const PER_LANGUAGE = TOP_STREAMS + MAX_FEATURED;

interface UserPicture {
  profileImageUrl: string | null;
}

/**
 * The live World of Warcraft streams widget: the ten streams with the most
 * viewers right now, in the site's language.
 *
 * In order: the `featured` streamers who are live (any language, any game,
 * most viewers first); then the language's World of Warcraft streams; then,
 * when those run out, English ones. A streamer is listed once. Each part is
 * cached on its own for `TWITCH_STREAMS_CACHE_TTL_SECONDS`, so the English
 * list serves both English visitors and every fill; profile pictures are
 * cached per streamer for `TWITCH_USERS_CACHE_TTL_SECONDS`.
 */
@Injectable()
export class TwitchStreamsService {
  private readonly logger = new Logger(TwitchStreamsService.name);
  private readonly gameId: string;
  private readonly streamsTtlSeconds: number;
  private readonly usersTtlSeconds: number;

  constructor(
    private readonly twitch: TwitchApi,
    private readonly cache: CacheService,
    config: ConfigService<Env, true>,
  ) {
    this.gameId = config.get('TWITCH_GAME_ID', { infer: true });
    this.streamsTtlSeconds = config.get('TWITCH_STREAMS_CACHE_TTL_SECONDS', { infer: true });
    this.usersTtlSeconds = config.get('TWITCH_USERS_CACHE_TTL_SECONDS', { infer: true });
  }

  async streams(query: TwitchStreamsQuery): Promise<TwitchStreamsResponse> {
    const language = twitchLanguageOf(query.locale);

    try {
      const [featured, local] = await Promise.all([
        this.featured(query.featured),
        this.top(language),
      ]);

      const picked: { stream: TwitchStreamPayload; source: TwitchStreamSource }[] = [];
      const seen = new Set<string>();
      const take = (streams: TwitchStreamPayload[], source: TwitchStreamSource) => {
        for (const stream of streams) {
          if (picked.length >= TOP_STREAMS) return;
          if (seen.has(stream.user_id)) continue;
          seen.add(stream.user_id);
          picked.push({ stream, source });
        }
      };

      take(featured, 'featured');
      take(local, 'language');
      if (picked.length < TOP_STREAMS && language !== FALLBACK_LANGUAGE) {
        take(await this.top(FALLBACK_LANGUAGE), 'fallback');
      }

      const pictures = await this.pictures(picked.map(({ stream }) => stream.user_id));

      return {
        locale: query.locale,
        language,
        streams: picked.map(({ stream, source }, index) => ({
          ...this.toStream(stream, source, index + 1),
          profileImageUrl: pictures.get(stream.user_id) ?? null,
        })),
      };
    } catch (error) {
      this.logger.warn(`Twitch streams for ${language} not fetched: ${describeError(error)}`);
      throw new BadGatewayException('Twitch could not be reached; retry later.');
    }
  }

  /** One language's World of Warcraft streams, most viewers first. */
  private async top(language: string): Promise<TwitchStreamPayload[]> {
    return (await this.cache.getOrLoad(
      `twitch:streams:${this.gameId}:${language}`,
      () => this.twitch.streams({ gameId: this.gameId, language, first: PER_LANGUAGE }),
      this.streamsTtlSeconds,
      { acrossReplicas: true },
    ))!;
  }

  /** The featured streamers who are live, any game; logins arrive sorted. */
  private async featured(logins: string[]): Promise<TwitchStreamPayload[]> {
    if (logins.length === 0) return [];

    return (await this.cache.getOrLoad(
      `twitch:featured:${logins.join(',')}`,
      () => this.twitch.streams({ userLogins: logins }),
      this.streamsTtlSeconds,
      { acrossReplicas: true },
    ))!;
  }

  /** Profile pictures by user id: from Redis, the rest in one Twitch request. */
  private async pictures(ids: string[]): Promise<Map<string, string | null>> {
    const keys = ids.map((id) => `twitch:user:${id}`);
    const cached = await this.cache.getMany<UserPicture>(keys);
    const pictures = new Map<string, string | null>();
    const missing: string[] = [];

    ids.forEach((id, index) => {
      const hit = cached[index];
      if (hit) pictures.set(id, hit.profileImageUrl);
      else missing.push(id);
    });

    if (missing.length === 0) return pictures;

    const fetched = new Map<string, unknown>();
    for (const user of await this.twitch.users(missing)) {
      const picture: UserPicture = { profileImageUrl: user.profile_image_url || null };
      pictures.set(user.id, picture.profileImageUrl);
      fetched.set(`twitch:user:${user.id}`, picture);
    }
    await this.cache.setMany(fetched, this.usersTtlSeconds);

    return pictures;
  }

  private toStream(
    stream: TwitchStreamPayload,
    source: TwitchStreamSource,
    rank: number,
  ): TwitchStream {
    return {
      rank,
      source,
      userId: stream.user_id,
      login: stream.user_login,
      displayName: stream.user_name || stream.user_login,
      title: stream.title ?? '',
      viewerCount: stream.viewer_count,
      startedAt: stream.started_at,
      language: stream.language || null,
      gameName: stream.game_name || null,
      thumbnailUrl: stream.thumbnail_url
        ? stream.thumbnail_url
            .replace('{width}', String(THUMBNAIL.width))
            .replace('{height}', String(THUMBNAIL.height))
        : null,
      profileImageUrl: null,
      url: `https://www.twitch.tv/${stream.user_login}`,
      tags: stream.tags ?? [],
      isMature: stream.is_mature ?? false,
    };
  }
}
