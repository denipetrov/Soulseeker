import { Module } from '@nestjs/common';

import { SiteValuesController } from './site-values.controller.js';

/** The limits the front end shares with this service: `GET /site-values`. */
@Module({ controllers: [SiteValuesController] })
export class SiteValuesModule {}
