import { z } from 'zod';

/**
 * Characters that change how text displays without showing themselves: C0
 * and C1 controls (tab and newline aside), zero-width characters, bidi
 * embeddings, overrides and isolates (which can make text read backwards),
 * the BOM, and the interlinear annotation marks.
 */
const INVISIBLE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\uFFF9-\uFFFB]/g;

/** Anything that reads as an HTML tag, comment or doctype: `<b>`, `</div>`, `<!--`, `<img …`. */
const MARKUP = /<\s*[/!?]?\s*[a-z][^>]*>|<!--/i;
/** URL schemes that run code where a front end turns text into links. */
const SCRIPT_SCHEME = /\b(?:javascript|vbscript|data)\s*:/i;

/**
 * Cleans text a player typed for others to read, and refuses what is not
 * plain text. Listings are stored and answered as plain text, never HTML: the
 * front end must render them as text (React does), and this keeps markup and
 * script out even of a client that would not.
 *
 * Normalised to NFC; invisible and control characters removed; tabs become
 * spaces; line breaks kept, at most one blank line in a row; trimmed. Refused:
 * anything that looks like an HTML tag, and `javascript:`, `vbscript:` or
 * `data:` links.
 */
export function cleanPlainText(input: string): string {
  return input
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(INVISIBLE, '')
    .replace(/[ \u00A0]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A plain-text field of at most `max` characters (after cleaning); `min` 1 makes it required. */
export function plainTextSchema(max: number, min = 1) {
  return z
    .string()
    .transform(cleanPlainText)
    .pipe(
      z
        .string()
        .min(min, min === 1 ? 'is required' : `must be at least ${min} characters`)
        .max(max, `must be at most ${max} characters`)
        .refine((text) => !MARKUP.test(text), 'must be plain text, without HTML')
        .refine((text) => !SCRIPT_SCHEME.test(text), 'must not contain script links'),
    );
}

/** Discord invite hosts, and the path each puts the invite code under. */
const DISCORD_INVITE =
  /^https:\/\/(?:www\.)?(?:discord\.gg\/|(?:discord|discordapp)\.com\/invite\/)([A-Za-z0-9-]{2,32})\/?$/;

/**
 * A Discord invite link, and nothing else: `https://discord.gg/<code>` or
 * `https://discord.com/invite/<code>`. Answered as `https://discord.gg/<code>`,
 * so no other host or path can ride along.
 */
export const discordInviteSchema = z
  .string()
  .trim()
  .transform((url, ctx) => {
    const code = DISCORD_INVITE.exec(url)?.[1];
    if (!code) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be a Discord invite link, https://discord.gg/<code>',
      });
      return z.NEVER;
    }
    return `https://discord.gg/${code}`;
  })
  .meta({ description: 'A Discord invite link.', example: 'https://discord.gg/abc123' });
