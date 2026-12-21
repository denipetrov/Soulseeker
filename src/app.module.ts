import { Module } from '@nestjs/common';

import { AuthModule } from './auth/auth.module.js';
import { BattleNetModule } from './auth/bnet/bnet.module.js';
import { CharactersModule } from './characters/characters.module.js';
import { CommonModule } from './common/common.module.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { GuildLogosModule } from './guild-logos/guild-logos.module.js';
import { HealthModule } from './health/health.module.js';
import { HiddenModule } from './hidden/hidden.module.js';
import { LfgModule } from './lfg/lfg.module.js';
import { LocalizationModule } from './localization/localization.module.js';
import { NewsModule } from './news/news.module.js';
import { PveModule } from './pve/pve.module.js';
import { PvpModule } from './pvp/pvp.module.js';
import { RedisModule } from './redis/redis.module.js';
import { SearchModule } from './search/search.module.js';
import { SiteValuesModule } from './site-values/site-values.module.js';
import { SpecsModule } from './specs/specs.module.js';
import { TwitchModule } from './twitch/twitch.module.js';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    RedisModule,
    CommonModule,
    AuthModule,
    BattleNetModule,
    HiddenModule,
    GuildLogosModule,
    CharactersModule,
    SearchModule,
    PvpModule,
    PveModule,
    LocalizationModule,
    NewsModule,
    TwitchModule,
    HealthModule,
    SpecsModule,
    LfgModule,
    SiteValuesModule,
  ],
})
export class AppModule {}
