import { Module } from '@nestjs/common';

import { RankwardenLfgClient } from './rankwarden-lfg.client.js';
import { RankwardenSyncClient } from './rankwarden-sync.client.js';

@Module({
  providers: [RankwardenSyncClient, RankwardenLfgClient],
  exports: [RankwardenSyncClient, RankwardenLfgClient],
})
export class RankwardenModule {}
