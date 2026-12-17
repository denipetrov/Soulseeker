import { Module } from '@nestjs/common';

import { BlizzardModule } from '../../blizzard/blizzard.module.js';
import { RankwardenModule } from '../../rankwarden/rankwarden.module.js';
import { SeasonsModule } from '../../seasons/seasons.module.js';
import { AuthModule } from '../auth.module.js';
import { AccountCharactersService } from './account-characters.service.js';
import { AccountStandings } from './account-standings.service.js';
import { BattleNetLoginController } from './bnet-login.controller.js';
import { BattleNetOAuthClient } from './bnet-oauth.client.js';
import { MeController } from './me.controller.js';

/**
 * Battle.net login and what it unlocks: the login interaction of the
 * authorization server (`/auth/bnet/*`) and the account's own routes (`/me/*`).
 */
@Module({
  imports: [AuthModule, BlizzardModule, RankwardenModule, SeasonsModule],
  controllers: [BattleNetLoginController, MeController],
  providers: [BattleNetOAuthClient, AccountCharactersService, AccountStandings],
  exports: [AccountCharactersService],
})
export class BattleNetModule {}
