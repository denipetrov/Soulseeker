import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'soulseeker:public';

/**
 * Exempts a route or controller from the access token and the API rate limit.
 * For health probes and guild logos (an `<img>` carries no token) only:
 * anything else a front end reads goes through both.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true);
