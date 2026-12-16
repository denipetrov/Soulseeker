import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Inject, Logger, Param, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type Provider from 'oidc-provider';

import { describeError } from '../../common/utils/errors.js';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { ACCOUNT_SCOPE, API_READ_SCOPE, AccountKind, OIDC_PROVIDER } from '../auth.constants.js';
import { Public } from '../public.decorator.js';
import { AccountCharactersService } from './account-characters.service.js';
import { BattleNetAccounts } from './bnet-accounts.store.js';
import { BattleNetOAuthClient } from './bnet-oauth.client.js';

/** What the login hands back to the authorization server. */
type InteractionResult =
  | { login: { accountId: string }; consent: { grantId: string } }
  | { error: string; error_description: string };

const sameSecret = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The login interaction of the authorization server: the leg between
 * `/oidc/auth` and Battle.net. Browser navigations, not API calls, so public.
 *
 * 1. `GET /auth/bnet/login/:uid` — oidc-provider sends the browser here with
 *    the interaction's cookie. A `state` of `<uid>.<nonce>` is kept for the
 *    interaction, and the browser goes on to Battle.net.
 * 2. `GET /auth/bnet/callback` — Battle.net sends it back. The nonce is
 *    checked and spent, the code exchanged for the user's token, the user
 *    read (`id`, `battletag`), and the interaction finished with the login
 *    `bnet:<id>` and a grant of `api:read account` on the API: consent is
 *    first-party and implicit. The browser then resumes at `/oidc/auth/<uid>`,
 *    which redirects to the front end's callback with the code. Anything that
 *    goes wrong finishes the interaction with an OAuth error instead, which the
 *    front end receives on that same callback.
 *
 * The callback finds the interaction by the `uid` in `state`, not by cookie:
 * the interaction cookie is scoped to step 1's path. The resume step still
 * needs the browser's own resume cookie, so a `state` replayed elsewhere
 * finishes nothing.
 */
@Public()
@ApiExcludeController()
@Controller('auth/bnet')
export class BattleNetLoginController {
  private readonly logger = new Logger(BattleNetLoginController.name);
  private readonly resource: string;

  constructor(
    @Inject(OIDC_PROVIDER) private readonly provider: Provider,
    private readonly oauth: BattleNetOAuthClient,
    private readonly accounts: BattleNetAccounts,
    private readonly characters: AccountCharactersService,
    config: ConfigService<Env, true>,
  ) {
    this.resource = config.get('OIDC_API_RESOURCE', { infer: true });
  }

  @Get('login/:uid')
  async start(@Param('uid') uid: string, @Req() req: Request, @Res() res: Response) {
    let details: Awaited<ReturnType<Provider['interactionDetails']>>;
    try {
      details = await this.provider.interactionDetails(req, res);
    } catch {
      return this.expired(res);
    }
    if (details.uid !== uid) return this.expired(res);

    const nonce = randomBytes(32).toString('base64url');
    await this.accounts.saveLoginState(details.uid, nonce);

    res.redirect(this.oauth.authorizeUrl(`${details.uid}.${nonce}`));
  }

  @Get('callback')
  async callback(@Query() query: Record<string, unknown>, @Res() res: Response) {
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    const state = text(query.state);
    const dot = state.indexOf('.');
    const uid = dot > 0 ? state.slice(0, dot) : '';

    const interaction = uid ? await this.provider.Interaction.find(uid) : undefined;
    if (!interaction) return this.expired(res);

    const result = await this.complete(
      interaction,
      state.slice(dot + 1),
      text(query.code),
      text(query.error),
      text(query.error_description),
    );

    interaction.result = result;
    await interaction.save(interaction.exp - Math.floor(Date.now() / 1000));

    res.redirect(interaction.returnTo);
  }

  private async complete(
    interaction: InstanceType<Provider['Interaction']>,
    nonce: string,
    code: string,
    error: string,
    description: string,
  ): Promise<InteractionResult> {
    const expected = await this.accounts.takeLoginState(interaction.uid);
    if (!expected || !sameSecret(expected, nonce)) {
      return { error: 'access_denied', error_description: 'Battle.net login state mismatch' };
    }
    if (error) {
      // The user cancelled, or Battle.net refused.
      return {
        error: 'access_denied',
        error_description: description || `Battle.net login declined (${error})`,
      };
    }
    if (!code) {
      return { error: 'invalid_request', error_description: 'Battle.net sent no code' };
    }

    try {
      const token = await this.oauth.exchangeCode(code);
      const user = await this.oauth.userInfo(token.accessToken);
      const accountId = `${AccountKind.BattleNet}:${user.id}`;

      await this.accounts.login(user.id, user.battletag, token);
      await this.dropOtherAccountSession(interaction, accountId);

      const grant = new this.provider.Grant({
        accountId,
        clientId: String(interaction.params.client_id),
      });
      grant.addOIDCScope('openid');
      grant.addResourceScope(this.resource, `${API_READ_SCOPE} ${ACCOUNT_SCOPE}`);
      const grantId = await grant.save();

      // Ready before the front end asks; also links the characters in Rankwarden.
      const account = await this.accounts.find(user.id);
      if (account) void this.characters.refresh(account);

      return { login: { accountId }, consent: { grantId } };
    } catch (failure) {
      this.logger.warn(`Battle.net login failed: ${describeError(failure)}`);
      return { error: 'server_error', error_description: 'Battle.net login failed' };
    }
  }

  /**
   * A browser still holding another account's session with the authorization
   * server would be asked to log that one out first (oidc-provider's own
   * page). Logging in again is the answer to that question, so the old
   * session goes instead.
   */
  private async dropOtherAccountSession(
    interaction: InstanceType<Provider['Interaction']>,
    accountId: string,
  ): Promise<void> {
    const previous = interaction.session;
    if (!previous?.accountId || previous.accountId === accountId) return;

    const session = previous.cookie ? await this.provider.Session.find(previous.cookie) : undefined;
    await session?.destroy();
    delete interaction.session;
  }

  private expired(res: Response): void {
    res.status(400).json({
      error: 'invalid_request',
      error_description: 'This login has expired or is unknown. Start again from the site.',
    });
  }
}
