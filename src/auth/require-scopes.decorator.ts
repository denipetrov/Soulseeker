import { SetMetadata } from '@nestjs/common';

export const REQUIRED_SCOPES = 'soulseeker:required-scopes';

/**
 * Scopes a route needs beyond `api:read`. A valid token without them is a 403
 * `insufficient_scope`, not a 401: the token is fine, it just cannot do this.
 * `@RequireScopes(ACCOUNT_SCOPE)` keeps the `/me/*` routes to a logged-in
 * Battle.net account.
 */
export const RequireScopes = (...scopes: string[]) => SetMetadata(REQUIRED_SCOPES, scopes);
