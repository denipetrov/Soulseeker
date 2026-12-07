import { Module } from '@nestjs/common';

import { TwitchApi } from './twitch.api.js';
import { TwitchController } from './twitch.controller.js';
import { TwitchStreamsService } from './twitch-streams.service.js';

/** The live streams widget, from Twitch's Helix API. */
@Module({
  controllers: [TwitchController],
  providers: [TwitchApi, TwitchStreamsService],
})
export class TwitchModule {}
