/** Why a stream is in the answer. */
export type TwitchStreamSource =
  /** Asked for in `featured` and live. */
  | 'featured'
  /** A World of Warcraft stream in the site's language. */
  | 'language'
  /** An English World of Warcraft stream, filling a language with too few. */
  | 'fallback';

export interface TwitchStream {
  /** 1-based position in the widget. */
  rank: number;
  source: TwitchStreamSource;
  userId: string;
  /** The channel's login: `https://twitch.tv/<login>`. */
  login: string;
  displayName: string;
  title: string;
  /** Viewers right now. */
  viewerCount: number;
  startedAt: string;
  /** Twitch's broadcaster language, ISO 639-1. */
  language: string | null;
  /** World of Warcraft, except for a featured streamer playing something else. */
  gameName: string | null;
  /** The live preview, 440×248. */
  thumbnailUrl: string | null;
  profileImageUrl: string | null;
  url: string;
  tags: string[];
  isMature: boolean;
}

export interface TwitchStreamsResponse {
  /** The locale asked for, and the Twitch language it was read as. */
  locale: string;
  language: string;
  streams: TwitchStream[];
}
